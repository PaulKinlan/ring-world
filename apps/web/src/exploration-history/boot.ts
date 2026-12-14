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
  readonly knownGenerators?: ReadonlySet<string> | null;
  readonly getCurrentSession?: () => ExplorationRawSnapshot['currentSession'];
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
 * `storage` or `arcward:exploration-history-refresh` while open).
 */
export function attachExplorationHistory(
  opts: ExplorationHistoryControllerOptions,
): ExplorationHistoryController {
  let latestIndex: ExplorationHistoryIndex | null = null;
  let disposed = false;

  const loadAndRender = async (): Promise<ExplorationHistoryIndex> => {
    const raw = opts.snapshotReader
      ? await opts.snapshotReader()
      : await readExplorationSnapshotFromBrowser({
          storage: opts.storage,
          indexedDB: opts.indexedDB,
          currentSession: opts.getCurrentSession?.() ?? null,
        });
    const builtAtMs = opts.now ? opts.now() : Date.now();
    const index = aggregateExplorationHistory(raw, {
      knownGenerators: opts.knownGenerators,
      builtAtMs,
    });
    if (!disposed) {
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
    onRefresh: () => {
      void loadAndRender();
    },
    photoLoader: opts.photoLoader,
  });

  const onStorageChange = (): void => {
    if (!disposed && panel.isOpen()) {
      void loadAndRender();
    }
  };

  const onRefreshEvent = (): void => {
    if (!disposed && panel.isOpen()) {
      void loadAndRender();
    }
  };

  const win = opts.win ?? (typeof window !== 'undefined' ? window : null);
  win?.addEventListener?.('storage', onStorageChange);
  opts.doc.addEventListener?.(EXPLORATION_HISTORY_REFRESH_EVENT, onRefreshEvent);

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
      win?.removeEventListener?.('storage', onStorageChange);
      opts.doc.removeEventListener?.(EXPLORATION_HISTORY_REFRESH_EVENT, onRefreshEvent);
      panel.dispose();
    },
  };
}
