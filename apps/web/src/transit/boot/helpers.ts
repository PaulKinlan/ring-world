import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  getTransitLayout,
  type RingContext,
  type TransitRoute,
  type TransitStation,
} from '@arcward/worldgen';
import type { App } from '../../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../../keyboard-guards.ts';
import type { TransitAudioCreator } from '../audio.ts';
import type {
  TransitFlickerSample,
  TransitRidePanelDetail,
  UiTransitDirection,
  UiTransitStation,
} from '../contract.ts';
import type {
  TransitRelayRestoreResult,
  WebTransitCorridorContext,
  WebTransitRelayStage,
  WebTransitTimetableSample,
} from '../relay-bridge.ts';
import type { TransitRideRenderTelemetry } from '../render-bridge.ts';

const NO_ACTIVE_DOC = { activeElement: null } as const;

/** Collision-free keyboard shortcut toggling the Transit Network selector `<dialog>`. */
export const TRANSIT_HOTKEY_CODE = 'KeyZ';
/** Idle proximity discovery & preview cadence (10 Hz). */
export const TRANSIT_POLL_MS = 100;
/** Smooth compressed-ride telemetry & camera interpolation cadence (20 Hz). */
export const TRANSIT_RIDE_STEP_MS = 50;

export const MIN_QUERY_RADIUS_M = 80_000;
export const LOCAL_TRUNK_SCAN_RADIUS_M = 512;
export const RESCAN_MOVE_THRESHOLD_M = 48;
export const MAX_UI_STATIONS = 24;
export const MAX_TRANSIT_STATION_ID_CHARS = 128;

export type TransitRenderBridgePayload = TransitRideRenderTelemetry;

export type TransitAppHandle = Pick<
  App,
  'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange' | 'exitPointerLock'
> &
  Partial<Pick<App, 'sim' | 'flags'>>;

export interface TransitBootHandle {
  /** Stops timers/listeners, clears any active render telemetry, and hides the dormant HUD. */
  stop(): void;
  /** Manually advances discovery/ride simulation by `dtS` seconds (useful for deterministic tests). */
  tick(dtS: number): void;
  /** Returns the most recently dispatched `TransitRidePanelDetail` snapshot. */
  getSnapshot(): TransitRidePanelDetail;
  /** Restores/advances a transit relay hub (`damaged -> salvaged -> online`), boosting speed & headway. */
  restoreRelay(stationId?: string, stage?: WebTransitRelayStage): TransitRelayRestoreResult;
  /** Returns the current M5 relay stage for `stationId`. */
  getRelayStage(stationId: string): WebTransitRelayStage;
  /** Returns the latest zero-allocation live corridor timetable sample for the active origin station. */
  getTimetable(): Readonly<WebTransitTimetableSample> | null;
  /** Returns the latest zero-allocation corridor biome flavor & O'Neill Option B land-strip context. */
  getCorridorContext(): Readonly<WebTransitCorridorContext> | null;
}

export interface AttachTransitBootOptions {
  readonly doc?: Document;
  readonly win?: Window;
  /** Dedicated `MessagePort` transferred into the render worker (`configure` hook). */
  readonly renderPort?: MessagePort | null;
  /** Overrides polling timer interval in ms (`0` disables background interval timers in unit tests). */
  readonly intervalMs?: number;
  /** When `true`, disables automatic initial trunk survey at spawn so only close proximity unlocks. */
  readonly strictProximityOnly?: boolean;
  /** Test/runtime hook receiving active GPU speed-line telemetry or `null` when idle. */
  readonly onRenderTelemetry?: (payload: TransitRenderBridgePayload | null) => void;
  /** Optional wall-clock override (ms) used for delta-time steps when timer ticks fire. */
  readonly nowMs?: () => number;
  /** Enables Web Audio acoustics; defaults to `true` when `window.AudioContext` exists. */
  readonly enableAudio?: boolean;
  /** Optional test hook overriding `new AudioContext()` creation. */
  readonly createAudioContext?: () => BaseAudioContext | null;
  /** Optional test hook overriding `@arcward/audio` `startTransitAudio`. */
  readonly createAudioHandle?: TransitAudioCreator;
  /** Defers distant trunk station materialization incrementally across frames so flag boot stays < 50 ms. */
  readonly progressiveTrunkScan?: boolean;
}

export interface ActiveRideState {
  readonly route: TransitRoute;
  readonly from: TransitStation;
  readonly to: TransitStation;
  readonly direction: UiTransitDirection;
  readonly isRimExpress: boolean;
  readonly preRideMode: 'walk' | 'fly';
  readonly totalDurationS: number;
  readonly visualSpeedMps: number;
  elapsedS: number;
}

