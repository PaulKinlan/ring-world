// Bridge between App lifecycle, `@arcward/sim` gear progression, storage, and `ui-gear`.
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey as formatCanonicalRingKey } from '@arcward/ringspec';
import {
  activateShelterBeacon,
  countPackItem,
  createWorld,
  deployShelterBeacon,
  exportGearSnapshot,
  GEAR_ACTION_EVENT,
  GEAR_FLAG,
  GEAR_HUD_EVENT,
  GEAR_READY_EVENT,
  type GearActionDetail,
  type GearHudDetail,
  type GearOperationResult,
  type GearSnapshot,
  getGearHudDetail,
  getInventoryPack,
  grantPackItem,
  INVENTORY_HUD_EVENT,
  type InventoryHudDetail,
  importGearSnapshot,
  repairArtificialLightRelay,
  repairTransitRelayWithGear,
  selectSurveyLens,
  setEquippedSuitGear,
  setGearEnabled,
  setRing,
  unlockAndEquipSuitGear,
  unlockSurveyLens,
  type World,
} from '@arcward/sim';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  GEAR_BIOME_TUNINGS,
  GEAR_TUNING_GENERATORS,
  type GearBiomeTuning,
  type GearThermalCloakTier,
  type GearTorchOutputMode,
  hasCuratedGearBiomeTuning,
  resolveGearBiomeTuning,
} from './biome-tuning.ts';
import {
  createGearRenderSender,
  type GearRenderSender,
  type SurveyLensRenderState,
  type SurveyRuinRenderMarker,
} from './render-bridge.ts';
import { createBrowserGearStorage, type GearStorageBackend, gearRingKey } from './storage.ts';

const STARTER_MATERIALS: readonly [string, number][] = [
  ['builder-alloy', 3],
  ['resonator-shard', 4],
  ['conduit-cell', 6],
  ['rope-coil', 1],
  ['insulated-wrap', 2],
  ['shelter-beacon', 4],
  ['transit-relay-kit', 2],
];

const FALLBACK_RING: RingSpec = {
  ringClass: 'standard',
  seed: 1n,
  radiusM: 1_500_000,
  widthM: 2_000,
  circumferenceM: 2 * Math.PI * 1_500_000,
  gravityMps2: 9.81,
  periodS: 86_400,
  rimWallHeightM: 4_000,
  bandCount: 1,
  bandThicknessM: 20,
  starClass: 'G2',
  starLuminositySun: 1,
  condition: 1,
} as unknown as RingSpec;

/** CustomEvent emitted when `?flags=gear` anchors a new Shelter Respawn Beacon on solid land. */
export const GEAR_BEACON_DEPLOYED_EVENT = 'arcward:gear-beacon-deployed';

const GEAR_SYNC_MATERIAL_IDS = new Set<string>([
  'builder-alloy',
  'resonator-shard',
  'conduit-cell',
  'rope-coil',
  'insulated-wrap',
  'shelter-beacon',
  'transit-relay-kit',
]);

export {
  GEAR_BIOME_TUNINGS,
  GEAR_TUNING_GENERATORS,
  type GearBiomeTuning,
  type GearThermalCloakTier,
  type GearTorchOutputMode,
  hasCuratedGearBiomeTuning,
  resolveGearBiomeTuning,
};

/** Style element id for the in-dialog Gear v3 biome tuning & Option B beacon-anchor strip. */
export const GEAR_V3_STYLE_ID = 'aw-gear-v3-styles';

