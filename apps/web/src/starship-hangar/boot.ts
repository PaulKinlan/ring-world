// Lazy-loaded `?flags=starship-hangar` Arcward Starship Hangar & Orbital Flight Deck controller (#3112).
// Single non-overlapping collapsible card + native `<dialog>` drawer, craft selector
// (Foot / Wing-Suit / Flycycle / Starship), live Mach-cone & boost-overdrive telemetry,
// orbital jump gate / shade-square / rim-spire scenic teleport bookmarks (/r/ & /w/ URLs),
// `#5106`-clean `:has()` pill yield, `@media (forced-colors: active)` specificity parity,
// WCAG 2.2 AA contrast, capture `Escape` / `<dialog>` `'close'` / Clean View `focus()` guards,
// zero `innerHTML`, and idempotent `stop()`.
import { type CraftTier, isCraftTier, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  FLIGHT_OVERDRIVE_EVENT,
  FLIGHT_OVERDRIVE_READY_EVENT,
  type FlightOverdriveHudDetail,
  type UiCraftState,
} from '@arcward/ui';
import type { App } from '../app.ts';
import { craftUiApi, readLatestCraftTelemetry, subscribeCraftTelemetry } from '../craft/bridge.ts';
import { type KeyboardGuardDocumentLike, shouldHandlePanelEscape } from '../keyboard-guards.ts';
import {
  bookmarkCategoryLabel,
  bookmarkLookRad,
  buildHangarBookmarks,
  computeHangarTelemetry,
  craftOptionForTier,
  filterHangarBookmarks,
  formatAltitudeLabel,
  formatMachLabel,
  formatOverdriveLabel,
  formatSpeedLabel,
  HANGAR_CRAFT_OPTIONS,
  isHangarCleanViewActive,
  shouldToggleStarshipHangarHotkey,
} from './model.ts';
import {
  type AttachStarshipHangarOptions,
  type HangarBookmark,
  type HangarBookmarkFilter,
  type HangarDeckState,
  type HangarEventDetail,
  type HangarTelemetrySnapshot,
  STARSHIP_HANGAR_EVENT,
  STARSHIP_HANGAR_HOTKEY_LABEL,
  type StarshipHangarController,
} from './types.ts';

const STYLE_ID = 'aw-starship-hangar-style';
const TELEMETRY_POLL_MS = 500;
const styleRefCounts = new WeakMap<Document, number>();

