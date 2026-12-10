// Main-thread <-> Render-worker MessagePort bridge for `?flags=chord-arc` (Lens 2 #4a).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachChordArcRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const CHORD_ARC_MAX_BRIDGE_POINTS = 64;
export const CHORD_ARC_PORT_KEY = '__arcwardChordArcPort';
export const MAX_CHORD_ARC_RING_KEY_CHARS = 256;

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

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

function sanitizeRingPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const ts0 = ownProp<unknown>(p, 'ts0');
  const s = ownProp<unknown>(p, 's');
  const u = ownProp<unknown>(p, 'u');
  const h = ownProp<unknown>(p, 'h');
  if (
    typeof ts0 !== 'number' ||
    typeof s !== 'number' ||
    typeof u !== 'number' ||
    typeof h !== 'number' ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return {
    ts0: ts0 === 0 ? 0 : ts0,
    s: s === 0 ? 0 : s,
    u: u === 0 ? 0 : u,
    h: h === 0 ? 0 : h,
  };
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

export function isChordArcPortMessage(raw: unknown): raw is ChordArcPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const port = ownProp<unknown>(rec, 'port');
  return (
    Object.hasOwn(rec, CHORD_ARC_PORT_KEY) &&
    rec[CHORD_ARC_PORT_KEY] === true &&
    !!port &&
    typeof port === 'object' &&
    (typeof (port as Partial<MessagePort>).addEventListener === 'function' || 'onmessage' in port)
  );
}

export function sanitizeChordArcPayload(raw: unknown): ChordArcRenderPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawPoints = ownProp<unknown>(rec, 'points');
  if (!Array.isArray(rawPoints)) return null;

  const points: ChordArcPointPayload[] = [];
  const cap = Math.min(rawPoints.length, CHORD_ARC_MAX_BRIDGE_POINTS);
  for (let i = 0; i < cap; i++) {
    const pt = rawPoints[i];
    if (!pt || typeof pt !== 'object' || Array.isArray(pt)) continue;
    const ptRec = pt as Record<string, unknown>;
    const pos = sanitizeRingPos(ownProp<unknown>(ptRec, 'pos'));
    if (!pos) continue;
    points.push({
      pos,
      tNorm: clampFinite(ownProp<unknown>(ptRec, 'tNorm'), 0, 1, cap > 1 ? i / (cap - 1) : 0),
      effectiveG: clampFinite(ownProp<unknown>(ptRec, 'effectiveG'), 0, 4, 0.5),
    });
  }
  if (points.length < 2) return null;

  const rawPhase = ownProp<unknown>(rec, 'phase');
  const phase: ChordArcPhase =
    typeof rawPhase === 'string' && Object.hasOwn(VALID_PHASES, rawPhase)
      ? (rawPhase as ChordArcPhase)
      : 'preview';

  return {
    points,
    apexPos: sanitizeRingPos(ownProp<unknown>(rec, 'apexPos')),
    targetPos: sanitizeRingPos(ownProp<unknown>(rec, 'targetPos')),
    airTopM: clampFinite(ownProp<unknown>(rec, 'airTopM'), 1_000, 2_000_000, 120_000),
    apexAltM: clampFinite(ownProp<unknown>(rec, 'apexAltM'), 0, 1e12, 0),
    progressNorm: clampFinite(ownProp<unknown>(rec, 'progressNorm'), 0, 1, 0),
    phase,
    intensity: clampFinite(ownProp<unknown>(rec, 'intensity'), 0, 2, 1),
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
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const rec = raw as Record<string, unknown>;
    const msgType = ownProp<unknown>(rec, 'type');

    if (msgType === 'clear') {
      const targetKey = ownProp<unknown>(rec, 'ringKey');
      if (targetKey !== undefined && typeof targetKey !== 'string') return;
      if (!targetKey || targetKey === latestRingKey || targetKey === currentRingKey) {
        latestArc = null;
        latestRingKey = null;
        pushToTakers();
      }
      return;
    }

    if (msgType === 'setActive') {
      const nextActive = ownProp<unknown>(rec, 'active');
      if (typeof nextActive === 'boolean') {
        latestActive = nextActive;
        pushToTakers();
      }
      return;
    }

    if (msgType === 'setReducedMotion') {
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm === 'boolean') {
        latestReducedMotion = nextRm;
        pushToTakers();
      }
      return;
    }

    if (msgType === 'setArc') {
      const nextKey = ownProp<unknown>(rec, 'ringKey');
      if (
        typeof nextKey !== 'string' ||
        nextKey.length === 0 ||
        nextKey.length > MAX_CHORD_ARC_RING_KEY_CHARS
      ) {
        return;
      }
      const sanitized = sanitizeChordArcPayload(ownProp<unknown>(rec, 'arc'));
      latestRingKey = nextKey;
      latestArc = sanitized;
      const nextActive = ownProp<unknown>(rec, 'active');
      if (typeof nextActive === 'boolean') latestActive = nextActive;
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm === 'boolean') latestReducedMotion = nextRm;
      pushToTakers();
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener?.('message', onPortMessage);
        activePort.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    try {
      if (typeof port.addEventListener === 'function') {
        port.addEventListener('message', onPortMessage);
        port.start?.();
      } else {
        port.onmessage = onPortMessage;
      }
    } catch {
      // Ignore closed/stubbed ports.
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (isChordArcPortMessage(ev?.data)) {
        bindPort(ev.data.port);
      }
    });
  } catch {
    // Isolate non-standard worker scopes.
  }

  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  const baseOnInit = typeof safeHooks.onInit === 'function' ? safeHooks.onInit : undefined;
  const baseOnRing = typeof safeHooks.onRing === 'function' ? safeHooks.onRing : undefined;
  const baseOnPasses = typeof safeHooks.onPasses === 'function' ? safeHooks.onPasses : undefined;

  return {
    ...safeHooks,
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
  port: Pick<MessagePort, 'postMessage' | 'close'> | null | undefined,
): ChordArcSender {
  let closed = false;
  const post = (payload: ChordArcPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, arc, opts) {
      if (
        typeof key !== 'string' ||
        key.length === 0 ||
        key.length > MAX_CHORD_ARC_RING_KEY_CHARS
      ) {
        return;
      }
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
        port?.close();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}
