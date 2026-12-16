import type { RingSpec } from '@arcward/core';
import type { App } from '../../app.ts';
import {
  type ArrivalProfileId,
  buildBookmarkShareUrl,
  FAST_TRAVEL_CATEGORIES,
  FAST_TRAVEL_MAX_BREADCRUMB,
  type FastTravelBookmark,
  type FastTravelCategoryId,
  type FastTravelHistoryEntry,
  type FastTravelPose,
  filterFastTravelDestinations,
  getFastTravelGeneratorMeta,
  type ScenicDestination,
} from '../model.ts';
import type { FastTravelWarpOptions } from './types.ts';

type WarpHandler = (target: FastTravelPose, label: string, opts?: FastTravelWarpOptions) => void;
type CopyPoseHandler = (pose: Pick<FastTravelPose, 'pos' | 'mode' | 'look'>, label: string) => void;

function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function createDestinationCard(
  doc: Document,
  dest: ScenicDestination,
  buttonText: string,
  onClick: () => void,
  opts?: {
    readonly datasetKey?: 'curatedId' | 'liveId';
    readonly actionAttr?: string;
    readonly oneillAxisVista?: boolean;
  },
): HTMLDivElement {
  const card = doc.createElement('div');
  card.className = 'aw-ft-card';
  card.dataset.kind = dest.kind;
  if (opts?.datasetKey === 'curatedId') card.dataset.curatedId = dest.id;
  if (opts?.datasetKey === 'liveId') card.dataset.liveId = dest.id;
  if (opts?.oneillAxisVista) card.dataset.oneillAxisVista = 'true';

  const info = doc.createElement('div');
  const lbl = doc.createElement('div');
  lbl.className = 'aw-ft-card-label';
  lbl.textContent = dest.label;
  const meta = doc.createElement('div');
  meta.className = 'aw-ft-card-meta';
  meta.textContent = dest.subtitle;
  info.append(lbl, meta);

  const actions = doc.createElement('div');
  actions.className = 'aw-ft-row';
  const goBtn = doc.createElement('button');
  goBtn.type = 'button';
  goBtn.className = 'aw-ft-btn aw-ft-btn-primary';
  if (opts?.actionAttr) goBtn.dataset.action = opts.actionAttr;
  goBtn.textContent = buttonText;
  goBtn.addEventListener('click', onClick);
  actions.appendChild(goBtn);

  card.append(info, actions);
  return card;
}

/** Updates the live filter count label below category chips. */
function syncFilterCountLabel(
  filterCountEl: HTMLSpanElement | null,
  category: FastTravelCategoryId,
  searchQuery: string,
  shownCurated: number,
  shownNearby: number,
): void {
  if (!filterCountEl) return;
  const total = shownCurated + shownNearby;
  const catLabel = FAST_TRAVEL_CATEGORIES.find((c) => c.id === category)?.label ?? 'All';
  const q = searchQuery.trim();
  if (category === 'all' && !q) {
    filterCountEl.textContent = `${total} destinations ready (${shownCurated} curated · ${shownNearby} nearby)`;
    return;
  }
  filterCountEl.textContent = q
    ? `${total} matches in ${catLabel} for "${q}"`
    : `${total} destinations in ${catLabel}`;
}

