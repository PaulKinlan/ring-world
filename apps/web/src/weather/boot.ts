// Lazy-loaded `?flags=weather` synoptic weather HUD and speed-of-sound rainfall/thunder audio
// bridge (docs/tasks/worldgen-weather.md, docs/design/23-weather-atmosphere-water.md, #1369).
//
// Zero default-bundle impact (dynamically imported only when `?flags=weather` is active).
// Polls `@arcward/worldgen`'s `weatherInto` at 2 Hz using a reused scratch struct, streams
// unmodified surface `airDensity` + rainfall + storm strikes into `@arcward/audio`'s
// `startWeatherAudio` worklet (unlocked cleanly on first user gesture), emits `arcward:weather`
// events, and renders a Clean-View-respecting Weather Telemetry pill (Shift+W) with a discrete
// `aria-live="polite"` thunder caption slot (DOM-safe: zero `innerHTML`).
import {
  DEFAULT_AIR_THICKNESS_M,
  MAX_THUNDER_DISTANCE_M,
  type StartWeatherOptions,
  startWeatherAudio,
  type ThunderArrivalEvent,
  type WeatherAudioHandle,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { deriveStormSeverity, formatPressureReadout, type StormSeverity } from '@arcward/ui';
import {
  createWeatherSample,
  type PrecipKind,
  type RingContext,
  weatherInto,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { AUDIO_CAPTIONS_CUE_EVENT, subscribeAudioA11yPreferences } from '../audio/a11y-bridge.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { buildSynopticWeatherDetail } from './hud.ts';
import {
  createWeatherRenderSender,
  LIGHTNING_FLASH_MIN_GAP_MS,
  WEATHER_PORT_FLAG,
  type WeatherRenderSender,
} from './render-bridge.ts';

/** CustomEvent name dispatched whenever the local synoptic weather readout updates. */
export const WEATHER_HUD_EVENT = 'arcward:weather';

/** CustomEvent name dispatched whenever a distant lightning flash fires. */
export const WEATHER_FLASH_EVENT = 'arcward:weather-flash';

/** Default weather poll cadence (2 Hz). */
export const WEATHER_POLL_MS = 500;

/** Synoptic barometer trend lookahead matching `weather/hud.ts` (5 minutes game time). */
const SYNOPTIC_LOOKAHEAD_S = 300;

/** Physical speed of sound in standard air used for flash-to-thunder delay display. */
const SPEED_OF_SOUND_MPS = 343;

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** Minimum interval between automatic convective storm lightning triggers (game seconds). */
const MIN_STORM_STRIKE_GAP_S = 14;

/** Fallback position when no live view snapshot has arrived yet. */
const FALLBACK_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

export interface WeatherFlashDetail {
  readonly ringKey: string;
  readonly distanceM: number;
  readonly pan: number;
  readonly intensity: number;
  readonly delayS: number;
  readonly visualSuppressed: boolean;
}

export interface WeatherHudSnapshot {
  readonly ringKey: string;
  readonly precipKind: PrecipKind;
  readonly precipRate: number;
  readonly windSpeedMps: number;
  readonly windS_mps: number;
  readonly windU_mps: number;
  readonly cloudCover: number;
  readonly visibilityM: number;
  readonly stormCellDistM: number;
  readonly tempC: number;
  readonly airDensity: number;
  readonly seasonPhase: number;
  readonly pressureHpa: number;
  readonly pressureReadout: string;
  readonly forecastSummary: string;
  readonly severity: StormSeverity;
  readonly visible: boolean;
  readonly lastCaption: ThunderArrivalEvent | null;
}

export interface WeatherHudController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  sampleNow(): WeatherHudSnapshot | null;
  triggerThunder(distanceM?: number, pan?: number, intensity?: number): boolean;
  stop(): void;
}

export interface AttachWeatherHudOptions {
  /** Dedicated MessagePort connected to `apps/web/src/workers/render.ts`. */
  readonly renderPort?: MessagePort | null;
  /** Injectable render sender (tests). */
  readonly renderSender?: WeatherRenderSender | null;
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly initialVisible?: boolean;
  readonly enableAudio?: boolean;
  /** Optional test seam overriding audio worklet creation. */
  readonly createAudio?: (spec: RingSpec, opts: StartWeatherOptions) => WeatherAudioHandle | null;
}

/**
 * Guards `Shift+W` against open modal dialogs, editable typing controls, conflicting
 * modifiers, key repeats, and Clean View (`.aw-clean`).
 */
export function shouldIgnoreWeatherHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyW') return true;
  let path: EventTarget[] | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      path = e.composedPath();
    } catch {
      path = undefined;
    }
  }
  const target = Array.isArray(path) && path.length > 0 ? path[0] : e.target;
  if (
    isEditableKeyTarget(target) ||
    (target !== e.target && isEditableKeyTarget(e.target)) ||
    isEditableKeyTarget(doc.activeElement)
  ) {
    return true;
  }
  try {
    if (hasOpenModalDialog(doc)) return true;
    if (doc.querySelector?.('[aria-modal="true"]:not([hidden])') != null) return true;
  } catch {
    // Isolate querySelector failures on restricted/stubbed documents.
  }
  try {
    if (
      doc.documentElement?.classList?.contains('aw-clean') ||
      doc.querySelector?.('.aw-ui.aw-clean') != null
    ) {
      return true;
    }
  } catch {
    // Isolate querySelector failures on restricted/stubbed documents.
  }
  return false;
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

