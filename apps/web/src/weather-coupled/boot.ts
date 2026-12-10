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
/** Upper cap on coupled weather poll interval (ms). */
export const MAX_WEATHER_COUPLED_POLL_MS = 60_000;

/** Compass probe radius (m) for measuring the live storm-front gradient around the camera. */
export const STORM_GRADIENT_PROBE_M = 8_000;

export type StormPreviewMode = 'live' | 'squall' | 'snow' | 'dust';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownFiniteNumber(rec: Record<string, unknown>, key: string, fallback: number): number {
  if (!Object.hasOwn(rec, key)) return fallback;
  const v = rec[key];
  return typeof v === 'number' && Number.isFinite(v) ? (v === 0 ? 0 : v) : fallback;
}

function normalizePreviewMode(value: unknown): StormPreviewMode | null {
  if (value === 'live' || value === 'squall' || value === 'snow' || value === 'dust') {
    return value;
  }
  return null;
}

function safeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function safeRingContext(spec: RingSpec | null | undefined): RingContext | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return sharedMainRingContext(spec);
  } catch {
    return null;
  }
}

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
  const safePrecip = Number.isFinite(precipRate) ? Math.max(0, Math.min(1, precipRate)) : 0;
  const safeCloud = Number.isFinite(cloudCover) ? Math.max(0, Math.min(1, cloudCover)) : 0;
  const prox =
    Number.isFinite(stormCellDistM) && stormCellDistM >= 0
      ? Math.max(0, 1 - Math.min(stormCellDistM, 32_000) / 32_000)
      : 0;
  return safePrecip * 0.55 + prox * 0.35 + safeCloud * 0.1;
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
  if (!isPlainRecord(ctx) || !isPlainRecord(ctx.spec)) return 0;
  const scratch = createWeatherSample();
  const posRec = isPlainRecord(pos) ? pos : {};
  const baseTs0 = ownFiniteNumber(posRec, 'ts0', 0);
  const baseS = ownFiniteNumber(posRec, 's', 0);
  const baseU = ownFiniteNumber(posRec, 'u', 0);
  const baseH = ownFiniteNumber(posRec, 'h', 0);
  const safeTimeS = typeof timeS === 'number' && Number.isFinite(timeS) ? timeS : 0;
  const rawWidth = ctx.spec.widthM;
  const halfW =
    typeof rawWidth === 'number' && Number.isFinite(rawWidth) ? Math.max(1, rawWidth * 0.5) : 1;
  const d =
    typeof probeDistM === 'number' && Number.isFinite(probeDistM)
      ? Math.max(500, Math.min(100_000, probeDistM))
      : STORM_GRADIENT_PROBE_M;

  const probe = (ds: number, du: number): number => {
    const nextS = baseS + ds;
    const clampedS = Number.isFinite(nextS) ? nextS : baseS;
    const clampedU = Math.max(-halfW, Math.min(halfW, baseU + du));
    try {
      weatherInto(ctx, { ts0: baseTs0, s: clampedS, u: clampedU, h: baseH }, safeTimeS, scratch);
      return stormScore(scratch.precipRate, scratch.cloudCover, scratch.stormCellDistM);
    } catch {
      return 0;
    }
  };

  const sPos = probe(d, 0);
  const sNeg = probe(-d, 0);
  const uPos = probe(0, d);
  const uNeg = probe(0, -d);
  const gs = sPos - sNeg;
  const gu = uPos - uNeg;
  if (Number.isFinite(gs) && Number.isFinite(gu) && Math.hypot(gs, gu) > 1e-4) {
    const az = Math.atan2(gu, gs);
    return Number.isFinite(az) ? (az === 0 ? 0 : az) : 0;
  }
  // Fall back smoothly to upwind bearing if the synoptic storm gradient is flat locally.
  try {
    weatherInto(
      ctx,
      { ts0: baseTs0, s: baseS, u: Math.max(-halfW, Math.min(halfW, baseU)), h: baseH },
      safeTimeS,
      scratch,
    );
    if (
      Number.isFinite(scratch.windS_mps) &&
      Number.isFinite(scratch.windU_mps) &&
      Math.hypot(scratch.windS_mps, scratch.windU_mps) > 1e-3
    ) {
      const az = Math.atan2(-scratch.windU_mps, -scratch.windS_mps);
      return Number.isFinite(az) ? (az === 0 ? 0 : az) : 0;
    }
  } catch {
    // Ignore probe errors on malformed ring contexts.
  }
  return 0;
}

function buildPreviewSample(
  mode: Exclude<StormPreviewMode, 'live'>,
  spec: RingSpec,
  baseAzRad: number,
  reducedMotion: boolean,
): WeatherCoupledSample {
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity) && rawDensity > 0
      ? Math.min(1, rawDensity)
      : 0;
  const safeAz = Number.isFinite(baseAzRad) ? (baseAzRad === 0 ? 0 : baseAzRad) : 0;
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
      stormAzRad: safeAz,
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
      stormAzRad: safeAz,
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
    stormAzRad: safeAz,
    coupledStrength: 1,
  };
}

