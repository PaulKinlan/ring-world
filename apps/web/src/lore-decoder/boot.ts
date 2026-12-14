// Lazy-loaded `?flags=lore-decoder` ring lore, inscription scanner & Script Decoder bridge
// (docs/tasks/web-lore-decoder-flag.md, Wave M4-D, #1353, #1801).
import {
  deltaPosS,
  floorMod,
  fromAbsS,
  type ModelSite,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  decodeInscription,
  featuresNear,
  generateRingHistory,
  generateSiteInscription,
  heightAt,
  LORE_CONCEPT_IDS,
  type LoreConceptId,
  MODEL_SITE_TILE_LEVEL,
  modelSitesFor,
  type RingContext,
  type RingHistory,
  type SiteInscription,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { createLoreWhisperPill } from './clue-ui.ts';
import { createLoreJourneyBridge } from './journey-bridge.ts';
import {
  createLoreInscriptionsSender,
  type LoreInscriptionRenderItem,
  type LoreInscriptionsSender,
  type LoreRingHistoryRenderSpec,
} from './render-bridge.ts';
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

/** Minimum cooldown (ms) between consecutive approach whispers. */
export const LORE_WHISPER_COOLDOWN_MS = 8_000;

/** Auto-fade duration (ms) for the calm 1-line whisper status pill. */
export const LORE_WHISPER_FADE_MS = 6_000;

const FEATURE_QUERY_RADIUS_M = 2000;
const LANDMARK_INSCRIPTION_RANGE_M = 175;
const MAX_RENDER_INSCRIPTIONS = 64;
const MAX_MODEL_SITE_TILE_CACHE = 24;
const MIN_SCAN_INTERVAL_MS = 16;
const MAX_SCAN_INTERVAL_MS = 60_000;
const MAX_STUDIED_SITES = 256;
const ANCHOR_OFFSETS_M: readonly (readonly [number, number])[] = [
  [12, 0],
  [48, 22],
  [-42, -18],
  [8, -64],
];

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
}

function toRenderHistory(history: RingHistory): LoreRingHistoryRenderSpec {
  return {
    styleFamily: history.styleFamily,
    glyphs: history.glyphs,
  };
}

