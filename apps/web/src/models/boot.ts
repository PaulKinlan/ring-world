// Main-thread coordinator for `?flags=models` (task `models-integration`, #1116).
// Loads `/assets/models/manifest.json`, queries nearby worldgen model sites via
// `ModelSiteTileCache`, packs camera-relative instances into a reused `Float32Array`,
// appends mounted Flycycle / Personal Ship craft instances when `?flags=craft` is also on,
// and forwards batches to the render worker over the dedicated `MessagePort`.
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
import { MODEL_SITE_TILE_LEVEL, modelSitesFor } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { subscribeCraftTelemetry } from '../craft/bridge.ts';
import {
  appendCraftModelInstance,
  MODELS_DRAW_DISTANCE_M,
  MODELS_FADE_START_M,
  MODELS_MAX_INSTANCES,
  type MountedCraftModelPose,
  packModelInstancesInto,
} from './packer.ts';
import { createModelsSender, type ModelsSender } from './render-bridge.ts';
import {
  type ModelSiteQueryFn,
  ModelSiteTileCache,
  type ModelSiteTileCacheOptions,
} from './tile-cache.ts';

export const DEFAULT_MODELS_BASE_URL = '/assets/models/';

export interface ModelsStats {
  readonly ringKey: string;
  readonly manifestModels: number;
  readonly cachedTiles: number;
  readonly instanceCount: number;
}

export interface ModelsController {
  readonly ready: Promise<void>;
  getStats(): ModelsStats;
  refresh(): number;
  stop(): void;
}

export interface AttachModelsOptions extends ModelSiteTileCacheOptions {
  /** Dedicated MessagePort connected to the render worker. */
  readonly renderPort?: MessagePort | null;
  /** Injectable render sender (tests). */
  readonly renderSender?: ModelsSender | null;
  /** Base URL where `manifest.json` and hashed `.glb` files live. */
  readonly baseUrl?: string;
  /** Injectable manifest loader (defaults to `fetch(<baseUrl>manifest.json)`). */
  readonly fetchManifest?: (baseUrl: string) => Promise<ModelManifest | null>;
  /**
   * Injectable worldgen tile-site query (`modelSitesFor(ctx, key)`).
   * Defaults to `modelSitesFor` from `@arcward/worldgen`.
   */
  readonly queryModelSites?: ModelSiteQueryFn;
  readonly fadeStartM?: number;
  readonly maxDistM?: number;
  readonly maxInstances?: number;
}

function isValidManifest(value: unknown): value is ModelManifest {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Partial<ModelManifest>;
  return rec.version === MODEL_MANIFEST_VERSION && Array.isArray(rec.models);
}

function sanitizePositiveFinite(value: number | undefined, fallback: number, min: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, value);
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeYaw(look: readonly number[] | null | undefined, fallback = 0): number {
  const yaw = look?.[0];
  return typeof yaw === 'number' && Number.isFinite(yaw) ? yaw : fallback;
}

function safeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec || typeof spec !== 'object') return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Ignore teardown errors so every cleanup step runs.
  }
}

async function defaultFetchManifest(baseUrl: string): Promise<ModelManifest | null> {
  if (typeof fetch !== 'function') return null;
  const url = `${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}manifest.json`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const ct = res.headers?.get?.('content-type') ?? '';
    if (ct && !ct.includes('json')) return null;
    const json: unknown = await res.json();
    return isValidManifest(json) ? json : null;
  } catch (err) {
    obs.error(err, { kind: 'models.manifest.fetch', url });
    return null;
  }
}

/**
 * Attaches the `?flags=models` world-site & craft-model instance feeder to a running `App`.
 */
