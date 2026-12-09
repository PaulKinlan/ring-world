// Main-thread <-> Render-worker MessagePort bridge for `?flags=craft-slipstream` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachCraftSlipstreamRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const CRAFT_SLIPSTREAM_MAX_BRIDGE_ITEMS = 16;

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

export function sanitizeSlipstreamNodeItem(raw: unknown): SlipstreamNodeRenderInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<SlipstreamNodeRenderInput>;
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
  return {
    pos: {
      ts0: p.ts0 === 0 ? 0 : p.ts0,
      s: p.s === 0 ? 0 : p.s,
      u: p.u === 0 ? 0 : p.u,
      h: p.h === 0 ? 0 : p.h,
    },
    velS: clampFinite(item.velS, -12_000, 12_000, 10),
    velU: clampFinite(item.velU, -12_000, 12_000, 0),
    velH: clampFinite(item.velH, -12_000, 12_000, 0),
    rollRad: clampFinite(item.rollRad, -1.4, 1.4, 0),
    widthM: clampFinite(item.widthM, 0.5, 48, 4.2),
    lengthM: clampFinite(item.lengthM, 4, 400, 40),
    intensity: clampFinite(item.intensity, 0, 1.5, 0.8),
    boostFactor: clampFinite(item.boostFactor, 0, 1.5, 0),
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
  const r = raw as Partial<SlipstreamCraftInput>;
  const tier: SlipstreamCraftTier =
    typeof r.tier === 'string' && Object.hasOwn(VALID_TIERS, r.tier)
      ? (r.tier as SlipstreamCraftTier)
      : 'none';
  return {
    tier,
    speedMps: clampFinite(r.speedMps, 0, 12_000, 0),
    boostActive: Boolean(r.boostActive),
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
    const data = ev?.data as Partial<CraftSlipstreamPortPayload> | null | undefined;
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
        pushToTakers([], emptyCraft, false, latestReducedMotion);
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
      data.type === 'setSlipstream' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0 &&
      Array.isArray(data.nodes)
    ) {
      if (activeRingKey !== null && data.ringKey !== activeRingKey) return;
      const cleanNodes = sanitizeSlipstreamNodeItems(data.nodes);
      const cleanCraft = sanitizeSlipstreamCraft(data.craft);
      const cleanActive = data.active !== false;
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
      }
      latestBatch = {
        ringKey: data.ringKey,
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

  scope.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev?.data as Partial<CraftSlipstreamPortMessage> | null | undefined;
    if (
      msg &&
      typeof msg === 'object' &&
      !Array.isArray(msg) &&
      Object.hasOwn(msg, '__arcwardCraftSlipstreamPort') &&
      msg.__arcwardCraftSlipstreamPort === true &&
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
