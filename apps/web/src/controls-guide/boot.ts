// Runtime controller & WCAG 2.2 AA `<dialog>` for `?flags=controls-guide` (v2, #3752).
// Zero `innerHTML`, `#5106`-compliant CSS (zero `.aw-ui[hidden]`, `body:has(.aw-ui.aw-clean)`),
// live-adaptive across Keyboard/Trackpad, Touch, Gamepad, `arcward.a11y.v1` motor presets,
// 4 categorized hotkey sections (`Alt+Shift+0..9` + `Alt+Shift+N`), and live filter searchbox.
import { type Bindings, defaultBindings, parseBindingsPayload } from '@arcward/input';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  isAppleKeyboardPlatform,
  isCleanViewActive,
  isEditableKeyTarget,
  type KeyboardEventLike,
  type KeyboardGuardDocumentLike,
  localizeShortcutLabel,
  shouldHandlePanelEscape,
} from '../keyboard-guards.ts';
import { flagsOn } from '../skeleton/flag-helpers.ts';
import { bootFlagPlaceholders } from '../skeleton/flag-manifest.ts';
import {
  buildControlGroups,
  CONTROLS_A11Y_CHANGE_EVENT,
  CONTROLS_A11Y_STORAGE_KEY,
  CONTROLS_CUSTOM_BINDINGS_CHANGE_EVENT,
  CONTROLS_DEVICE_FILTERS,
  CONTROLS_INPUT_MODES,
  CONTROLS_OPTIONS_STORAGE_KEY,
  type ControlsA11ySnapshot,
  type ControlsDeviceFilter,
  type ControlsGuideKeyEvent,
  type ControlsInputMode,
  detectInitialInputMode,
  filterControlGroups,
  formatControlsMarkdownCheatSheet,
  formatOneHandedPresetLabel,
  hasOtherModalOpen,
  mergeControlsA11yDetail,
  readControlsA11ySnapshot,
  readControlsCustomBindings,
  shouldToggleControlsGuideKey,
} from './bindings.ts';

export const CONTROLS_GUIDE_STYLE_ID = 'aw-controls-guide-style';
export const CONTROLS_GUIDE_TRIGGER_CLASS = 'aw-cg-trigger';
export const CONTROLS_GUIDE_DIALOG_CLASS = 'aw-cg-dialog';

