// Lazy runtime for `?flags=weather-coupled` (World-Coupled Living Storms, Concept Sweep Lens 2 #1):
// Computes real world-space storm-front bearing (`stormAzRad`) by probing `@arcward/worldgen`'s
// `weatherInto` across a 4-point compass stencil around the player and streams live coupled
// storm state into `WeatherPass` via `createWeatherCoupledRenderSender`.
import type { RingPos, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { createWeatherSample, type RingContext, weatherInto } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  createWeatherCoupledRenderSender,
  type WeatherCoupledRenderSender,
  type WeatherCoupledSample,
} from './render-bridge.ts';

/** CustomEvent dispatched whenever World-Coupled Living Storms pushes an updated state snapshot. */
export const WEATHER_COUPLED_EVENT = 'arcward:weather-coupled';

/** Default coupled weather poll cadence (2 Hz). */
export const WEATHER_COUPLED_POLL_MS = 500;

/** Compass probe radius (m) for measuring the live storm-front gradient around the camera. */
export const STORM_GRADIENT_PROBE_M = 8_000;

export type StormPreviewMode = 'live' | 'squall' | 'snow' | 'dust';

export interface WeatherCoupledDetail {
  readonly ringKey: string;
  readonly previewMode: StormPreviewMode;
  readonly stormAzRad: number;
  readonly stormIntensity: number;
  readonly sample: WeatherCoupledSample;
}

export interface WeatherCoupledController {
  readonly previewMode: StormPreviewMode;
  setPreviewMode(mode: StormPreviewMode): void;
  stop(): void;
}

export interface AttachWeatherCoupledOptions {
  readonly renderPort?: MessagePort;
  readonly sender?: WeatherCoupledRenderSender;
  readonly search?: string;
  readonly pollMs?: number;
  readonly document?: Document;
  readonly reducedMotion?: boolean;
}

/** Parses optional `?storm=squall|snow|dust|live` query preview override (defaults to `'live'`). */
export function resolveStormPreviewMode(search: string | undefined): StormPreviewMode {
  if (!search) return 'live';
  try {
    const raw = new URLSearchParams(search).get('storm')?.trim().toLowerCase();
    if (raw === 'squall' || raw === 'rain') return 'squall';
    if (raw === 'snow') return 'snow';
    if (raw === 'dust') return 'dust';
  } catch {
    // Ignore malformed query strings and default to live synoptic weather.
  }
  return 'live';
}

function stormScore(precipRate: number, cloudCover: number, stormCellDistM: number): number {
  const prox = Number.isFinite(stormCellDistM)
    ? Math.max(0, 1 - Math.min(stormCellDistM, 32_000) / 32_000)
    : 0;
  return precipRate * 0.55 + prox * 0.35 + cloudCover * 0.1;
}

/**
 * Estimates the world-space azimuth `atan2(du, ds)` toward the densest approaching storm front
 * around `pos` using a 4-point compass gradient probe over `@arcward/worldgen`'s `weatherInto`.
 */
export function estimateStormFrontAzimuthRad(
  ctx: RingContext,
  pos: RingPos,
  timeS: number,
  probeDistM = STORM_GRADIENT_PROBE_M,
): number {
  const scratch = createWeatherSample();
  const baseTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const baseS = Number.isFinite(pos.s) ? pos.s : 0;
  const baseU = Number.isFinite(pos.u) ? pos.u : 0;
  const baseH = Number.isFinite(pos.h) ? pos.h : 0;
  const halfW = Math.max(1, ctx.spec.widthM * 0.5);
  const d = Math.max(500, Number.isFinite(probeDistM) ? probeDistM : STORM_GRADIENT_PROBE_M);

  const probe = (ds: number, du: number): number => {
    const clampedU = Math.max(-halfW, Math.min(halfW, baseU + du));
    weatherInto(ctx, { ts0: baseTs0, s: baseS + ds, u: clampedU, h: baseH }, timeS, scratch);
    return stormScore(scratch.precipRate, scratch.cloudCover, scratch.stormCellDistM);
  };

  const sPos = probe(d, 0);
  const sNeg = probe(-d, 0);
  const uPos = probe(0, d);
  const uNeg = probe(0, -d);
  const gs = sPos - sNeg;
  const gu = uPos - uNeg;
  if (Math.hypot(gs, gu) > 1e-4) {
    return Math.atan2(gu, gs);
  }
  // Fall back smoothly to upwind bearing if the synoptic storm gradient is flat locally.
  weatherInto(
    ctx,
    { ts0: baseTs0, s: baseS, u: Math.max(-halfW, Math.min(halfW, baseU)), h: baseH },
    timeS,
    scratch,
  );
  if (Math.hypot(scratch.windS_mps, scratch.windU_mps) > 1e-3) {
    return Math.atan2(-scratch.windU_mps, -scratch.windS_mps);
  }
  return 0;
}

