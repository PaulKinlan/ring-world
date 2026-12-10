// Main-thread <-> Render-worker MessagePort bridge for `?flags=starwell-beams` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachStarwellBeamsRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { StarwellBeamKind, StarwellBeamSpawnInput } from './shafts.ts';

export const STARWELL_BEAMS_MAX_BRIDGE_ITEMS = 12;
export const MAX_STARWELL_BEAMS_RING_KEY_CHARS = 256;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function sanitizeRingKey(value: unknown): RingKey | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_STARWELL_BEAMS_RING_KEY_CHARS) return null;
  return value;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Never let telemetry failures disrupt worker hooks.
  }
}

const VALID_KINDS: Readonly<Record<StarwellBeamKind, true>> = {
  skylight: true,
  biovent: true,
  uplink: true,
};

export interface StarwellBeamsPortMessage {
  readonly __arcwardStarwellBeamsPort: true;
  readonly port: MessagePort;
}

export type StarwellBeamsPortPayload =
  | {
      readonly type: 'setStarwellBeams';
      readonly ringKey: RingKey;
      readonly beams: readonly StarwellBeamSpawnInput[];
      readonly skyLight: number;
      readonly active?: boolean;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface StarwellBeamsPassTaker extends RenderPass {
  setBeams(beams: readonly StarwellBeamSpawnInput[]): void;
  setSkyLight?(skyLight: number): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reducedMotion: boolean): void;
}

