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
export const MAX_TERMINATOR_RING_KEY_CHARS = 256;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function sanitizeRingKey(value: unknown): RingKey | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_TERMINATOR_RING_KEY_CHARS) return null;
  return value;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Never let telemetry failures disrupt worker hooks.
  }
}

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
  typeof pass === 'object' &&
  pass !== null &&
  typeof (pass as Partial<TerminatorWeatherPassTaker>).setRepairedMask === 'function';

/** Sanitizes an arbitrary repaired-segment bitmask into an unsigned 32-bit integer. */
export function sanitizeRepairedMask(mask: unknown): number {
  return typeof mask === 'number' && Number.isFinite(mask) ? mask >>> 0 : 0;
}

/** Type guard for the private pre/post-init terminator-weather MessagePort handoff message. */
export function isTerminatorWeatherPortMessage(
  value: unknown,
): value is TerminatorWeatherPortMessage {
  if (!isPlainRecord(value)) return false;
  if (ownProp(value, TERMINATOR_WEATHER_PORT_FLAG) !== true) return false;
  const port = ownProp(value, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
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
      const cleanKey = sanitizeRingKey(rk);
      if (!cleanKey) return;
      post({
        type: 'setRepairedMask',
        ringKey: cleanKey,
        repairedMask: sanitizeRepairedMask(repairedMask),
      });
    },
    clear(rk?: RingKey): void {
      const cleanKey = rk !== undefined ? sanitizeRingKey(rk) : null;
      if (rk !== undefined && !cleanKey) return;
      post(cleanKey ? { type: 'clear', ringKey: cleanKey } : { type: 'clear' });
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
  const safeBaseHooks: RenderWorkerHooks = isPlainRecord(baseHooks)
    ? (baseHooks as RenderWorkerHooks)
    : {};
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
        safeObsError(err, { kind: 'render.weather-terminator.set' });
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
    const data = ev?.data;
    if (!isPlainRecord(data)) return;
    const type = ownProp(data, 'type');
    if (type === 'clear') {
      const rawKey = ownProp(data, 'ringKey');
      if (rawKey !== undefined && typeof rawKey !== 'string') return;
      if (rawKey === undefined || latestMask?.ringKey === rawKey) {
        latestMask = null;
      }
      if (rawKey === undefined || activeRingKey === null || rawKey === activeRingKey) {
        pushToTakers(0);
      }
      return;
    }
    if (type === 'setRepairedMask') {
      const cleanKey = sanitizeRingKey(ownProp(data, 'ringKey'));
      const rawMask = ownProp(data, 'repairedMask');
      if (!cleanKey || typeof rawMask !== 'number' || !Number.isFinite(rawMask)) return;
      const cleanMask = rawMask >>> 0;
      latestMask = {
        ringKey: cleanKey,
        repairedMask: cleanMask,
      };
      if (activeRingKey === null || cleanKey === activeRingKey) {
        pushToTakers(cleanMask);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort && activePort !== port) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore teardown errors on closed ports.
      }
      try {
        activePort.close();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      activePort = null;
    }
  };

  if (scope && typeof scope.addEventListener === 'function') {
    scope.addEventListener('message', (ev: MessageEvent) => {
      const data = ev?.data;
      if (!isTerminatorWeatherPortMessage(data)) return;
      bindPort(data.port);
    });
  }

  return {
    onInit(init) {
      try {
        safeBaseHooks.onInit?.(init);
      } catch (err) {
        safeObsError(err, { kind: 'render.weather-terminator.base-init' });
      }
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        replayActive();
      }
      try {
        safeBaseHooks.onRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.weather-terminator.base-ring' });
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesTerminatorWeather) : [];
      replayActive();
      try {
        safeBaseHooks.onPasses?.(passes, ring);
      } catch (err) {
        safeObsError(err, { kind: 'render.weather-terminator.base-passes' });
      }
    },
  };
}
