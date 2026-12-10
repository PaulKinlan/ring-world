// Lazy-loaded `?flags=ecology` Ecological Field Readout & frame-sliced seasonal sampler
// (docs/tasks/worldgen-ecology-grid.md, Refs #537, #1261).
//
// Zero default-bundle impact (dynamically imported only when `?flags=ecology` is active).
// Steps bounded column slices of `@arcward/worldgen`'s coarse fixed-point ecology grid
// synchronised to `app.spec`, `app.onRingChange`, and `app.readCurrentView()`, emits
// `arcward:ecology` events, and renders a compact Clean-View-aware HUD pill toggled with
// Shift+E (DOM-safe: zero `innerHTML`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  commitEcologyStep,
  createEcologyGrid,
  createSeasonForcing,
  ECOLOGY_Q_MAX,
  type EcologicalRole,
  type EcologyGrid,
  evalSeasonForcing,
  generateTreeOfLife,
  type MigrationCorridor,
  ringContext,
  type SeasonCycle,
  type SeasonQuarter,
  sampleEcologyInto,
  setCellDamage,
  stepEcologyCols,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  classifyEcologyOptionBStripAtNorm,
  computeWebMigrationCorridors,
  createEcologyMigrationFlow,
  createWebEcologyMigrationSummary,
  type EcologyGeneratorFlavor,
  type EcologyMigrationBearing,
  type EcologyOptionBStripInfo,
  formatMigrationHudText,
  resetWebEcologyMigrationSummary,
  resolveEcologyMigrationFlavor,
  sampleWebEcologyMigrationInto,
} from './migration-bridge.ts';
import { createEcologyRenderSender, type EcologyRenderSender } from './render-bridge.ts';

/** CustomEvent name dispatched whenever the local ecology readout updates. */
export const ECOLOGY_HUD_EVENT = 'arcward:ecology';

/** Default HUD poll cadence (2 Hz — smooth seasonal/migration readout, < 0.1 ms/poll). */
export const ECOLOGY_POLL_MS = 500;

/** Default coarse grid cell cap for the lightweight web HUD sampler. */
export const ECOLOGY_HUD_MAX_CELLS = 1024;

/** Columns stepped per poll slice so main-thread work stays well under 0.5 ms. */
export const ECOLOGY_HUD_COLS_PER_POLL = 8;

const Q16_INV = 1 / 65_536;
const DAMAGE_INV = 1 / ECOLOGY_Q_MAX;

export interface EcologyHudSnapshot {
  readonly ringKey: string;
  readonly stepIndex: number;
  readonly seasonKind: SeasonCycle['kind'];
  readonly seasonPhaseDeg: number;
  readonly tempDeltaC: number;
  readonly wetnessScale: number;
  readonly growthScale: number;
  readonly totalProducer: number;
  readonly totalConsumer: number;
  readonly damage: number;
  readonly dominantSpeciesId: string | null;
  readonly dominantRole: EcologicalRole | null;
  readonly dominantDensity: number;
  readonly cellCol: number;
  readonly cellRow: number;
  readonly visible: boolean;
  readonly onOptionBGlass?: boolean;
  readonly seasonQuarter?: SeasonQuarter;
  readonly migrationHeadingRad?: number;
  readonly migrationHeadingLabel?: EcologyMigrationBearing;
  readonly migrationDirS?: number;
  readonly migrationDirU?: number;
  readonly migrationIntensity?: number;
  readonly migrationForageIndex?: number;
  readonly migrationSpeciesId?: string | null;
  readonly activeCorridorCount?: number;
  readonly stripLabel?: string;
  readonly stripKind?: 'land' | 'window' | 'open';
  readonly biomeFlavor?: string;
}

export interface EcologyHudController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  sampleNow(): EcologyHudSnapshot | null;
  applyLocalDamage(damageQ16: number): boolean;
  listMigrationCorridors(maxCorridors?: number): readonly MigrationCorridor[];
  getStripInfo(): EcologyOptionBStripInfo;
  getBiomeFlavor(): EcologyGeneratorFlavor;
  stop(): void;
}

export interface AttachEcologyHudOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly maxCells?: number;
  readonly warmupSteps?: number;
  readonly colsPerPoll?: number;
  readonly initialVisible?: boolean;
  /** Dedicated `MessagePort` transferred into the render worker (`configure` hook). */
  readonly renderPort?: MessagePort | null;
  /** Explicit override for reduced-motion drift/pulse modulation in `EcologyPass`. */
  readonly reducedMotion?: boolean;
}

