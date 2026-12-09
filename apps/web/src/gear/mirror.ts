// Temporary local mirror matching @arcward/sim (`#1422`, PR #1424) and @arcward/ui
// (`#1439`, PR #1444) while both finish their 15m review cutoffs. Deleted before Ready PR.
import { normalisePos, type RingPos, type RingSpec } from '@arcward/core';

export const GEAR_FLAG = 'survival';
export const GEAR_SNAPSHOT_VERSION = 1;
export const MAX_DEPLOYED_BEACONS = 16;
export const MAX_LIGHT_RELAYS = 32;
export const DEFAULT_BEACON_SHELTER_RADIUS_M = 28;

export const GEAR_HUD_EVENT = 'arcward:gear';
export const GEAR_READY_EVENT = 'arcward:gear-ready';
export const GEAR_ACTION_EVENT = 'arcward:gear-action';

export type SurveyLensId = 'standard' | 'long-range' | 'script-decoder' | 'thermal-scanner';
export type SuitGearTier = 'none' | 'climbing-rig' | 'pressurized-rim-suit';

export type GearAction =
  | 'unlock-lens'
  | 'select-lens'
  | 'unlock-suit'
  | 'equip-suit'
  | 'deploy-beacon'
  | 'activate-beacon'
  | 'repair-station'
  | 'repair-light-relay';

export interface GearActionDetail {
  readonly action: GearAction;
  readonly lensId?: SurveyLensId;
  readonly suitTier?: SuitGearTier;
  readonly beaconId?: string;
  readonly label?: string;
  readonly fromStationId?: string;
  readonly toStationId?: string;
  readonly lightRelayIndex?: number;
}

export interface ShelterBeaconRecord {
  readonly id: string;
  readonly label: string;
  readonly ringKey: string;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly deployedAtTimeS: number;
}

export interface GearHudDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  readonly activeLens: SurveyLensId;
  readonly unlockedLensIds: SurveyLensId[];
  readonly equippedSuit: SuitGearTier;
  readonly unlockedSuitTiers: SuitGearTier[];
  readonly pressurized: boolean;
  readonly climbGripFactor: number;
  readonly warmthProtection: number;
  readonly surveyRangeFactor: number;
  readonly scriptDecodeRangeM: number;
  readonly thermalRevealRangeM: number;
  readonly activeBeaconId: string | null;
  readonly beacons: ShelterBeaconRecord[];
  readonly repairedTransitCount: number;
  readonly repairedLightMask: number;
  readonly repairedLightCount: number;
}

export interface GearSnapshot {
  readonly version: typeof GEAR_SNAPSHOT_VERSION;
  readonly ringKey: string;
  readonly activeLens: SurveyLensId;
  readonly equippedSuit: SuitGearTier;
  readonly unlockedLensIds: readonly SurveyLensId[];
  readonly unlockedSuitTiers: readonly SuitGearTier[];
  readonly activeBeaconId: string | null;
  readonly beacons: readonly ShelterBeaconRecord[];
  readonly repairedTransitSegments: readonly string[];
  readonly repairedLightMask: number;
  readonly nextBeaconSeq: number;
}

export interface GearOperationResult {
  readonly ok: boolean;
  readonly reason: string;
}

export interface MirrorWorld {
  ring: RingSpec | null;
  readonly flags: Set<string>;
  timeS: number;
  active: boolean;
  activeLens: SurveyLensId;
  unlockedLenses: Set<SurveyLensId>;
  equippedSuit: SuitGearTier;
  unlockedSuits: Set<SuitGearTier>;
  beacons: ShelterBeaconRecord[];
  activeBeaconId: string | null;
  repairedTransitSegments: Set<string>;
  repairedLightMask: number;
  nextBeaconSeq: number;
  pack: Map<string, number>;
}

const LENS_SPECS: Readonly<
  Record<
    SurveyLensId,
    {
      surveyRangeFactor: number;
      scriptDecodeRangeM: number;
      thermalRevealRangeM: number;
      costs: readonly { itemId: string; count: number }[];
    }
  >
