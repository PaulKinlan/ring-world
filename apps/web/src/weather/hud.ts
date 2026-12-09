// Lazy-loaded `?flags=weather-precip` synoptic barometer & forecast bridge (`#1660`, `#1827`).
// Streams `@arcward/worldgen` weather telemetry into `@arcward/ui`'s `ui-weather-hud` panel via
// `WEATHER_PRECIP_HUD_EVENT`, handles `scan-front` / `toggle-mute` actions and late-mount replay,
// respects `.aw-clean` and `prefers-reduced-motion`, and cleans up cleanly on ring swap / stop().
import { DEFAULT_AIR_THICKNESS_M } from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  BAROMETER_MIN_HPA,
  type FrontPhase,
  type NormalizedWeatherHudDetail,
  normalizeWeatherHudDetail,
  type PressureTrend,
  STORM_WARNING_DIST_M,
  STORM_WATCH_DIST_M,
  WEATHER_PRECIP_HUD_ACTION_EVENT,
  WEATHER_PRECIP_HUD_EVENT,
  WEATHER_PRECIP_HUD_READY_EVENT,
  type WeatherHudActionDetail,
  type WeatherHudDetail,
  type WeatherPrecipKind,
} from '@arcward/ui';
import {
  createWeatherSample,
  type RingContext,
  type WeatherSample,
  weatherInto,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';

/** Default synoptic HUD sampling interval (1 Hz). */
export const SYNOPTIC_WEATHER_POLL_MS = 1_000;
const LOOKAHEAD_S = 300;
const FALLBACK_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

export interface SynopticWeatherHudController {
  readonly visible: boolean;
  readonly muted: boolean;
  readonly reducedMotion: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): boolean;
  setMuted(muted: boolean): void;
  sampleNow(): NormalizedWeatherHudDetail | null;
  getLatest(): NormalizedWeatherHudDetail | null;
  stop(): void;
}

export interface AttachSynopticWeatherHudOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly initialVisible?: boolean;
  readonly initialMuted?: boolean;
  readonly reducedMotion?: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function isCleanView(doc: Document | undefined): boolean {
  if (!doc) return false;
  return Boolean(
    doc.documentElement?.classList?.contains('aw-clean') ||
      doc.querySelector?.('.aw-ui.aw-clean') !== null,
  );
}

function airThicknessForSpec(spec: RingSpec): number {
  const g = spec.gravityG;
  if (!Number.isFinite(g) || g <= 0) return DEFAULT_AIR_THICKNESS_M;
  return 8500 / Math.max(0.05, g);
}

