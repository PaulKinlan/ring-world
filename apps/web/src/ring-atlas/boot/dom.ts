// DOM element assembly for the `?flags=ring-atlas` launcher trigger and modal dialog (`#6926`).
import {
  ATLAS_LANDMARK_FILTERS,
  type AtlasLandmarkFilter,
  RING_ATLAS_MAX_BOOKMARKS,
} from '../types.ts';
import type { AtlasDomRefs } from './types.ts';
import { addChildren, createSvgEl, MAP_H, MAP_W, mkBtn } from './utils.ts';

interface AtlasDomHandlers {
  readonly shouldMountTrigger: boolean;
  readonly onToggleOpen: () => void;
  readonly onClose: () => void;
  readonly onMapClickFrac: (rx: number, ry: number) => void;
  readonly onRecenter: () => void;
  readonly onCopyCoordLink: () => void;
  readonly onCopySelectedPinLink: () => void;
  readonly onFilterChange: (filter: AtlasLandmarkFilter) => void;
  readonly onQueryInput: (query: string) => void;
  readonly onSaveBookmark: () => void;
  readonly onExportJson: () => void;
  readonly onImportJson: (raw: string) => void;
}

interface BuiltAtlasDom {
  readonly refs: AtlasDomRefs;
  readonly mountSections: (journeyElement: Element) => void;
}

/**
 * Builds the zero-`innerHTML` Ring Atlas trigger button and modal `<dialog>` tree.
 */
