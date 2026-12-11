// Temporary local mirror of PR #5150 (`packages/sim/src/ring-repairs`, #4936) so
// `web-ring-repairs` (#4938) builds cleanly in parallel inside its `owns` directory while
// `PR #5150` lands on `main`. Delete this file and swap imports to `@arcward/sim` once
// `PR #5150` merges (AGENTS.md parallel dependency rule).
import {
  createRepairSet,
  deltaPosS,
  isRingFault,
  isRingFaultId,
  type LightFaultOptions,
  type RepairSet,
  type RingFault,
  type RingFaultId,
  type RingFaultKind,
  type RingKey,
  type RingPos,
  type RingSpec,
  repairSetToArray,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { classifyFaultScale } from '@arcward/worldgen';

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

export interface FaultWorkTuning {
  readonly workPerStep?: number;
  readonly stepDurationS?: number;
  readonly siteRadiusM?: number;
  readonly sequence?: readonly string[];
}

export interface ResolvedFaultTuning {
  readonly workPerStep: number;
  readonly stepDurationS: number;
  readonly siteRadiusM: number;
  readonly sequence: readonly string[];
}

export interface RingRepairLogOptions {
  readonly tuning?: Readonly<Record<RingFaultId, FaultWorkTuning>>;
}

export type RepairRejectReason =
  | 'unknown-fault'
  | 'already-repaired'
  | 'invalid-amount'
  | 'invalid-time'
  | 'invalid-pos'
  | 'too-far'
  | 'cooldown';

export interface FaultRepairState {
  readonly fault: RingFault;
  readonly workDone: number;
  readonly workNeeded: number;
  readonly progress: number;
  readonly completed: boolean;
  readonly completedAtS: number | null;
  readonly stepsCompleted: number;
  readonly stepsRemaining: number;
  readonly currentStep: string | null;
  readonly stepDurationS: number;
  readonly workPerStep: number;
  readonly siteRadiusM: number;
  readonly cooldownLeftS: number;
}

export interface RepairWorkOutcome {
  readonly ok: boolean;
  readonly reason?: RepairRejectReason;
  readonly faultId: RingFaultId;
  readonly workAdded: number;
  readonly workDone: number;
  readonly workNeeded: number;
  readonly completed: boolean;
  readonly actionId?: string;
  readonly distanceM?: number;
  readonly cooldownLeftS?: number;
}

export interface RepairWorkOptions {
  readonly atS?: number;
  readonly pos?: RingPos;
  readonly enforceProximity?: boolean;
}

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
      readonly repairs: RepairSet;
      readonly lightOptions: LightFaultOptions;
    };

export type RepairEventListener = (event: RepairEvent) => void;

export interface RingRepairSnapshotEntry {
  readonly faultId: RingFaultId;
  readonly workDone: number;
  readonly stepsCompleted: number;
  readonly lastActionS: number | null;
  readonly completedAtS: number | null;
}

export interface RingRepairSnapshot {
  readonly version: typeof RING_REPAIR_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly repaired: readonly RingFaultId[];
  readonly entries: readonly RingRepairSnapshotEntry[];
}

interface InternalFaultRecord {
  readonly fault: RingFault;
  readonly tuning: ResolvedFaultTuning;
  workDone: number;
  stepsCompleted: number;
  lastActionS: number | null;
  completedAtS: number | null;
}

const SNAPSHOT_KEYS = ['version', 'ringKey', 'repaired', 'entries'] as const;
const ENTRY_KEYS = [
  'faultId',
  'workDone',
  'stepsCompleted',
  'lastActionS',
  'completedAtS',
] as const;

const isValidTime = (t: unknown): t is number =>
  typeof t === 'number' && Number.isFinite(t) && t >= 0;

function hasOnlyKeys(value: object, allowed: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.length && keys.every((k) => allowed.includes(k));
}

export function isValidRingPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as RingPos;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

