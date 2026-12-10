// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=caves-lighting` (#1421, #1312):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` so the main-thread
// caves-lighting probe can push nearby skylight/starwell shafts, subterranean surface/enclosure
// context, point lights, and SuitHeadlamp state into `CavesLightingPass` cleanly with zero changes
// to `@arcward/core`. Replays active state on device recovery (`onPasses`) and resets on ring swap.
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export type CaveShaftKind = 'sinkhole' | 'mouth' | 'starwell';

export interface CaveShaftRenderItem {
  readonly kind: CaveShaftKind;
  readonly absS: number;
  readonly u: number;
  readonly surfaceH: number;
  readonly floorH: number;
  readonly radiusM: number;
  readonly intensity?: number;
}

export interface CavePointLightRenderItem {
  readonly absS: number;
  readonly u: number;
  readonly h: number;
  readonly radiusM: number;
  readonly colorRgb: readonly [number, number, number];
  readonly intensity: number;
  readonly phaseRad?: number;
}

export interface SuitHeadlampRenderState {
  readonly enabled: boolean;
  readonly radiusM: number;
  readonly intensity: number;
  readonly colorRgb: readonly [number, number, number];
  readonly focus?: number;
}

export interface CavesLightingRenderState {
  readonly surfaceHeightM: number | null;
  readonly enclosure: number;
  readonly shafts: readonly CaveShaftRenderItem[];
  readonly pointLights: readonly CavePointLightRenderItem[];
  readonly headlamp: SuitHeadlampRenderState;
}

export interface CavesLightingPortMessage {
  readonly __arcwardCavesLightingPort: true;
  readonly port: MessagePort;
}

export type CavesLightingPortPayload =
  | {
      readonly type: 'setState';
      readonly ringKey: RingKey;
      readonly state: CavesLightingRenderState;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface CavesLightingPassTaker {
  setCaveContext(surfaceHeightM: number | null, enclosure?: number): void;
  setShafts(shafts: readonly CaveShaftRenderItem[]): void;
  setPointLights(lights: readonly CavePointLightRenderItem[]): void;
  setSuitHeadlamp(state: Partial<SuitHeadlampRenderState> & { readonly enabled: boolean }): void;
}

export interface CavesLightingSender {
  send(ringKey: RingKey, state: CavesLightingRenderState): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

export const MAX_CAVES_LIGHTING_RING_KEY_CHARS = 256;

const DEFAULT_HEADLAMP_OFF: SuitHeadlampRenderState = {
  enabled: false,
  radiusM: 28,
  intensity: 1.4,
  colorRgb: [1.0, 0.94, 0.85],
  focus: 0.4,
};

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function normalizeRingKey(raw: unknown): RingKey | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_CAVES_LIGHTING_RING_KEY_CHARS) return null;
  return raw;
}

const takesCavesLighting = (pass: RenderPass): pass is RenderPass & CavesLightingPassTaker =>
  !!pass &&
  typeof pass === 'object' &&
  typeof (pass as Partial<CavesLightingPassTaker>).setCaveContext === 'function' &&
  typeof (pass as Partial<CavesLightingPassTaker>).setShafts === 'function' &&
  typeof (pass as Partial<CavesLightingPassTaker>).setPointLights === 'function' &&
  typeof (pass as Partial<CavesLightingPassTaker>).setSuitHeadlamp === 'function';

/** Type guard for the private pre/post-init caves-lighting MessagePort handoff message. */
export function isCavesLightingPortMessage(value: unknown): value is CavesLightingPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (own(value, '__arcwardCavesLightingPort') !== true) return false;
  const port = own(value, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createCavesLightingSender(
  port: MessagePort | null | undefined,
): CavesLightingSender {
  let closed = false;
  const post = (payload: CavesLightingPortPayload): void => {
    if (closed || !port || typeof port.postMessage !== 'function') return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, state: CavesLightingRenderState): void {
      const cleanKey = normalizeRingKey(rk);
      if (!cleanKey) return;
      post({ type: 'setState', ringKey: cleanKey, state });
    },
    clear(rk?: RingKey): void {
      const cleanKey = rk === undefined ? null : normalizeRingKey(rk);
      post(cleanKey ? { type: 'clear', ringKey: cleanKey } : { type: 'clear' });
    },
    close(): void {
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

/**
 * Composes a caves-lighting `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts`). Inert with zero overhead when `?flags=caves-lighting` is off.
 */
export function attachCavesLightingRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBase: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestState: {
    readonly ringKey: RingKey;
    readonly state: CavesLightingRenderState;
  } | null = null;
  let takers: CavesLightingPassTaker[] = [];

  const pushToTakers = (state: CavesLightingRenderState | null): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        if (!state) {
          taker.setCaveContext(null, 0);
          taker.setShafts([]);
          taker.setPointLights([]);
          taker.setSuitHeadlamp(DEFAULT_HEADLAMP_OFF);
        } else {
          taker.setCaveContext(state.surfaceHeightM, state.enclosure);
          taker.setShafts(state.shafts);
          taker.setPointLights(state.pointLights);
          taker.setSuitHeadlamp(state.headlamp);
        }
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.caves-lighting.set' });
        } catch {
          // Isolate telemetry failures inside bridge callbacks.
        }
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestState !== null && (activeRingKey === null || latestState.ringKey === activeRingKey)) {
      pushToTakers(latestState.state);
    } else {
      pushToTakers(null);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const msgType = own(data, 'type');
    if (msgType === 'clear') {
      const rawKey = own(data, 'ringKey');
      if (rawKey !== undefined) {
        const cleanKey = normalizeRingKey(rawKey);
        if (!cleanKey) return;
        if (latestState?.ringKey === cleanKey) {
          latestState = null;
        }
        if (activeRingKey === null || cleanKey === activeRingKey) {
          pushToTakers(null);
        }
        return;
      }
      latestState = null;
      pushToTakers(null);
      return;
    }
    if (msgType === 'setState') {
      const cleanKey = normalizeRingKey(own(data, 'ringKey'));
      const state = own(data, 'state');
      if (!cleanKey || !state || typeof state !== 'object' || Array.isArray(state)) return;
      const shafts = own(state, 'shafts');
      const pointLights = own(state, 'pointLights');
      const headlamp = own(state, 'headlamp');
      if (
        !Array.isArray(shafts) ||
        !Array.isArray(pointLights) ||
        !headlamp ||
        typeof headlamp !== 'object' ||
        Array.isArray(headlamp)
      ) {
        return;
      }
      const typedState = state as CavesLightingRenderState;
      latestState = { ringKey: cleanKey, state: typedState };
      if (activeRingKey === null || cleanKey === activeRingKey) {
        pushToTakers(typedState);
      }
    }
  };

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
    try {
      return normalizeRingKey(ringKey(spec));
    } catch {
      return null;
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore teardown errors on prior port.
      }
      try {
        activePort.close?.();
      } catch {
        // Ignore already-closed ports.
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
      if (!isCavesLightingPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  } catch {
    // Ignore malformed or read-only worker scopes.
  }

  return {
    onInit(init) {
      try {
        safeBase.onInit?.(init);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        latestState = null;
        pushToTakers(null);
      }
      try {
        safeBase.onRing?.(spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesCavesLighting) : [];
      replayActive();
      try {
        safeBase.onPasses?.(passes, ring);
      } catch {
        // Isolate downstream hook errors.
      }
    },
  };
}
