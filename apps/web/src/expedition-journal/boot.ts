// Lazy-loaded Live Explorer Odometer, Journey Milestones, Auto-Stamped Field Log & Shareable Travelogue (`?flags=expedition-journal`, #3540, v2 #3927, v3).
// `#5106`-clean: zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`.
import type { RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import { attachJournalAiSummary } from '../chrome-caps/ui-triggers.ts';
import { createJournalActions } from './boot/actions.ts';
import { acquireJournalStyle, EXPEDITION_JOURNAL_CSS } from './boot/css.ts';
import { mountJournalDom } from './boot/dom.ts';
import { attachJournalListeners } from './boot/events.ts';
import { createJournalRenderer } from './boot/render.ts';
import {
  type AttachExpeditionJournalOptions,
  type ExpeditionJournalController,
  type JournalBootState,
  SAMPLE_MS,
} from './boot/types.ts';
import { createJournalLiveEventTracker } from './live-hooks.ts';
import {
  createEmptyExpeditionRecord,
  formatJournalGeneratorName,
  loadJournalStore,
  ringJournalKey,
} from './model.ts';

export {
  type AttachExpeditionJournalOptions,
  EXPEDITION_JOURNAL_CSS,
  type ExpeditionJournalController,
};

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

  const activeSpec: RingSpec | undefined = app?.spec;
  const currentKey = ringJournalKey(activeSpec);
  const store = loadJournalStore(storage);
  const state: JournalBootState = {
    stopped: false,
    open: false,
    activeSpec,
    currentKey,
    store,
    record: store.rings[currentKey] ?? createEmptyExpeditionRecord(),
    entries: [...(store.entries ?? [])],
    filter: 'all',
    searchQuery: '',
    entrySeq: 0,
    prevPos: null,
    prevSampleMs: null,
    dirty: false,
    saveFailed: false,
    saveTimer: null,
    copyFeedbackTimer: null,
    liveEventTracker: createJournalLiveEventTracker(),
    seenLiveEvents: new WeakSet<Event>(),
    dom: null,
    aiSummaryHandle: null,
  };

  const renderer = createJournalRenderer({ app, doc, storage, state });
  const actions = createJournalActions({
    app,
    safeOpts,
    doc,
    win,
    nowFn,
    state,
    renderer,
  });

  const mountTrigger = safeOpts.mountTrigger !== false;
  if (doc) {
    state.dom = mountJournalDom(
      doc,
      {
        mountTrigger,
        onToggleOpen: () => actions.setOpen(!state.open),
        onClose: () => actions.setOpen(false),
        onCopy: () => {
          void actions.copyTravelogue();
        },
        onCopyMarkdownLog: () => {
          void actions.copyMarkdownLog();
        },
        onExport: () => actions.exportMarkdownFallback(),
        onReset: () => actions.resetRecord(),
        onAddEntry: (note) => {
          actions.addEntry(note);
        },
        onSearchChange: (nextQuery) => actions.setSearchQuery(nextQuery),
        onFilterChange: (nextFilter) => actions.setFilter(nextFilter),
        onTogglePin: (id) => {
          actions.togglePin(id);
        },
        onDeleteEntry: (id) => {
          actions.removeEntry(id);
        },
      },
      acquireJournalStyle,
    );
    if (state.dom) {
      state.aiSummaryHandle = attachJournalAiSummary({
        doc,
        win,
        actionsHost: state.dom.actionsEl,
        summaryParent: state.dom.dialog,
        insertBeforeEl: state.dom.statusEl,
        getDigestInput: () =>
          state.entries.length > 0
            ? state.entries.map((e) => ({
                title: e.note,
                ring: e.worldName,
                biome: formatJournalGeneratorName(e.generator),
                altitudeM: e.altitudeM,
                ...(e.stripLabel ? { detail: e.stripLabel } : {}),
              }))
            : actions.getMarkdownLogText(),
        onStatus: (msg) => {
          if (state.dom && !state.stopped) state.dom.statusEl.textContent = msg;
        },
      });
    }
  }

  const stop = attachJournalListeners({
    app,
    doc,
    win,
    storage,
    sampleMs,
    nowFn,
    state,
    renderer,
    actions,
  });

  return {
    get open() {
      return state.open;
    },
    get record() {
      return state.record;
    },
    get ringKey() {
      return state.currentKey;
    },
    get entries() {
      return state.entries;
    },
    get filter() {
      return state.filter;
    },
    get searchQuery() {
      return state.searchQuery;
    },
    setOpen: actions.setOpen,
    sampleNow: actions.sampleNow,
    addEntry: actions.addEntry,
    togglePin: actions.togglePin,
    removeEntry: actions.removeEntry,
    setFilter: actions.setFilter,
    setSearchQuery: actions.setSearchQuery,
    getMarkdownLogText: actions.getMarkdownLogText,
    copyTravelogue: actions.copyTravelogue,
    copyMarkdownLog: actions.copyMarkdownLog,
    resetRecord: actions.resetRecord,
    stop,
  };
}
