// Runtime bridge for `?flags=terminator-weather` (docs/tasks/terminator-microclimate.md, #1106).
// Lazily loaded only when `?flags=terminator-weather` is active: evaluates the deterministic
// `@arcward/sim` microclimate solver against live view pose, time, artificial repairs, and
// `@arcward/worldgen` climate, emitting low-frequency `obs` transitions and WCAG 2.2 AA
// directional captions (`AUDIO_SOUNDSCAPE_CUE_EVENT`) when entering dawn mist or dusk gusts.
import { absS, floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  createTerminatorMicroclimateSample,
  evaluateTerminatorMicroclimateInto,
  type TerminatorClimateProvider,
  type TerminatorMicroclimateSample,
  type TerminatorWeatherPhase,
} from '@arcward/sim';
import {
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  type AudioCaptionCue,
  type AudioCaptionDirection,
} from '@arcward/ui';
import { climateInto, createClimateSample, type RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';

const DEFAULT_POLL_MS = 250;
const MIN_POLL_MS = 20;
const MAX_POLL_MS = 60_000;
const CAPTION_COOLDOWN_MS = 12_000;
const CLIMATE_REFRESH_M = 250;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown and dispatch errors so cleanup/polling continues cleanly.
  }
}

function safeNowMs(clock: () => number): number | null {
  try {
    const t = clock();
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

function safeAbsSM(ts0: number, s: number, circumferenceM: number): number {
  const raw = absS({ ts0, s, u: 0, h: 0 });
  if (Number.isFinite(raw)) return floorMod(raw, circumferenceM);
  const tilesAround = circumferenceM / TILE_BASE_M;
  const wrappedTs0 = floorMod(ts0, tilesAround);
  return floorMod(wrappedTs0 * TILE_BASE_M + floorMod(s, circumferenceM), circumferenceM);
}

/**
 * Converts an active `TerminatorMicroclimateSample` and camera yaw into a WCAG 2.2 AA
 * directional `AudioCaptionCue`, or `null` when outside the terminator penumbra.
 */
export function computeTerminatorCaptionCue(
  sample: Readonly<TerminatorMicroclimateSample>,
  yawRad: number,
  nowMs: number,
): AudioCaptionCue | null {
  if (!sample || sample.phase === 'none') return null;

  const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
  const safeTsMs = Number.isFinite(nowMs) ? nowMs : 0;
  const gustS = Number.isFinite(sample.gustS) ? sample.gustS : 0;
  const gustU = Number.isFinite(sample.gustU) ? sample.gustU : 0;
  const gustMag = Math.hypot(gustS, gustU);
  let pan = 0;
  if (gustMag > 0.25) {
    // Camera right vector is `(-sin yaw, cos yaw)` in `(s, u)`; wind blows toward `(gustS, gustU)`
    // so the incoming gust arrives from `(-gustS, -gustU)`.
    pan = clamp((gustS * Math.sin(safeYaw) - gustU * Math.cos(safeYaw)) / gustMag, -1, 1);
  }
  const direction: AudioCaptionDirection = pan < -0.25 ? 'left' : pan > 0.25 ? 'right' : 'center';
  const mist = clamp01(sample.mistDensity);
  const dew = clamp01(sample.dewGlint);
  const audioGust = clamp01(sample.audioGustLevel);

  if (sample.phase === 'dawn') {
    const label = mist >= 0.3 ? 'Dawn mist rising' : 'Morning light warming';
    return {
      kind: 'terminator-dawn',
      label,
      direction,
      pan,
      intensity: Math.max(mist, dew),
      tsMs: safeTsMs,
    };
  }

  const gustMps = Number.isFinite(sample.gustMps) ? sample.gustMps : 0;
  const label = gustMps >= 6 ? 'Dusk cooling gusts' : 'Shadow edge cooling';
  return {
    kind: 'terminator-dusk',
    label,
    direction,
    pan,
    intensity: Math.max(audioGust, mist),
    tsMs: safeTsMs,
  };
}

export interface AttachTerminatorWeatherOptions {
  /** Override caption event target (defaults to `document` when available). */
  readonly doc?: Pick<Document, 'dispatchEvent'> | null;
  /** Override poll interval in ms (`0` disables automatic `setInterval` for unit tests). */
  readonly pollMs?: number;
  /** Override climate provider for fast deterministic unit tests. */
  readonly climateProvider?: TerminatorClimateProvider | null;
  /** Override clock source for caption cooldown tests (defaults to `Date.now`). */
  readonly nowMs?: () => number;
}

export interface TerminatorWeatherController {
  /** Evaluates the current pose/time synchronously and returns the latest sample (or `null`). */
  evaluateNow(): Readonly<TerminatorMicroclimateSample> | null;
  /** Returns the latest evaluated sample without re-sampling. */
  getLatestSample(): Readonly<TerminatorMicroclimateSample> | null;
  /** Detaches listeners, stops timers, and frees cached ring context (idempotent). */
  stop(): void;
}

/** Attaches the lazy `?flags=terminator-weather` microclimate controller to `app`. */
export function attachTerminatorWeather(
  app: App,
  opts: AttachTerminatorWeatherOptions = {},
): TerminatorWeatherController {
  let stopped = false;
  let lastTimeS = (() => {
    const cur = app.readCurrentView?.();
    return cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
  })();
  let hasSimTime = false;
  let repairedMask = 0;
  let lastPhase: TerminatorWeatherPhase = 'none';
  let lastCaptionMs = 0;
  let hasCaptionMs = false;
  let hasSample = false;

  const sample = createTerminatorMicroclimateSample();
  const climate = createClimateSample();
  let hasClimate = false;
  let climateS = 0;
  let climateU = 0;
  let cachedSpec: RingSpec | null = null;
  let cachedCtx: RingContext | null = null;

  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const nowFn = opts.nowMs ?? (() => Date.now());
  const climateProvider = opts.climateProvider ?? null;

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !Number.isFinite(m.timeS)) return;
    lastTimeS = m.timeS;
    hasSimTime = true;
  });

  const offRepairs = app.sim?.on('artificialRepairs', (m) => {
    if (stopped) return;
    repairedMask = m.repairedMask >>> 0;
  });

  const offRing = app.onRingChange?.((next) => {
    if (stopped || !next) return;
    lastTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    hasSimTime = true;
    repairedMask = 0;
    lastPhase = 'none';
    hasCaptionMs = false;
    hasClimate = false;
    cachedSpec = null;
    cachedCtx = null;
  });

  const evaluateNow = (): Readonly<TerminatorMicroclimateSample> | null => {
    if (stopped) return null;
    const spec = app.spec;
    if (!spec) return null;
    const live = app.readLiveView?.();
    if (
      !live?.pos ||
      !Number.isFinite(live.pos.ts0) ||
      !Number.isFinite(live.pos.s) ||
      !Number.isFinite(live.pos.u) ||
      !Number.isFinite(live.pos.h)
    ) {
      return null;
    }

    const C = spec.circumferenceM;
    const W = spec.widthM;
    if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) return null;

    const absSM = safeAbsSM(live.pos.ts0, live.pos.s, C);
    const sNorm = absSM / C;
    const uNorm = clamp(live.pos.u / (W * 0.5), -1, 1);

    const ds = absSM - climateS;
    const du = live.pos.u - climateU;
    if (cachedSpec !== spec || !hasClimate || Math.hypot(ds, du) > CLIMATE_REFRESH_M) {
      let okClimate = false;
      if (climateProvider) {
        try {
          climateProvider(spec, sNorm, uNorm, climate);
          okClimate = true;
        } catch {
          okClimate = false;
        }
      } else {
        if (cachedSpec !== spec) {
          cachedSpec = spec;
          try {
            cachedCtx = sharedMainRingContext(spec);
          } catch {
            cachedCtx = null;
          }
        }
        if (cachedCtx) {
          try {
            climateInto(cachedCtx, sNorm, uNorm, climate);
            okClimate = true;
          } catch {
            okClimate = false;
          }
        }
      }
      if (!okClimate) {
        climate.rainMm = 900;
        climate.tempC = 14;
        climate.wetness = 0.45;
      }
      cachedSpec = spec;
      climateS = absSM;
      climateU = live.pos.u;
      hasClimate = true;
    }

    const curView = hasSimTime ? null : app.readCurrentView?.();
    const timeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : lastTimeS;
    const aglM = Math.max(0, live.pos.h);

    evaluateTerminatorMicroclimateInto(
      spec,
      absSM,
      live.pos.u,
      live.pos.h,
      aglM,
      timeS,
      {
        wetness: climate.wetness,
        tempC: climate.tempC,
        repairedMask,
      },
      sample,
    );
    hasSample = true;

    const phaseChanged = sample.phase !== lastPhase;
    if (phaseChanged) {
      obs.event('weather_terminator.web.phase', { phase: sample.phase });
      lastPhase = sample.phase;
    }

    if (sample.phase !== 'none' && doc) {
      const now = safeNowMs(nowFn);
      const elapsed = now !== null && hasCaptionMs ? now - lastCaptionMs : CAPTION_COOLDOWN_MS;
      if (phaseChanged || !hasCaptionMs || elapsed < 0 || elapsed >= CAPTION_COOLDOWN_MS) {
        const yawRad = Array.isArray(live.look) && Number.isFinite(live.look[0]) ? live.look[0] : 0;
        const cue = computeTerminatorCaptionCue(sample, yawRad, now ?? 0);
        if (cue) {
          if (now !== null) {
            lastCaptionMs = now;
            hasCaptionMs = true;
          }
          safeCall(() =>
            doc.dispatchEvent(new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, { detail: cue })),
          );
        }
      }
    }

    return sample;
  };

  const rawPoll = opts.pollMs;
  const pollMs =
    rawPoll === 0
      ? 0
      : rawPoll !== undefined && Number.isFinite(rawPoll) && rawPoll > 0
        ? Math.max(MIN_POLL_MS, Math.min(MAX_POLL_MS, rawPoll))
        : DEFAULT_POLL_MS;
  let timer: ReturnType<typeof setInterval> | undefined;
  if (pollMs > 0) {
    evaluateNow();
    timer = setInterval(evaluateNow, pollMs);
  }

  return {
    evaluateNow,
    getLatestSample() {
      return hasSample ? sample : null;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== undefined) {
        const activeTimer = timer;
        timer = undefined;
        safeCall(() => clearInterval(activeTimer));
      }
      safeCall(offView);
      safeCall(offRepairs);
      safeCall(offRing);
      cachedSpec = null;
      cachedCtx = null;
      hasClimate = false;
      hasCaptionMs = false;
      hasSample = false;
    },
  };
}