export const STARSHIP_HANGAR_CSS = `
.aw-hangar-host {
  position: fixed;
  left: 14px;
  top: 204px;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(264px, calc(100vw - 28px));
  box-sizing: border-box;
  border-radius: 12px;
  border: 1px solid rgba(180, 224, 255, 0.36);
  background: rgba(10, 16, 24, 0.92);
  color: #edf6ff;
  padding: 8px 10px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.44);
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 12px;
  line-height: 1.35;
}
.aw-hangar-host[data-open="true"],
.aw-hangar-host:has([data-open="true"]),
.aw-hangar-host:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
body:has(.aw-sky-patrol-hud:not([hidden])) .aw-hangar-host {
  top: 224px;
  --aw-hangar-sky-off: 20px;
}
body:has(.aw-p-controls-hint:not([hidden])) .aw-hangar-host {
  --aw-hangar-controls-off: 108px;
}
body:has(.aw-p-ring-picker:not([hidden]) [data-tour="bar"]:not([hidden])) .aw-hangar-host {
  --aw-hangar-tour-off: 120px;
}
body:has(.aw-p-ring-picker:not([hidden]) [data-orrery="panel"]:not([hidden])) .aw-hangar-host {
  --aw-hangar-orrery-off: 118px;
}
body:has(.aw-p-ring-picker:not([hidden]) > .aw-body:not([hidden])) .aw-hangar-host {
  top: min(
    calc(
      236px + var(--aw-hangar-controls-off, 0px) + var(--aw-hangar-tour-off, 0px) +
        var(--aw-hangar-orrery-off, 0px) + var(--aw-hangar-sky-off, 0px)
    ),
    calc(100dvh - 72px)
  );
}
.aw-hangar-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.aw-hangar-card-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: #edf6ff;
}
.aw-hangar-card-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.aw-hangar-card-body {
  margin-top: 7px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-hangar-card-body[hidden] {
  display: none;
}
.aw-hangar-card-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
}
.aw-hangar-metric {
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.22);
  background: #121c2a;
  padding: 4px 7px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.aw-hangar-metric-k {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #9fd0ff;
}
.aw-hangar-metric-v {
  font-size: 12px;
  font-weight: 700;
  color: #edf6ff;
  font-variant-numeric: tabular-nums;
}
.aw-hangar-badge-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.aw-hangar-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.aw-hangar-badge--active {
  border-color: #7be0c3;
  background: #7be0c3;
  color: #071620;
}
.aw-hangar-badge--warn {
  border-color: #f5c96b;
  background: #f5c96b;
  color: #071620;
}
.aw-hangar-btn {
  appearance: none;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  padding: 4px 8px;
  min-height: 28px;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.aw-hangar-btn:hover {
  background: #253852;
  border-color: rgba(186, 230, 253, 0.65);
}
.aw-hangar-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.aw-hangar-btn-primary {
  appearance: none;
  border-radius: 8px;
  border: 1px solid #38bdf8;
  background: #075985;
  color: #f8fafc;
  padding: 4px 10px;
  min-height: 28px;
  font: inherit;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
}
.aw-hangar-btn-primary:hover {
  background: #0369a1;
  border-color: #7dd3fc;
}
.aw-hangar-btn-primary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
dialog.aw-hangar-dialog {
  box-sizing: border-box;
  width: min(560px, calc(100vw - 24px));
  max-height: calc(100dvh - 36px);
  padding: 0;
  border-radius: 14px;
  border: 1px solid rgba(180, 224, 255, 0.38);
  background: #0a1018;
  color: #edf6ff;
  box-shadow: 0 22px 54px rgba(0, 0, 0, 0.68);
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 12px;
  line-height: 1.4;
  overflow: hidden;
}
dialog.aw-hangar-dialog::backdrop {
  background: rgba(4, 8, 14, 0.68);
}
.aw-hangar-dialog-inner {
  box-sizing: border-box;
  padding: 14px 16px;
  max-height: calc(100dvh - 38px);
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.aw-hangar-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.aw-hangar-dialog-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #edf6ff;
  overflow-wrap: anywhere;
}
.aw-hangar-dialog-sub {
  margin: 2px 0 0;
  font-size: 11px;
  color: #c4dcf2;
  overflow-wrap: anywhere;
}
.aw-hangar-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.aw-hangar-section-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #9fd0ff;
}
.aw-hangar-craft-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
dialog.aw-hangar-dialog button.aw-hangar-craft-btn {
  appearance: none;
  text-align: left;
  border-radius: 10px;
  border: 1px solid rgba(180, 224, 255, 0.3);
  background: #121c2a;
  color: #edf6ff;
  padding: 8px 10px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font: inherit;
}
dialog.aw-hangar-dialog button.aw-hangar-craft-btn:hover {
  background: #1b2b40;
  border-color: rgba(186, 230, 253, 0.65);
}
dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"] {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"]:hover {
  background: #0369a1;
}
.aw-hangar-craft-name {
  font-size: 12px;
  font-weight: 700;
}
.aw-hangar-craft-meta {
  font-size: 11px;
  color: #c4dcf2;
}
dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"] .aw-hangar-craft-meta {
  color: #f0f9ff;
}
.aw-hangar-telemetry-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.aw-hangar-cap-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.aw-hangar-cap-track {
  flex: 1 1 auto;
  height: 8px;
  border-radius: 999px;
  background: #182436;
  border: 1px solid rgba(180, 224, 255, 0.28);
  overflow: hidden;
}
.aw-hangar-cap-fill {
  height: 100%;
  background: #7be0c3;
  transition: width 120ms linear;
}
.aw-hangar-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
dialog.aw-hangar-dialog button.aw-hangar-filter-btn {
  appearance: none;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  padding: 4px 10px;
  min-height: 28px;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
dialog.aw-hangar-dialog button.aw-hangar-filter-btn:hover {
  background: #253852;
}
dialog.aw-hangar-dialog button.aw-hangar-filter-btn[aria-pressed="true"] {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
dialog.aw-hangar-dialog button.aw-hangar-filter-btn[aria-pressed="true"]:hover {
  background: #0369a1;
}
dialog.aw-hangar-dialog input.aw-hangar-search {
  flex: 1 1 140px;
  min-width: 120px;
  min-height: 28px;
  padding: 4px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.38);
  background: #121c2a;
  color: #edf6ff;
  font: inherit;
  font-size: 12px;
}
dialog.aw-hangar-dialog input.aw-hangar-search::placeholder {
  color: #9fb8d4;
}
.aw-hangar-bm-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.aw-hangar-bm-item {
  border-radius: 10px;
  border: 1px solid rgba(180, 224, 255, 0.22);
  background: #121c2a;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-hangar-bm-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.aw-hangar-bm-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  color: #edf6ff;
  overflow-wrap: anywhere;
}
.aw-hangar-bm-sub {
  margin: 2px 0 0;
  font-size: 11px;
  color: #c4dcf2;
  overflow-wrap: anywhere;
}
.aw-hangar-bm-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-hangar-empty {
  margin: 0;
  padding: 10px;
  border-radius: 8px;
  border: 1px dashed rgba(180, 224, 255, 0.28);
  background: #121c2a;
  color: #c4dcf2;
  text-align: center;
  font-size: 11px;
}
.aw-hangar-status {
  margin: 0;
  min-height: 16px;
  font-size: 11px;
  color: #c4dcf2;
  overflow-wrap: anywhere;
}
.aw-hangar-btn:focus-visible,
.aw-hangar-btn-primary:focus-visible,
dialog.aw-hangar-dialog button.aw-hangar-craft-btn:focus-visible,
dialog.aw-hangar-dialog button.aw-hangar-filter-btn:focus-visible,
dialog.aw-hangar-dialog input.aw-hangar-search:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
@media (max-width: 600px), (max-height: 560px) {
  dialog.aw-hangar-dialog {
    width: calc(100dvw - 16px);
    max-width: calc(100dvw - 16px);
    max-height: calc(100dvh - 140px);
  }
  .aw-hangar-dialog-inner {
    padding: 12px;
    max-height: calc(100dvh - 142px);
  }
  .aw-hangar-dialog-head {
    flex-wrap: wrap;
    align-items: flex-start;
  }
  .aw-hangar-craft-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .aw-hangar-telemetry-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .aw-hangar-btn,
  .aw-hangar-btn-primary,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn,
  dialog.aw-hangar-dialog input.aw-hangar-search {
    min-height: 36px;
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) dialog.aw-hangar-dialog {
  max-height: min(76dvh, calc(100dvh - 168px));
}
:where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) .aw-hangar-dialog-inner {
  max-height: min(76dvh, calc(100dvh - 170px));
}
@media (forced-colors: active) {
  .aw-hangar-host,
  dialog.aw-hangar-dialog,
  .aw-hangar-metric,
  .aw-hangar-bm-item,
  .aw-hangar-empty,
  .aw-hangar-cap-track,
  .aw-hangar-badge {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-hangar-card-title,
  .aw-hangar-dialog-title,
  .aw-hangar-dialog-sub,
  .aw-hangar-section-title,
  .aw-hangar-metric-k,
  .aw-hangar-metric-v,
  .aw-hangar-craft-meta,
  .aw-hangar-bm-title,
  .aw-hangar-bm-sub,
  .aw-hangar-status {
    color: CanvasText;
  }
  .aw-hangar-cap-fill {
    background: Highlight;
  }
  dialog.aw-hangar-dialog input.aw-hangar-search,
  dialog.aw-hangar-dialog input.aw-hangar-search:hover,
  dialog.aw-hangar-dialog input.aw-hangar-search:focus-visible {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid ButtonText;
  }
  dialog.aw-hangar-dialog input.aw-hangar-search::placeholder {
    color: GrayText;
  }
  .aw-hangar-btn,
  .aw-hangar-btn:hover,
  .aw-hangar-btn:focus-visible,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn:hover,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn:focus-visible,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn:hover,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-hangar-btn-primary,
  .aw-hangar-btn-primary:hover,
  .aw-hangar-btn-primary:focus-visible,
  .aw-hangar-badge--active,
  .aw-hangar-badge--warn,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"],
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"]:hover,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"]:focus-visible,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn[aria-pressed="true"],
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn[aria-pressed="true"]:hover,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn[aria-pressed="true"]:focus-visible {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border: 1px solid Highlight;
  }
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn[aria-pressed="true"] .aw-hangar-craft-meta {
    color: HighlightText;
  }
  .aw-hangar-btn:disabled,
  .aw-hangar-btn[disabled],
  .aw-hangar-btn-primary:disabled,
  .aw-hangar-btn-primary[disabled] {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-hangar-btn:focus-visible,
  .aw-hangar-btn-primary:focus-visible,
  dialog.aw-hangar-dialog button.aw-hangar-craft-btn:focus-visible,
  dialog.aw-hangar-dialog button.aw-hangar-filter-btn:focus-visible,
  dialog.aw-hangar-dialog input.aw-hangar-search:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-hangar-cap-fill {
    transition: none;
  }
}
html.aw-clean .aw-hangar-host,
body.aw-clean .aw-hangar-host,
.aw-clean .aw-hangar-host,
body:has(.aw-ui.aw-clean) .aw-hangar-host,
html.aw-clean dialog.aw-hangar-dialog,
body.aw-clean dialog.aw-hangar-dialog,
.aw-clean dialog.aw-hangar-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-hangar-dialog {
  display: none;
}
`;

