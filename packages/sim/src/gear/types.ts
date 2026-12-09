// Shared types, constants, and HUD event contract for opt-in M5-C Gear & Station Repair
// (`?flags=survival`, #1422). Aligned with `docs/design/27-survival.md` & `13-fast-travel.md`.
import type { RingPos } from '@arcward/core';

/** Feature flag gating opt-in survival gear & repair systems (`?flags=survival`). */
export const GEAR_FLAG = 'survival';

/** Auto-discovered system execution order (strictly after `survival` 230 and `inventory` 232). */
export const GEAR_SYSTEM_ORDER = 234;

/** Real per-tick CPU budget target for `gear/system.ts` in milliseconds. */
export const BUDGET_GEAR_TICK_MS = 0.15;

export const GEAR_SNAPSHOT_VERSION = 1;
export const MAX_DEPLOYED_BEACONS = 16;
export const MAX_LIGHT_RELAYS = 32;
export const DEFAULT_BEACON_SHELTER_RADIUS_M = 28;
export const DEFAULT_LIGHT_RELAY_SCAN_M = 2_400;

/** CustomEvent dispatched to hydrate or refresh the opt-in gear UI panel. */
export const GEAR_HUD_EVENT = 'arcward:gear';

/** CustomEvent dispatched synchronously when the gear UI mounts for immediate replay. */
export const GEAR_READY_EVENT = 'arcward:gear-ready';

/** CustomEvent dispatched by UI controls for lens, suit, beacon, and repair actions. */
export const GEAR_ACTION_EVENT = 'arcward:gear-action';

export const GEAR_ACTIONS = [
  'unlock-lens',
  'select-lens',
  'unlock-suit',
  'equip-suit',
  'deploy-beacon',
  'activate-beacon',
  'repair-station',
  'repair-light-relay',
] as const;

export type GearAction = (typeof GEAR_ACTIONS)[number];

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

export const SURVEY_LENS_IDS = [
  'standard',
  'long-range',
  'script-decoder',
  'thermal-scanner',
] as const;
export type SurveyLensId = (typeof SURVEY_LENS_IDS)[number];

export const SUIT_GEAR_TIERS = ['none', 'climbing-rig', 'pressurized-rim-suit'] as const;
export type SuitGearTier = (typeof SUIT_GEAR_TIERS)[number];

export interface GearCostEntry {
  readonly itemId: string;
  readonly count: number;
}

export interface SurveyLensSpec {
  readonly id: SurveyLensId;
  readonly label: string;
  readonly surveyRangeFactor: number;
  readonly maxSurveyCapM: number;
  readonly scriptDecodeRangeM: number;
  readonly thermalRevealRangeM: number;
  readonly costs: readonly GearCostEntry[];
}

export interface SuitGearSpec {
  readonly tier: SuitGearTier;
  readonly label: string;
  readonly pressurized: boolean;
  readonly warmthProtection: number;
  readonly climbGripFactor: number;
  readonly fallDampingFactor: number;
  readonly costs: readonly GearCostEntry[];
}

export interface ShelterBeaconRecord {
  readonly id: string;
  readonly label: string;
  readonly ringKey: string;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly deployedAtTimeS: number;
}

export interface GearOperationResult {
  readonly ok: boolean;
  readonly reason:
    | 'ok'
    | 'inactive'
    | 'unknown-id'
    | 'already-unlocked'
    | 'not-unlocked'
    | 'missing-materials'
    | 'invalid-target'
    | 'already-repaired'
    | 'limit-reached';
}

export interface GearState {
  active: boolean;
  activeLens: SurveyLensId;
  equippedSuit: SuitGearTier;
  pressurized: boolean;
  climbGripFactor: number;
  warmthProtection: number;
  surveyRangeFactor: number;
  scriptDecodeRangeM: number;
  thermalRevealRangeM: number;
  unlockedLenses: number;
  unlockedSuits: number;
  deployedBeaconCount: number;
  activeBeaconId: string | null;
  repairedTransitCount: number;
  repairedLightMask: number;
  repairedLightCount: number;
}

export interface GearHudDetail {
  active: boolean;
  visible?: boolean;
  activeLens: SurveyLensId;
  unlockedLensIds: SurveyLensId[];
  equippedSuit: SuitGearTier;
  unlockedSuitTiers: SuitGearTier[];
  pressurized: boolean;
  climbGripFactor: number;
  warmthProtection: number;
  surveyRangeFactor: number;
  scriptDecodeRangeM: number;
  thermalRevealRangeM: number;
  activeBeaconId: string | null;
  beacons: ShelterBeaconRecord[];
  repairedTransitCount: number;
  repairedLightMask: number;
  repairedLightCount: number;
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
