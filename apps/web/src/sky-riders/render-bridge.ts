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

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

const DEFAULT_SKY_RIDERS_CONFIG: SkyRidersConfigInput = {
  enabled: true,
  reducedMotion: false,
  drawDistanceM: SKY_RIDERS_DEFAULT_DRAW_DIST_M,
};

/** Validates and clamps incoming `SkyRidersPass` bridge configuration safely. */
export function sanitizeSkyRidersConfig(
  raw: unknown,
  prev: SkyRidersConfigInput = DEFAULT_SKY_RIDERS_CONFIG,
): SkyRidersConfigInput {
  const safePrev: SkyRidersConfigInput =
    prev && typeof prev === 'object' && !Array.isArray(prev)
      ? {
          enabled: typeof prev.enabled === 'boolean' ? prev.enabled : true,
          reducedMotion: typeof prev.reducedMotion === 'boolean' ? prev.reducedMotion : false,
          drawDistanceM: clampFinite(
            prev.drawDistanceM,
            SKY_RIDERS_MIN_DRAW_DIST_M,
            SKY_RIDERS_MAX_DRAW_DIST_M,
            SKY_RIDERS_DEFAULT_DRAW_DIST_M,
          ),
        }
      : DEFAULT_SKY_RIDERS_CONFIG;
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
            SKY_RIDERS_MIN_DRAW_DIST_M,
            SKY_RIDERS_MAX_DRAW_DIST_M,
            safePrev.drawDistanceM,
          )
        : safePrev.drawDistanceM,
  };
}

export function isSkyRidersPortMessage(raw: unknown): raw is SkyRidersPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const port = ownProp<unknown>(rec, 'port');
  return (
    Object.hasOwn(rec, SKY_RIDERS_PORT_KEY) &&
    rec[SKY_RIDERS_PORT_KEY] === true &&
    !!port &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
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
      latestConfig = sanitizeSkyRidersConfig(rec, latestConfig);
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
      if (isSkyRidersPortMessage(ev?.data)) {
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

export { attachSkyRidersRenderBridge as attachRenderBridge };
