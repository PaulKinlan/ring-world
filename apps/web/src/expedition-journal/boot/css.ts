import { EXPEDITION_JOURNAL_BASE_CSS } from '../journal-css.ts';
import { EXPEDITION_JOURNAL_CLEAN_VIEW_CSS } from './dom.ts';
import { STYLE_ID } from './types.ts';

const styleRefCounts = new WeakMap<Document, number>();

export const EXPEDITION_JOURNAL_CSS = `${EXPEDITION_JOURNAL_BASE_CSS}
.aw-ej-filter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 8px;
}
.aw-ej-filter-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
dialog.aw-ej-dialog button.aw-ej-filter-btn {
  appearance: none;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.3);
  background: #162435;
  color: #d8e6f5;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
dialog.aw-ej-dialog button.aw-ej-filter-btn[aria-pressed="true"] {
  border-color: #7be0c3;
  background: #7be0c3;
  color: #071620;
  font-weight: 700;
}
dialog.aw-ej-dialog button.aw-ej-filter-btn:focus-visible {
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-ej-filter-count {
  font-size: 11px;
  color: #c4dcf2;
  font-variant-numeric: tabular-nums;
}
.aw-ej-entry-list {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 180px;
  overflow-y: auto;
}
.aw-ej-entry-list[hidden] {
  display: none;
}
.aw-ej-entry-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.2);
  background: #121c2a;
}
.aw-ej-entry-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.aw-ej-entry-note {
  font-weight: 600;
  color: #edf6ff;
  word-break: break-word;
}
.aw-ej-entry-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 10px;
  color: #c4dcf2;
}
.aw-ej-entry-tag {
  padding: 1px 5px;
  border-radius: 4px;
  background: #1c2c40;
  color: #d8e6f5;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow-wrap: anywhere;
}
.aw-ej-entry-btns {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
dialog.aw-ej-dialog button.aw-ej-pin-btn,
dialog.aw-ej-dialog button.aw-ej-del-btn {
  appearance: none;
  min-width: 26px;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid rgba(180, 224, 255, 0.3);
  background: #182436;
  color: #edf6ff;
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}
dialog.aw-ej-dialog button.aw-ej-pin-btn[aria-pressed="true"] {
  border-color: #f5c96b;
  background: #f5c96b;
  color: #071620;
}
dialog.aw-ej-dialog button.aw-ej-pin-btn:focus-visible,
dialog.aw-ej-dialog button.aw-ej-del-btn:focus-visible {
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-ej-empty {
  margin: 0 0 12px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px dashed rgba(180, 224, 255, 0.24);
  background: #101925;
  font-size: 11px;
  color: #c4dcf2;
  text-align: center;
}
.aw-ej-empty[hidden] {
  display: none;
}
.aw-ej-status {
  margin: 8px 0 0;
  min-height: 16px;
  font-size: 11px;
  color: #c4dcf2;
  overflow-wrap: anywhere;
}
.aw-ej-status[data-save-warning="true"] {
  color: #f6c978;
}
${EXPEDITION_JOURNAL_CLEAN_VIEW_CSS}
:where(body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden]))) dialog.aw-ej-dialog,
:where(body:has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden]))) dialog.aw-ej-dialog {
  max-height: min(74dvh, calc(100dvh - 216px));
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty), .aw-toast.aw-show)) dialog.aw-ej-dialog {
  max-height: min(74dvh, calc(100dvh - 216px));
}
:where(body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]):not(:empty), .aw-toast.aw-show)) dialog.aw-ej-dialog,
:where(body:has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden])):has(.aw-p-audio-captions:not([hidden]):not(:empty), .aw-toast.aw-show)) dialog.aw-ej-dialog {
  max-height: min(68dvh, calc(100dvh - 260px));
}
@media (max-width: 640px) {
  .aw-ej-host {
    left: 10px;
    max-width: calc(100vw - 20px);
  }
  .aw-ej-trigger,
  .aw-ej-close,
  .aw-ej-primary,
  .aw-ej-secondary,
  dialog.aw-ej-dialog button.aw-ej-filter-btn {
    min-height: 36px;
  }
  dialog.aw-ej-dialog {
    width: calc(100dvw - 24px);
    max-width: calc(100dvw - 24px);
    padding: 12px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  dialog.aw-ej-dialog[open] {
    opacity: 1;
    transition: opacity 0.16s ease;
  }
  @starting-style {
    dialog.aw-ej-dialog[open] {
      opacity: 0.01;
    }
  }
}
@supports (content-visibility: auto) {
  .aw-ej-entry-item {
    content-visibility: auto;
    contain-intrinsic-size: auto 86px;
  }
  .aw-ej-milestone {
    content-visibility: auto;
    contain-intrinsic-size: auto 52px;
  }
}
@media (forced-colors: active) {
  dialog.aw-ej-dialog,
  .aw-ej-stat,
  .aw-ej-milestone,
  .aw-ej-entry-item,
  .aw-ej-empty,
  .aw-ej-badge,
  .aw-ej-entry-tag,
  .aw-ej-ai-summary {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-ej-title,
  .aw-ej-stat-k,
  .aw-ej-stat-v,
  .aw-ej-section-title,
  .aw-ej-ms-name,
  .aw-ej-ms-desc,
  .aw-ej-entry-note,
  .aw-ej-entry-meta,
  .aw-ej-filter-count,
  .aw-ej-status,
  .aw-ej-ai-body {
    color: inherit;
  }
  .aw-ej-badge--on {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ej-stamp-chip {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
  }
  dialog.aw-ej-dialog input.aw-ej-note-input,
  dialog.aw-ej-dialog input.aw-ej-search-input {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid ButtonText;
  }
  dialog.aw-ej-dialog input.aw-ej-note-input::placeholder,
  dialog.aw-ej-dialog input.aw-ej-search-input::placeholder {
    color: GrayText;
  }
  .aw-ej-trigger,
  .aw-ej-trigger:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-search-clear,
  dialog.aw-ej-dialog button.aw-ej-search-clear:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-filter-btn,
  dialog.aw-ej-dialog button.aw-ej-filter-btn:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-pin-btn,
  dialog.aw-ej-dialog button.aw-ej-pin-btn:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-del-btn,
  dialog.aw-ej-dialog button.aw-ej-del-btn:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-log-btn,
  dialog.aw-ej-dialog button.aw-ej-log-btn:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-copy-log-btn,
  dialog.aw-ej-dialog button.aw-ej-copy-log-btn:hover:not(:disabled),
  .aw-ej-primary,
  .aw-ej-primary:hover:not(:disabled),
  .aw-ej-secondary,
  .aw-ej-secondary:hover:not(:disabled),
  .aw-ej-close,
  .aw-ej-close:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ej-trigger:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-search-clear:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-filter-btn:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-pin-btn:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-del-btn:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-log-btn:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-copy-log-btn:hover:not(:disabled),
  .aw-ej-primary:hover:not(:disabled),
  .aw-ej-secondary:hover:not(:disabled),
  .aw-ej-close:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ej-trigger:disabled,
  .aw-ej-trigger:disabled:hover,
  dialog.aw-ej-dialog button.aw-ej-search-clear:disabled,
  dialog.aw-ej-dialog button.aw-ej-search-clear:disabled:hover,
  dialog.aw-ej-dialog button.aw-ej-filter-btn:disabled,
  dialog.aw-ej-dialog button.aw-ej-filter-btn:disabled:hover,
  dialog.aw-ej-dialog button.aw-ej-pin-btn:disabled,
  dialog.aw-ej-dialog button.aw-ej-pin-btn:disabled:hover,
  dialog.aw-ej-dialog button.aw-ej-del-btn:disabled,
  dialog.aw-ej-dialog button.aw-ej-del-btn:disabled:hover,
  dialog.aw-ej-dialog button.aw-ej-log-btn:disabled,
  dialog.aw-ej-dialog button.aw-ej-log-btn:disabled:hover,
  dialog.aw-ej-dialog button.aw-ej-copy-log-btn:disabled,
  dialog.aw-ej-dialog button.aw-ej-copy-log-btn:disabled:hover,
  .aw-ej-primary:disabled,
  .aw-ej-primary:disabled:hover,
  .aw-ej-secondary:disabled,
  .aw-ej-secondary:disabled:hover,
  .aw-ej-close:disabled,
  .aw-ej-close:disabled:hover {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  dialog.aw-ej-dialog button.aw-ej-filter-btn[aria-pressed="true"],
  dialog.aw-ej-dialog button.aw-ej-filter-btn[aria-pressed="true"]:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-filter-btn[aria-pressed="true"]:focus-visible,
  dialog.aw-ej-dialog button.aw-ej-pin-btn[aria-pressed="true"],
  dialog.aw-ej-dialog button.aw-ej-pin-btn[aria-pressed="true"]:hover:not(:disabled),
  dialog.aw-ej-dialog button.aw-ej-pin-btn[aria-pressed="true"]:focus-visible {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ej-trigger:focus-visible,
  dialog.aw-ej-dialog input.aw-ej-note-input:focus-visible,
  dialog.aw-ej-dialog input.aw-ej-search-input:focus-visible,
  dialog.aw-ej-dialog button.aw-ej-search-clear:focus-visible,
  dialog.aw-ej-dialog button.aw-ej-filter-btn:focus-visible,
  dialog.aw-ej-dialog button.aw-ej-pin-btn:focus-visible,
  dialog.aw-ej-dialog button.aw-ej-del-btn:focus-visible,
  dialog.aw-ej-dialog button.aw-ej-log-btn:focus-visible,
  dialog.aw-ej-dialog button.aw-ej-copy-log-btn:focus-visible,
  .aw-ej-primary:focus-visible,
  .aw-ej-secondary:focus-visible,
  .aw-ej-close:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-ej-dialog,
  .aw-ej-trigger,
  .aw-ej-close,
  .aw-ej-primary,
  .aw-ej-secondary,
  dialog.aw-ej-dialog button.aw-ej-search-clear,
  dialog.aw-ej-dialog button.aw-ej-filter-btn,
  dialog.aw-ej-dialog button.aw-ej-pin-btn,
  dialog.aw-ej-dialog button.aw-ej-log-btn,
  dialog.aw-ej-dialog button.aw-ej-copy-log-btn {
    transition: none;
    animation: none;
    scale: none;
  }
}
`;

export function acquireJournalStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => {};
  let owned = false;
  try {
    const prev = styleRefCounts.get(doc) ?? 0;
    styleRefCounts.set(doc, prev + 1);
    owned = true;
    const existing = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
    if (!existing) {
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = EXPEDITION_JOURNAL_CSS;
      doc.head.appendChild(style);
    }
  } catch {
    // Ignore style injection errors on minimal stubs.
  }
  return () => {
    if (!owned) return;
    owned = false;
    try {
      const next = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
      if (next === 0) {
        styleRefCounts.delete(doc);
        const el = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
        el?.remove?.();
      } else {
        styleRefCounts.set(doc, next);
      }
    } catch {
      // Ignore cleanup failures.
    }
  };
}