/** Attaches World-Coupled Living Storms polling & render-worker streaming to `app`. */
export function attachWeatherCoupled(
  app: App,
  opts: AttachWeatherCoupledOptions = {},
): WeatherCoupledController {
  const safeOpts: AttachWeatherCoupledOptions = isPlainRecord(opts)
    ? (opts as AttachWeatherCoupledOptions)
    : {};
  const doc = safeOpts.document !== undefined ? safeOpts.document : globalThis.document;
  const sender =
    safeOpts.sender ??
    (safeOpts.renderPort ? createWeatherCoupledRenderSender(safeOpts.renderPort) : null);
  const pollMs =
    typeof safeOpts.pollMs === 'number' && Number.isFinite(safeOpts.pollMs) && safeOpts.pollMs >= 50
      ? Math.min(safeOpts.pollMs, MAX_WEATHER_COUPLED_POLL_MS)
      : WEATHER_COUPLED_POLL_MS;
  let previewMode: StormPreviewMode = resolveStormPreviewMode(
    typeof safeOpts.search === 'string' ? safeOpts.search : undefined,
  );
  let stopped = false;
  let activeSpec: RingSpec | undefined = app?.spec;
  let activeRingKey = safeRingKey(activeSpec);
  let activeCtx: RingContext | null = safeRingContext(activeSpec);
  const scratch = createWeatherSample();

  const isReducedMotion = (): boolean => {
    if (typeof safeOpts.reducedMotion === 'boolean') return safeOpts.reducedMotion;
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
      activeRingKey = safeRingKey(spec);
      activeCtx = safeRingContext(spec);
    }

    let view: ReturnType<NonNullable<App['readCurrentView']>> | null = null;
    try {
      view = app.readCurrentView?.() ?? null;
    } catch {
      view = null;
    }
    const rawPos = view && isPlainRecord(view.pos) ? view.pos : null;
    const pos: RingPos = {
      ts0: rawPos ? ownFiniteNumber(rawPos, 'ts0', 0) : 0,
      s: rawPos ? ownFiniteNumber(rawPos, 's', 0) : 0,
      u: rawPos ? ownFiniteNumber(rawPos, 'u', 0) : 0,
      h: rawPos ? ownFiniteNumber(rawPos, 'h', 10) : 10,
    };
    const timeS =
      view && typeof view.timeS === 'number' && Number.isFinite(view.timeS) ? view.timeS : 0;
    const rawYaw = view?.look?.[0];
    const lookYaw = typeof rawYaw === 'number' && Number.isFinite(rawYaw) ? rawYaw : 0;

    let sample: WeatherCoupledSample;
    let stormAzRad: number;
    if (previewMode === 'live' && activeCtx) {
      const halfW =
        typeof spec.widthM === 'number' && Number.isFinite(spec.widthM)
          ? Math.max(1, spec.widthM * 0.5)
          : 1;
      const clampedU = Math.max(-halfW, Math.min(halfW, pos.u));
      try {
        weatherInto(activeCtx, { ...pos, u: clampedU }, timeS, scratch);
      } catch {
        return;
      }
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
    } else if (previewMode === 'live') {
      return;
    } else {
      stormAzRad = lookYaw;
      sample = buildPreviewSample(previewMode, spec, stormAzRad, isReducedMotion());
    }

    if (activeRingKey) {
      try {
        sender?.send(activeRingKey, sample);
      } catch {
        // Ignore sender failures on torn-down ports.
      }
    }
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
      try {
        doc.dispatchEvent(new CustomEvent(WEATHER_COUPLED_EVENT, { detail }));
      } catch {
        // Never allow external event listeners to crash the polling loop.
      }
    }
  };

  try {
    sender?.setEnabled(true);
  } catch {
    // Ignore sender failures.
  }
  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.((next) => {
      if (stopped || !next || !next.spec) return;
      const prevKey = activeRingKey;
      activeSpec = next.spec;
      activeRingKey = safeRingKey(next.spec);
      activeCtx = safeRingContext(next.spec);
      if (prevKey) {
        try {
          sender?.clear(prevKey);
        } catch {
          // Ignore sender failures.
        }
      }
      emit();
    });
  } catch {
    offRing = undefined;
  }

  emit();
  const timer = setInterval(emit, pollMs);
  (timer as { unref?: () => void }).unref?.();

  return {
    get previewMode() {
      return previewMode;
    },
    setPreviewMode(mode) {
      if (stopped) return;
      const cleanMode = normalizePreviewMode(mode);
      if (!cleanMode) return;
      previewMode = cleanMode;
      emit();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      try {
        offRing?.();
      } catch {
        // Ignore unsubscribe failures.
      }
      try {
        if (activeRingKey) sender?.clear(activeRingKey);
      } catch {
        // Ignore sender teardown failures.
      }
      try {
        sender?.setEnabled(false);
      } catch {
        // Ignore sender teardown failures.
      }
      try {
        sender?.close();
      } catch {
        // Ignore sender teardown failures.
      }
    },
  };
}
