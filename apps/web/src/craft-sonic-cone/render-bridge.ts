// Main-thread <-> Render-worker MessagePort bridge for `?flags=craft-sonic-cone` (Refs #2787).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachCraftSonicConeRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const CRAFT_SONIC_CONE_PORT_KEY = '__arcwardCraftSonicConePort';
export const MAX_CRAFT_SONIC_CONE_RING_KEY_CHARS = 256;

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

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

/** Validates and normalizes incoming craft state before handing it to `CraftSonicConePass`. */
export function sanitizeSonicConeCraft(raw: unknown): SonicConeCraftBridgeInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DORMANT_CRAFT;
  const rec = raw as Record<string, unknown>;
  const rawTier = ownProp<unknown>(rec, 'tier');
  const tier: SonicConeBridgeTier =
    typeof rawTier === 'string' && Object.hasOwn(VALID_TIERS, rawTier)
      ? (rawTier as SonicConeBridgeTier)
      : 'none';
  const rawPos = ownProp<unknown>(rec, 'pos');
  if (tier === 'none' || !rawPos || typeof rawPos !== 'object' || Array.isArray(rawPos)) {
    return DORMANT_CRAFT;
  }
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
    return DORMANT_CRAFT;
  }

  const rawSpeed = ownProp<unknown>(rec, 'speedMps');
  const rawRoll = ownProp<unknown>(rec, 'rollRad');
  const rawScale = ownProp<unknown>(rec, 'craftScaleM');
  return {
    tier,
    pos: {
      ts0: ts0 === 0 ? 0 : ts0,
      s: s === 0 ? 0 : s,
      u: u === 0 ? 0 : u,
      h: h === 0 ? 0 : h,
    },
    velS: clampFinite(ownProp<unknown>(rec, 'velS'), -12_000, 12_000, 0),
    velU: clampFinite(ownProp<unknown>(rec, 'velU'), -12_000, 12_000, 0),
    velH: clampFinite(ownProp<unknown>(rec, 'velH'), -12_000, 12_000, 0),
    ...(rawSpeed !== undefined ? { speedMps: clampFinite(rawSpeed, 0, 12_000, 0) } : {}),
    ...(rawRoll !== undefined ? { rollRad: clampFinite(rawRoll, -1.5, 1.5, 0) } : {}),
    boostIntensity: clampFinite(ownProp<unknown>(rec, 'boostIntensity'), 0, 1.5, 0),
    ...(rawScale !== undefined
      ? { craftScaleM: clampFinite(rawScale, 0.4, 8.0, tier === 'ship' ? 2.2 : 1.0) }
      : {}),
  };
}

export function isCraftSonicConePortMessage(raw: unknown): raw is CraftSonicConePortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const port = ownProp<unknown>(rec, 'port');
  return (
    Object.hasOwn(rec, CRAFT_SONIC_CONE_PORT_KEY) &&
    rec[CRAFT_SONIC_CONE_PORT_KEY] === true &&
    !!port &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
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
        pushToTakers(DORMANT_CRAFT, false, latestReducedMotion);
      }
      return;
    }
    if (msgType === 'setReducedMotion') {
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm === 'boolean') {
        latestReducedMotion = nextRm;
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
    const nextKey = ownProp<unknown>(rec, 'ringKey');
    if (
      msgType === 'setSonicCone' &&
      typeof nextKey === 'string' &&
      nextKey.length > 0 &&
      nextKey.length <= MAX_CRAFT_SONIC_CONE_RING_KEY_CHARS
    ) {
      if (activeRingKey !== null && nextKey !== activeRingKey) return;
      const cleanCraft = sanitizeSonicConeCraft(ownProp<unknown>(rec, 'craft'));
      const rawActive = ownProp<unknown>(rec, 'active');
      const cleanActive = rawActive !== false && cleanCraft.tier !== 'none';
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm === 'boolean') {
        latestReducedMotion = nextRm;
      }
      latestBatch = {
        ringKey: nextKey,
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

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent<unknown>) => {
      if (isCraftSonicConePortMessage(ev?.data)) {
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