> = {
  standard: { surveyRangeFactor: 1.0, scriptDecodeRangeM: 0, thermalRevealRangeM: 0, costs: [] },
  'long-range': {
    surveyRangeFactor: 2.25,
    scriptDecodeRangeM: 25,
    thermalRevealRangeM: 0,
    costs: [
      { itemId: 'builder-alloy', count: 1 },
      { itemId: 'resonator-shard', count: 1 },
    ],
  },
  'script-decoder': {
    surveyRangeFactor: 1.5,
    scriptDecodeRangeM: 180,
    thermalRevealRangeM: 0,
    costs: [
      { itemId: 'resonator-shard', count: 2 },
      { itemId: 'conduit-cell', count: 1 },
    ],
  },
  'thermal-scanner': {
    surveyRangeFactor: 1.75,
    scriptDecodeRangeM: 60,
    thermalRevealRangeM: 1_200,
    costs: [
      { itemId: 'resonator-shard', count: 1 },
      { itemId: 'conduit-cell', count: 2 },
    ],
  },
};

const SUIT_SPECS: Readonly<
  Record<
    SuitGearTier,
    {
      pressurized: boolean;
      climbGripFactor: number;
      warmthProtection: number;
      costs: readonly { itemId: string; count: number }[];
    }
  >
> = {
  none: { pressurized: false, climbGripFactor: 1.0, warmthProtection: 0, costs: [] },
  'climbing-rig': {
    pressurized: false,
    climbGripFactor: 1.35,
    warmthProtection: 0.35,
    costs: [
      { itemId: 'rope-coil', count: 1 },
      { itemId: 'insulated-wrap', count: 1 },
    ],
  },
  'pressurized-rim-suit': {
    pressurized: true,
    climbGripFactor: 1.5,
    warmthProtection: 0.65,
    costs: [
      { itemId: 'builder-alloy', count: 2 },
      { itemId: 'conduit-cell', count: 2 },
      { itemId: 'insulated-wrap', count: 1 },
    ],
  },
};

export function createWorld(flags: Iterable<string> = []): MirrorWorld {
  const f = new Set(flags);
  return {
    ring: null,
    flags: f,
    timeS: 0,
    active: f.has(GEAR_FLAG),
    activeLens: 'standard',
    unlockedLenses: new Set<SurveyLensId>(['standard']),
    equippedSuit: 'none',
    unlockedSuits: new Set<SuitGearTier>(['none']),
    beacons: [],
    activeBeaconId: null,
    repairedTransitSegments: new Set(),
    repairedLightMask: 0,
    nextBeaconSeq: 1,
    pack: new Map(),
  };
}

export function setGearEnabled(world: MirrorWorld, enabled: boolean): void {
  world.active = enabled;
}

export function setRing(
  world: MirrorWorld,
  spec: RingSpec,
  _spawn: RingPos,
  _look: readonly [number, number],
): void {
  world.ring = spec;
  world.beacons = [];
  world.activeBeaconId = null;
  world.repairedTransitSegments.clear();
  world.repairedLightMask = 0;
}

export function getInventoryPack(world: MirrorWorld): MirrorWorld {
  return world;
}

export function grantPackItem(
  pack: MirrorWorld,
  itemId: string,
  count: number,
  _active = true,
): void {
  pack.pack.set(itemId, (pack.pack.get(itemId) ?? 0) + count);
}

function consumeCosts(
  world: MirrorWorld,
  costs: readonly { itemId: string; count: number }[],
): boolean {
  for (const c of costs) {
    if ((world.pack.get(c.itemId) ?? 0) < c.count) return false;
  }
  for (const c of costs) {
    world.pack.set(c.itemId, (world.pack.get(c.itemId) ?? 0) - c.count);
  }
  return true;
}

