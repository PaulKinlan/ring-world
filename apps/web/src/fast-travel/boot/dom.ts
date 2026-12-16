import { type KeyboardGuardDocumentLike, localizeShortcutLabel } from '../../keyboard-guards.ts';
import {
  type ArrivalProfileId,
  FAST_TRAVEL_ARRIVAL_PROFILES,
  FAST_TRAVEL_CATEGORIES,
  type FastTravelCategoryId,
} from '../model.ts';

interface FastTravelDomRefs {
  hostEl: HTMLDivElement | null;
  pillBtn: HTMLButtonElement | null;
  dialogEl: HTMLDialogElement | null;
  backBtn: HTMLButtonElement | null;
  breadcrumbEl: HTMLDivElement | null;
  searchInputEl: HTMLInputElement | null;
  clearSearchBtn: HTMLButtonElement | null;
  filterCountEl: HTMLSpanElement | null;
  stripSectionEl: HTMLDivElement | null;
  stripGrid: HTMLDivElement | null;
  liveSectionEl: HTMLDivElement | null;
  liveGrid: HTMLDivElement | null;
  curatedSectionEl: HTMLDivElement | null;
  curatedHeadingEl: HTMLHeadingElement | null;
  curatedGrid: HTMLDivElement | null;
  scenicGrid: HTMLDivElement | null;
  importInput: HTMLInputElement | null;
  historySectionEl: HTMLDivElement | null;
  historyList: HTMLDivElement | null;
  bookmarkList: HTMLDivElement | null;
  nameInput: HTMLInputElement | null;
  statusEl: HTMLParagraphElement | null;
  progressEl: HTMLDivElement | null;
  progressTextEl: HTMLSpanElement | null;
  readonly arrivalButtons: Map<ArrivalProfileId, HTMLButtonElement>;
  readonly categoryButtons: Map<FastTravelCategoryId, HTMLButtonElement>;
}

/** Creates an empty DOM reference bag for headless and test environments. */
export function createEmptyFastTravelDomRefs(): FastTravelDomRefs {
  return {
    hostEl: null,
    pillBtn: null,
    dialogEl: null,
    backBtn: null,
    breadcrumbEl: null,
    searchInputEl: null,
    clearSearchBtn: null,
    filterCountEl: null,
    stripSectionEl: null,
    stripGrid: null,
    liveSectionEl: null,
    liveGrid: null,
    curatedSectionEl: null,
    curatedHeadingEl: null,
    curatedGrid: null,
    scenicGrid: null,
    importInput: null,
    historySectionEl: null,
    historyList: null,
    bookmarkList: null,
    nameInput: null,
    statusEl: null,
    progressEl: null,
    progressTextEl: null,
    arrivalButtons: new Map<ArrivalProfileId, HTMLButtonElement>(),
    categoryButtons: new Map<FastTravelCategoryId, HTMLButtonElement>(),
  };
}

/** Checks whether `doc` has any open `<dialog>` other than `self`. */
export function hasOtherOpenDialog(doc: Document, self: HTMLDialogElement | null): boolean {
  try {
    if (typeof doc.querySelectorAll === 'function') {
      const dialogs = doc.querySelectorAll('dialog[open]');
      for (let i = 0; i < dialogs.length; i++) {
        if (dialogs[i] !== self) return true;
      }
      return false;
    }
    const found = doc.querySelector?.('dialog[open]');
    return found != null && found !== self;
  } catch {
    // Ignore non-standard fake DOM querySelector implementations.
  }
  return false;
}

/** Checks whether `doc` has any visible `[aria-modal="true"]` element other than `self`. */
export function hasOtherAriaModal(doc: Document, self: HTMLDialogElement | null): boolean {
  try {
    if (typeof doc.querySelectorAll === 'function') {
      const modals = doc.querySelectorAll('[aria-modal="true"]:not([hidden])');
      for (let i = 0; i < modals.length; i++) {
        if (modals[i] !== self) return true;
      }
      return false;
    }
    const found = doc.querySelector?.('[aria-modal="true"]:not([hidden])');
    return found != null && found !== self;
  } catch {
    // Ignore non-standard fake DOM querySelector implementations.
  }
  return false;
}

