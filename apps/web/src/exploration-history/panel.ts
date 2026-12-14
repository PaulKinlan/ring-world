// Accessible imperative DOM view for the unified Exploration History drawer (#5983).
// Zero innerHTML, safe selection without teleporting, explicit two-step travel confirmation,
// on-demand thumbnail loading, and scroll + focus preservation across back navigation.
import {
  buildEmptyHistoryWelcome,
  buildHistoryItemCard,
  buildRingListCard,
  buildRingOverviewBanner,
} from './panel-render.ts';
import { EXPLORATION_HISTORY_CSS } from './styles.ts';
import {
  type ExplorationHistoryIndex,
  HISTORY_CATEGORY_FILTERS,
  type HistoryCategoryFilter,
  type HistoryPhotoLoader,
  type HistoryTravelTarget,
  type UnifiedHistoryItem,
  type UnifiedRingRecord,
} from './types.ts';

const MAX_INITIAL_VISIBLE_ITEMS = 60;

export interface ExplorationHistoryPanelOptions {
  readonly doc: Document;
  readonly container?: HTMLElement | null;
  readonly showTrigger?: boolean;
  readonly onConfirmTravel: (target: HistoryTravelTarget) => void;
  readonly onOpen?: () => void;
  readonly onRefresh?: () => void;
  readonly photoLoader?: HistoryPhotoLoader;
  readonly onClose?: () => void;
}

export interface ExplorationHistoryPanel {
  readonly root: HTMLElement;
  readonly dialog: HTMLDialogElement;
  open(): void;
  close(): void;
  isOpen(): boolean;
  setIndex(index: ExplorationHistoryIndex): void;
  getState(): {
    readonly selectedRingId: string | null;
    readonly filter: HistoryCategoryFilter;
    readonly search: string;
    readonly pendingTravel: HistoryTravelTarget | null;
  };
  selectRing(ringIdentityId: string | null): void;
  setFilter(filter: HistoryCategoryFilter): void;
  setSearch(query: string): void;
  dispose(): void;
}

function itemMatches(
  item: UnifiedHistoryItem,
  filter: HistoryCategoryFilter,
  queryLower: string,
): boolean {
  if (filter !== 'all' && item.category !== filter) return false;
  if (!queryLower) return true;
  return (
    item.title.toLowerCase().includes(queryLower) ||
    item.summary.toLowerCase().includes(queryLower) ||
    item.author.toLowerCase().includes(queryLower) ||
    (item.sectorCode?.toLowerCase().includes(queryLower) ?? false)
  );
}

function ringMatchesQuery(
  ring: UnifiedRingRecord,
  filter: HistoryCategoryFilter,
  queryLower: string,
): boolean {
  const ringTextHit =
    !queryLower ||
    ring.displayName.toLowerCase().includes(queryLower) ||
    ring.disambiguator.toLowerCase().includes(queryLower) ||
    ring.lastVisitSummary.toLowerCase().includes(queryLower) ||
    (ring.vehicle?.label.toLowerCase().includes(queryLower) ?? false);

  if (filter === 'all' && ringTextHit) return true;
  return ring.items.some((item) => itemMatches(item, filter, queryLower));
}

const CLEAN_VIEW_CSS = `
html.aw-clean .aw-eh-host,
body.aw-clean .aw-eh-host,
.aw-clean .aw-eh-host {
  display: none !important;
}
`;

