// Lazy-loaded `?flags=fast-travel` Scenic Waypoint Warp & Express Transit controller (#331, #2219).
// Zero-overlap left-center pill (`left: 14px; top: 50%`), native centered `<dialog>`,
// deterministic nearby scenic scanner (lazy `@arcward/worldgen`), smooth 1.2s swoop-warp
// (`prefers-reduced-motion` instant snap), per-ring `localStorage` bookmarks, collision-free
// `Alt+Shift+2`, capture-phase `Escape`, WCAG 2.2 AA, zero `innerHTML`, and idempotent `stop()`.
import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import {
  isCleanViewActive,
  isEditableKeyTarget,
  type KeyboardGuardDocumentLike,
  shouldHandlePanelEscape,
} from '../keyboard-guards.ts';
import {
  type ArrivalProfileId,
  addFastTravelBookmark,
  applyArrivalProfile,
  buildBookmarkShareUrl,
  buildGeneratorCuratedDestinations,
  buildOneillAxisVistaShortcut,
  buildOneillLandStripShortcuts,
  buildOnlineRelayDestination,
  buildShelterBeaconDestination,
  computeSwoopPose,
  FAST_TRAVEL_ARRIVAL_PROFILES,
  FAST_TRAVEL_BEACON_EVENT,
  FAST_TRAVEL_CATEGORIES,
  FAST_TRAVEL_MAX_BREADCRUMB,
  FAST_TRAVEL_RELAY_EVENT,
  FAST_TRAVEL_SWOOP_DURATION_MS,
  type FastTravelBookmark,
  type FastTravelCategoryId,
  type FastTravelHistoryEntry,
  type FastTravelMode,
  type FastTravelPose,
  filterCuratedCatalogDestinations,
  filterFastTravelDestinations,
  formatDistanceM,
  getArrivalProfile,
  getFastTravelGeneratorMeta,
  guardOneillWarpTarget,
  type HeightSampler,
  loadFastTravelBookmarks,
  type ParsedWarpImport,
  parseFastTravelImport,
  pushWarpHistory,
  removeFastTravelBookmark,
  type ScenicDestination,
  saveFastTravelBookmarks,
  scanScenicDestinations,
  shouldToggleFastTravelKey,
} from './model.ts';

const STYLE_ID = 'aw-fast-travel-styles';
const styleRefCounts = new WeakMap<Document, number>();

export interface FastTravelWarpOptions {
  readonly applyProfile?: boolean;
  readonly recordHistory?: boolean;
}

export interface FastTravelController {
  readonly open: boolean;
  readonly swooping: boolean;
  readonly arrivalProfile: ArrivalProfileId;
  readonly category: FastTravelCategoryId;
  readonly searchQuery: string;
  readonly destinations: readonly ScenicDestination[];
  readonly curatedDestinations: readonly ScenicDestination[];
  readonly stripShortcuts: readonly ScenicDestination[];
  readonly axisVistaShortcut: ScenicDestination | null;
  readonly liveDestinations: readonly ScenicDestination[];
  readonly history: readonly FastTravelHistoryEntry[];
  readonly bookmarks: readonly FastTravelBookmark[];
  setOpen(next: boolean): void;
  setArrivalProfile(profile: ArrivalProfileId): void;
  setCategory(category: FastTravelCategoryId): void;
  setSearchQuery(query: string): void;
  refreshDestinations(): Promise<readonly ScenicDestination[]>;
  warpTo(target: FastTravelPose, label?: string, opts?: FastTravelWarpOptions): void;
  importAndWarp(rawInput: string): ParsedWarpImport | null;
  warpBack(): boolean;
  jumpBackTo(historyId: string): boolean;
  cancelWarp(): void;
  copyCurrentCoords(): void;
  saveCurrentBookmark(name?: string): FastTravelBookmark | null;
  deleteBookmark(id: string): void;
  stop(): void;
}

export interface AttachFastTravelOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly nowMs?: () => number;
  readonly reducedMotion?: boolean;
  readonly swoopDurationMs?: number;
  readonly sampleHeightM?: HeightSampler;
  readonly copyText?: (text: string) => Promise<void> | void;
}