/** Creates a `KeyboardGuardDocumentLike` adapter ignoring our own `<dialog>`. */
export function createEscapeGuardDoc(
  doc: Document | null | undefined,
  getDialogEl: () => HTMLDialogElement | null,
): KeyboardGuardDocumentLike | undefined {
  if (!doc) return undefined;
  return {
    get activeElement() {
      return doc.activeElement;
    },
    get documentElement() {
      return doc.documentElement;
    },
    querySelector(selector: string) {
      const self = getDialogEl();
      if (selector === 'dialog[open]') {
        return hasOtherOpenDialog(doc, self) ? {} : null;
      }
      if (selector === '[aria-modal="true"]:not([hidden])') {
        return hasOtherAriaModal(doc, self) ? {} : null;
      }
      return typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null;
    },
  };
}

interface MountFastTravelDomDeps {
  readonly doc: Document;
  readonly refs: FastTravelDomRefs;
  readonly initialCategory: FastTravelCategoryId;
  readonly initialArrivalProfile: ArrivalProfileId;
  readonly onToggleOpen: () => void;
  readonly onCancelWarp: () => void;
  readonly onWarpBack: () => void;
  readonly onCopyCoords: () => void;
  readonly onRescan: () => void;
  readonly onClose: () => void;
  readonly onSearchInput: (value: string) => void;
  readonly onClearSearch: () => void;
  readonly onSelectCategory: (id: FastTravelCategoryId) => void;
  readonly onSelectArrival: (id: ArrivalProfileId) => void;
  readonly onSubmitImport: (raw: string) => void;
  readonly onSubmitBookmark: (rawName: string) => void;
  readonly onDialogClick: (e: MouseEvent) => void;
  readonly onDialogCancel: (e: Event) => void;
  readonly onDialogClose: () => void;
}

function createSection(
  doc: Document,
  key: string,
  headingText: string,
  contentClass: 'aw-ft-grid' | 'aw-ft-list',
  hidden = true,
) {
  const section = doc.createElement('div');
  section.className = 'aw-ft-section';
  section.dataset.ftSection = key;
  section.hidden = hidden;
  const heading = doc.createElement('h3');
  heading.className = 'aw-ft-section-title';
  heading.textContent = headingText;
  const content = doc.createElement('div');
  content.className = contentClass;
  section.append(heading, content);
  return { section, heading, content };
}

