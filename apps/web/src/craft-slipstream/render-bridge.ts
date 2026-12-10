// Main-thread <-> Render-worker MessagePort bridge for `?flags=craft-slipstream` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachCraftSlipstreamRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const CRAFT_SLIPSTREAM_MAX_BRIDGE_ITEMS = 16;
export const MAX_CRAFT_SLIPSTREAM_RING_KEY_CHARS = 256;

export type SlipstreamCraftTier = 'none' | 'suit' | 'flycycle' | 'ship';

export interface SlipstreamNodeRenderInput {
  readonly pos: RingPos;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  readonly rollRad: number;
  readonly widthM: number;
  readonly lengthM: number;
  readonly intensity: number;
  readonly boostFactor: number;
}

export interface SlipstreamCraftInput {
  readonly tier: SlipstreamCraftTier;
  readonly speedMps: number;
  readonly boostActive: boolean;
}

const VALID_TIERS: Readonly<Record<SlipstreamCraftTier, true>> = {
  none: true,
  suit: true,
  flycycle: true,
  ship: true,
};

export interface CraftSlipstreamPortMessage {
  readonly __arcwardCraftSlipstreamPort: true;
  readonly port: MessagePort;
}

export type CraftSlipstreamPortPayload =
  | {
      readonly type: 'setSlipstream';
      readonly ringKey: RingKey;
      readonly nodes: readonly SlipstreamNodeRenderInput[];
      readonly craft: SlipstreamCraftInput;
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

export interface CraftSlipstreamPassTaker extends RenderPass {
  setNodes(nodes: readonly SlipstreamNodeRenderInput[]): void;
  setCraftState?(craft: SlipstreamCraftInput): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface CraftSlipstreamSender {
  send(
    key: RingKey,
    nodes: readonly SlipstreamNodeRenderInput[],
    craft: SlipstreamCraftInput,
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesCraftSlipstream(pass: RenderPass): pass is CraftSlipstreamPassTaker {
  const candidate = pass as Partial<CraftSlipstreamPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'craft-slipstream' && typeof candidate.setNodes === 'function'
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

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

export function isCraftSlipstreamPortMessage(raw: unknown): raw is CraftSlipstreamPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const port = ownProp<unknown>(rec, 'port');
  return (
    Object.hasOwn(rec, '__arcwardCraftSlipstreamPort') &&
    rec.__arcwardCraftSlipstreamPort === true &&
    !!port &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

export function sanitizeSlipstreamNodeItem(raw: unknown): SlipstreamNodeRenderInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawPos = ownProp<unknown>(rec, 'pos');
  if (!rawPos || typeof rawPos !== 'object' || Array.isArray(rawPos)) return null;
  const p = rawPos as Record<string, unknown>;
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
    pos: {
      ts0: ts0 === 0 ? 0 : ts0,
      s: s === 0 ? 0 : s,
      u: u === 0 ? 0 : u,
      h: h === 0 ? 0 : h,
    },
    velS: clampFinite(ownProp<unknown>(rec, 'velS'), -12_000, 12_000, 10),
    velU: clampFinite(ownProp<unknown>(rec, 'velU'), -12_000, 12_000, 0),
    velH: clampFinite(ownProp<unknown>(rec, 'velH'), -12_000, 12_000, 0),
    rollRad: clampFinite(ownProp<unknown>(rec, 'rollRad'), -1.4, 1.4, 0),
    widthM: clampFinite(ownProp<unknown>(rec, 'widthM'), 0.5, 48, 4.2),
    lengthM: clampFinite(ownProp<unknown>(rec, 'lengthM'), 4, 400, 40),
    intensity: clampFinite(ownProp<unknown>(rec, 'intensity'), 0, 1.5, 0.8),
    boostFactor: clampFinite(ownProp<unknown>(rec, 'boostFactor'), 0, 1.5, 0),
  };
}

export function sanitizeSlipstreamNodeItems(raw: unknown): readonly SlipstreamNodeRenderInput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: SlipstreamNodeRenderInput[] = [];
  for (let i = 0; i < raw.length && out.length < CRAFT_SLIPSTREAM_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeSlipstreamNodeItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

export function sanitizeSlipstreamCraft(raw: unknown): SlipstreamCraftInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { tier: 'none', speedMps: 0, boostActive: false };
  }
  const r = raw as Record<string, unknown>;
  const rawTier = ownProp<unknown>(r, 'tier');
  const tier: SlipstreamCraftTier =
    typeof rawTier === 'string' && Object.hasOwn(VALID_TIERS, rawTier)
      ? (rawTier as SlipstreamCraftTier)
      : 'none';
  return {
    tier,
    speedMps: clampFinite(ownProp<unknown>(r, 'speedMps'), 0, 12_000, 0),
    boostActive: Boolean(ownProp<unknown>(r, 'boostActive')),
  };
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachCraftSlipstreamRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly nodes: readonly SlipstreamNodeRenderInput[];
    readonly craft: SlipstreamCraftInput;
    readonly active: boolean;
  } | null = null;
  let takers: CraftSlipstreamPassTaker[] = [];

  const emptyCraft: SlipstreamCraftInput = { tier: 'none', speedMps: 0, boostActive: false };

  const pushToTakers = (
    nodes: readonly SlipstreamNodeRenderInput[],
    craft: SlipstreamCraftInput,
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setCraftState?.(craft);
        taker.setActive?.(active);
        taker.setNodes(nodes);
      } catch (err) {
        obs.error(err, { kind: 'render.craft-slipstream.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch.nodes, latestBatch.craft, latestBatch.active, latestReducedMotion);
    } else {
      pushToTakers([], emptyCraft, false, latestReducedMotion);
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
        pushToTakers([], emptyCraft, false, latestReducedMotion);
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
    const rawNodes = ownProp<unknown>(rec, 'nodes');
    if (
      msgType === 'setSlipstream' &&
      typeof nextKey === 'string' &&
      nextKey.length > 0 &&
      nextKey.length <= MAX_CRAFT_SLIPSTREAM_RING_KEY_CHARS &&
      Array.isArray(rawNodes)
    ) {
      if (activeRingKey !== null && nextKey !== activeRingKey) return;
      const cleanNodes = sanitizeSlipstreamNodeItems(rawNodes);
      const cleanCraft = sanitizeSlipstreamCraft(ownProp<unknown>(rec, 'craft'));
      const cleanActive = ownProp<unknown>(rec, 'active') !== false;
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm === 'boolean') {
        latestReducedMotion = nextRm;
      }
      latestBatch = {
        ringKey: nextKey,
        nodes: cleanNodes,
        craft: cleanCraft,
        active: cleanActive,
      };
      pushToTakers(cleanNodes, cleanCraft, cleanActive, latestReducedMotion);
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

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (isCraftSlipstreamPortMessage(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesCraftSlipstream) : [];
      replayActive();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createCraftSlipstreamSender(
  port: MessagePort | null | undefined,
): CraftSlipstreamSender {
  let closed = false;
  const post = (payload: CraftSlipstreamPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, nodes, craft, opts) {
      post({
        type: 'setSlipstream',
        ringKey: key,
        nodes,
        craft,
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
