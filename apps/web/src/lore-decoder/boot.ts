// Lazy-loaded `?flags=lore-decoder` ring lore, inscription scanner & Script Decoder bridge
// (docs/tasks/web-lore-decoder-flag.md, Wave M4-D, #1353).
import { deltaPosS, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  decodeInscription,
  featuresNear,
  generateRingHistory,
  generateSiteInscription,
  LORE_CONCEPT_IDS,
  type LoreConceptId,
  type RingContext,
  type RingHistory,
  type SiteInscription,
} from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { createBrowserLoreStore, type LoreDecoderStore, type LoreProgressRecord } from './store.ts';
import {
  LORE_INSCRIPTIONS_EVENT,
  SCRIPT_DECODER_ACTION_EVENT,
  SCRIPT_DECODER_EVENT,
  SCRIPT_DECODER_READY_EVENT,
  type ScriptDecoderActionDetail,
  type ScriptDecoderPanelDetail,
  type UiBuilderGlyph,
  type UiDecodedInscription,
  type UiHistoryEvent,
} from './types.ts';

/** Poll interval checking player displacement for nearby builder inscriptions, ms. */
export const LORE_SCAN_INTERVAL_MS = 1000;

/** Minimum movement before refreshing local site inscriptions, metres. */
export const LORE_RESCAN_DISTANCE_M = 256;

const FEATURE_QUERY_RADIUS_M = 2000;
const ANCHOR_OFFSETS_M: readonly (readonly [number, number])[] = [
  [0, 0],
  [320, 120],
  [-320, -120],
  [0, -320],
];

export interface LoreDecoderController {
  readonly dialogOpen: boolean;
  refreshNow(force?: boolean): ScriptDecoderPanelDetail | null;
  setDialogOpen(open: boolean): void;
  studyInscription(siteId: string): boolean;
  stop(): void;
}

export interface AttachLoreDecoderOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly store?: LoreDecoderStore;
  readonly intervalMs?: number;
}

/**
 * Guards `Shift+L` hotkey against unshifted `KeyL` (thermals HUD), conflicting modifiers,
 * key repeats, editable controls, open modal dialogs, and `.aw-clean` Clean View.
 */
export function shouldIgnoreLoreHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyL') return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    doc.querySelector?.('.aw-ui.aw-clean') !== null
  ) {
    return true;
  }
  return false;
}

function emitEvent(doc: Pick<Document, 'dispatchEvent'>, type: string, detail: unknown): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  } else {
    doc.dispatchEvent({ type, detail } as unknown as Event);
  }
}

function absSFromPos(pos: RingPos, circumferenceM: number): number {
  const raw = pos.ts0 * TILE_BASE_M + pos.s;
  const mod = ((raw % circumferenceM) + circumferenceM) % circumferenceM;
  return Number.isFinite(mod) ? mod : 0;
}

/**
 * Attaches the `?flags=lore-decoder` controller synchronizing `@arcward/worldgen` lore &
 * nearby site inscriptions with `@arcward/ui` `script-decoder` and persistent progress.
 */
