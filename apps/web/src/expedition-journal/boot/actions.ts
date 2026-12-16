import { obs } from '@arcward/obs';
import type { App } from '../../app.ts';
import { addressPath } from '../../base-path.ts';
import { addressFromView } from '../../world.ts';
import {
  createEmptyExpeditionRecord,
  createJournalEntry,
  type ExpeditionJournalEntry,
  type ExpeditionRecord,
  filterJournalEntries,
  formatExpeditionTravelogue,
  formatJournalEntriesMarkdown,
  JOURNAL_FILTER_MODES,
  type JournalFilterMode,
  MAX_JOURNAL_ENTRIES,
  resolveExpeditionJournalOrigin,
  resolveJournalGeneratorId,
  resolveJournalHabitatClass,
  resolveJournalStripLabel,
  stepExpeditionRecord,
} from '../model.ts';
import { downloadJournalMarkdown, SAVE_WARNING_TEXT } from '../save-warning.ts';
import { copyViaHiddenTextarea, setJournalDialogOpen } from './dom.ts';
import type { JournalRenderer } from './render.ts';
import {
  type AttachExpeditionJournalOptions,
  COPY_FEEDBACK_MS,
  type JournalBootState,
  readPoseSample,
  safeCall,
} from './types.ts';

interface JournalActionsContext {
  readonly app: App;
  readonly safeOpts: AttachExpeditionJournalOptions;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly nowFn: () => number;
  readonly state: JournalBootState;
  readonly renderer: JournalRenderer;
}

export interface JournalActions {
  setOpen(next: boolean): void;
  sampleNow(nowMs?: number): ExpeditionRecord;
  addEntry(note?: string, nowMs?: number): ExpeditionJournalEntry | null;
  togglePin(id: string): boolean;
  removeEntry(id: string): boolean;
  setFilter(nextFilter: JournalFilterMode): void;
  setSearchQuery(nextQuery: string): void;
  getMarkdownLogText(): string;
  copyTravelogue(): Promise<string | null>;
  copyMarkdownLog(): Promise<string | null>;
  exportMarkdownFallback(): void;
  resetRecord(): void;
}

