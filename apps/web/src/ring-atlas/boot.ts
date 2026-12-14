// Runtime HUD & Bookmark Warp Launcher for `?flags=ring-atlas` (v3, #4173, Refs #2219):
// - Interactive Ring & O'Neill Option B 3+3 Sector-Annotated Strip Map with safe walk/fly teleport
// - Landmark Search & Category Filter (`All | Peaks | Coasts | Structures | Strips`) + 1-click Copy Pin Link
// - Active Generator & Habitat badges + 1-click Recenter on Explorer & Copy Shareable Coord Link
// - Featured Worlds Gallery (Open Ring, O'Neill Option A & B, Deep Cylinder, Living Explore, Shared /w/)
// - Personal Waypoint Bookmarks (`localStorage` `arcward.atlas.v1`, cross-tab sync, Copy URL,
//   Delete, validated JSON Export/Import, bounded to 50 entries)
// - Accessible WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant `<dialog>` toggled
//   via collision-free `Alt+Shift+Z`, capture-phase `Escape`, Clean View safe, idempotent `stop()`.
import { floorMod, fromAbsS, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { ATLAS_MARKER_PALETTE, buildSvgMarkerSpec } from '../a11y-settings/colorblind-palette.ts';
import type { App } from '../app.ts';
import { localizeShortcutLabel } from '../keyboard-guards.ts';
import { installSpaPopstateSync, navigateRingUrl } from '../skeleton/spa-ring-nav.ts';
import {
  type AtlasJourneyController,
  attachAtlasJourneySection,
  type JourneyUiHost,
} from './journey-ui.ts';
import {
  ATLAS_LANDMARK_FILTERS,
  type AtlasLandmarkEntry,
  type AtlasLandmarkFilter,
  type AtlasPathKind,
  type AtlasTeleportResult,
  type BookmarkImportResult,
  buildAtlasLandmarks,
  buildAtlasPinShareUrl,
  buildBookmarkShareUrl,
  buildCurrentCoordShareUrl,
  buildFeaturedWorlds,
  describeAtlasStrips,
  detectAtlasPathKind,
  exportBookmarksJson,
  filterAtlasLandmarks,
  importBookmarksJson,
  isAtlasCleanView,
  isAtlasCoordinateOnWindowStrip,
  isSafeRelativeAtlasUrl,
  RING_ATLAS_MAX_BOOKMARKS,
  RING_ATLAS_STATUS_EVENT,
  RING_ATLAS_STORAGE_KEY,
  RING_ATLAS_TOGGLE_KEY,
  type RingAtlasBookmark,
  type RingAtlasStatus,
  readStoredBookmarks,
  resolveAtlasGeneratorId,
  resolveAtlasHabitatBadge,
  resolveRingAtlasOrigin,
  resolveSafeAtlasTeleport,
  sanitizeBookmark,
  sanitizeRingSlug,
  shouldCloseRingAtlasOnEscape,
  shouldToggleRingAtlas,
  wrapAtlasAbsS,
  writeStoredBookmarks,
} from './types.ts';

const STYLE_ATTR = 'data-aw-ring-atlas-style';
const SVG_NS = 'http://www.w3.org/2000/svg';
const MAP_W = 600;
const MAP_H = 120;

export const ATLAS_CSS = `
.aw-atlas-trigger {
  position: fixed;
  top: 60px;
  --aw-atlas-base: 60px; --aw-atlas-sg: 0px; --aw-atlas-cg: 0px; --aw-atlas-opt: 0px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100vw - 24px);
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 999px;
  background: rgba(12, 18, 26, 0.9);
  color: #f8fafc;
  padding: 6px 12px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  min-height: 32px;
}
.aw-atlas-trigger:hover {
  background: rgba(20, 30, 44, 0.96);
  border-color: rgba(186, 230, 253, 0.7);
}
:where(body:has(.aw-oneill-pill:not([hidden]))) .aw-atlas-trigger,
:where(body:has(.aw-first-light:not([hidden]))) .aw-atlas-trigger,
:where(body:has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden]))) .aw-atlas-trigger { top: 108px; --aw-atlas-base: 108px; }
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-atlas-trigger,
:where(body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden]))) .aw-atlas-trigger { top: 152px; --aw-atlas-base: 152px; }
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden]))) .aw-atlas-trigger { top: 196px; --aw-atlas-base: 196px; }
body:has(.aw-sg-wrap:not([hidden])) .aw-atlas-trigger { --aw-atlas-sg: 44px; top: calc(var(--aw-atlas-base, 60px) + var(--aw-atlas-sg) + var(--aw-atlas-cg) + var(--aw-atlas-opt)); }
@media (max-width: 980px) {
  body:has(.aw-opt-trigger:not([hidden]):where(:not(#arcward-ui *))) .aw-atlas-trigger { --aw-atlas-opt: 74px; top: calc(var(--aw-atlas-base, 60px) + var(--aw-atlas-sg) + var(--aw-atlas-cg) + var(--aw-atlas-opt)); }
}
@media (max-width: 720px) {
  body:has(.aw-cg-trigger:not([hidden])) .aw-atlas-trigger { --aw-atlas-cg: 56px; top: calc(var(--aw-atlas-base, 60px) + var(--aw-atlas-sg) + var(--aw-atlas-cg) + var(--aw-atlas-opt)); }
  body:has(.aw-cg-trigger:not([hidden])):has(.aw-opt-trigger:not([hidden]):where(:not(#arcward-ui *))) .aw-atlas-trigger { --aw-atlas-opt: 58px; top: calc(var(--aw-atlas-base, 60px) + var(--aw-atlas-sg) + var(--aw-atlas-cg) + var(--aw-atlas-opt)); }
}
html.aw-clean .aw-atlas-trigger,
body.aw-clean .aw-atlas-trigger,
.aw-clean .aw-atlas-trigger,
body:has(.aw-ui.aw-clean) .aw-atlas-trigger,
html.aw-clean dialog.aw-atlas-dialog,
body.aw-clean dialog.aw-atlas-dialog,
.aw-clean dialog.aw-atlas-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-atlas-dialog {
  display: none;
}
.aw-atlas-trigger:focus-visible,
.aw-atlas-btn:focus-visible,
.aw-atlas-chip:focus-visible,
.aw-atlas-input:focus-visible,
.aw-atlas-search-input:focus-visible,
.aw-atlas-textarea:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-atlas-dialog {
  box-sizing: border-box;
  width: min(640px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
  max-height: calc(100dvh - 48px);
  margin: auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.45);
  background: #0c121a;
  color: #f1f5f9;
  padding: 16px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
}
.aw-atlas-dialog::backdrop {
  background: rgba(2, 6, 14, 0.68);
}
.aw-atlas-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.aw-atlas-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-atlas-head-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}
.aw-atlas-map-wrap {
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 10px;
  background: #08101c;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-atlas-map-svg {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 7px;
  background: #0b1526;
  cursor: crosshair;
}
.aw-atlas-map-svg [hidden] {
  display: none;
}
.aw-atlas-map-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: #cbd5e1;
}
.aw-atlas-legend-items {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.aw-atlas-swatch {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  margin-right: 4px;
  vertical-align: -1px;
}
.aw-atlas-swatch--land {
  background: #1a4d3e;
  border: 1px solid #6ee7b7;
}
.aw-atlas-swatch--window {
  background: repeating-linear-gradient(
    -45deg,
    #14365c,
    #14365c 2px,
    #25639b 2px,
    #25639b 4px
  );
  border: 1px dashed #7dd3fc;
}
.aw-atlas-sector-summary {
  font-size: 11.5px;
  color: #e0f2fe;
  background: #10253c;
  border: 1px solid rgba(125, 211, 252, 0.35);
  border-radius: 7px;
  padding: 5px 8px;
}
.aw-atlas-sector-summary[hidden] {
  display: none;
}
.aw-atlas-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.aw-atlas-chip {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 999px;
  background: #182638;
  color: #f8fafc;
  padding: 4px 10px;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.aw-atlas-chip:hover {
  background: #243952;
}
.aw-atlas-chip[aria-pressed="true"] {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
  font-weight: 700;
}
.aw-atlas-chip[aria-pressed="true"]:hover {
  background: #0369a1;
  border-color: #bae6fd;
  color: #f8fafc;
}
.aw-atlas-search-input {
  flex: 1 1 180px;
  min-height: 30px;
  background: #0f172a;
  color: #f8fafc;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 8px;
  padding: 5px 8px;
  font-size: 12px;
  font-family: inherit;
}
.aw-atlas-count {
  font-size: 11.5px;
  color: #bae6fd;
  font-weight: 600;
  white-space: nowrap;
}
.aw-atlas-landmark-item {
  border: 1px solid rgba(148, 163, 184, 0.3);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.78);
  padding: 8px 10px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-atlas-section {
  margin-top: 14px;
}
.aw-atlas-section-title {
  margin: 0 0 8px 0;
  font-size: 13px;
  font-weight: 700;
  color: #e2e8f0;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.aw-atlas-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 8px;
}
.aw-atlas-card {
  border: 1px solid rgba(148, 163, 184, 0.3);
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.88);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-atlas-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.aw-atlas-card-title {
  font-size: 13px;
  font-weight: 700;
  color: #f8fafc;
  overflow-wrap: anywhere;
}
.aw-atlas-badge {
  font-size: 11px;
  font-weight: 600;
  color: #bae6fd;
  background: rgba(14, 116, 144, 0.45);
  border: 1px solid rgba(125, 211, 252, 0.45);
  border-radius: 999px;
  padding: 2px 7px;
  white-space: nowrap;
}
.aw-atlas-desc {
  margin: 0;
  font-size: 12px;
  color: #cbd5e1;
  line-height: 1.4;
}
.aw-atlas-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-atlas-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 8px;
  background: #1e293b;
  color: #f8fafc;
  padding: 5px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  min-height: 30px;
}
.aw-atlas-btn:hover {
  background: #334155;
}
.aw-atlas-btn-primary {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-atlas-btn-primary:hover {
  background: #0369a1;
  border-color: #bae6fd;
  color: #f8fafc;
}
.aw-atlas-input,
.aw-atlas-textarea {
  background: #0f172a;
  color: #f8fafc;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 8px;
  padding: 6px 8px;
  font-size: 12px;
  font-family: inherit;
}
.aw-atlas-input {
  flex: 1 1 180px;
  min-height: 30px;
}
.aw-atlas-textarea {
  width: 100%;
  min-height: 64px;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  box-sizing: border-box;
}
.aw-atlas-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}
.aw-atlas-item {
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.72);
  padding: 8px 10px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-atlas-item-meta {
  font-size: 12px;
  color: #cbd5e1;
  overflow-wrap: anywhere;
}
.aw-atlas-status {
  margin-top: 8px;
  min-height: 16px;
  font-size: 12px;
  color: #fde68a;
  overflow-wrap: anywhere;
}
@media (max-width: 600px), (pointer: coarse) {
  .aw-atlas-trigger { max-width: calc(100dvw - 20px); min-height: 44px; }
  .aw-atlas-btn, .aw-atlas-chip, .aw-atlas-input, .aw-atlas-search-input { min-height: 44px; }
  dialog.aw-atlas-dialog,
  .aw-atlas-dialog {
    width: calc(100dvw - 24px);
    max-width: calc(100dvw - 24px);
    padding: 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-atlas-trigger,
  .aw-atlas-btn,
  .aw-atlas-chip {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-atlas-dialog,
  .aw-atlas-card,
  .aw-atlas-landmark-item,
  .aw-atlas-item,
  .aw-atlas-map-wrap,
  .aw-atlas-badge {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-atlas-trigger,
  .aw-atlas-trigger:hover,
  .aw-atlas-btn,
  .aw-atlas-btn:hover,
  .aw-atlas-chip,
  .aw-atlas-chip:hover {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-atlas-trigger:hover,
  .aw-atlas-btn:hover,
  .aw-atlas-chip:hover {
    border-color: Highlight;
  }
  .aw-atlas-chip[aria-pressed="true"],
  .aw-atlas-chip[aria-pressed="true"]:hover,
  .aw-atlas-btn-primary,
  .aw-atlas-btn-primary:hover {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border: 1px solid Highlight;
  }
  .aw-atlas-search-input,
  .aw-atlas-input,
  .aw-atlas-textarea {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-atlas-search-input::placeholder,
  .aw-atlas-input::placeholder,
  .aw-atlas-textarea::placeholder {
    color: GrayText;
  }
  .aw-atlas-sector-summary {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid GrayText;
  }
  .aw-atlas-trigger:focus-visible,
  .aw-atlas-btn:focus-visible,
  .aw-atlas-btn-primary:focus-visible,
  .aw-atlas-chip:focus-visible,
  .aw-atlas-input:focus-visible,
  .aw-atlas-search-input:focus-visible,
  .aw-atlas-textarea:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleRefCounts = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

function acquireStyle(doc: Document): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseStyle(doc);
  }
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ATTR, '1');
  style.textContent = ATLAS_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1 });
  return () => releaseStyle(doc);
}

function releaseStyle(doc: Document): void {
  const rec = styleRefCounts.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleRefCounts.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already-detached style nodes.
    }
  }
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

function dispatchDocEvent(doc: Document | null, type: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    const Ev = typeof CustomEvent === 'function' ? CustomEvent : null;
    doc.dispatchEvent(Ev ? new Ev(type, { detail }) : ({ type, detail } as unknown as Event));
  } catch {
    // Isolate synthetic document dispatch failures.
  }
}

export interface RingAtlasController {
  readonly open: boolean;
  setOpen(open: boolean): void;
  toggleOpen(): boolean;
  getBookmarks(): RingAtlasBookmark[];
  saveCurrentBookmark(label?: string): RingAtlasBookmark | null;
  deleteBookmark(id: string): boolean;
  teleportToCoord(s: number, u: number): AtlasTeleportResult;
  recenterOnExplorer(): void;
  getCurrentCoordShareUrl(): string;
  getLandmarks(): AtlasLandmarkEntry[];
  setLandmarkFilter(filter: AtlasLandmarkFilter): void;
  setLandmarkQuery(query: string): void;
  copyPinLink(pin?: {
    readonly s: number;
    readonly u: number;
    readonly h?: number;
    readonly label?: string;
  }): Promise<string | null>;
  exportJson(): string;
  importJson(rawJson: string): BookmarkImportResult;
  status(): RingAtlasStatus;
  readonly journey?: AtlasJourneyController | null;
  stop(): void;
}

export interface AttachRingAtlasOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly pathname?: string;
  readonly origin?: string;
  readonly now?: () => number;
  readonly navigate?: (url: string) => void;
  readonly copyText?: (text: string) => Promise<void> | void;
  readonly onTeleport?: (result: AtlasTeleportResult) => void;
  readonly mountHud?: boolean;
  readonly mountTrigger?: boolean;
  readonly journeyEnvFactory?: JourneyUiHost['envFactory'];
  readonly journeyAvailability?: JourneyUiHost['getAvailabilityOverride'];
  readonly journeyYieldStep?: () => Promise<void>;
}

/**
 * Attaches the Arcward World Atlas & Bookmark Warp Launcher (`?flags=ring-atlas`) to `app`.
 */
export function attachRingAtlas(app: App, opts: AttachRingAtlasOptions = {}): RingAtlasController {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();

  const resolvePathname = (): string =>
    typeof opts.pathname === 'string'
      ? opts.pathname
      : typeof win?.location?.pathname === 'string'
        ? win.location.pathname
        : '/r/';

  const resolveOrigin = (): string => {
    if (typeof opts.origin === 'string') return resolveRingAtlasOrigin(opts.origin);
    try {
      return resolveRingAtlasOrigin(win?.location?.origin);
    } catch {
      return '';
    }
  };

  const navigate = (url: string): void => {
    if (!isSafeRelativeAtlasUrl(url)) return;
    if (typeof opts.navigate === 'function') {
      try {
        opts.navigate(url);
      } catch {
        // Isolate caller-supplied navigation hook errors.
      }
      return;
    }
    navigateRingUrl(url, { app, win });
  };

  const copyText = async (text: string): Promise<boolean> => {
    try {
      if (typeof opts.copyText === 'function') {
        await opts.copyText(text);
        return true;
      }
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.clipboard?.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(text);
        return true;
      }
      if (doc && typeof doc.execCommand === 'function' && doc.body) {
        const ta = doc.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        doc.body.appendChild(ta);
        ta.select();
        const ok = doc.execCommand('copy');
        ta.remove();
        return ok;
      }
    } catch {
      // Clipboard may be blocked in headless or unprivileged contexts.
    }
    return false;
  };

  let stopped = false;
  let dialogOpen = false;
  let activeSpec: RingSpec | undefined = app.spec;
  let ringKey = sanitizeRingSlug(activeSpec?.name, 'amber-hollow');
  let pathKind: AtlasPathKind = detectAtlasPathKind(resolvePathname());
  let bookmarks: RingAtlasBookmark[] = readStoredBookmarks(opts.storage);
  let seq = 1;
  let selectedTarget: { s: number; u: number; h?: number; label?: string } | null = null;
  let landmarkFilter: AtlasLandmarkFilter = 'all';
  let landmarkQuery = '';

  let triggerBtn: HTMLButtonElement | null = null;
  let dialogEl: HTMLDialogElement | null = null;
  let genBadgeEl: HTMLSpanElement | null = null;
  let habitatBadgeEl: HTMLSpanElement | null = null;
  let mapSvgEl: Element | null = null;
  let mapLegendEl: HTMLDivElement | null = null;
  let mapSectorSummaryEl: HTMLDivElement | null = null;
  let mapReadoutEl: HTMLSpanElement | null = null;
  let landmarkFilterBtns = new Map<AtlasLandmarkFilter, HTMLButtonElement>();
  let landmarkSearchEl: HTMLInputElement | null = null;
  let landmarkCountEl: HTMLSpanElement | null = null;
  let landmarkListEl: HTMLDivElement | null = null;
  let featuredGridEl: HTMLDivElement | null = null;
  let bookmarkListEl: HTMLDivElement | null = null;
  let labelInputEl: HTMLInputElement | null = null;
  let jsonAreaEl: HTMLTextAreaElement | null = null;
  let statusLineEl: HTMLDivElement | null = null;
  let journeyCtrl: AtlasJourneyController | null = null;
  let releaseStyle: (() => void) | null = null;

  const createSvgEl = (tag: string, attrs: Record<string, string | number>): Element => {
    const el =
      doc && typeof doc.createElementNS === 'function'
        ? doc.createElementNS(SVG_NS, tag)
        : (doc as Document).createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    return el;
  };

  const activeCircM = (): number =>
    typeof activeSpec?.circumferenceM === 'number' &&
    Number.isFinite(activeSpec.circumferenceM) &&
    activeSpec.circumferenceM > 0
      ? activeSpec.circumferenceM
      : 262_144;

  const readPose = (): {
    s: number;
    u: number;
    h: number;
    yaw: number;
    pitch: number;
    mode: 'walk' | 'fly';
  } => {
    let live: ReturnType<NonNullable<App['readLiveView']>> | undefined;
    let cur: ReturnType<NonNullable<App['readCurrentView']>> | undefined;
    try {
      live = app.readLiveView?.();
    } catch {
      live = undefined;
    }
    try {
      cur = app.readCurrentView?.();
    } catch {
      cur = undefined;
    }
    const pos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const look = live?.look ?? cur?.look ?? [0, 0];
    const mode = cur?.mode === 'fly' ? 'fly' : 'walk';
    return {
      s: wrapAtlasAbsS(pos, activeCircM()),
      u: Number.isFinite(pos.u) ? pos.u : 0,
      h: Number.isFinite(pos.h) ? pos.h : 0,
      yaw: Number.isFinite(look[0]) ? look[0] : 0,
      pitch: Number.isFinite(look[1]) ? look[1] : 0,
      mode,
    };
  };

  const getStatus = (): RingAtlasStatus => ({
    active: !stopped,
    open: dialogOpen && !stopped,
    ringKey,
    pathKind,
    bookmarkCount: bookmarks.length,
    generatorId: resolveAtlasGeneratorId(activeSpec),
    habitatBadge: resolveAtlasHabitatBadge(activeSpec),
  });

  const renderHeaderBadges = (): void => {
    if (genBadgeEl) {
      genBadgeEl.textContent = `Gen: ${resolveAtlasGeneratorId(activeSpec)}`;
    }
    if (habitatBadgeEl) {
      habitatBadgeEl.textContent = resolveAtlasHabitatBadge(activeSpec);
    }
  };

  const coordToSvgXY = (sVal: number, uVal: number): { x: number; y: number } => {
    const circ =
      typeof activeSpec?.circumferenceM === 'number' &&
      Number.isFinite(activeSpec.circumferenceM) &&
      activeSpec.circumferenceM > 0
        ? activeSpec.circumferenceM
        : 262_144;
    const widthM =
      typeof activeSpec?.widthM === 'number' &&
      Number.isFinite(activeSpec.widthM) &&
      activeSpec.widthM > 0
        ? activeSpec.widthM
        : 64_000;
    const sFrac = floorMod(sVal, circ) / circ;
    const uFrac = Math.max(0, Math.min(1, uVal / widthM + 0.5));
    return {
      x: Math.round(sFrac * MAP_W * 10) / 10,
      y: Math.round((1 - uFrac) * MAP_H * 10) / 10,
    };
  };

  const renderMap = (): void => {
    if (!doc || !mapSvgEl) return;
    mapSvgEl.replaceChildren();

    const strips = describeAtlasStrips(activeSpec);
    const pose = readPose();
    const circ =
      typeof activeSpec?.circumferenceM === 'number' &&
      Number.isFinite(activeSpec.circumferenceM) &&
      activeSpec.circumferenceM > 0
        ? activeSpec.circumferenceM
        : 262_144;
    const explorerStripIdx =
      strips.length >= 2
        ? Math.floor((floorMod(pose.s, circ) / circ) * strips.length) % strips.length
        : -1;

    if (strips.length >= 2) {
      for (const seg of strips) {
        const x = seg.startFrac * MAP_W;
        const w = (seg.endFrac - seg.startFrac) * MAP_W;
        const isCurrentSector = seg.index === explorerStripIdx;
        const rect = createSvgEl('rect', {
          x: x.toFixed(2),
          y: 0,
          width: w.toFixed(2),
          height: MAP_H,
          fill: seg.kind === 'window' ? '#102a48' : '#14332a',
          stroke: isCurrentSector ? '#fde68a' : seg.kind === 'window' ? '#38bdf8' : '#34d399',
          'stroke-opacity': isCurrentSector ? '0.9' : seg.kind === 'window' ? '0.45' : '0.32',
          'stroke-width': isCurrentSector ? 2 : 1,
          'data-strip-kind': seg.kind,
          'data-strip-label': seg.label,
          'data-strip-sector': `${seg.kind}-${seg.pairNumber}`,
        });
        mapSvgEl.appendChild(rect);
        if (seg.kind === 'window') {
          mapSvgEl.appendChild(
            createSvgEl('line', {
              x1: x.toFixed(2),
              y1: 0,
              x2: (x + w).toFixed(2),
              y2: MAP_H,
              stroke: '#7dd3fc',
              'stroke-opacity': '0.28',
              'stroke-width': 1.2,
              'stroke-dasharray': '4 3',
            }),
          );
        }
        const txt = createSvgEl('text', {
          x: (x + w / 2).toFixed(1),
          y: 16,
          'text-anchor': 'middle',
          fill: seg.kind === 'window' ? '#bae6fd' : '#a7f3d0',
          'font-size': 11,
          'font-weight': 700,
        });
        txt.textContent = seg.label;
        mapSvgEl.appendChild(txt);

        const sub = createSvgEl('text', {
          x: (x + w / 2).toFixed(1),
          y: MAP_H - 8,
          'text-anchor': 'middle',
          fill: seg.kind === 'window' ? '#7dd3fc' : '#6ee7b7',
          'font-size': 9.5,
          'font-weight': 600,
        });
        sub.textContent = seg.sectorLabel;
        mapSvgEl.appendChild(sub);
      }
    } else {
      mapSvgEl.appendChild(
        createSvgEl('rect', {
          x: 0,
          y: 0,
          width: MAP_W,
          height: MAP_H,
          fill: '#112236',
        }),
      );
    }

    // Centerline & quarter-circumference reference ticks
    mapSvgEl.appendChild(
      createSvgEl('line', {
        x1: 0,
        y1: MAP_H / 2,
        x2: MAP_W,
        y2: MAP_H / 2,
        stroke: '#94a3b8',
        'stroke-opacity': '0.3',
        'stroke-dasharray': '4 4',
      }),
    );

    // Filtered landmark pins on the strip map
    const visibleLandmarks = filterAtlasLandmarks(
      buildAtlasLandmarks(activeSpec),
      landmarkFilter,
      landmarkQuery,
    );
    for (const lm of visibleLandmarks) {
      const pt = coordToSvgXY(lm.s, lm.u);
      const tok =
        lm.category === 'strips'
          ? ATLAS_MARKER_PALETTE.stripLandmark
          : ATLAS_MARKER_PALETTE.featureLandmark;
      const geom = buildSvgMarkerSpec(tok.shape, pt.x, pt.y, tok.size);
      const pin = createSvgEl(geom.tag, {
        ...geom.attrs,
        fill: tok.hex,
        stroke: tok.stroke,
        'stroke-width': tok.strokeWidth,
        'data-atlas-marker': 'landmark',
        'data-marker-shape': tok.shape,
        'data-landmark-id': lm.id,
      });
      const pinTitle = createSvgEl('title', {});
      pinTitle.textContent = `${tok.glyph} ${lm.title}`;
      pin.appendChild(pinTitle);
      mapSvgEl.appendChild(pin);
    }

    const exp = coordToSvgXY(pose.s, pose.u);
    const expTok = ATLAS_MARKER_PALETTE.explorer;
    const expGeom = buildSvgMarkerSpec(expTok.shape, exp.x, exp.y, expTok.size);
    const expEl = createSvgEl(expGeom.tag, {
      ...expGeom.attrs,
      fill: expTok.hex,
      stroke: expTok.stroke,
      'stroke-width': expTok.strokeWidth,
      'data-atlas-marker': 'explorer',
      'data-marker-shape': expTok.shape,
    });
    const expTitle = createSvgEl('title', {});
    expTitle.textContent = `${expTok.glyph} Explorer position`;
    expEl.appendChild(expTitle);
    mapSvgEl.appendChild(expEl);
    journeyCtrl?.drawOnSvgMap(mapSvgEl, createSvgEl, coordToSvgXY, circ, MAP_W);

    const targetTok = ATLAS_MARKER_PALETTE.target;
    const targetPt = selectedTarget
      ? coordToSvgXY(selectedTarget.s, selectedTarget.u)
      : { x: 0, y: 0 };
    const targetGeom = buildSvgMarkerSpec(targetTok.shape, targetPt.x, targetPt.y, targetTok.size);
    const targetAttrs: Record<string, string | number> = selectedTarget
      ? {
          ...targetGeom.attrs,
          fill: targetTok.hex,
          stroke: targetTok.stroke,
          'stroke-width': targetTok.strokeWidth,
          'data-atlas-marker': 'target',
          'data-marker-shape': targetTok.shape,
        }
      : {
          ...targetGeom.attrs,
          fill: targetTok.hex,
          stroke: targetTok.stroke,
          'stroke-width': targetTok.strokeWidth,
          'data-atlas-marker': 'target',
          'data-marker-shape': targetTok.shape,
          hidden: '',
          display: 'none',
        };
    const targetEl = createSvgEl(targetGeom.tag, targetAttrs);
    const targetTitle = createSvgEl('title', {});
    targetTitle.textContent = `${targetTok.glyph} Selected warp target`;
    targetEl.appendChild(targetTitle);
    mapSvgEl.appendChild(targetEl);

    if (mapLegendEl) {
      mapLegendEl.hidden = strips.length < 2;
    }
    if (mapSectorSummaryEl) {
      if (strips.length >= 2) {
        const pairs = Math.floor(strips.length / 2);
        mapSectorSummaryEl.hidden = false;
        mapSectorSummaryEl.textContent = `O'Neill ${pairs}+${pairs} Sectors: ${pairs} Land Strips (L1–L${pairs}) · ${pairs} Glass Window Strips (W1–W${pairs}) — glass clicks safely nudge onto solid land in walk mode.`;
      } else {
        mapSectorSummaryEl.hidden = true;
      }
    }
    if (mapReadoutEl) {
      const stripNote =
        strips.length >= 2
          ? isAtlasCoordinateOnWindowStrip(activeSpec, pose.s)
            ? ' · Window Strip'
            : ' · Land Strip'
          : '';
      mapReadoutEl.textContent = `Explorer: s ${Math.round(pose.s)} m · u ${Math.round(pose.u)} m · h ${Math.round(pose.h)} m${stripNote}`;
    }
  };

  const getCurrentCoordShareUrl = (): string => {
    const pose = readPose();
    return buildCurrentCoordShareUrl(
      {
        ringKey,
        pathKind,
        s: pose.s,
        u: pose.u,
        h: pose.h,
        yaw: pose.yaw,
        pitch: pose.pitch,
        spec: activeSpec,
      },
      resolveOrigin(),
    );
  };

  const teleportToCoord = (targetS: number, targetU: number): AtlasTeleportResult => {
    const pose = readPose();
    const res = resolveSafeAtlasTeleport(activeSpec, targetS, targetU, pose.mode);
    selectedTarget = { s: res.s, u: res.u };
    const circ =
      typeof activeSpec?.circumferenceM === 'number' &&
      Number.isFinite(activeSpec.circumferenceM) &&
      activeSpec.circumferenceM > 0
        ? activeSpec.circumferenceM
        : 262_144;
    if (app.sim && typeof app.sim.send === 'function') {
      try {
        const destPos = fromAbsS(res.s, circ, res.u, res.h);
        app.sim.send({
          v: PROTOCOL_VERSION,
          type: 'teleport',
          pos: destPos,
          look: [pose.yaw, pose.pitch],
        });
      } catch {
        // Isolate sim worker errors cleanly.
      }
    }
    try {
      opts.onTeleport?.(res);
    } catch {
      // Isolate caller-supplied teleport observer errors.
    }
    renderMap();
    setNotice(res.reason);
    return res;
  };

  const recenterOnExplorer = (): void => {
    if (stopped) return;
    selectedTarget = null;
    renderMap();
    const pose = readPose();
    const onWin = isAtlasCoordinateOnWindowStrip(activeSpec, pose.s);
    const stripLabel =
      describeAtlasStrips(activeSpec).length >= 2
        ? onWin
          ? ' (60° Window Strip)'
          : ' (Land Strip)'
        : '';
    setNotice(
      `Recentered on explorer at s ${Math.round(pose.s)} m · u ${Math.round(pose.u)} m · h ${Math.round(pose.h)} m${stripLabel}.`,
    );
  };

  const getLandmarks = (): AtlasLandmarkEntry[] =>
    filterAtlasLandmarks(buildAtlasLandmarks(activeSpec), landmarkFilter, landmarkQuery);

  const copyPinLink = async (pin?: {
    readonly s: number;
    readonly u: number;
    readonly h?: number;
    readonly label?: string;
  }): Promise<string | null> => {
    if (stopped) return null;
    const pose = readPose();
    const target = pin ?? selectedTarget ?? { s: pose.s, u: pose.u, h: pose.h };
    const url = buildAtlasPinShareUrl(target, ringKey, pathKind, activeSpec, resolveOrigin());
    const ok = await copyText(url);
    const labelText = pin?.label ?? selectedTarget?.label;
    setNotice(
      ok
        ? labelText
          ? `Copied pin link for "${labelText}".`
          : 'Copied pin link to clipboard.'
        : url,
    );
    return ok ? url : null;
  };

  const renderLandmarks = (): void => {
    for (const [id, btn] of landmarkFilterBtns) {
      btn.setAttribute('aria-pressed', id === landmarkFilter ? 'true' : 'false');
    }
    const filtered = getLandmarks();
    if (landmarkCountEl) {
      landmarkCountEl.textContent = `${filtered.length} landmark${filtered.length === 1 ? '' : 's'}`;
    }
    if (!doc || !landmarkListEl) return;
    landmarkListEl.replaceChildren();
    if (filtered.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'aw-atlas-item-meta';
      empty.textContent = 'No landmarks match this filter or search query.';
      landmarkListEl.appendChild(empty);
      return;
    }

    for (const lm of filtered) {
      const row = doc.createElement('div');
      row.className = 'aw-atlas-landmark-item';
      row.setAttribute('data-landmark-id', lm.id);
      row.setAttribute('data-landmark-category', lm.category);

      const info = doc.createElement('div');
      const headLine = doc.createElement('div');
      headLine.className = 'aw-atlas-row';
      const title = doc.createElement('span');
      title.className = 'aw-atlas-card-title';
      title.textContent = lm.title;
      const badge = doc.createElement('span');
      badge.className = 'aw-atlas-badge';
      badge.textContent = lm.badge;
      headLine.appendChild(title);
      headLine.appendChild(badge);

      const meta = doc.createElement('div');
      meta.className = 'aw-atlas-item-meta';
      meta.textContent = `${lm.summary} (s ${Math.round(lm.s)} m · u ${Math.round(lm.u)} m)`;
      info.appendChild(headLine);
      info.appendChild(meta);

      const btns = doc.createElement('div');
      btns.className = 'aw-atlas-row';

      const warpBtn = doc.createElement('button');
      warpBtn.type = 'button';
      warpBtn.className = 'aw-atlas-btn aw-atlas-btn-primary';
      warpBtn.setAttribute('data-action', 'warp-landmark');
      warpBtn.textContent = 'Warp';
      warpBtn.addEventListener('click', () => {
        selectedTarget = { s: lm.s, u: lm.u, h: lm.h, label: lm.title };
        teleportToCoord(lm.s, lm.u);
      });

      const pinBtn = doc.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'aw-atlas-btn';
      pinBtn.setAttribute('data-action', 'copy-pin-link');
      pinBtn.textContent = 'Copy Pin Link';
      pinBtn.addEventListener('click', () => {
        void copyPinLink({ s: lm.s, u: lm.u, h: lm.h, label: lm.title });
      });

      const planLmBtn = doc.createElement('button');
      planLmBtn.type = 'button';
      planLmBtn.className = 'aw-atlas-btn';
      planLmBtn.setAttribute('data-action', 'plan-landmark');
      planLmBtn.textContent = 'Plan Route';
      planLmBtn.addEventListener('click', () => {
        selectedTarget = { s: lm.s, u: lm.u, h: lm.h, label: lm.title };
        void journeyCtrl?.setDestination(`atlas:${lm.id}`);
      });

      addChildren(btns, warpBtn, pinBtn, planLmBtn);
      addChildren(row, info, btns);
      landmarkListEl.appendChild(row);
    }
  };

  const setLandmarkFilter = (next: AtlasLandmarkFilter): void => {
    if (stopped) return;
    landmarkFilter = next;
    renderLandmarks();
    renderMap();
  };

  const setLandmarkQuery = (next: string): void => {
    if (stopped) return;
    landmarkQuery = typeof next === 'string' ? next : '';
    if (landmarkSearchEl && landmarkSearchEl.value !== landmarkQuery) {
      landmarkSearchEl.value = landmarkQuery;
    }
    renderLandmarks();
    renderMap();
  };

  const emitStatus = (): void => {
    if (stopped) return;
    dispatchDocEvent(doc, RING_ATLAS_STATUS_EVENT, getStatus());
  };

  const setNotice = (msg: string): void => {
    if (statusLineEl) statusLineEl.textContent = msg;
  };

  const addChildren = (parent: Element, ...children: Element[]): void => {
    for (const c of children) parent.appendChild(c);
  };

  const mkBtn = (
    label: string,
    cls: string,
    onClick: () => void,
    action?: string,
  ): HTMLButtonElement => {
    const b = (doc as Document).createElement('button');
    b.type = 'button';
    b.className = cls;
    if (action) b.setAttribute('data-action', action);
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  };

  const renderFeatured = (): void => {
    if (!doc || !featuredGridEl) return;
    featuredGridEl.replaceChildren();
    for (const w of buildFeaturedWorlds(ringKey)) {
      const card = doc.createElement('div');
      card.className = 'aw-atlas-card';
      const head = doc.createElement('div');
      head.className = 'aw-atlas-card-head';
      const name = doc.createElement('span');
      name.className = 'aw-atlas-card-title';
      name.textContent = w.title;
      const badge = doc.createElement('span');
      badge.className = 'aw-atlas-badge';
      badge.textContent = w.badge;
      addChildren(head, name, badge);
      const desc = doc.createElement('p');
      desc.className = 'aw-atlas-desc';
      desc.textContent = w.description;
      const actions = doc.createElement('div');
      actions.className = 'aw-atlas-row';
      addChildren(
        actions,
        mkBtn('Launch', 'aw-atlas-btn aw-atlas-btn-primary', () => navigate(w.url)),
        mkBtn('Copy Link', 'aw-atlas-btn', () => {
          const origin = resolveOrigin();
          const full = origin ? `${origin}${w.url}` : w.url;
          void copyText(full).then((ok) => setNotice(ok ? `Copied link for ${w.title}.` : full));
        }),
      );
      addChildren(card, head, desc, actions);
      featuredGridEl.appendChild(card);
    }
  };

  const renderBookmarks = (): void => {
    if (triggerBtn) {
      triggerBtn.textContent = `Atlas · ${bookmarks.length} (${localizeShortcutLabel('Alt+Shift+Z', win?.navigator)})`;
    }
    journeyCtrl?.refreshCandidates();
    if (!doc || !bookmarkListEl) return;
    bookmarkListEl.replaceChildren();
    if (bookmarks.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'aw-atlas-item-meta';
      empty.textContent = 'No personal bookmarks yet. Save your current ring view above.';
      bookmarkListEl.appendChild(empty);
      return;
    }
    for (const bm of bookmarks) {
      const row = doc.createElement('div');
      row.className = 'aw-atlas-item';
      const info = doc.createElement('div');
      const title = doc.createElement('div');
      title.className = 'aw-atlas-card-title';
      title.textContent = bm.label;
      const meta = doc.createElement('div');
      meta.className = 'aw-atlas-item-meta';
      meta.textContent = `${bm.pathKind}/${bm.ringKey} · s ${Math.round(bm.s)}m · u ${Math.round(bm.u)}m · h ${Math.round(bm.h)}m`;
      addChildren(info, title, meta);
      const btns = doc.createElement('div');
      btns.className = 'aw-atlas-row';
      addChildren(
        btns,
        mkBtn('Warp', 'aw-atlas-btn aw-atlas-btn-primary', () =>
          navigate(buildBookmarkShareUrl(bm)),
        ),
        mkBtn('Copy URL', 'aw-atlas-btn', () => {
          const shareUrl = buildBookmarkShareUrl(bm, resolveOrigin());
          void copyText(shareUrl).then((ok) =>
            setNotice(ok ? `Copied share URL for "${bm.label}".` : shareUrl),
          );
        }),
        mkBtn(
          'Plan Route',
          'aw-atlas-btn',
          () => {
            selectedTarget = { s: bm.s, u: bm.u, h: bm.h, label: bm.label };
            void journeyCtrl?.setDestination(`bookmark:${bm.id}`);
          },
          'plan-bookmark',
        ),
        mkBtn('Delete', 'aw-atlas-btn', () => deleteBookmark(bm.id)),
      );
      addChildren(row, info, btns);
      bookmarkListEl.appendChild(row);
    }
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const want = Boolean(next);
    if (want === dialogOpen) return;
    dialogOpen = want;
    if (triggerBtn) triggerBtn.setAttribute('aria-expanded', String(dialogOpen));
    if (dialogEl) {
      if (dialogOpen) {
        renderHeaderBadges();
        journeyCtrl?.refreshCandidates();
        renderLandmarks();
        renderMap();
        safeCall(() => app.exitPointerLock?.());
        try {
          if (typeof dialogEl.showModal === 'function' && !dialogEl.open) {
            dialogEl.showModal();
          } else {
            dialogEl.setAttribute('open', '');
          }
        } catch {
          dialogEl.setAttribute('open', '');
        }
      } else {
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) {
            dialogEl.close();
          } else {
            dialogEl.removeAttribute('open');
          }
        } catch {
          dialogEl.removeAttribute('open');
        }
        if (!isAtlasCleanView(doc) && triggerBtn && triggerBtn.isConnected !== false) {
          safeCall(() => triggerBtn?.focus?.());
        }
      }
    }
    emitStatus();
  };

  const toggleOpen = (): boolean => {
    setOpen(!dialogOpen);
    return dialogOpen;
  };

  const saveCurrentBookmark = (label?: string): RingAtlasBookmark | null => {
    if (stopped) return null;
    const pose = readPose();
    const clean = sanitizeBookmark({
      id: `bm-${now().toString(36)}-${seq++}`,
      ringKey,
      pathKind,
      s: pose.s,
      u: pose.u,
      h: pose.h,
      yaw: pose.yaw,
      pitch: pose.pitch,
      label: label ?? labelInputEl?.value ?? '',
      createdAt: now(),
    });
    if (!clean) return null;
    bookmarks = [clean, ...bookmarks].slice(0, RING_ATLAS_MAX_BOOKMARKS);
    writeStoredBookmarks(bookmarks, opts.storage);
    if (labelInputEl) labelInputEl.value = '';
    renderBookmarks();
    setNotice(`Saved bookmark "${clean.label}".`);
    emitStatus();
    return clean;
  };

  const deleteBookmark = (id: string): boolean => {
    if (stopped) return false;
    const prevLen = bookmarks.length;
    bookmarks = bookmarks.filter((b) => b.id !== id);
    if (bookmarks.length === prevLen) return false;
    writeStoredBookmarks(bookmarks, opts.storage);
    renderBookmarks();
    setNotice('Bookmark removed.');
    emitStatus();
    return true;
  };

  const exportJson = (): string => exportBookmarksJson(bookmarks);

  const importJson = (rawJson: string): BookmarkImportResult => {
    const res = importBookmarksJson(rawJson, bookmarks);
    if (res.ok) {
      bookmarks = res.bookmarks;
      writeStoredBookmarks(bookmarks, opts.storage);
      renderBookmarks();
      setNotice(`Imported ${res.added} bookmark${res.added === 1 ? '' : 's'}.`);
      emitStatus();
    } else {
      setNotice(res.error);
    }
    return res;
  };

  const onDialogKeyDown = (ev: Event): void => {
    const keyEv = ev as KeyboardEvent;
    if (keyEv.code === 'Escape' || keyEv.key === 'Escape') {
      if (!shouldCloseRingAtlasOnEscape(keyEv, doc, dialogEl)) return;
      keyEv.preventDefault?.();
      keyEv.stopPropagation?.();
      setOpen(false);
      return;
    }
    const isToggle =
      keyEv.code === RING_ATLAS_TOGGLE_KEY &&
      Boolean(keyEv.altKey) &&
      Boolean(keyEv.shiftKey) &&
      !keyEv.ctrlKey &&
      !keyEv.metaKey;
    if (isToggle) return;
    keyEv.stopPropagation?.();
  };

  const onDialogClick = (ev: Event): void => {
    if (ev.target === dialogEl && dialogOpen) {
      setOpen(false);
    }
  };

  const onDialogCancel = (ev: Event): void => {
    ev.preventDefault?.();
    setOpen(false);
  };

  const onDialogClose = (): void => {
    if (stopped || !dialogOpen || dialogEl?.open) return;
    dialogOpen = false;
    if (triggerBtn) triggerBtn.setAttribute('aria-expanded', 'false');
    if (!isAtlasCleanView(doc) && triggerBtn && triggerBtn.isConnected !== false) {
      safeCall(() => triggerBtn?.focus?.());
    }
    emitStatus();
  };

  const shouldMountHud =
    opts.mountHud !== false && doc !== null && typeof doc.createElement === 'function';
  const shouldMountTrigger = shouldMountHud && opts.mountTrigger !== false;
  if (shouldMountHud && doc) {
    releaseStyle = acquireStyle(doc);

    if (shouldMountTrigger) {
      triggerBtn = doc.createElement('button');
      triggerBtn.type = 'button';
      triggerBtn.className = 'aw-atlas-trigger';
      triggerBtn.setAttribute('data-panel', 'ring-atlas');
      triggerBtn.setAttribute('aria-haspopup', 'dialog');
      triggerBtn.setAttribute('aria-expanded', 'false');
      triggerBtn.addEventListener('click', () => {
        toggleOpen();
      });
    }

    dialogEl = doc.createElement('dialog');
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
    genBadgeEl = doc.createElement('span');
    genBadgeEl.className = 'aw-atlas-badge';
    genBadgeEl.setAttribute('data-atlas-badge', 'generator');
    habitatBadgeEl = doc.createElement('span');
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
    closeBtn.addEventListener('click', () => setOpen(false));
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
    mapSvgEl = createSvgEl('svg', {
      class: 'aw-atlas-map-svg',
      viewBox: `0 0 ${MAP_W} ${MAP_H}`,
      role: 'img',
      'aria-label': 'Interactive Ring and O’Neill Strip Map — click to teleport safely',
    });
    mapSvgEl.addEventListener('click', (ev: Event) => {
      if (stopped || !mapSvgEl) return;
      const me = ev as MouseEvent;
      const rect =
        typeof (mapSvgEl as HTMLElement).getBoundingClientRect === 'function'
          ? (mapSvgEl as HTMLElement).getBoundingClientRect()
          : { left: 0, top: 0, width: MAP_W, height: MAP_H };
      const w = rect.width > 0 ? rect.width : MAP_W;
      const h = rect.height > 0 ? rect.height : MAP_H;
      const rx = Math.max(0, Math.min(1, (me.clientX - rect.left) / w));
      const ry = Math.max(0, Math.min(1, (me.clientY - rect.top) / h));
      const circ =
        typeof activeSpec?.circumferenceM === 'number' &&
        Number.isFinite(activeSpec.circumferenceM) &&
        activeSpec.circumferenceM > 0
          ? activeSpec.circumferenceM
          : 262_144;
      const widthM =
        typeof activeSpec?.widthM === 'number' &&
        Number.isFinite(activeSpec.widthM) &&
        activeSpec.widthM > 0
          ? activeSpec.widthM
          : 64_000;
      teleportToCoord(rx * circ, (0.5 - ry) * widthM);
    });

    const legendRow = doc.createElement('div');
    legendRow.className = 'aw-atlas-map-legend';
    mapReadoutEl = doc.createElement('span');
    mapReadoutEl.setAttribute('data-atlas-readout', 'explorer');
    mapLegendEl = doc.createElement('div');
    mapLegendEl.className = 'aw-atlas-legend-items';
    mapLegendEl.setAttribute('data-atlas-legend', 'option-b');
    const landLegend = doc.createElement('span');
    const landSwatch = doc.createElement('span');
    landSwatch.className = 'aw-atlas-swatch aw-atlas-swatch--land';
    const landText = doc.createElement('span');
    landText.textContent = 'Land Strip';
    landLegend.appendChild(landSwatch);
    landLegend.appendChild(landText);
    const winLegend = doc.createElement('span');
    const winSwatch = doc.createElement('span');
    winSwatch.className = 'aw-atlas-swatch aw-atlas-swatch--window';
    const winText = doc.createElement('span');
    winText.textContent = '60° Glass Window';
    winLegend.appendChild(winSwatch);
    winLegend.appendChild(winText);
    mapLegendEl.appendChild(landLegend);
    mapLegendEl.appendChild(winLegend);
    legendRow.appendChild(mapReadoutEl);
    legendRow.appendChild(mapLegendEl);

    const mapActions = doc.createElement('div');
    mapActions.className = 'aw-atlas-row';
    addChildren(
      mapActions,
      mkBtn('Recenter on Explorer', 'aw-atlas-btn', () => recenterOnExplorer(), 'recenter'),
      mkBtn(
        'Copy Shareable Coord Link',
        'aw-atlas-btn aw-atlas-btn-primary',
        () => {
          const shareUrl = getCurrentCoordShareUrl();
          void copyText(shareUrl).then((ok) =>
            setNotice(ok ? 'Copied shareable coordinate link.' : shareUrl),
          );
        },
        'copy-coord-link',
      ),
      mkBtn('Copy Pin Link', 'aw-atlas-btn', () => void copyPinLink(), 'copy-selected-pin-link'),
    );

    mapSectorSummaryEl = doc.createElement('div');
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
    landmarkFilterBtns = new Map<AtlasLandmarkFilter, HTMLButtonElement>();
    for (const opt of ATLAS_LANDMARK_FILTERS) {
      const chip = mkBtn(opt.label, 'aw-atlas-chip', () => setLandmarkFilter(opt.id));
      chip.setAttribute('data-landmark-filter', opt.id);
      chip.setAttribute('aria-pressed', opt.id === 'all' ? 'true' : 'false');
      landmarkFilterBtns.set(opt.id, chip);
      lmChipsGroup.appendChild(chip);
    }

    landmarkSearchEl = doc.createElement('input');
    landmarkSearchEl.type = 'search';
    landmarkSearchEl.className = 'aw-atlas-search-input';
    landmarkSearchEl.setAttribute('role', 'searchbox');
    landmarkSearchEl.setAttribute('data-atlas-search', 'landmarks');
    landmarkSearchEl.setAttribute('aria-label', 'Search landmarks');
    landmarkSearchEl.placeholder = 'Search peaks, coasts, structures, strips…';
    landmarkSearchEl.addEventListener('input', () =>
      setLandmarkQuery(landmarkSearchEl?.value ?? ''),
    );

    landmarkCountEl = doc.createElement('span');
    landmarkCountEl.className = 'aw-atlas-count';
    landmarkCountEl.setAttribute('data-atlas-landmark-count', 'true');
    landmarkCountEl.setAttribute('role', 'status');
    landmarkCountEl.setAttribute('aria-live', 'polite');
    addChildren(lmFilterBar, lmChipsGroup, landmarkSearchEl, landmarkCountEl);

    landmarkListEl = doc.createElement('div');
    landmarkListEl.className = 'aw-atlas-list';
    landmarkListEl.setAttribute('data-atlas-landmarks-list', 'true');
    addChildren(lmSec, lmTitle, lmFilterBar, landmarkListEl);

    const featSec = doc.createElement('section');
    featSec.className = 'aw-atlas-section';
    const featTitle = doc.createElement('h3');
    featTitle.className = 'aw-atlas-section-title';
    featTitle.textContent = 'Featured Worlds';
    featuredGridEl = doc.createElement('div');
    featuredGridEl.className = 'aw-atlas-grid';
    addChildren(featSec, featTitle, featuredGridEl);

    const bmSec = doc.createElement('section');
    bmSec.className = 'aw-atlas-section';
    const bmTitle = doc.createElement('h3');
    bmTitle.className = 'aw-atlas-section-title';
    bmTitle.textContent = `Personal Bookmarks (max ${RING_ATLAS_MAX_BOOKMARKS})`;

    const saveRow = doc.createElement('div');
    saveRow.className = 'aw-atlas-row';
    labelInputEl = doc.createElement('input');
    labelInputEl.type = 'text';
    labelInputEl.className = 'aw-atlas-input';
    labelInputEl.placeholder = 'Bookmark label (e.g. Dawn Overlook)';
    labelInputEl.setAttribute('aria-label', 'Bookmark label');
    addChildren(
      saveRow,
      labelInputEl,
      mkBtn('Save Current View', 'aw-atlas-btn aw-atlas-btn-primary', () => saveCurrentBookmark()),
    );

    bookmarkListEl = doc.createElement('div');
    bookmarkListEl.className = 'aw-atlas-list';

    const ioSec = doc.createElement('section');
    ioSec.className = 'aw-atlas-section';
    const ioTitle = doc.createElement('h3');
    ioTitle.className = 'aw-atlas-section-title';
    ioTitle.textContent = 'Export / Import JSON';
    jsonAreaEl = doc.createElement('textarea');
    jsonAreaEl.className = 'aw-atlas-textarea';
    jsonAreaEl.setAttribute('aria-label', 'Bookmarks JSON');
    jsonAreaEl.placeholder = 'Exported JSON appears here, or paste JSON to import...';

    const ioBtns = doc.createElement('div');
    ioBtns.className = 'aw-atlas-row';
    addChildren(
      ioBtns,
      mkBtn('Export JSON', 'aw-atlas-btn', () => {
        const payload = exportJson();
        if (jsonAreaEl) jsonAreaEl.value = payload;
        void copyText(payload).then((ok) =>
          setNotice(ok ? 'Exported & copied bookmarks JSON.' : 'Exported bookmarks JSON below.'),
        );
      }),
      mkBtn('Import JSON', 'aw-atlas-btn', () => importJson(jsonAreaEl?.value ?? '')),
    );
    addChildren(ioSec, ioTitle, jsonAreaEl, ioBtns);

    statusLineEl = doc.createElement('div');
    statusLineEl.className = 'aw-atlas-status';
    statusLineEl.setAttribute('aria-live', 'polite');

    addChildren(bmSec, bmTitle, saveRow, bookmarkListEl);
    journeyCtrl = attachAtlasJourneySection({
      doc,
      app,
      storage: opts.storage,
      isOpen: () => dialogOpen && !stopped,
      getSpec: () => activeSpec,
      getAddress: () =>
        app.address ?? { ring: ringKey, overrides: {}, flags: [...(app.flags ?? [])] },
      getRingKey: () => ringKey,
      getPathKind: () => pathKind,
      getBookmarks: () => bookmarks,
      getPose: () => {
        const p = readPose();
        return { pos: fromAbsS(p.s, activeCircM(), p.u, p.h), mode: p.mode };
      },
      getSelectedTarget: () => selectedTarget,
      setTargetMarker: (t) => {
        selectedTarget = t;
      },
      renderMap,
      setNotice,
      copyText,
      getAvailabilityOverride: opts.journeyAvailability,
      envFactory: opts.journeyEnvFactory,
      yieldStep: opts.journeyYieldStep,
    });
    addChildren(
      dialogEl,
      head,
      mapSec,
      journeyCtrl.element,
      lmSec,
      featSec,
      bmSec,
      ioSec,
      statusLineEl,
    );

    dialogEl.addEventListener('keydown', onDialogKeyDown);
    dialogEl.addEventListener('click', onDialogClick);
    dialogEl.addEventListener('cancel', onDialogCancel);
    dialogEl.addEventListener('close', onDialogClose);

    const mountTarget = doc.body ?? doc.documentElement;
    if (triggerBtn) mountTarget?.appendChild(triggerBtn);
    mountTarget?.appendChild(dialogEl);
    renderHeaderBadges();
    renderLandmarks();
    renderMap();
    renderFeatured();
    renderBookmarks();
  }

  const onWindowKeyDown = (ev: Event): void => {
    if (stopped) return;
    const keyEv = ev as KeyboardEvent;
    if ((keyEv.code === 'Escape' || keyEv.key === 'Escape') && dialogOpen) {
      if (!shouldCloseRingAtlasOnEscape(keyEv, doc, dialogEl)) return;
      keyEv.preventDefault?.();
      keyEv.stopPropagation?.();
      setOpen(false);
      return;
    }
    if (!shouldToggleRingAtlas(keyEv, doc, dialogEl)) return;
    keyEv.preventDefault?.();
    toggleOpen();
  };
  // Capture phase ensures Escape closes the dialog before packages/input/capture.ts intercepts it.
  safeCall(() => win?.addEventListener?.('keydown', onWindowKeyDown, true));
  const onOpenAtlas = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    toggleOpen();
  };
  safeCall(() => doc?.addEventListener?.('arcward:open-ring-atlas', onOpenAtlas));

  const onStorage = (ev: Event): void => {
    if (stopped) return;
    const se = ev as StorageEvent;
    let targetStorage = opts.storage;
    if (targetStorage === undefined) {
      try {
        targetStorage = win?.localStorage ?? null;
      } catch {
        targetStorage = null;
      }
    }
    if (se.storageArea != null && targetStorage != null && se.storageArea !== targetStorage) return;
    if (se.key !== null && se.key !== RING_ATLAS_STORAGE_KEY) return;
    bookmarks = readStoredBookmarks(opts.storage);
    renderBookmarks();
    emitStatus();
  };
  safeCall(() => win?.addEventListener?.('storage', onStorage));

  const offPopstate = installSpaPopstateSync(app, win);
  let offRing: (() => void) | undefined;
  try {
    offRing = app.onRingChange?.((next) => {
      if (stopped) return;
      activeSpec = next?.spec ?? activeSpec;
      ringKey = sanitizeRingSlug(next?.spec?.name, ringKey);
      pathKind = detectAtlasPathKind(resolvePathname());
      selectedTarget = null;
      journeyCtrl?.onRingSwitched();
      renderHeaderBadges();
      renderLandmarks();
      renderMap();
      renderFeatured();
      emitStatus();
    });
  } catch {
    offRing = undefined;
  }

  emitStatus();

  return {
    get open(): boolean {
      return dialogOpen && !stopped;
    },
    get journey(): AtlasJourneyController | null {
      return journeyCtrl;
    },
    setOpen,
    toggleOpen,
    getBookmarks: () => [...bookmarks],
    saveCurrentBookmark,
    deleteBookmark,
    teleportToCoord,
    recenterOnExplorer,
    getCurrentCoordShareUrl,
    getLandmarks,
    setLandmarkFilter,
    setLandmarkQuery,
    copyPinLink,
    exportJson,
    importJson,
    status: getStatus,
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (dialogOpen && dialogEl) {
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) dialogEl.close();
          else dialogEl.removeAttribute('open');
        } catch {
          // Ignore close errors during teardown.
        }
      }
      dialogOpen = false;
      safeCall(offPopstate);
      safeCall(offRing);
      safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
      safeCall(() => doc?.removeEventListener?.('arcward:open-ring-atlas', onOpenAtlas));
      safeCall(() => win?.removeEventListener?.('storage', onStorage));
      safeCall(() => dialogEl?.removeEventListener?.('keydown', onDialogKeyDown));
      safeCall(() => dialogEl?.removeEventListener?.('click', onDialogClick));
      safeCall(() => dialogEl?.removeEventListener?.('cancel', onDialogCancel));
      safeCall(() => dialogEl?.removeEventListener?.('close', onDialogClose));
      safeCall(() => journeyCtrl?.stop());
      safeCall(() => triggerBtn?.remove?.());
      safeCall(() => dialogEl?.remove?.());
      journeyCtrl = null;
      triggerBtn = null;
      dialogEl = null;
      genBadgeEl = null;
      habitatBadgeEl = null;
      mapSvgEl = null;
      mapLegendEl = null;
      mapSectorSummaryEl = null;
      mapReadoutEl = null;
      landmarkFilterBtns.clear();
      landmarkSearchEl = null;
      landmarkCountEl = null;
      landmarkListEl = null;
      featuredGridEl = null;
      bookmarkListEl = null;
      labelInputEl = null;
      jsonAreaEl = null;
      statusLineEl = null;
      safeCall(releaseStyle);
      releaseStyle = null;
    },
  };
}