/** Ref-counted in-dialog CSS (zero floating HUD pills, zero `!important`, 4-selector Clean View & forced-colors parity). */
export const GEAR_V3_CSS = `
body.aw-clean .aw-panel.aw-p-gear,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-gear,
html.aw-clean .aw-gear-v3-strip,
body.aw-clean .aw-gear-v3-strip,
.aw-ui.aw-clean .aw-gear-v3-strip,
body:has(.aw-ui.aw-clean) .aw-gear-v3-strip,
.aw-gear-v3-strip[hidden] {
  display: none;
}
.aw-gear-v3-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem 0.65rem;
  margin: 0 0 0.65rem;
  padding: 0.46rem 0.65rem;
  border-radius: 0.48rem;
  border: 1px solid #3c5476;
  background: #131c2e;
  color: #e6eefb;
  font-size: 0.78em;
  line-height: 1.35;
}
.aw-gear-v3-strip[data-glass-blocked="true"] {
  border-color: #67e8f9;
  background: #0f2536;
  color: #e9fbff;
}
.aw-gear-v3-main {
  display: flex;
  flex-direction: column;
  gap: 0.14rem;
  min-width: 0;
}
.aw-gear-v3-title {
  font-weight: 700;
  color: #93e5ff;
}
.aw-gear-v3-note {
  color: #cbd7ea;
}
.aw-gear-v3-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.aw-gear-v3-badge {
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
.aw-gear-v3-strip[data-glass-blocked="true"] .aw-gear-v3-badge[data-role="anchor"] {
  border-color: #67e8f9;
  background: #0d3b4c;
  color: #b8f3ff;
}
@media (forced-colors: active) {
  .aw-gear-v3-strip,
  .aw-gear-v3-strip[data-glass-blocked="true"] {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    forced-color-adjust: auto;
  }
  .aw-gear-v3-title,
  .aw-gear-v3-note {
    color: CanvasText;
  }
  .aw-gear-v3-badge {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-gear-v3-strip[data-glass-blocked="true"] .aw-gear-v3-badge[data-role="anchor"] {
    background: Canvas;
    color: Highlight;
    border: 1px solid Highlight;
  }
}
`;

const gearV3StyleRefCount = new WeakMap<Document, number>();