/** Renders curated generator destinations inside the explorer grid. */
export function renderCuratedDestinationsSection(
  doc: Document | null | undefined,
  curatedSectionEl: HTMLDivElement | null,
  curatedHeadingEl: HTMLHeadingElement | null,
  curatedGrid: HTMLDivElement | null,
  spec: RingSpec | undefined,
  curatedDestinations: readonly ScenicDestination[],
  category: FastTravelCategoryId,
  searchQuery: string,
  arrivalProfile: ArrivalProfileId,
  onWarp: WarpHandler,
): void {
  if (!curatedSectionEl || !curatedGrid || !doc) return;
  clearChildren(curatedGrid);
  const hasFilter = category !== 'all' || searchQuery.trim().length > 0;
  if (curatedDestinations.length === 0 && !hasFilter) {
    curatedSectionEl.hidden = true;
    return;
  }
  curatedSectionEl.hidden = false;
  if (curatedHeadingEl) {
    const genId = spec?.generator ?? 'ring-v1';
    const genMeta = getFastTravelGeneratorMeta(genId);
    const catLabel = FAST_TRAVEL_CATEGORIES.find((c) => c.id === category)?.label ?? 'All';
    curatedHeadingEl.textContent = hasFilter
      ? `Curated Explorer · ${catLabel}`
      : `Curated Destinations · ${genMeta.name} (${genId})`;
  }
  if (curatedDestinations.length === 0) {
    const empty = doc.createElement('p');
    empty.className = 'aw-ft-sub';
    empty.textContent = 'No curated destinations match this filter.';
    curatedGrid.appendChild(empty);
    return;
  }
  for (const dest of curatedDestinations) {
    curatedGrid.appendChild(
      createDestinationCard(
        doc,
        dest,
        dest.mode === 'fly' ? 'Warp (Fly)' : 'Warp',
        () => {
          onWarp({ pos: dest.pos, look: dest.look, mode: dest.mode }, dest.label, {
            applyProfile: arrivalProfile !== 'walk',
          });
        },
        { datasetKey: 'curatedId' },
      ),
    );
  }
}

/** Renders live deployed shelter beacons and repaired relays. */
export function renderLiveDestinationsSection(
  doc: Document | null | undefined,
  liveSectionEl: HTMLDivElement | null,
  liveGrid: HTMLDivElement | null,
  liveDestinations: readonly ScenicDestination[],
  arrivalProfile: ArrivalProfileId,
  onWarp: WarpHandler,
): void {
  if (!liveSectionEl || !liveGrid || !doc) return;
  clearChildren(liveGrid);
  if (liveDestinations.length === 0) {
    liveSectionEl.hidden = true;
    return;
  }
  liveSectionEl.hidden = false;
  for (const dest of liveDestinations) {
    liveGrid.appendChild(
      createDestinationCard(
        doc,
        dest,
        dest.mode === 'fly' ? 'Warp (Fly)' : 'Warp',
        () => {
          onWarp({ pos: dest.pos, look: dest.look, mode: dest.mode }, dest.label, {
            applyProfile: arrivalProfile !== 'walk',
          });
        },
        {
          datasetKey: 'liveId',
          actionAttr: dest.kind === 'shelter-beacon' ? 'warp-shelter-beacon' : 'warp-online-relay',
        },
      ),
    );
  }
}

/** Renders O'Neill land strip and axis-vista quick shortcuts. */
export function renderStripShortcutsSection(
  doc: Document | null | undefined,
  stripSectionEl: HTMLDivElement | null,
  stripGrid: HTMLDivElement | null,
  stripShortcuts: readonly ScenicDestination[],
  axisVistaShortcut: ScenicDestination | null,
  onWarp: WarpHandler,
): void {
  if (!stripSectionEl || !stripGrid || !doc) return;
  clearChildren(stripGrid);
  if (stripShortcuts.length === 0 && !axisVistaShortcut) {
    stripSectionEl.hidden = true;
    return;
  }
  stripSectionEl.hidden = false;
  for (const dest of stripShortcuts) {
    stripGrid.appendChild(
      createDestinationCard(doc, dest, 'Warp', () => {
        onWarp({ pos: dest.pos, look: dest.look, mode: dest.mode }, dest.label, {
          applyProfile: true,
        });
      }),
    );
  }
  if (axisVistaShortcut) {
    const vista = axisVistaShortcut;
    stripGrid.appendChild(
      createDestinationCard(
        doc,
        vista,
        'Warp (Fly)',
        () => {
          onWarp({ pos: vista.pos, look: vista.look, mode: vista.mode }, vista.label, {
            applyProfile: false,
          });
        },
        { actionAttr: 'warp-axis-vista', oneillAxisVista: true },
      ),
    );
  }
}

