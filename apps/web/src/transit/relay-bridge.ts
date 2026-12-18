// M4/M5 Web Transit Relay Progression, O'Neill Option B Land-Strip Disembarkation Safety,
// and Zero-Allocation Live Corridor Timetable Telemetry (#4669, Refs #1303, #1355, #2219).
// Self-contained zero-`@arcward/core`-edit adapter pairing 1:1 with `@arcward/sim` transit relays
// (`#3317`) and `?flags=survival` (`#3299`) relay restoration.
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { TransitStation } from '@arcward/worldgen';
import type { UiTransitActiveRide } from './contract.ts';
import { resolveWebTransitGeneratorFlavor } from './flavor.ts';

/** DOM event dispatched by `?flags=survival` (or external callers) when a transit relay is restored. */
export const TRANSIT_RELAY_REPAIRED_EVENT = 'arcward:transit-relay-repaired';

/** DOM event emitted when live corridor timetable / boarding state refreshes. */
export const TRANSIT_TIMETABLE_EVENT = 'arcward:transit-timetable';

/** M5 repairable relay progression stage per transit hub (`repairable-transit-hub`). */
export type WebTransitRelayStage = 'damaged' | 'salvaged' | 'online';

/** Corridor infrastructure class for live timetable & dwell cadence. */
export type WebTransitLineClass = 'tube' | 'rim-wall';

/** Live carriage boarding & alighting state at a station platform. */
export type WebTransitBoardingPhase =
  | 'approaching'
  | 'alighting'
  | 'boarding'
  | 'departing'
  | 'in-transit';

/** Deterministic speed multiplier granted by each relay hub repair stage. */
export const WEB_TRANSIT_RELAY_SPEED_BOOST: Readonly<Record<WebTransitRelayStage, number>> =
  Object.freeze({
    damaged: 1.0,
    salvaged: 1.18,
    online: 1.45,
  });

/** Deterministic service-frequency multiplier (higher = shorter headway wait ETA). */
export const WEB_TRANSIT_RELAY_FREQUENCY_BOOST: Readonly<Record<WebTransitRelayStage, number>> =
  Object.freeze({
    damaged: 1.0,
    salvaged: 1.35,
    online: 2.0,
  });

/** Base carriage headway & platform dwell durations (seconds) by corridor line class. */
export const WEB_TRANSIT_TIMETABLE_CADENCE = Object.freeze({
  tube: Object.freeze({ baseHeadwayS: 90, approachS: 10, dwellS: 14, departS: 8 }),
  'rim-wall': Object.freeze({ baseHeadwayS: 180, approachS: 14, dwellS: 18, departS: 10 }),
});

/** Minimum compressed scenic ride duration even with fully online relays, seconds. */
export const MIN_BOOSTED_COMPRESSED_RIDE_S = 5.5;

export interface TransitRelayRepairedDetail {
  readonly stationId?: string;
  readonly stage?: WebTransitRelayStage;
  readonly worldPos?: RingPos;
  readonly radiusM?: number;
}

export interface TransitRelayRestoreResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly stationId: string | null;
  readonly previousStage: WebTransitRelayStage;
  readonly stage: WebTransitRelayStage;
  readonly speedBoostFactor: number;
  readonly frequencyBoostFactor: number;
}

export interface WebTransitTimetableSample {
  stationId: string;
  lineClass: WebTransitLineClass;
  relayStage: WebTransitRelayStage;
  headwayS: number;
  nextDepartureEtaS: number;
  dwellRemainingS: number;
  boardingPhase: WebTransitBoardingPhase;
  boardingProgress: number;
  doorsOpen: boolean;
  corridorSpeedFactor: number;
  onSafeLandStrip: boolean;
}