export function resolveFaultTuning(
  fault: RingFault,
  override?: FaultWorkTuning,
): ResolvedFaultTuning {
  const scale = classifyFaultScale(fault.workNeeded);
  const defaultWorkPerStep = scale === 'solo' ? 4 : scale === 'party' ? 8 : 12;
  const defaultDurationS = scale === 'solo' ? 4 : scale === 'party' ? 6 : 8;
  const defaultRadiusM =
    typeof fault.site.radiusM === 'number' &&
    Number.isFinite(fault.site.radiusM) &&
    fault.site.radiusM > 0
      ? fault.site.radiusM
      : DEFAULT_REPAIR_SITE_RADIUS_M;
  const defaultSeq = DEFAULT_REPAIR_SEQUENCES[fault.kind];

  const workPerStep =
    override?.workPerStep !== undefined &&
    Number.isFinite(override.workPerStep) &&
    override.workPerStep > 0
      ? override.workPerStep
      : defaultWorkPerStep;

  const stepDurationS =
    override?.stepDurationS !== undefined &&
    Number.isFinite(override.stepDurationS) &&
    override.stepDurationS >= 0
      ? override.stepDurationS
      : defaultDurationS;

  const siteRadiusM =
    override?.siteRadiusM !== undefined &&
    Number.isFinite(override.siteRadiusM) &&
    override.siteRadiusM > 0
      ? override.siteRadiusM
      : defaultRadiusM;

  const customSeq =
    Array.isArray(override?.sequence) &&
    override.sequence.length > 0 &&
    override.sequence.every((s) => typeof s === 'string' && s.length > 0)
      ? override.sequence
      : defaultSeq;

  return { workPerStep, stepDurationS, siteRadiusM, sequence: customSeq };
}

export function checkSiteProximity(
  playerPos: RingPos,
  sitePos: RingPos,
  circumferenceM: number,
  siteRadiusM: number,
): { readonly inside: boolean; readonly distanceM: number } {
  const ds = deltaPosS(playerPos, sitePos, circumferenceM);
  const du = playerPos.u - sitePos.u;
  const dh = Math.abs(playerPos.h - sitePos.h);
  const horizM = Math.sqrt(ds * ds + du * du);
  const dist3dM = Math.sqrt(horizM * horizM + dh * dh);
  const inside = horizM <= siteRadiusM && dh <= siteRadiusM + DEFAULT_REPAIR_VERTICAL_TOLERANCE_M;
  return { inside, distanceM: dist3dM };
}

function refuseOutcome(
  faultId: RingFaultId,
  reason: RepairRejectReason,
  rec?: InternalFaultRecord,
  extra?: { readonly distanceM?: number; readonly cooldownLeftS?: number },
): RepairWorkOutcome {
  return {
    ok: false,
    reason,
    faultId,
    workAdded: 0,
    workDone: rec ? rec.workDone : 0,
    workNeeded: rec ? rec.fault.workNeeded : 0,
    completed: rec ? rec.completedAtS !== null : false,
    ...(extra?.distanceM !== undefined ? { distanceM: extra.distanceM } : {}),
    ...(extra?.cooldownLeftS !== undefined ? { cooldownLeftS: extra.cooldownLeftS } : {}),
  };
}

export function parseRepairSnapshot(value: unknown): RingRepairSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!hasOnlyKeys(value, SNAPSHOT_KEYS)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.version !== RING_REPAIR_SNAPSHOT_VERSION) return null;
  if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return null;
  if (!Array.isArray(raw.repaired) || !Array.isArray(raw.entries)) return null;

  const repairedSet = new Set<RingFaultId>();
  for (let i = 0; i < raw.repaired.length; i++) {
    const id = raw.repaired[i];
    if (!isRingFaultId(id)) return null;
    repairedSet.add(id);
  }

  const entries: RingRepairSnapshotEntry[] = [];
  const seenEntry = new Set<RingFaultId>();
  for (let i = 0; i < raw.entries.length; i++) {
    const item = raw.entries[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    if (!hasOnlyKeys(item, ENTRY_KEYS)) return null;
    const e = item as Record<string, unknown>;
    if (!isRingFaultId(e.faultId) || seenEntry.has(e.faultId)) return null;
    seenEntry.add(e.faultId);

    if (typeof e.workDone !== 'number' || !Number.isFinite(e.workDone) || e.workDone < 0) {
      return null;
    }
    if (
      typeof e.stepsCompleted !== 'number' ||
      !Number.isInteger(e.stepsCompleted) ||
      e.stepsCompleted < 0
    ) {
      return null;
    }
    const lastActionS =
      e.lastActionS === null ? null : isValidTime(e.lastActionS) ? e.lastActionS : undefined;
    if (lastActionS === undefined) return null;
    const completedAtS =
      e.completedAtS === null ? null : isValidTime(e.completedAtS) ? e.completedAtS : undefined;
    if (completedAtS === undefined) return null;

    entries.push({
      faultId: e.faultId,
      workDone: e.workDone,
      stepsCompleted: e.stepsCompleted,
      lastActionS,
      completedAtS,
    });
  }

  return {
    version: RING_REPAIR_SNAPSHOT_VERSION,
    ringKey: raw.ringKey,
    repaired: repairSetToArray(repairedSet),
    entries,
  };
}

