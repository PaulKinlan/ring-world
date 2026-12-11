// Auto-discovered M5-C Gear Progression & Station Repair system (`order: 234`,
// strictly dormant unless `?flags=survival` or `setGearEnabled(world, true)`).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringNowS } from '../clock/clock.ts';
import { computeSimTimestampShiftS, shiftSimTimestamp } from '../clock/timestamp-bridge.ts';
import type { System, World } from '../core/types.ts';
import { getCraftState } from '../craft/state.ts';
import { countPackItem, removePackItem } from '../inventory/pack.ts';
import { getInventoryPack } from '../inventory/system.ts';
import { computeAlertLevel } from '../survival/model.ts';
import { getSurvivalState, setSurvivalShelterPos, survivalEnabled } from '../survival/system.ts';
import { transitSegmentKey } from '../transit/source.ts';
import { isTransitSegmentRepaired, repairTransitSegment } from '../transit/state.ts';
import { getSuitGearSpec, getSurveyLensSpec } from './catalog.ts';
import { isGearPosOnOptionBWindow, normaliseGearPosSafe } from './option-b.ts';
import {
  DEFAULT_BEACON_SHELTER_RADIUS_M,
  GEAR_FLAG,
  GEAR_SNAPSHOT_VERSION,
  GEAR_SYSTEM_ORDER,
  type GearCostEntry,
  type GearHudDetail,
  type GearOperationResult,
  type GearSnapshot,
  type GearState,
  MAX_DEPLOYED_BEACONS,
  MAX_LIGHT_RELAYS,
  type ShelterBeaconRecord,
  type SuitGearTier,
  type SurveyLensId,
} from './types.ts';

interface GearRuntime {
  enabledOverride: boolean | undefined;
  lastRing: RingSpec | null;
  ringKey: string;
  activeLens: SurveyLensId;
  equippedSuit: SuitGearTier;
  unlockedLenses: Set<SurveyLensId>;
  unlockedSuits: Set<SuitGearTier>;
  beacons: ShelterBeaconRecord[];
  activeBeaconId: string | null;
  repairedTransitSegments: Set<string>;
  repairedLightMask: number;
  nextBeaconSeq: number;
  hasPrevAir: boolean;
  prevAir: number;
  hasPrevWarmth: boolean;
  prevWarmth: number;
  appliedPressurized: boolean;
  readonly state: GearState;
  readonly hudDetail: GearHudDetail;
}

const runtimes = new WeakMap<World, GearRuntime>();

function activeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec) return 'no-ring';
  return `${spec.ringClass}:${spec.seed}`;
}

function bitmaskCount(mask: number): number {
  let m = mask >>> 0;
  let n = 0;
  while (m !== 0) {
    n += m & 1;
    m >>>= 1;
  }
  return n;
}

function lensMask(unlocked: ReadonlySet<SurveyLensId>): number {
  let mask = 0;
  if (unlocked.has('standard')) mask |= 1 << 0;
  if (unlocked.has('long-range')) mask |= 1 << 1;
  if (unlocked.has('script-decoder')) mask |= 1 << 2;
  if (unlocked.has('thermal-scanner')) mask |= 1 << 3;
  return mask;
}

function suitMask(unlocked: ReadonlySet<SuitGearTier>): number {
  let mask = 0;
  if (unlocked.has('none')) mask |= 1 << 0;
  if (unlocked.has('climbing-rig')) mask |= 1 << 1;
  if (unlocked.has('pressurized-rim-suit')) mask |= 1 << 2;
  return mask;
}

