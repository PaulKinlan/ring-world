// Auto-discovered render-worker MessagePort bridge for `?flags=weather-coupled`
// (World-Coupled Living Storms, Concept Sweep Lens 2 #1).
// Streams sanitized coupled storm samples (with storm-front azimuth `stormAzRad` and
// `coupledStrength`) directly into `WeatherPass` without touching `workers/render.ts`,
// `apps/web/src/weather/`, or `@arcward/core`.
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { PrecipKind } from '@arcward/worldgen';

export const WEATHER_COUPLED_PORT_FLAG = '__arcwardWeatherCoupledPort';

const VALID_PRECIP_KINDS: Readonly<Record<PrecipKind, true>> = {
  none: true,
  rain: true,
  snow: true,
  dust: true,
};

export interface WeatherCoupledSample {
  readonly precipKind: PrecipKind;
  readonly precipRate: number;
  readonly windS_mps: number;
  readonly windU_mps: number;
  readonly cloudCover: number;
  readonly visibilityM: number;
  readonly stormCellDistM: number;
  readonly seasonPhase: number;
  readonly tempC: number;
  readonly airDensity: number;
  readonly stormAzRad?: number;
  readonly coupledStrength?: number;
}

export interface WeatherCoupledPortMessage {
  readonly [WEATHER_COUPLED_PORT_FLAG]: true;
  readonly port: MessagePort;
}