function buildPreviewSample(
  mode: Exclude<StormPreviewMode, 'live'>,
  spec: RingSpec,
  baseAzRad: number,
  reducedMotion: boolean,
): WeatherCoupledSample {
  const airDensity = spec.atmosphere.density > 0 ? Math.min(1, spec.atmosphere.density) : 0;
  if (mode === 'snow') {
    return {
      precipKind: 'snow',
      precipRate: 0.85,
      windS_mps: 18,
      windU_mps: -9,
      cloudCover: 0.92,
      visibilityM: 1_200,
      stormCellDistM: 4_500,
      seasonPhase: 0.1,
      tempC: -4,
      airDensity,
      stormAzRad: baseAzRad,
      coupledStrength: 1,
    };
  }
  if (mode === 'dust') {
    return {
      precipKind: 'dust',
      precipRate: 0.82,
      windS_mps: 26,
      windU_mps: 11,
      cloudCover: 0.55,
      visibilityM: 900,
      stormCellDistM: 6_000,
      seasonPhase: 0.5,
      tempC: 36,
      airDensity,
      stormAzRad: baseAzRad,
      coupledStrength: 1,
    };
  }
  return {
    precipKind: 'rain',
    precipRate: 0.9,
    windS_mps: 24,
    windU_mps: -11,
    cloudCover: 0.95,
    visibilityM: 1_400,
    stormCellDistM: reducedMotion ? 10_000 : 2_800,
    seasonPhase: 0.3,
    tempC: 12,
    airDensity,
    stormAzRad: baseAzRad,
    coupledStrength: 1,
  };
}

/** Attaches World-Coupled Living Storms polling & render-worker streaming to `app`. */
export function attachWeatherCoupled(
  app: App,
  opts: AttachWeatherCoupledOptions = {},
): WeatherCoupledController {
  const doc = opts.document ?? globalThis.document;
  const sender =
    opts.sender ?? (opts.renderPort ? createWeatherCoupledRenderSender(opts.renderPort) : null);
  const pollMs =
    typeof opts.pollMs === 'number' && Number.isFinite(opts.pollMs) && opts.pollMs >= 50
      ? opts.pollMs
      : WEATHER_COUPLED_POLL_MS;
  let previewMode: StormPreviewMode = resolveStormPreviewMode(opts.search);
  let stopped = false;
  let activeSpec: RingSpec | undefined = app?.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let activeCtx: RingContext | null = activeSpec ? sharedMainRingContext(activeSpec) : null;
  const scratch = createWeatherSample();

  const isReducedMotion = (): boolean => {
    if (typeof opts.reducedMotion === 'boolean') return opts.reducedMotion;
    try {
      return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    } catch {
      return false;
    }
  };

  const emit = (): void => {
    if (stopped || !app || typeof app !== 'object') return;
    const spec = app.spec ?? activeSpec;
    if (!spec) return;
    if (spec !== activeSpec || !activeCtx) {
      activeSpec = spec;
      activeRingKey = ringKey(spec);
      activeCtx = sharedMainRingContext(spec);
    }

    const view = app.readCurrentView?.() ?? null;
    const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 10 };
    const timeS = view?.timeS ?? 0;
    const lookYaw = view?.look?.[0] ?? 0;

    let sample: WeatherCoupledSample;
    let stormAzRad: number;
    if (previewMode === 'live') {
      const halfW = Math.max(1, spec.widthM * 0.5);
      const clampedU = Math.max(-halfW, Math.min(halfW, pos.u));
      weatherInto(activeCtx, { ...pos, u: clampedU }, timeS, scratch);
      stormAzRad = estimateStormFrontAzimuthRad(activeCtx, pos, timeS);
      sample = {
        precipKind: scratch.precipKind,
        precipRate: scratch.precipRate,
        windS_mps: scratch.windS_mps,
        windU_mps: scratch.windU_mps,
        cloudCover: scratch.cloudCover,
        visibilityM: scratch.visibilityM,
        stormCellDistM:
          isReducedMotion() && scratch.stormCellDistM < 8_000
            ? Math.max(scratch.stormCellDistM, 8_000)
            : scratch.stormCellDistM,
        seasonPhase: scratch.seasonPhase,
        tempC: scratch.tempC,
        airDensity: scratch.airDensity,
        stormAzRad,
        coupledStrength: 1,
      };
    } else {
      stormAzRad = lookYaw;
      sample = buildPreviewSample(previewMode, spec, stormAzRad, isReducedMotion());
    }

    sender?.send(activeRingKey, sample);
    if (doc && typeof doc.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      const stormIntensity = Number.isFinite(sample.stormCellDistM)
        ? Math.max(0, Math.min(1, 1 - (sample.stormCellDistM - 2_000) / 30_000))
        : 0;
      const detail: WeatherCoupledDetail = {
        ringKey: activeRingKey,
        previewMode,
        stormAzRad,
        stormIntensity,
        sample,
      };
      doc.dispatchEvent(new CustomEvent(WEATHER_COUPLED_EVENT, { detail }));
    }
  };

  sender?.setEnabled(true);
  const offRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    const prevKey = activeRingKey;
    activeSpec = next.spec;
    activeRingKey = ringKey(next.spec);
    activeCtx = sharedMainRingContext(next.spec);
    if (prevKey) sender?.clear(prevKey);
    emit();
  });

  emit();
  const timer = setInterval(emit, pollMs);

  return {
    get previewMode() {
      return previewMode;
    },
    setPreviewMode(mode) {
      if (stopped) return;
      previewMode = mode;
      emit();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      offRing?.();
      if (activeRingKey) sender?.clear(activeRingKey);
      sender?.setEnabled(false);
      sender?.close();
    },
  };
}