function createInitialRuntime(world: World): GearRuntime {
  const active = world.flags.has(GEAR_FLAG);
  const ringKey = activeRingKey(world.ring);
  const unlockedLenses = new Set<SurveyLensId>(['standard']);
  const unlockedSuits = new Set<SuitGearTier>(['none']);
  const beacons: ShelterBeaconRecord[] = [];
  const state: GearState = {
    active,
    activeLens: 'standard',
    equippedSuit: 'none',
    pressurized: false,
    climbGripFactor: 1.0,
    warmthProtection: 0,
    surveyRangeFactor: 1.0,
    scriptDecodeRangeM: 0,
    thermalRevealRangeM: 0,
    unlockedLenses: 1,
    unlockedSuits: 1,
    deployedBeaconCount: 0,
    activeBeaconId: null,
    repairedTransitCount: 0,
    repairedLightMask: 0,
    repairedLightCount: 0,
  };
  const hudDetail: GearHudDetail = {
    active,
    visible: active,
    activeLens: 'standard',
    unlockedLensIds: ['standard'],
    equippedSuit: 'none',
    unlockedSuitTiers: ['none'],
    pressurized: false,
    climbGripFactor: 1.0,
    warmthProtection: 0,
    surveyRangeFactor: 1.0,
    scriptDecodeRangeM: 0,
    thermalRevealRangeM: 0,
    activeBeaconId: null,
    beacons: [],
    repairedTransitCount: 0,
    repairedLightMask: 0,
    repairedLightCount: 0,
  };
  return {
    enabledOverride: undefined,
    lastRing: world.ring,
    ringKey,
    activeLens: 'standard',
    equippedSuit: 'none',
    unlockedLenses,
    unlockedSuits,
    beacons,
    activeBeaconId: null,
    repairedTransitSegments: new Set<string>(),
    repairedLightMask: 0,
    nextBeaconSeq: 1,
    hasPrevAir: false,
    prevAir: 100,
    hasPrevWarmth: false,
    prevWarmth: 100,
    appliedPressurized: false,
    state,
    hudDetail,
  };
}

function getOrCreateRuntime(world: World): GearRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = createInitialRuntime(world);
    runtimes.set(world, rt);
  }
  return rt;
}

const MAX_SAFE_RING_COORD = 1e15;
const MAX_IMPORT_ENUM_SCAN = 64;
const MAX_IMPORT_BEACON_SCAN = 256;
const MAX_IMPORT_TRANSIT_SEGMENTS = 1024;
const MAX_IMPORT_ID_LEN = 64;
const MIN_BEACON_SHELTER_RADIUS_M = 1;
const MAX_BEACON_SHELTER_RADIUS_M = 256;

function isValidRingSpec(spec: RingSpec | null | undefined): spec is RingSpec {
  return (
    spec != null &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0
  );
}

function isFiniteRingPos(pos: Readonly<RingPos> | null | undefined): pos is Readonly<RingPos> {
  return (
    pos != null &&
    typeof pos === 'object' &&
    typeof pos.ts0 === 'number' &&
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_SAFE_RING_COORD &&
    typeof pos.s === 'number' &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_SAFE_RING_COORD &&
    typeof pos.u === 'number' &&
    Number.isFinite(pos.u) &&
    Math.abs(pos.u) <= MAX_SAFE_RING_COORD &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.h) &&
    Math.abs(pos.h) <= MAX_SAFE_RING_COORD
  );
}

function clearAppliedPressurized(world: World, rt: GearRuntime): void {
  if (!rt.appliedPressurized) return;
  rt.appliedPressurized = false;
  if (survivalEnabled(world)) {
    const craft = getCraftState(world);
    if (craft?.mounted === true && craft.tier === 'ship') return;
    getSurvivalState(world).pressurized = false;
  }
}

function syncRingReset(world: World, rt: GearRuntime): boolean {
  const key = activeRingKey(world.ring);
  if (rt.lastRing === world.ring && key === rt.ringKey) return false;
  rt.lastRing = world.ring;
  rt.ringKey = key;
  rt.beacons.length = 0;
  rt.hudDetail.beacons.length = 0;
  rt.activeBeaconId = null;
  rt.repairedTransitSegments.clear();
  rt.repairedLightMask = 0;
  rt.hasPrevAir = false;
  rt.hasPrevWarmth = false;
  clearAppliedPressurized(world, rt);
  if (survivalEnabled(world)) {
    setSurvivalShelterPos(world, null);
  }
  return true;
}

function allocateBeaconId(rt: GearRuntime): string {
  let seq =
    Number.isSafeInteger(rt.nextBeaconSeq) &&
    rt.nextBeaconSeq >= 1 &&
    rt.nextBeaconSeq < Number.MAX_SAFE_INTEGER
      ? rt.nextBeaconSeq
      : 1;
  while (rt.beacons.some((b) => b.id === `beacon-${seq}`)) {
    seq = seq + 1 < Number.MAX_SAFE_INTEGER ? seq + 1 : 1;
  }
  rt.nextBeaconSeq = seq + 1 < Number.MAX_SAFE_INTEGER ? seq + 1 : 1;
  return `beacon-${seq}`;
}

