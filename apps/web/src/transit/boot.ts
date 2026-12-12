// Lazy ?flags=transit Web Runtime Coordinator (`web-transit-flag`, #1355).
// Bridges `@arcward/worldgen` ring transit topology (#1262), `@arcward/sim` trajectory/unlock
// rules (#1303), dormant `@arcward/ui` Transit Network HUD (`arcward:transit-ride*`, #1322),
// and optional GPU ride telemetry callback (#1334). Zero cost when `?flags=transit` is inactive.
import {
  absS,
  deltaPosS,
  floorMod,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  findTransitRoute,
  getTransitLayout,
  type RingContext,
  stationById,
  stationsNear,
  type TransitRoute,
  type TransitStation,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { cylinderLightSourcesOn } from '../flags/cylinder-light-sources.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { yieldAnimationFrame } from '../skeleton/frame-yield.ts';
import { createTransitAudioBridge, type TransitAudioCreator } from './audio.ts';
import {
  clampShadowFlickerHz,
  computePhysicalCarriageSpeedMps,
  computeTransitDirection,
  computeTransitRidePhase,
  effectiveGravityG,
  formatStationName,
  isWeightlessRegime,
  normalizeCompressedRideS,
  RIM_DISCOVER_RADIUS_M,
  resolveEffectiveSegmentStates,
  SURFACE_DISCOVER_RADIUS_M,
  sampleCompressedRidePose,
  sampleShadowFlickerInto,
  shadowBandCountForSpec,
  TRANSIT_DEFAULT_EYE_HEIGHT_M,
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  type TransitFlickerSample,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  toSimDirection,
  transitSegmentKey,
  type UiTransitActiveRide,
  type UiTransitDirection,
  type UiTransitRoutePreview,
  type UiTransitStation,
  UNDERCROFT_DISCOVER_RADIUS_M,
  worstSegmentState,
} from './contract.ts';
import {
  resolveWebTransitGeneratorFlavor,
  TRANSIT_FLAVOR_GENERATORS,
  TRANSIT_GENERATOR_FLAVORS,
  type WebTransitGeneratorFlavor,
} from './flavor.ts';
import {
  applyRelaySpeedToRideS,
  createWebTransitCorridorContext,
  createWebTransitTimetableSample,
  defaultRelayStageForSpec,
  nextMonotonicRelayStage,
  parseRelayStage,
  resolveStationLineClass,
  sampleWebTransitCorridorContextInto,
  sampleWebTransitTimetableInto,
  snapTransitArrivalToSafeLandStrip,
  TRANSIT_RELAY_REPAIRED_EVENT,
  type TransitRelayRepairedDetail,
  type TransitRelayRestoreResult,
  WEB_TRANSIT_RELAY_FREQUENCY_BOOST,
  WEB_TRANSIT_RELAY_SPEED_BOOST,
  type WebTransitCorridorContext,
  type WebTransitRelayStage,
  type WebTransitTimetableSample,
} from './relay-bridge.ts';
import {
  createTransitRideSender,
  type TransitRideRenderTelemetry,
  type TransitRideSender,
} from './render-bridge.ts';

export {
  resolveWebTransitGeneratorFlavor,
  TRANSIT_FLAVOR_GENERATORS,
  TRANSIT_GENERATOR_FLAVORS,
  TRANSIT_RELAY_REPAIRED_EVENT,
  type TransitRelayRepairedDetail,
  type TransitRelayRestoreResult,
  type WebTransitCorridorContext,
  type WebTransitGeneratorFlavor,
  type WebTransitRelayStage,
  type WebTransitTimetableSample,
};

/** Style element id for the in-dialog Transit v3 corridor/Option-B telemetry strip. */
export const TRANSIT_V3_STYLE_ID = 'aw-transit-v3-styles';

/** Ref-counted in-dialog CSS (zero floating HUD pills, zero `!important`, full forced-colors & Clean View parity). */
export const TRANSIT_V3_CSS = `
.aw-tr-v3-strip {
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem 0.65rem;
  margin: 0 0 0.6rem;
  padding: 0.44rem 0.65rem;
  border-radius: 0.48rem;
  border: 1px solid #3c5476;
  background: #131c2e;
  color: #e6eefb;
  font-size: 0.78em;
  line-height: 1.35;
}
.aw-tr-v3-strip[hidden],
html.aw-clean .aw-tr-v3-strip,
body.aw-clean .aw-tr-v3-strip,
.aw-clean .aw-tr-v3-strip,
.aw-ui.aw-clean .aw-tr-v3-strip,
body:has(.aw-ui.aw-clean) .aw-tr-v3-strip,
html.aw-clean dialog.aw-transit-dialog,
body.aw-clean dialog.aw-transit-dialog,
.aw-clean dialog.aw-transit-dialog,
.aw-ui.aw-clean dialog.aw-transit-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-transit-dialog {
  display: none;
}
.aw-tr-v3-strip[data-glass-crossing="true"] {
  border-color: #67e8f9;
  background: #0f2536;
  color: #e9fbff;
}
.aw-tr-v3-main {
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
  min-width: 0;
}
.aw-tr-v3-title {
  font-weight: 700;
  color: #93e5ff;
}
.aw-tr-v3-profile {
  color: #cbd7ea;
}
.aw-tr-v3-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.aw-tr-v3-badge {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  padding: 0.14rem 0.48rem;
  border-radius: 999px;
  border: 1px solid #4c6487;
  background: #182338;
  color: #f4f7fc;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.aw-tr-v3-strip[data-glass-crossing="true"] .aw-tr-v3-badge[data-role="anchor"] {
  border-color: #67e8f9;
  background: #0d3b4c;
  color: #b8f3ff;
}
@media (max-width: 600px) {
  dialog.aw-transit-dialog {
    box-sizing: border-box;
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    max-height: max(220px, calc(100dvh - 32px));
    padding: 12px;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
  }
  .aw-tr-v3-strip {
    padding: 8px;
  }
  .aw-tr-v3-badge {
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
:where(body:has(.aw-live-presence:not([hidden]))) dialog.aw-transit-dialog,
:where(body:has(.aw-p-tool-dock:not([hidden]))) dialog.aw-transit-dialog {
  max-height: max(220px, calc(100dvh - 220px));
}
:where(body:has(.aw-p-tool-dock:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-transit-dialog,
:where(body:has(.aw-p-tool-dock:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-transit-dialog {
  max-height: max(220px, calc(100dvh - 300px));
}
@media (forced-colors: active) {
  .aw-tr-v3-strip,
  .aw-tr-v3-strip[data-glass-crossing="true"] {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    forced-color-adjust: auto;
  }
  .aw-tr-v3-title,
  .aw-tr-v3-profile {
    color: CanvasText;
  }
  .aw-tr-v3-badge {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    forced-color-adjust: auto;
  }
  .aw-tr-v3-strip[data-glass-crossing="true"] .aw-tr-v3-badge[data-role="anchor"] {
    background: Canvas;
    color: Highlight;
    border: 1px solid Highlight;
  }
}
`;

const transitV3StyleRefCount = new WeakMap<Document, number>();

function acquireTransitV3Styles(doc: Document): void {
  const prev = transitV3StyleRefCount.get(doc) ?? 0;
  transitV3StyleRefCount.set(doc, prev + 1);
  if (prev > 0) return;
  if (typeof doc.getElementById !== 'function' || typeof doc.createElement !== 'function') return;
  try {
    if (doc.getElementById(TRANSIT_V3_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = TRANSIT_V3_STYLE_ID;
    style.textContent = TRANSIT_V3_CSS;
    const host = doc.head ?? doc.documentElement;
    host?.appendChild?.(style);
  } catch {
    // Isolate synthetic/stub document style injection errors.
  }
}

function releaseTransitV3Styles(doc: Document): void {
  const count = transitV3StyleRefCount.get(doc) ?? 0;
  if (count <= 0) return;
  const next = count - 1;
  if (next > 0) {
    transitV3StyleRefCount.set(doc, next);
    return;
  }
  transitV3StyleRefCount.delete(doc);
  if (typeof doc.getElementById !== 'function') return;
  try {
    doc.getElementById(TRANSIT_V3_STYLE_ID)?.remove?.();
  } catch {
    // Isolate teardown errors on minimal document stubs.
  }
}

const NO_ACTIVE_DOC = { activeElement: null } as const;

/** Collision-free keyboard shortcut toggling the Transit Network selector `<dialog>`. */
export const TRANSIT_HOTKEY_CODE = 'KeyZ';
/** Idle proximity discovery & preview cadence (10 Hz). */
export const TRANSIT_POLL_MS = 100;
/** Smooth compressed-ride telemetry & camera interpolation cadence (20 Hz). */
export const TRANSIT_RIDE_STEP_MS = 50;

const MIN_QUERY_RADIUS_M = 80_000;
const LOCAL_TRUNK_SCAN_RADIUS_M = 512;
const RESCAN_MOVE_THRESHOLD_M = 48;
const MAX_UI_STATIONS = 24;
export const MAX_TRANSIT_STATION_ID_CHARS = 128;

function stripTransitControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out;
}

function sanitizeTransitStationId(raw: unknown): string | undefined {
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

function buildTrunkCandidateIds(c: RingContext, pos: RingPos, radiusM: number): string[] {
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

export type TransitRenderBridgePayload = TransitRideRenderTelemetry;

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

interface ActiveRideState {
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

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function posDistance3dM(circ: number, a: Readonly<RingPos>, b: Readonly<RingPos>): number {
  const ds = safeTransitDeltaS(a, b, circ);
  const du = a.u - b.u;
  const dh = a.h - b.h;
  return Math.hypot(ds, du, dh);
}

function isReducedMotionPreferred(win: Pick<Window, 'matchMedia'> | undefined): boolean {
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

/**
 * Attaches the lazy `?flags=transit` discovery, selector dialog (`KeyZ`), repair/board
 * action handler, compressed ride trajectory stepper, and WCAG-safe flicker bridge to `app`.
 */
export function attachTransitBoot(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange' | 'exitPointerLock'> &
    Partial<Pick<App, 'sim' | 'flags'>>,
  opts: AttachTransitBootOptions = {},
): TransitBootHandle {
  const safeOpts: AttachTransitBootOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);

  let activeSpec: RingSpec | undefined = app.spec;
  if (!activeSpec || !doc) {
    return {
      stop() {},
      tick() {},
      getSnapshot(): TransitRidePanelDetail {
        return { active: false };
      },
      restoreRelay(): TransitRelayRestoreResult {
        return {
          ok: false,
          changed: false,
          stationId: null,
          previousStage: 'damaged',
          stage: 'damaged',
          speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST.damaged,
          frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST.damaged,
        };
      },
      getRelayStage(): WebTransitRelayStage {
        return defaultRelayStageForSpec(activeSpec);
      },
      getTimetable(): Readonly<WebTransitTimetableSample> | null {
        return null;
      },
      getCorridorContext(): Readonly<WebTransitCorridorContext> | null {
        return null;
      },
    };
  }

  acquireTransitV3Styles(doc);

  let stopped = false;
  let openDialog = false;
  let ctx: RingContext | null = null;
  let lastScanPos: RingPos | null = null;
  let cachedNearby: readonly TransitStation[] = [];
  let cachedUiStations: readonly UiTransitStation[] = [];
  let stationListDirty = true;
  const discoveredIds = new Set<string>();
  const discoveredStations = new Map<string, TransitStation>();
  const repairedKeys = new Set<string>();
  const relayStages = new Map<string, WebTransitRelayStage>();
  let currentStationId: string | undefined;
  let selectedStationId: string | undefined;
  let statusMessage: string | undefined;
  let ride: ActiveRideState | null = null;
  let lastSnapshot: TransitRidePanelDetail = { active: true, openDialog: false };
  const timetableScratch = createWebTransitTimetableSample();
  let hasTimetable = false;
  const corridorScratch = createWebTransitCorridorContext();
  let hasCorridorContext = false;
  let stripEl: HTMLDivElement | null = null;
  let stripTitleEl: HTMLSpanElement | null = null;
  let stripProfileEl: HTMLSpanElement | null = null;
  let stripAnchorEl: HTMLSpanElement | null = null;
  let stripRelayEl: HTMLSpanElement | null = null;

  const ridePosScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const rideLookScratch = { yaw: 0, pitch: 0 };
  const flickerScratch: TransitFlickerSample = {
    sunVisible: 1,
    dayNightTransitionsPerS: 0,
    flickerHz: 0,
    bandPhase: 0,
    safePulseGain: 1,
    epilepsySafeClamped: false,
  };
  // `?flags=cylinder-light-sources`: the render worker picks its light fill from the page's flags once, at start, so the flicker reads them once too.
  const cylinderSources = cylinderLightSourcesOn(app);
  let lastEffectiveG = 1;
  let lastWeightless = false;

  const getCtx = (spec: RingSpec): RingContext => {
    if (!ctx || ctx.spec !== spec) {
      ctx = sharedMainRingContext(spec);
    }
    return ctx;
  };

  let progressiveTrunkPending = Boolean(safeOpts.progressiveTrunkScan);
  let progressiveGen = 0;
  let progressiveQueue: string[] = [];

  const flushProgressiveTrunkScan = (spec: RingSpec): void => {
    if (!progressiveTrunkPending) return;
    progressiveGen++;
    const c = getCtx(spec);
    for (const id of progressiveQueue) {
      stationById(c, id);
    }
    progressiveQueue = [];
    progressiveTrunkPending = false;
    lastScanPos = null;
  };

  const readPlayerPos = (): RingPos => {
    try {
      const live = app.readLiveView?.();
      if (live && isFinitePos(live.pos)) return live.pos;
    } catch {
      // Ignore transient view-read errors.
    }
    try {
      const current = app.readCurrentView?.();
      if (current && isFinitePos(current.pos)) return current.pos;
    } catch {
      // Ignore transient view-read errors.
    }
    return { ts0: 0, s: 0, u: 0, h: 12 };
  };

  const removeDialogStrip = (): void => {
    try {
      stripEl?.remove?.();
    } catch {
      // Isolate DOM removal errors on stub documents.
    }
    stripEl = null;
    stripTitleEl = null;
    stripProfileEl = null;
    stripAnchorEl = null;
    stripRelayEl = null;
  };

  const syncDialogStrip = (): void => {
    if (stopped || !hasCorridorContext || !openDialog) {
      if (stripEl) stripEl.hidden = true;
      return;
    }
    if (typeof doc.querySelector !== 'function' || typeof doc.createElement !== 'function') return;
    let dialogEl: Element | null = null;
    try {
      dialogEl = doc.querySelector('dialog.aw-transit-dialog');
    } catch {
      return;
    }
    if (!dialogEl) return;

    if (!stripEl || stripEl.parentNode !== dialogEl) {
      try {
        const root = doc.createElement('div');
        root.className = 'aw-tr-v3-strip';
        root.setAttribute('data-transit-v3-strip', 'true');
        const main = doc.createElement('div');
        main.className = 'aw-tr-v3-main';
        const title = doc.createElement('span');
        title.className = 'aw-tr-v3-title';
        const profile = doc.createElement('span');
        profile.className = 'aw-tr-v3-profile';
        main.appendChild(title);
        main.appendChild(profile);

        const badges = doc.createElement('div');
        badges.className = 'aw-tr-v3-badges';
        const anchor = doc.createElement('span');
        anchor.className = 'aw-tr-v3-badge';
        anchor.setAttribute('data-role', 'anchor');
        const relay = doc.createElement('span');
        relay.className = 'aw-tr-v3-badge';
        relay.setAttribute('data-role', 'relay');
        badges.appendChild(anchor);
        badges.appendChild(relay);

        root.appendChild(main);
        root.appendChild(badges);

        const subtitle =
          typeof dialogEl.querySelector === 'function'
            ? dialogEl.querySelector('.aw-transit-subtitle')
            : null;
        if (subtitle?.nextSibling && typeof dialogEl.insertBefore === 'function') {
          dialogEl.insertBefore(root, subtitle.nextSibling);
        } else {
          dialogEl.appendChild(root);
        }
        stripEl = root;
        stripTitleEl = title;
        stripProfileEl = profile;
        stripAnchorEl = anchor;
        stripRelayEl = relay;
      } catch {
        return;
      }
    }

    if (!stripEl || !stripTitleEl || !stripProfileEl || !stripAnchorEl || !stripRelayEl) return;
    stripEl.hidden = !openDialog;
    stripEl.setAttribute(
      'data-glass-crossing',
      corridorScratch.crossingGlassBay ? 'true' : 'false',
    );
    stripEl.setAttribute('data-generator', corridorScratch.generator);
    stripTitleEl.textContent = corridorScratch.corridorTitle;
    stripProfileEl.textContent = corridorScratch.tubeProfile;
    stripAnchorEl.textContent = corridorScratch.anchorSummary;
    const stageLabel =
      corridorScratch.relayStage === 'online'
        ? 'Online'
        : corridorScratch.relayStage === 'salvaged'
          ? 'Salvaged'
          : 'Damaged';
    const etaText = hasTimetable ? ` · Next ${Math.ceil(timetableScratch.nextDepartureEtaS)}s` : '';
    stripRelayEl.textContent = `Relay ${stageLabel} · ${corridorScratch.corridorSpeedFactor.toFixed(2)}×${etaText}`;
  };

  const dispatchPanel = (detail: TransitRidePanelDetail): void => {
    lastSnapshot = detail;
    if (typeof CustomEvent === 'function') {
      try {
        doc.dispatchEvent(new CustomEvent(TRANSIT_RIDE_EVENT, { detail }));
      } catch {
        // Isolate DOM listener throws from transit state transitions.
      }
    }
    syncDialogStrip();
  };

  const renderSender: TransitRideSender | null = safeOpts.renderPort
    ? createTransitRideSender(safeOpts.renderPort)
    : null;
  const audioBridge = createTransitAudioBridge({
    spec: activeSpec,
    doc,
    win,
    nowMs: safeOpts.nowMs,
    enableAudio: safeOpts.enableAudio,
    createAudioContext: safeOpts.createAudioContext,
    createAudioHandle: safeOpts.createAudioHandle,
  });

  const emitRenderTelemetry = (payload: TransitRenderBridgePayload | null): void => {
    try {
      safeOpts.onRenderTelemetry?.(payload);
    } catch {
      // Isolate telemetry observer errors.
    }
    if (!renderSender || !activeSpec) return;
    let rk: string;
    try {
      rk = ringKey(activeSpec);
    } catch {
      return;
    }
    if (!payload) {
      renderSender.clear(rk);
    } else {
      renderSender.send(rk, payload);
    }
  };

  const discoverStationsAround = (spec: RingSpec, pos: RingPos, force: boolean): void => {
    const c = getCtx(spec);
    const circ = spec.circumferenceM;
    if (
      !force &&
      lastScanPos &&
      posDistance3dM(circ, lastScanPos, pos) < RESCAN_MOVE_THRESHOLD_M &&
      cachedNearby.length > 0
    ) {
      return;
    }

    const layout = getTransitLayout(c);
    const fullRadiusM = Math.min(
      circ * 0.5,
      Math.max(MIN_QUERY_RADIUS_M, Math.hypot(layout.cellSpanS * 1.5, c.halfWidthM + 1000)),
    );
    const radiusM = progressiveTrunkPending
      ? Math.min(fullRadiusM, LOCAL_TRUNK_SCAN_RADIUS_M)
      : fullRadiusM;
    cachedNearby = stationsNear(c, pos, radiusM).slice(0, MAX_UI_STATIONS);
    lastScanPos = { ...pos };
    stationListDirty = true;

    // Proximity discovery across surface hubs, buried undercrofts, and rim terminals.
    let nearestStation: TransitStation | undefined;
    let nearestDistM = Infinity;
    for (const st of cachedNearby) {
      const targetPos = st.kind === 'buried-undercroft' ? st.vaultPos : st.surfacePos;
      const d = posDistance3dM(circ, pos, targetPos);
      if (d < nearestDistM) {
        nearestDistM = d;
        nearestStation = st;
      }
      const threshold =
        st.kind === 'buried-undercroft'
          ? UNDERCROFT_DISCOVER_RADIUS_M
          : st.kind === 'rim-terminal'
            ? RIM_DISCOVER_RADIUS_M
            : SURFACE_DISCOVER_RADIUS_M;
      if (d <= threshold && !discoveredIds.has(st.id)) {
        discoveredIds.add(st.id);
        discoveredStations.set(st.id, st);
        if (!force && !ride) audioBridge.onStationDiscovered(st);
        obs.event('transit.station.discovered', {
          stationId: st.id,
          kind: st.kind,
          method: st.kind === 'buried-undercroft' ? 'undercroft-breach' : 'surface-proximity',
        });
      }
    }

    // Ensure players testing `?flags=transit` at any spawn have an origin hub + starter trunk.
    if (!safeOpts.strictProximityOnly && cachedNearby.length > 0) {
      const anchor = cachedNearby.find((s) => s.accessibleFromSurface) ?? cachedNearby[0];
      if (anchor) {
        if (!currentStationId) currentStationId = anchor.id;
        discoveredIds.add(anchor.id);
        discoveredStations.set(anchor.id, anchor);
        let extraUnlocked = 0;
        for (const st of cachedNearby) {
          if (st.id === anchor.id) continue;
          if (st.kind === 'buried-undercroft') continue;
          if (!discoveredIds.has(st.id) && extraUnlocked < 4) {
            discoveredIds.add(st.id);
            discoveredStations.set(st.id, st);
            extraUnlocked++;
          }
        }
      }
    } else if (nearestStation && discoveredIds.has(nearestStation.id)) {
      currentStationId = nearestStation.id;
    }

    if (!selectedStationId || !cachedNearby.some((s) => s.id === selectedStationId)) {
      const candidate =
        cachedNearby.find((s) => s.id !== currentStationId && discoveredIds.has(s.id)) ??
        cachedNearby.find((s) => s.id !== currentStationId) ??
        cachedNearby[0];
      selectedStationId = candidate?.id;
    }
  };

  const getRelayStage = (stationId: string): WebTransitRelayStage => {
    if (!stationId) return defaultRelayStageForSpec(activeSpec);
    return relayStages.get(stationId) ?? defaultRelayStageForSpec(activeSpec);
  };

  const buildSnapshot = (spec: RingSpec, pos: RingPos): TransitRidePanelDetail => {
    const c = getCtx(spec);
    const reducedMotion = isReducedMotionPreferred(win);
    const originStation =
      (currentStationId ? stationById(c, currentStationId) : null) ??
      cachedNearby.find((s) => s.id === currentStationId) ??
      discoveredStations.get(currentStationId ?? '') ??
      cachedNearby[0] ??
      null;
    const originPos = originStation?.surfacePos ?? pos;

    if (originStation) {
      const clockS = app.readCurrentView?.()?.timeS ?? 0;
      sampleWebTransitTimetableInto(
        spec,
        originStation,
        getRelayStage(originStation.id),
        resolveStationLineClass(originStation),
        clockS,
        timetableScratch,
      );
      hasTimetable = true;
    } else {
      hasTimetable = false;
    }

    const activeRelayStage = originStation
      ? getRelayStage(originStation.id)
      : defaultRelayStageForSpec(spec);
    sampleWebTransitCorridorContextInto(
      spec,
      pos,
      ride !== null,
      activeRelayStage,
      corridorScratch,
    );
    hasCorridorContext = true;

    if (stationListDirty) {
      const mergedStations = new Map<string, TransitStation>();
      for (const st of cachedNearby) mergedStations.set(st.id, st);
      for (const [id, st] of discoveredStations) {
        if (!mergedStations.has(id) && mergedStations.size < MAX_UI_STATIONS) {
          mergedStations.set(id, st);
        }
      }

      const nextStations: UiTransitStation[] = [];
      for (const st of mergedStations.values()) {
        const distKm = Math.abs(deltaPosS(originPos, st.surfacePos, spec.circumferenceM)) / 1000;
        const dir = computeTransitDirection(spec, originPos, st.surfacePos);
        const route =
          originStation && originStation.id !== st.id
            ? findTransitRoute(c, originStation.id, st.id, { allowBroken: true })
            : null;
        const segStates = route ? resolveEffectiveSegmentStates(route, repairedKeys) : [];
        const segState = route ? worstSegmentState(segStates) : 'intact';
        const brokenHops = segStates.filter((s) => s === 'broken').length;
        const estRideS = route
          ? applyRelaySpeedToRideS(
              normalizeCompressedRideS(route),
              originStation ? getRelayStage(originStation.id) : defaultRelayStageForSpec(spec),
              getRelayStage(st.id),
            )
          : 0;

        nextStations.push({
          id: st.id,
          name: formatStationName(spec, st),
          kind: st.kind,
          lineIds: st.lineIds,
          unlocked: discoveredIds.has(st.id),
          accessibleFromSurface: st.accessibleFromSurface,
          distanceKm: distKm,
          direction: dir,
          segmentState: segState,
          estimatedRideS: estRideS,
          brokenHops,
        });
      }
      cachedUiStations = nextStations;
      stationListDirty = false;
    }
    const stations = cachedUiStations;

    let routePreview: UiTransitRoutePreview | null = null;
    if (originStation && selectedStationId && selectedStationId !== originStation.id) {
      const selected =
        stationById(c, selectedStationId) ?? cachedNearby.find((s) => s.id === selectedStationId);
      const route = selected
        ? findTransitRoute(c, originStation.id, selected.id, { allowBroken: true })
        : null;
      if (selected && route) {
        const segStates = resolveEffectiveSegmentStates(route, repairedKeys);
        const brokenHops = segStates.filter((s) => s === 'broken').length;
        routePreview = {
          fromId: originStation.id,
          toId: selected.id,
          direction: computeTransitDirection(spec, originStation.surfacePos, selected.surfacePos),
          distanceKm: route.distanceM / 1000,
          compressedRideS: applyRelaySpeedToRideS(
            normalizeCompressedRideS(route),
            getRelayStage(originStation.id),
            getRelayStage(selected.id),
          ),
          brokenHops,
          rimTerminal: originStation.kind === 'rim-terminal' || selected.kind === 'rim-terminal',
          segmentStates: segStates,
        };
      }
    }

    let rideHud: UiTransitActiveRide | null = null;
    if (ride) {
      const progress = Math.min(1, Math.max(0, ride.elapsedS / ride.totalDurationS));
      const remainingS = Math.max(0, ride.totalDurationS - ride.elapsedS);
      const phase = computeTransitRidePhase(progress, ride.isRimExpress);
      rideHud = {
        phase,
        fromName: formatStationName(spec, ride.from),
        toName: formatStationName(spec, ride.to),
        direction: ride.direction,
        progress,
        remainingS,
        totalDurationS: ride.totalDurationS,
        speedKms: ride.visualSpeedMps / 1000,
        effectiveG: lastEffectiveG,
        rimWeightless: lastWeightless,
        shadowBandCount: shadowBandCountForSpec(spec),
        shadowFlickerPhase: flickerScratch.bandPhase,
        shadowFlickerHz: clampShadowFlickerHz(flickerScratch.flickerHz, reducedMotion),
      };
    }

    return {
      active: true,
      openDialog,
      reducedMotion,
      currentStationId: originStation?.id,
      currentStationName: originStation ? formatStationName(spec, originStation) : undefined,
      stations,
      routePreview,
      ride: rideHud,
      statusMessage,
    };
  };

  const refreshAndPublish = (forceScan = false): void => {
    if (stopped || !activeSpec) return;
    const pos = readPlayerPos();
    discoverStationsAround(activeSpec, pos, forceScan);
    if (!ride) audioBridge.syncIdle(pos, cachedNearby[0], activeSpec);
    dispatchPanel(buildSnapshot(activeSpec, pos));
  };

  const completeRide = (spec: RingSpec, activeRide: ActiveRideState): void => {
    const landPos: RingPos = {
      ts0: activeRide.to.surfacePos.ts0,
      s: activeRide.to.surfacePos.s,
      u: activeRide.to.surfacePos.u,
      h: activeRide.to.surfacePos.h + TRANSIT_DEFAULT_EYE_HEIGHT_M,
    };
    snapTransitArrivalToSafeLandStrip(spec, landPos, landPos);
    const finalMode = activeRide.to.kind === 'rim-terminal' ? 'fly' : 'walk';
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: finalMode });
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: landPos,
      look: [0, 0],
    });
    discoveredIds.add(activeRide.to.id);
    discoveredStations.set(activeRide.to.id, activeRide.to);
    currentStationId = activeRide.to.id;
    selectedStationId = activeRide.to.id;
    ride = null;
    statusMessage = `Arrived at ${formatStationName(spec, activeRide.to)}.`;
    emitRenderTelemetry(null);
    audioBridge.onArrival(activeRide.to, activeRide.direction, spec);
    obs.event('transit.ride.completed', {
      fromId: activeRide.from.id,
      toId: activeRide.to.id,
      distanceM: Math.round(activeRide.route.distanceM),
      durationS: Math.round(activeRide.totalDurationS),
      rimExpress: activeRide.isRimExpress,
    });
    discoverStationsAround(spec, landPos, true);
    dispatchPanel(buildSnapshot(spec, landPos));
  };

  const tick = (dtS: number): void => {
    if (stopped || !activeSpec) return;
    const safeDt = Number.isFinite(dtS) && dtS > 0 ? Math.min(dtS, 1) : 0;

    if (!ride) {
      refreshAndPublish(false);
      return;
    }

    ride.elapsedS += safeDt;
    const progress = Math.min(1, Math.max(0, ride.elapsedS / ride.totalDurationS));
    if (progress >= 1) {
      completeRide(activeSpec, ride);
      return;
    }

    const { dsDerivScale, duDerivScale } = sampleCompressedRidePose(
      activeSpec,
      ride.from.surfacePos,
      ride.to.surfacePos,
      progress,
      ride.from.surfacePos.h,
      ride.to.surfacePos.h,
      ride.from.vaultPos.h,
      ride.to.vaultPos.h,
      ride.isRimExpress,
      ridePosScratch,
      rideLookScratch,
      TRANSIT_DEFAULT_EYE_HEIGHT_M,
    );
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: ridePosScratch,
      look: [rideLookScratch.yaw, rideLookScratch.pitch],
    });

    const reducedMotion = isReducedMotionPreferred(win);
    const simDir = toSimDirection(ride.direction);
    const physicalSpeedMps = computePhysicalCarriageSpeedMps(
      activeSpec,
      simDir,
      ride.isRimExpress,
      ridePosScratch.h,
      progress,
    );
    lastEffectiveG = effectiveGravityG(activeSpec, physicalSpeedMps, ridePosScratch.h);
    lastWeightless = isWeightlessRegime(lastEffectiveG);

    const ds = deltaPosS(ride.from.surfacePos, ride.to.surfacePos, activeSpec.circumferenceM);
    const du = ride.to.surfacePos.u - ride.from.surfacePos.u;
    const speedS_Mps = (ds * dsDerivScale) / ride.totalDurationS;
    const speedU_Mps = (du * duDerivScale) / ride.totalDurationS;
    const timeS = app.readCurrentView?.()?.timeS ?? 0;

    sampleShadowFlickerInto(
      activeSpec,
      absS(ridePosScratch),
      ridePosScratch.u,
      timeS,
      speedS_Mps,
      speedU_Mps,
      reducedMotion,
      cylinderSources,
      flickerScratch,
    );

    emitRenderTelemetry({
      phase: 'riding',
      direction: simDir,
      isRimExpress: ride.isRimExpress,
      progress,
      visualSpeedMps: ride.visualSpeedMps,
      effectiveG: lastEffectiveG,
      weightless: lastWeightless,
      altitudeM: ridePosScratch.h,
      flicker: {
        sunVisible: flickerScratch.sunVisible,
        dayNightTransitionsPerS: flickerScratch.dayNightTransitionsPerS,
        flickerHz: clampShadowFlickerHz(flickerScratch.flickerHz, reducedMotion),
        bandPhase: flickerScratch.bandPhase,
        safePulseGain: flickerScratch.safePulseGain,
        epilepsySafeClamped: flickerScratch.epilepsySafeClamped,
      },
      reducedMotion,
    });
    audioBridge.syncRide({
      spec: activeSpec,
      altitudeM: ridePosScratch.h,
      visualSpeedMps: ride.visualSpeedMps,
      physicalSpeedMps,
      direction: ride.direction,
      isRimExpress: ride.isRimExpress,
      nearestStation: ride.to,
    });

    dispatchPanel(buildSnapshot(activeSpec, ridePosScratch));
  };

  const handleAction = (detail: TransitRideActionDetail | null | undefined): void => {
    if (
      stopped ||
      !activeSpec ||
      !detail ||
      typeof detail !== 'object' ||
      Array.isArray(detail) ||
      !Object.hasOwn(detail, 'action')
    ) {
      return;
    }
    const c = getCtx(activeSpec);

    switch (detail.action) {
      case 'open-selector': {
        openDialog = true;
        flushProgressiveTrunkScan(activeSpec);
        app.exitPointerLock?.();
        refreshAndPublish(true);
        break;
      }
      case 'close-selector': {
        openDialog = false;
        refreshAndPublish(false);
        break;
      }
      case 'select-station': {
        const cleanStationId = Object.hasOwn(detail, 'stationId')
          ? sanitizeTransitStationId(detail.stationId)
          : undefined;
        if (cleanStationId) {
          selectedStationId = cleanStationId;
          statusMessage = undefined;
          refreshAndPublish(false);
        }
        break;
      }
      case 'repair-segment': {
        const fromId = Object.hasOwn(detail, 'fromId')
          ? sanitizeTransitStationId(detail.fromId)
          : undefined;
        const toId = Object.hasOwn(detail, 'toId')
          ? sanitizeTransitStationId(detail.toId)
          : undefined;
        if (!fromId || !toId) break;
        const route = findTransitRoute(c, fromId, toId, { allowBroken: true });
        if (!route) break;
        let repaired = 0;
        for (const hop of route.hops) {
          if (hop.state !== 'intact') {
            const key = transitSegmentKey(hop.fromId, hop.toId);
            if (!repairedKeys.has(key)) {
              repairedKeys.add(key);
              repaired++;
            }
          }
        }
        statusMessage =
          repaired > 0
            ? `Repaired ${repaired} degraded/broken transit segment${repaired === 1 ? '' : 's'}.`
            : 'Transit corridor is already intact.';
        obs.event('transit.segment.repaired', {
          fromId,
          toId,
          repaired,
        });
        stationListDirty = true;
        refreshAndPublish(false);
        break;
      }
      case 'board-route': {
        const fromId = Object.hasOwn(detail, 'fromId')
          ? sanitizeTransitStationId(detail.fromId)
          : undefined;
        const toId = Object.hasOwn(detail, 'toId')
          ? sanitizeTransitStationId(detail.toId)
          : undefined;
        if (ride || !fromId || !toId) break;
        flushProgressiveTrunkScan(activeSpec);
        const fromSt = stationById(c, fromId) ?? cachedNearby.find((s) => s.id === fromId);
        const toSt = stationById(c, toId) ?? cachedNearby.find((s) => s.id === toId);
        if (!fromSt || !toSt || fromSt.id === toSt.id) break;
        if (!discoveredIds.has(toSt.id)) {
          statusMessage = 'Discover destination station before boarding.';
          refreshAndPublish(false);
          break;
        }
        const route = findTransitRoute(c, fromSt.id, toSt.id, { allowBroken: true });
        if (!route) {
          statusMessage = 'No transit corridor connects those stations.';
          refreshAndPublish(false);
          break;
        }
        const segStates = resolveEffectiveSegmentStates(route, repairedKeys);
        const brokenCount = segStates.filter((s) => s === 'broken').length;
        if (brokenCount > 0) {
          statusMessage = 'Repair broken transit segment before boarding.';
          refreshAndPublish(false);
          break;
        }

        const totalDurationS = Math.max(
          1,
          applyRelaySpeedToRideS(
            normalizeCompressedRideS(route),
            getRelayStage(fromSt.id),
            getRelayStage(toSt.id),
          ),
        );
        const isRimExpress = fromSt.kind === 'rim-terminal' || toSt.kind === 'rim-terminal';
        const preRideMode = app.readCurrentView?.()?.mode === 'fly' ? 'fly' : 'walk';
        const rawDir = Object.hasOwn(detail, 'direction') ? detail.direction : undefined;
        const direction =
          rawDir === 'spinward' || rawDir === 'antispin' || rawDir === 'cross-ring'
            ? rawDir
            : computeTransitDirection(activeSpec, fromSt.surfacePos, toSt.surfacePos);

        ride = {
          route,
          from: fromSt,
          to: toSt,
          direction,
          isRimExpress,
          preRideMode,
          totalDurationS,
          visualSpeedMps: route.distanceM / totalDurationS,
          elapsedS: 0,
        };
        openDialog = false;
        statusMessage = `Departing ${formatStationName(activeSpec, fromSt)} for ${formatStationName(activeSpec, toSt)}.`;
        obs.event('transit.ride.started', {
          fromId: fromSt.id,
          toId: toSt.id,
          direction,
          distanceM: Math.round(route.distanceM),
          compressedRideS: Math.round(totalDurationS),
          isRimExpress,
        });
        audioBridge.onDeparture(fromSt, direction, isRimExpress, activeSpec);
        tick(0.016);
        break;
      }
      case 'abort-ride': {
        if (!ride) break;
        const aborted = ride;
        ride = null;
        emitRenderTelemetry(null);
        const rawPos = readPlayerPos();
        const safePos: RingPos = {
          ts0: rawPos.ts0,
          s: rawPos.s,
          u: rawPos.u,
          h: rawPos.h,
        };
        const nudgedOffGlass = snapTransitArrivalToSafeLandStrip(activeSpec, rawPos, safePos);
        audioBridge.onAbort(safePos, activeSpec);
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'setMode',
          mode: aborted.isRimExpress ? 'fly' : 'walk',
        });
        if (nudgedOffGlass) {
          app.sim?.send({
            v: PROTOCOL_VERSION,
            type: 'teleport',
            pos: safePos,
            look: [0, 0],
          });
        }
        statusMessage = nudgedOffGlass
          ? `Aborted transit ride — anchored safely to Land Strip near ${formatStationName(activeSpec, aborted.from)}.`
          : `Aborted transit ride near ${formatStationName(activeSpec, aborted.from)}.`;
        obs.event('transit.ride.aborted', {
          fromId: aborted.from.id,
          toId: aborted.to.id,
          nudgedOffGlass,
        });
        dispatchPanel(buildSnapshot(activeSpec, safePos));
        break;
      }
    }
  };

  const restoreRelayInternal = (
    stationId?: string,
    requestedStage?: WebTransitRelayStage,
    worldPos?: RingPos,
    radiusM?: number,
  ): TransitRelayRestoreResult => {
    const fallbackStage = defaultRelayStageForSpec(activeSpec);
    if (stopped || !activeSpec) {
      return {
        ok: false,
        changed: false,
        stationId: null,
        previousStage: fallbackStage,
        stage: fallbackStage,
        speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST[fallbackStage],
        frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST[fallbackStage],
      };
    }

    const c = getCtx(activeSpec);
    let targetStation: TransitStation | null = null;
    if (typeof stationId === 'string' && stationId.length > 0) {
      targetStation =
        stationById(c, stationId) ??
        cachedNearby.find((s) => s.id === stationId) ??
        discoveredStations.get(stationId) ??
        null;
    }
    if (!targetStation && worldPos && isFinitePos(worldPos)) {
      const limitM =
        typeof radiusM === 'number' && Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 2_000;
      let bestDist = limitM;
      for (const st of cachedNearby) {
        const d = posDistance3dM(activeSpec.circumferenceM, worldPos, st.surfacePos);
        if (d <= bestDist) {
          bestDist = d;
          targetStation = st;
        }
      }
    }
    if (!targetStation) {
      const fallbackId = currentStationId ?? cachedNearby[0]?.id;
      if (fallbackId) {
        targetStation =
          stationById(c, fallbackId) ??
          cachedNearby.find((s) => s.id === fallbackId) ??
          discoveredStations.get(fallbackId) ??
          null;
      }
    }

    const resolvedId =
      targetStation?.id ??
      (typeof stationId === 'string' && stationId.length > 0 ? stationId : null);
    if (!resolvedId) {
      return {
        ok: false,
        changed: false,
        stationId: null,
        previousStage: fallbackStage,
        stage: fallbackStage,
        speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST[fallbackStage],
        frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST[fallbackStage],
      };
    }

    const previousStage = getRelayStage(resolvedId);
    const nextStage = nextMonotonicRelayStage(previousStage, requestedStage);
    const changed = nextStage !== previousStage;
    relayStages.set(resolvedId, nextStage);

    if (nextStage === 'online') {
      discoveredIds.add(resolvedId);
      if (targetStation) discoveredStations.set(resolvedId, targetStation);
    }

    if (changed) {
      stationListDirty = true;
      const label = targetStation ? formatStationName(activeSpec, targetStation) : resolvedId;
      statusMessage =
        nextStage === 'online'
          ? `Transit relay online at ${label} (2x frequency, 1.45x corridor speed).`
          : `Transit relay salvaged at ${label} (1.35x frequency, 1.18x corridor speed).`;
      obs.event('transit.relay.repaired', {
        stationId: resolvedId,
        previousStage,
        stage: nextStage,
      });
      refreshAndPublish(false);
    }

    return {
      ok: true,
      changed,
      stationId: resolvedId,
      previousStage,
      stage: nextStage,
      speedBoostFactor: WEB_TRANSIT_RELAY_SPEED_BOOST[nextStage],
      frequencyBoostFactor: WEB_TRANSIT_RELAY_FREQUENCY_BOOST[nextStage],
    };
  };

  const onReady = (): void => {
    if (stopped) return;
    refreshAndPublish(false);
  };

  const onAction = (ev: Event): void => {
    if (stopped || !ev || typeof ev !== 'object') return;
    const custom = ev as CustomEvent<TransitRideActionDetail>;
    handleAction(custom.detail);
  };

  const onRelayRepaired = (ev: Event): void => {
    if (stopped || !ev || typeof ev !== 'object') return;
    const detail = (ev as CustomEvent<TransitRelayRepairedDetail>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) {
      restoreRelayInternal();
      return;
    }
    const stationId = Object.hasOwn(detail, 'stationId')
      ? sanitizeTransitStationId(detail.stationId)
      : undefined;
    const stage = Object.hasOwn(detail, 'stage') ? parseRelayStage(detail.stage) : undefined;
    const worldPos = Object.hasOwn(detail, 'worldPos') ? detail.worldPos : undefined;
    const radiusM = Object.hasOwn(detail, 'radiusM') ? detail.radiusM : undefined;
    restoreRelayInternal(stationId, stage, worldPos, radiusM);
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if (shouldCloseTransitOnEscape(ke, doc, openDialog)) {
      ke.preventDefault();
      ke.stopPropagation?.();
      openDialog = false;
      refreshAndPublish(false);
      return;
    }
    if (shouldIgnoreTransitHotkey(ke, doc)) return;
    ke.preventDefault();
    openDialog = !openDialog;
    if (openDialog) {
      if (activeSpec) flushProgressiveTrunkScan(activeSpec);
      app.exitPointerLock?.();
    }
    refreshAndPublish(openDialog);
  };

  const startProgressiveTrunkScan = (spec: RingSpec, pos: RingPos): void => {
    if (!safeOpts.progressiveTrunkScan) {
      progressiveTrunkPending = false;
      progressiveQueue = [];
      return;
    }
    progressiveTrunkPending = true;
    const gen = ++progressiveGen;
    const c = getCtx(spec);
    const layout = getTransitLayout(c);
    const fullRadiusM = Math.min(
      spec.circumferenceM * 0.5,
      Math.max(MIN_QUERY_RADIUS_M, Math.hypot(layout.cellSpanS * 1.5, c.halfWidthM + 1000)),
    );
    const queue = buildTrunkCandidateIds(c, pos, fullRadiusM);
    progressiveQueue = queue;
    void (async () => {
      while (progressiveQueue.length > 0) {
        await yieldAnimationFrame();
        if (stopped || gen !== progressiveGen || activeSpec !== spec) return;
        const nextId = progressiveQueue.shift();
        if (nextId) stationById(c, nextId);
      }
      if (stopped || gen !== progressiveGen || activeSpec !== spec) return;
      progressiveTrunkPending = false;
      refreshAndPublish(true);
    })();
  };

  doc.addEventListener(TRANSIT_RIDE_READY_EVENT, onReady);
  doc.addEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
  doc.addEventListener(TRANSIT_RELAY_REPAIRED_EVENT, onRelayRepaired);
  win?.addEventListener('keydown', onKeyDown, true);

  const removeRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    progressiveGen++;
    const interruptedRide = ride;
    ride = null;
    emitRenderTelemetry(null);
    if (interruptedRide) {
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: interruptedRide.preRideMode });
    }
    activeSpec = next.spec;
    ctx = null;
    lastScanPos = null;
    cachedNearby = [];
    cachedUiStations = [];
    stationListDirty = true;
    discoveredIds.clear();
    discoveredStations.clear();
    repairedKeys.clear();
    relayStages.clear();
    hasTimetable = false;
    hasCorridorContext = false;
    currentStationId = undefined;
    selectedStationId = undefined;
    openDialog = false;
    statusMessage = undefined;
    emitRenderTelemetry(null);
    if (!activeSpec) {
      dispatchPanel({ active: false, openDialog: false });
      return;
    }
    audioBridge.onRingSwap(activeSpec);
    startProgressiveTrunkScan(activeSpec, readPlayerPos());
    refreshAndPublish(true);
  });

  // Initial proximity scan & HUD hydration.
  startProgressiveTrunkScan(activeSpec, readPlayerPos());
  refreshAndPublish(true);

  const rawInterval = safeOpts.intervalMs ?? TRANSIT_RIDE_STEP_MS;
  const intervalMs =
    rawInterval === 0
      ? 0
      : Number.isFinite(rawInterval) && rawInterval > 0
        ? Math.min(2_147_483_647, Math.max(16, rawInterval))
        : TRANSIT_RIDE_STEP_MS;
  const nowFn = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  const initialNow = nowFn();
  let lastWallMs = Number.isFinite(initialNow) ? initialNow : 0;
  let idleAccumMs = 0;
  const timerId =
    intervalMs > 0 && win
      ? win.setInterval(() => {
          const now = nowFn();
          const dtMs = Number.isFinite(now) ? Math.max(1, now - lastWallMs) : intervalMs;
          if (Number.isFinite(now)) lastWallMs = now;
          if (ride) {
            idleAccumMs = 0;
            tick(dtMs / 1000);
            return;
          }
          idleAccumMs += dtMs;
          if (idleAccumMs >= TRANSIT_POLL_MS) {
            const stepS = idleAccumMs / 1000;
            idleAccumMs = 0;
            tick(stepS);
          }
        }, intervalMs)
      : undefined;
  (timerId as { unref?: () => void } | undefined)?.unref?.();

  return {
    tick,
    getSnapshot: () => lastSnapshot,
    restoreRelay: (stationId?: string, stage?: WebTransitRelayStage) =>
      restoreRelayInternal(stationId, stage),
    getRelayStage,
    getTimetable: () => (hasTimetable ? timetableScratch : null),
    getCorridorContext: () => (hasCorridorContext ? corridorScratch : null),
    stop(): void {
      if (stopped) return;
      stopped = true;
      progressiveGen++;
      progressiveQueue = [];
      progressiveTrunkPending = false;
      removeDialogStrip();
      releaseTransitV3Styles(doc);
      if (timerId !== undefined && win) {
        try {
          win.clearInterval(timerId);
        } catch {
          // Isolate teardown errors.
        }
      }
      try {
        removeRingChange?.();
      } catch {
        // Isolate teardown errors.
      }
      try {
        doc.removeEventListener(TRANSIT_RIDE_READY_EVENT, onReady);
        doc.removeEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
        doc.removeEventListener(TRANSIT_RELAY_REPAIRED_EVENT, onRelayRepaired);
        win?.removeEventListener('keydown', onKeyDown, true);
      } catch {
        // Isolate teardown errors.
      }
      const interruptedRide = ride;
      ride = null;
      if (interruptedRide) {
        try {
          app.sim?.send({
            v: PROTOCOL_VERSION,
            type: 'setMode',
            mode: interruptedRide.preRideMode,
          });
        } catch {
          // Isolate teardown errors.
        }
      }
      emitRenderTelemetry(null);
      try {
        audioBridge.stop();
      } catch {
        // Isolate teardown errors.
      }
      try {
        renderSender?.close();
      } catch {
        // Isolate teardown errors.
      }
      discoveredIds.clear();
      discoveredStations.clear();
      repairedKeys.clear();
      relayStages.clear();
      hasTimetable = false;
      hasCorridorContext = false;
      cachedNearby = [];
      cachedUiStations = [];
      ctx = null;
      dispatchPanel({ active: false, openDialog: false });
    },
  };
}