/** Builds and appends the fast-travel pill + modal `<dialog>` into `doc.body`. */
export function mountFastTravelDom(deps: MountFastTravelDomDeps): void {
  const { doc, refs } = deps;
  const host = doc.createElement('div');
  host.className = 'aw-ft-host';
  host.dataset.flag = 'fast-travel';

  const pill = doc.createElement('button');
  pill.type = 'button';
  pill.className = 'aw-ft-pill';
  pill.setAttribute('aria-haspopup', 'dialog');
  pill.setAttribute('aria-expanded', 'false');
  const shortcutLabel = localizeShortcutLabel('Alt+Shift+2', doc.defaultView?.navigator);
  pill.setAttribute('aria-keyshortcuts', 'Alt+Shift+2');
  pill.setAttribute('aria-label', `Scenic Waypoint Warp (${shortcutLabel})`);
  const pillLbl = doc.createElement('span');
  pillLbl.textContent = 'Warp';
  const kbd = doc.createElement('span');
  kbd.className = 'aw-ft-kbd';
  kbd.textContent = shortcutLabel;
  pill.append(pillLbl, kbd);
  pill.addEventListener('click', deps.onToggleOpen);

  const progress = doc.createElement('div');
  progress.className = 'aw-ft-progress';
  progress.hidden = true;
  const pText = doc.createElement('span');
  pText.textContent = 'Warping...';
  const cancelBtn = doc.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'aw-ft-btn aw-ft-btn-danger';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', deps.onCancelWarp);
  progress.append(pText, cancelBtn);
  host.append(pill, progress);

  const dialog = doc.createElement('dialog');
  dialog.className = 'aw-ft-dialog';
  dialog.setAttribute('aria-label', 'Scenic Waypoint Warp & Express Transit');

  const head = doc.createElement('div');
  head.className = 'aw-ft-head';
  const headLeft = doc.createElement('div');
  const title = doc.createElement('h2');
  title.className = 'aw-ft-title';
  title.textContent = 'Scenic Waypoint Warp';
  const sub = doc.createElement('p');
  sub.className = 'aw-ft-sub';
  sub.textContent = `Nearby terrain landmarks, express hops & personal bookmarks (${shortcutLabel})`;
  headLeft.append(title, sub);

  const headRight = doc.createElement('div');
  headRight.className = 'aw-ft-row';
  const backActionBtn = doc.createElement('button');
  backActionBtn.type = 'button';
  backActionBtn.className = 'aw-ft-btn';
  backActionBtn.dataset.action = 'warp-back';
  backActionBtn.textContent = 'Back';
  backActionBtn.disabled = true;
  backActionBtn.addEventListener('click', deps.onWarpBack);

  const copyCoordsBtn = doc.createElement('button');
  copyCoordsBtn.type = 'button';
  copyCoordsBtn.className = 'aw-ft-btn';
  copyCoordsBtn.dataset.action = 'copy-coords';
  copyCoordsBtn.textContent = 'Copy Coords';
  copyCoordsBtn.addEventListener('click', deps.onCopyCoords);

  const rescanBtn = doc.createElement('button');
  rescanBtn.type = 'button';
  rescanBtn.className = 'aw-ft-btn';
  rescanBtn.textContent = 'Rescan';
  rescanBtn.addEventListener('click', deps.onRescan);

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-ft-btn';
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', deps.onClose);
  headRight.append(backActionBtn, copyCoordsBtn, rescanBtn, closeBtn);
  head.append(headLeft, headRight);

  const breadcrumb = doc.createElement('div');
  breadcrumb.className = 'aw-ft-breadcrumb';
  breadcrumb.dataset.ftBreadcrumb = 'true';
  breadcrumb.setAttribute('aria-label', 'Recent fast-travel jumps');
  breadcrumb.hidden = true;

  const filterBar = doc.createElement('div');
  filterBar.className = 'aw-ft-filter-bar';
  filterBar.dataset.ftFilterBar = 'true';
  const searchRow = doc.createElement('div');
  searchRow.className = 'aw-ft-search-row';
  const searchInput = doc.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'aw-ft-input';
  searchInput.setAttribute('role', 'searchbox');
  searchInput.dataset.ftSearch = 'true';
  searchInput.placeholder = 'Filter destinations or biomes (e.g. hoodoo, lagoon, peak)';
  searchInput.setAttribute('aria-label', 'Search fast-travel destinations');
  searchInput.addEventListener('input', () => deps.onSearchInput(searchInput.value));

  const clearBtn = doc.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'aw-ft-btn';
  clearBtn.dataset.action = 'clear-search';
  clearBtn.textContent = 'Clear';
  clearBtn.disabled = true;
  clearBtn.addEventListener('click', () => {
    deps.onClearSearch();
    searchInput.focus?.();
  });
  searchRow.append(searchInput, clearBtn);

  const chipsRow = doc.createElement('div');
  chipsRow.className = 'aw-ft-chips';
  chipsRow.setAttribute('role', 'group');
  chipsRow.setAttribute('aria-label', 'Filter destinations by biome category');
  for (const cat of FAST_TRAVEL_CATEGORIES) {
    const chip = doc.createElement('button');
    chip.type = 'button';
    chip.className = 'aw-ft-chip';
    chip.dataset.ftCategory = cat.id;
    chip.setAttribute('aria-pressed', cat.id === deps.initialCategory ? 'true' : 'false');
    chip.textContent = cat.label;
    chip.addEventListener('click', () => deps.onSelectCategory(cat.id));
    refs.categoryButtons.set(cat.id, chip);
    chipsRow.appendChild(chip);
  }

  const countSpan = doc.createElement('span');
  countSpan.className = 'aw-ft-filter-count';
  countSpan.dataset.ftFilterCount = 'true';
  countSpan.setAttribute('aria-live', 'polite');
  filterBar.append(searchRow, chipsRow, countSpan);

  const arrivalHeading = doc.createElement('h3');
  arrivalHeading.className = 'aw-ft-section-title';
  arrivalHeading.textContent = 'Arrival Altitude';
  const arrivalRow = doc.createElement('div');
  arrivalRow.className = 'aw-ft-profiles';
  arrivalRow.setAttribute('role', 'group');
  arrivalRow.setAttribute('aria-label', 'Arrival altitude profile');
  for (const profile of FAST_TRAVEL_ARRIVAL_PROFILES) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-ft-btn';
    btn.dataset.arrivalProfile = profile.id;
    btn.setAttribute('aria-pressed', profile.id === deps.initialArrivalProfile ? 'true' : 'false');
    btn.textContent = profile.label;
    btn.addEventListener('click', () => deps.onSelectArrival(profile.id));
    refs.arrivalButtons.set(profile.id, btn);
    arrivalRow.appendChild(btn);
  }

  const live = createSection(doc, 'live-beacons', 'Live Beacons & Online Relays', 'aw-ft-grid');
  const strip = createSection(doc, 'oneill-strips', 'O’Neill Land Strip Shortcuts', 'aw-ft-grid');
  const curated = createSection(doc, 'curated', 'Curated Generator Destinations', 'aw-ft-grid');
  const scenicHeading = doc.createElement('h3');
  scenicHeading.className = 'aw-ft-section-title';
  scenicHeading.textContent = 'Nearby Scenic Destinations';
  const grid = doc.createElement('div');
  grid.className = 'aw-ft-grid';

  const importSection = doc.createElement('div');
  importSection.className = 'aw-ft-section';
  importSection.dataset.ftSection = 'import';
  const importHeading = doc.createElement('h3');
  importHeading.className = 'aw-ft-section-title';
  importHeading.textContent = 'Paste & Go Coordinates / Deep Link';
  const importForm = doc.createElement('form');
  importForm.className = 'aw-ft-form';
  const importInputEl = doc.createElement('input');
  importInputEl.type = 'text';
  importInputEl.className = 'aw-ft-input';
  importInputEl.dataset.ftImportInput = 'true';
  importInputEl.placeholder = 'Paste ?s=12000&u=450&alt=300, s=..., u=..., or /r/... link';
  importInputEl.setAttribute('aria-label', 'Paste coordinates or deep link');
  const importBtn = doc.createElement('button');
  importBtn.type = 'submit';
  importBtn.className = 'aw-ft-btn aw-ft-btn-primary';
  importBtn.dataset.action = 'import-warp';
  importBtn.textContent = 'Go';
  importForm.append(importInputEl, importBtn);
  importForm.addEventListener('submit', (e) => {
    e.preventDefault();
    deps.onSubmitImport(importInputEl.value);
  });
  importSection.append(importHeading, importForm);

  const hist = createSection(doc, 'history', 'Recent Warp History', 'aw-ft-list');

  const bmHeading = doc.createElement('h3');
  bmHeading.className = 'aw-ft-section-title';
  bmHeading.textContent = 'Saved Bookmarks';
  const form = doc.createElement('form');
  form.className = 'aw-ft-form';
  const input = doc.createElement('input');
  input.type = 'text';
  input.className = 'aw-ft-input';
  input.maxLength = 48;
  input.placeholder = 'Name current spot (e.g. Fjord Overlook)';
  input.setAttribute('aria-label', 'Bookmark name');
  const saveBtn = doc.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'aw-ft-btn aw-ft-btn-primary';
  saveBtn.textContent = 'Save Spot';
  form.append(input, saveBtn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    deps.onSubmitBookmark(input.value);
  });

  const list = doc.createElement('div');
  list.className = 'aw-ft-list';
  const status = doc.createElement('p');
  status.className = 'aw-ft-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  const surface = doc.createElement('div');
  surface.className = 'aw-ft-surface';
  surface.append(
    head,
    breadcrumb,
    arrivalHeading,
    arrivalRow,
    filterBar,
    live.section,
    strip.section,
    curated.section,
    scenicHeading,
    grid,
    importSection,
    hist.section,
    bmHeading,
    form,
    list,
    status,
  );
  dialog.appendChild(surface);
  dialog.addEventListener('click', deps.onDialogClick);
  dialog.addEventListener('cancel', deps.onDialogCancel);
  dialog.addEventListener('close', deps.onDialogClose);
  doc.body.append(host, dialog);

  refs.hostEl = host;
  refs.pillBtn = pill;
  refs.dialogEl = dialog;
  refs.backBtn = backActionBtn;
  refs.breadcrumbEl = breadcrumb;
  refs.searchInputEl = searchInput;
  refs.clearSearchBtn = clearBtn;
  refs.filterCountEl = countSpan;
  refs.stripSectionEl = strip.section;
  refs.stripGrid = strip.content;
  refs.liveSectionEl = live.section;
  refs.liveGrid = live.content;
  refs.curatedSectionEl = curated.section;
  refs.curatedHeadingEl = curated.heading;
  refs.curatedGrid = curated.content;
  refs.scenicGrid = grid;
  refs.importInput = importInputEl;
  refs.historySectionEl = hist.section;
  refs.historyList = hist.content;
  refs.bookmarkList = list;
  refs.nameInput = input;
  refs.statusEl = status;
  refs.progressEl = progress;
  refs.progressTextEl = pText;
}