function syncDerivedState(world: World, rt: GearRuntime, syncUiLists: boolean): void {
  const active = gearEnabled(world);
  const lens = getSurveyLensSpec(rt.activeLens);
  const suit = getSuitGearSpec(rt.equippedSuit);

  const s = rt.state;
  s.active = active;
  s.activeLens = rt.activeLens;
  s.equippedSuit = rt.equippedSuit;
  s.pressurized = suit?.pressurized ?? false;
  s.climbGripFactor = suit?.climbGripFactor ?? 1.0;
  s.warmthProtection = suit?.warmthProtection ?? 0;
  s.surveyRangeFactor = lens?.surveyRangeFactor ?? 1.0;
  s.scriptDecodeRangeM = lens?.scriptDecodeRangeM ?? 0;
  s.thermalRevealRangeM = lens?.thermalRevealRangeM ?? 0;
  s.unlockedLenses = lensMask(rt.unlockedLenses);
  s.unlockedSuits = suitMask(rt.unlockedSuits);
  s.deployedBeaconCount = rt.beacons.length;
  s.activeBeaconId = rt.activeBeaconId;
  s.repairedTransitCount = rt.repairedTransitSegments.size;
  s.repairedLightMask = rt.repairedLightMask >>> 0;
  s.repairedLightCount = bitmaskCount(rt.repairedLightMask);

  const d = rt.hudDetail;
  d.active = active;
  d.visible = active;
  d.activeLens = s.activeLens;
  d.equippedSuit = s.equippedSuit;
  d.pressurized = s.pressurized;
  d.climbGripFactor = s.climbGripFactor;
  d.warmthProtection = s.warmthProtection;
  d.surveyRangeFactor = s.surveyRangeFactor;
  d.scriptDecodeRangeM = s.scriptDecodeRangeM;
  d.thermalRevealRangeM = s.thermalRevealRangeM;
  d.activeBeaconId = s.activeBeaconId;
  d.repairedTransitCount = s.repairedTransitCount;
  d.repairedLightMask = s.repairedLightMask;
  d.repairedLightCount = s.repairedLightCount;

  if (syncUiLists) {
    d.unlockedLensIds.length = 0;
    for (const id of rt.unlockedLenses) d.unlockedLensIds.push(id);
    d.unlockedSuitTiers.length = 0;
    for (const tier of rt.unlockedSuits) d.unlockedSuitTiers.push(tier);
    d.beacons.length = 0;
    for (let i = 0; i < rt.beacons.length; i++) {
      const b = rt.beacons[i];
      if (!b) continue;
      d.beacons.push({ ...b, pos: { ...b.pos } });
    }
  }
}

function consumeMaterialsIfRequired(
  world: World,
  costs: readonly GearCostEntry[],
  consumeMaterials: boolean,
): boolean {
  if (!consumeMaterials || costs.length === 0) return true;
  const pack = getInventoryPack(world);
  for (let i = 0; i < costs.length; i++) {
    const req = costs[i];
    if (!req) continue;
    if (countPackItem(pack, req.itemId) < req.count) return false;
  }
  for (let i = 0; i < costs.length; i++) {
    const req = costs[i];
    if (!req) continue;
    removePackItem(pack, req.itemId, req.count);
  }
  return true;
}

/** True when opt-in survival gear progression is enabled on `world`. */
export function gearEnabled(world: World): boolean {
  const rt = runtimes.get(world);
  if (rt && rt.enabledOverride !== undefined) return rt.enabledOverride;
  return world.flags.has(GEAR_FLAG);
}

/** Programmatically enables or disables `sim-gear` (`undefined` defers to `world.flags`). */
export function setGearEnabled(world: World, enabled: boolean | undefined): void {
  const rt = getOrCreateRuntime(world);
  rt.enabledOverride = enabled;
  syncRingReset(world, rt);
  if (!gearEnabled(world)) {
    rt.hasPrevAir = false;
    rt.hasPrevWarmth = false;
    clearAppliedPressurized(world, rt);
  }
  syncDerivedState(world, rt, true);
}

/** Returns zero-allocation per-world gear state snapshot. */
export function getGearState(world: World): GearState {
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  syncDerivedState(world, rt, false);
  return rt.state;
}

/** Returns UI-ready gear summary reusing preallocated payload fields. */
export function getGearHudDetail(world: World): GearHudDetail {
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  syncDerivedState(world, rt, true);
  return rt.hudDetail;
}

