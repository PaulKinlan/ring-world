// Lazy-loaded `?flags=building` modular shelter snap-grid, enclosed-shelter detector,
// SoA render-buffer packer, and per-ring storage bridge (docs/tasks/web-building-flag.md, #1382).
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { type SharedRafHandle, subscribeSharedRaf } from '../shared/raf-loop.ts';
import { playerEdits } from '../shared-edits/player-tools.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { isSharedWorldPath } from '../shared-world/pathname.ts';
import {
  type BuildAim,
  type BuildAimView,
  buildAdjustLabel,
  buildAimLabel,
  buildMoveLabel,
  buildPartLabel,
  buildPreviewMode,
  partIndexAtAim,
  resolveBuildAim,
  showsBuildPreview,
} from './aim.ts';
import { type BuildingAudioCreator, createBuildingAudioBridge } from './audio.ts';
import {
  BUILDING_BIOME_HINTS,
  BUILDING_HINT_GENERATORS,
  type BuildingBiomeMaterialHint,
  hasCuratedBuildingBiomeHint,
  resolveBuildingBiomeMaterialHint,
} from './biome-hints.ts';
import {
  BUILDING_ENCLOSURE_EVENT,
  type BuildingEnclosureDetail,
  type BuildingOptionBStripInfo,
  classifyBuildingOptionBStrip,
  evaluateBuildingEnclosure,
  isBuildingPosOnOptionBWindow,
  validateBuildingPlacement,
} from './enclosure.ts';
import { type BuildingRenderSender, createBuildingRenderSender } from './render-bridge.ts';
import { placeCommand, projectParts, removeCommand } from './shared.ts';
import { type BuildingStore, createBrowserBuildingStore } from './store.ts';
import {
  BUILDING_ACTION_EVENT,
  BUILDING_HUD_EVENT,
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  BUILDING_PART_KINDS,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_PLACED,
  BUILDING_READY_EVENT,
  BUILDING_RENDER_EVENT,
  type BuildingActionDetail,
  type BuildingHudDetail,
  type BuildingPartInstanceBuffer,
  type BuildingPartKind,
  type BuildingPartRecord,
  type BuildingStateSnapshot,
  createBuildingInstanceBuffer,
  type EnclosedShelterStatus,
  normalizeBuildingYawDeg,
  snapBuildingGridPos,
} from './types.ts';

export {
  BUILDING_BIOME_HINTS,
  BUILDING_HINT_GENERATORS,
  type BuildingBiomeMaterialHint,
  type BuildingOptionBStripInfo,
  classifyBuildingOptionBStrip,
  hasCuratedBuildingBiomeHint,
  resolveBuildingBiomeMaterialHint,
};

/** Concise inline 1-line "How to build" onboarding hint rendered inside `.aw-panel.aw-p-building`. */
export const BUILDING_HOWTO_HINT =
  'Click Place or press B to place · R rotate · [ / ] pieces · aim at a part: E pick up, Del remove · Ctrl+Z undo · Esc exit';

/** Keyboard actions accepted while the Builder Kit panel is open. */
export type BuildingPanelKeyAction =
  | 'place'
  | 'rotate'
  | 'prev-part'
  | 'next-part'
  | 'undo'
  /** E: pick up the placed part being aimed at (#4833). */
  | 'pick-up'
  /** Delete: remove the placed part being aimed at (#4833). */
  | 'remove'
  | null;

/** Style element id for the in-panel Building onboarding, biome palette & Option B anchor strip. */
export const BUILDING_V3_STYLE_ID = 'aw-building-v3-styles';

/** Ref-counted in-panel CSS (zero floating HUD pills, zero `!important`, mobile clamp, full forced-colors & Clean View parity). */
export const BUILDING_V3_CSS = `
.aw-bld-v3-hint {
  display: flex;
  flex-direction: column;
  gap: 0.28rem;
  margin-top: 0.44rem;
  padding: 0.38rem 0.52rem;
  border-radius: 0.44rem;
  border: 1px solid #3c5476;
  background: #131c2e;
  color: #e6eefb;
  font-size: 0.72em;
  line-height: 1.35;
  box-sizing: border-box;
  max-width: 100%;
}
.aw-bld-v3-hint[hidden],
html.aw-clean .aw-bld-v3-hint,
body.aw-clean .aw-bld-v3-hint,
.aw-clean .aw-bld-v3-hint,
.aw-ui.aw-clean .aw-bld-v3-hint,
body:has(.aw-ui.aw-clean) .aw-bld-v3-hint {
  display: none;
}
.aw-bld-v3-hint[data-glass-blocked="true"] {
  border-color: #67e8f9;
  background: #0f2536;
  color: #e9fbff;
}
.aw-bld-v4-howto {
  padding: 0.22rem 0.42rem;
  border-radius: 0.34rem;
  border: 1px solid #3a5275;
  background: #18253d;
  color: #e9f2ff;
  font-weight: 600;
}
.aw-bld-v3-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.3rem;
}
.aw-bld-v3-biome {
  font-weight: 700;
  color: #93e5ff;
}
.aw-bld-v3-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.1rem 0.42rem;
  border-radius: 999px;
  border: 1px solid #4c6487;
  background: #182338;
  color: #f4f7fc;
  font-weight: 600;
  white-space: nowrap;
}
.aw-bld-v3-hint[data-glass-blocked="true"] .aw-bld-v3-badge {
  border-color: #67e8f9;
  background: #0d3b4c;
  color: #b8f3ff;
}
.aw-bld-v3-copy {
  color: #cbd7ea;
}
.aw-bld-v4-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem;
  margin-top: 0.08rem;
}
.aw-ui button.aw-bld-v4-preset,
button.aw-bld-v4-preset,
.aw-ui button.aw-bld-v4-undo,
button.aw-bld-v4-undo {
  padding: 0.22rem 0.5rem;
  border-radius: 0.38rem;
  border: 1px solid #596c8c;
  background: #172338;
  background-color: #172338;
  color: #f4f7fc;
  font-size: 0.96em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-bld-v4-preset:hover:not(:disabled),
button.aw-bld-v4-preset:hover:not(:disabled),
.aw-ui button.aw-bld-v4-undo:hover:not(:disabled),
button.aw-bld-v4-undo:hover:not(:disabled) {
  background: #223250;
  background-color: #223250;
  border-color: #93e5ff;
}
.aw-ui button.aw-bld-v4-preset[aria-pressed="true"],
button.aw-bld-v4-preset[aria-pressed="true"] {
  background: #183044;
  background-color: #183044;
  color: #b8f3ff;
  border-color: #67e8f9;
}
.aw-ui button.aw-bld-v4-undo:disabled,
button.aw-bld-v4-undo:disabled {
  background: #1a2130;
  background-color: #1a2130;
  color: #8f9bb3;
  border-color: #343e52;
  cursor: not-allowed;
}
.aw-ui button.aw-bld-v4-preset:focus-visible,
button.aw-bld-v4-preset:focus-visible,
.aw-ui button.aw-bld-v4-undo:focus-visible,
button.aw-bld-v4-undo:focus-visible {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 2px;
}
@media (max-width: 640px) {
  .aw-panel.aw-p-building {
    min-width: 0;
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    box-sizing: border-box;
  }
  .aw-bld-v3-badge {
    white-space: normal;
  }
  .aw-ui button.aw-bld-v4-preset,
  button.aw-bld-v4-preset,
  .aw-ui button.aw-bld-v4-undo,
  button.aw-bld-v4-undo {
    min-height: 44px;
    padding: 0.36rem 0.68rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-bld-v3-hint,
  .aw-ui button.aw-bld-v4-preset,
  button.aw-bld-v4-preset,
  .aw-ui button.aw-bld-v4-undo,
  button.aw-bld-v4-undo {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-bld-v3-hint,
  .aw-bld-v3-hint[data-glass-blocked="true"],
  .aw-bld-v4-howto {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    forced-color-adjust: auto;
  }
  .aw-bld-v3-biome,
  .aw-bld-v3-copy {
    color: CanvasText;
  }
  .aw-bld-v3-badge {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-bld-v3-hint[data-glass-blocked="true"] .aw-bld-v3-badge {
    background: Canvas;
    color: Highlight;
    border: 1px solid Highlight;
  }
  .aw-ui button.aw-bld-v4-preset,
  .aw-ui button.aw-bld-v4-preset:hover:not(:disabled),
  button.aw-bld-v4-preset,
  button.aw-bld-v4-preset:hover:not(:disabled),
  .aw-ui button.aw-bld-v4-undo,
  .aw-ui button.aw-bld-v4-undo:hover:not(:disabled),
  button.aw-bld-v4-undo,
  button.aw-bld-v4-undo:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
  }
  .aw-ui button.aw-bld-v4-preset[aria-pressed="true"],
  .aw-ui button.aw-bld-v4-preset[aria-pressed="true"]:hover:not(:disabled),
  button.aw-bld-v4-preset[aria-pressed="true"],
  button.aw-bld-v4-preset[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-bld-v4-undo:disabled,
  button.aw-bld-v4-undo:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-bld-v4-preset:focus-visible,
  button.aw-bld-v4-preset:focus-visible,
  .aw-ui button.aw-bld-v4-undo:focus-visible,
  button.aw-bld-v4-undo:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
.aw-bld-reticle {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  z-index: 9;
  pointer-events: none;
  user-select: none;
  width: 0;
  height: 0;
}
.aw-bld-reticle[hidden] { display: none; }
html.aw-clean .aw-bld-reticle,
body.aw-clean .aw-bld-reticle,
body:has(.aw-ui.aw-clean) .aw-bld-reticle { display: none; }
.aw-bld-reticle-mark {
  position: absolute;
  left: -15px;
  top: -15px;
  width: 30px;
  height: 30px;
  box-sizing: border-box;
  border: 3px solid #6ee7a0;
  border-radius: 6px;
  box-shadow: 0 0 0 1px rgba(10, 15, 24, 0.8);
  display: grid;
  place-items: center;
  color: #ffffff;
  font: 700 20px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  text-shadow: 0 0 3px #000;
  transition: transform 140ms ease;
}
.aw-bld-reticle[data-state="blocked"] .aw-bld-reticle-mark {
  border-color: #f87171;
  border-style: dashed;
  border-radius: 999px;
}
.aw-bld-reticle[data-flash="placed"] .aw-bld-reticle-mark {
  transform: scale(1.45);
  border-color: #ffffff;
}
.aw-bld-reticle-label {
  position: absolute;
  left: 0;
  bottom: 26px;
  transform: translateX(-50%);
  padding: 4px 11px;
  border-radius: 999px;
  background: rgba(12, 18, 28, 0.88);
  border: 1px solid rgba(110, 231, 160, 0.5);
  color: #f0f6fc;
  font: 600 13px/1.3 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  white-space: nowrap;
  max-width: calc(100vw - 24px);
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-bld-reticle[data-state="blocked"] .aw-bld-reticle-label {
  border-color: rgba(248, 113, 113, 0.7);
  color: #fee2e2;
}
.aw-bld-reticle[data-flash="placed"] .aw-bld-reticle-label {
  background: #14532d;
  border-color: #bbf7d0;
  color: #ffffff;
}
@media (prefers-reduced-motion: reduce) {
  .aw-bld-reticle-mark { transition: none; }
  .aw-bld-reticle[data-flash="placed"] .aw-bld-reticle-mark { transform: none; }
}
@media (forced-colors: active) {
  .aw-bld-reticle-mark { border-color: CanvasText; color: CanvasText; forced-color-adjust: auto; }
  .aw-bld-reticle-label {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    forced-color-adjust: auto;
  }
}
`;