function acquireStyle(doc: Document): () => void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (count === 0 && !doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STARSHIP_HANGAR_CSS;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefCounts.get(doc) ?? 0;
    if (cur <= 1) {
      styleRefCounts.delete(doc);
      doc.getElementById(STYLE_ID)?.remove();
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

function createDialogEscapeGuardDoc(
  doc: Document,
  ownDialog: HTMLDialogElement | null,
): KeyboardGuardDocumentLike {
  return {
    get activeElement() {
      return doc.activeElement;
    },
    get documentElement() {
      return doc.documentElement;
    },
    querySelector(selector: string) {
      if (selector === 'dialog[open]') {
        if (typeof doc.querySelectorAll === 'function') {
          try {
            const openDialogs = Array.from(doc.querySelectorAll('dialog[open]'));
            if (openDialogs.length === 0) return null;
            const top = openDialogs[openDialogs.length - 1];
            return top && top !== ownDialog ? top : null;
          } catch {
            // Fall through to querySelector.
          }
        }
        const found = typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null;
        return found && found !== ownDialog ? found : null;
      }
      if (selector.includes('aria-modal') && typeof doc.querySelectorAll === 'function') {
        try {
          const modals = Array.from(doc.querySelectorAll(selector));
          for (const modal of modals) {
            if (modal !== ownDialog) return modal;
          }
          return null;
        } catch {
          // Fall through to querySelector.
        }
      }
      if (typeof doc.querySelector !== 'function') return null;
      const found = doc.querySelector(selector);
      if (selector.includes('aria-modal') && found === ownDialog) return null;
      return found;
    },
  };
}

function focusTriggerIfVisible(
  doc: Document | undefined,
  win: Window | undefined,
  trigger: HTMLButtonElement | null,
): void {
  if (!doc || !trigger || isHangarCleanViewActive(doc)) return;
  if (typeof trigger.focus !== 'function' || trigger.disabled) return;
  if ('isConnected' in trigger && trigger.isConnected === false) return;
  if (typeof trigger.closest === 'function' && trigger.closest('[hidden], [inert], .aw-clean')) {
    return;
  }
  if (win && typeof win.getComputedStyle === 'function') {
    try {
      const cs = win.getComputedStyle(trigger);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
    } catch {
      // Ignore synthetic style errors in unit tests.
    }
  }
  try {
    trigger.focus();
  } catch {
    // Ignore focus restrictions on detached or test nodes.
  }
}

async function defaultCopyText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    await navigator.clipboard.writeText(text);
  }
}

interface HangarDom {
  readonly host: HTMLElement;
  readonly collapseBtn: HTMLButtonElement;
  readonly openBtn: HTMLButtonElement;
  readonly cardBody: HTMLDivElement;
  readonly cardCraftValue: HTMLSpanElement;
  readonly cardMachValue: HTMLSpanElement;
  readonly cardMachBadge: HTMLSpanElement;
  readonly cardOverdriveBadge: HTMLSpanElement;
  readonly dialog: HTMLDialogElement;
  readonly closeBtn: HTMLButtonElement;
  readonly craftButtons: ReadonlyMap<CraftTier, HTMLButtonElement>;
  readonly dlgSpeedValue: HTMLSpanElement;
  readonly dlgMachValue: HTMLSpanElement;
  readonly dlgOverdriveValue: HTMLSpanElement;
  readonly dlgAltValue: HTMLSpanElement;
  readonly dlgGLoadValue: HTMLSpanElement;
  readonly dlgHeatValue: HTMLSpanElement;
  readonly capBar: HTMLDivElement;
  readonly capFill: HTMLDivElement;
  readonly capText: HTMLSpanElement;
  readonly filterButtons: ReadonlyMap<HangarBookmarkFilter, HTMLButtonElement>;
  readonly searchInput: HTMLInputElement;
  readonly bookmarkList: HTMLUListElement;
  readonly emptyMessage: HTMLParagraphElement;
  readonly statusLine: HTMLParagraphElement;
}