export interface StarwellBeamsSender {
  send(
    key: RingKey,
    beams: readonly StarwellBeamSpawnInput[],
    skyLight: number,
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesStarwellBeams(pass: RenderPass): pass is StarwellBeamsPassTaker {
  const candidate = pass as Partial<StarwellBeamsPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'starwell-beams' && typeof candidate.setBeams === 'function'
  );
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

export function sanitizeStarwellBeam(raw: unknown): StarwellBeamSpawnInput | null {
  if (!isPlainRecord(raw)) return null;
  const pos = ownProp(raw, 'pos');
  if (!isPlainRecord(pos)) return null;
  const ts0 = ownProp(pos, 'ts0');
  const s = ownProp(pos, 's');
  const u = ownProp(pos, 'u');
  const h = ownProp(pos, 'h');
  if (
    typeof ts0 !== 'number' ||
    !Number.isFinite(ts0) ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    typeof h !== 'number' ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  const rawKind = ownProp(raw, 'kind');
  const kind: StarwellBeamKind =
    typeof rawKind === 'string' && Object.hasOwn(VALID_KINDS, rawKind)
      ? (rawKind as StarwellBeamKind)
      : 'skylight';

  const cleanTs0 = Math.trunc(ts0);
  return {
    pos: {
      ts0: cleanTs0 === 0 ? 0 : cleanTs0,
      s: s === 0 ? 0 : s,
      u: clampFinite(u, -500_000, 500_000, 0),
      h: clampFinite(h, -5000, 12000, 0),
    },
    radiusM: clampFinite(ownProp(raw, 'radiusM'), 4, 240, 24),
    heightM: clampFinite(ownProp(raw, 'heightM'), 20, 4500, 640),
    intensity: clampFinite(ownProp(raw, 'intensity'), 0, 1.5, 0.8),
    kind,
    phaseOffset: clampFinite(ownProp(raw, 'phaseOffset'), 0, 1, 0),
  };
}

export function isStarwellPortMessage(data: unknown): data is StarwellBeamsPortMessage {
  if (!isPlainRecord(data)) return false;
  if (ownProp(data, '__arcwardStarwellBeamsPort') !== true) return false;
  const port = ownProp(data, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as MessagePort).postMessage === 'function'
  );
}

export function createStarwellBeamsSender(port: MessagePort): StarwellBeamsSender {
  let closed = false;
  return {
    send(key, beams, skyLight, opts) {
      if (closed) return;
      const cleanKey = sanitizeRingKey(key);
      if (!cleanKey) return;
      const cleanBeams: StarwellBeamSpawnInput[] = [];
      if (Array.isArray(beams)) {
        for (
          let i = 0;
          i < beams.length && cleanBeams.length < STARWELL_BEAMS_MAX_BRIDGE_ITEMS;
          i++
        ) {
          const clean = sanitizeStarwellBeam(beams[i]);
          if (clean) cleanBeams.push(clean);
        }
      }
      const safeOpts = isPlainRecord(opts) ? opts : null;
      const rawActive = safeOpts ? ownProp(safeOpts, 'active') : undefined;
      const rawReduced = safeOpts ? ownProp(safeOpts, 'reducedMotion') : undefined;
      const payload: StarwellBeamsPortPayload = {
        type: 'setStarwellBeams',
        ringKey: cleanKey,
        beams: cleanBeams,
        skyLight: clampFinite(skyLight, 0, 1.5, 0.85),
        active: typeof rawActive === 'boolean' ? rawActive : undefined,
        reducedMotion: typeof rawReduced === 'boolean' ? rawReduced : undefined,
      };
      try {
        port.postMessage(payload);
      } catch (err) {
        safeObsError(err, { kind: 'starwell-beams.bridge.send' });
      }
    },
    setReducedMotion(reduced) {
      if (closed) return;
      try {
        port.postMessage({ type: 'setReducedMotion', reducedMotion: Boolean(reduced) });
      } catch (err) {
        safeObsError(err, { kind: 'starwell-beams.bridge.reduced-motion' });
      }
    },
    clear(key) {
      if (closed) return;
      const cleanKey = sanitizeRingKey(key);
      try {
        port.postMessage({ type: 'clear', ...(cleanKey ? { ringKey: cleanKey } : {}) });
      } catch (err) {
        safeObsError(err, { kind: 'starwell-beams.bridge.clear' });
      }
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

/**
 * Auto-discovered by `apps/web/src/workers/render-bridges.ts`.
 * Routes Starwell beam payloads from main thread -> `StarwellBeamsPass`.
 */
export function attachStarwellBeamsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBaseHooks: RenderWorkerHooks = isPlainRecord(baseHooks)
    ? (baseHooks as RenderWorkerHooks)
    : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly beams: readonly StarwellBeamSpawnInput[];
    readonly skyLight: number;
    readonly active: boolean;
  } | null = null;
  let takers: StarwellBeamsPassTaker[] = [];

  const pushToTakers = (
    beams: readonly StarwellBeamSpawnInput[],
    skyLight: number,
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (const taker of takers) {
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setSkyLight?.(skyLight);
        taker.setActive?.(active);
        taker.setBeams(beams);
      } catch (err) {
        safeObsError(err, { kind: 'render.starwell-beams.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(
        latestBatch.beams,
        latestBatch.skyLight,
        latestBatch.active,
        latestReducedMotion,
      );
    } else {
      pushToTakers([], 0, false, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const msg = ev?.data;
    if (!isPlainRecord(msg)) return;
    const type = ownProp(msg, 'type');

    if (type === 'setReducedMotion') {
      const rawReduced = ownProp(msg, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        latestReducedMotion = rawReduced;
        for (const taker of takers) {
          try {
            taker.setReducedMotion?.(latestReducedMotion);
          } catch {
            // Isolate failing taker updates.
          }
        }
      }
      return;
    }

    if (type === 'clear') {
      const rawKey = ownProp(msg, 'ringKey');
      if (rawKey !== undefined && typeof rawKey !== 'string') return;
      if (typeof rawKey !== 'string' || latestBatch?.ringKey === rawKey) {
        latestBatch = null;
      }
      if (typeof rawKey !== 'string' || activeRingKey === null || rawKey === activeRingKey) {
        pushToTakers([], 0, false, latestReducedMotion);
      }
      return;
    }

    if (type === 'setStarwellBeams') {
      const cleanKey = sanitizeRingKey(ownProp(msg, 'ringKey'));
      const rawBeams = ownProp(msg, 'beams');
      if (!cleanKey || !Array.isArray(rawBeams)) return;
      if (activeRingKey !== null && cleanKey !== activeRingKey) return;
      const rawList = rawBeams.slice(0, STARWELL_BEAMS_MAX_BRIDGE_ITEMS);
      const cleanBeams: StarwellBeamSpawnInput[] = [];
      for (const item of rawList) {
        const clean = sanitizeStarwellBeam(item);
        if (clean) cleanBeams.push(clean);
      }
      const cleanSky = clampFinite(ownProp(msg, 'skyLight'), 0, 1.5, 0.85);
      const cleanActive = ownProp(msg, 'active') !== false;
      const rawReduced = ownProp(msg, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        latestReducedMotion = rawReduced;
      }
      latestBatch = {
        ringKey: cleanKey,
        beams: cleanBeams,
        skyLight: cleanSky,
        active: cleanActive,
      };
      pushToTakers(cleanBeams, cleanSky, cleanActive, latestReducedMotion);
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
        activePort.close?.();
      } catch {
        // Ignore teardown errors.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore closed/stubbed ports.
    }
  };

  if (scope && typeof scope.addEventListener === 'function') {
    scope.addEventListener('message', (ev: MessageEvent) => {
      if (isStarwellPortMessage(ev?.data)) {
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
              safeObsError(err, { kind: 'render.starwell-beams.base-init' });
            }
          },
        }
      : {}),
    onRing(spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      replayActive();
      try {
        baseOnRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.starwell-beams.base-ring' });
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesStarwellBeams) : [];
      replayActive();
      try {
        baseOnPasses?.(passes, spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.starwell-beams.base-passes' });
      }
    },
  };
}

export default attachStarwellBeamsRenderBridge;