/** How long "Wall placed · Ctrl+Z to undo" stays by the reticle, ms. */
export const BUILD_PLACED_FLASH_MS = 2600;
/** How long a newly placed part keeps its confirmation pulse, ms (#4839). */
export const BUILD_PLACED_PULSE_MS = 550;
export const BUILD_RETICLE_CLASS = 'aw-bld-reticle';

const buildingV3StyleRefCount = new WeakMap<Document, number>();

function acquireBuildingV3Styles(doc: Document | undefined): void {
  if (!doc) return;
  const prev = buildingV3StyleRefCount.get(doc) ?? 0;
  buildingV3StyleRefCount.set(doc, prev + 1);
  if (prev > 0) return;
  if (typeof doc.getElementById !== 'function' || typeof doc.createElement !== 'function') return;
  try {
    if (doc.getElementById(BUILDING_V3_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = BUILDING_V3_STYLE_ID;
    style.textContent = BUILDING_V3_CSS;
    const host = doc.head ?? doc.documentElement;
    host?.appendChild?.(style);
  } catch {
    // Isolate style injection errors on minimal document stubs.
  }
}

function releaseBuildingV3Styles(doc: Document | undefined): void {
  if (!doc) return;
  const count = buildingV3StyleRefCount.get(doc) ?? 0;
  if (count <= 0) return;
  const next = count - 1;
  if (next > 0) {
    buildingV3StyleRefCount.set(doc, next);
    return;
  }
  buildingV3StyleRefCount.delete(doc);
  if (typeof doc.getElementById !== 'function') return;
  try {
    doc.getElementById(BUILDING_V3_STYLE_ID)?.remove?.();
  } catch {
    // Isolate teardown errors on minimal document stubs.
  }
}

const NO_ACTIVE_DOC = { activeElement: null } as const;

const SHELTER_GROUP_RADIUS_M = 14;
const REMOVE_MAX_RADIUS_M = 16;
const DEG_TO_RAD = Math.PI / 180;

export interface BuildingBridgeController {
  readonly panelOpen: boolean;
  getState(): BuildingStateSnapshot;
  getEnclosure(): BuildingEnclosureDetail;
  getBiomeHint(): BuildingBiomeMaterialHint;
  getStripInfo(): BuildingOptionBStripInfo;
  placePartAt(kind: BuildingPartKind, rawPos: RingPos, yawDeg?: number): boolean;
  /** Places the selected part where the player is aiming (#4832). False when it is blocked. */
  placeAtAim(): boolean;
  /** Where the selected part would go right now, and whether it can. */
  getAim(): BuildAim;
  /** The placed part being aimed at (#4833), or null. Nothing is aimed at while one is held. */
  getAimedPart(): { readonly kind: BuildingPartKind; readonly yawDeg: number } | null;
  /** The part picked up and not yet put down, or null. */
  getHeldPart(): { readonly kind: BuildingPartKind; readonly yawDeg: number } | null;
  /** Picks up the aimed part: it becomes the preview until placed again or put back. */
  pickUpAimed(): boolean;
  /** Puts a held part back where it was. */
  cancelMove(): boolean;
  /** Turns the aimed part a quarter turn where it stands. */
  rotateAimed(): boolean;
  /** Removes the aimed part. */
  removeAimed(): boolean;
  undoLastPart(): boolean;
  applyBiomePreset(): BuildingPartKind;
  packNow(): BuildingPartInstanceBuffer;
  setPanelOpen(open: boolean): void;
  stop(): void;
}

export interface AttachBuildingOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly store?: BuildingStore;
  readonly renderPort?: MessagePort | null;
  readonly onRenderSync?: (snapshot: BuildingStateSnapshot | null) => void;
  readonly enableAudio?: boolean;
  readonly createAudio?: BuildingAudioCreator;
  readonly storage?: Pick<Storage, 'getItem'> | null;
}

function isReducedMotionPreferred(win: Window | undefined): boolean {
  try {
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

function isBuildingCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc !== 'object') return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors on incomplete document stubs.
  }
  try {
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors on incomplete document stubs.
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

function resolveComposedEventTarget(e: KeyboardEvent): EventTarget | null | undefined {
  if (typeof e.composedPath === 'function') {
    try {
      const first = e.composedPath()[0];
      if (first !== undefined) return first;
    } catch {
      // Fall back to e.target on stub KeyboardEvent objects.
    }
  }
  return e.target;
}

function isBuildingKeyContextBlocked(e: KeyboardEvent, doc: Document): boolean {
  if (
    isEditableKeyTarget(resolveComposedEventTarget(e), NO_ACTIVE_DOC) ||
    isEditableKeyTarget(doc?.activeElement, NO_ACTIVE_DOC)
  ) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (isBuildingCleanViewActive(doc)) return true;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') !== null) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/** Guards `Shift+B` against unshifted `KeyB` (cairns/share), modifiers, inputs (`NO_ACTIVE_DOC`), dialogs, and `.aw-clean` (`html`/`body`/`.aw-ui`). */
export function shouldIgnoreBuildingHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyB') return true;
  return isBuildingKeyContextBlocked(e, doc);
}

/** Guards capture-phase `Escape` close against IME, modifiers, repeat, editable targets (`NO_ACTIVE_DOC`), foreign modals & Clean View (`html`/`body`/`.aw-ui`). */
export function shouldCloseBuildingOnEscape(e: KeyboardEvent, doc: Document): boolean {
  if (!e || e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (e.code !== 'Escape' && e.key !== 'Escape') return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  return !isBuildingKeyContextBlocked(e, doc);
}

/**
 * Resolves tactile keyboard actions while the Builder Kit panel is open (`B` place, `R` rotate,
 * `[` / `]` cycle shelter parts, `Ctrl/Cmd+Z` or `Backspace` undo). Strictly guarded against
 * IME, editable inputs (`NO_ACTIVE_DOC`), foreign modal dialogs, and 4-selector Clean View.
 */
export function resolveBuildingPanelKeyAction(
  e: KeyboardEvent,
  doc: Document,
): BuildingPanelKeyAction {
  if (!e || e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return null;
  if (isBuildingKeyContextBlocked(e, doc)) return null;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyZ') {
    return 'undo';
  }
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  if (e.code === 'KeyB') return 'place';
  if (e.code === 'KeyR') return 'rotate';
  if (e.code === 'BracketLeft') return 'prev-part';
  if (e.code === 'BracketRight') return 'next-part';
  if (e.code === 'Backspace') return 'undo';
  if (e.code === 'KeyE') return 'pick-up';
  if (e.code === 'Delete') return 'remove';
  return null;
}

function isValidBuildingPartKind(kind: unknown): kind is BuildingPartKind {
  return typeof kind === 'string' && Object.hasOwn(BUILDING_PART_KIND_ID, kind);
}

function safeObsEvent(name: string, payload: Record<string, unknown>): void {
  try {
    obs.event(name, payload);
  } catch {
    // Telemetry isolation: never disrupt building bridge state.
  }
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

/** Snaps `(s, u, h)` onto `@arcward/sim`'s `2.0 m / 1.5 m` seam-safe grid and clamps across ring width. */
export function snapBuildingPos(
  pos: RingPos,
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM'>,
  snapEnabled = true,
): RingPos {
  const halfW = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 1e6;
  if (!snapEnabled) {
    const rawU = Number.isFinite(pos.u) ? pos.u : 0;
    return {
      ts0: Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0,
      s: Number.isFinite(pos.s) ? pos.s : 0,
      u: Math.max(-halfW, Math.min(halfW, rawU)),
      h: Number.isFinite(pos.h) ? pos.h : 0,
    };
  }
  const snapped = snapBuildingGridPos(pos, spec.circumferenceM);
  return {
    ts0: snapped.ts0,
    s: snapped.s,
    u: Math.max(-halfW, Math.min(halfW, snapped.u)),
    h: snapped.h,
  };
}

function hashPartSeed(seq: number, kindId: number, ts0: number, u: number): number {
  let h = (2166136261 ^ seq ^ (kindId * 374761393)) >>> 0;
  h = Math.imul(h ^ (Math.floor(ts0) | 0), 16777619) >>> 0;
  h = Math.imul(h ^ (Math.round(u) | 0), 2246822519) >>> 0;
  return h || 1;
}

function emitEvent(doc: Pick<Document, 'dispatchEvent'>, type: string, detail: unknown): void {
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(type, { detail }));
    } else {
      doc.dispatchEvent({ type, detail } as unknown as Event);
    }
  } catch {
    // Ignore host DOM listener exceptions cleanly.
  }
}

function computeEnclosedShelter(
  parts: readonly BuildingPartRecord[],
  circumferenceM: number,
): EnclosedShelterStatus {
  if (parts.length === 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return {
      sheltered: false,
      shelterCenter: null,
      radiusM: 0,
      wallCount: 0,
      roofCount: 0,
    };
  }

  let best: EnclosedShelterStatus | null = null;
  let bestHasBeacon = false;
  let evaluatedAny = false;

  const evalAnchor = (anchor: RingPos): void => {
    evaluatedAny = true;
    let wallCount = 0;
    let roofCount = 0;
    let hasBeacon = false;
    let maxR = 0;
    for (let j = 0; j < parts.length; j++) {
      const q = parts[j];
      if (!q) continue;
      const ds = deltaPosS(anchor, q.pos, circumferenceM);
      const du = q.pos.u - anchor.u;
      const d = Math.hypot(ds, du);
      if (d > SHELTER_GROUP_RADIUS_M) continue;
      if (d > maxR) maxR = d;
      if (q.kind === 'stone-wall') wallCount++;
      else if (q.kind === 'roof-slate') roofCount++;
      else if (q.kind === 'shelter-beacon') hasBeacon = true;
    }
    const sheltered = wallCount >= 3 && roofCount >= 1 && (hasBeacon || wallCount >= 4);
    const candidate: EnclosedShelterStatus = {
      sheltered,
      shelterCenter: sheltered ? anchor : null,
      radiusM: Math.round(maxR * 10) / 10,
      wallCount,
      roofCount,
    };
    if (!best) {
      best = candidate;
      bestHasBeacon = hasBeacon;
      return;
    }
    if (candidate.sheltered !== best.sheltered) {
      if (candidate.sheltered) {
        best = candidate;
        bestHasBeacon = hasBeacon;
      }
      return;
    }
    if (hasBeacon !== bestHasBeacon) {
      if (hasBeacon) {
        best = candidate;
        bestHasBeacon = hasBeacon;
      }
      return;
    }
    const score = candidate.wallCount + candidate.roofCount;
    const bestScore = best.wallCount + best.roofCount;
    if (score > bestScore || (score === bestScore && candidate.wallCount > best.wallCount)) {
      best = candidate;
      bestHasBeacon = hasBeacon;
    }
  };

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.kind === 'shelter-beacon' || p.kind === 'roof-slate' || p.kind === 'stone-wall') {
      evalAnchor(p.pos);
    }
  }
  if (!evaluatedAny && parts[0]) {
    evalAnchor(parts[0].pos);
  }
  return (
    best ?? {
      sheltered: false,
      shelterCenter: null,
      radiusM: 0,
      wallCount: 0,
      roofCount: 0,
    }
  );
}

