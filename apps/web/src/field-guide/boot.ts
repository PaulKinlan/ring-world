// Live Naturalist & Astrophysics Field Guide (`?flags=field-guide`).
// Zero `innerHTML`, WCAG 2.2 AA (>= 4.5:1), `#5106`-clean CSS, top-left zero-overlap pill
// (`top: 12px; left: 388px;`), centered `<dialog>`, collision-free `Alt+Shift+3` (`Digit3`),
// capture-phase `Escape`, cross-tab `localStorage` sync, and full idempotent `stop()`.
import { floorMod, type RingPos } from '@arcward/core';
import type { App } from '../app.ts';
import {
  isCleanViewActive,
  isEditableKeyTarget,
  type KeyboardGuardDocumentLike,
  shouldHandlePanelEscape,
} from '../keyboard-guards.ts';
import { tAt } from '../world.ts';
import {
  evaluateFieldGuideContext,
  FIELD_GUIDE_BIOME_PROFILES,
  FIELD_GUIDE_ENTRIES,
  FIELD_GUIDE_EVENT,
  FIELD_GUIDE_MILESTONES,
  FIELD_GUIDE_STORAGE_KEY,
  FIELD_GUIDE_WEATHER_EVENT,
  type FieldGuideBiomeProfile,
  type FieldGuideContext,
  type FieldGuideMilestoneId,
  type FieldGuideTabId,
  loadDiscoveredMilestones,
  normalizeDiscoveredMilestones,
  type StorageLike,
  saveDiscoveredMilestones,
  shouldToggleFieldGuide,
} from './entries.ts';

const STYLE_ID = 'aw-field-guide-style';
const DIALOG_ID = 'aw-field-guide-dialog';
const TITLE_ID = 'aw-field-guide-title';
const SUB_ID = 'aw-field-guide-sub';
const DEFAULT_SAMPLE_MS = 500;
const styleRefCounts = new WeakMap<Document, number>();

