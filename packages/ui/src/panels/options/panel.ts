// Bare-`/` `⚙` Options & Settings Modal (`packages/ui/src/panels/options/panel.ts`,
// Paul's #5323 Item #4). Mounted automatically by `discoverPanels()` inside `.aw-top-right`
// (`order: 2`, right below `? Help` with `0 px` overlap at `1440×900` and folded cleanly into
// `.aw-sheet` on phones). Pure DOM (`h()` only — zero `innerHTML`), zero `!important`,
// full 4-selector Clean View, all 6 `#3053`/`#3088` progressive `max-height` tiers,
// `OPTIONS_NO_ACTIVE_DOC` Escape isolation, and complete `@media (forced-colors: active)`.
import {
  isQualityPreset,
  QUALITY_PRESET_BASE,
  QUALITY_PRESETS,
  type Quality,
  type QualityPreset,
  resolveQualityPreset,
} from '@arcward/core';
import { handleDialogTabTrap } from '../../dialog-motion.ts';
import { h, setAttr, setText, uid } from '../../dom.ts';
import { formatShortcut } from '../../key-labels.ts';
import { wireRadioGroup } from '../../radiogroup.ts';
import type { Panel } from '../../types.ts';
import type { A11yOneHandedPreset } from '../a11y-settings/types.ts';
import {
  AUDIO_CAPTIONS_CHANGE_EVENT,
  AUDIO_CAPTIONS_STORAGE_KEY,
  AUDIO_MUTE_CHANGE_EVENT,
} from '../audio-captions/captions.ts';
import {
  applyOptionsToRuntime,
  buildOptionsFlagPath,
  clampLookSensitivity,
  DEFAULT_OPTIONS_SETTINGS,
  loadOptionsSettings,
  OPTIONS_NO_ACTIVE_DOC,
  OPTIONS_OPEN_EVENT,
  OPTIONS_OPEN_TOOL_EVENT,
  OPTIONS_PANEL_ID,
  OPTIONS_PERF_HUD_EVENT,
  OPTIONS_QUICK_LAUNCHERS,
  OPTIONS_STORAGE_KEY,
  OPTIONS_STYLE_ID,
  OPTIONS_UI_SCALE_CHOICES,
  type OptionsOpenToolDetail,
  type OptionsPerfHudEventDetail,
  type OptionsQuickLauncher,
  type OptionsSettings,
  saveOptionsSettings,
  shouldCloseOptionsOnEscape,
  shouldHandleOptionsHotkey,
} from './types.ts';

