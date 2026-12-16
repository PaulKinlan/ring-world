// Lazy-loaded `?flags=lore-decoder` ring lore, inscription scanner & Script Decoder bridge
// (docs/tasks/web-lore-decoder-flag.md, Wave M4-D, #1353, #1801).
import {
  deltaPosS,
  floorMod,
  type ModelSite,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  COMPASS_READY_EVENT,
  COMPASS_TARGET_EVENT,
  type CompassTargetDetail,
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
} from '@arcward/ui';
import {
  decodeInscription,
  generateRingHistory,
  type HeroLandmarkSite,
  LORE_CONCEPT_IDS,
  type LoreConceptId,
  type RingContext,
  type RingHistory,
  type SiteInscription,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { yieldToMain } from '../skeleton/frame-yield.ts';
import { createLoreWhisperPill } from './clue-ui.ts';
import {
  type CompassEchoStoneTarget,
  type CompassExperienceTarget,
  resolveCompassPipTarget,
  sanitizeEchoStoneTargets,
  sanitizeExperienceTargets,
  WORLD_EXPERIENCE_TARGETS_EVENT,
  WORLD_EXPERIENCE_TARGETS_READY_EVENT,
} from './compass-pip.ts';
import { createLoreJourneyBridge } from './journey-bridge.ts';
import {
  createLoreInscriptionsSender,
  type LoreInscriptionRenderItem,
  type LoreInscriptionsSender,
  type LoreRingHistoryRenderSpec,
} from './render-bridge.ts';
import {
  mergeAncientEchoStoneInscriptions,
  type ScanSiteInscriptionsResult,
  scanSiteInscriptionsSliced,
  scanSiteInscriptionsSync,
} from './site-scan.ts';
import {
  createBrowserLoreStore,
  emptyLoreProgress,
  type LoreDecoderStore,
  type LoreProgressRecord,
  sanitizeLoreProgress,
} from './store.ts';
import {
  LORE_INSCRIPTIONS_EVENT,
  LORE_OPEN_CLUE_EVENT,
  LORE_WHISPER_EVENT,
  type LoreJourneyClueSummary,
  type LoreWhisperDetail,
  SCRIPT_DECODER_ACTION_EVENT,
  SCRIPT_DECODER_EVENT,
  SCRIPT_DECODER_READY_EVENT,
  type ScriptDecoderActionDetail,
  type ScriptDecoderPanelDetail,
  type UiBuilderGlyph,
  type UiDecodedInscription,
  type UiHistoryEvent,
} from './types.ts';

export {
  LORE_JOURNEY_CLUE_EVENT,
  LORE_OPEN_CLUE_EVENT,
  LORE_SET_WAYPOINT_EVENT,
  LORE_WHISPER_EVENT,
  type LoreJourneyClueEventDetail,
  type LoreJourneyClueSummary,
  type LoreWhisperDetail,
} from './types.ts';

/** Poll interval checking player displacement for nearby builder inscriptions, ms. */
export const LORE_SCAN_INTERVAL_MS = 1000;

/** Minimum movement before refreshing local site inscriptions, metres. */
export const LORE_RESCAN_DISTANCE_M = 256;

/** Conservative seam margin (fraction of one Option B pair) around glass window bays. */
export const LORE_OPTION_B_SEAM_MARGIN = 0.04;

/** Maximum 3D approach distance (metres) from an unstudied carved site to trigger a quiet whisper. */
export const LORE_WHISPER_RANGE_M = 45;

/** Minimum horizontal movement (metres) from boot/ring origin before proximity auto-study whispers fire. */
export const LORE_WHISPER_MIN_DISPLACEMENT_M = 8;

/** Minimum cooldown (ms) between consecutive approach whispers. */
export const LORE_WHISPER_COOLDOWN_MS = 8_000;

/** Auto-fade duration (ms) for the calm 1-line whisper status pill. */
export const LORE_WHISPER_FADE_MS = 6_000;

const MIN_SCAN_INTERVAL_MS = 16;
const MAX_SCAN_INTERVAL_MS = 60_000;
const MAX_STUDIED_SITES = 256;

export interface LoreDecoderController {
  readonly dialogOpen: boolean;
  refreshNow(force?: boolean): ScriptDecoderPanelDetail | null;
  setDialogOpen(open: boolean): void;
  studyInscription(siteId: string): boolean;
  getJourneyClue(): LoreJourneyClueSummary | null;
  recordCurrentClue(): boolean;
  stop(): void;
}

export interface AttachLoreDecoderOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly store?: LoreDecoderStore;
  readonly intervalMs?: number;
  /** Dedicated MessagePort transferred to `apps/web/src/workers/render.ts`. */
  readonly renderPort?: MessagePort | null;
  /** Injectable render sender for deterministic tests. */
  readonly renderSender?: LoreInscriptionsSender | null;
  /** Optional RingContext factory override for unit tests. */
  readonly getRingContext?: (spec: RingSpec) => RingContext | null;
  /**
   * When true, time-slices initial proximity scanning (`featuresNear`, `modelSitesFor`, anchor
   * inscriptions) across yielded main-thread turns so flag attach avoids boot LoAFs (#6239).
   */
  readonly deferInitialScan?: boolean;
  /** Optional yield override for deterministic time-slicing unit tests. */
  readonly yieldFn?: () => Promise<void>;
}