export function attachModels(
  app: Pick<App, 'spec' | 'sim' | 'address' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachModelsOptions = {},
): ModelsController {
  const baseUrl =
    typeof opts.baseUrl === 'string' && opts.baseUrl.length > 0
      ? opts.baseUrl
      : DEFAULT_MODELS_BASE_URL;
  const maxInstances = Math.max(
    1,
    Math.floor(sanitizePositiveFinite(opts.maxInstances, MODELS_MAX_INSTANCES, 1)),
  );
  const fadeStartM = sanitizePositiveFinite(opts.fadeStartM, MODELS_FADE_START_M, 0);
  const maxDistM = sanitizePositiveFinite(opts.maxDistM, MODELS_DRAW_DISTANCE_M, 1);
  const ownsSender = opts.renderSender === undefined && opts.renderPort != null;
  const sender: ModelsSender | null =
    opts.renderSender ?? (opts.renderPort ? createModelsSender(opts.renderPort) : null);

  const cache = new ModelSiteTileCache(opts.queryModelSites ?? modelSitesFor, {
    tileLevel: opts.tileLevel ?? MODEL_SITE_TILE_LEVEL,
    maxTiles: opts.maxTiles,
    radiusM: maxDistM,
    nowMs: opts.nowMs,
  });

  // Single preallocated instance buffer reused every frame (zero steady-state GC).
  const packedScratch = new Float32Array(maxInstances * MODEL_INSTANCE_STRIDE);

  let stopped = false;
  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = safeRingKey(activeSpec);
  let manifest: ModelManifest | null = null;
  let lastViewPos: RingPos | null = null;
  let lastYawRad = 0;
  let lastInstanceCount = 0;
  let lastSentCount = -1;
  let lastSentRingKey = '';
  let activeCraft: { tier: CraftTier; mounted: boolean } | null = null;

  const currentCamera = (): { readonly pos: RingPos; readonly yawRad: number } | null => {
    const live = app.readLiveView?.();
    if (live && isFinitePos(live.pos)) {
      return { pos: live.pos, yawRad: safeYaw(live.look, lastYawRad) };
    }
    const snap = app.readCurrentView?.();
    if (snap && isFinitePos(snap.pos)) {
      return { pos: snap.pos, yawRad: safeYaw(snap.look, lastYawRad) };
    }
    if (lastViewPos && isFinitePos(lastViewPos)) {
      return { pos: lastViewPos, yawRad: lastYawRad };
    }
    return null;
  };

  const refresh = (): number => {
    if (stopped || !activeSpec || !manifest || manifest.models.length === 0) {
      lastInstanceCount = 0;
      return 0;
    }
    const cam = currentCamera();
    if (!cam) {
      lastInstanceCount = 0;
      return 0;
    }
    const sites = cache.collectNear(activeSpec, cam.pos);
    let count = packModelInstancesInto(
      packedScratch,
      sites,
      cam.pos,
      activeSpec.circumferenceM,
      manifest,
      { fadeStartM, maxDistM, maxInstances },
    );

    if (activeCraft?.mounted) {
      const craftPose: MountedCraftModelPose = {
        tier: activeCraft.tier,
        mounted: true,
        yawRad: cam.yawRad,
      };
      count = appendCraftModelInstance(packedScratch, count, craftPose, manifest);
    }

    lastInstanceCount = count;
    if (count === 0 && lastSentCount === 0 && lastSentRingKey === activeRingKey) {
      return 0;
    }
    lastSentCount = count;
    lastSentRingKey = activeRingKey;
    sender?.sendInstances(activeRingKey, packedScratch, count);
    return count;
  };

  const updateCraft = (tier: CraftTier, mounted: boolean): void => {
    if (stopped) return;
    const prevTier = activeCraft?.tier;
    const prevMounted = activeCraft?.mounted ?? false;
    activeCraft = { tier, mounted };
    if (prevTier !== tier || prevMounted !== mounted) {
      refresh();
    }
  };

  const offView = app.sim?.on('view', (m) => {
    if (stopped) return;
    if (
      !Number.isFinite(m.pos.ts0) ||
      !Number.isFinite(m.pos.s) ||
      !Number.isFinite(m.pos.u) ||
      !Number.isFinite(m.pos.h)
    ) {
      return;
    }
    lastViewPos = m.pos;
    if (Number.isFinite(m.look[0])) lastYawRad = m.look[0];
    refresh();
  });

  const offCraft = app.sim?.on('craft', (m) => {
    updateCraft(m.tier, m.mounted);
  });

  const offCraftBridge = subscribeCraftTelemetry(app as App, (m) => {
    updateCraft(m.tier, m.mounted);
  });

  const offRingChange = app.onRingChange?.((next) => {
    if (stopped || !next?.spec) return;
    const prevRingKey = activeRingKey;
    activeSpec = next.spec;
    activeRingKey = safeRingKey(next.spec);
    if (isFinitePos(next.spawn)) {
      lastViewPos = next.spawn;
    }
    lastYawRad = safeYaw(next.look, 0);
    lastSentCount = -1;
    lastSentRingKey = '';
    cache.clear();
    // Clear only the departing ring's instances so the loaded manifest and CraftPass external
    // 3D model state stay active across ring switches (unscoped clear is reserved for stop()).
    if (prevRingKey) {
      sender?.clear(prevRingKey);
    }
    refresh();
  });

  const initialSnap = app.readCurrentView?.();
  if (initialSnap && isFinitePos(initialSnap.pos)) {
    lastViewPos = initialSnap.pos;
    lastYawRad = safeYaw(initialSnap.look, 0);
  } else {
    const initialLive = app.readLiveView?.();
    if (initialLive && isFinitePos(initialLive.pos)) {
      lastViewPos = initialLive.pos;
      lastYawRad = safeYaw(initialLive.look, 0);
    }
  }

  const loadManifestFn = opts.fetchManifest ?? defaultFetchManifest;
  const ready = Promise.resolve()
    .then(() => loadManifestFn(baseUrl))
    .then((loaded) => {
      if (stopped || !loaded || !isValidManifest(loaded)) return;
      manifest = loaded;
      sender?.setManifest(loaded, baseUrl);
      refresh();
    })
    .catch((err) => {
      obs.error(err, { kind: 'models.manifest.load', baseUrl });
    });

  return {
    ready,
    getStats(): ModelsStats {
      return {
        ringKey: activeRingKey,
        manifestModels: manifest?.models.length ?? 0,
        cachedTiles: cache.cachedTileCount,
        instanceCount: lastInstanceCount,
      };
    },
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(offView);
      safeCall(offCraft);
      safeCall(offCraftBridge);
      safeCall(offRingChange);
      safeCall(() => cache.clear());
      lastInstanceCount = 0;
      lastSentCount = -1;
      lastSentRingKey = '';
      safeCall(() => sender?.clear());
      if (ownsSender) {
        safeCall(() => sender?.close());
      }
    },
  };
}