export function unlockSurveyLens(world: MirrorWorld, lensId: SurveyLensId): GearOperationResult {
  if (!world.active) return { ok: false, reason: 'inactive' };
  const spec = LENS_SPECS[lensId];
  if (!spec) return { ok: false, reason: 'unknown-id' };
  if (world.unlockedLenses.has(lensId)) return { ok: false, reason: 'already-unlocked' };
  if (!consumeCosts(world, spec.costs)) return { ok: false, reason: 'missing-materials' };
  world.unlockedLenses.add(lensId);
  world.activeLens = lensId;
  return { ok: true, reason: 'ok' };
}

export function selectSurveyLens(world: MirrorWorld, lensId: SurveyLensId): GearOperationResult {
  if (!world.active) return { ok: false, reason: 'inactive' };
  if (!world.unlockedLenses.has(lensId)) return { ok: false, reason: 'not-unlocked' };
  world.activeLens = lensId;
  return { ok: true, reason: 'ok' };
}

export function unlockSuitGear(world: MirrorWorld, tier: SuitGearTier): GearOperationResult {
  if (!world.active) return { ok: false, reason: 'inactive' };
  const spec = SUIT_SPECS[tier];
  if (!spec) return { ok: false, reason: 'unknown-id' };
  if (world.unlockedSuits.has(tier)) return { ok: false, reason: 'already-unlocked' };
  if (!consumeCosts(world, spec.costs)) return { ok: false, reason: 'missing-materials' };
  world.unlockedSuits.add(tier);
  world.equippedSuit = tier;
  return { ok: true, reason: 'ok' };
}

export function equipSuitGear(world: MirrorWorld, tier: SuitGearTier): GearOperationResult {
  if (!world.active) return { ok: false, reason: 'inactive' };
  if (!world.unlockedSuits.has(tier)) return { ok: false, reason: 'not-unlocked' };
  world.equippedSuit = tier;
  return { ok: true, reason: 'ok' };
}

export function deployShelterBeacon(
  world: MirrorWorld,
  pos: RingPos,
  label?: string,
  radiusM = DEFAULT_BEACON_SHELTER_RADIUS_M,
): { ok: boolean; reason: string; beacon?: ShelterBeaconRecord } {
  if (!world.active) return { ok: false, reason: 'inactive' };
  if (world.beacons.length >= MAX_DEPLOYED_BEACONS) return { ok: false, reason: 'limit-reached' };
  const id = `beacon-${world.nextBeaconSeq++}`;
  const ringKey = world.ring ? `${world.ring.ringClass}:${String(world.ring.seed)}` : 'no-ring';
  const beacon: ShelterBeaconRecord = {
    id,
    label: label?.trim() || `Shelter ${world.beacons.length + 1}`,
    ringKey,
    pos: world.ring ? normalisePos(pos, world.ring.circumferenceM) : { ...pos },
    radiusM,
    deployedAtTimeS: world.timeS,
  };
  world.beacons.push(beacon);
  world.activeBeaconId = beacon.id;
  return { ok: true, reason: 'ok', beacon };
}

export function activateShelterBeacon(world: MirrorWorld, beaconId: string): GearOperationResult {
  if (!world.active) return { ok: false, reason: 'inactive' };
  if (!world.beacons.some((b) => b.id === beaconId)) return { ok: false, reason: 'unknown-id' };
  world.activeBeaconId = beaconId;
  return { ok: true, reason: 'ok' };
}

export function repairTransitRelayWithGear(
  world: MirrorWorld,
  fromId: string,
  toId: string,
): GearOperationResult {
  if (!world.active) return { ok: false, reason: 'inactive' };
  if (!fromId || !toId || fromId === toId) return { ok: false, reason: 'invalid-target' };
  const key = fromId < toId ? `${fromId}|${toId}` : `${toId}|${fromId}`;
  if (world.repairedTransitSegments.has(key)) return { ok: false, reason: 'already-repaired' };
  world.repairedTransitSegments.add(key);
  return { ok: true, reason: 'ok' };
}

