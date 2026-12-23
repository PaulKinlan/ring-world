import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { hasOpenModalDialog, isEditableKeyTarget } from '../../keyboard-guards.ts';
import type { SharedRafHandle } from '../../shared/raf-loop.ts';
import type { FeatureFlag } from '../../skeleton/flags.ts';
import type { BuildAim } from '../aim.ts';
import type { BuildingAudioCreator } from '../audio.ts';
import type { BuildingBiomeMaterialHint } from '../biome-hints.ts';
import type { BuildingEnclosureDetail, BuildingOptionBStripInfo } from '../enclosure.ts';
import type { BuildingRenderSender } from '../render-bridge.ts';
import type { BuildingSharedSync, SharedPartMeta } from '../shared-sync.ts';
import type { BuildingStore } from '../store.ts';
import {
  BUILDING_PART_KIND_ID,
  type BuildingHudDetail,
  type BuildingPartInstanceBuffer,
  type BuildingPartKind,
  type BuildingPartRecord,
  type BuildingStateSnapshot,
  type EnclosedShelterStatus,
  normalizeBuildingYawDeg,
  snapBuildingGridPos,
} from '../types.ts';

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

const NO_ACTIVE_DOC = { activeElement: null } as const;
export const REMOVE_MAX_RADIUS_M = 16;
export const DEG_TO_RAD = Math.PI / 180;

export interface BuildingBridgeController {
  readonly panelOpen: boolean;
  getState(): BuildingStateSnapshot;
  getEnclosure(): BuildingEnclosureDetail;
  getBiomeHint(): BuildingBiomeMaterialHint;
  getStripInfo(): BuildingOptionBStripInfo;
  placePartAt(kind: BuildingPartKind, rawPos: RingPos, yawDeg?: number, mat?: number): boolean;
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
  /** Override the discovered page registry for isolated bridge fixtures. */
  readonly registeredFlags?: readonly FeatureFlag[];
  readonly doc?: Document;
  readonly win?: Window;
  readonly store?: BuildingStore;
  readonly renderPort?: MessagePort | null;
  readonly onRenderSync?: (snapshot: BuildingStateSnapshot | null) => void;
  readonly enableAudio?: boolean;
  readonly createAudio?: BuildingAudioCreator;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  readonly pathname?: string;
  readonly sharedMode?: boolean;
}

interface BuildingHeldPart {
  readonly rec: BuildingPartRecord;
  readonly index: number;
  readonly prevSelected: BuildingPartKind;
  readonly prevYawDeg: number;
  readonly meta: SharedPartMeta | null;
}

interface BuildingCompletedMove {
  readonly newId: number;
  readonly rec: BuildingPartRecord;
  readonly index: number;
  readonly oldMeta: SharedPartMeta | null;
}

export interface BuildingBridgeState {
  stopped: boolean;
  panelOpen: boolean;
  readonly choices: readonly BuildingPartKind[];
  selectedMat: number | undefined;
  selectedPart: BuildingPartKind;
  snapEnabled: boolean;
  yawDeg: number;
  currentSpec: RingSpec | undefined;
  currentKey: string;
  parts: BuildingPartRecord[];
  sidekickParts: readonly BuildingPartRecord[];
  nextPartId: number;
  shelter: EnclosedShelterStatus;
  wasSheltered: boolean;
  statusMessage: string;
  readonly buffer: BuildingPartInstanceBuffer;
  readonly previewBuffer: Uint8Array;
  readonly ownership: Uint8Array;
  packedViewer: string | null;
  lastHud: BuildingHudDetail | null;
  lastEnclosure: BuildingEnclosureDetail;
  lastBiomeHint: BuildingBiomeMaterialHint;
  lastStripInfo: BuildingOptionBStripInfo;
  lastAim: BuildAim;
  held: BuildingHeldPart | null;
  lastMove: BuildingCompletedMove | null;
  lastAimKey: string;
  aimRaf: SharedRafHandle | null;
  flashTimer: ReturnType<typeof setTimeout> | null;
  flashText: string;
  pulsedPartId: number;
  pulseTimer: ReturnType<typeof setTimeout> | null;
  readonly renderSender: BuildingRenderSender | null;
  sharedSync: BuildingSharedSync | null;
}

export interface BuildingBridgeUiRefs {
  hintEl: HTMLDivElement | null;
  hintHowtoEl: HTMLDivElement | null;
  hintBiomeEl: HTMLSpanElement | null;
  hintBadgeEl: HTMLSpanElement | null;
  hintCopyEl: HTMLSpanElement | null;
  hintPresetBtn: HTMLButtonElement | null;
  hintUndoBtn: HTMLButtonElement | null;
  reticleEl: HTMLDivElement | null;
  reticleMarkEl: HTMLDivElement | null;
  reticleLabelEl: HTMLDivElement | null;
}

export function isReducedMotionPreferred(win: Window | undefined): boolean {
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

export function isValidBuildingPartKind(kind: unknown): kind is BuildingPartKind {
  return typeof kind === 'string' && Object.hasOwn(BUILDING_PART_KIND_ID, kind);
}

export function safeObsEvent(name: string, payload: Record<string, unknown>): void {
  try {
    obs.event(name, payload);
  } catch {
    // Telemetry isolation: never disrupt building bridge state.
  }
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

export function hashPartSeed(seq: number, kindId: number, ts0: number, u: number): number {
  let h = (2166136261 ^ seq ^ (kindId * 374761393)) >>> 0;
  h = Math.imul(h ^ (Math.floor(ts0) | 0), 16777619) >>> 0;
  h = Math.imul(h ^ (Math.round(u) | 0), 2246822519) >>> 0;
  return h || 1;
}

export function emitEvent(
  doc: Pick<Document, 'dispatchEvent'>,
  type: string,
  detail: unknown,
): void {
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

export function formatPartShortName(kind: BuildingPartKind): string {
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
    default:
      return kind.replaceAll('-', ' ');
  }
}

export function partSummary(rec: BuildingPartRecord): { kind: BuildingPartKind; yawDeg: number } {
  return { kind: rec.kind, yawDeg: normalizeBuildingYawDeg(Math.round(rec.yawRad / DEG_TO_RAD)) };
}
