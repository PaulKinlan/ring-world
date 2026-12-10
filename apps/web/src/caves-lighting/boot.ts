// Lazy ?flags=caves-lighting Web Coordinator (`web-caves-lighting-flag`, #1421, #1312):
// Evaluates `@arcward/worldgen` cave entrances/starwells (`caveEntrancesNear`), surface ground
// elevation (`heightAt`), and live cave SDF skylight attenuation (`caveSampleInto`) at 10 Hz,
// manages guarded `Shift+C` suit-headlamp toggling, and streams render telemetry to
// `CavesLightingPass` over a zero-`@arcward/core` MessagePort bridge.
import {
  absS,
  deltaPosS,
  fromAbsS,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  CAVES_HUD_ACTION_EVENT,
  CAVES_HUD_EVENT,
  CAVES_HUD_READY_EVENT,
  type CaveShaftKind,
  type CavesHudActionDetail,
  type CavesHudDetail,
} from '@arcward/ui';
import {
  type CaveEntrance,
  type CaveSample,
  caveEntrancesNear,
  caveSampleInto,
  createCaveSample,
  heightAt,
  type RingContext,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  buildCavesHudDetail,
  computeNearestShaftSummary,
  computeNextHeadlampCharge,
  DORMANT_CAVES_HUD_DETAIL,
  formatShaftWaypointLabel,
  isCavesCleanViewActive,
  MAX_SHAFT_DIST_M,
  type NearestShaftSummary,
  prefersReducedMotion,
} from './hud.ts';
import {
  CAVE_MINERALOGY_GENERATORS,
  CAVE_MINERALOGY_PROFILES,
  type CaveMineralogyProfile,
  type CaveOptionBHabitatInfo,
  classifyCaveOptionBHabitat,
  isCavePosOnOptionBWindow,
  resolveCaveMineralogy,
  resolveCavesOptionBPairCount,
} from './mineralogy.ts';
import {
  type CavePointLightRenderItem,
  type CaveShaftRenderItem,
  type CavesLightingRenderState,
  type CavesLightingSender,
  createCavesLightingSender,
  type SuitHeadlampRenderState,
} from './render-bridge.ts';

export {
  CAVE_MINERALOGY_GENERATORS,
  CAVE_MINERALOGY_PROFILES,
  type CaveMineralogyProfile,
  type CaveOptionBHabitatInfo,
  classifyCaveOptionBHabitat,
  isCavePosOnOptionBWindow,
  resolveCaveMineralogy,
  resolveCavesOptionBPairCount,
};

/** Style element id for the in-panel Caves v3 mineralogy & Option B strip. */
export const CAVES_V3_STYLE_ID = 'aw-caves-v3-styles';

/** Ref-counted in-panel CSS (zero floating HUD pills, zero `!important`, 4-selector Clean View & forced-colors parity). */
export const CAVES_V3_CSS = `
.aw-ch-v3-mineral {
  display: flex;
  flex-direction: column;
  gap: 0.16rem;
  margin-top: 0.36rem;
  padding: 0.28rem 0.46rem;
  border-radius: 0.4rem;
  border: 1px solid #3c5476;
  background: #131c2e;
  color: #e6eefb;
  font-size: 0.72em;
  line-height: 1.32;
}
.aw-ch-v3-mineral[hidden],
html.aw-clean .aw-ch-v3-mineral,
body.aw-clean .aw-ch-v3-mineral,
.aw-ui.aw-clean .aw-ch-v3-mineral,
body:has(.aw-ui.aw-clean) .aw-ch-v3-mineral {
  display: none;
}
.aw-ch-v3-mineral[data-glass-blocked="true"] {
  border-color: #67e8f9;
  background: #0f2536;
  color: #e9fbff;
}
.aw-ch-v3-label {
  font-weight: 700;
  color: #93e5ff;
}
.aw-ch-v3-anchor {
  color: #cbd7ea;
}
.aw-ch-v3-mineral[data-glass-blocked="true"] .aw-ch-v3-anchor {
  color: #b8f3ff;
}
@media (forced-colors: active) {
  .aw-ch-v3-mineral,
  .aw-ch-v3-mineral[data-glass-blocked="true"] {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    forced-color-adjust: auto;
  }
  .aw-ch-v3-label,
  .aw-ch-v3-anchor {
    color: CanvasText;
  }
  .aw-ch-v3-mineral[data-glass-blocked="true"] .aw-ch-v3-anchor {
    color: Highlight;
  }
}
`;

