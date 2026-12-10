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
import {
  isWeatherCleanViewActive,
  resolveWeatherHabitatContext,
  type WeatherHabitatProfileContext,
} from './profiles.ts';

/** Default synoptic HUD sampling interval (1 Hz). */
export const SYNOPTIC_WEATHER_POLL_MS = 1_000;
const MIN_SYNOPTIC_POLL_MS = 16;
const MAX_SYNOPTIC_POLL_MS = 60_000;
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
  getProfileContext(): WeatherHabitatProfileContext;
  stop(): void;
}

export interface AttachSynopticWeatherHudOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly initialVisible?: boolean;
  readonly initialMuted?: boolean;
  readonly reducedMotion?: boolean;
  /**
   * When `true` (default) and `app.flags` also enables `?flags=weather`, yields the duplicate
   * bottom-left `ui-weather-hud` card to the unified `?flags=weather` telemetry HUD so two
   * conflicting weather cards never appear simultaneously.
   */
  readonly dedupeWithWeatherFlag?: boolean;
}

/** True when `app.flags` also enables `?flags=weather` (which hosts the unified weather HUD). */
export function hasWeatherFlag(app: Pick<App, 'flags'> | null | undefined): boolean {
  return Array.isArray(app?.flags) && app.flags.includes('weather');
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

function sanitizeIntervalMs(raw: number | undefined): number {
  if (raw === 0) return 0;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return SYNOPTIC_WEATHER_POLL_MS;
  return Math.min(MAX_SYNOPTIC_POLL_MS, Math.max(MIN_SYNOPTIC_POLL_MS, raw));
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown and optional telemetry callbacks so one failure never skips cleanup.
  }
}

function safeRingContext(spec: RingSpec | undefined): RingContext | null {
  if (!spec || typeof spec !== 'object') return null;
  try {
    return sharedMainRingContext(spec);
  } catch {
    return null;
  }
}

function isCleanView(doc: Document | undefined): boolean {
  return isWeatherCleanViewActive(doc);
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

  const habitatCtx = resolveWeatherHabitatContext(spec, pos);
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
  const normalized = normalizeWeatherHudDetail(detailInput) ?? {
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
  };
  if (habitatCtx.onOneillWindow && frontPhase === 'clear' && precipKind === 'none') {
    return { ...normalized, forecastSummary: 'Glass Skylight · Clear' };
  }
  return normalized;
}

function emitWeatherHudEvent(doc: Pick<Document, 'dispatchEvent'>, detail: WeatherHudDetail): void {
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent<WeatherHudDetail>(WEATHER_PRECIP_HUD_EVENT, { detail }));
    } else {
      doc.dispatchEvent({ type: WEATHER_PRECIP_HUD_EVENT, detail } as unknown as Event);
    }
  } catch {
    // Isolate DOM listener throws from controller state transitions and teardown.
  }
}

