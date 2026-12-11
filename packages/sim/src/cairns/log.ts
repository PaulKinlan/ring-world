// Deterministic op-log, placement validation, visibility queries, weathering patina, and
// atomic snapshot import/export for player-placed signal cairns (docs/tasks/sim-signal-cairns.md).
// Zero wall-clock (`Date.now()`) calls: all time derives strictly from caller-supplied `simTimeS`.
import { deltaPosS, type RingKey, type RingPos, type RingSpec, type Water } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { FeatureSource } from '../atlas/state.ts';
import { computeSimTimestampShiftS, shiftSimTimestamp } from '../clock/timestamp-bridge.ts';
import type { Clock } from '../core/types.ts';
import { isSurfaceWater } from '../water/state.ts';
import { isCairnPosOnOptionBWindow, normaliseCairnPosSafe } from './option-b.ts';
import { type CairnPhrase, isValidCairnPhrase } from './phrases.ts';
import {
  BEACON_VISIBLE_RANGE_M,
  CAIRN_AUTHOR_LOCAL,
  CAIRN_BEACON_COOLDOWN_TICKS,
  CAIRN_MAX_OP_HISTORY,
  CAIRN_MAX_WATER_DEPTH_M,
  CAIRN_SNAPSHOT_VERSION,
  CAIRN_TRAIL_COOLDOWN_TICKS,
  CAIRN_WEATHERING_WINDOW_S,
  type CairnKind,
  type CairnOp,
  type CairnRecord,
  type CairnRejectReason,
  type CairnSnapshot,
  MAX_BEACONS_PER_RING,
  MAX_CAIRN_PLACE_REACH_M,
  MAX_TRAIL_CAIRNS_PER_RING,
  type PlaceCairnRequest,
  PROTECTED_ZONE_RADIUS_M,
  TRAIL_VISIBLE_RANGE_M,
  type VisibleCairn,
} from './types.ts';

function isValidKind(kind: unknown): kind is CairnKind {
  return kind === 'trail' || kind === 'beacon';
}

const MAX_CAIRN_COORD = 1e15;

function isValidId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 64 &&
    id !== '__proto__' &&
    id !== 'constructor' &&
    id !== 'prototype'
  );
}

function isValidSeq(seq: unknown): seq is number {
  return (
    typeof seq === 'number' &&
    Number.isSafeInteger(seq) &&
    seq >= 1 &&
    seq < Number.MAX_SAFE_INTEGER - 1
  );
}

function isFinitePos(pos: RingPos | undefined | null): pos is RingPos {
  return (
    !!pos &&
    typeof pos.ts0 === 'number' &&
    typeof pos.s === 'number' &&
    typeof pos.u === 'number' &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_CAIRN_COORD &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_CAIRN_COORD &&
    Number.isFinite(pos.u) &&
    Math.abs(pos.u) <= MAX_CAIRN_COORD &&
    Number.isFinite(pos.h) &&
    Math.abs(pos.h) <= MAX_CAIRN_COORD
  );
}

function clonePos(pos: RingPos): RingPos {
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
}

function clonePhrase(p: CairnPhrase): CairnPhrase {
  return {
    direction: p.direction,
    subject: p.subject,
    distance: p.distance,
    glyph: p.glyph,
  };
}

function cloneRecord(rec: CairnRecord): CairnRecord {
  return {
    id: rec.id,
    kind: rec.kind,
    pos: clonePos(rec.pos),
    phrase: clonePhrase(rec.phrase),
    author: rec.author,
    createdSimS: rec.createdSimS,
    lastVisitedSimS: rec.lastVisitedSimS,
    seq: rec.seq,
  };
}

function cloneOp(op: CairnOp): CairnOp {
  if (op.kind === 'place') {
    return {
      kind: 'place',
      seq: op.seq,
      author: op.author,
      simTimeS: op.simTimeS,
      id: op.id,
      cairnKind: op.cairnKind,
      pos: clonePos(op.pos),
      phrase: clonePhrase(op.phrase),
    };
  }
  return {
    kind: op.kind,
    seq: op.seq,
    author: op.author,
    simTimeS: op.simTimeS,
    id: op.id,
  };
}

