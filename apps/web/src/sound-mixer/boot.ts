// Interactive Live Soundscape & Acoustic Mixer (`?flags=sound-mixer`).
// Zero `innerHTML`, WCAG 2.2 AA (>= 4.5:1), `#5106`-clean CSS, right-rail zero-overlap dock
// (`top: 112px; right: 14px`, clearing `.aw-lock-hint` center, Share/Saved, `live-presence`,
// and `ring-minimap`), collision-free `Alt+Shift+4` (`Digit4`), capture-phase `Escape`,
// localStorage persistence, live AudioDirector & a11y-settings sync, and full idempotent `stop()`.
import type { App } from '../app.ts';
import {
  AUDIO_MUTE_CHANGE_EVENT,
  normalizeAudioA11yPreferences,
  publishAudioMutePreference,
  readStoredAudioA11yPreferences,
  readStoredAudioMuted,
} from '../audio/a11y-bridge.ts';
import { isCleanViewActive, localizeShortcutLabel } from '../keyboard-guards.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT_NAME,
  A11Y_SETTINGS_EVENT_NAME,
  type AcousticEnvironmentBadge,
  AUDIO_DIRECTOR_GLOBAL_KEY,
  AUDIO_DIRECTOR_STATUS_EVENT_NAME,
  type AudioDirectorBridgeLike,
  applyMixerToDirector,
  applySoundMixerPreset,
  classifyAcousticEnvironment,
  classifySoundMixerHabitatStatus,
  DEFAULT_SOUND_MIXER_STATE,
  extractDirectorTelemetry,
  formatSoundMixerSnapshotText,
  getSoundMixerPreset,
  isSoundMixerCleanViewActive,
  loadSoundMixerState,
  normalizeSoundMixerState,
  resolveSoundMixerGeneratorSoundscape,
  SOUND_MIXER_CHANNELS,
  SOUND_MIXER_EVENT,
  SOUND_MIXER_PRESETS,
  type SoundMixerChannelId,
  type SoundMixerEngineChip,
  type SoundMixerEngineChipId,
  type SoundMixerGeneratorSoundscape,
  type SoundMixerHabitatStatus,
  type SoundMixerPoseLike,
  type SoundMixerPresetId,
  type SoundMixerState,
  type StorageLike,
  saveSoundMixerState,
  shouldCloseSoundMixerOnEscape,
  shouldToggleSoundMixer,
} from './model.ts';

const STYLE_ID = 'aw-sound-mixer-style';
const styleRefCounts = new WeakMap<Document, number>();