export const CONTROLS_GUIDE_CSS = `
button.aw-cg-trigger {
  position: fixed;
  top: max(14px, env(safe-area-inset-top, 0px));
  left: calc(50% + 132px);
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.55);
  background: #101724;
  background-color: #101724;
  color: #f4f7fc;
  font: 700 13px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  cursor: pointer;
  pointer-events: auto;
}
@media (max-width: 720px) {
  button.aw-cg-trigger {
    top: max(64px, calc(env(safe-area-inset-top, 0px) + 52px));
    left: 50%;
    transform: translateX(-50%);
    min-height: 44px;
    padding: 8px 14px;
  }
  :where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden])), body:has(.aw-sg-wrap:not([hidden]))) button.aw-cg-trigger {
    top: max(108px, calc(env(safe-area-inset-top, 0px) + 96px));
  }
  :where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])), body:has(.aw-oneill-pill:not([hidden])):has(.aw-sg-wrap:not([hidden])), body:has(.aw-first-light:not([hidden])):has(.aw-sg-wrap:not([hidden]))) button.aw-cg-trigger {
    top: max(152px, calc(env(safe-area-inset-top, 0px) + 140px));
  }
  :where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-sg-wrap:not([hidden]))) button.aw-cg-trigger {
    top: max(196px, calc(env(safe-area-inset-top, 0px) + 184px));
  }
}
button.aw-cg-trigger:hover {
  background: #1b2840;
  background-color: #1b2840;
  border-color: #baefff;
}
button.aw-cg-trigger:focus-visible,
dialog.aw-cg-dialog button:focus-visible,
dialog.aw-cg-dialog input.aw-cg-search-input:focus-visible {
  outline: 2px solid #ffc872;
  outline-offset: 2px;
}
html.aw-clean button.aw-cg-trigger,
body.aw-clean button.aw-cg-trigger,
.aw-clean button.aw-cg-trigger,
body:has(.aw-ui.aw-clean) button.aw-cg-trigger,
html.aw-clean dialog.aw-cg-dialog,
body.aw-clean dialog.aw-cg-dialog,
.aw-clean dialog.aw-cg-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-cg-dialog {
  display: none;
}
dialog.aw-cg-dialog {
  box-sizing: border-box;
  overscroll-behavior: contain;
  width: min(44rem, calc(100dvw - 2rem));
  max-height: calc(100dvh - 2.5rem);
  margin: auto;
  padding: 1rem 1.2rem;
  border-radius: 14px;
  border: 1px solid #6ba9d6;
  background: #0e1522;
  background-color: #0e1522;
  color: #f4f7fc;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 13px;
  line-height: 1.4;
  box-shadow: 0 24px 56px rgba(0, 0, 0, 0.72);
  overflow-y: auto;
}
@media (max-width: 600px) {
  dialog.aw-cg-dialog {
    width: calc(100dvw - 16px);
    max-width: calc(100dvw - 16px);
    padding: 0.78rem 0.85rem;
  }
  .aw-cg-close,
  .aw-cg-mode-btn,
  dialog.aw-cg-dialog button.aw-cg-device-filter,
  dialog.aw-cg-dialog button.aw-cg-copy-btn,
  dialog.aw-cg-dialog button.aw-cg-search-clear {
    min-height: 44px;
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-cg-dialog,
:where(body:has(.aw-toast.aw-show)) dialog.aw-cg-dialog {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-cg-dialog,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-cg-dialog {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-cg-dialog {
  max-height: calc(100dvh - 300px);
}
dialog.aw-cg-dialog::backdrop {
  background: rgba(6, 9, 14, 0.68);
}
.aw-cg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.45rem;
}
.aw-cg-title {
  margin: 0;
  min-width: 0;
  font-size: 1.15em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-cg-close {
  flex-shrink: 0;
  white-space: nowrap;
  padding: 0.35em 0.75em;
  border-radius: 7px;
  border: 1px solid #5c7094;
  background: #141c2c;
  background-color: #141c2c;
  color: #f4f7fc;
  font: 600 12px/1.2 inherit;
  cursor: pointer;
}
.aw-cg-close:hover {
  background: #1f2c44;
  background-color: #1f2c44;
  border-color: #93e5ff;
}
.aw-cg-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.85rem;
  padding-bottom: 0.65rem;
  border-bottom: 1px solid #29364e;
}
.aw-cg-modes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.aw-cg-mode-btn {
  padding: 0.36em 0.72em;
  border-radius: 7px;
  border: 1px solid #596c8c;
  background: #141c2c;
  background-color: #141c2c;
  color: #f4f7fc;
  font: 600 12px/1.2 inherit;
  cursor: pointer;
}
.aw-cg-mode-btn:hover {
  background: #1f2c44;
  background-color: #1f2c44;
  border-color: #93e5ff;
}
.aw-cg-mode-btn[aria-pressed="true"] {
  background: #2c2416;
  background-color: #2c2416;
  color: #ffe3ab;
  border-color: #ffc872;
}
.aw-cg-a11y-status {
  margin: 0;
  font-size: 12px;
  color: #cbd7ea;
}
.aw-cg-search {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  margin-bottom: 0.85rem;
  padding: 0.48rem 0.6rem;
  border-radius: 9px;
  border: 1px solid #354764;
  background: #0a101b;
  background-color: #0a101b;
}
dialog.aw-cg-dialog input.aw-cg-search-input {
  flex: 1 1 13rem;
  min-height: 32px;
  padding: 0.34rem 0.62rem;
  border-radius: 7px;
  border: 1px solid #4f6385;
  background: #141c2c;
  background-color: #141c2c;
  color: #f4f7fc;
  font: 500 12.5px/1.25 inherit;
}
dialog.aw-cg-dialog input.aw-cg-search-input::placeholder {
  color: #a9bdd8;
}
.aw-cg-search-count {
  font-size: 11.5px;
  font-weight: 600;
  color: #93e5ff;
  font-variant-numeric: tabular-nums;
}
dialog.aw-cg-dialog button.aw-cg-search-clear {
  padding: 0.32em 0.68em;
  border-radius: 7px;
  border: 1px solid #63799e;
  background: #182336;
  background-color: #182336;
  color: #f4f7fc;
  font: 600 12px/1.2 inherit;
  cursor: pointer;
}
dialog.aw-cg-dialog button.aw-cg-search-clear:hover {
  background: #23334e;
  background-color: #23334e;
  border-color: #93e5ff;
}
dialog.aw-cg-dialog button.aw-cg-search-clear[hidden],
.aw-cg-empty[hidden] {
  display: none;
}
.aw-cg-device-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem;
  flex: 1 0 100%;
  padding-top: 0.38rem;
  border-top: 1px solid #24334b;
}
.aw-cg-device-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.32rem;
}
dialog.aw-cg-dialog button.aw-cg-device-filter {
  padding: 0.28em 0.65em;
  border-radius: 999px;
  border: 1px solid #596c8c;
  background: #141c2c;
  background-color: #141c2c;
  color: #f4f7fc;
  font: 600 11.5px/1.2 inherit;
  cursor: pointer;
}
dialog.aw-cg-dialog button.aw-cg-device-filter:hover {
  background: #1f2c44;
  background-color: #1f2c44;
  border-color: #93e5ff;
}
dialog.aw-cg-dialog button.aw-cg-device-filter[aria-pressed="true"] {
  background: #075985;
  background-color: #075985;
  color: #f8fafc;
  border-color: #7dd3fc;
}
.aw-cg-copy-wrap {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
}
dialog.aw-cg-dialog button.aw-cg-copy-btn {
  padding: 0.3em 0.72em;
  border-radius: 7px;
  border: 1px solid #7dd3fc;
  background: #075985;
  background-color: #075985;
  color: #f8fafc;
  font: 600 11.5px/1.2 inherit;
  cursor: pointer;
  white-space: nowrap;
}
dialog.aw-cg-dialog button.aw-cg-copy-btn:hover {
  background: #0369a1;
  background-color: #0369a1;
  border-color: #bae6fd;
}
.aw-cg-copy-status {
  font-size: 11px;
  color: #bae6fd;
  min-height: 14px;
}
.aw-cg-empty {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.75rem 0.85rem;
  border-radius: 9px;
  border: 1px dashed #4f6385;
  background: #101724;
  background-color: #101724;
  color: #cbd7ea;
  font-size: 12.5px;
}
.aw-cg-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem;
}
@media (max-width: 660px) {
  .aw-cg-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.aw-cg-group-title {
  margin: 0 0 0.5rem;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #93e5ff;
}
.aw-cg-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.48rem;
}
.aw-cg-row {
  display: flex;
  flex-direction: column;
  gap: 0.14rem;
  padding-bottom: 0.42rem;
  border-bottom: 1px solid rgba(148, 197, 255, 0.12);
}
.aw-cg-row-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.6rem;
}
.aw-cg-action {
  font-weight: 600;
  color: #f4f7fc;
}
.aw-cg-kbd {
  display: inline-block;
  padding: 0.12em 0.48em;
  border-radius: 5px;
  border: 1px solid #4f6385;
  background: #182336;
  background-color: #182336;
  color: #ffe3ab;
  font: 600 11.5px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.aw-cg-note {
  font-size: 11.5px;
  color: #cbd7ea;
}
@media (prefers-reduced-motion: reduce) {
  button.aw-cg-trigger,
  dialog.aw-cg-dialog,
  .aw-cg-mode-btn,
  .aw-cg-close,
  dialog.aw-cg-dialog input.aw-cg-search-input,
  dialog.aw-cg-dialog button.aw-cg-search-clear,
  dialog.aw-cg-dialog button.aw-cg-device-filter,
  dialog.aw-cg-dialog button.aw-cg-copy-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  button.aw-cg-trigger,
  button.aw-cg-trigger:hover,
  button.aw-cg-trigger:focus-visible,
  .aw-cg-mode-btn,
  .aw-cg-mode-btn:hover,
  .aw-cg-mode-btn:focus-visible,
  .aw-cg-close,
  .aw-cg-close:hover,
  .aw-cg-close:focus-visible,
  dialog.aw-cg-dialog button.aw-cg-search-clear,
  dialog.aw-cg-dialog button.aw-cg-search-clear:hover,
  dialog.aw-cg-dialog button.aw-cg-search-clear:focus-visible,
  dialog.aw-cg-dialog button.aw-cg-device-filter,
  dialog.aw-cg-dialog button.aw-cg-device-filter:hover,
  dialog.aw-cg-dialog button.aw-cg-device-filter:focus-visible,
  dialog.aw-cg-dialog button.aw-cg-copy-btn,
  dialog.aw-cg-dialog button.aw-cg-copy-btn:hover,
  dialog.aw-cg-dialog button.aw-cg-copy-btn:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    background-color: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  dialog.aw-cg-dialog,
  .aw-cg-search,
  .aw-cg-empty,
  .aw-cg-kbd {
    forced-color-adjust: auto;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    box-shadow: none;
  }
  dialog.aw-cg-dialog input.aw-cg-search-input,
  dialog.aw-cg-dialog input.aw-cg-search-input:focus-visible {
    forced-color-adjust: auto;
    background: Field;
    background-color: Field;
    color: FieldText;
    border-color: FieldText;
  }
  .aw-cg-title,
  .aw-cg-a11y-status,
  .aw-cg-search-count,
  .aw-cg-copy-status,
  .aw-cg-group-title,
  .aw-cg-action,
  .aw-cg-note {
    forced-color-adjust: auto;
    color: CanvasText;
  }
  dialog.aw-cg-dialog input.aw-cg-search-input::placeholder {
    color: GrayText;
    opacity: 1;
  }
  .aw-cg-meta,
  .aw-cg-device-bar,
  .aw-cg-row {
    border-color: CanvasText;
  }
  button.aw-cg-trigger:focus-visible,
  dialog.aw-cg-dialog button:focus-visible,
  dialog.aw-cg-dialog input.aw-cg-search-input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-cg-mode-btn[aria-pressed="true"],
  .aw-cg-mode-btn[aria-pressed="true"]:hover,
  .aw-cg-mode-btn[aria-pressed="true"]:focus-visible,
  dialog.aw-cg-dialog button.aw-cg-device-filter[aria-pressed="true"],
  dialog.aw-cg-dialog button.aw-cg-device-filter[aria-pressed="true"]:hover,
  dialog.aw-cg-dialog button.aw-cg-device-filter[aria-pressed="true"]:focus-visible {
    background: Highlight;
    background-color: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

export interface AttachControlsGuideOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  readonly initialMode?: ControlsInputMode;
  readonly copyText?: (text: string) => Promise<void> | void;
  readonly mountTrigger?: boolean;
}

export interface ControlsGuideHandle {
  isOpen(): boolean;
  open(): void;
  close(): void;
  toggle(): boolean;
  getInputMode(): ControlsInputMode;
  setInputMode(mode: ControlsInputMode): void;
  getDeviceFilter(): ControlsDeviceFilter;
  setDeviceFilter(filter: ControlsDeviceFilter): void;
  getFilterQuery(): string;
  setFilterQuery(query: string): void;
  getCheatSheetMarkdown(): string;
  copyCheatSheet(): Promise<boolean>;
  getA11ySnapshot(): ControlsA11ySnapshot;
  stop(): void;
}

const controlsGuideStyleRefs = new WeakMap<Document, number>();

function acquireControlsGuideStyle(doc: Document): boolean {
  const prev = controlsGuideStyleRefs.get(doc) ?? 0;
  controlsGuideStyleRefs.set(doc, prev + 1);
  if (typeof doc.getElementById === 'function' && doc.getElementById(CONTROLS_GUIDE_STYLE_ID)) {
    return true;
  }
  if (doc.head && typeof doc.head.appendChild === 'function') {
    const nextStyle = doc.createElement('style');
    nextStyle.id = CONTROLS_GUIDE_STYLE_ID;
    nextStyle.textContent = CONTROLS_GUIDE_CSS;
    doc.head.appendChild(nextStyle);
    return true;
  }
  return true;
}

function releaseControlsGuideStyle(doc: Document | undefined): void {
  if (!doc) return;
  const prev = controlsGuideStyleRefs.get(doc) ?? 0;
  if (prev <= 1) {
    controlsGuideStyleRefs.delete(doc);
    try {
      doc.getElementById?.(CONTROLS_GUIDE_STYLE_ID)?.remove?.();
    } catch {
      // Ignore teardown errors on minimal DOM stubs.
    }
  } else {
    controlsGuideStyleRefs.set(doc, prev - 1);
  }
}

export function attachControlsGuide(
  app: App,
  opts: AttachControlsGuideOptions = {},
): ControlsGuideHandle {
  const safeOpts: AttachControlsGuideOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const mountTrigger = safeOpts.mountTrigger !== false;
  let storage = safeOpts.storage;
  if (storage === undefined) {
    try {
      storage = win?.localStorage ?? null;
    } catch {
      storage = null;
    }
  }

  let stopped = false;
  let openState = false;
  let manualModeLock = false;
  let hasLiveA11yEvent = false;
  let inputMode: ControlsInputMode = safeOpts.initialMode ?? detectInitialInputMode(win);
  let deviceFilter: ControlsDeviceFilter = 'all';
  let a11y: ControlsA11ySnapshot = readControlsA11ySnapshot(storage);
  let customBindings: Bindings | null = readControlsCustomBindings(storage);
  let filterQuery = '';
  let returnFocusEl: HTMLElement | null = null;
  let copyResetTimer: ReturnType<Window['setTimeout']> | null = null;

  let styleAcquired = false;
  let triggerBtn: HTMLButtonElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let a11yStatusEl: HTMLParagraphElement | null = null;
  let searchInputEl: HTMLInputElement | null = null;
  let searchCountEl: HTMLSpanElement | null = null;
  let searchClearBtn: HTMLButtonElement | null = null;
  let copyStatusEl: HTMLSpanElement | null = null;
  let gridEl: HTMLDivElement | null = null;
  const modeBtns = new Map<ControlsInputMode, HTMLButtonElement>();
  const deviceFilterBtns = new Map<ControlsDeviceFilter, HTMLButtonElement>();

  // app.flags includes worker defaults, but not defaultEnabled page-only tools
  // such as Photo Mode and Live Presence. Resolve descriptors, never feature boots.
  const activeFlags = flagsOn(app.flags ?? [], bootFlagPlaceholders()).map((flag) => flag.name);
  type Layout = { get(code: string): string | undefined };
  let layout: Layout | undefined;
  let requestedLayout = false;
  function getFilteredResult() {
    const mode = app.readCurrentView?.()?.mode;
    const allGroups = buildControlGroups(inputMode, a11y, customBindings, {
      flags: activeFlags,
      ...(mode && { mode }),
      ...(layout && { layout }),
      building: Boolean(doc?.querySelector?.('.aw-bld-reticle:not([hidden])')),
    });
    return filterControlGroups(allGroups, filterQuery, deviceFilter);
  }

  function renderDialogContent(): void {
    if (!dialog || !gridEl || !a11yStatusEl || !doc) return;
    for (const [id, btn] of modeBtns) {
      btn.setAttribute('aria-pressed', id === inputMode ? 'true' : 'false');
    }
    for (const [id, btn] of deviceFilterBtns) {
      btn.setAttribute('aria-pressed', id === deviceFilter ? 'true' : 'false');
    }
    const presetLabel = formatOneHandedPresetLabel(a11y.oneHandedPreset);
    const holdLabel = a11y.holdToToggleInput ? 'Toggle' : 'Hold';
    a11yStatusEl.textContent = `Preset: ${presetLabel} · Sprint/Survey: ${holdLabel}`;

    const { groups, matchedRows, totalRows } = getFilteredResult();
    const hasQuery = filterQuery.trim().length > 0;
    const hasActiveFilter = hasQuery || deviceFilter !== 'all';

    if (searchInputEl && searchInputEl.value !== filterQuery) {
      searchInputEl.value = filterQuery;
    }
    if (searchCountEl) {
      searchCountEl.textContent = hasActiveFilter
        ? `Showing ${matchedRows} of ${totalRows} controls`
        : `${totalRows} controls`;
    }
    if (searchClearBtn) {
      searchClearBtn.hidden = !hasActiveFilter;
    }

    gridEl.replaceChildren();
    if (groups.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'aw-cg-empty';
      empty.setAttribute('data-empty-filter', 'true');
      const msg = doc.createElement('span');
      msg.textContent = hasQuery
        ? `No controls match "${filterQuery.trim()}".`
        : 'No controls match the selected device filter.';
      const resetBtn = doc.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'aw-cg-search-clear';
      resetBtn.textContent = 'Clear filter';
      resetBtn.addEventListener('click', () => {
        if (stopped) return;
        deviceFilter = 'all';
        filterQuery = '';
        renderDialogContent();
        searchInputEl?.focus?.();
      });
      empty.appendChild(msg);
      empty.appendChild(resetBtn);
      gridEl.appendChild(empty);
      return;
    }

    for (const group of groups) {
      const section = doc.createElement('section');
      section.setAttribute('data-group', group.id);
      const heading = doc.createElement('h3');
      heading.className = 'aw-cg-group-title';
      heading.textContent = group.title;
      section.appendChild(heading);

      const list = doc.createElement('ul');
      list.className = 'aw-cg-list';
      for (const row of group.rows) {
        const li = doc.createElement('li');
        li.className = 'aw-cg-row';

        const top = doc.createElement('div');
        top.className = 'aw-cg-row-top';
        const actionEl = doc.createElement('span');
        actionEl.className = 'aw-cg-action';
        actionEl.textContent = row.action;
        const kbdEl = doc.createElement('kbd');
        kbdEl.className = 'aw-cg-kbd';
        kbdEl.textContent = localizeShortcutLabel(row.keys, win?.navigator);
        top.appendChild(actionEl);
        top.appendChild(kbdEl);
        li.appendChild(top);

        if (row.note) {
          const noteEl = doc.createElement('span');
          noteEl.className = 'aw-cg-note';
          noteEl.textContent = row.note;
          li.appendChild(noteEl);
        }
        list.appendChild(li);
      }
      section.appendChild(list);
      gridEl.appendChild(section);
    }
  }

  function buildUi(): void {
    if (!doc || typeof doc.createElement !== 'function') return;

    styleAcquired = acquireControlsGuideStyle(doc);

    if (!doc.body || typeof doc.body.appendChild !== 'function') return;

    if (mountTrigger) {
      const trigger = doc.createElement('button');
      trigger.type = 'button';
      trigger.className = CONTROLS_GUIDE_TRIGGER_CLASS;
      trigger.setAttribute('data-panel', 'controls-guide');
      trigger.setAttribute('aria-label', 'Open Controls Quick-Reference Guide (?)');
      trigger.setAttribute('aria-haspopup', 'dialog');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.textContent = '?';
      trigger.addEventListener('click', () => {
        if (!stopped) toggle();
      });
      doc.body.appendChild(trigger);
      triggerBtn = trigger;
    }

    const dlg = doc.createElement('dialog');
    dlg.className = CONTROLS_GUIDE_DIALOG_CLASS;
    dlg.setAttribute('aria-label', 'Controls Quick-Reference Guide');

    const head = doc.createElement('div');
    head.className = 'aw-cg-head';
    const title = doc.createElement('h2');
    title.className = 'aw-cg-title';
    title.textContent = 'Controls Quick-Reference Guide';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-cg-close';
    closeBtn.setAttribute('aria-label', 'Close Controls Guide');
    closeBtn.textContent = 'Close (Esc)';
    closeBtn.addEventListener('click', () => {
      if (!stopped) close();
    });
    head.appendChild(title);
    head.appendChild(closeBtn);

    const meta = doc.createElement('div');
    meta.className = 'aw-cg-meta';
    const modesWrap = doc.createElement('div');
    modesWrap.className = 'aw-cg-modes';
    modesWrap.setAttribute('role', 'group');
    modesWrap.setAttribute('aria-label', 'Input Device Mode');
    for (const entry of CONTROLS_INPUT_MODES) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-cg-mode-btn';
      btn.setAttribute('data-mode', entry.id);
      btn.setAttribute('aria-pressed', entry.id === inputMode ? 'true' : 'false');
      btn.textContent = entry.label;
      btn.addEventListener('click', () => {
        if (stopped) return;
        manualModeLock = true;
        setInputMode(entry.id);
      });
      modeBtns.set(entry.id, btn);
      modesWrap.appendChild(btn);
    }
    const status = doc.createElement('p');
    status.className = 'aw-cg-a11y-status';
    meta.appendChild(modesWrap);
    meta.appendChild(status);

    const searchBar = doc.createElement('div');
    searchBar.className = 'aw-cg-search';
    searchBar.setAttribute('role', 'search');
    const searchInput = doc.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'aw-cg-search-input';
    searchInput.setAttribute('role', 'searchbox');
    searchInput.setAttribute('aria-label', 'Filter controls and hotkeys');
    searchInput.placeholder = isAppleKeyboardPlatform(win?.navigator)
      ? 'Filter hotkeys, tools, O’Neill, Option+Shift…'
      : 'Filter hotkeys, tools, O’Neill, Alt+Shift…';
    searchInput.addEventListener('input', () => {
      if (!stopped) setFilterQuery(searchInput.value);
    });
    const searchCount = doc.createElement('span');
    searchCount.className = 'aw-cg-search-count';
    searchCount.setAttribute('role', 'status');
    searchCount.setAttribute('aria-live', 'polite');
    const searchClear = doc.createElement('button');
    searchClear.type = 'button';
    searchClear.className = 'aw-cg-search-clear';
    searchClear.setAttribute('aria-label', 'Clear controls filter');
    searchClear.textContent = 'Clear';
    searchClear.hidden = true;
    searchClear.addEventListener('click', () => {
      if (stopped) return;
      deviceFilter = 'all';
      filterQuery = '';
      renderDialogContent();
      searchInput.focus();
    });

    const deviceBar = doc.createElement('div');
    deviceBar.className = 'aw-cg-device-bar';
    const deviceFiltersWrap = doc.createElement('div');
    deviceFiltersWrap.className = 'aw-cg-device-filters';
    deviceFiltersWrap.setAttribute('role', 'group');
    deviceFiltersWrap.setAttribute('aria-label', 'Filter controls by input device');
    for (const f of CONTROLS_DEVICE_FILTERS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-cg-device-filter';
      btn.setAttribute('data-device-filter', f.id);
      btn.setAttribute('aria-pressed', f.id === deviceFilter ? 'true' : 'false');
      btn.textContent = f.label;
      btn.addEventListener('click', () => {
        if (stopped) return;
        setDeviceFilter(f.id);
      });
      deviceFilterBtns.set(f.id, btn);
      deviceFiltersWrap.appendChild(btn);
    }

    const copyWrap = doc.createElement('div');
    copyWrap.className = 'aw-cg-copy-wrap';
    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'aw-cg-copy-btn';
    copyBtn.setAttribute('data-action', 'copy-cheat-sheet');
    copyBtn.textContent = 'Copy Cheat Sheet';
    copyBtn.addEventListener('click', () => {
      if (!stopped) void copyCheatSheet();
    });
    const copyStatus = doc.createElement('span');
    copyStatus.className = 'aw-cg-copy-status';
    copyStatus.setAttribute('data-cg-copy-status', '');
    copyStatus.setAttribute('role', 'status');
    copyStatus.setAttribute('aria-live', 'polite');
    copyWrap.appendChild(copyBtn);
    copyWrap.appendChild(copyStatus);

    deviceBar.appendChild(deviceFiltersWrap);
    deviceBar.appendChild(copyWrap);

    searchBar.appendChild(searchInput);
    searchBar.appendChild(searchCount);
    searchBar.appendChild(searchClear);
    searchBar.appendChild(deviceBar);

    const grid = doc.createElement('div');
    grid.className = 'aw-cg-grid';

    dlg.appendChild(head);
    dlg.appendChild(meta);
    dlg.appendChild(searchBar);
    dlg.appendChild(grid);

    dlg.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      if (stopped) return;
      if (filterQuery.trim().length > 0) {
        setFilterQuery('');
        searchInput.focus();
        return;
      }
      close();
    });
    dlg.addEventListener('close', () => {
      if (stopped || !openState) return;
      syncClosedUiState();
      obs.event('controls_guide.toggle', { open: false, mode: inputMode });
    });
    dlg.addEventListener('click', (ev) => {
      if (stopped || ev.target !== dlg) return;
      if (typeof dlg.getBoundingClientRect === 'function') {
        try {
          const rect = dlg.getBoundingClientRect();
          if (rect && rect.width > 0 && rect.height > 0) {
            const me = ev as MouseEvent;
            const inside =
              me.clientX >= rect.left &&
              me.clientX <= rect.right &&
              me.clientY >= rect.top &&
              me.clientY <= rect.bottom;
            if (inside) return;
          }
        } catch {
          // Fall through on minimal DOM stubs.
        }
      }
      close();
    });

    doc.body.appendChild(dlg);
    dialog = dlg;
    a11yStatusEl = status;
    searchInputEl = searchInput;
    searchCountEl = searchCount;
    searchClearBtn = searchClear;
    copyStatusEl = copyStatus;
    gridEl = grid;
    renderDialogContent();
  }

  function restoreFocusIfVisible(): void {
    const target = returnFocusEl;
    returnFocusEl = null;
    if (isCleanViewActive(doc)) return;
    if (target?.isConnected && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // Ignore focus errors on detached or minimal DOM stubs.
      }
    }
  }

  function syncClosedUiState(): void {
    openState = false;
    if (filterQuery.length > 0) {
      filterQuery = '';
      if (searchInputEl) searchInputEl.value = '';
    }
    deviceFilter = 'all';
    triggerBtn?.setAttribute('aria-expanded', 'false');
    restoreFocusIfVisible();
  }

  function open(): void {
    if (stopped || openState) return;
    openState = true;
    if (!hasLiveA11yEvent && storage) {
      a11y = readControlsA11ySnapshot(storage);
    }
    renderDialogContent();
    returnFocusEl = (doc?.activeElement as HTMLElement | null) ?? triggerBtn;
    try {
      app.input?.releaseAll?.();
      app.exitPointerLock?.();
    } catch {
      // Ignore pointer-lock exit failures on headless/mocked environments.
    }
    if (dialog) {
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
    triggerBtn?.setAttribute('aria-expanded', 'true');
    if (!requestedLayout) {
      requestedLayout = true;
      // The API is optional and may be denied by Permissions Policy.
      const nav = win?.navigator as
        | (Navigator & { keyboard?: { getLayoutMap?(): Promise<Layout> } })
        | undefined;
      void Promise.resolve()
        .then(() => nav?.keyboard?.getLayoutMap?.())
        .then((map) => {
          if (!map || stopped) return;
          layout = map;
          if (openState) renderDialogContent();
        })
        .catch(() => undefined);
    }
    try {
      obs.event('controls_guide.toggle', { open: true, mode: inputMode });
    } catch {
      // Ignore telemetry sink throws.
    }
  }

  function close(): void {
    const isDomOpen = Boolean(dialog?.open || dialog?.hasAttribute?.('open'));
    if (!openState && !isDomOpen) return;
    syncClosedUiState();
    if (dialog) {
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
    if (!stopped) {
      try {
        obs.event('controls_guide.toggle', { open: false, mode: inputMode });
      } catch {
        // Ignore telemetry sink throws.
      }
    }
  }

  function toggle(): boolean {
    if (stopped) return false;
    if (openState) {
      close();
    } else {
      open();
    }
    return openState;
  }

  function setInputMode(mode: ControlsInputMode): void {
    if (stopped || mode === inputMode) return;
    inputMode = mode;
    renderDialogContent();
  }

  function setDeviceFilter(filter: ControlsDeviceFilter): void {
    if (stopped || filter === deviceFilter) return;
    deviceFilter = filter;
    renderDialogContent();
  }

  function setFilterQuery(query: string): void {
    if (stopped) return;
    const next = typeof query === 'string' ? query : '';
    if (next === filterQuery) return;
    filterQuery = next;
    renderDialogContent();
  }

  function getCheatSheetMarkdown(): string {
    const { groups } = getFilteredResult();
    return formatControlsMarkdownCheatSheet(groups, {
      mode: inputMode,
      a11y,
      deviceFilter,
      query: filterQuery,
    });
  }

  async function writeClipboardText(text: string): Promise<boolean> {
    if (typeof safeOpts.copyText === 'function') {
      try {
        await safeOpts.copyText(text);
        return true;
      } catch {
        return false;
      }
    }
    try {
      const clip = win?.navigator?.clipboard;
      if (clip && typeof clip.writeText === 'function') {
        await clip.writeText(text);
        return true;
      }
    } catch {
      // Fall through to execCommand('copy') fallback below.
    }
    if (doc?.body && typeof doc.execCommand === 'function') {
      const ta = doc.createElement('textarea');
      try {
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.setAttribute('aria-hidden', 'true');
        if (ta.style) {
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          ta.style.pointerEvents = 'none';
        }
        doc.body.appendChild(ta);
        ta.select?.();
        return Boolean(doc.execCommand('copy'));
      } catch {
        return false;
      } finally {
        ta.remove();
      }
    }
    return false;
  }

  function setCopyStatus(msg: string): void {
    if (!copyStatusEl) return;
    copyStatusEl.textContent = msg;
    if (copyResetTimer !== null && typeof win?.clearTimeout === 'function') {
      win.clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
    if (msg && typeof win?.setTimeout === 'function') {
      copyResetTimer = win.setTimeout(() => {
        copyResetTimer = null;
        if (!stopped && copyStatusEl) copyStatusEl.textContent = '';
      }, 2500);
      (copyResetTimer as unknown as { unref?: () => void }).unref?.();
    }
  }

  async function copyCheatSheet(): Promise<boolean> {
    if (stopped) return false;
    const md = getCheatSheetMarkdown();
    const copied = await writeClipboardText(md);
    if (stopped) return false;
    setCopyStatus(copied ? 'Copied Markdown cheat sheet' : 'Copy unavailable');
    return copied;
  }

  // Guarded document view excluding our own `<dialog>` while still letting shared
  // `shouldHandlePanelEscape` block Escape when stacked modals, Clean View, or external editables are active.
  const escapeGuardDoc: KeyboardGuardDocumentLike | undefined = doc
    ? {
        get activeElement() {
          const active = doc.activeElement;
          return active === searchInputEl ? null : active;
        },
        get documentElement() {
          return doc.documentElement;
        },
        querySelector(selector: string) {
          if (selector === 'dialog[open]' || selector === '[aria-modal="true"]:not([hidden])') {
            return hasOtherModalOpen(doc, dialog) ? ({} as Element) : null;
          }
          return typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null;
        },
      }
    : undefined;

  const isEscapeTargetedInsideOwnSearch = (ev: KeyboardEventLike): boolean =>
    Boolean(searchInputEl && ev.target === searchInputEl);

  const onKeyDown = (ev: Event): void => {
    if (stopped) return;
    const ke = ev as unknown as ControlsGuideKeyEvent & {
      preventDefault?: () => void;
      stopPropagation?: () => void;
    };
    const isCurrentlyOpen = openState || Boolean(dialog?.open || dialog?.hasAttribute?.('open'));
    if (isCurrentlyOpen && (ke.key === 'Escape' || ke.code === 'Escape')) {
      const guardedEv: KeyboardEventLike = isEscapeTargetedInsideOwnSearch(ke)
        ? {
            key: ke.key,
            code: ke.code,
            defaultPrevented: ke.defaultPrevented,
            repeat: ke.repeat,
            isComposing: ke.isComposing,
            keyCode: ke.keyCode,
            altKey: ke.altKey,
            ctrlKey: ke.ctrlKey,
            metaKey: ke.metaKey,
            shiftKey: ke.shiftKey,
            target: null,
          }
        : ke;
      if (!shouldHandlePanelEscape(guardedEv, escapeGuardDoc)) return;
      if (filterQuery.trim().length > 0) {
        ke.preventDefault?.();
        ke.stopPropagation?.();
        setFilterQuery('');
        searchInputEl?.focus?.();
        return;
      }
      ke.preventDefault?.();
      ke.stopPropagation?.();
      close();
      return;
    }
    if (!manualModeLock && inputMode !== 'keyboard' && !isEditableKeyTarget(ke, doc)) {
      setInputMode('keyboard');
    }
    if (!mountTrigger) return;
    if (!shouldToggleControlsGuideKey(ke, doc, dialog)) return;
    ke.preventDefault?.();
    toggle();
  };

  const onPointerDown = (ev: Event): void => {
    if (stopped || manualModeLock) return;
    const pe = ev as PointerEvent;
    if (pe.pointerType === 'touch' && inputMode !== 'touch') {
      setInputMode('touch');
    } else if (pe.pointerType === 'mouse' && inputMode === 'touch') {
      setInputMode('keyboard');
    }
  };

  const onGamepadConnected = (): void => {
    if (stopped || manualModeLock) return;
    setInputMode('gamepad');
  };

  const onA11yChange = (ev: Event): void => {
    if (stopped) return;
    hasLiveA11yEvent = true;
    const next = mergeControlsA11yDetail(a11y, (ev as CustomEvent<unknown>).detail);
    if (next !== a11y) {
      a11y = next;
      renderDialogContent();
    }
  };

  const onCustomBindingsChange = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ bindings?: unknown }> | undefined)?.detail;
    const rawBindings = detail && typeof detail === 'object' ? detail.bindings : undefined;
    if (rawBindings && typeof rawBindings === 'object' && !Array.isArray(rawBindings)) {
      const parsed = parseBindingsPayload({ version: 1, bindings: rawBindings }, defaultBindings);
      if (parsed.ok) {
        customBindings = parsed.bindings;
        renderDialogContent();
        return;
      }
    }
    customBindings = readControlsCustomBindings(storage);
    renderDialogContent();
  };

  const onStorage = (ev: Event): void => {
    if (stopped) return;
    const se = ev as Partial<StorageEvent>;
    if (se.key === null || se.key === undefined || se.key === CONTROLS_OPTIONS_STORAGE_KEY) {
      customBindings = readControlsCustomBindings(storage);
      renderDialogContent();
      if (se.key === CONTROLS_OPTIONS_STORAGE_KEY) return;
    }
    if (se.key !== null && se.key !== undefined && se.key !== CONTROLS_A11Y_STORAGE_KEY) return;
    const next = readControlsA11ySnapshot(storage);
    if (
      next.oneHandedPreset !== a11y.oneHandedPreset ||
      next.holdToToggleInput !== a11y.holdToToggleInput
    ) {
      a11y = next;
      renderDialogContent();
    }
  };

  const onOpenControlsGuide = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault();
    toggle();
  };

  buildUi();
  win?.addEventListener('keydown', onKeyDown, true);
  win?.addEventListener('pointerdown', onPointerDown);
  win?.addEventListener('gamepadconnected', onGamepadConnected);
  win?.addEventListener('storage', onStorage);
  win?.addEventListener(CONTROLS_CUSTOM_BINDINGS_CHANGE_EVENT, onCustomBindingsChange);
  doc?.addEventListener(CONTROLS_A11Y_CHANGE_EVENT, onA11yChange);
  doc?.addEventListener(CONTROLS_CUSTOM_BINDINGS_CHANGE_EVENT, onCustomBindingsChange);
  doc?.addEventListener('arcward:open-controls-guide', onOpenControlsGuide);

  return {
    isOpen: () => openState,
    open,
    close,
    toggle,
    getInputMode: () => inputMode,
    setInputMode,
    getDeviceFilter: () => deviceFilter,
    setDeviceFilter,
    getFilterQuery: () => filterQuery,
    setFilterQuery,
    getCheatSheetMarkdown,
    copyCheatSheet,
    getA11ySnapshot: () => ({ ...a11y }),
    stop() {
      if (stopped) return;
      stopped = true;
      if (copyResetTimer !== null && typeof win?.clearTimeout === 'function') {
        win.clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      close();
      for (const cleanup of [
        () => win?.removeEventListener('keydown', onKeyDown, true),
        () => win?.removeEventListener('pointerdown', onPointerDown),
        () => win?.removeEventListener('gamepadconnected', onGamepadConnected),
        () => win?.removeEventListener('storage', onStorage),
        () =>
          win?.removeEventListener(CONTROLS_CUSTOM_BINDINGS_CHANGE_EVENT, onCustomBindingsChange),
        () => doc?.removeEventListener(CONTROLS_A11Y_CHANGE_EVENT, onA11yChange),
        () =>
          doc?.removeEventListener(CONTROLS_CUSTOM_BINDINGS_CHANGE_EVENT, onCustomBindingsChange),
        () => doc?.removeEventListener('arcward:open-controls-guide', onOpenControlsGuide),
        () => triggerBtn?.remove(),
        () => dialog?.remove(),
        () => {
          if (styleAcquired) {
            styleAcquired = false;
            releaseControlsGuideStyle(doc);
          }
        },
      ]) {
        try {
          cleanup();
        } catch {
          // Ensure full teardown even if a listener or DOM stub throws.
        }
      }
      triggerBtn = null;
      dialog = null;
      a11yStatusEl = null;
      searchInputEl = null;
      searchCountEl = null;
      searchClearBtn = null;
      copyStatusEl = null;
      gridEl = null;
      modeBtns.clear();
      deviceFilterBtns.clear();
      returnFocusEl = null;
    },
  };
}
