// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=weather` (#1369):
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` via `import.meta.glob` so
// `apps/web/src/weather/boot.ts` streams live `WeatherSample` snapshots directly into
// `WeatherPass.setWeatherSample(...)` without editing `workers/render.ts` or `@arcward/core`.
// Replays the active ring's sample on WebGPU device recovery (`onPasses`) and clears safely
// across ring switches (`onRing`) and teardown.
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { PrecipKind } from '@arcward/worldgen';

export interface WeatherRenderSample {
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
}

export const WEATHER_PORT_FLAG = '__arcwardWeatherPort';

/** WCAG 2.2 SC 2.3.1 bounded peak HDR flash matching `WeatherPass` (`LIGHTNING_MAX_INTENSITY`). */
export const LIGHTNING_FLASH_MAX_INTENSITY = 0.18;

/** Minimum interval between manual sky flashes (`<= 0.83 Hz << 3 Hz` WCAG flash threshold). */
export const LIGHTNING_FLASH_MIN_GAP_MS = 1_200;

const VALID_PRECIP_KINDS: Readonly<Record<PrecipKind, true>> = {
  none: true,
  rain: true,
  snow: true,
  dust: true,
};

export interface WeatherPortMessage {
  readonly [WEATHER_PORT_FLAG]: true;
  readonly port: MessagePort;
}

export type WeatherPortPayload =
  | {
      readonly type: 'setWeatherSample';
      readonly ringKey: RingKey;
      readonly sample: WeatherRenderSample;
    }
  | {
      readonly type: 'triggerFlash';
      readonly ringKey: RingKey;
      readonly intensity: number;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface WeatherPassTaker {
  setWeatherSample(sample: WeatherRenderSample | null): void;
  setDebugOverride?: (override: { readonly lightningFlash?: number } | null) => void;
}

export interface WeatherRenderSender {
  send(ringKey: RingKey, sample: WeatherRenderSample): void;
  triggerFlash?(ringKey: RingKey, intensity?: number): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesWeatherSample = (pass: RenderPass): pass is RenderPass & WeatherPassTaker =>
  typeof pass === 'object' &&
  pass !== null &&
  typeof (pass as Partial<WeatherPassTaker>).setWeatherSample === 'function';

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return Object.is(fallback, -0) ? 0 : fallback;
  if (value <= min) return Object.is(min, -0) ? 0 : min;
  if (value >= max) return Object.is(max, -0) ? 0 : max;
  return Object.is(value, -0) ? 0 : value;
}

function sanitizeDistanceM(value: unknown): number {
  if (value === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return Number.POSITIVE_INFINITY;
  }
  return value;
}

/** Validates and clamps an untrusted `WeatherRenderSample` payload (`null` on malformed input). */
export function sanitizeWeatherSample(value: unknown): WeatherRenderSample | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const rawKind = rec.precipKind;
  if (typeof rawKind !== 'string' || !Object.hasOwn(VALID_PRECIP_KINDS, rawKind)) {
    return null;
  }
  const precipKind = rawKind as PrecipKind;
  return {
    precipKind,
    precipRate: clampFinite(rec.precipRate, 0, 1, 0),
    windS_mps: clampFinite(rec.windS_mps, -300, 300, 0),
    windU_mps: clampFinite(rec.windU_mps, -300, 300, 0),
    cloudCover: clampFinite(rec.cloudCover, 0, 1, 0),
    visibilityM: sanitizeDistanceM(rec.visibilityM),
    stormCellDistM: sanitizeDistanceM(rec.stormCellDistM),
    seasonPhase: clampFinite(rec.seasonPhase, 0, 1, 0),
    tempC: clampFinite(rec.tempC, -273.15, 1000, 15),
    airDensity: clampFinite(rec.airDensity, 0, 20, 1),
  };
}

/** Type guard for the private pre/post-init weather MessagePort handoff message. */
export function isWeatherPortMessage(value: unknown): value is WeatherPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (!Object.hasOwn(rec, WEATHER_PORT_FLAG) || rec[WEATHER_PORT_FLAG] !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createWeatherRenderSender(port: MessagePort): WeatherRenderSender {
  let closed = false;
  const post = (payload: WeatherPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, sample: WeatherRenderSample): void {
      if (typeof rk !== 'string' || rk.length === 0) return;
      const clean = sanitizeWeatherSample(sample);
      if (!clean) return;
      post({ type: 'setWeatherSample', ringKey: rk, sample: clean });
    },
    triggerFlash(rk: RingKey, intensity = 0.85): void {
      if (typeof rk !== 'string' || rk.length === 0) return;
      const cleanIntensity = clampFinite(intensity, 0.2, 1, 0.85);
      post({ type: 'triggerFlash', ringKey: rk, intensity: cleanIntensity });
    },
    clear(rk?: RingKey): void {
      if (rk !== undefined && typeof rk !== 'string') return;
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
 * Composes a weather `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts` auto-discovers it via `render-bridges.ts`). Strictly inert
 * with zero overhead when `?flags=weather` is off.
 */
export function attachWeatherRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestSample: {
    readonly ringKey: RingKey;
    readonly sample: WeatherRenderSample;
  } | null = null;
  let takers: WeatherPassTaker[] = [];
  let flashTimers: Array<ReturnType<typeof setTimeout>> = [];
  let activeFlash = false;
  let lastFlashWallMs = Number.NEGATIVE_INFINITY;

  const pushToTakers = (sample: WeatherRenderSample | null): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setWeatherSample(sample);
      } catch (err) {
        obs.error(err, { kind: 'render.weather.set' });
      }
    }
  };

  const pushFlashToTakers = (flash: number | null): void => {
    const override =
      flash !== null && Number.isFinite(flash) && flash > 0
        ? { lightningFlash: Math.min(LIGHTNING_FLASH_MAX_INTENSITY, flash) }
        : null;
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker || typeof taker.setDebugOverride !== 'function') continue;
      try {
        taker.setDebugOverride(override);
      } catch (err) {
        obs.error(err, { kind: 'render.weather.flash' });
      }
    }
  };

  const clearFlash = (): void => {
    for (let i = 0; i < flashTimers.length; i++) {
      clearTimeout(flashTimers[i]);
    }
    flashTimers = [];
    if (activeFlash) {
      activeFlash = false;
      pushFlashToTakers(null);
    }
  };

  const triggerFlashPulse = (intensity: number): void => {
    const now = Date.now();
    if (now - lastFlashWallMs < LIGHTNING_FLASH_MIN_GAP_MS) return;
    lastFlashWallMs = now;

    clearFlash();
    const peak = LIGHTNING_FLASH_MAX_INTENSITY * clampFinite(intensity, 0.2, 1, 0.85);
    activeFlash = true;
    pushFlashToTakers(peak);

    flashTimers.push(
      setTimeout(() => {
        if (activeFlash) pushFlashToTakers(peak * 0.55);
      }, 90),
      setTimeout(() => {
        if (activeFlash) pushFlashToTakers(peak * 0.22);
      }, 190),
      setTimeout(() => {
        flashTimers = [];
        if (activeFlash) {
          activeFlash = false;
          pushFlashToTakers(null);
        }
      }, 320),
    );
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (
      latestSample !== null &&
      (activeRingKey === null || latestSample.ringKey === activeRingKey)
    ) {
      pushToTakers(latestSample.sample);
    } else {
      pushToTakers(null);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev.data as Partial<WeatherPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'clear') {
      if (data.ringKey !== undefined && typeof data.ringKey !== 'string') return;
      if (data.ringKey === undefined || latestSample?.ringKey === data.ringKey) {
        latestSample = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        clearFlash();
        pushToTakers(null);
      }
      return;
    }
    if (
      data.type === 'triggerFlash' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0
    ) {
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        triggerFlashPulse(clampFinite(data.intensity, 0.2, 1, 0.85));
      }
      return;
    }
    if (
      data.type === 'setWeatherSample' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0
    ) {
      const clean = sanitizeWeatherSample(data.sample);
      if (!clean) return;
      latestSample = { ringKey: data.ringKey, sample: clean };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(clean);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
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

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (!isWeatherPortMessage(ev.data)) return;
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
        clearFlash();
        if (latestSample !== null && nextKey !== null && latestSample.ringKey !== nextKey) {
          latestSample = null;
        }
        replayActive();
      }
      baseHooks.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      clearFlash();
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesWeatherSample) : [];
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}
