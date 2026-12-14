// Types, published prototype seed/camera constants, hydraulic bounds, and snapshot schema
// for experimental `#5988` bounded landscape pump basin (`?flags=pump-basin`, design 55).
import type { RingKey, RingPos } from '@arcward/core';
import { DEFAULT_REPAIR_SITE_RADIUS_M } from '../ring-repairs/types.ts';

/** Experimental feature flag activating the bounded pump-basin repair prototype (`#5988`). */
export const PUMP_BASIN_FLAG = 'pump-basin';

/** Stable durable fault id matching `RING_FAULT_ID_RE` for `#5988` prototype repairs. */
export const PUMP_BASIN_FAULT_ID = 'pump-basin-1';

/** LocalStorage key prefix (`apps/web/src/save-registry/stores.ts` claims `arcward.pump-basin.v1:`). */
export const PUMP_BASIN_STORAGE_PREFIX = 'arcward.pump-basin.v1:';

/** Snapshot schema version for pump basin saves. */
export const PUMP_BASIN_SNAPSHOT_VERSION = 1;

/** Ordered engineering work actions at the pumping station site. */
export const PUMP_BASIN_ACTION_SEQUENCE: readonly string[] = Object.freeze([
  'clear-intake',
  'prime-impeller',
  'seal-manifold',
  'energise-pump',
]);

export const PUMP_BASIN_WORK_PER_STEP = 12;
export const PUMP_BASIN_WORK_NEEDED = PUMP_BASIN_WORK_PER_STEP * PUMP_BASIN_ACTION_SEQUENCE.length;
export const PUMP_BASIN_STEP_DURATION_S = 1.5;
export const PUMP_BASIN_SITE_RADIUS_M = DEFAULT_REPAIR_SITE_RADIUS_M;

/** Spatial bounds of the single modified basin (metres relative to basin center). */
export const PUMP_BASIN_HALF_S_M = 96;
export const PUMP_BASIN_HALF_U_M = 64;

/** Maximum level-0 tiles & discrete cells ever touched by the bounded pump basin. */
export const PUMP_BASIN_MAX_ACTIVE_TILES = 12;
export const PUMP_BASIN_MAX_ACTIVE_CELLS = 64 * 48; // 3,072 cells
export const PUMP_BASIN_MAX_SAVE_BYTES = 4_096;

/** Hydraulic fill timing & bounded return catch-up caps (seconds of `ringNowS`). */
export const PUMP_BASIN_FILL_DURATION_S = 96;
export const PUMP_BASIN_TONGUE_PHASE_FRAC = 0.25;
export const PUMP_BASIN_POOL_START_FRAC = 0.2;
export const PUMP_BASIN_MAX_CATCHUP_DELTA_S = 3_600;
export const PUMP_BASIN_HEADWORKS_FLOW_MPS = 0.85;

/** Bathymetry offsets relative to local reference terrain datum `refDatumH`. */
export const PUMP_BASIN_RIDGE_HEIGHT_M = 4.2;
export const PUMP_BASIN_PAD_HEIGHT_M = 2.6;
export const PUMP_BASIN_HEAD_FLOOR_OFFSET_M = -0.6;
export const PUMP_BASIN_BOWL_FLOOR_OFFSET_M = -3.4;
export const PUMP_BASIN_OUTLET_SILL_OFFSET_M = -0.95; // 2.45 m max pool depth

/** Published prototype ring metadata (`presets.small`, `'amber-hollow'`, `'failing'`). */
export const PUBLISHED_PUMP_PROTOTYPE = Object.freeze({
  ringName: 'amber-hollow',
  ringClass: 'small',
  condition: 'failing',
  anchorTs0: 8,
  anchorS: 32,
  anchorU: 0,
} as const);

export type PumpBasinSupportReason =
  | 'ok'
  | 'invalid-ring'
  | 'vacuum-ring'
  | 'no-dry-basin'
  | 'non-finite-ground';

/** Static resolved geometry & published overlook camera for one ring's bounded pump basin. */
export interface PumpBasinSite {
  readonly supported: boolean;
  readonly reason: PumpBasinSupportReason;
  readonly ringKey: RingKey;
  readonly faultId: string;
  readonly centerAbsS: number;
  readonly centerU: number;
  readonly sMinM: number;
  readonly sMaxM: number;
  readonly uMinM: number;
  readonly uMaxM: number;
  readonly refDatumH: number;
  readonly bedMinM: number;
  readonly maxLevelM: number;
  readonly headS: number;
  readonly bowlCenterS: number;
  readonly workSitePos: RingPos;
  readonly workSiteRadiusM: number;
  readonly ridgeCamPos: RingPos;
  /** Matched overlook camera `[yawRad, pitchRad]` framing dry channel, headworks & lower pool. */
  readonly ridgeCamLook: readonly [number, number];
}

export type PumpRepairRejectReason =
  | 'unsupported'
  | 'already-repaired'
  | 'invalid-time'
  | 'invalid-pos'
  | 'too-far'
  | 'cooldown';

/** Mutable/serializable runtime progression of one ring's bounded pump basin. */
export interface PumpBasinDynamicState {
  workDone: number;
  stepsCompleted: number;
  lastActionS: number | null;
  completed: boolean;
  completedAtS: number | null;
  lastUpdatedAtS: number | null;
  /** Normalised hydraulic fill state in `[0, 1]` (`0` = dry channel, `1` = spillway equilibrium). */
  fillProgress: number;
  /** Idempotency guard ensuring the pump-start source event fires strictly once. */
  sourceRecorded: boolean;
}

export interface PumpBasinStepOutcome {
  readonly ok: boolean;
  readonly reason?: PumpRepairRejectReason;
  readonly actionId?: string;
  readonly workDone: number;
  readonly workNeeded: number;
  readonly completed: boolean;
  readonly distanceM?: number;
  readonly cooldownLeftS?: number;
  readonly completedJustNow: boolean;
}

/** Compact single-ring persistent snapshot (`< 300` bytes JSON, `<= 4 KiB` cap). */
export interface PumpBasinSnapshot {
  readonly version: typeof PUMP_BASIN_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly faultId: string;
  readonly workDone: number;
  readonly stepsCompleted: number;
  readonly lastActionS: number | null;
  readonly completedAtS: number | null;
  readonly lastUpdatedAtS: number | null;
  readonly fillProgress: number;
  readonly sourceRecorded: boolean;
}

/** Authoritative snapshot view synchronized from sim to main/UI/render. */
export interface PumpBasinView {
  readonly supported: boolean;
  readonly reason: PumpBasinSupportReason;
  readonly faultId: string;
  readonly workDone: number;
  readonly workNeeded: number;
  readonly stepsCompleted: number;
  readonly currentStep: string | null;
  readonly cooldownLeftS: number;
  readonly insideWorkZone: boolean;
  readonly distanceToSiteM: number;
  readonly completed: boolean;
  readonly completedAtS: number | null;
  readonly fillProgress: number;
  readonly poolSurfaceM: number;
  readonly maxDepthM: number;
  readonly atOverflowEquilibrium: boolean;
  readonly workSitePos: RingPos;
  readonly ridgeCamPos: RingPos;
  readonly ridgeCamLook: readonly [number, number];
}

export interface PumpBasinEvent {
  readonly type: 'pumpStep' | 'pumpStarted' | 'pumpEquilibrium';
  readonly ringKey: RingKey;
  readonly faultId: string;
  readonly atS: number;
  readonly fillProgress: number;
  readonly actionId?: string;
}

export type PumpBasinEventListener = (event: PumpBasinEvent) => void;