function airThicknessForSpec(spec: RingSpec): number {
  const g = spec.gravityG;
  if (!Number.isFinite(g) || g <= 0) return DEFAULT_AIR_THICKNESS_M;
  return 8500 / Math.max(0.05, g);
}

function formatVisibility(visM: number): string {
  if (!Number.isFinite(visM)) return 'exosphere';
  if (visM >= 1000) return `${(visM / 1000).toFixed(1)} km`;
  return `${Math.round(visM)} m`;
}

function windCardinal(windS: number, windU: number): string {
  if (!Number.isFinite(windS) || !Number.isFinite(windU)) return 'N';
  if (Math.abs(windS) < 1e-6 && Math.abs(windU) < 1e-6) return 'N';
  const raw = ((Math.atan2(windU, windS) * 180) / Math.PI) % 360;
  const deg = raw < 0 ? raw + 360 : raw;
  return CARDINALS[Math.round(deg / 45) % 8] ?? 'N';
}

function strikeDirection(pan: number): ThunderArrivalEvent['direction'] {
  if (pan <= -0.15) return 'left';
  if (pan >= 0.15) return 'right';
  return 'center';
}

const styleRefCounts = new WeakMap<object, number>();

function normZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function clampFinite(value: number, lo: number, hi: number, fallback: number): number {
  if (!Number.isFinite(value)) return normZero(fallback);
  return normZero(Math.max(lo, Math.min(hi, value)));
}