export const OPTIONS_CSS = `
.aw-panel.aw-p-options {
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 999px;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-options[hidden],
html.aw-clean .aw-panel.aw-p-options,
body.aw-clean .aw-panel.aw-p-options,
.aw-clean .aw-panel.aw-p-options,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-options,
html.aw-clean dialog.aw-opt-dialog,
body.aw-clean dialog.aw-opt-dialog,
.aw-clean dialog.aw-opt-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-opt-dialog {
  display: none;
}
.aw-ui button.aw-opt-trigger,
button.aw-opt-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4em;
  min-width: 32px;
  min-height: 32px;
  padding: 0.34em 0.78em;
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  border-radius: 999px;
  background: #141b2a;
  color: #f4f7fc;
  font: 600 0.88em/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-opt-trigger:hover:not(:disabled),
button.aw-opt-trigger:hover:not(:disabled) {
  background: #1e2940;
  border-color: var(--aw-accent, #ffc872);
}
.aw-ui button.aw-opt-trigger:focus-visible,
button.aw-opt-trigger:focus-visible,
.aw-ui button.aw-opt-btn:focus-visible,
button.aw-opt-btn:focus-visible,
.aw-ui button.aw-opt-chip:focus-visible,
button.aw-opt-chip:focus-visible,
.aw-ui button.aw-opt-launcher:focus-visible,
button.aw-opt-launcher:focus-visible,
.aw-opt-range:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
.aw-opt-glyph {
  font-size: 1em;
  line-height: 1;
}
dialog.aw-opt-dialog {
  pointer-events: auto;
  box-sizing: border-box;
  width: min(44em, calc(100dvw - 24px));
  max-height: calc(100dvh - 36px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 1.05em 1.2em;
  border-radius: var(--aw-radius, 12px);
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  background: #0c121e;
  color: #f3f6fb;
  box-shadow: 0 20px 52px rgb(0 0 0 / 0.72);
}
dialog.aw-opt-dialog::backdrop {
  background: rgb(4 7 14 / 0.66);
}
/* dialog.aw-opt-dialog opens via showModal() in the top layer with max-height: calc(100dvh - 36px),
   so it must not shrink by 196-328px for underlying canvas-layer toasts, captions, or banner pills
   (which would crush the Options modal to ~62px tall on 844x390 landscape phones). */
.aw-opt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75em;
  margin-bottom: 0.8em;
}
.aw-opt-head > div {
  min-width: 0;
}
.aw-opt-title {
  margin: 0;
  font-size: 1.12em;
  font-weight: 700;
  color: #f8fafc;
}
.aw-opt-sub {
  margin: 0.18em 0 0;
  font-size: 0.84em;
  color: #cbd5e1;
}
.aw-opt-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(18em, 100%), 1fr));
  gap: 0.72em;
}
.aw-opt-section {
  padding: 0.72em 0.82em;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.26);
  background: #121a2a;
  display: flex;
  flex-direction: column;
  gap: 0.56em;
}
.aw-opt-section-wide {
  grid-column: 1 / -1;
}
.aw-opt-section-title {
  margin: 0;
  font-size: 0.82em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #f8d288;
}
.aw-opt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.65em;
  flex-wrap: wrap;
}
.aw-opt-row[data-opt-highlight] {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 5px;
  border-radius: 6px;
}
.aw-opt-label {
  font-size: 0.88em;
  font-weight: 600;
  color: #f1f5f9;
}
.aw-opt-value {
  font-size: 0.82em;
  color: #cbd5e1;
  font-variant-numeric: tabular-nums;
}
.aw-opt-group {
  display: inline-flex;
  align-items: center;
  gap: 0.32em;
  flex-wrap: wrap;
}
.aw-opt-hint {
  margin: 0;
  width: 100%;
  font-size: 0.78em;
  line-height: 1.3;
  color: #cbd5e1;
}
.aw-opt-slider-row {
  display: flex;
  flex-direction: column;
  gap: 0.28em;
}
.aw-opt-slider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-opt-range {
  width: 100%;
  accent-color: #f8d288;
  cursor: pointer;
}
.aw-ui button.aw-opt-btn,
button.aw-opt-btn,
.aw-ui button.aw-opt-chip,
button.aw-opt-chip {
  flex-shrink: 0;
  white-space: nowrap;
  min-width: 32px;
  min-height: 30px;
  padding: 0.26em 0.66em;
  border-radius: var(--aw-control-radius, 7px);
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  background: #182235;
  color: #f8fafc;
  font: 600 0.82em/1.2 inherit;
  cursor: pointer;
}
.aw-ui button.aw-opt-btn:hover:not(:disabled),
button.aw-opt-btn:hover:not(:disabled),
.aw-ui button.aw-opt-chip:hover:not(:disabled),
button.aw-opt-chip:hover:not(:disabled) {
  background: #22304a;
  border-color: var(--aw-accent, #ffc872);
}
.aw-ui button.aw-opt-chip[aria-pressed="true"],
button.aw-opt-chip[aria-pressed="true"],
.aw-ui button.aw-opt-chip[aria-checked="true"],
button.aw-opt-chip[aria-checked="true"] {
  background: #f8d288;
  color: #0b1220;
  border-color: #f8d288;
}
.aw-ui button.aw-opt-chip[aria-pressed="true"]:hover:not(:disabled),
button.aw-opt-chip[aria-pressed="true"]:hover:not(:disabled),
.aw-ui button.aw-opt-chip[aria-checked="true"]:hover:not(:disabled),
button.aw-opt-chip[aria-checked="true"]:hover:not(:disabled) {
  background: #fde0a2;
  color: #0b1220;
  border-color: #fde0a2;
}
.aw-opt-launchers {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(11em, 100%), 1fr));
  gap: 0.45em;
}
@media (max-width: 520px) {
  dialog.aw-opt-dialog {
    width: calc(100dvw - 16px);
    padding: 0.85em 0.9em;
  }
}
@media (pointer: coarse) {
  .aw-ui button.aw-opt-trigger,
  button.aw-opt-trigger,
  .aw-ui button.aw-opt-btn,
  button.aw-opt-btn,
  .aw-ui button.aw-opt-chip,
  button.aw-opt-chip,
  .aw-ui button.aw-opt-launcher,
  button.aw-opt-launcher,
  .aw-opt-range {
    min-width: 44px;
    min-height: 44px;
  }
  dialog.aw-opt-dialog {
    width: min(44em, calc(100dvw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
    max-height: calc(100dvh - 36px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
  }
}
.aw-ui button.aw-opt-launcher,
button.aw-opt-launcher {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  text-align: left;
  gap: 0.14em;
  min-height: 40px;
  padding: 0.45em 0.65em;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: #182235;
  color: #f8fafc;
  font: 600 0.83em/1.25 inherit;
  cursor: pointer;
}
.aw-ui button.aw-opt-launcher:hover:not(:disabled),
button.aw-opt-launcher:hover:not(:disabled) {
  background: #22304a;
  border-color: var(--aw-accent, #ffc872);
}
.aw-opt-launcher-hint {
  font-size: 0.85em;
  font-weight: 400;
  color: #cbd5e1;
}
.aw-opt-footer {
  margin-top: 0.85em;
  padding-top: 0.65em;
  border-top: 1px solid rgba(148, 163, 184, 0.24);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
  flex-wrap: wrap;
}
.aw-opt-status {
  font-size: 0.8em;
  color: #cbd5e1;
}
@media (prefers-reduced-motion: no-preference) {
  dialog.aw-opt-dialog[open] {
    opacity: 1;
    translate: 0 0;
    transition: opacity 0.16s ease, translate 0.16s ease;
  }
  @starting-style {
    dialog.aw-opt-dialog[open] {
      opacity: 0.01;
      translate: 0 8px;
    }
  }
}
@supports (content-visibility: auto) {
  .aw-opt-section {
    content-visibility: auto;
    contain-intrinsic-size: auto 180px;
  }
}
@supports (reading-flow: grid-rows) {
  .aw-opt-grid,
  .aw-opt-launchers {
    reading-flow: grid-rows;
  }
}
@supports (reading-flow: flex-visual) {
  .aw-opt-group {
    reading-flow: flex-visual;
  }
}
@supports (text-box: trim-both cap alphabetic) {
  .aw-ui button.aw-opt-btn,
  button.aw-opt-btn,
  .aw-ui button.aw-opt-chip,
  button.aw-opt-chip {
    text-box: trim-both cap alphabetic;
  }
}
@supports (color: contrast-color(red)) {
  .aw-ui button.aw-opt-chip[aria-pressed="true"],
  button.aw-opt-chip[aria-pressed="true"],
  .aw-ui button.aw-opt-chip[aria-checked="true"],
  button.aw-opt-chip[aria-checked="true"] {
    color: contrast-color(#f8d288);
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ui button.aw-opt-trigger,
  button.aw-opt-trigger,
  .aw-ui button.aw-opt-btn,
  button.aw-opt-btn,
  .aw-ui button.aw-opt-chip,
  button.aw-opt-chip,
  .aw-ui button.aw-opt-launcher,
  button.aw-opt-launcher,
  dialog.aw-opt-dialog {
    transition: none;
    animation: none;
    translate: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-opt-dialog,
  .aw-opt-section {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-opt-title,
  .aw-opt-sub,
  .aw-opt-section-title,
  .aw-opt-label,
  .aw-opt-value,
  .aw-opt-hint,
  .aw-opt-launcher-hint,
  .aw-opt-status,
  .aw-opt-glyph {
    color: CanvasText;
  }
  .aw-ui button.aw-opt-trigger,
  button.aw-opt-trigger,
  .aw-ui button.aw-opt-btn,
  button.aw-opt-btn,
  .aw-ui button.aw-opt-chip,
  button.aw-opt-chip,
  .aw-ui button.aw-opt-launcher,
  button.aw-opt-launcher {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-opt-trigger:hover:not(:disabled),
  button.aw-opt-trigger:hover:not(:disabled),
  .aw-ui button.aw-opt-btn:hover:not(:disabled),
  button.aw-opt-btn:hover:not(:disabled),
  .aw-ui button.aw-opt-chip:hover:not(:disabled),
  button.aw-opt-chip:hover:not(:disabled),
  .aw-ui button.aw-opt-launcher:hover:not(:disabled),
  button.aw-opt-launcher:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ui button.aw-opt-chip[aria-pressed="true"],
  button.aw-opt-chip[aria-pressed="true"],
  .aw-ui button.aw-opt-chip[aria-pressed="true"]:hover:not(:disabled),
  button.aw-opt-chip[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-opt-chip[aria-checked="true"],
  button.aw-opt-chip[aria-checked="true"],
  .aw-ui button.aw-opt-chip[aria-checked="true"]:hover:not(:disabled),
  button.aw-opt-chip[aria-checked="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-opt-trigger:disabled,
  button.aw-opt-trigger:disabled,
  .aw-ui button.aw-opt-btn:disabled,
  button.aw-opt-btn:disabled,
  .aw-ui button.aw-opt-chip:disabled,
  button.aw-opt-chip:disabled,
  .aw-ui button.aw-opt-launcher:disabled,
  button.aw-opt-launcher:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-opt-trigger:focus-visible,
  button.aw-opt-trigger:focus-visible,
  .aw-ui button.aw-opt-btn:focus-visible,
  button.aw-opt-btn:focus-visible,
  .aw-ui button.aw-opt-chip:focus-visible,
  button.aw-opt-chip:focus-visible,
  .aw-ui button.aw-opt-launcher:focus-visible,
  button.aw-opt-launcher:focus-visible,
  .aw-opt-range:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleRefCounts = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

function acquireOptionsStyle(doc: Document): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseOptionsStyle(doc);
  }
  const style = doc.createElement('style');
  style.id = OPTIONS_STYLE_ID;
  style.textContent = OPTIONS_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1 });
  return () => releaseOptionsStyle(doc);
}

function releaseOptionsStyle(doc: Document): void {
  const rec = styleRefCounts.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleRefCounts.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already detached style elements.
    }
  }
}

function resolveStorage(
  apiStorage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  win: Window | null,
): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (apiStorage) return apiStorage;
  try {
    return win?.localStorage ?? null;
  } catch {
    return null;
  }
}

function findUiRoot(el: HTMLElement): HTMLElement | null {
  return (el.closest?.('.aw-ui') as HTMLElement | null) ?? el.parentElement ?? null;
}

const optionsPanel: Panel = {
  id: OPTIONS_PANEL_ID,
  area: 'top-right',
  order: 2,
  mount({ api, state, el, toast }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const storage = resolveStorage(api.storage, win);
    let ownerDoc: unknown = doc;
    let destroyed = false;
    let releaseStyle: (() => void) | null = acquireOptionsStyle(doc);

    const initialQuality: Quality = api.getQualityInfo?.().quality ?? 'high';
    let settings: OptionsSettings = loadOptionsSettings(storage, initialQuality);
    let captionsEnabled = (() => {
      try {
        return storage?.getItem(AUDIO_CAPTIONS_STORAGE_KEY) !== 'off';
      } catch {
        return true;
      }
    })();
    let currentMode: 'walk' | 'fly' = state.mode;
    let telemetryOn: boolean = api.telemetry ?? false;

    const titleId = uid('aw-opt-title');
    const masterId = uid('aw-opt-master');
    const effectsId = uid('aw-opt-effects');
    const sensId = uid('aw-opt-sens');
    const perfHudHintId = uid('aw-opt-fps-hint');

    const triggerBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-opt-trigger',
        'aria-label': 'Options & Settings',
        'aria-keyshortcuts': ',',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
        title: 'Options & Settings (,)',
      },
      h('span', { class: 'aw-opt-glyph', 'aria-hidden': 'true' }, '\u2699'),
      h('span', {}, 'Options'),
    );

    const closeBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-opt-btn',
        'aria-label': 'Close Options & Settings',
      },
      'Close',
    );

    const resetBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-opt-btn',
        'data-opt-reset': '1',
      },
      'Reset Defaults',
    );

    const statusLine = h('span', { class: 'aw-opt-status', 'aria-live': 'polite' }, '');

    const fourTierEnabled = typeof api.setQualityPreset === 'function';
    const qualityPresetLabels: Readonly<Record<QualityPreset, string>> = {
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      ultra: 'Ultra',
    };

    // --- Graphics & Display controls ---
    const qualityHighBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-opt-chip',
        'data-opt-quality': 'high',
        'data-aw-kind': 'choice',
      },
      'High',
    );
    const qualityLowBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-quality': 'low', 'data-aw-kind': 'choice' },
      // "Lighter" is the word the slow-device card uses for this level (#4829).
      'Low (lighter)',
    );
    const qualityPresetBtns = fourTierEnabled
      ? QUALITY_PRESETS.map((preset) =>
          h(
            'button',
            {
              type: 'button',
              class: 'aw-opt-chip',
              'data-quality-preset': preset,
              'data-aw-kind': 'choice',
              'aria-label': `${qualityPresetLabels[preset]} quality preset`,
            },
            qualityPresetLabels[preset],
          ),
        )
      : [];
    const scaleBtns = OPTIONS_UI_SCALE_CHOICES.map((scale) =>
      h(
        'button',
        {
          type: 'button',
          class: 'aw-opt-chip',
          'data-opt-scale': String(scale),
          'data-aw-kind': 'choice',
        },
        `${Math.round(scale * 100)}%`,
      ),
    );
    const reducedMotionBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'reducedMotion' },
      'Off',
    );
    const highContrastBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'highContrast' },
      'Off',
    );
    const perfHudShortcutLabel = formatShortcut('Alt+Shift+O', { nav: win?.navigator });
    const perfHudBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-opt-chip',
        'data-opt-toggle': 'showPerfHud',
        'aria-keyshortcuts': 'Alt+Shift+O',
        'aria-describedby': perfHudHintId,
        title: `FPS counter (${perfHudShortcutLabel})`,
      },
      'Off',
    );
    const telemetryBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'telemetry' },
      telemetryOn ? 'On' : 'Off',
    );
    const perfReportBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-btn', 'data-opt-perf-report': 'true' },
      'Copy JSON',
    );

    // --- Audio controls ---
    const muteBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'audioMuted' },
      'Off',
    );
    const monoBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'monoAudio' },
      'Off',
    );
    const captionsBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'audioCaptions' },
      captionsEnabled ? 'On' : 'Off',
    );
    const masterValue = h('span', { class: 'aw-opt-value' }, '85%');
    const masterRange = h('input', {
      id: masterId,
      type: 'range',
      class: 'aw-opt-range',
      min: '0',
      max: '100',
      step: '5',
      value: String(Math.round(settings.masterVolume * 100)),
      'aria-label': 'Master Volume',
    });
    const effectsValue = h('span', { class: 'aw-opt-value' }, '85%');
    const effectsRange = h('input', {
      id: effectsId,
      type: 'range',
      class: 'aw-opt-range',
      min: '0',
      max: '100',
      step: '5',
      value: String(Math.round(settings.effectsVolume * 100)),
      'aria-label': 'Effects Volume',
    });

    // --- Controls & Flight ---
    const walkModeBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-mode': 'walk', 'data-aw-kind': 'choice' },
      'Walk',
    );
    const flyModeBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-mode': 'fly', 'data-aw-kind': 'choice' },
      'Fly',
    );
    const sensValue = h('span', { class: 'aw-opt-value' }, '1.00x');
    const sensRange = h('input', {
      id: sensId,
      type: 'range',
      class: 'aw-opt-range',
      min: '50',
      max: '200',
      step: '5',
      value: String(Math.round(settings.lookSensitivity * 100)),
      'aria-label': 'Look Sensitivity',
    });
    const invertYBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'invertY' },
      'Off',
    );
    const holdToggleBtn = h(
      'button',
      { type: 'button', class: 'aw-opt-chip', 'data-opt-toggle': 'holdToToggleInput' },
      'Off',
    );
    const presetDefs: readonly { readonly id: A11yOneHandedPreset; readonly label: string }[] = [
      { id: 'standard', label: 'Standard' },
      { id: 'left-hand', label: 'Left' },
      { id: 'right-hand', label: 'Right' },
    ];
    const presetBtns = presetDefs.map((p) =>
      h(
        'button',
        {
          type: 'button',
          class: 'aw-opt-chip',
          'data-opt-preset': p.id,
          'data-aw-kind': 'choice',
        },
        p.label,
      ),
    );

    // --- Quick Launchers ---
    const launcherBtns = OPTIONS_QUICK_LAUNCHERS.map((entry) =>
      h(
        'button',
        {
          type: 'button',
          class: 'aw-opt-launcher',
          'data-opt-launch': entry.id,
        },
        h('span', {}, entry.label),
        h('span', { class: 'aw-opt-launcher-hint' }, entry.hint),
      ),
    );

    const qualityGroupEl = h(
      'div',
      { class: 'aw-opt-group', 'aria-label': 'Graphics quality' },
      ...(fourTierEnabled ? qualityPresetBtns : [qualityHighBtn, qualityLowBtn]),
    );
    const qualityGroup = wireRadioGroup(qualityGroupEl, {
      buttons: fourTierEnabled ? qualityPresetBtns : [qualityHighBtn, qualityLowBtn],
      label: 'Graphics quality',
    });
    const scaleGroupEl = h('div', { class: 'aw-opt-group' }, ...scaleBtns);
    const scaleGroup = wireRadioGroup(scaleGroupEl, {
      buttons: scaleBtns,
      label: 'UI Scale',
    });

    const graphicsSection = h(
      'section',
      { class: 'aw-opt-section', 'data-opt-section': 'graphics' },
      h('h3', { class: 'aw-opt-section-title' }, 'Graphics & Display'),
      // FPS counter first: the most-asked-for display toggle (#4741).
      h(
        'div',
        { class: 'aw-opt-row', 'data-opt-row': 'fps' },
        h('span', { class: 'aw-opt-label' }, `FPS counter (${perfHudShortcutLabel})`),
        perfHudBtn,
        h(
          'p',
          { class: 'aw-opt-hint', id: perfHudHintId },
          'Shows live FPS in the corner; click it for frame times. Press ` (backquote) for the detailed Performance panel.',
        ),
      ),
      fourTierEnabled
        ? h(
            'div',
            { class: 'aw-opt-row', 'data-opt-row': 'quality' },
            h('span', { class: 'aw-opt-label' }, 'Graphics quality'),
            qualityGroupEl,
            h(
              'p',
              { class: 'aw-opt-hint' },
              'Low = the "lighter graphics" Arcward suggests when it runs slowly · Medium = balanced Apple Silicon/integrated 60 fps · Ultra = showcase max',
            ),
          )
        : h(
            'div',
            { class: 'aw-opt-row', 'data-opt-row': 'quality' },
            h('span', { class: 'aw-opt-label' }, 'Graphics quality'),
            qualityGroupEl,
            h(
              'p',
              { class: 'aw-opt-hint' },
              'Low is the "lighter graphics" Arcward suggests when it runs slowly: the same world, much smoother.',
            ),
          ),
      h(
        'div',
        { class: 'aw-opt-row' },
        h('span', { class: 'aw-opt-label' }, 'UI Scale'),
        scaleGroupEl,
      ),
      h(
        'div',
        { class: 'aw-opt-row' },
        h('span', { class: 'aw-opt-label' }, 'Reduced Motion'),
        reducedMotionBtn,
      ),
      h(
        'div',
        { class: 'aw-opt-row' },
        h('span', { class: 'aw-opt-label' }, 'High Contrast'),
        highContrastBtn,
      ),
      ...(api.setTelemetryConsent
        ? [
            h(
              'div',
              { class: 'aw-opt-row' },
              h('span', { class: 'aw-opt-label' }, 'Diagnostics Telemetry'),
              telemetryBtn,
            ),
          ]
        : []),
      ...(api.getPerformanceReport
        ? [
            h(
              'div',
              { class: 'aw-opt-row' },
              h('span', { class: 'aw-opt-label' }, 'Performance Report'),
              perfReportBtn,
            ),
          ]
        : []),
    );

    const audioSection = h(
      'section',
      { class: 'aw-opt-section', 'data-opt-section': 'audio' },
      h('h3', { class: 'aw-opt-section-title' }, 'Audio'),
      h(
        'div',
        { class: 'aw-opt-row' },
        h('span', { class: 'aw-opt-label' }, 'Mute All Audio'),
        muteBtn,
      ),
      h(
        'div',
        { class: 'aw-opt-slider-row' },
        h(
          'div',
          { class: 'aw-opt-slider-head' },
          h('label', { class: 'aw-opt-label', for: masterId }, 'Master Volume'),
          masterValue,
        ),
        masterRange,
      ),
      h(
        'div',
        { class: 'aw-opt-slider-row' },
        h(
          'div',
          { class: 'aw-opt-slider-head' },
          h('label', { class: 'aw-opt-label', for: effectsId }, 'Effects Volume'),
          effectsValue,
        ),
        effectsRange,
      ),
      h(
        'div',
        { class: 'aw-opt-row' },
        h('span', { class: 'aw-opt-label' }, 'Mono Audio'),
        monoBtn,
      ),
      h(
        'div',
        { class: 'aw-opt-row' },
        h('span', { class: 'aw-opt-label' }, 'Sound Captions'),
        captionsBtn,
      ),
    );

    const modeGroupEl = h('div', { class: 'aw-opt-group' }, walkModeBtn, flyModeBtn);
    const modeGroup = wireRadioGroup(modeGroupEl, {
      buttons: [walkModeBtn, flyModeBtn],
      label: 'Movement Mode',
    });
    const presetGroupEl = h('div', { class: 'aw-opt-group' }, ...presetBtns);
    const presetGroup = wireRadioGroup(presetGroupEl, {
      buttons: presetBtns,
      label: 'Keyboard Layout',
    });

    const controlsSection = h(
      'section',
      { class: 'aw-opt-section aw-opt-section-wide', 'data-opt-section': 'controls' },
      h('h3', { class: 'aw-opt-section-title' }, 'Controls & Flight'),
      h(
        'div',
        { class: 'aw-opt-row' },
        h('span', { class: 'aw-opt-label' }, 'Movement Mode'),
        modeGroupEl,
      ),
      h(
        'div',
        { class: 'aw-opt-slider-row' },
        h(
          'div',
          { class: 'aw-opt-slider-head' },
          h('label', { class: 'aw-opt-label', for: sensId }, 'Look Sensitivity'),
          sensValue,
        ),
        sensRange,
      ),
      h(
        'div',
        { class: 'aw-opt-row' },
        h('span', { class: 'aw-opt-label' }, 'Invert Look Y'),
        invertYBtn,
      ),
      h(
        'div',
        { class: 'aw-opt-row' },
        h('span', { class: 'aw-opt-label' }, 'Toggle Sprint & Survey'),
        holdToggleBtn,
      ),
      h(
        'div',
        { class: 'aw-opt-row' },
        h('span', { class: 'aw-opt-label' }, 'Keyboard Layout'),
        presetGroupEl,
      ),
    );

    const launchersSection = h(
      'section',
      { class: 'aw-opt-section aw-opt-section-wide', 'data-opt-section': 'launchers' },
      h('h3', { class: 'aw-opt-section-title' }, 'Quick Launch'),
      h('div', { class: 'aw-opt-launchers' }, ...launcherBtns),
    );

    const dialog = h(
      'dialog',
      {
        class: 'aw-opt-dialog',
        closedby: 'any',
        'aria-labelledby': titleId,
        hidden: true,
      },
      h(
        'div',
        { class: 'aw-opt-head' },
        h(
          'div',
          {},
          h('h2', { id: titleId, class: 'aw-opt-title' }, 'Options & Settings'),
          h(
            'p',
            { class: 'aw-opt-sub' },
            'Graphics, audio, controls, and quick launchers — saved automatically.',
          ),
        ),
        closeBtn,
      ),
      h(
        'div',
        { class: 'aw-opt-grid' },
        graphicsSection,
        audioSection,
        controlsSection,
        launchersSection,
      ),
      h('footer', { class: 'aw-opt-footer' }, statusLine, resetBtn),
    );

    const syncControls = (): void => {
      if (fourTierEnabled) {
        const activePreset = resolveQualityPreset(
          settings.quality,
          settings.qualityPreset ?? state.qualityPreset ?? api.getQualityInfo?.().preset,
        );
        const idx = QUALITY_PRESETS.indexOf(activePreset);
        qualityGroup.sync(idx >= 0 ? (qualityPresetBtns[idx] ?? null) : null);
      } else {
        qualityGroup.sync(settings.quality === 'high' ? qualityHighBtn : qualityLowBtn);
      }
      const scaleIdx = OPTIONS_UI_SCALE_CHOICES.findIndex(
        (sc) => Math.abs(settings.uiScale - sc) < 0.01,
      );
      scaleGroup.sync(scaleIdx >= 0 ? (scaleBtns[scaleIdx] ?? null) : null);
      setAttr(reducedMotionBtn, 'aria-pressed', settings.reducedMotion ? 'true' : 'false');
      setText(reducedMotionBtn, settings.reducedMotion ? 'On' : 'Off');
      setAttr(highContrastBtn, 'aria-pressed', settings.highContrast ? 'true' : 'false');
      setText(highContrastBtn, settings.highContrast ? 'On' : 'Off');
      setAttr(perfHudBtn, 'aria-pressed', settings.showPerfHud ? 'true' : 'false');
      setText(perfHudBtn, settings.showPerfHud ? 'On' : 'Off');
      setAttr(telemetryBtn, 'aria-pressed', telemetryOn ? 'true' : 'false');
      setText(telemetryBtn, telemetryOn ? 'On' : 'Off');

      setAttr(muteBtn, 'aria-pressed', settings.audioMuted ? 'true' : 'false');
      setText(muteBtn, settings.audioMuted ? 'Muted' : 'Off');
      setAttr(monoBtn, 'aria-pressed', settings.monoAudio ? 'true' : 'false');
      setText(monoBtn, settings.monoAudio ? 'On' : 'Off');
      setAttr(captionsBtn, 'aria-pressed', captionsEnabled ? 'true' : 'false');
      setText(captionsBtn, captionsEnabled ? 'On' : 'Off');
      masterRange.value = String(Math.round(settings.masterVolume * 100));
      setText(masterValue, `${Math.round(settings.masterVolume * 100)}%`);
      effectsRange.value = String(Math.round(settings.effectsVolume * 100));
      setText(effectsValue, `${Math.round(settings.effectsVolume * 100)}%`);

      modeGroup.sync(currentMode === 'walk' ? walkModeBtn : flyModeBtn);
      sensRange.value = String(Math.round(settings.lookSensitivity * 100));
      setText(sensValue, `${settings.lookSensitivity.toFixed(2)}x`);
      setAttr(invertYBtn, 'aria-pressed', settings.invertY ? 'true' : 'false');
      setText(invertYBtn, settings.invertY ? 'On' : 'Off');
      setAttr(holdToggleBtn, 'aria-pressed', settings.holdToToggleInput ? 'true' : 'false');
      setText(holdToggleBtn, settings.holdToToggleInput ? 'On' : 'Off');
      const presetIdx = presetDefs.findIndex((p) => settings.oneHandedPreset === p.id);
      presetGroup.sync(presetIdx >= 0 ? (presetBtns[presetIdx] ?? null) : null);
    };

    const commitSettings = (
      patch: Partial<OptionsSettings>,
      announce?: string,
      applyQuality = true,
    ): void => {
      if (destroyed) return;
      settings = { ...settings, ...patch };
      saveOptionsSettings(storage, settings);
      applyOptionsToRuntime({
        settings,
        api,
        doc,
        uiRoot: findUiRoot(el),
        storage,
        applyQuality,
      });
      syncControls();
      if (announce) setText(statusLine, announce);
    };

    const syncExpanded = (isOpen: boolean): void => {
      setAttr(triggerBtn, 'aria-expanded', isOpen ? 'true' : 'false');
    };

    let unsubQuality: (() => void) | undefined;

    const detachQualitySub = (): void => {
      unsubQuality?.();
      unsubQuality = undefined;
    };

    const openModal = (): void => {
      if (destroyed || dialog.open) return;
      api.exitPointerLock?.();
      api.releaseGameInput?.();
      const liveInfo = api.getQualityInfo?.();
      const liveQuality = liveInfo?.quality;
      const livePreset = liveInfo?.preset ?? state.qualityPreset;
      if (
        (liveQuality && liveQuality !== settings.quality) ||
        (fourTierEnabled && isQualityPreset(livePreset) && livePreset !== settings.qualityPreset)
      ) {
        settings = {
          ...settings,
          ...(liveQuality ? { quality: liveQuality } : {}),
          ...(fourTierEnabled && isQualityPreset(livePreset) ? { qualityPreset: livePreset } : {}),
        };
      }
      if (!unsubQuality && typeof api.subscribeQuality === 'function') {
        unsubQuality = api.subscribeQuality((info) => {
          if (destroyed) return;
          const nextPreset = info.preset;
          if (
            info.quality !== settings.quality ||
            (fourTierEnabled &&
              isQualityPreset(nextPreset) &&
              nextPreset !== settings.qualityPreset)
          ) {
            settings = {
              ...settings,
              quality: info.quality,
              ...(fourTierEnabled && isQualityPreset(nextPreset)
                ? { qualityPreset: nextPreset }
                : {}),
            };
            syncControls();
          }
        });
      }
      syncControls();
      dialog.hidden = false;
      try {
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      } catch {
        dialog.setAttribute('open', '');
      }
      syncExpanded(true);
      try {
        closeBtn.focus();
      } catch {
        // Ignore focus errors in detached documents.
      }
    };

    const closeModal = (restoreFocus = false): void => {
      detachQualitySub();
      if (!dialog.open) {
        dialog.hidden = true;
        return;
      }
      try {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
      } catch {
        dialog.removeAttribute('open');
      }
      dialog.hidden = true;
      syncExpanded(false);
      if (restoreFocus && !destroyed) {
        try {
          triggerBtn.focus();
        } catch {
          // Ignore focus errors in detached documents.
        }
      }
    };

    const triggerQuickLauncher = (entry: OptionsQuickLauncher): void => {
      if (destroyed) return;
      closeModal(false);
      if (entry.id === 'help') {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(new CustomEvent('arcward:open-help', { detail: { open: true } }));
        }
        return;
      }
      if (entry.flag) {
        const liveLauncher = doc.querySelector<HTMLButtonElement>(
          `[data-aw-launcher="${entry.flag}"]`,
        );
        if (liveLauncher && !liveLauncher.closest('[hidden]')) {
          liveLauncher.click();
          return;
        }
      }
      if (entry.id === 'world-lab') {
        const wlBtn = doc.querySelector<HTMLButtonElement>('.aw-p-world-lab button');
        if (wlBtn && !wlBtn.closest('[hidden]')) {
          wlBtn.click();
          return;
        }
      }
      if (entry.id === 'craft') {
        const craftBtn = doc.querySelector<HTMLButtonElement>('.aw-p-craft button');
        if (craftBtn && !craftBtn.closest('[hidden]')) {
          craftBtn.click();
          return;
        }
      }
      if (entry.id === 'autopilot') {
        const apBtn = doc.querySelector<HTMLButtonElement>('[data-autopilot-toggle]');
        if (apBtn && !apBtn.closest('[hidden]')) {
          apBtn.click();
          return;
        }
      }
      if (typeof CustomEvent === 'function') {
        const toolEvent = new CustomEvent<OptionsOpenToolDetail>(OPTIONS_OPEN_TOOL_EVENT, {
          cancelable: true,
          detail: { id: entry.toolId ?? entry.id, flag: entry.flag },
        });
        if (!doc.dispatchEvent(toolEvent)) {
          toast(`Opening ${entry.label}`);
          return;
        }
      }
      if (entry.flag) {
        const nextPath = buildOptionsFlagPath(
          win?.location?.pathname ?? '/',
          win?.location?.search ?? '',
          entry.flag,
        );
        if (typeof api.navigate === 'function') {
          api.navigate(nextPath);
        } else if (win?.location && typeof win.location.assign === 'function') {
          win.location.assign(nextPath);
        }
        toast(`Opening ${entry.label}`);
      }
    };

    const onTriggerClick = (): void => {
      if (dialog.open) closeModal(false);
      else openModal();
    };
    const onCloseClick = (): void => closeModal(true);
    const onResetClick = (): void => {
      commitSettings(
        {
          ...DEFAULT_OPTIONS_SETTINGS,
          qualityPreset: fourTierEnabled ? 'high' : undefined,
        },
        'Defaults restored',
      );
      toast('Options reset to defaults');
    };
    const onQualityHigh = (): void => commitSettings({ quality: 'high' }, 'Quality: High');
    const onQualityLow = (): void => commitSettings({ quality: 'low' }, 'Quality: Low');
    const onQualityPreset = (preset: QualityPreset): void =>
      commitSettings(
        { quality: QUALITY_PRESET_BASE[preset], qualityPreset: preset },
        `Quality: ${qualityPresetLabels[preset]}`,
      );
    const onReducedMotion = (): void =>
      commitSettings(
        { reducedMotion: !settings.reducedMotion },
        settings.reducedMotion ? 'Reduced motion off' : 'Reduced motion on',
        false,
      );
    const onHighContrast = (): void =>
      commitSettings(
        { highContrast: !settings.highContrast },
        settings.highContrast ? 'High contrast off' : 'High contrast on',
        false,
      );
    const onAudioMuteEvent = (e: Event): void => {
      if (destroyed) return;
      const detail = (e as CustomEvent<{ muted?: unknown }> | undefined)?.detail;
      if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
      if (!Object.hasOwn(detail, 'muted') || typeof detail.muted !== 'boolean') return;
      if (detail.muted === settings.audioMuted) return;
      settings = { ...settings, audioMuted: detail.muted };
      saveOptionsSettings(storage, settings);
      syncControls();
    };
    const onCaptions = (): void => {
      captionsEnabled = !captionsEnabled;
      try {
        storage?.setItem(AUDIO_CAPTIONS_STORAGE_KEY, captionsEnabled ? 'on' : 'off');
      } catch {
        // Ignore restricted storage contexts.
      }
      syncControls();
      setText(statusLine, captionsEnabled ? 'Sound captions on' : 'Sound captions off');
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(
          new CustomEvent(AUDIO_CAPTIONS_CHANGE_EVENT, { detail: { enabled: captionsEnabled } }),
        );
      }
    };
    const onAudioCaptionsEvent = (e: Event): void => {
      if (destroyed) return;
      const detail = (e as CustomEvent<{ enabled?: unknown }> | undefined)?.detail;
      if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
      if (!Object.hasOwn(detail, 'enabled') || typeof detail.enabled !== 'boolean') return;
      if (detail.enabled === captionsEnabled) return;
      captionsEnabled = detail.enabled;
      syncControls();
    };
    const onPerfHud = (): void =>
      commitSettings(
        { showPerfHud: !settings.showPerfHud },
        settings.showPerfHud ? 'FPS counter off' : 'FPS counter on',
        false,
      );
    // Mirror FPS counter changes made elsewhere (Options Drawer, `?flags=perf-profiler`) so the
    // chip and the saved choice never disagree with what is on screen (#4741). Session-only
    // `Alt+Shift+O` activations are not persisted.
    const onPerfHudEvent = (e: Event): void => {
      if (destroyed) return;
      const detail = (e as CustomEvent<Partial<OptionsPerfHudEventDetail> | null>).detail;
      if (!detail || typeof detail !== 'object') return;
      const { active, source } = detail;
      if (typeof active !== 'boolean') return;
      if (active === settings.showPerfHud) return;
      if (active && source !== 'flag') return;
      settings = { ...settings, showPerfHud: active };
      saveOptionsSettings(storage, settings);
      // Adopt the persistent Drawer activation as ours so a later chip Off clears it too.
      if (active) api.setPerfHud?.(true);
      syncControls();
    };
    const onTelemetry = (): void => {
      telemetryOn = !telemetryOn;
      syncControls();
      api.setTelemetryConsent?.(telemetryOn);
      setText(statusLine, telemetryOn ? 'Telemetry enabled' : 'Telemetry paused');
    };
    const copyPerfReport = async (): Promise<void> => {
      const raw = api.getPerformanceReport?.();
      if (raw === undefined) return;
      const text = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
      try {
        if (api.copyText) {
          await api.copyText(text);
        } else if (win?.navigator?.clipboard?.writeText) {
          await win.navigator.clipboard.writeText(text);
        } else {
          throw new Error('Clipboard unavailable');
        }
        if (!destroyed) {
          setText(statusLine, `Performance report copied (${text.length} B)`);
          toast?.('Performance report copied');
        }
      } catch {
        if (!destroyed) {
          setText(statusLine, 'Clipboard unavailable for performance report');
          toast?.('Clipboard unavailable');
        }
      }
    };
    const onPerfReport = (): void => {
      void copyPerfReport();
    };
    const onMute = (): void =>
      commitSettings(
        { audioMuted: !settings.audioMuted },
        settings.audioMuted ? 'Audio unmuted' : 'Audio muted',
        false,
      );
    const onMono = (): void =>
      commitSettings(
        { monoAudio: !settings.monoAudio },
        settings.monoAudio ? 'Stereo audio' : 'Mono audio on',
        false,
      );
    const onMasterInput = (): void => {
      const pct = Number(masterRange.value);
      commitSettings({ masterVolume: Number.isFinite(pct) ? pct / 100 : 0.85 }, undefined, false);
    };
    const onEffectsInput = (): void => {
      const pct = Number(effectsRange.value);
      commitSettings({ effectsVolume: Number.isFinite(pct) ? pct / 100 : 0.85 }, undefined, false);
    };
    const onWalkMode = (): void => {
      currentMode = 'walk';
      api.setMode('walk');
      syncControls();
      setText(statusLine, 'Mode: Walk');
    };
    const onFlyMode = (): void => {
      currentMode = 'fly';
      api.setMode('fly');
      syncControls();
      setText(statusLine, 'Mode: Fly');
    };
    const onSensInput = (): void => {
      const pct = Number(sensRange.value);
      commitSettings(
        { lookSensitivity: clampLookSensitivity(Number.isFinite(pct) ? pct / 100 : 1) },
        undefined,
        false,
      );
    };
    const onInvertY = (): void =>
      commitSettings(
        { invertY: !settings.invertY },
        settings.invertY ? 'Standard look Y' : 'Inverted look Y',
        false,
      );
    const onHoldToggle = (): void =>
      commitSettings(
        { holdToToggleInput: !settings.holdToToggleInput },
        settings.holdToToggleInput ? 'Hold to sprint/survey' : 'Toggle sprint/survey on',
        false,
      );

    const onDialogClick = (ev: MouseEvent): void => {
      if (ev.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (
        ev.clientX < rect.left ||
        ev.clientX > rect.right ||
        ev.clientY < rect.top ||
        ev.clientY > rect.bottom
      ) {
        closeModal(true);
      }
    };
    const onDialogCancel = (ev: Event): void => {
      ev.preventDefault();
      closeModal(true);
    };
    const onDialogClose = (): void => {
      detachQualitySub();
      dialog.hidden = true;
      syncExpanded(false);
    };
    const onWindowKeyDown = (ev: KeyboardEvent): void => {
      if (destroyed) return;
      if (shouldCloseOptionsOnEscape(ev, doc, dialog, ownerDoc)) {
        ev.preventDefault();
        ev.stopPropagation?.();
        closeModal(true);
        return;
      }
      if (shouldHandleOptionsHotkey(ev, doc, dialog)) {
        ev.preventDefault();
        if (dialog.open) closeModal(true);
        else openModal();
      }
    };
    // Opened from the lighter-graphics note (#4829): land on the Graphics quality row, mark it
    // for a moment and put focus on the level in use.
    let highlightTimer: ReturnType<typeof setTimeout> | undefined;
    const showQualityRow = (): void => {
      const row = dialog.querySelector<HTMLElement>('[data-opt-row="quality"]');
      if (!row) return;
      row.scrollIntoView?.({ block: 'center' });
      row.setAttribute('data-opt-highlight', '');
      clearTimeout(highlightTimer);
      highlightTimer = setTimeout(() => row.removeAttribute('data-opt-highlight'), 4000);
      row.querySelector<HTMLElement>('[aria-checked="true"], [aria-pressed="true"]')?.focus();
    };
    const onOpenEvent = (ev: Event): void => {
      if (destroyed) return;
      const d = (ev as CustomEvent<{ open?: boolean; focus?: string } | undefined>).detail;
      if (d && typeof d.open === 'boolean') {
        if (d.open) openModal();
        else closeModal(false);
      } else {
        openModal();
      }
      if (d?.focus === 'quality' && dialog.open) showQualityRow();
    };

    const scaleHandlers = scaleBtns.map((btn, idx) => {
      const sc = OPTIONS_UI_SCALE_CHOICES[idx] ?? 1;
      const fn = (): void =>
        commitSettings({ uiScale: sc }, `UI scale ${Math.round(sc * 100)}%`, false);
      btn.addEventListener('click', fn);
      return { btn, fn };
    });
    const presetHandlers = presetBtns.flatMap((btn, idx) => {
      const def = presetDefs[idx];
      if (!def) return [];
      const fn = (): void =>
        commitSettings({ oneHandedPreset: def.id }, `Keyboard layout: ${def.label}`, false);
      btn.addEventListener('click', fn);
      return [{ btn, fn }];
    });
    const qualityPresetHandlers = qualityPresetBtns.flatMap((btn, idx) => {
      const preset = QUALITY_PRESETS[idx];
      if (!preset) return [];
      const fn = (): void => onQualityPreset(preset);
      btn.addEventListener('click', fn);
      return [{ btn, fn }];
    });
    const launcherHandlers = launcherBtns.flatMap((btn, idx) => {
      const entry = OPTIONS_QUICK_LAUNCHERS[idx];
      if (!entry) return [];
      const fn = (): void => triggerQuickLauncher(entry);
      btn.addEventListener('click', fn);
      return [{ btn, fn }];
    });

    triggerBtn.addEventListener('click', onTriggerClick);
    closeBtn.addEventListener('click', onCloseClick);
    resetBtn.addEventListener('click', onResetClick);
    qualityHighBtn.addEventListener('click', onQualityHigh);
    qualityLowBtn.addEventListener('click', onQualityLow);
    reducedMotionBtn.addEventListener('click', onReducedMotion);
    highContrastBtn.addEventListener('click', onHighContrast);
    perfHudBtn.addEventListener('click', onPerfHud);
    telemetryBtn.addEventListener('click', onTelemetry);
    perfReportBtn.addEventListener('click', onPerfReport);
    muteBtn.addEventListener('click', onMute);
    monoBtn.addEventListener('click', onMono);
    captionsBtn.addEventListener('click', onCaptions);
    masterRange.addEventListener('input', onMasterInput);
    effectsRange.addEventListener('input', onEffectsInput);
    walkModeBtn.addEventListener('click', onWalkMode);
    flyModeBtn.addEventListener('click', onFlyMode);
    sensRange.addEventListener('input', onSensInput);
    invertYBtn.addEventListener('click', onInvertY);
    holdToggleBtn.addEventListener('click', onHoldToggle);
    const onDialogKeyDown = (ev: KeyboardEvent): void => {
      if (destroyed || ev.isComposing || ev.keyCode === 229) return;
      handleDialogTabTrap(ev, dialog);
    };
    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('cancel', onDialogCancel);
    dialog.addEventListener('close', onDialogClose);
    dialog.addEventListener('keydown', onDialogKeyDown);
    doc.addEventListener(OPTIONS_OPEN_EVENT, onOpenEvent);
    doc.addEventListener(OPTIONS_PERF_HUD_EVENT, onPerfHudEvent);
    doc.addEventListener(AUDIO_MUTE_CHANGE_EVENT, onAudioMuteEvent);
    doc.addEventListener(AUDIO_CAPTIONS_CHANGE_EVENT, onAudioCaptionsEvent);
    win?.addEventListener('keydown', onWindowKeyDown, true);

    el.append(triggerBtn, dialog);
    syncControls();
    // Apply persisted non-quality preferences only when explicitly saved (zero cold-mount side effects).
    let hasPersistedOptions = false;
    if (storage) {
      try {
        hasPersistedOptions = Boolean(storage.getItem(OPTIONS_STORAGE_KEY));
      } catch {
        hasPersistedOptions = false;
      }
    }
    if (hasPersistedOptions) {
      applyOptionsToRuntime({
        settings,
        api,
        doc,
        uiRoot: findUiRoot(el),
        storage,
        applyQuality: false,
      });
    }

    return {
      render(changed) {
        if (destroyed) return;
        if (changed.size === 0 || changed.has('mode')) {
          currentMode = state.mode;
          modeGroup.sync(currentMode === 'walk' ? walkModeBtn : flyModeBtn);
        }
        if (
          fourTierEnabled &&
          (changed.size === 0 || changed.has('qualityPreset')) &&
          isQualityPreset(state.qualityPreset) &&
          state.qualityPreset !== settings.qualityPreset
        ) {
          settings = {
            ...settings,
            qualityPreset: state.qualityPreset,
            quality: QUALITY_PRESET_BASE[state.qualityPreset],
          };
          syncControls();
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        qualityGroup.destroy();
        scaleGroup.destroy();
        modeGroup.destroy();
        presetGroup.destroy();
        ownerDoc = OPTIONS_NO_ACTIVE_DOC;
        detachQualitySub();
        if (dialog.open) closeModal(false);
        triggerBtn.removeEventListener('click', onTriggerClick);
        closeBtn.removeEventListener('click', onCloseClick);
        resetBtn.removeEventListener('click', onResetClick);
        qualityHighBtn.removeEventListener('click', onQualityHigh);
        qualityLowBtn.removeEventListener('click', onQualityLow);
        reducedMotionBtn.removeEventListener('click', onReducedMotion);
        highContrastBtn.removeEventListener('click', onHighContrast);
        perfHudBtn.removeEventListener('click', onPerfHud);
        telemetryBtn.removeEventListener('click', onTelemetry);
        perfReportBtn.removeEventListener('click', onPerfReport);
        muteBtn.removeEventListener('click', onMute);
        monoBtn.removeEventListener('click', onMono);
        captionsBtn.removeEventListener('click', onCaptions);
        masterRange.removeEventListener('input', onMasterInput);
        effectsRange.removeEventListener('input', onEffectsInput);
        walkModeBtn.removeEventListener('click', onWalkMode);
        flyModeBtn.removeEventListener('click', onFlyMode);
        sensRange.removeEventListener('input', onSensInput);
        invertYBtn.removeEventListener('click', onInvertY);
        holdToggleBtn.removeEventListener('click', onHoldToggle);
        for (const hnd of scaleHandlers) hnd.btn.removeEventListener('click', hnd.fn);
        for (const hnd of presetHandlers) hnd.btn.removeEventListener('click', hnd.fn);
        for (const hnd of qualityPresetHandlers) hnd.btn.removeEventListener('click', hnd.fn);
        for (const hnd of launcherHandlers) hnd.btn.removeEventListener('click', hnd.fn);
        dialog.removeEventListener('click', onDialogClick);
        dialog.removeEventListener('cancel', onDialogCancel);
        dialog.removeEventListener('close', onDialogClose);
        dialog.removeEventListener('keydown', onDialogKeyDown);
        doc.removeEventListener(OPTIONS_OPEN_EVENT, onOpenEvent);
        clearTimeout(highlightTimer);
        doc.removeEventListener(OPTIONS_PERF_HUD_EVENT, onPerfHudEvent);
        doc.removeEventListener(AUDIO_MUTE_CHANGE_EVENT, onAudioMuteEvent);
        doc.removeEventListener(AUDIO_CAPTIONS_CHANGE_EVENT, onAudioCaptionsEvent);
        win?.removeEventListener('keydown', onWindowKeyDown, true);
        releaseStyle?.();
        releaseStyle = null;
      },
    };
  },
};

export default optionsPanel;
