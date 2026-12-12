// Runtime HUD & lifecycle wiring for `?flags=audio-compass` (`30-accessibility.md`):
// - Spatial cardinal crossing ear-cons + on-demand stereo-panned "Ping Nearest Landmark" bell
// - Optional WCAG-calm airborne glide variometer (`aglM > 15 m`, silent in level cruise)
// - Collision-free `Alt+Shift+8` (`Digit8`) + paired capture-phase `Escape`, zero-`innerHTML`
//   WCAG 2.2 AA `#5106`-compliant HUD anchored at `top: 60px; right: 12px` with monotonic
//   `:where(body:has(...))` downward clearance (`108px / 156px / 204px`) below all four live
//   `.aw-top-right` panels (`.aw-p-share`, `.aw-p-help`, `.aw-p-options`, `.aw-p-tool-dock`),
//   narrow-viewport `.aw-oneill-pill`/`.aw-first-light` yields, post-base `<= 600px` mobile
//   full-width drawer clamp, bottom caption/toast `max-height` yields, and idempotent `stop()`.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  AUDIO_A11Y_CHANGE_EVENT,
  AUDIO_A11Y_SETTINGS_EVENT,
  AUDIO_A11Y_STORAGE_KEY,
  AUDIO_CAPTIONS_CUE_EVENT,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import { unlockAudioContextOnGesture } from '../audio/gesture-unlock.ts';
import { localizeShortcutLabel } from '../keyboard-guards.ts';
import {
  AUDIO_COMPASS_CUE_CATEGORIES,
  type AudioCompassCueCategory,
  type AudioCompassHabitatStatus,
  type AudioCompassLiveSignals,
  type AudioCompassWeatherSnapshot,
  buildSpatialCueRadar,
  EMPTY_AUDIO_COMPASS_LIVE_SIGNALS,
  EMPTY_AUDIO_COMPASS_WEATHER,
  filterSpatialCueRadar,
  formatAcousticSnapshotText,
  formatRadarDistance,
  formatSpatialRadarSummary,
  isAudioCompassCueCategory,
  parseAudioCompassBeaconDetail,
  parseAudioCompassFaunaCallDetail,
  parseAudioCompassShelterDetail,
  parseAudioCompassTransitRelayDetail,
  parseAudioCompassWeatherDetail,
  resolveAudioCompassHabitatStatus,
  type SpatialRadarCue,
} from './radar.ts';
import {
  createSpatialAudioCompassSynth,
  describeRelativeDirection,
  detectCardinalCrossing,
  findNearestRingLandmark,
  type LandmarkTarget,
  nearestCardinalForYaw,
  normalizeAngleRad,
  type SpatialAudioCompassSynth,
  type VariometerCueState,
  yawRadToBearingDeg,
} from './synth.ts';

/** Matches `WEATHER_HUD_EVENT` & `WEATHER_COUPLED_EVENT` without cross-feature imports. */
const WEATHER_EVENT_NAME = 'arcward:weather';
const WEATHER_COUPLED_EVENT_NAME = 'arcward:weather-coupled';
/** Matches M5 Shelter Enclosure, M5 Beacon, M3 Wildlife Call & M4/M5 Transit Relay DOM events. */
const BUILDING_ENCLOSURE_EVENT_NAME = 'arcward:building-enclosure';
const GEAR_BEACON_DEPLOYED_EVENT_NAME = 'arcward:gear-beacon-deployed';
const FAUNA_CALL_EVENT_NAME = 'arcward:fauna-call';
const TRANSIT_RELAY_REPAIRED_EVENT_NAME = 'arcward:transit-relay-repaired';

const FILTER_LABELS: Readonly<Record<AudioCompassCueCategory, string>> = {
  all: 'All',
  navigation: 'Navigation',
  nature: 'Nature',
  weather: 'Weather',
  habitat: 'Habitat',
};

/** Collision-free hotkey (`Alt+Shift+8`) toggling the Spatial Audio Compass drawer. */
export const AUDIO_COMPASS_HOTKEY_CODE = 'Digit8';

/** Global window inspection handle while `?flags=audio-compass` is active. */
export const AUDIO_COMPASS_GLOBAL_KEY = '__arcwardAudioCompass';

const STYLE_ID = 'aw-audio-compass-style';
const styleRefCounts = new WeakMap<Document, number>();

export interface AttachAudioCompassOptions {
  readonly win?: (Window & Record<string, unknown>) | null;
  readonly doc?: Document | null;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  /** Optional injected synthesizer for deterministic tests. */
  readonly synth?: SpatialAudioCompassSynth;
  /** Optional shared AudioContext (never closed on `stop()`). */
  readonly context?: BaseAudioContext | null;
  /** Optional monotonic ms clock (defaults to `Date.now`). */
  readonly nowMs?: () => number;
  /** Optional custom landmark resolver override. */
  readonly resolveNearestLandmark?: () => LandmarkTarget;
  /** Optional clipboard writer override for deterministic tests. */
  readonly copyText?: (text: string) => Promise<void> | void;
}

export interface AudioCompassStatus {
  readonly open: boolean;
  readonly compassEnabled: boolean;
  readonly varioEnabled: boolean;
  readonly bearingDeg: number;
  readonly cardinal: string;
  readonly aglM: number;
  readonly climbMps: number;
  readonly vario: VariometerCueState;
  readonly mono: boolean;
  readonly reducedMotion: boolean;
  readonly lastAnnouncement: string;
  readonly habitat: AudioCompassHabitatStatus;
  readonly categoryFilter: AudioCompassCueCategory;
  readonly visibleCueCount: number;
}

export interface AudioCompassController {
  readonly open: boolean;
  getStatus(): AudioCompassStatus;
  setOpen(open: boolean): void;
  toggleOpen(): boolean;
  setCompassEnabled(enabled: boolean): void;
  setVarioEnabled(enabled: boolean): void;
  getCategoryFilter(): AudioCompassCueCategory;
  setCategoryFilter(category: AudioCompassCueCategory): AudioCompassCueCategory;
  getVisibleCues(): readonly SpatialRadarCue[];
  getAcousticSnapshotText(): string;
  copyAcousticSnapshot(): Promise<boolean>;
  pingNearestLandmark(): {
    target: LandmarkTarget;
    pan: number;
    freqHz: number;
    announcement: string;
  };
  stop(): void;
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate listener or teardown errors.
  }
}

