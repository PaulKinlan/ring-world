// Main-thread <-> Render-worker MessagePort bridge for `?flags=shelter-hearth` (M5).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const SHELTER_HEARTH_PORT_KEY = '__arcwardShelterHearthPort';
export const MAX_BRIDGED_HEARTHS = 48;
export const MAX_SHELTER_HEARTH_RING_KEY_CHARS = 256;
export const MAX_SHELTER_HEARTH_AIR_DENSITY = 20;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function sanitizeRingKey(value: unknown): RingKey | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_SHELTER_HEARTH_RING_KEY_CHARS) return null;
  return value;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Never allow telemetry errors to propagate inside worker hooks.
  }
}

export interface BridgedShelterHearthSource {
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly warmth?: number;
  readonly beaconLit?: boolean;
  readonly beaconIntensity?: number;
  readonly smokeDensity?: number;
  readonly radiusM?: number;
  readonly plumeHeightM?: number;
  readonly phase01?: number;
}

export interface ShelterHearthConfigInput {
  readonly active: boolean;
  readonly reducedMotion?: boolean;
  readonly hearths?: readonly BridgedShelterHearthSource[] | null;
  readonly airDensityOverride?: number | null;
}

export interface ShelterHearthPortMessage {
  readonly __arcwardShelterHearthPort: true;
  readonly port: MessagePort;
}

