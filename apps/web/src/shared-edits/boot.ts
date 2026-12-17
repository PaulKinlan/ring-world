// Runtime bridge & WCAG 2.2 AA HUD for `?flags=shared-edits` (Phase-3 Shared World Edits):
// - Enforces strict `/r/` zero-network silence (only syncs on `/w/<ring>` shared worlds)
// - Bridges `SHARED_EDITS_OP_EVENT` (`arcward:shared-edits-op`) into `SharedEditsClient`
// - Dispatches `SHARED_EDITS_STATUS_EVENT` & `SHARED_EDITS_DELTA_EVENT`
// - Mounts the zero-`innerHTML` (#5106) edits pill + drawer on `Alt+Shift+X` (hidden in `.aw-clean`)
import type { App } from '../app.ts';
import { localizeShortcutLabel } from '../keyboard-guards.ts';
import { sharedWorldRing } from '../shared-world/ring-spec-header.ts';
import {
  createSharedEditsClient,
  type SharedEditsClient,
  type SubmitEditClientResult,
} from './client.ts';
import {
  acquireHudStyle,
  buildDrawerFeedRow,
  clearDrawerChildren,
  createLocalHistoryHider,
  dispatchSharedEditsDocEvent as dispatchDocEvent,
  resolveDrawerHistoryUiState,
} from './drawer-history.ts';
import { registerSharedEditsHost } from './player-tools.ts';
import {
  buildSharedEditsSummaryText,
  classifySharedEditAuthor,
  filterSharedEditEntries,
  formatSharedWorldSyncLine,
  isSharedEditsCleanViewActive,
  isSharedWorldPathname,
  parseSharedWorldSyncFeedback,
  SHARED_EDITS_DELTA_EVENT,
  SHARED_EDITS_OP_EVENT,
  SHARED_EDITS_STATUS_EVENT,
  SHARED_EDITS_TOGGLE_KEY,
  SHARED_WORLD_SYNC_EVENT_NAME,
  type SharedEditActivityFilter,
  type SharedEditCategoryFilter,
  type SharedEditDeltaEventDetail,
  type SharedEditOpInput,
  type SharedEditsStatus,
  type SharedWorldSyncFeedback,
  shouldHandleSharedEditsEscape,
  shouldToggleSharedEditsHud,
} from './types.ts';

const STYLE_ATTR = 'data-aw-shared-edits-style';
const MAX_FEED_ITEMS = 6;

