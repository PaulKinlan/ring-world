// Dormant Expedition Field Journal & Ring-Scale Photo-Survey Logbook panel
// (docs/tasks/field-journal.md, #1109). Strictly `hidden`, zero DOM nodes, and zero
// per-frame work until `?flags=field-journal` activates it via `FIELD_JOURNAL_EVENT`.
import { progressiveDialogCss } from '../../dialog-motion.ts';
import type { Panel, PanelContext, PanelInstance } from '../../types.ts';
import {
  FIELD_JOURNAL_ACTION_EVENT,
  FIELD_JOURNAL_EVENT,
  FIELD_JOURNAL_READY_EVENT,
  FIELD_JOURNAL_ROW_NOTE_EVENT,
  type FieldJournalActionDetail,
  type FieldJournalPanelDetail,
  type FieldJournalRowNoteDetail,
  type FieldJournalStatus,
  formatJournalDistance,
  normalizeFieldJournalDetail,
  sanitizeJournalNote,
  UI_JOURNAL_GLYPH_LABELS,
  UI_JOURNAL_GLYPHS,
  UI_JOURNAL_KIND_LABELS,
  UI_JOURNAL_LOG_KINDS,
  UI_JOURNAL_TAG_LABELS,
  UI_JOURNAL_TAGS,
  type UiJournalBuilderGlyph,
  type UiJournalEntry,
  type UiJournalEntryKind,
  type UiJournalFieldTag,
  type UiJournalSummary,
} from './types.ts';

const STYLE_ID = 'aw-field-journal-style';
const GLYPH_DECODE_TARGET = 3;
const MAX_SELECTED_TAGS = 4;

