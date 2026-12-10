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

export const WEATHER_PACKED_STRIDE = 10;

const PRECIP_KIND_ORDER: readonly PrecipKind[] = ['none', 'rain', 'snow', 'dust'];
const PRECIP_KIND_TO_INDEX: Readonly<Record<PrecipKind, number>> = {
  none: 0,
  rain: 1,
  snow: 2,
  dust: 3,
};

export type WeatherPortPayload =
  | {
      readonly type: 'setWeatherSample';
      readonly ringKey: RingKey;
      readonly sample: WeatherRenderSample;
    }
  | {
      readonly type: 'setWeatherPacked';
      readonly ringKey: RingKey;
      readonly data: Float64Array | Float32Array;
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

const MAX_WEATHER_RING_KEY_CHARS = 256;

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Isolate telemetry errors from render-worker bridge dispatch.
  }
}

function isValidRingKey(raw: unknown): raw is RingKey {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_WEATHER_RING_KEY_CHARS;
}

function unrefTimer(handle: ReturnType<typeof setTimeout>): void {
  (handle as unknown as { unref?: () => void }).unref?.();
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
  return value === 0 ? 0 : value;
}

/** Validates and clamps an untrusted `WeatherRenderSample` payload (`null` on malformed input). */
export function sanitizeWeatherSample(value: unknown): WeatherRenderSample | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const rawKind = ownField(rec, 'precipKind');
  if (typeof rawKind !== 'string' || !Object.hasOwn(VALID_PRECIP_KINDS, rawKind)) {
    return null;
  }
  const precipKind = rawKind as PrecipKind;
  return {
    precipKind,
    precipRate: clampFinite(ownField(rec, 'precipRate'), 0, 1, 0),
    windS_mps: clampFinite(ownField(rec, 'windS_mps'), -300, 300, 0),
    windU_mps: clampFinite(ownField(rec, 'windU_mps'), -300, 300, 0),
    cloudCover: clampFinite(ownField(rec, 'cloudCover'), 0, 1, 0),
    visibilityM: sanitizeDistanceM(ownField(rec, 'visibilityM')),
    stormCellDistM: sanitizeDistanceM(ownField(rec, 'stormCellDistM')),
    seasonPhase: clampFinite(ownField(rec, 'seasonPhase'), 0, 1, 0),
    tempC: clampFinite(ownField(rec, 'tempC'), -273.15, 1000, 15),
    airDensity: clampFinite(ownField(rec, 'airDensity'), 0, 20, 1),
  };
}

