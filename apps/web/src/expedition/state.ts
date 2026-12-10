// Pure deterministic Expedition Loop progression state (`?flags=expedition-loop`, Lens 1 #3):
// Unifies Survey -> Lore sighting -> Discoveries -> Traversal highlights (Glider/Suit/Flycycle/Ship
// + optional Sandbox toggle) into one cohesive per-ring progress model with zero DOM dependencies.
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';

export type ExpeditionStage = 'survey' | 'lore' | 'discover' | 'traverse' | 'mastered';

export type TraversalHighlightId = 'glider' | 'suit' | 'flycycle' | 'ship';

export const TRAVERSAL_HIGHLIGHT_ORDER: readonly TraversalHighlightId[] = [
  'glider',
  'suit',
  'flycycle',
  'ship',
];

export interface TraversalHighlight {
  readonly id: TraversalHighlightId;
  readonly label: string;
  readonly tagline: string;
  readonly unlockHint: string;
  readonly unlocked: boolean;
  readonly earned: boolean;
  readonly active: boolean;
  readonly craftTier: 'suit' | 'flycycle' | 'ship' | null;
}

export interface ExpeditionState {
  readonly ringKey: string;
  readonly surveyCount: number;
  readonly surveyedKinds: readonly string[];
  readonly lastSurveyLabel: string | null;
  readonly loreSightings: number;
  readonly artifactCount: number;
  readonly lastLoreTitle: string | null;
  readonly discoveryCount: number;
  readonly visitedSectors: number;
  readonly lastDiscoveryName: string | null;
  readonly travelM: number;
  readonly lastPos: RingPos | null;
  readonly gliderFlights: number;
  readonly activeTier: TraversalHighlightId | null;
  readonly sandboxUnlocked: boolean;
  readonly collapsed: boolean;
}

export interface ExpeditionSummary {
  readonly stage: ExpeditionStage;
  readonly progressRatio: number;
  readonly unlockedCount: number;
  readonly totalHighlights: number;
  readonly nextHint: string;
  readonly compactLine: string;
  readonly highlights: readonly TraversalHighlight[];
}

export interface SerializedExpeditionState {
  readonly v: 1;
  readonly surveyCount: number;
  readonly surveyedKinds: readonly string[];
  readonly loreSightings: number;
  readonly artifactCount: number;
  readonly discoveryCount: number;
  readonly visitedSectors: number;
  readonly travelM: number;
  readonly gliderFlights: number;
  readonly sandboxUnlocked: boolean;
}

const MAX_SURVEY_KINDS = 16;
const MAX_STEP_DELTA_M = 1_500;
const SHIP_EXPLORE_DIST_M = 500;

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapExpeditionAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

/** Overflow-safe shortest signed `s` delta across a ring (finite at `ts0 = 1e305`, `s = 1e308`). */
export function safeExpeditionDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (
    !from ||
    typeof from !== 'object' ||
    Array.isArray(from) ||
    !to ||
    typeof to !== 'object' ||
    Array.isArray(to) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return 0;
  }
  if (
    Number.isFinite(from.ts0) &&
    Number.isFinite(to.ts0) &&
    Number.isFinite(from.s) &&
    Number.isFinite(to.s) &&
    Math.abs(from.ts0) <= 1e11 &&
    Math.abs(to.ts0) <= 1e11 &&
    Math.abs(from.s) <= circM * 4 &&
    Math.abs(to.s) <= circM * 4
  ) {
    const fast = deltaPosS(from, to, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const a = wrapExpeditionAbsS(from, circM);
  const b = wrapExpeditionAbsS(to, circM);
  let d = floorMod(b - a, circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function clampNonNegInt(v: unknown, max = 1_000_000): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 0;
  return normZero(Math.min(max, Math.floor(v)));
}

function clampNonNegFinite(v: unknown, max = 1e9): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 0;
  return normZero(Math.min(max, v));
}

function sanitizeLabel(raw: unknown, maxLen = 64): string | null {
  if (typeof raw !== 'string') return null;
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f)) out += raw[i];
  }
  const clean = out.trim();
  return clean.length > 0 ? clean : null;
}