export const SOUND_MIXER_CSS = `
.aw-sm-root {
  position: fixed;
  bottom: 14px;
  right: 372px;
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: flex;
  flex-direction: column-reverse;
  align-items: flex-end;
  gap: 6px;
  pointer-events: none;
  font: 500 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6ff;
}
body:where(:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-sm-root {
  bottom: 64px;
}
body:where(:has(.aw-toast.aw-show)) .aw-sm-root {
  bottom: 68px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]):not(:empty)):has(.aw-toast.aw-show)) .aw-sm-root {
  bottom: 112px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-sm-root {
  bottom: 116px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-sm-root {
  bottom: 152px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-sm-root {
  bottom: 162px;
}
body:where(:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-sm-root {
  bottom: 198px;
}
.aw-sm-pill {
  pointer-events: auto;
  appearance: none;
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 999px;
  background: rgba(10, 16, 26, 0.88);
  color: #f0f6ff;
  font: inherit;
  padding: 6px 12px;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(8px);
}
.aw-sm-pill:hover,
.aw-sm-pill:focus-visible {
  background: rgba(18, 28, 44, 0.94);
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-sm-panel {
  box-sizing: border-box;
  pointer-events: auto;
  width: 308px;
  max-width: calc(100dvw - 28px);
  max-height: calc(100dvh - 180px);
  overflow-y: auto;
  border: 1px solid rgba(176, 222, 255, 0.34);
  border-radius: 12px;
  background: rgba(10, 16, 26, 0.93);
  color: #f0f6ff;
  padding: 12px;
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.aw-sm-root[hidden],
.aw-sm-panel[hidden] {
  display: none;
}
.aw-sm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-sm-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: #f4f9ff;
}
.aw-sm-btn {
  appearance: none;
  border: 1px solid rgba(190, 224, 255, 0.38);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.09);
  color: #f0f6ff;
  font: inherit;
  font-size: 11px;
  padding: 4px 9px;
  cursor: pointer;
}
.aw-sm-btn:hover,
.aw-sm-btn:focus-visible {
  background: rgba(255, 255, 255, 0.2);
  outline: 2px solid #93d5ff;
  outline-offset: 1px;
}
.aw-sm-btn[aria-pressed="true"],
.aw-sm-btn[aria-checked="true"] {
  background: rgba(56, 152, 236, 0.34);
  border-color: #93d5ff;
  color: #ffffff;
}
.aw-sm-badge {
  border: 1px solid rgba(176, 222, 255, 0.28);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-sm-badge-title {
  font-size: 11px;
  font-weight: 600;
  color: #b7e2ff;
}
.aw-sm-badge[data-kind="oneill-hall"] .aw-sm-badge-title {
  color: #86efac;
}
.aw-sm-badge[data-kind="vacuum"] .aw-sm-badge-title,
.aw-sm-badge[data-kind="wrecked"] .aw-sm-badge-title {
  color: #fcd34d;
}
.aw-sm-badge-detail {
  font-size: 11px;
  color: #c8def5;
}
.aw-sm-habitat-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 3px;
}
.aw-sm-atmo-pill,
.aw-sm-strip-pill {
  display: inline-flex;
  align-items: center;
  border: 1px solid rgba(176, 222, 255, 0.34);
  border-radius: 999px;
  background: rgba(12, 34, 56, 0.92);
  color: #e2f2ff;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
}
.aw-sm-atmo-pill[data-atmosphere="vacuum"],
.aw-sm-atmo-pill[data-atmosphere="wrecked"] {
  border-color: rgba(252, 211, 77, 0.68);
  background: rgba(92, 52, 6, 0.92);
  color: #fef3c7;
}
.aw-sm-soundscape {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid rgba(176, 222, 255, 0.24);
  background: rgba(15, 23, 42, 0.84);
}
.aw-sm-soundscape-head {
  font-size: 11px;
  font-weight: 600;
  color: #e2f2ff;
}
.aw-sm-layers {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.aw-sm-layer-chip {
  display: inline-flex;
  align-items: center;
  border: 1px solid rgba(147, 197, 253, 0.42);
  border-radius: 999px;
  background: rgba(15, 36, 62, 0.94);
  color: #e2f2ff;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
}
.aw-sm-layer-chip[data-muted="true"] {
  border-color: rgba(252, 211, 77, 0.65);
  background: rgba(92, 52, 6, 0.92);
  color: #fef3c7;
}
.aw-sm-strip-pill[data-strip="land-strip"] {
  border-color: rgba(134, 239, 172, 0.58);
  background: rgba(10, 56, 32, 0.92);
  color: #dcfce7;
}
.aw-sm-strip-pill[data-strip="window-strip"] {
  border-color: rgba(147, 197, 253, 0.65);
  background: rgba(15, 42, 84, 0.94);
  color: #dbeafe;
}
.aw-sm-strip-pill[hidden] {
  display: none;
}
.aw-sm-section-label {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #b7d7f4;
}
.aw-sm-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.aw-sm-preset-btn {
  appearance: none;
  border: 1px solid rgba(190, 224, 255, 0.34);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: #f0f6ff;
  font: inherit;
  font-size: 11px;
  padding: 3px 9px;
  cursor: pointer;
}
.aw-sm-preset-btn:hover,
.aw-sm-preset-btn:focus-visible {
  background: rgba(255, 255, 255, 0.18);
  outline: 2px solid #93d5ff;
  outline-offset: 1px;
}
.aw-sm-preset-btn[aria-pressed="true"] {
  background: rgba(37, 99, 235, 0.45);
  border-color: #93d5ff;
  color: #ffffff;
}
.aw-sm-telemetry {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.aw-sm-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid rgba(176, 222, 255, 0.24);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  color: #d6e4f2;
  font-size: 10px;
  padding: 2px 6px;
}
.aw-sm-chip[hidden] {
  display: none;
}
.aw-sm-chip[data-active="true"] {
  border-color: rgba(134, 239, 172, 0.55);
  background: rgba(22, 163, 74, 0.24);
  color: #dcfce7;
}
.aw-sm-chip[data-chip="mute"][data-active="true"] {
  border-color: rgba(252, 211, 77, 0.62);
  background: rgba(217, 119, 6, 0.28);
  color: #fef3c7;
}
.aw-sm-live {
  min-height: 14px;
  font-size: 11px;
  color: #bae6fd;
}
.aw-sm-sliders {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-sm-row {
  display: grid;
  grid-template-columns: 1fr auto;
  grid-template-rows: auto auto;
  gap: 2px 8px;
  align-items: center;
}
.aw-sm-row-label {
  font-size: 11px;
  color: #d9ebff;
}
.aw-sm-row-val {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: #f4f9ff;
}
.aw-sm-range {
  grid-column: 1 / -1;
  width: 100%;
  accent-color: #7cc6ff;
  cursor: pointer;
}
.aw-sm-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
html.aw-clean .aw-sm-root,
body.aw-clean .aw-sm-root,
html:has(.aw-ui.aw-clean) .aw-sm-root,
body:has(.aw-ui.aw-clean) .aw-sm-root,
.aw-clean .aw-sm-root {
  display: none;
}
@media (max-width: 720px) {
  .aw-sm-root {
    right: 12px;
    max-width: calc(100dvw - 24px);
  }
  .aw-sm-panel {
    width: min(308px, calc(100dvw - 24px));
  }
  .aw-sm-pill,
  .aw-sm-btn,
  .aw-sm-preset-btn {
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-sm-pill,
  .aw-sm-btn,
  .aw-sm-preset-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sm-root {
    forced-color-adjust: auto;
  }
  .aw-sm-panel,
  .aw-sm-badge,
  .aw-sm-chip,
  .aw-sm-chip[data-active="true"],
  .aw-sm-chip[data-chip="mute"][data-active="true"],
  .aw-sm-atmo-pill,
  .aw-sm-atmo-pill[data-atmosphere="vacuum"],
  .aw-sm-atmo-pill[data-atmosphere="wrecked"],
  .aw-sm-strip-pill,
  .aw-sm-strip-pill[data-strip="land-strip"],
  .aw-sm-strip-pill[data-strip="window-strip"],
  .aw-sm-soundscape,
  .aw-sm-layer-chip,
  .aw-sm-layer-chip[data-muted="true"] {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-sm-title,
  .aw-sm-badge-title,
  .aw-sm-badge[data-kind="oneill-hall"] .aw-sm-badge-title,
  .aw-sm-badge[data-kind="vacuum"] .aw-sm-badge-title,
  .aw-sm-badge[data-kind="wrecked"] .aw-sm-badge-title,
  .aw-sm-badge-detail,
  .aw-sm-soundscape-head,
  .aw-sm-section-label,
  .aw-sm-live,
  .aw-sm-row-label,
  .aw-sm-row-val {
    color: CanvasText;
  }
  .aw-sm-pill,
  .aw-sm-pill:hover:not(:disabled),
  .aw-sm-pill:focus-visible,
  .aw-sm-btn,
  .aw-sm-btn:hover:not(:disabled),
  .aw-sm-btn:focus-visible,
  .aw-sm-preset-btn,
  .aw-sm-preset-btn:hover:not(:disabled),
  .aw-sm-preset-btn:focus-visible {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-sm-pill:disabled,
  .aw-sm-btn:disabled,
  .aw-sm-preset-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-sm-btn[aria-pressed="true"],
  .aw-sm-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-sm-btn[aria-checked="true"],
  .aw-sm-btn[aria-checked="true"]:hover:not(:disabled),
  .aw-sm-preset-btn[aria-pressed="true"],
  .aw-sm-preset-btn[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-sm-pill:focus-visible,
  .aw-sm-btn:focus-visible,
  .aw-sm-preset-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

export interface AttachSoundMixerOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: StorageLike | null;
  readonly resolveDirector?: () => AudioDirectorBridgeLike | null;
  readonly mountHud?: boolean;
  readonly mountTrigger?: boolean;
  /** Optional clipboard writer override for deterministic tests. */
  readonly copyText?: (text: string) => Promise<void> | void;
}

export interface SoundMixerController {
  readonly expanded: boolean;
  getState(): SoundMixerState;
  getEnvironment(): AcousticEnvironmentBadge;
  getHabitatStatus(): SoundMixerHabitatStatus;
  getGeneratorSoundscape(): SoundMixerGeneratorSoundscape;
  getTelemetry(): readonly SoundMixerEngineChip[];
  getMixSnapshotText(): string;
  copyMixSnapshot(): Promise<boolean>;
  setChannel(id: SoundMixerChannelId, value: number): SoundMixerState;
  applyPreset(id: SoundMixerPresetId): SoundMixerState;
  setMono(mono: boolean): SoundMixerState;
  setMuted(muted: boolean): SoundMixerState;
  resetDefaults(): SoundMixerState;
  setExpanded(next: boolean): void;
  toggleExpanded(): boolean;
  stop(): void;
}

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

function acquireStyle(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && doc.head && typeof doc.createElement === 'function') {
    try {
      if (!doc.getElementById(STYLE_ID)) {
        const style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = SOUND_MIXER_CSS;
        doc.head.appendChild(style);
      }
    } catch {
      // Tolerate stub documents.
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefCounts.get(doc) ?? 0;
    if (cur <= 1) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById(STYLE_ID)?.remove();
      } catch {
        // Ignore cleanup errors.
      }
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

function dispatchDocEvent(doc: Document | null | undefined, name: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
    } else {
      doc.dispatchEvent({ type: name, detail } as unknown as Event);
    }
  } catch {
    // Isolate listener errors.
  }
}

function defaultStorage(win: Window | null): StorageLike | null {
  try {
    return win?.localStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  } catch {
    return null;
  }
}

/**
 * Attaches the `?flags=sound-mixer` interactive soundscape & acoustic mixer controller.
 */
export function attachSoundMixer(
  app: App,
  opts: AttachSoundMixerOptions | null = {},
): SoundMixerController {
  const safeOpts: AttachSoundMixerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc =
    Object.hasOwn(safeOpts, 'doc') && safeOpts.doc !== undefined
      ? safeOpts.doc
      : typeof document !== 'undefined'
        ? document
        : null;
  const win =
    Object.hasOwn(safeOpts, 'win') && safeOpts.win !== undefined
      ? safeOpts.win
      : typeof window !== 'undefined'
        ? window
        : null;
  const storage =
    Object.hasOwn(safeOpts, 'storage') && safeOpts.storage !== undefined
      ? safeOpts.storage
      : defaultStorage(win);
  const resolveDirector =
    Object.hasOwn(safeOpts, 'resolveDirector') && typeof safeOpts.resolveDirector === 'function'
      ? safeOpts.resolveDirector
      : () => {
          if (!win) return null;
          const hook = (win as unknown as Record<string, unknown>)[AUDIO_DIRECTOR_GLOBAL_KEY];
          return hook && typeof hook === 'object' ? (hook as AudioDirectorBridgeLike) : null;
        };
  const copyTextOpt =
    Object.hasOwn(safeOpts, 'copyText') && typeof safeOpts.copyText === 'function'
      ? safeOpts.copyText
      : undefined;
  const shouldMount =
    (Object.hasOwn(safeOpts, 'mountHud') ? safeOpts.mountHud !== false : true) && doc != null;
  const mountTrigger = Object.hasOwn(safeOpts, 'mountTrigger')
    ? safeOpts.mountTrigger !== false
    : true;

  let stopped = false;
  let expanded = false;
  let syncingDirector = false;
  let emittingA11y = false;
  let a11y = readStoredAudioA11yPreferences(storage);
  let emittingMute = false;
  let lastPose: SoundMixerPoseLike | null = (() => {
    try {
      return app.readLiveView?.()?.pos ?? app.readCurrentView?.()?.pos ?? null;
    } catch {
      return null;
    }
  })();
  let state: SoundMixerState = (() => {
    const loaded = loadSoundMixerState(storage);
    const canonicalMuted = readStoredAudioMuted(storage);
    return canonicalMuted && !loaded.muted
      ? normalizeSoundMixerState({ ...loaded, muted: true })
      : loaded;
  })();
  let habitatStatus: SoundMixerHabitatStatus = classifySoundMixerHabitatStatus(app.spec, lastPose);
  let env: AcousticEnvironmentBadge = classifyAcousticEnvironment(app.spec, lastPose);
  let generatorSoundscape: SoundMixerGeneratorSoundscape = resolveSoundMixerGeneratorSoundscape(
    app.spec,
    habitatStatus,
  );
  let lastDirectorStatus: Record<string, unknown> | null = (() => {
    try {
      const s = resolveDirector()?.getStatus?.();
      return s && typeof s === 'object' ? s : null;
    } catch {
      return null;
    }
  })();
  let liveAnnouncement = '';
  let releaseStyle: (() => void) | null = null;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  let rootEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let panelEl: HTMLDivElement | null = null;
  let badgeEl: HTMLDivElement | null = null;
  let badgeTitleEl: HTMLSpanElement | null = null;
  let badgeDetailEl: HTMLSpanElement | null = null;
  let habitatStripEl: HTMLDivElement | null = null;
  let atmoPillEl: HTMLSpanElement | null = null;
  let stripPillEl: HTMLSpanElement | null = null;
  let soundscapeHeadEl: HTMLSpanElement | null = null;
  let soundscapeLayersEl: HTMLDivElement | null = null;
  let copySnapshotBtn: HTMLButtonElement | null = null;
  let liveStatusEl: HTMLDivElement | null = null;
  let muteBtn: HTMLButtonElement | null = null;
  let monoBtn: HTMLButtonElement | null = null;
  const presetBtns = new Map<SoundMixerPresetId, HTMLButtonElement>();
  const chipEls = new Map<SoundMixerEngineChipId, HTMLSpanElement>();
  const sliderInputs = new Map<SoundMixerChannelId, HTMLInputElement>();
  const sliderVals = new Map<SoundMixerChannelId, HTMLSpanElement>();

  const readTelemetry = (): readonly SoundMixerEngineChip[] => {
    let status = lastDirectorStatus;
    if (!status) {
      try {
        const s = resolveDirector()?.getStatus?.();
        if (s && typeof s === 'object') status = s;
      } catch {
        // Ignore bridge getter errors.
      }
    }
    return extractDirectorTelemetry(status, state.muted);
  };

  const render = (): void => {
    if (stopped || !pillBtn) return;
    pillBtn.setAttribute('aria-expanded', String(expanded));
    const pct = Math.round(state.master * 100);
    const mixerKey = localizeShortcutLabel('Alt+Shift+4', win?.navigator);
    pillBtn.textContent = state.muted
      ? `Mixer · Muted · ${env.shortLabel} (${mixerKey})`
      : `Mixer · ${pct}% · ${env.shortLabel} (${mixerKey})`;

    if (badgeEl && badgeTitleEl && badgeDetailEl) {
      badgeEl.dataset.kind = env.kind;
      badgeTitleEl.textContent = env.label;
      badgeDetailEl.textContent = env.detail;
    }
    if (habitatStripEl && atmoPillEl && stripPillEl) {
      habitatStripEl.dataset.atmosphere = habitatStatus.atmosphereMode;
      habitatStripEl.dataset.strip = habitatStatus.stripKind;
      atmoPillEl.dataset.atmosphere = habitatStatus.atmosphereMode;
      atmoPillEl.textContent = habitatStatus.atmosphereLabel;
      const showStrip = habitatStatus.stripKind !== 'open-ring';
      stripPillEl.hidden = !showStrip;
      stripPillEl.dataset.strip = habitatStatus.stripKind;
      stripPillEl.textContent = showStrip ? habitatStatus.stripLabel : '';
    }
    if (soundscapeHeadEl && soundscapeLayersEl && doc && typeof doc.createElement === 'function') {
      soundscapeHeadEl.textContent = generatorSoundscape.mutedReason
        ? `${generatorSoundscape.profileLabel} · ${generatorSoundscape.mutedReason}`
        : `Generator Soundscape: ${generatorSoundscape.profileLabel}`;
      soundscapeLayersEl.textContent = '';
      if (generatorSoundscape.layers.length === 0) {
        const chip = doc.createElement('span');
        chip.className = 'aw-sm-layer-chip';
        chip.dataset.muted = 'true';
        chip.textContent = generatorSoundscape.mutedReason ?? 'Silent';
        soundscapeLayersEl.appendChild(chip);
      } else {
        for (const layer of generatorSoundscape.layers) {
          const chip = doc.createElement('span');
          chip.className = 'aw-sm-layer-chip';
          chip.dataset.layer = layer;
          chip.textContent = layer;
          soundscapeLayersEl.appendChild(chip);
        }
      }
    }
    for (const chip of readTelemetry()) {
      const el = chipEls.get(chip.id);
      if (!el) continue;
      el.dataset.active = String(chip.active);
      const isOptionalChip =
        chip.id === 'builders-gate' ||
        chip.id === 'transit' ||
        chip.id === 'soaring' ||
        chip.id === 'excavation' ||
        chip.id === 'cave-drip' ||
        chip.id === 'aurora-choir' ||
        chip.id === 'tidal-estuary' ||
        chip.id === 'redwood-canopy' ||
        chip.id === 'obsidian-steppe' ||
        chip.id === 'coral-lagoon' ||
        chip.id === 'salar-saltflats';
      el.hidden = isOptionalChip && !chip.active;
      el.textContent = chip.id === 'mute' ? chip.label : `${chip.label}: ${chip.detail}`;
    }
    for (const preset of SOUND_MIXER_PRESETS) {
      const btn = presetBtns.get(preset.id);
      if (btn) btn.setAttribute('aria-pressed', String(state.preset === preset.id));
    }
    for (const ch of SOUND_MIXER_CHANNELS) {
      const val = state[ch.id];
      const valPct = Math.round(val * 100);
      const input = sliderInputs.get(ch.id);
      if (input) input.value = String(valPct);
      const out = sliderVals.get(ch.id);
      if (out) out.textContent = `${valPct}%`;
    }
    if (muteBtn) {
      muteBtn.setAttribute('aria-pressed', String(state.muted));
      muteBtn.textContent = state.muted ? 'Unmute All' : 'Mute All';
    }
    if (monoBtn) {
      monoBtn.setAttribute('aria-checked', String(state.mono));
      monoBtn.textContent = state.mono ? 'Mono: On' : 'Mono: Off';
    }
    if (liveStatusEl) {
      liveStatusEl.textContent = liveAnnouncement;
    }
  };

  const applyToDirector = (syncMuted: boolean): void => {
    if (syncingDirector) return;
    syncingDirector = true;
    try {
      applyMixerToDirector(state, resolveDirector(), { syncMuted, a11y });
    } finally {
      syncingDirector = false;
    }
  };

  const commitState = (
    next: SoundMixerState,
    syncA11yMono = false,
    broadcastMute = true,
  ): SoundMixerState => {
    if (stopped) return state;
    const prevMuted = state.muted;
    state = normalizeSoundMixerState(next);
    saveSoundMixerState(storage, state);
    applyToDirector(prevMuted !== state.muted);
    if (broadcastMute && prevMuted !== state.muted) {
      emittingMute = true;
      try {
        publishAudioMutePreference(state.muted, { doc, storage });
      } finally {
        emittingMute = false;
      }
    }
    if (syncA11yMono) {
      emittingA11y = true;
      try {
        dispatchDocEvent(doc, A11Y_SETTINGS_CHANGE_EVENT_NAME, { monoAudio: state.mono });
      } finally {
        emittingA11y = false;
      }
    }
    render();
    dispatchDocEvent(doc, SOUND_MIXER_EVENT, {
      expanded,
      state,
      environment: env,
      habitatStatus,
    });
    return state;
  };

  const applyPreset = (id: SoundMixerPresetId): SoundMixerState => {
    if (stopped) return state;
    const def = getSoundMixerPreset(id);
    if (!def) return state;
    liveAnnouncement = `Applied ${def.label} preset`;
    return commitState(applySoundMixerPreset(state, id));
  };

  const getMixSnapshotText = (): string =>
    formatSoundMixerSnapshotText({
      state,
      environment: env,
      habitatStatus,
      soundscape: generatorSoundscape,
      telemetry: readTelemetry(),
    });

  const copyMixSnapshot = async (): Promise<boolean> => {
    if (stopped) return false;
    const text = getMixSnapshotText();
    let copied = false;
    if (typeof copyTextOpt === 'function') {
      try {
        await copyTextOpt(text);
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
      liveAnnouncement = copied
        ? 'Copied mix preset snapshot to clipboard.'
        : 'Unable to copy mix preset snapshot to clipboard.';
      if (liveStatusEl) liveStatusEl.textContent = liveAnnouncement;
      if (copySnapshotBtn) {
        copySnapshotBtn.textContent = copied ? 'Snapshot Copied' : 'Copy Failed';
        if (copyResetTimer !== null) clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          copyResetTimer = null;
          if (!stopped && copySnapshotBtn) {
            copySnapshotBtn.textContent = 'Copy Mix Snapshot';
          }
        }, 1_800);
        (copyResetTimer as unknown as { unref?: () => void }).unref?.();
      }
    }
    return copied;
  };

  const setExpanded = (next: boolean): void => {
    if (stopped) return;
    expanded = Boolean(next);
    if (panelEl) panelEl.hidden = !expanded;
    if (rootEl && !mountTrigger) rootEl.hidden = !expanded;
    if (pillBtn) pillBtn.setAttribute('aria-expanded', String(expanded));
    dispatchDocEvent(doc, SOUND_MIXER_EVENT, {
      expanded,
      state,
      environment: env,
      habitatStatus,
    });
  };

  const toggleExpanded = (): boolean => {
    setExpanded(!expanded);
    return expanded;
  };

  const onRootKeyDown = (ev: Event): void => {
    const keyEv = ev as KeyboardEvent;
    const isPlainCleanViewKey =
      keyEv.code === 'KeyH' && !keyEv.altKey && !keyEv.shiftKey && !keyEv.ctrlKey && !keyEv.metaKey;
    const isEscape = keyEv.code === 'Escape' || keyEv.key === 'Escape';
    if (!isEscape && !isPlainCleanViewKey && !shouldToggleSoundMixer(keyEv, doc)) {
      ev.stopPropagation();
    }
  };

  if (shouldMount && doc && typeof doc.createElement === 'function') {
    releaseStyle = acquireStyle(doc);
    rootEl = doc.createElement('div');
    rootEl.className = 'aw-sm-root';
    rootEl.dataset.panel = 'sound-mixer';
    rootEl.setAttribute('role', 'region');
    rootEl.setAttribute('aria-label', 'Soundscape and acoustic mixer');
    if (!mountTrigger) rootEl.hidden = true;

    if (mountTrigger) {
      pillBtn = doc.createElement('button');
      pillBtn.type = 'button';
      pillBtn.className = 'aw-sm-pill';
      pillBtn.setAttribute('aria-expanded', 'false');
      pillBtn.addEventListener('click', () => toggleExpanded());
    }

    panelEl = doc.createElement('div');
    panelEl.className = 'aw-sm-panel';
    panelEl.hidden = true;

    const head = doc.createElement('div');
    head.className = 'aw-sm-head';
    const title = doc.createElement('h2');
    title.className = 'aw-sm-title';
    title.textContent = 'Soundscape & Acoustic Mixer';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-sm-btn';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => {
      setExpanded(false);
      if (!isCleanViewActive(doc) && !isSoundMixerCleanViewActive(doc)) pillBtn?.focus?.();
    });
    head.appendChild(title);
    head.appendChild(closeBtn);

    badgeEl = doc.createElement('div');
    badgeEl.className = 'aw-sm-badge';
    badgeEl.dataset.kind = env.kind;
    badgeTitleEl = doc.createElement('span');
    badgeTitleEl.className = 'aw-sm-badge-title';
    badgeDetailEl = doc.createElement('span');
    badgeDetailEl.className = 'aw-sm-badge-detail';
    habitatStripEl = doc.createElement('div');
    habitatStripEl.className = 'aw-sm-habitat-strip';
    habitatStripEl.dataset.atmosphere = habitatStatus.atmosphereMode;
    habitatStripEl.dataset.strip = habitatStatus.stripKind;
    habitatStripEl.setAttribute('aria-label', 'Habitat acoustic status');
    atmoPillEl = doc.createElement('span');
    atmoPillEl.className = 'aw-sm-atmo-pill';
    atmoPillEl.dataset.atmosphere = habitatStatus.atmosphereMode;
    stripPillEl = doc.createElement('span');
    stripPillEl.className = 'aw-sm-strip-pill';
    stripPillEl.dataset.strip = habitatStatus.stripKind;
    habitatStripEl.appendChild(atmoPillEl);
    habitatStripEl.appendChild(stripPillEl);
    badgeEl.appendChild(badgeTitleEl);
    badgeEl.appendChild(badgeDetailEl);
    badgeEl.appendChild(habitatStripEl);

    const soundscapeBox = doc.createElement('div');
    soundscapeBox.className = 'aw-sm-soundscape';
    soundscapeBox.dataset.smSoundscape = 'true';
    soundscapeBox.setAttribute('aria-label', 'Active generator procedural audio layers');
    soundscapeHeadEl = doc.createElement('span');
    soundscapeHeadEl.className = 'aw-sm-soundscape-head';
    soundscapeLayersEl = doc.createElement('div');
    soundscapeLayersEl.className = 'aw-sm-layers';
    soundscapeLayersEl.dataset.smLayers = 'true';
    soundscapeBox.appendChild(soundscapeHeadEl);
    soundscapeBox.appendChild(soundscapeLayersEl);

    const telemetryRow = doc.createElement('div');
    telemetryRow.className = 'aw-sm-telemetry';
    telemetryRow.setAttribute('aria-label', 'Active audio engines');
    for (const chip of readTelemetry()) {
      const el = doc.createElement('span');
      el.className = 'aw-sm-chip';
      el.dataset.chip = chip.id;
      el.dataset.active = String(chip.active);
      chipEls.set(chip.id, el);
      telemetryRow.appendChild(el);
    }

    const presetsLabel = doc.createElement('span');
    presetsLabel.className = 'aw-sm-section-label';
    presetsLabel.textContent = 'Acoustic Presets';
    const presetsGroup = doc.createElement('div');
    presetsGroup.className = 'aw-sm-presets';
    presetsGroup.setAttribute('role', 'group');
    presetsGroup.setAttribute('aria-label', 'Acoustic presets');
    for (const preset of SOUND_MIXER_PRESETS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-sm-preset-btn';
      btn.dataset.preset = preset.id;
      btn.title = preset.description;
      btn.textContent = preset.shortLabel;
      btn.setAttribute('aria-label', `${preset.label}: ${preset.description}`);
      btn.setAttribute('aria-pressed', String(state.preset === preset.id));
      btn.addEventListener('click', () => {
        applyPreset(preset.id);
      });
      presetBtns.set(preset.id, btn);
      presetsGroup.appendChild(btn);
    }

    liveStatusEl = doc.createElement('div');
    liveStatusEl.className = 'aw-sm-live';
    liveStatusEl.setAttribute('role', 'status');
    liveStatusEl.setAttribute('aria-live', 'polite');

    const sliders = doc.createElement('div');
    sliders.className = 'aw-sm-sliders';
    for (const ch of SOUND_MIXER_CHANNELS) {
      const row = doc.createElement('div');
      row.className = 'aw-sm-row';
      const inputId = `aw-sm-range-${ch.id}`;
      const label = doc.createElement('label');
      label.className = 'aw-sm-row-label';
      label.htmlFor = inputId;
      label.textContent = ch.label;
      const valSpan = doc.createElement('span');
      valSpan.className = 'aw-sm-row-val';
      const input = doc.createElement('input');
      input.id = inputId;
      input.type = 'range';
      input.className = 'aw-sm-range';
      input.min = '0';
      input.max = '100';
      input.step = '1';
      input.setAttribute('aria-label', `${ch.label} volume`);
      input.addEventListener('input', () => {
        const nextVal = Number(input.value) / 100;
        commitState({ ...state, [ch.id]: nextVal });
      });
      sliderInputs.set(ch.id, input);
      sliderVals.set(ch.id, valSpan);
      row.appendChild(label);
      row.appendChild(valSpan);
      row.appendChild(input);
      sliders.appendChild(row);
    }

    const actions = doc.createElement('div');
    actions.className = 'aw-sm-actions';
    muteBtn = doc.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'aw-sm-btn';
    muteBtn.addEventListener('click', () => {
      commitState({ ...state, muted: !state.muted });
    });
    monoBtn = doc.createElement('button');
    monoBtn.type = 'button';
    monoBtn.className = 'aw-sm-btn';
    monoBtn.setAttribute('role', 'switch');
    monoBtn.addEventListener('click', () => {
      commitState({ ...state, mono: !state.mono }, true);
    });
    const resetBtn = doc.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'aw-sm-btn';
    resetBtn.textContent = 'Reset';
    resetBtn.addEventListener('click', () => {
      liveAnnouncement = 'Reset to Explorer Balanced preset';
      commitState({ ...DEFAULT_SOUND_MIXER_STATE }, true);
    });
    copySnapshotBtn = doc.createElement('button');
    copySnapshotBtn.type = 'button';
    copySnapshotBtn.className = 'aw-sm-btn';
    copySnapshotBtn.setAttribute('data-sm-action', 'copy-snapshot');
    copySnapshotBtn.textContent = 'Copy Mix Snapshot';
    copySnapshotBtn.addEventListener('click', () => {
      void copyMixSnapshot();
    });
    actions.appendChild(muteBtn);
    actions.appendChild(monoBtn);
    actions.appendChild(resetBtn);
    actions.appendChild(copySnapshotBtn);

    panelEl.appendChild(head);
    panelEl.appendChild(badgeEl);
    panelEl.appendChild(soundscapeBox);
    panelEl.appendChild(telemetryRow);
    panelEl.appendChild(presetsLabel);
    panelEl.appendChild(presetsGroup);
    panelEl.appendChild(sliders);
    panelEl.appendChild(actions);
    panelEl.appendChild(liveStatusEl);

    if (pillBtn) rootEl.appendChild(pillBtn);
    rootEl.appendChild(panelEl);
    rootEl.addEventListener('keydown', onRootKeyDown);
    (doc.body ?? doc.documentElement)?.appendChild(rootEl);
  }

  const onOpenSoundMixer = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    toggleExpanded();
  };
  doc?.addEventListener?.('arcward:open-sound-mixer', onOpenSoundMixer);

  const onWindowKeyDown = (ev: Event): void => {
    if (stopped) return;
    const keyEv = ev as KeyboardEvent;
    if (expanded && shouldCloseSoundMixerOnEscape(keyEv, doc, rootEl)) {
      keyEv.preventDefault?.();
      keyEv.stopPropagation?.();
      setExpanded(false);
      if (!isCleanViewActive(doc) && !isSoundMixerCleanViewActive(doc)) pillBtn?.focus?.();
      return;
    }
    if (!shouldToggleSoundMixer(keyEv, doc)) return;
    keyEv.preventDefault?.();
    toggleExpanded();
  };
  win?.addEventListener?.('keydown', onWindowKeyDown, true);

  const seenA11yEvents = new WeakSet<Event>();
  const onA11ySettings = (ev: Event): void => {
    if (stopped || emittingA11y || seenA11yEvents.has(ev)) return;
    seenA11yEvents.add(ev);
    const rawDetail = (ev as CustomEvent<unknown> | undefined)?.detail;
    if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) return;
    const detail = rawDetail as Record<string, unknown>;
    const rawPrefs = Object.hasOwn(detail, 'preferences') ? detail.preferences : undefined;
    const prefsObj =
      rawPrefs && typeof rawPrefs === 'object' && !Array.isArray(rawPrefs)
        ? (rawPrefs as Record<string, unknown>)
        : null;
    const nestedMono = prefsObj && Object.hasOwn(prefsObj, 'monoAudio') ? prefsObj.monoAudio : null;
    const directMono = Object.hasOwn(detail, 'monoAudio') ? detail.monoAudio : null;
    const nextMono =
      typeof nestedMono === 'boolean'
        ? nestedMono
        : typeof directMono === 'boolean'
          ? directMono
          : null;
    const prev = a11y;
    a11y = normalizeAudioA11yPreferences(prefsObj ?? detail, prev);
    if (nextMono !== null && nextMono !== state.mono) {
      commitState({ ...state, mono: nextMono }, false);
    } else if (prev.ambienceGain !== a11y.ambienceGain || prev.effectsGain !== a11y.effectsGain) {
      applyToDirector(false);
    }
  };
  doc?.addEventListener?.(A11Y_SETTINGS_EVENT_NAME, onA11ySettings, { passive: true });
  doc?.addEventListener?.(A11Y_SETTINGS_CHANGE_EVENT_NAME, onA11ySettings, { passive: true });
  if (win && win !== (doc as unknown)) {
    win.addEventListener?.(A11Y_SETTINGS_EVENT_NAME, onA11ySettings, { passive: true });
    win.addEventListener?.(A11Y_SETTINGS_CHANGE_EVENT_NAME, onA11ySettings, { passive: true });
  }

  const onGlobalMuteChange = (ev: Event): void => {
    if (stopped || emittingMute) return;
    const detail = (ev as CustomEvent<{ muted?: unknown }> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (!Object.hasOwn(detail, 'muted') || typeof detail.muted !== 'boolean') return;
    if (detail.muted === state.muted) return;
    state = normalizeSoundMixerState({ ...state, muted: detail.muted });
    saveSoundMixerState(storage, state);
    render();
  };
  doc?.addEventListener?.(AUDIO_MUTE_CHANGE_EVENT, onGlobalMuteChange, { passive: true });

  const seenStatusEvents = new WeakSet<Event>();
  const onDirectorStatus = (ev: Event): void => {
    if (stopped || seenStatusEvents.has(ev)) return;
    seenStatusEvents.add(ev);
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      lastDirectorStatus = detail;
    }
    if (syncingDirector) return;
    if (
      detail &&
      typeof detail === 'object' &&
      !Array.isArray(detail) &&
      Object.hasOwn(detail, 'muted') &&
      typeof detail.muted === 'boolean' &&
      detail.muted !== state.muted
    ) {
      state = normalizeSoundMixerState({ ...state, muted: detail.muted });
      saveSoundMixerState(storage, state);
    }
    applyToDirector(false);
    render();
  };
  doc?.addEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT_NAME, onDirectorStatus, { passive: true });
  if (win && win !== (doc as unknown)) {
    win.addEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT_NAME, onDirectorStatus, { passive: true });
  }

  const refreshHabitatStatus = (emitOnChange: boolean): void => {
    const nextStatus = classifySoundMixerHabitatStatus(app.spec, lastPose);
    const nextEnv = classifyAcousticEnvironment(app.spec, lastPose);
    const nextSoundscape = resolveSoundMixerGeneratorSoundscape(app.spec, nextStatus);
    const changed =
      nextStatus.atmosphereMode !== habitatStatus.atmosphereMode ||
      nextStatus.stripKind !== habitatStatus.stripKind ||
      nextStatus.stripLabel !== habitatStatus.stripLabel ||
      nextEnv.kind !== env.kind ||
      nextEnv.detail !== env.detail ||
      nextSoundscape.generatorId !== generatorSoundscape.generatorId ||
      nextSoundscape.mutedReason !== generatorSoundscape.mutedReason;
    habitatStatus = nextStatus;
    env = nextEnv;
    generatorSoundscape = nextSoundscape;
    if (changed) {
      render();
      if (emitOnChange) {
        dispatchDocEvent(doc, SOUND_MIXER_EVENT, {
          expanded,
          state,
          environment: env,
          habitatStatus,
          soundscape: generatorSoundscape,
        });
      }
    }
  };

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !m?.pos) return;
    lastPose = m.pos;
    refreshHabitatStatus(true);
  });

  const offRing = app.onRingChange?.(() => {
    if (stopped) return;
    try {
      lastPose = app.readLiveView?.()?.pos ?? app.readCurrentView?.()?.pos ?? null;
    } catch {
      lastPose = null;
    }
    habitatStatus = classifySoundMixerHabitatStatus(app.spec, lastPose);
    env = classifyAcousticEnvironment(app.spec, lastPose);
    generatorSoundscape = resolveSoundMixerGeneratorSoundscape(app.spec, habitatStatus);
    render();
    dispatchDocEvent(doc, SOUND_MIXER_EVENT, {
      expanded,
      state,
      environment: env,
      habitatStatus,
      soundscape: generatorSoundscape,
    });
  });

  // Initial sync & render.
  applyToDirector(true);
  render();
  dispatchDocEvent(doc, SOUND_MIXER_EVENT, {
    expanded,
    state,
    environment: env,
    habitatStatus,
  });

  return {
    get expanded(): boolean {
      return expanded && !stopped;
    },
    getState: () => state,
    getEnvironment: () => env,
    getHabitatStatus: () => habitatStatus,
    getGeneratorSoundscape: () => generatorSoundscape,
    getTelemetry: () => readTelemetry(),
    getMixSnapshotText,
    copyMixSnapshot,
    setChannel(id: SoundMixerChannelId, value: number) {
      return commitState({ ...state, [id]: value });
    },
    applyPreset,
    setMono(mono: boolean) {
      return commitState({ ...state, mono: Boolean(mono) }, true);
    },
    setMuted(muted: boolean) {
      return commitState({ ...state, muted: Boolean(muted) });
    },
    resetDefaults() {
      return commitState({ ...DEFAULT_SOUND_MIXER_STATE }, true);
    },
    setExpanded,
    toggleExpanded,
    stop(): void {
      if (stopped) return;
      stopped = true;
      expanded = false;
      if (copyResetTimer !== null) {
        clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      safeCall(offView);
      safeCall(offRing);
      safeCall(() => doc?.removeEventListener?.('arcward:open-sound-mixer', onOpenSoundMixer));
      safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
      safeCall(() => doc?.removeEventListener?.(A11Y_SETTINGS_EVENT_NAME, onA11ySettings));
      safeCall(() => doc?.removeEventListener?.(A11Y_SETTINGS_CHANGE_EVENT_NAME, onA11ySettings));
      safeCall(() => win?.removeEventListener?.(A11Y_SETTINGS_EVENT_NAME, onA11ySettings));
      safeCall(() => win?.removeEventListener?.(A11Y_SETTINGS_CHANGE_EVENT_NAME, onA11ySettings));
      safeCall(() => doc?.removeEventListener?.(AUDIO_MUTE_CHANGE_EVENT, onGlobalMuteChange));
      safeCall(() =>
        doc?.removeEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT_NAME, onDirectorStatus),
      );
      safeCall(() =>
        win?.removeEventListener?.(AUDIO_DIRECTOR_STATUS_EVENT_NAME, onDirectorStatus),
      );
      safeCall(() => rootEl?.removeEventListener?.('keydown', onRootKeyDown));
      safeCall(() => rootEl?.remove?.());
      rootEl = null;
      pillBtn = null;
      panelEl = null;
      badgeEl = null;
      badgeTitleEl = null;
      badgeDetailEl = null;
      habitatStripEl = null;
      atmoPillEl = null;
      stripPillEl = null;
      soundscapeHeadEl = null;
      soundscapeLayersEl = null;
      copySnapshotBtn = null;
      liveStatusEl = null;
      presetBtns.clear();
      chipEls.clear();
      sliderInputs.clear();
      sliderVals.clear();
      safeCall(releaseStyle);
      releaseStyle = null;
    },
  };
}