export class RingRepairLog {
  readonly ringKey: RingKey;
  readonly circumferenceM: number;
  readonly faults: readonly RingFault[];

  readonly #records = new Map<RingFaultId, InternalFaultRecord>();
  readonly #repaired = new Set<RingFaultId>();
  readonly #listeners = new Set<RepairEventListener>();

  constructor(
    key: RingKey,
    spec: Pick<RingSpec, 'circumferenceM'>,
    faults: readonly RingFault[],
    options?: RingRepairLogOptions,
  ) {
    if (!Number.isFinite(spec.circumferenceM) || !(spec.circumferenceM > 0)) {
      throw new RangeError(
        `RingRepairLog: circumferenceM must be finite and positive, got ${spec.circumferenceM}`,
      );
    }
    this.ringKey = key;
    this.circumferenceM = spec.circumferenceM;

    const cleanFaults: RingFault[] = [];
    for (let i = 0; i < faults.length; i++) {
      const f = faults[i];
      if (!f || !isRingFault(f) || this.#records.has(f.id)) continue;
      cleanFaults.push(f);
      const tuning = resolveFaultTuning(f, options?.tuning?.[f.id]);
      this.#records.set(f.id, {
        fault: f,
        tuning,
        workDone: 0,
        stepsCompleted: 0,
        lastActionS: null,
        completedAtS: null,
      });
    }
    this.faults = Object.freeze(cleanFaults);
  }

  onRepairEvent(listener: RepairEventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  repairSet(): RepairSet {
    return createRepairSet(this.#repaired);
  }

  lightFaultOptions(): LightFaultOptions {
    return {
      faults: this.faults,
      repairs: this.repairSet(),
    };
  }

  artificialRepairedMask(): number {
    let mask = 0;
    for (const id of this.#repaired) {
      const rec = this.#records.get(id);
      if (rec?.fault.kind !== 'light-segment') continue;
      const seg = rec.fault.span.segmentIndex;
      if (seg === undefined || seg < 0 || seg >= 24) continue;
      const count = Math.max(1, Math.round(rec.fault.span.lengthNorm * 24));
      for (let k = 0; k < count; k++) {
        mask |= 1 << ((seg + k) % 24);
      }
    }
    return mask >>> 0;
  }

  repairState(faultId: RingFaultId, nowS?: number): FaultRepairState | null {
    const rec = this.#records.get(faultId);
    if (!rec) return null;
    return this.#toState(rec, nowS);
  }

  allRepairStates(nowS?: number): FaultRepairState[] {
    const out: FaultRepairState[] = [];
    for (let i = 0; i < this.faults.length; i++) {
      const f = this.faults[i];
      if (!f) continue;
      const rec = this.#records.get(f.id);
      if (rec) out.push(this.#toState(rec, nowS));
    }
    return out;
  }

  repairWork(faultId: RingFaultId, amount: number, opts?: RepairWorkOptions): RepairWorkOutcome {
    const rec = this.#records.get(faultId);
    if (!rec) return refuseOutcome(faultId, 'unknown-fault');
    if (rec.completedAtS !== null) return refuseOutcome(faultId, 'already-repaired', rec);
    if (typeof amount !== 'number' || !Number.isFinite(amount) || !(amount > 0)) {
      return refuseOutcome(faultId, 'invalid-amount', rec);
    }
    const atS = opts?.atS ?? 0;
    if (!isValidTime(atS)) return refuseOutcome(faultId, 'invalid-time', rec);

    let distanceM: number | undefined;
    if (opts?.enforceProximity) {
      if (!isValidRingPos(opts.pos)) return refuseOutcome(faultId, 'invalid-pos', rec);
      const prox = checkSiteProximity(
        opts.pos,
        rec.fault.site.pos,
        this.circumferenceM,
        rec.tuning.siteRadiusM,
      );
      distanceM = prox.distanceM;
      if (!prox.inside) {
        return refuseOutcome(faultId, 'too-far', rec, { distanceM: prox.distanceM });
      }
    }

    return this.#applyWork(rec, amount, atS, undefined, distanceM);
  }

  performWorkStep(faultId: RingFaultId, playerPos: RingPos, nowS: number): RepairWorkOutcome {
    const rec = this.#records.get(faultId);
    if (!rec) return refuseOutcome(faultId, 'unknown-fault');
    if (rec.completedAtS !== null) return refuseOutcome(faultId, 'already-repaired', rec);
    if (!isValidTime(nowS)) return refuseOutcome(faultId, 'invalid-time', rec);
    if (!isValidRingPos(playerPos)) return refuseOutcome(faultId, 'invalid-pos', rec);

    const prox = checkSiteProximity(
      playerPos,
      rec.fault.site.pos,
      this.circumferenceM,
      rec.tuning.siteRadiusM,
    );
    if (!prox.inside) {
      return refuseOutcome(faultId, 'too-far', rec, { distanceM: prox.distanceM });
    }

    if (rec.lastActionS !== null && rec.tuning.stepDurationS > 0) {
      const elapsed = nowS - rec.lastActionS;
      if (elapsed < rec.tuning.stepDurationS) {
        const left = rec.tuning.stepDurationS - elapsed;
        return refuseOutcome(faultId, 'cooldown', rec, {
          distanceM: prox.distanceM,
          cooldownLeftS: left,
        });
      }
    }

    const seq = rec.tuning.sequence;
    const actionId = seq[rec.stepsCompleted % seq.length] ?? 'work';
    rec.stepsCompleted += 1;
    rec.lastActionS = nowS;
    return this.#applyWork(rec, rec.tuning.workPerStep, nowS, actionId, prox.distanceM);
  }

  exportSnapshot(): RingRepairSnapshot {
    const entries: RingRepairSnapshotEntry[] = [];
    for (let i = 0; i < this.faults.length; i++) {
      const f = this.faults[i];
      if (!f) continue;
      const rec = this.#records.get(f.id);
      if (!rec) continue;
      if (rec.workDone <= 0 && rec.stepsCompleted === 0 && rec.completedAtS === null) continue;
      entries.push({
        faultId: f.id,
        workDone: rec.workDone,
        stepsCompleted: rec.stepsCompleted,
        lastActionS: rec.lastActionS,
        completedAtS: rec.completedAtS,
      });
    }
    return {
      version: RING_REPAIR_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      repaired: repairSetToArray(this.#repaired),
      entries,
    };
  }

  importSnapshot(snapshot: RingRepairSnapshot): boolean {
    const clean = parseRepairSnapshot(snapshot);
    if (!clean || clean.ringKey !== this.ringKey) return false;

    this.#repaired.clear();
    for (const rec of this.#records.values()) {
      rec.workDone = 0;
      rec.stepsCompleted = 0;
      rec.lastActionS = null;
      rec.completedAtS = null;
    }

    for (let i = 0; i < clean.entries.length; i++) {
      const entry = clean.entries[i];
      if (!entry) continue;
      const rec = this.#records.get(entry.faultId);
      if (!rec) continue;
      rec.workDone = Math.min(rec.fault.workNeeded, entry.workDone);
      rec.stepsCompleted = entry.stepsCompleted;
      rec.lastActionS = entry.lastActionS;
      if (entry.completedAtS !== null || rec.workDone >= rec.fault.workNeeded) {
        rec.workDone = rec.fault.workNeeded;
        rec.completedAtS = entry.completedAtS ?? 0;
        this.#repaired.add(rec.fault.id);
      }
    }

    for (let i = 0; i < clean.repaired.length; i++) {
      const id = clean.repaired[i];
      if (!id) continue;
      const rec = this.#records.get(id);
      if (!rec) continue;
      rec.workDone = rec.fault.workNeeded;
      if (rec.completedAtS === null) rec.completedAtS = 0;
      this.#repaired.add(id);
    }

    return true;
  }

  #applyWork(
    rec: InternalFaultRecord,
    amount: number,
    atS: number,
    actionId?: string,
    distanceM?: number,
  ): RepairWorkOutcome {
    const prev = rec.workDone;
    const next = Math.min(rec.fault.workNeeded, prev + amount);
    const added = next - prev;
    rec.workDone = next;

    const justCompleted = next >= rec.fault.workNeeded && rec.completedAtS === null;
    if (justCompleted) {
      rec.completedAtS = atS;
      this.#repaired.add(rec.fault.id);
    }

    this.#emit({
      type: 'repairProgress',
      faultId: rec.fault.id,
      workAdded: added,
      workDone: rec.workDone,
      workNeeded: rec.fault.workNeeded,
      stepIndex: rec.stepsCompleted,
      ...(actionId !== undefined ? { actionId } : {}),
      atS,
    });

    if (justCompleted) {
      const repairs = this.repairSet();
      const lightOptions: LightFaultOptions = { faults: this.faults, repairs };
      obs.event('ring.repair.completed', {
        faultId: rec.fault.id,
        kind: rec.fault.kind,
        workNeeded: rec.fault.workNeeded,
      });
      this.#emit({
        type: 'repairComplete',
        faultId: rec.fault.id,
        fault: rec.fault,
        completedAtS: atS,
        repairs,
        lightOptions,
      });
    }

    return {
      ok: true,
      faultId: rec.fault.id,
      workAdded: added,
      workDone: rec.workDone,
      workNeeded: rec.fault.workNeeded,
      completed: rec.completedAtS !== null,
      ...(actionId !== undefined ? { actionId } : {}),
      ...(distanceM !== undefined ? { distanceM } : {}),
    };
  }

  #emit(event: RepairEvent): void {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }

  #toState(rec: InternalFaultRecord, nowS?: number): FaultRepairState {
    const completed = rec.completedAtS !== null;
    const remainingWork = Math.max(0, rec.fault.workNeeded - rec.workDone);
    const stepsRemaining = completed ? 0 : Math.ceil(remainingWork / rec.tuning.workPerStep);
    const seq = rec.tuning.sequence;
    const currentStep = completed ? null : (seq[rec.stepsCompleted % seq.length] ?? 'work');

    let cooldownLeftS = 0;
    if (
      !completed &&
      rec.lastActionS !== null &&
      rec.tuning.stepDurationS > 0 &&
      isValidTime(nowS)
    ) {
      const elapsed = nowS - rec.lastActionS;
      if (elapsed < rec.tuning.stepDurationS) {
        cooldownLeftS = rec.tuning.stepDurationS - elapsed;
      }
    }

    return {
      fault: rec.fault,
      workDone: rec.workDone,
      workNeeded: rec.fault.workNeeded,
      progress: rec.fault.workNeeded > 0 ? Math.min(1, rec.workDone / rec.fault.workNeeded) : 1,
      completed,
      completedAtS: rec.completedAtS,
      stepsCompleted: rec.stepsCompleted,
      stepsRemaining,
      currentStep,
      stepDurationS: rec.tuning.stepDurationS,
      workPerStep: rec.tuning.workPerStep,
      siteRadiusM: rec.tuning.siteRadiusM,
      cooldownLeftS,
    };
  }
}

export function createRingRepairLog(
  key: RingKey,
  spec: Pick<RingSpec, 'circumferenceM'>,
  faults: readonly RingFault[],
  options?: RingRepairLogOptions,
): RingRepairLog {
  return new RingRepairLog(key, spec, faults, options);
}
