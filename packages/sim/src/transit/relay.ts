// M4/M5 Repairable Transit Relay Progression, O'Neill Option B Land-Strip Stop Safety,
// and Zero-Allocation Live Multi-Hop Corridor Timetable & Boarding Kinematics (#4603).
// Strictly pure deterministic arithmetic (zero banned `Math.*`, zero hot-path allocs).
import { floorMod, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringNowS } from '../clock/clock.ts';
import { computeSimTimestampShiftS, shiftSimTimestamp } from '../clock/timestamp-bridge.ts';
import type { World } from '../core/types.ts';
import {
  isTransitPosOnOptionBWindow,
  resolveTransitOptionBBandPairs,
  snapTransitStopToLandStripInto,
} from './option-b.ts';
import { discoverTransitStation } from './state.ts';
import type { TransitRoute, TransitStation } from './types.ts';

export {
  isTransitPosOnOptionBWindow,
  resolveTransitOptionBBandPairs,
  snapTransitStopToLandStripInto,
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** M5 repairable relay progression stages per transit hub (`repairable-transit-hub`). */
export type TransitRelayStage = 'damaged' | 'salvaged' | 'online';

/** Corridor infrastructure class for live timetable & dwell cadence. */
export type TransitLineClass = 'tube' | 'rim-wall';

/** Live carriage boarding & alighting state at a station platform. */
export type TransitBoardingPhase =
  | 'approaching'
  | 'boarding'
  | 'departing'
  | 'in-transit'
  | 'alighting';

/** Deterministic speed multiplier granted by each relay hub repair stage. */
export const TRANSIT_RELAY_SPEED_BOOST: Readonly<Record<TransitRelayStage, number>> = Object.freeze(
  {
    damaged: 1.0,
    salvaged: 1.18,
    online: 1.45,
  },
);

/** Deterministic service-frequency multiplier (higher = shorter headway wait ETA). */
export const TRANSIT_RELAY_FREQUENCY_BOOST: Readonly<Record<TransitRelayStage, number>> =
  Object.freeze({
    damaged: 1.0,
    salvaged: 1.35,
    online: 2.0,
  });

/** Base carriage headway & platform dwell durations (seconds) by corridor line class. */
export const TRANSIT_LINE_TIMETABLE = Object.freeze({
  tube: Object.freeze({ baseHeadwayS: 90, approachS: 10, dwellS: 14, departS: 8 }),
  'rim-wall': Object.freeze({ baseHeadwayS: 180, approachS: 14, dwellS: 18, departS: 10 }),
});

export interface TransitRelayState {
  readonly stationId: string;
  readonly stage: TransitRelayStage;
  readonly speedBoostFactor: number;
  readonly frequencyBoostFactor: number;
  readonly salvageProgress: number;
  readonly repairedAtS: number;
}

export interface TransitRelayAdvanceResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly previousStage: TransitRelayStage;
  readonly state: TransitRelayState;
}

export interface TransitCorridorRelayBoost {
  readonly speedMultiplier: number;
  readonly frequencyMultiplier: number;
  readonly onlineCount: number;
  readonly salvagedCount: number;
  readonly damagedCount: number;
}

export interface TransitRelaySnapshotEntry {
  readonly stationId: string;
  readonly stage: TransitRelayStage;
  readonly repairedAtS: number;
}

/** Preallocated mutable timetable sample updated in-place by `sampleCorridorTimetableInto`. */
export interface TransitTimetableSample {
  stationId: string;
  lineClass: TransitLineClass;
  relayStage: TransitRelayStage;
  headwayS: number;
  nextDepartureEtaS: number;
  dwellRemainingS: number;
  boardingPhase: TransitBoardingPhase;
  boardingProgress: number;
  doorsOpen: boolean;
  corridorSpeedFactor: number;
  onSafeLandStrip: boolean;
}

export interface MultiHopCorridorHopEta {
  readonly fromId: string;
  readonly toId: string;
  readonly lineClass: TransitLineClass;
  readonly baseDurationS: number;
  readonly boostedDurationS: number;
  readonly speedMultiplier: number;
  readonly distanceM: number;
}

export interface MultiHopCorridorEta {
  readonly totalBaseDurationS: number;
  readonly totalBoostedDurationS: number;
  readonly initialWaitS: number;
  readonly totalDoorToDoorS: number;
  readonly effectiveSpeedFactor: number;
  readonly boost: TransitCorridorRelayBoost;
  readonly hops: readonly MultiHopCorridorHopEta[];
}

