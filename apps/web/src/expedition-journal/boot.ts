// Lazy-loaded Live Explorer Odometer, Journey Milestones, Auto-Stamped Field Log & Shareable Travelogue (`?flags=expedition-journal`, #3540, v2 #3927, v3).
// `#5106`-clean: zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`.
import { formatAddress } from '@arcward/address';
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  attachJournalAiSummary,
  type ChromeCapsTriggerHandle,
} from '../chrome-caps/ui-triggers.ts';
import { addressFromView } from '../world.ts';
import { createJournalLiveEventTracker, JOURNAL_LIVE_EVENTS } from './live-hooks.ts';
import {
  createEmptyExpeditionRecord,
  createJournalEntry,
  EXPEDITION_JOURNAL_EVENT,
  EXPEDITION_JOURNAL_HOTKEY,
  EXPEDITION_JOURNAL_STORAGE_KEY,
  EXPEDITION_MILESTONES,
  type ExpeditionJournalEntry,
  type ExpeditionMilestoneId,
  type ExpeditionRecord,
  filterJournalEntries,
  formatAltitudeMetric,
  formatDistanceMetric,
  formatDurationMetric,
  formatExpeditionTravelogue,
  formatJournalEntriesMarkdown,
  formatJournalGeneratorName,
  isExpeditionJournalCleanViewActive,
  JOURNAL_FILTER_MODES,
  type JournalFilterMode,
  loadJournalStore,
  MAX_JOURNAL_ENTRIES,
  mergeExpeditionRecords,
  mergeJournalEntries,
  resolveExpeditionJournalOrigin,
  resolveJournalGeneratorId,
  resolveJournalHabitatClass,
  resolveJournalStripLabel,
  ringJournalKey,
  saveJournalStore,
  shouldHandleExpeditionJournalEscape,
  shouldIgnoreExpeditionJournalHotkey,
  stepExpeditionRecord,
} from './model.ts';

const STYLE_ID = 'aw-expedition-journal-style';
const DIALOG_ID = 'aw-expedition-journal-dialog';
const SAMPLE_MS = 250;
const SAVE_DEBOUNCE_MS = 1500;
const COPY_FEEDBACK_MS = 2600;

const styleRefCounts = new WeakMap<Document, number>();