export type WeatherCoupledPortPayload =
  | {
      readonly type: 'setCoupledSample';
      readonly ringKey: RingKey;
      readonly sample: WeatherCoupledSample;
    }
  | {
      readonly type: 'setCoupledEnabled';
      readonly enabled: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface WeatherCoupledPassTaker {
  setWeatherSample(sample: WeatherCoupledSample | null): void;
  setCoupledStorms(enabled: boolean): void;
}

export interface WeatherCoupledRenderSender {
  send(ringKey: RingKey, sample: WeatherCoupledSample): void;
  setEnabled(enabled: boolean): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesCoupledWeather = (pass: RenderPass): pass is RenderPass & WeatherCoupledPassTaker =>
  typeof pass === 'object' &&
  pass !== null &&
  typeof (pass as Partial<WeatherCoupledPassTaker>).setWeatherSample === 'function' &&
  typeof (pass as Partial<WeatherCoupledPassTaker>).setCoupledStorms === 'function';

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function sanitizeDistanceM(value: unknown): number {
  if (value === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return Number.POSITIVE_INFINITY;
  }
  return value;
}

/** Validates and clamps an untrusted `WeatherCoupledSample` payload (`null` on malformed input). */
export function sanitizeWeatherCoupledSample(value: unknown): WeatherCoupledSample | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const rawKind = rec.precipKind;
  if (typeof rawKind !== 'string' || !Object.hasOwn(VALID_PRECIP_KINDS, rawKind)) {
    return null;
  }
  const stormAzRad =
    typeof rec.stormAzRad === 'number' && Number.isFinite(rec.stormAzRad)
      ? rec.stormAzRad
      : undefined;
  const coupledStrength = clampFinite(rec.coupledStrength, 0, 1, 1);
  return {
    precipKind: rawKind as PrecipKind,
    precipRate: clampFinite(rec.precipRate, 0, 1, 0),
    windS_mps: clampFinite(rec.windS_mps, -300, 300, 0),
    windU_mps: clampFinite(rec.windU_mps, -300, 300, 0),
    cloudCover: clampFinite(rec.cloudCover, 0, 1, 0),
    visibilityM: sanitizeDistanceM(rec.visibilityM),
    stormCellDistM: sanitizeDistanceM(rec.stormCellDistM),
    seasonPhase: clampFinite(rec.seasonPhase, 0, 1, 0),
    tempC: clampFinite(rec.tempC, -273.15, 1000, 15),
    airDensity: clampFinite(rec.airDensity, 0, 20, 1),
    coupledStrength,
    ...(stormAzRad !== undefined ? { stormAzRad } : {}),
  };
}

/** Type guard for the private weather-coupled MessagePort handoff message. */
export function isWeatherCoupledPortMessage(value: unknown): value is WeatherCoupledPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (!Object.hasOwn(rec, WEATHER_COUPLED_PORT_FLAG) || rec[WEATHER_COUPLED_PORT_FLAG] !== true) {
    return false;
  }
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createWeatherCoupledRenderSender(port: MessagePort): WeatherCoupledRenderSender {
  let closed = false;
  const post = (payload: WeatherCoupledPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, sample: WeatherCoupledSample): void {
      if (typeof rk !== 'string' || rk.length === 0) return;
      const clean = sanitizeWeatherCoupledSample(sample);
      if (!clean) return;
      post({ type: 'setCoupledSample', ringKey: rk, sample: clean });
    },
    setEnabled(enabled: boolean): void {
      post({ type: 'setCoupledEnabled', enabled: Boolean(enabled) });
    },
    clear(rk?: RingKey): void {
      post(rk ? { type: 'clear', ringKey: rk } : { type: 'clear' });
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

/** Auto-discovered render-worker bridge attaching `?flags=weather-coupled` to `WeatherPass`. */
export function attachWeatherCoupledRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePasses: readonly RenderPass[] = [];
  let activeRingKey: RingKey | null = null;
  let coupledEnabled = false;
  let latestRingKey: RingKey | null = null;
  let latestSample: WeatherCoupledSample | null = null;
  let activePort: MessagePort | null = null;
  let activePortListener: ((ev: MessageEvent) => void) | null = null;

  const applyToPasses = (enabled: boolean, sample: WeatherCoupledSample | null): void => {
    for (const pass of activePasses) {
      if (!takesCoupledWeather(pass)) continue;
      try {
        pass.setCoupledStorms(enabled);
        pass.setWeatherSample(sample);
      } catch (err) {
        obs.error(err, { kind: 'weather-coupled.render-bridge.apply' });
      }
    }
  };

  const applyEnabledOnly = (enabled: boolean): void => {
    for (const pass of activePasses) {
      if (!takesCoupledWeather(pass)) continue;
      try {
        pass.setCoupledStorms(enabled);
      } catch (err) {
        obs.error(err, { kind: 'weather-coupled.render-bridge.enable' });
      }
    }
  };

  const detachPort = (): void => {
    if (activePort && activePortListener) {
      try {
        activePort.removeEventListener('message', activePortListener);
      } catch {
        // Ignore teardown failures on closed ports.
      }
    }
    if (activePort) {
      try {
        activePort.close();
      } catch {
        // Ignore teardown failures on closed ports.
      }
    }
    activePort = null;
    activePortListener = null;
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev.data as Partial<WeatherCoupledPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'setCoupledEnabled') {
      coupledEnabled = Boolean(data.enabled);
      applyEnabledOnly(coupledEnabled);
      return;
    }
    if (data.type === 'clear') {
      if (!data.ringKey || data.ringKey === latestRingKey) {
        latestSample = null;
        latestRingKey = null;
        applyToPasses(coupledEnabled, null);
      }
      return;
    }
    if (data.type === 'setCoupledSample' && typeof data.ringKey === 'string') {
      const clean = sanitizeWeatherCoupledSample(data.sample);
      if (!clean) return;
      coupledEnabled = true;
      latestRingKey = data.ringKey;
      latestSample = clean;
      if (activeRingKey === null || activeRingKey === data.ringKey) {
        applyToPasses(true, clean);
      }
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (!isWeatherCoupledPortMessage(ev.data)) return;
    detachPort();
    activePort = ev.data.port;
    activePortListener = onPortMessage;
    activePort.addEventListener('message', onPortMessage);
    if (typeof activePort.start === 'function') activePort.start();
    coupledEnabled = true;
    applyEnabledOnly(true);
  });

  return {
    ...baseHooks,
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      baseHooks.onPasses?.(passes, ring);
      activePasses = passes;
      if (activeRingKey === null) {
        try {
          activeRingKey = ringKey(ring);
        } catch {
          activeRingKey = null;
        }
      }
      if (coupledEnabled) {
        const matched =
          latestSample && (activeRingKey === null || latestRingKey === activeRingKey)
            ? latestSample
            : null;
        applyToPasses(true, matched);
      }
    },
    onRing(spec: RingSpec) {
      baseHooks.onRing?.(spec);
      let nextKey: RingKey | null = null;
      try {
        nextKey = ringKey(spec);
      } catch {
        nextKey = null;
      }
      if (nextKey !== activeRingKey) {
        activeRingKey = nextKey;
        const matched = latestSample && nextKey && latestRingKey === nextKey ? latestSample : null;
        if (coupledEnabled) {
          applyToPasses(true, matched);
        }
      }
    },
  };
}
