// Atlas panel (`?flags=ui-atlas-and-waypoints`, design 20): toggleable with Tab (outside
// overlay controls and text fields), pad View (button 8), or its corner pill button.
// Lists this ring's discoveries newest first with kind filters, sectors-visited and
// features-found counters, active waypoints (up to 16), and a virtualised row window so
// `ui.update` stays under its 1 ms budget even with 10,000 entries.
import { featureName } from '@arcward/address';
import type { AtlasEntry, AtlasSnapshot, Waypoint } from '@arcward/core';
import { h, setAttr, setText, uid } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import { MAX_WAYPOINTS } from '../waypoints/project.ts';
import {
  atlasEventTarget,
  FEATURE_KINDS,
  formatFeatureKind,
  isEditableTarget,
  isExploreEnabled,
  safeFeatureRefKey,
  watchGamepadButton,
} from './helpers.ts';
import {
  ATLAS_OVERSCAN_ROWS,
  ATLAS_ROW_HEIGHT_PX,
  type AtlasKindFilter,
  filterByKind,
  formatCount,
  formatSectorsCounter,
  sortNewestFirst,
  visibleRange,
} from './virtual.ts';

/** Standard gamepad mapping index for View / Back / Select (task `ui-atlas-and-waypoints`). */
const PAD_VIEW_BUTTON = 8;
const NAME_CACHE_LIMIT = 512;
const MAX_ATLAS_WAYPOINT_LABEL_LEN = 96;

export const ATLAS_STYLE_ID = 'aw-atlas-style';