/** Unmounts dialog/host listeners and clears all stored DOM element references. */
export function cleanupFastTravelDom(
  refs: FastTravelDomRefs,
  onDialogClick: (e: MouseEvent) => void,
  onDialogCancel: (e: Event) => void,
  onDialogClose: () => void,
): void {
  if (refs.dialogEl) {
    refs.dialogEl.removeEventListener('click', onDialogClick);
    refs.dialogEl.removeEventListener('cancel', onDialogCancel);
    refs.dialogEl.removeEventListener('close', onDialogClose);
    if (typeof refs.dialogEl.close === 'function' && refs.dialogEl.open) {
      refs.dialogEl.close();
    }
    refs.dialogEl.remove();
    refs.dialogEl = null;
  }
  refs.hostEl?.remove();
  refs.hostEl = null;
  refs.pillBtn = null;
  refs.backBtn = null;
  refs.breadcrumbEl = null;
  refs.searchInputEl = null;
  refs.clearSearchBtn = null;
  refs.filterCountEl = null;
  refs.stripSectionEl = null;
  refs.stripGrid = null;
  refs.liveSectionEl = null;
  refs.liveGrid = null;
  refs.curatedSectionEl = null;
  refs.curatedHeadingEl = null;
  refs.curatedGrid = null;
  refs.scenicGrid = null;
  refs.importInput = null;
  refs.historySectionEl = null;
  refs.historyList = null;
  refs.bookmarkList = null;
  refs.nameInput = null;
  refs.statusEl = null;
  refs.progressEl = null;
  refs.progressTextEl = null;
  refs.arrivalButtons.clear();
  refs.categoryButtons.clear();
}
