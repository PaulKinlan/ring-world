// Main-thread <-> Render-worker MessagePort bridge for `?flags=thermal-plumes` (Refs #331, #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachThermalPlumesRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const THERMAL_PLUMES_MAX_BRIDGE_ITEMS = 12;

export type ThermalPlumeKind = 'spire' | 'cascade' | 'waterfall' | 'terminator';

export interface ThermalPlumeRenderInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly heightM: number;
  readonly peakLiftMps: number;
  readonly kind: ThermalPlumeKind;
  readonly phaseOffset?: number;
}

const VALID_KINDS: Readonly<Record<ThermalPlumeKind, true>> = {
  spire: true,
  cascade: true,
  waterfall: true,
  terminator: true,
};

export interface ThermalPlumesPortMessage {
  readonly __arcwardThermalPlumesPort: true;
  readonly port: MessagePort;
}

export type ThermalPlumesPortPayload =
  | {
      readonly type: 'setPlumes';
      readonly ringKey: RingKey;
      readonly plumes: readonly ThermalPlumeRenderInput[];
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

export interface ThermalPlumesPassTaker extends RenderPass {
  setPlumes(plumes: readonly ThermalPlumeRenderInput[]): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface ThermalPlumesSender {
  send(
    key: RingKey,
    plumes: readonly ThermalPlumeRenderInput[],
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesThermalPlumes(pass: RenderPass): pass is ThermalPlumesPassTaker {
  const candidate = pass as Partial<ThermalPlumesPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'thermal-plumes' && typeof candidate.setPlumes === 'function'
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

export function sanitizeThermalPlumeItem(raw: unknown): ThermalPlumeRenderInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<ThermalPlumeRenderInput>;
  const p = item.pos;
  if (
    !p ||
    typeof p !== 'object' ||
    Array.isArray(p) ||
    typeof p.ts0 !== 'number' ||
    typeof p.s !== 'number' ||
    typeof p.u !== 'number' ||
    typeof p.h !== 'number' ||
    !Number.isFinite(p.ts0) ||
    !Number.isFinite(p.s) ||
    !Number.isFinite(p.u) ||
    !Number.isFinite(p.h)
  ) {
    return null;
  }
  const kind: ThermalPlumeKind =
    typeof item.kind === 'string' && Object.hasOwn(VALID_KINDS, item.kind)
      ? (item.kind as ThermalPlumeKind)
      : 'spire';

  return {
    pos: {
      ts0: p.ts0 === 0 ? 0 : p.ts0,
      s: p.s === 0 ? 0 : p.s,
      u: p.u === 0 ? 0 : p.u,
      h: p.h === 0 ? 0 : p.h,
    },
    radiusM: clampFinite(item.radiusM, 4, 600, 28),
    heightM: clampFinite(item.heightM, 12, 2400, 160),
    peakLiftMps: clampFinite(item.peakLiftMps, 0, 20, 0),
    kind,
    ...(item.phaseOffset !== undefined
      ? { phaseOffset: clampFinite(item.phaseOffset, 0, 1, 0) }
      : {}),
  };
}

export function sanitizeThermalPlumeItems(raw: unknown): readonly ThermalPlumeRenderInput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: ThermalPlumeRenderInput[] = [];
  for (let i = 0; i < raw.length && out.length < THERMAL_PLUMES_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeThermalPlumeItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachThermalPlumesRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly plumes: readonly ThermalPlumeRenderInput[];
    readonly active: boolean;
  } | null = null;
  let takers: ThermalPlumesPassTaker[] = [];

  const pushToTakers = (
    plumes: readonly ThermalPlumeRenderInput[],
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setActive?.(active);
        taker.setPlumes(plumes);
      } catch (err) {
        obs.error(err, { kind: 'render.thermal-plumes.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch.plumes, latestBatch.active, latestReducedMotion);
    } else {
      pushToTakers([], false, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<ThermalPlumesPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'clear') {
      if (typeof data.ringKey !== 'string' || latestBatch?.ringKey === data.ringKey) {
        latestBatch = null;
      }
      if (
        typeof data.ringKey !== 'string' ||
        activeRingKey === null ||
        data.ringKey === activeRingKey
      ) {
        pushToTakers([], false, latestReducedMotion);
      }
      return;
    }
    if (data.type === 'setReducedMotion') {
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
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
    if (
      data.type === 'setPlumes' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0 &&
      Array.isArray(data.plumes)
    ) {
      const cleanPlumes = sanitizeThermalPlumeItems(data.plumes);
      const cleanActive = data.active !== false;
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
      }
      latestBatch = {
        ringKey: data.ringKey,
        plumes: cleanPlumes,
        active: cleanActive,
      };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(cleanPlumes, cleanActive, latestReducedMotion);
      }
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
    const msg = ev?.data as Partial<ThermalPlumesPortMessage> | null | undefined;
    if (
      msg &&
      typeof msg === 'object' &&
      !Array.isArray(msg) &&
      Object.hasOwn(msg, '__arcwardThermalPlumesPort') &&
      msg.__arcwardThermalPlumesPort === true &&
      msg.port &&
      typeof (msg.port as MessagePort).addEventListener === 'function'
    ) {
      bindPort(msg.port);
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
      takers = Array.isArray(passes) ? passes.filter(takesThermalPlumes) : [];
      replayActive();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createThermalPlumesSender(
  port: MessagePort | null | undefined,
): ThermalPlumesSender {
  let closed = false;
  const post = (payload: ThermalPlumesPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, plumes, opts) {
      post({
        type: 'setPlumes',
        ringKey: key,
        plumes,
        active: opts?.active ?? true,
        ...(opts?.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
      });
    },
    setReducedMotion(reduced) {
      post({ type: 'setReducedMotion', reducedMotion: reduced });
    },
    clear(key) {
      post({ type: 'clear', ...(key ? { ringKey: key } : {}) });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port?.close();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}
