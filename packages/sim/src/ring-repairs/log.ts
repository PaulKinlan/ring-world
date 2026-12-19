// Single-player ring repair progression, local save persistence, deterministic replay,
// and live `RepairSet` emission for `@arcward/light` (#4936, design 55 / idea G5).
import {
  createRepairSet,
  isRingFault,
  isRingFaultId,
  type LightFaultOptions,
  type LightSample,
  type RepairSet,
  type RingFault,
  type RingFaultId,
  type RingKey,
  type RingPos,
  type RingSpec,
  repairSetToArray,
} from '@arcward/core';
import {
  type CompiledRingFaults,
  compileRingFaults,
  createLightSample,
  lightAtWithFaultsInto,
} from '@arcward/light';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { needsWorldGeneratorLoad, ringContext, ringFaults } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { checkSiteProximity, isValidRingPos, resolveFaultTuning } from './steps.ts';
import {
  type FaultRepairState,
  type RepairEvent,
  type RepairEventListener,
  type RepairOp,
  type RepairRejectReason,
  type RepairReplayResult,
  type RepairWorkOptions,
  type RepairWorkOutcome,
  type ResolvedFaultTuning,
  RING_REPAIR_SNAPSHOT_VERSION,
  type RingRepairLogOptions,
  type RingRepairSnapshot,
  type RingRepairSnapshotEntry,
} from './types.ts';

interface InternalFaultRecord {
  readonly fault: RingFault;
  readonly tuning: ResolvedFaultTuning;
  workDone: number;
  stepsCompleted: number;
  lastActionS: number | null;
  completedAtS: number | null;
}

const isValidTime = (t: unknown): t is number =>
  typeof t === 'number' && Number.isFinite(t) && t >= 0;

function hasOnlyKeys(value: object, allowed: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.length && keys.every((k) => allowed.includes(k));
}

const SNAPSHOT_KEYS = ['version', 'ringKey', 'repaired', 'entries'] as const;
const ENTRY_KEYS = [
  'faultId',
  'workDone',
  'stepsCompleted',
  'lastActionS',
  'completedAtS',
] as const;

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

/**
 * Pure, deterministic single-player repair state log for one ring.
 * Tracks per-fault work progress, enforces site proximity + effort cadence on `performWorkStep`,
 * emits `repairComplete` strictly once per fault, and maintains a compact `RepairSet` for light.
 */
export class RingRepairLog {
  readonly ringKey: RingKey;
  readonly circumferenceM: number;
  readonly faults: readonly RingFault[];

  readonly #records = new Map<RingFaultId, InternalFaultRecord>();
  readonly #repaired = new Set<RingFaultId>();
  readonly #listeners = new Set<RepairEventListener>();
  #repairVersion = 0;
  #compiledCache: { spec: RingSpec; version: number; compiled: CompiledRingFaults } | null = null;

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