/** Type guard for the private pre/post-init weather MessagePort handoff message. */
export function isWeatherPortMessage(value: unknown): value is WeatherPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (ownField(rec, WEATHER_PORT_FLAG) !== true) return false;
  const port = ownField(rec, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Packs a sanitized `WeatherRenderSample` into a transferable 10-element typed array. */
export function packWeatherSample(sample: WeatherRenderSample): Float64Array {
  const out = new Float64Array(WEATHER_PACKED_STRIDE);
  out[0] = Object.hasOwn(PRECIP_KIND_TO_INDEX, sample.precipKind)
    ? PRECIP_KIND_TO_INDEX[sample.precipKind]
    : 0;
  out[1] = sample.precipRate;
  out[2] = sample.windS_mps;
  out[3] = sample.windU_mps;
  out[4] = sample.cloudCover;
  out[5] = sample.visibilityM;
  out[6] = sample.stormCellDistM;
  out[7] = sample.seasonPhase;
  out[8] = sample.tempC;
  out[9] = sample.airDensity;
  return out;
}

/** Unpacks and validates a transferred `Float64Array`/`Float32Array` weather payload. */
export function unpackWeatherSample(raw: unknown): WeatherRenderSample | null {
  if (
    !(raw instanceof Float64Array || raw instanceof Float32Array) ||
    raw.length < WEATHER_PACKED_STRIDE
  ) {
    return null;
  }
  const kindIdx = Math.trunc(raw[0] ?? -1);
  if (kindIdx < 0 || kindIdx >= PRECIP_KIND_ORDER.length) return null;
  const precipKind = PRECIP_KIND_ORDER[kindIdx];
  if (!precipKind) return null;
  return {
    precipKind,
    precipRate: clampFinite(raw[1], 0, 1, 0),
    windS_mps: clampFinite(raw[2], -300, 300, 0),
    windU_mps: clampFinite(raw[3], -300, 300, 0),
    cloudCover: clampFinite(raw[4], 0, 1, 0),
    visibilityM: sanitizeDistanceM(raw[5]),
    stormCellDistM: sanitizeDistanceM(raw[6]),
    seasonPhase: clampFinite(raw[7], 0, 1, 0),
    tempC: clampFinite(raw[8], -273.15, 1000, 15),
    airDensity: clampFinite(raw[9], 0, 20, 1),
  };
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createWeatherRenderSender(port: MessagePort): WeatherRenderSender {
  const safePort =
    port && typeof port === 'object' && typeof port.postMessage === 'function' ? port : null;
  let closed = !safePort;
  const post = (payload: WeatherPortPayload, transfer?: Transferable[]): void => {
    if (closed || !safePort) return;
    try {
      if (transfer && transfer.length > 0) {
        safePort.postMessage(payload, transfer);
      } else {
        safePort.postMessage(payload);
      }
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(rk: RingKey, sample: WeatherRenderSample): void {
      if (!isValidRingKey(rk)) return;
      const clean = sanitizeWeatherSample(sample);
      if (!clean) return;
      const data = packWeatherSample(clean);
      post({ type: 'setWeatherPacked', ringKey: rk, data }, [data.buffer]);
    },
    triggerFlash(rk: RingKey, intensity = 0.85): void {
      if (!isValidRingKey(rk)) return;
      const cleanIntensity = clampFinite(intensity, 0.2, 1, 0.85);
      post({ type: 'triggerFlash', ringKey: rk, intensity: cleanIntensity });
    },
    clear(rk?: RingKey): void {
      if (rk !== undefined && !isValidRingKey(rk)) return;
      post(rk !== undefined ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        safePort?.close?.();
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
  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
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
        safeObsError(err, { kind: 'render.weather.set' });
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
        safeObsError(err, { kind: 'render.weather.flash' });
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

    const t1 = setTimeout(() => {
      if (activeFlash) pushFlashToTakers(peak * 0.55);
    }, 90);
    const t2 = setTimeout(() => {
      if (activeFlash) pushFlashToTakers(peak * 0.22);
    }, 190);
    const t3 = setTimeout(() => {
      flashTimers = [];
      if (activeFlash) {
        activeFlash = false;
        pushFlashToTakers(null);
      }
    }, 320);
    unrefTimer(t1);
    unrefTimer(t2);
    unrefTimer(t3);
    flashTimers.push(t1, t2, t3);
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
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const data = raw as Record<string, unknown>;
    const msgType = ownField(data, 'type');
    if (msgType === 'clear') {
      const rk = ownField(data, 'ringKey');
      if (rk !== undefined && !isValidRingKey(rk)) return;
      if (rk === undefined || latestSample?.ringKey === rk) {
        latestSample = null;
      }
      if (rk === undefined || activeRingKey === null || rk === activeRingKey) {
        clearFlash();
        pushToTakers(null);
      }
      return;
    }
    if (msgType === 'triggerFlash') {
      const rk = ownField(data, 'ringKey');
      if (!isValidRingKey(rk)) return;
      if (activeRingKey === null || rk === activeRingKey) {
        triggerFlashPulse(clampFinite(ownField(data, 'intensity'), 0.2, 1, 0.85));
      }
      return;
    }
    if (msgType === 'setWeatherPacked') {
      const rk = ownField(data, 'ringKey');
      if (!isValidRingKey(rk)) return;
      const clean = unpackWeatherSample(ownField(data, 'data'));
      if (!clean) return;
      latestSample = { ringKey: rk, sample: clean };
      if (activeRingKey === null || rk === activeRingKey) {
        pushToTakers(clean);
      }
      return;
    }
    if (msgType === 'setWeatherSample') {
      const rk = ownField(data, 'ringKey');
      if (!isValidRingKey(rk)) return;
      const clean = sanitizeWeatherSample(ownField(data, 'sample'));
      if (!clean) return;
      latestSample = { ringKey: rk, sample: clean };
      if (activeRingKey === null || rk === activeRingKey) {
        pushToTakers(clean);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore stale listener removal errors.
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
      // Ignore port attachment errors on closed or stubbed ports.
    }
  };

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (!isWeatherPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  } catch {
    // Isolate worker-scope registration failures.
  }

  return {
    onInit(init) {
      try {
        safeHooks.onInit?.(init);
      } catch (err) {
        safeObsError(err, { kind: 'render.weather.onInit' });
      }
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
      try {
        safeHooks.onRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.weather.onRing' });
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      clearFlash();
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesWeatherSample) : [];
      replayActive();
      try {
        safeHooks.onPasses?.(passes, ring);
      } catch (err) {
        safeObsError(err, { kind: 'render.weather.onPasses' });
      }
    },
  };
}