function formatTravelCompact(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 1_000) return `${(meters / 1_000).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}

/** Creates an empty initial Expedition Loop state for `ringKey`. */
export function createExpeditionState(
  ringKey: string,
  opts: { readonly sandboxUnlocked?: boolean; readonly collapsed?: boolean } = {},
): ExpeditionState {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  return {
    ringKey: typeof ringKey === 'string' ? ringKey : '',
    surveyCount: 0,
    surveyedKinds: [],
    lastSurveyLabel: null,
    loreSightings: 0,
    artifactCount: 0,
    lastLoreTitle: null,
    discoveryCount: 0,
    visitedSectors: 0,
    lastDiscoveryName: null,
    travelM: 0,
    lastPos: null,
    gliderFlights: 0,
    activeTier: null,
    sandboxUnlocked: Boolean(safeOpts.sandboxUnlocked),
    collapsed: Boolean(safeOpts.collapsed),
  };
}

/** Serializes durable Expedition Loop progress into a bounded v1 JSON object. */
export function serializeExpeditionState(state: ExpeditionState): SerializedExpeditionState {
  return {
    v: 1,
    surveyCount: state.surveyCount,
    surveyedKinds: state.surveyedKinds.slice(0, MAX_SURVEY_KINDS),
    loreSightings: state.loreSightings,
    artifactCount: state.artifactCount,
    discoveryCount: state.discoveryCount,
    visitedSectors: state.visitedSectors,
    travelM: Math.round(state.travelM),
    gliderFlights: state.gliderFlights,
    sandboxUnlocked: state.sandboxUnlocked,
  };
}

/** Parses untrusted persisted Expedition Loop JSON cleanly into an `ExpeditionState`. */
export function parseExpeditionState(ringKey: string, raw: unknown): ExpeditionState {
  const base = createExpeditionState(ringKey);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  if (ownProp(raw, 'v') !== 1) return base;

  const kinds: string[] = [];
  const rawKinds = ownProp(raw, 'surveyedKinds');
  if (Array.isArray(rawKinds)) {
    for (let i = 0; i < rawKinds.length && kinds.length < MAX_SURVEY_KINDS; i++) {
      const clean = sanitizeLabel(rawKinds[i], 24);
      if (clean && !kinds.includes(clean)) kinds.push(clean);
    }
  }

  return {
    ...base,
    surveyCount: clampNonNegInt(ownProp(raw, 'surveyCount')),
    surveyedKinds: kinds,
    loreSightings: clampNonNegInt(ownProp(raw, 'loreSightings')),
    artifactCount: clampNonNegInt(ownProp(raw, 'artifactCount')),
    discoveryCount: clampNonNegInt(ownProp(raw, 'discoveryCount')),
    visitedSectors: clampNonNegInt(ownProp(raw, 'visitedSectors')),
    travelM: clampNonNegFinite(ownProp(raw, 'travelM')),
    gliderFlights: clampNonNegInt(ownProp(raw, 'gliderFlights')),
    sandboxUnlocked: ownProp(raw, 'sandboxUnlocked') === true,
  };
}

/** Records a completed Survey (`E`) readout. */
export function recordExpeditionSurvey(
  state: ExpeditionState,
  kind?: string | null,
  label?: string | null,
): ExpeditionState {
  const cleanKind = sanitizeLabel(kind, 24);
  const nextKinds =
    cleanKind &&
    !state.surveyedKinds.includes(cleanKind) &&
    state.surveyedKinds.length < MAX_SURVEY_KINDS
      ? [...state.surveyedKinds, cleanKind]
      : state.surveyedKinds;
  const cleanLabel = sanitizeLabel(label) ?? cleanKind ?? 'Survey logged';
  return {
    ...state,
    surveyCount: state.surveyCount + 1,
    surveyedKinds: nextKinds,
    lastSurveyLabel: cleanLabel,
  };
}

/** Records decoded lore glyphs or inscriptions from `lore-decoder`. */
export function recordExpeditionLore(
  state: ExpeditionState,
  decodedCount: number,
  title?: string | null,
): ExpeditionState {
  const nextCount = Math.max(state.loreSightings, clampNonNegInt(decodedCount));
  const cleanTitle = sanitizeLabel(title) ?? state.lastLoreTitle;
  if (nextCount === state.loreSightings && cleanTitle === state.lastLoreTitle) return state;
  return {
    ...state,
    loreSightings: nextCount,
    lastLoreTitle: cleanTitle,
  };
}

/** Records recovered physical artifacts from `artifacts` (counts toward lore sightings). */
export function recordExpeditionArtifacts(
  state: ExpeditionState,
  recoveredCount: number,
  title?: string | null,
): ExpeditionState {
  const nextArt = Math.max(state.artifactCount, clampNonNegInt(recoveredCount));
  const nextLore = Math.max(state.loreSightings, nextArt);
  const cleanTitle = sanitizeLabel(title) ?? state.lastLoreTitle;
  if (
    nextArt === state.artifactCount &&
    nextLore === state.loreSightings &&
    cleanTitle === state.lastLoreTitle
  ) {
    return state;
  }
  return {
    ...state,
    artifactCount: nextArt,
    loreSightings: nextLore,
    lastLoreTitle: cleanTitle,
  };
}

/** Records a landmark discovery event from `sim`. */
export function recordExpeditionDiscovery(
  state: ExpeditionState,
  landmarkName?: string | null,
): ExpeditionState {
  return {
    ...state,
    discoveryCount: state.discoveryCount + 1,
    lastDiscoveryName: sanitizeLabel(landmarkName) ?? state.lastDiscoveryName ?? 'Landmark',
  };
}

/** Reconciles an authoritative `atlas` snapshot from `sim`. */
export function recordExpeditionAtlas(
  state: ExpeditionState,
  discoveries: number,
  visitedSectors: number,
): ExpeditionState {
  const nextDisc = Math.max(state.discoveryCount, clampNonNegInt(discoveries));
  const nextSec = Math.max(state.visitedSectors, clampNonNegInt(visitedSectors));
  if (nextDisc === state.discoveryCount && nextSec === state.visitedSectors) return state;
  return {
    ...state,
    discoveryCount: nextDisc,
    visitedSectors: nextSec,
  };
}

/** Accumulates wrap-safe horizontal exploration distance from live `view` updates. */
export function recordExpeditionView(
  state: ExpeditionState,
  pos: RingPos | null | undefined,
  circumferenceM: number,
): ExpeditionState {
  if (!isFinitePos(pos)) return state;
  if (!state.lastPos) {
    return { ...state, lastPos: pos };
  }
  const circ = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1e9;
  const ds = safeExpeditionDeltaS(state.lastPos, pos, circ);
  const du = pos.u - state.lastPos.u;
  if (!Number.isFinite(ds) || !Number.isFinite(du)) {
    return { ...state, lastPos: pos };
  }
  const step = Math.hypot(ds, du);
  // Ignore instant teleports (> 1.5 km in a single view update) so fast travel does not inflate stride travel.
  if (!Number.isFinite(step) || step < 0.25 || step > MAX_STEP_DELTA_M) {
    return step > MAX_STEP_DELTA_M ? { ...state, lastPos: pos } : state;
  }
  return {
    ...state,
    travelM: state.travelM + step,
    lastPos: pos,
  };
}

/** Records a thermal glider flight engagement. */
export function recordExpeditionGliderFlight(state: ExpeditionState): ExpeditionState {
  return {
    ...state,
    gliderFlights: state.gliderFlights + 1,
    activeTier: 'glider',
  };
}

/** Updates the currently active traversal highlight tier. */
export function setExpeditionActiveTier(
  state: ExpeditionState,
  tier: TraversalHighlightId | null,
): ExpeditionState {
  if (state.activeTier === tier) return state;
  return { ...state, activeTier: tier };
}

/** Toggles Sandbox mode (immediately unlocking all traversal highlights without gating). */
export function setExpeditionSandbox(state: ExpeditionState, enabled: boolean): ExpeditionState {
  const next = Boolean(enabled);
  if (state.sandboxUnlocked === next) return state;
  return { ...state, sandboxUnlocked: next };
}

/** Toggles collapsed/expanded view of the Expedition panel. */
export function setExpeditionCollapsed(
  state: ExpeditionState,
  collapsed: boolean,
): ExpeditionState {
  const next = Boolean(collapsed);
  if (state.collapsed === next) return state;
  return { ...state, collapsed: next };
}

/** Computes the unified Expedition stage, unlocked traversal highlights, and concise summary. */
export function computeExpeditionSummary(state: ExpeditionState): ExpeditionSummary {
  const earnedGlider = state.surveyCount >= 1 || state.gliderFlights >= 1;
  const earnedSuit = state.discoveryCount >= 1 || state.surveyCount >= 2;
  const earnedFlycycle = state.discoveryCount >= 2 || state.loreSightings >= 1;
  const earnedShip =
    state.discoveryCount >= 3 || state.loreSightings >= 2 || state.travelM >= SHIP_EXPLORE_DIST_M;

  const sb = state.sandboxUnlocked;
  const highlights: TraversalHighlight[] = [
    {
      id: 'glider',
      label: 'Glider',
      tagline: 'Ride rising thermals from high ridges',
      unlockHint: '1 survey',
      earned: earnedGlider,
      unlocked: sb || earnedGlider,
      active: state.activeTier === 'glider',
      craftTier: null,
    },
    {
      id: 'suit',
      label: 'Jump Suit',
      tagline: 'Mid-air horizontal boost hops',
      unlockHint: '1 discovery or 2 surveys',
      earned: earnedSuit,
      unlocked: sb || earnedSuit,
      active: state.activeTier === 'suit',
      craftTier: 'suit',
    },
    {
      id: 'flycycle',
      label: 'Flycycle',
      tagline: '35–85 m/s valley terrain skimmer',
      unlockHint: '1 lore sighting or 2 discoveries',
      earned: earnedFlycycle,
      unlocked: sb || earnedFlycycle,
      active: state.activeTier === 'flycycle',
      craftTier: 'flycycle',
    },
    {
      id: 'ship',
      label: 'Personal Ship',
      tagline: '250–900 m/s continental & chord-hop craft',
      unlockHint: '3 discoveries, 2 lore, or 500 m explored',
      earned: earnedShip,
      unlocked: sb || earnedShip,
      active: state.activeTier === 'ship',
      craftTier: 'ship',
    },
  ];

  const unlockedCount = highlights.filter((h) => h.unlocked).length;
  const earnedCount = highlights.filter((h) => h.earned).length;

  let stage: ExpeditionStage = 'survey';
  let nextHint = 'Press E to survey the arch or a nearby ridge (unlocks Glider)';
  if (state.surveyCount < 1 && !sb) {
    stage = 'survey';
    nextHint = 'Press E to survey the arch or a nearby ridge (unlocks Glider)';
  } else if (state.loreSightings < 1 && state.discoveryCount < 1 && !sb) {
    stage = 'lore';
    nextHint = 'Decode a monolith inscription or discover a landmark (unlocks Suit & Flycycle)';
  } else if (state.discoveryCount < 2 && !sb) {
    stage = 'discover';
    nextHint = 'Explore and discover a second landmark (unlocks Flycycle & Ship)';
  } else if (earnedCount < highlights.length && !sb) {
    stage = 'traverse';
    nextHint = 'Range 500 m across the ring or log 3 discoveries to earn Personal Ship';
  } else {
    stage = 'mastered';
    nextHint = sb
      ? 'Sandbox active — all traversal tiers unlocked for free exploration'
      : 'Full traversal loop unlocked — switch freely between Glider, Flycycle & Ship';
  }

  const progressRatio = sb
    ? 1
    : Math.min(
        1,
        (Math.min(1, state.surveyCount) +
          Math.min(1, state.loreSightings) +
          Math.min(2, state.discoveryCount) / 2 +
          Math.min(1, state.travelM / SHIP_EXPLORE_DIST_M)) /
          4,
      );

  const compactLine = `${unlockedCount}/${highlights.length} tiers · ${state.discoveryCount} disc · ${state.loreSightings} lore · ${formatTravelCompact(state.travelM)}`;

  return {
    stage,
    progressRatio,
    unlockedCount,
    totalHighlights: highlights.length,
    nextHint,
    compactLine,
    highlights,
  };
}