function sanitizeAuthor(author: unknown): string {
  if (typeof author !== 'string') return CAIRN_AUTHOR_LOCAL;
  const trimmed = author.trim();
  return trimmed.length > 0 && trimmed.length <= 64 ? trimmed : CAIRN_AUTHOR_LOCAL;
}

function normCairnPos(pos: RingPos, circumferenceM: number): RingPos {
  if (Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const norm = normaliseCairnPosSafe(pos, circumferenceM);
    if (isFinitePos(norm)) return norm;
  }
  return clonePos(pos);
}

/** Visibility range in metres for a cairn kind. */
export function cairnVisibleRangeM(kind: CairnKind): number {
  return kind === 'beacon' ? BEACON_VISIBLE_RANGE_M : TRAIL_VISIBLE_RANGE_M;
}

/** Placement cap per ring for a cairn kind. */
export function cairnCapacityForKind(kind: CairnKind): number {
  return kind === 'beacon' ? MAX_BEACONS_PER_RING : MAX_TRAIL_CAIRNS_PER_RING;
}

/** Placement cooldown in 60 Hz sim ticks for a cairn kind. */
export function cairnCooldownTicksForKind(kind: CairnKind): number {
  return kind === 'beacon' ? CAIRN_BEACON_COOLDOWN_TICKS : CAIRN_TRAIL_COOLDOWN_TICKS;
}

/**
 * Deterministic weathering patina in `[0, 1]` computed purely from simulation time
 * (`0` fresh, `1` fully weathered after `CAIRN_WEATHERING_WINDOW_S`).
 */
export function computeCairnPatina(
  cairn: Pick<CairnRecord, 'lastVisitedSimS'> | null | undefined,
  simTimeS: number,
  windowS = CAIRN_WEATHERING_WINDOW_S,
): number {
  if (
    !cairn ||
    !Number.isFinite(simTimeS) ||
    !Number.isFinite(cairn.lastVisitedSimS) ||
    !Number.isFinite(windowS) ||
    windowS <= 0
  ) {
    return 0;
  }
  const ageS = simTimeS - cairn.lastVisitedSimS;
  if (ageS <= 0) return 0;
  return Math.min(1, ageS / windowS);
}

export interface CairnValidationContext {
  readonly spec: RingSpec;
  readonly playerPos: RingPos;
  readonly tick: number;
  readonly lastTrailTick: number;
  readonly lastBeaconTick: number;
  readonly water?: Water | null;
  readonly featureSource?: FeatureSource | null;
  readonly spawnAnchor?: RingPos | null;
}

/**
 * Validates a cairn placement request against closed enums, ring bounds, reach, cooldown,
 * per-kind capacity, water depth, and protected zones around landmarks and spawn anchors.
 * Returns `null` when valid, or the first rejection reason.
 */