function acquireGearV3Styles(doc: Document | undefined): void {
  if (!doc) return;
  const prev = gearV3StyleRefCount.get(doc) ?? 0;
  gearV3StyleRefCount.set(doc, prev + 1);
  if (prev > 0) return;
  if (typeof doc.getElementById !== 'function' || typeof doc.createElement !== 'function') return;
  try {
    if (doc.getElementById(GEAR_V3_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = GEAR_V3_STYLE_ID;
    style.textContent = GEAR_V3_CSS;
    const host = doc.head ?? doc.documentElement;
    host?.appendChild?.(style);
  } catch {
    // Isolate style injection errors on minimal stub documents.
  }
}

function releaseGearV3Styles(doc: Document | undefined): void {
  if (!doc) return;
  const count = gearV3StyleRefCount.get(doc) ?? 0;
  if (count <= 0) return;
  const next = count - 1;
  if (next > 0) {
    gearV3StyleRefCount.set(doc, next);
    return;
  }
  gearV3StyleRefCount.delete(doc);
  if (typeof doc.getElementById !== 'function') return;
  try {
    doc.getElementById(GEAR_V3_STYLE_ID)?.remove?.();
  } catch {
    // Isolate teardown errors on minimal stub documents.
  }
}

const NO_ACTIVE_DOC = { activeElement: null } as const;
const DEFAULT_OPTION_B_STRIP_COUNT = 6;
const MAX_OPTION_B_STRIP_COUNT = 24;
const OPTION_B_GLASS_MARGIN_FRAC = 0.015;

export interface GearOptionBBeaconAnchorInfo {
  readonly optionBPairs: number;
  readonly landStripIndex: number;
  readonly onOptionBWindow: boolean;
  readonly anchorLabel: string;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)` avoiding `ts0 * TILE_BASE_M` overflow. */
export function wrapGearAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number | null {
  if (!pos || typeof pos !== 'object' || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return null;
  }
  const ts0 = pos.ts0;
  const s = pos.s;
  if (
    typeof ts0 !== 'number' ||
    !Number.isFinite(ts0) ||
    typeof s !== 'number' ||
    !Number.isFinite(s)
  ) {
    return null;
  }
  const raw = absS({ ts0, s, u: 0, h: 0 });
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    if (!Number.isFinite(w)) return null;
    return w === 0 ? 0 : w;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || tilesAround <= 0) return null;
  const w = floorMod(
    floorMod(ts0, tilesAround) * TILE_BASE_M + floorMod(s, circumferenceM),
    circumferenceM,
  );
  if (!Number.isFinite(w)) return null;
  return w === 0 ? 0 : w;
}

/**
 * Normalizes O'Neill Option B alternating strip count (`6` strips = 3L+3W for even `bands: 6`,
 * odd `bands: 3`, or defaulted/omitted/non-finite `bands` on trimmed case-insensitive
 * `generator === 'oneill-banded-v1'`, capped at `24` strips).
 * Returns `0` for open Ringworlds and solid Option A cylinders (`bands < 2`).
 */
export function resolveGearOptionBStripCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    const raw = Math.floor(spec.bands);
    if (raw < 2) return 0;
    const strips = raw % 2 === 0 ? raw : raw * 2;
    return Math.min(MAX_OPTION_B_STRIP_COUNT, strips);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? DEFAULT_OPTION_B_STRIP_COUNT : 0;
}

/** Normalizes O'Neill Option B land/window pair count (`3` for `3L+3W`, `0` for Option A / open rings). */
export function resolveGearOptionBPairCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  const strips = resolveGearOptionBStripCount(spec);
  return strips >= 2 ? Math.floor(strips / 2) : 0;
}

/**
 * True when `pos` falls over (or within a 1.5% seam margin of) an O'Neill Option B structural
 * glass window strip (handles even `6`, odd `3`, and defaulted `oneill-banded-v1` -> `3L+3W`,
 * with overflow-safe multi-tile wrapping).
 */
export function isGearPosOnOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  const stripCount = resolveGearOptionBStripCount(spec);
  if (stripCount < 2 || !pos) return false;
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  if (circ <= 0) return false;
  const wrapped = wrapGearAbsS(pos, circ);
  if (wrapped === null) return false;
  const phase = (wrapped / circ) * stripCount;
  const stripIdx = Math.floor(phase) % stripCount;
  if (stripIdx % 2 === 1) return true;
  const localFrac = phase - Math.floor(phase);
  return localFrac < OPTION_B_GLASS_MARGIN_FRAC || localFrac > 1 - OPTION_B_GLASS_MARGIN_FRAC;
}

/**
 * Classifies shelter-beacon anchoring status across O'Neill Option B `3L+3W` strips using
 * overflow-safe multi-tile wrapping.
 */
export function classifyGearBeaconAnchor(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: RingPos | null | undefined,
): GearOptionBBeaconAnchorInfo {
  const pairs = resolveGearOptionBPairCount(spec);
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  if (pairs <= 0 || circ <= 0 || !pos) {
    return {
      optionBPairs: pairs,
      landStripIndex: 0,
      onOptionBWindow: false,
      anchorLabel:
        spec?.ends === 'caps' && pairs === 0
          ? "O'Neill Option A · Full-Hull Anchor"
          : 'Open Ring · Beacon Ready',
    };
  }
  const wrapped = wrapGearAbsS(pos, circ);
  if (wrapped === null) {
    return {
      optionBPairs: pairs,
      landStripIndex: 1,
      onOptionBWindow: false,
      anchorLabel: `O'Neill ${pairs}L+${pairs}W · Land Strip 1/${pairs} Beacon Ready`,
    };
  }
  const pairIdx = Math.floor((wrapped / circ) * pairs) % pairs;
  const landStripIndex = pairIdx + 1;
  const onWindow = isGearPosOnOptionBWindow(spec, pos);
  return {
    optionBPairs: pairs,
    landStripIndex,
    onOptionBWindow: onWindow,
    anchorLabel: onWindow
      ? `Glass Bay Protected (${pairs}L+${pairs}W) · Anchor on Land Strip ${landStripIndex}/${pairs}`
      : `O'Neill ${pairs}L+${pairs}W · Land Strip ${landStripIndex}/${pairs} Beacon Ready`,
  };
}

const DEFAULT_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 2 };

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function sanitizePos(pos: RingPos | null | undefined): RingPos {
  return isFinitePos(pos) ? pos : DEFAULT_POS;
}

function sanitizeLook(look: readonly [number, number] | null | undefined): [number, number] {
  if (Array.isArray(look) && Number.isFinite(look[0]) && Number.isFinite(look[1])) {
    return [look[0], look[1]];
  }
  return [0, 0];
}