export const SHARED_EDITS_HUD_CSS = `
.aw-se-root {
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  color: #f1f5f9;
  pointer-events: auto;
}
.aw-se-root:has(.aw-se-drawer:not([hidden])) {
  z-index: 50; /* HUD ladder: open non-modal drawer (#4734) */
}
:where(
  body:has(.aw-oneill-pill:not([hidden])),
  body:has(.aw-first-light:not([hidden])),
  body:has(.aw-sd-host:not([hidden])),
  body:has(.aw-live-presence:not([hidden])),
  body:has(.aw-mcpc-trigger:not([hidden]))
) .aw-se-root {
  top: 108px;
}
:where(
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])),
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-live-presence:not([hidden])):has(.aw-oneill-pill:not([hidden])),
  body:has(.aw-live-presence:not([hidden])):has(.aw-first-light:not([hidden])),
  body:has(.aw-live-presence:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-mcpc-trigger:not([hidden])):has(.aw-oneill-pill:not([hidden])),
  body:has(.aw-mcpc-trigger:not([hidden])):has(.aw-first-light:not([hidden])),
  body:has(.aw-mcpc-trigger:not([hidden])):has(.aw-sd-host:not([hidden]))
) .aw-se-root {
  top: 152px;
}
:where(
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-live-presence:not([hidden])):has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])),
  body:has(.aw-live-presence:not([hidden])):has(.aw-oneill-pill:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-mcpc-trigger:not([hidden])):has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))
) .aw-se-root {
  top: 196px;
}
html.aw-clean .aw-se-root,
body.aw-clean .aw-se-root,
.aw-ui.aw-clean .aw-se-root,
.aw-clean .aw-se-root,
body:has(.aw-ui.aw-clean) .aw-se-root {
  display: none;
}
.aw-se-pill {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 999px;
  background: rgba(12, 18, 26, 0.9);
  color: #f8fafc;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.01em;
  cursor: pointer;
  min-height: 32px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.aw-se-pill:hover:not(:disabled) {
  background: rgba(20, 30, 44, 0.96);
  border-color: rgba(186, 230, 253, 0.65);
}
.aw-se-pill:focus-visible,
.aw-se-btn:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-se-drawer {
  box-sizing: border-box;
  width: 316px;
  max-width: calc(100dvw - 28px);
  max-height: calc(100dvh - 200px);
  overflow-y: auto;
  border-radius: 12px;
  border: 1px solid rgba(148, 163, 184, 0.4);
  background: rgba(12, 18, 26, 0.94);
  color: #f1f5f9;
  padding: 12px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-se-root[hidden],
.aw-se-pill[hidden],
.aw-se-drawer[hidden] {
  display: none;
}
.aw-se-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-se-title {
  font-size: 13px;
  font-weight: 700;
  color: #f8fafc;
  margin: 0;
}
.aw-se-meta {
  font-size: 12px;
  color: #cbd5e1;
  line-height: 1.4;
}
.aw-se-counts {
  font-size: 12px;
  color: #e2e8f0;
  font-variant-numeric: tabular-nums;
}
.aw-se-sync-status {
  font-size: 11px;
  color: #e2e8f0;
  background: #0b1424;
  border: 1px solid rgba(125, 211, 252, 0.35);
  border-radius: 7px;
  padding: 5px 8px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
}
.aw-se-sync-status[data-sync-alert="1"] {
  border-color: rgba(251, 191, 36, 0.65);
  color: #fef3c7;
}
.aw-se-sync-status[hidden] {
  display: none;
}
.aw-se-notice {
  font-size: 12px;
  color: #fde68a;
  min-height: 16px;
  line-height: 1.35;
}
.aw-se-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-se-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 8px;
  background: rgba(30, 41, 59, 0.9);
  color: #f8fafc;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  min-height: 30px;
}
.aw-se-btn:hover:not(:disabled) {
  background: rgba(51, 65, 85, 0.95);
}
.aw-se-btn[aria-pressed="true"] {
  background: rgba(14, 116, 144, 0.92);
  border-color: #7dd3fc;
}
.aw-se-copy-btn {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-se-copy-btn:hover:not(:disabled) {
  background: #0369a1;
  border-color: #bae6fd;
}
.aw-se-pill:disabled,
.aw-se-btn:disabled,
.aw-se-copy-btn:disabled,
.aw-se-filter-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.aw-se-copy-status {
  font-size: 11px;
  color: #bae6fd;
  min-height: 15px;
  line-height: 1.35;
}
.aw-se-search-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.aw-se-search {
  box-sizing: border-box;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 30px;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid rgba(148, 163, 184, 0.45);
  background: #0b1424;
  color: #f8fafc;
  font: inherit;
  font-size: 12px;
}
.aw-se-search::placeholder {
  color: #94a3b8;
}
.aw-se-search:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-se-search-clear[hidden],
.aw-se-empty[hidden] {
  display: none;
}
.aw-se-empty {
  margin: 2px 0 0;
  font-size: 11px;
  color: #cbd5e1;
}
.aw-se-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.aw-se-filter-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.42);
  border-radius: 999px;
  background: #172033;
  color: #f1f5f9;
  padding: 3px 9px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  min-height: 26px;
}
.aw-se-filter-btn:hover:not(:disabled) {
  background: #1e293b;
  border-color: rgba(186, 230, 253, 0.65);
}
.aw-se-filter-btn:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-se-filter-btn[aria-pressed="true"] {
  background: #0369a1;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-se-filter-count {
  font-size: 11px;
  color: #bae6fd;
  line-height: 1.35;
}
.aw-se-feed {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 148px;
  overflow-y: auto;
  padding-top: 4px;
  border-top: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-se-feed-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.24);
  font-size: 11px;
}
.aw-se-feed-text {
  color: #e2e8f0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
}
.aw-se-author-badge {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 1px 7px;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
  flex: 0 0 auto;
}
.aw-se-author-badge--agent {
  background: #0f2942;
  border: 1px solid rgba(56, 189, 248, 0.6);
  color: #e0f2fe;
}
.aw-se-author-badge--human {
  background: #133126;
  border: 1px solid rgba(74, 222, 128, 0.55);
  color: #dcfce7;
}
@media (prefers-reduced-motion: reduce) {
  .aw-se-pill,
  .aw-se-btn,
  .aw-se-copy-btn,
  .aw-se-filter-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-se-drawer,
  .aw-se-sync-status,
  .aw-se-sync-status[data-sync-alert="1"],
  .aw-se-author-badge,
  .aw-se-author-badge--agent,
  .aw-se-author-badge--human {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-se-title,
  .aw-se-meta,
  .aw-se-counts,
  .aw-se-notice,
  .aw-se-copy-status,
  .aw-se-empty {
    color: CanvasText;
  }
  .aw-se-pill,
  .aw-se-pill:hover:not(:disabled),
  .aw-se-pill:focus-visible,
  .aw-se-btn,
  .aw-se-btn:hover:not(:disabled),
  .aw-se-btn:focus-visible,
  .aw-se-copy-btn,
  .aw-se-copy-btn:hover:not(:disabled),
  .aw-se-copy-btn:focus-visible,
  .aw-se-filter-btn,
  .aw-se-filter-btn:hover:not(:disabled),
  .aw-se-filter-btn:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-se-pill:disabled,
  .aw-se-btn:disabled,
  .aw-se-copy-btn:disabled,
  .aw-se-filter-btn:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border: 1px solid GrayText;
    opacity: 1;
  }
  .aw-se-search,
  .aw-se-search:focus-visible {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-se-search::placeholder {
    color: GrayText;
    opacity: 1;
  }
  .aw-se-btn[aria-pressed="true"],
  .aw-se-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-se-filter-btn[aria-pressed="true"],
  .aw-se-filter-btn[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-se-pill:focus-visible,
  .aw-se-btn:focus-visible,
  .aw-se-copy-btn:focus-visible,
  .aw-se-filter-btn:focus-visible,
  .aw-se-search:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

export interface SharedEditsController {
  readonly client: SharedEditsClient;
  readonly open: boolean;
  setOpen(open: boolean): void;
  toggleOpen(): boolean;
  getFilter(): SharedEditActivityFilter;
  setFilter(filter: SharedEditActivityFilter): void;
  getCategoryFilter(): SharedEditCategoryFilter;
  setCategoryFilter(category: SharedEditCategoryFilter): void;
  getSearchQuery(): string;
  setSearchQuery(query: string): void;
  getSummaryText(): string;
  copySummary(): Promise<boolean>;
  getSyncFeedback(): SharedWorldSyncFeedback | null;
  submitEdit(input: SharedEditOpInput): SubmitEditClientResult;
  status(): SharedEditsStatus;
  stop(): void;
}

export interface AttachSharedEditsOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly pathname?: string;
  readonly origin?: string;
  readonly authorId?: string;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
  readonly pollIntervalMs?: number;
  readonly copyText?: (text: string) => Promise<void> | void;
  readonly mountHud?: boolean;
  /** Open the Shared World Edits drawer immediately upon attach (used by lazy click / `Alt+Shift+X`). */
  readonly startOpen?: boolean;
  /** Mounts the resting bottom-right Edits pill (bare `/` sets `false` so Tools/Options open it). */
  readonly mountTrigger?: boolean;
}

/** Attaches the shared edits client and HUD to `app`; no network at all on `/r/` worlds. */
export function attachSharedEdits(
  app: App,
  opts: AttachSharedEditsOptions = {},
): SharedEditsController {
  const safeOpts: AttachSharedEditsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc =
    safeOpts.doc !== undefined ? safeOpts.doc : typeof document !== 'undefined' ? document : null;
  const win =
    safeOpts.win !== undefined ? safeOpts.win : typeof window !== 'undefined' ? window : null;
  const pathname =
    typeof safeOpts.pathname === 'string'
      ? safeOpts.pathname
      : typeof win?.location?.pathname === 'string'
        ? win.location.pathname
        : '/r/';
  const sharedMode = isSharedWorldPathname(pathname);
  const showRestingTrigger = sharedMode || safeOpts.mountTrigger !== false;

  let stopped = false;
  let drawerOpen = false;
  let activeFilter: SharedEditActivityFilter = 'all';
  let activeCategory: SharedEditCategoryFilter = 'all';
  let searchQuery = '';
  let syncFeedback: SharedWorldSyncFeedback | null = null;
  let syncNoticeText: string | null = null;
  let localHistoryNotice: string | null = null;
  let lastHandoffCount = 0;
  let lastSyncRollbackCount = 0;
  const seenSyncEvents = new WeakSet<Event>();
  const historyHider = createLocalHistoryHider();

  let pillBtn: HTMLButtonElement | null = null;
  let drawerEl: HTMLDivElement | null = null;
  let modeMetaEl: HTMLDivElement | null = null;
  let countsEl: HTMLDivElement | null = null;
  let syncStatusEl: HTMLDivElement | null = null;
  let noticeEl: HTMLDivElement | null = null;
  let copyStatusEl: HTMLDivElement | null = null;
  let searchInputEl: HTMLInputElement | null = null;
  let searchClearBtn: HTMLButtonElement | null = null;
  let emptyEl: HTMLParagraphElement | null = null;
  let filterCountEl: HTMLDivElement | null = null;
  let feedEl: HTMLDivElement | null = null;
  let filterButtons: Map<SharedEditActivityFilter, HTMLButtonElement> = new Map();
  let categoryButtons: Map<SharedEditCategoryFilter, HTMLButtonElement> = new Map();
  let hideAgentsBtn: HTMLButtonElement | null = null;
  let undoBtn: HTMLButtonElement | null = null;
  let historyBtn: HTMLButtonElement | null = null;
  let rootEl: HTMLDivElement | null = null;
  let releaseStyle: (() => void) | null = null;

  const renderActivityFeed = (): void => {
    if (stopped || !filterCountEl || !feedEl || !doc) return;
    for (const [key, btn] of filterButtons) {
      btn.setAttribute('aria-pressed', String(activeFilter === key));
    }
    for (const [cat, btn] of categoryButtons) {
      btn.setAttribute('aria-pressed', String(activeCategory === cat));
    }
    if (
      searchInputEl &&
      doc.activeElement !== searchInputEl &&
      searchInputEl.value !== searchQuery
    ) {
      searchInputEl.value = searchQuery;
    }
    if (searchClearBtn) {
      searchClearBtn.hidden = searchQuery.trim().length === 0;
    }
    const allOps = client.activeOps();
    const st = client.status();
    let ownPendingCount = 0;
    let ownConfirmedCount = 0;
    for (const op of allOps) {
      if (op.authorId !== st.authorId) continue;
      if (op.state === 'pending') ownPendingCount += 1;
      else ownConfirmedCount += 1;
    }
    const hiddenCount = st.sharedMode ? historyHider.hiddenActiveCount(allOps) : 0;
    const feedOps = st.sharedMode ? historyHider.filterFeed(allOps) : allOps;
    let visibleConfirmedCount = 0;
    let agentTotal = 0;
    let humanTotal = 0;
    for (const op of feedOps) {
      if (op.state === 'confirmed') visibleConfirmedCount += 1;
      if (classifySharedEditAuthor(op.authorId, op.authorKind).kind === 'agent') agentTotal += 1;
      else humanTotal += 1;
    }
    const ui = resolveDrawerHistoryUiState({
      sharedMode: st.sharedMode,
      ownPendingCount,
      ownConfirmedCount,
      visibleConfirmedCount,
      hiddenCount,
    });
    if (undoBtn) {
      undoBtn.textContent = ui.undoLabel;
      undoBtn.disabled = ui.undoDisabled;
      undoBtn.title = ui.undoTitle;
    }
    if (historyBtn) {
      historyBtn.textContent = ui.secondaryLabel;
      historyBtn.disabled = ui.secondaryDisabled;
      historyBtn.title = ui.secondaryTitle;
    }
    const visible = filterSharedEditEntries(feedOps, activeFilter, activeCategory, searchQuery);
    const filterTag =
      activeFilter === 'agent' ? 'AI Agents' : activeFilter === 'human' ? 'Humans' : 'All';
    const catTag =
      activeCategory === 'pins'
        ? ' · Pins'
        : activeCategory === 'notes'
          ? ' · Notes'
          : activeCategory === 'routes'
            ? ' · Routes'
            : '';
    const hiddenTag = hiddenCount > 0 ? ` · ${hiddenCount} hidden locally` : '';
    filterCountEl.textContent =
      visible.length > 0
        ? `Showing ${visible.length} (${filterTag}${catTag}) · ${agentTotal} AI · ${humanTotal} Explorer${hiddenTag}`
        : `No matching ${filterTag.toLowerCase()}${catTag.toLowerCase()} edits (${agentTotal} AI · ${humanTotal} Explorer${hiddenTag})`;
    if (emptyEl) {
      emptyEl.hidden = visible.length > 0;
    }

    clearDrawerChildren(feedEl);
    for (const op of visible.slice(0, MAX_FEED_ITEMS)) {
      feedEl.appendChild(buildDrawerFeedRow(doc, op));
    }
  };

  const renderSyncFeedback = (): void => {
    if (stopped || !syncStatusEl) return;
    if (!syncFeedback) {
      syncStatusEl.hidden = true;
      syncStatusEl.textContent = '';
      syncStatusEl.removeAttribute?.('data-sync-alert');
      return;
    }
    syncStatusEl.hidden = false;
    syncStatusEl.textContent = formatSharedWorldSyncLine(syncFeedback);
    const hasAlert =
      Math.max(syncFeedback.rejectedCount, syncFeedback.evictedCount) > 0 ||
      !syncFeedback.online ||
      syncFeedback.lastError !== null;
    if (hasAlert) {
      syncStatusEl.setAttribute('data-sync-alert', '1');
    } else {
      syncStatusEl.removeAttribute?.('data-sync-alert');
    }
  };

  const renderHud = (st: SharedEditsStatus): void => {
    if (stopped || !pillBtn || !modeMetaEl || !countsEl || !noticeEl || !hideAgentsBtn) return;
    const badge = !st.sharedMode
      ? 'Local'
      : st.pendingCount > 0
        ? `${st.pendingCount} pending`
        : `${st.syncedCount} synced`;
    pillBtn.textContent = `Edits · ${badge} (${localizeShortcutLabel('Alt+Shift+X', win?.navigator)})`;
    pillBtn.setAttribute('aria-expanded', String(drawerOpen));
    const chunkLabel = st.activeChunk
      ? `chunk (${st.activeChunk.chunkX}, ${st.activeChunk.chunkY}, ${st.activeChunk.chunkZ})`
      : 'chunk (0, 0, 0)';
    modeMetaEl.textContent = st.sharedMode
      ? `Shared /w/ sync (${st.online ? 'online' : 'offline'}) · ${chunkLabel}`
      : `Untouched /r/ (zero network) · ${chunkLabel}`;
    countsEl.textContent = `Pending: ${st.pendingCount} · Synced: ${st.syncedCount} · Rolled back: ${st.rolledBackCount}`;
    renderSyncFeedback();
    noticeEl.textContent = localHistoryNotice ?? st.lastNotice ?? syncNoticeText ?? '';
    hideAgentsBtn.setAttribute('aria-pressed', String(st.hideAgents));
    hideAgentsBtn.textContent = st.hideAgents ? 'AI Edits: Hidden' : 'Hide AI Edits';
    renderActivityFeed();
  };

  const readPos = () => {
    try {
      // Presence can already deliver shard notices before the first sim tick.
      // Use the spawn / port snapshot when no shared view is available yet.
      return app?.readLiveView?.()?.pos ?? app?.readCurrentView?.()?.pos;
    } catch {
      return undefined;
    }
  };

  const initialRing = sharedWorldRing(app?.spec);
  const client = createSharedEditsClient({
    origin: safeOpts.origin,
    ringKey: initialRing?.ringKey ?? '',
    ringSpecHeader: initialRing?.specHeader, // one key per shared world (#5901)
    circumferenceM: app?.spec?.circumferenceM ?? 262_144,
    ends: app?.spec?.ends,
    bands: app?.spec?.bands,
    generator: app?.spec?.generator,
    authorId: safeOpts.authorId,
    sharedMode,
    fetchFn: safeOpts.fetchFn,
    now: safeOpts.now,
    pollIntervalMs: safeOpts.pollIntervalMs,
    readPos,
    doc,
    win,
    onStatusChange: (st) => {
      renderHud(st);
      dispatchDocEvent(doc, SHARED_EDITS_STATUS_EVENT, st);
    },
    onDelta: (detail: SharedEditDeltaEventDetail) => {
      if (detail.reason !== 'filter') localHistoryNotice = null;
      renderActivityFeed();
      dispatchDocEvent(doc, SHARED_EDITS_DELTA_EVENT, detail);
    },
  });

  const initialPos = readPos();
  if (initialPos) client.setPosition(initialPos);

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    drawerOpen = Boolean(next);
    if (drawerEl) drawerEl.hidden = !drawerOpen;
    if (rootEl && !showRestingTrigger) rootEl.hidden = !drawerOpen;
    if (pillBtn) pillBtn.setAttribute('aria-expanded', String(drawerOpen));
  };

  const toggleOpen = (): boolean => {
    setOpen(!drawerOpen);
    return drawerOpen;
  };

  const setFilter = (next: SharedEditActivityFilter): void => {
    if (stopped) return;
    activeFilter = next === 'agent' || next === 'human' ? next : 'all';
    renderActivityFeed();
  };

  const setCategoryFilter = (next: SharedEditCategoryFilter): void => {
    if (stopped) return;
    activeCategory = next === 'pins' || next === 'notes' || next === 'routes' ? next : 'all';
    renderActivityFeed();
  };

  const setSearchQuery = (next: string): void => {
    if (stopped) return;
    searchQuery = typeof next === 'string' ? next : '';
    renderActivityFeed();
  };

  const getSummaryText = (): string =>
    buildSharedEditsSummaryText(client.status(), client.activeOps(), {
      authorFilter: activeFilter,
      categoryFilter: activeCategory,
      query: searchQuery,
      ringName: app?.spec?.name,
    });

  const copySummary = async (): Promise<boolean> => {
    if (stopped) return false;
    const text = getSummaryText();
    const setStatus = (msg: string) => {
      if (!stopped && copyStatusEl) copyStatusEl.textContent = msg;
    };
    if (typeof safeOpts.copyText === 'function') {
      try {
        await safeOpts.copyText(text);
        setStatus('Copied shared edits summary.');
        return true;
      } catch {
        setStatus('Could not copy shared edits summary.');
        return false;
      }
    }
    const nav = win?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
    if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
      try {
        await nav.clipboard.writeText(text);
        setStatus('Copied shared edits summary.');
        return true;
      } catch {
        // Fall through to execCommand fallback.
      }
    }
    if (doc && typeof doc.createElement === 'function' && typeof doc.execCommand === 'function') {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      (doc.body ?? doc.documentElement)?.appendChild(ta);
      try {
        ta.select();
        const ok = doc.execCommand('copy');
        setStatus(ok ? 'Copied shared edits summary.' : 'Could not copy shared edits summary.');
        return ok;
      } catch {
        setStatus('Could not copy shared edits summary.');
        return false;
      } finally {
        ta.remove();
      }
    }
    setStatus('Clipboard unavailable.');
    return false;
  };

  const focusPillButton = (): void => {
    if (!pillBtn || isSharedEditsCleanViewActive(doc)) return;
    safeCall(() => pillBtn?.focus?.());
  };

  const onRootKeyDown = (ev: Event): void => {
    const keyEv = ev as KeyboardEvent;
    if (keyEv.code === 'Escape' || keyEv.key === 'Escape') {
      if (drawerOpen && shouldHandleSharedEditsEscape(keyEv, doc)) {
        keyEv.preventDefault?.();
        keyEv.stopPropagation?.();
        setOpen(false);
        focusPillButton();
      }
      return;
    }
    const isPlainH =
      keyEv.code === 'KeyH' && !keyEv.altKey && !keyEv.ctrlKey && !keyEv.metaKey && !keyEv.shiftKey;
    const isToggle =
      keyEv.code === SHARED_EDITS_TOGGLE_KEY &&
      Boolean(keyEv.altKey) &&
      Boolean(keyEv.shiftKey) &&
      !keyEv.ctrlKey &&
      !keyEv.metaKey;
    if (isPlainH || isToggle) return;
    keyEv.stopPropagation?.();
  };

  const shouldMountHud =
    safeOpts.mountHud !== false && doc !== null && typeof doc.createElement === 'function';
  if (shouldMountHud && doc) {
    releaseStyle = acquireHudStyle(doc, STYLE_ATTR, SHARED_EDITS_HUD_CSS);

    rootEl = doc.createElement('div');
    rootEl.className = 'aw-se-root';
    rootEl.setAttribute('data-panel', 'shared-edits');
    if (!showRestingTrigger) rootEl.hidden = true;

    drawerEl = doc.createElement('div');
    drawerEl.className = 'aw-se-drawer';
    drawerEl.id = 'aw-shared-edits-drawer';
    drawerEl.hidden = true;
    drawerEl.setAttribute('role', 'region');
    drawerEl.setAttribute('aria-label', 'Shared World Edits');

    const head = doc.createElement('div');
    head.className = 'aw-se-head';
    const title = doc.createElement('h2');
    title.className = 'aw-se-title';
    title.textContent = 'Shared World Edits';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-se-btn';
    closeBtn.textContent = 'Close';
    closeBtn.setAttribute('aria-label', 'Close Shared World Edits drawer');
    closeBtn.addEventListener('click', () => {
      setOpen(false);
      focusPillButton();
    });
    head.appendChild(title);
    head.appendChild(closeBtn);

    modeMetaEl = doc.createElement('div');
    modeMetaEl.className = 'aw-se-meta';

    countsEl = doc.createElement('div');
    countsEl.className = 'aw-se-counts';

    syncStatusEl = doc.createElement('div');
    syncStatusEl.className = 'aw-se-sync-status';
    syncStatusEl.setAttribute('role', 'status');
    syncStatusEl.setAttribute('aria-live', 'polite');
    syncStatusEl.setAttribute('data-se-sync-status', '1');
    syncStatusEl.hidden = true;

    noticeEl = doc.createElement('div');
    noticeEl.className = 'aw-se-notice';
    noticeEl.setAttribute('aria-live', 'polite');

    const actions = doc.createElement('div');
    actions.className = 'aw-se-actions';

    hideAgentsBtn = doc.createElement('button');
    hideAgentsBtn.type = 'button';
    hideAgentsBtn.className = 'aw-se-btn';
    hideAgentsBtn.setAttribute('aria-pressed', 'false');
    hideAgentsBtn.textContent = 'Hide AI Edits';
    hideAgentsBtn.addEventListener('click', () => {
      client.setHideAgents(!client.status().hideAgents);
    });

    undoBtn = doc.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'aw-se-btn';
    undoBtn.setAttribute('data-action', 'undo-edit');
    undoBtn.textContent = 'Cancel Pending';
    undoBtn.addEventListener('click', () => {
      localHistoryNotice = null;
      if (client.status().sharedMode) client.undoPendingLocalOp();
      else client.undoLastLocalOp();
    });

    historyBtn = doc.createElement('button');
    historyBtn.type = 'button';
    historyBtn.className = 'aw-se-btn';
    historyBtn.setAttribute('data-action', 'local-history');
    historyBtn.textContent = 'Hide History';
    historyBtn.addEventListener('click', () => {
      const st = client.status();
      if (!st.sharedMode) {
        localHistoryNotice = null;
        void client.rollbackAuthorEdits();
        return;
      }
      const ops = client.activeOps();
      if (historyHider.hiddenActiveCount(ops) > 0) {
        const n = historyHider.unhideAll();
        localHistoryNotice = `Restored ${n} locally hidden ${n === 1 ? 'entry' : 'entries'} to drawer feed.`;
      } else {
        const n = historyHider.hideEntries(ops);
        localHistoryNotice =
          n > 0
            ? `Hid ${n} synced ${n === 1 ? 'entry' : 'entries'} from local drawer list only; world overlay & server edits stay active (rollback is admin-only).`
            : 'Only synced server edits can be hidden locally (rollback is admin-only).';
      }
      renderHud(client.status());
    });

    const copySummaryBtn = doc.createElement('button');
    copySummaryBtn.type = 'button';
    copySummaryBtn.className = 'aw-se-btn aw-se-copy-btn';
    copySummaryBtn.setAttribute('data-action', 'copy-summary');
    copySummaryBtn.textContent = 'Copy Summary';
    copySummaryBtn.addEventListener('click', () => {
      void copySummary();
    });

    actions.appendChild(hideAgentsBtn);
    actions.appendChild(undoBtn);
    actions.appendChild(historyBtn);
    actions.appendChild(copySummaryBtn);

    copyStatusEl = doc.createElement('div');
    copyStatusEl.className = 'aw-se-copy-status';
    copyStatusEl.setAttribute('role', 'status');
    copyStatusEl.setAttribute('aria-live', 'polite');
    copyStatusEl.setAttribute('data-se-copy-status', '1');

    const searchRow = doc.createElement('div');
    searchRow.className = 'aw-se-search-row';
    searchInputEl = doc.createElement('input');
    searchInputEl.type = 'search';
    searchInputEl.className = 'aw-se-search';
    searchInputEl.setAttribute('role', 'searchbox');
    searchInputEl.setAttribute('aria-label', 'Search shared edits');
    searchInputEl.placeholder = 'Search edits, authors, parts…';
    searchInputEl.addEventListener('input', () => {
      setSearchQuery(searchInputEl?.value ?? '');
    });
    searchClearBtn = doc.createElement('button');
    searchClearBtn.type = 'button';
    searchClearBtn.className = 'aw-se-btn aw-se-search-clear';
    searchClearBtn.setAttribute('data-action', 'clear-search');
    searchClearBtn.textContent = 'Clear';
    searchClearBtn.hidden = true;
    searchClearBtn.addEventListener('click', () => {
      setSearchQuery('');
      safeCall(() => searchInputEl?.focus?.());
    });
    searchRow.appendChild(searchInputEl);
    searchRow.appendChild(searchClearBtn);

    const catFilters = doc.createElement('div');
    catFilters.className = 'aw-se-filters';
    catFilters.setAttribute('role', 'group');
    catFilters.setAttribute('aria-label', 'Filter edits by category');
    categoryButtons = new Map();
    const catDefs: readonly { readonly id: SharedEditCategoryFilter; readonly label: string }[] = [
      { id: 'all', label: 'All' },
      { id: 'pins', label: 'Pins' },
      { id: 'notes', label: 'Notes' },
      { id: 'routes', label: 'Routes' },
    ];
    for (const def of catDefs) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-se-filter-btn';
      btn.setAttribute('data-category', def.id);
      btn.setAttribute('aria-pressed', String(activeCategory === def.id));
      btn.textContent = def.label;
      btn.addEventListener('click', () => {
        setCategoryFilter(def.id);
      });
      categoryButtons.set(def.id, btn);
      catFilters.appendChild(btn);
    }

    const filters = doc.createElement('div');
    filters.className = 'aw-se-filters';
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', 'Filter edits by author');
    filterButtons = new Map();
    const filterDefs: readonly { readonly id: SharedEditActivityFilter; readonly label: string }[] =
      [
        { id: 'all', label: 'All' },
        { id: 'agent', label: 'AI Agents' },
        { id: 'human', label: 'Humans' },
      ];
    for (const def of filterDefs) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-se-filter-btn';
      btn.setAttribute('data-filter', def.id);
      btn.setAttribute('aria-pressed', String(activeFilter === def.id));
      btn.textContent = def.label;
      btn.addEventListener('click', () => {
        setFilter(def.id);
      });
      filterButtons.set(def.id, btn);
      filters.appendChild(btn);
    }

    filterCountEl = doc.createElement('div');
    filterCountEl.className = 'aw-se-filter-count';
    filterCountEl.setAttribute('role', 'status');
    filterCountEl.setAttribute('aria-live', 'polite');
    filterCountEl.setAttribute('data-se-filter-count', '1');

    emptyEl = doc.createElement('p');
    emptyEl.className = 'aw-se-empty';
    emptyEl.setAttribute('data-se-empty', 'true');
    emptyEl.textContent = 'No shared edits match your current search or filters.';
    emptyEl.hidden = true;

    feedEl = doc.createElement('div');
    feedEl.className = 'aw-se-feed';
    feedEl.setAttribute('data-se-feed', '1');

    drawerEl.appendChild(head);
    drawerEl.appendChild(modeMetaEl);
    drawerEl.appendChild(countsEl);
    drawerEl.appendChild(syncStatusEl);
    drawerEl.appendChild(noticeEl);
    drawerEl.appendChild(actions);
    drawerEl.appendChild(copyStatusEl);
    drawerEl.appendChild(searchRow);
    drawerEl.appendChild(catFilters);
    drawerEl.appendChild(filters);
    drawerEl.appendChild(filterCountEl);
    drawerEl.appendChild(emptyEl);
    drawerEl.appendChild(feedEl);

    pillBtn = doc.createElement('button');
    pillBtn.type = 'button';
    pillBtn.className = 'aw-se-pill';
    pillBtn.setAttribute('aria-controls', drawerEl.id);
    pillBtn.setAttribute('aria-expanded', 'false');
    if (!showRestingTrigger) pillBtn.hidden = true;
    pillBtn.addEventListener('click', () => {
      toggleOpen();
    });

    rootEl.appendChild(drawerEl);
    rootEl.appendChild(pillBtn);
    rootEl.addEventListener('keydown', onRootKeyDown);
    (doc.body ?? doc.documentElement)?.appendChild(rootEl);
    renderHud(client.status());
  }

  const onWindowKeyDown = (ev: Event): void => {
    if (stopped) return;
    const keyEv = ev as KeyboardEvent;
    if (drawerOpen && shouldHandleSharedEditsEscape(keyEv, doc)) {
      keyEv.preventDefault?.();
      keyEv.stopPropagation?.();
      setOpen(false);
      focusPillButton();
      return;
    }
    if (!shouldToggleSharedEditsHud(keyEv, doc)) return;
    keyEv.preventDefault?.();
    toggleOpen();
  };
  // Capture phase: Escape closes the drawer before input capture calls preventDefault().
  const onOpenSharedEdits = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    toggleOpen();
  };
  safeCall(() => doc?.addEventListener?.('arcward:open-shared-edits', onOpenSharedEdits));
  safeCall(() => win?.addEventListener?.('keydown', onWindowKeyDown, true));

  const onOpEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<SharedEditOpInput> | undefined)?.detail;
    if (!detail || typeof detail !== 'object') return;
    localHistoryNotice = null;
    const res = client.submitEdit(detail);
    if (res.ok && res.queuedForNetwork) {
      void client.flushQueue();
    }
  };
  safeCall(() => doc?.addEventListener?.(SHARED_EDITS_OP_EVENT, onOpEvent));

  const onSharedWorldSync = (ev: Event): void => {
    if (stopped || !ev || seenSyncEvents.has(ev)) return;
    seenSyncEvents.add(ev);
    const detail = (ev as CustomEvent<unknown> | undefined)?.detail;
    const parsed = parseSharedWorldSyncFeedback(detail);
    if (!parsed) return;
    const prevHandoffs = lastHandoffCount;
    const prevRollbacks = lastSyncRollbackCount;
    const nextRollbacks = Math.max(parsed.rejectedCount, parsed.evictedCount);
    syncFeedback = parsed;
    lastHandoffCount = parsed.handoffCount;
    lastSyncRollbackCount = nextRollbacks;
    if (nextRollbacks > prevRollbacks) {
      localHistoryNotice = null;
      const delta = nextRollbacks - prevRollbacks;
      syncNoticeText =
        parsed.lastError ??
        `Sync rolled back ${delta} optimistic ${delta === 1 ? 'edit' : 'edits'} (rejected: ${parsed.rejectedCount}, evicted: ${parsed.evictedCount}).`;
    } else if (parsed.handoffCount > prevHandoffs) {
      const rLabel = parsed.region
        ? `region (${parsed.region.rs}, ${parsed.region.ru})`
        : 'next region';
      syncNoticeText = `Region handoff #${parsed.handoffCount} -> ${rLabel} (${parsed.activeRegions} active).`;
    } else if (!parsed.online) {
      syncNoticeText = 'Shared world offline — edits will retry when reconnected.';
    }
    renderSyncFeedback();
    if (noticeEl && !client.status().lastNotice && syncNoticeText) {
      noticeEl.textContent = syncNoticeText;
    }
  };
  // Passive doc -> win listener deduplicated by WeakSet<Event> so bubbled events never double-apply.
  safeCall(() =>
    doc?.addEventListener?.(SHARED_WORLD_SYNC_EVENT_NAME, onSharedWorldSync, { passive: true }),
  );
  safeCall(() =>
    win?.addEventListener?.(SHARED_WORLD_SYNC_EVENT_NAME, onSharedWorldSync, { passive: true }),
  );

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.((next) => {
      if (stopped || !next || typeof next !== 'object') return;
      const nextPath =
        typeof safeOpts.pathname === 'string'
          ? safeOpts.pathname
          : typeof win?.location?.pathname === 'string'
            ? win.location.pathname
            : '/r/';
      syncFeedback = null;
      syncNoticeText = null;
      localHistoryNotice = null;
      historyHider.reset();
      lastHandoffCount = 0;
      lastSyncRollbackCount = 0;
      const nextRing = sharedWorldRing(next.spec);
      client.setRing(
        nextRing?.ringKey ?? '',
        next.spec?.circumferenceM ?? 262_144,
        isSharedWorldPathname(nextPath),
        { ends: next.spec?.ends, bands: next.spec?.bands, generator: next.spec?.generator },
        nextRing?.specHeader,
      );
      renderSyncFeedback();
      if (noticeEl && !client.status().lastNotice) {
        noticeEl.textContent = '';
      }
      if (next.spawn) client.setPosition(next.spawn);
    });
  } catch {
    offRing = undefined;
  }

  client.start();
  const unregisterHost = registerSharedEditsHost(doc, {
    ringKey: () => client.status().ringKey,
    authorId: () => client.status().authorId,
    verifiedAuthorId: () => {
      const status = client.status();
      return status.active && status.sharedMode && status.authorVerified ? status.authorId : null;
    },
    activeOps: () => client.activeOps(),
    submitEdit: (input) => {
      const res = client.submitEdit(input);
      if (res.ok && res.queuedForNetwork) void client.flushQueue();
    },
  });
  if (safeOpts.startOpen) setOpen(true);

  return {
    client,
    get open(): boolean {
      return drawerOpen && !stopped;
    },
    setOpen,
    toggleOpen,
    getFilter: () => activeFilter,
    setFilter,
    getCategoryFilter: () => activeCategory,
    setCategoryFilter,
    getSearchQuery: () => searchQuery,
    setSearchQuery,
    getSummaryText,
    copySummary,
    getSyncFeedback: () => syncFeedback,
    submitEdit: (input) => client.submitEdit(input),
    status: () => client.status(),
    stop(): void {
      if (stopped) return;
      stopped = true;
      drawerOpen = false;
      activeCategory = 'all';
      searchQuery = '';
      syncFeedback = null;
      syncNoticeText = null;
      localHistoryNotice = null;
      historyHider.reset();
      lastHandoffCount = 0;
      lastSyncRollbackCount = 0;
      safeCall(offRing);
      safeCall(() => doc?.removeEventListener?.('arcward:open-shared-edits', onOpenSharedEdits));
      safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
      safeCall(() => doc?.removeEventListener?.(SHARED_EDITS_OP_EVENT, onOpEvent));
      safeCall(() => doc?.removeEventListener?.(SHARED_WORLD_SYNC_EVENT_NAME, onSharedWorldSync));
      safeCall(() => win?.removeEventListener?.(SHARED_WORLD_SYNC_EVENT_NAME, onSharedWorldSync));
      safeCall(() => rootEl?.removeEventListener?.('keydown', onRootKeyDown));
      safeCall(() => rootEl?.remove?.());
      unregisterHost();
      rootEl = pillBtn = drawerEl = modeMetaEl = countsEl = syncStatusEl = noticeEl = null;
      copyStatusEl = searchInputEl = searchClearBtn = emptyEl = filterCountEl = feedEl = null;
      filterButtons.clear();
      categoryButtons.clear();
      hideAgentsBtn = null;
      undoBtn = null;
      historyBtn = null;
      safeCall(releaseStyle);
      releaseStyle = null;
      client.stop();
    },
  };
}