/** Renders recent fast-travel history breadcrumbs and detailed return rows. */
export function renderHistorySection(
  doc: Document | null | undefined,
  backBtn: HTMLButtonElement | null,
  breadcrumbEl: HTMLDivElement | null,
  historySectionEl: HTMLDivElement | null,
  historyList: HTMLDivElement | null,
  history: readonly FastTravelHistoryEntry[],
  onWarp: WarpHandler,
  onJumpBackTo: (id: string) => void,
  onCopyPose: CopyPoseHandler,
): void {
  if (backBtn) backBtn.disabled = history.length === 0;
  if (breadcrumbEl && doc) {
    clearChildren(breadcrumbEl);
    const recent = history.slice(0, FAST_TRAVEL_MAX_BREADCRUMB);
    if (recent.length === 0) {
      breadcrumbEl.hidden = true;
    } else {
      breadcrumbEl.hidden = false;
      const lbl = doc.createElement('span');
      lbl.className = 'aw-ft-crumb-label';
      lbl.textContent = 'Recent Jumps:';
      breadcrumbEl.appendChild(lbl);
      for (const entry of recent) {
        const crumb = doc.createElement('button');
        crumb.type = 'button';
        crumb.className = 'aw-ft-crumb';
        crumb.dataset.ftJumpBack = entry.id;
        crumb.setAttribute('aria-label', `Jump back to ${entry.label}`);
        crumb.textContent = `↩ ${entry.label}`;
        crumb.addEventListener('click', () => onJumpBackTo(entry.id));
        breadcrumbEl.appendChild(crumb);
      }
    }
  }
  if (!historySectionEl || !historyList || !doc) return;
  clearChildren(historyList);
  if (history.length === 0) {
    historySectionEl.hidden = true;
    return;
  }
  historySectionEl.hidden = false;
  for (const entry of history) {
    const row = doc.createElement('div');
    row.className = 'aw-ft-bm';
    row.dataset.historyId = entry.id;

    const info = doc.createElement('div');
    const title = doc.createElement('div');
    title.className = 'aw-ft-card-label';
    title.textContent = entry.label;
    const meta = doc.createElement('div');
    meta.className = 'aw-ft-card-meta';
    meta.textContent = `${Math.round(entry.pos.h)} m alt · ${entry.mode}`;
    info.append(title, meta);

    const btns = doc.createElement('div');
    btns.className = 'aw-ft-row';

    const returnBtn = doc.createElement('button');
    returnBtn.type = 'button';
    returnBtn.className = 'aw-ft-btn aw-ft-btn-primary';
    returnBtn.textContent = 'Return';
    returnBtn.addEventListener('click', () => {
      onWarp({ pos: entry.pos, look: entry.look, mode: entry.mode }, entry.label, {
        applyProfile: false,
        recordHistory: true,
      });
    });

    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'aw-ft-btn';
    copyBtn.textContent = 'Copy Link';
    copyBtn.addEventListener('click', () => onCopyPose(entry, entry.label));

    btns.append(returnBtn, copyBtn);
    row.append(info, btns);
    historyList.appendChild(row);
  }
}

