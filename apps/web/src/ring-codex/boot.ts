// Lazy runtime for `?flags=ring-codex` (Refs #736, #1844): mounts the live-indexed 4-tab
// Ringworld Field Codex, search/tab filtering, persistent bookmarks, and Alt+Shift+K toggle.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  buildRingCodex,
  type CodexDocument,
  type CodexEntry,
  type CodexStorageLike,
  type CodexTabId,
  loadCodexBookmarks,
  RING_CODEX_TOGGLE_KEY,
  saveCodexBookmarks,
  searchCodexEntries,
  shouldIgnoreCodexHotkey,
} from './codex.ts';
import { type CodexUi, createCodexUi } from './ui.ts';

export const RING_CODEX_EVENT = 'ring-codex';

export interface AttachCodexOptions {
  /** Override Document for headless or isolated unit tests. */
  document?: Document;
  /** Override Window for headless or isolated unit tests. */
  window?: Window;
  /** Optional storage override for bookmark tests (`null` disables persistence). */
  storage?: CodexStorageLike | null;
  /** Open the Field Codex drawer immediately on attach (default: false). */
  initialOpen?: boolean;
}

export interface CodexSnapshot {
  readonly open: boolean;
  readonly activeTab: CodexTabId | 'all';
  readonly query: string;
  readonly ringName: string;
  readonly ringClass: string;
  readonly entries: readonly CodexEntry[];
  readonly bookmarks: readonly string[];
}

export interface CodexController {
  setOpen(open: boolean): void;
  toggleOpen(): void;
  selectTab(tab: CodexTabId | 'all'): void;
  setQuery(query: string): void;
  toggleBookmark(id: string): boolean;
  snapshot(): CodexSnapshot;
  stop(): void;
}

function isBenchShotSearch(search: string | undefined): boolean {
  if (!search) return false;
  try {
    return new URLSearchParams(search).get('benchShot') === '1';
  } catch {
    return false;
  }
}

function emitObsEvent(payload: Record<string, string | number | boolean>): void {
  try {
    obs.event(RING_CODEX_EVENT, payload);
  } catch {
    // Telemetry failures never interrupt the UI or game loop.
  }
}

/** Attaches the live Ringworld Field Codex HUD and Alt+Shift+K hotkey to the running App. */
export function attachRingCodex(app: App, opts: AttachCodexOptions = {}): CodexController {
  const doc = opts.document ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.window ?? (typeof window !== 'undefined' ? window : undefined);
  const storage = opts.storage;

  let codexDoc: CodexDocument = buildRingCodex(app.spec);
  let open = opts.initialOpen === true;
  let activeTab: CodexTabId | 'all' = 'all';
  let query = '';
  let stopped = false;
  const bookmarks = new Set<string>(loadCodexBookmarks(storage));

  const getFilteredEntries = (): readonly CodexEntry[] =>
    searchCodexEntries(codexDoc.entries, activeTab, query);

  if (isBenchShotSearch(win?.location?.search)) {
    return {
      setOpen() {},
      toggleOpen() {},
      selectTab() {},
      setQuery() {},
      toggleBookmark() {
        return false;
      },
      snapshot: () => ({
        open: false,
        activeTab: 'all',
        query: '',
        ringName: codexDoc.ringName,
        ringClass: codexDoc.ringClass,
        entries: codexDoc.entries,
        bookmarks: [...bookmarks],
      }),
      stop() {
        stopped = true;
      },
    };
  }

  let ui: CodexUi | undefined;

  const syncUi = (): void => {
    if (!ui || stopped) return;
    ui.sync({
      open,
      ringName: codexDoc.ringName,
      activeTab,
      query,
      entries: getFilteredEntries(),
      bookmarks,
    });
  };

  const setOpen = (nextOpen: boolean): void => {
    if (stopped || open === nextOpen) return;
    open = nextOpen;
    emitObsEvent({ action: open ? 'open' : 'close', ring: codexDoc.ringName });
    syncUi();
  };

  const selectTab = (tab: CodexTabId | 'all'): void => {
    if (stopped || activeTab === tab) return;
    activeTab = tab;
    emitObsEvent({ action: 'tab', tab });
    syncUi();
  };

  const setQuery = (nextQuery: string): void => {
    if (stopped || query === nextQuery) return;
    query = nextQuery;
    syncUi();
  };

  const toggleBookmark = (id: string): boolean => {
    if (stopped || !id) return false;
    let saved: boolean;
    if (bookmarks.has(id)) {
      bookmarks.delete(id);
      saved = false;
    } else {
      bookmarks.add(id);
      saved = true;
    }
    saveCodexBookmarks([...bookmarks], storage);
    emitObsEvent({ action: saved ? 'bookmark' : 'unbookmark', id });
    syncUi();
    return saved;
  };

  if (doc) {
    ui = createCodexUi(doc, {
      onToggleOpen() {
        setOpen(!open);
      },
      onSelectTab(tab) {
        selectTab(tab);
      },
      onSearch(nextQuery) {
        setQuery(nextQuery);
      },
      onToggleBookmark(id) {
        toggleBookmark(id);
      },
    });
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (
      open &&
      !e.defaultPrevented &&
      !e.repeat &&
      !e.isComposing &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.code === 'Escape'
    ) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      setOpen(false);
      return;
    }
    if (e.code !== RING_CODEX_TOGGLE_KEY) return;
    if (shouldIgnoreCodexHotkey(e, doc)) return;
    if (typeof e.preventDefault === 'function') e.preventDefault();
    setOpen(!open);
  };

  win?.addEventListener('keydown', onKeyDown as EventListener);
  const unsubscribeRing = app.onRingChange?.(() => {
    if (stopped) return;
    codexDoc = buildRingCodex(app.spec);
    syncUi();
  });

  syncUi();

  return {
    setOpen,
    toggleOpen() {
      setOpen(!open);
    },
    selectTab,
    setQuery,
    toggleBookmark,
    snapshot() {
      return {
        open,
        activeTab,
        query,
        ringName: codexDoc.ringName,
        ringClass: codexDoc.ringClass,
        entries: getFilteredEntries(),
        bookmarks: [...bookmarks],
      };
    },
    stop() {
      if (stopped) return;
      stopped = true;
      win?.removeEventListener('keydown', onKeyDown as EventListener);
      unsubscribeRing?.();
      ui?.dispose();
      ui = undefined;
    },
  };
}