export const FIELD_JOURNAL_CSS = `
.aw-p-field-journal {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-p-field-journal[hidden],
.aw-clean .aw-p-field-journal,
html.aw-clean .aw-p-field-journal,
body.aw-clean .aw-p-field-journal,
body:has(.aw-ui.aw-clean) .aw-p-field-journal,
.aw-ui.aw-clean .aw-p-field-journal {
  display: none;
}
.aw-ui button.aw-journal-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 11px;
  border-radius: 999px;
  border: 1px solid rgba(226, 232, 240, 0.28);
  background: rgba(15, 23, 36, var(--aw-bg-alpha, 0.88));
  color: #f8fafc;
  font: 600 12px/1.2 var(--aw-font, system-ui, sans-serif);
  cursor: pointer;
}
.aw-ui button.aw-journal-open-btn:hover,
.aw-ui button.aw-journal-open-btn:focus-visible {
  background: rgba(24, 38, 58, 0.96);
  border-color: rgba(186, 230, 253, 0.72);
  outline: 2px solid #93c5fd;
  outline-offset: 2px;
}
.aw-journal-count {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.24);
  color: #e0f2fe;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.aw-journal-kbd {
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid rgba(226, 232, 240, 0.35);
  background: rgba(2, 6, 23, 0.6);
  color: #e2e8f0;
  font: 600 10px/1.2 var(--aw-mono, ui-monospace, monospace);
}
dialog.aw-journal-dialog {
  width: min(680px, calc(100dvw - 24px));
  max-height: min(84dvh, 720px);
  padding: 16px 18px;
  border-radius: 12px;
  border: 1px solid rgba(203, 213, 225, 0.32);
  background: #0f1724;
  color: #f8fafc;
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.58);
  font: 400 13px/1.4 var(--aw-font, system-ui, sans-serif);
  pointer-events: auto;
  overflow: auto;
}
/* #3053 / #3088 HUD-yield clearance so open dialog respects active top pills & bottom captions/toast. */
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-journal-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-journal-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-journal-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-journal-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-journal-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-journal-dialog {
  max-height: calc(100dvh - 328px);
}
dialog.aw-journal-dialog::backdrop {
  background: rgba(2, 6, 23, 0.62);
}
.aw-journal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}
.aw-journal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-journal-sub {
  margin: 2px 0 0;
  font-size: 12px;
  color: #cbd5e1;
}
.aw-journal-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}
.aw-journal-stat {
  padding: 8px 10px;
  border-radius: 8px;
  background: #172336;
  border: 1px solid rgba(148, 163, 184, 0.24);
}
.aw-journal-stat-lbl {
  display: block;
  font-size: 11px;
  color: #cbd5e1;
}
.aw-journal-stat-val {
  display: block;
  font-size: 15px;
  font-weight: 700;
  color: #f8fafc;
  font-variant-numeric: tabular-nums;
}
.aw-journal-section {
  margin-bottom: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: #142033;
  border: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-journal-section-title {
  margin: 0 0 8px;
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #e2e8f0;
}
.aw-journal-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}
.aw-ui button.aw-journal-btn,
.aw-ui button.aw-journal-chip {
  padding: 5px 9px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.36);
  background: #1e2d45;
  color: #f8fafc;
  font: 600 11.5px/1.2 var(--aw-font, system-ui, sans-serif);
  cursor: pointer;
}
.aw-ui button.aw-journal-btn:hover,
.aw-ui button.aw-journal-chip:hover,
.aw-ui button.aw-journal-btn:focus-visible,
.aw-ui button.aw-journal-chip:focus-visible {
  background: #273c5c;
  border-color: #93c5fd;
  outline: 2px solid #93c5fd;
  outline-offset: 1px;
}
.aw-ui button.aw-journal-chip[aria-pressed="true"] {
  background: #0369a1;
  border-color: #7dd3fc;
  color: #ffffff;
}
.aw-ui button.aw-journal-primary {
  padding: 6px 12px;
  border-radius: 6px;
  border: 1px solid #7dd3fc;
  background: #075985;
  color: #ffffff;
  font: 700 12px/1.2 var(--aw-font, system-ui, sans-serif);
  cursor: pointer;
}
.aw-ui button.aw-journal-primary:hover,
.aw-ui button.aw-journal-primary:focus-visible {
  background: #0369a1;
  outline: 2px solid #bae6fd;
  outline-offset: 2px;
}
.aw-journal-glyphs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.aw-journal-glyph-cell {
  padding: 6px 8px;
  border-radius: 6px;
  background: #0f1724;
  border: 1px solid rgba(148, 163, 184, 0.24);
}
.aw-journal-glyph-row {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: #e2e8f0;
  margin-bottom: 4px;
}
.aw-journal-glyph-bar {
  height: 5px;
  border-radius: 999px;
  background: #1e293b;
  overflow: hidden;
}
.aw-journal-glyph-fill {
  height: 100%;
  background: #38bdf8;
}
.aw-journal-status {
  margin: 0 0 10px;
  padding: 7px 10px;
  border-radius: 6px;
  font-size: 12px;
  background: #172554;
  border: 1px solid #60a5fa;
  color: #eff6ff;
}
.aw-journal-status[data-kind="error"] {
  background: #450a0a;
  border-color: #f87171;
  color: #fef2f2;
}
.aw-journal-status[hidden] {
  display: none;
}
.aw-journal-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.aw-journal-card {
  padding: 10px 12px;
  border-radius: 8px;
  background: #172336;
  border: 1px solid rgba(148, 163, 184, 0.24);
}
.aw-journal-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}
.aw-journal-badge {
  display: inline-block;
  padding: 2px 6px;
  border-radius: 4px;
  background: #1e3a5f;
  color: #e0f2fe;
  font-size: 11px;
  font-weight: 700;
}
.aw-journal-meta {
  font-size: 11.5px;
  color: #cbd5e1;
  font-family: var(--aw-mono, ui-monospace, monospace);
}
.aw-journal-note {
  margin: 6px 0;
  font-size: 12.5px;
  line-height: 1.45;
  color: #e2e8f0;
}
.aw-journal-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 6px 0;
}
.aw-journal-tag-pill {
  padding: 1px 6px;
  border-radius: 999px;
  background: #0f1724;
  border: 1px solid rgba(148, 163, 184, 0.35);
  color: #e2e8f0;
  font-size: 11px;
}
.aw-journal-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.aw-journal-empty {
  margin: 8px 0;
  font-size: 12px;
  color: #cbd5e1;
}
${progressiveDialogCss('dialog.aw-journal-dialog', [
  { selector: '.aw-journal-card', intrinsicHeightPx: 88 },
])}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-journal-dialog,
  .aw-ui button.aw-journal-open-btn,
  .aw-ui button.aw-journal-btn,
  .aw-ui button.aw-journal-chip {
    transition: none;
    animation: none;
    scale: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-journal-dialog,
  .aw-journal-stat,
  .aw-journal-section,
  .aw-journal-glyph-cell,
  .aw-journal-card,
  .aw-journal-glyph-bar,
  .aw-journal-status,
  .aw-journal-status[data-kind="error"] {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-journal-glyph-fill {
    background: Highlight;
    forced-color-adjust: none;
  }
  .aw-ui button.aw-journal-open-btn,
  .aw-ui button.aw-journal-open-btn:hover,
  .aw-ui button.aw-journal-open-btn:focus-visible,
  .aw-ui button.aw-journal-btn,
  .aw-ui button.aw-journal-btn:hover,
  .aw-ui button.aw-journal-btn:focus-visible,
  .aw-ui button.aw-journal-chip,
  .aw-ui button.aw-journal-chip:hover,
  .aw-ui button.aw-journal-chip:focus-visible,
  .aw-ui button.aw-journal-primary,
  .aw-ui button.aw-journal-primary:hover,
  .aw-ui button.aw-journal-primary:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-journal-chip[aria-pressed="true"],
  .aw-ui button.aw-journal-chip[aria-pressed="true"]:hover,
  .aw-ui button.aw-journal-chip[aria-pressed="true"]:focus-visible {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-journal-open-btn:focus-visible,
  .aw-ui button.aw-journal-btn:focus-visible,
  .aw-ui button.aw-journal-chip:focus-visible,
  .aw-ui button.aw-journal-primary:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = FIELD_JOURNAL_CSS;

interface StyleEntry {
  style: HTMLStyleElement;
  refs: number;
}

const STYLE_REFS = new WeakMap<Document, StyleEntry>();

function acquireStyles(doc: Document): boolean {
  if (!doc || typeof doc.getElementById !== 'function') return false;
  const existing = STYLE_REFS.get(doc);
  if (existing) {
    existing.refs++;
    if (!existing.style.isConnected) {
      const parent = doc.head ?? doc.documentElement;
      parent?.append(existing.style);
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
  parent.append(style);
  STYLE_REFS.set(doc, { style, refs: 1 });
  return true;
}

function releaseStyles(doc: Document): void {
  const entry = STYLE_REFS.get(doc);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    STYLE_REFS.delete(doc);
    entry.style.remove?.();
  }
}

function isFocusableElement(value: unknown): value is HTMLElement {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as HTMLElement).focus === 'function'
  );
}

type FilterMode = 'all' | 'pinned' | UiJournalEntryKind;

export const panel: Panel = {
  id: 'field-journal',
  area: 'bottom-left',
  order: 68,

  mount(ctx: PanelContext): PanelInstance {
    const el = ctx.el;
    const doc = el.ownerDocument ?? document;
    el.hidden = true;
    el.setAttribute('aria-label', 'Expedition Field Journal');

    let active = false;
    let showTrigger = true;
    let built = false;
    let ownsStyle = false;
    let destroyed = false;
    let entries: readonly UiJournalEntry[] = [];
    let summary: UiJournalSummary | null = null;
    let status: FieldJournalStatus | null = null;

    let filterMode: FilterMode = 'all';
    let selectedLogKind: Exclude<UiJournalEntryKind, 'province' | 'lap' | 'journey'> = 'survey';
    const selectedTags: UiJournalFieldTag[] = [];
    let selectedGlyph: UiJournalBuilderGlyph | null = null;
    let pinNewEntry = false;

    let openBtn: HTMLButtonElement | null = null;
    let countSpan: HTMLSpanElement | null = null;
    let dialog: HTMLDialogElement | null = null;
    let subtitleEl: HTMLParagraphElement | null = null;
    let statTotalEl: HTMLSpanElement | null = null;
    let statProvincesEl: HTMLSpanElement | null = null;
    let statDistEl: HTMLSpanElement | null = null;
    let statGlyphsEl: HTMLSpanElement | null = null;
    let statusEl: HTMLParagraphElement | null = null;
    let glyphGridEl: HTMLDivElement | null = null;
    let listEl: HTMLUListElement | null = null;
    let emptyEl: HTMLParagraphElement | null = null;
    let kindBtns = new Map<
      Exclude<UiJournalEntryKind, 'province' | 'lap' | 'journey'>,
      HTMLButtonElement
    >();
    let tagBtns = new Map<UiJournalFieldTag, HTMLButtonElement>();
    let glyphPickBtns = new Map<UiJournalBuilderGlyph | 'none', HTMLButtonElement>();
    let filterBtns = new Map<FilterMode, HTMLButtonElement>();
    let pinToggleBtn: HTMLButtonElement | null = null;
    let returnFocusEl: HTMLElement | null = null;

    function dispatchAction(detail: FieldJournalActionDetail): void {
      if (destroyed) return;
      try {
        doc.dispatchEvent(
          new CustomEvent<FieldJournalActionDetail>(FIELD_JOURNAL_ACTION_EVENT, { detail }),
        );
      } catch {
        // Isolate action listener failures from journal dialog controls.
      }
    }

    function syncPanelVisibility(): void {
      if (openBtn) openBtn.hidden = !showTrigger;
      const dialogOpen = Boolean(dialog && (dialog.open || dialog.hasAttribute?.('open')));
      el.hidden = !active || (!showTrigger && !dialogOpen);
    }

    function openDialog(): void {
      if (destroyed || !dialog || dialog.open) return;
      el.hidden = false;
      const ae = doc.activeElement;
      returnFocusEl = isFocusableElement(ae) ? ae : openBtn;
      try {
        if (ctx.api.exitPointerLock) ctx.api.exitPointerLock();
        else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
          doc.exitPointerLock();
        }
      } catch {
        // Ignore pointer lock exit errors when opening modal.
      }
      try {
        ctx.api.releaseGameInput?.();
      } catch {
        // Ignore input release errors when opening modal.
      }
      if (typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
      renderDialogBody();
    }

    let closingProgrammatically = false;
    function restoreClosedFocus(): void {
      if (!destroyed) {
        if (isFocusableElement(returnFocusEl) && doc.contains(returnFocusEl)) {
          returnFocusEl.focus();
        } else if (showTrigger && typeof openBtn?.focus === 'function') {
          openBtn.focus();
        }
      }
      returnFocusEl = null;
      syncPanelVisibility();
    }
    function closeDialog(): void {
      if (!dialog || (!dialog.open && !dialog.hasAttribute?.('open'))) {
        returnFocusEl = null;
        syncPanelVisibility();
        return;
      }
      closingProgrammatically = true;
      try {
        if (dialog.open && typeof dialog.close === 'function') {
          try {
            dialog.close();
          } catch {
            dialog.removeAttribute('open');
          }
        } else {
          dialog.removeAttribute('open');
        }
      } finally {
        closingProgrammatically = false;
      }
      restoreClosedFocus();
    }

    function syncComposerControls(): void {
      for (const [k, btn] of kindBtns) {
        btn.setAttribute('aria-pressed', String(k === selectedLogKind));
      }
      for (const [t, btn] of tagBtns) {
        btn.setAttribute('aria-pressed', String(selectedTags.includes(t)));
      }
      for (const [g, btn] of glyphPickBtns) {
        const pressed = g === 'none' ? selectedGlyph === null : selectedGlyph === g;
        btn.setAttribute('aria-pressed', String(pressed));
      }
      if (pinToggleBtn) {
        pinToggleBtn.setAttribute('aria-pressed', String(pinNewEntry));
      }
      for (const [f, btn] of filterBtns) {
        btn.setAttribute('aria-pressed', String(f === filterMode));
      }
    }

    function renderDialogBody(): void {
      if (!built || !dialog) return;

      if (subtitleEl) {
        subtitleEl.textContent = summary
          ? `${summary.ringLabel} · Private local logbook (zero free text)`
          : 'Private local expedition logbook';
      }
      if (statTotalEl) statTotalEl.textContent = String(summary?.totalEntries ?? entries.length);
      if (statProvincesEl) statProvincesEl.textContent = String(summary?.visitedProvinceCount ?? 0);
      if (statDistEl)
        statDistEl.textContent = formatJournalDistance(summary?.distanceTraveledM ?? 0);
      if (statGlyphsEl)
        statGlyphsEl.textContent = `${summary?.decodedGlyphCount ?? 0} / ${UI_JOURNAL_GLYPHS.length}`;

      if (statusEl) {
        if (status && status.text.length > 0) {
          statusEl.hidden = false;
          statusEl.dataset.kind = status.kind;
          statusEl.textContent = status.text;
        } else {
          statusEl.hidden = true;
          statusEl.textContent = '';
        }
      }

      if (glyphGridEl) {
        glyphGridEl.replaceChildren();
        for (const glyph of UI_JOURNAL_GLYPHS) {
          const count = summary?.glyphSightings[glyph] ?? 0;
          const pct = Math.min(
            100,
            Math.round((Math.min(count, GLYPH_DECODE_TARGET) / GLYPH_DECODE_TARGET) * 100),
          );
          const cell = doc.createElement('div');
          cell.className = 'aw-journal-glyph-cell';
          cell.setAttribute(
            'aria-label',
            `${UI_JOURNAL_GLYPH_LABELS[glyph]} glyph: ${count} of ${GLYPH_DECODE_TARGET} sightings`,
          );
          const row = doc.createElement('div');
          row.className = 'aw-journal-glyph-row';
          const nameSpan = doc.createElement('span');
          nameSpan.textContent = UI_JOURNAL_GLYPH_LABELS[glyph];
          const valSpan = doc.createElement('span');
          valSpan.textContent =
            count >= GLYPH_DECODE_TARGET ? 'Decoded' : `${count}/${GLYPH_DECODE_TARGET}`;
          row.append(nameSpan, valSpan);

          const bar = doc.createElement('div');
          bar.className = 'aw-journal-glyph-bar';
          const fill = doc.createElement('div');
          fill.className = 'aw-journal-glyph-fill';
          fill.style.width = `${pct}%`;
          bar.append(fill);

          cell.append(row, bar);
          glyphGridEl.append(cell);
        }
      }

      syncComposerControls();

      if (!listEl || !emptyEl) return;
      const visible = entries.filter((entry) => {
        if (filterMode === 'all') return true;
        if (filterMode === 'pinned') return entry.pinned;
        return entry.kind === filterMode;
      });

      listEl.replaceChildren();
      emptyEl.hidden = visible.length > 0;
      for (const entry of visible) {
        const li = doc.createElement('li');
        li.className = 'aw-journal-card';
        li.dataset.entryId = entry.id;

        const head = doc.createElement('div');
        head.className = 'aw-journal-card-head';
        const badge = doc.createElement('span');
        badge.className = 'aw-journal-badge';
        badge.textContent = `${UI_JOURNAL_KIND_LABELS[entry.kind]}${entry.pinned ? ' · Pinned' : ''}`;
        const meta = doc.createElement('span');
        meta.className = 'aw-journal-meta';
        const distPart = entry.distanceM > 0 ? ` · ${formatJournalDistance(entry.distanceM)}` : '';
        const roundedElev = Number.isFinite(entry.elevationM) ? Math.round(entry.elevationM) : 0;
        const elevM = roundedElev === 0 ? 0 : roundedElev;
        meta.textContent = `${entry.addressLabel} · ${elevM} m${distPart}`;
        head.append(badge, meta);
        li.append(head);

        let noteText = entry.note ?? '';
        if (noteText.length === 0) {
          const rowNoteDetail: FieldJournalRowNoteDetail = { entry, text: '' };
          try {
            doc.dispatchEvent(
              new CustomEvent<FieldJournalRowNoteDetail>(FIELD_JOURNAL_ROW_NOTE_EVENT, {
                detail: rowNoteDetail,
              }),
            );
          } catch {
            // Isolate row-note listener failures from journal card rendering.
          }
          noteText = sanitizeJournalNote(rowNoteDetail.text);
        }
        if (noteText.length > 0) {
          const noteEl = doc.createElement('p');
          noteEl.className = 'aw-journal-note';
          noteEl.textContent = noteText;
          li.append(noteEl);
        }

        if (entry.tags.length > 0 || entry.glyph !== null) {
          const tagsWrap = doc.createElement('div');
          tagsWrap.className = 'aw-journal-tags';
          if (entry.glyph !== null) {
            const gPill = doc.createElement('span');
            gPill.className = 'aw-journal-tag-pill';
            gPill.textContent = `Glyph: ${UI_JOURNAL_GLYPH_LABELS[entry.glyph]}`;
            tagsWrap.append(gPill);
          }
          for (const t of entry.tags) {
            const pill = doc.createElement('span');
            pill.className = 'aw-journal-tag-pill';
            pill.textContent = UI_JOURNAL_TAG_LABELS[t];
            tagsWrap.append(pill);
          }
          li.append(tagsWrap);
        }

        const actions = doc.createElement('div');
        actions.className = 'aw-journal-actions';

        const mkAction = (
          actionKey: string,
          label: string,
          onClick: () => void,
        ): HTMLButtonElement => {
          const b = doc.createElement('button');
          b.type = 'button';
          b.className = 'aw-journal-btn';
          b.dataset.action = actionKey;
          b.textContent = label;
          b.addEventListener('click', onClick);
          return b;
        };

        actions.append(
          mkAction('toggle-pin', entry.pinned ? 'Unpin' : 'Pin', () =>
            dispatchAction({ action: 'toggle-pin', id: entry.id }),
          ),
          mkAction('jump', 'Jump', () => {
            dispatchAction({ action: 'jump', id: entry.id });
            closeDialog();
          }),
          mkAction('copy-link', 'Copy Link', () =>
            dispatchAction({ action: 'copy-link', id: entry.id }),
          ),
          mkAction('remove', 'Remove', () => dispatchAction({ action: 'remove', id: entry.id })),
        );

        li.append(actions);
        listEl.append(li);
      }
    }

    function buildDom(): void {
      if (built) return;
      built = true;
      ownsStyle = acquireStyles(doc);

      openBtn = doc.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'aw-journal-open-btn';
      openBtn.setAttribute('aria-label', 'Open Expedition Field Journal (J)');
      const lbl = doc.createElement('span');
      lbl.textContent = 'Journal';
      countSpan = doc.createElement('span');
      countSpan.className = 'aw-journal-count';
      countSpan.textContent = '0';
      const kbd = doc.createElement('kbd');
      kbd.className = 'aw-journal-kbd';
      kbd.textContent = 'J';
      openBtn.append(lbl, countSpan, kbd);
      openBtn.addEventListener('click', () => {
        if (destroyed) return;
        if (dialog?.open) closeDialog();
        else openDialog();
      });

      dialog = doc.createElement('dialog');
      dialog.className = 'aw-journal-dialog';
      dialog.setAttribute('closedby', 'any');
      dialog.setAttribute('aria-labelledby', 'aw-journal-heading');
      dialog.addEventListener('cancel', (e) => {
        e.preventDefault();
        if (!destroyed) closeDialog();
      });
      dialog.addEventListener?.('close', () => {
        if (!closingProgrammatically && !destroyed) restoreClosedFocus();
      });

      const head = doc.createElement('div');
      head.className = 'aw-journal-head';
      const titleBox = doc.createElement('div');
      const h2 = doc.createElement('h2');
      h2.id = 'aw-journal-heading';
      h2.className = 'aw-journal-title';
      h2.textContent = 'Expedition Field Journal';
      subtitleEl = doc.createElement('p');
      subtitleEl.className = 'aw-journal-sub';
      titleBox.append(h2, subtitleEl);

      const closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'aw-journal-btn';
      closeBtn.textContent = 'Close';
      closeBtn.setAttribute('aria-label', 'Close Expedition Field Journal');
      closeBtn.addEventListener('click', closeDialog);
      head.append(titleBox, closeBtn);
      dialog.append(head);

      // Summary metrics strip.
      const summaryRow = doc.createElement('div');
      summaryRow.className = 'aw-journal-summary';
      const mkStat = (label: string): HTMLSpanElement => {
        const box = doc.createElement('div');
        box.className = 'aw-journal-stat';
        const l = doc.createElement('span');
        l.className = 'aw-journal-stat-lbl';
        l.textContent = label;
        const v = doc.createElement('span');
        v.className = 'aw-journal-stat-val';
        v.textContent = '0';
        box.append(l, v);
        summaryRow.append(box);
        return v;
      };
      statTotalEl = mkStat('Entries');
      statProvincesEl = mkStat('Provinces');
      statDistEl = mkStat('Odometer');
      statGlyphsEl = mkStat('Glyphs');
      dialog.append(summaryRow);

      statusEl = doc.createElement('p');
      statusEl.className = 'aw-journal-status';
      statusEl.setAttribute('role', 'status');
      statusEl.hidden = true;
      dialog.append(statusEl);

      // Quick Log Observation section (closed enums only — zero free-text inputs).
      const logSec = doc.createElement('section');
      logSec.className = 'aw-journal-section';
      const logTitle = doc.createElement('h3');
      logTitle.className = 'aw-journal-section-title';
      logTitle.textContent = 'Log Field Observation Here';
      logSec.append(logTitle);

      const kindRow = doc.createElement('div');
      kindRow.className = 'aw-journal-chip-row';
      kindRow.setAttribute('role', 'group');
      kindRow.setAttribute('aria-label', 'Observation kind');
      kindBtns = new Map();
      for (const k of UI_JOURNAL_LOG_KINDS) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'aw-journal-chip';
        b.textContent = UI_JOURNAL_KIND_LABELS[k];
        b.setAttribute('aria-pressed', String(k === selectedLogKind));
        b.addEventListener('click', () => {
          if (destroyed) return;
          selectedLogKind = k;
          syncComposerControls();
        });
        kindBtns.set(k, b);
        kindRow.append(b);
      }
      logSec.append(kindRow);

      const tagRow = doc.createElement('div');
      tagRow.className = 'aw-journal-chip-row';
      tagRow.setAttribute('role', 'group');
      tagRow.setAttribute('aria-label', 'Expedition field tags (up to 4)');
      tagBtns = new Map();
      for (const t of UI_JOURNAL_TAGS) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'aw-journal-chip';
        b.textContent = UI_JOURNAL_TAG_LABELS[t];
        b.setAttribute('aria-pressed', 'false');
        b.addEventListener('click', () => {
          if (destroyed) return;
          const idx = selectedTags.indexOf(t);
          if (idx >= 0) {
            selectedTags.splice(idx, 1);
          } else if (selectedTags.length < MAX_SELECTED_TAGS) {
            selectedTags.push(t);
          }
          syncComposerControls();
        });
        tagBtns.set(t, b);
        tagRow.append(b);
      }
      logSec.append(tagRow);

      const glyphRow = doc.createElement('div');
      glyphRow.className = 'aw-journal-chip-row';
      glyphRow.setAttribute('role', 'group');
      glyphRow.setAttribute('aria-label', 'Observed builders script glyph');
      glyphPickBtns = new Map();
      const mkGlyphBtn = (id: UiJournalBuilderGlyph | 'none', text: string): void => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'aw-journal-chip';
        b.textContent = text;
        b.setAttribute('aria-pressed', String(id === 'none'));
        b.addEventListener('click', () => {
          if (destroyed) return;
          selectedGlyph = id === 'none' ? null : id;
          syncComposerControls();
        });
        glyphPickBtns.set(id, b);
        glyphRow.append(b);
      };
      mkGlyphBtn('none', 'No Glyph');
      for (const g of UI_JOURNAL_GLYPHS) {
        mkGlyphBtn(g, UI_JOURNAL_GLYPH_LABELS[g]);
      }
      logSec.append(glyphRow);

      const submitRow = doc.createElement('div');
      submitRow.className = 'aw-journal-chip-row';
      pinToggleBtn = doc.createElement('button');
      pinToggleBtn.type = 'button';
      pinToggleBtn.className = 'aw-journal-chip';
      pinToggleBtn.textContent = 'Pin Entry';
      pinToggleBtn.setAttribute('aria-pressed', 'false');
      pinToggleBtn.addEventListener('click', () => {
        if (destroyed) return;
        pinNewEntry = !pinNewEntry;
        syncComposerControls();
      });

      const logSubmitBtn = doc.createElement('button');
      logSubmitBtn.type = 'button';
      logSubmitBtn.className = 'aw-journal-primary';
      logSubmitBtn.textContent = 'Log Observation';
      logSubmitBtn.addEventListener('click', () => {
        if (destroyed) return;
        dispatchAction({
          action: 'log-entry',
          kind: selectedLogKind,
          tags: [...selectedTags],
          glyph: selectedGlyph,
          pinned: pinNewEntry,
        });
      });
      submitRow.append(pinToggleBtn, logSubmitBtn);
      logSec.append(submitRow);
      dialog.append(logSec);

      // Builders' Script Decoding section.
      const glyphSec = doc.createElement('section');
      glyphSec.className = 'aw-journal-section';
      const glyphHeading = doc.createElement('h3');
      glyphHeading.className = 'aw-journal-section-title';
      glyphHeading.textContent = "Builders' Script Decoding";
      glyphGridEl = doc.createElement('div');
      glyphGridEl.className = 'aw-journal-glyphs';
      glyphSec.append(glyphHeading, glyphGridEl);
      dialog.append(glyphSec);

      // Filter & Entries section.
      const entriesSec = doc.createElement('section');
      entriesSec.className = 'aw-journal-section';
      const entriesHeading = doc.createElement('h3');
      entriesHeading.className = 'aw-journal-section-title';
      entriesHeading.textContent = 'Survey & Discovery Log';
      entriesSec.append(entriesHeading);

      const filterRow = doc.createElement('div');
      filterRow.className = 'aw-journal-chip-row';
      filterRow.setAttribute('role', 'group');
      filterRow.setAttribute('aria-label', 'Filter journal entries');
      filterBtns = new Map();
      const filterOpts: readonly [FilterMode, string][] = [
        ['all', 'All'],
        ['pinned', 'Pinned'],
        ['province', 'Provinces'],
        ['survey', 'Surveys'],
        ['postcard', 'Photos'],
        ['landmark', 'Landmarks'],
        ['cairn', 'Cairns'],
        ['artifact', 'Artifacts'],
        ['marking', 'Markings'],
        ['lap', 'Laps'],
        ['journey', 'Journeys'],
      ];
      for (const [mode, label] of filterOpts) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'aw-journal-chip';
        b.textContent = label;
        b.setAttribute('aria-pressed', String(mode === filterMode));
        b.addEventListener('click', () => {
          if (destroyed) return;
          filterMode = mode;
          renderDialogBody();
        });
        filterBtns.set(mode, b);
        filterRow.append(b);
      }
      entriesSec.append(filterRow);

      emptyEl = doc.createElement('p');
      emptyEl.className = 'aw-journal-empty';
      emptyEl.textContent =
        'No entries match this filter yet. Explore the ring or log an observation above.';
      listEl = doc.createElement('ul');
      listEl.className = 'aw-journal-list';
      entriesSec.append(emptyEl, listEl);
      dialog.append(entriesSec);

      el.append(openBtn, dialog);
    }

    function applyDetail(detail: FieldJournalPanelDetail): void {
      if (destroyed) return;
      active = Boolean(detail.active);
      if (detail.showTrigger !== undefined) showTrigger = detail.showTrigger;
      if (!active) {
        closeDialog();
        syncPanelVisibility();
        return;
      }

      buildDom();
      if (detail.entries !== undefined) entries = detail.entries;
      if (detail.summary !== undefined) summary = detail.summary;
      if (detail.status !== undefined) status = detail.status;
      if (countSpan) {
        countSpan.textContent = String(summary?.totalEntries ?? entries.length);
      }

      if (detail.openDialog === true) {
        openDialog();
      } else if (detail.openDialog === false) {
        closeDialog();
      } else if (dialog?.open) {
        renderDialogBody();
      }
      syncPanelVisibility();
    }

    const onEvent = (ev: Event): void => {
      if (destroyed || !ev || typeof ev !== 'object') return;
      const clean = normalizeFieldJournalDetail((ev as CustomEvent<unknown>).detail);
      if (!clean) return;
      applyDetail(clean);
    };

    try {
      doc.addEventListener(FIELD_JOURNAL_EVENT, onEvent);
    } catch {
      // Ignore host document listener attachment failures.
    }
    try {
      doc.dispatchEvent(new CustomEvent(FIELD_JOURNAL_READY_EVENT));
    } catch {
      // Isolate ready handshake listener errors.
    }

    return {
      render() {
        // Strictly dormant: zero DOM touches per frame (updates are event-driven only).
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        built = false;
        entries = [];
        summary = null;
        status = null;
        try {
          doc.removeEventListener(FIELD_JOURNAL_EVENT, onEvent);
        } catch {
          // Ignore host document listener removal failures.
        }
        closeDialog();
        el.replaceChildren();
        el.hidden = true;
        if (ownsStyle) {
          ownsStyle = false;
          releaseStyles(doc);
        }
        openBtn = null;
        countSpan = null;
        dialog = null;
        subtitleEl = null;
        statTotalEl = null;
        statProvincesEl = null;
        statDistEl = null;
        statGlyphsEl = null;
        statusEl = null;
        glyphGridEl = null;
        listEl = null;
        emptyEl = null;
        kindBtns.clear();
        tagBtns.clear();
        glyphPickBtns.clear();
        filterBtns.clear();
        pinToggleBtn = null;
        returnFocusEl = null;
      },
    };
  },
};

export default panel;
