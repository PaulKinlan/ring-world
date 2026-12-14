// Shared types and constants for opt-in M5 Survival Camps (`?flags=survival`, #5962).
import type { RingPos } from '@arcward/core';
import type { InventoryItemKind, InventoryPack, InventorySnapshot } from '../inventory/public.ts';

/** Per-tick CPU budget ceiling for camp proximity lookup with 50 active camps (ms). */
export const BUDGET_CAMP_LOOKUP_MS = 0.02;

/** Bounded camp storage cap per ring for deterministic O(N) scans and snapshot bounds. */
export const MAX_SURVIVAL_CAMPS = 128;

/** Default camp warmth/shelter sanctuary radius in metres. */
export const DEFAULT_CAMP_RADIUS_M = 14;

/** Default camp thermal comfort lift in degC inside camp radius. */
export const DEFAULT_CAMP_WARMTH_C = 14;

/** Default camp health/stamina recovery multiplier inside camp radius. */
export const DEFAULT_CAMP_RECOVERY_MULT = 1.5;

/** Generous camp cache capacity so travelers can offload gear without clutter. */
export const DEFAULT_CAMP_STORE_SLOTS = 24;
export const DEFAULT_CAMP_STORE_WEIGHT_KG = 120;

export const CAMP_SNAPSHOT_VERSION = 1;
export const SURVIVAL_CAMP_MADE_EVENT = 'survival.camp_made';
export const DAWN_DAY_FRACTION = 0.25;
export const CAMP_FIRE_KIT_ID = 'fire-kit';
export const CAMP_LEAN_TO_ID = 'lean-to';

export type CampId = string;
export type CampBuildSource = 'kit' | 'hearth';

/** Structural item definition compatible with both `@arcward/content` SurvivalItem and `@arcward/sim` InventoryItemDef. */
export interface CampCatalogItemInput {
  readonly id: string;
  readonly label?: string;
  readonly kind?: string;
  readonly unitWeightKg?: number;
  readonly weightKg?: number;
  readonly maxStack?: number;
  readonly nutrition?: number;
  readonly hydration?: number;
  readonly edibleNutrition?: number;
  readonly edibleHydration?: number;
  readonly warmthBoost?: number;
}

/** Structural catalog accepted by camp store/build calls (matches `@arcward/content`'s `loadSurvivalItems()` output). */
export type CampCatalogLike =
  | readonly CampCatalogItemInput[]
  | { readonly items: readonly CampCatalogItemInput[] }
  | ReadonlyMap<string, CampCatalogItemInput>
  | Readonly<Record<string, CampCatalogItemInput>>;

/** Normalized internal camp item metadata mapped onto `InventoryPack` fields. */
export interface CampNormalizedItemDef {
  readonly id: string;
  readonly label: string;
  readonly kind: InventoryItemKind;
  readonly unitWeightKg: number;
  readonly maxStack: number;
  readonly warmthBoost: number;
}

/**
 * Structural building enclosure / hearth state consumed from `SURVIVAL_BUILDING_ENCLOSURE_EVENT`
 * (`#3334`) or `evaluateShelterEnclosureInto` without coupling web DOM listeners into `sim`.
 */
export interface CampEnclosureInput {
  readonly active?: boolean;
  readonly sheltered?: boolean;
  readonly enclosure?: number;
  readonly enclosureFactor?: number;
  readonly hearthWarmth?: number;
  readonly hasBeacon?: boolean;
  readonly beaconCount?: number;
}

export interface MakeCampOptions {
  readonly pack?: InventoryPack;
  readonly catalog?: CampCatalogLike;
  readonly radiusM?: number;
  readonly warmthC?: number;
  readonly recoveryMultiplier?: number;
  readonly setAsWakePoint?: boolean;
  readonly builtHearth?: boolean;
  readonly enclosure?: CampEnclosureInput | null;
  readonly survivalElapsedS?: number;
  readonly storeMaxSlots?: number;
  readonly storeMaxWeightKg?: number;
}

export interface CampStoreOptions {
  readonly pack?: InventoryPack;
  readonly catalog?: CampCatalogLike;
  readonly fromPack?: boolean;
  readonly toPack?: boolean;
}

export interface CampRecord {
  readonly id: CampId;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly warmthC: number;
  readonly recoveryMultiplier: number;
  readonly source: CampBuildSource;
  readonly enclosureFactor: number;
  readonly hearthWarmth: number;
  readonly store: InventoryPack;
  readonly createdAtS: number;
  readonly minutesSinceStart: number;
  readonly address: string;
}

export interface CampBonusSample {
  inside: boolean;
  campId: CampId | null;
  distanceM: number;
  warmthC: number;
  recoveryMultiplier: number;
  enclosureWarmth: number;
  sheltered: boolean;
}

export type CampTransferReason =
  | 'ok'
  | 'inactive'
  | 'missing-camp'
  | 'invalid-count'
  | 'unknown-item'
  | 'missing-item'
  | 'pack-full'
  | 'weight-limit'
  | 'store-full'
  | 'store-weight-limit';

export interface CampTransferResult {
  readonly ok: boolean;
  readonly reason: CampTransferReason;
  readonly count: number;
}

export interface CampSerializedEntry {
  readonly id: CampId;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly warmthC: number;
  readonly recoveryMultiplier: number;
  readonly source: CampBuildSource;
  readonly enclosureFactor: number;
  readonly hearthWarmth: number;
  readonly createdAtS: number;
  readonly minutesSinceStart: number;
  readonly address: string;
  readonly store: InventorySnapshot;
}

export interface CampWorldSnapshot {
  readonly v: number;
  readonly ringKey: string;
  readonly nextCampSeq: number;
  readonly activeWakeCampId: CampId | null;
  readonly arrivalPos: RingPos | null;
  readonly survivalStartS: number | null;
  readonly camps: readonly CampSerializedEntry[];
}