function computeWindDirDeg(windS: number, windU: number): number {
  if (!Number.isFinite(windS) || !Number.isFinite(windU)) return 0;
  if (Math.abs(windS) < 1e-6 && Math.abs(windU) < 1e-6) return 0;
  const raw = (Math.atan2(windU, windS) * 180) / Math.PI;
  const wrapped = raw % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

function computePressureHpa(spec: RingSpec, hM: number, sample: WeatherSample): number {
  const density = finiteOr(sample.airDensity, 1.2);
  if (density <= 0.005) return BAROMETER_MIN_HPA;
  const specDensity = finiteOr(spec.atmosphere?.density, 1);
  const precipRate = clamp(finiteOr(sample.precipRate, 0), 0, 1);
  const cloudCover = clamp(finiteOr(sample.cloudCover, 0), 0, 1);
  const stormDistM = clamp(finiteOr(sample.stormCellDistM, 50_000), 0, 100_000);
  const prox =
    stormDistM <= STORM_WATCH_DIST_M ? 1 - stormDistM / Math.max(1, STORM_WATCH_DIST_M) : 0;

  const altRatio = Math.max(0, finiteOr(hM, 0)) / Math.max(1, airThicknessForSpec(spec));
  const seaDatum = 1013.2 + clamp((specDensity - 1) * 14, -40, 35);
  const altDrop = clamp(altRatio * 90, 0, 120);
  const stormDrop = precipRate * 16 + cloudCover * 6 + prox * 14;
  return clamp(seaDatum - altDrop - stormDrop, 880, 1060);
}

/**
 * Builds a bounded, sanitized `NormalizedWeatherHudDetail` from current and lookahead
 * `@arcward/worldgen` weather samples, cleanly handling vacuum rings and non-finite inputs.
 */
export function buildSynopticWeatherDetail(
  spec: RingSpec,
  pos: RingPos,
  nowSample: WeatherSample,
  aheadSample: WeatherSample | null,
  opts: { active?: boolean; visible?: boolean; alertsMuted?: boolean } = {},
): NormalizedWeatherHudDetail {
  const active = opts.active ?? true;
  const visible = opts.visible ?? true;
  const alertsMuted = opts.alertsMuted ?? false;

  const airDensity = clamp(finiteOr(nowSample.airDensity, 0), 0, 10);
  if (airDensity <= 0.005) {
    return (
      normalizeWeatherHudDetail({
        active,
        visible,
        pressureHpa: BAROMETER_MIN_HPA,
        pressureTrend: 'steady',
        frontPhase: 'vacuum',
        precipKind: 'none',
        precipRate: 0,
        windSpeedMps: 0,
        windDirDeg: 0,
        cloudCover: 0,
        visibilityM: 50_000,
        stormCellDistM: 100_000,
        tempC: clamp(finiteOr(nowSample.tempC, -40), -120, 90),
        airDensity: 0,
        alertsMuted,
      }) ?? {
        active,
        visible,
        pressureHpa: BAROMETER_MIN_HPA,
        pressureTrend: 'steady',
        frontPhase: 'vacuum',
        precipKind: 'none',
        precipRate: 0,
        windSpeedMps: 0,
        windDirDeg: 0,
        cloudCover: 0,
        visibilityM: 50_000,
        stormCellDistM: 100_000,
        tempC: -40,
        airDensity: 0,
        alertsMuted,
        forecastSummary: 'Vacuum Ring',
      }
    );
  }

  const precipKind: WeatherPrecipKind =
    nowSample.precipKind === 'rain' ||
    nowSample.precipKind === 'snow' ||
    nowSample.precipKind === 'dust'
      ? nowSample.precipKind
      : 'none';
  const precipRate = clamp(finiteOr(nowSample.precipRate, 0), 0, 1);
  const windS = finiteOr(nowSample.windS_mps, 0);
  const windU = finiteOr(nowSample.windU_mps, 0);
  const windSpeedMps = clamp(Math.hypot(windS, windU), 0, 120);
  const windDirDeg = computeWindDirDeg(windS, windU);
  const cloudCover = clamp(finiteOr(nowSample.cloudCover, 0), 0, 1);
  const visibilityM = clamp(finiteOr(nowSample.visibilityM, 20_000), 10, 50_000);
  const stormCellDistM = clamp(finiteOr(nowSample.stormCellDistM, 50_000), 0, 100_000);
  const tempC = clamp(finiteOr(nowSample.tempC, 18), -120, 90);
  const pressureHpa = computePressureHpa(spec, pos.h, nowSample);

  let pressureTrend: PressureTrend = 'steady';
  if (aheadSample) {
    const aheadHpa = computePressureHpa(spec, pos.h, aheadSample);
    const dp = aheadHpa - pressureHpa;
    if (dp <= -0.6) pressureTrend = 'falling';
    else if (dp >= 0.6) pressureTrend = 'rising';
  }
  if (pressureTrend === 'steady' && stormCellDistM <= STORM_WATCH_DIST_M && precipRate > 0.1) {
    pressureTrend = 'falling';
  }

  let frontPhase: FrontPhase = 'clear';
  if (stormCellDistM <= STORM_WARNING_DIST_M || precipRate >= 0.45) {
    frontPhase = 'squall';
  } else if (pressureTrend === 'falling' || stormCellDistM <= STORM_WATCH_DIST_M) {
    frontPhase = 'approaching';
  } else if (pressureTrend === 'rising' && cloudCover > 0.25) {
    frontPhase = 'clearing';
  }

  const detailInput: WeatherHudDetail = {
    active,
    visible,
    pressureHpa,
    pressureTrend,
    frontPhase,
    precipKind,
    precipRate,
    windSpeedMps,
    windDirDeg,
    cloudCover,
    visibilityM,
    stormCellDistM,
    tempC,
    airDensity,
    alertsMuted,
  };
  return (
    normalizeWeatherHudDetail(detailInput) ?? {
      active,
      visible,
      pressureHpa,
      pressureTrend,
      frontPhase,
      precipKind,
      precipRate,
      windSpeedMps,
      windDirDeg,
      cloudCover,
      visibilityM,
      stormCellDistM,
      tempC,
      airDensity,
      alertsMuted,
      forecastSummary: 'Fair Sky',
    }
  );
}

function emitWeatherHudEvent(doc: Pick<Document, 'dispatchEvent'>, detail: WeatherHudDetail): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent<WeatherHudDetail>(WEATHER_PRECIP_HUD_EVENT, { detail }));
  } else {
    doc.dispatchEvent({ type: WEATHER_PRECIP_HUD_EVENT, detail } as unknown as Event);
  }
}