/** Unlocks a survey lens (optionally consuming inventory salvage) and selects it cleanly. */
export function unlockSurveyLens(
  world: World,
  lensId: SurveyLensId,
  consumeMaterials = true,
  autoSelect = true,
): GearOperationResult {
  if (!gearEnabled(world)) return { ok: false, reason: 'inactive' };
  const spec = getSurveyLensSpec(lensId);
  if (!spec) return { ok: false, reason: 'unknown-id' };
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  if (rt.unlockedLenses.has(lensId)) return { ok: false, reason: 'already-unlocked' };
  if (!consumeMaterialsIfRequired(world, spec.costs, consumeMaterials)) {
    return { ok: false, reason: 'missing-materials' };
  }
  rt.unlockedLenses.add(lensId);
  if (autoSelect) rt.activeLens = lensId;
  syncDerivedState(world, rt, true);
  obs.event('gear.lens.unlocked', { lensId });
  return { ok: true, reason: 'ok' };
}

/** Selects a previously unlocked survey lens. */
export function selectSurveyLens(world: World, lensId: SurveyLensId): GearOperationResult {
  if (!gearEnabled(world)) return { ok: false, reason: 'inactive' };
  const spec = getSurveyLensSpec(lensId);
  if (!spec) return { ok: false, reason: 'unknown-id' };
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  if (!rt.unlockedLenses.has(lensId)) return { ok: false, reason: 'not-unlocked' };
  rt.activeLens = lensId;
  syncDerivedState(world, rt, true);
  return { ok: true, reason: 'ok' };
}

/** Unlocks a suit tier (optionally consuming pack materials) and equips it. */
export function unlockAndEquipSuitGear(
  world: World,
  suitTier: SuitGearTier,
  consumeMaterials = true,
): GearOperationResult {
  if (!gearEnabled(world)) return { ok: false, reason: 'inactive' };
  const spec = getSuitGearSpec(suitTier);
  if (!spec) return { ok: false, reason: 'unknown-id' };
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  if (!rt.unlockedSuits.has(suitTier)) {
    if (!consumeMaterialsIfRequired(world, spec.costs, consumeMaterials)) {
      return { ok: false, reason: 'missing-materials' };
    }
    rt.unlockedSuits.add(suitTier);
  }
  rt.equippedSuit = suitTier;
  if (!spec.pressurized) clearAppliedPressurized(world, rt);
  syncDerivedState(world, rt, true);
  obs.event('gear.suit.equipped', { suitTier, pressurized: spec.pressurized ? 1 : 0 });
  return { ok: true, reason: 'ok' };
}

/** Switches between already unlocked suit tiers without spending extra resources. */
export function setEquippedSuitGear(world: World, suitTier: SuitGearTier): GearOperationResult {
  if (!gearEnabled(world)) return { ok: false, reason: 'inactive' };
  const spec = getSuitGearSpec(suitTier);
  if (!spec) return { ok: false, reason: 'unknown-id' };
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  if (!rt.unlockedSuits.has(suitTier)) return { ok: false, reason: 'not-unlocked' };
  rt.equippedSuit = suitTier;
  if (!spec.pressurized) clearAppliedPressurized(world, rt);
  syncDerivedState(world, rt, true);
  return { ok: true, reason: 'ok' };
}

/**
 * Deploys a shelter respawn beacon at `pos` (defaulting to player's current ring pos), registers it
 * with `sim-survival`'s `setSurvivalShelterPos`, and bounds total per-ring beacons to `MAX_DEPLOYED_BEACONS`.
 */
export function deployShelterBeacon(
  world: World,
  opts: {
    pos?: Readonly<RingPos>;
    label?: string;
    consumeBeaconItem?: boolean;
  } = {},
): GearOperationResult {
  if (!gearEnabled(world) || !world.ring) return { ok: false, reason: 'inactive' };
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  if (rt.beacons.length >= MAX_DEPLOYED_BEACONS) {
    return { ok: false, reason: 'limit-reached' };
  }
  const rawPos = opts.pos ?? world.view.pos;
  if (!isFiniteRingPos(rawPos) || !isValidRingSpec(world.ring)) {
    return { ok: false, reason: 'invalid-target' };
  }
  const circM = world.ring.circumferenceM;
  const pos = normaliseGearPosSafe(rawPos, circM);
  if (
    !isFiniteRingPos(pos) ||
    Math.abs(pos.u) > world.ring.widthM * 0.5 ||
    isGearPosOnOptionBWindow(world.ring, pos)
  ) {
    return { ok: false, reason: 'invalid-target' };
  }
  const consumeItem = opts.consumeBeaconItem ?? true;
  if (consumeItem) {
    const pack = getInventoryPack(world);
    if (countPackItem(pack, 'shelter-beacon') < 1) {
      return { ok: false, reason: 'missing-materials' };
    }
    removePackItem(pack, 'shelter-beacon', 1);
  }

  const id = allocateBeaconId(rt);
  const rawLabel =
    typeof opts.label === 'string' ? opts.label.trim().slice(0, MAX_IMPORT_ID_LEN) : '';
  const label = rawLabel || `Shelter Beacon ${rt.beacons.length + 1}`;
  const rec: ShelterBeaconRecord = {
    id,
    label,
    ringKey: rt.ringKey,
    pos,
    radiusM: DEFAULT_BEACON_SHELTER_RADIUS_M,
    deployedAtTimeS: Math.max(0, ringNowS(world.clock)),
  };
  rt.beacons.push(rec);
  rt.activeBeaconId = id;
  if (survivalEnabled(world)) {
    setSurvivalShelterPos(world, rec.pos, rec.radiusM);
  }
  syncDerivedState(world, rt, true);
  obs.event('gear.beacon.deployed', { count: rt.beacons.length });
  return { ok: true, reason: 'ok' };
}