export function createJournalActions(actx: JournalActionsContext): JournalActions {
  const { app, safeOpts, doc, win, nowFn, state, renderer } = actx;

  const setOpen = (next: boolean): void => {
    if (state.stopped) return;
    const want = Boolean(next);
    if (state.open === want) return;
    state.open = want;
    if (state.dom) {
      if (state.open) {
        if (state.dirty) renderer.flushStorage();
        renderer.syncDom();
      }
      setJournalDialogOpen(state.dom, doc, state.open);
    }
    renderer.emitEvent();
  };

  const sampleNow = (nowMs = nowFn()): ExpeditionRecord => {
    if (state.stopped) return state.record;
    const spec = state.activeSpec ?? app?.spec;
    if (!spec) return state.record;
    const { pos, mode, timeS } = readPoseSample(app);
    const dtS = state.prevSampleMs !== null ? Math.max(0, (nowMs - state.prevSampleMs) / 1000) : 0;
    const { next, newlyUnlocked } = stepExpeditionRecord(state.record, {
      spec,
      prevPos: state.prevPos,
      pos,
      mode,
      dtS,
      timeS,
      nowMs,
    });
    state.prevPos = pos;
    state.prevSampleMs = nowMs;
    if (next !== state.record) {
      state.record = next;
      renderer.scheduleSave();
      renderer.syncDom();
      if (newlyUnlocked.length > 0) {
        safeCall(() => obs.event('expedition-journal.milestone', { count: newlyUnlocked.length }));
      }
    }
    return state.record;
  };

  const buildDeepLink = (): string => {
    const origin = resolveExpeditionJournalOrigin(win?.location?.origin);
    if (state.activeSpec && app?.address) {
      try {
        const sample = readPoseSample(app);
        const addr = addressFromView(state.activeSpec, app.address, {
          pos: sample.pos,
          look: sample.look,
          timeS: sample.timeS,
        });
        return `${origin}${addressPath(addr)}`;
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
      copyViaHiddenTextarea(doc, text);
      return;
    }
    throw new Error('clipboard unavailable');
  };

  const addEntry = (note?: string, nowMs = nowFn()): ExpeditionJournalEntry | null => {
    if (state.stopped) return null;
    const spec = state.activeSpec ?? app?.spec;
    if (!spec) return null;
    const sample = readPoseSample(app);
    const worldName = spec.name || app?.address?.ring || 'Arcward Ring';
    state.entrySeq += 1;
    const entry = createJournalEntry({
      spec,
      pos: sample.pos,
      mode: sample.mode,
      note,
      worldName,
      deepLinkUrl: buildDeepLink(),
      nowMs,
      id: `ej-${Math.trunc(nowMs).toString(36)}-${state.entrySeq.toString(36)}`,
    });
    state.entries = [entry, ...state.entries].slice(0, MAX_JOURNAL_ENTRIES);
    state.dirty = true;
    renderer.flushStorage();
    renderer.syncDom();
    if (state.dom && !state.saveFailed) {
      const stripNote = entry.stripLabel ? ` (${entry.stripLabel})` : '';
      state.dom.statusEl.textContent = `Logged entry on ${entry.generator}${stripNote}.`;
    }
    renderer.emitEvent();
    return entry;
  };

  const togglePin = (id: string): boolean => {
    if (state.stopped) return false;
    let found = false;
    let nextPinned = false;
    state.entries = state.entries.map((item) => {
      if (item.id !== id) return item;
      found = true;
      nextPinned = !item.pinned;
      return { ...item, pinned: nextPinned };
    });
    if (!found) return false;
    state.dirty = true;
    renderer.flushStorage();
    renderer.syncDom();
    if (state.dom && !state.saveFailed) {
      state.dom.statusEl.textContent = nextPinned ? 'Entry pinned.' : 'Entry unpinned.';
    }
    renderer.emitEvent();
    return true;
  };

  const removeEntry = (id: string): boolean => {
    if (state.stopped) return false;
    const next = state.entries.filter((item) => item.id !== id);
    if (next.length === state.entries.length) return false;
    state.entries = next;
    state.dirty = true;
    renderer.flushStorage();
    renderer.syncDom();
    if (state.dom && !state.saveFailed)
      state.dom.statusEl.textContent = 'Entry removed from journal.';
    renderer.emitEvent();
    return true;
  };

  const setFilter = (nextFilter: JournalFilterMode): void => {
    if (state.stopped) return;
    if (!JOURNAL_FILTER_MODES.includes(nextFilter)) return;
    state.filter = nextFilter;
    renderer.syncDom();
    renderer.emitEvent();
  };

  const setSearchQuery = (nextQuery: string): void => {
    if (state.stopped) return;
    state.searchQuery = typeof nextQuery === 'string' ? nextQuery : '';
    renderer.renderEntriesDom();
    renderer.emitEvent();
  };

  const getMarkdownLogText = (): string => {
    const spec = state.activeSpec ?? app?.spec;
    const worldName = spec?.name || app?.address?.ring || 'Arcward Ring';
    const filtered = filterJournalEntries(
      state.entries,
      state.filter,
      state.currentKey,
      state.searchQuery,
    );
    return formatJournalEntriesMarkdown({
      entries: filtered,
      filter: state.filter,
      worldName,
      query: state.searchQuery,
    });
  };

  const copyTravelogue = async (): Promise<string | null> => {
    if (state.stopped) return null;
    sampleNow();
    const spec = state.activeSpec ?? app?.spec;
    const sample = readPoseSample(app);
    const worldName = spec?.name || app?.address?.ring || 'Arcward Ring';
    const md = formatExpeditionTravelogue({
      worldName,
      isCylinder: spec?.ends === 'caps',
      record: state.record,
      deepLinkUrl: buildDeepLink(),
      generator: resolveJournalGeneratorId(spec),
      habitatClass: resolveJournalHabitatClass(spec),
      stripLabel: resolveJournalStripLabel(spec, sample.pos),
    });
    try {
      await writeClipboardText(md);
      if (state.stopped) return null;
      if (state.dom) state.dom.statusEl.textContent = 'Copied Markdown travelogue to clipboard.';
      safeCall(() =>
        obs.event('expedition-journal.copy', {
          milestones: Object.keys(state.record.milestones).length,
        }),
      );
      return md;
    } catch {
      if (!state.stopped && state.dom) {
        state.dom.statusEl.textContent = 'Could not copy travelogue to clipboard.';
      }
      return null;
    }
  };

  const copyMarkdownLog = async (): Promise<string | null> => {
    if (state.stopped) return null;
    const filtered = filterJournalEntries(
      state.entries,
      state.filter,
      state.currentKey,
      state.searchQuery,
    );
    const md = getMarkdownLogText();
    try {
      await writeClipboardText(md);
      if (state.stopped) return null;
      const filterText =
        state.filter === 'pinned'
          ? 'Pinned'
          : state.filter === 'open-ring'
            ? 'Open Ring'
            : state.filter === 'oneill'
              ? "O'Neill"
              : state.filter === 'this-world'
                ? 'This World'
                : 'All';
      if (state.dom) {
        state.dom.statusEl.textContent = `Copied ${filtered.length} ${filtered.length === 1 ? 'entry' : 'entries'} (${filterText}) as Markdown.`;
        state.dom.copyLogBtn.textContent = 'Copied Markdown!';
        if (state.copyFeedbackTimer !== null) {
          clearTimeout(state.copyFeedbackTimer);
          state.copyFeedbackTimer = null;
        }
        if (typeof setTimeout === 'function') {
          state.copyFeedbackTimer = setTimeout(() => {
            state.copyFeedbackTimer = null;
            if (!state.stopped && state.dom) {
              state.dom.copyLogBtn.textContent = 'Copy Markdown Log';
            }
          }, COPY_FEEDBACK_MS);
        }
      }
      safeCall(() =>
        obs.event('expedition-journal.copy_log', {
          count: filtered.length,
          filter: state.filter,
          hasQuery: state.searchQuery.trim().length > 0,
        }),
      );
      return md;
    } catch {
      if (!state.stopped && state.dom) {
        state.dom.statusEl.textContent = 'Could not copy Markdown log to clipboard.';
      }
      return null;
    }
  };

  const exportMarkdownFallback = (): void => {
    if (state.stopped) return;
    const spec = state.activeSpec ?? app?.spec;
    const worldName = spec?.name || app?.address?.ring || 'Arcward Ring';
    const md = formatJournalEntriesMarkdown({
      entries: state.entries,
      filter: 'all',
      worldName,
      query: '',
    });
    if (downloadJournalMarkdown(doc, win, md)) {
      if (state.dom) {
        state.dom.statusEl.textContent = state.saveFailed
          ? `${SAVE_WARNING_TEXT} Exported Markdown.`
          : 'Markdown log exported.';
      }
      return;
    }
    void copyMarkdownLog();
  };

  const resetRecord = (): void => {
    if (state.stopped) return;
    state.record = createEmptyExpeditionRecord();
    state.prevPos = null;
    state.prevSampleMs = null;
    state.dirty = true;
    renderer.flushStorage();
    renderer.syncDom();
    if (state.dom && !state.saveFailed) {
      state.dom.statusEl.textContent = 'Logbook reset for this ring.';
    }
    renderer.emitEvent();
  };

  return {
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
    exportMarkdownFallback,
    resetRecord,
  };
}
