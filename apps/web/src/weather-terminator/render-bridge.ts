// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=terminator-weather`
// (#1106): auto-discovered by `apps/web/src/workers/render-bridges.ts` via `import.meta.glob`
// so the main-thread microclimate coordinator streams live `artificialRepairs` bitmasks directly
// into `TerminatorWeatherPass.setRepairedMask(...)` without editing `workers/render.ts` or
// `@arcward/core`. Replays the active ring's mask on WebGPU device recovery (`onPasses`) and resets
// safely across ring swaps (`onRing`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const TERMINATOR_WEATHER_PORT_FLAG = '__arcwardTerminatorWeatherPort';

export interface TerminatorWeatherPortMessage {
  readonly [TERMINATOR_WEATHER_PORT_FLAG]: true;
  readonly port: MessagePort;
}

export type TerminatorWeatherPortPayload =
  | {
      readonly type: 'setRepairedMask';
      readonly ringKey: RingKey;
      readonly repairedMask: number;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface TerminatorWeatherPassTaker {
  setRepairedMask(mask: number): void;
}

export interface TerminatorWeatherSender {
  send(ringKey: RingKey, repairedMask: number): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesTerminatorWeather = (
  pass: RenderPass,
): pass is RenderPass & TerminatorWeatherPassTaker =>
  typeof (pass as Partial<TerminatorWeatherPassTaker>).setRepairedMask === 'function';

/** Sanitizes an arbitrary repaired-segment bitmask into an unsigned 32-bit integer. */
export function sanitizeRepairedMask(mask: unknown): number {
  return typeof mask === 'number' && Number.isFinite(mask) ? mask >>> 0 : 0;
}

/** Type guard for the private pre/post-init terminator-weather MessagePort handoff message. */
export function isTerminatorWeatherPortMessage(
  value: unknown,
): value is TerminatorWeatherPortMessage {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec[TERMINATOR_WEATHER_PORT_FLAG] !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createTerminatorWeatherSender(port: MessagePort): TerminatorWeatherSender {
  let closed = false;
  const post = (payload: TerminatorWeatherPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, repairedMask: number): void {
      post({
        type: 'setRepairedMask',
        ringKey: rk,
        repairedMask: sanitizeRepairedMask(repairedMask),
      });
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
 * Composes a terminator-weather `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts` auto-discovers it via `render-bridges.ts`). Strictly inert
 * with zero overhead when `?flags=terminator-weather` is off.
 */
export function attachTerminatorWeatherRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestMask: {
    readonly ringKey: RingKey;
    readonly repairedMask: number;
  } | null = null;
  let takers: TerminatorWeatherPassTaker[] = [];

  const pushToTakers = (mask: number): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setRepairedMask(mask);
      } catch (err) {
        obs.error(err, { kind: 'render.weather-terminator.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestMask !== null && (activeRingKey === null || latestMask.ringKey === activeRingKey)) {
      pushToTakers(latestMask.repairedMask);
    } else {
      pushToTakers(0);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev.data as Partial<TerminatorWeatherPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'clear') {
      if (data.ringKey !== undefined && typeof data.ringKey !== 'string') return;
      if (data.ringKey === undefined || latestMask?.ringKey === data.ringKey) {
        latestMask = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(0);
      }
      return;
    }
    if (
      data.type === 'setRepairedMask' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0 &&
      typeof data.repairedMask === 'number' &&
      Number.isFinite(data.repairedMask)
    ) {
      const cleanMask = data.repairedMask >>> 0;
      latestMask = {
        ringKey: data.ringKey,
        repairedMask: cleanMask,
      };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(cleanMask);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort && activePort !== port) {
      activePort.removeEventListener('message', onPortMessage);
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
    if (!isTerminatorWeatherPortMessage(ev.data)) return;
    bindPort(ev.data.port);
  });

  return {
    onInit(init) {
      baseHooks.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = ringKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        replayActive();
      }
      baseHooks.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = ringKey(ring);
      takers = passes.filter(takesTerminatorWeather);
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}