function ensureStyle(doc: Document): HTMLStyleElement | null {
  if (!doc.head) return null;
  const existing = doc.getElementById('aw-weather-hud-style');
  if (existing) return existing as HTMLStyleElement;
  const style = doc.createElement('style');
  style.id = 'aw-weather-hud-style';
  style.textContent = [
    '.aw-weather-pill {',
    '  position: fixed; right: 16px; top: 88px; left: auto; bottom: auto; z-index: 24;',
    '  min-width: 236px; max-width: 296px; padding: 10px 12px;',
    '  border-radius: 10px; border: 1px solid rgba(148,163,184,0.28);',
    '  background: rgba(11,15,22,0.84); color: #e2e8f0;',
    '  backdrop-filter: blur(8px); font: 12px/1.4 system-ui, -apple-system, sans-serif;',
    '  pointer-events: auto; user-select: none; transition: border-color 180ms ease-out;',
    '}',
    '.aw-weather-pill.aw-weather-hosted { position: static; flex: 0 0 auto; z-index: auto; }',
    '.aw-weather-pill.aw-weather-strike-pulse { border-color: rgba(186,230,253,0.92); }',
    '.aw-weather-pill[hidden], html.aw-clean .aw-weather-pill, .aw-clean .aw-weather-pill, body:has(.aw-ui.aw-clean) .aw-weather-pill, .aw-clean .aw-weather-pill.aw-weather-hosted { display: none; }',
    '.aw-weather-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }',
    '.aw-weather-head-left { display: flex; align-items: center; gap: 6px; min-width: 0; }',
    '.aw-weather-title { font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #38bdf8; }',
    '.aw-weather-badge { font-weight: 600; font-size: 11px; color: #7ef2a6; white-space: nowrap; }',
    '.aw-weather-badge[data-severity="watch"] { color: #ffd07b; }',
    '.aw-weather-badge[data-severity="warning"] { color: #ff9f9f; }',
    '.aw-weather-meta { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #94a3b8; }',
    '.aw-weather-line { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; margin: 2px 0; }',
    '.aw-weather-val { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #f8fafc; }',
    '.aw-weather-caption { margin-top: 6px; font-size: 11px; color: #fbbf24; min-height: 15px; }',
    '.aw-weather-actions { display: flex; gap: 6px; margin-top: 8px; }',
    '.aw-ui button.aw-weather-btn, .aw-weather-btn {',
    '  flex: 1; background: rgba(30,41,59,0.85); color: #e2e8f0;',
    '  border: 1px solid rgba(148,163,184,0.3); border-radius: 5px;',
    '  padding: 4px 8px; font: 11px system-ui, sans-serif; cursor: pointer; white-space: nowrap;',
    '}',
    '.aw-ui button.aw-weather-btn[data-action="scan-front"], .aw-weather-btn[data-action="scan-front"] { flex: 0 0 auto; }',
    '.aw-ui button.aw-weather-btn:hover, .aw-weather-btn:hover { border-color: #38bdf8; }',
    '.aw-ui button.aw-weather-btn:focus-visible, .aw-weather-btn:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }',
    '.aw-weather-flash {',
    '  position: fixed; inset: 0; z-index: 18; pointer-events: none; opacity: 0;',
    '  background: radial-gradient(ellipse 68% 48% at var(--aw-flash-x, 58%) 16%, rgba(224,242,254,0.44) 0%, rgba(186,230,253,0.18) 46%, rgba(186,230,253,0) 78%);',
    '  transition: opacity 380ms cubic-bezier(0.16, 1, 0.3, 1);',
    '}',
    '.aw-weather-flash.aw-weather-flash-on { opacity: var(--aw-flash-peak, 0.85); transition: opacity 24ms linear; }',
    'html.aw-clean .aw-weather-flash, .aw-clean .aw-weather-flash, body:has(.aw-ui.aw-clean) .aw-weather-flash { display: none; }',
    '@media (prefers-reduced-motion: reduce) { .aw-weather-flash, .aw-weather-flash.aw-weather-flash-on { display: none; opacity: 0; transition: none; } .aw-weather-pill { transition: none; } }',
  ].join('\n');
  doc.head.append(style);
  return style;
}

/**
 * Attaches the lazy-loaded `?flags=weather` synoptic weather telemetry pill and procedural
 * rainfall + speed-of-sound thunder audio bridge to `app`.
 */
