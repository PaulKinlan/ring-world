// Dormant Accessibility & Comfort Settings panel (`?flags=a11y-settings`, #1335).
// Starts hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `A11Y_SETTINGS_EVENT`. Zero `style.ts` edits.
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import {
  A11Y_CAPTION_SCALE_MAX,
  A11Y_CAPTION_SCALE_MIN,
  A11Y_ONE_HANDED_PRESETS,
  A11Y_SCALE_PRESETS,
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_EVENT,
  A11Y_SETTINGS_READY_EVENT,
  A11Y_SURVEY_AIM_ASSIST_OPTIONS,
  A11Y_UI_SCALE_MAX,
  A11Y_UI_SCALE_MIN,
  A11Y_UI_SCALE_STEP,
  type A11yOneHandedPreset,
  type A11yPreferences,
  type A11ySettingsPanelDetail,
  type A11ySurveyAimAssist,
  applyA11yPreferencesToHost,
  clampA11yScale,
  clampCaptionScale,
  clampGain,
  DEFAULT_A11Y_PREFERENCES,
  loadA11yPreferences,
  normalizeA11yPreferences,
  normalizeA11ySettingsDetail,
  saveA11yPreferences,
  surveyAimAssistDeg,
} from './types.ts';

type BooleanPrefKey =
  | 'highContrast'
  | 'reducedMotion'
  | 'softenFlashes'
  | 'monoAudio'
  | 'holdToToggleInput';

const STYLE_ID = 'aw-a11y-settings-style';