function isEditableNode(node: EventTarget | null | undefined): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    nodeType?: unknown;
    parentElement?: EventTarget | null;
    tagName?: unknown;
    isContentEditable?: unknown;
    contentEditable?: unknown;
    getAttribute?: (k: string) => string | null;
  };
  if (el.nodeType === 3 && el.parentElement) {
    return isEditableNode(el.parentElement);
  }
  if (el.isContentEditable === true) return true;
  if (typeof el.contentEditable === 'string') {
    const mode = el.contentEditable.trim().toLowerCase();
    if (mode === '' || mode === 'true' || mode === 'plaintext-only') return true;
  }
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  }
  if (typeof el.getAttribute === 'function') {
    try {
      const ce = el.getAttribute('contenteditable');
      if (ce !== null && ce.trim().toLowerCase() !== 'false') return true;
      const role = el.getAttribute('role')?.trim().toLowerCase();
      if (role === 'textbox' || role === 'combobox' || role === 'searchbox') return true;
    } catch {
      // Ignore restricted or stub getAttribute errors.
    }
  }
  return false;
}

function isEditableEventTarget(ev: KeyboardEvent, doc?: Document | null): boolean {
  if (isEditableNode(ev.target)) return true;
  if (typeof ev.composedPath === 'function') {
    try {
      for (const node of ev.composedPath()) {
        if (isEditableNode(node)) return true;
      }
    } catch {
      // Ignore composedPath failures.
    }
  }
  if (doc) {
    try {
      if (isEditableNode(doc.activeElement)) return true;
    } catch {
      // Ignore activeElement access errors.
    }
  }
  return false;
}

function isCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors.
  }
  try {
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore body classList errors.
  }
  try {
    if (doc.querySelector?.('.aw-ui.aw-clean')) return true;
  } catch {
    // Ignore querySelector errors.
  }
  return false;
}

function hasOpenModalDialog(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    return Boolean(doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])'));
  } catch {
    return false;
  }
}

/**
 * Guards collision-free `Alt+Shift+8` (`Digit8`) against wrong modifiers, repeats, IME,
 * editable/Shadow DOM targets (`target`, `composedPath`, `doc.activeElement`), open modals,
 * and Clean View (`.aw-clean`).
 */
export function shouldIgnoreAudioCompassHotkey(
  e: Pick<
    KeyboardEvent,
    | 'code'
    | 'defaultPrevented'
    | 'repeat'
    | 'isComposing'
    | 'keyCode'
    | 'altKey'
    | 'shiftKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'target'
    | 'composedPath'
  >,
  doc: Document | null | undefined,
): boolean {
  if (!e || e.defaultPrevented || e.repeat) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (e.code !== AUDIO_COMPASS_HOTKEY_CODE) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isEditableEventTarget(e as KeyboardEvent, doc)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (isCleanViewActive(doc)) return true;
  return false;
}

/**
 * Guards capture-phase `Escape` dismissal of the Audio Compass drawer against `defaultPrevented`,
 * repeats, modifiers, IME (`isComposing || keyCode === 229`), editable targets, open modals, and
 * Clean View.
 */
export function shouldHandleAudioCompassEscape(
  e: Pick<
    KeyboardEvent,
    | 'code'
    | 'key'
    | 'defaultPrevented'
    | 'repeat'
    | 'isComposing'
    | 'keyCode'
    | 'altKey'
    | 'shiftKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'target'
    | 'composedPath'
  >,
  doc: Document | null | undefined,
): boolean {
  if (!e || e.defaultPrevented || e.repeat) return false;
  if (e.isComposing || e.keyCode === 229) return false;
  if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return false;
  if (e.code !== 'Escape' && e.key !== 'Escape') return false;
  if (isEditableEventTarget(e as KeyboardEvent, doc)) return false;
  if (hasOpenModalDialog(doc)) return false;
  if (isCleanViewActive(doc)) return false;
  return true;
}