function readPose(app: App): RingPos {
  const live = app.readLiveView?.();
  if (isFinitePos(live?.pos)) return live.pos;
  const current = app.readCurrentView?.();
  if (isFinitePos(current?.pos)) return current.pos;
  return DEFAULT_POS;
}

export interface GearBridgeOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: GearStorageBackend;
  readonly renderPort?: MessagePort | null;
  readonly initialOpen?: boolean;
  readonly visorOpen?: boolean;
  readonly reducedMotion?: boolean;
  readonly seedStarterKit?: boolean;
}

export interface GearBridgeController {
  readonly open: boolean;
  readonly visorOpen: boolean;
  setOpen(open: boolean): void;
  setVisorOpen(open: boolean): void;
  toggle(): boolean;
  toggleVisor(): boolean;
  refresh(): GearHudDetail;
  handleAction(detail: GearActionDetail): GearOperationResult;
  getDetail(): GearHudDetail;
  getSnapshot(): GearSnapshot;
  getBiomeTuning(): GearBiomeTuning;
  getBeaconAnchorInfo(): GearOptionBBeaconAnchorInfo;
  stop(): void;
}

function isGearCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc !== 'object') return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors on stub documents.
  }
  try {
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors on stub documents.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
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

function shouldIgnoreShiftHotkey(e: KeyboardEvent, doc: Document, code: 'KeyG' | 'KeyV'): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== code) return true;
  let pathTarget: EventTarget | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0] ?? undefined;
    } catch {
      pathTarget = undefined;
    }
  }
  if (
    isEditableKeyTarget(pathTarget ?? e.target, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(doc?.activeElement, NO_ACTIVE_DOC)
  ) {
    return true;
  }
  if (isGearCleanViewActive(doc)) return true;
  let ownDialog: Element | null = null;
  if (typeof doc?.querySelector === 'function') {
    try {
      ownDialog = doc.querySelector('dialog.aw-gear-dialog[open]');
    } catch {
      ownDialog = null;
    }
  }
  if (hasForeignModalOverlay(doc, ownDialog)) return true;
  return false;
}

/** Guards `Shift+G` against unshifted gameplay keys, modifiers, text inputs (`NO_ACTIVE_DOC`), foreign dialogs, and `.aw-clean` (`html`/`body`/`.aw-ui`). */
export function shouldIgnoreGearHotkey(e: KeyboardEvent, doc: Document): boolean {
  return shouldIgnoreShiftHotkey(e, doc, 'KeyG');
}

/** Guards `Shift+V` visor toggle against unshifted `KeyV` (scale guide), modifiers, text inputs (`NO_ACTIVE_DOC`), foreign dialogs, and `.aw-clean`. */
export function shouldIgnoreVisorHotkey(e: KeyboardEvent, doc: Document): boolean {
  return shouldIgnoreShiftHotkey(e, doc, 'KeyV');
}

/**
 * Capture-phase `Escape` guard for closing the open Field Gear `<dialog>`.
 * Guards IME (`isComposing`/`keyCode === 229`), `defaultPrevented`, `repeat`, modifiers,
 * editable targets (`NO_ACTIVE_DOC`), Clean View (`html`/`body`/`.aw-ui`), and higher stacked modals.
 */
export function shouldCloseGearOnEscape(e: KeyboardEvent, doc: Document, isOpen: boolean): boolean {
  if (!isOpen || !e || !doc) return false;
  if (e.key !== 'Escape' && e.code !== 'Escape') return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  if (isGearCleanViewActive(doc)) return false;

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
      ownDialog = doc.querySelector('dialog.aw-gear-dialog[open]');
    } catch {
      ownDialog = null;
    }
  }
  if (hasForeignModalOverlay(doc, ownDialog)) return false;
  return true;
}

function seedStarterPack(world: World): void {
  const pack = getInventoryPack(world);
  for (const [itemId, count] of STARTER_MATERIALS) {
    grantPackItem(pack, itemId, count, true);
  }
}

function emitHudEvent(doc: Pick<Document, 'dispatchEvent'>, detail: GearHudDetail): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent<GearHudDetail>(GEAR_HUD_EVENT, { detail }));
  } else {
    doc.dispatchEvent({ type: GEAR_HUD_EVENT, detail } as unknown as Event);
  }
}