export const A11Y_SETTINGS_CSS = `
.aw-panel.aw-p-a11y-settings {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-a11y-settings[hidden],
.aw-clean .aw-panel.aw-p-a11y-settings,
html.aw-clean .aw-panel.aw-p-a11y-settings,
body.aw-clean .aw-panel.aw-p-a11y-settings,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-a11y-settings,
.aw-ui.aw-clean .aw-panel.aw-p-a11y-settings {
  display: none;
}
.aw-ui button.aw-a11y-open,
button.aw-a11y-open {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  padding: 0.42em 0.78em;
  border-radius: 999px;
  border: 1px solid #93e5ff;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.84em;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-a11y-open:hover:not(:disabled),
button.aw-a11y-open:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #baefff;
}
dialog.aw-a11y-dialog {
  width: min(35rem, calc(100dvw - 2rem));
  max-height: calc(100dvh - 2.5rem);
  margin: auto;
  padding: 1rem 1.15rem;
  border-radius: 0.85em;
  border: 1px solid #75b4de;
  background: #0e1420;
  color: #f4f7fc;
  box-shadow: 0 22px 48px rgb(0 0 0 / 0.72);
  overflow-y: auto;
  font-size: calc(0.84rem * clamp(0.75, var(--aw-scale, 1), 2));
}
/* #3053 / #3088 HUD-yield clearance so open dialog respects active top pills & bottom captions/toast. */
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-a11y-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-a11y-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-a11y-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-a11y-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-a11y-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-a11y-dialog {
  max-height: calc(100dvh - 328px);
}
dialog.aw-a11y-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-a11y-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem;
}
.aw-a11y-title {
  margin: 0;
  font-size: 1.08em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-a11y-sub {
  margin: 0.25rem 0 0.75rem;
  font-size: 0.84em;
  color: #cbd7ea;
}
.aw-a11y-head-actions {
  display: flex;
  gap: 0.45rem;
}
.aw-ui button.aw-a11y-close,
button.aw-a11y-close,
.aw-ui button.aw-a11y-reset,
button.aw-a11y-reset,
.aw-ui button.aw-a11y-preset,
button.aw-a11y-preset,
.aw-ui button.aw-a11y-toggle,
button.aw-a11y-toggle {
  padding: 0.34em 0.68em;
  border-radius: 0.45em;
  border: 1px solid #596c8c;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.82em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-a11y-close:hover:not(:disabled),
button.aw-a11y-close:hover:not(:disabled),
.aw-ui button.aw-a11y-reset:hover:not(:disabled),
button.aw-a11y-reset:hover:not(:disabled),
.aw-ui button.aw-a11y-preset:hover:not(:disabled),
button.aw-a11y-preset:hover:not(:disabled),
.aw-ui button.aw-a11y-toggle:hover:not(:disabled),
button.aw-a11y-toggle:hover:not(:disabled) {
  background: #1f2a40;
  background-color: #1f2a40;
  border-color: #93e5ff;
}
.aw-ui button.aw-a11y-preset[aria-pressed="true"],
button.aw-a11y-preset[aria-pressed="true"],
.aw-ui button.aw-a11y-toggle[aria-pressed="true"],
button.aw-a11y-toggle[aria-pressed="true"] {
  background: #2c2416;
  background-color: #2c2416;
  color: #ffe3ab;
  border-color: #ffc872;
}
.aw-a11y-section {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.65rem 0;
  border-top: 1px solid #2b3850;
}
.aw-a11y-section-title {
  margin: 0;
  font-size: 0.8em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #cbd7ea;
}
.aw-a11y-hint {
  margin: 0;
  font-size: 0.78em;
  color: #cbd7ea;
}
.aw-a11y-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.aw-a11y-label {
  font-size: 0.86em;
  font-weight: 600;
  color: #f4f7fc;
}
.aw-a11y-val {
  font-size: 0.82em;
  font-variant-numeric: tabular-nums;
  color: #93e5ff;
  min-width: 3.4em;
  text-align: right;
}
.aw-a11y-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.aw-a11y-toggles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.45rem;
}
@media (max-width: 520px) {
  .aw-a11y-toggles {
    grid-template-columns: minmax(0, 1fr);
  }
}
.aw-a11y-range {
  width: 100%;
  accent-color: #ffc872;
}
.aw-ui button.aw-a11y-open:focus-visible,
.aw-ui button.aw-a11y-close:focus-visible,
.aw-ui button.aw-a11y-reset:focus-visible,
.aw-ui button.aw-a11y-preset:focus-visible,
.aw-ui button.aw-a11y-toggle:focus-visible,
button.aw-a11y-open:focus-visible,
button.aw-a11y-close:focus-visible,
button.aw-a11y-reset:focus-visible,
button.aw-a11y-preset:focus-visible,
button.aw-a11y-toggle:focus-visible,
.aw-a11y-range:focus-visible {
  outline: 2px solid #93e5ff;
  outline-offset: 2px;
}
${progressiveDialogCss('dialog.aw-a11y-dialog', [
  { selector: '.aw-a11y-row', intrinsicHeightPx: 48 },
])}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-a11y-dialog,
  .aw-ui button.aw-a11y-open,
  .aw-ui button.aw-a11y-close,
  .aw-ui button.aw-a11y-reset,
  .aw-ui button.aw-a11y-preset,
  .aw-ui button.aw-a11y-toggle {
    transition: none;
    animation: none;
    translate: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-a11y-dialog {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid ButtonText;
  }
  .aw-a11y-title,
  .aw-a11y-sub,
  .aw-a11y-section-title,
  .aw-a11y-hint,
  .aw-a11y-label,
  .aw-a11y-val {
    color: CanvasText;
  }
  .aw-ui button.aw-a11y-open,
  button.aw-a11y-open,
  .aw-ui button.aw-a11y-open:hover:not(:disabled),
  button.aw-a11y-open:hover:not(:disabled),
  .aw-ui button.aw-a11y-close,
  button.aw-a11y-close,
  .aw-ui button.aw-a11y-close:hover:not(:disabled),
  button.aw-a11y-close:hover:not(:disabled),
  .aw-ui button.aw-a11y-reset,
  button.aw-a11y-reset,
  .aw-ui button.aw-a11y-reset:hover:not(:disabled),
  button.aw-a11y-reset:hover:not(:disabled),
  .aw-ui button.aw-a11y-preset,
  button.aw-a11y-preset,
  .aw-ui button.aw-a11y-preset:hover:not(:disabled),
  button.aw-a11y-preset:hover:not(:disabled),
  .aw-ui button.aw-a11y-toggle,
  button.aw-a11y-toggle,
  .aw-ui button.aw-a11y-toggle:hover:not(:disabled),
  button.aw-a11y-toggle:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
    box-shadow: none;
  }
  .aw-ui button.aw-a11y-preset[aria-pressed="true"],
  button.aw-a11y-preset[aria-pressed="true"],
  .aw-ui button.aw-a11y-preset[aria-pressed="true"]:hover:not(:disabled),
  button.aw-a11y-preset[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-a11y-toggle[aria-pressed="true"],
  button.aw-a11y-toggle[aria-pressed="true"],
  .aw-ui button.aw-a11y-toggle[aria-pressed="true"]:hover:not(:disabled),
  button.aw-a11y-toggle[aria-pressed="true"]:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-a11y-open:focus-visible,
  .aw-ui button.aw-a11y-close:focus-visible,
  .aw-ui button.aw-a11y-reset:focus-visible,
  .aw-ui button.aw-a11y-preset:focus-visible,
  .aw-ui button.aw-a11y-toggle:focus-visible,
  button.aw-a11y-open:focus-visible,
  button.aw-a11y-close:focus-visible,
  button.aw-a11y-reset:focus-visible,
  button.aw-a11y-preset:focus-visible,
  button.aw-a11y-toggle:focus-visible,
  .aw-a11y-range:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = A11Y_SETTINGS_CSS;

interface StyleEntry {
  style: HTMLStyleElement;
  refs: number;
}

const STYLE_REFS = new WeakMap<Document, StyleEntry>();

function acquireStyle(doc: Document): boolean {
  if (!doc || typeof doc.getElementById !== 'function') return false;
  const existing = STYLE_REFS.get(doc);
  if (existing) {
    existing.refs++;
    if (!existing.style.isConnected) {
      const parent = doc.head ?? doc.documentElement;
      parent?.appendChild(existing.style);
    }
    return true;
  }
  const existingEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (existingEl) {
    STYLE_REFS.set(doc, { style: existingEl, refs: 1 });
    return true;
  }
  const parent = doc.head ?? doc.documentElement;
  if (!parent) return false;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  parent.appendChild(style);
  STYLE_REFS.set(doc, { style, refs: 1 });
  return true;
}

function releaseStyle(doc: Document): void {
  const entry = STYLE_REFS.get(doc);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    STYLE_REFS.delete(doc);
    entry.style.remove?.();
  }
}

function readSafeStorage(win: Window | null | undefined): Storage | null {
  try {
    return win?.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveUiRoot(host: HTMLElement): HTMLElement | null {
  return host.closest<HTMLElement>('.aw-ui') ?? host.parentElement;
}

export interface A11ySettingsPanelHandle extends PanelInstance {
  readonly applySnapshot: (detail: A11ySettingsPanelDetail) => void;
  readonly getPreferences: () => A11yPreferences;
}

export interface A11ySettingsMountOptions {
  readonly exitPointerLock?: () => void;
  readonly releaseGameInput?: () => void;
}

/**
 * Mount the dormant Accessibility & Comfort Settings panel (`?flags=a11y-settings`).
 * Strictly hidden with zero DOM children until activated by `A11Y_SETTINGS_EVENT`.
 */
export function mountA11ySettingsPanel(
  host: HTMLElement,
  opts?: A11ySettingsMountOptions,
): A11ySettingsPanelHandle {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  host.hidden = true;
  host.replaceChildren();

  let built = false;
  let ownsStyle = false;
  let destroyed = false;
  let active = false;
  let prefs: A11yPreferences = loadA11yPreferences(readSafeStorage(win));
  let returnFocusEl: HTMLElement | null = null;

  let openBtn: HTMLButtonElement | null = null;
  let openSpan: HTMLSpanElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let uiScaleInput: HTMLInputElement | null = null;
  let uiScaleVal: HTMLElement | null = null;
  let captionScaleInput: HTMLInputElement | null = null;
  let captionScaleVal: HTMLElement | null = null;
  let ambienceInput: HTMLInputElement | null = null;
  let ambienceVal: HTMLElement | null = null;
  let effectsInput: HTMLInputElement | null = null;
  let effectsVal: HTMLElement | null = null;
  let uiGainInput: HTMLInputElement | null = null;
  let uiGainVal: HTMLElement | null = null;
  let surveyAssistVal: HTMLElement | null = null;
  let oneHandedHintEl: HTMLElement | null = null;
  let liveEl: HTMLElement | null = null;
  const presetBtns = new Map<number, HTMLButtonElement>();
  const toggleBtns = new Map<BooleanPrefKey, HTMLButtonElement>();
  const surveyAssistBtns = new Map<A11ySurveyAimAssist, HTMLButtonElement>();
  const oneHandedBtns = new Map<A11yOneHandedPreset, HTMLButtonElement>();

  function syncDomAndHost(announceText?: string): void {
    applyA11yPreferencesToHost(resolveUiRoot(host), prefs);
    if (openSpan) {
      const hcSuffix = prefs.highContrast ? ' · HC' : '';
      setText(openSpan, `A11y · ${Math.round(prefs.uiScale * 100)}%${hcSuffix}`);
    }
    if (uiScaleInput) uiScaleInput.value = prefs.uiScale.toFixed(2);
    if (uiScaleVal) setText(uiScaleVal, `${Math.round(prefs.uiScale * 100)}%`);
    if (captionScaleInput) captionScaleInput.value = prefs.captionScale.toFixed(2);
    if (captionScaleVal) setText(captionScaleVal, `${Math.round(prefs.captionScale * 100)}%`);
    if (ambienceInput) ambienceInput.value = prefs.ambienceGain.toFixed(2);
    if (ambienceVal) setText(ambienceVal, `${Math.round(prefs.ambienceGain * 100)}%`);
    if (effectsInput) effectsInput.value = prefs.effectsGain.toFixed(2);
    if (effectsVal) setText(effectsVal, `${Math.round(prefs.effectsGain * 100)}%`);
    if (uiGainInput) uiGainInput.value = prefs.uiGain.toFixed(2);
    if (uiGainVal) setText(uiGainVal, `${Math.round(prefs.uiGain * 100)}%`);

    for (const [scale, btn] of presetBtns) {
      setAttr(btn, 'aria-pressed', Math.abs(prefs.uiScale - scale) < 0.01 ? 'true' : 'false');
    }
    for (const [key, btn] of toggleBtns) {
      setAttr(btn, 'aria-pressed', prefs[key] ? 'true' : 'false');
    }
    const activeAssist: A11ySurveyAimAssist = prefs.surveyAimAssist ?? 'off';
    if (surveyAssistVal) {
      const deg = surveyAimAssistDeg(activeAssist);
      setText(surveyAssistVal, deg > 0 ? `${deg}° snap` : 'Off');
    }
    for (const [id, btn] of surveyAssistBtns) {
      setAttr(btn, 'aria-pressed', id === activeAssist ? 'true' : 'false');
    }
    const activeOneHanded: A11yOneHandedPreset = prefs.oneHandedPreset ?? 'standard';
    for (const [id, btn] of oneHandedBtns) {
      setAttr(btn, 'aria-pressed', id === activeOneHanded ? 'true' : 'false');
    }
    if (oneHandedHintEl) {
      const preset = A11Y_ONE_HANDED_PRESETS.find((p) => p.id === activeOneHanded);
      setText(oneHandedHintEl, preset?.hint ?? '');
    }
    if (announceText && liveEl) {
      setText(liveEl, announceText);
    }
  }

  function updatePreferences(patch: Partial<A11yPreferences>, announceText?: string): void {
    if (destroyed) return;
    prefs = normalizeA11yPreferences({ ...prefs, ...patch });
    saveA11yPreferences(readSafeStorage(win), prefs);
    syncDomAndHost(announceText);
    try {
      doc.dispatchEvent(new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, { detail: prefs }));
    } catch {
      // Isolate preference change listener failures from a11y controls.
    }
  }

  let closingDialog = false;
  function finishClosedDialog(): void {
    const target = returnFocusEl;
    returnFocusEl = null;
    if (!destroyed && target?.isConnected && typeof target.focus === 'function') {
      target.focus();
    }
  }

  function closeDialog(): void {
    if (!dialog) return;
    closingDialog = true;
    try {
      if (dialog.open || dialog.hasAttribute('open')) {
        if (typeof dialog.close === 'function' && dialog.open) {
          try {
            dialog.close();
          } catch {
            dialog.removeAttribute('open');
          }
        } else {
          dialog.removeAttribute('open');
        }
      }
    } finally {
      closingDialog = false;
    }
    finishClosedDialog();
  }

  function openDialog(): void {
    if (destroyed || !dialog) return;
    if (!dialog.open) {
      returnFocusEl = (doc.activeElement as HTMLElement | null) ?? openBtn;
      try {
        if (opts?.exitPointerLock) opts.exitPointerLock();
        else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
          doc.exitPointerLock();
        }
      } catch {
        // Ignore pointer lock exit errors when opening modal.
      }
      try {
        opts?.releaseGameInput?.();
      } catch {
        // Ignore input release errors when opening modal.
      }
      if (dialog.isConnected && typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
    }
  }

  function buildRangeRow(
    labelText: string,
    id: string,
    min: number,
    max: number,
    step: number,
    onInput: (val: number) => void,
  ): { row: HTMLElement; input: HTMLInputElement; valEl: HTMLElement } {
    const valEl = h('span', { class: 'aw-a11y-val' }, '100%');
    const labelEl = h('label', { class: 'aw-a11y-label', for: id }, labelText);
    const input = h('input', {
      id,
      type: 'range',
      class: 'aw-a11y-range',
      min: String(min),
      max: String(max),
      step: String(step),
    }) as HTMLInputElement;
    input.addEventListener('input', () => onInput(Number(input.value)));
    const row = h('div', undefined, h('div', { class: 'aw-a11y-row' }, labelEl, valEl), input);
    return { row, input, valEl };
  }

  function buildDom(): void {
    if (built) return;
    built = true;
    ownsStyle = acquireStyle(doc);

    openSpan = h('span', undefined, 'A11y · 100%') as HTMLSpanElement;
    openBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-a11y-open',
        'aria-label': 'Open Accessibility and Comfort settings',
      },
      openSpan,
    ) as HTMLButtonElement;
    openBtn.addEventListener('click', () => openDialog());

    const closeBtn = h(
      'button',
      { type: 'button', class: 'aw-a11y-close', 'aria-label': 'Close accessibility settings' },
      'Close',
    ) as HTMLButtonElement;
    closeBtn.addEventListener('click', () => closeDialog());

    const resetBtn = h(
      'button',
      { type: 'button', class: 'aw-a11y-reset', 'aria-label': 'Reset accessibility defaults' },
      'Reset',
    ) as HTMLButtonElement;
    resetBtn.addEventListener('click', () => {
      updatePreferences(DEFAULT_A11Y_PREFERENCES, 'Accessibility defaults restored.');
    });

    const uiScaleControl = buildRangeRow(
      'UI Scale (75% – 200%)',
      'aw-a11y-ui-scale',
      A11Y_UI_SCALE_MIN,
      A11Y_UI_SCALE_MAX,
      A11Y_UI_SCALE_STEP,
      (v) => {
        const s = clampA11yScale(v);
        updatePreferences({ uiScale: s }, `UI scale ${Math.round(s * 100)} percent`);
      },
    );
    uiScaleInput = uiScaleControl.input;
    uiScaleVal = uiScaleControl.valEl;

    const presetsEl = h('div', {
      class: 'aw-a11y-presets',
      role: 'group',
      'aria-label': 'UI Scale Presets',
    });
    for (const s of A11Y_SCALE_PRESETS) {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-a11y-preset',
          'data-scale': String(s),
          'aria-pressed': 'false',
        },
        `${Math.round(s * 100)}%`,
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        updatePreferences({ uiScale: s }, `UI scale ${Math.round(s * 100)} percent`);
      });
      presetBtns.set(s, btn);
      presetsEl.appendChild(btn);
    }

    const captionControl = buildRangeRow(
      'Caption Text Size',
      'aw-a11y-caption-scale',
      A11Y_CAPTION_SCALE_MIN,
      A11Y_CAPTION_SCALE_MAX,
      0.05,
      (v) => {
        const c = clampCaptionScale(v);
        updatePreferences({ captionScale: c });
      },
    );
    captionScaleInput = captionControl.input;
    captionScaleVal = captionControl.valEl;

    const togglesWrap = h('div', { class: 'aw-a11y-toggles' });
    const toggleDefs: ReadonlyArray<readonly [BooleanPrefKey, string]> = [
      ['highContrast', 'High-Contrast Scrim'],
      ['reducedMotion', 'Reduce Motion'],
      ['softenFlashes', 'Soften Flashes (< 3 Hz)'],
      ['monoAudio', 'Mono Audio Output'],
    ];
    for (const [key, label] of toggleDefs) {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-a11y-toggle',
          'data-pref': key,
          'aria-pressed': 'false',
        },
        label,
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        const nextVal = !prefs[key];
        updatePreferences({ [key]: nextVal }, `${label} ${nextVal ? 'enabled' : 'disabled'}`);
      });
      toggleBtns.set(key, btn);
      togglesWrap.appendChild(btn);
    }

    const ambCtrl = buildRangeRow('Ambience Audio Level', 'aw-a11y-amb-gain', 0, 1, 0.05, (v) =>
      updatePreferences({ ambienceGain: clampGain(v) }),
    );
    ambienceInput = ambCtrl.input;
    ambienceVal = ambCtrl.valEl;

    const effCtrl = buildRangeRow('Effects Audio Level', 'aw-a11y-eff-gain', 0, 1, 0.05, (v) =>
      updatePreferences({ effectsGain: clampGain(v) }),
    );
    effectsInput = effCtrl.input;
    effectsVal = effCtrl.valEl;

    const uiCtrl = buildRangeRow('UI Cues Audio Level', 'aw-a11y-ui-gain', 0, 1, 0.05, (v) =>
      updatePreferences({ uiGain: clampGain(v) }),
    );
    uiGainInput = uiCtrl.input;
    uiGainVal = uiCtrl.valEl;

    const motorToggleBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-a11y-toggle',
        'data-pref': 'holdToToggleInput',
        'aria-pressed': 'false',
      },
      'Toggle Sprint & Survey (instead of Hold)',
    ) as HTMLButtonElement;
    motorToggleBtn.addEventListener('click', () => {
      const nextVal = !prefs.holdToToggleInput;
      updatePreferences(
        { holdToToggleInput: nextVal },
        `Toggle sprint and survey ${nextVal ? 'enabled' : 'disabled'}`,
      );
    });
    toggleBtns.set('holdToToggleInput', motorToggleBtn);

    surveyAssistVal = h('span', { class: 'aw-a11y-val' }, 'Off');
    const surveyAssistGroup = h('div', {
      class: 'aw-a11y-presets',
      role: 'group',
      'aria-label': 'Survey Aim-Assist Snap Radius',
    });
    for (const opt of A11Y_SURVEY_AIM_ASSIST_OPTIONS) {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-a11y-preset',
          'data-survey-assist': opt.id,
          'aria-pressed': 'false',
        },
        opt.label,
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        updatePreferences({ surveyAimAssist: opt.id }, `Survey aim-assist set to ${opt.label}`);
      });
      surveyAssistBtns.set(opt.id, btn);
      surveyAssistGroup.appendChild(btn);
    }

    const oneHandedGroup = h('div', {
      class: 'aw-a11y-presets',
      role: 'group',
      'aria-label': 'One-Handed Keyboard Preset',
    });
    for (const preset of A11Y_ONE_HANDED_PRESETS) {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-a11y-preset',
          'data-one-handed': preset.id,
          'aria-pressed': 'false',
        },
        preset.label,
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        updatePreferences({ oneHandedPreset: preset.id }, `Keyboard preset set to ${preset.label}`);
      });
      oneHandedBtns.set(preset.id, btn);
      oneHandedGroup.appendChild(btn);
    }
    oneHandedHintEl = h('p', { class: 'aw-a11y-hint' }, A11Y_ONE_HANDED_PRESETS[0]?.hint ?? '');

    const motorSection = h(
      'div',
      { class: 'aw-a11y-section' },
      h('h3', { class: 'aw-a11y-section-title' }, 'Motor & Input'),
      motorToggleBtn,
      h(
        'div',
        { class: 'aw-a11y-row' },
        h('span', { class: 'aw-a11y-label' }, 'Survey Aim-Assist Snap Radius'),
        surveyAssistVal,
      ),
      surveyAssistGroup,
      h('span', { class: 'aw-a11y-label' }, 'One-Handed Keyboard Preset'),
      oneHandedGroup,
      oneHandedHintEl,
    );

    liveEl = h('div', { class: 'aw-sr-only', 'aria-live': 'polite' }, '');

    dialog = doc.createElement('dialog');
    dialog.className = 'aw-a11y-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-label', 'Accessibility and Comfort Settings');
    dialog.appendChild(
      h(
        'div',
        { class: 'aw-a11y-head' },
        h('h2', { class: 'aw-a11y-title' }, 'Accessibility & Comfort'),
        h('div', { class: 'aw-a11y-head-actions' }, resetBtn, closeBtn),
      ),
    );
    dialog.appendChild(
      h(
        'p',
        { class: 'aw-a11y-sub' },
        'UI scaling, high-contrast scrim boost, motion & flash safety, audio clarity, and motor controls.',
      ),
    );
    dialog.appendChild(h('div', { class: 'aw-a11y-section' }, uiScaleControl.row, presetsEl));
    dialog.appendChild(h('div', { class: 'aw-a11y-section' }, togglesWrap));
    dialog.appendChild(motorSection);
    dialog.appendChild(
      h(
        'div',
        { class: 'aw-a11y-section' },
        captionControl.row,
        ambCtrl.row,
        effCtrl.row,
        uiCtrl.row,
      ),
    );
    dialog.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      closeDialog();
    });
    dialog.addEventListener?.('close', () => {
      if (!closingDialog) finishClosedDialog();
    });

    host.appendChild(openBtn);
    host.appendChild(dialog);
    host.appendChild(liveEl);
  }

  function applySnapshot(detail: A11ySettingsPanelDetail): void {
    if (destroyed) return;
    active = detail.active;
    if (detail.preferences) {
      prefs = normalizeA11yPreferences({ ...prefs, ...detail.preferences });
    }
    if (!active) {
      closeDialog();
      host.hidden = true;
      return;
    }
    buildDom();
    host.hidden = false;
    syncDomAndHost();
    if (detail.openDialog === true) openDialog();
    else if (detail.openDialog === false) closeDialog();
  }

  function onSettingsEvent(ev: Event): void {
    if (destroyed || !ev || typeof ev !== 'object') return;
    const clean = normalizeA11ySettingsDetail((ev as CustomEvent).detail);
    if (!clean) return;
    applySnapshot(clean);
  }

  try {
    doc.addEventListener(A11Y_SETTINGS_EVENT, onSettingsEvent);
  } catch {
    // Ignore host document listener attachment failures.
  }
  try {
    doc.dispatchEvent(new CustomEvent(A11Y_SETTINGS_READY_EVENT));
  } catch {
    // Isolate ready handshake listener failures.
  }

  return {
    applySnapshot,
    getPreferences: () => prefs,
    render() {
      // Strictly dormant: zero per-frame DOM touches (event-driven only).
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      built = false;
      try {
        doc.removeEventListener(A11Y_SETTINGS_EVENT, onSettingsEvent);
      } catch {
        // Ignore host document listener removal failures.
      }
      closeDialog();
      host.replaceChildren();
      host.hidden = true;
      if (ownsStyle) {
        ownsStyle = false;
        releaseStyle(doc);
      }
      openBtn = null;
      openSpan = null;
      dialog = null;
      uiScaleInput = null;
      uiScaleVal = null;
      captionScaleInput = null;
      captionScaleVal = null;
      ambienceInput = null;
      ambienceVal = null;
      effectsInput = null;
      effectsVal = null;
      uiGainInput = null;
      uiGainVal = null;
      surveyAssistVal = null;
      oneHandedHintEl = null;
      liveEl = null;
      presetBtns.clear();
      toggleBtns.clear();
      surveyAssistBtns.clear();
      oneHandedBtns.clear();
      returnFocusEl = null;
    },
  };
}

const panel: Panel = {
  id: 'a11y-settings',
  area: 'bottom-left',
  order: 74,
  mount({ el, api }) {
    return mountA11ySettingsPanel(el, api);
  },
};

export default panel;
