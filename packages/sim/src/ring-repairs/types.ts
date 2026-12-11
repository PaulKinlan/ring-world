// Types, constants, snapshots, and events for single-player ring fault repairs
// (docs/tasks/sim-ring-repairs.md, docs/design/55-repairs-you-can-see-from-anywhere.md, #4936).
import type {
  LightFaultOptions,
  RepairSet,
  RingFault,
  RingFaultId,
  RingFaultKind,
  RingKey,
  RingPos,
} from '@arcward/core';

/** Local-save snapshot format version for ring repairs. */
export const RING_REPAIR_SNAPSHOT_VERSION = 1;

/** Default work-zone radius (metres) when a fault omits `site.radiusM`. */
export const DEFAULT_REPAIR_SITE_RADIUS_M = 24;

/** Maximum vertical tolerance (metres) added to horizontal work-zone reach for shaft/rim sites. */
export const DEFAULT_REPAIR_VERTICAL_TOLERANCE_M = 8;

/** Ordered engineering work actions performed at a repair site, keyed by `RingFaultKind`. */
export const DEFAULT_REPAIR_SEQUENCES: Readonly<Record<RingFaultKind, readonly string[]>> =
  Object.freeze({
    'light-segment': Object.freeze([
      'isolate-bus',
      'replace-emitter',
      'rebalance-rail',
      'restore-power',
    ]),
    'shadow-plate': Object.freeze(['unlock-brake', 'clear-bearing', 'sync-drive', 'release-plate']),
    'transit-line': Object.freeze([
      'inspect-break',
      'weld-guideway',
      'align-coil',
      'energise-span',
    ]),
  });

/** Optional per-fault effort tuning overrides. */
export interface FaultWorkTuning {
  /** Work units applied by one completed site action step (`> 0`). */
  readonly workPerStep?: number;
  /** Minimum ring-time interval (seconds) between consecutive site actions (`>= 0`). */
  readonly stepDurationS?: number;
  /** Arrival/work-zone radius in metres (`> 0`). */
  readonly siteRadiusM?: number;
  /** Custom non-empty ordered sequence of action ids cycled at the site. */
  readonly sequence?: readonly string[];
}

/** Fully resolved concrete effort parameters for one fault. */
export interface ResolvedFaultTuning {
  readonly workPerStep: number;
  readonly stepDurationS: number;
  readonly siteRadiusM: number;
  readonly sequence: readonly string[];
}

/** Options accepted by `createRingRepairLog`. */
export interface RingRepairLogOptions {
  /** Optional per-fault tuning overrides keyed by `RingFaultId`. */
  readonly tuning?: Readonly<Record<RingFaultId, FaultWorkTuning>>;
}

/** Reason a repair work call or site action step was refused. */
export type RepairRejectReason =
  | 'unknown-fault'
  | 'already-repaired'
  | 'invalid-amount'
  | 'invalid-time'
  | 'invalid-pos'
  | 'too-far'
  | 'cooldown';

/** Current progress and site-sequence state of one fault. */
export interface FaultRepairState {
  readonly fault: RingFault;
  readonly workDone: number;
  readonly workNeeded: number;
  /** Normalised completion ratio in `[0, 1]`. */
  readonly progress: number;
  readonly completed: boolean;
  /** Ring time in seconds when repair completed, or `null` while incomplete. */
  readonly completedAtS: number | null;
  readonly stepsCompleted: number;
  readonly stepsRemaining: number;
  /** Next engineering action id in the site's work sequence, or `null` when completed. */
  readonly currentStep: string | null;
  readonly stepDurationS: number;
  readonly workPerStep: number;
  readonly siteRadiusM: number;
  /** Remaining cooldown seconds before the next site step can be applied (`0` when ready). */
  readonly cooldownLeftS: number;
}

/** Result returned by `repairWork` and `performWorkStep`. */
export interface RepairWorkOutcome {
  readonly ok: boolean;
  readonly reason?: RepairRejectReason;
  readonly faultId: RingFaultId;
  readonly workAdded: number;
  readonly workDone: number;
  readonly workNeeded: number;
  readonly completed: boolean;
  /** Action id executed when triggered by `performWorkStep`. */
  readonly actionId?: string;
  /** Distance to site (m) when proximity was checked. */
  readonly distanceM?: number;
  /** Remaining cooldown seconds when rejected with `'cooldown'`. */
  readonly cooldownLeftS?: number;
}

/** Optional metadata passed to direct `repairWork(faultId, amount, opts)`. */
export interface RepairWorkOptions {
  /** Ring time in seconds (`ringNowS(clock)`). Defaults to `0` if omitted. */
  readonly atS?: number;
  /** Optional player position; checked against `siteRadiusM` when `enforceProximity` is true. */
  readonly pos?: RingPos;
  /** When `true`, requires `pos` to lie inside the fault site's work zone. */
  readonly enforceProximity?: boolean;
}

/** Events emitted by `RingRepairLog.onRepairEvent`. */
export type RepairEvent =
  | {
      readonly type: 'repairProgress';
      readonly faultId: RingFaultId;
      readonly workAdded: number;
      readonly workDone: number;
      readonly workNeeded: number;
      readonly stepIndex: number;
      readonly actionId?: string;
      readonly atS: number;
    }
  | {
      readonly type: 'repairComplete';
      readonly faultId: RingFaultId;
      readonly fault: RingFault;
      readonly completedAtS: number;
      /** Updated compact `RepairSet` ready to pass directly to `@arcward/light`. */
      readonly repairs: RepairSet;
      /** Updated `{ faults, repairs }` bundle ready for fault-aware light evaluation. */
      readonly lightOptions: LightFaultOptions;
    };

export type RepairEventListener = (event: RepairEvent) => void;

/** One persisted per-fault record inside `RingRepairSnapshot`. */
export interface RingRepairSnapshotEntry {
  readonly faultId: RingFaultId;
  readonly workDone: number;
  readonly stepsCompleted: number;
  readonly lastActionS: number | null;
  readonly completedAtS: number | null;
}

/** JSON-serialisable single-player save snapshot for one ring's repairs. */
export interface RingRepairSnapshot {
  readonly version: typeof RING_REPAIR_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  /** Canonical sorted list of permanently repaired fault ids. */
  readonly repaired: readonly RingFaultId[];
  readonly entries: readonly RingRepairSnapshotEntry[];
}

/** Recorded repair operations for deterministic headless replay. */
export type RepairOp =
  | {
      readonly op: 'work';
      readonly faultId: RingFaultId;
      readonly amount: number;
      readonly atS: number;
      readonly pos?: RingPos;
      readonly enforceProximity?: boolean;
    }
  | {
      readonly op: 'step';
      readonly faultId: RingFaultId;
      readonly pos: RingPos;
      readonly atS: number;
    };

/** Deterministic result of replaying a recorded `RepairOp` sequence. */
export interface RepairReplayResult {
  readonly snapshot: RingRepairSnapshot;
  readonly repairs: RepairSet;
  readonly outcomes: readonly RepairWorkOutcome[];
  readonly completions: readonly Extract<RepairEvent, { readonly type: 'repairComplete' }>[];
}
