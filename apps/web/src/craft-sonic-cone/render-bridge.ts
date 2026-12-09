// Main-thread <-> Render-worker MessagePort bridge for `?flags=craft-sonic-cone` (Refs #2787).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachCraftSonicConeRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const CRAFT_SONIC_CONE_PORT_KEY = '__arcwardCraftSonicConePort';

export type SonicConeBridgeTier = 'none' | 'suit' | 'flycycle' | 'ship';

export interface SonicConeCraftBridgeInput {
  readonly tier: SonicConeBridgeTier;
  readonly pos: RingPos;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  readonly speedMps?: number;
  readonly rollRad?: number;
  readonly boostIntensity: number;
  readonly craftScaleM?: number;
}

const VALID_TIERS: Readonly<Record<SonicConeBridgeTier, true>> = {
  none: true,
  suit: true,
  flycycle: true,
  ship: true,
};

export interface CraftSonicConePortMessage {
  readonly __arcwardCraftSonicConePort: true;
  readonly port: MessagePort;
}

export type CraftSonicConePortPayload =
  | {
      readonly type: 'setSonicCone';
      readonly ringKey: RingKey;
      readonly craft: SonicConeCraftBridgeInput;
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

export interface CraftSonicConePassTaker extends RenderPass {
  setCraftState(craft: Readonly<SonicConeCraftBridgeInput> | null | undefined): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface CraftSonicConeSender {
  send(
    key: RingKey,
    craft: SonicConeCraftBridgeInput,
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

const DORMANT_CRAFT: SonicConeCraftBridgeInput = {
  tier: 'none',
  pos: { ts0: 0, s: 0, u: 0, h: 0 },
  velS: 0,
  velU: 0,
  velH: 0,
  speedMps: 0,
  rollRad: 0,
  boostIntensity: 0,
};

function takesCraftSonicCone(pass: RenderPass): pass is CraftSonicConePassTaker {
  const candidate = pass as Partial<CraftSonicConePassTaker> | null | undefined;
  return (
    !!candidate &&
    candidate.name === 'craft-sonic-cone' &&
    typeof candidate.setCraftState === 'function'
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

/** Validates and normalizes incoming craft state before handing it to `CraftSonicConePass`. */
export function sanitizeSonicConeCraft(raw: unknown): SonicConeCraftBridgeInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DORMANT_CRAFT;
  const item = raw as Partial<SonicConeCraftBridgeInput>;
  const tier: SonicConeBridgeTier =
    typeof item.tier === 'string' && Object.hasOwn(VALID_TIERS, item.tier)
      ? (item.tier as SonicConeBridgeTier)
      : 'none';
  const p = item.pos;
  if (
    tier === 'none' ||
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
    return DORMANT_CRAFT;
  }

  return {
    tier,
    pos: {
      ts0: p.ts0 === 0 ? 0 : p.ts0,
      s: p.s === 0 ? 0 : p.s,
      u: p.u === 0 ? 0 : p.u,
      h: p.h === 0 ? 0 : p.h,
    },
    velS: clampFinite(item.velS, -12_000, 12_000, 0),
    velU: clampFinite(item.velU, -12_000, 12_000, 0),
    velH: clampFinite(item.velH, -12_000, 12_000, 0),
    ...(item.speedMps !== undefined ? { speedMps: clampFinite(item.speedMps, 0, 12_000, 0) } : {}),
    ...(item.rollRad !== undefined ? { rollRad: clampFinite(item.rollRad, -1.5, 1.5, 0) } : {}),
    boostIntensity: clampFinite(item.boostIntensity, 0, 1.5, 0),
    ...(item.craftScaleM !== undefined
      ? { craftScaleM: clampFinite(item.craftScaleM, 0.4, 8.0, tier === 'ship' ? 2.2 : 1.0) }
      : {}),
  };
}

function isCraftSonicConePortMsg(raw: unknown): raw is CraftSonicConePortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<CraftSonicConePortMessage>;
  return (
    Object.hasOwn(candidate, CRAFT_SONIC_CONE_PORT_KEY) &&
    candidate.__arcwardCraftSonicConePort === true &&
    !!candidate.port &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachCraftSonicConeRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly craft: SonicConeCraftBridgeInput;
    readonly active: boolean;
  } | null = null;
  let takers: CraftSonicConePassTaker[] = [];

  const pushToTakers = (
    craft: SonicConeCraftBridgeInput,
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setActive?.(active);
        taker.setCraftState(craft);
      } catch (err) {
        obs.error(err, { kind: 'render.craft_sonic_cone.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch.craft, latestBatch.active, latestReducedMotion);
    } else {
      pushToTakers(DORMANT_CRAFT, false, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent<unknown>): void => {
    const data = ev?.data as Partial<CraftSonicConePortPayload> | null | undefined;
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
        pushToTakers(DORMANT_CRAFT, false, latestReducedMotion);
      }
      return;
    }
    if (data.type === 'setReducedMotion') {
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
        for (let i = 0; i < takers.length; i++) {
          try {
            takers[i]?.setReducedMotion?.(latestReducedMotion);
          } catch {
            // Isolate failing taker updates.
          }
        }
      }
      return;
    }
    if (
      data.type === 'setSonicCone' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0
    ) {
      if (activeRingKey !== null && data.ringKey !== activeRingKey) return;
      const cleanCraft = sanitizeSonicConeCraft(data.craft);
      const cleanActive = data.active !== false && cleanCraft.tier !== 'none';
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
      }
      latestBatch = {
        ringKey: data.ringKey,
        craft: cleanCraft,
        active: cleanActive,
      };
      pushToTakers(cleanCraft, cleanActive, latestReducedMotion);
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
        activePort.close?.();
      } catch {
        // Ignore teardown errors on stale ports.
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

  scope.addEventListener('message', (ev: MessageEvent<unknown>) => {
    if (isCraftSonicConePortMsg(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesCraftSonicCone) : [];
      replayActive();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createCraftSonicConeSender(
  port: MessagePort | null | undefined,
): CraftSonicConeSender {
  let closed = false;
  const post = (payload: CraftSonicConePortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, craft, opts) {
      if (!key) return;
      post({
        type: 'setSonicCone',
        ringKey: key,
        craft,
        active: opts?.active ?? craft.tier !== 'none',
        ...(opts?.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
      });
    },
    setReducedMotion(reduced) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reduced) });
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

export { attachCraftSonicConeRenderBridge as attachRenderBridge };