const cavesV3StyleRefCount = new WeakMap<Document, number>();

function acquireCavesV3Styles(doc: Document | undefined): void {
  if (!doc) return;
  const prev = cavesV3StyleRefCount.get(doc) ?? 0;
  cavesV3StyleRefCount.set(doc, prev + 1);
  if (prev > 0) return;
  if (typeof doc.getElementById !== 'function' || typeof doc.createElement !== 'function') return;
  try {
    if (doc.getElementById(CAVES_V3_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = CAVES_V3_STYLE_ID;
    style.textContent = CAVES_V3_CSS;
    const host = doc.head ?? doc.documentElement;
    host?.appendChild?.(style);
  } catch {
    // Isolate style injection errors on stub documents.
  }
}

function releaseCavesV3Styles(doc: Document | undefined): void {
  if (!doc) return;
  const count = cavesV3StyleRefCount.get(doc) ?? 0;
  if (count <= 0) return;
  const next = count - 1;
  if (next > 0) {
    cavesV3StyleRefCount.set(doc, next);
    return;
  }
  cavesV3StyleRefCount.delete(doc);
  if (typeof doc.getElementById !== 'function') return;
  try {
    doc.getElementById(CAVES_V3_STYLE_ID)?.remove?.();
  } catch {
    // Isolate teardown errors on stub documents.
  }
}

const NO_ACTIVE_DOC = { activeElement: null } as const;

/** Collision-free shortcut toggling the player's suit headlamp (`Shift+C`). */
export const CAVE_HEADLAMP_TOGGLE_CODE = 'KeyC';
/** Default probing cadence when caves-lighting is active (10 Hz). */
export const CAVES_LIGHTING_POLL_MS = 100;
/** Radius around player to gather cave entrances & starwells, metres. */
export const CAVE_ENTRANCE_SCAN_RADIUS_M = 2048;
/** Minimum move before re-running `caveEntrancesNear`, metres. */
export const CAVE_SCAN_HYSTERESIS_M = 120;
/** Maximum shafts passed downstream matching `MAX_CAVE_SHAFTS = 8`. */
export const MAX_CAVE_SHAFTS = 8;
/** Maximum placed point lights matching `MAX_CAVE_POINT_LIGHTS = 4`. */
export const MAX_CAVE_POINT_LIGHTS = 4;

const SURFACE_CACHE_HYSTERESIS_M = 1.0;
const AUTO_LAMP_ENCLOSURE_THRESHOLD = 0.18;
const AUTO_LAMP_DEPTH_M = 2.2;

export interface CavesLightingSnapshot {
  readonly active: boolean;
  readonly surfaceHeightM: number;
  readonly depthBelowM: number;
  readonly enclosure: number;
  readonly skylightFactor: number;
  readonly flooded: boolean;
  readonly waterDepthM: number;
  readonly shaftKind: CaveShaftKind;
  readonly nearestShaftDistM: number;
  readonly shaftBearingDeg: number;
  readonly headlampCharge: number;
  readonly reducedMotion: boolean;
  readonly shafts: readonly CaveShaftRenderItem[];
  readonly pointLights: readonly CavePointLightRenderItem[];
  readonly headlamp: SuitHeadlampRenderState;
  readonly headlampMode: 'auto' | 'on' | 'off';
}

export interface CavesLightingBootHandle {
  stop(): void;
  sampleNow(): CavesLightingSnapshot | null;
  toggleHeadlamp(): boolean;
  setHeadlampEnabled(enabled: boolean): boolean;
  pingNearestShaft(): NearestShaftSummary | null;
  placeLampAtPlayer(colorRgb?: readonly [number, number, number]): boolean;
  clearPointLights(): void;
  getSnapshot(): CavesLightingSnapshot;
  getMineralogy(): CaveMineralogyProfile;
  getHabitatInfo(): CaveOptionBHabitatInfo;
}

export interface AttachCavesLightingOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly renderPort?: MessagePort | null;
  /** Interval override in ms (`0` disables timer in deterministic unit tests). */
  readonly intervalMs?: number;
  /** Optional test seam overriding terrain surface height lookup. */
  readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  /** Optional test seam overriding datum sea level. */
  readonly waterLevelM?: number;
  /** Optional test seam overriding cave entrance list. */
  readonly entrancesOverride?: readonly CaveEntrance[] | null;
  /** Optional callback receiving computed `CavesLightingRenderState` payloads. */
  readonly onRenderState?: (state: CavesLightingRenderState | null) => void;
  /** Optional callback receiving sanitized `CavesHudDetail` events. */
  readonly onHudDetail?: (detail: CavesHudDetail) => void;
}

const MIN_POLL_MS = 16;
const MAX_POLL_MS = 60_000;
const DEFAULT_PLACED_LAMP_RGB: readonly [number, number, number] = [1.0, 0.72, 0.38];

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(1, v);
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function sanitizeIntervalMs(intervalMs: number | undefined): number {
  if (intervalMs === 0) return 0;
  if (typeof intervalMs !== 'number' || !Number.isFinite(intervalMs) || intervalMs < 0) {
    return CAVES_LIGHTING_POLL_MS;
  }
  return Math.max(MIN_POLL_MS, Math.min(MAX_POLL_MS, Math.floor(intervalMs)));
}

function sanitizeRgb(
  colorRgb: readonly [number, number, number] | undefined,
  fallback: readonly [number, number, number],
): readonly [number, number, number] {
  if (
    !Array.isArray(colorRgb) ||
    colorRgb.length < 3 ||
    typeof colorRgb[0] !== 'number' ||
    typeof colorRgb[1] !== 'number' ||
    typeof colorRgb[2] !== 'number' ||
    !Number.isFinite(colorRgb[0]) ||
    !Number.isFinite(colorRgb[1]) ||
    !Number.isFinite(colorRgb[2])
  ) {
    return fallback;
  }
  return [Math.max(0, colorRgb[0]), Math.max(0, colorRgb[1]), Math.max(0, colorRgb[2])];
}

function safeAbsSM(pos: RingPos, circumferenceM: number): number {
  const direct = absS(pos);
  if (Number.isFinite(direct)) return direct;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const wrappedS = ((pos.s % circumferenceM) + circumferenceM) % circumferenceM;
  return Number.isFinite(wrappedS) ? wrappedS : 0;
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown and callback errors so all resources clean up.
  }
}