export interface WebTransitCorridorContext {
  generator: string;
  corridorTitle: string;
  tubeProfile: string;
  stationPrefix: string;
  optionBPairs: number;
  landStripIndex: number;
  onOptionBWindow: boolean;
  crossingGlassBay: boolean;
  anchorSummary: string;
  relayStage: WebTransitRelayStage;
  corridorSpeedFactor: number;
  corridorFrequencyFactor: number;
}

const OPTION_B_WINDOW_MARGIN = 0.04;
const DEFAULT_OPTION_B_BAND_PAIRS = 3;
const INV_TILE_BASE = 1 / TILE_BASE_M;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function stageRank(stage: WebTransitRelayStage): number {
  if (stage === 'online') return 2;
  if (stage === 'salvaged') return 1;
  return 0;
}

function stageFromRank(rank: number): WebTransitRelayStage {
  if (rank >= 2) return 'online';
  if (rank === 1) return 'salvaged';
  return 'damaged';
}

/** Parses an arbitrary value into a valid `WebTransitRelayStage` or `undefined`. */
export function parseRelayStage(raw: unknown): WebTransitRelayStage | undefined {
  if (raw === 'damaged' || raw === 'salvaged' || raw === 'online') return raw;
  return undefined;
}

/** Deterministic baseline relay stage inferred from the active ring's `condition`. */
export function defaultRelayStageForSpec(
  spec: Pick<RingSpec, 'condition'> | null | undefined,
): WebTransitRelayStage {
  if (spec?.condition === 'failing' || spec?.condition === 'wrecked') return 'damaged';
  if (spec?.condition === 'weathered') return 'salvaged';
  return 'online';
}

/**
 * Computes the next monotonic relay stage (`damaged -> salvaged -> online`), never regressing.
 */
export function nextMonotonicRelayStage(
  current: WebTransitRelayStage,
  requested?: WebTransitRelayStage,
): WebTransitRelayStage {
  const curRank = stageRank(current);
  const nextRank =
    requested !== undefined ? Math.max(curRank, stageRank(requested)) : Math.min(2, curRank + 1);
  return stageFromRank(nextRank);
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * or omitted/non-finite `bands` on case-insensitive `generator: 'oneill-banded-v1'`), returning
 * `0` on open Ringworlds and explicit Option A cylinders (`bands < 2`).
 */
export function resolveWebTransitOptionBBandPairs(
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
  return gen === 'oneill-banded-v1' ? DEFAULT_OPTION_B_BAND_PAIRS : 0;
}

