// Main-thread <-> Render-worker MessagePort bridge for `?flags=sky-riders` (Refs #2786).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachSkyRidersRenderBridge`).
import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';

export const SKY_RIDERS_PORT_KEY = '__arcwardSkyRidersPort';
export const SKY_RIDERS_MIN_DRAW_DIST_M = 300;
export const SKY_RIDERS_MAX_DRAW_DIST_M = 4_500;
export const SKY_RIDERS_DEFAULT_DRAW_DIST_M = 2_400;

export interface SkyRidersConfigInput {
  readonly enabled: boolean;
  readonly reducedMotion: boolean;
  readonly drawDistanceM: number;
}

export interface SkyRidersPortMessage {
  readonly __arcwardSkyRidersPort: true;
  readonly port: MessagePort;
}

export type SkyRidersPortPayload =
  | {
      readonly type: 'setConfig';
      readonly enabled?: boolean;
      readonly reducedMotion?: boolean;
      readonly drawDistanceM?: number;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: 'clear';
    };

export interface SkyRidersPassTaker extends RenderPass {
  setEnabled(enabled: boolean): void;
  setReducedMotion?(reduced: boolean): void;
  setDrawDistanceM?(distM: number): void;
}

export interface SkyRidersSender {
  setConfig(opts: Partial<SkyRidersConfigInput>): void;
  setReducedMotion(reduced: boolean): void;
  clear(): void;
  close(): void;
}

function takesSkyRiders(pass: RenderPass): pass is SkyRidersPassTaker {
  const candidate = pass as Partial<SkyRidersPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'sky-riders' && typeof candidate.setEnabled === 'function'
  );
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

/** Validates and clamps incoming `SkyRidersPass` bridge configuration safely. */
export function sanitizeSkyRidersConfig(
  raw: unknown,
  prev: SkyRidersConfigInput = {
    enabled: true,
    reducedMotion: false,
    drawDistanceM: SKY_RIDERS_DEFAULT_DRAW_DIST_M,
  },
): SkyRidersConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return prev;
  const msg = raw as Partial<SkyRidersConfigInput>;
  return {
    enabled: typeof msg.enabled === 'boolean' ? msg.enabled : prev.enabled,
    reducedMotion: typeof msg.reducedMotion === 'boolean' ? msg.reducedMotion : prev.reducedMotion,
    drawDistanceM:
      msg.drawDistanceM !== undefined
        ? clampFinite(
            msg.drawDistanceM,
            SKY_RIDERS_MIN_DRAW_DIST_M,
            SKY_RIDERS_MAX_DRAW_DIST_M,
            prev.drawDistanceM,
          )
        : prev.drawDistanceM,
  };
}

function isSkyRidersPortMsg(raw: unknown): raw is SkyRidersPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<SkyRidersPortMessage>;
  return (
    Object.hasOwn(candidate, SKY_RIDERS_PORT_KEY) &&
    candidate.__arcwardSkyRidersPort === true &&
    !!candidate.port &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachSkyRidersRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let takers: SkyRidersPassTaker[] = [];
  let latestConfig: SkyRidersConfigInput = {
    enabled: true,
    reducedMotion: false,
    drawDistanceM: SKY_RIDERS_DEFAULT_DRAW_DIST_M,
  };

  const pushToTakers = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(latestConfig.reducedMotion);
        taker.setDrawDistanceM?.(latestConfig.drawDistanceM);
        taker.setEnabled(latestConfig.enabled);
      } catch (err) {
        obs.error(err, { kind: 'render.sky_riders.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent<unknown>): void => {
    const data = ev?.data as Partial<SkyRidersPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'clear') {
      latestConfig = {
        ...latestConfig,
        enabled: false,
      };
      pushToTakers();
      return;
    }
    if (data.type === 'setReducedMotion') {
      if (typeof data.reducedMotion === 'boolean') {
        latestConfig = {
          ...latestConfig,
          reducedMotion: data.reducedMotion,
        };
        pushToTakers();
      }
      return;
    }
    if (data.type === 'setConfig') {
      latestConfig = sanitizeSkyRidersConfig(data, latestConfig);
      pushToTakers();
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
    if (isSkyRidersPortMsg(ev?.data)) {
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
      pushToTakers();
      baseOnRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      takers = Array.isArray(passes) ? passes.filter(takesSkyRiders) : [];
      pushToTakers();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createSkyRidersSender(port: MessagePort | null | undefined): SkyRidersSender {
  let closed = false;
  const post = (payload: SkyRidersPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    setConfig(opts) {
      post({
        type: 'setConfig',
        ...(opts.enabled !== undefined ? { enabled: Boolean(opts.enabled) } : {}),
        ...(opts.reducedMotion !== undefined ? { reducedMotion: Boolean(opts.reducedMotion) } : {}),
        ...(opts.drawDistanceM !== undefined ? { drawDistanceM: opts.drawDistanceM } : {}),
      });
    },
    setReducedMotion(reduced) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reduced) });
    },
    clear() {
      post({ type: 'clear' });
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

export { attachSkyRidersRenderBridge as attachRenderBridge };