export function attachLoreDecoder(
  app: App,
  opts: AttachLoreDecoderOptions = {},
): LoreDecoderController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const store = opts.store ?? createBrowserLoreStore();
  const intervalMs = opts.intervalMs ?? LORE_SCAN_INTERVAL_MS;

  let stopped = false;
  let dialogOpen = false;
  let selectedConcept: LoreConceptId | null = null;
  let currentSpec: RingSpec | undefined = app.spec;
  let currentLabel = app.address?.ring ?? 'ring';
  let currentKey = '';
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
  let hasLastScan = false;
  let lastScanPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let lastPayload: ScriptDecoderPanelDetail | null = null;

  function hydrateRing(spec: RingSpec | undefined, label: string): void {
    currentSpec = spec;
    currentLabel = label;
    if (!spec) {
      currentKey = '';
      ctx = null;
      history = null;
      localInscriptions = [];
      hasLastScan = false;
      return;
    }
    currentKey = ringKey(spec);
    ctx = sharedMainRingContext(spec);
    history = generateRingHistory(spec);
    progress = store.load(currentKey);
    decodedSet = new Set<LoreConceptId>(progress.decoded);
    hasLastScan = false;
    selectedConcept = null;
  }

  function scanSiteInscriptions(pos: RingPos): void {
    if (!ctx || !history || !currentSpec) {
      localInscriptions = [];
      return;
    }
    const C = currentSpec.circumferenceM;
    const baseAbsS = absSFromPos(pos, C);
    const landmarks = featuresNear(ctx, pos, FEATURE_QUERY_RADIUS_M);
    const sectorScale = Math.max(1024, Math.min(4096, Math.round(C / 1000) || 1024));
    const cellS = Math.floor(baseAbsS / 512);
    const cellU = Math.floor(pos.u / 512);

    const next: SiteInscription[] = [];
    for (let i = 0; i < ANCHOR_OFFSETS_M.length; i++) {
      const off = ANCHOR_OFFSETS_M[i];
      if (!off) continue;
      const sampleAbsS = baseAbsS + off[0];
      const halfW = currentSpec.widthM * 0.5;
      const sampleU = Math.max(-halfW, Math.min(halfW, pos.u + off[1]));
      const wrapped = fromAbsS(sampleAbsS, C);
      const sitePos: RingPos = { ts0: wrapped.ts0, s: wrapped.s, u: sampleU, h: pos.h };
      const siteId = `site:${(cellS + i) % sectorScale}:${cellU}:${i}`;
      next.push(
        generateSiteInscription(ctx, history, siteId, sitePos, {
          landmarks,
        }),
      );
    }
    localInscriptions = next;
    lastScanPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
    hasLastScan = true;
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
    const view = app.readCurrentView?.() ?? app.readLiveView?.();
    return view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
  }

  function persistProgress(): void {
    progress = {
      version: 1,
      ringKey: currentKey,
      sightings: { ...progress.sightings },
      decoded: Array.from(decodedSet).sort(),
      studiedSites: [...progress.studiedSites],
    };
    store.save(progress);
  }

  function studyInscription(siteId: string): boolean {
    if (stopped || !currentSpec || !history) return false;
    const site = localInscriptions.find((ins) => ins.siteId === siteId);
    if (!site) return false;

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
    if (!progress.studiedSites.includes(siteId)) {
      progress.studiedSites.push(siteId);
    }
    persistProgress();
    obs.event('lore.inscription.studied', {
      newlyDecoded,
      decodedTotal: decodedSet.size,
    });
    publish(false);
    return true;
  }

  function refreshNow(force = false): ScriptDecoderPanelDetail | null {
    if (stopped || !currentSpec) return null;
    const pos = currentViewPos();
    const movedM = hasLastScan
      ? Math.hypot(deltaPosS(pos, lastScanPos, currentSpec.circumferenceM), pos.u - lastScanPos.u)
      : Number.POSITIVE_INFINITY;

    if (!force && hasLastScan && movedM < LORE_RESCAN_DISTANCE_M) {
      return lastPayload;
    }

    scanSiteInscriptions(pos);
    return publish(true);
  }

  function setDialogOpen(open: boolean): void {
    if (stopped) return;
    dialogOpen = open;
    if (open) {
      obs.event('lore.decoder.opened', { decodedTotal: decodedSet.size });
    }
    publish(false);
  }

  const onReady = (): void => {
    if (stopped || !doc) return;
    emitEvent(doc, SCRIPT_DECODER_EVENT, lastPayload ?? buildPanelDetail());
  };

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<ScriptDecoderActionDetail>).detail;
    if (!detail || typeof detail !== 'object') return;
    if (detail.action === 'study-inscription') {
      studyInscription(detail.siteId);
    } else if (detail.action === 'select-concept') {
      selectedConcept = detail.concept;
      obs.event('lore.concept.selected', {
        decoded: decodedSet.has(selectedConcept),
      });
    } else if (detail.action === 'close') {
      setDialogOpen(false);
    }
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreLoreHotkey(ev, doc)) return;
    ev.preventDefault();
    setDialogOpen(!dialogOpen);
  };

  doc?.addEventListener(SCRIPT_DECODER_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(SCRIPT_DECODER_ACTION_EVENT, onAction as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener);

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    hydrateRing(next.spec, next.address?.ring ?? 'ring');
    refreshNow(true);
  });

  const simChannel = app.sim as
    | { on?: (fn: (msg: { type?: string }) => void) => () => void }
    | undefined;
  const offSim = simChannel?.on?.((msg) => {
    if (stopped || !msg || typeof msg !== 'object') return;
    if (msg.type === 'survey' || msg.type === 'discovery') {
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
  refreshNow(true);

  return {
    get dialogOpen() {
      return dialogOpen;
    },
    refreshNow,
    setDialogOpen,
    studyInscription,
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== undefined) clearInterval(timer);
      offRing?.();
      offSim?.();
      doc?.removeEventListener(SCRIPT_DECODER_READY_EVENT, onReady as EventListener);
      doc?.removeEventListener(SCRIPT_DECODER_ACTION_EVENT, onAction as EventListener);
      win?.removeEventListener('keydown', onKeyDown as EventListener);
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