/**
 * Guards `Shift+C` so headlamp toggle never clobbers plain `KeyC` crouch, `Shift+F` flag-hub,
 * IME (`isComposing`/`keyCode === 229`), modifiers, repeat, typing inputs (`NO_ACTIVE_DOC`),
 * open `<dialog>`, or `.aw-clean` (`html`/`body`/`.aw-ui`).
 */
export function shouldIgnoreCavesHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== CAVE_HEADLAMP_TOGGLE_CODE) return true;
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
  if (hasOpenModalDialog(doc)) return true;
  if (isCavesCleanViewActive(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Capture-phase `Escape` guard for dismissing the manual surface Caves HUD / headlamp override.
 * Guards IME (`isComposing`/`keyCode === 229`), `defaultPrevented`, `repeat`, modifiers,
 * editable targets (`NO_ACTIVE_DOC`), Clean View (`html`/`body`/`.aw-ui`), and open modal dialogs.
 */
export function shouldCloseCavesHudOnEscape(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
  canDismiss: boolean,
): boolean {
  if (!canDismiss || !e || !doc) return false;
  if (e.key !== 'Escape' && e.code !== 'Escape') return false;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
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
  if (hasOpenModalDialog(doc)) return false;
  if (isCavesCleanViewActive(doc)) return false;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function toShaftItem(ent: CaveEntrance, circumferenceM: number): CaveShaftRenderItem {
  return {
    kind: ent.kind,
    absS: safeAbsSM(ent.pos, circumferenceM),
    u: Number.isFinite(ent.pos.u) ? ent.pos.u : 0,
    surfaceH: Number.isFinite(ent.topHM) ? ent.topHM : 0,
    floorH: Number.isFinite(ent.bottomHM) ? ent.bottomHM : 0,
    radiusM: Number.isFinite(ent.radiusM) && ent.radiusM > 0 ? ent.radiusM : 1,
    intensity: ent.kind === 'starwell' ? 1.15 : 1.0,
  };
}

/**
 * Attaches the lazy `?flags=caves-lighting` cave entrance scanner, SDF skylight probe,
 * `Shift+C` suit-headlamp toggle, and `MessagePort` render bridge to `app`.
 */
export function attachCavesLightingBoot(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> &
    Partial<Pick<App, 'sim'>>,
  opts: AttachCavesLightingOptions = {},
): CavesLightingBootHandle {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let activeSpec: RingSpec | undefined = app.spec;

  if (!activeSpec) {
    return {
      stop() {},
      sampleNow: () => null,
      toggleHeadlamp: () => false,
      setHeadlampEnabled: () => false,
      pingNearestShaft: () => null,
      placeLampAtPlayer: () => false,
      clearPointLights: () => {},
      getSnapshot: () => ({
        active: false,
        surfaceHeightM: 0,
        depthBelowM: 0,
        enclosure: 0,
        skylightFactor: 0,
        flooded: false,
        waterDepthM: 0,
        shaftKind: 'none',
        nearestShaftDistM: MAX_SHAFT_DIST_M,
        shaftBearingDeg: 0,
        headlampCharge: 1,
        reducedMotion: false,
        shafts: [],
        pointLights: [],
        headlamp: { enabled: false, radiusM: 28, intensity: 1.4, colorRgb: [1, 0.94, 0.85] },
        headlampMode: 'auto',
      }),
      getMineralogy: () => resolveCaveMineralogy(undefined),
      getHabitatInfo: () => classifyCaveOptionBHabitat(undefined, undefined),
    };
  }

  acquireCavesV3Styles(doc);

  let stopped = false;
  let ctx: RingContext | null = null;
  let lastEntranceScanPos: RingPos | null = null;
  let cachedShafts: readonly CaveShaftRenderItem[] = [];
  let lastGroundPos: RingPos | null = null;
  let cachedGroundH = 0;
  let headlampMode: 'auto' | 'on' | 'off' = 'auto';
  let headlampCharge = 1;
  let lastClockS: number | null = null;
  let reducedMotion = prefersReducedMotion(win);
  let lastNearest: NearestShaftSummary = {
    shaft: null,
    shaftKind: 'none',
    nearestShaftDistM: MAX_SHAFT_DIST_M,
    shaftBearingDeg: 0,
  };
  let lastHudDetail: CavesHudDetail = DORMANT_CAVES_HUD_DETAIL;
  let lastEmittedVisible: boolean | null = null;
  let lastMineralogy: CaveMineralogyProfile = resolveCaveMineralogy(activeSpec);
  let lastHabitatInfo: CaveOptionBHabitatInfo = classifyCaveOptionBHabitat(activeSpec, undefined);
  let mineralStripEl: HTMLDivElement | null = null;
  let mineralLabelEl: HTMLSpanElement | null = null;
  let mineralAnchorEl: HTMLSpanElement | null = null;
  const placedLights: CavePointLightRenderItem[] = [];
  const sampleScratch: CaveSample = createCaveSample();

  const renderSender: CavesLightingSender | null = opts.renderPort
    ? createCavesLightingSender(opts.renderPort)
    : null;

  let lastSnapshot: CavesLightingSnapshot = {
    active: true,
    surfaceHeightM: 0,
    depthBelowM: 0,
    enclosure: 0,
    skylightFactor: 0,
    flooded: false,
    waterDepthM: 0,
    shaftKind: 'none',
    nearestShaftDistM: MAX_SHAFT_DIST_M,
    shaftBearingDeg: 0,
    headlampCharge: 1,
    reducedMotion,
    shafts: [],
    pointLights: [],
    headlamp: {
      enabled: false,
      radiusM: 28,
      intensity: 1.4,
      colorRgb: [1.0, 0.94, 0.85],
      focus: 0.4,
    },
    headlampMode: 'auto',
  };

  const getCtx = (spec: RingSpec): RingContext => {
    if (!ctx || ctx.spec !== spec) ctx = sharedMainRingContext(spec);
    return ctx;
  };

  const readPos = (): RingPos => {
    const live = app.readLiveView?.();
    if (live && isFinitePos(live.pos)) return live.pos;
    const cur = app.readCurrentView?.();
    if (cur && isFinitePos(cur.pos)) return cur.pos;
    return { ts0: 0, s: 0, u: 0, h: 12 };
  };

  const readClockS = (): number | null => {
    const cur = app.readCurrentView?.();
    return cur && typeof cur.timeS === 'number' && Number.isFinite(cur.timeS) ? cur.timeS : null;
  };

  const evalGroundH = (spec: RingSpec, pos: RingPos): number => {
    if (opts.getGroundHeightM) {
      try {
        const h = opts.getGroundHeightM(spec, pos);
        return typeof h === 'number' && Number.isFinite(h) ? h : 0;
      } catch {
        return 0;
      }
    }
    const validCirc = Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0;
    if (
      validCirc &&
      lastGroundPos &&
      Math.abs(deltaPosS(lastGroundPos, pos, spec.circumferenceM)) < SURFACE_CACHE_HYSTERESIS_M &&
      Math.abs(lastGroundPos.u - pos.u) < SURFACE_CACHE_HYSTERESIS_M
    ) {
      return cachedGroundH;
    }
    try {
      const h = heightAt(getCtx(spec), pos.ts0, pos.s, pos.u);
      cachedGroundH = Number.isFinite(h) ? h : 0;
      lastGroundPos = { ...pos };
      return cachedGroundH;
    } catch {
      return 0;
    }
  };

  const refreshShafts = (spec: RingSpec, pos: RingPos, force: boolean): void => {
    if (opts.entrancesOverride !== undefined && opts.entrancesOverride !== null) {
      cachedShafts = Array.isArray(opts.entrancesOverride)
        ? opts.entrancesOverride
            .filter(
              (e): e is CaveEntrance =>
                !!e && isFinitePos(e.pos) && !isCavePosOnOptionBWindow(spec, e.pos),
            )
            .slice(0, MAX_CAVE_SHAFTS)
            .map((e) => toShaftItem(e, spec.circumferenceM))
        : [];
      return;
    }
    const validCirc = Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0;
    if (
      !force &&
      validCirc &&
      lastEntranceScanPos &&
      Math.hypot(
        deltaPosS(lastEntranceScanPos, pos, spec.circumferenceM),
        lastEntranceScanPos.u - pos.u,
      ) < CAVE_SCAN_HYSTERESIS_M
    ) {
      return;
    }
    try {
      const c = getCtx(spec);
      const nearby = caveEntrancesNear(c, pos, CAVE_ENTRANCE_SCAN_RADIUS_M);
      cachedShafts = nearby
        .filter((e) => !isCavePosOnOptionBWindow(spec, e.pos))
        .slice(0, MAX_CAVE_SHAFTS)
        .map((e) => toShaftItem(e, spec.circumferenceM));
      lastEntranceScanPos = { ...pos };
    } catch {
      cachedShafts = [];
    }
  };

  const emitState = (spec: RingSpec, state: CavesLightingRenderState | null): void => {
    safeCall(() => opts.onRenderState?.(state));
    if (!renderSender) return;
    let rk: string;
    try {
      rk = ringKey(spec);
    } catch {
      return;
    }
    if (!state) {
      renderSender.clear(rk);
    } else {
      renderSender.send(rk, state);
    }
  };

  const removeMineralStrip = (): void => {
    try {
      mineralStripEl?.remove?.();
    } catch {
      // Isolate DOM removal errors on stub documents.
    }
    mineralStripEl = null;
    mineralLabelEl = null;
    mineralAnchorEl = null;
  };

  const syncMineralStrip = (visible: boolean): void => {
    if (stopped || !doc || !visible) {
      if (mineralStripEl) mineralStripEl.hidden = true;
      return;
    }
    if (typeof doc.querySelector !== 'function' || typeof doc.createElement !== 'function') return;
    let panelEl: Element | null = null;
    try {
      panelEl = doc.querySelector('.aw-panel.aw-p-caves-hud');
    } catch {
      return;
    }
    if (!panelEl) return;

    if (!mineralStripEl || mineralStripEl.parentNode !== panelEl) {
      try {
        const root = doc.createElement('div');
        root.className = 'aw-ch-v3-mineral';
        root.setAttribute('data-caves-v3-mineral', 'true');
        const label = doc.createElement('span');
        label.className = 'aw-ch-v3-label';
        const anchor = doc.createElement('span');
        anchor.className = 'aw-ch-v3-anchor';
        root.appendChild(label);
        root.appendChild(anchor);
        panelEl.appendChild(root);
        mineralStripEl = root;
        mineralLabelEl = label;
        mineralAnchorEl = anchor;
      } catch {
        return;
      }
    }

    if (!mineralStripEl || !mineralLabelEl || !mineralAnchorEl) return;
    mineralStripEl.hidden = false;
    mineralStripEl.setAttribute('data-generator', lastMineralogy.generator);
    mineralStripEl.setAttribute(
      'data-glass-blocked',
      lastHabitatInfo.onOptionBWindow ? 'true' : 'false',
    );
    mineralLabelEl.textContent = lastMineralogy.mineralLabel;
    mineralAnchorEl.textContent = lastHabitatInfo.anchorLabel;
  };

  const emitHud = (detail: CavesHudDetail, forceDispatch = false): void => {
    lastHudDetail = detail;
    if (!forceDispatch && !detail.visible && lastEmittedVisible === false) {
      return;
    }
    lastEmittedVisible = Boolean(detail.visible);
    safeCall(() => opts.onHudDetail?.(detail));
    if (doc && typeof CustomEvent === 'function') {
      safeCall(() =>
        doc.dispatchEvent(new CustomEvent<CavesHudDetail>(CAVES_HUD_EVENT, { detail })),
      );
    }
    syncMineralStrip(Boolean(detail.visible));
  };

  const sampleNow = (forceShaftScan = false): CavesLightingSnapshot | null => {
    if (stopped || !activeSpec) return null;
    const spec = activeSpec;
    const pos = readPos();
    lastMineralogy = resolveCaveMineralogy(spec);
    lastHabitatInfo = classifyCaveOptionBHabitat(spec, pos);
    const onOptionBWindow = lastHabitatInfo.onOptionBWindow;
    const surfaceH = evalGroundH(spec, pos);
    const depthBelowM = onOptionBWindow ? 0 : Math.max(0, surfaceH - pos.h);

    refreshShafts(spec, pos, forceShaftScan);

    let minFloorH = surfaceH - 600;
    for (const sh of cachedShafts) {
      if (sh.floorH - 1 < minFloorH) minFloorH = sh.floorH - 1;
    }
    const foundationH = Math.min(-64, minFloorH);

    let skylightFactor = onOptionBWindow ? 1 : 0;
    let rawEnclosure = 0;
    let flooded = false;
    let waterDepthM = 0;
    if (!onOptionBWindow && depthBelowM > 1.0) {
      try {
        const c = getCtx(spec);
        caveSampleInto(c, pos.ts0, pos.s, pos.u, pos.h, surfaceH, foundationH, sampleScratch);
        skylightFactor = clamp01(sampleScratch.skylightFactor);
        flooded = Boolean(sampleScratch.flooded);
        if (flooded) {
          const wl =
            typeof opts.waterLevelM === 'number' && Number.isFinite(opts.waterLevelM)
              ? opts.waterLevelM
              : c.waterLevelM;
          waterDepthM = Number.isFinite(wl) ? Math.max(0, wl - pos.h) : 0;
        }
      } catch {
        skylightFactor = 0;
        flooded = false;
        waterDepthM = 0;
      }
      const depthFactor = clamp01((depthBelowM - 1.2) / 14);
      const shaftBrightening = 1 - 0.55 * skylightFactor;
      rawEnclosure = clamp01(depthFactor * shaftBrightening);
    }

    const nowClockS = readClockS();
    const dtS = nowClockS !== null && lastClockS !== null ? Math.max(0, nowClockS - lastClockS) : 0;
    if (nowClockS !== null) lastClockS = nowClockS;

    const autoEnabled =
      rawEnclosure >= AUTO_LAMP_ENCLOSURE_THRESHOLD || depthBelowM >= AUTO_LAMP_DEPTH_M;
    const requestedLamp =
      headlampMode === 'on' ? true : headlampMode === 'off' ? false : autoEnabled;

    headlampCharge = computeNextHeadlampCharge(
      headlampCharge,
      dtS,
      requestedLamp,
      depthBelowM,
      depthBelowM <= 1.0 ? 1 : skylightFactor,
    );
    const lampEnabled = requestedLamp && headlampCharge > 0;

    const headlamp: SuitHeadlampRenderState = {
      enabled: lampEnabled,
      radiusM: 28,
      intensity: headlampCharge < 0.15 ? 0.85 : 1.4,
      colorRgb: lastMineralogy.headlampTintRgb,
      focus: 0.4,
    };

    const renderState: CavesLightingRenderState = {
      surfaceHeightM: surfaceH,
      enclosure: rawEnclosure,
      shafts: cachedShafts,
      pointLights: placedLights,
      headlamp,
    };

    lastNearest = computeNearestShaftSummary(pos, spec.circumferenceM, cachedShafts);

    lastSnapshot = {
      active: true,
      surfaceHeightM: surfaceH,
      depthBelowM,
      enclosure: rawEnclosure,
      skylightFactor,
      flooded,
      waterDepthM,
      shaftKind: lastNearest.shaftKind,
      nearestShaftDistM: lastNearest.nearestShaftDistM,
      shaftBearingDeg: lastNearest.shaftBearingDeg,
      headlampCharge,
      reducedMotion,
      shafts: cachedShafts,
      pointLights: [...placedLights],
      headlamp,
      headlampMode,
    };

    emitState(spec, renderState);
    emitHud(
      buildCavesHudDetail({
        active: true,
        cleanView: isCavesCleanViewActive(doc),
        depthBelowM,
        enclosure: rawEnclosure,
        flooded,
        waterDepthM,
        nearestShaft: lastNearest,
        skylightLux: depthBelowM <= 1.0 ? 1 : skylightFactor,
        headlampOn: lampEnabled,
        headlampManualOn: headlampMode === 'on',
        headlampCharge,
      }),
      forceShaftScan,
    );
    return lastSnapshot;
  };

  const setHeadlampEnabled = (enabled: boolean): boolean => {
    if (stopped) return false;
    const nextEnabled = Boolean(enabled);
    headlampMode = nextEnabled ? 'on' : 'off';
    obs.event('caves_lighting.headlamp.toggled', { enabled: nextEnabled, mode: headlampMode });
    sampleNow(false);
    return lastSnapshot.headlamp.enabled;
  };

  const toggleHeadlamp = (): boolean => {
    if (stopped) return false;
    return setHeadlampEnabled(!lastSnapshot.headlamp.enabled);
  };

  const pingNearestShaft = (): NearestShaftSummary | null => {
    if (stopped || !activeSpec) return null;
    sampleNow(true);
    const summary = lastNearest;
    obs.event('caves_lighting.shaft.pinged', {
      found: summary.shaft !== null,
      kind: summary.shaftKind,
      distM: Math.round(summary.nearestShaftDistM),
      bearingDeg: Math.round(summary.shaftBearingDeg),
    });
    if (
      summary.shaft &&
      Number.isFinite(activeSpec.circumferenceM) &&
      activeSpec.circumferenceM > 0 &&
      app.sim?.send
    ) {
      const pos = fromAbsS(
        summary.shaft.absS,
        activeSpec.circumferenceM,
        summary.shaft.u,
        summary.shaft.surfaceH,
      );
      safeCall(() =>
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'setWaypoint',
          pos,
          label: formatShaftWaypointLabel(summary),
        }),
      );
    }
    return summary;
  };

  const placeLampAtPlayer = (
    colorRgb: readonly [number, number, number] = DEFAULT_PLACED_LAMP_RGB,
  ): boolean => {
    if (stopped || !activeSpec) return false;
    const pos = readPos();
    if (isCavePosOnOptionBWindow(activeSpec, pos)) {
      obs.event('caves_lighting.lamp.blocked', { reason: 'option-b-glass-bay' });
      return false;
    }
    const safeColor = sanitizeRgb(colorRgb, DEFAULT_PLACED_LAMP_RGB);
    if (placedLights.length >= MAX_CAVE_POINT_LIGHTS) {
      placedLights.shift();
    }
    placedLights.push({
      absS: safeAbsSM(pos, activeSpec.circumferenceM),
      u: pos.u,
      h: pos.h,
      radiusM: 20,
      colorRgb: safeColor,
      intensity: 1.6,
      phaseRad: placedLights.length * 1.37,
    });
    obs.event('caves_lighting.lamp.placed', { count: placedLights.length });
    sampleNow(false);
    return true;
  };

  const clearPointLights = (): void => {
    if (stopped || placedLights.length === 0) return;
    placedLights.length = 0;
    sampleNow(false);
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped || !doc) return;
    const ke = ev as KeyboardEvent;
    const canDismissHud = headlampMode === 'on' && Boolean(lastHudDetail.visible);
    if (shouldCloseCavesHudOnEscape(ke, doc, canDismissHud)) {
      ke.preventDefault();
      ke.stopPropagation?.();
      headlampMode = 'auto';
      sampleNow(false);
      return;
    }
    if (shouldIgnoreCavesHotkey(ke, doc)) return;
    ke.preventDefault();
    toggleHeadlamp();
  };

  const onHudReady = (): void => {
    if (stopped) return;
    emitHud(lastHudDetail, true);
  };

  const onHudAction = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<CavesHudActionDetail | undefined>).detail;
    if (!detail || typeof detail !== 'object') return;
    if (detail.action === 'toggle-headlamp') {
      if (typeof detail.headlampOn === 'boolean') {
        setHeadlampEnabled(detail.headlampOn);
      } else {
        toggleHeadlamp();
      }
    } else if (detail.action === 'ping-shaft') {
      pingNearestShaft();
    }
  };

  let motionQuery: MediaQueryList | null = null;
  const onMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev.matches);
    lastSnapshot = { ...lastSnapshot, reducedMotion };
  };
  if (win && typeof win.matchMedia === 'function') {
    try {
      motionQuery = win.matchMedia('(prefers-reduced-motion: reduce)');
      motionQuery.addEventListener?.('change', onMotionChange);
    } catch {
      motionQuery = null;
    }
  }

  doc?.addEventListener(CAVES_HUD_READY_EVENT, onHudReady);
  doc?.addEventListener(CAVES_HUD_ACTION_EVENT, onHudAction);
  win?.addEventListener('keydown', onKeyDown, true);

  const removeRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next?.spec) return;
    if (activeSpec) emitState(activeSpec, null);
    activeSpec = next.spec;
    ctx = null;
    lastEntranceScanPos = null;
    lastGroundPos = null;
    cachedShafts = [];
    placedLights.length = 0;
    headlampMode = 'auto';
    headlampCharge = 1;
    lastClockS = null;
    lastEmittedVisible = null;
    sampleNow(true);
  });

  // Initial sample.
  sampleNow(true);

  const intervalMs = sanitizeIntervalMs(opts.intervalMs);
  const timerId =
    intervalMs > 0 && win
      ? win.setInterval(() => {
          sampleNow(false);
        }, intervalMs)
      : undefined;

  return {
    sampleNow: () => sampleNow(false),
    toggleHeadlamp,
    setHeadlampEnabled,
    pingNearestShaft,
    placeLampAtPlayer,
    clearPointLights,
    getSnapshot: () => lastSnapshot,
    getMineralogy: () => lastMineralogy,
    getHabitatInfo: () => lastHabitatInfo,
    stop(): void {
      if (stopped) return;
      stopped = true;
      removeMineralStrip();
      releaseCavesV3Styles(doc);
      if (timerId !== undefined && win) {
        safeCall(() => win.clearInterval(timerId));
      }
      safeCall(removeRingChange);
      safeCall(() => doc?.removeEventListener(CAVES_HUD_READY_EVENT, onHudReady));
      safeCall(() => doc?.removeEventListener(CAVES_HUD_ACTION_EVENT, onHudAction));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown, true));
      safeCall(() => motionQuery?.removeEventListener?.('change', onMotionChange));
      motionQuery = null;
      emitHud(DORMANT_CAVES_HUD_DETAIL, true);
      if (activeSpec) emitState(activeSpec, null);
      safeCall(() => renderSender?.close());
    },
  };
}