export const EXPEDITION_JOURNAL_CSS = `
.aw-ej-host {
  position: fixed;
  left: 14px;
  top: 326px;
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  color: #edf6ff;
  pointer-events: auto;
}
.aw-ej-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.42);
  background: rgba(10, 16, 24, 0.9);
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.34);
}
.aw-ej-trigger:hover,
.aw-ej-trigger:focus-visible {
  background: rgba(24, 38, 56, 0.96);
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
dialog.aw-ej-dialog {
  box-sizing: border-box;
  width: min(468px, calc(100vw - 24px));
  max-height: min(84dvh, calc(100dvh - 36px));
  margin: auto;
  padding: 14px 16px;
  border-radius: 14px;
  border: 1px solid rgba(180, 224, 255, 0.36);
  background: #0a1018;
  color: #edf6ff;
  box-shadow: 0 20px 44px rgba(0, 0, 0, 0.68);
  overflow-y: auto;
  overscroll-behavior: contain;
  font: 500 12px/1.4 system-ui, -apple-system, sans-serif;
}
dialog.aw-ej-dialog::backdrop {
  background: rgba(4, 8, 14, 0.68);
}
.aw-ej-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.aw-ej-title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: #edf6ff;
  overflow-wrap: anywhere;
}
.aw-ej-close {
  appearance: none;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  font: inherit;
  cursor: pointer;
}
.aw-ej-close:hover,
.aw-ej-close:focus-visible {
  background: #253852;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-ej-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}
.aw-ej-stat {
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid rgba(180, 224, 255, 0.2);
  background: #121c2a;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-ej-stat[hidden] {
  display: none;
}
.aw-ej-stat-k {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.aw-ej-stat-v {
  font-size: 14px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #edf6ff;
}
.aw-ej-section-title {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.aw-ej-list {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.aw-ej-milestone {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.16);
  background: #121c2a;
}
.aw-ej-ms-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.aw-ej-ms-name {
  font-weight: 600;
  color: #edf6ff;
}
.aw-ej-ms-desc {
  font-size: 11px;
  color: #c4dcf2;
}
.aw-ej-badge {
  flex: none;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: #1c2a3a;
  color: #d8e6f5;
}
.aw-ej-badge--on {
  background: #7be0c3;
  color: #071620;
}
.aw-ej-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ej-ai-summary {
  margin-top: 10px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid rgba(123, 224, 195, 0.42);
  background: rgba(16, 40, 48, 0.88);
  color: #edf6ff;
}
.aw-ej-ai-summary[hidden] {
  display: none;
}
.aw-ej-ai-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.aw-ej-ai-body {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: #dff5ee;
}
.aw-ej-primary {
  appearance: none;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid #7be0c3;
  background: #7be0c3;
  color: #071620;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.aw-ej-primary:hover,
.aw-ej-primary:focus-visible {
  background: #9ef0d8;
  outline: 2px solid #edf6ff;
  outline-offset: 2px;
}
.aw-ej-secondary {
  appearance: none;
  padding: 7px 12px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-ej-secondary:hover,
.aw-ej-secondary:focus-visible {
  background: #253852;
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
dialog.aw-ej-dialog button.aw-ej-copy-log-btn {
  appearance: none;
  padding: 7px 12px;
  border-radius: 999px;
  border: 1px solid #38bdf8;
  background: #075985;
  color: #f8fafc;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
dialog.aw-ej-dialog button.aw-ej-copy-log-btn:hover,
dialog.aw-ej-dialog button.aw-ej-copy-log-btn:focus-visible {
  background: #0369a1;
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-ej-stamp-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
}
.aw-ej-stamp-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.28);
  background: #162435;
  color: #d8e6f5;
  font-size: 10px;
  font-weight: 700;
}
.aw-ej-stamp-chip--gen {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #9fd0ff;
}
.aw-ej-stamp-chip--strip {
  color: #9ef0d8;
}
.aw-ej-stamp-chip[hidden] {
  display: none;
}
.aw-ej-entry-form {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}
dialog.aw-ej-dialog input.aw-ej-note-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #121c2a;
  color: #edf6ff;
  font: inherit;
}
dialog.aw-ej-dialog input.aw-ej-note-input::placeholder {
  color: #9fb8d4;
}
dialog.aw-ej-dialog input.aw-ej-note-input:focus-visible {
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
dialog.aw-ej-dialog button.aw-ej-log-btn {
  appearance: none;
  flex: none;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid #7be0c3;
  background: #7be0c3;
  color: #071620;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
dialog.aw-ej-dialog button.aw-ej-log-btn:hover,
dialog.aw-ej-dialog button.aw-ej-log-btn:focus-visible {
  background: #9ef0d8;
  outline: 2px solid #edf6ff;
  outline-offset: 1px;
}
.aw-ej-search-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
dialog.aw-ej-dialog input.aw-ej-search-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #121c2a;
  color: #edf6ff;
  font: inherit;
  font-size: 11px;
}
dialog.aw-ej-dialog input.aw-ej-search-input::placeholder {
  color: #9fb8d4;
}
dialog.aw-ej-dialog input.aw-ej-search-input:focus-visible {
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
dialog.aw-ej-dialog button.aw-ej-search-clear {
  appearance: none;
  flex: none;
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: #182436;
  color: #edf6ff;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
dialog.aw-ej-dialog button.aw-ej-search-clear[hidden] {
  display: none;
}
dialog.aw-ej-dialog button.aw-ej-search-clear:hover,
dialog.aw-ej-dialog button.aw-ej-search-clear:focus-visible {
  background: #253852;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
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
html.aw-clean .aw-ej-host,
body.aw-clean .aw-ej-host,
body:has(.aw-ui.aw-clean) .aw-ej-host,
.aw-clean .aw-ej-host,
html.aw-clean dialog.aw-ej-dialog,
body.aw-clean dialog.aw-ej-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-ej-dialog,
.aw-clean dialog.aw-ej-dialog {
  display: none;
}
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

export interface ExpeditionJournalController {
  readonly open: boolean;
  readonly record: ExpeditionRecord;
  readonly ringKey: string;
  readonly entries: readonly ExpeditionJournalEntry[];
  readonly filter: JournalFilterMode;
  readonly searchQuery: string;
  setOpen(open: boolean): void;
  sampleNow(nowMs?: number): ExpeditionRecord;
  addEntry(note?: string, nowMs?: number): ExpeditionJournalEntry | null;
  togglePin(id: string): boolean;
  removeEntry(id: string): boolean;
  setFilter(filter: JournalFilterMode): void;
  setSearchQuery(query: string): void;
  getMarkdownLogText(): string;
  copyTravelogue(): Promise<string | null>;
  copyMarkdownLog(): Promise<string | null>;
  resetRecord(): void;
  stop(): void;
}

export interface AttachExpeditionJournalOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Storage | null;
  readonly sampleMs?: number;
  readonly copyText?: (text: string) => Promise<void>;
  readonly now?: () => number;
  readonly mountTrigger?: boolean;
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate DOM, storage, or listener errors cleanly.
  }
}

function acquireStyle(doc: Document): () => void {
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

function readPoseSample(app: App): {
  pos: RingPos;
  mode: string;
  timeS: number;
  look: [number, number];
} {
  try {
    const cur = app?.readCurrentView?.();
    const live = app?.readLiveView?.();
    const pos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const mode = typeof cur?.mode === 'string' ? cur.mode : 'walk';
    const timeS = typeof cur?.timeS === 'number' && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    const rawLook = live?.look ?? cur?.look;
    const look: [number, number] =
      Array.isArray(rawLook) && rawLook.length >= 2 ? [rawLook[0], rawLook[1]] : [0, 0];
    return { pos, mode, timeS, look };
  } catch {
    return { pos: { ts0: 0, s: 0, u: 0, h: 0 }, mode: 'walk', timeS: 0, look: [0, 0] };
  }
}

interface JournalDom {
  readonly host: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly dialog: HTMLDialogElement;
  readonly stampGenEl: HTMLElement;
  readonly stampHabitatEl: HTMLElement;
  readonly stampStripEl: HTMLElement;
  readonly walkEl: HTMLElement;
  readonly flightEl: HTMLElement;
  readonly altEl: HTMLElement;
  readonly speedEl: HTMLElement;
  readonly timeEl: HTMLElement;
  readonly gravCard: HTMLElement;
  readonly gravEl: HTMLElement;
  readonly noteInput: HTMLInputElement;
  readonly searchInput: HTMLInputElement;
  readonly searchClearBtn: HTMLButtonElement;
  readonly filterButtons: Map<JournalFilterMode, HTMLButtonElement>;
  readonly filterCountEl: HTMLElement;
  readonly entryListEl: HTMLElement;
  readonly entryEmptyEl: HTMLElement;
  readonly copyLogBtn: HTMLButtonElement;
  readonly actionsEl: HTMLElement;
  readonly milestoneBadges: Map<ExpeditionMilestoneId, HTMLElement>;
  readonly statusEl: HTMLElement;
  readonly remove: () => void;
}

function mountJournalDom(
  doc: Document,
  handlers: {
    mountTrigger?: boolean;
    onToggleOpen: () => void;
    onClose: () => void;
    onCopy: () => void;
    onCopyMarkdownLog: () => void;
    onReset: () => void;
    onAddEntry: (note: string) => void;
    onSearchChange: (query: string) => void;
    onFilterChange: (filter: JournalFilterMode) => void;
    onTogglePin: (id: string) => void;
    onDeleteEntry: (id: string) => void;
  },
): JournalDom | null {
  if (!doc?.body || typeof doc.createElement !== 'function') return null;
  try {
    const releaseStyle = acquireStyle(doc);
    const removers: Array<() => void> = [];

    const host = doc.createElement('div');
    host.className = 'aw-ej-host';
    host.dataset.panel = 'expedition-journal';

    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'aw-ej-trigger';
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', DIALOG_ID);
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-keyshortcuts', EXPEDITION_JOURNAL_HOTKEY);
    trigger.textContent = `Journal · 0/${EXPEDITION_MILESTONES.length}`;
    trigger.addEventListener('click', handlers.onToggleOpen);
    removers.push(() => trigger.removeEventListener('click', handlers.onToggleOpen));

    const dialog = doc.createElement('dialog') as HTMLDialogElement;
    dialog.id = DIALOG_ID;
    dialog.className = 'aw-ej-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-label', 'Expedition Journal');

    const head = doc.createElement('div');
    head.className = 'aw-ej-head';
    const title = doc.createElement('h2');
    title.className = 'aw-ej-title';
    title.textContent = 'Expedition Journal & Odometer';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-ej-close';
    closeBtn.setAttribute('aria-label', 'Close Expedition Journal');
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', handlers.onClose);
    removers.push(() => closeBtn.removeEventListener('click', handlers.onClose));
    head.appendChild(title);
    head.appendChild(closeBtn);
    dialog.appendChild(head);

    const stampBar = doc.createElement('div');
    stampBar.className = 'aw-ej-stamp-bar';
    stampBar.dataset.journalStamp = 'bar';
    const stampGenEl = doc.createElement('span');
    stampGenEl.className = 'aw-ej-stamp-chip aw-ej-stamp-chip--gen';
    stampGenEl.dataset.journalStamp = 'generator';
    stampGenEl.textContent = 'ring-v1';
    const stampHabitatEl = doc.createElement('span');
    stampHabitatEl.className = 'aw-ej-stamp-chip';
    stampHabitatEl.dataset.journalStamp = 'habitat';
    stampHabitatEl.textContent = 'Open Ring';
    const stampStripEl = doc.createElement('span');
    stampStripEl.className = 'aw-ej-stamp-chip aw-ej-stamp-chip--strip';
    stampStripEl.dataset.journalStamp = 'strip';
    stampStripEl.hidden = true;
    stampBar.appendChild(stampGenEl);
    stampBar.appendChild(stampHabitatEl);
    stampBar.appendChild(stampStripEl);
    dialog.appendChild(stampBar);

    const grid = doc.createElement('div');
    grid.className = 'aw-ej-grid';

    const makeStat = (key: string, label: string, initial: string) => {
      const box = doc.createElement('div');
      box.className = 'aw-ej-stat';
      box.dataset.stat = key;
      const k = doc.createElement('span');
      k.className = 'aw-ej-stat-k';
      k.textContent = label;
      const v = doc.createElement('span');
      v.className = 'aw-ej-stat-v';
      v.dataset.value = key;
      v.textContent = initial;
      box.appendChild(k);
      box.appendChild(v);
      grid.appendChild(box);
      return { box, val: v };
    };

    const walk = makeStat('walk', 'Walk Distance', '0 m');
    const flight = makeStat('flight', 'Flight Distance', '0 m');
    const alt = makeStat('altitude', 'Peak Altitude', '0 m');
    const speed = makeStat('speed', 'Peak Speed', '0.0 m/s');
    const time = makeStat('time', 'Time Exploring', '0s');
    const grav = makeStat('gravity', 'Min Gravity', '—');
    grav.box.hidden = true;
    dialog.appendChild(grid);

    const logHeading = doc.createElement('h3');
    logHeading.className = 'aw-ej-section-title';
    logHeading.textContent = 'Field Log Entries';
    dialog.appendChild(logHeading);

    const entryForm = doc.createElement('form');
    entryForm.className = 'aw-ej-entry-form';
    const noteInput = doc.createElement('input') as HTMLInputElement;
    noteInput.type = 'text';
    noteInput.className = 'aw-ej-note-input';
    noteInput.dataset.input = 'entry-note';
    noteInput.setAttribute('aria-label', 'Expedition log note');
    noteInput.setAttribute('placeholder', 'Add field note (optional)...');
    noteInput.maxLength = 240;
    const addBtn = doc.createElement('button');
    addBtn.type = 'submit';
    addBtn.className = 'aw-ej-log-btn';
    addBtn.dataset.action = 'add-entry';
    addBtn.textContent = 'Log Entry';
    const onSubmit = (ev: Event) => {
      ev.preventDefault();
      const text = noteInput.value;
      noteInput.value = '';
      handlers.onAddEntry(text);
    };
    entryForm.addEventListener('submit', onSubmit);
    removers.push(() => entryForm.removeEventListener('submit', onSubmit));
    entryForm.appendChild(noteInput);
    entryForm.appendChild(addBtn);
    dialog.appendChild(entryForm);

    const searchRow = doc.createElement('div');
    searchRow.className = 'aw-ej-search-row';
    const searchInput = doc.createElement('input') as HTMLInputElement;
    searchInput.type = 'search';
    searchInput.className = 'aw-ej-search-input';
    searchInput.dataset.input = 'entry-search';
    searchInput.setAttribute('role', 'searchbox');
    searchInput.setAttribute('aria-label', 'Search journal entries');
    searchInput.setAttribute('placeholder', 'Search notes, worlds, generators, or strips...');
    const onSearchInput = () => handlers.onSearchChange(searchInput.value);
    searchInput.addEventListener('input', onSearchInput);
    removers.push(() => searchInput.removeEventListener('input', onSearchInput));

    const searchClearBtn = doc.createElement('button') as HTMLButtonElement;
    searchClearBtn.type = 'button';
    searchClearBtn.className = 'aw-ej-search-clear';
    searchClearBtn.dataset.action = 'clear-search';
    searchClearBtn.setAttribute('aria-label', 'Clear search');
    searchClearBtn.textContent = 'Clear';
    searchClearBtn.hidden = true;
    const onSearchClear = () => {
      searchInput.value = '';
      handlers.onSearchChange('');
      safeCall(() => searchInput.focus?.());
    };
    searchClearBtn.addEventListener('click', onSearchClear);
    removers.push(() => searchClearBtn.removeEventListener('click', onSearchClear));
    searchRow.appendChild(searchInput);
    searchRow.appendChild(searchClearBtn);
    dialog.appendChild(searchRow);

    const filterRow = doc.createElement('div');
    filterRow.className = 'aw-ej-filter-row';
    const filterGroup = doc.createElement('div');
    filterGroup.className = 'aw-ej-filter-group';
    filterGroup.setAttribute('role', 'group');
    filterGroup.setAttribute('aria-label', 'Filter journal entries');

    const filterDefs: ReadonlyArray<{
      readonly id: JournalFilterMode;
      readonly label: string;
      readonly ariaLabel?: string;
    }> = [
      { id: 'all', label: 'All' },
      { id: 'open-ring', label: 'Open Ring' },
      { id: 'oneill', label: "O'Neill" },
      { id: 'pinned', label: 'Bookmarks', ariaLabel: 'Bookmarks (pinned entries)' },
      { id: 'this-world', label: 'This World' },
    ];
    const filterButtons = new Map<JournalFilterMode, HTMLButtonElement>();
    for (const def of filterDefs) {
      const btn = doc.createElement('button') as HTMLButtonElement;
      btn.type = 'button';
      btn.className = 'aw-ej-filter-btn';
      btn.dataset.filter = def.id;
      btn.setAttribute('aria-pressed', def.id === 'all' ? 'true' : 'false');
      if (def.ariaLabel) btn.setAttribute('aria-label', def.ariaLabel);
      btn.textContent = def.label;
      const onClick = () => handlers.onFilterChange(def.id);
      btn.addEventListener('click', onClick);
      removers.push(() => btn.removeEventListener('click', onClick));
      filterButtons.set(def.id, btn);
      filterGroup.appendChild(btn);
    }

    const filterCountEl = doc.createElement('span');
    filterCountEl.className = 'aw-ej-filter-count';
    filterCountEl.dataset.journalCount = 'entries';
    filterCountEl.setAttribute('aria-live', 'polite');
    filterCountEl.textContent = '0 entries';
    filterRow.appendChild(filterGroup);
    filterRow.appendChild(filterCountEl);
    dialog.appendChild(filterRow);

    const entryListEl = doc.createElement('ul');
    entryListEl.className = 'aw-ej-entry-list';
    entryListEl.dataset.journalEntries = 'list';
    entryListEl.hidden = true;
    const onEntryClick = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      const btn = target?.closest?.('button[data-action]') as HTMLButtonElement | null;
      if (!btn) return;
      const entryId = btn.dataset.entryId;
      if (!entryId) return;
      if (btn.dataset.action === 'toggle-pin') {
        handlers.onTogglePin(entryId);
      } else if (btn.dataset.action === 'delete-entry') {
        handlers.onDeleteEntry(entryId);
      }
    };
    entryListEl.addEventListener('click', onEntryClick);
    removers.push(() => entryListEl.removeEventListener('click', onEntryClick));
    dialog.appendChild(entryListEl);

    const entryEmptyEl = doc.createElement('p');
    entryEmptyEl.className = 'aw-ej-empty';
    entryEmptyEl.dataset.journalEmpty = 'true';
    entryEmptyEl.textContent = 'No entries logged yet. Click "Log Entry" to stamp your location.';
    dialog.appendChild(entryEmptyEl);

    const msHeading = doc.createElement('h3');
    msHeading.className = 'aw-ej-section-title';
    msHeading.textContent = 'Journey Logbook Milestones';
    dialog.appendChild(msHeading);

    const list = doc.createElement('ul');
    list.className = 'aw-ej-list';
    const milestoneBadges = new Map<ExpeditionMilestoneId, HTMLElement>();
    for (const def of EXPEDITION_MILESTONES) {
      const li = doc.createElement('li');
      li.className = 'aw-ej-milestone';
      li.dataset.milestone = def.id;

      const textWrap = doc.createElement('div');
      textWrap.className = 'aw-ej-ms-text';
      const nameEl = doc.createElement('span');
      nameEl.className = 'aw-ej-ms-name';
      nameEl.textContent = def.label;
      const descEl = doc.createElement('span');
      descEl.className = 'aw-ej-ms-desc';
      descEl.textContent = def.description;
      textWrap.appendChild(nameEl);
      textWrap.appendChild(descEl);

      const badge = doc.createElement('span');
      badge.className = 'aw-ej-badge';
      badge.textContent = 'LOCKED';
      milestoneBadges.set(def.id, badge);

      li.appendChild(textWrap);
      li.appendChild(badge);
      list.appendChild(li);
    }
    dialog.appendChild(list);

    const actions = doc.createElement('div');
    actions.className = 'aw-ej-actions';

    const resetBtn = doc.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'aw-ej-secondary';
    resetBtn.dataset.action = 'reset-journal';
    resetBtn.textContent = 'Reset Logbook';
    resetBtn.addEventListener('click', handlers.onReset);
    removers.push(() => resetBtn.removeEventListener('click', handlers.onReset));

    const copyLogBtn = doc.createElement('button') as HTMLButtonElement;
    copyLogBtn.type = 'button';
    copyLogBtn.className = 'aw-ej-copy-log-btn';
    copyLogBtn.dataset.action = 'copy-markdown-log';
    copyLogBtn.textContent = 'Copy Markdown Log';
    copyLogBtn.addEventListener('click', handlers.onCopyMarkdownLog);
    removers.push(() => copyLogBtn.removeEventListener('click', handlers.onCopyMarkdownLog));

    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'aw-ej-primary';
    copyBtn.dataset.action = 'copy-travelogue';
    copyBtn.textContent = 'Copy Travelogue';
    copyBtn.addEventListener('click', handlers.onCopy);
    removers.push(() => copyBtn.removeEventListener('click', handlers.onCopy));

    actions.appendChild(resetBtn);
    actions.appendChild(copyLogBtn);
    actions.appendChild(copyBtn);
    dialog.appendChild(actions);

    const statusEl = doc.createElement('p');
    statusEl.className = 'aw-ej-status';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.dataset.status = 'journal';
    dialog.appendChild(statusEl);

    const onCancel = (ev: Event) => {
      ev.preventDefault();
      handlers.onClose();
    };
    const onDialogClose = () => {
      // Ignore stale queued HTML <dialog> 'close' events when already synchronously reopened.
      if (dialog.open) return;
      handlers.onClose();
    };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onDialogClose);
    removers.push(() => dialog.removeEventListener('cancel', onCancel));
    removers.push(() => dialog.removeEventListener('close', onDialogClose));

    const onDialogKeyDown = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if (ke.code !== 'Escape') {
        ev.stopPropagation();
      }
    };
    dialog.addEventListener('keydown', onDialogKeyDown);
    removers.push(() => dialog.removeEventListener('keydown', onDialogKeyDown));

    if (handlers.mountTrigger !== false) {
      host.appendChild(trigger);
    }
    host.appendChild(dialog);
    doc.body.appendChild(host);

    return {
      host,
      trigger,
      dialog,
      stampGenEl,
      stampHabitatEl,
      stampStripEl,
      walkEl: walk.val,
      flightEl: flight.val,
      altEl: alt.val,
      speedEl: speed.val,
      timeEl: time.val,
      gravCard: grav.box,
      gravEl: grav.val,
      noteInput,
      searchInput,
      searchClearBtn,
      filterButtons,
      filterCountEl,
      entryListEl,
      entryEmptyEl,
      copyLogBtn,
      actionsEl: actions,
      milestoneBadges,
      statusEl,
      remove() {
        for (const fn of removers) safeCall(fn);
        filterButtons.clear();
        milestoneBadges.clear();
        safeCall(() => {
          if (dialog.open) {
            if (typeof dialog.close === 'function') dialog.close();
            else dialog.removeAttribute('open');
          }
        });
        safeCall(() => host.remove());
        safeCall(releaseStyle);
      },
    };
  } catch {
    return null;
  }
}

/** Attaches the live Explorer Odometer, Journey Milestones & Shareable Travelogue cleanly to `app`. */
export function attachExpeditionJournal(
  app: App,
  opts: AttachExpeditionJournalOptions = {},
): ExpeditionJournalController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const storage: Storage | null =
    safeOpts.storage !== undefined
      ? safeOpts.storage
      : (() => {
          try {
            return typeof localStorage !== 'undefined' ? localStorage : null;
          } catch {
            return null;
          }
        })();
  const sampleMs =
    typeof safeOpts.sampleMs === 'number' && safeOpts.sampleMs >= 50
      ? safeOpts.sampleMs
      : SAMPLE_MS;
  const nowFn = safeOpts.now ?? (() => Date.now());

  let stopped = false;
  let open = false;
  let activeSpec: RingSpec | undefined = app?.spec;
  let currentKey = ringJournalKey(activeSpec);
  let store = loadJournalStore(storage);
  let record: ExpeditionRecord = store.rings[currentKey] ?? createEmptyExpeditionRecord();
  let entries: ExpeditionJournalEntry[] = [...(store.entries ?? [])];
  let filter: JournalFilterMode = 'all';
  let searchQuery = '';
  let entrySeq = 0;
  let prevPos: RingPos | null = null;
  let prevSampleMs: number | null = null;
  let dirty = false;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  const liveEventTracker = createJournalLiveEventTracker();
  const seenLiveEvents = new WeakSet<Event>();
  let dom: JournalDom | null = null;

  const flushStorage = (): void => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!dirty) return;
    dirty = false;
    store = { v: 1, rings: { ...store.rings, [currentKey]: record }, entries };
    saveJournalStore(storage, store);
  };

  const scheduleSave = (): void => {
    dirty = true;
    if (saveTimer !== null || typeof setTimeout !== 'function') return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (!stopped) flushStorage();
    }, SAVE_DEBOUNCE_MS);
  };

  const emitEvent = (): void => {
    if (!doc || typeof doc.dispatchEvent !== 'function') return;
    try {
      const detail = {
        active: !stopped,
        open,
        ringKey: currentKey,
        record,
        entries,
        filter,
        searchQuery,
      };
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(EXPEDITION_JOURNAL_EVENT, { detail }));
      } else {
        doc.dispatchEvent({ type: EXPEDITION_JOURNAL_EVENT, detail } as unknown as Event);
      }
    } catch {
      // Isolate DOM listener throws.
    }
  };

  const renderEntriesDom = (): void => {
    if (!dom || !doc) return;
    if (dom.searchInput.value !== searchQuery) {
      dom.searchInput.value = searchQuery;
    }
    dom.searchClearBtn.hidden = searchQuery.trim().length === 0;
    for (const [modeId, btn] of dom.filterButtons.entries()) {
      btn.setAttribute('aria-pressed', modeId === filter ? 'true' : 'false');
    }
    const baseFiltered = filterJournalEntries(entries, filter, currentKey);
    const filtered = filterJournalEntries(entries, filter, currentKey, searchQuery);
    const trimmedQuery = searchQuery.trim();
    dom.filterCountEl.textContent = trimmedQuery
      ? `${filtered.length} of ${baseFiltered.length} ${baseFiltered.length === 1 ? 'entry' : 'entries'}`
      : `${filtered.length} ${filtered.length === 1 ? 'entry' : 'entries'}`;

    while (dom.entryListEl.firstChild) {
      dom.entryListEl.removeChild(dom.entryListEl.firstChild);
    }

    if (filtered.length === 0) {
      dom.entryListEl.hidden = true;
      dom.entryEmptyEl.hidden = false;
      dom.entryEmptyEl.textContent = trimmedQuery
        ? `No entries match "${trimmedQuery}". Try a different term or clear the search.`
        : filter === 'pinned'
          ? 'No bookmarked entries yet. Star an entry to bookmark it.'
          : filter === 'open-ring'
            ? 'No Open Ring entries logged yet.'
            : filter === 'oneill'
              ? "No O'Neill cylinder entries logged yet."
              : filter === 'this-world'
                ? 'No entries logged on this world yet.'
                : 'No entries logged yet. Click "Log Entry" to stamp your location.';
      return;
    }

    dom.entryListEl.hidden = false;
    dom.entryEmptyEl.hidden = true;

    for (const item of filtered) {
      const li = doc.createElement('li');
      li.className = 'aw-ej-entry-item';
      li.dataset.entryId = item.id;

      const body = doc.createElement('div');
      body.className = 'aw-ej-entry-body';

      const noteEl = doc.createElement('span');
      noteEl.className = 'aw-ej-entry-note';
      noteEl.textContent = item.note;
      body.appendChild(noteEl);

      const meta = doc.createElement('div');
      meta.className = 'aw-ej-entry-meta';

      const worldTag = doc.createElement('span');
      worldTag.className = 'aw-ej-entry-tag';
      worldTag.textContent = `${item.worldName} · ${formatJournalGeneratorName(item.generator)} (${item.generator})`;
      meta.appendChild(worldTag);

      const habTag = doc.createElement('span');
      habTag.className = 'aw-ej-entry-tag';
      habTag.textContent = item.stripLabel
        ? `${item.habitatClass} · ${item.stripLabel}`
        : item.habitatClass;
      meta.appendChild(habTag);

      const coordTag = doc.createElement('span');
      coordTag.className = 'aw-ej-entry-tag';
      const gravTxt = item.gravityG !== null ? ` · ${item.gravityG.toFixed(2)}g` : '';
      coordTag.textContent = `${formatAltitudeMetric(item.altitudeM)}${gravTxt} · s=${Math.round(item.posS)}m`;
      meta.appendChild(coordTag);

      body.appendChild(meta);

      const btns = doc.createElement('div');
      btns.className = 'aw-ej-entry-btns';

      const pinBtn = doc.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'aw-ej-pin-btn';
      pinBtn.dataset.action = 'toggle-pin';
      pinBtn.dataset.entryId = item.id;
      pinBtn.setAttribute('aria-pressed', item.pinned ? 'true' : 'false');
      pinBtn.setAttribute('aria-label', item.pinned ? 'Unpin entry' : 'Pin entry');
      pinBtn.textContent = item.pinned ? '★' : '☆';

      const delBtn = doc.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'aw-ej-del-btn';
      delBtn.dataset.action = 'delete-entry';
      delBtn.dataset.entryId = item.id;
      delBtn.setAttribute('aria-label', 'Delete entry');
      delBtn.textContent = '×';

      btns.appendChild(pinBtn);
      btns.appendChild(delBtn);

      li.appendChild(body);
      li.appendChild(btns);
      dom.entryListEl.appendChild(li);
    }
  };

  const syncDom = (): void => {
    if (!dom) return;
    const unlockedCount = Object.keys(record.milestones).length;
    dom.trigger.textContent = `Journal · ${unlockedCount}/${EXPEDITION_MILESTONES.length}`;
    dom.trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    const spec = activeSpec ?? app?.spec;
    const sample = readPoseSample(app);
    const genId = resolveJournalGeneratorId(spec);
    dom.stampGenEl.dataset.generatorId = genId;
    dom.stampGenEl.textContent = `${formatJournalGeneratorName(genId)} · ${genId}`;
    dom.stampHabitatEl.textContent = resolveJournalHabitatClass(spec);
    const strip = resolveJournalStripLabel(spec, sample.pos);
    dom.stampStripEl.hidden = strip === null;
    dom.stampStripEl.textContent = strip ?? '';
    dom.walkEl.textContent = formatDistanceMetric(record.walkDistanceM);
    dom.flightEl.textContent = formatDistanceMetric(record.flightDistanceM);
    dom.altEl.textContent = `${Math.round(record.peakAltitudeM)} m`;
    dom.speedEl.textContent = `${record.peakSpeedMps.toFixed(1)} m/s`;
    dom.timeEl.textContent = formatDurationMetric(record.timeExploringS);
    const isCyl = spec?.ends === 'caps';
    dom.gravCard.hidden = !isCyl;
    dom.gravEl.textContent =
      record.minGravityG !== null ? `${record.minGravityG.toFixed(2)} g` : '1.00 g';
    for (const def of EXPEDITION_MILESTONES) {
      const badge = dom.milestoneBadges.get(def.id);
      if (!badge) continue;
      const on = record.milestones[def.id] !== undefined;
      badge.textContent = on ? 'UNLOCKED' : 'LOCKED';
      badge.className = on ? 'aw-ej-badge aw-ej-badge--on' : 'aw-ej-badge';
    }
    renderEntriesDom();
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const want = Boolean(next);
    if (open === want) return;
    open = want;
    if (dom) {
      if (open) {
        syncDom();
        if (typeof dom.dialog.showModal === 'function') {
          try {
            if (!dom.dialog.open) dom.dialog.showModal();
          } catch {
            dom.dialog.setAttribute('open', '');
          }
        } else {
          dom.dialog.setAttribute('open', '');
        }
      } else {
        if (dom.dialog.open) {
          if (typeof dom.dialog.close === 'function') dom.dialog.close();
          else dom.dialog.removeAttribute('open');
        }
        if (!isExpeditionJournalCleanViewActive(doc)) {
          safeCall(() => dom?.trigger.focus?.());
        }
      }
      dom.trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    emitEvent();
  };

  const sampleNow = (nowMs = nowFn()): ExpeditionRecord => {
    if (stopped) return record;
    const spec = activeSpec ?? app?.spec;
    if (!spec) return record;
    const { pos, mode, timeS } = readPoseSample(app);
    const dtS = prevSampleMs !== null ? Math.max(0, (nowMs - prevSampleMs) / 1000) : 0;
    const { next, newlyUnlocked } = stepExpeditionRecord(record, {
      spec,
      prevPos,
      pos,
      mode,
      dtS,
      timeS,
      nowMs,
    });
    prevPos = pos;
    prevSampleMs = nowMs;
    if (next !== record) {
      record = next;
      scheduleSave();
      syncDom();
      if (newlyUnlocked.length > 0) {
        safeCall(() => obs.event('expedition-journal.milestone', { count: newlyUnlocked.length }));
      }
    }
    return record;
  };

  const buildDeepLink = (): string => {
    const origin = resolveExpeditionJournalOrigin(win?.location?.origin);
    if (activeSpec && app?.address) {
      try {
        const sample = readPoseSample(app);
        const addr = addressFromView(activeSpec, app.address, {
          pos: sample.pos,
          look: sample.look,
          timeS: sample.timeS,
        });
        return `${origin}${formatAddress(addr)}`;
      } catch {
        // Fall through to current window location.
      }
    }
    const rawPath = typeof win?.location?.pathname === 'string' ? win.location.pathname : '/';
    const path = rawPath.startsWith('/') && !rawPath.startsWith('//') ? rawPath : '/';
    const search = typeof win?.location?.search === 'string' ? win.location.search : '';
    return `${origin}${path}${search}`;
  };

  const writeClipboardText = async (text: string): Promise<void> => {
    if (typeof safeOpts.copyText === 'function') {
      await safeOpts.copyText(text);
      return;
    }
    if (typeof navigator?.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return;
    }
    if (
      doc?.body &&
      typeof doc.createElement === 'function' &&
      typeof doc.execCommand === 'function'
    ) {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      try {
        ta.select();
        if (!doc.execCommand('copy')) throw new Error('execCommand copy failed');
      } finally {
        ta.remove();
      }
      return;
    }
    throw new Error('clipboard unavailable');
  };

  const addEntry = (note?: string, nowMs = nowFn()): ExpeditionJournalEntry | null => {
    if (stopped) return null;
    const spec = activeSpec ?? app?.spec;
    if (!spec) return null;
    const sample = readPoseSample(app);
    const worldName = spec.name || app?.address?.ring || 'Arcward Ring';
    entrySeq += 1;
    const entry = createJournalEntry({
      spec,
      pos: sample.pos,
      mode: sample.mode,
      note,
      worldName,
      deepLinkUrl: buildDeepLink(),
      nowMs,
      id: `ej-${Math.trunc(nowMs).toString(36)}-${entrySeq.toString(36)}`,
    });
    entries = [entry, ...entries].slice(0, MAX_JOURNAL_ENTRIES);
    dirty = true;
    flushStorage();
    syncDom();
    if (dom) {
      const stripNote = entry.stripLabel ? ` (${entry.stripLabel})` : '';
      dom.statusEl.textContent = `Logged entry on ${entry.generator}${stripNote}.`;
    }
    emitEvent();
    return entry;
  };

  const togglePin = (id: string): boolean => {
    if (stopped) return false;
    let found = false;
    let nextPinned = false;
    entries = entries.map((item) => {
      if (item.id !== id) return item;
      found = true;
      nextPinned = !item.pinned;
      return { ...item, pinned: nextPinned };
    });
    if (!found) return false;
    dirty = true;
    flushStorage();
    syncDom();
    if (dom) {
      dom.statusEl.textContent = nextPinned ? 'Entry pinned.' : 'Entry unpinned.';
    }
    emitEvent();
    return true;
  };

  const removeEntry = (id: string): boolean => {
    if (stopped) return false;
    const next = entries.filter((item) => item.id !== id);
    if (next.length === entries.length) return false;
    entries = next;
    dirty = true;
    flushStorage();
    syncDom();
    if (dom) dom.statusEl.textContent = 'Entry removed from journal.';
    emitEvent();
    return true;
  };

  const setFilter = (nextFilter: JournalFilterMode): void => {
    if (stopped) return;
    if (!JOURNAL_FILTER_MODES.includes(nextFilter)) return;
    filter = nextFilter;
    syncDom();
    emitEvent();
  };

  const setSearchQuery = (nextQuery: string): void => {
    if (stopped) return;
    searchQuery = typeof nextQuery === 'string' ? nextQuery : '';
    renderEntriesDom();
    emitEvent();
  };

  const getMarkdownLogText = (): string => {
    const spec = activeSpec ?? app?.spec;
    const worldName = spec?.name || app?.address?.ring || 'Arcward Ring';
    const filtered = filterJournalEntries(entries, filter, currentKey, searchQuery);
    return formatJournalEntriesMarkdown({
      entries: filtered,
      filter,
      worldName,
      query: searchQuery,
    });
  };

  const copyTravelogue = async (): Promise<string | null> => {
    if (stopped) return null;
    sampleNow();
    const spec = activeSpec ?? app?.spec;
    const sample = readPoseSample(app);
    const worldName = spec?.name || app?.address?.ring || 'Arcward Ring';
    const md = formatExpeditionTravelogue({
      worldName,
      isCylinder: spec?.ends === 'caps',
      record,
      deepLinkUrl: buildDeepLink(),
      generator: resolveJournalGeneratorId(spec),
      habitatClass: resolveJournalHabitatClass(spec),
      stripLabel: resolveJournalStripLabel(spec, sample.pos),
    });
    try {
      await writeClipboardText(md);
      if (stopped) return null;
      if (dom) dom.statusEl.textContent = 'Copied Markdown travelogue to clipboard.';
      safeCall(() =>
        obs.event('expedition-journal.copy', { milestones: Object.keys(record.milestones).length }),
      );
      return md;
    } catch {
      if (!stopped && dom) dom.statusEl.textContent = 'Could not copy travelogue to clipboard.';
      return null;
    }
  };

  const copyMarkdownLog = async (): Promise<string | null> => {
    if (stopped) return null;
    const filtered = filterJournalEntries(entries, filter, currentKey, searchQuery);
    const md = getMarkdownLogText();
    try {
      await writeClipboardText(md);
      if (stopped) return null;
      const filterText =
        filter === 'pinned'
          ? 'Pinned'
          : filter === 'open-ring'
            ? 'Open Ring'
            : filter === 'oneill'
              ? "O'Neill"
              : filter === 'this-world'
                ? 'This World'
                : 'All';
      if (dom) {
        dom.statusEl.textContent = `Copied ${filtered.length} ${filtered.length === 1 ? 'entry' : 'entries'} (${filterText}) as Markdown.`;
        dom.copyLogBtn.textContent = 'Copied Markdown!';
        if (copyFeedbackTimer !== null) {
          clearTimeout(copyFeedbackTimer);
          copyFeedbackTimer = null;
        }
        if (typeof setTimeout === 'function') {
          copyFeedbackTimer = setTimeout(() => {
            copyFeedbackTimer = null;
            if (!stopped && dom) {
              dom.copyLogBtn.textContent = 'Copy Markdown Log';
            }
          }, COPY_FEEDBACK_MS);
        }
      }
      safeCall(() =>
        obs.event('expedition-journal.copy_log', {
          count: filtered.length,
          filter,
          hasQuery: searchQuery.trim().length > 0,
        }),
      );
      return md;
    } catch {
      if (!stopped && dom) dom.statusEl.textContent = 'Could not copy Markdown log to clipboard.';
      return null;
    }
  };

  const resetRecord = (): void => {
    if (stopped) return;
    record = createEmptyExpeditionRecord();
    prevPos = null;
    prevSampleMs = null;
    dirty = true;
    flushStorage();
    syncDom();
    if (dom) dom.statusEl.textContent = 'Logbook reset for this ring.';
    emitEvent();
  };

  const mountTrigger = safeOpts.mountTrigger !== false;
  let aiSummaryHandle: ChromeCapsTriggerHandle | null = null;
  if (doc) {
    dom = mountJournalDom(doc, {
      mountTrigger,
      onToggleOpen: () => setOpen(!open),
      onClose: () => setOpen(false),
      onCopy: () => {
        void copyTravelogue();
      },
      onCopyMarkdownLog: () => {
        void copyMarkdownLog();
      },
      onReset: () => resetRecord(),
      onAddEntry: (note) => {
        addEntry(note);
      },
      onSearchChange: (nextQuery) => setSearchQuery(nextQuery),
      onFilterChange: (nextFilter) => setFilter(nextFilter),
      onTogglePin: (id) => {
        togglePin(id);
      },
      onDeleteEntry: (id) => {
        removeEntry(id);
      },
    });
    if (dom) {
      aiSummaryHandle = attachJournalAiSummary({
        doc,
        win,
        actionsHost: dom.actionsEl,
        summaryParent: dom.dialog,
        insertBeforeEl: dom.statusEl,
        getDigestInput: () =>
          entries.length > 0
            ? entries.map((e) => ({
                title: e.note,
                ring: e.worldName,
                biome: formatJournalGeneratorName(e.generator),
                altitudeM: e.altitudeM,
                ...(e.stripLabel ? { detail: e.stripLabel } : {}),
              }))
            : getMarkdownLogText(),
        onStatus: (msg) => {
          if (dom && !stopped) dom.statusEl.textContent = msg;
        },
      });
    }
  }

  const onLiveWorldEvent = (ev: Event): void => {
    if (stopped || !ev) return;
    if (seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const now = nowFn();
    const detail = (ev as CustomEvent<unknown>).detail;
    const milestone = liveEventTracker.evaluate(ev.type, detail, now);
    if (!milestone) return;
    addEntry(milestone.note, now);
    safeCall(() =>
      obs.event('expedition-journal.live_milestone', {
        category: milestone.category,
        key: milestone.key,
      }),
    );
  };
  for (const eventName of JOURNAL_LIVE_EVENTS) {
    doc?.addEventListener?.(eventName, onLiveWorldEvent as EventListener);
    win?.addEventListener?.(eventName, onLiveWorldEvent as EventListener);
  }

  const offRingChange =
    typeof app?.onRingChange === 'function'
      ? app.onRingChange((update) => {
          if (stopped || !update?.spec) return;
          flushStorage();
          liveEventTracker.reset();
          activeSpec = update.spec;
          currentKey = ringJournalKey(activeSpec);
          store = loadJournalStore(storage);
          record = store.rings[currentKey] ?? createEmptyExpeditionRecord();
          entries = [...mergeJournalEntries(entries, store.entries ?? [])];
          prevPos = null;
          prevSampleMs = null;
          syncDom();
          emitEvent();
        })
      : undefined;

  const onStorage = (ev: StorageEvent): void => {
    if (stopped) return;
    if (ev.storageArea != null && storage != null && ev.storageArea !== storage) return;
    if (ev.key !== null && ev.key !== EXPEDITION_JOURNAL_STORAGE_KEY) return;
    const remoteStore = loadJournalStore(storage);
    const remoteRec = remoteStore.rings[currentKey];
    let changed = false;
    if (remoteRec) {
      record = mergeExpeditionRecords(record, remoteRec);
      changed = true;
    }
    if (remoteStore.entries && remoteStore.entries.length > 0) {
      entries = [...mergeJournalEntries(entries, remoteStore.entries)];
      changed = true;
    }
    if (changed) {
      store = { v: 1, rings: { ...remoteStore.rings, [currentKey]: record }, entries };
      syncDom();
      emitEvent();
    }
  };
  win?.addEventListener('storage', onStorage as EventListener);

  const onPageHide = (): void => {
    if (!stopped) flushStorage();
  };
  win?.addEventListener('pagehide', onPageHide);

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (open && shouldHandleExpeditionJournalEscape(ev, doc, dom?.dialog ?? null)) {
      ev.preventDefault();
      setOpen(false);
      return;
    }
    if (shouldIgnoreExpeditionJournalHotkey(ev, doc)) return;
    ev.preventDefault();
    setOpen(!open);
  };
  win?.addEventListener('keydown', onKeyDown as EventListener, true);
  const onOpenExpeditionJournal = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault();
    setOpen(!open);
  };
  doc?.addEventListener?.('arcward:open-expedition-journal', onOpenExpeditionJournal);

  const timer =
    typeof setInterval === 'function'
      ? setInterval(() => {
          if (!stopped) sampleNow();
        }, sampleMs)
      : null;

  sampleNow();
  syncDom();
  emitEvent();

  return {
    get open() {
      return open;
    },
    get record() {
      return record;
    },
    get ringKey() {
      return currentKey;
    },
    get entries() {
      return entries;
    },
    get filter() {
      return filter;
    },
    get searchQuery() {
      return searchQuery;
    },
    setOpen,
    sampleNow,
    addEntry,
    togglePin,
    removeEntry,
    setFilter,
    setSearchQuery,
    getMarkdownLogText,
    copyTravelogue,
    copyMarkdownLog,
    resetRecord,
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
      if (timer !== null) safeCall(() => clearInterval(timer));
      if (copyFeedbackTimer !== null) {
        const pendingCopyTimer = copyFeedbackTimer;
        copyFeedbackTimer = null;
        safeCall(() => clearTimeout(pendingCopyTimer));
      }
      flushStorage();
      liveEventTracker.reset();
      for (const eventName of JOURNAL_LIVE_EVENTS) {
        safeCall(() => doc?.removeEventListener?.(eventName, onLiveWorldEvent as EventListener));
        safeCall(() => win?.removeEventListener?.(eventName, onLiveWorldEvent as EventListener));
      }
      safeCall(offRingChange);
      safeCall(() => win?.removeEventListener('storage', onStorage as EventListener));
      safeCall(() => win?.removeEventListener('pagehide', onPageHide));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));
      safeCall(() =>
        doc?.removeEventListener?.('arcward:open-expedition-journal', onOpenExpeditionJournal),
      );
      safeCall(() => aiSummaryHandle?.dispose());
      aiSummaryHandle = null;
      safeCall(() => dom?.remove());
      dom = null;
      emitEvent();
    },
  };
}
