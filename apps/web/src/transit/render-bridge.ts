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

export const TRANSIT_RIDE_MAX_RING_KEY_CHARS = 256;

const takesTransitRide = (pass: RenderPass): pass is RenderPass & TransitRidePassTaker =>
  typeof (pass as Partial<TransitRidePassTaker>).setRideTelemetry === 'function';

function sanitizeTransitRideTelemetry(raw: unknown): TransitRideRenderTelemetry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (
    !Object.hasOwn(raw, 'phase') ||
    !Object.hasOwn(raw, 'direction') ||
    !Object.hasOwn(raw, 'progress') ||
    !Object.hasOwn(raw, 'visualSpeedMps') ||
    !Object.hasOwn(raw, 'effectiveG') ||
    !Object.hasOwn(raw, 'altitudeM') ||
    !Object.hasOwn(raw, 'flicker')
  ) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const phase = r.phase === 'idle' || r.phase === 'riding' ? r.phase : null;
  const direction =
    r.direction === 'spinward' || r.direction === 'anti-spinward' || r.direction === 'cross-ring'
      ? r.direction
      : null;
  if (!phase || !direction) return null;
  const progress = r.progress;
  const visualSpeedMps = r.visualSpeedMps;
  const effectiveG = r.effectiveG;
  const altitudeM = r.altitudeM;
  if (
    typeof progress !== 'number' ||
    !Number.isFinite(progress) ||
    typeof visualSpeedMps !== 'number' ||
    !Number.isFinite(visualSpeedMps) ||
    typeof effectiveG !== 'number' ||
    !Number.isFinite(effectiveG) ||
    typeof altitudeM !== 'number' ||
    !Number.isFinite(altitudeM)
  ) {
    return null;
  }
  const f = r.flicker;
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  const fr = f as Record<string, unknown>;
  const dayNight =
    Object.hasOwn(f, 'dayNightTransitionsPerS') &&
    typeof fr.dayNightTransitionsPerS === 'number' &&
    Number.isFinite(fr.dayNightTransitionsPerS)
      ? Math.max(0, fr.dayNightTransitionsPerS)
      : 0;
  const flickerHz =
    Object.hasOwn(f, 'flickerHz') &&
    typeof fr.flickerHz === 'number' &&
    Number.isFinite(fr.flickerHz)
      ? Math.max(0, fr.flickerHz)
      : 0;
  const bandPhase =
    Object.hasOwn(f, 'bandPhase') &&
    typeof fr.bandPhase === 'number' &&
    Number.isFinite(fr.bandPhase)
      ? fr.bandPhase
      : 0;
  const safePulseGain =
    Object.hasOwn(f, 'safePulseGain') &&
    typeof fr.safePulseGain === 'number' &&
    Number.isFinite(fr.safePulseGain)
      ? Math.max(0, Math.min(1, fr.safePulseGain))
      : 0;
  const sunVisible =
    Object.hasOwn(f, 'sunVisible') &&
    typeof fr.sunVisible === 'number' &&
    Number.isFinite(fr.sunVisible)
      ? Math.max(0, Math.min(1, fr.sunVisible))
      : 0;
  return {
    phase,
    direction,
    isRimExpress: Object.hasOwn(raw, 'isRimExpress') && r.isRimExpress === true,
    progress: Math.max(0, Math.min(1, progress)),
    visualSpeedMps: Math.max(0, visualSpeedMps),
    effectiveG,
    weightless: Object.hasOwn(raw, 'weightless') && r.weightless === true,
    altitudeM,
    flicker: {
      sunVisible,
      dayNightTransitionsPerS: dayNight,
      flickerHz,
      bandPhase,
      safePulseGain,
      epilepsySafeClamped:
        Object.hasOwn(f, 'epilepsySafeClamped') && fr.epilepsySafeClamped === true,
    },
    reducedMotion: Object.hasOwn(raw, 'reducedMotion') && r.reducedMotion === true,
  };
}

/** Type guard for the private pre/post-init transit-ride MessagePort handoff message. */
export function isTransitRidePortMessage(value: unknown): value is TransitRidePortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (!Object.hasOwn(value, '__arcwardTransitRidePort') || !Object.hasOwn(value, 'port')) {
    return false;
  }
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
        try {
          obs.error(err, { kind: 'render.transit-ride.set' });
        } catch {
          // Isolate telemetry errors inside worker hook.
        }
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
    if (!Object.hasOwn(data, 'type')) return;
    const msgType = data.type;
    if (msgType === 'clear') {
      const rawKey = Object.hasOwn(data, 'ringKey')
        ? (data as { ringKey?: unknown }).ringKey
        : undefined;
      if (rawKey !== undefined) {
        if (typeof rawKey !== 'string' || rawKey.length > TRANSIT_RIDE_MAX_RING_KEY_CHARS) return;
      }
      if (rawKey === undefined || latestRide?.ringKey === rawKey) {
        latestRide = null;
      }
      if (rawKey === undefined || activeRingKey === null || rawKey === activeRingKey) {
        pushToTakers(null);
      }
      return;
    }
    if (msgType === 'setRide') {
      const rawKey = Object.hasOwn(data, 'ringKey')
        ? (data as { ringKey?: unknown }).ringKey
        : undefined;
      const rawTelemetry = Object.hasOwn(data, 'telemetry')
        ? (data as { telemetry?: unknown }).telemetry
        : undefined;
      if (
        typeof rawKey !== 'string' ||
        rawKey.length === 0 ||
        rawKey.length > TRANSIT_RIDE_MAX_RING_KEY_CHARS
      ) {
        return;
      }
      const cleanTelemetry = sanitizeTransitRideTelemetry(rawTelemetry);
      if (!cleanTelemetry) return;
      latestRide = { ringKey: rawKey, telemetry: cleanTelemetry };
      if (activeRingKey === null || rawKey === activeRingKey) {
        pushToTakers(cleanTelemetry);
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
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore bind/start errors on custom/stub MessagePorts.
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