export const FAST_TRAVEL_CSS = `
.aw-ft-host {
  position: fixed;
  left: 14px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 26;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
}
html.aw-clean .aw-ft-host,
body.aw-clean .aw-ft-host,
.aw-clean .aw-ft-host,
body:has(.aw-ui.aw-clean) .aw-ft-host,
html.aw-clean dialog.aw-ft-dialog,
body.aw-clean dialog.aw-ft-dialog,
.aw-clean dialog.aw-ft-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-ft-dialog {
  display: none;
}
.aw-ft-pill {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.45);
  background: rgba(11, 18, 32, 0.92);
  color: #f0f6fc;
  font: 600 13px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-ft-pill:hover,
.aw-ft-btn:hover,
.aw-ft-chip:hover,
.aw-ft-crumb:hover {
  background: rgba(24, 42, 74, 0.96);
  border-color: rgba(125, 211, 252, 0.82);
}
.aw-ft-pill:focus-visible,
.aw-ft-btn:focus-visible,
.aw-ft-chip:focus-visible,
.aw-ft-crumb:focus-visible,
.aw-ft-input:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-ft-kbd {
  font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  background: rgba(56, 189, 248, 0.16);
  border: 1px solid rgba(125, 211, 252, 0.35);
  border-radius: 5px;
  padding: 2px 5px;
}
.aw-ft-dialog {
  box-sizing: border-box;
  overscroll-behavior: contain;
  width: min(560px, calc(100vw - 28px));
  max-width: calc(100vw - 20px);
  max-height: min(620px, calc(100dvh - 110px));
  margin: auto;
  padding: 0;
  border-radius: 14px;
  border: 1px solid rgba(125, 211, 252, 0.48);
  background: rgba(10, 16, 28, 0.96);
  color: #f0f6fc;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
  overflow-y: auto;
}
:where(body:has(.aw-oneill-pill:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-first-light:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-live-presence:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-mcpc-trigger:not([hidden]))) .aw-ft-dialog {
  max-height: min(540px, calc(100dvh - 240px));
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-live-presence:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-first-light:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden]))) .aw-ft-dialog,
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ft-dialog,
:where(body:has(.aw-toast.aw-show)) .aw-ft-dialog {
  max-height: min(500px, calc(100dvh - 340px));
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-ft-dialog {
  max-height: min(470px, calc(100dvh - 380px));
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-ft-dialog {
  max-height: min(430px, calc(100dvh - 430px));
}
.aw-ft-surface {
  box-sizing: border-box;
  padding: 16px;
}
.aw-ft-dialog::backdrop {
  background: rgba(4, 8, 16, 0.64);
  backdrop-filter: blur(4px);
}
.aw-ft-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}
.aw-ft-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-ft-sub {
  margin: 2px 0 0;
  font-size: 12px;
  color: #cbd5e1;
}
.aw-ft-section-title {
  margin: 12px 0 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #93c5fd;
}
.aw-ft-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 8px;
}
.aw-ft-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(148, 197, 255, 0.24);
  background: rgba(16, 26, 44, 0.88);
}
.aw-ft-card-label {
  font-size: 13px;
  font-weight: 700;
  color: #f8fafc;
  overflow-wrap: anywhere;
}
.aw-ft-card-meta {
  font-size: 12px;
  color: #cbd5e1;
  overflow-wrap: anywhere;
}
.aw-ft-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.aw-ft-btn {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.36);
  background: rgba(20, 34, 58, 0.92);
  color: #f0f6fc;
  border-radius: 8px;
  min-height: 30px;
  padding: 4px 10px;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-ft-btn-primary {
  background: rgba(14, 116, 144, 0.72);
  border-color: rgba(125, 211, 252, 0.72);
  color: #ffffff;
}
.aw-ft-btn-danger {
  border-color: rgba(248, 113, 113, 0.55);
  color: #fecaca;
}
.aw-ft-btn[aria-pressed="true"] {
  background: rgba(14, 116, 144, 0.84);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-ft-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.aw-ft-section[hidden] {
  display: none;
}
.aw-ft-profiles {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-ft-form {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-ft-input {
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
  min-height: 32px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(148, 197, 255, 0.36);
  background: rgba(8, 14, 24, 0.92);
  color: #f8fafc;
  font: 13px/1.2 system-ui, -apple-system, sans-serif;
}
.aw-ft-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-ft-bm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid rgba(148, 197, 255, 0.22);
  background: rgba(15, 24, 40, 0.85);
}
.aw-ft-status {
  margin: 12px 0 0;
  min-height: 18px;
  font-size: 12px;
  color: #bae6fd;
  overflow-wrap: anywhere;
}
.aw-ft-progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid rgba(125, 211, 252, 0.62);
  background: rgba(8, 22, 38, 0.94);
  color: #f0f9ff;
  font-size: 12px;
}
.aw-ft-progress[hidden] {
  display: none;
}
.aw-ft-breadcrumb {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
  padding: 7px 10px;
  border-radius: 9px;
  border: 1px solid rgba(125, 211, 252, 0.28);
  background: rgba(15, 24, 42, 0.88);
}
.aw-ft-breadcrumb[hidden] {
  display: none;
}
.aw-ft-crumb-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #93c5fd;
}
.aw-ft-crumb {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.42);
  background: rgba(20, 34, 58, 0.92);
  color: #f0f6fc;
  border-radius: 999px;
  min-height: 26px;
  padding: 3px 10px;
  font: 600 11px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-ft-filter-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 10px 0 6px;
}
.aw-ft-search-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.aw-ft-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.aw-ft-chip {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.34);
  background: rgba(18, 30, 52, 0.92);
  color: #e2e8f0;
  border-radius: 999px;
  min-height: 28px;
  padding: 4px 10px;
  font: 600 12px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-ft-chip[aria-pressed="true"] {
  background: #075985;
  border-color: #7ee7ff;
  color: #f8fafc;
}
.aw-ft-filter-count {
  font-size: 12px;
  color: #cbd5e1;
}
@media (max-width: 600px) {
  .aw-ft-host {
    left: 8px;
    max-width: calc(100vw - 16px);
  }
  .aw-ft-pill {
    min-height: 36px;
    padding: 6px 10px;
    font-size: 12px;
  }
  .aw-ft-dialog {
    width: calc(100vw - 20px);
    max-width: calc(100vw - 20px);
  }
  .aw-ft-surface {
    padding: 12px;
  }
  .aw-ft-grid {
    grid-template-columns: 1fr;
  }
  .aw-ft-form {
    flex-wrap: wrap;
  }
  .aw-ft-btn,
  .aw-ft-chip,
  .aw-ft-crumb {
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ft-pill,
  .aw-ft-btn,
  .aw-ft-chip,
  .aw-ft-crumb {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ft-dialog,
  .aw-ft-card,
  .aw-ft-bm,
  .aw-ft-progress,
  .aw-ft-breadcrumb,
  .aw-ft-kbd {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ft-input,
  .aw-ft-input:focus-visible {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border-color: FieldText;
  }
  .aw-ft-pill,
  .aw-ft-pill:hover,
  .aw-ft-pill:focus-visible,
  .aw-ft-btn,
  .aw-ft-btn:hover,
  .aw-ft-btn:focus-visible,
  .aw-ft-btn-danger,
  .aw-ft-btn-danger:hover,
  .aw-ft-btn-danger:focus-visible,
  .aw-ft-chip,
  .aw-ft-chip:hover,
  .aw-ft-chip:focus-visible,
  .aw-ft-crumb,
  .aw-ft-crumb:hover,
  .aw-ft-crumb:focus-visible {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-ft-btn:disabled,
  .aw-ft-chip:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ft-title,
  .aw-ft-sub,
  .aw-ft-section-title,
  .aw-ft-crumb-label,
  .aw-ft-filter-count,
  .aw-ft-card-label,
  .aw-ft-card-meta,
  .aw-ft-status {
    color: CanvasText;
  }
  .aw-ft-btn-primary,
  .aw-ft-btn-primary:hover,
  .aw-ft-btn-primary:focus-visible,
  .aw-ft-btn[aria-pressed="true"],
  .aw-ft-btn[aria-pressed="true"]:hover,
  .aw-ft-btn[aria-pressed="true"]:focus-visible,
  .aw-ft-chip[aria-pressed="true"],
  .aw-ft-chip[aria-pressed="true"]:hover,
  .aw-ft-chip[aria-pressed="true"]:focus-visible {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ft-pill:focus-visible,
  .aw-ft-btn:focus-visible,
  .aw-ft-chip:focus-visible,
  .aw-ft-crumb:focus-visible,
  .aw-ft-input:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

function ensureStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = FAST_TRAVEL_CSS;
  doc.head?.appendChild(style);
}

function releaseStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  if (count <= 0) return;
  if (count === 1) {
    styleRefCounts.delete(doc);
    if (typeof doc.getElementById === 'function') {
      doc.getElementById(STYLE_ID)?.remove();
    }
  } else {
    styleRefCounts.set(doc, count - 1);
  }
}

function ringBookmarkKey(spec: RingSpec | undefined): string {
  if (!spec) return 'default';
  return `${spec.name || 'ring'}:${String(spec.seed ?? 0n)}:${spec.ends ?? 'rim'}:${spec.generator ?? 'ring-v1'}`;
}

function hasOtherOpenDialog(doc: Document, self: HTMLDialogElement | null): boolean {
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

function hasOtherAriaModal(doc: Document, self: HTMLDialogElement | null): boolean {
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

/** Attaches the `?flags=fast-travel` Scenic Waypoint Warp & Express Transit controller. */
export function attachFastTravel(
  app: App,
  opts: AttachFastTravelOptions = {},
): FastTravelController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const storage =
    opts.storage !== undefined
      ? opts.storage
      : (() => {
          try {
            return win?.localStorage ?? null;
          } catch {
            return null;
          }
        })();
  const nowMs = opts.nowMs ?? (() => performance.now());
  const swoopDurationMs = Math.max(0, opts.swoopDurationMs ?? FAST_TRAVEL_SWOOP_DURATION_MS);

  let stopped = false;
  let open = false;
  let swooping = false;
  let swoopRafId: number | null = null;
  let arrivalProfile: ArrivalProfileId = 'walk';
  let category: FastTravelCategoryId = 'all';
  let searchQuery = '';
  let destinations: readonly ScenicDestination[] = [];
  let curatedDestinations: readonly ScenicDestination[] = [];
  let stripShortcuts: readonly ScenicDestination[] = [];
  let axisVistaShortcut: ScenicDestination | null = null;
  let liveShelterBeacon: ScenicDestination | null = null;
  const liveOnlineRelays = new Map<string, ScenicDestination>();
  let history: readonly FastTravelHistoryEntry[] = [];
  let lastArrivalLabel = 'Starting Spot';
  let bookmarks: readonly FastTravelBookmark[] = loadFastTravelBookmarks(
    storage,
    ringBookmarkKey(app?.spec),
  );
  let lastViewPose: FastTravelPose = {
    pos: { ts0: 0, s: 0, u: 0, h: 12 },
    look: [0, 0],
    mode: 'walk',
  };

  let cachedSamplerKey = '';
  let cachedSampler: HeightSampler | null = opts.sampleHeightM ?? null;

  const isReducedMotion = (): boolean => {
    if (opts.reducedMotion !== undefined) return opts.reducedMotion;
    try {
      return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  };

  const readOriginPose = (): FastTravelPose => {
    try {
      const cur = app.readCurrentView?.();
      if (cur?.pos) {
        lastViewPose = {
          pos: { ...cur.pos },
          look: [cur.look[0], cur.look[1]],
          mode: cur.mode === 'fly' ? 'fly' : 'walk',
        };
      }
    } catch {
      // Fall back to last observed pose.
    }
    return lastViewPose;
  };

  const resolveHeightSampler = async (spec: RingSpec): Promise<HeightSampler> => {
    if (opts.sampleHeightM) return opts.sampleHeightM;
    const key = `${ringBookmarkKey(spec)}:${spec.circumferenceM}:${spec.widthM}:${spec.bands ?? 1}`;
    if (cachedSampler && cachedSamplerKey === key) return cachedSampler;
    try {
      const wg = await import('@arcward/worldgen');
      const ctx = wg.ringContext(spec);
      const sampler: HeightSampler = (ts0, s, u) => wg.heightAt(ctx, ts0, s, u);
      cachedSamplerKey = key;
      cachedSampler = sampler;
      return sampler;
    } catch {
      return () => 0;
    }
  };

  let hostEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let dialogEl: HTMLDialogElement | null = null;
  let backBtn: HTMLButtonElement | null = null;
  let breadcrumbEl: HTMLDivElement | null = null;
  let searchInputEl: HTMLInputElement | null = null;
  let clearSearchBtn: HTMLButtonElement | null = null;
  let filterCountEl: HTMLSpanElement | null = null;
  let stripSectionEl: HTMLDivElement | null = null;
  let stripGrid: HTMLDivElement | null = null;
  let liveSectionEl: HTMLDivElement | null = null;
  let liveGrid: HTMLDivElement | null = null;
  let curatedSectionEl: HTMLDivElement | null = null;
  let curatedHeadingEl: HTMLHeadingElement | null = null;
  let curatedGrid: HTMLDivElement | null = null;
  let scenicGrid: HTMLDivElement | null = null;
  let importInput: HTMLInputElement | null = null;
  let historySectionEl: HTMLDivElement | null = null;
  let historyList: HTMLDivElement | null = null;
  let bookmarkList: HTMLDivElement | null = null;
  let nameInput: HTMLInputElement | null = null;
  let statusEl: HTMLParagraphElement | null = null;
  let progressEl: HTMLDivElement | null = null;
  let progressTextEl: HTMLSpanElement | null = null;
  const arrivalButtons = new Map<ArrivalProfileId, HTMLButtonElement>();
  const categoryButtons = new Map<FastTravelCategoryId, HTMLButtonElement>();

  const setStatus = (msg: string): void => {
    if (statusEl) statusEl.textContent = msg;
  };

  const cancelWarp = (): void => {
    if (swoopRafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(swoopRafId);
    }
    swoopRafId = null;
    if (swooping) {
      swooping = false;
      if (progressEl) progressEl.hidden = true;
      setStatus('Warp cancelled.');
    }
  };

  const applySimPose = (pose: FastTravelPose, setFinalMode: boolean): void => {
    if (stopped) return;
    if (setFinalMode) {
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: pose.mode });
    }
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: pose.pos,
      look: [pose.look[0], pose.look[1]],
    });
    lastViewPose = pose;
  };

  const copyPoseLink = (
    pose: Pick<FastTravelPose, 'pos' | 'mode' | 'look'>,
    label: string,
  ): void => {
    const spec = app?.spec;
    const C = spec?.circumferenceM ?? 262_144;
    const pathname = win?.location?.pathname ?? '/r/amber-hollow';
    const ringName = spec?.name ?? app?.address?.ring ?? 'amber-hollow';
    const url = buildBookmarkShareUrl(pathname, ringName, pose, spec ?? C, {
      overrides: app?.address?.overrides,
      flags: app?.address?.flags,
      gen: app?.address?.gen,
    });
    const copyFn =
      opts.copyText ??
      (async (txt: string) => {
        await globalThis.navigator?.clipboard?.writeText(txt);
      });
    void Promise.resolve(copyFn(url)).then(
      () => setStatus(`Copied link for "${label}": ${url}`),
      () => setStatus(`Share path for "${label}": ${url}`),
    );
  };

  const copyCurrentCoords = (): void => {
    if (stopped) return;
    copyPoseLink(readOriginPose(), 'current coordinates');
  };

  const syncArrivalButtons = (): void => {
    for (const [id, btn] of arrivalButtons) {
      btn.setAttribute('aria-pressed', id === arrivalProfile ? 'true' : 'false');
    }
  };

  const setArrivalProfile = (profile: ArrivalProfileId): void => {
    if (stopped) return;
    arrivalProfile = profile;
    syncArrivalButtons();
    const meta = getArrivalProfile(profile);
    setStatus(`Arrival altitude set to ${meta.label}.`);
  };

  const syncCategoryButtons = (): void => {
    for (const [id, btn] of categoryButtons) {
      btn.setAttribute('aria-pressed', id === category ? 'true' : 'false');
    }
  };

  const syncFilterCount = (shownCurated: number, shownNearby: number): void => {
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
  };

  const recomputeCuratedAndRender = (): void => {
    const spec = app?.spec;
    if (spec) {
      const origin = readOriginPose().pos;
      const sampler = cachedSampler ?? (() => 0);
      curatedDestinations =
        category === 'all' && !searchQuery.trim()
          ? buildGeneratorCuratedDestinations(spec, origin, sampler)
          : filterCuratedCatalogDestinations(spec, origin, sampler, category, searchQuery);
    }
    renderCuratedDestinations();
    renderDestinations();
  };

  const setCategory = (next: FastTravelCategoryId): void => {
    if (stopped) return;
    category = next;
    syncCategoryButtons();
    recomputeCuratedAndRender();
  };

  const setSearchQuery = (next: string): void => {
    if (stopped) return;
    searchQuery = next;
    if (searchInputEl && searchInputEl.value !== next) {
      searchInputEl.value = next;
    }
    if (clearSearchBtn) {
      clearSearchBtn.disabled = next.trim().length === 0;
    }
    recomputeCuratedAndRender();
  };

  const renderCuratedDestinations = (): void => {
    if (!curatedSectionEl || !curatedGrid || !doc) return;
    while (curatedGrid.firstChild) curatedGrid.removeChild(curatedGrid.firstChild);
    const hasFilter = category !== 'all' || searchQuery.trim().length > 0;
    if (curatedDestinations.length === 0 && !hasFilter) {
      curatedSectionEl.hidden = true;
      return;
    }
    curatedSectionEl.hidden = false;
    if (curatedHeadingEl) {
      const genId = app?.spec?.generator ?? 'ring-v1';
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
      const card = doc.createElement('div');
      card.className = 'aw-ft-card';
      card.dataset.kind = dest.kind;
      card.dataset.curatedId = dest.id;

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
      goBtn.textContent = dest.mode === 'fly' ? 'Warp (Fly)' : 'Warp';
      goBtn.addEventListener('click', () => {
        warpTo({ pos: dest.pos, look: dest.look, mode: dest.mode }, dest.label, {
          applyProfile: arrivalProfile !== 'walk',
        });
      });
      actions.appendChild(goBtn);

      card.append(info, actions);
      curatedGrid.appendChild(card);
    }
  };

  const getLiveDestinations = (): readonly ScenicDestination[] => {
    const out: ScenicDestination[] = [];
    if (liveShelterBeacon) out.push(liveShelterBeacon);
    for (const relay of liveOnlineRelays.values()) out.push(relay);
    return out;
  };

  const renderLiveDestinations = (): void => {
    if (!liveSectionEl || !liveGrid || !doc) return;
    while (liveGrid.firstChild) liveGrid.removeChild(liveGrid.firstChild);
    const live = getLiveDestinations();
    if (live.length === 0) {
      liveSectionEl.hidden = true;
      return;
    }
    liveSectionEl.hidden = false;
    for (const dest of live) {
      const card = doc.createElement('div');
      card.className = 'aw-ft-card';
      card.dataset.kind = dest.kind;
      card.dataset.liveId = dest.id;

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
      goBtn.dataset.action =
        dest.kind === 'shelter-beacon' ? 'warp-shelter-beacon' : 'warp-online-relay';
      goBtn.textContent = dest.mode === 'fly' ? 'Warp (Fly)' : 'Warp';
      goBtn.addEventListener('click', () => {
        warpTo({ pos: dest.pos, look: dest.look, mode: dest.mode }, dest.label, {
          applyProfile: arrivalProfile !== 'walk',
        });
      });
      actions.appendChild(goBtn);

      card.append(info, actions);
      liveGrid.appendChild(card);
    }
  };

  const renderStripShortcuts = (): void => {
    if (!stripSectionEl || !stripGrid || !doc) return;
    while (stripGrid.firstChild) stripGrid.removeChild(stripGrid.firstChild);
    if (stripShortcuts.length === 0 && !axisVistaShortcut) {
      stripSectionEl.hidden = true;
      return;
    }
    stripSectionEl.hidden = false;
    for (const dest of stripShortcuts) {
      const card = doc.createElement('div');
      card.className = 'aw-ft-card';
      card.dataset.kind = dest.kind;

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
      goBtn.textContent = 'Warp';
      goBtn.addEventListener('click', () => {
        warpTo({ pos: dest.pos, look: dest.look, mode: dest.mode }, dest.label, {
          applyProfile: true,
        });
      });
      actions.appendChild(goBtn);

      card.append(info, actions);
      stripGrid.appendChild(card);
    }
    if (axisVistaShortcut) {
      const vista = axisVistaShortcut;
      const card = doc.createElement('div');
      card.className = 'aw-ft-card';
      card.dataset.kind = vista.kind;
      card.dataset.oneillAxisVista = 'true';

      const info = doc.createElement('div');
      const lbl = doc.createElement('div');
      lbl.className = 'aw-ft-card-label';
      lbl.textContent = vista.label;
      const meta = doc.createElement('div');
      meta.className = 'aw-ft-card-meta';
      meta.textContent = vista.subtitle;
      info.append(lbl, meta);

      const actions = doc.createElement('div');
      actions.className = 'aw-ft-row';
      const goBtn = doc.createElement('button');
      goBtn.type = 'button';
      goBtn.className = 'aw-ft-btn aw-ft-btn-primary';
      goBtn.dataset.action = 'warp-axis-vista';
      goBtn.textContent = 'Warp (Fly)';
      goBtn.addEventListener('click', () => {
        warpTo({ pos: vista.pos, look: vista.look, mode: vista.mode }, vista.label, {
          applyProfile: false,
        });
      });
      actions.appendChild(goBtn);

      card.append(info, actions);
      stripGrid.appendChild(card);
    }
  };

  const renderBreadcrumb = (): void => {
    if (!breadcrumbEl || !doc) return;
    while (breadcrumbEl.firstChild) breadcrumbEl.removeChild(breadcrumbEl.firstChild);
    const recent = history.slice(0, FAST_TRAVEL_MAX_BREADCRUMB);
    if (recent.length === 0) {
      breadcrumbEl.hidden = true;
      return;
    }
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
      crumb.addEventListener('click', () => {
        jumpBackTo(entry.id);
      });
      breadcrumbEl.appendChild(crumb);
    }
  };

  const renderHistory = (): void => {
    if (backBtn) {
      backBtn.disabled = history.length === 0;
    }
    renderBreadcrumb();
    if (!historySectionEl || !historyList || !doc) return;
    while (historyList.firstChild) historyList.removeChild(historyList.firstChild);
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
        warpTo({ pos: entry.pos, look: entry.look, mode: entry.mode }, entry.label, {
          applyProfile: false,
          recordHistory: true,
        });
      });

      const copyBtn = doc.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'aw-ft-btn';
      copyBtn.textContent = 'Copy Link';
      copyBtn.addEventListener('click', () => {
        copyPoseLink(entry, entry.label);
      });

      btns.append(returnBtn, copyBtn);
      row.append(info, btns);
      historyList.appendChild(row);
    }
  };

  const warpTo = (
    target: FastTravelPose,
    label = 'destination',
    warpOpts: FastTravelWarpOptions = {},
  ): void => {
    if (stopped || !app?.spec) return;
    cancelWarp();
    const spec = app.spec;
    const from = readOriginPose();
    const sampler = cachedSampler ?? (() => 0);

    if (warpOpts.recordHistory !== false) {
      history = pushWarpHistory(history, lastArrivalLabel, from, spec.circumferenceM, nowMs());
      renderHistory();
    }

    const guarded = guardOneillWarpTarget(target, spec, sampler);
    const shouldApplyProfile =
      warpOpts.applyProfile === undefined ? arrivalProfile !== 'walk' : warpOpts.applyProfile;
    const finalTarget = shouldApplyProfile
      ? applyArrivalProfile(guarded.pose, arrivalProfile, spec, guarded.groundH, true)
      : guarded.pose;

    const nudgeNote = guarded.nudgedFromWindow
      ? ` (nudged from glass Window Strip onto Land Strip ${guarded.stripNumber}/${guarded.totalLandStrips})`
      : '';
    lastArrivalLabel = label;

    const instant = isReducedMotion() || swoopDurationMs <= 0 || !win?.requestAnimationFrame;

    if (instant) {
      applySimPose(finalTarget, true);
      setStatus(
        `Arrived at ${label} (${finalTarget.mode}, ${Math.round(finalTarget.pos.h)} m)${nudgeNote}.`,
      );
      setOpen(false);
      return;
    }

    swooping = true;
    const startMs = nowMs();
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    if (progressEl && progressTextEl) {
      progressTextEl.textContent = `Warping to ${label}...`;
      progressEl.hidden = false;
    }
    setStatus(`Swooping to ${label}${nudgeNote}...`);
    setOpen(false);

    const step = () => {
      if (stopped || !swooping) return;
      const elapsed = Math.max(0, nowMs() - startMs);
      const t01 = Math.min(1, elapsed / swoopDurationMs);
      const approxPos = computeSwoopPose(from, finalTarget, t01, spec, 0, false).pos;
      const groundH = sampler(approxPos.ts0, approxPos.s, approxPos.u);
      const pose = computeSwoopPose(from, finalTarget, t01, spec, groundH, false);
      if (t01 >= 1) {
        swooping = false;
        swoopRafId = null;
        if (progressEl) progressEl.hidden = true;
        applySimPose(finalTarget, true);
        setStatus(
          `Arrived at ${label} (${finalTarget.mode}, ${Math.round(finalTarget.pos.h)} m)${nudgeNote}.`,
        );
        return;
      }
      applySimPose(pose, false);
      swoopRafId = win.requestAnimationFrame(step);
    };
    swoopRafId = win.requestAnimationFrame(step);
  };

  const importAndWarp = (rawInput: string): ParsedWarpImport | null => {
    if (stopped || !app?.spec) return null;
    const sampler = cachedSampler ?? (() => 0);
    const parsed = parseFastTravelImport(rawInput, app.spec, sampler);
    if (!parsed.ok) {
      setStatus(parsed.error);
      return null;
    }
    const { result } = parsed;
    if (importInput) importInput.value = '';
    warpTo(result.pose, result.label, {
      applyProfile: false,
      recordHistory: true,
    });
    const notes: string[] = [];
    if (result.nudgedFromWindow) {
      notes.push(
        `nudged from glass Window Strip onto Land Strip ${result.stripNumber}/${result.totalLandStrips}`,
      );
    }
    if (result.clampedCeiling) {
      notes.push('clamped to 0.85 R cylinder ceiling');
    }
    if (notes.length > 0) {
      setStatus(
        `Imported ${result.label} (${result.pose.mode}, ${Math.round(result.pose.pos.h)} m — ${notes.join('; ')}).`,
      );
    }
    return result;
  };

  const warpBack = (): boolean => {
    if (stopped || history.length === 0) return false;
    const [prev, ...rest] = history;
    if (!prev) return false;
    history = rest;
    renderHistory();
    warpTo({ pos: prev.pos, look: prev.look, mode: prev.mode }, prev.label, {
      applyProfile: false,
      recordHistory: false,
    });
    return true;
  };

  const jumpBackTo = (historyId: string): boolean => {
    if (stopped || !historyId) return false;
    const idx = history.findIndex((h) => h.id === historyId);
    if (idx < 0) return false;
    const targetEntry = history[idx];
    if (!targetEntry) return false;
    history = [...history.slice(0, idx), ...history.slice(idx + 1)];
    renderHistory();
    warpTo(
      { pos: targetEntry.pos, look: targetEntry.look, mode: targetEntry.mode },
      targetEntry.label,
      { applyProfile: false, recordHistory: true },
    );
    return true;
  };

  const renderDestinations = (): void => {
    if (!scenicGrid || !doc) return;
    while (scenicGrid.firstChild) scenicGrid.removeChild(scenicGrid.firstChild);
    const visible = filterFastTravelDestinations(destinations, searchQuery);
    syncFilterCount(curatedDestinations.length, visible.length);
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
      const card = doc.createElement('div');
      card.className = 'aw-ft-card';
      card.dataset.kind = dest.kind;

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
      goBtn.textContent = dest.mode === 'fly' ? 'Warp (Fly)' : 'Warp';
      goBtn.addEventListener('click', () => {
        warpTo({ pos: dest.pos, look: dest.look, mode: dest.mode }, dest.label, {
          applyProfile: dest.kind !== 'axial-core',
        });
      });
      actions.appendChild(goBtn);

      card.append(info, actions);
      scenicGrid.appendChild(card);
    }
  };

  const renderBookmarks = (): void => {
    if (!bookmarkList || !doc) return;
    while (bookmarkList.firstChild) bookmarkList.removeChild(bookmarkList.firstChild);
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
        warpTo({ pos: bm.pos, look: bm.look, mode: bm.mode }, bm.name);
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
          opts.copyText ??
          (async (txt: string) => {
            await globalThis.navigator?.clipboard?.writeText(txt);
          });
        void Promise.resolve(copyFn(url)).then(
          () => setStatus(`Copied link for "${bm.name}": ${url}`),
          () => setStatus(`Share path for "${bm.name}": ${url}`),
        );
      });

      const delBtn = doc.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'aw-ft-btn aw-ft-btn-danger';
      delBtn.textContent = 'Delete';
      delBtn.setAttribute('aria-label', `Delete bookmark ${bm.name}`);
      delBtn.addEventListener('click', () => {
        deleteBookmark(bm.id);
      });

      btns.append(jumpBtn, copyBtn, delBtn);
      row.append(info, btns);
      bookmarkList.appendChild(row);
    }
  };

  const refreshDestinations = async (): Promise<readonly ScenicDestination[]> => {
    if (stopped || !app?.spec) return [];
    const spec = app.spec;
    const origin = readOriginPose().pos;
    const sampler = await resolveHeightSampler(spec);
    if (stopped) return [];
    destinations = scanScenicDestinations(spec, origin, sampler);
    curatedDestinations =
      category === 'all' && !searchQuery.trim()
        ? buildGeneratorCuratedDestinations(spec, origin, sampler)
        : filterCuratedCatalogDestinations(spec, origin, sampler, category, searchQuery);
    stripShortcuts = buildOneillLandStripShortcuts(spec, origin, sampler);
    axisVistaShortcut = buildOneillAxisVistaShortcut(spec, origin, sampler);
    renderStripShortcuts();
    renderCuratedDestinations();
    renderDestinations();
    setStatus(
      `Found ${destinations.length} scenic waypoints & ${curatedDestinations.length} curated stops (${formatDistanceM(destinations[0]?.distanceM ?? 0)} nearest).`,
    );
    return destinations;
  };

  const saveCurrentBookmark = (rawName?: string): FastTravelBookmark | null => {
    if (stopped || !app?.spec) return null;
    const key = ringBookmarkKey(app.spec);
    const pose = readOriginPose();
    const next = addFastTravelBookmark(
      bookmarks,
      key,
      rawName ?? nameInput?.value ?? '',
      pose,
      app.spec.circumferenceM,
      nowMs(),
    );
    bookmarks = next;
    saveFastTravelBookmarks(storage, key, bookmarks);
    if (nameInput) nameInput.value = '';
    renderBookmarks();
    const created = bookmarks[0] ?? null;
    if (created) setStatus(`Saved bookmark "${created.name}".`);
    return created;
  };

  const deleteBookmark = (id: string): void => {
    if (stopped || !app?.spec) return;
    const key = ringBookmarkKey(app.spec);
    bookmarks = removeFastTravelBookmark(bookmarks, id);
    saveFastTravelBookmarks(storage, key, bookmarks);
    renderBookmarks();
    setStatus('Bookmark deleted.');
  };

  const focusPillIfVisible = (): void => {
    if (!pillBtn || isCleanViewActive(doc)) return;
    try {
      pillBtn.focus?.();
    } catch {
      // Ignore focus errors on minimal DOM stubs.
    }
  };

  let closedByNativeEvent = false;

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const isDomOpen = Boolean(dialogEl?.open || dialogEl?.hasAttribute?.('open'));
    if (open === next && (!dialogEl || isDomOpen === next)) return;
    open = next;
    pillBtn?.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (dialogEl) {
      if (next) {
        if (typeof dialogEl.showModal === 'function') {
          try {
            if (!dialogEl.open) dialogEl.showModal();
          } catch {
            dialogEl.setAttribute('open', '');
          }
        } else {
          dialogEl.setAttribute('open', '');
        }
        void refreshDestinations();
      } else {
        closedByNativeEvent = false;
        if (typeof dialogEl.close === 'function' && dialogEl.open) {
          dialogEl.close();
        } else {
          dialogEl.removeAttribute('open');
        }
        if (!closedByNativeEvent) {
          focusPillIfVisible();
        }
      }
    } else if (next) {
      void refreshDestinations();
    }
  };

  // Delegate document view excluding our own open `<dialog>` so shared `shouldHandlePanelEscape`
  // still yields to OTHER open `<dialog>` / `[aria-modal="true"]:not([hidden])` overlays and Clean View.
  const escapeGuardDoc: KeyboardGuardDocumentLike | undefined = doc
    ? {
        get activeElement() {
          return doc.activeElement;
        },
        get documentElement() {
          return doc.documentElement;
        },
        querySelector(selector: string) {
          if (selector === 'dialog[open]') {
            return hasOtherOpenDialog(doc, dialogEl) ? {} : null;
          }
          if (selector === '[aria-modal="true"]:not([hidden])') {
            return hasOtherAriaModal(doc, dialogEl) ? {} : null;
          }
          return typeof doc.querySelector === 'function' ? doc.querySelector(selector) : null;
        },
      }
    : undefined;

  // Build accessible DOM when running in a document environment.
  const onDialogClick = (e: MouseEvent) => {
    if (!dialogEl || e.target !== dialogEl) return;
    if (typeof dialogEl.getBoundingClientRect === 'function') {
      try {
        const rect = dialogEl.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) {
          const inside =
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom;
          if (inside) return;
        }
      } catch {
        // Fall through on minimal DOM stubs.
      }
    }
    setOpen(false);
  };
  const onDialogCancel = (e: Event) => {
    e.preventDefault();
    setOpen(false);
  };
  const onDialogClose = () => {
    if (stopped) return;
    closedByNativeEvent = true;
    open = false;
    pillBtn?.setAttribute('aria-expanded', 'false');
    focusPillIfVisible();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (stopped) return;
    const isCurrentlyOpen = open || Boolean(dialogEl?.open || dialogEl?.hasAttribute?.('open'));
    if (isCurrentlyOpen && (e.code === 'Escape' || e.key === 'Escape')) {
      if (!shouldHandlePanelEscape(e, escapeGuardDoc)) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      return;
    }
    if (isEditableKeyTarget(e, doc)) return;
    if (isCleanViewActive(doc)) return;
    if (doc && (hasOtherOpenDialog(doc, dialogEl) || hasOtherAriaModal(doc, dialogEl))) return;
    if (shouldToggleFastTravelKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(!isCurrentlyOpen);
    }
  };

  if (doc?.body && typeof doc.createElement === 'function') {
    ensureStyles(doc);
    const host = doc.createElement('div');
    host.className = 'aw-ft-host';
    host.dataset.flag = 'fast-travel';

    const pill = doc.createElement('button');
    pill.type = 'button';
    pill.className = 'aw-ft-pill';
    pill.setAttribute('aria-haspopup', 'dialog');
    pill.setAttribute('aria-expanded', 'false');
    pill.setAttribute('aria-label', 'Scenic Waypoint Warp (Alt+Shift+2)');
    const pillLbl = doc.createElement('span');
    pillLbl.textContent = 'Warp';
    const kbd = doc.createElement('span');
    kbd.className = 'aw-ft-kbd';
    kbd.textContent = 'Alt+Shift+2';
    pill.append(pillLbl, kbd);
    pill.addEventListener('click', () => setOpen(!open));

    const progress = doc.createElement('div');
    progress.className = 'aw-ft-progress';
    progress.hidden = true;
    const pText = doc.createElement('span');
    pText.textContent = 'Warping...';
    const cancelBtn = doc.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'aw-ft-btn aw-ft-btn-danger';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => cancelWarp());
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
    sub.textContent = 'Nearby terrain landmarks, express hops & personal bookmarks (Alt+Shift+2)';
    headLeft.append(title, sub);

    const headRight = doc.createElement('div');
    headRight.className = 'aw-ft-row';
    const backActionBtn = doc.createElement('button');
    backActionBtn.type = 'button';
    backActionBtn.className = 'aw-ft-btn';
    backActionBtn.dataset.action = 'warp-back';
    backActionBtn.textContent = 'Back';
    backActionBtn.disabled = true;
    backActionBtn.addEventListener('click', () => {
      warpBack();
    });
    const copyCoordsBtn = doc.createElement('button');
    copyCoordsBtn.type = 'button';
    copyCoordsBtn.className = 'aw-ft-btn';
    copyCoordsBtn.dataset.action = 'copy-coords';
    copyCoordsBtn.textContent = 'Copy Coords';
    copyCoordsBtn.addEventListener('click', () => {
      copyCurrentCoords();
    });
    const rescanBtn = doc.createElement('button');
    rescanBtn.type = 'button';
    rescanBtn.className = 'aw-ft-btn';
    rescanBtn.textContent = 'Rescan';
    rescanBtn.addEventListener('click', () => {
      void refreshDestinations();
    });
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-ft-btn';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => setOpen(false));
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
    searchInput.addEventListener('input', () => {
      setSearchQuery(searchInput.value);
    });
    const clearBtn = doc.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'aw-ft-btn';
    clearBtn.dataset.action = 'clear-search';
    clearBtn.textContent = 'Clear';
    clearBtn.disabled = true;
    clearBtn.addEventListener('click', () => {
      setSearchQuery('');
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
      chip.setAttribute('aria-pressed', cat.id === category ? 'true' : 'false');
      chip.textContent = cat.label;
      chip.addEventListener('click', () => setCategory(cat.id));
      categoryButtons.set(cat.id, chip);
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
      btn.setAttribute('aria-pressed', profile.id === arrivalProfile ? 'true' : 'false');
      btn.textContent = profile.label;
      btn.addEventListener('click', () => setArrivalProfile(profile.id));
      arrivalButtons.set(profile.id, btn);
      arrivalRow.appendChild(btn);
    }

    const liveSection = doc.createElement('div');
    liveSection.className = 'aw-ft-section';
    liveSection.dataset.ftSection = 'live-beacons';
    liveSection.hidden = true;
    const liveHeading = doc.createElement('h3');
    liveHeading.className = 'aw-ft-section-title';
    liveHeading.textContent = 'Live Beacons & Online Relays';
    const liveGridEl = doc.createElement('div');
    liveGridEl.className = 'aw-ft-grid';
    liveSection.append(liveHeading, liveGridEl);

    const stripSection = doc.createElement('div');
    stripSection.className = 'aw-ft-section';
    stripSection.dataset.ftSection = 'oneill-strips';
    stripSection.hidden = true;
    const stripHeading = doc.createElement('h3');
    stripHeading.className = 'aw-ft-section-title';
    stripHeading.textContent = 'O’Neill Land Strip Shortcuts';
    const stripGridEl = doc.createElement('div');
    stripGridEl.className = 'aw-ft-grid';
    stripSection.append(stripHeading, stripGridEl);

    const curatedSection = doc.createElement('div');
    curatedSection.className = 'aw-ft-section';
    curatedSection.dataset.ftSection = 'curated';
    curatedSection.hidden = true;
    const curatedHeading = doc.createElement('h3');
    curatedHeading.className = 'aw-ft-section-title';
    curatedHeading.textContent = 'Curated Generator Destinations';
    const curatedGridEl = doc.createElement('div');
    curatedGridEl.className = 'aw-ft-grid';
    curatedSection.append(curatedHeading, curatedGridEl);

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
      importAndWarp(importInputEl.value);
    });
    importSection.append(importHeading, importForm);

    const historySection = doc.createElement('div');
    historySection.className = 'aw-ft-section';
    historySection.dataset.ftSection = 'history';
    historySection.hidden = true;
    const historyHeading = doc.createElement('h3');
    historyHeading.className = 'aw-ft-section-title';
    historyHeading.textContent = 'Recent Warp History';
    const historyListEl = doc.createElement('div');
    historyListEl.className = 'aw-ft-list';
    historySection.append(historyHeading, historyListEl);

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
      saveCurrentBookmark(input.value);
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
      liveSection,
      stripSection,
      curatedSection,
      scenicHeading,
      grid,
      importSection,
      historySection,
      bmHeading,
      form,
      list,
      status,
    );
    dialog.appendChild(surface);
    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('cancel', onDialogCancel);
    dialog.addEventListener('close', onDialogClose);

    doc.body.append(host, dialog);
    hostEl = host;
    pillBtn = pill;
    dialogEl = dialog;
    backBtn = backActionBtn;
    breadcrumbEl = breadcrumb;
    searchInputEl = searchInput;
    clearSearchBtn = clearBtn;
    filterCountEl = countSpan;
    stripSectionEl = stripSection;
    stripGrid = stripGridEl;
    liveSectionEl = liveSection;
    liveGrid = liveGridEl;
    curatedSectionEl = curatedSection;
    curatedHeadingEl = curatedHeading;
    curatedGrid = curatedGridEl;
    scenicGrid = grid;
    importInput = importInputEl;
    historySectionEl = historySection;
    historyList = historyListEl;
    bookmarkList = list;
    nameInput = input;
    statusEl = status;
    progressEl = progress;
    progressTextEl = pText;
    renderLiveDestinations();
    renderStripShortcuts();
    renderCuratedDestinations();
    renderDestinations();
    renderHistory();
    renderBookmarks();
  }

  const seenSignalEvents = new WeakSet<Event>();
  const onBeaconDeployed = (ev: Event): void => {
    if (stopped || seenSignalEvents.has(ev)) return;
    seenSignalEvents.add(ev);
    const spec = app?.spec;
    if (!spec) return;
    const dest = buildShelterBeaconDestination(
      (ev as CustomEvent<unknown>).detail,
      spec,
      readOriginPose().pos,
      cachedSampler ?? (() => 0),
    );
    if (!dest) return;
    liveShelterBeacon = dest;
    renderLiveDestinations();
    setStatus(`${dest.label} ready in Fast Travel.`);
  };

  const onRelayRepaired = (ev: Event): void => {
    if (stopped || seenSignalEvents.has(ev)) return;
    seenSignalEvents.add(ev);
    const spec = app?.spec;
    if (!spec) return;
    const dest = buildOnlineRelayDestination(
      (ev as CustomEvent<unknown>).detail,
      spec,
      readOriginPose().pos,
      cachedSampler ?? (() => 0),
    );
    if (!dest) return;
    liveOnlineRelays.set(dest.id, dest);
    renderLiveDestinations();
    setStatus(`${dest.label} ready in Fast Travel.`);
  };

  win?.addEventListener?.('keydown', onKeyDown, true);
  doc?.addEventListener?.(FAST_TRAVEL_BEACON_EVENT, onBeaconDeployed, { passive: true });
  win?.addEventListener?.(FAST_TRAVEL_BEACON_EVENT, onBeaconDeployed, { passive: true });
  doc?.addEventListener?.(FAST_TRAVEL_RELAY_EVENT, onRelayRepaired, { passive: true });
  win?.addEventListener?.(FAST_TRAVEL_RELAY_EVENT, onRelayRepaired, { passive: true });

  const offView = app.sim?.on?.('view', (m) => {
    if (stopped || !m || typeof m !== 'object') return;
    if (m.pos && Array.isArray(m.look)) {
      lastViewPose = {
        pos: { ...m.pos },
        look: [m.look[0] as number, m.look[1] as number],
        mode: (m.mode === 'fly' ? 'fly' : 'walk') as FastTravelMode,
      };
    }
  });

  const offRing = app.onRingChange?.(() => {
    if (stopped) return;
    cancelWarp();
    cachedSamplerKey = '';
    if (!opts.sampleHeightM) cachedSampler = null;
    bookmarks = loadFastTravelBookmarks(storage, ringBookmarkKey(app?.spec));
    destinations = [];
    curatedDestinations = [];
    stripShortcuts = [];
    axisVistaShortcut = null;
    liveShelterBeacon = null;
    liveOnlineRelays.clear();
    history = [];
    lastArrivalLabel = 'Starting Spot';
    renderLiveDestinations();
    renderStripShortcuts();
    renderCuratedDestinations();
    renderDestinations();
    renderHistory();
    renderBookmarks();
    if (open) void refreshDestinations();
  });

  return {
    get open() {
      return open;
    },
    get swooping() {
      return swooping;
    },
    get arrivalProfile() {
      return arrivalProfile;
    },
    get category() {
      return category;
    },
    get searchQuery() {
      return searchQuery;
    },
    get destinations() {
      return destinations;
    },
    get curatedDestinations() {
      return curatedDestinations;
    },
    get stripShortcuts() {
      return stripShortcuts;
    },
    get axisVistaShortcut() {
      return axisVistaShortcut;
    },
    get liveDestinations() {
      return getLiveDestinations();
    },
    get history() {
      return history;
    },
    get bookmarks() {
      return bookmarks;
    },
    setOpen,
    setArrivalProfile,
    setCategory,
    setSearchQuery,
    refreshDestinations,
    warpTo,
    importAndWarp,
    warpBack,
    jumpBackTo,
    cancelWarp,
    copyCurrentCoords,
    saveCurrentBookmark,
    deleteBookmark,
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
      cancelWarp();
      win?.removeEventListener?.('keydown', onKeyDown, true);
      doc?.removeEventListener?.(FAST_TRAVEL_BEACON_EVENT, onBeaconDeployed);
      win?.removeEventListener?.(FAST_TRAVEL_BEACON_EVENT, onBeaconDeployed);
      doc?.removeEventListener?.(FAST_TRAVEL_RELAY_EVENT, onRelayRepaired);
      win?.removeEventListener?.(FAST_TRAVEL_RELAY_EVENT, onRelayRepaired);
      try {
        offView?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        offRing?.();
      } catch {
        // Ignore teardown errors.
      }
      if (pillBtn) {
        try {
          pillBtn.setAttribute('aria-expanded', 'false');
        } catch {
          // Ignore stub DOM cleanup errors.
        }
      }
      try {
        const active = doc?.activeElement as HTMLElement | null | undefined;
        if (active && (dialogEl?.contains?.(active) || hostEl?.contains?.(active))) {
          active.blur?.();
        }
      } catch {
        // Ignore focus cleanup errors on stub documents.
      }
      if (dialogEl) {
        dialogEl.removeEventListener('click', onDialogClick);
        dialogEl.removeEventListener('cancel', onDialogCancel);
        dialogEl.removeEventListener('close', onDialogClose);
        if (typeof dialogEl.close === 'function' && dialogEl.open) {
          dialogEl.close();
        }
        dialogEl.remove();
        dialogEl = null;
      }
      hostEl?.remove();
      hostEl = null;
      pillBtn = null;
      backBtn = null;
      breadcrumbEl = null;
      searchInputEl = null;
      clearSearchBtn = null;
      filterCountEl = null;
      stripSectionEl = null;
      stripGrid = null;
      liveSectionEl = null;
      liveGrid = null;
      curatedSectionEl = null;
      curatedHeadingEl = null;
      curatedGrid = null;
      scenicGrid = null;
      importInput = null;
      historySectionEl = null;
      historyList = null;
      bookmarkList = null;
      nameInput = null;
      statusEl = null;
      progressEl = null;
      progressTextEl = null;
      arrivalButtons.clear();
      categoryButtons.clear();
      curatedDestinations = [];
      stripShortcuts = [];
      axisVistaShortcut = null;
      liveShelterBeacon = null;
      liveOnlineRelays.clear();
      history = [];
      if (doc) releaseStyles(doc);
    },
  };
}
