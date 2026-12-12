// Live Creature Field Guide / Bestiary HUD bridge for `?flags=fauna` (#1828, paired with
// `ui-fauna-guide` #1636, `worldgen-fauna`, and `sim-fauna`).
// Zero per-tick heap allocations on steady state when herd counts, discoveries, and scatters
// have not changed; strictly lazy-loaded behind `?flags=fauna` with `0` overhead on bare `/`.
import { featureName } from '@arcward/address';
import { deltaPosS, type RingKey, type RingPos, type RingSpec } from '@arcward/core';
import { FAUNA_BEHAVIOR_ID, FAUNA_MAX_ACTIVE_HERDS, type FaunaStateSnapshot } from '@arcward/sim';
import {
  FAUNA_GUIDE_ACTION_EVENT,
  FAUNA_GUIDE_EVENT,
  FAUNA_GUIDE_READY_EVENT,
  type FaunaGuideActionDetail,
  type FaunaGuideBehavior,
  type FaunaGuideDetail,
  type FaunaGuideDiet,
  type FaunaGuideSpeciesEntry,
} from '@arcward/ui';
import {
  type EcologicalRole,
  type FaunaBodyPlan,
  type FaunaCatalog,
  type FaunaSpecies,
  generateTreeOfLife,
} from '@arcward/worldgen';
import type { App } from '../app.ts';
import { isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  FAUNA_GUIDE_HYGIENE_CSS,
  type FaunaHabitatContext,
  isFaunaCleanViewActive,
  NO_ACTIVE_DOC,
  resolveFaunaBiomeFlavor,
  resolveFaunaHabitatContext,
  shouldCloseFaunaGuideOnEscape,
} from './habitat-flavor.ts';

/** Shift+K toggles the Creature Field Guide dialog without colliding with game controls. */
export const FAUNA_GUIDE_TOGGLE_KEY = 'KeyK';

/** Default visual discovery radius (metres) for recording ring-local creature sightings. */
export const FAUNA_DISCOVER_RADIUS_M = 200;

/** Storage key persisting discovered species indices isolated per `ringKey`. */
export const FAUNA_SIGHTINGS_STORAGE_KEY = 'arcward.fauna.sightings.v1';

const MAX_PERSISTED_RINGS = 32;

const BEHAVIOR_BY_CODE: readonly FaunaGuideBehavior[] = (() => {
  const table: FaunaGuideBehavior[] = new Array(9).fill('roam');
  for (const [name, code] of Object.entries(FAUNA_BEHAVIOR_ID)) {
    table[code] = name as FaunaGuideBehavior;
  }
  return table;
})();

const tmpCreaturePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

interface CachedSpeciesMeta {
  readonly id: number;
  readonly name: string;
  readonly lineageLabel: string;
  readonly bodyPlan: FaunaBodyPlan;
  readonly diet: FaunaGuideDiet;
  readonly activityCycle: FaunaSpecies['activityCycle'];
  readonly cruiseSpeedMps: number;
  readonly habitatHint: string;
}

export interface FaunaGuideStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface FaunaGuideBridgeOptions {
  readonly win?: Window;
  readonly doc?: Document;
  readonly storage?: FaunaGuideStorageLike | null;
  readonly discoverRadiusM?: number;
  readonly showTrigger?: boolean;
  readonly getSpec: () => RingSpec | undefined;
  readonly getPos: () => RingPos | null;
  readonly getState: () => FaunaStateSnapshot | null;
  readonly onQuietObserveChanged?: (enabled: boolean) => void;
}

export interface FaunaGuideBridge {
  readonly openDialog: boolean;
  readonly quietObserve: boolean;
  sync(forceEmit?: boolean): void;
  setOpenDialog(open: boolean): void;
  setExternalStatus(message: string): void;
  setSeasonalContext(label: string | null): void;
  getHabitatContext(): FaunaHabitatContext;
  resetForRing(): void;
  getDiscoveredIds(rk: RingKey): readonly number[];
  stop(): void;
}

/**
 * Guards `Shift+K` against editable inputs, Clean View (`.aw-clean`), wrong modifiers,
 * key repeats, and unrelated modal `<dialog open>` dialogs (while allowing `Shift+K` to close
 * the Field Guide's own `dialog.aw-fguide-dialog[open]`).
 */
export function shouldIgnoreFaunaGuideHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== FAUNA_GUIDE_TOGGLE_KEY) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (isFaunaCleanViewActive(doc)) {
    return true;
  }
  if (typeof doc.querySelectorAll === 'function') {
    const openDialogs = doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])');
    for (let i = 0; i < openDialogs.length; i++) {
      const dlg = openDialogs[i] as { classList?: { contains?(c: string): boolean } };
      if (!dlg?.classList?.contains?.('aw-fguide-dialog')) {
        return true;
      }
    }
  } else if (typeof doc.querySelector === 'function') {
    const anyDialog = doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') as {
      classList?: { contains?(c: string): boolean };
    } | null;
    if (anyDialog && !anyDialog.classList?.contains?.('aw-fguide-dialog')) {
      return true;
    }
  }
  return false;
}

const HYGIENE_STYLE_ATTR = 'data-aw-fauna-guide-hygiene';
const hygieneStyleRefs = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

function acquireFaunaHygieneStyle(doc: Document | null | undefined): () => void {
  if (!doc || typeof doc.createElement !== 'function') return () => {};
  const existing = hygieneStyleRefs.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseFaunaHygieneStyle(doc);
  }
  const style = doc.createElement('style');
  style.setAttribute(HYGIENE_STYLE_ATTR, '1');
  style.textContent = FAUNA_GUIDE_HYGIENE_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  hygieneStyleRefs.set(doc, { node: style, refs: 1 });
  return () => releaseFaunaHygieneStyle(doc);
}

function releaseFaunaHygieneStyle(doc: Document): void {
  const rec = hygieneStyleRefs.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    hygieneStyleRefs.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already detached style elements.
    }
  }
}

function mapRoleToDiet(role: EcologicalRole | undefined, plan: FaunaBodyPlan): FaunaGuideDiet {
  switch (role) {
    case 'predator':
      return 'predator';
    case 'scavenger':
      return 'scavenger';
    case 'decomposer':
      return 'decomposer';
    case 'producer':
      return 'autotroph';
    case 'grazer':
    case 'browser':
    case 'pollinator':
    case 'filter-feeder':
      return 'herbivore';
    default:
      if (plan === 'construct') return 'autotroph';
      if (plan === 'burrower') return 'decomposer';
      if (plan === 'glider') return 'omnivore';
      return 'herbivore';
  }
}

function habitatForPlan(plan: FaunaBodyPlan): string {
  switch (plan) {
    case 'shoaler':
      return 'Inland Seas & River Basins';
    case 'glider':
      return 'Arch Thermals & High Canopy';
    case 'burrower':
      return 'Loam Burrows & Root Shelves';
    case 'construct':
      return 'Builder Maintenance Corridors';
    default:
      return 'Open Downs & Floodplains';
  }
}

function sunPhaseFromDotUp(sunDotUp: number): string {
  if (!Number.isFinite(sunDotUp)) return 'Daylight';
  if (sunDotUp >= 0.45) return 'High Daylight';
  if (sunDotUp >= 0.12) return 'Golden Light';
  if (sunDotUp >= -0.1) return 'Twilight';
  return 'Deep Night';
}

function formatCompassDirection(ds: number, du: number): string {
  const parts: string[] = [];
  if (Math.abs(ds) >= 1) parts.push(ds >= 0 ? 'spinward' : 'antispinward');
  if (Math.abs(du) >= 1) parts.push(du >= 0 ? 'rimward' : 'hubward');
  return parts.length > 0 ? parts.join('-') : 'nearby';
}