/** Rebinds active respawn beacon to another deployed beacon on the current ring. */
export function activateShelterBeacon(world: World, beaconId: string): GearOperationResult {
  if (!gearEnabled(world) || !world.ring) return { ok: false, reason: 'inactive' };
  if (typeof beaconId !== 'string') return { ok: false, reason: 'unknown-id' };
  const targetId = beaconId.trim();
  if (!targetId || targetId.length > MAX_IMPORT_ID_LEN) {
    return { ok: false, reason: 'unknown-id' };
  }
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  const match = rt.beacons.find((b) => b.id === targetId);
  if (!match) return { ok: false, reason: 'unknown-id' };
  rt.activeBeaconId = match.id;
  if (survivalEnabled(world)) {
    setSurvivalShelterPos(world, match.pos, match.radiusM);
  }
  syncDerivedState(world, rt, true);
  return { ok: true, reason: 'ok' };
}

/** Repairs a damaged transit relay segment using a `'transit-relay-kit'` when `consumeKit` is true. */
export function repairTransitRelayWithGear(
  world: World,
  fromStationId: string,
  toStationId: string,
  consumeKit = true,
): GearOperationResult {
  if (!gearEnabled(world) || !world.ring) return { ok: false, reason: 'inactive' };
  if (!isValidRingSpec(world.ring)) return { ok: false, reason: 'invalid-target' };
  if (typeof fromStationId !== 'string' || typeof toStationId !== 'string') {
    return { ok: false, reason: 'invalid-target' };
  }
  const fromId = fromStationId.trim();
  const toId = toStationId.trim();
  if (!fromId || !toId || fromId === toId) {
    return { ok: false, reason: 'invalid-target' };
  }
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  const key = transitSegmentKey(fromId, toId);
  if (rt.repairedTransitSegments.has(key) || isTransitSegmentRepaired(world, fromId, toId)) {
    return { ok: false, reason: 'already-repaired' };
  }
  if (consumeKit) {
    const pack = getInventoryPack(world);
    if (countPackItem(pack, 'transit-relay-kit') < 1) {
      return { ok: false, reason: 'missing-materials' };
    }
    removePackItem(pack, 'transit-relay-kit', 1);
  }
  rt.repairedTransitSegments.add(key);
  repairTransitSegment(world, fromId, toId);
  syncDerivedState(world, rt, true);
  obs.event('gear.transit.repaired', { total: rt.repairedTransitSegments.size });
  return { ok: true, reason: 'ok' };
}

/**
 * Repairs an artificial-light axis/track-sun relay index (`0..31`) compatible with
 * `surveyArtificialRay(..., { repairedMask })`, optionally consuming one `'conduit-cell'`.
 */
export function repairArtificialLightRelay(
  world: World,
  relayIndex: number,
  consumeCell = true,
): GearOperationResult {
  if (!gearEnabled(world) || !world.ring) return { ok: false, reason: 'inactive' };
  if (!isValidRingSpec(world.ring)) return { ok: false, reason: 'invalid-target' };
  if (!Number.isInteger(relayIndex) || relayIndex < 0 || relayIndex >= MAX_LIGHT_RELAYS) {
    return { ok: false, reason: 'invalid-target' };
  }
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  const bit = 1 << relayIndex;
  if ((rt.repairedLightMask & bit) !== 0) {
    return { ok: false, reason: 'already-repaired' };
  }
  if (consumeCell) {
    const pack = getInventoryPack(world);
    if (countPackItem(pack, 'conduit-cell') < 1) {
      return { ok: false, reason: 'missing-materials' };
    }
    removePackItem(pack, 'conduit-cell', 1);
  }
  rt.repairedLightMask = (rt.repairedLightMask | bit) >>> 0;
  syncDerivedState(world, rt, true);
  obs.event('gear.light_relay.repaired', { relayIndex, count: bitmaskCount(rt.repairedLightMask) });
  return { ok: true, reason: 'ok' };
}