export const ATLAS_CSS = `
.aw-panel.aw-p-atlas {
  width: auto;
  max-width: min(26.5em, calc(100dvw - 24px));
}
.aw-panel.aw-p-atlas.aw-atlas-open {
  position: fixed;
  right: 12px;
  bottom: 12px;
  width: min(26.5em, calc(100dvw - 24px));
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  overscroll-behavior: contain;
  z-index: 20;
  background: rgb(10 13 20 / 0.94);
}
.aw-panel.aw-p-atlas[hidden],
html.aw-clean .aw-panel.aw-p-atlas,
body.aw-clean .aw-panel.aw-p-atlas,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-atlas,
.aw-ui.aw-clean .aw-panel.aw-p-atlas,
.aw-clean .aw-panel.aw-p-atlas {
  display: none;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-atlas.aw-atlas-open,
:where(body:has(.aw-toast.aw-show)) .aw-panel.aw-p-atlas.aw-atlas-open {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-atlas.aw-atlas-open,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-atlas.aw-atlas-open {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-atlas.aw-atlas-open {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-panel.aw-p-atlas.aw-atlas-open {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-atlas.aw-atlas-open,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-atlas.aw-atlas-open {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-atlas.aw-atlas-open {
  max-height: calc(100dvh - 328px);
}
.aw-atlas-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: max(28px, 2.1em);
  font-weight: 600;
}
.aw-atlas-toggle-count {
  font-size: 0.88em;
  color: var(--aw-accent);
  font-variant-numeric: tabular-nums;
}
.aw-atlas-sheet {
  display: flex;
  flex-direction: column;
  gap: 0.6em;
  margin-top: 0.55em;
  padding-top: 0.55em;
  border-top: 1px solid var(--aw-line);
}
.aw-atlas-sheet[hidden] { display: none; }
.aw-atlas-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.45em;
  margin: 0;
}
.aw-atlas-stat {
  display: flex;
  flex-direction: column;
  gap: 0.1em;
  padding: 0.4em 0.58em;
  border-radius: var(--aw-control-radius);
  background: rgb(255 255 255 / 0.05);
  border: 1px solid var(--aw-line);
}
.aw-atlas-stat dt {
  font-size: 0.74em;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-atlas-stat dd {
  margin: 0;
  font-size: 1.04em;
  font-weight: 650;
  color: var(--aw-text);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.aw-atlas-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3em;
}
.aw-ui button.aw-atlas-filter {
  min-height: max(26px, 1.9em);
  min-width: 26px;
  padding: 0.18em 0.54em;
  font-size: 0.82em;
}
.aw-ui button.aw-atlas-filter[aria-pressed="true"] {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  color: var(--aw-text);
  font-weight: 600;
}
.aw-atlas-viewport {
  position: relative;
  height: min(14.5em, 32dvh);
  min-height: 7em;
  overflow-y: auto;
  border: 1px solid var(--aw-line);
  border-radius: var(--aw-control-radius);
  background: rgb(10 13 20 / 0.72);
}
.aw-atlas-viewport[hidden] { display: none; }
.aw-atlas-spacer {
  position: relative;
  width: 100%;
}
.aw-atlas-item {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  padding: 0.18em 0.25em;
}
.aw-ui button.aw-atlas-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  width: 100%;
  height: 100%;
  min-height: 26px;
  padding: 0.28em 0.56em;
  text-align: start;
  background: rgb(255 255 255 / 0.04);
  border: 1px solid transparent;
  border-radius: var(--aw-control-radius);
  color: var(--aw-text);
}
.aw-ui button.aw-atlas-row:hover:not(:disabled) {
  background: var(--aw-control-hover);
  border-color: var(--aw-control-line);
}
.aw-atlas-row-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}
.aw-atlas-row-name {
  font-weight: 600;
  color: var(--aw-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-atlas-row-meta {
  font-size: 0.79em;
  color: var(--aw-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-atlas-row-action {
  flex: 0 0 auto;
  font-size: 0.78em;
  color: var(--aw-accent);
  font-weight: 600;
}
.aw-atlas-empty {
  margin: 0;
  padding: 1.1em 0.8em;
  text-align: center;
  color: var(--aw-dim);
  border: 1px dashed var(--aw-line);
  border-radius: var(--aw-control-radius);
}
.aw-atlas-empty[hidden] { display: none; }
.aw-atlas-wps {
  display: flex;
  flex-direction: column;
  gap: 0.3em;
  padding-top: 0.45em;
  border-top: 1px solid var(--aw-line);
}
.aw-atlas-wps[hidden] { display: none; }
.aw-atlas-wps h3 {
  margin: 0;
  font-size: 0.78em;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-atlas-wp-list {
  display: flex;
  flex-direction: column;
  gap: 0.25em;
  max-height: 7.5em;
  overflow-y: auto;
  list-style: none;
  margin: 0;
  padding: 0;
}
.aw-atlas-wp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
  font-size: 0.88em;
}
.aw-atlas-wp-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--aw-text);
}
.aw-ui button.aw-atlas-wp-rm {
  flex: 0 0 auto;
  min-height: max(24px, 1.75em);
  font-size: 0.84em;
}
.aw-panel.aw-p-atlas button:focus-visible,
.aw-ui button.aw-atlas-toggle:focus-visible,
.aw-ui button.aw-atlas-row:focus-visible,
.aw-ui button.aw-atlas-filter:focus-visible,
.aw-ui button.aw-atlas-wp-rm:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-atlas,
  .aw-p-atlas * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-atlas,
  .aw-panel.aw-p-atlas.aw-atlas-open,
  .aw-atlas-stat,
  .aw-atlas-viewport,
  .aw-atlas-empty {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-panel.aw-p-atlas button,
  .aw-ui button.aw-atlas-toggle,
  .aw-ui button.aw-atlas-row,
  .aw-ui button.aw-atlas-row:hover:not(:disabled),
  .aw-ui button.aw-atlas-filter,
  .aw-ui button.aw-atlas-filter:hover:not(:disabled),
  .aw-ui button.aw-atlas-wp-rm,
  .aw-ui button.aw-atlas-wp-rm:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-atlas-filter[aria-pressed="true"],
  .aw-ui button.aw-atlas-filter[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-panel.aw-p-atlas button:disabled,
  .aw-ui button.aw-atlas-toggle:disabled,
  .aw-ui button.aw-atlas-row:disabled,
  .aw-ui button.aw-atlas-filter:disabled,
  .aw-ui button.aw-atlas-wp-rm:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-atlas-toggle-count,
  .aw-atlas-row-name,
  .aw-atlas-row-meta,
  .aw-atlas-row-action {
    color: inherit;
  }
  .aw-panel.aw-p-atlas button:focus-visible,
  .aw-ui button.aw-atlas-toggle:focus-visible,
  .aw-ui button.aw-atlas-row:focus-visible,
  .aw-ui button.aw-atlas-filter:focus-visible,
  .aw-ui button.aw-atlas-wp-rm:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(ATLAS_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = ATLAS_STYLE_ID;
  style.textContent = ATLAS_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(ATLAS_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function sanitizeWaypointText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  let out = '';
  let prevSpace = true;
  for (let i = 0; i < value.length && out.length < MAX_ATLAS_WAYPOINT_LABEL_LEN; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20) {
      if (!prevSpace) {
        out += ' ';
        prevSpace = true;
      }
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += value.charAt(i);
    prevSpace = false;
  }
  return out.trim();
}

function isImeComposing(e: KeyboardEvent): boolean {
  return Boolean(e.isComposing || e.keyCode === 229);
}

interface RowSlot {
  item: HTMLDivElement;
  btn: HTMLButtonElement;
  name: HTMLSpanElement;
  meta: HTMLSpanElement;
  entry: AtlasEntry | null;
  entryIndex: number;
}

const FILTER_OPTIONS: readonly { id: AtlasKindFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  ...FEATURE_KINDS.map((kind) => ({ id: kind, label: formatFeatureKind(kind) })),
];

const panel: Panel = {
  id: 'atlas',
  area: 'bottom-right',
  order: 5,
  mount({ api, state, el, toast }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const sheetId = uid('atlas-sheet');

    const toggleCount = h('span', { class: 'aw-atlas-toggle-count' }, '0');
    const toggleBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-atlas-toggle',
        'aria-expanded': 'false',
        'aria-controls': sheetId,
        'aria-keyshortcuts': 'j Tab',
        title: 'Toggle atlas panel (J, Tab when cursor is free, pad View)',
      },
      'Atlas',
      toggleCount,
      h('kbd', { 'aria-hidden': 'true' }, 'J'),
    );
    const closeBtn = h(
      'button',
      { type: 'button', 'aria-label': 'Close atlas', hidden: true },
      'Close',
    );
    const headerRow = h(
      'div',
      { class: 'aw-row' },
      toggleBtn,
      h('span', { class: 'aw-grow' }),
      closeBtn,
    );

    const sectorsVal = h('dd', {}, '0');
    const foundVal = h('dd', {}, '0');
    const stats = h(
      'dl',
      { class: 'aw-atlas-stats' },
      h('div', { class: 'aw-atlas-stat' }, h('dt', {}, 'Sectors visited'), sectorsVal),
      h('div', { class: 'aw-atlas-stat' }, h('dt', {}, 'Features found'), foundVal),
    );

    let activeFilter: AtlasKindFilter = 'all';
    const filterButtons = FILTER_OPTIONS.map((opt) => {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-atlas-filter',
          'aria-pressed': String(opt.id === 'all'),
          'data-kind-filter': opt.id,
        },
        opt.label,
      );
      btn.addEventListener('click', () => {
        if (destroyed || activeFilter === opt.id) return;
        activeFilter = opt.id;
        for (const fb of filterButtons) {
          setAttr(fb, 'aria-pressed', String(fb === btn));
        }
        filteredCacheDirty = true;
        viewport.scrollTop = 0;
        renderWindow(true);
      });
      return btn;
    });
    const filterBar = h(
      'div',
      { class: 'aw-atlas-filters', role: 'group', 'aria-label': 'Filter discoveries by kind' },
      ...filterButtons,
    );

    const spacer = h('div', {
      class: 'aw-atlas-spacer',
      role: 'list',
      'aria-label': 'Discoveries',
    });
    const viewport = h('div', { class: 'aw-atlas-viewport', hidden: true }, spacer);
    const emptyMsg = h(
      'p',
      { class: 'aw-atlas-empty' },
      'No discoveries recorded on this ring yet.',
    );

    const wpHeading = h('h3', {}, 'Waypoints');
    const wpList = h('ul', { class: 'aw-atlas-wp-list' });
    const wpSection = h('div', { class: 'aw-atlas-wps', hidden: true }, wpHeading, wpList);

    const sheet = h(
      'div',
      { id: sheetId, class: 'aw-atlas-sheet', hidden: true },
      stats,
      filterBar,
      viewport,
      emptyMsg,
      wpSection,
    );

    // Lazily memoise generated names strictly for rendered visible rows so loading 10,000
    // entries does zero upfront string formatting work.
    const nameCache = new Map<string, string>();
    const getEntryName = (entry: AtlasEntry): string => {
      const safeKind = typeof entry.kind === 'string' && entry.kind ? entry.kind : 'peak';
      const safeSeed = Number.isFinite(entry.nameSeed) ? entry.nameSeed : 0;
      const cacheKey = `${safeKind}:${safeSeed}`;
      const hit = nameCache.get(cacheKey);
      if (hit !== undefined) return hit;
      let computed: string;
      try {
        computed = featureName(safeKind, safeSeed);
      } catch {
        computed = formatFeatureKind(safeKind);
      }
      if (nameCache.size >= NAME_CACHE_LIMIT) nameCache.clear();
      nameCache.set(cacheKey, computed);
      return computed;
    };

    const rowPool: RowSlot[] = [];
    const acquireSlot = (poolIndex: number): RowSlot => {
      const existing = rowPool[poolIndex];
      if (existing) return existing;
      const name = h('span', { class: 'aw-atlas-row-name' });
      const meta = h('span', { class: 'aw-atlas-row-meta' });
      const action = h('span', { class: 'aw-atlas-row-action', 'aria-hidden': 'true' }, 'Mark');
      const btn = h(
        'button',
        { type: 'button', class: 'aw-atlas-row' },
        h('span', { class: 'aw-atlas-row-main' }, name, meta),
        action,
      );
      const item = h('div', { class: 'aw-atlas-item', role: 'listitem' }, btn);
      const slot: RowSlot = { item, btn, name, meta, entry: null, entryIndex: -1 };
      btn.addEventListener('click', () => {
        if (destroyed || !slot.entry || !api.setWaypoint) return;
        const label = getEntryName(slot.entry);
        try {
          api.setWaypoint({ pos: slot.entry.pos, label, feature: slot.entry.ref });
        } catch {
          return;
        }
        toast(`Marked ${label}`);
      });
      btn.addEventListener('keydown', (e) => {
        if (destroyed) return;
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
          return;
        }
        const total = filteredEntries.length;
        if (total === 0) return;
        e.preventDefault();
        let targetIdx = slot.entryIndex;
        if (e.key === 'ArrowDown') targetIdx = Math.min(total - 1, slot.entryIndex + 1);
        else if (e.key === 'ArrowUp') targetIdx = Math.max(0, slot.entryIndex - 1);
        else if (e.key === 'Home') targetIdx = 0;
        else targetIdx = total - 1;
        focusEntryIndex(targetIdx);
      });
      rowPool.push(slot);
      spacer.append(item);
      return slot;
    };

    let mountedDom = false;
    let styleAcquired = false;
    let open = false;
    let destroyed = false;
    let lastAtlas: AtlasSnapshot | null | undefined;
    let lastTotalSectors: number | undefined;
    let lastEntriesRef: readonly AtlasEntry[] | undefined;
    let lastWaypointsRef: readonly Waypoint[] | undefined;
    let sortedEntries: readonly AtlasEntry[] = [];
    let filteredEntries: readonly AtlasEntry[] = [];
    let filteredCacheDirty = true;
    let lastStart = -1;
    let lastEnd = -1;
    let lastRowHeight = 0;
    let rowHeightPx = ATLAS_ROW_HEIGHT_PX;
    let cachedVpHeight = 0;

    const refreshMetrics = () => {
      if (win) {
        const px = Number.parseFloat(win.getComputedStyle(el).fontSize);
        rowHeightPx =
          Number.isFinite(px) && px > 0
            ? Math.max(ATLAS_ROW_HEIGHT_PX, Math.round(px * 3.85))
            : ATLAS_ROW_HEIGHT_PX;
      }
      cachedVpHeight = viewport.clientHeight > 0 ? viewport.clientHeight : rowHeightPx * 6;
    };

    const ensureFiltered = () => {
      const rawEntries = state.atlas?.entries;
      const entries = Array.isArray(rawEntries) ? rawEntries : [];
      if (entries !== lastEntriesRef) {
        lastEntriesRef = entries;
        sortedEntries = sortNewestFirst(entries);
        filteredCacheDirty = true;
      }
      if (filteredCacheDirty) {
        filteredCacheDirty = false;
        filteredEntries = filterByKind(sortedEntries, activeFilter);
        lastStart = -1;
        lastEnd = -1;
      }
    };

    const focusAtlasChrome = () => {
      if (!closeBtn.hidden) closeBtn.focus();
      else toggleBtn.focus();
    };

    const renderWaypoints = () => {
      const rawWps = state.atlas?.waypoints;
      const wps = Array.isArray(rawWps) ? rawWps : [];
      if (wps === lastWaypointsRef) return;
      lastWaypointsRef = wps;
      const activeEl = doc.activeElement;
      const activeIdx =
        activeEl && wpList.contains(activeEl as Node)
          ? [...wpList.querySelectorAll<HTMLButtonElement>('.aw-atlas-wp-rm')].indexOf(
              activeEl as HTMLButtonElement,
            )
          : -1;
      const shown = wps
        .filter((wp): wp is Waypoint => Boolean(wp && typeof wp === 'object' && !Array.isArray(wp)))
        .slice(0, MAX_WAYPOINTS);
      wpSection.hidden = shown.length === 0;
      if (shown.length === 0) {
        wpList.replaceChildren();
        if (activeIdx >= 0 && open) focusAtlasChrome();
        return;
      }
      setText(wpHeading, `Waypoints (${shown.length} / ${MAX_WAYPOINTS})`);
      const frag = doc.createDocumentFragment();
      for (const wp of shown) {
        const cleanLabel = sanitizeWaypointText(wp.label) || 'Waypoint';
        const rowChildren: Node[] = [h('span', { class: 'aw-atlas-wp-name' }, cleanLabel)];
        if (api.clearWaypoint) {
          const rm = h(
            'button',
            {
              type: 'button',
              class: 'aw-atlas-wp-rm',
              'aria-label': `Remove waypoint ${cleanLabel}`,
            },
            'Remove',
          );
          const id = wp.id;
          rm.addEventListener('click', () => {
            if (destroyed) return;
            try {
              api.clearWaypoint?.(id);
            } catch {
              // ignore host clearWaypoint failures
            }
          });
          rowChildren.push(rm);
        }
        frag.append(h('li', { class: 'aw-atlas-wp-row' }, ...rowChildren));
      }
      wpList.replaceChildren(frag);
      if (activeIdx >= 0 && open) {
        const nextRms = [...wpList.querySelectorAll<HTMLButtonElement>('.aw-atlas-wp-rm')];
        const nextFocus = nextRms[Math.min(activeIdx, nextRms.length - 1)];
        if (nextFocus) nextFocus.focus();
        else focusAtlasChrome();
      }
    };

    const renderWindow = (force: boolean) => {
      if (!open) return;
      ensureFiltered();
      const focusedSlot = rowPool.find((s) => !s.item.hidden && s.btn === doc.activeElement);
      const focusedKey = focusedSlot ? (focusedSlot.btn.dataset.featureKey ?? null) : null;
      const focusedIndex = focusedSlot?.entryIndex ?? -1;
      const total = filteredEntries.length;
      if (total === 0) {
        viewport.hidden = true;
        emptyMsg.hidden = false;
        setText(
          emptyMsg,
          activeFilter === 'all'
            ? 'No discoveries recorded on this ring yet.'
            : `No ${formatFeatureKind(activeFilter).toLowerCase()} discoveries recorded yet.`,
        );
        for (const slot of rowPool) slot.item.hidden = true;
        lastStart = 0;
        lastEnd = 0;
        if (focusedKey !== null) focusAtlasChrome();
        return;
      }
      viewport.hidden = false;
      emptyMsg.hidden = true;
      if (cachedVpHeight <= 0) refreshMetrics();
      const vpHeight = cachedVpHeight > 0 ? cachedVpHeight : rowHeightPx * 6;
      const range = visibleRange(
        total,
        viewport.scrollTop,
        vpHeight,
        rowHeightPx,
        ATLAS_OVERSCAN_ROWS,
      );
      if (
        !force &&
        range.start === lastStart &&
        range.end === lastEnd &&
        rowHeightPx === lastRowHeight
      ) {
        return;
      }
      lastStart = range.start;
      lastEnd = range.end;
      lastRowHeight = rowHeightPx;
      spacer.style.height = `${range.totalHeightPx}px`;

      const count = range.end - range.start;
      for (let i = 0; i < count; i++) {
        const idx = range.start + i;
        const entry = filteredEntries[idx];
        if (!entry) continue;
        const slot = acquireSlot(i);
        const name = getEntryName(entry);
        const kindLabel = formatFeatureKind(entry.kind);
        const howLabel = entry.how === 'arrived' ? 'Arrived' : 'Surveyed';
        slot.entry = entry;
        slot.entryIndex = idx;
        slot.item.hidden = false;
        slot.item.style.height = `${rowHeightPx}px`;
        slot.item.style.transform = `translateY(${idx * rowHeightPx}px)`;
        slot.btn.dataset.featureKey = safeFeatureRefKey(entry.ref);
        slot.btn.disabled = !api.setWaypoint;
        setAttr(
          slot.btn,
          'aria-label',
          api.setWaypoint
            ? `Set waypoint on ${name}, ${kindLabel}, ${howLabel}`
            : `${name}, ${kindLabel}, ${howLabel}`,
        );
        setText(slot.name, name);
        setText(slot.meta, `${kindLabel} · ${howLabel}`);
      }
      for (let i = count; i < rowPool.length; i++) {
        const slot = rowPool[i];
        if (!slot) continue;
        slot.item.hidden = true;
        slot.entry = null;
        slot.entryIndex = -1;
      }
      if (focusedKey !== null) {
        const sameRow = rowPool.find(
          (s) => !s.item.hidden && s.btn.dataset.featureKey === focusedKey,
        );
        if (sameRow) {
          if (doc.activeElement !== sameRow.btn) sameRow.btn.focus();
        } else {
          const fallbackIdx = Math.min(Math.max(0, focusedIndex), total - 1);
          const fallbackRow = rowPool.find((s) => !s.item.hidden && s.entryIndex === fallbackIdx);
          if (fallbackRow) fallbackRow.btn.focus();
          else focusAtlasChrome();
        }
      }
    };

    const focusEntryIndex = (index: number) => {
      const top = index * rowHeightPx;
      const vpHeight = viewport.clientHeight > 0 ? viewport.clientHeight : rowHeightPx * 6;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      else if (top + rowHeightPx > viewport.scrollTop + vpHeight) {
        viewport.scrollTop = top + rowHeightPx - vpHeight;
      }
      renderWindow(true);
      const match = rowPool.find((s) => !s.item.hidden && s.entryIndex === index);
      match?.btn.focus();
    };

    viewport.addEventListener(
      'scroll',
      () => {
        if (destroyed) return;
        renderWindow(false);
      },
      { passive: true },
    );

    const setOpen = (next: boolean, moveFocus = false) => {
      if (destroyed || open === next) return;
      open = next;
      sheet.hidden = !open;
      closeBtn.hidden = !open;
      el.classList.toggle('aw-atlas-open', open);
      setAttr(toggleBtn, 'aria-expanded', String(open));
      if (open) {
        try {
          api.releaseGameInput?.();
        } catch {
          // ignore host releaseGameInput failures
        }
        try {
          api.exitPointerLock?.();
        } catch {
          // ignore host exitPointerLock failures
        }
        cachedVpHeight = 0;
        renderWindow(true);
        renderWaypoints();
        if (moveFocus) closeBtn.focus();
      } else if (moveFocus) {
        toggleBtn.focus();
      }
    };

    toggleBtn.addEventListener('click', () => {
      if (destroyed) return;
      setOpen(!open);
    });
    closeBtn.addEventListener('click', () => {
      if (destroyed) return;
      setOpen(false, true);
    });

    const isCleanView = (): boolean => {
      try {
        return Boolean(
          el.closest?.('.aw-clean') ||
            el.closest?.('.aw-ui.aw-clean') ||
            doc.documentElement?.classList?.contains?.('aw-clean') ||
            doc.body?.classList?.contains?.('aw-clean'),
        );
      } catch {
        return false;
      }
    };
    const hasOpenModal = (): boolean => {
      if (typeof doc.querySelector !== 'function') return false;
      try {
        return (
          doc.querySelector('dialog[open]') !== null ||
          doc.querySelector('[aria-modal="true"]:not([hidden])') !== null
        );
      } catch {
        return false;
      }
    };
    const flagsFor = (): readonly string[] =>
      Array.isArray(state.address?.flags) ? state.address.flags : [];

    const isPointerLocked = (): boolean => {
      try {
        return api.isPointerLocked
          ? Boolean(api.isPointerLocked())
          : doc.pointerLockElement != null;
      } catch {
        return doc.pointerLockElement != null;
      }
    };

    const onElKeyDown = (e: KeyboardEvent) => {
      if (destroyed || isImeComposing(e) || e.defaultPrevented) return;
      if (e.code === 'Escape' && open && !hasOpenModal()) {
        e.preventDefault();
        setOpen(false, true);
      } else if (
        e.code === 'KeyJ' &&
        !e.repeat &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        isExploreEnabled(api.explore, flagsFor()) &&
        !hasOpenModal() &&
        !isCleanView()
      ) {
        const rawTarget = atlasEventTarget(e);
        if (isEditableTarget(rawTarget) || isEditableTarget(doc.activeElement)) return;
        e.preventDefault();
        setOpen(!open, true);
      }
    };
    el.addEventListener('keydown', onElKeyDown);

    const onWinResize = () => {
      if (destroyed) return;
      cachedVpHeight = 0;
      if (open) renderWindow(true);
    };
    win?.addEventListener('resize', onWinResize, { passive: true });

    const onDocKeyDown = (e: KeyboardEvent) => {
      if (
        destroyed ||
        !mountedDom ||
        isImeComposing(e) ||
        e.defaultPrevented ||
        e.repeat ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey
      ) {
        return;
      }
      if (!isExploreEnabled(api.explore, flagsFor())) return;
      if (e.code === 'KeyJ' || e.code === 'Tab') {
        const rawTarget = atlasEventTarget(e);
        if (isEditableTarget(rawTarget) || isEditableTarget(doc.activeElement)) return;
        if (hasOpenModal() || isCleanView()) return;
        if (e.code === 'Tab') {
          // While pointer-locked, Tab belongs to `@arcward/input` `togglePointerLock` so freeing
          // the cursor never unexpectedly pops open the Atlas sheet.
          if (isPointerLocked()) return;
          // Preserve normal WCAG keyboard Tab traversal while focus is inside the overlay (including shadow roots).
          const host = el.closest?.('.aw-ui');
          const targetInHost = (node: EventTarget | null | undefined): boolean =>
            Boolean(
              host &&
                node &&
                (typeof Node === 'undefined'
                  ? typeof node === 'object' && host.contains(node as Node)
                  : node instanceof Node && host.contains(node)),
            );
          if (targetInHost(rawTarget) || targetInHost(e.target)) {
            return;
          }
        }
        e.preventDefault();
        setOpen(!open, true);
      } else if (e.code === 'Escape' && open && !hasOpenModal()) {
        e.preventDefault();
        setOpen(false, true);
      }
    };
    doc.addEventListener('keydown', onDocKeyDown);

    const padWatch = win
      ? watchGamepadButton(
          win,
          PAD_VIEW_BUTTON,
          () =>
            !destroyed &&
            isExploreEnabled(api.explore, flagsFor()) &&
            !hasOpenModal() &&
            !isCleanView(),
          () => setOpen(!open, true),
        )
      : null;

    const ensureDom = () => {
      if (mountedDom) return;
      mountedDom = true;
      if (!styleAcquired) {
        styleAcquired = true;
        acquireStyle(doc);
      }
      el.append(headerRow, sheet);
    };

    return {
      render(changed) {
        if (destroyed) return;
        if (
          changed.size > 0 &&
          !changed.has('atlas') &&
          !changed.has('ring') &&
          !changed.has('address')
        ) {
          return;
        }
        if (!isExploreEnabled(api.explore, flagsFor())) {
          if (mountedDom) {
            setOpen(false);
            el.replaceChildren();
            mountedDom = false;
            if (styleAcquired) {
              styleAcquired = false;
              releaseStyle(doc);
            }
            lastAtlas = undefined;
            lastEntriesRef = undefined;
            lastWaypointsRef = undefined;
          }
          padWatch?.sync();
          return;
        }
        ensureDom();
        padWatch?.sync();

        const atlas = state.atlas ?? null;
        const totalSectors = state.ring?.totalSectors;
        if (atlas === lastAtlas && totalSectors === lastTotalSectors) return;
        lastAtlas = atlas;
        lastTotalSectors = totalSectors;

        const found = Array.isArray(atlas?.entries) ? atlas.entries.length : 0;
        const foundText = formatCount(found);
        setText(toggleCount, foundText);
        setText(foundVal, foundText);
        setText(sectorsVal, formatSectorsCounter(atlas?.sectorsVisited ?? 0, totalSectors));

        if (open) {
          renderWindow(true);
          renderWaypoints();
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        open = false;
        mountedDom = false;
        doc.removeEventListener('keydown', onDocKeyDown);
        el.removeEventListener('keydown', onElKeyDown);
        win?.removeEventListener('resize', onWinResize);
        padWatch?.destroy();
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
        nameCache.clear();
        rowPool.length = 0;
        el.replaceChildren?.();
      },
    };
  },
};

export default panel;
