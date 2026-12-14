// Wires the first-lap model and HUD into the running page (`?flags=first-lap`, #4929).
// It talks to the cairn, journal, glider and postcard features only through the document
// events and keys they already answer, so it works whether or not each of them is on.
import type { RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { LapRecord } from '@arcward/sim';
import {
  FIELD_JOURNAL_ACTION_EVENT,
  type FieldJournalActionDetail,
  RING_THERMALS_EVENT,
  SIGNAL_CAIRNS_ACTION_EVENT,
  SIGNAL_CAIRNS_EVENT,
  SIGNAL_CAIRNS_READY_EVENT,
} from '@arcward/ui';
import type { App } from '../app.ts';
import { playLapChime } from './chime.ts';
import { createFirstLapModel, type FirstLapModel, type LapCairnCandidate } from './model.ts';
import { FIRST_LAP_OPEN_EVENT, mountFirstLapUi } from './ui.ts';

export interface FirstLapController {
  readonly model: FirstLapModel;
  stop(): void;
}

export interface AttachFirstLapOptions {
  readonly doc?: Document;
  readonly win?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  readonly playChime?: () => void;
  /** Initial card visibility (false tucks idle bare `/` offer until opened from Tools / active lap). */
  readonly initialVisible?: boolean;
}

function readCairns(detail: unknown): LapCairnCandidate[] | null {
  if (!detail || typeof detail !== 'object') return null;
  const d = detail as { active?: unknown; cairns?: unknown };
  if (d.active !== true || !Array.isArray(d.cairns)) return [];
  const out: LapCairnCandidate[] = [];
  for (const c of d.cairns as { id?: unknown; pos?: RingPos }[]) {
    if (c && typeof c.id === 'string' && c.pos && typeof c.pos === 'object') {
      out.push({ id: c.id, pos: c.pos });
    }
  }
  return out;
}

function safeStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function attachFirstLap(
  app: Pick<App, 'spec' | 'sim' | 'readCurrentView' | 'onRingChange' | 'ringRealTime'>,
  opts: AttachFirstLapOptions = {},
): FirstLapController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win === undefined ? globalThis : opts.win;
  const storage = opts.storage === undefined ? safeStorage() : opts.storage;
  let stopped = false;

  const dispatch = (type: string, detail?: unknown): void => {
    try {
      doc.dispatchEvent(new CustomEvent(type, { detail }));
    } catch {
      // The other feature is optional.
    }
  };

  const syncLapCairn = (): void => {
    const cairn = model.lapCairn;
    if (cairn) {
      dispatch(SIGNAL_CAIRNS_ACTION_EVENT, {
        type: 'setLapCairn',
        id: cairn.id,
        pos: cairn.pos,
      });
    } else {
      dispatch(SIGNAL_CAIRNS_ACTION_EVENT, { type: 'clearLapCairn' });
    }
  };

  const onComplete = (lap: LapRecord): void => {
    obs.event('first-lap.complete', {
      mode: lap.mode,
      direction: lap.direction,
      first: lap.first,
      lapLengthM: lap.lapLengthM,
      simS: lap.completedSimS - lap.startedSimS,
    });
    // The journal writes a pinned `lap` entry at the lap cairn with its distance (`#5164`),
    // matching sim's `lapJournalEntryRequest`. Nothing listens unless the field journal is on.
    const journalDetail: FieldJournalActionDetail = {
      action: 'record-lap',
      pos: {
        ts0: lap.cairnPos.ts0,
        s: lap.cairnPos.s,
        u: lap.cairnPos.u,
        h: lap.cairnPos.h,
      },
      lapLengthM: lap.lapLengthM,
      simTimeS: Math.max(0, lap.completedSimS),
    };
    dispatch(FIELD_JOURNAL_ACTION_EVENT, journalDetail);
    (opts.playChime ?? playLapChime)();
  };

  const initialVisible = opts.initialVisible !== false;
  const ui = mountFirstLapUi(doc, {
    initialVisible,
    ...(initialVisible ? {} : { onClose: () => ui.setVisible(false) }),
    onStart: () => {
      const out = model.start();
      if (!out.ok) return;
      obs.event('first-lap.start', { placedNew: out.placedNew });
      // Mark the lap cairn directly with its own `'lap'` colour on the arch (#4981); no plain
      // beacon is added to the player's cairn log. The lap still works when cairns are off.
      syncLapCairn();
    },
    onAbandon: () => {
      if (model.abandon()) {
        obs.event('first-lap.abandon', {});
        syncLapCairn();
      }
    },
    onDismiss: () => model.dismiss(),
    get onPostcard() {
      if (!doc.querySelector('.aw-postcard-host')) return undefined;
      return () => {
        model.dismiss();
        // The postcard feature's own shortcut; it frames and saves the picture.
        doc.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', key: 'p', bubbles: true }));
      };
    },
  });

  const model = createFirstLapModel({
    storage,
    onChange: (state) => {
      if (!stopped) ui.render(state);
    },
    onComplete,
  });
  model.setRing(app.spec);
  if (model.lapCairn) syncLapCairn();

  const initial = app.readCurrentView?.();
  // AppViewSnapshot only carries the preview clock. On a real-time ring wait for
  // the first worker view rather than starting a lap with a preview timestamp.
  if (initial && !app.ringRealTime) model.onView(initial.pos, initial.timeS, initial.mode);

  const runWithCairnSync = (fn: () => void): void => {
    const prevId = model.lapCairn?.id ?? null;
    fn();
    if ((model.lapCairn?.id ?? null) !== prevId) syncLapCairn();
  };

  const offView = app.sim?.on('view', (m) => {
    if (!stopped && m?.pos)
      runWithCairnSync(() => model.onView(m.pos, m.ringNowS ?? m.timeS, m.mode));
  });
  const offCraft = app.sim?.on('craft', (m) => {
    if (!stopped && m) model.setCraft(m.tier, m.mounted);
  });
  const offRing = app.onRingChange?.((next) => {
    if (!stopped) {
      model.setRing(next.spec);
      syncLapCairn();
    }
  });

  const onCairns = (ev: Event): void => {
    const detail = (ev as CustomEvent<{ active?: unknown } | null>).detail;
    const cairns = readCairns(detail);
    if (cairns === null) return;
    model.setCairns(cairns);
    if (detail?.active === true && model.lapCairn) {
      syncLapCairn();
    }
  };
  const onThermals = (ev: Event): void => {
    const d = (ev as CustomEvent<{ active?: unknown; gliding?: unknown } | null>).detail;
    model.setGliding(Boolean(d && d.active === true && d.gliding));
  };
  const onVisibilityChange = (): void => {
    if (stopped) return;
    const vis = (doc as { visibilityState?: unknown }).visibilityState;
    if (vis === 'visible') {
      runWithCairnSync(() => model.sync());
      return;
    }
    runWithCairnSync(() => model.flush());
  };
  const onPageHide = (): void => {
    if (stopped) return;
    runWithCairnSync(() => model.flush());
  };
  const onOpenLap = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault();
    ui.setVisible(true);
  };
  doc.addEventListener(SIGNAL_CAIRNS_EVENT, onCairns);
  doc.addEventListener(RING_THERMALS_EVENT, onThermals);
  doc.addEventListener(FIRST_LAP_OPEN_EVENT, onOpenLap);
  doc.addEventListener('visibilitychange', onVisibilityChange);
  win?.addEventListener?.('pagehide', onPageHide);
  dispatch(SIGNAL_CAIRNS_READY_EVENT);

  return {
    model,
    stop() {
      if (stopped) return;
      stopped = true;
      model.flush();
      dispatch(SIGNAL_CAIRNS_ACTION_EVENT, { type: 'clearLapCairn' });
      offView?.();
      offCraft?.();
      offRing?.();
      doc.removeEventListener(SIGNAL_CAIRNS_EVENT, onCairns);
      doc.removeEventListener(RING_THERMALS_EVENT, onThermals);
      doc.removeEventListener(FIRST_LAP_OPEN_EVENT, onOpenLap);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      win?.removeEventListener?.('pagehide', onPageHide);
      ui.remove();
    },
  };
}