/** Overflow-safe circumferential arc coordinate in `[0, C)` even for extreme `pos.ts0`. */
function wrapTransitAbsS(pos: Readonly<RingPos>, C: number): number {
  const direct = absS(pos);
  if (Number.isFinite(direct)) return floorMod(direct, C);
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesAround = C * INV_TILE_BASE;
  const wrappedTiles =
    tilesAround > 0 && Number.isFinite(tilesAround) ? floorMod(ts0, tilesAround) : 0;
  return floorMod(wrappedTiles * TILE_BASE_M + floorMod(s, C), C);
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.46` or
 * `p < 0.04` retaining-wall seam margin). Strictly `false` on open rings and Option A cylinders.
 */
export function isWebTransitPosOnOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Readonly<RingPos>,
  margin = OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!spec) return false;
  const pairs = resolveWebTransitOptionBBandPairs(spec);
  const C = spec.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const f = wrapTransitAbsS(pos, C) / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - margin || p < margin;
}

/**
 * Zero-allocation projection keeping transit disembarkation strictly on habitable Option B
 * Land Strips (`phase = 0.25`). Returns `true` when `out` was nudged off glass.
 */
export function snapTransitArrivalToSafeLandStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Readonly<RingPos>,
  out: RingPos,
): boolean {
  out.ts0 = pos.ts0;
  out.s = pos.s;
  out.u = pos.u;
  out.h = pos.h;
  if (!spec) return false;
  const pairs = resolveWebTransitOptionBBandPairs(spec);
  const C = spec.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const wrapped = wrapTransitAbsS(pos, C);
  const scaled = (wrapped / C) * pairs;
  const pairIdx = Math.floor(scaled);
  const phase = scaled - pairIdx;
  if (phase >= 0.06 && phase <= 0.44) return false;
  const targetPair = phase > 0.75 ? (pairIdx + 1) % pairs : pairIdx;
  const safeAbsS = floorMod(((targetPair + 0.25) / pairs) * C, C);
  const ts0 = Math.floor(safeAbsS * INV_TILE_BASE);
  out.ts0 = ts0;
  out.s = safeAbsS - ts0 * TILE_BASE_M;
  return true;
}

/** Allocates one reusable corridor context for zero-allocation hot-path sampling. */
export function createWebTransitCorridorContext(): WebTransitCorridorContext {
  return {
    generator: 'ring-v1',
    corridorTitle: 'Foundation Under-Floor Trunk',
    tubeProfile: 'High-speed sub-floor maglev & anti-spinward rim-wall express',
    stationPrefix: 'Arc',
    optionBPairs: 0,
    landStripIndex: 0,
    onOptionBWindow: false,
    crossingGlassBay: false,
    anchorSummary: 'Foundation Under-Floor Trunk',
    relayStage: 'online',
    corridorSpeedFactor: 1,
    corridorFrequencyFactor: 1,
  };
}

/**
 * Zero-allocation corridor flavor & O'Neill Option B `3L+3W` Land-Strip / glass-bay crossing
 * sampler using multi-tile `absS(pos)` + `floorMod`.
 */
export function sampleWebTransitCorridorContextInto(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Readonly<RingPos>,
  isRiding: boolean,
  relayStage: WebTransitRelayStage,
  out: WebTransitCorridorContext,
): void {
  const flavor = resolveWebTransitGeneratorFlavor(spec);
  const pairs = resolveWebTransitOptionBBandPairs(spec);
  const C = spec?.circumferenceM ?? 0;
  const speedFactor = WEB_TRANSIT_RELAY_SPEED_BOOST[relayStage];
  const freqFactor = WEB_TRANSIT_RELAY_FREQUENCY_BOOST[relayStage];

  let landStripIndex = 0;
  let onWindow = false;
  let crossingGlassBay = false;
  let anchorSummary = flavor.corridorTitle;

  if (pairs > 0 && Number.isFinite(C) && C > 0) {
    const wrapped = wrapTransitAbsS(pos, C);
    const scaled = (wrapped / C) * pairs;
    const pairIdx = Math.floor(scaled);
    const phase = scaled - pairIdx;
    const nearestPair = phase > 0.75 ? (pairIdx + 1) % pairs : pairIdx;
    landStripIndex = nearestPair + 1;
    onWindow = isWebTransitPosOnOptionBWindow(spec, pos);
    crossingGlassBay = onWindow;
    if (onWindow && isRiding) {
      anchorSummary = `Under-Floor Glass-Bay Crossing · Pressure Shielded (${pairs}L+${pairs}W)`;
    } else if (onWindow) {
      anchorSummary = `Glass-Bay Margin · Station Anchored to Land Strip ${landStripIndex}/${pairs}`;
    } else {
      anchorSummary = `O'Neill ${pairs}L+${pairs}W · Land Strip ${landStripIndex}/${pairs} Anchored`;
    }
  } else if (spec?.ends === 'caps') {
    anchorSummary = "O'Neill Option A · Full-Hull Spine";
  }

  out.generator = flavor.generator;
  out.corridorTitle = flavor.corridorTitle;
  out.tubeProfile = flavor.tubeProfile;
  out.stationPrefix = flavor.stationPrefix;
  out.optionBPairs = pairs;
  out.landStripIndex = landStripIndex;
  out.onOptionBWindow = onWindow;
  out.crossingGlassBay = crossingGlassBay;
  out.anchorSummary = anchorSummary;
  out.relayStage = relayStage;
  out.corridorSpeedFactor = speedFactor;
  out.corridorFrequencyFactor = freqFactor;
}