function toRenderItem(ins: SiteInscription, glyphSizeM: number): LoreInscriptionRenderItem {
  return {
    siteId: ins.siteId,
    pos: ins.pos,
    concepts: ins.concepts,
    normal: [0, 0, 1],
    glyphSizeM,
    depthHalfM: 1.5,
    weathering: 0.22,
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
  let hasLastScan = false;
  let lastScanPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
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
  });

  function hydrateRing(spec: RingSpec | undefined, label: string): void {
    const prevKey = currentKey;
    currentSpec = undefined;
    currentLabel = typeof label === 'string' && label.length > 0 ? label : 'ring';
    sentHistoryKey = null;
    localRenderItems = [];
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
      selectedConcept = null;
      journeyBridge.onHydrateReady(progress.journeyClue ?? null);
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
    }
  }

  function scanSiteInscriptions(rawPos: RingPos): void {
    if (!ctx || !history || !isValidRingSpec(currentSpec)) {
      localInscriptions = [];
      localRenderItems = [];
      return;
    }
    const pos = sanitizeRingPos(rawPos);
    const C = currentSpec.circumferenceM;
    const baseAbsS = absSFromPos(pos, C);
    let landmarks: ReturnType<typeof featuresNear> = [];
    try {
      const queried = featuresNear(ctx, pos, FEATURE_QUERY_RADIUS_M);
      if (Array.isArray(queried)) landmarks = queried;
    } catch {
      landmarks = [];
    }
    const sectorScale = Math.max(1024, Math.min(4096, Math.round(C / 1000) || 1024));
    const cellS = Math.floor(baseAbsS / 512);
    const cellU = Math.floor(pos.u / 512);
    const halfW = currentSpec.widthM * 0.5;

    const next: SiteInscription[] = [];
    const renderNext: LoreInscriptionRenderItem[] = [];
    const seenSiteIds = new Set<string>();

    // Anchor inscriptions directly onto nearby `modelSitesFor` ruins & stations so carved Builder
    // script stands beside visible world structures across the ring.
    try {
      const tileEdge = tileEdgeM(MODEL_SITE_TILE_LEVEL);
      const nAround = tilesAround(MODEL_SITE_TILE_LEVEL, C);
      if (Number.isFinite(tileEdge) && tileEdge > 0 && Number.isFinite(nAround) && nAround > 0) {
        const baseTs = Math.floor(baseAbsS / tileEdge);
        const baseTu = Math.floor(pos.u / tileEdge);
        const seenTiles = new Set<string>();
        const modelCandidates: Array<{ site: ModelSite; distSq: number }> = [];
        for (let dts = -1; dts <= 1; dts++) {
          const ts = floorMod(baseTs + dts, nAround);
          for (let dtu = -1; dtu <= 1; dtu++) {
            const tu = baseTu + dtu;
            const tileKeyStr = `${ts}:${tu}`;
            if (seenTiles.has(tileKeyStr)) continue;
            seenTiles.add(tileKeyStr);
            let sites = modelSiteTileCache.get(tileKeyStr);
            if (!sites) {
              try {
                const res = modelSitesFor(ctx, { level: MODEL_SITE_TILE_LEVEL, ts, tu });
                sites = Array.isArray(res?.sites) ? res.sites : [];
              } catch {
                sites = [];
              }
              if (modelSiteTileCache.size >= MAX_MODEL_SITE_TILE_CACHE) {
                const oldest = modelSiteTileCache.keys().next().value;
                if (oldest !== undefined) modelSiteTileCache.delete(oldest);
              }
              modelSiteTileCache.set(tileKeyStr, sites);
            }
            for (let si = 0; si < sites.length; si++) {
              const site = sites[si];
              if (!site?.pos || (site.modelKind !== 'ruin' && site.modelKind !== 'station')) {
                continue;
              }
              const sPos = sanitizeRingPos(site.pos);
              const ds = safeLoreDeltaS(pos, sPos, C);
              const du = sPos.u - pos.u;
              if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
              modelCandidates.push({ site, distSq: ds * ds + du * du });
            }
          }
        }
        modelCandidates.sort((a, b) => a.distSq - b.distSq);
        for (
          let mi = 0;
          mi < modelCandidates.length && next.length < MAX_RENDER_INSCRIPTIONS;
          mi++
        ) {
          const entry = modelCandidates[mi];
          if (!entry) continue;
          try {
            const { site } = entry;
            const sPos = sanitizeRingPos(site.pos);
            const yaw = Number.isFinite(site.yawRad) ? site.yawRad : 0;
            const scale = Number.isFinite(site.scale) ? Math.max(0.5, Math.min(4, site.scale)) : 1;
            const offDist = 3 + scale;
            const sampleAbsS = absSFromPos(sPos, C) + Math.cos(yaw) * offDist;
            const sampleU = Math.max(-halfW, Math.min(halfW, sPos.u + Math.sin(yaw) * offDist));
            const wrapped = fromAbsS(sampleAbsS, C);
            if (isLorePosInOptionBWindow(currentSpec, wrapped)) continue;
            const rawGroundH = heightAt(ctx, wrapped.ts0, wrapped.s, sampleU);
            const siteH = Number.isFinite(rawGroundH) ? rawGroundH : sPos.h;
            const msPos: RingPos = { ts0: wrapped.ts0, s: wrapped.s, u: sampleU, h: siteH };
            const siteId = `model:${site.modelKind}:${site.seed}:${Math.floor(absSFromPos(sPos, C))}`;
            if (seenSiteIds.has(siteId)) continue;
            seenSiteIds.add(siteId);
            const ins = generateSiteInscription(ctx, history, siteId, msPos, { landmarks });
            next.push(ins);
            if (renderNext.length < MAX_RENDER_INSCRIPTIONS) {
              renderNext.push(toRenderItem(ins, site.modelKind === 'station' ? 1.4 : 1.25));
            }
          } catch {
            // Skip malformed model site sample cleanly.
          }
        }
      }
    } catch {
      // Isolate worldgen model-site queries from fallback anchors.
    }

    for (let i = 0; i < ANCHOR_OFFSETS_M.length && next.length < MAX_RENDER_INSCRIPTIONS; i++) {
      const off = ANCHOR_OFFSETS_M[i];
      if (!off) continue;
      try {
        const sampleAbsS = baseAbsS + off[0];
        const sampleU = Math.max(-halfW, Math.min(halfW, pos.u + off[1]));
        const wrapped = fromAbsS(sampleAbsS, C);
        // Never anchor builder stone inscriptions over an O'Neill Option B glass skylight bay.
        if (isLorePosInOptionBWindow(currentSpec, wrapped)) continue;
        const rawGroundH = heightAt(ctx, wrapped.ts0, wrapped.s, sampleU);
        const siteH = Number.isFinite(rawGroundH) ? rawGroundH : pos.h;
        const sitePos: RingPos = { ts0: wrapped.ts0, s: wrapped.s, u: sampleU, h: siteH };
        const sectorIdx = (((cellS + i) % sectorScale) + sectorScale) % sectorScale;
        const siteId = `site:${sectorIdx}:${cellU}:${i}`;
        if (seenSiteIds.has(siteId)) continue;
        seenSiteIds.add(siteId);
        const ins = generateSiteInscription(ctx, history, siteId, sitePos, {
          landmarks,
        });
        next.push(ins);
        if (renderNext.length < MAX_RENDER_INSCRIPTIONS) {
          renderNext.push(toRenderItem(ins, i === 0 ? 1.2 : 1.05));
        }
      } catch {
        // Skip malformed anchor sample without dropping remaining local sites.
      }
    }

    const rangeSq = LANDMARK_INSCRIPTION_RANGE_M * LANDMARK_INSCRIPTION_RANGE_M;
    for (let i = 0; i < landmarks.length && renderNext.length < MAX_RENDER_INSCRIPTIONS; i++) {
      const lm = landmarks[i];
      if (!lm?.pos) continue;
      try {
        const lmRawPos = sanitizeRingPos(lm.pos);
        if (isLorePosInOptionBWindow(currentSpec, lmRawPos)) continue;
        const ds = safeLoreDeltaS(pos, lmRawPos, C);
        const du = lmRawPos.u - pos.u;
        if (!Number.isFinite(ds) || !Number.isFinite(du) || ds * ds + du * du > rangeSq) continue;
        const lmGroundH = heightAt(ctx, lmRawPos.ts0, lmRawPos.s, lmRawPos.u);
        const lmPos: RingPos = {
          ts0: lmRawPos.ts0,
          s: lmRawPos.s,
          u: lmRawPos.u,
          h: Number.isFinite(lmGroundH) ? lmGroundH : lmRawPos.h,
        };
        const lmIns = generateSiteInscription(ctx, history, `landmark:${lm.id}`, lmPos, {
          landmarks,
        });
        renderNext.push(toRenderItem(lmIns, 1.35));
      } catch {
        // Skip malformed landmark without aborting scan.
      }
    }

    localInscriptions = next;
    localRenderItems = renderNext;
    lastScanPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
    hasLastScan = true;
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
  const onOpenJourneyClue = (): void => journeyBridge.onOpenJourneyClue();

  doc?.addEventListener(SCRIPT_DECODER_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(SCRIPT_DECODER_ACTION_EVENT, onAction as EventListener);
  doc?.addEventListener(LORE_OPEN_CLUE_EVENT, onOpenJourneyClue as EventListener);
  win?.addEventListener(LORE_OPEN_CLUE_EVENT, onOpenJourneyClue as EventListener);
  win?.addEventListener('first-light:next', onFirstLightNext as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener);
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

  const timer =
    intervalMs > 0
      ? setInterval(() => {
          refreshNow(false);
        }, intervalMs)
      : undefined;

  hydrateRing(app.spec, app.address?.ring ?? 'ring');
  refreshNowInternal(true, false);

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
      whisperPill.remove();
      modelSiteTileCache.clear();
      if (timer !== undefined) safeCall(() => clearInterval(timer));
      safeCall(offRing);
      safeCall(offSim);
      safeCall(() =>
        doc?.removeEventListener(SCRIPT_DECODER_READY_EVENT, onReady as EventListener),
      );
      safeCall(() =>
        doc?.removeEventListener(SCRIPT_DECODER_ACTION_EVENT, onAction as EventListener),
      );
      safeCall(() =>
        doc?.removeEventListener(LORE_OPEN_CLUE_EVENT, onOpenJourneyClue as EventListener),
      );
      safeCall(() =>
        win?.removeEventListener(LORE_OPEN_CLUE_EVENT, onOpenJourneyClue as EventListener),
      );
      safeCall(() =>
        win?.removeEventListener('first-light:next', onFirstLightNext as EventListener),
      );
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener));
      safeCall(() => reducedMql?.removeEventListener?.('change', onReducedMotionChange));
      if (sender) {
        safeCall(() => sender.clear(currentKey || undefined));
        if (ownsSender) safeCall(() => sender.close());
      }
      localInscriptions = [];
      localRenderItems = [];
      lastPayload = null;
      ctx = null;
      history = null;
      journeyBridge.stop(currentKey);
      if (doc) {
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