export function attachWeatherHud(
  app: App,
  opts: AttachWeatherHudOptions = {},
): WeatherHudController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const intervalMs = opts.intervalMs ?? WEATHER_POLL_MS;
  const enableAudio = opts.enableAudio ?? true;

  let ownsSender = false;
  let renderSender: WeatherRenderSender | null = null;
  if (opts.renderSender !== undefined) {
    renderSender = opts.renderSender ?? null;
  } else if (opts.renderPort) {
    renderSender = createWeatherRenderSender(opts.renderPort);
    ownsSender = true;
  } else {
    const rawRender = app.render as unknown as {
      postMessage?: (msg: unknown, transfer?: Transferable[]) => void;
    };
    if (
      rawRender &&
      typeof rawRender.postMessage === 'function' &&
      typeof MessageChannel === 'function'
    ) {
      const ch = new MessageChannel();
      try {
        rawRender.postMessage({ [WEATHER_PORT_FLAG]: true, port: ch.port2 }, [ch.port2]);
        renderSender = createWeatherRenderSender(ch.port1);
        ownsSender = true;
      } catch {
        try {
          ch.port1.close();
          ch.port2.close();
        } catch {
          // Ignore close failures on cleanup.
        }
      }
    }
  }

  let stopped = false;
  let visible = opts.initialVisible ?? true;
  let activeSpec: RingSpec | undefined = app.spec;
  let ctx: RingContext | null = null;
  const sampleScratch = createWeatherSample();
  const aheadScratch = createWeatherSample();
  let lastStrikeTimeS = Number.NEGATIVE_INFINITY;
  let lastVisualFlashMs = Number.NEGATIVE_INFINITY;
  let lastCaption: ThunderArrivalEvent | null = null;

  let ownedAudioCtx: AudioContext | null = null;
  let audioHandle: WeatherAudioHandle | null = null;
  let audioStarted = false;

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      if (stopped || !audioHandle) return;
      audioHandle.setParams({
        rainGain: prefs.ambienceGain,
        thunderGain: prefs.effectsGain,
        mono: prefs.monoAudio,
      });
    },
    { doc: doc ?? null },
  );

  let rootEl: HTMLElement | null = null;
  let flashEl: HTMLElement | null = null;
  let styleEl: HTMLStyleElement | null = null;
  let mountObserver: MutationObserver | null = null;
  let badgeEl: HTMLElement | null = null;
  let pressureValEl: HTMLElement | null = null;
  let precipValEl: HTMLElement | null = null;
  let windValEl: HTMLElement | null = null;
  let tempValEl: HTMLElement | null = null;
  let stormValEl: HTMLElement | null = null;
  let captionEl: HTMLElement | null = null;
  let flashFadeTimer: ReturnType<typeof setTimeout> | null = null;
  let pulseClearTimer: ReturnType<typeof setTimeout> | null = null;
  const fallbackThunderTimers = new Set<ReturnType<typeof setTimeout>>();

  const isReducedMotion = (): boolean => {
    try {
      return win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
    } catch {
      return false;
    }
  };

  function clearFlashEffects(): void {
    if (flashFadeTimer !== null) {
      clearTimeout(flashFadeTimer);
      flashFadeTimer = null;
    }
    if (pulseClearTimer !== null) {
      clearTimeout(pulseClearTimer);
      pulseClearTimer = null;
    }
    for (const t of fallbackThunderTimers) clearTimeout(t);
    fallbackThunderTimers.clear();
    flashEl?.classList.remove('aw-weather-flash-on');
    rootEl?.classList.remove('aw-weather-strike-pulse');
  }

  function triggerVisualSkyFlash(pan: number, intensity: number): boolean {
    if (isReducedMotion()) {
      return true;
    }
    const now = Date.now();
    if (now - lastVisualFlashMs < LIGHTNING_FLASH_MIN_GAP_MS) {
      return true;
    }
    lastVisualFlashMs = now;

    if (rootEl) {
      rootEl.classList.add('aw-weather-strike-pulse');
      if (pulseClearTimer !== null) clearTimeout(pulseClearTimer);
      pulseClearTimer = setTimeout(() => {
        pulseClearTimer = null;
        rootEl?.classList.remove('aw-weather-strike-pulse');
      }, 420);
    }

    if (!flashEl) {
      return false;
    }

    const flashX = Math.round(50 + clampFinite(pan, -1, 1, 0.25) * 30);
    const peak = Math.min(1, 0.45 + clampFinite(intensity, 0.2, 1, 0.85) * 0.55);
    flashEl.style.setProperty('--aw-flash-x', `${flashX}%`);
    flashEl.style.setProperty('--aw-flash-peak', peak.toFixed(2));
    flashEl.classList.add('aw-weather-flash-on');
    if (flashFadeTimer !== null) clearTimeout(flashFadeTimer);
    flashFadeTimer = setTimeout(() => {
      flashFadeTimer = null;
      flashEl?.classList.remove('aw-weather-flash-on');
    }, 85);
    return false;
  }

  function stopAudio(): void {
    if (audioHandle) {
      try {
        audioHandle.stop();
      } catch {
        // Ignore teardown errors on stubbed or closed handles.
      }
      audioHandle = null;
    }
    if (ownedAudioCtx) {
      const toClose = ownedAudioCtx;
      ownedAudioCtx = null;
      void toClose.close().catch(() => {});
    }
    audioStarted = false;
  }

  function handleThunderCaption(ev: ThunderArrivalEvent): void {
    if (stopped) return;
    lastCaption = ev;
    if (captionEl) {
      const distKm = (ev.distanceM / 1000).toFixed(1);
      captionEl.textContent = `${ev.label} (${ev.direction}, ${distKm} km)`;
    }
    if (doc && typeof CustomEvent !== 'undefined') {
      doc.dispatchEvent(
        new CustomEvent(AUDIO_CAPTIONS_CUE_EVENT, {
          detail: {
            kind: 'weather-thunder',
            label: ev.label,
            direction: ev.direction,
            pan: ev.pan,
            intensity: ev.intensity,
            tsMs: performance.now(),
          },
        }),
      );
    }
  }

  function ensureAudio(): void {
    if (stopped || !enableAudio || audioStarted || !activeSpec) return;
    audioStarted = true;
    const a11y = a11ySub.get();
    const startOpts: StartWeatherOptions = {
      seed: activeSpec.seed,
      initialParams: {
        rainIntensity: sampleScratch.precipKind === 'rain' ? sampleScratch.precipRate : 0,
        airDensity: activeSpec.atmosphere.density,
        airThicknessM: airThicknessForSpec(activeSpec),
        heightM: 0,
        rainGain: a11y.ambienceGain,
        thunderGain: a11y.effectsGain,
        mono: a11y.monoAudio,
      },
      onThunderArrive: handleThunderCaption,
    };
    if (opts.createAudio) {
      audioHandle = opts.createAudio(activeSpec, startOpts);
      return;
    }
    const AudioCtxCtor =
      typeof AudioContext !== 'undefined'
        ? AudioContext
        : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) return;
    try {
      const ac = new AudioCtxCtor();
      ownedAudioCtx = ac;
      const handle = startWeatherAudio(ac, startOpts);
      audioHandle = handle;
      void handle.ready.catch(() => {
        if (audioHandle === handle) stopAudio();
      });
      if (ac.state === 'suspended') {
        void ac.resume().catch(() => {});
      }
    } catch {
      stopAudio();
    }
  }

  function initRingFor(spec: RingSpec | undefined): void {
    const prevKey = ctx?.ringKey;
    activeSpec = spec;
    ctx = spec ? sharedMainRingContext(spec) : null;
    if (prevKey && prevKey !== ctx?.ringKey) {
      renderSender?.clear(prevKey);
    } else if (!ctx) {
      renderSender?.clear();
    }
    clearFlashEffects();
    lastStrikeTimeS = Number.NEGATIVE_INFINITY;
    lastVisualFlashMs = Number.NEGATIVE_INFINITY;
    lastCaption = null;
    if (captionEl) captionEl.textContent = '';
    if (audioStarted) {
      stopAudio();
      ensureAudio();
    }
  }

  function updateDom(snap: WeatherHudSnapshot): void {
    if (!rootEl) return;
    rootEl.hidden = !visible;
    if (badgeEl) {
      badgeEl.textContent = snap.forecastSummary;
      badgeEl.setAttribute('data-severity', snap.severity);
    }
    if (pressureValEl) {
      pressureValEl.textContent = snap.pressureReadout;
    }
    if (precipValEl) {
      precipValEl.textContent =
        snap.precipKind === 'none'
          ? `clear (cloud ${(snap.cloudCover * 100).toFixed(0)}%)`
          : `${snap.precipKind} ${(snap.precipRate * 100).toFixed(0)}%`;
    }
    if (windValEl) {
      const dir = windCardinal(snap.windS_mps, snap.windU_mps);
      windValEl.textContent = `${snap.windSpeedMps.toFixed(1)} m/s ${dir} · vis ${formatVisibility(snap.visibilityM)}`;
    }
    if (tempValEl) {
      tempValEl.textContent = `${snap.tempC.toFixed(1)} °C · ρ ${snap.airDensity.toFixed(2)}`;
    }
    if (stormValEl) {
      stormValEl.textContent = Number.isFinite(snap.stormCellDistM)
        ? `${(snap.stormCellDistM / 1000).toFixed(1)} km`
        : 'calm';
    }
  }

  function sampleNow(): WeatherHudSnapshot | null {
    if (stopped) return null;
    if (activeSpec !== app.spec) {
      initRingFor(app.spec);
    }
    if (!ctx || !activeSpec) return null;

    const curView = app.readCurrentView?.() ?? null;
    const liveView = curView ? null : app.readLiveView();
    const rawPos = curView?.pos ?? liveView?.pos ?? null;
    const pos = isFinitePos(rawPos) ? rawPos : FALLBACK_POS;
    const timeS = curView && Number.isFinite(curView.timeS) ? curView.timeS : 0;

    weatherInto(ctx, pos, timeS, sampleScratch);
    weatherInto(ctx, pos, timeS + SYNOPTIC_LOOKAHEAD_S, aheadScratch);
    const synoptic = buildSynopticWeatherDetail(activeSpec, pos, sampleScratch, aheadScratch, {
      active: true,
      visible,
    });
    const severity = deriveStormSeverity(synoptic);
    const pressureReadout = formatPressureReadout(synoptic);

    renderSender?.send(ctx.ringKey, {
      precipKind: sampleScratch.precipKind,
      precipRate: sampleScratch.precipRate,
      windS_mps: sampleScratch.windS_mps,
      windU_mps: sampleScratch.windU_mps,
      cloudCover: sampleScratch.cloudCover,
      visibilityM: sampleScratch.visibilityM,
      stormCellDistM: sampleScratch.stormCellDistM,
      seasonPhase: sampleScratch.seasonPhase,
      tempC: sampleScratch.tempC,
      airDensity: sampleScratch.airDensity,
    });
    const windSpeedMps = Math.hypot(sampleScratch.windS_mps, sampleScratch.windU_mps);

    if (audioHandle) {
      const submerged = pos.h < ctx.waterLevelM ? 1 : 0;
      audioHandle.setParams({
        rainIntensity: sampleScratch.precipKind === 'rain' ? sampleScratch.precipRate : 0,
        submerged,
        airDensity: activeSpec.atmosphere.density,
        airThicknessM: airThicknessForSpec(activeSpec),
        heightM: pos.h,
      });

      // Deterministic convective storm thunder triggers with physical 343 m/s arrival delay.
      if (
        sampleScratch.precipKind === 'rain' &&
        sampleScratch.precipRate >= 0.35 &&
        Number.isFinite(sampleScratch.stormCellDistM) &&
        sampleScratch.stormCellDistM <= MAX_THUNDER_DISTANCE_M &&
        Math.abs(timeS - lastStrikeTimeS) >= MIN_STORM_STRIKE_GAP_S
      ) {
        lastStrikeTimeS = timeS;
        const pan = Math.max(-0.85, Math.min(0.85, sampleScratch.windU_mps * 0.04));
        audioHandle.scheduleThunder(sampleScratch.stormCellDistM, pan, sampleScratch.precipRate);
      }
    }

    const snap: WeatherHudSnapshot = {
      ringKey: ctx.ringKey,
      precipKind: sampleScratch.precipKind,
      precipRate: sampleScratch.precipRate,
      windSpeedMps,
      windS_mps: sampleScratch.windS_mps,
      windU_mps: sampleScratch.windU_mps,
      cloudCover: sampleScratch.cloudCover,
      visibilityM: sampleScratch.visibilityM,
      stormCellDistM: sampleScratch.stormCellDistM,
      tempC: sampleScratch.tempC,
      airDensity: sampleScratch.airDensity,
      seasonPhase: sampleScratch.seasonPhase,
      pressureHpa: synoptic.pressureHpa,
      pressureReadout,
      forecastSummary: synoptic.forecastSummary,
      severity,
      visible,
      lastCaption,
    };

    updateDom(snap);
    if (win && typeof CustomEvent !== 'undefined') {
      win.dispatchEvent(new CustomEvent<WeatherHudSnapshot>(WEATHER_HUD_EVENT, { detail: snap }));
    }
    return snap;
  }

  function triggerThunder(distanceM = 1_400, pan = 0.25, intensity = 0.85): boolean {
    if (stopped || !activeSpec) return false;
    const safeDist = Number.isFinite(distanceM) && distanceM >= 0 ? normZero(distanceM) : 1_400;
    const safePan = clampFinite(pan, -1, 1, 0.25);
    const safeIntensity = clampFinite(intensity, 0.2, 1, 0.85);
    const delayS = safeDist / SPEED_OF_SOUND_MPS;
    const dir = strikeDirection(safePan);

    const rawDensity = activeSpec.atmosphere?.density ?? 0;
    if (!Number.isFinite(rawDensity) || rawDensity <= 0.005) {
      if (captionEl) {
        captionEl.textContent = 'Vacuum ring · no atmospheric lightning';
      }
      return false;
    }

    // Trigger both the GPU WeatherPass sky pulse and the WCAG-safe main-thread upper-sky flash
    // overlay unless suppressed by `prefers-reduced-motion` or the 1.2 s WCAG flash cooldown.
    const visualSuppressed = triggerVisualSkyFlash(safePan, safeIntensity);
    if (ctx && !visualSuppressed) {
      renderSender?.triggerFlash?.(ctx.ringKey, safeIntensity);
    }

    if (captionEl) {
      const distKm = (safeDist / 1000).toFixed(1);
      captionEl.textContent = `Lightning flash (${dir}, ${distKm} km) · thunder in ${delayS.toFixed(1)} s`;
    }

    if (win && typeof CustomEvent !== 'undefined') {
      win.dispatchEvent(
        new CustomEvent<WeatherFlashDetail>(WEATHER_FLASH_EVENT, {
          detail: {
            ringKey: ctx?.ringKey ?? '',
            distanceM: safeDist,
            pan: safePan,
            intensity: safeIntensity,
            delayS,
            visualSuppressed,
          },
        }),
      );
    }

    if (!audioHandle) ensureAudio();
    if (audioHandle) {
      audioHandle.scheduleThunder(safeDist, safePan, safeIntensity);
    } else if (captionEl) {
      // Fallback visual caption arrival when audio output is disabled or unavailable.
      const delayMs = Math.max(50, Math.min(12_000, Math.round(delayS * 1000)));
      const t = setTimeout(() => {
        fallbackThunderTimers.delete(t);
        if (stopped) return;
        handleThunderCaption({
          kind: 'thunder',
          label: safeDist <= 2_500 ? 'Thunderclap' : 'Distant thunder',
          direction: dir,
          pan: safePan,
          distanceM: safeDist,
          intensity: safeIntensity,
        });
      }, delayMs);
      fallbackThunderTimers.add(t);
    }
    return true;
  }

  function setVisible(next: boolean): void {
    visible = Boolean(next);
    if (rootEl) rootEl.hidden = !visible;
  }

  function toggleVisible(): void {
    setVisible(!visible);
  }

  // Mount compact DOM-safe Weather Telemetry pill when a browser document is available.
  if (doc?.body) {
    styleEl = ensureStyle(doc);
    if (styleEl) {
      styleRefCounts.set(styleEl, (styleRefCounts.get(styleEl) ?? 0) + 1);
    }
    const pill = doc.createElement('aside');
    pill.className = 'aw-weather-pill';
    if (pill.dataset) pill.dataset.panel = 'weather';
    pill.setAttribute('aria-label', 'Weather telemetry');
    pill.hidden = !visible;

    const head = doc.createElement('div');
    head.className = 'aw-weather-head';
    const headLeft = doc.createElement('div');
    headLeft.className = 'aw-weather-head-left';
    const title = doc.createElement('span');
    title.className = 'aw-weather-title';
    title.textContent = 'Weather';
    badgeEl = doc.createElement('span');
    badgeEl.className = 'aw-weather-badge';
    badgeEl.setAttribute('data-severity', 'calm');
    badgeEl.textContent = 'Fair Sky';
    headLeft.append(title, badgeEl);
    const meta = doc.createElement('span');
    meta.className = 'aw-weather-meta';
    meta.textContent = 'Shift+W';
    head.append(headLeft, meta);

    const addRow = (label: string): HTMLElement => {
      const row = doc.createElement('div');
      row.className = 'aw-weather-line';
      const k = doc.createElement('span');
      k.textContent = label;
      const v = doc.createElement('span');
      v.className = 'aw-weather-val';
      v.textContent = '—';
      row.append(k, v);
      pill.append(row);
      return v;
    };

    pill.append(head);
    pressureValEl = addRow('Barometer');
    precipValEl = addRow('Precip');
    windValEl = addRow('Wind / Vis');
    tempValEl = addRow('Air');
    stormValEl = addRow('Storm Cell');

    // Discrete aria-live slot updated on front scan, lightning strike, and delayed thunderclap.
    captionEl = doc.createElement('div');
    captionEl.className = 'aw-weather-caption';
    captionEl.setAttribute('aria-live', 'polite');
    pill.append(captionEl);

    const actions = doc.createElement('div');
    actions.className = 'aw-weather-actions';
    const scanBtn = doc.createElement('button');
    scanBtn.type = 'button';
    scanBtn.className = 'aw-weather-btn';
    scanBtn.setAttribute('data-action', 'scan-front');
    scanBtn.textContent = 'Scan Front';
    scanBtn.addEventListener('click', () => {
      const snap = sampleNow();
      if (snap && captionEl) {
        captionEl.textContent = `${snap.forecastSummary} · ${snap.pressureReadout}`;
      }
      if (snap) {
        try {
          obs.event('web.weather-hud.scan', {
            phase: snap.forecastSummary,
            pressureHpa: Math.round(snap.pressureHpa),
          });
        } catch {
          // Isolate optional telemetry failures from UI interaction.
        }
      }
    });
    const strikeBtn = doc.createElement('button');
    strikeBtn.type = 'button';
    strikeBtn.className = 'aw-weather-btn';
    strikeBtn.setAttribute('data-action', 'trigger-strike');
    strikeBtn.textContent = 'Trigger Distant Strike';
    strikeBtn.addEventListener('click', () => {
      triggerThunder(1_400, 0.25, 0.85);
    });
    actions.append(scanBtn, strikeBtn);
    pill.append(actions);

    // WCAG-bounded upper-sky visual flash overlay (disabled under prefers-reduced-motion & Clean View).
    const flash = doc.createElement('div');
    flash.className = 'aw-weather-flash';
    flash.setAttribute('aria-hidden', 'true');
    doc.body.append(flash);
    flashEl = flash;

    // Mount inside `.aw-area.aw-bottom-right` (before telemetry-notice) when present so the pill
    // stacks cleanly with zero overlap and inherits Clean View (`H`). Because `.aw-ui` mounts
    // asynchronously after `app.started`, observe `doc.body` with a one-shot MutationObserver
    // (disconnected immediately on match or `stop()`) to re-parent as soon as `.aw-bottom-right` appears.
    const attachToArea = (): boolean => {
      const area = doc.querySelector?.('.aw-area.aw-bottom-right');
      if (!area) return false;
      pill.classList.add('aw-weather-hosted');
      const notice = area.querySelector?.('[data-panel="telemetry-notice"]') ?? null;
      if (notice && typeof area.insertBefore === 'function') {
        area.insertBefore(pill, notice);
      } else {
        area.append(pill);
      }
      return true;
    };

    if (!attachToArea()) {
      doc.body.append(pill);
      if (typeof MutationObserver !== 'undefined') {
        const obs = new MutationObserver(() => {
          if (stopped || !rootEl) {
            obs.disconnect();
            mountObserver = null;
            return;
          }
          if (attachToArea()) {
            obs.disconnect();
            mountObserver = null;
          }
        });
        obs.observe(doc.body, { childList: true, subtree: true });
        mountObserver = obs;
      }
    }
    rootEl = pill;
  }

  initRingFor(app.spec);

  // If caller injected a custom audio hook (tests/integrations), start immediately; in browsers
  // wait for first user gesture to satisfy autoplay policy.
  if (enableAudio && opts.createAudio) {
    ensureAudio();
  }

  const onUserGesture = (): void => {
    ensureAudio();
    if (ownedAudioCtx && ownedAudioCtx.state === 'suspended') {
      void ownedAudioCtx.resume().catch(() => {});
    }
  };
  win?.addEventListener('pointerdown', onUserGesture, { passive: true });

  const onKeyDown = (e: KeyboardEvent): void => {
    onUserGesture();
    if (!doc || shouldIgnoreWeatherHotkey(e, doc)) return;
    e.preventDefault();
    toggleVisible();
  };
  win?.addEventListener('keydown', onKeyDown);

  const unsubRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    initRingFor(next.spec);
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
      return visible;
    },
    setVisible,
    toggleVisible,
    sampleNow,
    triggerThunder,
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) clearInterval(timer);
      a11ySub.stop();
      win?.removeEventListener('pointerdown', onUserGesture);
      win?.removeEventListener('keydown', onKeyDown);
      unsubRing?.();
      stopAudio();
      try {
        renderSender?.clear(ctx?.ringKey);
      } catch {
        // Isolate teardown errors so remaining cleanup runs.
      }
      if (ownsSender) {
        try {
          renderSender?.close();
        } catch {
          // Ignore already-closed ports.
        }
      }
      mountObserver?.disconnect();
      mountObserver = null;
      clearFlashEffects();
      flashEl?.remove();
      flashEl = null;
      rootEl?.remove();
      rootEl = null;
      if (styleEl) {
        const remaining = (styleRefCounts.get(styleEl) ?? 1) - 1;
        if (remaining <= 0) {
          styleRefCounts.delete(styleEl);
          styleEl.remove();
        } else {
          styleRefCounts.set(styleEl, remaining);
        }
        styleEl = null;
      }
      ctx = null;
    },
  };
}