export const FIELD_GUIDE_CSS = `
.aw-fg-host {
  position: fixed;
  top: 12px;
  left: 388px;
  z-index: 36;
  max-width: calc(100vw - 24px);
  pointer-events: none;
  font: 500 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6ff;
}
.aw-fg-pill {
  pointer-events: auto;
  appearance: none;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 999px;
  background: rgba(10, 16, 26, 0.88);
  color: #f0f6ff;
  font: inherit;
  padding: 6px 12px;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(8px);
}
.aw-fg-pill:hover,
.aw-fg-pill:focus-visible {
  background: rgba(18, 28, 44, 0.94);
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-fg-dialog {
  width: min(560px, calc(100vw - 28px));
  max-height: min(82vh, 680px);
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 14px;
  background: rgba(10, 16, 26, 0.95);
  color: #f0f6ff;
  padding: 16px;
  box-shadow: 0 18px 46px rgba(0, 0, 0, 0.56);
  font: 500 13px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  overflow-y: auto;
}
.aw-fg-dialog::backdrop {
  background: rgba(4, 8, 16, 0.62);
  backdrop-filter: blur(4px);
}
.aw-fg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}
.aw-fg-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #f4f9ff;
}
.aw-fg-sub {
  margin: 2px 0 0;
  font-size: 11px;
  color: #b8d4f0;
}
.aw-fg-btn {
  appearance: none;
  border: 1px solid rgba(190, 224, 255, 0.38);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.09);
  color: #f0f6ff;
  font: inherit;
  font-size: 12px;
  padding: 4px 10px;
  cursor: pointer;
}
.aw-fg-btn:hover,
.aw-fg-btn:focus-visible {
  background: rgba(255, 255, 255, 0.2);
  outline: 2px solid #93d5ff;
  outline-offset: 1px;
}
.aw-fg-sec-title {
  margin: 12px 0 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #93d5ff;
}
.aw-fg-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-fg-card {
  border: 1px solid rgba(176, 222, 255, 0.24);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aw-fg-card[data-live="true"] {
  border-color: rgba(110, 231, 183, 0.65);
  background: rgba(16, 62, 52, 0.34);
}
.aw-fg-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-fg-card-name {
  font-weight: 600;
  color: #f4f9ff;
}
.aw-fg-chip {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid rgba(176, 222, 255, 0.35);
  color: #c8def5;
}
.aw-fg-formula {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: #93d5ff;
}
.aw-fg-note {
  font-size: 11px;
  color: #86efac;
}
.aw-fg-body {
  margin: 0;
  font-size: 12px;
  color: #d9ebff;
}
.aw-fg-check-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 12px;
}
.aw-fg-milestones {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 6px;
  margin-top: 6px;
}
.aw-fg-ms {
  border: 1px solid rgba(176, 222, 255, 0.22);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-fg-ms[data-done="true"] {
  border-color: rgba(110, 231, 183, 0.55);
  background: rgba(16, 62, 52, 0.28);
}
.aw-fg-ms-title {
  font-size: 12px;
  font-weight: 600;
  color: #f4f9ff;
}
.aw-fg-ms-hint {
  font-size: 11px;
  color: #b8d4f0;
}
.aw-fg-banner {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-bottom: 10px;
}
.aw-fg-badge {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid rgba(176, 222, 255, 0.4);
  background: #132238;
  color: #e2f1ff;
}
.aw-fg-badge--land {
  background: #133126;
  border-color: rgba(74, 222, 128, 0.55);
  color: #dcfce7;
}
.aw-fg-badge--window {
  background: #0f2942;
  border-color: rgba(56, 189, 248, 0.6);
  color: #e0f2fe;
}
.aw-fg-tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 10px;
  border-bottom: 1px solid rgba(176, 222, 255, 0.24);
  padding-bottom: 8px;
}
.aw-fg-tab {
  appearance: none;
  border: 1px solid rgba(176, 222, 255, 0.36);
  border-radius: 999px;
  background: #132033;
  color: #e2f1ff;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  padding: 4px 12px;
  cursor: pointer;
}
.aw-fg-tab:focus-visible {
  outline: 2px solid #93d5ff;
  outline-offset: 2px;
}
.aw-fg-tab[aria-selected="true"] {
  background: #0369a1;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-fg-tabpanel[hidden] {
  display: none;
}
.aw-fg-kv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
  margin-bottom: 10px;
}
.aw-fg-kv {
  border: 1px solid rgba(176, 222, 255, 0.24);
  border-radius: 8px;
  background: rgba(15, 25, 42, 0.85);
  padding: 7px 9px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-fg-kv-k {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #b8d4f0;
}
.aw-fg-kv-v {
  font-size: 13px;
  font-weight: 700;
  color: #f4f9ff;
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: reduce) {
  .aw-fg-dialog,
  .aw-fg-pill,
  .aw-fg-tab {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-fg-dialog {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid CanvasText;
  }
  .aw-fg-pill,
  .aw-fg-btn,
  .aw-fg-tab {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-fg-pill:focus-visible,
  .aw-fg-btn:focus-visible,
  .aw-fg-tab:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-fg-badge,
  .aw-fg-badge--land,
  .aw-fg-badge--window,
  .aw-fg-card,
  .aw-fg-card[data-live="true"],
  .aw-fg-ms,
  .aw-fg-ms[data-done="true"],
  .aw-fg-kv,
  .aw-fg-chip {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-fg-title,
  .aw-fg-sub,
  .aw-fg-sec-title,
  .aw-fg-card-name,
  .aw-fg-formula,
  .aw-fg-note,
  .aw-fg-body,
  .aw-fg-ms-title,
  .aw-fg-ms-hint,
  .aw-fg-kv-k,
  .aw-fg-kv-v {
    color: CanvasText;
  }
  .aw-fg-tab[aria-selected="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
html.aw-clean .aw-fg-host,
body:has(.aw-ui.aw-clean) .aw-fg-host,
.aw-clean .aw-fg-host {
  display: none;
}
`;

export interface AttachFieldGuideOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: StorageLike | null;
  readonly sampleMs?: number;
  readonly readGroundH?: (pos: Readonly<RingPos>) => number | undefined;
  readonly readDaylight?: () => number | undefined;
  readonly mountHud?: boolean;
}

export interface FieldGuideController {
  readonly open: boolean;
  setOpen(next: boolean): void;
  toggleOpen(): boolean;
  getTab(): FieldGuideTabId;
  setTab(tab: FieldGuideTabId): void;
  sampleNow(): FieldGuideContext;
  getContext(): FieldGuideContext;
  getDiscovered(): readonly FieldGuideMilestoneId[];
  resetDiscoveries(): void;
  stop(): void;
}

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

function acquireStyle(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && doc.head && typeof doc.createElement === 'function') {
    try {
      if (!doc.getElementById(STYLE_ID)) {
        const style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = FIELD_GUIDE_CSS;
        doc.head.appendChild(style);
      }
    } catch {
      // Tolerate stub documents.
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefCounts.get(doc) ?? 0;
    if (cur <= 1) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById(STYLE_ID)?.remove();
      } catch {
        // Ignore cleanup errors.
      }
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

function dispatchDocEvent(doc: Document | null | undefined, name: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
    } else {
      doc.dispatchEvent({ type: name, detail } as unknown as Event);
    }
  } catch {
    // Isolate listener errors.
  }
}

