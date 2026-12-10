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

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

const DEFAULT_STARSHIP_DOCKS_CONFIG: StarshipDocksConfigInput = {
  enabled: true,
  reducedMotion: false,
  drawDistanceM: STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
};

/** Validates and clamps incoming `StarshipDocksPass` bridge configuration safely. */
export function sanitizeStarshipDocksConfig(
  raw: unknown,
  prev: StarshipDocksConfigInput = DEFAULT_STARSHIP_DOCKS_CONFIG,
): StarshipDocksConfigInput {
  const safePrev: StarshipDocksConfigInput =
    prev && typeof prev === 'object' && !Array.isArray(prev)
      ? {
          enabled: typeof prev.enabled === 'boolean' ? prev.enabled : true,
          reducedMotion: typeof prev.reducedMotion === 'boolean' ? prev.reducedMotion : false,
          drawDistanceM: clampFinite(
            prev.drawDistanceM,
            STARSHIP_DOCKS_MIN_DRAW_DIST_M,
            STARSHIP_DOCKS_MAX_DRAW_DIST_M,
            STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
          ),
        }
      : DEFAULT_STARSHIP_DOCKS_CONFIG;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return safePrev;
  const rec = raw as Record<string, unknown>;
  const rawEnabled = ownProp<unknown>(rec, 'enabled');
  const rawReducedMotion = ownProp<unknown>(rec, 'reducedMotion');
  const rawDrawDistanceM = ownProp<unknown>(rec, 'drawDistanceM');
  return {
    enabled: typeof rawEnabled === 'boolean' ? rawEnabled : safePrev.enabled,
    reducedMotion:
      typeof rawReducedMotion === 'boolean' ? rawReducedMotion : safePrev.reducedMotion,
    drawDistanceM:
      rawDrawDistanceM !== undefined
        ? clampFinite(
            rawDrawDistanceM,
            STARSHIP_DOCKS_MIN_DRAW_DIST_M,
            STARSHIP_DOCKS_MAX_DRAW_DIST_M,
            safePrev.drawDistanceM,
          )
        : safePrev.drawDistanceM,
  };
}

export function isStarshipDocksPortMessage(raw: unknown): raw is StarshipDocksPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const port = ownProp<unknown>(rec, 'port');
  return (
    Object.hasOwn(rec, STARSHIP_DOCKS_PORT_KEY) &&
    rec[STARSHIP_DOCKS_PORT_KEY] === true &&
    !!port &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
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
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const rec = raw as Record<string, unknown>;
    const msgType = ownProp<unknown>(rec, 'type');
    if (msgType === 'clear') {
      latestConfig = {
        ...latestConfig,
        enabled: false,
      };
      pushToTakers();
      return;
    }
    if (msgType === 'setReducedMotion') {
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm === 'boolean') {
        latestConfig = {
          ...latestConfig,
          reducedMotion: nextRm,
        };
        pushToTakers();
      }
      return;
    }
    if (msgType === 'setConfig') {
      latestConfig = sanitizeStarshipDocksConfig(rec, latestConfig);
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

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent<unknown>) => {
      if (isStarshipDocksPortMessage(ev?.data)) {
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
      if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return;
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