/** Attaches the lazy-loaded `?flags=weather-precip` synoptic HUD bridge to `app`. */
export function attachSynopticWeatherHud(
  app: App,
  opts: AttachSynopticWeatherHudOptions = {},
): SynopticWeatherHudController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const intervalMs = sanitizeIntervalMs(safeOpts.intervalMs);

  let reducedQuery: MediaQueryList | null = null;
  if (safeOpts.reducedMotion === undefined && typeof win?.matchMedia === 'function') {
    try {
      reducedQuery = win.matchMedia('(prefers-reduced-motion: reduce)');
    } catch {
      reducedQuery = null;
    }
  }

  let stopped = false;
  const delegatedToUnifiedHud =
    safeOpts.dedupeWithWeatherFlag !== false &&
    safeOpts.initialVisible === undefined &&
    hasWeatherFlag(app);
  let visible = safeOpts.initialVisible ?? !delegatedToUnifiedHud;
  let muted = safeOpts.initialMuted ?? false;
  let activeSpec: RingSpec | undefined = app.spec;
  let ctx: RingContext | null = safeRingContext(activeSpec);
  let latestDetail: NormalizedWeatherHudDetail | null = null;
  let latestPos: RingPos = FALLBACK_POS;

  const nowScratch = createWeatherSample();
  const aheadScratch = createWeatherSample();

  const isReducedMotion = (): boolean => safeOpts.reducedMotion ?? reducedQuery?.matches ?? false;

  const emitSnapshot = (detail: NormalizedWeatherHudDetail): void => {
    latestDetail = detail;
    if (doc) emitWeatherHudEvent(doc, detail);
  };

  function sampleNow(): NormalizedWeatherHudDetail | null {
    if (stopped) return null;
    if (activeSpec !== app.spec) {
      activeSpec = app.spec;
      ctx = safeRingContext(activeSpec);
      latestDetail = null;
    }
    if (!ctx || !activeSpec) return null;

    let curView: ReturnType<NonNullable<App['readCurrentView']>> | null = null;
    let liveView: ReturnType<NonNullable<App['readLiveView']>> | null = null;
    try {
      curView = app.readCurrentView?.() ?? null;
      liveView = curView ? null : (app.readLiveView?.() ?? null);
    } catch {
      curView = null;
      liveView = null;
    }
    const rawPos = curView?.pos ?? liveView?.pos ?? null;
    const pos = isFinitePos(rawPos) ? rawPos : FALLBACK_POS;
    latestPos = pos;
    const timeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : 0;

    try {
      weatherInto(ctx, pos, timeS, nowScratch);
      weatherInto(ctx, pos, timeS + LOOKAHEAD_S, aheadScratch);
    } catch {
      return null;
    }

    const detail = buildSynopticWeatherDetail(activeSpec, pos, nowScratch, aheadScratch, {
      active: visible,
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
        active: visible,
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
    if (stopped || !ev) return;
    const raw = (ev as CustomEvent<Partial<WeatherHudActionDetail> | undefined>).detail;
    if (!raw || typeof raw !== 'object') return;
    if (raw.action === 'scan-front') {
      const snap = sampleNow();
      if (snap) {
        safeCall(() =>
          obs.event('web.weather-hud.scan', {
            phase: snap.frontPhase,
            pressureHpa: Math.round(snap.pressureHpa),
          }),
        );
      }
      return;
    }
    if (raw.action === 'toggle-mute') {
      muted = typeof raw.muted === 'boolean' ? raw.muted : !muted;
      safeCall(() => obs.event('web.weather-hud.mute', { muted }));
      replayOrSample();
    }
  };

  const onReducedMotionChange = (): void => {
    if (!stopped) replayOrSample();
  };

  let cleanObserver: MutationObserver | null = null;
  if ((doc?.documentElement || doc?.body) && typeof MutationObserver === 'function') {
    cleanObserver = new MutationObserver(() => {
      if (!stopped) replayOrSample();
    });
    try {
      if (doc.documentElement) {
        cleanObserver.observe(doc.documentElement, {
          attributes: true,
          attributeFilter: ['class'],
        });
      }
      if (doc.body && doc.body !== (doc.documentElement as unknown)) {
        cleanObserver.observe(doc.body, {
          attributes: true,
          attributeFilter: ['class'],
        });
      }
    } catch {
      cleanObserver = null;
    }
  }

  doc?.addEventListener(WEATHER_PRECIP_HUD_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(WEATHER_PRECIP_HUD_ACTION_EVENT, onAction as EventListener);
  reducedQuery?.addEventListener?.('change', onReducedMotionChange);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next || typeof next !== 'object') return;
    activeSpec = next.spec;
    ctx = safeRingContext(next.spec);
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
    getProfileContext: () => resolveWeatherHabitatContext(activeSpec, latestPos),
    stop() {
      if (stopped) return;
      stopped = true;
      visible = false;
      if (timer !== null) safeCall(() => clearInterval(timer));
      safeCall(offRing);
      safeCall(() => cleanObserver?.disconnect());
      cleanObserver = null;
      safeCall(() => reducedQuery?.removeEventListener?.('change', onReducedMotionChange));
      safeCall(() =>
        doc?.removeEventListener(WEATHER_PRECIP_HUD_READY_EVENT, onReady as EventListener),
      );
      safeCall(() =>
        doc?.removeEventListener(WEATHER_PRECIP_HUD_ACTION_EVENT, onAction as EventListener),
      );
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