  /** Subscribes to `repairProgress` and `repairComplete` events. Returns unsubscribe function. */
  onRepairEvent(listener: RepairEventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Returns a fresh compact `RepairSet` snapshot of all completed fault ids. */
  repairSet(): RepairSet {
    return createRepairSet(this.#repaired);
  }

  /** Returns the `{ faults, repairs }` bundle ready for fault-aware light evaluation. */
  lightFaultOptions(): LightFaultOptions {
    return {
      faults: this.faults,
      repairs: this.repairSet(),
    };
  }

  /**
   * Returns a cached immutable `CompiledRingFaults` table for `spec`, re-compiling lazily
   * only when the ring's `RepairSet` changes (zero per-frame allocation on the hot path).
   */
  compiledLightFaults(spec: RingSpec): CompiledRingFaults {
    const cached = this.#compiledCache;
    if (cached && cached.spec === spec && cached.version === this.#repairVersion) {
      return cached.compiled;
    }
    const compiled = compileRingFaults(spec, this.faults, this.#repaired);
    this.#compiledCache = { spec, version: this.#repairVersion, compiled };
    return compiled;
  }

  /**
   * Returns a 24-bit repaired segment mask for Scheme C `'artificial'` rings (`bit i = 1`
   * for every repaired `'light-segment'` fault with a valid `segmentIndex` in `0..23`).
   */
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

  /** Reads the current progress and site-sequence state of `faultId`, or `null` if unknown. */
  repairState(faultId: RingFaultId, nowS?: number): FaultRepairState | null {
    const rec = this.#records.get(faultId);
    if (!rec) return null;
    return this.#toState(rec, nowS);
  }

  /** Returns current states for every fault on this ring, in deterministic fault order. */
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

  /**
   * Applies `amount` units of repair work to `faultId`.
   * Caps at `workNeeded`, completes permanently on reaching `workNeeded`, and emits
   * `repairComplete` strictly once.
   */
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
      if (!prox.inside) return refuseOutcome(faultId, 'too-far', rec, { distanceM });
    }

    return this.#applyWork(rec, amount, atS, undefined, distanceM);
  }

  /**
   * Executes one real-effort sequenced work action at `faultId`'s repair site.
   * Requires standing within `siteRadiusM` and waiting `stepDurationS` ring seconds between steps.
   */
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

  /** Exports a compact, JSON-serialisable local save snapshot of this ring's repairs. */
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

  /**
   * Restores persisted local repair progress for this ring. Returns `false` if the snapshot
   * targets a different ring or is malformed. Does not re-fire `repairComplete` for already
   * persisted completions.
   */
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

    this.#repairVersion += 1;
    this.#compiledCache = null;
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
      this.#repairVersion += 1;
      this.#compiledCache = null;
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

/** Creates a deterministic `RingRepairLog` for one ring and its generated fault list. */
export function createRingRepairLog(
  key: RingKey,
  spec: Pick<RingSpec, 'circumferenceM'>,
  faults: readonly RingFault[],
  options?: RingRepairLogOptions,
): RingRepairLog {
  return new RingRepairLog(key, spec, faults, options);
}

/** Convenience wrapper calling `log.repairWork(faultId, amount, opts)`. */
export function repairWork(
  log: RingRepairLog,
  faultId: RingFaultId,
  amount: number,
  opts?: RepairWorkOptions,
): RepairWorkOutcome {
  return log.repairWork(faultId, amount, opts);
}

/** Convenience wrapper calling `log.repairState(faultId, nowS)`. */
export function repairState(
  log: RingRepairLog,
  faultId: RingFaultId,
  nowS?: number,
): FaultRepairState | null {
  return log.repairState(faultId, nowS);
}

/** Validates and parses a JSON-decoded `RingRepairSnapshot`, or returns `null` if malformed. */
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
  const seenEntries = new Set<RingFaultId>();
  for (let i = 0; i < raw.entries.length; i++) {
    const item = raw.entries[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    if (!hasOnlyKeys(item, ENTRY_KEYS)) return null;
    const e = item as Record<string, unknown>;
    if (!isRingFaultId(e.faultId) || seenEntries.has(e.faultId)) return null;
    if (typeof e.workDone !== 'number' || !Number.isFinite(e.workDone) || e.workDone < 0) {
      return null;
    }
    if (
      typeof e.stepsCompleted !== 'number' ||
      !Number.isSafeInteger(e.stepsCompleted) ||
      e.stepsCompleted < 0
    ) {
      return null;
    }
    if (e.lastActionS !== null && !isValidTime(e.lastActionS)) return null;
    if (e.completedAtS !== null && !isValidTime(e.completedAtS)) return null;
    seenEntries.add(e.faultId);
    entries.push({
      faultId: e.faultId,
      workDone: e.workDone,
      stepsCompleted: e.stepsCompleted,
      lastActionS: e.lastActionS,
      completedAtS: e.completedAtS,
    });
  }

  return {
    version: RING_REPAIR_SNAPSHOT_VERSION,
    ringKey: raw.ringKey,
    repaired: repairSetToArray(repairedSet),
    entries,
  };
}

/**
 * Deterministically replays a sequence of recorded `RepairOp`s on a fresh `RingRepairLog`,
 * returning identical snapshot, outcomes, completions, and final `RepairSet` on every run.
 */
export function replayRepairOps(
  key: RingKey,
  spec: Pick<RingSpec, 'circumferenceM'>,
  faults: readonly RingFault[],
  ops: readonly RepairOp[],
  options?: RingRepairLogOptions,
): RepairReplayResult {
  const log = createRingRepairLog(key, spec, faults, options);
  const completions: Extract<RepairEvent, { readonly type: 'repairComplete' }>[] = [];
  log.onRepairEvent((ev) => {
    if (ev.type === 'repairComplete') completions.push(ev);
  });

  const outcomes: RepairWorkOutcome[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op) continue;
    if (op.op === 'step') {
      outcomes.push(log.performWorkStep(op.faultId, op.pos, op.atS));
    } else {
      outcomes.push(
        log.repairWork(op.faultId, op.amount, {
          atS: op.atS,
          ...(op.pos !== undefined ? { pos: op.pos } : {}),
          ...(op.enforceProximity !== undefined ? { enforceProximity: op.enforceProximity } : {}),
        }),
      );
    }
  }

  return {
    snapshot: log.exportSnapshot(),
    repairs: log.repairSet(),
    outcomes,
    completions,
  };
}

/**
 * Evaluates lighting at `(absS, u, timeS)` honouring the live `RepairSet` held by `log` via
 * `@arcward/light`'s fault-aware evaluator (`lightAtWithFaultsInto` + cached `CompiledRingFaults`
 * + Scheme C `artificialRepairedMask()`). Covers stalled shadow-plates on `'squares'` rings as
 * well as dead `'light-segment'` spans on `'artificial'` and axial-lit `'orbital'` rings.
 */
export function sampleLightWithRepairs(
  spec: RingSpec,
  absS: number,
  u: number,
  timeS: number,
  log: RingRepairLog,
  out?: LightSample,
): LightSample {
  const target = out ?? createLightSample();
  return lightAtWithFaultsInto(
    spec,
    absS,
    u,
    timeS,
    target,
    log.compiledLightFaults(spec),
    log.artificialRepairedMask(),
  );
}

const worldLogs = new WeakMap<World, { key: RingKey; log: RingRepairLog }>();

/**
 * Returns the active `RingRepairLog` bound to `world` (re-initializing automatically if
 * `world.ring` changes). Keeps `World` itself untouched (`owns: packages/sim/src/ring-repairs/**`).
 */
export function getRingRepairLog(world: World, options?: RingRepairLogOptions): RingRepairLog {
  const spec = world.ring;
  if (!spec) {
    throw new Error('getRingRepairLog: world has no active ring');
  }
  const key = ringKey(spec);
  const cached = worldLogs.get(world);
  if (cached && cached.key === key) {
    return cached.log;
  }
  const ctx = ringContext(spec);
  const faults = ringFaults(ctx);
  const log = createRingRepairLog(key, spec, faults, options);
  // A cold survey is empty, not a pristine ring. Retry on the next lookup.
  if (!needsWorldGeneratorLoad(spec)) worldLogs.set(world, { key, log });
  return log;
}

/** Clears the cached `RingRepairLog` bound to `world`. */
export function resetRingRepairLog(world: World): void {
  worldLogs.delete(world);
}
