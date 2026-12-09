// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=transit` (#1355, #1334):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` so the main-thread
// transit coordinator can push compressed ride speed-line & WCAG shadow-flicker telemetry
// directly into `TransitRidePass.setRideTelemetry(...)` and `setReducedMotion(...)` without
// modifying `@arcward/core`'s MainToRender message union.
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { SimTransitRideDirection, TransitFlickerSample } from './contract.ts';

export interface TransitRideRenderTelemetry {
  readonly phase: 'idle' | 'riding';
  readonly direction: SimTransitRideDirection;
  readonly isRimExpress: boolean;
  readonly progress: number;
  readonly visualSpeedMps: number;
  readonly effectiveG: number;
  readonly weightless: boolean;
  readonly altitudeM: number;
  readonly flicker: TransitFlickerSample;
  readonly reducedMotion: boolean;
}

export interface TransitRidePortMessage {
  readonly __arcwardTransitRidePort: true;
  readonly port: MessagePort;
}

export type TransitRidePortPayload =
  | {
      readonly type: 'setRide';
      readonly ringKey: RingKey;
      readonly telemetry: TransitRideRenderTelemetry;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface TransitRidePassTaker {
  setRideTelemetry(telemetry: Omit<TransitRideRenderTelemetry, 'reducedMotion'> | null): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface TransitRideSender {
  send(ringKey: RingKey, telemetry: TransitRideRenderTelemetry | null): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesTransitRide = (pass: RenderPass): pass is RenderPass & TransitRidePassTaker =>
  typeof (pass as Partial<TransitRidePassTaker>).setRideTelemetry === 'function';

/** Type guard for the private pre/post-init transit-ride MessagePort handoff message. */
export function isTransitRidePortMessage(value: unknown): value is TransitRidePortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardTransitRidePort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createTransitRideSender(port: MessagePort): TransitRideSender {
  let closed = false;
  const post = (payload: TransitRidePortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, telemetry: TransitRideRenderTelemetry | null): void {
      if (!telemetry) {
        post({ type: 'clear', ringKey: rk });
        return;
      }
      post({ type: 'setRide', ringKey: rk, telemetry });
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
 * Composes a transit-ride `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts`). Inert with zero overhead when `?flags=transit` is off.
 */
export function attachTransitRideRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestRide: {
    readonly ringKey: RingKey;
    readonly telemetry: TransitRideRenderTelemetry;
  } | null = null;
  let takers: TransitRidePassTaker[] = [];

  const pushToTakers = (telemetry: TransitRideRenderTelemetry | null): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        if (!telemetry) {
          taker.setRideTelemetry(null);
        } else {
          taker.setReducedMotion?.(telemetry.reducedMotion);
          taker.setRideTelemetry(telemetry);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.transit-ride.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestRide !== null && (activeRingKey === null || latestRide.ringKey === activeRingKey)) {
      pushToTakers(latestRide.telemetry);
    } else {
      pushToTakers(null);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<TransitRidePortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'clear') {
      if (data.ringKey !== undefined && typeof data.ringKey !== 'string') return;
      if (data.ringKey === undefined || latestRide?.ringKey === data.ringKey) {
        latestRide = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(null);
      }
      return;
    }
    if (
      data.type === 'setRide' &&
      typeof data.ringKey === 'string' &&
      data.telemetry &&
      typeof data.telemetry === 'object' &&
      !Array.isArray(data.telemetry)
    ) {
      latestRide = { ringKey: data.ringKey, telemetry: data.telemetry };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(data.telemetry);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore removeEventListener errors on detached ports.
      }
      try {
        activePort.close();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    port.addEventListener('message', onPortMessage);
    try {
      port.start?.();
    } catch {
      // Ignore start() errors on custom/stub MessagePorts.
    }
  };

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object') return null;
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (!ev || !isTransitRidePortMessage(ev.data)) return;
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
        latestRide = null;
        pushToTakers(null);
      }
      baseHooks.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesTransitRide) : [];
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}