export function createGearBridge(app: App, opts: GearBridgeOptions = {}): GearBridgeController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  acquireGearV3Styles(doc);
  const storage = opts.storage ?? createBrowserGearStorage();
  const seedStarter = opts.seedStarterKit ?? true;
  const renderSender: GearRenderSender | null = opts.renderPort
    ? createGearRenderSender(opts.renderPort)
    : null;
  const reducedQuery =
    opts.reducedMotion === undefined && typeof win?.matchMedia === 'function'
      ? win.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  let activeSpec: RingSpec = app.spec ?? FALLBACK_RING;
  let ringKey = gearRingKey(activeSpec);
  let canonicalRingKey = formatCanonicalRingKey(activeSpec);
  const world = createWorld([GEAR_FLAG]);
  setRing(world, activeSpec, { ts0: 0, s: 0, u: 0, h: 2 }, [0, 0]);
  setGearEnabled(world, true);

  let stopped = false;
  let open = opts.initialOpen ?? false;
  let ringDirty = false;
  let hydrateGen = 0;
  let visorOpen = opts.visorOpen ?? false;
  let lastBiomeTuning: GearBiomeTuning = resolveGearBiomeTuning(activeSpec);
  let lastAnchorInfo: GearOptionBBeaconAnchorInfo = classifyGearBeaconAnchor(
    activeSpec,
    readPose(app),
  );
  let stripEl: HTMLDivElement | null = null;
  let stripTitleEl: HTMLSpanElement | null = null;
  let stripNoteEl: HTMLSpanElement | null = null;
  let stripAnchorEl: HTMLSpanElement | null = null;
  let stripKitEl: HTMLSpanElement | null = null;

  function removeDialogStrip(): void {
    try {
      stripEl?.remove?.();
    } catch {
      // Isolate DOM removal errors on minimal stub documents.
    }
    stripEl = null;
    stripTitleEl = null;
    stripNoteEl = null;
    stripAnchorEl = null;
    stripKitEl = null;
  }

  function syncDialogStrip(): void {
    if (stopped || !doc) {
      if (stripEl) stripEl.hidden = true;
      return;
    }
    if (typeof doc.querySelector !== 'function' || typeof doc.createElement !== 'function') return;
    let dialogEl: Element | null = null;
    try {
      dialogEl = doc.querySelector('dialog.aw-gear-dialog');
    } catch {
      return;
    }
    if (!dialogEl) return;
    const dialogVisible = open || dialogEl.hasAttribute?.('open') === true;
    if (!dialogVisible) {
      if (stripEl) stripEl.hidden = true;
      return;
    }

    if (!stripEl || stripEl.parentNode !== dialogEl) {
      try {
        const root = doc.createElement('div');
        root.className = 'aw-gear-v3-strip';
        root.setAttribute('data-gear-v3-strip', 'true');
        const main = doc.createElement('div');
        main.className = 'aw-gear-v3-main';
        const title = doc.createElement('span');
        title.className = 'aw-gear-v3-title';
        const note = doc.createElement('span');
        note.className = 'aw-gear-v3-note';
        main.appendChild(title);
        main.appendChild(note);

        const badges = doc.createElement('div');
        badges.className = 'aw-gear-v3-badges';
        const anchor = doc.createElement('span');
        anchor.className = 'aw-gear-v3-badge';
        anchor.setAttribute('data-role', 'anchor');
        const kit = doc.createElement('span');
        kit.className = 'aw-gear-v3-badge';
        kit.setAttribute('data-role', 'kit');
        badges.appendChild(anchor);
        badges.appendChild(kit);

        root.appendChild(main);
        root.appendChild(badges);

        const sub =
          typeof dialogEl.querySelector === 'function'
            ? dialogEl.querySelector('.aw-gear-sub')
            : null;
        if (sub?.nextSibling && typeof dialogEl.insertBefore === 'function') {
          dialogEl.insertBefore(root, sub.nextSibling);
        } else {
          dialogEl.appendChild(root);
        }
        stripEl = root;
        stripTitleEl = title;
        stripNoteEl = note;
        stripAnchorEl = anchor;
        stripKitEl = kit;
      } catch {
        return;
      }
    }

    if (!stripEl || !stripTitleEl || !stripNoteEl || !stripAnchorEl || !stripKitEl) return;
    stripEl.hidden = false;
    stripEl.setAttribute('data-generator', lastBiomeTuning.generator);
    stripEl.setAttribute('data-glass-blocked', lastAnchorInfo.onOptionBWindow ? 'true' : 'false');
    stripTitleEl.textContent = `${lastBiomeTuning.biomeName} · Field Tuning`;
    stripNoteEl.textContent = lastBiomeTuning.fieldNote;
    stripAnchorEl.textContent = lastAnchorInfo.anchorLabel;
    stripKitEl.textContent = `Cloak: ${lastBiomeTuning.thermalCloakTier} · Torch: ${lastBiomeTuning.torchOutputMode} · ${lastBiomeTuning.beaconWarmthRadiusM} m`;
  }

  const isReducedMotion = (): boolean => opts.reducedMotion ?? reducedQuery?.matches ?? false;

  function readSyncSaved(key: string): GearSnapshot | null {
    try {
      return storage.read(key);
    } catch {
      return null;
    }
  }

  function pushRenderLens(): void {
    if (!renderSender) return;
    if (stopped || !visorOpen) {
      try {
        renderSender.clear(canonicalRingKey);
      } catch {
        // Ignore render port errors so gameplay stays intact.
      }
      return;
    }
    const detail = getGearHudDetail(world);
    const ruinMarkers: SurveyRuinRenderMarker[] = [];
    for (let i = 0; i < detail.beacons.length && ruinMarkers.length < 4; i++) {
      const b = detail.beacons[i];
      if (!b) continue;
      const radiusM = Number.isFinite(b.radiusM) ? Math.max(4, Math.min(2_500, b.radiusM)) : 28;
      ruinMarkers.push({
        ringPos: b.pos,
        radiusM,
        strength: b.id === detail.activeBeaconId ? 1 : 0.65,
      });
    }
    const lensState: SurveyLensRenderState = {
      active: true,
      mode: detail.activeLens,
      ...(ruinMarkers.length > 0 ? { ruinMarkers } : {}),
    };
    try {
      renderSender.send(canonicalRingKey, lensState, isReducedMotion());
    } catch {
      // Ignore render port errors so gameplay stays intact.
    }
  }

  function hydrateForRing(spec: RingSpec): void {
    ringKey = gearRingKey(spec);
    canonicalRingKey = formatCanonicalRingKey(spec);
    ringDirty = false;
    const gen = ++hydrateGen;
    const saved = readSyncSaved(ringKey);
    if (saved) {
      importGearSnapshot(world, saved);
      return;
    }
    if (seedStarter) {
      seedStarterPack(world);
    }
    if (storage.readAsync) {
      const requestedRing = ringKey;
      let req: Promise<GearSnapshot | null>;
      try {
        req = storage.readAsync(requestedRing);
      } catch {
        return;
      }
      void req.then(
        (asyncSaved) => {
          if (
            stopped ||
            gen !== hydrateGen ||
            requestedRing !== ringKey ||
            ringDirty ||
            !asyncSaved
          ) {
            return;
          }
          importGearSnapshot(world, asyncSaved);
          refresh();
          pushRenderLens();
        },
        () => {
          // Ignore OPFS hydration errors cleanly.
        },
      );
    }
  }

  hydrateForRing(activeSpec);
  function persistNow(): void {
    try {
      storage.write(ringKey, exportGearSnapshot(world));
    } catch {
      // Ignore storage persistence errors so gameplay and teardown stay intact.
    }
  }

  function buildDetail(): GearHudDetail {
    return {
      ...getGearHudDetail(world),
      active: !stopped,
      visible: !stopped && open,
    };
  }

  function refresh(): GearHudDetail {
    lastBiomeTuning = resolveGearBiomeTuning(activeSpec);
    lastAnchorInfo = classifyGearBeaconAnchor(activeSpec, readPose(app));
    const detail = buildDetail();
    if (doc) emitHudEvent(doc, detail);
    syncDialogStrip();
    return detail;
  }

  function handleAction(actionDetail: GearActionDetail): GearOperationResult {
    if (stopped) return { ok: false, reason: 'inactive' };
    if (!actionDetail || typeof actionDetail !== 'object') {
      return { ok: false, reason: 'unknown-id' };
    }
    let res: GearOperationResult = { ok: false, reason: 'unknown-id' };

    switch (actionDetail.action) {
      case 'unlock-lens':
        if (actionDetail.lensId) res = unlockSurveyLens(world, actionDetail.lensId);
        break;
      case 'select-lens':
        if (actionDetail.lensId) {
          res = selectSurveyLens(world, actionDetail.lensId);
          if (res.ok && actionDetail.lensId !== 'standard') {
            visorOpen = true;
          }
        }
        break;
      case 'unlock-suit':
        if (actionDetail.suitTier) res = unlockAndEquipSuitGear(world, actionDetail.suitTier);
        break;
      case 'equip-suit':
        if (actionDetail.suitTier) res = setEquippedSuitGear(world, actionDetail.suitTier);
        break;
      case 'deploy-beacon': {
        const pose = readPose(app);
        lastAnchorInfo = classifyGearBeaconAnchor(activeSpec, pose);
        if (isGearPosOnOptionBWindow(activeSpec, pose)) {
          res = { ok: false, reason: 'invalid-target' };
          syncDialogStrip();
          break;
        }
        res = deployShelterBeacon(world, { pos: pose, label: actionDetail.label });
        if (res.ok && doc) {
          try {
            const detail = {
              ringKey: canonicalRingKey,
              pos: pose,
              label: actionDetail.label ?? 'Shelter Beacon',
            };
            if (typeof CustomEvent === 'function') {
              doc.dispatchEvent(new CustomEvent(GEAR_BEACON_DEPLOYED_EVENT, { detail }));
            } else {
              doc.dispatchEvent({ type: GEAR_BEACON_DEPLOYED_EVENT, detail } as unknown as Event);
            }
          } catch {
            // Isolate synthetic dispatch failures.
          }
        }
        break;
      }
      case 'activate-beacon':
        if (actionDetail.beaconId) res = activateShelterBeacon(world, actionDetail.beaconId);
        break;
      case 'repair-station':
        if (actionDetail.fromStationId && actionDetail.toStationId) {
          res = repairTransitRelayWithGear(
            world,
            actionDetail.fromStationId,
            actionDetail.toStationId,
          );
        }
        break;
      case 'repair-light-relay':
        if (
          typeof actionDetail.lightRelayIndex === 'number' &&
          Number.isInteger(actionDetail.lightRelayIndex) &&
          actionDetail.lightRelayIndex >= 0
        ) {
          res = repairArtificialLightRelay(world, actionDetail.lightRelayIndex);
        }
        break;
    }

    obs.event('web.gear.action', { action: actionDetail.action, ok: res.ok, reason: res.reason });
    if (res.ok) {
      ringDirty = true;
      persistNow();
      refresh();
      pushRenderLens();
    }
    return res;
  }

  const onReady = (): void => {
    if (!stopped) refresh();
  };

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const custom = ev as CustomEvent<GearActionDetail>;
    if (!custom.detail || typeof custom.detail.action !== 'string') return;
    handleAction(custom.detail);
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    let dialogOpen = open;
    if (!dialogOpen && typeof doc.querySelector === 'function') {
      try {
        dialogOpen = doc.querySelector('dialog.aw-gear-dialog[open]') !== null;
      } catch {
        dialogOpen = open;
      }
    }
    if (shouldCloseGearOnEscape(ev, doc, dialogOpen)) {
      ev.preventDefault();
      ev.stopPropagation?.();
      open = false;
      refresh();
      return;
    }
    if (!shouldIgnoreGearHotkey(ev, doc)) {
      ev.preventDefault();
      open = !open;
      refresh();
      return;
    }
    if (!shouldIgnoreVisorHotkey(ev, doc)) {
      ev.preventDefault();
      visorOpen = !visorOpen;
      obs.event('web.gear.visor', { open: visorOpen });
      pushRenderLens();
    }
  };

  const onReducedMotionChange = (): void => {
    if (!stopped && visorOpen) pushRenderLens();
  };

  const onInventoryHud = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<InventoryHudDetail>).detail;
    if (!detail?.active || !Array.isArray(detail.slots)) return;
    const pack = getInventoryPack(world);
    const byId = new Map<string, number>();
    for (let i = 0; i < detail.slots.length; i++) {
      const slot = detail.slots[i];
      if (!slot || !GEAR_SYNC_MATERIAL_IDS.has(slot.itemId) || slot.count <= 0) continue;
      byId.set(slot.itemId, (byId.get(slot.itemId) ?? 0) + Math.floor(slot.count));
    }
    let changed = false;
    for (const [itemId, targetCount] of byId) {
      const have = countPackItem(pack, itemId);
      if (targetCount > have) {
        const granted = grantPackItem(pack, itemId, targetCount - have, true);
        if (granted.granted > 0) changed = true;
      }
    }
    if (changed) {
      ringDirty = true;
      persistNow();
      refresh();
    }
  };

  doc?.addEventListener(GEAR_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(GEAR_ACTION_EVENT, onAction as EventListener);
  doc?.addEventListener(INVENTORY_HUD_EVENT, onInventoryHud as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener, true);
  reducedQuery?.addEventListener?.('change', onReducedMotionChange);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next?.spec) return;
    persistNow();
    try {
      renderSender?.clear(canonicalRingKey);
    } catch {
      // Ignore render port errors during ring swap.
    }
    activeSpec = next.spec;
    setRing(world, next.spec, sanitizePos(next.spawn), sanitizeLook(next.look));
    setGearEnabled(world, true);
    hydrateForRing(next.spec);
    refresh();
    pushRenderLens();
  });

  refresh();
  pushRenderLens();

  return {
    get open() {
      return open;
    },
    get visorOpen() {
      return visorOpen;
    },
    setOpen(next: boolean) {
      if (stopped) return;
      open = next;
      refresh();
    },
    setVisorOpen(next: boolean) {
      if (stopped) return;
      visorOpen = next;
      pushRenderLens();
    },
    toggle() {
      if (stopped) return false;
      open = !open;
      refresh();
      return open;
    },
    toggleVisor() {
      if (stopped) return false;
      visorOpen = !visorOpen;
      pushRenderLens();
      return visorOpen;
    },
    refresh,
    handleAction,
    getDetail: buildDetail,
    getSnapshot: () => exportGearSnapshot(world),
    getBiomeTuning: () => lastBiomeTuning,
    getBeaconAnchorInfo: () => lastAnchorInfo,
    stop() {
      if (stopped) return;
      persistNow();
      stopped = true;
      open = false;
      visorOpen = false;
      hydrateGen++;
      removeDialogStrip();
      releaseGearV3Styles(doc);
      try {
        setGearEnabled(world, false);
      } catch {
        // Ignore teardown errors so listeners are still detached.
      }
      try {
        renderSender?.clear();
      } catch {
        // Ignore render port clear errors during teardown.
      }
      try {
        renderSender?.close();
      } catch {
        // Ignore render port close errors during teardown.
      }
      try {
        offRing?.();
      } catch {
        // Ignore teardown errors so listeners are still detached.
      }
      try {
        reducedQuery?.removeEventListener?.('change', onReducedMotionChange);
      } catch {
        // Ignore teardown errors.
      }
      try {
        doc?.removeEventListener(GEAR_READY_EVENT, onReady as EventListener);
        doc?.removeEventListener(GEAR_ACTION_EVENT, onAction as EventListener);
        doc?.removeEventListener(INVENTORY_HUD_EVENT, onInventoryHud as EventListener);
      } catch {
        // Ignore teardown errors.
      }
      try {
        win?.removeEventListener('keydown', onKeyDown as EventListener, true);
      } catch {
        // Ignore teardown errors.
      }
      if (doc) {
        try {
          emitHudEvent(doc, buildDetail());
        } catch {
          // Ignore teardown dispatch errors.
        }
      }
    },
  };
}