/** Exports deterministic JSON-serializable state for localStorage / session persistence. */
export function exportGearSnapshot(world: World): GearSnapshot {
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  return {
    version: GEAR_SNAPSHOT_VERSION,
    ringKey: rt.ringKey,
    activeLens: rt.activeLens,
    equippedSuit: rt.equippedSuit,
    unlockedLensIds: Array.from(rt.unlockedLenses),
    unlockedSuitTiers: Array.from(rt.unlockedSuits),
    activeBeaconId: rt.activeBeaconId,
    beacons: rt.beacons.map((b) => ({ ...b, pos: { ...b.pos } })),
    repairedTransitSegments: Array.from(rt.repairedTransitSegments),
    repairedLightMask: rt.repairedLightMask >>> 0,
    nextBeaconSeq: rt.nextBeaconSeq,
  };
}

/** Restores gear progression, active beacons, and repairs from a saved snapshot. */
export function importGearSnapshot(world: World, snapshot: GearSnapshot): boolean {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    snapshot.version !== GEAR_SNAPSHOT_VERSION ||
    typeof snapshot.ringKey !== 'string'
  ) {
    return false;
  }
  if (world.ring && !isValidRingSpec(world.ring)) {
    return false;
  }
  const rt = getOrCreateRuntime(world);
  syncRingReset(world, rt);
  rt.unlockedLenses.clear();
  rt.unlockedLenses.add('standard');
  if (Array.isArray(snapshot.unlockedLensIds)) {
    const lensLimit = Math.min(snapshot.unlockedLensIds.length, MAX_IMPORT_ENUM_SCAN);
    for (let i = 0; i < lensLimit; i++) {
      const id = snapshot.unlockedLensIds[i];
      if (id !== undefined && getSurveyLensSpec(id)) rt.unlockedLenses.add(id);
    }
  }
  rt.activeLens = rt.unlockedLenses.has(snapshot.activeLens) ? snapshot.activeLens : 'standard';

  rt.unlockedSuits.clear();
  rt.unlockedSuits.add('none');
  if (Array.isArray(snapshot.unlockedSuitTiers)) {
    const suitLimit = Math.min(snapshot.unlockedSuitTiers.length, MAX_IMPORT_ENUM_SCAN);
    for (let i = 0; i < suitLimit; i++) {
      const tier = snapshot.unlockedSuitTiers[i];
      if (tier !== undefined && getSuitGearSpec(tier)) rt.unlockedSuits.add(tier);
    }
  }
  rt.equippedSuit = rt.unlockedSuits.has(snapshot.equippedSuit) ? snapshot.equippedSuit : 'none';
  if (!getSuitGearSpec(rt.equippedSuit)?.pressurized) {
    clearAppliedPressurized(world, rt);
  }

  rt.beacons.length = 0;
  rt.repairedTransitSegments.clear();
  let maxImportedSeq = 0;
  if (snapshot.ringKey === rt.ringKey) {
    const seenIds = new Set<string>();
    const circM = world.ring?.circumferenceM;
    const halfWidthM = world.ring ? world.ring.widthM * 0.5 : Number.POSITIVE_INFINITY;
    if (Array.isArray(snapshot.beacons)) {
      const beaconLimit = Math.min(snapshot.beacons.length, MAX_IMPORT_BEACON_SCAN);
      for (let i = 0; i < beaconLimit; i++) {
        if (rt.beacons.length >= MAX_DEPLOYED_BEACONS) break;
        const b = snapshot.beacons[i];
        if (!b || typeof b !== 'object' || typeof b.id !== 'string') continue;
        const id = b.id.trim();
        if (!id || id.length > MAX_IMPORT_ID_LEN || seenIds.has(id) || !isFiniteRingPos(b.pos)) {
          continue;
        }
        const pos =
          circM !== undefined && Number.isFinite(circM) && circM > 0
            ? normaliseGearPosSafe(b.pos, circM)
            : { ts0: b.pos.ts0, s: b.pos.s, u: b.pos.u, h: b.pos.h };
        if (
          !isFiniteRingPos(pos) ||
          Math.abs(pos.u) > halfWidthM ||
          isGearPosOnOptionBWindow(world.ring, pos)
        ) {
          continue;
        }
        seenIds.add(id);
        if (id.startsWith('beacon-')) {
          const seqNum = Number(id.slice(7));
          if (
            Number.isSafeInteger(seqNum) &&
            seqNum >= 1 &&
            seqNum < Number.MAX_SAFE_INTEGER - 1 &&
            seqNum > maxImportedSeq
          ) {
            maxImportedSeq = seqNum;
          }
        }
        const radiusM =
          typeof b.radiusM === 'number' && Number.isFinite(b.radiusM) && b.radiusM > 0
            ? Math.min(
                MAX_BEACON_SHELTER_RADIUS_M,
                Math.max(MIN_BEACON_SHELTER_RADIUS_M, b.radiusM),
              )
            : DEFAULT_BEACON_SHELTER_RADIUS_M;
        const trimmedLabel =
          typeof b.label === 'string' ? b.label.trim().slice(0, MAX_IMPORT_ID_LEN) : '';
        const label =
          trimmedLabel.length > 0 ? trimmedLabel : `Shelter Beacon ${rt.beacons.length + 1}`;
        const deployedAtTimeS =
          typeof b.deployedAtTimeS === 'number' && Number.isFinite(b.deployedAtTimeS)
            ? Math.max(0, b.deployedAtTimeS)
            : 0;
        rt.beacons.push({
          id,
          label,
          ringKey: rt.ringKey,
          pos,
          radiusM,
          deployedAtTimeS,
        });
      }
      if (rt.beacons.length > 0) {
        const shiftS = computeSimTimestampShiftS(
          rt.beacons.map((b) => b.deployedAtTimeS),
          world.clock,
        );
        if (shiftS !== 0) {
          for (let i = 0; i < rt.beacons.length; i++) {
            const b = rt.beacons[i] as ShelterBeaconRecord;
            rt.beacons[i] = {
              ...b,
              deployedAtTimeS: shiftSimTimestamp(b.deployedAtTimeS, shiftS),
            };
          }
        }
      }
    }
    const targetActiveId =
      typeof snapshot.activeBeaconId === 'string' ? snapshot.activeBeaconId.trim() : '';
    const activeBeacon =
      targetActiveId.length > 0 && targetActiveId.length <= MAX_IMPORT_ID_LEN
        ? (rt.beacons.find((b) => b.id === targetActiveId) ?? null)
        : null;
    rt.activeBeaconId = activeBeacon ? activeBeacon.id : null;
    if (survivalEnabled(world)) {
      if (activeBeacon) {
        setSurvivalShelterPos(world, activeBeacon.pos, activeBeacon.radiusM);
      } else {
        setSurvivalShelterPos(world, null);
      }
    }
    if (Array.isArray(snapshot.repairedTransitSegments)) {
      const segLimit = Math.min(
        snapshot.repairedTransitSegments.length,
        MAX_IMPORT_TRANSIT_SEGMENTS,
      );
      for (let i = 0; i < segLimit; i++) {
        const seg = snapshot.repairedTransitSegments[i];
        if (typeof seg !== 'string') continue;
        const sep = seg.indexOf('|');
        if (sep <= 0 || sep >= seg.length - 1 || seg.indexOf('|', sep + 1) !== -1) continue;
        const fromId = seg.slice(0, sep).trim();
        const toId = seg.slice(sep + 1).trim();
        if (
          !fromId ||
          !toId ||
          fromId === toId ||
          fromId.length > MAX_IMPORT_ID_LEN ||
          toId.length > MAX_IMPORT_ID_LEN
        ) {
          continue;
        }
        const canonical = transitSegmentKey(fromId, toId);
        rt.repairedTransitSegments.add(canonical);
        repairTransitSegment(world, fromId, toId);
      }
    }
    rt.repairedLightMask =
      typeof snapshot.repairedLightMask === 'number' && Number.isFinite(snapshot.repairedLightMask)
        ? snapshot.repairedLightMask >>> 0
        : 0;
  } else {
    rt.activeBeaconId = null;
    rt.repairedLightMask = 0;
    if (survivalEnabled(world)) {
      setSurvivalShelterPos(world, null);
    }
  }
  rt.hasPrevAir = false;
  rt.hasPrevWarmth = false;
  const rawSeq =
    typeof snapshot.nextBeaconSeq === 'number' &&
    Number.isSafeInteger(snapshot.nextBeaconSeq) &&
    snapshot.nextBeaconSeq >= 1 &&
    snapshot.nextBeaconSeq < Number.MAX_SAFE_INTEGER
      ? snapshot.nextBeaconSeq
      : 1;
  rt.nextBeaconSeq = Math.max(rawSeq, maxImportedSeq + 1);
  syncDerivedState(world, rt, true);
  return true;
}