/** Renders filtered nearby scenic destinations and updates the visible match count. */
export function renderScenicDestinationsSection(
  doc: Document | null | undefined,
  scenicGrid: HTMLDivElement | null,
  filterCountEl: HTMLSpanElement | null,
  destinations: readonly ScenicDestination[],
  curatedCount: number,
  category: FastTravelCategoryId,
  searchQuery: string,
  onWarp: WarpHandler,
): void {
  if (!scenicGrid || !doc) return;
  clearChildren(scenicGrid);
  const visible = filterFastTravelDestinations(destinations, searchQuery);
  syncFilterCountLabel(filterCountEl, category, searchQuery, curatedCount, visible.length);
  if (visible.length === 0) {
    const empty = doc.createElement('p');
    empty.className = 'aw-ft-sub';
    empty.textContent =
      destinations.length === 0
        ? 'Scanning nearby terrain...'
        : 'No nearby waypoints match your search.';
    scenicGrid.appendChild(empty);
    return;
  }
  for (const dest of visible) {
    scenicGrid.appendChild(
      createDestinationCard(doc, dest, dest.mode === 'fly' ? 'Warp (Fly)' : 'Warp', () => {
        onWarp({ pos: dest.pos, look: dest.look, mode: dest.mode }, dest.label, {
          applyProfile: dest.kind !== 'axial-core',
        });
      }),
    );
  }
}

/** Renders per-ring saved bookmark rows with warp, copy-link, and delete controls. */
export function renderBookmarksSection(
  doc: Document | null | undefined,
  bookmarkList: HTMLDivElement | null,
  bookmarks: readonly FastTravelBookmark[],
  app: App,
  win: Window | undefined,
  copyTextOption: ((text: string) => Promise<void> | void) | undefined,
  onWarp: WarpHandler,
  onDeleteBookmark: (id: string) => void,
  onStatus: (msg: string) => void,
): void {
  if (!bookmarkList || !doc) return;
  clearChildren(bookmarkList);
  if (bookmarks.length === 0) {
    const empty = doc.createElement('p');
    empty.className = 'aw-ft-sub';
    empty.textContent = 'No saved spots on this world yet.';
    bookmarkList.appendChild(empty);
    return;
  }
  const spec = app?.spec;
  const C = spec?.circumferenceM ?? 262_144;
  const pathname = win?.location?.pathname ?? '/r/amber-hollow';
  const ringName = spec?.name ?? app?.address?.ring ?? 'amber-hollow';

  for (const bm of bookmarks) {
    const row = doc.createElement('div');
    row.className = 'aw-ft-bm';

    const info = doc.createElement('div');
    const title = doc.createElement('div');
    title.className = 'aw-ft-card-label';
    title.textContent = bm.name;
    const meta = doc.createElement('div');
    meta.className = 'aw-ft-card-meta';
    meta.textContent = `${Math.round(bm.pos.h)} m alt · ${bm.mode}`;
    info.append(title, meta);

    const btns = doc.createElement('div');
    btns.className = 'aw-ft-row';

    const jumpBtn = doc.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'aw-ft-btn aw-ft-btn-primary';
    jumpBtn.textContent = 'Warp';
    jumpBtn.addEventListener('click', () => {
      onWarp({ pos: bm.pos, look: bm.look, mode: bm.mode }, bm.name);
    });

    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'aw-ft-btn';
    copyBtn.textContent = 'Copy Link';
    copyBtn.addEventListener('click', () => {
      const url = buildBookmarkShareUrl(pathname, ringName, bm, spec ?? C, {
        overrides: app?.address?.overrides,
        flags: app?.address?.flags,
        gen: app?.address?.gen,
      });
      const copyFn =
        copyTextOption ??
        (async (txt: string) => {
          await globalThis.navigator?.clipboard?.writeText(txt);
        });
      void Promise.resolve(copyFn(url)).then(
        () => onStatus(`Copied link for "${bm.name}": ${url}`),
        () => onStatus(`Share path for "${bm.name}": ${url}`),
      );
    });

    const delBtn = doc.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'aw-ft-btn aw-ft-btn-danger';
    delBtn.textContent = 'Delete';
    delBtn.setAttribute('aria-label', `Delete bookmark ${bm.name}`);
    delBtn.addEventListener('click', () => onDeleteBookmark(bm.id));

    btns.append(jumpBtn, copyBtn, delBtn);
    row.append(info, btns);
    bookmarkList.appendChild(row);
  }
}