interface WorldRelayStore {
  lastRing: RingSpec | null;
  byStation: Map<string, TransitRelayState>;
}

const relayStores = new WeakMap<World, WorldRelayStore>();
const STAGE_ORDER: readonly TransitRelayStage[] = ['damaged', 'salvaged', 'online'];

function stageRank(stage: TransitRelayStage): number {
  return stage === 'online' ? 2 : stage === 'salvaged' ? 1 : 0;
}

function defaultRelayStageForRing(ring: RingSpec | null | undefined): TransitRelayStage {
  if (!ring) return 'damaged';
  if (ring.condition === 'pristine') return 'online';
  if (ring.condition === 'weathered') return 'salvaged';
  return 'damaged';
}

function makeRelayState(
  stationId: string,
  stage: TransitRelayStage,
  repairedAtS: number,
): TransitRelayState {
  return {
    stationId,
    stage,
    speedBoostFactor: TRANSIT_RELAY_SPEED_BOOST[stage],
    frequencyBoostFactor: TRANSIT_RELAY_FREQUENCY_BOOST[stage],
    salvageProgress: stage === 'online' ? 1 : stage === 'salvaged' ? 0.5 : 0,
    repairedAtS,
  };
}

function getOrCreateRelayStore(world: World): WorldRelayStore {
  let store = relayStores.get(world);
  if (!store) {
    store = { lastRing: world.ring ?? null, byStation: new Map() };
    relayStores.set(world, store);
  } else if (store.lastRing !== (world.ring ?? null)) {
    store.lastRing = world.ring ?? null;
    store.byStation.clear();
  }
  return store;
}

function hashStationPhase01(stationId: string): number {
  let h = 0x811c_9dc5;
  for (let i = 0; i < stationId.length; i++) {
    h ^= stationId.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193) >>> 0;
  }
  h ^= h >>> 16;
  return (h >>> 0) / 0x1_0000_0000;
}

/** Returns the current M5 repairable relay state for `stationId` on `world`. */
export function getTransitRelayState(world: World, stationId: string): TransitRelayState {
  const store = getOrCreateRelayStore(world);
  const existing = store.byStation.get(stationId);
  if (existing) return existing;
  return makeRelayState(stationId, defaultRelayStageForRing(world.ring), 0);
}

/**
 * Advances a transit hub relay along M5 progression (`damaged -> salvaged -> online`).
 * Passing `targetStage` jumps directly to that stage if higher; omitting advances one step.
 * Bringing a hub `'online'` also registers it as discovered for fast travel.
 */
export function advanceTransitRelay(
  world: World,
  stationId: string,
  targetStage?: TransitRelayStage,
): TransitRelayAdvanceResult {
  const current = getTransitRelayState(world, stationId);
  if (!stationId || typeof stationId !== 'string') {
    return { ok: false, changed: false, previousStage: current.stage, state: current };
  }
  const curRank = stageRank(current.stage);
  const nextRank =
    targetStage !== undefined
      ? Math.max(curRank, stageRank(targetStage))
      : Math.min(2, curRank + 1);
  const nextStage = STAGE_ORDER[nextRank] ?? 'online';
  if (nextStage === current.stage) {
    return { ok: true, changed: false, previousStage: current.stage, state: current };
  }
  const nowS = ringNowS(world.clock);
  const next = makeRelayState(stationId, nextStage, nowS);
  const store = getOrCreateRelayStore(world);
  store.byStation.set(stationId, next);
  if (nextStage === 'online') {
    discoverTransitStation(world, stationId, 'manual');
  }
  obs.event('transit.relay.advanced', {
    stationId,
    from: current.stage,
    to: nextStage,
  });
  return { ok: true, changed: true, previousStage: current.stage, state: next };
}

/** Exports all modified hub relay states on `world` for deterministic save/restore. */
export function exportTransitRelaySnapshot(world: World): readonly TransitRelaySnapshotEntry[] {
  const store = getOrCreateRelayStore(world);
  const out: TransitRelaySnapshotEntry[] = [];
  for (const state of store.byStation.values()) {
    out.push({ stationId: state.stationId, stage: state.stage, repairedAtS: state.repairedAtS });
  }
  out.sort((a, b) => (a.stationId < b.stationId ? -1 : a.stationId > b.stationId ? 1 : 0));
  return out;
}

