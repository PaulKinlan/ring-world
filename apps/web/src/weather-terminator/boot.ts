// Runtime bridge for `?flags=terminator-weather` (docs/tasks/terminator-microclimate.md, #1106).
// Lazily loaded only when `?flags=terminator-weather` is active: evaluates the deterministic
// `@arcward/sim` microclimate solver against live view pose, time, artificial repairs, and
// `@arcward/worldgen` climate, emitting low-frequency `obs` transitions and WCAG 2.2 AA
// directional captions (`AUDIO_SOUNDSCAPE_CUE_EVENT`) when entering dawn mist or dusk gusts.
import { absS, floorMod, type RingKey, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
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
import { createTerminatorWeatherSender, type TerminatorWeatherSender } from './render-bridge.ts';

const DEFAULT_POLL_MS = 250;
const CAPTION_COOLDOWN_MS = 12_000;
const CLIMATE_REFRESH_M = 250;

function clamp(v: number, lo: number, hi: number): number {
  if (Number.isNaN(v)) return lo <= 0 && hi >= 0 ? 0 : lo;
  return Math.min(Math.max(v, lo), hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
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
  if (sample.phase === 'none') return null;

  const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
  const safeGustS = Number.isFinite(sample.gustS) ? sample.gustS : 0;
  const safeGustU = Number.isFinite(sample.gustU) ? sample.gustU : 0;
  const gustMag = Math.hypot(safeGustS, safeGustU);
  let pan = 0;
  if (gustMag > 0.25 && Number.isFinite(gustMag)) {
    // Camera right vector is `(-sin yaw, cos yaw)` in `(s, u)`; wind blows toward `(gustS, gustU)`
    // so the incoming gust arrives from `(-gustS, -gustU)`.
    pan = clamp((safeGustS * Math.sin(safeYaw) - safeGustU * Math.cos(safeYaw)) / gustMag, -1, 1);
  }
  const direction: AudioCaptionDirection = pan < -0.25 ? 'left' : pan > 0.25 ? 'right' : 'center';
  const safeTsMs = Number.isFinite(nowMs) ? nowMs : 0;
  const safeMist = clamp01(sample.mistDensity);
  const safeDew = clamp01(sample.dewGlint);
  const safeGustMps = Number.isFinite(sample.gustMps) ? sample.gustMps : 0;
  const safeAudioGust = clamp01(sample.audioGustLevel);

  if (sample.phase === 'dawn') {
    const label = safeMist >= 0.3 ? 'Dawn mist rising' : 'Morning light warming';
    return {
      kind: 'terminator-dawn',
      label,
      direction,
      pan,
      intensity: clamp01(Math.max(safeMist, safeDew)),
      tsMs: safeTsMs,
    };
  }

  const label = safeGustMps >= 6 ? 'Dusk cooling gusts' : 'Shadow edge cooling';
  return {
    kind: 'terminator-dusk',
    label,
    direction,
    pan,
    intensity: clamp01(Math.max(safeAudioGust, safeMist)),
    tsMs: safeTsMs,
  };
}

function safeRingKey(spec: RingSpec | undefined | null): RingKey | null {
  if (!spec) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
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
  /** Dedicated MessagePort connected to `apps/web/src/workers/render.ts`. */
  readonly renderPort?: MessagePort | null;
  /** Injectable render sender override for unit tests. */
  readonly renderSender?: TerminatorWeatherSender | null;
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
  let lastCaptionMs = -CAPTION_COOLDOWN_MS;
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
  const ownsSender = opts.renderSender === undefined && opts.renderPort != null;
  const renderSender: TerminatorWeatherSender | null =
    opts.renderSender ?? (opts.renderPort ? createTerminatorWeatherSender(opts.renderPort) : null);

  let activeRingKey: RingKey | null = safeRingKey(app.spec);
  let lastSentRingKey: RingKey | null = null;
  let lastSentMask = -1;

  const syncRenderMask = (mask: number, force = false): void => {
    if (!renderSender) return;
    const rk = activeRingKey ?? safeRingKey(app.spec);
    activeRingKey = rk;
    if (rk === null) return;
    const cleanMask = Number.isFinite(mask) ? mask >>> 0 : 0;
    if (!force && lastSentRingKey === rk && lastSentMask === cleanMask) return;
    lastSentRingKey = rk;
    lastSentMask = cleanMask;
    renderSender.send(rk, cleanMask);
  };

  syncRenderMask(repairedMask);

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !Number.isFinite(m.timeS)) return;
    lastTimeS = m.timeS;
    hasSimTime = true;
  });

  const offRepairs = app.sim?.on('artificialRepairs', (m) => {
    if (stopped || !m || typeof m.repairedMask !== 'number' || !Number.isFinite(m.repairedMask)) {
      return;
    }
    repairedMask = m.repairedMask >>> 0;
    syncRenderMask(repairedMask);
  });

  const offRing = app.onRingChange?.((next) => {
    if (stopped) return;
    const prevKey = activeRingKey;
    activeRingKey = safeRingKey(next.spec);
    lastTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    hasSimTime = true;
    repairedMask = 0;
    lastPhase = 'none';
    lastCaptionMs = -CAPTION_COOLDOWN_MS;
    hasSample = false;
    hasClimate = false;
    cachedSpec = null;
    cachedCtx = null;
    if (renderSender) {
      if (prevKey !== null && prevKey !== activeRingKey) {
        renderSender.clear(prevKey);
      } else {
        renderSender.clear();
      }
      lastSentRingKey = activeRingKey;
      lastSentMask = 0;
      if (activeRingKey !== null && activeRingKey !== prevKey) {
        renderSender.send(activeRingKey, 0);
      }
    }
  });

  const evaluateNow = (): Readonly<TerminatorMicroclimateSample> | null => {
    if (stopped) return null;
    const spec = app.spec;
    if (!spec) return null;
    const live = app.readLiveView?.();
    if (
      !live ||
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

    const absSM = floorMod(absS(live.pos), C);
    const sNorm = absSM / C;
    const uNorm = clamp(live.pos.u / (W * 0.5), -1, 1);

    const rawDs = Math.abs(absSM - climateS);
    const ds = Math.min(rawDs, Math.max(0, C - rawDs));
    const du = live.pos.u - climateU;
    if (
      cachedSpec !== spec ||
      !hasClimate ||
      ds * ds + du * du > CLIMATE_REFRESH_M * CLIMATE_REFRESH_M
    ) {
      if (climateProvider) {
        climateProvider(spec, sNorm, uNorm, climate);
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
          climateInto(cachedCtx, sNorm, uNorm, climate);
        } else {
          climate.rainMm = 900;
          climate.tempC = 14;
          climate.wetness = 0.45;
        }
      }
      climate.wetness = clamp01(climate.wetness);
      climate.tempC = Number.isFinite(climate.tempC) ? clamp(climate.tempC, -120, 90) : 14;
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
      const rawNow = nowFn();
      const now = Number.isFinite(rawNow) ? rawNow : 0;
      if (phaseChanged || now - lastCaptionMs >= CAPTION_COOLDOWN_MS) {
        const yawRad = Number.isFinite(live.look[0]) ? live.look[0] : 0;
        const cue = computeTerminatorCaptionCue(sample, yawRad, now);
        if (cue) {
          lastCaptionMs = now;
          if (typeof CustomEvent === 'function') {
            doc.dispatchEvent(new CustomEvent(AUDIO_SOUNDSCAPE_CUE_EVENT, { detail: cue }));
          } else {
            doc.dispatchEvent({
              type: AUDIO_SOUNDSCAPE_CUE_EVENT,
              detail: cue,
            } as unknown as Event);
          }
        }
      }
    }

    return sample;
  };

  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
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
        clearInterval(timer);
        timer = undefined;
      }
      offView?.();
      offRepairs?.();
      offRing?.();
      if (renderSender) {
        renderSender.clear();
        if (ownsSender) {
          renderSender.close();
        }
      }
      activeRingKey = null;
      lastSentRingKey = null;
      lastSentMask = -1;
      cachedSpec = null;
      cachedCtx = null;
      hasClimate = false;
      hasSample = false;
    },
  };
}