function toRenderHistory(history: RingHistory): LoreRingHistoryRenderSpec {
  return {
    styleFamily: history.styleFamily,
    glyphs: history.glyphs,
  };
}

function readReducedMotion(win: Window | undefined): MediaQueryList | null {
  if (!win || typeof win.matchMedia !== 'function') return null;
  try {
    return win.matchMedia('(prefers-reduced-motion: reduce)');
  } catch {
    return null;
  }
}

function sanitizeIntervalMs(raw: number | undefined): number {
  if (raw === 0) return 0;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return LORE_SCAN_INTERVAL_MS;
  }
  return Math.min(MAX_SCAN_INTERVAL_MS, Math.max(MIN_SCAN_INTERVAL_MS, raw));
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown and optional telemetry callbacks so one failure never skips cleanup.
  }
}

function isValidRingSpec(spec: RingSpec | undefined): spec is RingSpec {
  return (
    spec != null &&
    typeof spec === 'object' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0
  );
}

function sanitizeRingPos(pos: RingPos | null | undefined): RingPos {
  if (!pos || typeof pos !== 'object') return { ts0: 0, s: 0, u: 0, h: 0 };
  return {
    ts0: Number.isFinite(pos.ts0) ? pos.ts0 : 0,
    s: Number.isFinite(pos.s) ? pos.s : 0,
    u: Number.isFinite(pos.u) ? pos.u : 0,
    h: Number.isFinite(pos.h) ? pos.h : 0,
  };
}

function isCleanViewActive(doc: Document | undefined): boolean {
  if (!doc) return false;
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    doc.body?.classList?.contains('aw-clean')
  ) {
    return true;
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null || doc.querySelector('.aw-clean') != null) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
  }
  return false;
}

/**
 * Guards `Shift+L` hotkey against unshifted `KeyL` (thermals HUD), conflicting modifiers,
 * key repeats, IME composition (`isComposing` / `keyCode === 229`), editable controls,
 * open modal dialogs, and `.aw-clean` Clean View.
 */
export function shouldIgnoreLoreHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyL') return true;
  let composedFirst: EventTarget | null = null;
  if (typeof e.composedPath === 'function') {
    try {
      composedFirst = (e.composedPath()[0] as EventTarget | undefined) ?? null;
    } catch {
      composedFirst = null;
    }
  }
  if (
    isEditableKeyTarget(e.target) ||
    isEditableKeyTarget(composedFirst) ||
    isEditableKeyTarget(doc.activeElement)
  ) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (isCleanViewActive(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
  }
  return false;
}

function emitEvent(doc: Pick<Document, 'dispatchEvent'>, type: string, detail: unknown): void {
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(type, { detail }));
    } else {
      doc.dispatchEvent({ type, detail } as unknown as Event);
    }
  } catch {
    // Isolate DOM listener throws from controller state transitions and teardown.
  }
}

function absSFromPos(pos: RingPos, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const mod = floorMod(raw, circumferenceM);
    return mod === 0 ? 0 : mod;
  }
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return 0;
  const tsMod = floorMod(ts0, tiles);
  const sMod = floorMod(s, circumferenceM);
  const combined = floorMod(tsMod * TILE_BASE_M + sMod, circumferenceM);
  return combined === 0 ? 0 : combined;
}