/** Restores hub relay progression entries onto `world` (clamping invalid stage strings safely). */
export function importTransitRelaySnapshot(
  world: World,
  entries: readonly TransitRelaySnapshotEntry[],
): number {
  const store = getOrCreateRelayStore(world);
  store.byStation.clear();
  const rawStamps: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry.stationId !== 'string' || !entry.stationId) continue;
    const stage: TransitRelayStage =
      entry.stage === 'online' || entry.stage === 'salvaged' || entry.stage === 'damaged'
        ? entry.stage
        : 'damaged';
    const rawRepairedAtS = Number.isFinite(entry.repairedAtS) ? Math.max(0, entry.repairedAtS) : 0;
    if (stage !== 'damaged' || rawRepairedAtS > 0) {
      rawStamps.push(rawRepairedAtS);
    }
  }
  const shiftS = computeSimTimestampShiftS(rawStamps, world.clock);
  let count = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry.stationId !== 'string' || !entry.stationId) continue;
    const stage: TransitRelayStage =
      entry.stage === 'online' || entry.stage === 'salvaged' || entry.stage === 'damaged'
        ? entry.stage
        : 'damaged';
    const rawRepairedAtS = Number.isFinite(entry.repairedAtS) ? Math.max(0, entry.repairedAtS) : 0;
    const repairedAtS =
      stage === 'damaged' && rawRepairedAtS === 0 ? 0 : shiftSimTimestamp(rawRepairedAtS, shiftS);
    store.byStation.set(entry.stationId, makeRelayState(entry.stationId, stage, repairedAtS));
    count++;
  }
  return count;
}

/** Computes deterministic aggregate corridor speed & frequency boosts across `stationIds`. */
export function computeCorridorRelayBoost(
  world: World,
  stationIds: readonly string[],
): TransitCorridorRelayBoost {
  if (stationIds.length === 0) {
    return {
      speedMultiplier: 1,
      frequencyMultiplier: 1,
      onlineCount: 0,
      salvagedCount: 0,
      damagedCount: 0,
    };
  }
  let speedSum = 0;
  let freqSum = 0;
  let onlineCount = 0;
  let salvagedCount = 0;
  let damagedCount = 0;
  for (let i = 0; i < stationIds.length; i++) {
    const id = stationIds[i];
    if (!id) continue;
    const st = getTransitRelayState(world, id);
    speedSum += st.speedBoostFactor;
    freqSum += st.frequencyBoostFactor;
    if (st.stage === 'online') onlineCount++;
    else if (st.stage === 'salvaged') salvagedCount++;
    else damagedCount++;
  }
  const n = Math.max(1, onlineCount + salvagedCount + damagedCount);
  return {
    speedMultiplier: speedSum / n,
    frequencyMultiplier: freqSum / n,
    onlineCount,
    salvagedCount,
    damagedCount,
  };
}