/** Attaches the `?flags=building` modular snap-grid bridge cleanly to `app`. */
export function attachBuildingBridge(
  app: App,
  opts: AttachBuildingOptions = {},
): BuildingBridgeController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  acquireBuildingV3Styles(doc);
  const store = opts.store ?? createBrowserBuildingStore();
  const shared = isSharedWorldPath(win?.location?.pathname) ? playerEdits(app) : null;
  const ids = new Map<string, number>();
  function entityFor(id: number): string | undefined {
    for (const [entity, local] of ids) if (local === id) return entity;
    return undefined;
  }
  function canChange(rec: BuildingPartRecord): boolean {
    return !shared || !rec.author || rec.author === shared.client?.status().authorId;
  }
  const audioBridge = createBuildingAudioBridge({
    doc,
    win,
    enableAudio: opts.enableAudio,
    createAudio: opts.createAudio,
    storage: opts.storage,
  });
  const renderSender: BuildingRenderSender | null = opts.renderPort
    ? createBuildingRenderSender(opts.renderPort)
    : null;

  let stopped = false;
  let panelOpen = false;
  let selectedPart: BuildingPartKind = 'stone-wall';
  let snapEnabled = true;
  let yawDeg = 0;
  let currentSpec: RingSpec | undefined = app.spec;
  let currentKey = '';
  let parts: BuildingPartRecord[] = [];
  let nextPartId = 1;
  let shelter: EnclosedShelterStatus = {
    sheltered: false,
    shelterCenter: null,
    radiusM: 0,
    wallCount: 0,
    roofCount: 0,
  };
  let wasSheltered = false;
  let statusMessage = '';
  const buffer = createBuildingInstanceBuffer(BUILDING_MAX_PARTS);
  const previewBuffer = new Uint8Array(BUILDING_MAX_PARTS);
  let lastHud: BuildingHudDetail | null = null;
  let lastEnclosure: BuildingEnclosureDetail = evaluateBuildingEnclosure(
    parts,
    shelter,
    currentSpec,
    currentKey,
    undefined,
    false,
  );
  let lastBiomeHint: BuildingBiomeMaterialHint = resolveBuildingBiomeMaterialHint(currentSpec);
  let lastStripInfo: BuildingOptionBStripInfo = classifyBuildingOptionBStrip(
    currentSpec,
    undefined,
  );
  let hintEl: HTMLDivElement | null = null;
  let hintHowtoEl: HTMLDivElement | null = null;
  let hintBiomeEl: HTMLSpanElement | null = null;
  let hintBadgeEl: HTMLSpanElement | null = null;
  let hintCopyEl: HTMLSpanElement | null = null;
  let hintPresetBtn: HTMLButtonElement | null = null;
  let hintUndoBtn: HTMLButtonElement | null = null;
  // Aim-based placement (#4832): the target, the reticle that explains it, and the preview part.
  let lastAim: BuildAim = { state: 'unknown', pos: null, distM: null, ahead: false };
  // Moving a placed part (#4833). `held` is out of `parts` until it is put down or put back.
  let held: {
    rec: BuildingPartRecord;
    index: number;
    prevSelected: BuildingPartKind;
    prevYawDeg: number;
  } | null = null;
  /** The last completed move, so undo takes the part back instead of deleting it. */
  let lastMove: { newId: number; rec: BuildingPartRecord; index: number } | null = null;
  let lastAimKey = '';
  let reticleEl: HTMLDivElement | null = null;
  let reticleMarkEl: HTMLDivElement | null = null;
  let reticleLabelEl: HTMLDivElement | null = null;
  let aimRaf: SharedRafHandle | null = null;
  let flashTimer: ReturnType<typeof setTimeout> | null = null;
  let flashText = '';
  let pulsedPartId = 0;
  let pulseTimer: ReturnType<typeof setTimeout> | null = null;

  const onPresetClick = (): void => {
    if (stopped) return;
    applyBiomePreset();
  };

  const onUndoClick = (): void => {
    if (stopped) return;
    audioBridge.unlock();
    undoLastPart();
  };

  function removeHintStrip(): void {
    try {
      hintPresetBtn?.removeEventListener?.('click', onPresetClick);
      hintUndoBtn?.removeEventListener?.('click', onUndoClick);
      hintEl?.remove?.();
    } catch {
      // Isolate DOM removal errors on stub documents.
    }
    hintEl = null;
    hintHowtoEl = null;
    hintBiomeEl = null;
    hintBadgeEl = null;
    hintCopyEl = null;
    hintPresetBtn = null;
    hintUndoBtn = null;
  }

  function formatPartShortName(kind: BuildingPartKind): string {
    switch (kind) {
      case 'stone-wall':
        return 'Stone Wall';
      case 'timber-beam':
        return 'Timber Beam';
      case 'roof-slate':
        return 'Roof Slate';
      case 'alloy-strut':
        return 'Alloy Strut';
      case 'shelter-beacon':
        return 'Hearth Beacon';
    }
  }

  function syncHintStrip(): void {
    if (stopped || !doc || !currentSpec || !panelOpen) {
      if (hintEl) hintEl.hidden = true;
      return;
    }
    if (typeof doc.querySelector !== 'function' || typeof doc.createElement !== 'function') return;
    let panelEl: Element | null = null;
    try {
      panelEl = doc.querySelector('.aw-panel.aw-p-building');
    } catch {
      return;
    }
    if (!panelEl) return;

    if (!hintEl || hintEl.parentNode !== panelEl) {
      removeHintStrip();
      try {
        const root = doc.createElement('div');
        root.className = 'aw-bld-v3-hint';
        root.setAttribute('data-building-v3-hint', 'true');

        const howto = doc.createElement('div');
        howto.className = 'aw-bld-v4-howto';
        howto.setAttribute('data-building-howto', 'true');
        howto.textContent = BUILDING_HOWTO_HINT;

        const head = doc.createElement('div');
        head.className = 'aw-bld-v3-head';
        const biome = doc.createElement('span');
        biome.className = 'aw-bld-v3-biome';
        const badge = doc.createElement('span');
        badge.className = 'aw-bld-v3-badge';
        head.appendChild(biome);
        head.appendChild(badge);

        const copy = doc.createElement('span');
        copy.className = 'aw-bld-v3-copy';

        const actions = doc.createElement('div');
        actions.className = 'aw-bld-v4-actions';
        const presetBtn = doc.createElement('button');
        presetBtn.type = 'button';
        presetBtn.className = 'aw-bld-v4-preset';
        presetBtn.setAttribute('data-building-preset-btn', 'true');
        presetBtn.addEventListener('click', onPresetClick);

        const undoBtn = doc.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'aw-bld-v4-undo';
        undoBtn.setAttribute('data-building-undo-btn', 'true');
        undoBtn.setAttribute('aria-label', 'Undo last placed building part');
        undoBtn.addEventListener('click', onUndoClick);

        actions.appendChild(presetBtn);
        actions.appendChild(undoBtn);

        root.appendChild(howto);
        root.appendChild(head);
        root.appendChild(copy);
        root.appendChild(actions);
        panelEl.appendChild(root);

        hintEl = root;
        hintHowtoEl = howto;
        hintBiomeEl = biome;
        hintBadgeEl = badge;
        hintCopyEl = copy;
        hintPresetBtn = presetBtn;
        hintUndoBtn = undoBtn;
      } catch {
        return;
      }
    }

    if (
      !hintEl ||
      !hintHowtoEl ||
      !hintBiomeEl ||
      !hintBadgeEl ||
      !hintCopyEl ||
      !hintPresetBtn ||
      !hintUndoBtn
    ) {
      return;
    }
    hintEl.hidden = false;
    hintEl.setAttribute('data-generator', lastBiomeHint.generator);
    hintEl.setAttribute('data-glass-blocked', lastStripInfo.onOptionBWindow ? 'true' : 'false');
    hintHowtoEl.textContent = BUILDING_HOWTO_HINT;
    hintBiomeEl.textContent = `${lastBiomeHint.biomeName} · ${lastBiomeHint.paletteName}`;
    hintBadgeEl.textContent = lastStripInfo.anchorLabel;
    hintCopyEl.textContent = lastBiomeHint.materialHint;
    const presetActive = selectedPart === lastBiomeHint.recommendedPart;
    hintPresetBtn.setAttribute('aria-pressed', presetActive ? 'true' : 'false');
    hintPresetBtn.textContent = `Use ${formatPartShortName(lastBiomeHint.recommendedPart)}`;
    hintUndoBtn.disabled = parts.length === 0;
    hintUndoBtn.textContent = parts.length > 0 ? `Undo (${parts.length})` : 'Undo';
  }

  function packNow(): BuildingPartInstanceBuffer {
    const count = Math.min(BUILDING_MAX_PARTS, parts.length);
    buffer.count = count;
    const encFlag = shelter.sheltered ? 1 : 0;
    for (let i = 0; i < count; i++) {
      const rec = parts[i];
      if (!rec) continue;
      buffer.ts0[i] = rec.pos.ts0;
      buffer.s[i] = rec.pos.s;
      buffer.u[i] = rec.pos.u;
      buffer.h[i] = rec.pos.h;
      buffer.yawRad[i] = rec.yawRad;
      buffer.partKindId[i] = BUILDING_PART_KIND_ID[rec.kind];
      buffer.scaleX[i] = rec.scaleX;
      buffer.scaleY[i] = rec.scaleY;
      buffer.scaleZ[i] = rec.scaleZ;
      buffer.enclosed[i] = encFlag;
      buffer.patina[i] = rec.patina;
      buffer.seed[i] = rec.seed;
      previewBuffer[i] = rec.id === pulsedPartId ? BUILDING_PREVIEW_PLACED : BUILDING_PREVIEW_NONE;
    }
    return buffer;
  }

  function readAimView(): BuildAimView | null {
    let view:
      | ReturnType<NonNullable<typeof app.readCurrentView>>
      | ReturnType<NonNullable<typeof app.readLiveView>>
      | null
      | undefined;
    try {
      view = app.readCurrentView?.() ?? app.readLiveView?.();
    } catch {
      view = null;
    }
    const yaw = view?.look?.[0];
    const pitch = view?.look?.[1];
    if (!view || !isFinitePos(view.pos) || typeof yaw !== 'number' || typeof pitch !== 'number') {
      return null;
    }
    return { pos: view.pos, yaw, pitch };
  }

  function computeAim(): BuildAim {
    const spec = currentSpec;
    let ctx: ReturnType<typeof sharedMainRingContext> | null = null;
    if (spec) {
      try {
        ctx = sharedMainRingContext(spec);
      } catch {
        ctx = null;
      }
    }
    return resolveBuildAim({
      ctx,
      spec,
      view: readAimView(),
      parts,
      kind: selectedPart,
      yawRad: yawDeg * DEG_TO_RAD,
      maxParts: BUILDING_MAX_PARTS,
      snap: (pos) => (spec ? snapBuildingPos(pos, spec, snapEnabled) : pos),
    });
  }

  /**
   * What the renderer draws: the placed parts, plus one translucent green/red ghost preview part
   * at the aim target while Build is open and ground is in reach (#4832, #4839). The preview is
   * never stored or counted.
   */
  function buildRenderSnapshot(): BuildingStateSnapshot {
    const state = buildState();
    const n = Math.min(BUILDING_MAX_PARTS, parts.length);
    if (!panelOpen || !showsBuildPreview(lastAim) || n >= BUILDING_MAX_PARTS) {
      return {
        ...state,
        parts: { ...buffer, preview: previewBuffer } as BuildingPartInstanceBuffer,
      };
    }
    const kindId = BUILDING_PART_KIND_ID[selectedPart];
    buffer.ts0[n] = lastAim.pos.ts0;
    buffer.s[n] = lastAim.pos.s;
    buffer.u[n] = lastAim.pos.u;
    buffer.h[n] = lastAim.pos.h;
    buffer.yawRad[n] = yawDeg * DEG_TO_RAD;
    buffer.partKindId[n] = kindId;
    buffer.scaleX[n] = 1;
    buffer.scaleY[n] = 1;
    buffer.scaleZ[n] = 1;
    buffer.enclosed[n] = 0;
    buffer.patina[n] = 0;
    buffer.seed[n] = 1;
    previewBuffer[n] = buildPreviewMode(lastAim);
    return {
      ...state,
      count: n + 1,
      parts: { ...buffer, count: n + 1, preview: previewBuffer } as BuildingPartInstanceBuffer,
    };
  }

  function clearPlacedPulse(): void {
    if (pulseTimer !== null) {
      clearTimeout(pulseTimer);
      pulseTimer = null;
    }
    pulsedPartId = 0;
  }

  function triggerPlacedPulse(partId: number): void {
    clearPlacedPulse();
    if (stopped || partId <= 0) return;
    pulsedPartId = partId;
    pulseTimer = setTimeout(() => {
      pulseTimer = null;
      if (stopped) return;
      pulsedPartId = 0;
      packNow();
      sendRender();
    }, BUILD_PLACED_PULSE_MS);
  }

  function sendRender(): void {
    if (!renderSender) return;
    renderSender.send(currentSpec ? buildRenderSnapshot() : null, isReducedMotionPreferred(win));
  }

  function ensureReticle(): void {
    if (reticleEl || !doc || typeof doc.createElement !== 'function' || !doc.body) return;
    const root = doc.createElement('div');
    root.className = BUILD_RETICLE_CLASS;
    root.hidden = true;
    const mark = doc.createElement('div');
    mark.className = 'aw-bld-reticle-mark';
    mark.setAttribute('aria-hidden', 'true');
    const label = doc.createElement('div');
    label.className = 'aw-bld-reticle-label';
    label.setAttribute('role', 'status');
    label.setAttribute('aria-live', 'polite');
    root.append(label, mark);
    doc.body.append(root);
    reticleEl = root;
    reticleMarkEl = mark;
    reticleLabelEl = label;
  }

  function syncReticle(): void {
    if (!reticleEl || !reticleMarkEl || !reticleLabelEl) return;
    const show = panelOpen && !stopped;
    if (reticleEl.hidden !== !show) reticleEl.hidden = !show;
    if (!show) return;
    const aimedIdx = aimedIndex(lastAim);
    const aimedKind = aimedIdx >= 0 ? parts[aimedIdx]?.kind : undefined;
    // Aiming at a placed part is not an error, even when the same part cannot go there again.
    const blocked = lastAim.state !== 'ok' && lastAim.state !== 'unknown' && !aimedKind;
    const state = blocked && !flashText ? 'blocked' : 'ok';
    if (reticleEl.dataset.state !== state) reticleEl.dataset.state = state;
    const flash = flashText ? 'placed' : '';
    if ((reticleEl.dataset.flash ?? '') !== flash) reticleEl.dataset.flash = flash;
    // The mark's shape changes with the state as well as its colour: a square frame when the
    // part can go here, a dashed circle with a cross when it cannot.
    const glyph = flashText ? '✓' : blocked ? '×' : '';
    if (reticleMarkEl.textContent !== glyph) reticleMarkEl.textContent = glyph;
    const text =
      flashText ||
      (held
        ? buildMoveLabel(held.rec.kind, lastAim.state === 'ok' || lastAim.state === 'unknown')
        : aimedKind
          ? buildAdjustLabel(aimedKind)
          : buildAimLabel(lastAim, selectedPart));
    if (reticleLabelEl.textContent !== text) reticleLabelEl.textContent = text;
  }

  /** Recomputes the aim; re-sends the preview only when the target or the part changed. */
  function refreshAim(force = false): void {
    if (stopped) return;
    lastAim = panelOpen ? computeAim() : { state: 'unknown', pos: null, distM: null, ahead: false };
    const p = lastAim.pos;
    const key = panelOpen
      ? `${lastAim.state}|${p ? `${p.ts0}:${p.s}:${p.u}:${p.h}` : '-'}|${selectedPart}|${yawDeg}|${parts.length}`
      : 'closed';
    const changed = key !== lastAimKey;
    lastAimKey = key;
    if (changed || force) sendRender();
    syncReticle();
  }

  function flashPlaced(text: string): void {
    flashText = text;
    if (flashTimer !== null) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashTimer = null;
      flashText = '';
      syncReticle();
    }, BUILD_PLACED_FLASH_MS);
    syncReticle();
  }

  /**
   * Place and B both come here: the part goes where the reticle is, or not at all with the
   * reason shown. When the aim cannot be worked out (no view direction, no terrain), it falls
   * back to the player's own position, as before #4832.
   */
  function placeAtAim(): boolean {
    if (stopped) return false;
    const aim = computeAim();
    lastAim = aim;
    if (aim.state === 'unknown') {
      const { pos } = readLivePosAndYaw();
      const placed = pos ? placePartAt(selectedPart, pos, yawDeg) : false;
      if (placed) finishMove();
      return placed;
    }
    if (aim.state !== 'ok' || !aim.pos) {
      statusMessage = buildAimLabel(aim, selectedPart);
      safeObsEvent('building.part.blocked', { kind: selectedPart, reason: aim.state });
      recomputeAndPublish(false);
      syncReticle();
      return false;
    }
    const kind = selectedPart;
    const moving = held !== null;
    const ok = placePartAt(kind, aim.pos, yawDeg);
    if (ok) {
      finishMove();
      const name = buildPartLabel(kind);
      flashPlaced(
        `${name.charAt(0).toUpperCase()}${name.slice(1)} ${moving ? 'moved' : 'placed'} · Ctrl+Z to undo`,
      );
    }
    refreshAim(true);
    return ok;
  }

  /** The placed part in the aimed cell; none while Build is closed or a part is held. */
  function aimedIndex(aim: BuildAim): number {
    if (!panelOpen || held || !currentSpec) return -1;
    return partIndexAtAim(parts, aim.pos, currentSpec.circumferenceM);
  }

  function freshAimedIndex(): number {
    if (stopped || !panelOpen || held) return -1;
    lastAim = computeAim();
    return aimedIndex(lastAim);
  }

  function partSummary(rec: BuildingPartRecord): { kind: BuildingPartKind; yawDeg: number } {
    return { kind: rec.kind, yawDeg: normalizeBuildingYawDeg(Math.round(rec.yawRad / DEG_TO_RAD)) };
  }

  function saveParts(): void {
    if (shared) return;
    try {
      store.save({ version: 1, ringKey: currentKey, parts });
    } catch {
      // Continue live state even if storage quota is exceeded.
    }
  }

  /** Called after the held part has been placed again: remember the move for undo. */
  function finishMove(): void {
    if (!held) return;
    const placed = parts.at(-1);
    lastMove = placed ? { newId: placed.id, rec: held.rec, index: held.index } : null;
    selectedPart = held.prevSelected;
    yawDeg = held.prevYawDeg;
    held = null;
    safeObsEvent('building.part.moved', { kind: placed?.kind, count: parts.length });
    recomputeAndPublish(false);
  }

  function pickUpAimed(): boolean {
    const idx = freshAimedIndex();
    if (idx < 0 || !parts[idx] || !canChange(parts[idx])) return false;
    const [rec] = parts.splice(idx, 1);
    if (!rec) return false;
    if (rec.id === pulsedPartId) clearPlacedPulse();
    held = { rec, index: idx, prevSelected: selectedPart, prevYawDeg: yawDeg };
    lastMove = null;
    const summary = partSummary(rec);
    selectedPart = summary.kind;
    yawDeg = summary.yawDeg;
    statusMessage = `Moving ${buildPartLabel(rec.kind)}`;
    saveParts();
    safeObsEvent('building.part.picked-up', { kind: rec.kind, count: parts.length });
    recomputeAndPublish(true);
    refreshAim(true);
    return true;
  }

  function cancelMove(): boolean {
    if (!held) return false;
    const { rec, index, prevSelected, prevYawDeg } = held;
    held = null;
    parts.splice(Math.min(index, parts.length), 0, rec);
    selectedPart = prevSelected;
    yawDeg = prevYawDeg;
    statusMessage = `Put the ${buildPartLabel(rec.kind)} back`;
    saveParts();
    recomputeAndPublish(true);
    if (!stopped) refreshAim(true);
    return true;
  }

  function rotateAimed(): boolean {
    const idx = freshAimedIndex();
    const rec = idx >= 0 ? parts[idx] : undefined;
    if (!rec || !canChange(rec)) return false;
    const nextDeg = normalizeBuildingYawDeg(partSummary(rec).yawDeg + 90);
    const rotated = { ...rec, yawRad: nextDeg * DEG_TO_RAD };
    const entity = entityFor(rec.id);
    if (shared && (!entity || !shared.submit(currentKey, placeCommand(entity, rotated))))
      return false;
    parts[idx] = rotated;
    lastMove = null;
    statusMessage = `Turned ${buildPartLabel(rec.kind)} to ${nextDeg}°`;
    saveParts();
    safeObsEvent('building.part.rotated', { kind: rec.kind, yawDeg: nextDeg });
    recomputeAndPublish(true);
    refreshAim(true);
    return true;
  }

  function removeAimed(): boolean {
    const idx = freshAimedIndex();
    if (idx < 0) return false;
    const ok = removeIndex(idx);
    if (ok) refreshAim(true);
    return ok;
  }

  function buildState(): BuildingStateSnapshot {
    return {
      active: Boolean(currentSpec),
      ringKey: currentKey,
      count: parts.length,
      enclosedShelter: shelter,
      parts: buffer,
    };
  }

  function buildHudDetail(livePos?: RingPos): BuildingHudDetail {
    const candidatePos =
      livePos && currentSpec ? snapBuildingPos(livePos, currentSpec, snapEnabled) : livePos;
    const rawValidation = validateBuildingPlacement(
      currentSpec,
      livePos,
      parts.length,
      BUILDING_MAX_PARTS,
    );
    const validation =
      rawValidation.valid && candidatePos
        ? validateBuildingPlacement(currentSpec, candidatePos, parts.length, BUILDING_MAX_PARTS)
        : rawValidation;
    const aimKnown = panelOpen && lastAim.state !== 'unknown';
    return {
      active: Boolean(currentSpec),
      visible: panelOpen,
      selectedPart,
      yawDeg,
      snapEnabled,
      count: parts.length,
      maxParts: BUILDING_MAX_PARTS,
      validPlacement: aimKnown ? lastAim.state === 'ok' : validation.valid,
      placementReason:
        aimKnown && lastAim.state !== 'ok'
          ? buildAimLabel(lastAim, selectedPart)
          : validation.reason,
      enclosedShelter: {
        sheltered: shelter.sheltered,
        wallCount: shelter.wallCount,
        roofCount: shelter.roofCount,
        radiusM: shelter.radiusM,
      },
      statusMessage,
    };
  }

  function readLivePosAndYaw(): { pos: RingPos | undefined; yawRad: number } {
    let view:
      | ReturnType<NonNullable<typeof app.readCurrentView>>
      | ReturnType<NonNullable<typeof app.readLiveView>>
      | null
      | undefined;
    try {
      view = app.readCurrentView?.() ?? app.readLiveView?.();
    } catch {
      view = null;
    }
    const rawYaw = view?.look?.[0];
    return {
      pos: isFinitePos(view?.pos) ? view.pos : undefined,
      yawRad: typeof rawYaw === 'number' && Number.isFinite(rawYaw) ? rawYaw : 0,
    };
  }

  function recomputeAndPublish(emitRender = true): void {
    const C = currentSpec?.circumferenceM ?? 1;
    shelter = computeEnclosedShelter(parts, C);
    if (shelter.sheltered && !wasSheltered) {
      safeObsEvent('building.shelter.enclosed', {
        walls: shelter.wallCount,
        roofs: shelter.roofCount,
      });
    }
    wasSheltered = shelter.sheltered;
    packNow();

    const { pos } = readLivePosAndYaw();
    lastBiomeHint = resolveBuildingBiomeMaterialHint(currentSpec);
    lastStripInfo = classifyBuildingOptionBStrip(currentSpec, pos);
    lastEnclosure = evaluateBuildingEnclosure(
      parts,
      shelter,
      currentSpec,
      currentKey,
      pos,
      !stopped,
    );
    try {
      audioBridge.sync(parts, shelter, currentSpec, pos);
    } catch {
      // Ignore isolated audio sync errors.
    }

    const hud = buildHudDetail(pos);
    lastHud = hud;
    if (emitRender) {
      const renderSnapshot = currentSpec ? buildState() : null;
      try {
        opts.onRenderSync?.(renderSnapshot);
      } catch {
        // Ignore isolated render listener errors.
      }
      sendRender();
      if (doc && renderSnapshot) {
        emitEvent(doc, BUILDING_RENDER_EVENT, renderSnapshot);
      }
    }
    if (doc) {
      emitEvent(doc, BUILDING_HUD_EVENT, hud);
      emitEvent(doc, BUILDING_ENCLOSURE_EVENT, lastEnclosure);
    }
    syncHintStrip();
  }

  function loadForRing(spec: RingSpec | undefined): void {
    clearPlacedPulse();
    currentSpec = spec;
    statusMessage = '';
    try {
      audioBridge.onRingSwap(spec);
    } catch {
      // Ignore isolated audio ring-swap errors.
    }
    if (!spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
      currentSpec = undefined;
      currentKey = '';
      parts = [];
      nextPartId = 1;
      wasSheltered = false;
      recomputeAndPublish(true);
      return;
    }
    currentKey = ringKey(spec);
    ids.clear();
    shared?.refresh();
    let savedParts: readonly BuildingPartRecord[] = [];
    try {
      if (!shared) savedParts = store.load(currentKey).parts;
    } catch {
      savedParts = [];
    }
    parts = savedParts.filter((p) => !isBuildingPosOnOptionBWindow(spec, p.pos));
    let maxId = 0;
    for (const p of parts) {
      if (p.id > maxId && p.id < Number.MAX_SAFE_INTEGER) maxId = p.id;
    }
    nextPartId = maxId + 1;
    wasSheltered = false;
    recomputeAndPublish(true);
  }

  function allocatePartId(): number {
    if (nextPartId < Number.MAX_SAFE_INTEGER) {
      return nextPartId++;
    }
    const used = new Set<number>();
    for (const p of parts) used.add(p.id);
    let id = 1;
    while (used.has(id)) id++;
    nextPartId = id + 1;
    return id;
  }

  function placePartAt(kind: BuildingPartKind, rawPos: RingPos, partYawDeg = yawDeg): boolean {
    if (
      stopped ||
      !currentSpec ||
      !isValidBuildingPartKind(kind) ||
      parts.length >= BUILDING_MAX_PARTS ||
      !isFinitePos(rawPos) ||
      !Number.isFinite(currentSpec.circumferenceM) ||
      currentSpec.circumferenceM <= 0
    ) {
      return false;
    }
    lastMove = null;
    const snapped = snapBuildingPos(rawPos, currentSpec, snapEnabled);
    if (isBuildingPosOnOptionBWindow(currentSpec, snapped)) {
      statusMessage = "Cannot build on O'Neill glass window strip — step onto a solid Land Strip.";
      recomputeAndPublish(false);
      return false;
    }
    const normDeg = normalizeBuildingYawDeg(partYawDeg);
    const seq = shared && held ? held.rec.id : allocatePartId();
    const kindId = BUILDING_PART_KIND_ID[kind];
    const rec: BuildingPartRecord = {
      id: seq,
      kind,
      kindId,
      pos: snapped,
      yawRad: normDeg * DEG_TO_RAD,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      enclosed: false,
      patina: 0,
      seed: hashPartSeed(seq, kindId, snapped.ts0, snapped.u),
      createdTick: 0,
    };
    if (shared) {
      const entity = held ? entityFor(seq) : crypto.randomUUID();
      if (!entity || !shared.submit(currentKey, placeCommand(entity, rec))) {
        statusMessage = 'Shared placement unavailable.';
        recomputeAndPublish(false);
        return false;
      }
      ids.set(entity, seq);
    }
    parts.push(rec);
    statusMessage = `Placed ${buildPartLabel(kind)}`;
    saveParts();
    safeObsEvent('building.part.placed', { kind, count: parts.length });
    triggerPlacedPulse(rec.id);
    recomputeAndPublish(true);
    const { pos, yawRad } = readLivePosAndYaw();
    try {
      audioBridge.onPlace(kind, snapped, shelter, currentSpec, pos, yawRad);
    } catch {
      // Ignore isolated audio placement cue errors.
    }
    return true;
  }

  function removeNearest(refPos: RingPos): boolean {
    if (
      stopped ||
      !currentSpec ||
      parts.length === 0 ||
      !isFinitePos(refPos) ||
      !Number.isFinite(currentSpec.circumferenceM) ||
      currentSpec.circumferenceM <= 0
    ) {
      return false;
    }
    const C = currentSpec.circumferenceM;
    let bestIdx = -1;
    let bestDist = REMOVE_MAX_RADIUS_M;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (!p) continue;
      const ds = deltaPosS(refPos, p.pos, C);
      const du = p.pos.u - refPos.u;
      const dh = p.pos.h - refPos.h;
      const d = Math.hypot(ds, du, dh);
      if (d <= bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) {
      bestIdx = parts.length - 1;
    }
    return removeIndex(bestIdx);
  }

  function removeIndex(index: number): boolean {
    lastMove = null;
    if (shared) {
      const rec = parts[index];
      const entity = rec && entityFor(rec.id);
      if (
        !currentSpec ||
        !rec ||
        !entity ||
        !canChange(rec) ||
        !shared.submit(currentKey, removeCommand(entity, rec, currentSpec.circumferenceM))
      )
        return false;
    }
    const [removed] = parts.splice(index, 1);
    if (!removed) return false;
    if (removed.id === pulsedPartId) clearPlacedPulse();
    statusMessage = `Removed ${removed.kind}`;
    saveParts();
    safeObsEvent('building.part.removed', { kind: removed.kind, count: parts.length });
    recomputeAndPublish(true);
    const { pos, yawRad } = readLivePosAndYaw();
    if (!currentSpec) return true;
    try {
      audioBridge.onRemove(removed.kind, removed.pos, shelter, currentSpec, pos, yawRad);
    } catch {
      // Ignore isolated audio removal cue errors.
    }
    return true;
  }

  function undoLastPart(): boolean {
    if (stopped || !currentSpec) return false;
    // A part being carried: undo puts it back. A finished move: undo takes it back.
    if (held) return cancelMove();
    if (lastMove && parts.at(-1)?.id === lastMove.newId) {
      const { rec, index } = lastMove;
      const entity = entityFor(rec.id);
      if (shared && (!entity || !shared.submit(currentKey, placeCommand(entity, rec))))
        return false;
      lastMove = null;
      parts.pop();
      parts.splice(Math.min(index, parts.length), 0, rec);
      statusMessage = `Moved the ${buildPartLabel(rec.kind)} back`;
      saveParts();
      safeObsEvent('building.part.moved', { kind: rec.kind, count: parts.length, undo: true });
      recomputeAndPublish(true);
      refreshAim(true);
      return true;
    }
    lastMove = null;
    if (parts.length === 0) return false;
    if (shared) return removeIndex(parts.findLastIndex(canChange));
    const removed = parts.pop();
    if (!removed) return false;
    if (removed.id === pulsedPartId) clearPlacedPulse();
    statusMessage = `Undid ${removed.kind}`;
    try {
      store.save({ version: 1, ringKey: currentKey, parts });
    } catch {
      // Continue live state even if storage quota is exceeded.
    }
    safeObsEvent('building.part.removed', { kind: removed.kind, count: parts.length, undo: true });
    recomputeAndPublish(true);
    const { pos, yawRad } = readLivePosAndYaw();
    try {
      audioBridge.onRemove(removed.kind, removed.pos, shelter, currentSpec, pos, yawRad);
    } catch {
      // Ignore isolated audio removal cue errors.
    }
    return true;
  }

  function applyBiomePreset(): BuildingPartKind {
    if (stopped) return selectedPart;
    lastBiomeHint = resolveBuildingBiomeMaterialHint(currentSpec);
    selectedPart = lastBiomeHint.recommendedPart;
    yawDeg = normalizeBuildingYawDeg(lastBiomeHint.recommendedYawDeg);
    statusMessage = `Applied ${lastBiomeHint.paletteName} (${formatPartShortName(selectedPart)})`;
    recomputeAndPublish(false);
    if (panelOpen) refreshAim();
    return selectedPart;
  }

  function cyclePart(delta: 1 | -1): void {
    const idx = BUILDING_PART_KINDS.indexOf(selectedPart);
    const cur = Math.max(idx, 0);
    const nextIdx = (cur + delta + BUILDING_PART_KINDS.length) % BUILDING_PART_KINDS.length;
    const nextKind = BUILDING_PART_KINDS[nextIdx] ?? 'stone-wall';
    selectedPart = nextKind;
    statusMessage = `Selected ${formatPartShortName(nextKind)}`;
    recomputeAndPublish(false);
    if (panelOpen) refreshAim();
  }

  function setPanelOpen(open: boolean): void {
    if (stopped) return;
    panelOpen = open;
    if (open) {
      ensureReticle();
      if (
        !aimRaf &&
        win &&
        typeof win.requestAnimationFrame === 'function' &&
        typeof win.cancelAnimationFrame === 'function'
      ) {
        aimRaf = subscribeSharedRaf(() => refreshAim(), { win, doc, intervalMs: 50 });
      } else {
        aimRaf?.resume();
      }
    } else {
      // A part still in hand goes back where it was: closing Build never loses one.
      cancelMove();
      aimRaf?.pause();
      flashText = '';
    }
    refreshAim(true);
    recomputeAndPublish(false);
  }

  const onReady = (): void => {
    if (stopped || !doc) return;
    emitEvent(doc, BUILDING_HUD_EVENT, lastHud ?? buildHudDetail());
    syncHintStrip();
  };

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<BuildingActionDetail>).detail;
    if (
      !detail ||
      typeof detail !== 'object' ||
      Array.isArray(detail) ||
      !Object.hasOwn(detail, 'action')
    ) {
      return;
    }
    if (detail.action === 'select-part') {
      if (!Object.hasOwn(detail, 'partKind') || !isValidBuildingPartKind(detail.partKind)) return;
      selectedPart = detail.partKind;
      statusMessage = '';
      recomputeAndPublish(false);
      if (panelOpen) refreshAim();
    } else if (detail.action === 'place-part') {
      if (!Object.hasOwn(detail, 'partKind') || !isValidBuildingPartKind(detail.partKind)) return;
      audioBridge.unlock();
      selectedPart = detail.partKind;
      yawDeg = normalizeBuildingYawDeg(Object.hasOwn(detail, 'yawDeg') ? detail.yawDeg : yawDeg);
      if (Object.hasOwn(detail, 'snapEnabled') && typeof detail.snapEnabled === 'boolean') {
        snapEnabled = detail.snapEnabled;
      }
      placeAtAim();
    } else if (detail.action === 'rotate-step') {
      if (
        !Object.hasOwn(detail, 'deltaDeg') ||
        typeof detail.deltaDeg !== 'number' ||
        !Number.isFinite(detail.deltaDeg)
      ) {
        return;
      }
      yawDeg = normalizeBuildingYawDeg(yawDeg + detail.deltaDeg);
      recomputeAndPublish(false);
      if (panelOpen) refreshAim();
    } else if (detail.action === 'toggle-snap') {
      if (!Object.hasOwn(detail, 'snapEnabled') || typeof detail.snapEnabled !== 'boolean') return;
      snapEnabled = detail.snapEnabled;
      recomputeAndPublish(false);
      if (panelOpen) refreshAim();
    } else if (detail.action === 'remove-nearest') {
      audioBridge.unlock();
      let view:
        | ReturnType<NonNullable<typeof app.readCurrentView>>
        | ReturnType<NonNullable<typeof app.readLiveView>>
        | null
        | undefined;
      try {
        view = app.readCurrentView?.() ?? app.readLiveView?.();
      } catch {
        view = null;
      }
      // Remove takes the part aimed at (#4833); with none, the nearest as before.
      if (!removeAimed() && view) removeNearest(view.pos);
    }
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (panelOpen && shouldCloseBuildingOnEscape(ev, doc)) {
      ev.preventDefault();
      ev.stopPropagation?.();
      // Esc with a part in hand puts it back; Esc again closes Build.
      if (!cancelMove()) setPanelOpen(false);
      return;
    }
    if (!shouldIgnoreBuildingHotkey(ev, doc)) {
      ev.preventDefault();
      setPanelOpen(!panelOpen);
      return;
    }
    if (!panelOpen) return;
    const keyAction = resolveBuildingPanelKeyAction(ev, doc);
    if (!keyAction) return;
    // E and Delete only act on a part being aimed at; otherwise the key stays the game's.
    if ((keyAction === 'pick-up' || keyAction === 'remove') && freshAimedIndex() < 0) return;
    ev.preventDefault();
    ev.stopPropagation?.();
    if (keyAction === 'pick-up') {
      audioBridge.unlock();
      pickUpAimed();
    } else if (keyAction === 'remove') {
      audioBridge.unlock();
      removeAimed();
    } else if (keyAction === 'rotate' && rotateAimed()) {
      // Turned the placed part in place.
    } else if (keyAction === 'place') {
      audioBridge.unlock();
      placeAtAim();
    } else if (keyAction === 'rotate') {
      yawDeg = normalizeBuildingYawDeg(yawDeg + 90);
      statusMessage = `Rotated ${yawDeg}°`;
      refreshAim();
      recomputeAndPublish(false);
    } else if (keyAction === 'prev-part') {
      cyclePart(-1);
    } else if (keyAction === 'next-part') {
      cyclePart(1);
    } else if (keyAction === 'undo') {
      audioBridge.unlock();
      undoLastPart();
    }
  };

  doc?.addEventListener(BUILDING_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(BUILDING_ACTION_EVENT, onAction as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener, true);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next) return;
    cancelMove();
    loadForRing(next.spec);
  });

  loadForRing(app.spec);
  const offShared = shared?.subscribe((ops, ring) => {
    if (stopped || !currentSpec || ring !== currentKey) return;
    const projected = projectParts(ops, ids, allocatePartId);
    if (held && !entityFor(held.rec.id)) {
      selectedPart = held.prevSelected;
      yawDeg = held.prevYawDeg;
      held = null;
    }
    parts = projected.filter((rec) => rec.id !== held?.rec.id);
    recomputeAndPublish(true);
    refreshAim(true);
  });

  return {
    get panelOpen() {
      return panelOpen;
    },
    getState: buildState,
    getEnclosure: () => lastEnclosure,
    getBiomeHint: () => lastBiomeHint,
    getStripInfo: () => lastStripInfo,
    placePartAt,
    placeAtAim,
    getAim: () => lastAim,
    getAimedPart() {
      const rec = parts[freshAimedIndex()];
      return rec ? partSummary(rec) : null;
    },
    getHeldPart: () => (held ? partSummary(held.rec) : null),
    pickUpAimed,
    cancelMove,
    rotateAimed,
    removeAimed,
    undoLastPart,
    applyBiomePreset,
    packNow,
    setPanelOpen,
    stop() {
      if (stopped) return;
      cancelMove();
      stopped = true;
      offShared?.();
      aimRaf?.dispose();
      aimRaf = null;
      if (flashTimer !== null) clearTimeout(flashTimer);
      flashTimer = null;
      clearPlacedPulse();
      reticleEl?.remove();
      reticleEl = null;
      reticleMarkEl = null;
      reticleLabelEl = null;
      removeHintStrip();
      releaseBuildingV3Styles(doc);
      offRing?.();
      try {
        audioBridge.stop();
      } catch {
        // Ignore isolated audio teardown errors.
      }
      try {
        opts.onRenderSync?.(null);
      } catch {
        // Ignore isolated render listener errors.
      }
      renderSender?.clear(currentKey || undefined);
      renderSender?.close();
      doc?.removeEventListener(BUILDING_READY_EVENT, onReady as EventListener);
      doc?.removeEventListener(BUILDING_ACTION_EVENT, onAction as EventListener);
      win?.removeEventListener('keydown', onKeyDown as EventListener, true);
      lastHud = null;
      lastEnclosure = evaluateBuildingEnclosure(
        parts,
        shelter,
        currentSpec,
        currentKey,
        undefined,
        false,
      );
      if (doc) {
        emitEvent(doc, BUILDING_HUD_EVENT, {
          active: false,
          visible: false,
          selectedPart,
          yawDeg,
          snapEnabled,
          count: 0,
          maxParts: BUILDING_MAX_PARTS,
          validPlacement: false,
          placementReason: 'Inactive',
          enclosedShelter: {
            sheltered: false,
            wallCount: 0,
            roofCount: 0,
            radiusM: 0,
          },
        });
        emitEvent(doc, BUILDING_ENCLOSURE_EVENT, lastEnclosure);
        emitEvent(doc, BUILDING_RENDER_EVENT, {
          active: false,
          ringKey: currentKey,
          count: 0,
          enclosedShelter: shelter,
          parts: createBuildingInstanceBuffer(BUILDING_MAX_PARTS),
        });
      }
    },
  };
}