/** Attaches the lazy-loaded `?flags=weather-precip` synoptic HUD bridge to `app`. */
export function attachSynopticWeatherHud(
  app: App,
  opts: AttachSynopticWeatherHudOptions = {},
): SynopticWeatherHudController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const intervalMs = opts.intervalMs ?? SYNOPTIC_WEATHER_POLL_MS;

  const reducedQuery =
    opts.reducedMotion === undefined && typeof win?.matchMedia === 'function'
      ? win.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  let stopped = false;
  let visible = opts.initialVisible ?? true;
  let muted = opts.initialMuted ?? false;
  let activeSpec: RingSpec | undefined = app.spec;
  let ctx: RingContext | null = activeSpec ? sharedMainRingContext(activeSpec) : null;
  let latestDetail: NormalizedWeatherHudDetail | null = null;

  const nowScratch = createWeatherSample();
  const aheadScratch = createWeatherSample();

  const isReducedMotion = (): boolean => opts.reducedMotion ?? reducedQuery?.matches ?? false;

  const emitSnapshot = (detail: NormalizedWeatherHudDetail): void => {
    latestDetail = detail;
    if (doc) emitWeatherHudEvent(doc, detail);
  };

  function sampleNow(): NormalizedWeatherHudDetail | null {
    if (stopped) return null;
    if (activeSpec !== app.spec) {
      activeSpec = app.spec;
      ctx = activeSpec ? sharedMainRingContext(activeSpec) : null;
      latestDetail = null;
    }
    if (!ctx || !activeSpec) return null;

    const curView = app.readCurrentView?.() ?? null;
    const liveView = curView ? null : app.readLiveView?.();
    const rawPos = curView?.pos ?? liveView?.pos ?? null;
    const pos = isFinitePos(rawPos) ? rawPos : FALLBACK_POS;
    const timeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : 0;

    weatherInto(ctx, pos, timeS, nowScratch);
    weatherInto(ctx, pos, timeS + LOOKAHEAD_S, aheadScratch);

    const detail = buildSynopticWeatherDetail(activeSpec, pos, nowScratch, aheadScratch, {
      active: true,
      visible: visible && !isCleanView(doc),
      alertsMuted: muted,
    });
    emitSnapshot(detail);
    return detail;
  }

  function replayOrSample(): void {
    if (stopped || !doc) return;
    if (latestDetail) {
      const refreshed: NormalizedWeatherHudDetail = {
        ...latestDetail,
        active: true,
        visible: visible && !isCleanView(doc),
        alertsMuted: muted,
      };
      emitSnapshot(refreshed);
      return;
    }
    sampleNow();
  }

  const onReady = (): void => {
    if (!stopped) replayOrSample();
  };

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const raw = (ev as CustomEvent<Partial<WeatherHudActionDetail> | undefined>).detail;
    if (!raw || typeof raw !== 'object') return;
    if (raw.action === 'scan-front') {
      const snap = sampleNow();
      if (snap) {
        obs.event('web.weather-hud.scan', {
          phase: snap.frontPhase,
          pressureHpa: Math.round(snap.pressureHpa),
        });
      }
      return;
    }
    if (raw.action === 'toggle-mute') {
      muted = typeof raw.muted === 'boolean' ? raw.muted : !muted;
      obs.event('web.weather-hud.mute', { muted });
      replayOrSample();
    }
  };

  const onReducedMotionChange = (): void => {
    if (!stopped) replayOrSample();
  };

  let cleanObserver: MutationObserver | null = null;
  if (doc?.documentElement && typeof MutationObserver === 'function') {
    cleanObserver = new MutationObserver(() => {
      if (!stopped) replayOrSample();
    });
    try {
      cleanObserver.observe(doc.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
      });
    } catch {
      cleanObserver = null;
    }
  }

  doc?.addEventListener(WEATHER_PRECIP_HUD_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(WEATHER_PRECIP_HUD_ACTION_EVENT, onAction as EventListener);
  reducedQuery?.addEventListener?.('change', onReducedMotionChange);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    activeSpec = next.spec;
    ctx = sharedMainRingContext(next.spec);
    latestDetail = null;
    sampleNow();
  });

  const timer =
    intervalMs > 0
      ? setInterval(() => {
          sampleNow();
        }, intervalMs)
      : null;

  sampleNow();

  return {
    get visible() {
      return visible && !isCleanView(doc);
    },
    get muted() {
      return muted;
    },
    get reducedMotion() {
      return isReducedMotion();
    },
    setVisible(next: boolean) {
      if (stopped) return;
      visible = Boolean(next);
      replayOrSample();
    },
    toggleVisible() {
      if (stopped) return false;
      visible = !visible;
      replayOrSample();
      return visible;
    },
    setMuted(next: boolean) {
      if (stopped) return;
      muted = Boolean(next);
      replayOrSample();
    },
    sampleNow,
    getLatest: () => latestDetail,
    stop() {
      if (stopped) return;
      stopped = true;
      visible = false;
      if (timer !== null) clearInterval(timer);
      offRing?.();
      cleanObserver?.disconnect();
      cleanObserver = null;
      reducedQuery?.removeEventListener?.('change', onReducedMotionChange);
      doc?.removeEventListener(WEATHER_PRECIP_HUD_READY_EVENT, onReady as EventListener);
      doc?.removeEventListener(WEATHER_PRECIP_HUD_ACTION_EVENT, onAction as EventListener);
      latestDetail = null;
      ctx = null;
      activeSpec = undefined;
      if (doc) {
        emitWeatherHudEvent(doc, {
          active: false,
          visible: false,
          precipKind: 'none',
          airDensity: 1.2,
          alertsMuted: muted,
        });
      }
    },
  };
}