export function validateCairnPlacement(
  log: RingCairnLog,
  req: PlaceCairnRequest,
  ctx: CairnValidationContext,
): CairnRejectReason | null {
  if (!req || typeof req !== 'object' || !isValidKind(req.kind)) return 'invalid-kind';
  if (!isValidCairnPhrase(req.phrase)) return 'invalid-phrase';
  if (!ctx || typeof ctx !== 'object' || !ctx.spec) return 'out-of-bounds';
  if (!isFinitePos(req.pos) || !isFinitePos(ctx.playerPos)) return 'invalid-pos';

  const C = ctx.spec.circumferenceM;
  const W = ctx.spec.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) return 'out-of-bounds';
  if (Math.abs(req.pos.u) > W * 0.5) return 'out-of-bounds';

  const normPos = normCairnPos(req.pos, C);
  if (isCairnPosOnOptionBWindow(ctx.spec, normPos)) return 'out-of-bounds';

  const normPlayer = normCairnPos(ctx.playerPos, C);
  const ds = deltaPosS(normPlayer, normPos, C);
  const du = normPos.u - normPlayer.u;
  const dh = normPos.h - normPlayer.h;
  const distM = Math.hypot(ds, du, dh);
  if (!Number.isFinite(distM) || distM > MAX_CAIRN_PLACE_REACH_M + 1e-6) {
    return 'out-of-reach';
  }

  if (!req.ignoreCooldown) {
    const lastTick = req.kind === 'beacon' ? ctx.lastBeaconTick : ctx.lastTrailTick;
    const cooldown = cairnCooldownTicksForKind(req.kind);
    const corruptLastTick = lastTick !== Number.NEGATIVE_INFINITY && !Number.isFinite(lastTick);
    if (!Number.isFinite(ctx.tick) || corruptLastTick || ctx.tick - lastTick < cooldown) {
      return 'cooldown';
    }
  }

  if (log.countByKind(req.kind) >= cairnCapacityForKind(req.kind)) {
    return 'capacity';
  }

  if (ctx.water) {
    let sample: ReturnType<Water['waterAt']> | null = null;
    try {
      sample = ctx.water.waterAt(normPos.ts0, normPos.s, normPos.u);
    } catch {
      return 'in-water';
    }
    if (
      sample &&
      isSurfaceWater(sample.kind) &&
      (!Number.isFinite(sample.depthM) || sample.depthM > CAIRN_MAX_WATER_DEPTH_M)
    ) {
      return 'in-water';
    }
  }

  const protectedSq = PROTECTED_ZONE_RADIUS_M * PROTECTED_ZONE_RADIUS_M;
  if (ctx.spawnAnchor && isFinitePos(ctx.spawnAnchor)) {
    const normAnchor = normCairnPos(ctx.spawnAnchor, C);
    const sDs = deltaPosS(normAnchor, normPos, C);
    const sDu = normPos.u - normAnchor.u;
    if (Number.isFinite(sDs) && sDs * sDs + sDu * sDu < protectedSq) {
      return 'protected-zone';
    }
  }

  if (ctx.featureSource) {
    let nearby: ReturnType<FeatureSource['featuresNear']> | null = null;
    try {
      nearby = ctx.featureSource.featuresNear(ctx.spec, normPos, PROTECTED_ZONE_RADIUS_M);
    } catch {
      nearby = null;
    }
    if (Array.isArray(nearby)) {
      for (let i = 0; i < nearby.length; i++) {
        const f = nearby[i];
        if (!f || !isFinitePos(f.pos)) continue;
        const normFeature = normCairnPos(f.pos, C);
        const fDs = deltaPosS(normFeature, normPos, C);
        const fDu = normPos.u - normFeature.u;
        if (Number.isFinite(fDs) && fDs * fDs + fDu * fDu < protectedSq) {
          return 'protected-zone';
        }
      }
    }
  }

  return null;
}

/** Per-ring deterministic signal-cairn log and active index. */
export class RingCairnLog {
  readonly ringKey: RingKey;
  readonly #cairns = new Map<string, CairnRecord>();
  readonly #ops: CairnOp[] = [];
  #nextSeq = 1;
  #trailCount = 0;
  #beaconCount = 0;
  #dirty = false;

  constructor(ringKey: RingKey) {
    this.ringKey = ringKey;
  }

  get count(): number {
    return this.#cairns.size;
  }

  get trailCount(): number {
    return this.#trailCount;
  }

  get beaconCount(): number {
    return this.#beaconCount;
  }

  get nextSeq(): number {
    return this.#nextSeq;
  }

  get dirty(): boolean {
    return this.#dirty;
  }

  clearDirty(): void {
    this.#dirty = false;
  }

  countByKind(kind: CairnKind): number {
    return kind === 'beacon' ? this.#beaconCount : this.#trailCount;
  }

  get(id: string): CairnRecord | null {
    const rec = this.#cairns.get(id);
    return rec ? cloneRecord(rec) : null;
  }

  /** Internal read-only iterator used by zero-allocation sim tick proximity scans. */
  valuesUnsafe(): IterableIterator<CairnRecord> {
    return this.#cairns.values();
  }