/** Deterministic FNV-1a phase offset `[0, 1)` per station ID so stops stagger naturally. */
function hashStationPhase01(stationId: string): number {
  let h = 0x811c_9dc5;
  for (let i = 0; i < stationId.length; i++) {
    h ^= stationId.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193) >>> 0;
  }
  h ^= h >>> 16;
  return (h >>> 0) / 0x1_0000_0000;
}

/** Resolves the primary corridor line class for a station (`rim-wall` vs `tube`). */
export function resolveStationLineClass(
  station: Pick<TransitStation, 'kind' | 'lineIds'>,
): WebTransitLineClass {
  if (station.kind === 'rim-terminal') return 'rim-wall';
  if (Array.isArray(station.lineIds)) {
    for (let i = 0; i < station.lineIds.length; i++) {
      if ((station.lineIds[i] ?? 0) >= 10) return 'rim-wall';
    }
  }
  return 'tube';
}

/** Computes relay-adjusted compressed ride duration (preserving scenic minimum `5.5 s`). */
export function applyRelaySpeedToRideS(
  baseRideS: number,
  fromStage: WebTransitRelayStage,
  toStage: WebTransitRelayStage,
): number {
  if (!Number.isFinite(baseRideS) || baseRideS <= 0) return MIN_BOOSTED_COMPRESSED_RIDE_S;
  const boost =
    (WEB_TRANSIT_RELAY_SPEED_BOOST[fromStage] + WEB_TRANSIT_RELAY_SPEED_BOOST[toStage]) * 0.5;
  return Math.max(MIN_BOOSTED_COMPRESSED_RIDE_S, baseRideS / Math.max(1, boost));
}

/** Allocates one reusable timetable sample for zero-allocation hot-path sampling. */
export function createWebTransitTimetableSample(): WebTransitTimetableSample {
  return {
    stationId: '',
    lineClass: 'tube',
    relayStage: 'damaged',
    headwayS: WEB_TRANSIT_TIMETABLE_CADENCE.tube.baseHeadwayS,
    nextDepartureEtaS: 0,
    dwellRemainingS: 0,
    boardingPhase: 'in-transit',
    boardingProgress: 0,
    doorsOpen: false,
    corridorSpeedFactor: 1,
    onSafeLandStrip: true,
  };
}

/**
 * Zero-allocation live corridor timetable & boarding/alighting state sampler for `station`.
 * Accounts for `tube` vs `rim-wall` cadence, M5 relay frequency speedup, and Option B safety.
 */
