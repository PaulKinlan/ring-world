// Storage-failure warning, Markdown fallback export, and lossless store merge helpers (#5978).
import {
  createEmptyExpeditionRecord,
  type ExpeditionJournalEntry,
  type ExpeditionRecord,
  type ExpeditionStorePayload,
  mergeExpeditionRecords,
  mergeJournalEntries,
} from './model.ts';

export const SAVE_WARNING_TEXT =
  'Storage full — unsaved entries kept in memory. Export a copy or retry later.';
export const SAVE_RECOVERED_TEXT = 'Journal saved to browser storage.';
const EXPORT_FILENAME = 'arcward-expedition-journal.md';

/** Updates the quiet storage-full status banner and inline Export Log action visibility. */
export function syncSaveWarningUi(
  statusEl: HTMLElement | undefined,
  exportBtn: HTMLButtonElement | undefined,
  saveFailed: boolean,
  announceRecovered: boolean,
): void {
  if (exportBtn) exportBtn.hidden = !saveFailed;
  if (!statusEl) return;
  if (saveFailed) {
    statusEl.dataset.saveWarning = 'true';
    statusEl.textContent = SAVE_WARNING_TEXT;
    return;
  }
  delete statusEl.dataset.saveWarning;
  if (announceRecovered) statusEl.textContent = SAVE_RECOVERED_TEXT;
}

/** Triggers a Markdown download via Blob URL when supported; returns false if fallback copy needed. */
export function downloadJournalMarkdown(
  doc: Document | null | undefined,
  win: Window | null | undefined,
  markdown: string,
  filename = EXPORT_FILENAME,
): boolean {
  const urlApi = (win as { URL?: typeof URL } | null | undefined)?.URL ?? globalThis.URL;
  if (
    !doc?.body ||
    typeof doc.createElement !== 'function' ||
    typeof Blob !== 'function' ||
    typeof urlApi?.createObjectURL !== 'function'
  ) {
    return false;
  }
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const objectUrl = urlApi.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.rel = 'noopener';
  if (link.style) link.style.display = 'none';
  doc.body.appendChild(link);
  try {
    if (typeof link.click !== 'function') return false;
    link.click();
    return true;
  } finally {
    if (typeof link.remove === 'function') link.remove();
    if (typeof urlApi.revokeObjectURL === 'function') {
      urlApi.revokeObjectURL(objectUrl);
    }
  }
}

/**
 * Merges a reloaded disk store with current in-memory state so a failed save never drops
 * unsaved entries or ring progress while keeping entries deduplicated by `id`.
 */
export function mergeStorePreservingUnsaved(
  diskStore: ExpeditionStorePayload,
  memStore: ExpeditionStorePayload,
  currentKey: string,
  currentRecord: ExpeditionRecord,
  currentEntries: readonly ExpeditionJournalEntry[],
  hasUnsavedChanges: boolean,
): {
  readonly store: ExpeditionStorePayload;
  readonly record: ExpeditionRecord;
  readonly entries: ExpeditionJournalEntry[];
} {
  const mergedRings: Record<string, ExpeditionRecord> = { ...diskStore.rings };
  if (hasUnsavedChanges) {
    for (const [key, rec] of Object.entries(memStore.rings)) {
      const existing = mergedRings[key];
      mergedRings[key] = existing ? mergeExpeditionRecords(existing, rec) : rec;
    }
  }
  const diskCur = mergedRings[currentKey];
  const record = diskCur
    ? mergeExpeditionRecords(currentRecord, diskCur)
    : hasUnsavedChanges
      ? currentRecord
      : createEmptyExpeditionRecord();
  mergedRings[currentKey] = record;
  const entries = [...mergeJournalEntries(currentEntries, diskStore.entries ?? [])];
  return { store: { v: 1, rings: mergedRings, entries }, record, entries };
}