  list(): CairnRecord[] {
    const out: CairnRecord[] = [];
    for (const rec of this.#cairns.values()) out.push(cloneRecord(rec));
    out.sort((a, b) => a.seq - b.seq);
    return out;
  }

  #allocSeq(explicitSeq?: number): number {
    if (this.#nextSeq >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError('cairn sequence space exhausted');
    }
    const seq =
      explicitSeq !== undefined && isValidSeq(explicitSeq) && explicitSeq >= this.#nextSeq
        ? explicitSeq
        : this.#nextSeq;
    this.#nextSeq = seq + 1;
    return seq;
  }

  #pushOp(op: CairnOp): void {
    this.#ops.push(op);
    while (this.#ops.length > CAIRN_MAX_OP_HISTORY) {
      this.#ops.shift();
    }
  }

  /** Appends a `place` op and stores the cairn record. */
  applyPlace(
    pos: RingPos,
    kind: CairnKind,
    phrase: Readonly<CairnPhrase>,
    simTimeS: number,
    circumferenceM: number,
    author = CAIRN_AUTHOR_LOCAL,
    explicitId?: string,
    explicitSeq?: number,
    emitObs = true,
  ): { readonly cairn: CairnRecord; readonly op: CairnOp } {
    const seq = this.#allocSeq(explicitSeq);
    const id = isValidId(explicitId) ? explicitId : `c:${seq}`;
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const safeAuthor = sanitizeAuthor(author);
    const normPos = normCairnPos(pos, circumferenceM);
    const safePhrase = clonePhrase(phrase);

    const prev = this.#cairns.get(id);
    if (prev) {
      if (prev.kind === 'beacon') this.#beaconCount--;
      else this.#trailCount--;
    }

    const record: CairnRecord = {
      id,
      kind,
      pos: normPos,
      phrase: safePhrase,
      author: safeAuthor,
      createdSimS: safeSimS,
      lastVisitedSimS: safeSimS,
      seq,
    };
    this.#cairns.set(id, record);
    if (kind === 'beacon') this.#beaconCount++;
    else this.#trailCount++;

    const op: CairnOp = {
      kind: 'place',
      seq,
      author: safeAuthor,
      simTimeS: safeSimS,
      id,
      cairnKind: kind,
      pos: clonePos(normPos),
      phrase: clonePhrase(safePhrase),
    };
    this.#pushOp(op);
    this.#dirty = true;
    if (emitObs) {
      obs.count('cairns.place', 1);
      obs.event('cairns.place', { id, kind, seq });
    }
    return { cairn: cloneRecord(record), op: cloneOp(op) };
  }

  /** Removes a cairn by `id`, recording a deterministic `remove` op. */
  applyRemove(
    id: string,
    simTimeS: number,
    author = CAIRN_AUTHOR_LOCAL,
    explicitSeq?: number,
    emitObs = true,
  ): CairnOp | null {
    const existing = this.#cairns.get(id);
    if (!existing) return null;
    this.#cairns.delete(id);
    if (existing.kind === 'beacon') this.#beaconCount--;
    else this.#trailCount--;

    const seq = this.#allocSeq(explicitSeq);
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const op: CairnOp = {
      kind: 'remove',
      seq,
      author: sanitizeAuthor(author),
      simTimeS: safeSimS,
      id,
    };
    this.#pushOp(op);
    this.#dirty = true;
    if (emitObs) {
      obs.count('cairns.remove', 1);
      obs.event('cairns.remove', { id, seq });
    }
    return cloneOp(op);
  }

  /** Recharges a cairn's weathering patina to `0` at `simTimeS`. */
  applyRecharge(
    id: string,
    simTimeS: number,
    author = CAIRN_AUTHOR_LOCAL,
    explicitSeq?: number,
    emitObs = true,
  ): CairnOp | null {
    const existing = this.#cairns.get(id);
    if (!existing) return null;
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : existing.lastVisitedSimS;
    existing.lastVisitedSimS = Math.max(existing.lastVisitedSimS, safeSimS);

    const seq = this.#allocSeq(explicitSeq);
    const op: CairnOp = {
      kind: 'recharge',
      seq,
      author: sanitizeAuthor(author),
      simTimeS: safeSimS,
      id,
    };
    this.#pushOp(op);
    this.#dirty = true;
    if (emitObs) {
      obs.count('cairns.recharge', 1);
    }
    return cloneOp(op);
  }

  /**
   * Queries visible cairns within each kind's visibility range (`20 km` trail, `500 km` beacon)
   * using float64 `deltaPosS` across the `s = 0` seam, ordered deterministically (beacons first,
   * then closer distance, then `id`).
   */
  queryVisible(
    spec: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
    origin: RingPos,
    simTimeS: number,
    maxCount = 12,
  ): VisibleCairn[] {
    if (!spec) return [];
    const C = spec.circumferenceM;
    if (
      !Number.isFinite(C) ||
      C <= 0 ||
      !isFinitePos(origin) ||
      !Number.isFinite(maxCount) ||
      maxCount <= 0
    ) {
      return [];
    }
    const normOrigin = normCairnPos(origin, C);
    const limit = Math.floor(maxCount);
    const out: VisibleCairn[] = [];
    for (const rec of this.#cairns.values()) {
      if (isCairnPosOnOptionBWindow(spec, rec.pos)) continue;
      const ds = deltaPosS(normOrigin, rec.pos, C);
      const du = rec.pos.u - normOrigin.u;
      const dh = rec.pos.h - normOrigin.h;
      const distM = Math.hypot(ds, du, dh);
      if (!Number.isFinite(distM)) continue;
      if (distM > cairnVisibleRangeM(rec.kind)) continue;
      out.push({
        cairn: cloneRecord(rec),
        distanceM: distM,
        patina: computeCairnPatina(rec, simTimeS),
      });
    }
    out.sort((a, b) => {
      if (a.cairn.kind !== b.cairn.kind) return a.cairn.kind === 'beacon' ? -1 : 1;
      if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
      return a.cairn.id < b.cairn.id ? -1 : a.cairn.id > b.cairn.id ? 1 : 0;
    });
    if (out.length > limit) out.length = limit;
    return out;
  }

  /** Deep-cloned plain-object snapshot safe for `structuredClone` and OPFS JSON storage. */
  exportSnapshot(): CairnSnapshot {
    const cairns = this.list();
    const ops: CairnOp[] = new Array(this.#ops.length);
    for (let i = 0; i < this.#ops.length; i++) {
      ops[i] = cloneOp(this.#ops[i] as CairnOp);
    }
    return {
      version: CAIRN_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      nextSeq: this.#nextSeq,
      cairns,
      ops,
    };
  }

  /**
   * Validates and atomically replaces state from `raw`. Invalid or mismatched snapshots return
   * `false` and emit `obs.event('cairns.store.rejected', ...)` without mutating live state.
   */
  importSnapshot(
    raw: unknown,
    circumferenceM: number,
    spec?: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'widthM' | 'ends' | 'bands' | 'generator'>>,
  ): boolean {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      obs.event('cairns.store.rejected', { reason: 'not-object' });
      return false;
    }
    if (circumferenceM !== 0 && (!Number.isFinite(circumferenceM) || circumferenceM < 0)) {
      obs.event('cairns.store.rejected', { reason: 'invalid-circumference' });
      return false;
    }
    const snap = raw as Partial<CairnSnapshot>;
    if (snap.version !== CAIRN_SNAPSHOT_VERSION) {
      obs.event('cairns.store.rejected', { reason: 'version', version: snap.version });
      return false;
    }
    if (snap.ringKey !== this.ringKey) {
      obs.event('cairns.store.rejected', {
        reason: 'ringKeyMismatch',
        expected: this.ringKey,
        got: snap.ringKey,
      });
      return false;
    }
    if (!Array.isArray(snap.cairns) || !Array.isArray(snap.ops)) {
      obs.event('cairns.store.rejected', { reason: 'invalid-arrays' });
      return false;
    }
    if (snap.cairns.length > MAX_TRAIL_CAIRNS_PER_RING + MAX_BEACONS_PER_RING) {
      obs.event('cairns.store.rejected', { reason: 'capacity-exceeded' });
      return false;
    }
    if (snap.ops.length > CAIRN_MAX_OP_HISTORY * 8) {
      obs.event('cairns.store.rejected', { reason: 'ops-history-exceeded' });
      return false;
    }
    if (
      typeof snap.nextSeq !== 'number' ||
      !Number.isSafeInteger(snap.nextSeq) ||
      snap.nextSeq < 1 ||
      snap.nextSeq >= Number.MAX_SAFE_INTEGER
    ) {
      obs.event('cairns.store.rejected', { reason: 'invalid-seq' });
      return false;
    }

    const nextMap = new Map<string, CairnRecord>();
    let nextTrail = 0;
    let nextBeacon = 0;
    let maxSeq = snap.nextSeq - 1;

    for (let i = 0; i < snap.cairns.length; i++) {
      const c = snap.cairns[i] as Partial<CairnRecord> | undefined;
      if (
        !c ||
        typeof c !== 'object' ||
        Array.isArray(c) ||
        !isValidId(c.id) ||
        !isValidKind(c.kind) ||
        !isFinitePos(c.pos) ||
        !isValidCairnPhrase(c.phrase) ||
        (c.author !== undefined && typeof c.author !== 'string') ||
        !Number.isFinite(c.createdSimS) ||
        !Number.isFinite(c.lastVisitedSimS) ||
        !isValidSeq(c.seq)
      ) {
        obs.event('cairns.store.rejected', { reason: 'invalid-cairn', index: i });
        return false;
      }
      if (nextMap.has(c.id)) {
        obs.event('cairns.store.rejected', { reason: 'duplicate-id', id: c.id });
        return false;
      }
      if (c.kind === 'beacon') nextBeacon++;
      else nextTrail++;
      if (nextTrail > MAX_TRAIL_CAIRNS_PER_RING || nextBeacon > MAX_BEACONS_PER_RING) {
        obs.event('cairns.store.rejected', { reason: 'capacity-exceeded' });
        return false;
      }
      if (c.seq > maxSeq) maxSeq = c.seq;
      const normPos = normCairnPos(c.pos, circumferenceM);
      if (spec) {
        if (
          typeof spec.widthM === 'number' &&
          Number.isFinite(spec.widthM) &&
          spec.widthM > 0 &&
          Math.abs(normPos.u) > spec.widthM * 0.5
        ) {
          obs.event('cairns.store.rejected', { reason: 'out-of-bounds', index: i });
          return false;
        }
        if (isCairnPosOnOptionBWindow(spec, normPos)) {
          obs.event('cairns.store.rejected', { reason: 'option-b-window', index: i });
          return false;
        }
      }
      nextMap.set(c.id, {
        id: c.id,
        kind: c.kind,
        pos: normPos,
        phrase: clonePhrase(c.phrase),
        author: sanitizeAuthor(c.author),
        createdSimS: c.createdSimS as number,
        lastVisitedSimS: Math.max(c.createdSimS as number, c.lastVisitedSimS as number),
        seq: c.seq,
      });
    }

    const parsedOps: CairnOp[] = [];
    for (let i = 0; i < snap.ops.length; i++) {
      const op = snap.ops[i] as Partial<CairnOp> | undefined;
      if (
        !op ||
        typeof op !== 'object' ||
        Array.isArray(op) ||
        !isValidId(op.id) ||
        !isValidSeq(op.seq) ||
        (op.author !== undefined && typeof op.author !== 'string') ||
        !Number.isFinite(op.simTimeS)
      ) {
        obs.event('cairns.store.rejected', { reason: 'invalid-op', index: i });
        return false;
      }
      if (op.seq > maxSeq) maxSeq = op.seq;
      if (op.kind === 'place') {
        if (!isValidKind(op.cairnKind) || !isFinitePos(op.pos) || !isValidCairnPhrase(op.phrase)) {
          obs.event('cairns.store.rejected', { reason: 'invalid-place-op', index: i });
          return false;
        }
        parsedOps.push({
          kind: 'place',
          seq: op.seq,
          author: sanitizeAuthor(op.author),
          simTimeS: op.simTimeS as number,
          id: op.id,
          cairnKind: op.cairnKind,
          pos: normCairnPos(op.pos, circumferenceM),
          phrase: clonePhrase(op.phrase),
        });
      } else if (op.kind === 'remove' || op.kind === 'recharge') {
        parsedOps.push({
          kind: op.kind,
          seq: op.seq,
          author: sanitizeAuthor(op.author),
          simTimeS: op.simTimeS as number,
          id: op.id,
        });
      } else {
        obs.event('cairns.store.rejected', { reason: 'unknown-op-kind', index: i });
        return false;
      }
    }

    const retainedStart = Math.max(0, parsedOps.length - CAIRN_MAX_OP_HISTORY);
    this.#cairns.clear();
    for (const [id, rec] of nextMap) this.#cairns.set(id, rec);
    this.#ops.length = 0;
    for (let i = retainedStart; i < parsedOps.length; i++) {
      this.#ops.push(parsedOps[i] as CairnOp);
    }
    this.#trailCount = nextTrail;
    this.#beaconCount = nextBeacon;
    this.#nextSeq = maxSeq + 1;
    this.#dirty = false;
    return true;
  }

  /** Re-anchors saved timestamps on cross-epoch (`free` <-> `real`) load; no-op within same epoch. */
  reanchorTimestamps(clock: Clock): number {
    if (this.#cairns.size === 0 && this.#ops.length === 0) return 0;
    const stamps: number[] = [];
    for (const rec of this.#cairns.values()) {
      stamps.push(rec.createdSimS, rec.lastVisitedSimS);
    }
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i];
      if (op) stamps.push(op.simTimeS);
    }
    const shiftS = computeSimTimestampShiftS(stamps, clock);
    if (shiftS === 0) return 0;
    for (const [id, rec] of this.#cairns) {
      const nextCreated = shiftSimTimestamp(rec.createdSimS, shiftS);
      const nextVisited = Math.max(nextCreated, shiftSimTimestamp(rec.lastVisitedSimS, shiftS));
      this.#cairns.set(id, {
        ...rec,
        createdSimS: nextCreated,
        lastVisitedSimS: nextVisited,
      });
    }
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i] as CairnOp;
      this.#ops[i] = {
        ...op,
        simTimeS: shiftSimTimestamp(op.simTimeS, shiftS),
      };
    }
    this.#dirty = true;
    return shiftS;
  }
}

