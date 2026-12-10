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
export const MAX_CRAFT_BOOST_GATES_RING_KEY_CHARS = 256;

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
  Boolean(pass && typeof pass === 'object') &&
  typeof (pass as Partial<CraftBoostGatesPassTaker>).setBoostGates === 'function';

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

export function isCraftBoostGatesPortMessage(raw: unknown): raw is CraftBoostGatesPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const port = ownProp<unknown>(rec, 'port');
  return (
    Object.hasOwn(rec, '__arcwardCraftBoostGatesPort') &&
    rec.__arcwardCraftBoostGatesPort === true &&
    !!port &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.max(lo, Math.min(hi, value));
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

/** Sanitizes an incoming `BoostGateRenderInput` from a transferred MessagePort payload. */
export function sanitizeBoostGateItem(raw: unknown): BoostGateRenderInput | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawPos = ownProp<unknown>(rec, 'pos');
  if (typeof rawPos !== 'object' || rawPos === null || Array.isArray(rawPos)) return null;
  const p = rawPos as Record<string, unknown>;
  const ts0 = ownProp<unknown>(p, 'ts0');
  const s = ownProp<unknown>(p, 's');
  const u = ownProp<unknown>(p, 'u');
  const h = ownProp<unknown>(p, 'h');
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
  const rawState = ownProp<unknown>(rec, 'state');
  const state: BoostGateState =
    rawState === 'next' || rawState === 'cleared' ? rawState : 'upcoming';
  const radiusM = clampFinite(ownProp<unknown>(rec, 'radiusM'), 4, 80, 18);
  const fwdS = clampFinite(ownProp<unknown>(rec, 'fwdS'), -1, 1, 1);
  const fwdU = clampFinite(ownProp<unknown>(rec, 'fwdU'), -1, 1, 0);
  const rawId = ownProp<unknown>(rec, 'id');
  const id = typeof rawId === 'number' && Number.isInteger(rawId) ? rawId : undefined;

  return {
    ...(id !== undefined ? { id } : {}),
    pos: {
      ts0: ts0 === 0 ? 0 : ts0,
      s: s === 0 ? 0 : s,
      u: u === 0 ? 0 : u,
      h: h === 0 ? 0 : h,
    },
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
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const rec = raw as Record<string, unknown>;
    const msgType = ownProp<unknown>(rec, 'type');
    if (msgType === 'clear') {
      const targetKey = ownProp<unknown>(rec, 'ringKey');
      if (targetKey !== undefined && typeof targetKey !== 'string') return;
      if (targetKey === undefined || latestBatch?.ringKey === targetKey) {
        latestBatch = null;
      }
      if (targetKey === undefined || activeRingKey === null || targetKey === activeRingKey) {
        pushToTakers([], false, latestReducedMotion);
      }
      return;
    }
    if (msgType === 'setReducedMotion') {
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm === 'boolean') {
        latestReducedMotion = nextRm;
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
    const nextKey = ownProp<unknown>(rec, 'ringKey');
    const rawGates = ownProp<unknown>(rec, 'gates');
    if (
      msgType === 'setGates' &&
      typeof nextKey === 'string' &&
      nextKey.length > 0 &&
      nextKey.length <= MAX_CRAFT_BOOST_GATES_RING_KEY_CHARS &&
      Array.isArray(rawGates)
    ) {
      const cleanGates = sanitizeBoostGateItems(rawGates);
      const cleanActive = ownProp<unknown>(rec, 'active') !== false;
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm === 'boolean') {
        latestReducedMotion = nextRm;
      }
      latestBatch = {
        ringKey: nextKey,
        gates: cleanGates,
        active: cleanActive,
      };
      if (activeRingKey === null || nextKey === activeRingKey) {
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

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (isCraftBoostGatesPortMessage(ev?.data)) {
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