export function repairArtificialLightRelay(
  world: MirrorWorld,
  relayIndex: number,
): GearOperationResult {
  if (!world.active) return { ok: false, reason: 'inactive' };
  if (!Number.isInteger(relayIndex) || relayIndex < 0 || relayIndex >= MAX_LIGHT_RELAYS) {
    return { ok: false, reason: 'invalid-target' };
  }
  const bit = 1 << relayIndex;
  if ((world.repairedLightMask & bit) !== 0) return { ok: false, reason: 'already-repaired' };
  world.repairedLightMask = (world.repairedLightMask | bit) >>> 0;
  return { ok: true, reason: 'ok' };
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

export function getGearHudDetail(world: MirrorWorld): GearHudDetail {
  const lens = LENS_SPECS[world.activeLens];
  const suit = SUIT_SPECS[world.equippedSuit];
  return {
    active: world.active,
    visible: false,
    activeLens: world.activeLens,
    unlockedLensIds: Array.from(world.unlockedLenses),
    equippedSuit: world.equippedSuit,
    unlockedSuitTiers: Array.from(world.unlockedSuits),
    pressurized: suit.pressurized,
    climbGripFactor: suit.climbGripFactor,
    warmthProtection: suit.warmthProtection,
    surveyRangeFactor: lens.surveyRangeFactor,
    scriptDecodeRangeM: lens.scriptDecodeRangeM,
    thermalRevealRangeM: lens.thermalRevealRangeM,
    activeBeaconId: world.activeBeaconId,
    beacons: world.beacons.map((b) => ({ ...b, pos: { ...b.pos } })),
    repairedTransitCount: world.repairedTransitSegments.size,
    repairedLightMask: world.repairedLightMask >>> 0,
    repairedLightCount: bitmaskCount(world.repairedLightMask),
  };
}

export function exportGearSnapshot(world: MirrorWorld): GearSnapshot {
  return {
    version: GEAR_SNAPSHOT_VERSION,
    ringKey: world.ring ? `${world.ring.ringClass}:${String(world.ring.seed)}` : 'no-ring',
    activeLens: world.activeLens,
    equippedSuit: world.equippedSuit,
    unlockedLensIds: Array.from(world.unlockedLenses),
    unlockedSuitTiers: Array.from(world.unlockedSuits),
    activeBeaconId: world.activeBeaconId,
    beacons: world.beacons.map((b) => ({ ...b, pos: { ...b.pos } })),
    repairedTransitSegments: Array.from(world.repairedTransitSegments),
    repairedLightMask: world.repairedLightMask >>> 0,
    nextBeaconSeq: world.nextBeaconSeq,
  };
}

export function importGearSnapshot(world: MirrorWorld, snapshot: GearSnapshot): boolean {
  if (!snapshot || snapshot.version !== GEAR_SNAPSHOT_VERSION) return false;
  world.unlockedLenses = new Set<SurveyLensId>(['standard', ...snapshot.unlockedLensIds]);
  world.activeLens = world.unlockedLenses.has(snapshot.activeLens)
    ? snapshot.activeLens
    : 'standard';
  world.unlockedSuits = new Set<SuitGearTier>(['none', ...snapshot.unlockedSuitTiers]);
  world.equippedSuit = world.unlockedSuits.has(snapshot.equippedSuit)
    ? snapshot.equippedSuit
    : 'none';
  world.beacons = snapshot.beacons.slice(0, MAX_DEPLOYED_BEACONS).map((b) => ({
    ...b,
    pos: { ...b.pos },
  }));
  world.activeBeaconId = snapshot.activeBeaconId;
  world.repairedTransitSegments = new Set(snapshot.repairedTransitSegments);
  world.repairedLightMask = snapshot.repairedLightMask >>> 0;
  world.nextBeaconSeq = Math.max(1, Math.trunc(snapshot.nextBeaconSeq || 1));
  return true;
}