/** Scoped zero-`!important` HUD stylesheet for Spatial Audio Compass (live 4-panel `.aw-top-right` clearance + 390×844 mobile + 4-selector Clean View + forced-colors). */
export const AUDIO_COMPASS_HUD_CSS = [
  '.aw-ac-host{position:fixed;top:60px;right:12px;z-index:var(--aw-z-hud-pill, 15);display:flex;flex-direction:column;align-items:flex-end;gap:8px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:12px;line-height:1.4;color:#eef4ff;pointer-events:none;box-sizing:border-box;}',
  '.aw-ac-host[data-open="true"],.aw-ac-host:has([data-open="true"]),.aw-ac-host:has([aria-expanded="true"]){z-index:var(--aw-z-hud-popover, 50);}',
  'html.aw-clean .aw-ac-host,body.aw-clean .aw-ac-host,.aw-clean .aw-ac-host,.aw-ui.aw-clean .aw-ac-host,body:has(.aw-ui.aw-clean) .aw-ac-host{display:none;}',
  '.aw-ac-pill,.aw-ac-btn{pointer-events:auto;appearance:none;border:1px solid rgba(158,197,254,0.42);background:rgba(11,16,26,0.92);color:#eef4ff;border-radius:999px;min-height:36px;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px;box-shadow:0 4px 16px rgba(0,0,0,0.4);}',
  '.aw-ac-pill:hover,.aw-ac-btn:hover{background:rgba(20,30,48,0.96);border-color:#93c5fd;}',
  '.aw-ac-pill:focus-visible,.aw-ac-btn:focus-visible{outline:2px solid #93c5fd;outline-offset:2px;}',
  '.aw-ac-btn-primary{background:#1d4ed8;border-color:#93c5fd;color:#ffffff;}',
  '.aw-ac-btn-primary:hover{background:#2563eb;}',
  '.aw-ac-drawer{pointer-events:auto;box-sizing:border-box;background:rgba(11,16,26,0.95);border:1px solid rgba(158,197,254,0.45);border-radius:12px;padding:12px;width:276px;max-width:calc(100dvw - 24px);max-height:max(180px,calc(100dvh - 280px));overflow-y:auto;display:flex;flex-direction:column;gap:10px;box-shadow:0 12px 32px rgba(0,0,0,0.52);}',
  ':where(body:has(.aw-p-help:not([hidden]))) .aw-ac-host{top:108px;}',
  '@media (max-width: 980px){:where(body:has(.aw-oneill-pill:not([hidden]))) .aw-ac-host,:where(body:has(.aw-first-light:not([hidden]))) .aw-ac-host{top:108px;}:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-ac-host{top:152px;}}',
  ':where(body:has(.aw-p-options:not([hidden]))) .aw-ac-host{top:156px;}',
  ':where(body:has(.aw-p-tool-dock:not([hidden]))) .aw-ac-host{top:204px;}',
  '@media (max-width: 600px){.aw-ac-host{right:12px;left:12px;max-width:calc(100dvw - 24px);}.aw-ac-drawer{width:100%;max-width:calc(100dvw - 24px);}}',
  ':where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ac-drawer{max-height:max(180px,calc(100dvh - 380px));}',
  ':where(body:has(.aw-toast.aw-show)) .aw-ac-drawer,:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-ac-drawer{max-height:max(180px,calc(100dvh - 448px));}',
  '.aw-ac-drawer[hidden]{display:none;}',
  '.aw-ac-filter-meta{font-size:11px;color:#c7d8f7;margin:0;}',
  '.aw-ac-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;}',
  '.aw-ac-title{font-weight:700;font-size:13px;color:#ffffff;margin:0;}',
  '.aw-ac-sub{color:#c7d8f7;font-size:11px;margin:0;}',
  '.aw-ac-actions{display:flex;flex-wrap:wrap;gap:6px;}',
  '.aw-ac-habitat{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;border-radius:8px;background:rgba(20,30,48,0.92);border:1px solid rgba(158,197,254,0.32);}',
  '.aw-ac-badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:#164e63;color:#f0f9ff;border:1px solid rgba(125,211,252,0.45);}',
  '.aw-ac-badge--vacuum{background:#451a03;color:#fef3c7;border-color:#fbbf24;}',
  '.aw-ac-badge--window{background:#1e3a8a;color:#eff6ff;border-color:#93c5fd;}',
  '.aw-ac-badge--land{background:#064e3b;color:#ecfdf5;border-color:#6ee7b7;}',
  '.aw-ac-badge--soundscape{background:#1e293b;color:#f1f5f9;border-color:rgba(148,163,184,0.45);}',
  '.aw-ac-filter{display:flex;flex-wrap:wrap;gap:4px;}',
  '.aw-ac-filter-btn{pointer-events:auto;appearance:none;border:1px solid rgba(158,197,254,0.38);background:rgba(15,23,42,0.94);color:#e2e8f0;border-radius:999px;min-height:28px;padding:3px 9px;font-size:11px;font-weight:600;cursor:pointer;}',
  '.aw-ac-filter-btn:hover{background:rgba(30,41,59,0.98);border-color:#93c5fd;}',
  '.aw-ac-filter-btn:focus-visible{outline:2px solid #93c5fd;outline-offset:2px;}',
  '.aw-ac-filter-btn[aria-pressed="true"]{background:#1d4ed8;color:#ffffff;border-color:#bfdbfe;}',
  '.aw-ac-radar{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px;}',
  '.aw-ac-cue{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border-radius:8px;background:rgba(15,23,42,0.88);border:1px solid rgba(148,163,184,0.28);font-size:11px;color:#f1f5f9;}',
  '.aw-ac-cue-cat{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#93c5fd;}',
  '.aw-ac-cue-dir{font-weight:600;color:#cbd5e1;white-space:nowrap;}',
  '.aw-ac-cue-empty{font-size:11px;color:#cbd5e1;padding:4px 2px;}',
  '.aw-ac-live{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;}',
  '@media (prefers-reduced-motion: reduce){.aw-ac-pill,.aw-ac-btn,.aw-ac-filter-btn{transition:none;}}',
  '@media (forced-colors: active){.aw-ac-host,.aw-ac-drawer,.aw-ac-habitat,.aw-ac-badge,.aw-ac-cue,.aw-ac-pill,.aw-ac-btn,.aw-ac-filter-btn{forced-color-adjust:auto;}.aw-ac-drawer,.aw-ac-habitat,.aw-ac-badge,.aw-ac-cue{background:Canvas;color:CanvasText;border-color:ButtonBorder;}.aw-ac-pill,.aw-ac-pill:hover,.aw-ac-btn,.aw-ac-btn:hover,.aw-ac-filter-btn,.aw-ac-filter-btn:hover{background:ButtonFace;color:ButtonText;border-color:ButtonText;}.aw-ac-pill:disabled,.aw-ac-btn:disabled,.aw-ac-filter-btn:disabled{background:ButtonFace;color:GrayText;border-color:GrayText;}.aw-ac-filter-btn[aria-pressed="true"],.aw-ac-filter-btn[aria-pressed="true"]:hover,.aw-ac-btn-primary,.aw-ac-btn-primary:hover{background:Highlight;color:HighlightText;border-color:Highlight;}.aw-ac-pill:focus-visible,.aw-ac-btn:focus-visible,.aw-ac-filter-btn:focus-visible{outline:2px solid Highlight;outline-offset:2px;}}',
].join('\n');

function acquireStyle(doc: Document): void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (doc.getElementById?.(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = AUDIO_COMPASS_HUD_CSS;
  (doc.head ?? doc.documentElement)?.appendChild?.(style);
}

function releaseStyle(doc: Document | null | undefined): void {
  if (!doc) return;
  const prev = styleRefCounts.get(doc) ?? 0;
  if (prev <= 1) {
    styleRefCounts.delete(doc);
    try {
      doc.getElementById?.(STYLE_ID)?.remove?.();
    } catch {
      // Ignore teardown errors.
    }
  } else {
    styleRefCounts.set(doc, prev - 1);
  }
}

function dispatchDocEvent(doc: Document | null, type: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    const EvCtor = typeof CustomEvent === 'function' ? CustomEvent : null;
    const ev = EvCtor ? new EvCtor(type, { detail }) : ({ type, detail } as unknown as Event);
    doc.dispatchEvent(ev);
  } catch {
    // Isolate synthetic/headless event dispatch errors.
  }
}

/**
 * Attaches the `?flags=audio-compass` Spatial Audio Compass, stereo-panned landmark ping bell,
 * optional airborne variometer cue, and WCAG 2.2 AA `#5106`-compliant HUD (`Alt+Shift+8`).
 */
