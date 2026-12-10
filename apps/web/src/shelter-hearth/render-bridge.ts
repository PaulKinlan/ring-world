// Main-thread <-> Render-worker MessagePort bridge for `?flags=shelter-hearth` (M5).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const SHELTER_HEARTH_PORT_KEY = '__arcwardShelterHearthPort';
export const MAX_BRIDGED_HEARTHS = 48;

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
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const src = entry as Partial<BridgedShelterHearthSource>;
    if (
      typeof src.s !== 'number' ||
      !Number.isFinite(src.s) ||
      typeof src.u !== 'number' ||
      !Number.isFinite(src.u) ||
      typeof src.h !== 'number' ||
      !Number.isFinite(src.h)
    ) {
      continue;
    }
    out.push({
      s: src.s,
      u: src.u,
      h: src.h,
      ...(typeof src.warmth === 'number' && Number.isFinite(src.warmth)
        ? { warmth: clamp(src.warmth, 0, 1) }
        : {}),
      ...(typeof src.beaconLit === 'boolean' ? { beaconLit: src.beaconLit } : {}),
      ...(typeof src.beaconIntensity === 'number' && Number.isFinite(src.beaconIntensity)
        ? { beaconIntensity: clamp(src.beaconIntensity, 0, 1) }
        : {}),
      ...(typeof src.smokeDensity === 'number' && Number.isFinite(src.smokeDensity)
        ? { smokeDensity: clamp(src.smokeDensity, 0, 1) }
        : {}),
      ...(typeof src.radiusM === 'number' && Number.isFinite(src.radiusM)
        ? { radiusM: clamp(src.radiusM, 1, 24) }
        : {}),
      ...(typeof src.plumeHeightM === 'number' && Number.isFinite(src.plumeHeightM)
        ? { plumeHeightM: clamp(src.plumeHeightM, 4, 80) }
        : {}),
      ...(typeof src.phase01 === 'number' && Number.isFinite(src.phase01)
        ? { phase01: clamp(src.phase01, 0, 1) }
        : {}),
    });
  }
  return out;
}

export function sanitizeShelterHearthConfig(raw: unknown): ShelterHearthConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { active: true, reducedMotion: false, hearths: null, airDensityOverride: null };
  }
  const c = raw as Partial<ShelterHearthConfigInput>;
  const hasAir = 'airDensityOverride' in c;
  const airDensityOverride =
    typeof c.airDensityOverride === 'number' && Number.isFinite(c.airDensityOverride)
      ? Math.max(0, c.airDensityOverride)
      : null;
  const hasHearths = 'hearths' in c;
  return {
    active: c.active !== false,
    ...(typeof c.reducedMotion === 'boolean' ? { reducedMotion: c.reducedMotion } : {}),
    ...(hasHearths ? { hearths: sanitizeShelterHearthSources(c.hearths) } : {}),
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
      if (typeof key !== 'string' || key.length === 0) return;
      const clean = sanitizeShelterHearthConfig(config);
      post({
        type: 'setShelterHearth',
        ringKey: key,
        active: clean.active,
        ...(clean.reducedMotion !== undefined ? { reducedMotion: clean.reducedMotion } : {}),
        ...('hearths' in clean ? { hearths: clean.hearths } : {}),
        ...('airDensityOverride' in clean ? { airDensityOverride: clean.airDensityOverride } : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      post({ type: 'clear', ...(key ? { ringKey: key } : {}) });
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

function isShelterHearthPortMessage(raw: unknown): raw is ShelterHearthPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<ShelterHearthPortMessage>;
  return (
    Object.hasOwn(candidate, SHELTER_HEARTH_PORT_KEY) &&
    candidate.__arcwardShelterHearthPort === true &&
    Boolean(candidate.port) &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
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
          if ('hearths' in lastConfig) {
            taker.setHearths?.(lastConfig.hearths ?? null);
          }
          if ('airDensityOverride' in lastConfig) {
            taker.setAirDensityOverride?.(lastConfig.airDensityOverride ?? null);
          }
          taker.setActive(lastConfig.active);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.shelter_hearth.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data as Partial<ShelterHearthPortPayload> | null | undefined;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    if (raw.type === 'clear') {
      if (typeof raw.ringKey === 'string' && lastRingKey && raw.ringKey !== lastRingKey) return;
      lastRingKey = null;
      lastConfig = { active: false, hearths: null, airDensityOverride: null };
      pushToPass();
      return;
    }
    if (raw.type === 'setReducedMotion') {
      if (typeof raw.reducedMotion === 'boolean') {
        lastReducedMotion = raw.reducedMotion;
        pushToPass();
      }
      return;
    }
    if (raw.type !== 'setShelterHearth') return;
    if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return;
    if (activeRingKey !== null && raw.ringKey !== activeRingKey) return;
    lastRingKey = raw.ringKey;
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

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (isShelterHearthPortMessage(ev?.data)) {
      bindPort(ev.data.port);
    }
  });

  const baseOnInit = baseHooks.onInit;
  const baseOnRing = baseHooks.onRing;
  const baseOnPasses = baseHooks.onPasses;

  return {
    ...baseHooks,
    ...(baseOnInit ? { onInit: (init) => baseOnInit(init) } : {}),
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
      baseOnRing?.(spec);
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
      baseOnPasses?.(passes, spec);
    },
  };
}

export const attachRenderBridge = attachShelterHearthRenderBridge;