export function mountExplorationHistoryPanel(
  opts: ExplorationHistoryPanelOptions,
): ExplorationHistoryPanel {
  const { doc } = opts;
  const host = doc.createElement('div');
  host.className = 'aw-eh-host';
  host.setAttribute('data-aw-eh', 'host');

  const styleEl = doc.createElement('style');
  styleEl.textContent = `${EXPLORATION_HISTORY_CSS}\n${CLEAN_VIEW_CSS}`;
  host.appendChild(styleEl);

  let triggerBtn: HTMLButtonElement | null = null;
  if (opts.showTrigger !== false) {
    triggerBtn = doc.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = 'aw-eh-trigger';
    triggerBtn.textContent = 'History';
    triggerBtn.setAttribute('aria-label', 'Open Exploration History');
    host.appendChild(triggerBtn);
  }

  const dialog = doc.createElement('dialog') as HTMLDialogElement;
  dialog.className = 'aw-eh-dialog';
  dialog.setAttribute('aria-label', 'Exploration History across visited rings');
  host.appendChild(dialog);

  const mountTarget = opts.container ?? doc.body;
  mountTarget?.appendChild(host);

  let built = false;
  let titleEl!: HTMLElement;
  let backBtn!: HTMLButtonElement;
  const filterButtons = new Map<HistoryCategoryFilter, HTMLButtonElement>();
  let searchInput!: HTMLInputElement;
  let errorsBox!: HTMLElement;
  let bodyBox!: HTMLElement;
  let confirmBox!: HTMLElement;

  let currentIndex: ExplorationHistoryIndex = { rings: [], sectionErrors: [], builtAtMs: 0 };
  let selectedRingId: string | null = null;
  let lastOpenedRingId: string | null = null;
  let listScrollTop = 0;
  let listElRef: HTMLElement | null = null;
  let currentFilter: HistoryCategoryFilter = 'all';
  let currentSearch = '';
  let visibleItemCap = MAX_INITIAL_VISIBLE_ITEMS;
  let pendingTravel: HistoryTravelTarget | null = null;
  const ringCardRefs = new Map<string, HTMLButtonElement>();
  const photoObjectUrls = new Map<string, string>();
  const photoStateCache = new Map<
    string,
    { status: 'loading' | 'loaded' | 'missing'; url?: string }
  >();
  let openState = false;
  let disposed = false;

  const revokePhotoUrls = (): void => {
    for (const url of photoObjectUrls.values()) {
      try {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      } catch {
        // Ignore teardown revocation failures.
      }
    }
    photoObjectUrls.clear();
  };

  const renderConfirmBar = (): void => {
    confirmBox.replaceChildren();
    if (!pendingTravel) {
      confirmBox.hidden = true;
      return;
    }
    confirmBox.hidden = false;
    const heading = doc.createElement('div');
    heading.style.fontWeight = '700';
    heading.textContent = 'Confirm return destination (no automatic teleport)';

    const summary = doc.createElement('div');
    summary.className = 'aw-eh-meta';
    summary.textContent = pendingTravel.destinationSummary;

    const urlLine = doc.createElement('div');
    urlLine.className = 'aw-eh-meta';
    urlLine.textContent = `Canonical link: ${pendingTravel.canonicalUrl}`;

    const actions = doc.createElement('div');
    actions.className = 'aw-eh-actions-row';
    actions.style.marginTop = '8px';

    const confirmBtn = doc.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'aw-eh-btn aw-eh-btn-primary';
    confirmBtn.textContent = `Travel to ${pendingTravel.ringName}`;
    confirmBtn.addEventListener('click', () => {
      if (!pendingTravel) return;
      const target = pendingTravel;
      pendingTravel = null;
      renderConfirmBar();
      opts.onConfirmTravel(target);
    });

    const cancelBtn = doc.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'aw-eh-btn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => {
      pendingTravel = null;
      renderConfirmBar();
    });

    actions.append(confirmBtn, cancelBtn);
    confirmBox.append(heading, summary, urlLine, actions);
  };

  const requestTravelConfirmation = (target: HistoryTravelTarget): void => {
    pendingTravel = target;
    renderConfirmBar();
  };

  const renderSectionErrors = (): void => {
    errorsBox.replaceChildren();
    for (const err of currentIndex.sectionErrors) {
      const warn = doc.createElement('div');
      warn.className = 'aw-eh-warning';
      warn.textContent = `${err.source}: ${err.message}`;
      errorsBox.appendChild(warn);
    }
  };

  const triggerLazyPhotoLoad = (item: UnifiedHistoryItem, imgContainer: HTMLElement): void => {
    if (!item.photo) return;
    const cached = photoStateCache.get(item.photo.key);
    if (cached?.status === 'loaded' && cached.url) {
      const img = doc.createElement('img');
      img.className = 'aw-eh-thumb';
      img.src = cached.url;
      img.alt = item.title;
      imgContainer.replaceChildren(img);
      return;
    }
    if (item.photo.imageStatus === 'missing' || cached?.status === 'missing') {
      const miss = doc.createElement('div');
      miss.className = 'aw-eh-meta';
      miss.textContent = 'Photograph removed or unavailable — coordinates and ring link preserved.';
      imgContainer.replaceChildren(miss);
      return;
    }
    if (!opts.photoLoader) {
      const hint = doc.createElement('div');
      hint.className = 'aw-eh-meta';
      hint.textContent = 'Thumbnail loads on demand in live browser storage.';
      imgContainer.replaceChildren(hint);
      return;
    }
    if (cached?.status === 'loading') return;
    photoStateCache.set(item.photo.key, { status: 'loading' });
    void opts.photoLoader(item.photo).then((res) => {
      if (disposed || !item.photo) return;
      if (res.available && res.objectUrl) {
        photoObjectUrls.set(item.photo.key, res.objectUrl);
        photoStateCache.set(item.photo.key, { status: 'loaded', url: res.objectUrl });
        if (openState) render();
      } else {
        photoStateCache.set(item.photo.key, { status: 'missing' });
        if (openState) render();
      }
    });
  };

  const renderRingDetail = (ring: UnifiedRingRecord): void => {
    titleEl.textContent = ring.displayName;
    backBtn.hidden = false;
    bodyBox.replaceChildren();
    bodyBox.appendChild(buildRingOverviewBanner(doc, ring, requestTravelConfirmation));

    const queryLower = currentSearch.trim().toLowerCase();
    const filtered = ring.items.filter((item) => itemMatches(item, currentFilter, queryLower));
    if (filtered.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'aw-eh-banner';
      empty.textContent =
        currentFilter === 'all' && !queryLower
          ? 'No individual entries recorded in this ring yet.'
          : 'No matching entries under this filter.';
      bodyBox.appendChild(empty);
      return;
    }

    const list = doc.createElement('div');
    list.className = 'aw-eh-list';
    const shown = filtered.slice(0, visibleItemCap);
    for (const item of shown) {
      list.appendChild(
        buildHistoryItemCard(doc, item, requestTravelConfirmation, triggerLazyPhotoLoad),
      );
    }

    if (filtered.length > shown.length) {
      const moreBtn = doc.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'aw-eh-btn';
      moreBtn.textContent = `Show more (${filtered.length - shown.length} remaining)`;
      moreBtn.addEventListener('click', () => {
        visibleItemCap += MAX_INITIAL_VISIBLE_ITEMS;
        render();
      });
      list.appendChild(moreBtn);
    }

    bodyBox.appendChild(list);
  };

  const renderRingList = (): void => {
    titleEl.textContent = 'Recently visited rings';
    backBtn.hidden = true;
    bodyBox.replaceChildren();
    ringCardRefs.clear();

    const queryLower = currentSearch.trim().toLowerCase();
    const matching = currentIndex.rings.filter((r) =>
      ringMatchesQuery(r, currentFilter, queryLower),
    );

    if (currentIndex.rings.length === 0) {
      bodyBox.appendChild(buildEmptyHistoryWelcome(doc));
      return;
    }

    if (matching.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'aw-eh-banner';
      empty.textContent = 'No visited rings match the active filter or search.';
      bodyBox.appendChild(empty);
      return;
    }

    const list = doc.createElement('div');
    list.className = 'aw-eh-list';
    listElRef = list;
    list.addEventListener('scroll', () => {
      listScrollTop = list.scrollTop;
    });

    for (const ring of matching) {
      const card = buildRingListCard(doc, ring, () => {
        if (listElRef) listScrollTop = listElRef.scrollTop;
        lastOpenedRingId = ring.ringIdentityId;
        selectedRingId = ring.ringIdentityId;
        visibleItemCap = MAX_INITIAL_VISIBLE_ITEMS;
        pendingTravel = null;
        render();
      });
      list.appendChild(card);
      ringCardRefs.set(ring.ringIdentityId, card);
    }

    bodyBox.appendChild(list);
    list.scrollTop = listScrollTop;
  };

  const render = (): void => {
    ensureBodyBuilt();
    for (const [fId, btn] of filterButtons) {
      btn.setAttribute('aria-pressed', fId === currentFilter ? 'true' : 'false');
    }
    renderSectionErrors();
    renderConfirmBar();

    const selected = selectedRingId
      ? (currentIndex.rings.find((r) => r.ringIdentityId === selectedRingId) ?? null)
      : null;
    if (selected) {
      renderRingDetail(selected);
    } else {
      selectedRingId = null;
      renderRingList();
    }
  };

  const goBackToList = (): void => {
    const restoreId = lastOpenedRingId ?? selectedRingId;
    selectedRingId = null;
    pendingTravel = null;
    render();
    if (restoreId) {
      const targetBtn = ringCardRefs.get(restoreId);
      if (targetBtn && typeof targetBtn.focus === 'function') {
        targetBtn.focus();
      }
    }
  };

  const ensureBodyBuilt = (): void => {
    if (built) return;
    built = true;

    const head = doc.createElement('div');
    head.className = 'aw-eh-head';
    titleEl = doc.createElement('h2');
    titleEl.className = 'aw-eh-title';
    titleEl.textContent = 'Recently visited rings';
    const headActions = doc.createElement('div');
    headActions.className = 'aw-eh-actions-row';

    backBtn = doc.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'aw-eh-btn';
    backBtn.textContent = 'Back to rings';
    backBtn.hidden = true;

    const refreshBtn = doc.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'aw-eh-btn';
    refreshBtn.textContent = 'Refresh';

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-eh-btn';
    closeBtn.textContent = 'Close';
    closeBtn.setAttribute('aria-label', 'Close Exploration History');

    headActions.append(backBtn, refreshBtn, closeBtn);
    head.append(titleEl, headActions);
    dialog.appendChild(head);

    const filterBar = doc.createElement('div');
    filterBar.className = 'aw-eh-filters';
    filterBar.setAttribute('role', 'group');
    filterBar.setAttribute('aria-label', 'Filter exploration records');
    for (const f of HISTORY_CATEGORY_FILTERS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-eh-pill';
      btn.textContent = f.label;
      btn.setAttribute('aria-pressed', f.id === 'all' ? 'true' : 'false');
      btn.dataset.filter = f.id;
      btn.addEventListener('click', () => {
        currentFilter = f.id;
        visibleItemCap = MAX_INITIAL_VISIBLE_ITEMS;
        render();
      });
      filterBar.appendChild(btn);
      filterButtons.set(f.id, btn);
    }
    dialog.appendChild(filterBar);

    searchInput = doc.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'aw-eh-search';
    searchInput.placeholder = 'Search ring name, landmark, species, clue, or author';
    searchInput.setAttribute('aria-label', 'Search exploration history');
    dialog.appendChild(searchInput);

    errorsBox = doc.createElement('div');
    bodyBox = doc.createElement('div');
    confirmBox = doc.createElement('div');
    confirmBox.className = 'aw-eh-confirm';
    confirmBox.hidden = true;
    dialog.append(errorsBox, bodyBox, confirmBox);

    closeBtn.addEventListener('click', closePanel);
    backBtn.addEventListener('click', goBackToList);
    refreshBtn.addEventListener('click', () => opts.onRefresh?.());
    searchInput.addEventListener('input', () => {
      currentSearch = searchInput.value;
      visibleItemCap = MAX_INITIAL_VISIBLE_ITEMS;
      render();
    });
    dialog.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (pendingTravel) {
        e.preventDefault();
        pendingTravel = null;
        renderConfirmBar();
      } else if (selectedRingId) {
        e.preventDefault();
        goBackToList();
      }
    });
    dialog.addEventListener('close', () => {
      openState = false;
    });
  };

  const openPanel = (): void => {
    if (disposed) return;
    openState = true;
    render();
    try {
      if (typeof dialog.showModal === 'function' && !dialog.open) {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    } catch {
      dialog.setAttribute('open', '');
    }
  };

  const closePanel = (): void => {
    openState = false;
    pendingTravel = null;
    if (built) renderConfirmBar();
    try {
      if (typeof dialog.close === 'function' && dialog.open) {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    } catch {
      dialog.removeAttribute('open');
    }
    opts.onClose?.();
  };

  triggerBtn?.addEventListener('click', () => {
    openPanel();
    opts.onOpen?.();
  });

  return {
    root: host,
    dialog,
    open: openPanel,
    close: closePanel,
    isOpen: () => openState || dialog.open,
    setIndex(index) {
      currentIndex = index;
      if (openState || dialog.open) render();
    },
    getState: () => ({
      selectedRingId,
      filter: currentFilter,
      search: currentSearch,
      pendingTravel,
    }),
    selectRing(ringIdentityId) {
      selectedRingId = ringIdentityId;
      if (ringIdentityId) lastOpenedRingId = ringIdentityId;
      render();
    },
    setFilter(filter) {
      currentFilter = filter;
      visibleItemCap = MAX_INITIAL_VISIBLE_ITEMS;
      render();
    },
    setSearch(query) {
      ensureBodyBuilt();
      currentSearch = query;
      searchInput.value = query;
      visibleItemCap = MAX_INITIAL_VISIBLE_ITEMS;
      render();
    },
    dispose() {
      disposed = true;
      closePanel();
      revokePhotoUrls();
      host.remove();
    },
  };
}