export interface TransitUiRefs {
  stripEl: HTMLDivElement | null;
  stripTitleEl: HTMLSpanElement | null;
  stripProfileEl: HTMLSpanElement | null;
  stripAnchorEl: HTMLSpanElement | null;
  stripRelayEl: HTMLSpanElement | null;
}

export interface TransitBootState {
  activeSpec: RingSpec | undefined;
  stopped: boolean;
  openDialog: boolean;
  ctx: RingContext | null;
  lastScanPos: RingPos | null;
  cachedNearby: readonly TransitStation[];
  cachedUiStations: readonly UiTransitStation[];
  stationListDirty: boolean;
  readonly discoveredIds: Set<string>;
  readonly discoveredStations: Map<string, TransitStation>;
  readonly repairedKeys: Set<string>;
  readonly relayStages: Map<string, WebTransitRelayStage>;
  currentStationId: string | undefined;
  selectedStationId: string | undefined;
  statusMessage: string | undefined;
  ride: ActiveRideState | null;
  lastSnapshot: TransitRidePanelDetail;
  readonly timetableScratch: WebTransitTimetableSample;
  hasTimetable: boolean;
  readonly corridorScratch: WebTransitCorridorContext;
  hasCorridorContext: boolean;
  readonly ridePosScratch: RingPos;
  readonly rideLookScratch: { yaw: number; pitch: number };
  readonly flickerScratch: TransitFlickerSample;
  lastEffectiveG: number;
  lastWeightless: boolean;
  progressiveTrunkPending: boolean;
  progressiveGen: number;
  progressiveQueue: string[];
}

function stripTransitControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out;
}

export function sanitizeTransitStationId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = stripTransitControlChars(raw).trim();
  if (clean.length === 0 || clean.length > MAX_TRANSIT_STATION_ID_CHARS) return undefined;
  return clean;
}

/** Overflow-safe wrapped absolute arc coordinate in `[0, circ)` (finite even at `ts0 = 1e305`). */
export function wrapTransitPosAbsS(pos: Readonly<RingPos>, circ: number): number {
  const safeCirc = Number.isFinite(circ) && circ > 0 ? circ : 1e6;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = safeCirc / TILE_BASE_M;
  const tsPart =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? floorMod(ts0, tilesPerRing) * TILE_BASE_M
      : 0;
  const wrapped = floorMod(tsPart + floorMod(s, safeCirc), safeCirc);
  return wrapped === 0 ? 0 : wrapped;
}

/** Overflow-safe shortest signed arc delta `b - a` across seams and non-quantized rings. */
export function safeTransitDeltaS(
  a: Readonly<RingPos>,
  b: Readonly<RingPos>,
  circ: number,
): number {
  const safeCirc = Number.isFinite(circ) && circ > 0 ? circ : 1e6;
  if (
    Number.isFinite(a.ts0) &&
    Number.isFinite(a.s) &&
    Number.isFinite(b.ts0) &&
    Number.isFinite(b.s) &&
    Math.abs(a.ts0) < 1e12 &&
    Math.abs(b.ts0) < 1e12
  ) {
    try {
      const exact = deltaPosS(a, b, safeCirc);
      if (Number.isFinite(exact)) return exact === 0 ? 0 : exact;
    } catch {
      // Fall back to modular wrap on non-quantized cylinder circumferences.
    }
  }
  const sa = wrapTransitPosAbsS(a, safeCirc);
  const sb = wrapTransitPosAbsS(b, safeCirc);
  let d = floorMod(sb - sa, safeCirc);
  if (d > safeCirc * 0.5) d -= safeCirc;
  return d === 0 ? 0 : d;
}

export function buildTrunkCandidateIds(c: RingContext, pos: RingPos, radiusM: number): string[] {
  const layout = getTransitLayout(c);
  const circ = c.spec.circumferenceM;
  const centreS = wrapTransitPosAbsS(pos, circ);
  const maxProbePadM = Math.min(256, layout.cellSpanS * 0.25);
  const sSearchM = radiusM + layout.cellSpanS * 0.25 + maxProbePadM;
  const fullSweep = sSearchM * 2 >= circ;
  const colsSpan = fullSweep
    ? layout.cellsS
    : Math.min(layout.cellsS, Math.ceil((sSearchM * 2) / layout.cellSpanS) + 2);
  const startCol = fullSweep ? 0 : Math.floor((centreS - sSearchM) / layout.cellSpanS);
  const ids: string[] = [];
  for (let r = 0; r < layout.rowCount; r++) {
    const baseU = layout.rowBaseU[r] ?? 0;
    const jU = (layout.rowJitterU[r] ?? 0) + maxProbePadM;
    if (pos.u < baseU - jU - radiusM || pos.u > baseU + jU + radiusM) continue;
    const cu = layout.cellU[r] ?? 0;
    for (let k = 0; k < colsSpan; k++) {
      const rawCol = startCol + k;
      const col = ((rawCol % layout.cellsS) + layout.cellsS) % layout.cellsS;
      ids.push(`st:${col}:${cu}`);
    }
  }
  return ids;
}