const FILTER_OPTIONS: readonly { readonly id: HangarBookmarkFilter; readonly label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'orbital-gate', label: 'Orbital Gates' },
  { id: 'shade-square', label: 'Shade Squares' },
  { id: 'rim-spire', label: 'Rim Spires' },
];

export function attachStarshipHangar(
  app: App,
  opts: AttachStarshipHangarOptions = {},
): StarshipHangarController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const copyText = opts.copyText ?? defaultCopyText;

  let stopped = false;
  let open = Boolean(opts.initialOpen);
  let collapsed = opts.initialCollapsed !== false;
  let activeSpec: RingSpec | undefined = app.spec;
  let latestCraft: UiCraftState | null = readLatestCraftTelemetry(app) ?? null;
  let latestOverdrive: FlightOverdriveHudDetail | null = null;
  let selectedTier: CraftTier =
    latestCraft && isCraftTier(latestCraft.tier) ? latestCraft.tier : 'ship';
  let filter: HangarBookmarkFilter = 'all';
  let searchQuery = '';
  let lastBookmarkId: string | null = null;
  let bookmarks: readonly HangarBookmark[] = buildHangarBookmarks(
    activeSpec,
    app.address,
    app.flags,
  );
  const readViewAltM = (): number => {
    try {
      const h = app.readCurrentView?.()?.pos?.h ?? app.readLiveView?.()?.pos?.h;
      return typeof h === 'number' && Number.isFinite(h) ? h : 0;
    } catch {
      return 0;
    }
  };

  let telemetry: HangarTelemetrySnapshot = computeHangarTelemetry({
    selectedTier,
    craft: latestCraft,
    overdrive: latestOverdrive,
    viewAltM: readViewAltM(),
    spec: activeSpec,
  });

  let releaseStyle: (() => void) | null = null;
  let dom: HangarDom | null = null;

  const emitEvent = (): void => {
    if (!win || typeof win.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    const detail: HangarEventDetail = {
      open,
      collapsed,
      selectedTier,
      lastBookmarkId,
    };
    try {
      win.dispatchEvent(new CustomEvent<HangarEventDetail>(STARSHIP_HANGAR_EVENT, { detail }));
    } catch {
      // Ignore dispatch failures in restricted test environments.
    }
  };

  const setStatus = (msg: string): void => {
    if (dom) dom.statusLine.textContent = msg;
  };

  const renderBookmarks = (): void => {
    if (!dom || !doc) return;
    const filtered = filterHangarBookmarks(bookmarks, filter, searchQuery);
    dom.bookmarkList.replaceChildren();
    dom.emptyMessage.hidden = filtered.length > 0;
    for (const bm of filtered) {
      const li = doc.createElement('li');
      li.className = 'aw-hangar-bm-item';
      li.dataset.bookmarkId = bm.id;

      const top = doc.createElement('div');
      top.className = 'aw-hangar-bm-top';

      const info = doc.createElement('div');
      const title = doc.createElement('p');
      title.className = 'aw-hangar-bm-title';
      title.textContent = bm.title;
      const sub = doc.createElement('p');
      sub.className = 'aw-hangar-bm-sub';
      sub.textContent = `${bm.subtitle} · Alt ${formatAltitudeLabel(bm.altitudeM)}`;
      info.appendChild(title);
      info.appendChild(sub);

      const badge = doc.createElement('span');
      badge.className = 'aw-hangar-badge';
      badge.textContent = bookmarkCategoryLabel(bm.category);

      top.appendChild(info);
      top.appendChild(badge);
      li.appendChild(top);

      const actions = doc.createElement('div');
      actions.className = 'aw-hangar-bm-actions';

      const jumpBtn = doc.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'aw-hangar-btn-primary';
      jumpBtn.dataset.action = 'jump';
      jumpBtn.dataset.bookmarkId = bm.id;
      jumpBtn.textContent = `Jump (${craftOptionForTier(bm.recommendedTier).shortLabel})`;

      const copyRBtn = doc.createElement('button');
      copyRBtn.type = 'button';
      copyRBtn.className = 'aw-hangar-btn';
      copyRBtn.dataset.action = 'copy-r';
      copyRBtn.dataset.bookmarkId = bm.id;
      copyRBtn.textContent = 'Copy /r/';

      const copyWBtn = doc.createElement('button');
      copyWBtn.type = 'button';
      copyWBtn.className = 'aw-hangar-btn';
      copyWBtn.dataset.action = 'copy-w';
      copyWBtn.dataset.bookmarkId = bm.id;
      copyWBtn.textContent = 'Copy /w/';

      actions.appendChild(jumpBtn);
      actions.appendChild(copyRBtn);
      actions.appendChild(copyWBtn);
      li.appendChild(actions);

      dom.bookmarkList.appendChild(li);
    }
  };

  const renderState = (): void => {
    if (!dom) return;
    dom.cardBody.hidden = collapsed;
    dom.collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    dom.collapseBtn.textContent = collapsed ? 'Expand' : 'Collapse';
    dom.openBtn.setAttribute('aria-expanded', String(open));

    const opt = craftOptionForTier(selectedTier);
    dom.cardCraftValue.textContent = opt.label;
    dom.cardMachValue.textContent = formatMachLabel(telemetry.machNumber, telemetry.machRegime);
    dom.cardMachBadge.textContent = telemetry.machConeActive
      ? 'Mach Cone Active'
      : telemetry.machRegime === 'vacuum'
        ? 'Vacuum Flight'
        : 'Subsonic Hull';
    dom.cardMachBadge.className = telemetry.machConeActive
      ? 'aw-hangar-badge aw-hangar-badge--active'
      : 'aw-hangar-badge';

    dom.cardOverdriveBadge.textContent = formatOverdriveLabel(telemetry);
    dom.cardOverdriveBadge.className = telemetry.overheated
      ? 'aw-hangar-badge aw-hangar-badge--warn'
      : telemetry.overdriveTier > 0 || telemetry.boostActive
        ? 'aw-hangar-badge aw-hangar-badge--active'
        : 'aw-hangar-badge';

    for (const [tier, btn] of dom.craftButtons) {
      btn.setAttribute('aria-pressed', String(tier === selectedTier));
    }
    for (const [fId, btn] of dom.filterButtons) {
      btn.setAttribute('aria-pressed', String(fId === filter));
    }

    dom.dlgSpeedValue.textContent = formatSpeedLabel(telemetry.speedMps);
    dom.dlgMachValue.textContent = formatMachLabel(telemetry.machNumber, telemetry.machRegime);
    dom.dlgOverdriveValue.textContent = formatOverdriveLabel(telemetry);
    dom.dlgAltValue.textContent = formatAltitudeLabel(telemetry.altAglM);
    dom.dlgGLoadValue.textContent = `${telemetry.effectiveG.toFixed(2)} g`;
    dom.dlgHeatValue.textContent = `${Math.round(telemetry.heat * 100)}%`;

    const capPct = Math.round(telemetry.energy * 100);
    dom.capBar.setAttribute('aria-valuenow', String(capPct));
    dom.capFill.style.width = `${capPct}%`;
    dom.capText.textContent = `${capPct}%`;
  };

  const refreshTelemetry = (): HangarTelemetrySnapshot => {
    const viewAltM = readViewAltM();
    telemetry = computeHangarTelemetry({
      selectedTier,
      craft: latestCraft,
      overdrive: latestOverdrive,
      viewAltM,
      spec: activeSpec,
    });
    renderState();
    return telemetry;
  };

  const setCollapsed = (next: boolean): void => {
    if (stopped) return;
    const val = Boolean(next);
    if (collapsed === val) return;
    collapsed = val;
    renderState();
    emitEvent();
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const val = Boolean(next);
    if (open === val) {
      renderState();
      return;
    }
    open = val;
    if (dom) {
      if (open) {
        if (typeof app.exitPointerLock === 'function') {
          try {
            app.exitPointerLock();
          } catch {
            // Ignore pointer-lock exit errors in headless environments.
          }
        }
        if (!dom.dialog.open) {
          if (typeof dom.dialog.showModal === 'function') {
            try {
              dom.dialog.showModal();
            } catch {
              dom.dialog.setAttribute('open', '');
            }
          } else {
            dom.dialog.setAttribute('open', '');
          }
        }
      } else {
        if (dom.dialog.open) {
          if (typeof dom.dialog.close === 'function') {
            dom.dialog.close();
          } else {
            dom.dialog.removeAttribute('open');
          }
        }
        focusTriggerIfVisible(doc, win, dom.openBtn);
      }
    }
    renderState();
    emitEvent();
  };

  const selectCraftTier = (tier: CraftTier): void => {
    if (stopped || !isCraftTier(tier)) return;
    selectedTier = tier;
    const option = craftOptionForTier(tier);
    const uiApi = craftUiApi(app);
    if (typeof uiApi.setCraftTier === 'function') {
      try {
        uiApi.setCraftTier(tier);
      } catch {
        // Isolate craft bridge errors so sim fallback still fires.
      }
    }
    if (typeof app.sim?.send === 'function') {
      try {
        app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: option.launchMode });
        app.sim.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier });
      } catch {
        // Isolate detached sim channels in tests.
      }
    }
    refreshTelemetry();
    setStatus(`Active craft set to ${option.label} (${option.speedBand}).`);
    emitEvent();
    try {
      obs.event('starship-hangar.select-craft', { tier });
    } catch {
      // Isolate telemetry errors.
    }
  };

  const setFilter = (next: HangarBookmarkFilter): void => {
    if (stopped) return;
    filter = next;
    renderState();
    renderBookmarks();
  };

  const setSearchQuery = (query: string): void => {
    if (stopped) return;
    searchQuery = query;
    if (dom && dom.searchInput.value !== query) {
      dom.searchInput.value = query;
    }
    renderBookmarks();
  };

  const jumpToBookmark = (id: string): boolean => {
    if (stopped) return false;
    const bm = bookmarks.find((entry) => entry.id === id);
    if (!bm) return false;
    lastBookmarkId = bm.id;
    selectedTier = bm.recommendedTier;
    const uiApi = craftUiApi(app);
    if (typeof uiApi.setCraftTier === 'function') {
      try {
        uiApi.setCraftTier(bm.recommendedTier);
      } catch {
        // Ignore bridge errors.
      }
    }
    if (typeof app.sim?.send === 'function') {
      try {
        app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
        app.sim.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: bm.recommendedTier });
        app.sim.send({
          v: PROTOCOL_VERSION,
          type: 'teleport',
          pos: bm.pos,
          look: bookmarkLookRad(bm),
        });
      } catch {
        // Ignore detached sim channels.
      }
    }
    refreshTelemetry();
    setStatus(`Jumped to ${bm.title} (${formatAltitudeLabel(bm.altitudeM)}).`);
    emitEvent();
    try {
      obs.event('starship-hangar.jump', { bookmarkId: bm.id, category: bm.category });
    } catch {
      // Isolate telemetry errors.
    }
    return true;
  };

  const copyBookmarkUrl = async (
    id: string,
    variant: 'untouched' | 'shared',
  ): Promise<string | null> => {
    if (stopped) return null;
    const bm = bookmarks.find((entry) => entry.id === id);
    if (!bm) return null;
    const url = variant === 'shared' ? bm.sharedUrl : bm.untouchedUrl;
    try {
      await copyText(url);
      if (stopped) return null;
      setStatus(`Copied ${variant === 'shared' ? '/w/' : '/r/'} link for ${bm.title}.`);
    } catch {
      if (stopped) return null;
      setStatus(`Ready ${variant === 'shared' ? '/w/' : '/r/'} link: ${url}`);
    }
    return url;
  };

  const onNativeClose = (): void => {
    // Ignore stale queued 'close' events if the dialog has already been re-opened.
    if (stopped || !open || dom?.dialog.open) return;
    open = false;
    renderState();
    focusTriggerIfVisible(doc, win, dom?.openBtn ?? null);
    emitEvent();
  };

  const onDialogBackdropClick = (ev: MouseEvent): void => {
    if (!dom || ev.target !== dom.dialog) return;
    // Ignore synthetic keyboard-triggered clicks with (0, 0) coordinates.
    if (ev.clientX === 0 && ev.clientY === 0) return;
    const rect = dom.dialog.getBoundingClientRect();
    const outside =
      ev.clientX < rect.left ||
      ev.clientX > rect.right ||
      ev.clientY < rect.top ||
      ev.clientY > rect.bottom;
    if (outside) {
      setOpen(false);
    }
  };

  const onBookmarkListClick = (ev: Event): void => {
    const target = ev.target as HTMLElement | null;
    const btn = target?.closest?.('button[data-action]') as HTMLButtonElement | null;
    if (!btn) return;
    const action = btn.dataset.action;
    const bmId = btn.dataset.bookmarkId;
    if (!bmId) return;
    if (action === 'jump') {
      jumpToBookmark(bmId);
    } else if (action === 'copy-r') {
      void copyBookmarkUrl(bmId, 'untouched');
    } else if (action === 'copy-w') {
      void copyBookmarkUrl(bmId, 'shared');
    }
  };

  const onWindowKeyDownCapture = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (open && !isHangarCleanViewActive(doc)) {
      const guardDoc = createDialogEscapeGuardDoc(doc, dom?.dialog ?? null);
      if (shouldHandlePanelEscape(ev, guardDoc)) {
        ev.preventDefault();
        ev.stopPropagation();
        setOpen(false);
        return;
      }
    }
    if (shouldToggleStarshipHangarHotkey(ev, doc, dom?.dialog ?? null)) {
      ev.preventDefault();
      ev.stopPropagation();
      setOpen(!open);
    }
  };

  const onOverdriveEvent = (ev: Event): void => {
    if (stopped) return;
    const custom = ev as CustomEvent<FlightOverdriveHudDetail | undefined>;
    const detail = custom.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const rec = detail as unknown as Record<string, unknown>;
    if (!Object.hasOwn(rec, 'active')) return;
    latestOverdrive = detail;
    const rawTier = Object.hasOwn(rec, 'tier') ? rec.tier : undefined;
    if (rec.active === true && isCraftTier(rawTier)) {
      selectedTier = rawTier;
    }
    refreshTelemetry();
  };

  const buildDom = (): HangarDom | null => {
    if (!doc?.body) return null;
    releaseStyle = acquireStyle(doc);

    const host = doc.createElement('section');
    host.className = 'aw-hangar-host';
    host.setAttribute('aria-label', 'Starship Hangar & Orbital Flight Deck');

    const head = doc.createElement('div');
    head.className = 'aw-hangar-card-head';

    const cardTitle = doc.createElement('h2');
    cardTitle.className = 'aw-hangar-card-title';
    cardTitle.textContent = 'Starship Hangar';

    const cardActions = doc.createElement('div');
    cardActions.className = 'aw-hangar-card-actions';

    const collapseBtn = doc.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'aw-hangar-btn';
    collapseBtn.addEventListener('click', () => setCollapsed(!collapsed));

    const openBtn = doc.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'aw-hangar-btn-primary';
    openBtn.textContent = `Deck (${STARSHIP_HANGAR_HOTKEY_LABEL})`;
    openBtn.setAttribute('aria-haspopup', 'dialog');
    openBtn.addEventListener('click', () => setOpen(!open));

    cardActions.appendChild(collapseBtn);
    cardActions.appendChild(openBtn);
    head.appendChild(cardTitle);
    head.appendChild(cardActions);
    host.appendChild(head);

    const cardBody = doc.createElement('div');
    cardBody.className = 'aw-hangar-card-body';

    const cardMetrics = doc.createElement('div');
    cardMetrics.className = 'aw-hangar-card-metrics';

    const makeMetric = (label: string): { box: HTMLDivElement; value: HTMLSpanElement } => {
      const box = doc.createElement('div');
      box.className = 'aw-hangar-metric';
      const k = doc.createElement('span');
      k.className = 'aw-hangar-metric-k';
      k.textContent = label;
      const v = doc.createElement('span');
      v.className = 'aw-hangar-metric-v';
      box.appendChild(k);
      box.appendChild(v);
      return { box, value: v };
    };

    const mCraft = makeMetric('Craft');
    const mMach = makeMetric('Mach');
    cardMetrics.appendChild(mCraft.box);
    cardMetrics.appendChild(mMach.box);
    cardBody.appendChild(cardMetrics);

    const badgeRow = doc.createElement('div');
    badgeRow.className = 'aw-hangar-badge-row';
    const cardMachBadge = doc.createElement('span');
    cardMachBadge.className = 'aw-hangar-badge';
    const cardOverdriveBadge = doc.createElement('span');
    cardOverdriveBadge.className = 'aw-hangar-badge';
    badgeRow.appendChild(cardMachBadge);
    badgeRow.appendChild(cardOverdriveBadge);
    cardBody.appendChild(badgeRow);

    host.appendChild(cardBody);
    doc.body.appendChild(host);

    // Native <dialog> hangar drawer
    const dialog = doc.createElement('dialog');
    dialog.className = 'aw-hangar-dialog';
    dialog.setAttribute('aria-labelledby', 'aw-hangar-dialog-title');

    const inner = doc.createElement('div');
    inner.className = 'aw-hangar-dialog-inner';

    const dlgHead = doc.createElement('div');
    dlgHead.className = 'aw-hangar-dialog-head';
    const dlgTitles = doc.createElement('div');
    const dlgTitle = doc.createElement('h2');
    dlgTitle.id = 'aw-hangar-dialog-title';
    dlgTitle.className = 'aw-hangar-dialog-title';
    dlgTitle.textContent = 'Arcward Starship Hangar & Orbital Flight Deck';
    const dlgSub = doc.createElement('p');
    dlgSub.className = 'aw-hangar-dialog-sub';
    dlgSub.textContent = `Switch craft tiers, monitor Mach-cone & overdrive status, or jump to orbital coordinates (${STARSHIP_HANGAR_HOTKEY_LABEL}).`;
    dlgTitles.appendChild(dlgTitle);
    dlgTitles.appendChild(dlgSub);

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-hangar-btn';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => setOpen(false));
    dlgHead.appendChild(dlgTitles);
    dlgHead.appendChild(closeBtn);
    inner.appendChild(dlgHead);

    // 1. Craft selector section
    const craftSec = doc.createElement('section');
    craftSec.className = 'aw-hangar-section';
    const craftTitle = doc.createElement('h3');
    craftTitle.className = 'aw-hangar-section-title';
    craftTitle.textContent = 'Craft Selector';
    const craftGrid = doc.createElement('div');
    craftGrid.className = 'aw-hangar-craft-grid';
    craftGrid.setAttribute('role', 'group');
    craftGrid.setAttribute('aria-label', 'Craft tier selector');

    const craftButtons = new Map<CraftTier, HTMLButtonElement>();
    for (const opt of HANGAR_CRAFT_OPTIONS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-hangar-craft-btn';
      btn.dataset.craftTier = opt.tier;
      btn.setAttribute('aria-pressed', 'false');
      const nameSpan = doc.createElement('span');
      nameSpan.className = 'aw-hangar-craft-name';
      nameSpan.textContent = `${opt.label} · ${opt.speedBand}`;
      const metaSpan = doc.createElement('span');
      metaSpan.className = 'aw-hangar-craft-meta';
      metaSpan.textContent = `${opt.role} (${opt.ceilingLabel})`;
      btn.appendChild(nameSpan);
      btn.appendChild(metaSpan);
      btn.addEventListener('click', () => selectCraftTier(opt.tier));
      craftGrid.appendChild(btn);
      craftButtons.set(opt.tier, btn);
    }
    craftSec.appendChild(craftTitle);
    craftSec.appendChild(craftGrid);
    inner.appendChild(craftSec);

    // 2. Mach-cone & boost-overdrive telemetry readout
    const teleSec = doc.createElement('section');
    teleSec.className = 'aw-hangar-section';
    const teleTitle = doc.createElement('h3');
    teleTitle.className = 'aw-hangar-section-title';
    teleTitle.textContent = 'Mach-Cone & Boost Overdrive Telemetry';
    const teleGrid = doc.createElement('div');
    teleGrid.className = 'aw-hangar-telemetry-grid';
    const mSpeed = makeMetric('Speed');
    const mDlgMach = makeMetric('Mach Cone');
    const mOverdrive = makeMetric('Overdrive');
    const mAlt = makeMetric('Altitude');
    const mGLoad = makeMetric('Load');
    const mHeat = makeMetric('Thermal');
    teleGrid.appendChild(mSpeed.box);
    teleGrid.appendChild(mDlgMach.box);
    teleGrid.appendChild(mOverdrive.box);
    teleGrid.appendChild(mAlt.box);
    teleGrid.appendChild(mGLoad.box);
    teleGrid.appendChild(mHeat.box);

    const capRow = doc.createElement('div');
    capRow.className = 'aw-hangar-cap-row';
    const capLabel = doc.createElement('span');
    capLabel.className = 'aw-hangar-metric-k';
    capLabel.textContent = 'Boost Capacitor';
    const capBar = doc.createElement('div');
    capBar.className = 'aw-hangar-cap-track';
    capBar.setAttribute('role', 'progressbar');
    capBar.setAttribute('aria-label', 'Boost capacitor charge');
    capBar.setAttribute('aria-valuemin', '0');
    capBar.setAttribute('aria-valuemax', '100');
    const capFill = doc.createElement('div');
    capFill.className = 'aw-hangar-cap-fill';
    capBar.appendChild(capFill);
    const capText = doc.createElement('span');
    capText.className = 'aw-hangar-metric-v';
    capRow.appendChild(capLabel);
    capRow.appendChild(capBar);
    capRow.appendChild(capText);

    teleSec.appendChild(teleTitle);
    teleSec.appendChild(teleGrid);
    teleSec.appendChild(capRow);
    inner.appendChild(teleSec);

    // 3. Scenic orbital teleport bookmarks
    const bmSec = doc.createElement('section');
    bmSec.className = 'aw-hangar-section';
    const bmTitle = doc.createElement('h3');
    bmTitle.className = 'aw-hangar-section-title';
    bmTitle.textContent = 'Orbital & Scenic Jump Bookmarks';

    const filterBar = doc.createElement('div');
    filterBar.className = 'aw-hangar-filter-bar';
    const filterButtons = new Map<HangarBookmarkFilter, HTMLButtonElement>();
    for (const f of FILTER_OPTIONS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-hangar-filter-btn';
      btn.dataset.filter = f.id;
      btn.textContent = f.label;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => setFilter(f.id));
      filterBar.appendChild(btn);
      filterButtons.set(f.id, btn);
    }

    const searchInput = doc.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'aw-hangar-search';
    searchInput.placeholder = 'Filter orbital gates, shade squares, rim spires…';
    searchInput.setAttribute('aria-label', 'Filter scenic orbital bookmarks');
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value;
      renderBookmarks();
    });
    filterBar.appendChild(searchInput);

    const bookmarkList = doc.createElement('ul');
    bookmarkList.className = 'aw-hangar-bm-list';
    bookmarkList.addEventListener('click', onBookmarkListClick);

    const emptyMessage = doc.createElement('p');
    emptyMessage.className = 'aw-hangar-empty';
    emptyMessage.textContent = 'No matching orbital bookmarks.';
    emptyMessage.hidden = true;

    bmSec.appendChild(bmTitle);
    bmSec.appendChild(filterBar);
    bmSec.appendChild(bookmarkList);
    bmSec.appendChild(emptyMessage);
    inner.appendChild(bmSec);

    const statusLine = doc.createElement('p');
    statusLine.className = 'aw-hangar-status';
    statusLine.setAttribute('role', 'status');
    statusLine.setAttribute('aria-live', 'polite');
    inner.appendChild(statusLine);

    dialog.appendChild(inner);
    dialog.addEventListener('close', onNativeClose);
    dialog.addEventListener('click', onDialogBackdropClick);
    doc.body.appendChild(dialog);

    return {
      host,
      collapseBtn,
      openBtn,
      cardBody,
      cardCraftValue: mCraft.value,
      cardMachValue: mMach.value,
      cardMachBadge,
      cardOverdriveBadge,
      dialog,
      closeBtn,
      craftButtons,
      dlgSpeedValue: mSpeed.value,
      dlgMachValue: mDlgMach.value,
      dlgOverdriveValue: mOverdrive.value,
      dlgAltValue: mAlt.value,
      dlgGLoadValue: mGLoad.value,
      dlgHeatValue: mHeat.value,
      capBar,
      capFill,
      capText,
      filterButtons,
      searchInput,
      bookmarkList,
      emptyMessage,
      statusLine,
    };
  };

  dom = buildDom();
  renderState();
  renderBookmarks();
  if (open && dom) {
    if (typeof dom.dialog.showModal === 'function') {
      try {
        dom.dialog.showModal();
      } catch {
        dom.dialog.setAttribute('open', '');
      }
    } else {
      dom.dialog.setAttribute('open', '');
    }
  }

  const unsubCraft = subscribeCraftTelemetry(app, (nextCraft) => {
    if (stopped) return;
    latestCraft = nextCraft;
    if (isCraftTier(nextCraft.tier)) {
      selectedTier = nextCraft.tier;
    }
    refreshTelemetry();
  });

  const unsubRing =
    typeof app.onRingChange === 'function'
      ? app.onRingChange((update) => {
          if (stopped) return;
          activeSpec = update.spec;
          bookmarks = buildHangarBookmarks(activeSpec, update.address, app.flags);
          renderBookmarks();
          refreshTelemetry();
        })
      : null;

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('keydown', onWindowKeyDownCapture, true);
    win.addEventListener(FLIGHT_OVERDRIVE_EVENT, onOverdriveEvent);
    if (typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      try {
        win.dispatchEvent(new CustomEvent(FLIGHT_OVERDRIVE_READY_EVENT));
      } catch {
        // Ignore replay request errors in synthetic environments.
      }
    }
  }

  const pollTimer =
    win && typeof win.setInterval === 'function'
      ? win.setInterval(() => {
          if (!stopped) refreshTelemetry();
        }, TELEMETRY_POLL_MS)
      : null;

  const safeTeardown = (fn: () => void): void => {
    try {
      fn();
    } catch {
      // Isolate teardown errors so DOM and <style> cleanup always completes.
    }
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    if (pollTimer !== null && win && typeof win.clearInterval === 'function') {
      safeTeardown(() => win.clearInterval(pollTimer));
    }
    safeTeardown(() => unsubCraft());
    if (unsubRing) safeTeardown(() => unsubRing());
    if (win && typeof win.removeEventListener === 'function') {
      safeTeardown(() => win.removeEventListener('keydown', onWindowKeyDownCapture, true));
      safeTeardown(() => win.removeEventListener(FLIGHT_OVERDRIVE_EVENT, onOverdriveEvent));
    }
    if (dom) {
      const currentDom = dom;
      dom = null;
      safeTeardown(() => currentDom.dialog.removeEventListener('close', onNativeClose));
      safeTeardown(() => currentDom.dialog.removeEventListener('click', onDialogBackdropClick));
      safeTeardown(() => currentDom.bookmarkList.removeEventListener('click', onBookmarkListClick));
      if (currentDom.dialog.open && typeof currentDom.dialog.close === 'function') {
        safeTeardown(() => currentDom.dialog.close());
      }
      safeTeardown(() => currentDom.dialog.remove());
      safeTeardown(() => currentDom.host.remove());
    }
    open = false;
    const rel = releaseStyle;
    releaseStyle = null;
    if (rel) safeTeardown(rel);
  };

  return {
    get open() {
      return open;
    },
    get collapsed() {
      return collapsed;
    },
    get selectedTier() {
      return selectedTier;
    },
    get telemetry() {
      return telemetry;
    },
    get bookmarks() {
      return bookmarks;
    },
    setOpen,
    setCollapsed,
    selectCraftTier,
    setFilter,
    setSearchQuery,
    jumpToBookmark,
    copyBookmarkUrl,
    refreshTelemetry,
    snapshot(): HangarDeckState {
      return {
        open,
        collapsed,
        selectedTier,
        filter,
        searchQuery,
        telemetry,
        bookmarks,
        lastBookmarkId,
      };
    },
    stop,
  };
}
