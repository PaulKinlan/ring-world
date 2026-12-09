// Main-thread <-> Render-worker MessagePort bridge for `?flags=starwell-beams` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachStarwellBeamsRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { StarwellBeamKind, StarwellBeamSpawnInput } from './shafts.ts';

export const STARWELL_BEAMS_MAX_BRIDGE_ITEMS = 12;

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

function safeRingKey(spec: RingSpec): RingKey | null {
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function sanitizeBeam(raw: unknown): StarwellBeamSpawnInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Partial<StarwellBeamSpawnInput>;
  const pos = b.pos;
  if (!pos || typeof pos !== 'object') return null;
  if (
    typeof pos.ts0 !== 'number' ||
    !Number.isFinite(pos.ts0) ||
    typeof pos.s !== 'number' ||
    !Number.isFinite(pos.s) ||
    typeof pos.u !== 'number' ||
    !Number.isFinite(pos.u) ||
    typeof pos.h !== 'number' ||
    !Number.isFinite(pos.h)
  ) {
    return null;
  }
  const kind: StarwellBeamKind =
    typeof b.kind === 'string' && Object.hasOwn(VALID_KINDS, b.kind)
      ? (b.kind as StarwellBeamKind)
      : 'skylight';

  return {
    pos: {
      ts0: Math.trunc(pos.ts0),
      s: pos.s === 0 ? 0 : pos.s,
      u: clampFinite(pos.u, -500_000, 500_000, 0),
      h: clampFinite(pos.h, -5000, 12000, 0),
    },
    radiusM: clampFinite(b.radiusM, 4, 240, 24),
    heightM: clampFinite(b.heightM, 20, 4500, 640),
    intensity: clampFinite(b.intensity, 0, 1.5, 0.8),
    kind,
    phaseOffset: clampFinite(b.phaseOffset, 0, 1, 0),
  };
}

function isStarwellPortMessage(data: unknown): data is StarwellBeamsPortMessage {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as Partial<StarwellBeamsPortMessage>).__arcwardStarwellBeamsPort === true &&
    typeof (data as Partial<StarwellBeamsPortMessage>).port === 'object' &&
    (data as Partial<StarwellBeamsPortMessage>).port !== null &&
    typeof (data as Partial<StarwellBeamsPortMessage>).port?.postMessage === 'function'
  );
}

export function createStarwellBeamsSender(port: MessagePort): StarwellBeamsSender {
  let closed = false;
  return {
    send(key, beams, skyLight, opts) {
      if (closed) return;
      const list = Array.isArray(beams) ? beams.slice(0, STARWELL_BEAMS_MAX_BRIDGE_ITEMS) : [];
      const payload: StarwellBeamsPortPayload = {
        type: 'setStarwellBeams',
        ringKey: key,
        beams: list,
        skyLight: clampFinite(skyLight, 0, 1.5, 0.85),
        active: opts?.active,
        reducedMotion: opts?.reducedMotion,
      };
      try {
        port.postMessage(payload);
      } catch (err) {
        obs.error(err, { kind: 'starwell-beams.bridge.send' });
      }
    },
    setReducedMotion(reduced) {
      if (closed) return;
      try {
        port.postMessage({ type: 'setReducedMotion', reducedMotion: Boolean(reduced) });
      } catch (err) {
        obs.error(err, { kind: 'starwell-beams.bridge.reduced-motion' });
      }
    },
    clear(key) {
      if (closed) return;
      try {
        port.postMessage({ type: 'clear', ringKey: key });
      } catch (err) {
        obs.error(err, { kind: 'starwell-beams.bridge.clear' });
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
        obs.error(err, { kind: 'render.starwell-beams.set' });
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
    const msg = ev?.data as Partial<StarwellBeamsPortPayload> | null | undefined;
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;

    if (msg.type === 'setReducedMotion') {
      if (typeof msg.reducedMotion === 'boolean') {
        latestReducedMotion = msg.reducedMotion;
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

    if (msg.type === 'clear') {
      if (typeof msg.ringKey !== 'string' || latestBatch?.ringKey === msg.ringKey) {
        latestBatch = null;
      }
      if (
        typeof msg.ringKey !== 'string' ||
        activeRingKey === null ||
        msg.ringKey === activeRingKey
      ) {
        pushToTakers([], 0, false, latestReducedMotion);
      }
      return;
    }

    if (
      msg.type === 'setStarwellBeams' &&
      typeof msg.ringKey === 'string' &&
      msg.ringKey.length > 0 &&
      Array.isArray(msg.beams)
    ) {
      if (activeRingKey !== null && msg.ringKey !== activeRingKey) return;
      const rawList = msg.beams.slice(0, STARWELL_BEAMS_MAX_BRIDGE_ITEMS);
      const cleanBeams: StarwellBeamSpawnInput[] = [];
      for (const item of rawList) {
        const clean = sanitizeBeam(item);
        if (clean) cleanBeams.push(clean);
      }
      const cleanSky = clampFinite(msg.skyLight, 0, 1.5, 0.85);
      const cleanActive = msg.active !== false;
      if (typeof msg.reducedMotion === 'boolean') {
        latestReducedMotion = msg.reducedMotion;
      }
      latestBatch = {
        ringKey: msg.ringKey as RingKey,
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

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (isStarwellPortMessage(ev?.data)) {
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
      replayActive();
      baseOnRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesStarwellBeams) : [];
      replayActive();
      baseOnPasses?.(passes, spec);
    },
  };
}

export default attachStarwellBeamsRenderBridge;
