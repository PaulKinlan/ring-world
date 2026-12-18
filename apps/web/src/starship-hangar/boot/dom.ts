// Stylesheet injection, clean-view fixed host rules, dialog open/close helpers, and DOM assembly/rendering.

import type { CraftTier } from '@arcward/core';
import { BERTHS } from '../../starship-docks/berths.ts';
import {
  bookmarkCategoryLabel,
  craftOptionForTier,
  filterHangarBookmarks,
  formatAltitudeLabel,
  formatMachLabel,
  formatOverdriveLabel,
  formatSpeedLabel,
  HANGAR_CRAFT_OPTIONS,
} from '../model.ts';
import {
  type HangarBookmark,
  type HangarBookmarkFilter,
  STARSHIP_HANGAR_HOTKEY_LABEL,
} from '../types.ts';
import { STARSHIP_HANGAR_PANEL_CSS } from './css.ts';
import {
  FILTER_OPTIONS,
  type HangarDom,
  type HangarDomHandlers,
  type HangarRuntimeState,
} from './types.ts';

const STYLE_ID = 'aw-starship-hangar-style';
const styleRefCounts = new WeakMap<Document, number>();

const HOST_FIXED_CSS = `.aw-hangar-host {
  position: fixed;
  left: 14px;
  top: 204px;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(264px, calc(100vw - 28px));
  box-sizing: border-box;
  border-radius: 12px;
  border: 1px solid rgba(180, 224, 255, 0.36);
  background: rgba(10, 16, 24, 0.92);
  color: #edf6ff;
  padding: 8px 10px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.44);
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 12px;
  line-height: 1.35;
}
.aw-hangar-host[data-open="true"],
.aw-hangar-host:has([data-open="true"]),
.aw-hangar-host:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
body:has(.aw-sky-patrol-hud:not([hidden])) .aw-hangar-host {
  top: 224px;
  --aw-hangar-sky-off: 20px;
}
body:has(.aw-p-controls-hint:not([hidden])) .aw-hangar-host {
  --aw-hangar-controls-off: 108px;
}
body:has(.aw-p-ring-picker:not([hidden]) [data-tour="bar"]:not([hidden])) .aw-hangar-host {
  --aw-hangar-tour-off: 120px;
}
body:has(.aw-p-ring-picker:not([hidden]) [data-orrery="panel"]:not([hidden])) .aw-hangar-host {
  --aw-hangar-orrery-off: 118px;
}
body:has(.aw-p-ring-picker:not([hidden]) > .aw-body:not([hidden])) .aw-hangar-host {
  top: min(
    calc(
      236px + var(--aw-hangar-controls-off, 0px) + var(--aw-hangar-tour-off, 0px) +
        var(--aw-hangar-orrery-off, 0px) + var(--aw-hangar-sky-off, 0px)
    ),
    calc(100dvh - 72px)
  );
}`;

const CLEAN_VIEW_CSS = `html.aw-clean .aw-hangar-host,
body.aw-clean .aw-hangar-host,
.aw-clean .aw-hangar-host,
body:has(.aw-ui.aw-clean) .aw-hangar-host,
html.aw-clean dialog.aw-hangar-dialog,
body.aw-clean dialog.aw-hangar-dialog,
.aw-clean dialog.aw-hangar-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-hangar-dialog {
  display: none;
}`;

export const STARSHIP_HANGAR_CSS = `\n${HOST_FIXED_CSS}\n${STARSHIP_HANGAR_PANEL_CSS}\n${CLEAN_VIEW_CSS}\n`;