export function buildAtlasDom(doc: Document, handlers: AtlasDomHandlers): BuiltAtlasDom {
  let triggerBtn: HTMLButtonElement | null = null;
  if (handlers.shouldMountTrigger) {
    triggerBtn = doc.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = 'aw-atlas-trigger';
    triggerBtn.setAttribute('data-panel', 'ring-atlas');
    triggerBtn.setAttribute('aria-haspopup', 'dialog');
    triggerBtn.setAttribute('aria-expanded', 'false');
    triggerBtn.addEventListener('click', () => {
      handlers.onToggleOpen();
    });
  }

  const dialogEl = doc.createElement('dialog');
  dialogEl.className = 'aw-atlas-dialog';
  dialogEl.setAttribute('aria-label', 'Arcward World Atlas');

  const head = doc.createElement('div');
  head.className = 'aw-atlas-head';
  const headLeft = doc.createElement('div');
  const title = doc.createElement('h2');
  title.className = 'aw-atlas-title';
  title.textContent = 'Arcward World Atlas & Bookmarks';
  const headBadges = doc.createElement('div');
  headBadges.className = 'aw-atlas-head-badges';
  const genBadgeEl = doc.createElement('span');
  genBadgeEl.className = 'aw-atlas-badge';
  genBadgeEl.setAttribute('data-atlas-badge', 'generator');
  const habitatBadgeEl = doc.createElement('span');
  habitatBadgeEl.className = 'aw-atlas-badge';
  habitatBadgeEl.setAttribute('data-atlas-badge', 'habitat');
  headBadges.appendChild(habitatBadgeEl);
  headBadges.appendChild(genBadgeEl);
  headLeft.appendChild(title);
  headLeft.appendChild(headBadges);

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-atlas-btn';
  closeBtn.textContent = 'Close';
  closeBtn.setAttribute('aria-label', 'Close Arcward World Atlas');
  closeBtn.addEventListener('click', handlers.onClose);
  head.appendChild(headLeft);
  head.appendChild(closeBtn);

  const mapSec = doc.createElement('section');
  mapSec.className = 'aw-atlas-section';
  mapSec.setAttribute('data-section', 'atlas-map');
  const mapTitle = doc.createElement('h3');
  mapTitle.className = 'aw-atlas-section-title';
  mapTitle.textContent = 'Ring & O’Neill Strip Map (Click to Safe Teleport)';
  const mapWrap = doc.createElement('div');
  mapWrap.className = 'aw-atlas-map-wrap';
  const mapSvgEl = createSvgEl(doc, 'svg', {
    class: 'aw-atlas-map-svg',
    viewBox: `0 0 ${MAP_W} ${MAP_H}`,
    role: 'img',
    'aria-label': 'Interactive Ring and O’Neill Strip Map — click to teleport safely',
  });
  mapSvgEl.addEventListener('click', (ev: Event) => {
    const me = ev as MouseEvent;
    const rect =
      typeof (mapSvgEl as HTMLElement).getBoundingClientRect === 'function'
        ? (mapSvgEl as HTMLElement).getBoundingClientRect()
        : { left: 0, top: 0, width: MAP_W, height: MAP_H };
    const w = rect.width > 0 ? rect.width : MAP_W;
    const h = rect.height > 0 ? rect.height : MAP_H;
    const rx = Math.max(0, Math.min(1, (me.clientX - rect.left) / w));
    const ry = Math.max(0, Math.min(1, (me.clientY - rect.top) / h));
    handlers.onMapClickFrac(rx, ry);
  });

  const legendRow = doc.createElement('div');
  legendRow.className = 'aw-atlas-map-legend';
  const mapReadoutEl = doc.createElement('span');
  mapReadoutEl.setAttribute('data-atlas-readout', 'explorer');
  const mapLegendEl = doc.createElement('div');
  mapLegendEl.className = 'aw-atlas-legend-items';
  mapLegendEl.setAttribute('data-atlas-legend', 'option-b');

  const landLegend = doc.createElement('span');
  const landSwatch = doc.createElement('span');
  landSwatch.className = 'aw-atlas-swatch aw-atlas-swatch--land';
  const landText = doc.createElement('span');
  landText.textContent = 'Land Strip';
  addChildren(landLegend, landSwatch, landText);

  const winLegend = doc.createElement('span');
  const winSwatch = doc.createElement('span');
  winSwatch.className = 'aw-atlas-swatch aw-atlas-swatch--window';
  const winText = doc.createElement('span');
  winText.textContent = '60° Glass Window';
  addChildren(winLegend, winSwatch, winText);

  addChildren(mapLegendEl, landLegend, winLegend);
  addChildren(legendRow, mapReadoutEl, mapLegendEl);

  const mapActions = doc.createElement('div');
  mapActions.className = 'aw-atlas-row';
  addChildren(
    mapActions,
    mkBtn(doc, 'Recenter on Explorer', 'aw-atlas-btn', handlers.onRecenter, 'recenter'),
    mkBtn(
      doc,
      'Copy Shareable Coord Link',
      'aw-atlas-btn aw-atlas-btn-primary',
      handlers.onCopyCoordLink,
      'copy-coord-link',
    ),
    mkBtn(
      doc,
      'Copy Pin Link',
      'aw-atlas-btn',
      handlers.onCopySelectedPinLink,
      'copy-selected-pin-link',
    ),
  );

  const mapSectorSummaryEl = doc.createElement('div');
  mapSectorSummaryEl.className = 'aw-atlas-sector-summary';
  mapSectorSummaryEl.setAttribute('data-atlas-sector-summary', 'option-b');
  mapSectorSummaryEl.hidden = true;

  addChildren(mapWrap, mapSvgEl, mapSectorSummaryEl, legendRow, mapActions);
  addChildren(mapSec, mapTitle, mapWrap);

  // v3 Landmarks Search & Category Filter (`All | Peaks | Coasts | Structures | Strips`)
  const lmSec = doc.createElement('section');
  lmSec.className = 'aw-atlas-section';
  lmSec.setAttribute('data-section', 'atlas-landmarks');
  const lmTitle = doc.createElement('h3');
  lmTitle.className = 'aw-atlas-section-title';
  lmTitle.textContent = 'Landmarks & Option B Sectors';

  const lmFilterBar = doc.createElement('div');
  lmFilterBar.className = 'aw-atlas-filter-bar';
  const lmChipsGroup = doc.createElement('div');
  lmChipsGroup.className = 'aw-atlas-row';
  lmChipsGroup.setAttribute('role', 'group');
  lmChipsGroup.setAttribute('aria-label', 'Filter landmarks by category');
  lmChipsGroup.setAttribute('data-atlas-filter-group', 'landmarks');
  const landmarkFilterBtns = new Map<AtlasLandmarkFilter, HTMLButtonElement>();
  for (const opt of ATLAS_LANDMARK_FILTERS) {
    const chip = mkBtn(doc, opt.label, 'aw-atlas-chip', () => handlers.onFilterChange(opt.id));
    chip.setAttribute('data-landmark-filter', opt.id);
    chip.setAttribute('aria-pressed', opt.id === 'all' ? 'true' : 'false');
    landmarkFilterBtns.set(opt.id, chip);
    lmChipsGroup.appendChild(chip);
  }

  const landmarkSearchEl = doc.createElement('input');
  landmarkSearchEl.type = 'search';
  landmarkSearchEl.className = 'aw-atlas-search-input';
  landmarkSearchEl.setAttribute('role', 'searchbox');
  landmarkSearchEl.setAttribute('data-atlas-search', 'landmarks');
  landmarkSearchEl.setAttribute('aria-label', 'Search landmarks');
  landmarkSearchEl.placeholder = 'Search peaks, coasts, structures, strips…';
  landmarkSearchEl.addEventListener('input', () => handlers.onQueryInput(landmarkSearchEl.value));

  const landmarkCountEl = doc.createElement('span');
  landmarkCountEl.className = 'aw-atlas-count';
  landmarkCountEl.setAttribute('data-atlas-landmark-count', 'true');
  landmarkCountEl.setAttribute('role', 'status');
  landmarkCountEl.setAttribute('aria-live', 'polite');
  addChildren(lmFilterBar, lmChipsGroup, landmarkSearchEl, landmarkCountEl);

  const landmarkListEl = doc.createElement('div');
  landmarkListEl.className = 'aw-atlas-list';
  landmarkListEl.setAttribute('data-atlas-landmarks-list', 'true');
  addChildren(lmSec, lmTitle, lmFilterBar, landmarkListEl);

  const featSec = doc.createElement('section');
  featSec.className = 'aw-atlas-section';
  const featTitle = doc.createElement('h3');
  featTitle.className = 'aw-atlas-section-title';
  featTitle.textContent = 'Featured Worlds';
  const featuredGridEl = doc.createElement('div');
  featuredGridEl.className = 'aw-atlas-grid';
  addChildren(featSec, featTitle, featuredGridEl);

  const bmSec = doc.createElement('section');
  bmSec.className = 'aw-atlas-section';
  const bmTitle = doc.createElement('h3');
  bmTitle.className = 'aw-atlas-section-title';
  bmTitle.textContent = `Personal Bookmarks (max ${RING_ATLAS_MAX_BOOKMARKS})`;

  const saveRow = doc.createElement('div');
  saveRow.className = 'aw-atlas-row';
  const labelInputEl = doc.createElement('input');
  labelInputEl.type = 'text';
  labelInputEl.className = 'aw-atlas-input';
  labelInputEl.placeholder = 'Bookmark label (e.g. Dawn Overlook)';
  labelInputEl.setAttribute('aria-label', 'Bookmark label');
  addChildren(
    saveRow,
    labelInputEl,
    mkBtn(doc, 'Save Current View', 'aw-atlas-btn aw-atlas-btn-primary', handlers.onSaveBookmark),
  );

  const bookmarkListEl = doc.createElement('div');
  bookmarkListEl.className = 'aw-atlas-list';
  addChildren(bmSec, bmTitle, saveRow, bookmarkListEl);

  const ioSec = doc.createElement('section');
  ioSec.className = 'aw-atlas-section';
  const ioTitle = doc.createElement('h3');
  ioTitle.className = 'aw-atlas-section-title';
  ioTitle.textContent = 'Export / Import JSON';
  const jsonAreaEl = doc.createElement('textarea');
  jsonAreaEl.className = 'aw-atlas-textarea';
  jsonAreaEl.setAttribute('aria-label', 'Bookmarks JSON');
  jsonAreaEl.placeholder = 'Exported JSON appears here, or paste JSON to import...';

  const ioBtns = doc.createElement('div');
  ioBtns.className = 'aw-atlas-row';
  addChildren(
    ioBtns,
    mkBtn(doc, 'Export JSON', 'aw-atlas-btn', handlers.onExportJson),
    mkBtn(doc, 'Import JSON', 'aw-atlas-btn', () => handlers.onImportJson(jsonAreaEl.value)),
  );
  addChildren(ioSec, ioTitle, jsonAreaEl, ioBtns);

  const statusLineEl = doc.createElement('div');
  statusLineEl.className = 'aw-atlas-status';
  statusLineEl.setAttribute('aria-live', 'polite');

  return {
    refs: {
      triggerBtn,
      dialogEl,
      genBadgeEl,
      habitatBadgeEl,
      mapSvgEl,
      mapLegendEl,
      mapSectorSummaryEl,
      mapReadoutEl,
      landmarkFilterBtns,
      landmarkSearchEl,
      landmarkCountEl,
      landmarkListEl,
      featuredGridEl,
      bookmarkListEl,
      labelInputEl,
      jsonAreaEl,
      statusLineEl,
    },
    mountSections: (journeyElement: Element) => {
      addChildren(
        dialogEl,
        head,
        mapSec,
        journeyElement,
        lmSec,
        featSec,
        bmSec,
        ioSec,
        statusLineEl,
      );
    },
  };
}