/** Allocates a reusable `TransitTimetableSample` struct for zero-alloc hot-path queries. */
export function createTransitTimetableSample(): TransitTimetableSample {
  return {
    stationId: '',
    lineClass: 'tube',
    relayStage: 'damaged',
    headwayS: TRANSIT_LINE_TIMETABLE.tube.baseHeadwayS,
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
 * Zero-allocation live corridor timetable & boarding/alighting state sampler at `station`.
 * Accounts for `tube` vs `rim-wall` cadence, M5 relay frequency boost, and O'Neill Option B
 * Land-Strip safety (`onSafeLandStrip`).
 */
export function sampleCorridorTimetableInto(
  world: World,
  station: Pick<TransitStation, 'id' | 'kind' | 'surfacePos'>,
  lineClass: TransitLineClass,
  out: TransitTimetableSample,
): void {
  const relay = getTransitRelayState(world, station.id);
  const cfg = TRANSIT_LINE_TIMETABLE[lineClass];
  const headwayS = Math.max(24, cfg.baseHeadwayS / relay.frequencyBoostFactor);
  const phaseOffsetS = hashStationPhase01(station.id) * headwayS;
  const clockS = ringNowS(world.clock);
  const cyclePosS = floorMod(clockS + phaseOffsetS, headwayS);

  const approachEnd = Math.min(cfg.approachS, headwayS * 0.2);
  const dwellEnd = approachEnd + Math.min(cfg.dwellS, headwayS * 0.35);
  const departEnd = dwellEnd + Math.min(cfg.departS, headwayS * 0.15);

  let phase: TransitBoardingPhase;
  let boardingProgress = 0;
  let dwellRemainingS = 0;
  let nextDepartureEtaS = 0;
  let doorsOpen = false;

  if (cyclePosS < approachEnd) {
    phase = 'approaching';
    boardingProgress = approachEnd > 0 ? clamp(cyclePosS / approachEnd, 0, 1) : 1;
    nextDepartureEtaS = dwellEnd - cyclePosS;
  } else if (cyclePosS < dwellEnd) {
    const dwellSpan = Math.max(1e-6, dwellEnd - approachEnd);
    const dwellElapsed = cyclePosS - approachEnd;
    phase = dwellElapsed < dwellSpan * 0.35 ? 'alighting' : 'boarding';
    boardingProgress = clamp(dwellElapsed / dwellSpan, 0, 1);
    dwellRemainingS = dwellEnd - cyclePosS;
    nextDepartureEtaS = dwellRemainingS;
    doorsOpen = true;
  } else if (cyclePosS < departEnd) {
    phase = 'departing';
    boardingProgress = clamp((cyclePosS - dwellEnd) / Math.max(1e-6, departEnd - dwellEnd), 0, 1);
    nextDepartureEtaS = headwayS - cyclePosS + dwellEnd;
  } else {
    phase = 'in-transit';
    boardingProgress = clamp((cyclePosS - departEnd) / Math.max(1e-6, headwayS - departEnd), 0, 1);
    nextDepartureEtaS = headwayS - cyclePosS + dwellEnd;
  }

  out.stationId = station.id;
  out.lineClass = lineClass;
  out.relayStage = relay.stage;
  out.headwayS = headwayS;
  out.nextDepartureEtaS = Math.max(0, nextDepartureEtaS);
  out.dwellRemainingS = Math.max(0, dwellRemainingS);
  out.boardingPhase = phase;
  out.boardingProgress = boardingProgress;
  out.doorsOpen = doorsOpen;
  out.corridorSpeedFactor = relay.speedBoostFactor;
  out.onSafeLandStrip = !isTransitPosOnOptionBWindow(world.ring, station.surfacePos);
}

/** Computes a deterministic multi-hop corridor ETA incorporating M5 relay boosts & platform wait. */
export function estimateMultiHopCorridorEta(
  world: World,
  route: TransitRoute,
  originStation?: Pick<TransitStation, 'id' | 'kind' | 'surfacePos'> | null,
): MultiHopCorridorEta {
  const uniqueIds = new Set<string>();
  const hopsOut: MultiHopCorridorHopEta[] = [];
  let totalBaseDurationS = 0;
  let totalBoostedDurationS = 0;

  for (let i = 0; i < route.hops.length; i++) {
    const hop = route.hops[i];
    if (!hop) continue;
    uniqueIds.add(hop.fromId);
    uniqueIds.add(hop.toId);
    const fromRelay = getTransitRelayState(world, hop.fromId);
    const toRelay = getTransitRelayState(world, hop.toId);
    const speedMultiplier = (fromRelay.speedBoostFactor + toRelay.speedBoostFactor) * 0.5;
    const lineClass: TransitLineClass = hop.lineId >= 10 ? 'rim-wall' : 'tube';
    const baseDur = Number.isFinite(hop.durationS) && hop.durationS > 0 ? hop.durationS : 0;
    const boostedDur = baseDur / Math.max(0.5, speedMultiplier);
    totalBaseDurationS += baseDur;
    totalBoostedDurationS += boostedDur;
    hopsOut.push({
      fromId: hop.fromId,
      toId: hop.toId,
      lineClass,
      baseDurationS: baseDur,
      boostedDurationS: boostedDur,
      speedMultiplier,
      distanceM: Number.isFinite(hop.distanceM) ? Math.max(0, hop.distanceM) : 0,
    });
  }

  const boost = computeCorridorRelayBoost(world, [...uniqueIds]);
  let initialWaitS = 0;
  if (originStation) {
    const firstLine: TransitLineClass = hopsOut[0]?.lineClass ?? 'tube';
    const sample = createTransitTimetableSample();
    sampleCorridorTimetableInto(world, originStation, firstLine, sample);
    initialWaitS = sample.doorsOpen ? 0 : sample.nextDepartureEtaS;
  }

  const effectiveSpeedFactor =
    totalBoostedDurationS > 1e-6 ? totalBaseDurationS / totalBoostedDurationS : 1;

  return {
    totalBaseDurationS,
    totalBoostedDurationS,
    initialWaitS,
    totalDoorToDoorS: initialWaitS + totalBoostedDurationS,
    effectiveSpeedFactor,
    boost,
    hops: hopsOut,
  };
}