export function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function posDistance3dM(circ: number, a: Readonly<RingPos>, b: Readonly<RingPos>): number {
  const ds = safeTransitDeltaS(a, b, circ);
  const du = a.u - b.u;
  const dh = a.h - b.h;
  return Math.hypot(ds, du, dh);
}

export function isReducedMotionPreferred(win: Pick<Window, 'matchMedia'> | undefined): boolean {
  try {
    return win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  } catch {
    return false;
  }
}

function isTransitCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc !== 'object') return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors on incomplete stub documents.
  }
  try {
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors on incomplete stub documents.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
      if (doc.querySelector('.aw-clean') !== null) return true;
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
  }
  return false;
}

function hasForeignModalOverlay(doc: Document, ownDialog: Element | null): boolean {
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const openDialogs = doc.querySelectorAll('dialog[open]');
      for (let i = 0; i < openDialogs.length; i++) {
        const dlg = openDialogs[i];
        if (dlg && dlg !== ownDialog) return true;
      }
      const ariaModals = doc.querySelectorAll('[aria-modal="true"]:not([hidden])');
      for (let i = 0; i < ariaModals.length; i++) {
        const modal = ariaModals[i];
        if (!modal || modal === ownDialog) continue;
        if (ownDialog && typeof ownDialog.contains === 'function' && ownDialog.contains(modal)) {
          continue;
        }
        return true;
      }
      return false;
    } catch {
      // Fall back to querySelector on stub documents.
    }
  }
  if (typeof doc.querySelector === 'function') {
    try {
      const ariaModalOpen = doc.querySelector('[aria-modal="true"]:not([hidden])') !== null;
      return (hasOpenModalDialog(doc) || ariaModalOpen) && !ownDialog;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Guards `KeyZ` against modifiers, key-repeat, editable text inputs, `.aw-clean` (`html`, `body`,
 * `.aw-ui`), and any unrelated modal `<dialog open>` (while allowing `KeyZ` to toggle closed
 * the transit dialog itself).
 */
export function shouldIgnoreTransitHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  if (e.code !== TRANSIT_HOTKEY_CODE) return true;
  let composedFirst: EventTarget | null = null;
  if (typeof e.composedPath === 'function') {
    try {
      composedFirst = e.composedPath()[0] ?? null;
    } catch {
      composedFirst = null;
    }
  }
  if (
    isEditableKeyTarget(e.target, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(composedFirst, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC)
  ) {
    return true;
  }
  if (isTransitCleanViewActive(doc)) return true;
  let ownDialog: Element | null = null;
  if (typeof doc.querySelector === 'function') {
    try {
      ownDialog = doc.querySelector('dialog.aw-transit-dialog[open]');
    } catch {
      ownDialog = null;
    }
  }
  if (hasForeignModalOverlay(doc, ownDialog)) {
    return true;
  }
  return false;
}

/**
 * Capture-phase `Escape` guard for closing the open Transit Network `<dialog>`.
 * Guards IME composition (`isComposing` / `keyCode === 229`), `defaultPrevented`, `repeat`,
 * modifiers, editable text inputs (`noActiveDoc` pattern), Clean View (`html`/`body`/`.aw-ui`),
 * and higher stacked modal dialogs.
 */
export function shouldCloseTransitOnEscape(
  e: KeyboardEvent,
  doc: Document,
  openDialog: boolean,
): boolean {
  if (!openDialog || !e || !doc) return false;
  if (e.key !== 'Escape' && e.code !== 'Escape') return false;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  if (isTransitCleanViewActive(doc)) return false;

  let composedFirst: EventTarget | null = null;
  if (typeof e.composedPath === 'function') {
    try {
      composedFirst = e.composedPath()[0] ?? null;
    } catch {
      composedFirst = null;
    }
  }
  if (
    isEditableKeyTarget(e.target, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(composedFirst, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC)
  ) {
    return false;
  }

  let ownDialog: Element | null = null;
  if (typeof doc.querySelector === 'function') {
    try {
      ownDialog = doc.querySelector('dialog.aw-transit-dialog[open]');
    } catch {
      ownDialog = null;
    }
  }
  if (hasForeignModalOverlay(doc, ownDialog)) return false;
  return true;
}
