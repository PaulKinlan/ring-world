// Lazy controller connecting federated read-only storage extractors, on-demand photo bytes,
// live storage/import refresh listeners, and confirmed travel navigation (#5983).
// Zero background scans or IndexedDB reads occur on first paint before `open()` is requested.
import { aggregateExplorationHistory } from './aggregator.ts';
import { mountExplorationHistoryPanel } from './panel.ts';
import { readExplorationSnapshotFromBrowser, type StorageLikeReader } from './sources.ts';
import type {
  ExplorationHistoryIndex,
  ExplorationRawSnapshot,
  HistoryPhotoLoader,
  HistoryTravelTarget,
} from './types.ts';

export const EXPLORATION_HISTORY_REFRESH_EVENT = 'arcward:exploration-history-refresh';

export interface ExplorationHistoryControllerOptions {
  readonly doc: Document;
  readonly win?: Window | null;
  readonly container?: HTMLElement | null;
  readonly showTrigger?: boolean;
  readonly storage?: StorageLikeReader | null;
  readonly indexedDB?: IDBFactory | null;
  readonly knownGenerators?:
    | ReadonlySet<string>
    | (() => Promise<ReadonlySet<string> | null> | ReadonlySet<string> | null)
    | null;
  readonly getCurrentSession?: () =>
    | ExplorationRawSnapshot['currentSession']
    | Promise<ExplorationRawSnapshot['currentSession']>;
  readonly onRingChange?: ((listener: () => void) => () => void) | null;
  readonly onConfirmTravel: (target: HistoryTravelTarget) => void;
  readonly photoLoader?: HistoryPhotoLoader;
  readonly now?: () => number;
  readonly snapshotReader?: () => Promise<ExplorationRawSnapshot>;
}

export interface ExplorationHistoryController {
  open(): Promise<ExplorationHistoryIndex>;
  refresh(): Promise<ExplorationHistoryIndex>;
  close(): void;
  getIndex(): ExplorationHistoryIndex | null;
  readonly panel: ReturnType<typeof mountExplorationHistoryPanel>;
  dispose(): void;
}

/**
 * Mounts the Exploration History UI launcher with zero first-paint storage scans.
 * Storage is queried only when `open()` or `refresh()` is triggered (and updates live on
 * `storage`, `arcward:exploration-history-refresh`, or `onRingChange` while open).
 */
export function attachExplorationHistory(
  opts: ExplorationHistoryControllerOptions,
): ExplorationHistoryController {
  let latestIndex: ExplorationHistoryIndex | null = null;
  let disposed = false;
  let loadSeq = 0;

  const resolveKnownGenerators = async (): Promise<ReadonlySet<string> | null | undefined> => {
    const genOpt = opts.knownGenerators;
    if (typeof genOpt === 'function') return await genOpt();
    return genOpt;
  };

  const loadAndRender = async (): Promise<ExplorationHistoryIndex> => {
    const seq = ++loadSeq;
    const [raw, knownGenerators] = await Promise.all([
      opts.snapshotReader
        ? opts.snapshotReader()
        : (async () => {
            const currentSession = opts.getCurrentSession ? await opts.getCurrentSession() : null;
            return await readExplorationSnapshotFromBrowser({
              storage: opts.storage,
              indexedDB: opts.indexedDB,
              currentSession,
            });
          })(),
      resolveKnownGenerators(),
    ]);
    const builtAtMs = opts.now ? opts.now() : Date.now();
    const index = aggregateExplorationHistory(raw, {
      knownGenerators,
      builtAtMs,
    });
    if (!disposed && seq === loadSeq) {
      latestIndex = index;
      panel.setIndex(index);
    }
    return index;
  };

  const panel = mountExplorationHistoryPanel({
    doc: opts.doc,
    container: opts.container,
    showTrigger: opts.showTrigger,
    onConfirmTravel: opts.onConfirmTravel,
    onOpen: () => {
      if (!disposed) {
        void loadAndRender();
      }
    },
    onRefresh: () => {
      if (!disposed) {
        void loadAndRender();
      }
    },
    photoLoader: opts.photoLoader,
  });

  const refreshIfOpen = (): void => {
    if (!disposed && panel.isOpen()) {
      void loadAndRender();
    }
  };

  let unsubRingChange: (() => void) | undefined;
  if (typeof opts.onRingChange === 'function') {
    try {
      unsubRingChange = opts.onRingChange(refreshIfOpen);
    } catch {
      unsubRingChange = undefined;
    }
  }

  const win = opts.win ?? (typeof window !== 'undefined' ? window : null);
  win?.addEventListener?.('storage', refreshIfOpen);
  opts.doc.addEventListener?.(EXPLORATION_HISTORY_REFRESH_EVENT, refreshIfOpen);

  const openAndLoad = async (): Promise<ExplorationHistoryIndex> => {
    panel.open();
    return await loadAndRender();
  };

  return {
    open: openAndLoad,
    refresh: loadAndRender,
    close: () => panel.close(),
    getIndex: () => latestIndex,
    panel,
    dispose() {
      disposed = true;
      loadSeq += 1;
      try {
        unsubRingChange?.();
      } catch {
        // Ignore teardown errors from caller-supplied ring listener removers.
      }
      unsubRingChange = undefined;
      win?.removeEventListener?.('storage', refreshIfOpen);
      opts.doc.removeEventListener?.(EXPLORATION_HISTORY_REFRESH_EVENT, refreshIfOpen);
      panel.dispose();
    },
  };
}