const NO_ACTIVE_DOC = { activeElement: null } as unknown as Document;

/** True when Clean View is active via `html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`. */
export function isEcologyCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc.body?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
  }
  return false;
}

function hasForeignVisibleModal(doc: Document): boolean {
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') !== null) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
  }
  return false;
}

function isImeCompositionEvent(e: KeyboardEvent): boolean {
  return Boolean(e.isComposing || (e as { keyCode?: number }).keyCode === 229);
}

/**
 * Guards `Shift+E` against open modal dialogs, editable typing controls, conflicting
 * modifiers, IME composition, key repeats, and Clean View (`html.aw-clean`/`body.aw-clean`/`.aw-ui.aw-clean`).
 */
export function shouldIgnoreEcologyHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (isImeCompositionEvent(e) || e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyE') return true;
  const composedFirst = typeof e.composedPath === 'function' ? e.composedPath()[0] : null;
  if (
    isEditableKeyTarget(e.target, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(composedFirst, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC)
  ) {
    return true;
  }
  if (hasForeignVisibleModal(doc)) return true;
  if (isEcologyCleanViewActive(doc)) return true;
  return false;
}

/**
 * Guards capture-phase `Escape` dismissal of the Ecology HUD readout against modifiers, IME,
 * editable typing targets (`NO_ACTIVE_DOC`), open foreign modal dialogs, and Clean View.
 */
export function shouldCloseEcologyOnEscape(
  e: KeyboardEvent,
  doc: Document,
  visible = true,
): boolean {
  if (!visible || !e || !doc) return false;
  if (isImeCompositionEvent(e) || e.defaultPrevented || e.repeat) return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  if (e.code !== 'Escape' && e.key !== 'Escape') return false;
  const composedFirst = typeof e.composedPath === 'function' ? e.composedPath()[0] : null;
  if (
    isEditableKeyTarget(e.target, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(composedFirst, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC)
  ) {
    return false;
  }
  if (hasForeignVisibleModal(doc)) return false;
  if (isEcologyCleanViewActive(doc)) return false;
  return true;
}

function posToNorm(
  spec: RingSpec,
  pos: RingPos | null | undefined,
): { sNorm: number; uNorm: number } {
  if (!spec || !pos) return { sNorm: 0, uNorm: 0 };
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 0;
  let sAbs = 0;
  if (circ > 0 && Number.isFinite(pos.ts0) && Number.isFinite(pos.s)) {
    const rawS = pos.ts0 * TILE_BASE_M + pos.s;
    if (Number.isFinite(rawS)) {
      sAbs = floorMod(rawS, circ);
    } else {
      const tilesAround = circ / TILE_BASE_M;
      if (Number.isFinite(tilesAround) && tilesAround > 0) {
        const wrappedTs0 = floorMod(pos.ts0, tilesAround);
        const wrappedS = floorMod(pos.s, circ);
        sAbs = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circ);
      }
    }
  }
  const rawSNorm = circ > 0 && Number.isFinite(sAbs) ? Math.max(0, Math.min(1, sAbs / circ)) : 0;
  const halfW = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 0;
  const rawUNorm =
    halfW > 0 && Number.isFinite(pos.u) ? Math.max(-1, Math.min(1, pos.u / halfW)) : 0;
  return {
    sNorm: rawSNorm === 0 ? 0 : rawSNorm,
    uNorm: rawUNorm === 0 ? 0 : rawUNorm,
  };
}

export const ECOLOGY_HUD_CSS = [
  '.aw-eco-pill {',
  '  position: fixed; left: 16px; bottom: 64px; z-index: var(--aw-z-hud-pill, 15);',
  '  box-sizing: border-box;',
  '  min-width: 224px; max-width: min(280px, calc(100vw - 24px)); padding: 10px 12px;',
  '  border-radius: 10px; border: 1px solid rgba(148,163,184,0.28);',
  '  background: rgba(11,15,22,0.82); color: #e2e8f0;',
  '  backdrop-filter: blur(8px); font: 12px/1.4 system-ui, -apple-system, sans-serif;',
  '  pointer-events: auto; user-select: none;',
  '}',
  ':where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) > .aw-eco-pill { bottom: 116px; }',
  ':where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) > .aw-eco-pill { bottom: 148px; }',
  ':where(body:has(.aw-toast.aw-show)) > .aw-eco-pill { bottom: 168px; }',
  ':where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty)):has(.aw-toast.aw-show)) > .aw-eco-pill { bottom: 196px; }',
  '.aw-area .aw-eco-pill {',
  '  position: static; left: auto; bottom: auto; z-index: auto;',
  '  width: 100%; max-width: none; box-sizing: border-box; flex: 0 0 auto;',
  '}',
  '.aw-eco-pill[hidden], html.aw-clean .aw-eco-pill, body.aw-clean .aw-eco-pill, .aw-clean .aw-eco-pill, .aw-ui.aw-clean .aw-eco-pill, body:has(.aw-ui.aw-clean) .aw-eco-pill { display: none; }',
  '.aw-eco-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }',
  '.aw-eco-title { font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #34d399; }',
  '.aw-eco-meta { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #94a3b8; }',
  '.aw-eco-line { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; margin: 2px 0; }',
  '.aw-eco-val { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #f8fafc; text-align: right; }',
  '.aw-eco-actions { display: flex; gap: 6px; margin-top: 8px; }',
  '.aw-eco-btn, .aw-ui button.aw-eco-btn {',
  '  box-sizing: border-box;',
  '  flex: 1; background: rgba(30,41,59,0.85); color: #e2e8f0;',
  '  border: 1px solid rgba(148,163,184,0.3); border-radius: 5px;',
  '  padding: 3px 6px; font: 11px system-ui, sans-serif; cursor: pointer;',
  '}',
  '.aw-eco-btn:hover:not(:disabled), .aw-ui button.aw-eco-btn:hover:not(:disabled) { border-color: #34d399; }',
  '.aw-eco-btn:focus-visible, .aw-ui button.aw-eco-btn:focus-visible { outline: 2px solid #34d399; outline-offset: 2px; }',
  '.aw-eco-btn:disabled, .aw-ui button.aw-eco-btn:disabled { opacity: 0.55; cursor: not-allowed; }',
  '@media (max-width: 600px) {',
  '  .aw-eco-pill { left: 12px; min-width: 0; max-width: calc(100vw - 24px); }',
  '  .aw-area .aw-eco-pill { position: static; left: auto; width: 100%; max-width: none; }',
  '  .aw-eco-btn, .aw-ui button.aw-eco-btn { min-height: 32px; padding: 6px 8px; }',
  '}',
  '@media (prefers-reduced-motion: reduce) {',
  '  .aw-eco-pill, .aw-eco-btn, .aw-ui button.aw-eco-btn { transition: none; }',
  '}',
  '@media (forced-colors: active) {',
  '  aside[data-eco-panel="true"], .aw-eco-btn, .aw-ui button.aw-eco-btn { forced-color-adjust: auto; }',
  '  aside[data-eco-panel="true"] { background: Canvas; color: CanvasText; border-color: CanvasText; backdrop-filter: none; }',
  '  .aw-eco-title, .aw-eco-meta, .aw-eco-val { color: inherit; }',
  '  .aw-eco-btn, .aw-ui button.aw-eco-btn { background: ButtonFace; color: ButtonText; border-color: ButtonText; }',
  '  .aw-eco-btn:hover:not(:disabled), .aw-ui button.aw-eco-btn:hover:not(:disabled) { background: ButtonFace; color: ButtonText; border-color: Highlight; }',
  '  .aw-eco-btn:focus-visible, .aw-ui button.aw-eco-btn:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; border-color: Highlight; }',
  '  .aw-eco-btn:disabled, .aw-ui button.aw-eco-btn:disabled { background: ButtonFace; color: GrayText; border-color: GrayText; opacity: 1; }',
  '}',
].join('\n');

const styleRefCounts = new WeakMap<Document, number>();

function retainStyle(doc: Document): HTMLStyleElement | null {
  if (!doc || typeof doc.getElementById !== 'function' || !doc.head) return null;
  const count = (styleRefCounts.get(doc) ?? 0) + 1;
  styleRefCounts.set(doc, count);
  const existing = doc.getElementById('aw-ecology-hud-style');
  if (existing) return existing as HTMLStyleElement;
  const style = doc.createElement('style');
  style.id = 'aw-ecology-hud-style';
  style.textContent = ECOLOGY_HUD_CSS;
  doc.head.append(style);
  return style;
}

function releaseStyle(doc: Document | undefined): void {
  if (!doc) return;
  const next = Math.max(0, (styleRefCounts.get(doc) ?? 0) - 1);
  if (next > 0) {
    styleRefCounts.set(doc, next);
    return;
  }
  styleRefCounts.delete(doc);
  try {
    doc.getElementById('aw-ecology-hud-style')?.remove();
  } catch {
    // Ignore teardown errors on minimal stub documents.
  }
}

/**
 * Attaches the lightweight frame-sliced `?flags=ecology` readout pill and `arcward:ecology`
 * event bridge to `app`.
 */
export function attachEcologyHud(
  app: App,
  opts: AttachEcologyHudOptions = {},
): EcologyHudController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const rawInterval = opts.intervalMs;
  const intervalMs =
    rawInterval === undefined
      ? ECOLOGY_POLL_MS
      : Number.isFinite(rawInterval)
        ? rawInterval <= 0
          ? 0
          : Math.min(60_000, Math.max(16, Math.floor(rawInterval)))
        : ECOLOGY_POLL_MS;
  const maxCells =
    opts.maxCells !== undefined && Number.isFinite(opts.maxCells) && opts.maxCells >= 1
      ? Math.floor(opts.maxCells)
      : ECOLOGY_HUD_MAX_CELLS;
  const warmupSteps =
    opts.warmupSteps !== undefined && Number.isFinite(opts.warmupSteps) && opts.warmupSteps >= 0
      ? Math.floor(opts.warmupSteps)
      : 4;
  const colsPerPoll =
    opts.colsPerPoll !== undefined && Number.isFinite(opts.colsPerPoll) && opts.colsPerPoll >= 1
      ? Math.floor(opts.colsPerPoll)
      : ECOLOGY_HUD_COLS_PER_POLL;
  const renderSender: EcologyRenderSender | null = opts.renderPort
    ? createEcologyRenderSender(opts.renderPort)
    : null;
  let motionQuery: MediaQueryList | null = null;
  if (opts.reducedMotion === undefined && typeof win?.matchMedia === 'function') {
    try {
      motionQuery = win.matchMedia('(prefers-reduced-motion: reduce)');
    } catch {
      motionQuery = null;
    }
  }
  let reducedMotion =
    opts.reducedMotion !== undefined ? Boolean(opts.reducedMotion) : Boolean(motionQuery?.matches);

  let stopped = false;
  let visible = opts.initialVisible ?? true;
  let activeSpec: RingSpec | undefined = app.spec;
  let grid: EcologyGrid | null = null;
  let cursorCol = 0;
  let pendingSteps = 0;
  let lastClockS = 0;
  let hasClock = false;
  let pendingDamage: { col: number; row: number; damageQ16: number } | null = null;
  let lastCellCol = 0;
  let lastCellRow = 0;
  let densityScratch = new Float32Array(32);
  const seasonScratch = createSeasonForcing();
  const flowScratch = createEcologyMigrationFlow();
  const migrationScratch = createWebEcologyMigrationSummary();
  let cachedCorridors: readonly MigrationCorridor[] = [];
  let cachedCorridorStep = -1;
  let cachedCorridorRingKey: string | null = null;
  let cachedCorridorLimit = 8;
  let currentStripInfo: EcologyOptionBStripInfo = classifyEcologyOptionBStripAtNorm(activeSpec, 0);
  let currentBiomeFlavor: EcologyGeneratorFlavor = resolveEcologyMigrationFlavor(activeSpec);
  let styleRetained = false;

  let rootEl: HTMLElement | null = null;
  let shellObserver: MutationObserver | null = null;
  let metaEl: HTMLElement | null = null;
  let habitatValEl: HTMLElement | null = null;
  let seasonValEl: HTMLElement | null = null;
  let domValEl: HTMLElement | null = null;
  let bioValEl: HTMLElement | null = null;
  let migValEl: HTMLElement | null = null;
  let dmgValEl: HTMLElement | null = null;

  function refreshCorridorsIfStale(maxCorridors = 8): readonly MigrationCorridor[] {
    if (!grid || !activeSpec) {
      cachedCorridors = [];
      cachedCorridorStep = -1;
      cachedCorridorRingKey = null;
      return cachedCorridors;
    }
    const safeMax = Math.max(
      1,
      Math.min(32, Number.isFinite(maxCorridors) ? Math.floor(maxCorridors) : 8),
    );
    if (
      cachedCorridorRingKey === grid.ringKey &&
      cachedCorridorStep === grid.stepIndex &&
      cachedCorridorLimit === safeMax
    ) {
      return cachedCorridors;
    }
    cachedCorridors = computeWebMigrationCorridors(grid, activeSpec, seasonScratch, safeMax);
    cachedCorridorStep = grid.stepIndex;
    cachedCorridorRingKey = grid.ringKey;
    cachedCorridorLimit = safeMax;
    return cachedCorridors;
  }

  function initGridFor(spec: RingSpec | undefined): void {
    activeSpec = spec;
    grid = null;
    cursorCol = 0;
    pendingSteps = 0;
    hasClock = false;
    pendingDamage = null;
    cachedCorridors = [];
    cachedCorridorStep = -1;
    cachedCorridorRingKey = null;
    currentBiomeFlavor = resolveEcologyMigrationFlavor(spec);
    currentStripInfo = classifyEcologyOptionBStripAtNorm(spec, 0);
    resetWebEcologyMigrationSummary(migrationScratch);
    if (!spec) return;
    try {
      const ctx = ringContext(spec);
      const tree = generateTreeOfLife(spec);
      grid = createEcologyGrid(ctx, tree, { maxCells, warmupSteps });
      if (densityScratch.length < grid.layout.speciesCount) {
        densityScratch = new Float32Array(grid.layout.speciesCount);
      }
      evalSeasonForcing(grid.season, grid.stepIndex, grid.stepGameS, seasonScratch);
    } catch {
      grid = null;
    }
  }

  function flushPendingDamage(): void {
    if (!grid || grid.inStep || !pendingDamage) return;
    setCellDamage(grid, pendingDamage.col, pendingDamage.row, pendingDamage.damageQ16);
    pendingDamage = null;
  }

  function updateDom(snap: EcologyHudSnapshot): void {
    if (!rootEl) return;
    rootEl.hidden = !visible;
    if (metaEl) metaEl.textContent = `step ${snap.stepIndex} · Shift+E`;
    if (habitatValEl) {
      habitatValEl.textContent = currentStripInfo.isOptionB
        ? `${currentStripInfo.label} · ${currentBiomeFlavor.corridorFlavor}`
        : `${currentBiomeFlavor.biomeLabel} · ${currentBiomeFlavor.corridorFlavor}`;
    }
    if (seasonValEl) {
      const tempVal = Number.isFinite(snap.tempDeltaC) ? snap.tempDeltaC : 0;
      const safeTemp = Math.abs(tempVal) < 0.05 ? 0 : tempVal;
      const safePhase = Number.isFinite(snap.seasonPhaseDeg) ? snap.seasonPhaseDeg : 0;
      const safeGrowth = Number.isFinite(snap.growthScale) ? snap.growthScale : 0;
      const sign = safeTemp >= 0 ? '+' : '';
      seasonValEl.textContent =
        `${snap.seasonKind} ${safePhase.toFixed(0)}° ` +
        `(${sign}${safeTemp.toFixed(1)}°C, ${safeGrowth.toFixed(2)}×)`;
    }
    if (domValEl) {
      const domDens = Number.isFinite(snap.dominantDensity) ? snap.dominantDensity : 0;
      domValEl.textContent = snap.onOptionBGlass
        ? 'Option B glass bay'
        : snap.dominantSpeciesId
          ? `${snap.dominantSpeciesId} (${snap.dominantRole}, ${(domDens * 100).toFixed(0)}%)`
          : 'barren / open sea';
    }
    if (bioValEl) {
      const prod = Number.isFinite(snap.totalProducer) ? snap.totalProducer : 0;
      const cons = Number.isFinite(snap.totalConsumer) ? snap.totalConsumer : 0;
      bioValEl.textContent = `P ${prod.toFixed(2)} · C ${cons.toFixed(2)}`;
    }
    if (migValEl) {
      migValEl.textContent = formatMigrationHudText(migrationScratch);
    }
    if (dmgValEl) {
      const dmg = Number.isFinite(snap.damage) ? snap.damage : 0;
      dmgValEl.textContent = `${(dmg * 100).toFixed(0)}% (cell ${snap.cellCol},${snap.cellRow})`;
    }
  }

  function sampleNow(): EcologyHudSnapshot | null {
    if (stopped) return null;
    if (activeSpec !== app.spec) {
      initGridFor(app.spec);
    }
    if (!grid || !activeSpec) return null;

    let curView = null;
    let liveView = null;
    try {
      curView = app.readCurrentView?.() ?? null;
      liveView = curView ? null : (app.readLiveView?.() ?? null);
    } catch {
      curView = null;
      liveView = null;
    }
    const pos = curView?.pos ?? liveView?.pos ?? null;
    const nowS = curView && Number.isFinite(curView.timeS) ? curView.timeS : lastClockS;

    if (!hasClock) {
      lastClockS = nowS;
      hasClock = true;
    } else if (nowS >= lastClockS) {
      const elapsedS = nowS - lastClockS;
      if (elapsedS >= grid.stepGameS) {
        const rawSteps = Math.floor(elapsedS / grid.stepGameS);
        pendingSteps = Math.min(8, pendingSteps + Math.min(4, rawSteps));
        lastClockS += rawSteps * grid.stepGameS;
      }
    } else {
      lastClockS = nowS;
    }

    if (grid.inStep || pendingSteps > 0) {
      if (!grid.inStep) {
        flushPendingDamage();
        cursorCol = 0;
      }
      const cols = grid.layout.cols;
      const slice = Math.min(colsPerPoll, cols - cursorCol);
      if (slice > 0) {
        stepEcologyCols(grid, cursorCol, slice);
        cursorCol += slice;
      }
      if (cursorCol >= cols) {
        commitEcologyStep(grid);
        cursorCol = 0;
        if (pendingSteps > 0) pendingSteps--;
        flushPendingDamage();
        evalSeasonForcing(grid.season, grid.stepIndex, grid.stepGameS, seasonScratch);
      }
    }

    const { sNorm, uNorm } = posToNorm(activeSpec, pos);
    sampleEcologyInto(grid, sNorm, uNorm, densityScratch);

    const { cols, rows, speciesCount } = grid.layout;
    const cellCol = Math.max(0, Math.min(cols - 1, Math.floor(sNorm * cols)));
    const cellRow = Math.max(0, Math.min(rows - 1, Math.floor((uNorm + 1) * 0.5 * rows)));
    lastCellCol = cellCol;
    lastCellRow = cellRow;
    const cell = cellCol * rows + cellRow;

    let totalProducer = 0;
    let totalConsumer = 0;
    let domId: string | null = null;
    let domRole: EcologicalRole | null = null;
    let domDensity = 0;
    const species = grid.foodWeb.species;
    for (let i = 0; i < speciesCount; i++) {
      const d = densityScratch[i] ?? 0;
      const sp = species[i];
      if (!sp) continue;
      if (sp.role === 'producer') totalProducer += d;
      else totalConsumer += d;
      if (d > domDensity) {
        domDensity = d;
        domId = sp.id;
        domRole = sp.role;
      }
    }

    const corridors = refreshCorridorsIfStale(cachedCorridorLimit);
    currentStripInfo = classifyEcologyOptionBStripAtNorm(activeSpec, sNorm);
    sampleWebEcologyMigrationInto(
      grid,
      activeSpec,
      sNorm,
      uNorm,
      seasonScratch,
      corridors.length,
      flowScratch,
      migrationScratch,
    );

    const onOptionBGlass = migrationScratch.onOptionBGlass;
    const effectiveProducer = onOptionBGlass ? 0 : totalProducer;
    const effectiveConsumer = onOptionBGlass ? 0 : totalConsumer;
    const effectiveGrowth = onOptionBGlass ? 0 : seasonScratch.growthScaleQ16 * Q16_INV;

    const snap: EcologyHudSnapshot = {
      ringKey: grid.ringKey,
      stepIndex: grid.stepIndex,
      seasonKind: grid.season.kind,
      seasonPhaseDeg: seasonScratch.phaseQ16 * Q16_INV * 360,
      tempDeltaC: seasonScratch.tempDeltaC * 0.1,
      wetnessScale: seasonScratch.wetnessScaleQ16 * Q16_INV,
      growthScale: effectiveGrowth,
      totalProducer: effectiveProducer,
      totalConsumer: effectiveConsumer,
      damage: (grid.damageQ16[cell] ?? 0) * DAMAGE_INV,
      dominantSpeciesId: onOptionBGlass ? null : domId,
      dominantRole: onOptionBGlass ? null : domRole,
      dominantDensity: onOptionBGlass ? 0 : domDensity,
      cellCol,
      cellRow,
      visible,
      onOptionBGlass,
      seasonQuarter: migrationScratch.seasonQuarter,
      migrationHeadingRad: migrationScratch.headingRad,
      migrationHeadingLabel: migrationScratch.headingLabel,
      migrationDirS: migrationScratch.dirS,
      migrationDirU: migrationScratch.dirU,
      migrationIntensity: migrationScratch.intensity,
      migrationForageIndex: migrationScratch.forageIndex,
      migrationSpeciesId: migrationScratch.dominantSpeciesId,
      activeCorridorCount: migrationScratch.activeCorridorCount,
      stripLabel: currentStripInfo.label,
      stripKind: currentStripInfo.kind,
      biomeFlavor: currentBiomeFlavor.corridorFlavor,
    };

    updateDom(snap);
    if (renderSender) {
      renderSender.send(
        snap.ringKey,
        {
          totalProducer: snap.totalProducer,
          totalConsumer: snap.totalConsumer,
          damage: snap.damage,
          growthScale: snap.growthScale,
          wetnessScale: snap.wetnessScale,
          seasonPhaseDeg: snap.seasonPhaseDeg,
        },
        reducedMotion,
      );
    }
    if (win && typeof CustomEvent !== 'undefined') {
      try {
        win.dispatchEvent(new CustomEvent<EcologyHudSnapshot>(ECOLOGY_HUD_EVENT, { detail: snap }));
      } catch {
        // Isolate DOM listener throws from controller state transitions.
      }
    }
    return snap;
  }

  function applyLocalDamage(damageQ16: number): boolean {
    if (stopped || !grid || !Number.isFinite(damageQ16)) return false;
    const clamped = Math.max(0, Math.min(ECOLOGY_Q_MAX, Math.round(damageQ16)));
    if (!grid.inStep) {
      setCellDamage(grid, lastCellCol, lastCellRow, clamped);
    } else {
      pendingDamage = { col: lastCellCol, row: lastCellRow, damageQ16: clamped };
    }
    sampleNow();
    return true;
  }

  function setVisible(next: boolean): void {
    visible = Boolean(next);
    if (rootEl) rootEl.hidden = !visible;
  }

  function toggleVisible(): void {
    setVisible(!visible);
  }

  // Mount compact DOM-safe HUD pill when a browser document is available.
  if (doc?.body) {
    styleRetained = retainStyle(doc) !== null;
    const pill = doc.createElement('aside');
    pill.className = 'aw-eco-pill';
    pill.setAttribute('data-eco-panel', 'true');
    pill.setAttribute('aria-label', 'Ecology field readout');
    pill.hidden = !visible;

    const head = doc.createElement('div');
    head.className = 'aw-eco-head';
    const title = doc.createElement('span');
    title.className = 'aw-eco-title';
    title.textContent = 'Ecology';
    metaEl = doc.createElement('span');
    metaEl.className = 'aw-eco-meta';
    metaEl.textContent = 'step 0 · Shift+E';
    head.append(title, metaEl);

    const addRow = (label: string, dataAttr?: string): HTMLElement => {
      const row = doc.createElement('div');
      row.className = 'aw-eco-line';
      const k = doc.createElement('span');
      k.textContent = label;
      const v = doc.createElement('span');
      v.className = 'aw-eco-val';
      if (dataAttr) v.setAttribute(dataAttr, 'true');
      v.textContent = '—';
      row.append(k, v);
      pill.append(row);
      return v;
    };

    pill.append(head);
    habitatValEl = addRow('Habitat', 'data-eco-habitat');
    seasonValEl = addRow('Season');
    domValEl = addRow('Dominant');
    bioValEl = addRow('Biomass');
    migValEl = addRow('Migration');
    dmgValEl = addRow('Disturbance');

    const actions = doc.createElement('div');
    actions.className = 'aw-eco-actions';
    const disturbBtn = doc.createElement('button');
    disturbBtn.type = 'button';
    disturbBtn.className = 'aw-eco-btn';
    disturbBtn.textContent = 'Disturb Cell';
    disturbBtn.addEventListener('click', () => {
      if (!stopped) applyLocalDamage(ECOLOGY_Q_MAX);
    });
    const healBtn = doc.createElement('button');
    healBtn.type = 'button';
    healBtn.className = 'aw-eco-btn';
    healBtn.textContent = 'Restore Cell';
    healBtn.addEventListener('click', () => {
      if (!stopped) applyLocalDamage(0);
    });
    actions.append(disturbBtn, healBtn);
    pill.append(actions);

    const mountInBottomLeft = (): boolean => {
      const bottomLeft =
        typeof doc.querySelector === 'function'
          ? doc.querySelector<HTMLElement>('.aw-area.aw-bottom-left')
          : null;
      if (!bottomLeft) return false;
      if (pill.parentElement !== bottomLeft) {
        bottomLeft.append(pill);
      }
      shellObserver?.disconnect();
      shellObserver = null;
      return true;
    };

    if (!mountInBottomLeft()) {
      doc.body.append(pill);
      if (typeof app.started?.then === 'function') {
        void app.started.then(
          () => {
            if (!stopped && rootEl === pill) mountInBottomLeft();
          },
          () => {
            // Startup errors are handled by the shell.
          },
        );
      }
      // The UI shell (`ui-onboarding-and-privacy`) mounts `.aw-area.aw-bottom-left`
      // asynchronously via dynamic import, which can land after `app.started` resolves.
      // Watch `doc.body` with a one-shot observer and disconnect the instant it mounts.
      if (typeof MutationObserver !== 'undefined') {
        shellObserver = new MutationObserver(() => {
          if (stopped || rootEl !== pill) {
            shellObserver?.disconnect();
            shellObserver = null;
            return;
          }
          mountInBottomLeft();
        });
        shellObserver.observe(doc.body, { childList: true, subtree: true });
      }
    }
    rootEl = pill;
  }

  initGridFor(app.spec);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreEcologyHotkey(e, doc)) return;
    e.preventDefault();
    toggleVisible();
  };
  const onEscapeCapture = (e: KeyboardEvent): void => {
    if (stopped || !doc || !shouldCloseEcologyOnEscape(e, doc, visible)) return;
    e.preventDefault();
    e.stopPropagation();
    setVisible(false);
  };
  win?.addEventListener('keydown', onKeyDown);
  win?.addEventListener('keydown', onEscapeCapture, { capture: true });

  const onMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev?.matches);
    sampleNow();
  };
  if (motionQuery && typeof motionQuery.addEventListener === 'function') {
    motionQuery.addEventListener('change', onMotionChange);
  }

  const unsubRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next) return;
    const prevKey = grid?.ringKey;
    if (prevKey !== undefined) {
      try {
        renderSender?.clear(prevKey, false);
      } catch {
        // Ignore render bridge errors during ring transition.
      }
    }
    initGridFor(next.spec);
    sampleNow();
  });

  const timer =
    intervalMs > 0
      ? setInterval(() => {
          sampleNow();
        }, intervalMs)
      : null;

  sampleNow();

  return {
    get visible() {
      return visible;
    },
    setVisible,
    toggleVisible,
    sampleNow,
    applyLocalDamage,
    listMigrationCorridors(maxCorridors = 8): readonly MigrationCorridor[] {
      if (stopped || !grid || !activeSpec) return [];
      return refreshCorridorsIfStale(maxCorridors);
    },
    getStripInfo(): EcologyOptionBStripInfo {
      return currentStripInfo;
    },
    getBiomeFlavor(): EcologyGeneratorFlavor {
      return currentBiomeFlavor;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) {
        try {
          clearInterval(timer);
        } catch {
          // Ignore teardown errors.
        }
      }
      try {
        win?.removeEventListener('keydown', onKeyDown);
        win?.removeEventListener('keydown', onEscapeCapture, { capture: true });
      } catch {
        // Ignore teardown errors.
      }
      if (motionQuery && typeof motionQuery.removeEventListener === 'function') {
        try {
          motionQuery.removeEventListener('change', onMotionChange);
        } catch {
          // Ignore teardown errors.
        }
      }
      try {
        unsubRing?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        shellObserver?.disconnect();
      } catch {
        // Ignore teardown errors.
      }
      shellObserver = null;
      try {
        rootEl?.remove();
      } catch {
        // Ignore teardown errors.
      }
      if (styleRetained) {
        styleRetained = false;
        releaseStyle(doc);
      }
      rootEl = null;
      metaEl = null;
      habitatValEl = null;
      seasonValEl = null;
      domValEl = null;
      bioValEl = null;
      migValEl = null;
      dmgValEl = null;
      grid = null;
      pendingDamage = null;
      cachedCorridors = [];
      cachedCorridorStep = -1;
      cachedCorridorRingKey = null;
      resetWebEcologyMigrationSummary(migrationScratch);
      if (renderSender) {
        try {
          renderSender.clear(undefined, true);
        } catch {
          // Ignore teardown errors.
        }
        try {
          renderSender.close();
        } catch {
          // Ignore teardown errors.
        }
      }
    },
  };
}