function resolveWeatherSeverity(detail: unknown): string | null {
  if (!detail || typeof detail !== 'object') return null;
  const rec = detail as {
    severity?: unknown;
    stormCellDistM?: unknown;
    precipRate?: unknown;
    windSpeedMps?: unknown;
  };
  if (typeof rec.severity === 'string' && rec.severity.length > 0) {
    return rec.severity;
  }
  const hasDist = typeof rec.stormCellDistM === 'number' && Number.isFinite(rec.stormCellDistM);
  const hasPrecip = typeof rec.precipRate === 'number' && Number.isFinite(rec.precipRate);
  const hasWind = typeof rec.windSpeedMps === 'number' && Number.isFinite(rec.windSpeedMps);
  if (!hasDist && !hasPrecip && !hasWind) return null;
  if (hasDist && (rec.stormCellDistM as number) < 8_000) return 'warning';
  if (
    (hasPrecip && (rec.precipRate as number) >= 0.35) ||
    (hasWind && (rec.windSpeedMps as number) >= 14)
  ) {
    return 'watch';
  }
  return 'calm';
}

function defaultStorage(win: Window | null): StorageLike | null {
  try {
    return win?.localStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  } catch {
    return null;
  }
}

function clearNode(el: HTMLElement): void {
  if (!el || typeof el.removeChild !== 'function') return;
  while (el.firstChild) el.removeChild(el.firstChild);
}

function queryOtherModal(
  doc: Document,
  ownDialog: HTMLDialogElement | null,
  selector: string,
): unknown {
  try {
    if (typeof doc.querySelectorAll === 'function') {
      const nodes = doc.querySelectorAll(selector);
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (node && node !== ownDialog) return node;
      }
      return null;
    }
  } catch {
    // Tolerate throwing querySelectorAll stubs.
  }
  try {
    if (typeof doc.querySelector === 'function') {
      const found = doc.querySelector(selector);
      return found && found !== ownDialog ? found : null;
    }
  } catch {
    // Tolerate throwing querySelector stubs.
  }
  return null;
}

