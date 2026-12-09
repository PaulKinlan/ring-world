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

const DEFAULT_HEADLAMP_OFF: SuitHeadlampRenderState = {
  enabled: false,
  radiusM: 28,
  intensity: 1.4,
  colorRgb: [1.0, 0.94, 0.85],
  focus: 0.4,
};

const takesCavesLighting = (pass: RenderPass): pass is RenderPass & CavesLightingPassTaker =>
  typeof (pass as Partial<CavesLightingPassTaker>).setCaveContext === 'function' &&
  typeof (pass as Partial<CavesLightingPassTaker>).setShafts === 'function' &&
  typeof (pass as Partial<CavesLightingPassTaker>).setPointLights === 'function' &&
  typeof (pass as Partial<CavesLightingPassTaker>).setSuitHeadlamp === 'function';

/** Type guard for the private pre/post-init caves-lighting MessagePort handoff message. */
export function isCavesLightingPortMessage(value: unknown): value is CavesLightingPortMessage {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardCavesLightingPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createCavesLightingSender(port: MessagePort): CavesLightingSender {
  let closed = false;
  const post = (payload: CavesLightingPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, state: CavesLightingRenderState): void {
      post({ type: 'setState', ringKey: rk, state });
    },
    clear(rk?: RingKey): void {
      post(rk !== undefined ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    close(): void {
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

/**
 * Composes a caves-lighting `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts`). Inert with zero overhead when `?flags=caves-lighting` is off.
 */
export function attachCavesLightingRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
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
        obs.error(err, { kind: 'render.caves-lighting.set' });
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
    const data = ev.data as Partial<CavesLightingPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'clear') {
      if (data.ringKey === undefined || latestState?.ringKey === data.ringKey) {
        latestState = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(null);
      }
      return;
    }
    if (
      data.type === 'setState' &&
      typeof data.ringKey === 'string' &&
      data.state &&
      typeof data.state === 'object' &&
      Array.isArray(data.state.shafts) &&
      Array.isArray(data.state.pointLights) &&
      data.state.headlamp &&
      typeof data.state.headlamp === 'object'
    ) {
      latestState = { ringKey: data.ringKey, state: data.state };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(data.state);
      }
    }
  };

  const safeRingKey = (spec: RingSpec): RingKey | null => {
    try {
      return ringKey(spec);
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
        activePort.close();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    port.addEventListener('message', onPortMessage);
    port.start?.();
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (!isCavesLightingPortMessage(ev.data)) return;
    bindPort(ev.data.port);
  });

  return {
    onInit(init) {
      baseHooks.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        latestState = null;
        pushToTakers(null);
      }
      baseHooks.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = passes.filter(takesCavesLighting);
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}