export function sampleWebTransitTimetableInto(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  station: Pick<TransitStation, 'id' | 'kind' | 'surfacePos'>,
  relayStage: WebTransitRelayStage,
  lineClass: WebTransitLineClass,
  timeS: number,
  out: WebTransitTimetableSample,
): void {
  const cfg = WEB_TRANSIT_TIMETABLE_CADENCE[lineClass];
  const freqBoost = WEB_TRANSIT_RELAY_FREQUENCY_BOOST[relayStage];
  const speedBoost = WEB_TRANSIT_RELAY_SPEED_BOOST[relayStage];
  const headwayS = Math.max(24, cfg.baseHeadwayS / freqBoost);
  const phaseOffsetS = hashStationPhase01(station.id) * headwayS;
  const safeClockS = Number.isFinite(timeS) ? timeS : 0;
  const cyclePosS = floorMod(safeClockS + phaseOffsetS, headwayS);

  const approachEnd = Math.min(cfg.approachS, headwayS * 0.2);
  const dwellEnd = approachEnd + Math.min(cfg.dwellS, headwayS * 0.35);
  const departEnd = dwellEnd + Math.min(cfg.departS, headwayS * 0.15);

  let phase: WebTransitBoardingPhase;
  let boardingProgress = 0;
  let dwellRemainingS = 0;
  let nextDepartureEtaS = 0;
  let doorsOpen = false;

  if (cyclePosS < approachEnd) {
    phase = 'approaching';
    boardingProgress = approachEnd > 0 ? clamp01(cyclePosS / approachEnd) : 1;
    nextDepartureEtaS = dwellEnd - cyclePosS;
  } else if (cyclePosS < dwellEnd) {
    const dwellSpan = Math.max(1e-6, dwellEnd - approachEnd);
    const dwellElapsed = cyclePosS - approachEnd;
    phase = dwellElapsed < dwellSpan * 0.35 ? 'alighting' : 'boarding';
    boardingProgress = clamp01(dwellElapsed / dwellSpan);
    dwellRemainingS = dwellEnd - cyclePosS;
    nextDepartureEtaS = dwellRemainingS;
    doorsOpen = true;
  } else if (cyclePosS < departEnd) {
    phase = 'departing';
    boardingProgress = clamp01((cyclePosS - dwellEnd) / Math.max(1e-6, departEnd - dwellEnd));
    nextDepartureEtaS = headwayS - cyclePosS + dwellEnd;
  } else {
    phase = 'in-transit';
    boardingProgress = clamp01((cyclePosS - departEnd) / Math.max(1e-6, headwayS - departEnd));
    nextDepartureEtaS = headwayS - cyclePosS + dwellEnd;
  }

  out.stationId = station.id;
  out.lineClass = lineClass;
  out.relayStage = relayStage;
  out.headwayS = headwayS;
  out.nextDepartureEtaS = Math.max(0, nextDepartureEtaS);
  out.dwellRemainingS = Math.max(0, dwellRemainingS);
  out.boardingPhase = phase;
  out.boardingProgress = boardingProgress;
  out.doorsOpen = doorsOpen;
  out.corridorSpeedFactor = speedBoost;
  out.onSafeLandStrip = !isWebTransitPosOnOptionBWindow(spec, station.surfacePos);
}

// Private link between independently lazy flags. Never trust DOM panel events for
// placement; the coordinator already resolved the generator, relay and ride.
export interface PlatformService {
  station: TransitStation;
  timetable: Readonly<WebTransitTimetableSample>;
  reducedMotion: boolean;
  ride: Pick<UiTransitActiveRide, 'progress' | 'direction'> | null;
}

const platforms = new WeakMap<object, PlatformService & { spec: RingSpec }>();

/** Signed fraction of the platform approach/departure; null when offstage. */
export function platformTravel({ ride, reducedMotion, timetable }: PlatformService): number | null {
  // Boarding is on demand. The accepted ride supersedes the idle cycle.
  if (ride) {
    if (reducedMotion || ride.progress >= 0.08) return null;
    return (ride.direction === 'antispin' ? -1 : 1) * (ride.progress / 0.08);
  }
  if (timetable.doorsOpen) return 0;
  if (reducedMotion || timetable.boardingPhase === 'in-transit') return null;
  return timetable.boardingPhase === 'approaching'
    ? timetable.boardingProgress - 1
    : timetable.boardingProgress;
}

// Repack from the last site sweep only during a nearby approach or departure.
// The transit poll supplies the cadence; no second timer or animation loop.
const moving = new WeakMap<object, { repack: () => void; travel: number | null }>();
export function onPlatformMotion(app: object, repack?: () => void, travel: number | null = null) {
  if (repack) moving.set(app, { repack, travel });
  else moving.delete(app);
}

export function publishPlatform(app: object, service?: PlatformService & { spec: RingSpec }) {
  if (service) platforms.set(app, service);
  else platforms.delete(app);
  const observer = moving.get(app);
  if (observer && (!service || observer.travel !== platformTravel(service))) {
    moving.delete(app);
    observer.repack();
  }
}

export function currentPlatform(app: object, spec: RingSpec) {
  const current = platforms.get(app);
  return current?.spec === spec ? current : undefined;
}