function acquireStyle(doc: Document): () => void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (count === 0 && !doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STARSHIP_HANGAR_CSS;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefCounts.get(doc) ?? 0;
    if (cur <= 1) {
      styleRefCounts.delete(doc);
      doc.getElementById(STYLE_ID)?.remove();
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

export function showHangarDialog(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  if (typeof dialog.showModal === 'function') {
    try {
      dialog.showModal();
    } catch {
      dialog.setAttribute('open', '');
    }
  } else {
    dialog.setAttribute('open', '');
  }
}

export function closeHangarDialog(dialog: HTMLDialogElement): void {
  if (!dialog.open) return;
  if (typeof dialog.close === 'function') {
    dialog.close();
  } else {
    dialog.removeAttribute('open');
  }
}

function makeMetric(doc: Document, label: string): { box: HTMLDivElement; value: HTMLSpanElement } {
  const box = doc.createElement('div');
  box.className = 'aw-hangar-metric';
  const k = doc.createElement('span');
  k.className = 'aw-hangar-metric-k';
  k.textContent = label;
  const v = doc.createElement('span');
  v.className = 'aw-hangar-metric-v';
  box.appendChild(k);
  box.appendChild(v);
  return { box, value: v };
}

export function buildHangarDom(
  doc: Document | undefined,
  handlers: HangarDomHandlers,
): { dom: HangarDom; releaseStyle: () => void } | null {
  if (!doc?.body) return null;
  const releaseStyle = acquireStyle(doc);

  const host = doc.createElement('section');
  host.className = 'aw-hangar-host';
  host.setAttribute('aria-label', 'Starship Hangar & Orbital Flight Deck');

  const head = doc.createElement('div');
  head.className = 'aw-hangar-card-head';

  const cardTitle = doc.createElement('h2');
  cardTitle.className = 'aw-hangar-card-title';
  cardTitle.textContent = 'Starship Hangar';

  const cardActions = doc.createElement('div');
  cardActions.className = 'aw-hangar-card-actions';

  const collapseBtn = doc.createElement('button');
  collapseBtn.type = 'button';
  collapseBtn.className = 'aw-hangar-btn';
  collapseBtn.addEventListener('click', handlers.onToggleCollapse);

  const openBtn = doc.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'aw-hangar-btn-primary';
  openBtn.textContent = `Deck (${STARSHIP_HANGAR_HOTKEY_LABEL})`;
  openBtn.setAttribute('aria-haspopup', 'dialog');
  openBtn.addEventListener('click', handlers.onToggleOpen);

  cardActions.appendChild(collapseBtn);
  cardActions.appendChild(openBtn);
  head.appendChild(cardTitle);
  head.appendChild(cardActions);
  host.appendChild(head);

  const cardBody = doc.createElement('div');
  cardBody.className = 'aw-hangar-card-body';

  const cardMetrics = doc.createElement('div');
  cardMetrics.className = 'aw-hangar-card-metrics';

  const mCraft = makeMetric(doc, 'Craft');
  const mMach = makeMetric(doc, 'Mach');
  cardMetrics.appendChild(mCraft.box);
  cardMetrics.appendChild(mMach.box);
  cardBody.appendChild(cardMetrics);

  const badgeRow = doc.createElement('div');
  badgeRow.className = 'aw-hangar-badge-row';
  const cardMachBadge = doc.createElement('span');
  cardMachBadge.className = 'aw-hangar-badge';
  const cardOverdriveBadge = doc.createElement('span');
  cardOverdriveBadge.className = 'aw-hangar-badge';
  badgeRow.appendChild(cardMachBadge);
  badgeRow.appendChild(cardOverdriveBadge);
  cardBody.appendChild(badgeRow);

  host.appendChild(cardBody);
  doc.body.appendChild(host);

  // Native <dialog> hangar drawer
  const dialog = doc.createElement('dialog');
  dialog.className = 'aw-hangar-dialog';
  dialog.setAttribute('aria-labelledby', 'aw-hangar-dialog-title');

  const inner = doc.createElement('div');
  inner.className = 'aw-hangar-dialog-inner';

  const dlgHead = doc.createElement('div');
  dlgHead.className = 'aw-hangar-dialog-head';
  const dlgTitles = doc.createElement('div');
  const dlgTitle = doc.createElement('h2');
  dlgTitle.id = 'aw-hangar-dialog-title';
  dlgTitle.className = 'aw-hangar-dialog-title';
  dlgTitle.textContent = 'Arcward Starship Hangar & Orbital Flight Deck';
  const dlgSub = doc.createElement('p');
  dlgSub.className = 'aw-hangar-dialog-sub';
  dlgSub.textContent = `Switch craft tiers, monitor Mach-cone & overdrive status, or jump to orbital coordinates (${STARSHIP_HANGAR_HOTKEY_LABEL}).`;
  dlgTitles.appendChild(dlgTitle);
  dlgTitles.appendChild(dlgSub);

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-hangar-btn';
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', handlers.onClose);
  dlgHead.appendChild(dlgTitles);
  dlgHead.appendChild(closeBtn);
  inner.appendChild(dlgHead);

  // 1. Craft selector section
  const craftSec = doc.createElement('section');
  craftSec.className = 'aw-hangar-section';
  const craftTitle = doc.createElement('h3');
  craftTitle.className = 'aw-hangar-section-title';
  craftTitle.textContent = 'Craft Selector';
  const craftGrid = doc.createElement('div');
  craftGrid.className = 'aw-hangar-craft-grid';
  craftGrid.setAttribute('role', 'group');
  craftGrid.setAttribute('aria-label', 'Craft tier selector');

  const craftButtons = new Map<CraftTier, HTMLButtonElement>();
  for (const opt of HANGAR_CRAFT_OPTIONS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-hangar-craft-btn';
    btn.dataset.craftTier = opt.tier;
    btn.setAttribute('aria-pressed', 'false');
    const nameSpan = doc.createElement('span');
    nameSpan.className = 'aw-hangar-craft-name';
    nameSpan.textContent = `${opt.label} · ${opt.speedBand}`;
    const metaSpan = doc.createElement('span');
    metaSpan.className = 'aw-hangar-craft-meta';
    metaSpan.textContent = `${opt.role} (${opt.ceilingLabel})`;
    btn.appendChild(nameSpan);
    btn.appendChild(metaSpan);
    btn.addEventListener('click', () => handlers.onSelectCraft(opt.tier));
    craftGrid.appendChild(btn);
    craftButtons.set(opt.tier, btn);
  }
  craftSec.appendChild(craftTitle);
  craftSec.appendChild(craftGrid);
  inner.appendChild(craftSec);

  // 2. Mach-cone & boost-overdrive telemetry readout
  const teleSec = doc.createElement('section');
  teleSec.className = 'aw-hangar-section';
  const teleTitle = doc.createElement('h3');
  teleTitle.className = 'aw-hangar-section-title';
  teleTitle.textContent = 'Mach-Cone & Boost Overdrive Telemetry';
  const teleGrid = doc.createElement('div');
  teleGrid.className = 'aw-hangar-telemetry-grid';
  const mSpeed = makeMetric(doc, 'Speed');
  const mDlgMach = makeMetric(doc, 'Mach Cone');
  const mOverdrive = makeMetric(doc, 'Overdrive');
  const mAlt = makeMetric(doc, 'Altitude');
  const mGLoad = makeMetric(doc, 'Load');
  const mHeat = makeMetric(doc, 'Thermal');
  teleGrid.appendChild(mSpeed.box);
  teleGrid.appendChild(mDlgMach.box);
  teleGrid.appendChild(mOverdrive.box);
  teleGrid.appendChild(mAlt.box);
  teleGrid.appendChild(mGLoad.box);
  teleGrid.appendChild(mHeat.box);

  const capRow = doc.createElement('div');
  capRow.className = 'aw-hangar-cap-row';
  const capLabel = doc.createElement('span');
  capLabel.className = 'aw-hangar-metric-k';
  capLabel.textContent = 'Boost Capacitor';
  const capBar = doc.createElement('div');
  capBar.className = 'aw-hangar-cap-track';
  capBar.setAttribute('role', 'progressbar');
  capBar.setAttribute('aria-label', 'Boost capacitor charge');
  capBar.setAttribute('aria-valuemin', '0');
  capBar.setAttribute('aria-valuemax', '100');
  const capFill = doc.createElement('div');
  capFill.className = 'aw-hangar-cap-fill';
  capBar.appendChild(capFill);
  const capText = doc.createElement('span');
  capText.className = 'aw-hangar-metric-v';
  capRow.appendChild(capLabel);
  capRow.appendChild(capBar);
  capRow.appendChild(capText);

  teleSec.appendChild(teleTitle);
  teleSec.appendChild(teleGrid);
  teleSec.appendChild(capRow);
  inner.appendChild(teleSec);

  // 3. Scenic orbital teleport bookmarks
  const bmSec = doc.createElement('section');
  bmSec.className = 'aw-hangar-section';
  const bmTitle = doc.createElement('h3');
  bmTitle.className = 'aw-hangar-section-title';
  bmTitle.textContent = 'Orbital & Scenic Jump Bookmarks';

  const filterBar = doc.createElement('div');
  filterBar.className = 'aw-hangar-filter-bar';
  const filterButtons = new Map<HangarBookmarkFilter, HTMLButtonElement>();
  for (const f of FILTER_OPTIONS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-hangar-filter-btn';
    btn.dataset.filter = f.id;
    btn.textContent = f.label;
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', () => handlers.onSelectFilter(f.id));
    filterBar.appendChild(btn);
    filterButtons.set(f.id, btn);
  }

  const searchInput = doc.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'aw-hangar-search';
  searchInput.placeholder = 'Filter orbital gates, shade squares, rim spires…';
  searchInput.setAttribute('aria-label', 'Filter scenic orbital bookmarks');
  searchInput.addEventListener('input', () => {
    handlers.onSearchInput(searchInput.value);
  });
  filterBar.appendChild(searchInput);

  const bookmarkList = doc.createElement('ul');
  bookmarkList.className = 'aw-hangar-bm-list';
  bookmarkList.addEventListener('click', handlers.onBookmarkListClick);

  const emptyMessage = doc.createElement('p');
  emptyMessage.className = 'aw-hangar-empty';
  emptyMessage.textContent = 'No matching orbital bookmarks.';
  emptyMessage.hidden = true;

  bmSec.appendChild(bmTitle);
  bmSec.appendChild(filterBar);
  bmSec.appendChild(bookmarkList);
  bmSec.appendChild(emptyMessage);
  inner.appendChild(bmSec);

  const statusLine = doc.createElement('p');
  statusLine.className = 'aw-hangar-status';
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  inner.appendChild(statusLine);

  dialog.appendChild(inner);
  dialog.addEventListener('close', handlers.onNativeClose);
  dialog.addEventListener('click', handlers.onDialogBackdropClick);
  doc.body.appendChild(dialog);

  return {
    releaseStyle,
    dom: {
      host,
      collapseBtn,
      openBtn,
      cardBody,
      cardCraftValue: mCraft.value,
      cardMachValue: mMach.value,
      cardMachBadge,
      cardOverdriveBadge,
      dialog,
      closeBtn,
      craftButtons,
      dlgSpeedValue: mSpeed.value,
      dlgMachValue: mDlgMach.value,
      dlgOverdriveValue: mOverdrive.value,
      dlgAltValue: mAlt.value,
      dlgGLoadValue: mGLoad.value,
      dlgHeatValue: mHeat.value,
      capBar,
      capFill,
      capText,
      filterButtons,
      searchInput,
      bookmarkList,
      emptyMessage,
      statusLine,
    },
  };
}

export function renderHangarBookmarks(
  doc: Document | undefined,
  dom: HangarDom | null,
  bookmarks: readonly HangarBookmark[],
  filter: HangarBookmarkFilter,
  searchQuery: string,
  showBerths = false,
): void {
  if (!dom || !doc) return;
  const filtered = filterHangarBookmarks(bookmarks, filter, searchQuery);
  dom.bookmarkList.replaceChildren();
  dom.emptyMessage.hidden = filtered.length > 0;
  for (const bm of filtered) {
    const li = doc.createElement('li');
    li.className = 'aw-hangar-bm-item';
    li.dataset.bookmarkId = bm.id;

    const top = doc.createElement('div');
    top.className = 'aw-hangar-bm-top';

    const info = doc.createElement('div');
    const title = doc.createElement('p');
    title.className = 'aw-hangar-bm-title';
    title.textContent = bm.title;
    const sub = doc.createElement('p');
    sub.className = 'aw-hangar-bm-sub';
    sub.textContent = `${bm.subtitle} · Alt ${formatAltitudeLabel(bm.altitudeM)}`;
    info.appendChild(title);
    info.appendChild(sub);

    const badge = doc.createElement('span');
    badge.className = 'aw-hangar-badge';
    badge.textContent = bookmarkCategoryLabel(bm.category);

    top.appendChild(info);
    top.appendChild(badge);
    li.appendChild(top);

    const actions = doc.createElement('div');
    actions.className = 'aw-hangar-bm-actions';

    const jumpBtn = doc.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'aw-hangar-btn-primary';
    jumpBtn.dataset.action = 'jump';
    jumpBtn.dataset.bookmarkId = bm.id;
    jumpBtn.textContent = `Jump (${craftOptionForTier(bm.recommendedTier).shortLabel})`;

    const copyRBtn = doc.createElement('button');
    copyRBtn.type = 'button';
    copyRBtn.className = 'aw-hangar-btn';
    copyRBtn.dataset.action = 'copy-r';
    copyRBtn.dataset.bookmarkId = bm.id;
    copyRBtn.textContent = 'Copy /r/';

    const copyWBtn = doc.createElement('button');
    copyWBtn.type = 'button';
    copyWBtn.className = 'aw-hangar-btn';
    copyWBtn.dataset.action = 'copy-w';
    copyWBtn.dataset.bookmarkId = bm.id;
    copyWBtn.textContent = 'Copy /w/';

    actions.appendChild(jumpBtn);
    actions.appendChild(copyRBtn);
    actions.appendChild(copyWBtn);
    li.appendChild(actions);

    if (showBerths && bm.id === 'orbital-gate-zenith') {
      const hint = doc.createElement('p');
      hint.className = 'aw-hangar-bm-sub';
      hint.textContent = `Inspect in free flight · Bays 24 m apart. ${STARSHIP_HANGAR_HOTKEY_LABEL} to return here. Only the personal ship can depart.`;
      const bays = doc.createElement('div');
      bays.className = 'aw-hangar-bm-actions';
      for (const berth of BERTHS) {
        const inspect = doc.createElement('button');
        inspect.type = 'button';
        inspect.className = 'aw-hangar-btn';
        inspect.dataset.action = 'inspect';
        inspect.dataset.bookmarkId = bm.id;
        inspect.dataset.berth = berth.modelId;
        inspect.textContent = `${berth.name} · ${berth.length} m`;
        bays.appendChild(inspect);
      }
      const depart = doc.createElement('button');
      depart.type = 'button';
      depart.className = 'aw-hangar-btn-primary';
      depart.dataset.action = 'depart';
      depart.dataset.bookmarkId = 'orbital-gate-antipode';
      depart.textContent = 'Depart by personal ship → Antipode Starport Approach';
      bays.appendChild(depart);
      li.append(hint, bays);
    }
    dom.bookmarkList.appendChild(li);
  }
}

export function renderHangarState(dom: HangarDom | null, state: HangarRuntimeState): void {
  if (!dom) return;
  const { collapsed, open, selectedTier, filter, telemetry } = state;
  dom.cardBody.hidden = collapsed;
  dom.collapseBtn.setAttribute('aria-expanded', String(!collapsed));
  dom.collapseBtn.textContent = collapsed ? 'Expand' : 'Collapse';
  dom.openBtn.setAttribute('aria-expanded', String(open));

  const opt = craftOptionForTier(selectedTier);
  dom.cardCraftValue.textContent = opt.label;
  dom.cardMachValue.textContent = formatMachLabel(telemetry.machNumber, telemetry.machRegime);
  dom.cardMachBadge.textContent = telemetry.machConeActive
    ? 'Mach Cone Active'
    : telemetry.machRegime === 'vacuum'
      ? 'Vacuum Flight'
      : 'Subsonic Hull';
  dom.cardMachBadge.className = telemetry.machConeActive
    ? 'aw-hangar-badge aw-hangar-badge--active'
    : 'aw-hangar-badge';

  dom.cardOverdriveBadge.textContent = formatOverdriveLabel(telemetry);
  dom.cardOverdriveBadge.className = telemetry.overheated
    ? 'aw-hangar-badge aw-hangar-badge--warn'
    : telemetry.overdriveTier > 0 || telemetry.boostActive
      ? 'aw-hangar-badge aw-hangar-badge--active'
      : 'aw-hangar-badge';

  for (const [tier, btn] of dom.craftButtons) {
    btn.setAttribute('aria-pressed', String(tier === selectedTier));
  }
  for (const [fId, btn] of dom.filterButtons) {
    btn.setAttribute('aria-pressed', String(fId === filter));
  }

  dom.dlgSpeedValue.textContent = formatSpeedLabel(telemetry.speedMps);
  dom.dlgMachValue.textContent = formatMachLabel(telemetry.machNumber, telemetry.machRegime);
  dom.dlgOverdriveValue.textContent = formatOverdriveLabel(telemetry);
  dom.dlgAltValue.textContent = formatAltitudeLabel(telemetry.altAglM);
  dom.dlgGLoadValue.textContent = `${telemetry.effectiveG.toFixed(2)} g`;
  dom.dlgHeatValue.textContent = `${Math.round(telemetry.heat * 100)}%`;

  const capPct = Math.round(telemetry.energy * 100);
  dom.capBar.setAttribute('aria-valuenow', String(capPct));
  dom.capFill.style.width = `${capPct}%`;
  dom.capText.textContent = `${capPct}%`;
}