function makeModalGuardDoc(
  doc: Document | null,
  getOwnDialog: () => HTMLDialogElement | null,
): KeyboardGuardDocumentLike | null {
  if (!doc) return null;
  return {
    get activeElement(): Element | null {
      try {
        return doc.activeElement ?? null;
      } catch {
        return null;
      }
    },
    get documentElement() {
      try {
        return doc.documentElement ?? null;
      } catch {
        return null;
      }
    },
    querySelector(selector: string): unknown {
      if (selector === 'dialog[open]' || selector === '[aria-modal="true"]:not([hidden])') {
        return queryOtherModal(doc, getOwnDialog(), selector);
      }
      try {
        return typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * Attaches the `?flags=field-guide` naturalist & astrophysics field guide controller.
 */
export function attachFieldGuide(
  app: App,
  opts: AttachFieldGuideOptions = {},
): FieldGuideController {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const storage = opts.storage !== undefined ? opts.storage : defaultStorage(win);
  const sampleMs =
    typeof opts.sampleMs === 'number' && Number.isFinite(opts.sampleMs) && opts.sampleMs >= 0
      ? opts.sampleMs
      : DEFAULT_SAMPLE_MS;
  const shouldMount = opts.mountHud !== false && doc != null;

  let stopped = false;
  let open = false;
  let activeTab: FieldGuideTabId = 'here';
  let stormSeverity = 'calm';
  let timer: ReturnType<typeof setInterval> | undefined;
  let releaseStyle: (() => void) | null = null;
  let discovered: FieldGuideMilestoneId[] = loadDiscoveredMilestones(storage);

  let hostEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let dialogEl: HTMLDialogElement | null = null;
  let subEl: HTMLParagraphElement | null = null;
  let bannerClassEl: HTMLSpanElement | null = null;
  let bannerGenEl: HTMLSpanElement | null = null;
  let bannerStripEl: HTMLSpanElement | null = null;
  let tabButtons: Map<FieldGuideTabId, HTMLButtonElement> = new Map();
  let tabPanels: Map<FieldGuideTabId, HTMLDivElement> = new Map();
  let liveListEl: HTMLDivElement | null = null;
  let allListEl: HTMLDivElement | null = null;
  let checklistTitleEl: HTMLHeadingElement | null = null;
  let milestonesEl: HTMLDivElement | null = null;
  let biomesActiveEl: HTMLDivElement | null = null;
  let biomesAllEl: HTMLDivElement | null = null;
  let habitatMetricsEl: HTMLDivElement | null = null;
  let habitatRefsEl: HTMLDivElement | null = null;

  const readCurrentContext = (): FieldGuideContext => {
    const live = app.readLiveView?.();
    const pos: RingPos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    let groundH: number | undefined;
    if (typeof opts.readGroundH === 'function') {
      try {
        groundH = opts.readGroundH(pos);
      } catch {
        groundH = undefined;
      }
    }
    let daylight: number | undefined;
    if (typeof opts.readDaylight === 'function') {
      try {
        daylight = opts.readDaylight();
      } catch {
        daylight = undefined;
      }
    } else if (app.spec) {
      try {
        const timeS = app.readCurrentView?.()?.timeS;
        if (typeof timeS === 'number' && Number.isFinite(timeS)) {
          const dayFrac = floorMod(tAt(app.spec, pos, timeS), 1);
          daylight = 0.5 - 0.5 * Math.cos(2 * Math.PI * dayFrac);
        }
      } catch {
        daylight = undefined;
      }
    }
    return evaluateFieldGuideContext({
      spec: app.spec,
      pos,
      groundH,
      daylight,
      stormSeverity,
    });
  };

  let latest: FieldGuideContext = readCurrentContext();

  const mergeDiscoveries = (incoming: readonly FieldGuideMilestoneId[]): boolean => {
    const prevCount = discovered.length;
    const merged = normalizeDiscoveredMilestones([...discovered, ...incoming]);
    if (merged.length !== prevCount) {
      discovered = merged;
      saveDiscoveredMilestones(storage, discovered);
      return true;
    }
    return false;
  };

  const renderCard = (
    container: HTMLDivElement,
    entryId: (typeof FIELD_GUIDE_ENTRIES)[number]['id'],
    isLive: boolean,
  ): void => {
    if (!doc) return;
    const entry = FIELD_GUIDE_ENTRIES.find((e) => e.id === entryId);
    if (!entry) return;
    const card = doc.createElement('article');
    card.className = 'aw-fg-card';
    card.dataset.live = String(isLive);

    const top = doc.createElement('div');
    top.className = 'aw-fg-card-top';
    const name = doc.createElement('span');
    name.className = 'aw-fg-card-name';
    name.textContent = entry.title;
    const chip = doc.createElement('span');
    chip.className = 'aw-fg-chip';
    chip.textContent = isLive ? `Live · ${entry.category}` : entry.category;
    top.appendChild(name);
    top.appendChild(chip);

    const formula = doc.createElement('div');
    formula.className = 'aw-fg-formula';
    formula.textContent = entry.formula;

    const body = doc.createElement('p');
    body.className = 'aw-fg-body';
    body.textContent = entry.summary;

    card.appendChild(top);
    card.appendChild(formula);
    const liveNote = latest.liveNotes[entry.id];
    if (liveNote) {
      const noteEl = doc.createElement('div');
      noteEl.className = 'aw-fg-note';
      noteEl.textContent = liveNote;
      card.appendChild(noteEl);
    }
    card.appendChild(body);
    container.appendChild(card);
  };

  const renderBiomeCard = (
    container: HTMLDivElement,
    profile: FieldGuideBiomeProfile,
    isActive: boolean,
  ): void => {
    if (!doc) return;
    const card = doc.createElement('article');
    card.className = 'aw-fg-card';
    card.dataset.live = String(isActive);
    if (isActive) card.setAttribute('data-fg-active-biome', 'true');
    card.setAttribute('data-biome-id', profile.id);

    const top = doc.createElement('div');
    top.className = 'aw-fg-card-top';
    const name = doc.createElement('span');
    name.className = 'aw-fg-card-name';
    name.textContent = profile.name;
    const chip = doc.createElement('span');
    chip.className = 'aw-fg-chip';
    chip.textContent = isActive ? `Active · ${profile.id}` : profile.id;
    top.appendChild(name);
    top.appendChild(chip);

    const geo = doc.createElement('p');
    geo.className = 'aw-fg-body';
    geo.textContent = `Geology: ${profile.geology}`;

    const flora = doc.createElement('p');
    flora.className = 'aw-fg-body';
    flora.textContent = `Flora & Phenomena: ${profile.floraAndPhenomena}`;

    const zones = doc.createElement('div');
    zones.className = 'aw-fg-formula';
    zones.textContent = profile.elevationZones;

    card.appendChild(top);
    card.appendChild(geo);
    card.appendChild(flora);
    card.appendChild(zones);
    container.appendChild(card);
  };

  const formatMetricKm = (m: number): string => {
    if (!Number.isFinite(m) || m <= 0) return '—';
    if (m >= 1_000_000_000) return `${(m / 1_000_000_000).toFixed(2)} Gm`;
    if (m >= 10_000) return `${(m / 1_000).toFixed(1)} km`;
    if (m >= 1_000) return `${(m / 1_000).toFixed(2)} km`;
    return `${Math.round(m)} m`;
  };

  const syncTabs = (): void => {
    for (const [id, btn] of tabButtons) {
      const selected = activeTab === id;
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
    }
    for (const [id, panel] of tabPanels) {
      panel.hidden = activeTab !== id;
    }
  };

  const setTab = (next: FieldGuideTabId): void => {
    if (stopped) return;
    activeTab = next === 'biomes' || next === 'habitat' ? next : 'here';
    syncTabs();
  };

  const render = (): void => {
    if (stopped || !pillBtn) return;
    pillBtn.setAttribute('aria-expanded', String(open));
    pillBtn.textContent = `Field Guide · ${discovered.length}/${FIELD_GUIDE_MILESTONES.length} (Alt+Shift+3)`;

    if (
      !open ||
      !subEl ||
      !liveListEl ||
      !allListEl ||
      !checklistTitleEl ||
      !milestonesEl ||
      !doc
    ) {
      return;
    }
    syncTabs();

    subEl.textContent = latest.isCylinder
      ? `${latest.ringName} · ${latest.habitatClass} (${latest.effectiveGravityG.toFixed(2)} g · ${latest.stripLabel})`
      : `${latest.ringName} · Open ${latest.habitatClass} (AGL ${Math.round(latest.aglM)} m)`;

    if (bannerClassEl) {
      bannerClassEl.textContent = latest.habitatClass;
    }
    if (bannerGenEl) {
      bannerGenEl.textContent = `${latest.biomeProfile.name} (${latest.generatorId})`;
    }
    if (bannerStripEl) {
      bannerStripEl.textContent = latest.stripInfo.label;
      bannerStripEl.className =
        latest.stripInfo.kind === 'land'
          ? 'aw-fg-badge aw-fg-badge--land'
          : latest.stripInfo.kind === 'window'
            ? 'aw-fg-badge aw-fg-badge--window'
            : 'aw-fg-badge';
    }

    clearNode(liveListEl);
    const activeSet = new Set(latest.activeEntryIds);
    for (const id of latest.activeEntryIds) {
      renderCard(liveListEl, id, true);
    }

    checklistTitleEl.textContent = `Auto-Discovery Checklist (${discovered.length}/${FIELD_GUIDE_MILESTONES.length})`;
    clearNode(milestonesEl);
    const doneSet = new Set(discovered);
    for (const ms of FIELD_GUIDE_MILESTONES) {
      const done = doneSet.has(ms.id);
      const item = doc.createElement('div');
      item.className = 'aw-fg-ms';
      item.dataset.done = String(done);
      const t = doc.createElement('span');
      t.className = 'aw-fg-ms-title';
      t.textContent = `${done ? '✓' : '○'} ${ms.label}`;
      const h = doc.createElement('span');
      h.className = 'aw-fg-ms-hint';
      h.textContent = ms.hint;
      item.appendChild(t);
      item.appendChild(h);
      milestonesEl.appendChild(item);
    }

    clearNode(allListEl);
    for (const entry of FIELD_GUIDE_ENTRIES) {
      if (!activeSet.has(entry.id)) {
        renderCard(allListEl, entry.id, false);
      }
    }

    if (biomesActiveEl && biomesAllEl) {
      clearNode(biomesActiveEl);
      renderBiomeCard(biomesActiveEl, latest.biomeProfile, true);
      clearNode(biomesAllEl);
      for (const profile of FIELD_GUIDE_BIOME_PROFILES) {
        if (profile.id !== latest.biomeProfile.id) {
          renderBiomeCard(biomesAllEl, profile, false);
        }
      }
    }

    if (habitatMetricsEl && habitatRefsEl) {
      clearNode(habitatMetricsEl);
      const kvItems: readonly [string, string][] = [
        ['Habitat Class', latest.habitatClass],
        ['Strip Sensor', latest.stripInfo.label],
        ['Local Gravity g(h)', `${latest.effectiveGravityG.toFixed(2)} g`],
        ['Radius R', formatMetricKm(latest.radiusM)],
        ['Circumference C', formatMetricKm(latest.circumferenceM)],
        ['Width / Length', formatMetricKm(latest.widthM)],
      ];
      for (const [k, v] of kvItems) {
        const box = doc.createElement('div');
        box.className = 'aw-fg-kv';
        const kEl = doc.createElement('span');
        kEl.className = 'aw-fg-kv-k';
        kEl.textContent = k;
        const vEl = doc.createElement('span');
        vEl.className = 'aw-fg-kv-v';
        vEl.textContent = v;
        box.appendChild(kEl);
        box.appendChild(vEl);
        habitatMetricsEl.appendChild(box);
      }
      clearNode(habitatRefsEl);
      for (const entry of FIELD_GUIDE_ENTRIES) {
        if (entry.category === 'Astrophysics' || entry.category === 'Habitat') {
          renderCard(habitatRefsEl, entry.id, activeSet.has(entry.id));
        }
      }
    }
  };

  const sampleNow = (): FieldGuideContext => {
    if (stopped) return latest;
    latest = readCurrentContext();
    mergeDiscoveries(latest.triggeredMilestones);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
    return latest;
  };

  const restorePillFocus = (): void => {
    if (isCleanViewActive(doc)) return;
    try {
      pillBtn?.focus?.();
    } catch {
      // Ignore focus failures on stub/detached nodes.
    }
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const target = Boolean(next);
    if (target === open) return;
    open = target;
    if (dialogEl) {
      if (open) {
        safeCall(() => dialogEl?.setAttribute?.('aria-modal', 'true'));
        try {
          if (typeof dialogEl.showModal === 'function') {
            if (!dialogEl.open) dialogEl.showModal();
          } else {
            dialogEl.setAttribute?.('open', '');
          }
        } catch {
          safeCall(() => dialogEl?.setAttribute?.('open', ''));
        }
      } else {
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) {
            dialogEl.close();
          } else {
            dialogEl.removeAttribute?.('open');
          }
        } catch {
          safeCall(() => dialogEl?.removeAttribute?.('open'));
        }
        safeCall(() => dialogEl?.removeAttribute?.('aria-modal'));
        restorePillFocus();
      }
    }
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };

  const toggleOpen = (): boolean => {
    setOpen(!open);
    return open;
  };

  const resetDiscoveries = (): void => {
    if (stopped) return;
    discovered = [];
    saveDiscoveredMilestones(storage, discovered);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };

  const onDialogClick = (ev: Event): void => {
    if (!ev || ev.target !== dialogEl || !dialogEl) return;
    const mouseEv = ev as MouseEvent;
    if (
      typeof dialogEl.getBoundingClientRect === 'function' &&
      typeof mouseEv.clientX === 'number' &&
      typeof mouseEv.clientY === 'number' &&
      mouseEv.detail !== 0
    ) {
      try {
        const rect = dialogEl.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) {
          const inside =
            mouseEv.clientX >= rect.left &&
            mouseEv.clientX <= rect.right &&
            mouseEv.clientY >= rect.top &&
            mouseEv.clientY <= rect.bottom;
          if (inside) return;
        }
      } catch {
        // Tolerate stubs.
      }
    }
    setOpen(false);
  };

  const onDialogCancel = (ev: Event): void => {
    ev?.preventDefault?.();
    setOpen(false);
  };

  const onDialogClose = (): void => {
    if (stopped) return;
    if (dialogEl?.open) return;
    safeCall(() => dialogEl?.removeAttribute?.('aria-modal'));
    if (!open) return;
    open = false;
    restorePillFocus();
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };

  if (shouldMount && doc && typeof doc.createElement === 'function') {
    releaseStyle = acquireStyle(doc);
    hostEl = doc.createElement('div');
    hostEl.className = 'aw-fg-host';
    hostEl.setAttribute?.('data-panel', 'field-guide');

    pillBtn = doc.createElement('button');
    pillBtn.type = 'button';
    pillBtn.className = 'aw-fg-pill';
    pillBtn.setAttribute('aria-expanded', 'false');
    pillBtn.setAttribute('aria-haspopup', 'dialog');
    pillBtn.setAttribute('aria-controls', DIALOG_ID);
    pillBtn.addEventListener('click', () => toggleOpen());
    hostEl.appendChild(pillBtn);

    dialogEl = doc.createElement('dialog');
    dialogEl.id = DIALOG_ID;
    dialogEl.className = 'aw-fg-dialog';
    dialogEl.setAttribute('aria-labelledby', TITLE_ID);
    dialogEl.setAttribute('aria-describedby', SUB_ID);
    dialogEl.addEventListener('click', onDialogClick);
    dialogEl.addEventListener('cancel', onDialogCancel);
    dialogEl.addEventListener('close', onDialogClose);

    const head = doc.createElement('div');
    head.className = 'aw-fg-head';
    const titleWrap = doc.createElement('div');
    const title = doc.createElement('h2');
    title.id = TITLE_ID;
    title.className = 'aw-fg-title';
    title.textContent = 'Naturalist & Astrophysics Field Guide';
    subEl = doc.createElement('p');
    subEl.id = SUB_ID;
    subEl.className = 'aw-fg-sub';
    titleWrap.appendChild(title);
    titleWrap.appendChild(subEl);

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-fg-btn';
    closeBtn.setAttribute('aria-label', 'Close Field Guide');
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => setOpen(false));
    head.appendChild(titleWrap);
    head.appendChild(closeBtn);

    const banner = doc.createElement('div');
    banner.className = 'aw-fg-banner';
    banner.setAttribute('data-fg-banner', '1');
    bannerClassEl = doc.createElement('span');
    bannerClassEl.className = 'aw-fg-badge';
    bannerClassEl.setAttribute('data-fg-habitat-class', '1');
    bannerGenEl = doc.createElement('span');
    bannerGenEl.className = 'aw-fg-badge';
    bannerGenEl.setAttribute('data-fg-generator', '1');
    bannerStripEl = doc.createElement('span');
    bannerStripEl.className = 'aw-fg-badge';
    bannerStripEl.setAttribute('data-fg-strip-badge', '1');
    banner.appendChild(bannerClassEl);
    banner.appendChild(bannerGenEl);
    banner.appendChild(bannerStripEl);

    const tabOrder: readonly { readonly id: FieldGuideTabId; readonly label: string }[] = [
      { id: 'here', label: 'Here' },
      { id: 'biomes', label: 'Biomes' },
      { id: 'habitat', label: 'Habitat' },
    ];
    const tabList = doc.createElement('div');
    tabList.className = 'aw-fg-tabs';
    tabList.setAttribute('role', 'tablist');
    tabList.setAttribute('aria-label', 'Field Guide sections');
    tabButtons = new Map();
    tabPanels = new Map();
    for (let i = 0; i < tabOrder.length; i++) {
      const def = tabOrder[i] as { readonly id: FieldGuideTabId; readonly label: string };
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-fg-tab';
      btn.id = `aw-fg-tab-${def.id}`;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('data-tab', def.id);
      btn.setAttribute('aria-controls', `aw-fg-panel-${def.id}`);
      btn.setAttribute('aria-selected', String(activeTab === def.id));
      btn.tabIndex = activeTab === def.id ? 0 : -1;
      btn.textContent = def.label;
      btn.addEventListener('click', () => setTab(def.id));
      btn.addEventListener('keydown', (ev) => {
        const ke = ev as KeyboardEvent;
        if (
          ke.defaultPrevented ||
          ke.repeat ||
          ke.isComposing ||
          ke.keyCode === 229 ||
          ke.altKey ||
          ke.ctrlKey ||
          ke.metaKey ||
          ke.shiftKey ||
          isEditableKeyTarget(ke, doc)
        ) {
          return;
        }
        if (ke.code !== 'ArrowRight' && ke.code !== 'ArrowLeft') return;
        ke.preventDefault();
        const delta = ke.code === 'ArrowRight' ? 1 : -1;
        const nextIdx = (i + delta + tabOrder.length) % tabOrder.length;
        const nextDef = tabOrder[nextIdx];
        if (!nextDef) return;
        setTab(nextDef.id);
        tabButtons.get(nextDef.id)?.focus?.();
      });
      tabButtons.set(def.id, btn);
      tabList.appendChild(btn);
    }

    const herePanel = doc.createElement('div');
    herePanel.className = 'aw-fg-tabpanel';
    herePanel.id = 'aw-fg-panel-here';
    herePanel.setAttribute('role', 'tabpanel');
    herePanel.setAttribute('aria-labelledby', 'aw-fg-tab-here');
    herePanel.setAttribute('data-tabpanel', 'here');

    const liveSecTitle = doc.createElement('h3');
    liveSecTitle.className = 'aw-fg-sec-title';
    liveSecTitle.textContent = 'Live Around You';
    liveListEl = doc.createElement('div');
    liveListEl.className = 'aw-fg-list';

    const checkHead = doc.createElement('div');
    checkHead.className = 'aw-fg-check-head';
    checklistTitleEl = doc.createElement('h3');
    checklistTitleEl.className = 'aw-fg-sec-title';
    const resetBtn = doc.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'aw-fg-btn';
    resetBtn.textContent = 'Reset';
    resetBtn.addEventListener('click', () => resetDiscoveries());
    checkHead.appendChild(checklistTitleEl);
    checkHead.appendChild(resetBtn);
    milestonesEl = doc.createElement('div');
    milestonesEl.className = 'aw-fg-milestones';

    const refTitle = doc.createElement('h3');
    refTitle.className = 'aw-fg-sec-title';
    refTitle.textContent = 'Field Reference';
    allListEl = doc.createElement('div');
    allListEl.className = 'aw-fg-list';

    herePanel.appendChild(liveSecTitle);
    herePanel.appendChild(liveListEl);
    herePanel.appendChild(checkHead);
    herePanel.appendChild(milestonesEl);
    herePanel.appendChild(refTitle);
    herePanel.appendChild(allListEl);
    tabPanels.set('here', herePanel);

    const biomesPanel = doc.createElement('div');
    biomesPanel.className = 'aw-fg-tabpanel';
    biomesPanel.id = 'aw-fg-panel-biomes';
    biomesPanel.setAttribute('role', 'tabpanel');
    biomesPanel.setAttribute('aria-labelledby', 'aw-fg-tab-biomes');
    biomesPanel.setAttribute('data-tabpanel', 'biomes');
    biomesPanel.hidden = true;
    const activeBiomeTitle = doc.createElement('h3');
    activeBiomeTitle.className = 'aw-fg-sec-title';
    activeBiomeTitle.textContent = 'Active World-Generator Ecology';
    biomesActiveEl = doc.createElement('div');
    biomesActiveEl.className = 'aw-fg-list';
    const allBiomesTitle = doc.createElement('h3');
    allBiomesTitle.className = 'aw-fg-sec-title';
    allBiomesTitle.textContent = 'All Pluggable World Generators';
    biomesAllEl = doc.createElement('div');
    biomesAllEl.className = 'aw-fg-list';
    biomesPanel.appendChild(activeBiomeTitle);
    biomesPanel.appendChild(biomesActiveEl);
    biomesPanel.appendChild(allBiomesTitle);
    biomesPanel.appendChild(biomesAllEl);
    tabPanels.set('biomes', biomesPanel);

    const habitatPanel = doc.createElement('div');
    habitatPanel.className = 'aw-fg-tabpanel';
    habitatPanel.id = 'aw-fg-panel-habitat';
    habitatPanel.setAttribute('role', 'tabpanel');
    habitatPanel.setAttribute('aria-labelledby', 'aw-fg-tab-habitat');
    habitatPanel.setAttribute('data-tabpanel', 'habitat');
    habitatPanel.hidden = true;
    const habGeomTitle = doc.createElement('h3');
    habGeomTitle.className = 'aw-fg-sec-title';
    habGeomTitle.textContent = 'Active Habitat Geometry & Strip Sensor';
    habitatMetricsEl = doc.createElement('div');
    habitatMetricsEl.className = 'aw-fg-kv-grid';
    const habRefTitle = doc.createElement('h3');
    habRefTitle.className = 'aw-fg-sec-title';
    habRefTitle.textContent = 'Habitat & Astrophysics Notes';
    habitatRefsEl = doc.createElement('div');
    habitatRefsEl.className = 'aw-fg-list';
    habitatPanel.appendChild(habGeomTitle);
    habitatPanel.appendChild(habitatMetricsEl);
    habitatPanel.appendChild(habRefTitle);
    habitatPanel.appendChild(habitatRefsEl);
    tabPanels.set('habitat', habitatPanel);

    dialogEl.appendChild(head);
    dialogEl.appendChild(banner);
    dialogEl.appendChild(tabList);
    dialogEl.appendChild(herePanel);
    dialogEl.appendChild(biomesPanel);
    dialogEl.appendChild(habitatPanel);

    const parent = doc.body ?? doc.documentElement;
    parent?.appendChild(hostEl);
    parent?.appendChild(dialogEl);
  }

  const guardDoc = makeModalGuardDoc(doc, () => dialogEl);
  const onWindowKeyDown = (ev: Event): void => {
    if (stopped) return;
    const keyEv = ev as KeyboardEvent;
    if (open && (keyEv.code === 'Escape' || keyEv.key === 'Escape')) {
      if (shouldHandlePanelEscape(keyEv, guardDoc)) {
        keyEv.preventDefault?.();
        setOpen(false);
      }
      return;
    }
    if (!shouldToggleFieldGuide(keyEv, doc)) return;
    keyEv.preventDefault?.();
    toggleOpen();
  };
  win?.addEventListener?.('keydown', onWindowKeyDown, true);

  const onWeather = (ev: Event): void => {
    if (stopped) return;
    const nextSeverity = resolveWeatherSeverity((ev as CustomEvent<unknown>).detail);
    if (nextSeverity !== null) {
      stormSeverity = nextSeverity;
      sampleNow();
    }
  };
  win?.addEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather);
  doc?.addEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather);

  const onStorage = (ev: Event): void => {
    if (stopped) return;
    const storageEv = ev as StorageEvent;
    if (storageEv.key !== null && storageEv.key !== FIELD_GUIDE_STORAGE_KEY) return;
    discovered = loadDiscoveredMilestones(storage);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };
  win?.addEventListener?.('storage', onStorage);

  const offRing = app.onRingChange?.(() => {
    if (!stopped) sampleNow();
  });

  // Initial discovery & render.
  mergeDiscoveries(latest.triggeredMilestones);
  render();
  dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });

  if (sampleMs > 0) {
    timer = setInterval(() => {
      if (!stopped) sampleNow();
    }, sampleMs);
  }

  return {
    get open(): boolean {
      return open && !stopped;
    },
    setOpen,
    toggleOpen,
    getTab: () => activeTab,
    setTab,
    sampleNow,
    getContext: () => latest,
    getDiscovered: () => [...discovered],
    resetDiscoveries,
    stop(): void {
      if (stopped) return;
      stopped = true;
      open = false;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      safeCall(offRing);
      safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
      safeCall(() => win?.removeEventListener?.('storage', onStorage));
      safeCall(() => win?.removeEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather));
      safeCall(() => doc?.removeEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather));
      safeCall(() => dialogEl?.removeEventListener?.('click', onDialogClick));
      safeCall(() => dialogEl?.removeEventListener?.('cancel', onDialogCancel));
      safeCall(() => dialogEl?.removeEventListener?.('close', onDialogClose));
      safeCall(() => dialogEl?.removeAttribute?.('aria-modal'));
      safeCall(() => {
        if (dialogEl?.open && typeof dialogEl.close === 'function') dialogEl.close();
      });
      safeCall(() => dialogEl?.remove?.());
      safeCall(() => hostEl?.remove?.());
      dialogEl = null;
      hostEl = null;
      pillBtn = null;
      subEl = null;
      bannerClassEl = null;
      bannerGenEl = null;
      bannerStripEl = null;
      tabButtons.clear();
      tabPanels.clear();
      liveListEl = null;
      allListEl = null;
      checklistTitleEl = null;
      milestonesEl = null;
      biomesActiveEl = null;
      biomesAllEl = null;
      habitatMetricsEl = null;
      habitatRefsEl = null;
      safeCall(releaseStyle);
      releaseStyle = null;
    },
  };
}