export function attachAudioCompass(
  app: App,
  opts: AttachAudioCompassOptions = {},
): AudioCompassController {
  const safeOpts: AttachAudioCompassOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win =
    safeOpts.win !== undefined
      ? safeOpts.win
      : typeof window !== 'undefined'
        ? (window as unknown as Window & Record<string, unknown>)
        : null;
  const doc =
    safeOpts.doc !== undefined ? safeOpts.doc : typeof document !== 'undefined' ? document : null;
  const nowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();

  const synth =
    safeOpts.synth ??
    createSpatialAudioCompassSynth({
      context: safeOpts.context,
    });

  const a11ySub = subscribeAudioA11yPreferences(
    () => {
      if (!stopped) renderUi();
    },
    { doc, storage: safeOpts.storage },
  );
  const muteSub = subscribeAudioMutePreference(
    () => {
      if (!stopped) {
        lastVarioState = synth.updateVariometer(lastAglM, climbMps, varioEnabled, getSynthParams());
        renderUi();
      }
    },
    { doc, storage: safeOpts.storage },
  );

  let reducedMotion = (() => {
    try {
      const store = safeOpts.storage !== undefined ? safeOpts.storage : win?.localStorage;
      const raw = store?.getItem?.(AUDIO_A11Y_STORAGE_KEY);
      if (typeof raw === 'string' && raw.length > 0 && raw.length <= 16_384) {
        const parsed = JSON.parse(raw) as unknown;
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          Object.hasOwn(parsed, 'reducedMotion') &&
          typeof (parsed as Record<string, unknown>).reducedMotion === 'boolean'
        ) {
          return (parsed as Record<string, unknown>).reducedMotion as boolean;
        }
      }
    } catch {
      // Ignore storage read failures.
    }
    try {
      return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  })();

  let stopped = false;
  let drawerOpen = false;
  let compassEnabled = true;
  let varioEnabled = true;
  let categoryFilter: AudioCompassCueCategory = 'all';
  let lastAnnouncement = '';
  let lastWeather: AudioCompassWeatherSnapshot = { ...EMPTY_AUDIO_COMPASS_WEATHER };
  let lastHandledWeatherEv: Event | null = null;
  let liveSignals: AudioCompassLiveSignals = { ...EMPTY_AUDIO_COMPASS_LIVE_SIGNALS };
  let lastHandledShelterEv: Event | null = null;
  let lastHandledBeaconEv: Event | null = null;
  let lastHandledFaunaEv: Event | null = null;
  let lastHandledTransitEv: Event | null = null;

  const initLive = app.readLiveView?.() ?? app.readCurrentView?.();
  let lastYawRad =
    initLive && Number.isFinite(initLive.look[0]) ? normalizeAngleRad(initLive.look[0]) : 0;
  let lastPos = initLive?.pos ?? { ts0: 0, s: 0, u: 0, h: 2 };
  let lastAglM = Math.max(0, lastPos.h);
  let lastVarioSampleH = lastPos.h;
  let lastVarioSampleMs = nowMs();
  let climbMps = 0;
  let lastVarioState: VariometerCueState = {
    active: false,
    kind: 'silent',
    freqHz: 0,
    pulseHz: 0,
    gain: 0,
  };
  let lastCardinalTickMs = Number.NEGATIVE_INFINITY;

  const getSynthParams = () => {
    const prefs = a11ySub.get();
    return {
      gain: muteSub.get() ? 0 : prefs.effectsGain,
      mono: prefs.monoAudio,
      reducedMotion,
      muted: muteSub.get() || prefs.effectsGain <= 0,
    };
  };

  // --- DOM Construction (0 innerHTML, WCAG 2.2 AA, #5106-compliant) ---
  let host: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let drawerEl: HTMLElement | null = null;
  let headingEl: HTMLParagraphElement | null = null;
  let varioLineEl: HTMLParagraphElement | null = null;
  let landmarkLineEl: HTMLParagraphElement | null = null;
  let compassToggleBtn: HTMLButtonElement | null = null;
  let varioToggleBtn: HTMLButtonElement | null = null;
  let copySnapshotBtn: HTMLButtonElement | null = null;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  let habitatStripEl: HTMLDivElement | null = null;
  let habitatModeBadgeEl: HTMLSpanElement | null = null;
  let habitatDetailBadgeEl: HTMLSpanElement | null = null;
  let habitatSoundscapeBadgeEl: HTMLSpanElement | null = null;
  let filterCountEl: HTMLParagraphElement | null = null;
  let radarListEl: HTMLUListElement | null = null;
  const filterButtons = new Map<AudioCompassCueCategory, HTMLButtonElement>();
  let liveRegionEl: HTMLDivElement | null = null;
  let styleAcquired = false;

  const getCurrentHabitat = (): AudioCompassHabitatStatus =>
    resolveAudioCompassHabitatStatus(app.spec, lastPos);

  const getCurrentCues = (): {
    readonly habitat: AudioCompassHabitatStatus;
    readonly visible: SpatialRadarCue[];
  } => {
    const habitat = getCurrentHabitat();
    const landmark =
      typeof safeOpts.resolveNearestLandmark === 'function'
        ? safeOpts.resolveNearestLandmark()
        : findNearestRingLandmark(app.spec, lastPos);
    const all = buildSpatialCueRadar({
      spec: app.spec,
      pos: lastPos,
      yawRad: lastYawRad,
      mono: a11ySub.get().monoAudio,
      habitat,
      weather: lastWeather,
      landmark,
      signals: liveSignals,
      nowMs: nowMs(),
    });
    return {
      habitat,
      visible: filterSpatialCueRadar(all, categoryFilter),
    };
  };

  const announce = (msg: string): void => {
    lastAnnouncement = msg;
    if (liveRegionEl) liveRegionEl.textContent = msg;
  };

  const renderUi = (): void => {
    if (stopped || !host) return;
    const deg = yawRadToBearingDeg(lastYawRad);
    const card = nearestCardinalForYaw(lastYawRad);
    const degStr = String(deg).padStart(3, '0');
    const { habitat, visible } = getCurrentCues();

    if (pillBtn) {
      const shortcutLabel = localizeShortcutLabel('Alt+Shift+8', doc?.defaultView?.navigator);
      pillBtn.textContent = `Compass ${degStr}° · ${shortcutLabel}`;
      pillBtn.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false');
    }
    if (drawerEl) {
      drawerEl.hidden = !drawerOpen;
    }
    if (habitatModeBadgeEl) {
      habitatModeBadgeEl.textContent = habitat.modeLabel;
      habitatModeBadgeEl.className = habitat.isSilent
        ? 'aw-ac-badge aw-ac-badge--vacuum'
        : 'aw-ac-badge';
    }
    if (habitatDetailBadgeEl) {
      habitatDetailBadgeEl.textContent = habitat.detailLabel;
      habitatDetailBadgeEl.className =
        habitat.stripKind === 'window'
          ? 'aw-ac-badge aw-ac-badge--window'
          : habitat.stripKind === 'land'
            ? 'aw-ac-badge aw-ac-badge--land'
            : 'aw-ac-badge';
    }
    if (habitatSoundscapeBadgeEl) {
      habitatSoundscapeBadgeEl.textContent =
        habitat.stripKind === 'window'
          ? `${habitat.soundscapeClass} · Muted`
          : habitat.soundscapeClass;
    }
    for (const [cat, btn] of filterButtons) {
      btn.setAttribute('aria-pressed', cat === categoryFilter ? 'true' : 'false');
    }
    if (filterCountEl) {
      filterCountEl.textContent = `Showing ${visible.length} ${FILTER_LABELS[categoryFilter]} ${visible.length === 1 ? 'cue' : 'cues'}`;
    }
    if (radarListEl && doc && typeof doc.createElement === 'function') {
      radarListEl.textContent = '';
      if (visible.length === 0) {
        const empty = doc.createElement('li');
        empty.className = 'aw-ac-cue-empty';
        empty.textContent = habitat.isSilent
          ? 'Silent environment — no atmospheric cues in this category.'
          : 'No active cues in this category.';
        radarListEl.appendChild(empty);
      } else {
        for (const cue of visible) {
          const item = doc.createElement('li');
          item.className = 'aw-ac-cue';
          item.setAttribute('data-ac-cue', cue.id);
          item.setAttribute('data-ac-category', cue.category);

          const leftWrap = doc.createElement('span');
          const catSpan = doc.createElement('span');
          catSpan.className = 'aw-ac-cue-cat';
          catSpan.textContent = `${FILTER_LABELS[cue.category]} · `;
          const labelSpan = doc.createElement('span');
          labelSpan.textContent = cue.label;
          leftWrap.appendChild(catSpan);
          leftWrap.appendChild(labelSpan);

          const rightSpan = doc.createElement('span');
          rightSpan.className = 'aw-ac-cue-dir';
          const parts: string[] = [];
          if (cue.distanceM !== null) parts.push(formatRadarDistance(cue.distanceM));
          if (cue.bearingDeg !== null) parts.push(`${String(cue.bearingDeg).padStart(3, '0')}°`);
          parts.push(cue.relativePhrase);
          rightSpan.textContent = parts.join(' · ');

          item.appendChild(leftWrap);
          item.appendChild(rightSpan);
          radarListEl.appendChild(item);
        }
      }
    }
    if (headingEl) {
      const modeTag = a11ySub.get().monoAudio ? ' · Mono' : ' · Stereo';
      headingEl.textContent = `Heading: ${card.label} (${degStr}°)${modeTag}`;
    }
    if (varioLineEl) {
      if (!varioEnabled) {
        varioLineEl.textContent = 'Variometer: Off';
      } else if (lastVarioState.kind === 'climb') {
        varioLineEl.textContent = `Variometer: Climb +${climbMps.toFixed(1)} m/s (${Math.round(lastVarioState.freqHz)} Hz)`;
      } else if (lastVarioState.kind === 'sink') {
        varioLineEl.textContent = `Variometer: Sink ${climbMps.toFixed(1)} m/s (${Math.round(lastVarioState.freqHz)} Hz)`;
      } else {
        varioLineEl.textContent =
          lastAglM > 15 ? 'Variometer: Level cruise (silent)' : 'Variometer: Grounded (silent)';
      }
    }
    if (compassToggleBtn) {
      compassToggleBtn.textContent = compassEnabled ? 'Cardinal Ticks: On' : 'Cardinal Ticks: Off';
      compassToggleBtn.setAttribute('aria-pressed', compassEnabled ? 'true' : 'false');
    }
    if (varioToggleBtn) {
      varioToggleBtn.textContent = varioEnabled ? 'Airborne Vario: On' : 'Airborne Vario: Off';
      varioToggleBtn.setAttribute('aria-pressed', varioEnabled ? 'true' : 'false');
    }
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    drawerOpen = Boolean(next);
    if (drawerOpen) synth.unlock();
    renderUi();
  };

  const toggleOpen = (): boolean => {
    setOpen(!drawerOpen);
    return drawerOpen;
  };

  const setCompassEnabled = (enabled: boolean): void => {
    if (stopped) return;
    compassEnabled = Boolean(enabled);
    if (compassEnabled) synth.unlock();
    const deg = yawRadToBearingDeg(lastYawRad);
    const card = nearestCardinalForYaw(lastYawRad);
    announce(
      compassEnabled
        ? `Audio compass on. Facing ${card.label}, ${deg} degrees.`
        : 'Audio compass off.',
    );
    renderUi();
  };

  const setVarioEnabled = (enabled: boolean): void => {
    if (stopped) return;
    varioEnabled = Boolean(enabled);
    if (varioEnabled) synth.unlock();
    lastVarioState = synth.updateVariometer(lastAglM, climbMps, varioEnabled, getSynthParams());
    announce(varioEnabled ? 'Airborne variometer on.' : 'Airborne variometer off.');
    renderUi();
  };

  const setCategoryFilter = (category: AudioCompassCueCategory): AudioCompassCueCategory => {
    if (stopped) return categoryFilter;
    const next: AudioCompassCueCategory = isAudioCompassCueCategory(category) ? category : 'all';
    categoryFilter = next;
    const { habitat, visible } = getCurrentCues();
    announce(formatSpatialRadarSummary(visible, categoryFilter, habitat));
    renderUi();
    return categoryFilter;
  };

  const getAcousticSnapshotText = (): string => {
    const { habitat, visible } = getCurrentCues();
    const card = nearestCardinalForYaw(lastYawRad);
    return formatAcousticSnapshotText({
      habitat,
      bearingDeg: yawRadToBearingDeg(lastYawRad),
      cardinal: card.label,
      aglM: lastAglM,
      mono: a11ySub.get().monoAudio,
      cues: visible,
    });
  };

  const copyAcousticSnapshot = async (): Promise<boolean> => {
    if (stopped) return false;
    const text = getAcousticSnapshotText();
    let copied = false;
    if (typeof safeOpts.copyText === 'function') {
      try {
        await safeOpts.copyText(text);
        copied = true;
      } catch {
        copied = false;
      }
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied && doc && typeof doc.createElement === 'function') {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      if (ta.style) {
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
      }
      (doc.body ?? doc.documentElement)?.appendChild?.(ta);
      try {
        ta.select?.();
        copied = Boolean(
          (doc as unknown as { execCommand?: (cmd: string) => boolean }).execCommand?.('copy'),
        );
      } catch {
        copied = false;
      } finally {
        ta.remove?.();
      }
    }
    if (!stopped) {
      announce(
        copied
          ? 'Copied acoustic snapshot to clipboard.'
          : 'Unable to copy acoustic snapshot to clipboard.',
      );
      if (copySnapshotBtn) {
        copySnapshotBtn.textContent = copied ? 'Snapshot Copied' : 'Copy Failed';
        if (copyResetTimer !== null) clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          copyResetTimer = null;
          if (!stopped && copySnapshotBtn) {
            copySnapshotBtn.textContent = 'Copy Acoustic Snapshot';
          }
        }, 1_800);
        (copyResetTimer as unknown as { unref?: () => void }).unref?.();
      }
    }
    return copied;
  };

  const pingNearestLandmark = () => {
    synth.unlock();
    const target =
      typeof safeOpts.resolveNearestLandmark === 'function'
        ? safeOpts.resolveNearestLandmark()
        : findNearestRingLandmark(app.spec, lastPos);
    const relAzimuth = normalizeAngleRad(target.bearingRad - lastYawRad);
    const dir = describeRelativeDirection(relAzimuth);
    const sp = getSynthParams();
    const { pan, freqHz } = synth.playLandmarkPing(relAzimuth, target.distanceM, sp);
    const announcement = `${target.label}, ${target.distanceM} metres ${dir.phrase}.`;
    announce(announcement);
    if (landmarkLineEl) {
      landmarkLineEl.textContent = `Last ping: ${target.label} · ${target.distanceM} m (${dir.phrase})`;
    }
    dispatchDocEvent(doc, AUDIO_CAPTIONS_CUE_EVENT, {
      kind: 'audio-compass-landmark',
      label: `${target.label} (${target.distanceM} m ${dir.phrase})`,
      direction: sp.mono ? 'center' : dir.panDirection,
      pan,
      intensity: 0.72,
      tsMs: nowMs(),
    });
    try {
      obs.event('audio.compass.ping', {
        distanceM: target.distanceM,
        freqHz: Math.round(freqHz),
        mono: sp.mono,
      });
    } catch {
      // Isolate telemetry errors.
    }
    renderUi();
    return { target, pan, freqHz, announcement };
  };

  const onHostKeyDown = (ev: Event): void => {
    const ke = ev as KeyboardEvent;
    if (ke.code === 'Escape') return;
    if (ke.code === 'KeyH' && !ke.altKey && !ke.shiftKey && !ke.ctrlKey && !ke.metaKey) return;
    if (
      ke.code === AUDIO_COMPASS_HOTKEY_CODE &&
      ke.altKey &&
      ke.shiftKey &&
      !ke.ctrlKey &&
      !ke.metaKey
    ) {
      return;
    }
    ke.stopPropagation?.();
  };

  if (doc && typeof doc.createElement === 'function') {
    acquireStyle(doc);
    styleAcquired = true;

    host = doc.createElement('div');
    host.className = 'aw-ac-host';
    host.setAttribute('data-flag', 'audio-compass');
    host.addEventListener('keydown', onHostKeyDown);

    liveRegionEl = doc.createElement('div');
    liveRegionEl.className = 'aw-ac-live';
    liveRegionEl.setAttribute('aria-live', 'polite');
    liveRegionEl.setAttribute('role', 'status');
    host.appendChild(liveRegionEl);

    pillBtn = doc.createElement('button');
    pillBtn.type = 'button';
    pillBtn.className = 'aw-ac-pill';
    pillBtn.setAttribute('aria-expanded', 'false');
    pillBtn.setAttribute('aria-keyshortcuts', 'Alt+Shift+8');
    pillBtn.setAttribute(
      'aria-label',
      `Toggle Spatial Audio Compass drawer (${localizeShortcutLabel('Alt+Shift+8', doc.defaultView?.navigator)})`,
    );
    pillBtn.addEventListener('click', () => {
      toggleOpen();
    });
    host.appendChild(pillBtn);

    drawerEl = doc.createElement('section');
    drawerEl.className = 'aw-ac-drawer';
    drawerEl.setAttribute('aria-label', 'Spatial Audio Compass and Airborne Variometer');
    drawerEl.hidden = true;

    const hdr = doc.createElement('div');
    hdr.className = 'aw-ac-hdr';
    const title = doc.createElement('h2');
    title.className = 'aw-ac-title';
    title.textContent = 'Spatial Audio Compass';
    hdr.appendChild(title);

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-ac-btn';
    closeBtn.setAttribute('aria-label', 'Close Spatial Audio Compass (Escape)');
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => {
      setOpen(false);
      if (!isCleanViewActive(doc)) pillBtn?.focus?.();
    });
    hdr.appendChild(closeBtn);
    drawerEl.appendChild(hdr);

    headingEl = doc.createElement('p');
    headingEl.className = 'aw-ac-sub';
    drawerEl.appendChild(headingEl);

    habitatStripEl = doc.createElement('div');
    habitatStripEl.className = 'aw-ac-habitat';
    habitatStripEl.setAttribute('data-ac-habitat', 'status');
    habitatModeBadgeEl = doc.createElement('span');
    habitatModeBadgeEl.className = 'aw-ac-badge';
    habitatModeBadgeEl.setAttribute('data-ac-habitat-mode', 'true');
    habitatStripEl.appendChild(habitatModeBadgeEl);
    habitatDetailBadgeEl = doc.createElement('span');
    habitatDetailBadgeEl.className = 'aw-ac-badge';
    habitatDetailBadgeEl.setAttribute('data-ac-habitat-detail', 'true');
    habitatStripEl.appendChild(habitatDetailBadgeEl);
    habitatSoundscapeBadgeEl = doc.createElement('span');
    habitatSoundscapeBadgeEl.className = 'aw-ac-badge aw-ac-badge--soundscape';
    habitatSoundscapeBadgeEl.setAttribute('data-ac-soundscape', 'true');
    habitatStripEl.appendChild(habitatSoundscapeBadgeEl);
    drawerEl.appendChild(habitatStripEl);

    const filterGroup = doc.createElement('div');
    filterGroup.className = 'aw-ac-filter';
    filterGroup.setAttribute('role', 'group');
    filterGroup.setAttribute('aria-label', 'Filter spatial audio cues');
    for (const cat of AUDIO_COMPASS_CUE_CATEGORIES) {
      const fBtn = doc.createElement('button');
      fBtn.type = 'button';
      fBtn.className = 'aw-ac-filter-btn';
      fBtn.setAttribute('data-ac-filter', cat);
      fBtn.setAttribute('aria-pressed', cat === categoryFilter ? 'true' : 'false');
      fBtn.textContent = FILTER_LABELS[cat];
      fBtn.addEventListener('click', () => {
        setCategoryFilter(cat);
      });
      filterButtons.set(cat, fBtn);
      filterGroup.appendChild(fBtn);
    }
    drawerEl.appendChild(filterGroup);

    filterCountEl = doc.createElement('p');
    filterCountEl.className = 'aw-ac-filter-meta';
    filterCountEl.setAttribute('data-ac-filter-count', 'true');
    drawerEl.appendChild(filterCountEl);

    radarListEl = doc.createElement('ul');
    radarListEl.className = 'aw-ac-radar';
    radarListEl.setAttribute('data-ac-radar', 'list');
    radarListEl.setAttribute('aria-label', 'Spatial audio cue radar');
    drawerEl.appendChild(radarListEl);

    varioLineEl = doc.createElement('p');
    varioLineEl.className = 'aw-ac-sub';
    drawerEl.appendChild(varioLineEl);

    landmarkLineEl = doc.createElement('p');
    landmarkLineEl.className = 'aw-ac-sub';
    landmarkLineEl.textContent = 'Ping a stereo bell toward the nearest ring landmark.';
    drawerEl.appendChild(landmarkLineEl);

    const actions = doc.createElement('div');
    actions.className = 'aw-ac-actions';

    const pingBtn = doc.createElement('button');
    pingBtn.type = 'button';
    pingBtn.className = 'aw-ac-btn aw-ac-btn-primary';
    pingBtn.textContent = 'Ping Nearest Landmark';
    pingBtn.addEventListener('click', () => {
      pingNearestLandmark();
    });
    actions.appendChild(pingBtn);

    compassToggleBtn = doc.createElement('button');
    compassToggleBtn.type = 'button';
    compassToggleBtn.className = 'aw-ac-btn';
    compassToggleBtn.addEventListener('click', () => {
      setCompassEnabled(!compassEnabled);
    });
    actions.appendChild(compassToggleBtn);

    varioToggleBtn = doc.createElement('button');
    varioToggleBtn.type = 'button';
    varioToggleBtn.className = 'aw-ac-btn';
    varioToggleBtn.addEventListener('click', () => {
      setVarioEnabled(!varioEnabled);
    });
    actions.appendChild(varioToggleBtn);

    copySnapshotBtn = doc.createElement('button');
    copySnapshotBtn.type = 'button';
    copySnapshotBtn.className = 'aw-ac-btn';
    copySnapshotBtn.setAttribute('data-ac-action', 'copy-snapshot');
    copySnapshotBtn.textContent = 'Copy Acoustic Snapshot';
    copySnapshotBtn.addEventListener('click', () => {
      void copyAcousticSnapshot();
    });
    actions.appendChild(copySnapshotBtn);

    drawerEl.appendChild(actions);
    host.appendChild(drawerEl);

    (doc.body ?? doc.documentElement)?.appendChild?.(host);
    renderUi();
  }

  const gestureUnlock = unlockAudioContextOnGesture(
    () => {
      if (!stopped) synth.unlock();
    },
    { target: win },
  );

  const onEscapeCapture = (ev: Event): void => {
    if (stopped || !drawerOpen) return;
    const ke = ev as KeyboardEvent;
    if (!shouldHandleAudioCompassEscape(ke, doc)) return;
    ke.preventDefault?.();
    ke.stopPropagation?.();
    setOpen(false);
    if (!isCleanViewActive(doc)) pillBtn?.focus?.();
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if (shouldIgnoreAudioCompassHotkey(ke, doc)) return;
    ke.preventDefault?.();
    toggleOpen();
  };

  win?.addEventListener?.('keydown', onEscapeCapture, true);
  win?.addEventListener?.('keydown', onKeyDown);

  const onWeather = (ev: Event): void => {
    if (stopped || ev === lastHandledWeatherEv) return;
    lastHandledWeatherEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    lastWeather = parseAudioCompassWeatherDetail(detail);
    renderUi();
  };
  const onBuildingEnclosure = (ev: Event): void => {
    if (stopped || ev === lastHandledShelterEv) return;
    lastHandledShelterEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    liveSignals = { ...liveSignals, shelter: parseAudioCompassShelterDetail(detail) };
    renderUi();
  };
  const onGearBeaconDeployed = (ev: Event): void => {
    if (stopped || ev === lastHandledBeaconEv) return;
    lastHandledBeaconEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    liveSignals = { ...liveSignals, beacon: parseAudioCompassBeaconDetail(detail) };
    renderUi();
  };
  const onFaunaCall = (ev: Event): void => {
    if (stopped || ev === lastHandledFaunaEv) return;
    lastHandledFaunaEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    liveSignals = { ...liveSignals, faunaCall: parseAudioCompassFaunaCallDetail(detail, nowMs()) };
    renderUi();
  };
  const onTransitRelayRepaired = (ev: Event): void => {
    if (stopped || ev === lastHandledTransitEv) return;
    lastHandledTransitEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    liveSignals = { ...liveSignals, transitRelay: parseAudioCompassTransitRelayDetail(detail) };
    renderUi();
  };
  const attachSignalListeners = (
    target: Pick<EventTarget, 'addEventListener'> | null | undefined,
  ): void => {
    target?.addEventListener?.(WEATHER_EVENT_NAME, onWeather);
    target?.addEventListener?.(WEATHER_COUPLED_EVENT_NAME, onWeather);
    target?.addEventListener?.(BUILDING_ENCLOSURE_EVENT_NAME, onBuildingEnclosure);
    target?.addEventListener?.(GEAR_BEACON_DEPLOYED_EVENT_NAME, onGearBeaconDeployed);
    target?.addEventListener?.(FAUNA_CALL_EVENT_NAME, onFaunaCall);
    target?.addEventListener?.(TRANSIT_RELAY_REPAIRED_EVENT_NAME, onTransitRelayRepaired);
  };
  const detachSignalListeners = (
    target: Pick<EventTarget, 'removeEventListener'> | null | undefined,
  ): void => {
    safeCall(() => target?.removeEventListener?.(WEATHER_EVENT_NAME, onWeather));
    safeCall(() => target?.removeEventListener?.(WEATHER_COUPLED_EVENT_NAME, onWeather));
    safeCall(() =>
      target?.removeEventListener?.(BUILDING_ENCLOSURE_EVENT_NAME, onBuildingEnclosure),
    );
    safeCall(() =>
      target?.removeEventListener?.(GEAR_BEACON_DEPLOYED_EVENT_NAME, onGearBeaconDeployed),
    );
    safeCall(() => target?.removeEventListener?.(FAUNA_CALL_EVENT_NAME, onFaunaCall));
    safeCall(() =>
      target?.removeEventListener?.(TRANSIT_RELAY_REPAIRED_EVENT_NAME, onTransitRelayRepaired),
    );
  };
  attachSignalListeners(win);
  if ((doc as unknown) !== (win as unknown)) {
    attachSignalListeners(doc);
  }

  const onA11yReducedMotion = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (
      Object.hasOwn(detail, 'reducedMotion') &&
      typeof detail.reducedMotion === 'boolean' &&
      detail.reducedMotion !== reducedMotion
    ) {
      reducedMotion = detail.reducedMotion;
      lastVarioState = synth.updateVariometer(lastAglM, climbMps, varioEnabled, getSynthParams());
      renderUi();
    }
  };
  doc?.addEventListener?.(AUDIO_A11Y_SETTINGS_EVENT, onA11yReducedMotion);
  doc?.addEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onA11yReducedMotion);

  const reducedMotionMql = (() => {
    try {
      return win?.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
    } catch {
      return null;
    }
  })();
  const onReducedMotionMedia = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    const next = Boolean(ev?.matches);
    if (next !== reducedMotion) {
      reducedMotion = next;
      lastVarioState = synth.updateVariometer(lastAglM, climbMps, varioEnabled, getSynthParams());
      renderUi();
    }
  };
  try {
    reducedMotionMql?.addEventListener?.('change', onReducedMotionMedia);
  } catch {
    // Ignore unsupported MediaQueryList listeners.
  }

  const offView = app.sim?.on('view', (m) => {
    if (stopped) return;
    const now = nowMs();

    if (Array.isArray(m.look) && Number.isFinite(m.look[0])) {
      const nextYaw = normalizeAngleRad(m.look[0]);
      if (compassEnabled && now - lastCardinalTickMs >= 160) {
        const crossed = detectCardinalCrossing(lastYawRad, nextYaw);
        if (crossed) {
          lastCardinalTickMs = now;
          synth.playCardinalTick(crossed, getSynthParams());
          dispatchDocEvent(doc, AUDIO_CAPTIONS_CUE_EVENT, {
            kind: 'audio-compass-cardinal',
            label: `Facing ${crossed.label} (${crossed.bearingDeg}°)`,
            direction: 'center',
            pan: 0,
            intensity: 0.45,
            tsMs: now,
          });
        }
      }
      lastYawRad = nextYaw;
    }

    if (m.pos && Number.isFinite(m.pos.h)) {
      lastPos = m.pos;
      lastAglM = Math.max(0, m.pos.h);
      const dtS = (now - lastVarioSampleMs) / 1000;
      // Accumulate >= 50 ms windows so 120 Hz ProMotion displays never zero out climb rate.
      if (dtS >= 0.05 && dtS <= 5) {
        const rawClimb = (m.pos.h - lastVarioSampleH) / dtS;
        if (Number.isFinite(rawClimb) && Math.abs(rawClimb) < 250) {
          climbMps = rawClimb;
        }
        lastVarioSampleH = m.pos.h;
        lastVarioSampleMs = now;
      } else if (dtS > 5) {
        climbMps = 0;
        lastVarioSampleH = m.pos.h;
        lastVarioSampleMs = now;
      }
      lastVarioState = synth.updateVariometer(lastAglM, climbMps, varioEnabled, getSynthParams());
    }

    renderUi();
  });

  const offRing = app.onRingChange?.((next) => {
    if (stopped) return;
    lastPos = next.spawn;
    lastAglM = Math.max(0, next.spawn.h);
    lastVarioSampleH = next.spawn.h;
    lastVarioSampleMs = nowMs();
    climbMps = 0;
    lastWeather = { ...EMPTY_AUDIO_COMPASS_WEATHER };
    liveSignals = { ...EMPTY_AUDIO_COMPASS_LIVE_SIGNALS };
    lastVarioState = synth.updateVariometer(lastAglM, 0, varioEnabled, getSynthParams());
    renderUi();
  });

  const prevGlobal = win ? win[AUDIO_COMPASS_GLOBAL_KEY] : undefined;

  const controller: AudioCompassController = {
    get open(): boolean {
      return drawerOpen && !stopped;
    },
    getStatus(): AudioCompassStatus {
      const card = nearestCardinalForYaw(lastYawRad);
      const { habitat, visible } = getCurrentCues();
      return {
        open: drawerOpen && !stopped,
        compassEnabled,
        varioEnabled,
        bearingDeg: yawRadToBearingDeg(lastYawRad),
        cardinal: card.label,
        aglM: lastAglM,
        climbMps,
        vario: lastVarioState,
        mono: a11ySub.get().monoAudio,
        reducedMotion,
        lastAnnouncement,
        habitat,
        categoryFilter,
        visibleCueCount: visible.length,
      };
    },
    setOpen,
    toggleOpen,
    setCompassEnabled,
    setVarioEnabled,
    getCategoryFilter(): AudioCompassCueCategory {
      return categoryFilter;
    },
    setCategoryFilter,
    getVisibleCues(): readonly SpatialRadarCue[] {
      return getCurrentCues().visible;
    },
    getAcousticSnapshotText,
    copyAcousticSnapshot,
    pingNearestLandmark,
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (copyResetTimer !== null) {
        clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      safeCall(offView);
      safeCall(offRing);
      safeCall(() => a11ySub.stop());
      safeCall(() => muteSub.stop());
      gestureUnlock.dispose();
      safeCall(() => win?.removeEventListener?.('keydown', onEscapeCapture, true));
      safeCall(() => win?.removeEventListener?.('keydown', onKeyDown));
      detachSignalListeners(win);
      if ((doc as unknown) !== (win as unknown)) {
        detachSignalListeners(doc);
      }
      safeCall(() => doc?.removeEventListener?.(AUDIO_A11Y_SETTINGS_EVENT, onA11yReducedMotion));
      safeCall(() => doc?.removeEventListener?.(AUDIO_A11Y_CHANGE_EVENT, onA11yReducedMotion));
      safeCall(() => reducedMotionMql?.removeEventListener?.('change', onReducedMotionMedia));
      safeCall(() => host?.removeEventListener?.('keydown', onHostKeyDown));
      safeCall(() => host?.remove?.());
      filterButtons.clear();
      host = null;
      pillBtn = null;
      drawerEl = null;
      habitatStripEl = null;
      habitatModeBadgeEl = null;
      habitatDetailBadgeEl = null;
      habitatSoundscapeBadgeEl = null;
      filterCountEl = null;
      copySnapshotBtn = null;
      radarListEl = null;
      synth.stop();
      if (styleAcquired) {
        styleAcquired = false;
        releaseStyle(doc);
      }
      if (win && win[AUDIO_COMPASS_GLOBAL_KEY] === controller) {
        try {
          if (prevGlobal === undefined) delete win[AUDIO_COMPASS_GLOBAL_KEY];
          else win[AUDIO_COMPASS_GLOBAL_KEY] = prevGlobal;
        } catch {
          win[AUDIO_COMPASS_GLOBAL_KEY] = prevGlobal;
        }
      }
    },
  };

  if (win) {
    try {
      win[AUDIO_COMPASS_GLOBAL_KEY] = controller;
    } catch {
      // Ignore read-only window hosts.
    }
  }

  return controller;
}