function loadSightings(
  storage: FaunaGuideStorageLike | null | undefined,
): Map<RingKey, Set<number>> {
  const map = new Map<RingKey, Set<number>>();
  if (!storage) return map;
  try {
    const raw = storage.getItem(FAUNA_SIGHTINGS_STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return map;
    const entries = Object.entries(parsed as Record<string, unknown>);
    const start = Math.max(0, entries.length - MAX_PERSISTED_RINGS);
    for (let i = start; i < entries.length; i++) {
      const [rk, ids] = entries[i] as [string, unknown];
      if (typeof rk !== 'string' || !rk || !Array.isArray(ids)) continue;
      const set = new Set<number>();
      for (const id of ids) {
        if (typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < 4096) {
          set.add(id);
        }
      }
      if (set.size > 0) map.set(rk, set);
    }
  } catch {
    // Corrupted or unavailable storage never blocks `?flags=fauna`.
  }
  return map;
}

function saveSightings(
  storage: FaunaGuideStorageLike | null | undefined,
  map: ReadonlyMap<RingKey, ReadonlySet<number>>,
): void {
  if (!storage) return;
  try {
    const out: Record<string, number[]> = {};
    const keys = Array.from(map.keys());
    const start = Math.max(0, keys.length - MAX_PERSISTED_RINGS);
    for (let i = start; i < keys.length; i++) {
      const rk = keys[i] as RingKey;
      const set = map.get(rk);
      if (!set || set.size === 0) continue;
      out[rk] = Array.from(set).sort((a, b) => a - b);
    }
    storage.setItem(FAUNA_SIGHTINGS_STORAGE_KEY, JSON.stringify(out));
  } catch {
    // Ignore storage quota / private mode errors safely.
  }
}

function buildCatalogMeta(
  spec: RingSpec | undefined,
  catalog: FaunaCatalog,
): readonly CachedSpeciesMeta[] {
  let roleByEcoId: Map<string, EcologicalRole> | null = null;
  if (spec) {
    try {
      const tol = generateTreeOfLife(spec);
      roleByEcoId = new Map<string, EcologicalRole>();
      for (const s of tol.species) {
        roleByEcoId.set(s.id, s.role);
      }
    } catch {
      roleByEcoId = null;
    }
  }

  const biomeFlavor = resolveFaunaBiomeFlavor(spec);
  return catalog.species.map((sp) => {
    const role = sp.ecologySpeciesId ? roleByEcoId?.get(sp.ecologySpeciesId) : undefined;
    let displayName: string;
    try {
      displayName = featureName('fauna', sp.nameSeed >>> 0);
    } catch {
      displayName = `Clade ${sp.id + 1}`;
    }
    return {
      id: sp.id,
      name: displayName,
      lineageLabel: `Lineage ${sp.lineageId + 1} · ${sp.surface}`,
      bodyPlan: sp.bodyPlan,
      diet: mapRoleToDiet(role, sp.bodyPlan),
      activityCycle: sp.activityCycle,
      cruiseSpeedMps: Number.isFinite(sp.cruiseSpeedMps) ? sp.cruiseSpeedMps : 0,
      habitatHint: `${habitatForPlan(sp.bodyPlan)} · ${biomeFlavor.habitatNoun}`,
    };
  });
}

function defaultStorage(win?: Window): FaunaGuideStorageLike | null {
  try {
    const store = win?.localStorage;
    return store && typeof store.getItem === 'function' && typeof store.setItem === 'function'
      ? store
      : null;
  } catch {
    return null;
  }
}

/**
 * Bridges live `@arcward/sim` fauna state & `@arcward/worldgen` catalog metadata onto
 * `@arcward/ui`'s dormant `FAUNA_GUIDE_EVENT` / `FAUNA_GUIDE_ACTION_EVENT` protocol.
 */
export function createFaunaGuideBridge(opts: FaunaGuideBridgeOptions): FaunaGuideBridge {
  const win = opts.win;
  const doc = opts.doc;
  const showTrigger = opts.showTrigger !== false;
  const storage = opts.storage === undefined ? defaultStorage(win) : opts.storage;
  const discoverRadiusM =
    typeof opts.discoverRadiusM === 'number' &&
    Number.isFinite(opts.discoverRadiusM) &&
    opts.discoverRadiusM >= 0
      ? opts.discoverRadiusM
      : FAUNA_DISCOVER_RADIUS_M;

  let stopped = false;
  let ownerDoc: unknown = doc ?? NO_ACTIVE_DOC;
  let releaseHygieneStyle: (() => void) | null = acquireFaunaHygieneStyle(doc);
  let openDialog = false;
  let pendingDialogState: boolean | undefined;
  let quietObserve = false;
  let selectedSpeciesId: number | null = null;
  let statusMessage = '';
  let seasonalContext: string | null = null;

  let cachedCatalog: FaunaCatalog | null = null;
  let cachedMeta: readonly CachedSpeciesMeta[] = [];
  let speciesCreatures = new Uint16Array(0);
  let speciesHerds = new Uint16Array(0);
  let speciesBehavior = new Uint8Array(0);
  let speciesScattered = new Uint8Array(0);
  const seenHerds = new Uint8Array(FAUNA_MAX_ACTIVE_HERDS);

  const sightings = loadSightings(storage);
  let lastEmittedRingKey: RingKey | null = null;
  let lastDiscoveredCount = -1;
  let lastHerdTotal = -1;
  let lastCreatureTotal = -1;
  let lastScatterTotal = -1;
  let lastSunPhase = '';
  let ticksSinceEmit = 0;

  const ensureDiscoveredSet = (rk: RingKey): Set<number> => {
    let set = sightings.get(rk);
    if (!set) {
      if (sightings.size >= MAX_PERSISTED_RINGS) {
        const oldest = sightings.keys().next().value;
        if (oldest !== undefined) sightings.delete(oldest);
      }
      set = new Set<number>();
      sightings.set(rk, set);
    }
    return set;
  };

  const emitDetail = (detail: FaunaGuideDetail): void => {
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(new CustomEvent<FaunaGuideDetail>(FAUNA_GUIDE_EVENT, { detail }));
    } catch {
      // Isolate DOM event listener throws so fauna loop and teardown stay resilient.
    }
  };

  const sync = (forceEmit = false): void => {
    if (stopped) return;
    const state = opts.getState();
    const spec = opts.getSpec();
    if (!state?.catalog) return;

    const catalog = state.catalog;
    if (cachedCatalog !== catalog) {
      cachedCatalog = catalog;
      cachedMeta = buildCatalogMeta(spec, catalog);
      const len = cachedMeta.length;
      if (speciesCreatures.length < len) {
        speciesCreatures = new Uint16Array(len);
        speciesHerds = new Uint16Array(len);
        speciesBehavior = new Uint8Array(len);
        speciesScattered = new Uint8Array(len);
      }
      lastEmittedRingKey = null;
    }

    const len = cachedMeta.length;
    speciesCreatures.fill(0, 0, len);
    speciesHerds.fill(0, 0, len);
    speciesBehavior.fill(FAUNA_BEHAVIOR_ID.roam, 0, len);
    speciesScattered.fill(0, 0, len);
    seenHerds.fill(0);

    const pos = opts.getPos();
    const C = spec?.circumferenceM ?? 0;
    const discovered = ensureDiscoveredSet(state.ringKey);
    let sightingsChanged = false;

    const { creatures, creatureCount } = state;
    const fleeCode = FAUNA_BEHAVIOR_ID.flee;
    for (let i = 0; i < creatureCount; i++) {
      const sid = creatures.speciesId[i] as number;
      if (sid >= len) continue;
      speciesCreatures[sid] = ((speciesCreatures[sid] ?? 0) + 1) & 0xffff;

      const hIdx = creatures.herdIndex[i] as number;
      if (hIdx < FAUNA_MAX_ACTIVE_HERDS && seenHerds[hIdx] === 0) {
        seenHerds[hIdx] = 1;
        speciesHerds[sid] = ((speciesHerds[sid] ?? 0) + 1) & 0xffff;
      }

      const bCode = creatures.behaviorId[i] as number;
      if (bCode === fleeCode) {
        speciesScattered[sid] = 1;
        speciesBehavior[sid] = fleeCode;
      } else if (speciesScattered[sid] === 0) {
        speciesBehavior[sid] = bCode;
      }

      if (pos && Number.isFinite(C) && C > 0 && !discovered.has(sid)) {
        tmpCreaturePos.ts0 = creatures.ts0[i] as number;
        tmpCreaturePos.s = creatures.s[i] as number;
        tmpCreaturePos.u = creatures.u[i] as number;
        const ds = deltaPosS(pos, tmpCreaturePos, C);
        const du = tmpCreaturePos.u - pos.u;
        const dh = (creatures.h[i] as number) - pos.h;
        if (Math.hypot(ds, du, dh) <= discoverRadiusM) {
          discovered.add(sid);
          sightingsChanged = true;
        }
      }
    }

    if (sightingsChanged) {
      saveSightings(storage, sightings);
    }

    const baseSunPhase = sunPhaseFromDotUp(state.sunDotUp);
    const sunPhaseLabel = seasonalContext ? `${baseSunPhase} · ${seasonalContext}` : baseSunPhase;
    const changed =
      forceEmit ||
      sightingsChanged ||
      lastEmittedRingKey !== state.ringKey ||
      lastDiscoveredCount !== discovered.size ||
      lastScatterTotal !== state.scatterCount ||
      lastSunPhase !== sunPhaseLabel ||
      ((lastHerdTotal !== state.activeHerdCount || lastCreatureTotal !== creatureCount) &&
        ticksSinceEmit >= 10);

    if (!changed) {
      ticksSinceEmit++;
      return;
    }

    ticksSinceEmit = 0;
    lastEmittedRingKey = state.ringKey;
    lastDiscoveredCount = discovered.size;
    lastHerdTotal = state.activeHerdCount;
    lastCreatureTotal = creatureCount;
    lastScatterTotal = state.scatterCount;
    lastSunPhase = sunPhaseLabel;

    if (selectedSpeciesId === null || selectedSpeciesId < 0 || selectedSpeciesId >= len) {
      selectedSpeciesId = cachedMeta[0]?.id ?? null;
    }

    const entries: FaunaGuideSpeciesEntry[] = new Array(len);
    for (let i = 0; i < len; i++) {
      const m = cachedMeta[i] as CachedSpeciesMeta;
      const bCode = speciesBehavior[i] ?? 1;
      entries[i] = {
        id: m.id,
        name: m.name,
        lineageLabel: m.lineageLabel,
        bodyPlan: m.bodyPlan,
        diet: m.diet,
        activityCycle: m.activityCycle,
        behavior: BEHAVIOR_BY_CODE[bCode] ?? 'roam',
        herdCount: speciesHerds[i] ?? 0,
        creatureCount: speciesCreatures[i] ?? 0,
        scattered: (speciesScattered[i] ?? 0) === 1,
        discovered: discovered.has(m.id),
        cruiseSpeedMps: m.cruiseSpeedMps,
        habitatHint: m.habitatHint,
      };
    }

    const requestedOpen = pendingDialogState;
    pendingDialogState = undefined;
    emitDetail({
      active: true,
      showTrigger,
      ...(requestedOpen !== undefined ? { openDialog: requestedOpen } : {}),
      ringLabel: spec?.name ?? state.ringKey,
      strangeness: catalog.strangeness,
      activeHerdCount: state.activeHerdCount,
      creatureCount,
      scatterCount: state.scatterCount,
      sunPhaseLabel,
      quietObserve,
      selectedSpeciesId,
      statusMessage,
      species: entries,
    });
  };

  const trackNearestSpecies = (speciesId: number): void => {
    const state = opts.getState();
    const spec = opts.getSpec();
    const pos = opts.getPos();
    if (
      !state?.catalog ||
      !spec ||
      !pos ||
      !Number.isFinite(spec.circumferenceM) ||
      !(spec.circumferenceM > 0)
    ) {
      statusMessage = 'Waiting for active local fauna pose.';
      sync(true);
      return;
    }
    const { creatures, creatureCount } = state;
    let bestDist = Number.POSITIVE_INFINITY;
    let bestDs = 0;
    let bestDu = 0;
    let count = 0;
    for (let i = 0; i < creatureCount; i++) {
      if ((creatures.speciesId[i] as number) !== speciesId) continue;
      count++;
      tmpCreaturePos.ts0 = creatures.ts0[i] as number;
      tmpCreaturePos.s = creatures.s[i] as number;
      tmpCreaturePos.u = creatures.u[i] as number;
      const ds = deltaPosS(pos, tmpCreaturePos, spec.circumferenceM);
      const du = tmpCreaturePos.u - pos.u;
      const dist = Math.hypot(ds, du);
      if (dist < bestDist) {
        bestDist = dist;
        bestDs = ds;
        bestDu = du;
      }
    }
    selectedSpeciesId = speciesId;
    if (count === 0 || !Number.isFinite(bestDist)) {
      statusMessage = 'No active herds of this lineage within 400 m.';
    } else {
      const distM = Math.round(bestDist);
      const dir = formatCompassDirection(bestDs, bestDu);
      statusMessage = `Nearest herd: ${distM} m ${dir} (${count} local individuals).`;
    }
    sync(true);
  };

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<FaunaGuideActionDetail>).detail;
    if (!detail || typeof detail !== 'object') return;
    if (detail.action === 'select-species') {
      if (typeof detail.speciesId !== 'number' || !Number.isFinite(detail.speciesId)) return;
      selectedSpeciesId = Math.floor(detail.speciesId);
      statusMessage = '';
      sync(true);
      return;
    }
    if (detail.action === 'track-herd') {
      if (typeof detail.speciesId !== 'number' || !Number.isFinite(detail.speciesId)) return;
      trackNearestSpecies(Math.floor(detail.speciesId));
      return;
    }
    if (detail.action === 'quiet-observe') {
      quietObserve = Boolean(detail.enabled);
      try {
        opts.onQuietObserveChanged?.(quietObserve);
      } catch {
        // Isolate observer callback errors.
      }
      statusMessage = quietObserve
        ? 'Quiet Observe active: shy herds stay calmer at close approach.'
        : 'Normal approach: swift movement may startle nearby herds.';
      sync(true);
    }
  };

  const onReady = (): void => {
    if (!stopped) sync(true);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreFaunaGuideHotkey(e, doc)) return;
    if (typeof doc.querySelector === 'function') {
      const dlg = doc.querySelector('dialog.aw-fguide-dialog') as { open?: boolean } | null;
      if (dlg && typeof dlg.open === 'boolean') {
        openDialog = dlg.open;
      }
    }
    e.preventDefault();
    openDialog = !openDialog;
    pendingDialogState = openDialog;
    sync(true);
  };

  const onCaptureEscape = (e: KeyboardEvent): void => {
    if (stopped) return;
    const dlg = shouldCloseFaunaGuideOnEscape(e, doc, ownerDoc);
    if (!dlg) return;
    e.preventDefault();
    e.stopPropagation?.();
    openDialog = false;
    pendingDialogState = false;
    try {
      if (typeof dlg.close === 'function' && dlg.open) {
        dlg.close();
      } else {
        dlg.removeAttribute('open');
      }
    } catch {
      // Isolate dialog close errors.
    }
  };

  const onOpenFaunaGuide = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    openDialog = true;
    pendingDialogState = true;
    sync(true);
  };

  doc?.addEventListener(FAUNA_GUIDE_ACTION_EVENT, onAction);
  doc?.addEventListener(FAUNA_GUIDE_READY_EVENT, onReady);
  doc?.addEventListener('arcward:open-fauna-guide', onOpenFaunaGuide);
  win?.addEventListener('keydown', onKeyDown);
  win?.addEventListener('keydown', onCaptureEscape, true);

  return {
    get openDialog() {
      return openDialog;
    },
    get quietObserve() {
      return quietObserve;
    },
    sync,
    setOpenDialog(open: boolean) {
      openDialog = Boolean(open);
      pendingDialogState = openDialog;
      sync(true);
    },
    setExternalStatus(message: string) {
      const trimmed = typeof message === 'string' ? message.trim() : '';
      if (statusMessage === trimmed) return;
      statusMessage = trimmed;
      sync(true);
    },
    setSeasonalContext(label: string | null) {
      const next = typeof label === 'string' && label.trim().length > 0 ? label.trim() : null;
      if (seasonalContext === next) return;
      seasonalContext = next;
      sync(true);
    },
    getHabitatContext(): FaunaHabitatContext {
      return resolveFaunaHabitatContext(opts.getSpec(), opts.getPos());
    },
    resetForRing() {
      openDialog = false;
      pendingDialogState = false;
      selectedSpeciesId = null;
      statusMessage = '';
      seasonalContext = null;
      cachedCatalog = null;
      lastEmittedRingKey = null;
      ticksSinceEmit = 0;
      sync(true);
    },
    getDiscoveredIds(rk: RingKey): readonly number[] {
      const set = sightings.get(rk);
      return set ? Array.from(set).sort((a, b) => a - b) : [];
    },
    stop() {
      if (stopped) return;
      stopped = true;
      ownerDoc = NO_ACTIVE_DOC;
      openDialog = false;
      try {
        releaseHygieneStyle?.();
      } catch {
        // Isolate style cleanup errors.
      }
      releaseHygieneStyle = null;
      try {
        doc?.removeEventListener(FAUNA_GUIDE_ACTION_EVENT, onAction);
      } catch {
        // Isolate teardown errors so remaining listeners clean up.
      }
      try {
        doc?.removeEventListener(FAUNA_GUIDE_READY_EVENT, onReady);
      } catch {
        // Isolate teardown errors.
      }
      try {
        doc?.removeEventListener('arcward:open-fauna-guide', onOpenFaunaGuide);
      } catch {
        // Isolate teardown errors.
      }
      try {
        win?.removeEventListener('keydown', onKeyDown);
      } catch {
        // Isolate teardown errors.
      }
      try {
        win?.removeEventListener('keydown', onCaptureEscape, true);
      } catch {
        // Isolate teardown errors.
      }
      emitDetail({
        active: false,
        visible: false,
        openDialog: false,
        activeHerdCount: 0,
        creatureCount: 0,
        scatterCount: 0,
        species: [],
      });
    },
  };
}

export type FaunaAppSubset = Pick<
  App,
  'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
>;
