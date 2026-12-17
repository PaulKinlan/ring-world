// Lazy craft-only 3D GLB bridge (#4854): loads Paul's Lancer (`craft/flycycle`) and Swept Delta
// Cruiser (`craft/personal-ship`) models on demand when Craft activates without the full `models`
// flag (e.g. Low quality starts, coarse-pointer phones, `?q=low`, or lighter-graphics offer), while
// keeping ruins, stations, and props off until `models` is active and adding 0 B to cold boot.
import {
  type CraftTier,
  MODEL_INSTANCE_STRIDE,
  MODEL_MANIFEST_VERSION,
  type ModelManifest,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { appendCraftModelInstance, type MountedCraftModelPose } from '../models/packer.ts';
import { createModelsSender, type ModelsSender } from '../models/render-bridge.ts';
import { readLatestCraftTelemetry, subscribeCraftTelemetry } from './bridge.ts';
import { trackCraftView } from './mounted-view.ts';

export const DEFAULT_CRAFT_MODELS_BASE_URL = '/assets/models/';
const MAX_MANIFEST_BYTES = 512 * 1024;
const EMPTY_PACKED = new Float32Array(0);

export interface CraftModelsOptions {
  readonly renderPort?: MessagePort | null;
  readonly baseUrl?: string;
  readonly fetchManifest?: (baseUrl: string) => Promise<ModelManifest | null>;
}

export interface CraftModelsController {
  readonly ready: Promise<void>;
  refresh(): number;
  stop(): void;
}

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

function isValidManifest(value: unknown): value is ModelManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return (
    ownProp(value, 'version') === MODEL_MANIFEST_VERSION && Array.isArray(ownProp(value, 'models'))
  );
}

/** Retains only `kind === 'craft'` entries (`craft/flycycle`, `craft/personal-ship`, ...) cleanly. */
export function filterCraftManifest(
  manifest: ModelManifest | null | undefined,
): ModelManifest | null {
  if (!isValidManifest(manifest)) return null;
  const craftModels = manifest.models.filter(
    (entry) => Boolean(entry) && typeof entry === 'object' && entry.kind === 'craft',
  );
  if (craftModels.length === 0) return null;
  return {
    version: manifest.version,
    models: craftModels,
  };
}

function sanitizeBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_CRAFT_MODELS_BASE_URL;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return DEFAULT_CRAFT_MODELS_BASE_URL;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) {
      return DEFAULT_CRAFT_MODELS_BASE_URL;
    }
  }
  return trimmed;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeYaw(look: readonly number[] | null | undefined, fallback = 0): number {
  const yaw = Array.isArray(look) ? look[0] : undefined;
  return typeof yaw === 'number' && Number.isFinite(yaw) ? yaw : fallback;
}

function safeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    const rk = ringKey(spec);
    return typeof rk === 'string' ? rk : '';
  } catch {
    return '';
  }
}

async function defaultFetchManifest(baseUrl: string): Promise<ModelManifest | null> {
  if (typeof fetch !== 'function') return null;
  const url = `${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}manifest.json`;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      void res.body?.cancel?.().catch(() => {});
      return null;
    }
    const text = await res.text();
    if (text.length === 0 || text.length > MAX_MANIFEST_BYTES) return null;
    const parsed: unknown = JSON.parse(text);
    return isValidManifest(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown failures.
  }
}

/**
 * Attaches craft-only GLB streaming (`craft/flycycle` Lancer + `craft/personal-ship` Swept Delta)
 * onto `app` over `renderPort` (`__arcwardModelsPort`). Emits 0 instances when unmounted and loads
 * zero ruins/stations/props.
 */
