// Lightweight UI-ready pill signal & KeyJ/action/travel triggers for `?flags=field-journal` (#1109, #4765).
// Loaded lazily inside flag `apply()` so bare `/` cold boot skips @arcward/{worldgen,sim,address,ui} until used.
import type { RingPos } from '@arcward/core';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { FieldJournalController } from './boot.ts';

const FIELD_JOURNAL_EVENT = 'arcward:field-journal';
const FIELD_JOURNAL_READY_EVENT = 'arcward:field-journal-ready';
const FIELD_JOURNAL_ACTION_EVENT = 'arcward:field-journal-action';
const ACTIVATE_TRAVEL_M = 25;

function shouldHandleJournalHotkey(ev: KeyboardEvent, doc: Document): boolean {
  if (!ev || !doc) return false;
  if (
    ev.defaultPrevented ||
    ev.repeat ||
    ev.isComposing ||
    ev.keyCode === 229 ||
    ev.ctrlKey ||
    ev.metaKey ||
    ev.altKey ||
    ev.shiftKey
  ) {
    return false;
  }
  if (ev.code !== 'KeyJ') return false;
  if (isEditableKeyTarget(ev, doc)) return false;
  if (hasOpenModalDialog(doc)) return false;
  if (isCleanViewActive(doc)) return false;
  return true;
}

function approxMoveSqM(a: RingPos, b: RingPos): number {
  const ds = (b.ts0 - a.ts0) * 64 + (b.s - a.s);
  const du = b.u - a.u;
  return ds * ds + du * du;
}

/** Keeps the UI pill active and defers full `journal/boot.ts` load until open, action, or travel. */
export interface AttachFieldJournalStubOptions {
  readonly showTrigger?: boolean;
}

export function attachFieldJournalStub(
  app: App,
  opts: AttachFieldJournalStubOptions = {},
): () => void {
  const showTrigger = opts?.showTrigger !== false;
  let stopped = false;
  let loading = false;
  let handle: FieldJournalController | undefined;
  let pendingOpenDialog = false;
  const pendingActions: unknown[] = [];
  let spawnPos: RingPos | null = null;

  const doc = typeof document !== 'undefined' ? document : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;

  const dispatchPanelState = (openDialog?: boolean): void => {
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(
        new CustomEvent(FIELD_JOURNAL_EVENT, {
          detail: openDialog
            ? { active: true, showTrigger, openDialog: true }
            : { active: true, showTrigger },
        }),
      );
    } catch {
      // Ignore stub document CustomEvent failures.
    }
  };

  const cleanupStubListeners = (): void => {
    doc?.removeEventListener?.(FIELD_JOURNAL_READY_EVENT, onReady);
    doc?.removeEventListener?.(FIELD_JOURNAL_ACTION_EVENT, onAction);
    doc?.removeEventListener?.('arcward:open-field-journal', onStubOpenEvent);
    doc?.removeEventListener?.('click', onPanelClick, true);
    win?.removeEventListener?.('keydown', onKeyDown);
    offSurvey?.();
    offDiscovery?.();
    offView?.();
  };

  const activate = (openDialog = false): void => {
    if (stopped) return;
    if (openDialog) pendingOpenDialog = true;
    if (handle || loading) return;
    loading = true;
    void import('./boot.ts').then(
      ({ attachFieldJournal }) => {
        loading = false;
        cleanupStubListeners();
        if (stopped) return;
        handle = attachFieldJournal(app, { showTrigger });
        if (pendingOpenDialog) {
          pendingOpenDialog = false;
          dispatchPanelState(true);
        }
        if (doc && typeof CustomEvent === 'function' && pendingActions.length > 0) {
          for (const detail of pendingActions.splice(0)) {
            try {
              doc.dispatchEvent(new CustomEvent(FIELD_JOURNAL_ACTION_EVENT, { detail }));
            } catch {
              // Ignore action replay errors.
            }
          }
        }
      },
      () => {
        loading = false;
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );
  };

  const onStubOpenEvent = (ev: Event): void => {
    if (stopped || handle) return;
    ev.preventDefault?.();
    activate(true);
  };

  const onReady = (): void => {
    if (!stopped && !handle) dispatchPanelState();
  };

  const onAction = (ev: Event): void => {
    if (stopped || handle) return;
    const detail = (ev as CustomEvent<unknown>)?.detail;
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      pendingActions.push(detail);
    }
    activate();
  };

  const onPanelClick = (ev: Event): void => {
    if (stopped || handle) return;
    const target = ev.target;
    if (target && typeof (target as Element).closest === 'function') {
      if ((target as Element).closest('[data-panel="field-journal"] .aw-journal-open-btn')) {
        activate(false);
      }
    }
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || handle || !doc) return;
    if (!shouldHandleJournalHotkey(ev, doc)) return;
    ev.preventDefault();
    activate(true);
  };

  doc?.addEventListener?.(FIELD_JOURNAL_READY_EVENT, onReady);
  doc?.addEventListener?.(FIELD_JOURNAL_ACTION_EVENT, onAction);
  doc?.addEventListener?.('arcward:open-field-journal', onStubOpenEvent);
  doc?.addEventListener?.('click', onPanelClick, true);
  win?.addEventListener?.('keydown', onKeyDown);

  const offSurvey = app.sim?.on?.('survey', () => activate());
  const offDiscovery = app.sim?.on?.('discovery', () => activate());
  const offView = app.sim?.on?.('view', (m) => {
    if (!m?.pos) return;
    if (!spawnPos) {
      spawnPos = { ...m.pos };
      return;
    }
    if (approxMoveSqM(spawnPos, m.pos) >= ACTIVATE_TRAVEL_M * ACTIVATE_TRAVEL_M) {
      activate();
    }
  });

  dispatchPanelState();

  return () => {
    stopped = true;
    pendingActions.length = 0;
    cleanupStubListeners();
    handle?.stop();
    handle = undefined;
  };
}
