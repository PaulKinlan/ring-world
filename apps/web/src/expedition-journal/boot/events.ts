import { obs } from '@arcward/obs';
import type { App } from '../../app.ts';
import { JOURNAL_LIVE_EVENTS } from '../live-hooks.ts';
import {
  createEmptyExpeditionRecord,
  EXPEDITION_JOURNAL_STORAGE_KEY,
  loadJournalStore,
  ringJournalKey,
  shouldHandleExpeditionJournalEscape,
  shouldIgnoreExpeditionJournalHotkey,
} from '../model.ts';
import { mergeStorePreservingUnsaved } from '../save-warning.ts';
import type { JournalActions } from './actions.ts';
import type { JournalRenderer } from './render.ts';
import { type JournalBootState, safeCall } from './types.ts';

interface JournalEventsContext {
  readonly app: App;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly storage: Storage | null;
  readonly sampleMs: number;
  readonly nowFn: () => number;
  readonly state: JournalBootState;
  readonly renderer: JournalRenderer;
  readonly actions: JournalActions;
}

export function attachJournalListeners(ectx: JournalEventsContext): () => void {
  const { app, doc, win, storage, sampleMs, nowFn, state, renderer, actions } = ectx;

  const onLiveWorldEvent = (ev: Event): void => {
    if (state.stopped || !ev) return;
    if (state.seenLiveEvents.has(ev)) return;
    state.seenLiveEvents.add(ev);
    const now = nowFn();
    const detail = (ev as CustomEvent<unknown>).detail;
    const milestone = state.liveEventTracker.evaluate(ev.type, detail, now);
    if (!milestone) return;
    actions.addEntry(milestone.note, now);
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
          if (state.stopped || !update?.spec) return;
          renderer.flushStorage();
          state.liveEventTracker.reset();
          state.activeSpec = update.spec;
          state.currentKey = ringJournalKey(state.activeSpec);
          const merged = mergeStorePreservingUnsaved(
            loadJournalStore(storage),
            state.store,
            state.currentKey,
            createEmptyExpeditionRecord(),
            state.entries,
            state.dirty,
          );
          state.store = merged.store;
          state.record = merged.record;
          state.entries = merged.entries;
          state.prevPos = null;
          state.prevSampleMs = null;
          renderer.syncDom();
          renderer.emitEvent();
        })
      : undefined;

  const onStorage = (ev: StorageEvent): void => {
    if (state.stopped) return;
    if (ev.storageArea != null && storage != null && ev.storageArea !== storage) return;
    if (ev.key !== null && ev.key !== EXPEDITION_JOURNAL_STORAGE_KEY) return;
    const remoteStore = loadJournalStore(storage);
    const hasRemoteRing = remoteStore.rings[state.currentKey] !== undefined;
    const hasRemoteEntries = (remoteStore.entries?.length ?? 0) > 0;
    if (hasRemoteRing || hasRemoteEntries) {
      const merged = mergeStorePreservingUnsaved(
        remoteStore,
        state.store,
        state.currentKey,
        state.record,
        state.entries,
        state.dirty,
      );
      state.store = merged.store;
      state.record = merged.record;
      state.entries = merged.entries;
      renderer.syncDom();
      renderer.emitEvent();
    }
    if (state.dirty) renderer.flushStorage();
  };
  win?.addEventListener('storage', onStorage as EventListener);

  const retryPendingSave = (): void => {
    if (!state.stopped && state.dirty) renderer.flushStorage();
  };
  const onVisibilityChange = (): void => {
    if (doc?.visibilityState === 'hidden' || doc?.visibilityState === 'visible') {
      retryPendingSave();
    }
  };
  win?.addEventListener('pagehide', retryPendingSave);
  win?.addEventListener('focus', retryPendingSave);
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (state.stopped || !doc) return;
    if (state.open && shouldHandleExpeditionJournalEscape(ev, doc, state.dom?.dialog ?? null)) {
      ev.preventDefault();
      actions.setOpen(false);
      return;
    }
    if (shouldIgnoreExpeditionJournalHotkey(ev, doc)) return;
    ev.preventDefault();
    actions.setOpen(!state.open);
  };
  win?.addEventListener('keydown', onKeyDown as EventListener, true);

  const onOpenExpeditionJournal = (ev: Event): void => {
    if (state.stopped) return;
    ev.preventDefault();
    actions.setOpen(!state.open);
  };
  doc?.addEventListener?.('arcward:open-expedition-journal', onOpenExpeditionJournal);

  const timer =
    typeof setInterval === 'function'
      ? setInterval(() => {
          if (!state.stopped) actions.sampleNow();
        }, sampleMs)
      : null;

  actions.sampleNow();
  renderer.syncDom();
  renderer.emitEvent();

  return (): void => {
    if (state.stopped) return;
    state.stopped = true;
    state.open = false;
    if (timer !== null) safeCall(() => clearInterval(timer));
    if (state.copyFeedbackTimer !== null) {
      const pendingCopyTimer = state.copyFeedbackTimer;
      state.copyFeedbackTimer = null;
      safeCall(() => clearTimeout(pendingCopyTimer));
    }
    renderer.flushStorage();
    state.liveEventTracker.reset();
    for (const eventName of JOURNAL_LIVE_EVENTS) {
      safeCall(() => doc?.removeEventListener?.(eventName, onLiveWorldEvent as EventListener));
      safeCall(() => win?.removeEventListener?.(eventName, onLiveWorldEvent as EventListener));
    }
    safeCall(offRingChange);
    safeCall(() => win?.removeEventListener('storage', onStorage as EventListener));
    safeCall(() => win?.removeEventListener('pagehide', retryPendingSave));
    safeCall(() => win?.removeEventListener('focus', retryPendingSave));
    safeCall(() => doc?.removeEventListener?.('visibilitychange', onVisibilityChange));
    safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));
    safeCall(() =>
      doc?.removeEventListener?.('arcward:open-expedition-journal', onOpenExpeditionJournal),
    );
    safeCall(() => state.aiSummaryHandle?.dispose());
    state.aiSummaryHandle = null;
    safeCall(() => state.dom?.remove());
    state.dom = null;
    renderer.emitEvent();
  };
}