export function attachCraftModels(app: App, opts: CraftModelsOptions = {}): CraftModelsController {
  const safeOpts: CraftModelsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const baseUrl = sanitizeBaseUrl(safeOpts.baseUrl);
  const sender: ModelsSender | null = safeOpts.renderPort
    ? createModelsSender(safeOpts.renderPort)
    : null;

  let stopped = false;
  let activeSpec: RingSpec | null = app?.spec ?? null;
  let activeRingKey = safeRingKey(activeSpec);
  let lastViewPos: RingPos | null = null;
  let lastYawRad = 0;
  const craftView = trackCraftView();
  const initialCraft = readLatestCraftTelemetry(app);
  let activeCraft: { tier: CraftTier; mounted: boolean } | null = initialCraft
    ? { tier: initialCraft.tier, mounted: initialCraft.mounted }
    : null;
  let manifest: ModelManifest | null = null;
  let lastSentCount = -1;
  let lastSentRingKey = '';
  const scratch = new Float32Array(MODEL_INSTANCE_STRIDE);

  const readYaw = (): number => {
    try {
      const live = app?.readLiveView?.();
      if (live && isFinitePos(live.pos)) {
        lastViewPos = live.pos;
        return safeYaw(live.look, lastYawRad);
      }
    } catch {
      // Ignore partial test stub errors.
    }
    try {
      const snap = app?.readCurrentView?.();
      if (snap && isFinitePos(snap.pos)) {
        lastViewPos = snap.pos;
        return safeYaw(snap.look, lastYawRad);
      }
    } catch {
      // Ignore partial test stub errors.
    }
    return lastYawRad;
  };

  const refresh = (): number => {
    if (stopped || !sender || !manifest || !activeRingKey) return 0;
    let count = 0;
    if (activeCraft?.mounted && craftView.visible) {
      const pose: MountedCraftModelPose = {
        tier: activeCraft.tier,
        mounted: true,
        yawRad: readYaw(),
      };
      count = appendCraftModelInstance(scratch, 0, pose, manifest);
    }
    if (count === 0 && lastSentCount === 0 && lastSentRingKey === activeRingKey) {
      return 0;
    }
    lastSentCount = count;
    lastSentRingKey = activeRingKey;
    if (count === 0) {
      sender.sendInstances(activeRingKey, EMPTY_PACKED, 0);
    } else {
      sender.sendInstances(activeRingKey, scratch, count);
    }
    return count;
  };

  const loadManifestFn =
    typeof safeOpts.fetchManifest === 'function' ? safeOpts.fetchManifest : defaultFetchManifest;
  let manifestPromise: Promise<void> | null = null;
  const isModelCraft = (tier: CraftTier, mounted: boolean): boolean =>
    mounted && (tier === 'flycycle' || tier === 'ship');

  const ensureManifest = (): Promise<void> => {
    if (stopped || manifest) return manifestPromise ?? Promise.resolve();
    if (manifestPromise) return manifestPromise;
    manifestPromise = Promise.resolve()
      .then(() => loadManifestFn(baseUrl))
      .then((loaded) => {
        if (stopped) return;
        const filtered = filterCraftManifest(loaded);
        if (!filtered) return;
        manifest = filtered;
        sender?.setManifest(filtered, baseUrl);
        refresh();
      })
      .catch((err) => {
        try {
          obs.error(err, { kind: 'craft.models.load', baseUrl });
        } catch {
          // Isolate telemetry failures.
        }
      })
      .finally(() => {
        if (!manifest) manifestPromise = null;
      });
    return manifestPromise;
  };

  const updateCraft = (tier: CraftTier, mounted: boolean): void => {
    if (stopped) return;
    const prevTier = activeCraft?.tier;
    const prevMounted = activeCraft?.mounted ?? false;
    activeCraft = { tier, mounted };
    if (prevTier !== tier || prevMounted !== mounted) {
      if (isModelCraft(tier, mounted) && !manifest) void ensureManifest();
      refresh();
    }
  };

  const offView = app?.sim?.on?.('view', (m) => {
    if (stopped || !m || !isFinitePos(m.pos)) return;
    craftView.update(m.mode);
    lastViewPos = m.pos;
    if (Array.isArray(m.look) && Number.isFinite(m.look[0])) lastYawRad = m.look[0];
    if (activeCraft?.mounted) refresh();
  });

  const offCraft = app?.sim?.on?.('craft', (m) => {
    if (!m) return;
    updateCraft(m.tier, m.mounted);
  });

  const offBridge = subscribeCraftTelemetry(app, (m) => {
    if (!m) return;
    updateCraft(m.tier, m.mounted);
  });

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.((next) => {
      if (stopped || !next?.spec) return;
      const prevRing = activeRingKey;
      activeCraft = null;
      craftView.reset();
      activeSpec = next.spec;
      activeRingKey = safeRingKey(next.spec);
      if (isFinitePos(next.spawn)) lastViewPos = next.spawn;
      lastYawRad = safeYaw(next.look, 0);
      lastSentCount = -1;
      lastSentRingKey = '';
      if (prevRing) sender?.clear(prevRing);
      refresh();
    });
  } catch {
    offRing = undefined;
  }

  void lastViewPos;

  if (activeCraft && isModelCraft(activeCraft.tier, activeCraft.mounted)) {
    void ensureManifest();
  }

  return {
    get ready() {
      return manifestPromise ?? Promise.resolve();
    },
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(offView);
      safeCall(offCraft);
      safeCall(offBridge);
      craftView.stop();
      safeCall(offRing);
      lastSentCount = -1;
      lastSentRingKey = '';
      safeCall(() => sender?.clear());
      safeCall(() => sender?.close());
    },
  };
}
