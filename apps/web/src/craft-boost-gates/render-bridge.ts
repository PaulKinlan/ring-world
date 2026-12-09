// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=craft-boost-gates`:
// Streams active valley boost-gate courses directly into CraftBoostGatesPass without
// modifying `@arcward/core` or `apps/web/src/workers/render.ts`.
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export type BoostGateState = 'upcoming' | 'next' | 'cleared';

export interface BoostGateRenderInput {
  readonly id?: number;
  readonly pos: RingPos;
  readonly radiusM?: number;
  readonly fwdS?: number;
  readonly fwdU?: number;
  readonly state?: BoostGateState;
}

export const CRAFT_BOOST_GATES_MAX_BRIDGE_ITEMS = 32;

export interface CraftBoostGatesPortMessage {
  readonly __arcwardCraftBoostGatesPort: true;
  readonly port: MessagePort;
}

export type CraftBoostGatesPortPayload =
  | {
      readonly type: 'setGates';
      readonly ringKey: RingKey;
      readonly gates: readonly BoostGateRenderInput[];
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

export interface CraftBoostGatesPassTaker {
  setBoostGates(gates: readonly BoostGateRenderInput[]): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface CraftBoostGatesSender {
  send(
    ringKey: RingKey,
    gates: readonly BoostGateRenderInput[],
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesCraftBoostGates = (pass: RenderPass): pass is RenderPass & CraftBoostGatesPassTaker =>
  typeof (pass as Partial<CraftBoostGatesPassTaker>).setBoostGates === 'function';

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(lo, Math.min(hi, value));
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object') return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

/** Sanitizes an incoming `BoostGateRenderInput` from a transferred MessagePort payload. */
export function sanitizeBoostGateItem(raw: unknown): BoostGateRenderInput | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawPos = rec.pos as Record<string, unknown> | null | undefined;
  if (typeof rawPos !== 'object' || rawPos === null || Array.isArray(rawPos)) return null;
  const ts0 = rawPos.ts0;
  const s = rawPos.s;
  const u = rawPos.u;
  const h = rawPos.h;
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
  const state: BoostGateState =
    rec.state === 'next' || rec.state === 'cleared' ? rec.state : 'upcoming';
  const radiusM = clampFinite(rec.radiusM, 4, 80, 18);
  const fwdS = clampFinite(rec.fwdS, -1, 1, 1);
  const fwdU = clampFinite(rec.fwdU, -1, 1, 0);
  const id = typeof rec.id === 'number' && Number.isInteger(rec.id) ? rec.id : undefined;

  return {
    ...(id !== undefined ? { id } : {}),
    pos: { ts0, s, u, h },
    radiusM,
    fwdS,
    fwdU,
    state,
  };
}

export function sanitizeBoostGateItems(raw: unknown): BoostGateRenderInput[] {
  if (!Array.isArray(raw)) return [];
  const out: BoostGateRenderInput[] = [];
  for (let i = 0; i < raw.length && out.length < CRAFT_BOOST_GATES_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeBoostGateItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachCraftBoostGatesRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly gates: readonly BoostGateRenderInput[];
    readonly active: boolean;
  } | null = null;
  let takers: CraftBoostGatesPassTaker[] = [];

  const pushToTakers = (
    gates: readonly BoostGateRenderInput[],
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setActive?.(active);
        taker.setBoostGates(gates);
      } catch (err) {
        obs.error(err, { kind: 'render.craft-boost-gates.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch.gates, latestBatch.active, latestReducedMotion);
    } else {
      pushToTakers([], false, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<CraftBoostGatesPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'clear') {
      const targetKey = data.ringKey;
      if (targetKey !== undefined && typeof targetKey !== 'string') return;
      if (targetKey === undefined || latestBatch?.ringKey === targetKey) {
        latestBatch = null;
      }
      if (targetKey === undefined || activeRingKey === null || targetKey === activeRingKey) {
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
      data.type === 'setGates' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0 &&
      Array.isArray(data.gates)
    ) {
      const cleanGates = sanitizeBoostGateItems(data.gates);
      const cleanActive = data.active !== false;
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
      }
      latestBatch = {
        ringKey: data.ringKey,
        gates: cleanGates,
        active: cleanActive,
      };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(cleanGates, cleanActive, latestReducedMotion);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort && activePort !== port) {
      try {
        activePort.removeEventListener('message', onPortMessage);
        activePort.close?.();
      } catch {
        // Ignore teardown errors on already-closed ports.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore closed/stubbed ports cleanly.
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev?.data as Partial<CraftBoostGatesPortMessage> | null | undefined;
    if (
      msg &&
      typeof msg === 'object' &&
      !Array.isArray(msg) &&
      msg.__arcwardCraftBoostGatesPort === true &&
      msg.port &&
      typeof (msg.port as Partial<MessagePort>).addEventListener === 'function'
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
      takers = Array.isArray(passes) ? passes.filter(takesCraftBoostGates) : [];
      replayActive();
      baseOnPasses?.(passes, spec);
    },
  };
}

/** Creates a main-thread sender posting sanitized payloads over the transferred MessagePort. */
export function createCraftBoostGatesSender(
  port: MessagePort | null | undefined,
): CraftBoostGatesSender {
  let closed = false;
  const post = (payload: CraftBoostGatesPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, gates, opts) {
      post({
        type: 'setGates',
        ringKey: key,
        gates,
        ...(opts?.active !== undefined ? { active: opts.active } : {}),
        ...(opts?.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      post(key ? { type: 'clear', ringKey: key } : { type: 'clear' });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port?.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}