/** Auto-discovered gear progression & suit life-support system (`order: 234`). */
export const system: System = {
  name: 'gear',
  order: GEAR_SYSTEM_ORDER,
  tick(world: World, dtS: number): void {
    const rt = runtimes.get(world);
    const enabled =
      rt && rt.enabledOverride !== undefined ? rt.enabledOverride : world.flags.has(GEAR_FLAG);
    if (!enabled) {
      if (rt) {
        const ringChanged = syncRingReset(world, rt);
        rt.state.active = false;
        rt.hudDetail.active = false;
        rt.hudDetail.visible = false;
        rt.hasPrevAir = false;
        rt.hasPrevWarmth = false;
        clearAppliedPressurized(world, rt);
        if (ringChanged) {
          syncDerivedState(world, rt, true);
        }
      }
      return;
    }

    const activeRt = rt ?? getOrCreateRuntime(world);
    if (syncRingReset(world, activeRt)) {
      syncDerivedState(world, activeRt, true);
    }

    const suit = getSuitGearSpec(activeRt.equippedSuit);
    const state = activeRt.state;
    state.active = true;
    activeRt.hudDetail.active = true;
    activeRt.hudDetail.visible = true;
    const suitPressurized = suit?.pressurized ?? false;
    const suitGrip = suit?.climbGripFactor ?? 1.0;
    const suitWarmth = suit?.warmthProtection ?? 0;
    state.pressurized = suitPressurized;
    state.climbGripFactor = suitGrip;
    state.warmthProtection = suitWarmth;
    activeRt.hudDetail.pressurized = suitPressurized;
    activeRt.hudDetail.climbGripFactor = suitGrip;
    activeRt.hudDetail.warmthProtection = suitWarmth;

    if (survivalEnabled(world)) {
      const survival = getSurvivalState(world);
      if (survival.needsRespawn) {
        clearAppliedPressurized(world, activeRt);
        activeRt.hasPrevAir = false;
        activeRt.hasPrevWarmth = false;
        void dtS;
        return;
      }
      let survivalModified = false;
      if (state.pressurized) {
        survival.pressurized = true;
        activeRt.appliedPressurized = true;
        if (
          activeRt.hasPrevAir &&
          Number.isFinite(survival.air) &&
          survival.air < activeRt.prevAir
        ) {
          survival.air = activeRt.prevAir;
          survivalModified = true;
        }
        if (Number.isFinite(survival.air)) {
          const nextHypoxia = survival.air < 25;
          if (survival.hazards.hypoxia !== nextHypoxia) {
            survival.hazards.hypoxia = nextHypoxia;
            survivalModified = true;
          }
        }
      } else {
        clearAppliedPressurized(world, activeRt);
      }
      if (
        state.warmthProtection > 0 &&
        activeRt.hasPrevWarmth &&
        Number.isFinite(survival.warmth)
      ) {
        const drop = activeRt.prevWarmth - survival.warmth;
        if (drop > 0) {
          survival.warmth = Math.min(100, survival.warmth + drop * state.warmthProtection);
          survival.hazards.chilled = survival.warmth < 25;
          survivalModified = true;
        }
      }
      if (survivalModified) {
        survival.alert = computeAlertLevel(survival);
      }
      // Re-sample finite post-suit vitals for next-tick delta regulation cleanly.
      if (Number.isFinite(survival.air)) {
        activeRt.hasPrevAir = true;
        activeRt.prevAir = survival.air;
      } else {
        activeRt.hasPrevAir = false;
      }
      if (Number.isFinite(survival.warmth)) {
        activeRt.hasPrevWarmth = true;
        activeRt.prevWarmth = survival.warmth;
      } else {
        activeRt.hasPrevWarmth = false;
      }
      void dtS;
    } else {
      activeRt.hasPrevAir = false;
      activeRt.hasPrevWarmth = false;
      activeRt.appliedPressurized = false;
    }
  },
};