function cairnOpKindRank(kind: CairnOp['kind']): number {
  return kind === 'place' ? 0 : kind === 'recharge' ? 1 : 2;
}

/** Replays a sequence of `CairnOp`s deterministically into a fresh `RingCairnLog`. */
export function replayCairnOps(
  ringKey: RingKey,
  ops: readonly CairnOp[],
  circumferenceM: number,
): RingCairnLog {
  const log = new RingCairnLog(ringKey);
  if (!Array.isArray(ops)) return log;
  const validOps: CairnOp[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (
      !op ||
      typeof op !== 'object' ||
      Array.isArray(op) ||
      !isValidId(op.id) ||
      !isValidSeq(op.seq) ||
      !Number.isFinite(op.simTimeS)
    ) {
      continue;
    }
    if (op.kind === 'place') {
      if (!isValidKind(op.cairnKind) || !isFinitePos(op.pos) || !isValidCairnPhrase(op.phrase)) {
        continue;
      }
    } else if (op.kind !== 'remove' && op.kind !== 'recharge') {
      continue;
    }
    validOps.push(op);
  }
  validOps.sort((a, b) => {
    if (a.seq !== b.seq) return a.seq < b.seq ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return cairnOpKindRank(a.kind) - cairnOpKindRank(b.kind);
  });
  for (let i = 0; i < validOps.length; i++) {
    const op = validOps[i] as CairnOp;
    if (op.kind === 'place') {
      if (log.countByKind(op.cairnKind) >= cairnCapacityForKind(op.cairnKind) && !log.get(op.id)) {
        continue;
      }
      log.applyPlace(
        op.pos,
        op.cairnKind,
        op.phrase,
        op.simTimeS,
        circumferenceM,
        op.author,
        op.id,
        op.seq,
        false,
      );
    } else if (op.kind === 'remove') {
      log.applyRemove(op.id, op.simTimeS, op.author, op.seq, false);
    } else if (op.kind === 'recharge') {
      log.applyRecharge(op.id, op.simTimeS, op.author, op.seq, false);
    }
  }
  return log;
}