function safeLoreDeltaS(a: RingPos, b: RingPos, circumferenceM: number): number {
  try {
    const ds = deltaPosS(a, b, circumferenceM);
    if (Number.isFinite(ds)) return ds;
  } catch {
    // Fall through to overflow-safe modular delta.
  }
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return Number.NaN;
  const sa = absSFromPos(a, circumferenceM);
  const sb = absSFromPos(b, circumferenceM);
  let d = floorMod(sb - sa, circumferenceM);
  if (d > circumferenceM * 0.5) d -= circumferenceM;
  return d;
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1`),
 * returning `0` on open rings (`ends !== 'caps'`) and explicit Option A (`bands < 2`).
 */
export function resolveLoreOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/** True when `pos` lies over an O'Neill Option B transparent glass skylight bay or seam margin. */
export function isLorePosInOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  margin = LORE_OPTION_B_SEAM_MARGIN,
): boolean {
  const pairs = resolveLoreOptionBBandPairs(spec);
  if (
    pairs <= 0 ||
    !spec ||
    !pos ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.2, margin)) : 0;
  const sAbs = absSFromPos({ ts0: pos.ts0, s: pos.s, u: 0, h: 0 }, spec.circumferenceM);
  const phase = floorMod((sAbs / spec.circumferenceM) * pairs, 1);
  return phase >= 0.5 - safeMargin || phase < safeMargin;
}

/**
 * Attaches the `?flags=lore-decoder` controller synchronizing `@arcward/worldgen` lore &
 * nearby site inscriptions with `@arcward/ui` `script-decoder` and persistent progress.
 */
export function attachLoreDecoder(
  app: App,
  opts: AttachLoreDecoderOptions = {},
): LoreDecoderController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const store = safeOpts.store ?? createBrowserLoreStore();
  const intervalMs = sanitizeIntervalMs(safeOpts.intervalMs);
  const ownsSender = safeOpts.renderSender === undefined && Boolean(safeOpts.renderPort);
  const sender =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createLoreInscriptionsSender(safeOpts.renderPort) : null);
  const reducedMql = readReducedMotion(win);

  let stopped = false;
  let dialogOpen = false;
  let reducedMotion = Boolean(reducedMql?.matches);
  let selectedConcept: LoreConceptId | null = null;
  let currentSpec: RingSpec | undefined = app.spec;
  let currentLabel = app.address?.ring ?? 'ring';
  let currentKey = '';
  let sentHistoryKey: string | null = null;
  let ctx: RingContext | null = null;
  let history: RingHistory | null = null;
  let progress: LoreProgressRecord = {
    version: 1,
    ringKey: '',
    sightings: {},
    decoded: [],
    studiedSites: [],
  };
  let decodedSet = new Set<LoreConceptId>();
  let localInscriptions: SiteInscription[] = [];
  let localRenderItems: LoreInscriptionRenderItem[] = [];
  let localHeroLandmarks: readonly HeroLandmarkSite[] = [];
  let localEchoStones: CompassEchoStoneTarget[] = [];
  let localExperienceSites: CompassExperienceTarget[] = [];
  let lastCompassSig = '';
  let lastCompassDetail: CompassTargetDetail = { bearingDeg: null };
  let hasLastScan = false;
  let lastScanPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let bootOriginPos: RingPos | null = null;
  let hasMovedSinceBoot = false;
  let scanGen = 0;
  let lastPayload: ScriptDecoderPanelDetail | null = null;
  const modelSiteTileCache = new Map<string, readonly ModelSite[]>();
  let lastWhisperAtMs = Number.NEGATIVE_INFINITY;
  let whisperHintShown = false;
  const whisperPill = createLoreWhisperPill(doc, LORE_WHISPER_FADE_MS);

  const getCtx =
    typeof safeOpts.getRingContext === 'function'
      ? safeOpts.getRingContext
      : (spec: RingSpec): RingContext | null => {
          try {
            return sharedMainRingContext(spec);
          } catch {
            return null;
          }
        };

  const journeyBridge = createLoreJourneyBridge({
    app,
    doc,
    win,
    getSpec: () => currentSpec,
    getCtx: () => ctx,
    getHistory: () => history,
    getCurrentKey: () => currentKey,
    getCurrentLabel: () => currentLabel,
    getDecodedSet: () => decodedSet,
    getProgress: () => progress,
    setProgress: (next) => {
      progress = next;
    },
    persistProgress: () => persistProgress(),
    getLocalInscriptions: () => localInscriptions,
    currentViewPos: () => currentViewPos(),
    sanitizePos: (pos) => sanitizeRingPos(pos),
    isCleanView: () => isCleanViewActive(doc),
    hideWhisperPill: () => whisperPill.hide(),
    openDecoderDialog: () => setDialogOpen(true),
    dispatchDocEvent: (type, detail) => {
      if (doc) emitEvent(doc, type, detail);
    },
    learnConcepts: (concepts) => {
      for (const c of concepts) decodedSet.add(c);
    },
    showWhisper: (text) => whisperPill.show(text),
    onCompassClueRegistered: (clue) => {
      syncCompassTarget(false);
      if (!stopped && !isCleanViewActive(doc)) {
        whisperPill.show(`Compass: ${clue.targetLabel} (${clue.bearing}) · Shift+L`);
      }
    },
    onCompassStateChange: () => syncCompassTarget(false),
  });

  function hydrateRing(spec: RingSpec | undefined, label: string): void {
    scanGen++;
    const prevKey = currentKey;
    currentSpec = undefined;
    currentLabel = typeof label === 'string' && label.length > 0 ? label : 'ring';
    sentHistoryKey = null;
    localRenderItems = [];
    localHeroLandmarks = [];
    localEchoStones = [];
    localExperienceSites = [];
    modelSiteTileCache.clear();
    lastWhisperAtMs = Number.NEGATIVE_INFINITY;
    journeyBridge.onHydrateBegin();
    whisperPill.hide();
    if (!isValidRingSpec(spec)) {
      currentKey = '';
      ctx = null;
      history = null;
      localInscriptions = [];
      hasLastScan = false;
      selectedConcept = null;
      safeCall(() => sender?.clear(prevKey || undefined));
      journeyBridge.onHydrateReady(null);
      syncCompassTarget(false);
      return;
    }
    try {
      const nextKey = ringKey(spec);
      const nextCtx = getCtx(spec);
      const nextHistory = generateRingHistory(spec);
      let loaded: LoreProgressRecord;
      try {
        loaded = sanitizeLoreProgress(store.load(nextKey), nextKey);
      } catch {
        loaded = emptyLoreProgress(nextKey);
      }
      currentSpec = spec;
      currentKey = nextKey;
      ctx = nextCtx;
      history = nextHistory;
      progress = loaded;
      decodedSet = new Set<LoreConceptId>(progress.decoded);
      hasLastScan = false;
      bootOriginPos = currentViewPos();
      hasMovedSinceBoot = false;
      selectedConcept = null;
      journeyBridge.onHydrateReady(progress.journeyClue ?? null);
      syncCompassTarget(false);
    } catch {
      currentSpec = undefined;
      currentKey = '';
      ctx = null;
      history = null;
      localInscriptions = [];
      hasLastScan = false;
      selectedConcept = null;
      safeCall(() => sender?.clear(prevKey || undefined));
      journeyBridge.onHydrateReady(null);
      syncCompassTarget(false);
    }
  }

  function makeScanInput(rawPos: RingPos) {
    if (!ctx || !history || !isValidRingSpec(currentSpec)) return null;
    return {
      ctx,
      history,
      spec: currentSpec,
      rawPos,
      modelSiteTileCache,
      echoStones: localEchoStones,
      sanitizePos: sanitizeRingPos,
      safeDeltaS: safeLoreDeltaS,
      absSFromPos,
      isInOptionBWindow: isLorePosInOptionBWindow,
    };
  }

  function syncCompassTarget(force = false): void {
    if (stopped || !doc) return;
    let nextDetail: CompassTargetDetail = { bearingDeg: null };
    if (isValidRingSpec(currentSpec)) {
      const target = resolveCompassPipTarget({
        spec: currentSpec,
        viewerPos: currentViewPos(),
        journeyClue: journeyBridge.getJourneyClue(),
        heroLandmarks: localHeroLandmarks,
        echoStones: localEchoStones,
        experienceSites: localExperienceSites,
        studiedSiteIds: new Set(progress.studiedSites),
        sanitizePos: sanitizeRingPos,
        safeDeltaS: safeLoreDeltaS,
      });
      if (target) {
        nextDetail = { bearingDeg: target.bearingDeg, label: target.label };
      }
    }
    const sig = `${nextDetail.bearingDeg ?? 'none'}|${nextDetail.label ?? ''}|${currentKey}`;
    if (!force && sig === lastCompassSig) return;
    lastCompassSig = sig;
    lastCompassDetail = nextDetail;
    emitEvent(doc, COMPASS_TARGET_EVENT, nextDetail);
  }

  function applyScanResult(res: ScanSiteInscriptionsResult): void {
    localInscriptions = res.inscriptions;
    localRenderItems = res.renderItems;
    localHeroLandmarks = res.heroLandmarks;
    lastScanPos = res.scanPos;
    hasLastScan = true;
  }

  function scanSiteInscriptions(rawPos: RingPos): void {
    scanGen++;
    const input = makeScanInput(rawPos);
    if (!input) {
      localInscriptions = [];
      localRenderItems = [];
      localHeroLandmarks = [];
      return;
    }
    applyScanResult(scanSiteInscriptionsSync(input));
  }

  function scheduleInitialScan(): void {
    if (stopped || !currentSpec || !history) return;
    const myGen = ++scanGen;
    const rawPos = currentViewPos();
    const input = makeScanInput(rawPos);
    if (!input) return;
    lastPayload = buildPanelDetail();
    const yieldFn = typeof safeOpts.yieldFn === 'function' ? safeOpts.yieldFn : yieldToMain;
    void scanSiteInscriptionsSliced(input, {
      isCanceled: () => stopped || myGen !== scanGen || !currentSpec || !history,
      yieldFn,
    })
      .then((res) => {
        if (!res || stopped || myGen !== scanGen) return;
        applyScanResult(res);
        pushRenderState();
        publish(true);
        syncCompassTarget(false);
      })
      .catch(() => {
        // Isolate unexpected async scan failures without crashing boot.
      });
  }

  function pushRenderState(): void {
    if (stopped || !sender || !currentSpec || !history || !currentKey) return;
    const includeHistory = sentHistoryKey !== currentKey;
    sender.send(currentKey, {
      ...(includeHistory ? { history: toRenderHistory(history) } : {}),
      items: localRenderItems,
      decodedConcepts: Array.from(decodedSet).sort(),
      reducedMotion,
    });
    sentHistoryKey = currentKey;
  }

  function buildPanelDetail(): ScriptDecoderPanelDetail {
    if (!history || !currentSpec) {
      return { active: false };
    }

    const glyphs: UiBuilderGlyph[] = [];
    const glyphByConcept = new Map<LoreConceptId, UiBuilderGlyph>();
    for (let i = 0; i < LORE_CONCEPT_IDS.length; i++) {
      const cid = LORE_CONCEPT_IDS[i];
      if (!cid) continue;
      const g = history.glyphs[cid];
      if (!g) continue;
      const uiGlyph: UiBuilderGlyph = {
        concept: cid,
        strokes: g.strokes,
        decoded: decodedSet.has(cid),
        sightings: progress.sightings[cid] ?? 0,
        signature: g.signature,
      };
      glyphs.push(uiGlyph);
      glyphByConcept.set(cid, uiGlyph);
    }

    const inscriptions: UiDecodedInscription[] = [];
    for (let i = 0; i < localInscriptions.length; i++) {
      const ins = localInscriptions[i];
      if (!ins) continue;
      const dec = decodeInscription(ins, decodedSet);
      const tokens = dec.tokens.map((tok) => ({
        concept: tok.concept,
        decoded: tok.decoded,
        label: tok.label,
        glyph: glyphByConcept.get(tok.concept),
      }));
      inscriptions.push({
        siteId: ins.siteId,
        bearing: ins.bearing,
        distanceKm: ins.distanceKm,
        targetKind: ins.targetKind,
        tokens,
        text: dec.text,
      });
    }

    const events: UiHistoryEvent[] = history.events.map((ev) => ({
      id: ev.id,
      yearsAgoB: ev.yearsAgoB,
      headline: ev.headline,
      concept: ev.concept,
    }));

    return {
      active: true,
      openDialog: dialogOpen,
      ringLabel: currentLabel,
      styleFamily: history.styleFamily,
      ageBillionsY: history.ageBillionsY,
      glyphs,
      inscriptions,
      events,
    };
  }

  function publish(emitRender = true): ScriptDecoderPanelDetail {
    const detail = buildPanelDetail();
    lastPayload = detail;
    if (doc) {
      emitEvent(doc, SCRIPT_DECODER_EVENT, detail);
      if (emitRender) {
        emitEvent(doc, LORE_INSCRIPTIONS_EVENT, {
          active: true,
          ringKey: currentKey,
          inscriptions: localInscriptions,
        });
      }
    }
    return detail;
  }

  function currentViewPos(): RingPos {
    try {
      const view = app.readCurrentView?.() ?? app.readLiveView?.();
      return sanitizeRingPos(view?.pos);
    } catch {
      return { ts0: 0, s: 0, u: 0, h: 0 };
    }
  }

  function persistProgress(): void {
    progress = {
      version: 1,
      ringKey: currentKey,
      sightings: { ...progress.sightings },
      decoded: Array.from(decodedSet).sort(),
      studiedSites: progress.studiedSites.slice(0, MAX_STUDIED_SITES),
      ...(progress.journeyClue ? { journeyClue: progress.journeyClue } : {}),
      ...(progress.visitedTargetIds?.length
        ? { visitedTargetIds: [...progress.visitedTargetIds] }
        : {}),
      ...(progress.visitedTargets?.length ? { visitedTargets: [...progress.visitedTargets] } : {}),
      ...(progress.expedition ? { expedition: progress.expedition } : {}),
    };
    safeCall(() => store.save(progress));
  }

  function applyStudyInscription(siteId: string): {
    readonly studied: boolean;
    readonly site: SiteInscription | null;
    readonly newlyDecodedCount: number;
  } {
    if (stopped || !currentSpec || !history || typeof siteId !== 'string' || siteId.length === 0) {
      return { studied: false, site: null, newlyDecodedCount: 0 };
    }
    const site = localInscriptions.find((ins) => ins.siteId === siteId);
    if (!site) return { studied: false, site: null, newlyDecodedCount: 0 };

    let newlyDecoded = 0;
    for (let i = 0; i < site.concepts.length; i++) {
      const c = site.concepts[i];
      if (!c) continue;
      progress.sightings[c] = (progress.sightings[c] ?? 0) + 1;
      if (!decodedSet.has(c)) {
        decodedSet.add(c);
        newlyDecoded++;
      }
    }
    if (
      !progress.studiedSites.includes(siteId) &&
      progress.studiedSites.length < MAX_STUDIED_SITES
    ) {
      progress.studiedSites.push(siteId);
    }
    persistProgress();
    safeCall(() =>
      obs.event('lore.inscription.studied', {
        newlyDecoded,
        decodedTotal: decodedSet.size,
      }),
    );
    pushRenderState();
    publish(false);
    syncCompassTarget(false);
    return { studied: true, site, newlyDecodedCount: newlyDecoded };
  }

  function studyInscription(siteId: string): boolean {
    const out = applyStudyInscription(siteId);
    if (out.studied && out.site) {
      journeyBridge.maybeResolveAndOfferClue(out.site.siteId, out.site.pos, false);
    }
    return out.studied;
  }

  function checkProximityWhisper(pos: RingPos): void {
    if (stopped || !currentSpec || !history) return;
    journeyBridge.checkClueArrival(pos);
    if (localInscriptions.length === 0) return;
    if (isCleanViewActive(doc)) {
      whisperPill.hide();
      journeyBridge.hideCard();
    }
    if (!hasMovedSinceBoot && bootOriginPos) {
      const movedS = safeLoreDeltaS(bootOriginPos, pos, currentSpec.circumferenceM);
      const movedU = pos.u - bootOriginPos.u;
      if (
        !Number.isFinite(movedS) ||
        !Number.isFinite(movedU) ||
        Math.hypot(movedS, movedU) < LORE_WHISPER_MIN_DISPLACEMENT_M
      ) {
        return;
      }
      hasMovedSinceBoot = true;
    }
    const now = Date.now();
    if (
      Number.isFinite(lastWhisperAtMs) &&
      now - lastWhisperAtMs >= 0 &&
      now - lastWhisperAtMs < LORE_WHISPER_COOLDOWN_MS
    ) {
      return;
    }

    const C = currentSpec.circumferenceM;
    const rangeSq = LORE_WHISPER_RANGE_M * LORE_WHISPER_RANGE_M;
    let nearest: SiteInscription | null = null;
    let nearestDistSq = Number.POSITIVE_INFINITY;

    for (let i = 0; i < localInscriptions.length; i++) {
      const ins = localInscriptions[i];
      if (!ins || progress.studiedSites.includes(ins.siteId)) continue;
      const ds = safeLoreDeltaS(pos, ins.pos, C);
      const du = ins.pos.u - pos.u;
      const dh = ins.pos.h - pos.h;
      if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) continue;
      const dSq = ds * ds + du * du + dh * dh;
      if (dSq <= rangeSq && dSq < nearestDistSq) {
        nearest = ins;
        nearestDistSq = dSq;
      }
    }
    if (!nearest) return;

    const outcome = applyStudyInscription(nearest.siteId);
    if (!outcome.studied || !outcome.site) return;

    lastWhisperAtMs = now;
    const decodedLine = decodeInscription(outcome.site, decodedSet).text;
    const detail: LoreWhisperDetail = {
      siteId: outcome.site.siteId,
      ringLabel: currentLabel,
      decodedLine,
      newlyDecodedCount: outcome.newlyDecodedCount,
      decodedTotal: decodedSet.size,
      totalConcepts: LORE_CONCEPT_IDS.length,
    };
    if (doc) {
      emitEvent(doc, LORE_WHISPER_EVENT, detail);
    }
    if (!isCleanViewActive(doc)) {
      const text = whisperHintShown ? decodedLine : `${decodedLine} · Shift+L`;
      whisperHintShown = true;
      whisperPill.show(text);
    }
    journeyBridge.maybeResolveAndOfferClue(outcome.site.siteId, outcome.site.pos, true);
  }

  function refreshNowInternal(force = false, allowWhisper = true): ScriptDecoderPanelDetail | null {
    if (stopped || !currentSpec) return null;
    const pos = currentViewPos();
    const movedM = hasLastScan
      ? Math.hypot(
          safeLoreDeltaS(pos, lastScanPos, currentSpec.circumferenceM),
          pos.u - lastScanPos.u,
        )
      : Number.POSITIVE_INFINITY;

    let result: ScriptDecoderPanelDetail | null;
    if (!force && hasLastScan && movedM < LORE_RESCAN_DISTANCE_M) {
      result = lastPayload;
    } else {
      scanSiteInscriptions(pos);
      pushRenderState();
      result = publish(true);
    }

    if (allowWhisper) {
      checkProximityWhisper(pos);
      result = lastPayload ?? result;
    }
    syncCompassTarget(false);
    return result;
  }

  function refreshNow(force = false): ScriptDecoderPanelDetail | null {
    return refreshNowInternal(force, true);
  }

  function setDialogOpen(open: boolean): void {
    if (stopped) return;
    dialogOpen = Boolean(open);
    if (dialogOpen) {
      safeCall(() => obs.event('lore.decoder.opened', { decodedTotal: decodedSet.size }));
      if (!hasLastScan && currentSpec && history) {
        refreshNowInternal(true, false);
        return;
      }
    }
    publish(false);
  }

  const onReady = (): void => {
    if (stopped || !doc) return;
    emitEvent(doc, SCRIPT_DECODER_EVENT, lastPayload ?? buildPanelDetail());
  };

  const onAction = (ev: Event): void => {
    if (stopped || !ev) return;
    const rawDetail = (ev as CustomEvent<ScriptDecoderActionDetail>).detail as unknown;
    if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) return;
    const detail = rawDetail as Record<string, unknown>;
    if (!Object.hasOwn(detail, 'action')) return;
    if (
      detail.action === 'study-inscription' &&
      Object.hasOwn(detail, 'siteId') &&
      typeof detail.siteId === 'string'
    ) {
      studyInscription(detail.siteId);
    } else if (
      detail.action === 'select-concept' &&
      Object.hasOwn(detail, 'concept') &&
      typeof detail.concept === 'string'
    ) {
      selectedConcept = detail.concept as LoreConceptId;
      safeCall(() =>
        obs.event('lore.concept.selected', {
          decoded: selectedConcept !== null && decodedSet.has(selectedConcept),
        }),
      );
    } else if (detail.action === 'close') {
      setDialogOpen(false);
    }
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreLoreHotkey(ev, doc)) return;
    ev.preventDefault();
    setDialogOpen(!dialogOpen);
  };

  const onReducedMotionChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev.matches);
    pushRenderState();
  };

  const onFirstLightNext = (ev: Event): void => journeyBridge.onFirstLightNext(ev);
  const onFirstLightClueSeed = (ev: Event): void => journeyBridge.onFirstLightDismissSeed(ev);
  const onOpenJourneyClue = (): void => journeyBridge.onOpenJourneyClue();
  const onCompassReady = (): void => {
    if (!stopped && doc) emitEvent(doc, COMPASS_TARGET_EVENT, lastCompassDetail);
  };
  const onExperienceTargets = (ev: Event): void => {
    if (stopped || !ev) return;
    localExperienceSites = sanitizeExperienceTargets(
      (ev as CustomEvent<unknown>).detail,
      currentKey,
    );
    syncCompassTarget(false);
  };
  const onEchoStones = (ev: Event): void => {
    if (stopped || !ev) return;
    localEchoStones = sanitizeEchoStoneTargets((ev as CustomEvent<unknown>).detail);
    if (hasLastScan && ctx && history && isValidRingSpec(currentSpec)) {
      const added = mergeAncientEchoStoneInscriptions(
        {
          ctx,
          history,
          spec: currentSpec,
          echoStones: localEchoStones,
          sanitizePos: sanitizeRingPos,
          safeDeltaS: safeLoreDeltaS,
          isInOptionBWindow: isLorePosInOptionBWindow,
          inscriptions: localInscriptions,
          renderItems: localRenderItems,
        },
        currentViewPos(),
      );
      if (added > 0) {
        pushRenderState();
        publish(true);
      }
    }
    syncCompassTarget(false);
  };

  const docPairs: readonly (readonly [string, EventListener])[] = [
    [SCRIPT_DECODER_READY_EVENT, onReady as EventListener],
    [SCRIPT_DECODER_ACTION_EVENT, onAction as EventListener],
    [LORE_OPEN_CLUE_EVENT, onOpenJourneyClue as EventListener],
    [COMPASS_READY_EVENT, onCompassReady as EventListener],
    [ECHO_STONES_EVENT, onEchoStones as EventListener],
    [WORLD_EXPERIENCE_TARGETS_EVENT, onExperienceTargets as EventListener],
  ];
  const winPairs: readonly (readonly [string, EventListener])[] = [
    [LORE_OPEN_CLUE_EVENT, onOpenJourneyClue as EventListener],
    ['first-light:next', onFirstLightNext as EventListener],
    ['first-light:clue-seed', onFirstLightClueSeed as EventListener],
    ['keydown', onKeyDown as EventListener],
  ];
  for (const [t, fn] of docPairs) doc?.addEventListener(t, fn);
  for (const [t, fn] of winPairs) win?.addEventListener(t, fn);
  reducedMql?.addEventListener?.('change', onReducedMotionChange);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next || typeof next !== 'object') return;
    hydrateRing(next.spec, next.address?.ring ?? 'ring');
    refreshNowInternal(true, false);
  });

  const simChannel = app.sim as
    | { on?: (fn: (msg: { type?: string }) => void) => () => void }
    | undefined;
  const offSim = simChannel?.on?.((msg) => {
    if (stopped || !msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    if (!Object.hasOwn(msg, 'type')) return;
    if (msg.type === 'survey' || msg.type === 'discovery') {
      journeyBridge.checkClueArrival(currentViewPos());
      const first = localInscriptions[0];
      if (first) studyInscription(first.siteId);
    }
  });

  const timer = intervalMs > 0 ? setInterval(() => refreshNow(false), intervalMs) : undefined;

  hydrateRing(app.spec, app.address?.ring ?? 'ring');
  if (safeOpts.deferInitialScan) scheduleInitialScan();
  else refreshNowInternal(true, false);
  if (doc) {
    emitEvent(doc, ECHO_STONES_READY_EVENT, undefined);
    emitEvent(doc, WORLD_EXPERIENCE_TARGETS_READY_EVENT, undefined);
  }

  return {
    get dialogOpen() {
      return dialogOpen;
    },
    refreshNow,
    setDialogOpen,
    studyInscription,
    getJourneyClue: () => journeyBridge.getJourneyClue(),
    recordCurrentClue: () => journeyBridge.recordCurrentClue(),
    stop() {
      if (stopped) return;
      stopped = true;
      scanGen++;
      whisperPill.remove();
      modelSiteTileCache.clear();
      if (timer !== undefined) safeCall(() => clearInterval(timer));
      safeCall(offRing);
      safeCall(offSim);
      for (const [t, fn] of docPairs) safeCall(() => doc?.removeEventListener(t, fn));
      for (const [t, fn] of winPairs) safeCall(() => win?.removeEventListener(t, fn));
      safeCall(() => reducedMql?.removeEventListener?.('change', onReducedMotionChange));
      if (sender) {
        safeCall(() => sender.clear(currentKey || undefined));
        if (ownsSender) safeCall(() => sender.close());
      }
      localInscriptions = [];
      localRenderItems = [];
      localHeroLandmarks = [];
      localEchoStones = [];
      localExperienceSites = [];
      lastCompassSig = '';
      lastCompassDetail = { bearingDeg: null };
      lastPayload = null;
      ctx = null;
      history = null;
      journeyBridge.stop(currentKey);
      if (doc) {
        emitEvent(doc, COMPASS_TARGET_EVENT, { bearingDeg: null });
        emitEvent(doc, SCRIPT_DECODER_EVENT, { active: false });
        emitEvent(doc, LORE_INSCRIPTIONS_EVENT, {
          active: false,
          ringKey: currentKey,
          inscriptions: [],
        });
      }
    },
  };
}
