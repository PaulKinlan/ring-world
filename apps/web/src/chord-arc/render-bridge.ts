// Main-thread <-> Render-worker MessagePort bridge for `?flags=chord-arc` (Lens 2 #4a).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachChordArcRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const CHORD_ARC_MAX_BRIDGE_POINTS = 64;

export type ChordArcPhase = 'preview' | 'pulse-climb' | 'ballistic-coast' | 'reentry-flare';

export interface ChordArcPointPayload {
  readonly pos: RingPos;
  readonly tNorm: number;
  readonly effectiveG?: number;
}

export interface ChordArcRenderPayload {
  readonly points: readonly ChordArcPointPayload[];
  readonly apexPos?: RingPos | null;
  readonly targetPos?: RingPos | null;
  readonly airTopM?: number;
  readonly apexAltM?: number;
  readonly progressNorm?: number;
  readonly phase?: ChordArcPhase;
  readonly intensity?: number;
}

export interface ChordArcPortMessage {
  readonly __arcwardChordArcPort: true;
  readonly port: MessagePort;
}

export type ChordArcPortPayload =
  | {
      readonly type: 'setArc';
      readonly ringKey: RingKey;
      readonly arc: ChordArcRenderPayload;
      readonly active?: boolean;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'setActive';
      readonly active: boolean;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface ChordArcPassTaker extends RenderPass {
  setArc(arc: ChordArcRenderPayload | null): void;
  clearArc?(): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface ChordArcSender {
  send(
    key: RingKey,
    arc: ChordArcRenderPayload,
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setActive(active: boolean): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

const VALID_PHASES: Readonly<Record<ChordArcPhase, true>> = {
  preview: true,
  'pulse-climb': true,
  'ballistic-coast': true,
  'reentry-flare': true,
};

function takesChordArc(pass: RenderPass): pass is ChordArcPassTaker {
  const candidate = pass as Partial<ChordArcPassTaker> | null | undefined;
  return !!candidate && candidate.name === 'chord-arc' && typeof candidate.setArc === 'function';
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function sanitizeRingPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Partial<RingPos>;
  if (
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
  return { ts0: p.ts0, s: p.s, u: p.u, h: p.h };
}

function safeRingKey(spec: RingSpec): RingKey | null {
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

export function sanitizeChordArcPayload(raw: unknown): ChordArcRenderPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<ChordArcRenderPayload>;
  if (!Array.isArray(item.points)) return null;

  const points: ChordArcPointPayload[] = [];
  const cap = Math.min(item.points.length, CHORD_ARC_MAX_BRIDGE_POINTS);
  for (let i = 0; i < cap; i++) {
    const pt = item.points[i] as Partial<ChordArcPointPayload> | null | undefined;
    if (!pt || typeof pt !== 'object') continue;
    const pos = sanitizeRingPos(pt.pos);
    if (!pos) continue;
    points.push({
      pos,
      tNorm: clampFinite(pt.tNorm, 0, 1, cap > 1 ? i / (cap - 1) : 0),
      effectiveG: clampFinite(pt.effectiveG, 0, 4, 0.5),
    });
  }
  if (points.length < 2) return null;

  const phase: ChordArcPhase =
    typeof item.phase === 'string' && Object.hasOwn(VALID_PHASES, item.phase)
      ? (item.phase as ChordArcPhase)
      : 'preview';

  return {
    points,
    apexPos: sanitizeRingPos(item.apexPos),
    targetPos: sanitizeRingPos(item.targetPos),
    airTopM: clampFinite(item.airTopM, 1_000, 2_000_000, 120_000),
    apexAltM: clampFinite(item.apexAltM, 0, 1e12, 0),
    progressNorm: clampFinite(item.progressNorm, 0, 1, 0),
    phase,
    intensity: clampFinite(item.intensity, 0, 2, 1),
  };
}

export function attachChordArcRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let currentRingKey: RingKey | null = null;
  let takers: ChordArcPassTaker[] = [];
  let latestArc: ChordArcRenderPayload | null = null;
  let latestRingKey: RingKey | null = null;
  let latestActive = true;
  let latestReducedMotion = false;

  const pushToTakers = (): void => {
    const matching =
      latestArc !== null && latestRingKey !== null && latestRingKey === currentRingKey;
    for (const taker of takers) {
      try {
        taker.setActive?.(latestActive);
        taker.setReducedMotion?.(latestReducedMotion);
        if (matching) {
          taker.setArc(latestArc);
        } else if (taker.clearArc) {
          taker.clearArc();
        } else {
          taker.setArc(null);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.chord-arc.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<ChordArcPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'clear') {
      if (!data.ringKey || data.ringKey === latestRingKey || data.ringKey === currentRingKey) {
        latestArc = null;
        latestRingKey = null;
        pushToTakers();
      }
      return;
    }

    if (data.type === 'setActive') {
      if (typeof data.active === 'boolean') {
        latestActive = data.active;
        pushToTakers();
      }
      return;
    }

    if (data.type === 'setReducedMotion') {
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
        pushToTakers();
      }
      return;
    }

    if (data.type === 'setArc') {
      if (typeof data.ringKey !== 'string' || data.ringKey.length === 0) return;
      const sanitized = sanitizeChordArcPayload(data.arc);
      latestRingKey = data.ringKey;
      latestArc = sanitized;
      if (typeof data.active === 'boolean') latestActive = data.active;
      if (typeof data.reducedMotion === 'boolean') latestReducedMotion = data.reducedMotion;
      pushToTakers();
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort && activePort !== port) {
      try {
        activePort.removeEventListener?.('message', onPortMessage);
        activePort.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    if (typeof port.addEventListener === 'function') {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } else {
      port.onmessage = onPortMessage;
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev?.data as Partial<ChordArcPortMessage> | null | undefined;
    if (
      msg &&
      typeof msg === 'object' &&
      Object.hasOwn(msg, '__arcwardChordArcPort') &&
      msg.__arcwardChordArcPort === true &&
      msg.port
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
      const nextKey = safeRingKey(spec);
      if (nextKey !== currentRingKey) {
        currentRingKey = nextKey;
        if (latestRingKey !== currentRingKey) {
          latestArc = null;
          latestRingKey = null;
        }
      }
      pushToTakers();
      baseOnRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      if (nextKey !== null) currentRingKey = nextKey;
      takers = Array.isArray(passes) ? passes.filter(takesChordArc) : [];
      pushToTakers();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createChordArcSender(
  port: Pick<MessagePort, 'postMessage' | 'close'>,
): ChordArcSender {
  let closed = false;
  const post = (payload: ChordArcPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore torn-down ports during navigation/teardown.
    }
  };
  return {
    send(key, arc, opts) {
      post({
        type: 'setArc',
        ringKey: key,
        arc,
        ...(opts?.active !== undefined ? { active: opts.active } : {}),
        ...(opts?.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
      });
    },
    setActive(active) {
      post({ type: 'setActive', active: Boolean(active) });
    },
    setReducedMotion(reduced) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reduced) });
    },
    clear(key) {
      post(key ? { type: 'clear', ringKey: key } : { type: 'clear' });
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