export type ShelterHearthPortPayload =
  | {
      readonly type: 'setShelterHearth';
      readonly ringKey: RingKey;
      readonly active: boolean;
      readonly reducedMotion?: boolean;
      readonly hearths?: readonly BridgedShelterHearthSource[] | null;
      readonly airDensityOverride?: number | null;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface ShelterHearthPassTaker extends RenderPass {
  setActive(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
  setHearths?(hearths: readonly BridgedShelterHearthSource[] | null): void;
  setAirDensityOverride?(airDensity: number | null): void;
}

export interface ShelterHearthSender {
  send(key: RingKey, config: ShelterHearthConfigInput): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesShelterHearth(pass: RenderPass): pass is ShelterHearthPassTaker {
  const candidate = pass as Partial<ShelterHearthPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'shelter-hearth' && typeof candidate.setActive === 'function'
  );
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object') return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function sanitizeShelterHearthSources(
  raw: unknown,
): readonly BridgedShelterHearthSource[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) return null;
  const out: BridgedShelterHearthSource[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_BRIDGED_HEARTHS; i++) {
    const entry = raw[i];
    if (!isPlainRecord(entry)) continue;
    const s = ownProp(entry, 's');
    const u = ownProp(entry, 'u');
    const h = ownProp(entry, 'h');
    if (
      typeof s !== 'number' ||
      !Number.isFinite(s) ||
      typeof u !== 'number' ||
      !Number.isFinite(u) ||
      typeof h !== 'number' ||
      !Number.isFinite(h)
    ) {
      continue;
    }
    const warmth = ownProp(entry, 'warmth');
    const beaconLit = ownProp(entry, 'beaconLit');
    const beaconIntensity = ownProp(entry, 'beaconIntensity');
    const smokeDensity = ownProp(entry, 'smokeDensity');
    const radiusM = ownProp(entry, 'radiusM');
    const plumeHeightM = ownProp(entry, 'plumeHeightM');
    const phase01 = ownProp(entry, 'phase01');
    out.push({
      s: normalizeZero(s),
      u: normalizeZero(u),
      h: normalizeZero(h),
      ...(typeof warmth === 'number' && Number.isFinite(warmth)
        ? { warmth: normalizeZero(clamp(warmth, 0, 1)) }
        : {}),
      ...(typeof beaconLit === 'boolean' ? { beaconLit } : {}),
      ...(typeof beaconIntensity === 'number' && Number.isFinite(beaconIntensity)
        ? { beaconIntensity: normalizeZero(clamp(beaconIntensity, 0, 1)) }
        : {}),
      ...(typeof smokeDensity === 'number' && Number.isFinite(smokeDensity)
        ? { smokeDensity: normalizeZero(clamp(smokeDensity, 0, 1)) }
        : {}),
      ...(typeof radiusM === 'number' && Number.isFinite(radiusM)
        ? { radiusM: normalizeZero(clamp(radiusM, 1, 24)) }
        : {}),
      ...(typeof plumeHeightM === 'number' && Number.isFinite(plumeHeightM)
        ? { plumeHeightM: normalizeZero(clamp(plumeHeightM, 4, 80)) }
        : {}),
      ...(typeof phase01 === 'number' && Number.isFinite(phase01)
        ? { phase01: normalizeZero(clamp(phase01, 0, 1)) }
        : {}),
    });
  }
  return out;
}

export function sanitizeShelterHearthConfig(raw: unknown): ShelterHearthConfigInput {
  if (!isPlainRecord(raw)) {
    return { active: true, reducedMotion: false, hearths: null, airDensityOverride: null };
  }
  const hasAir = Object.hasOwn(raw, 'airDensityOverride');
  const rawAir = hasAir ? raw.airDensityOverride : undefined;
  const airDensityOverride =
    typeof rawAir === 'number' && Number.isFinite(rawAir)
      ? normalizeZero(clamp(rawAir, 0, MAX_SHELTER_HEARTH_AIR_DENSITY))
      : null;
  const hasHearths = Object.hasOwn(raw, 'hearths');
  const rawActive = ownProp(raw, 'active');
  const rawReducedMotion = ownProp(raw, 'reducedMotion');
  return {
    active: rawActive !== false,
    ...(typeof rawReducedMotion === 'boolean' ? { reducedMotion: rawReducedMotion } : {}),
    ...(hasHearths ? { hearths: sanitizeShelterHearthSources(raw.hearths) } : {}),
    ...(hasAir ? { airDensityOverride } : {}),
  };
}

export function createShelterHearthSender(port: MessagePort): ShelterHearthSender {
  let closed = false;
  const post = (payload: ShelterHearthPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore send errors on closed or torn-down ports.
    }
  };
  return {
    send(key, config) {
      const cleanKey = sanitizeRingKey(key);
      if (!cleanKey) return;
      const clean = sanitizeShelterHearthConfig(config);
      post({
        type: 'setShelterHearth',
        ringKey: cleanKey,
        active: clean.active,
        ...(clean.reducedMotion !== undefined ? { reducedMotion: clean.reducedMotion } : {}),
        ...(Object.hasOwn(clean, 'hearths') ? { hearths: clean.hearths } : {}),
        ...(Object.hasOwn(clean, 'airDensityOverride')
          ? { airDensityOverride: clean.airDensityOverride }
          : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      const cleanKey = sanitizeRingKey(key);
      post({ type: 'clear', ...(cleanKey ? { ringKey: cleanKey } : {}) });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port.close();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

export function isShelterHearthPortMessage(raw: unknown): raw is ShelterHearthPortMessage {
  if (!isPlainRecord(raw)) return false;
  if (ownProp(raw, SHELTER_HEARTH_PORT_KEY) !== true) return false;
  const port = ownProp(raw, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=shelter-hearth`,
 * syncing live modular shelter hearths, beacons, `airDensityOverride`, `reducedMotion`, and
 * `ringKey` onto `ShelterHearthPass`.
 */
export function attachShelterHearthRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBaseHooks: RenderWorkerHooks = isPlainRecord(baseHooks)
    ? (baseHooks as RenderWorkerHooks)
    : {};
  let takers: ShelterHearthPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastConfig: ShelterHearthConfigInput = {
    active: true,
    hearths: null,
    airDensityOverride: null,
  };
  let lastReducedMotion = false;
  let attachedPort: MessagePort | null = null;

  const pushToPass = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(lastReducedMotion);
        const mismatched =
          lastRingKey !== null && activeRingKey !== null && lastRingKey !== activeRingKey;
        if (mismatched) {
          taker.setHearths?.(null);
          taker.setAirDensityOverride?.(null);
          taker.setActive(false);
        } else {
          if (Object.hasOwn(lastConfig, 'hearths')) {
            taker.setHearths?.(lastConfig.hearths ?? null);
          }
          if (Object.hasOwn(lastConfig, 'airDensityOverride')) {
            taker.setAirDensityOverride?.(lastConfig.airDensityOverride ?? null);
          }
          taker.setActive(lastConfig.active);
        }
      } catch (err) {
        safeObsError(err, { kind: 'render.shelter_hearth.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data;
    if (!isPlainRecord(raw)) return;
    const type = ownProp(raw, 'type');
    if (type === 'clear') {
      const rawKey = ownProp(raw, 'ringKey');
      if (rawKey !== undefined && typeof rawKey !== 'string') return;
      if (typeof rawKey === 'string' && lastRingKey && rawKey !== lastRingKey) return;
      lastRingKey = null;
      lastConfig = { active: false, hearths: null, airDensityOverride: null };
      pushToPass();
      return;
    }
    if (type === 'setReducedMotion') {
      const rawReduced = ownProp(raw, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        lastReducedMotion = rawReduced;
        pushToPass();
      }
      return;
    }
    if (type !== 'setShelterHearth') return;
    const cleanKey = sanitizeRingKey(ownProp(raw, 'ringKey'));
    if (!cleanKey) return;
    if (activeRingKey !== null && cleanKey !== activeRingKey) return;
    lastRingKey = cleanKey;
    const clean = sanitizeShelterHearthConfig(raw);
    lastConfig = {
      ...lastConfig,
      ...clean,
    };
    if (typeof clean.reducedMotion === 'boolean') {
      lastReducedMotion = clean.reducedMotion;
    }
    pushToPass();
  };

  const bindPort = (port: MessagePort): void => {
    if (attachedPort === port) return;
    if (attachedPort) {
      try {
        attachedPort.removeEventListener('message', onPortMessage);
        attachedPort.close?.();
      } catch {
        // Ignore teardown errors.
      }
    }
    attachedPort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore closed/stubbed ports.
    }
  };

  if (scope && typeof scope.addEventListener === 'function') {
    scope.addEventListener('message', (ev: MessageEvent) => {
      if (isShelterHearthPortMessage(ev?.data)) {
        bindPort(ev.data.port);
      }
    });
  }

  const baseOnInit = safeBaseHooks.onInit;
  const baseOnRing = safeBaseHooks.onRing;
  const baseOnPasses = safeBaseHooks.onPasses;

  return {
    ...safeBaseHooks,
    ...(baseOnInit
      ? {
          onInit: (init) => {
            try {
              baseOnInit(init);
            } catch (err) {
              safeObsError(err, { kind: 'render.shelter_hearth.base_init' });
            }
          },
        }
      : {}),
    onRing(spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      for (const taker of takers) {
        try {
          taker.setRing?.(spec);
        } catch {
          // Isolate ring propagation errors.
        }
      }
      pushToPass();
      try {
        baseOnRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.shelter_hearth.base_ring' });
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesShelterHearth) : [];
      for (const taker of takers) {
        try {
          taker.setRing?.(spec);
        } catch {
          // Isolate ring propagation errors.
        }
      }
      pushToPass();
      try {
        baseOnPasses?.(passes, spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.shelter_hearth.base_passes' });
      }
    },
  };
}

export const attachRenderBridge = attachShelterHearthRenderBridge;
