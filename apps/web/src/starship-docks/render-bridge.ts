// Main-thread <-> Render-worker MessagePort bridge for `?flags=starship-docks` (Refs #2827).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachStarshipDocksRenderBridge`).
import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';

export const STARSHIP_DOCKS_PORT_KEY = '__arcwardStarshipDocksPort';
export const STARSHIP_DOCKS_MIN_DRAW_DIST_M = 300;
export const STARSHIP_DOCKS_MAX_DRAW_DIST_M = 5_000;
export const STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M = 2_600;

export interface StarshipDocksConfigInput {
  readonly enabled: boolean;
  readonly reducedMotion: boolean;
  readonly drawDistanceM: number;
}

export interface StarshipDocksPortMessage {
  readonly __arcwardStarshipDocksPort: true;
  readonly port: MessagePort;
}

export type StarshipDocksPortPayload =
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

export interface StarshipDocksPassTaker extends RenderPass {
  setEnabled(enabled: boolean): void;
  setReducedMotion?(reduced: boolean): void;
  setDrawDistanceM?(distM: number): void;
}

export interface StarshipDocksSender {
  setConfig(opts: Partial<StarshipDocksConfigInput>): void;
  setReducedMotion(reduced: boolean): void;
  clear(): void;
  close(): void;
}

function takesStarshipDocks(pass: RenderPass): pass is StarshipDocksPassTaker {
  const candidate = pass as Partial<StarshipDocksPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'starship-docks' && typeof candidate.setEnabled === 'function'
  );
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

/** Validates and clamps incoming `StarshipDocksPass` bridge configuration safely. */
export function sanitizeStarshipDocksConfig(
  raw: unknown,
  prev: StarshipDocksConfigInput = {
    enabled: true,
    reducedMotion: false,
    drawDistanceM: STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
  },
): StarshipDocksConfigInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return prev;
  const msg = raw as Partial<StarshipDocksConfigInput>;
  return {
    enabled: typeof msg.enabled === 'boolean' ? msg.enabled : prev.enabled,
    reducedMotion: typeof msg.reducedMotion === 'boolean' ? msg.reducedMotion : prev.reducedMotion,
    drawDistanceM:
      msg.drawDistanceM !== undefined
        ? clampFinite(
            msg.drawDistanceM,
            STARSHIP_DOCKS_MIN_DRAW_DIST_M,
            STARSHIP_DOCKS_MAX_DRAW_DIST_M,
            prev.drawDistanceM,
          )
        : prev.drawDistanceM,
  };
}

function isStarshipDocksPortMsg(raw: unknown): raw is StarshipDocksPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Partial<StarshipDocksPortMessage>;
  return (
    Object.hasOwn(candidate, STARSHIP_DOCKS_PORT_KEY) &&
    candidate.__arcwardStarshipDocksPort === true &&
    !!candidate.port &&
    typeof (candidate.port as MessagePort).addEventListener === 'function'
  );
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachStarshipDocksRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let takers: StarshipDocksPassTaker[] = [];
  let latestConfig: StarshipDocksConfigInput = {
    enabled: true,
    reducedMotion: false,
    drawDistanceM: STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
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
        obs.error(err, { kind: 'render.starship_docks.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent<unknown>): void => {
    const data = ev?.data as Partial<StarshipDocksPortPayload> | null | undefined;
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
      latestConfig = sanitizeStarshipDocksConfig(data, latestConfig);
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
    if (isStarshipDocksPortMsg(ev?.data)) {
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
      takers = Array.isArray(passes) ? passes.filter(takesStarshipDocks) : [];
      pushToTakers();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createStarshipDocksSender(
  port: MessagePort | null | undefined,
): StarshipDocksSender {
  let closed = false;
  const post = (payload: StarshipDocksPortPayload): void => {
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

export { attachStarshipDocksRenderBridge as attachRenderBridge };
