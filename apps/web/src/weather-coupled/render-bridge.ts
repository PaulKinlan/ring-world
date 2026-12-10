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
export const MAX_WEATHER_COUPLED_RING_KEY_CHARS = 256;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function sanitizeRingKey(value: unknown): RingKey | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_WEATHER_COUPLED_RING_KEY_CHARS) return null;
  return value;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Never let telemetry throw inside worker hooks.
  }
}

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
  if (value <= min) return normalizeZero(min);
  if (value >= max) return normalizeZero(max);
  return normalizeZero(value);
}

function sanitizeDistanceM(value: unknown): number {
  if (value === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return Number.POSITIVE_INFINITY;
  }
  return normalizeZero(value);
}

/** Validates and clamps an untrusted `WeatherCoupledSample` payload (`null` on malformed input). */
export function sanitizeWeatherCoupledSample(value: unknown): WeatherCoupledSample | null {
  if (!isPlainRecord(value)) return null;
  const rawKind = ownProp(value, 'precipKind');
  if (typeof rawKind !== 'string' || !Object.hasOwn(VALID_PRECIP_KINDS, rawKind)) {
    return null;
  }
  const rawAz = ownProp(value, 'stormAzRad');
  const stormAzRad =
    typeof rawAz === 'number' && Number.isFinite(rawAz) ? normalizeZero(rawAz) : undefined;
  const coupledStrength = clampFinite(ownProp(value, 'coupledStrength'), 0, 1, 1);
  return {
    precipKind: rawKind as PrecipKind,
    precipRate: clampFinite(ownProp(value, 'precipRate'), 0, 1, 0),
    windS_mps: clampFinite(ownProp(value, 'windS_mps'), -300, 300, 0),
    windU_mps: clampFinite(ownProp(value, 'windU_mps'), -300, 300, 0),
    cloudCover: clampFinite(ownProp(value, 'cloudCover'), 0, 1, 0),
    visibilityM: sanitizeDistanceM(ownProp(value, 'visibilityM')),
    stormCellDistM: sanitizeDistanceM(ownProp(value, 'stormCellDistM')),
    seasonPhase: clampFinite(ownProp(value, 'seasonPhase'), 0, 1, 0),
    tempC: clampFinite(ownProp(value, 'tempC'), -273.15, 1000, 15),
    airDensity: clampFinite(ownProp(value, 'airDensity'), 0, 20, 1),
    coupledStrength,
    ...(stormAzRad !== undefined ? { stormAzRad } : {}),
  };
}

/** Type guard for the private weather-coupled MessagePort handoff message. */
export function isWeatherCoupledPortMessage(value: unknown): value is WeatherCoupledPortMessage {
  if (!isPlainRecord(value)) return false;
  if (ownProp(value, WEATHER_COUPLED_PORT_FLAG) !== true) {
    return false;
  }
  const port = ownProp(value, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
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
      const cleanKey = sanitizeRingKey(rk);
      if (!cleanKey) return;
      const clean = sanitizeWeatherCoupledSample(sample);
      if (!clean) return;
      post({ type: 'setCoupledSample', ringKey: cleanKey, sample: clean });
    },
    setEnabled(enabled: boolean): void {
      post({ type: 'setCoupledEnabled', enabled: Boolean(enabled) });
    },
    clear(rk?: RingKey): void {
      const cleanKey = sanitizeRingKey(rk);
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

/** Auto-discovered render-worker bridge attaching `?flags=weather-coupled` to `WeatherPass`. */
export function attachWeatherCoupledRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBaseHooks: RenderWorkerHooks = isPlainRecord(baseHooks)
    ? (baseHooks as RenderWorkerHooks)
    : {};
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
        safeObsError(err, { kind: 'weather-coupled.render-bridge.apply' });
      }
    }
  };

  const applyEnabledOnly = (enabled: boolean): void => {
    for (const pass of activePasses) {
      if (!takesCoupledWeather(pass)) continue;
      try {
        pass.setCoupledStorms(enabled);
      } catch (err) {
        safeObsError(err, { kind: 'weather-coupled.render-bridge.enable' });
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
    const data = ev?.data;
    if (!isPlainRecord(data)) return;
    const type = ownProp(data, 'type');
    if (type === 'setCoupledEnabled') {
      coupledEnabled = Boolean(ownProp(data, 'enabled'));
      applyEnabledOnly(coupledEnabled);
      return;
    }
    if (type === 'clear') {
      const rawKey = ownProp(data, 'ringKey');
      if (rawKey !== undefined && typeof rawKey !== 'string') return;
      if (!rawKey || rawKey === latestRingKey) {
        latestSample = null;
        latestRingKey = null;
        applyToPasses(coupledEnabled, null);
      }
      return;
    }
    if (type === 'setCoupledSample') {
      const cleanKey = sanitizeRingKey(ownProp(data, 'ringKey'));
      if (!cleanKey) return;
      const clean = sanitizeWeatherCoupledSample(ownProp(data, 'sample'));
      if (!clean) return;
      coupledEnabled = true;
      latestRingKey = cleanKey;
      latestSample = clean;
      if (activeRingKey === null || activeRingKey === cleanKey) {
        applyToPasses(true, clean);
      }
    }
  };

  if (scope && typeof scope.addEventListener === 'function') {
    scope.addEventListener('message', (ev: MessageEvent) => {
      const data = ev?.data;
      if (!isWeatherCoupledPortMessage(data)) return;
      detachPort();
      activePort = data.port;
      activePortListener = onPortMessage;
      try {
        activePort.addEventListener('message', onPortMessage);
        if (typeof activePort.start === 'function') activePort.start();
      } catch {
        detachPort();
        return;
      }
      coupledEnabled = true;
      applyEnabledOnly(true);
    });
  }

  return {
    ...safeBaseHooks,
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      try {
        safeBaseHooks.onPasses?.(passes, ring);
      } catch (err) {
        safeObsError(err, { kind: 'weather-coupled.render-bridge.base-on-passes' });
      }
      activePasses = Array.isArray(passes) ? passes : [];
      try {
        activeRingKey = ring ? ringKey(ring) : activeRingKey;
      } catch {
        activeRingKey = null;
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
      try {
        safeBaseHooks.onRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'weather-coupled.render-bridge.base-on-ring' });
      }
      let nextKey: RingKey | null = null;
      try {
        nextKey = spec ? ringKey(spec) : null;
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
