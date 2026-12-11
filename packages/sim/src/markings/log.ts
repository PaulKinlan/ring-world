// Deterministic multiplayer-ready op log, placement validation, weathering decay, and atomic
// snapshot import/export for `?flags=world-markings` (docs/tasks/world-markings.md).
// Zero `Date.now()` calls: all ages and weathering factors derive strictly from `simTimeS`.
import { absS, deltaPosS, type RingKey, type RingPos, type RingSpec } from '@arcward/core';
import type { FeatureSource } from '../atlas/state.ts';
import { computeSimTimestampShiftS, shiftSimTimestamp } from '../clock/timestamp-bridge.ts';
import type { Clock } from '../core/types.ts';
import {
  isValidPigmentId,
  isValidStampId,
  type MarkingPigmentId,
  type MarkingStampId,
} from './catalog.ts';
import { isMarkingPosOnOptionBWindow, normaliseMarkingPosSafe } from './option-b.ts';
import {
  MARKING_AUTHOR_LOCAL,
  MARKING_CELL_SIZE_M,
  MARKING_DEFAULT_RADIUS_M,
  MARKING_EXPOSED_WEATHERING_S,
  MARKING_MAX_OP_HISTORY,
  MARKING_MAX_RADIUS_M,
  MARKING_MIN_RADIUS_M,
  MARKING_PLACE_COOLDOWN_TICKS,
  MARKING_PROTECTED_RADIUS_M,
  MARKING_SHELTER_WEATHERING_SCALE,
  MARKING_SNAPSHOT_VERSION,
  MAX_MARKING_REACH_M,
  MAX_MARKINGS_PER_CELL,
  MAX_MARKINGS_PER_RING,
  type MarkingRejectReason,
  type StampMarkingRequest,
  type Vec3,
  type VisibleWorldMarking,
  type WorldMarkingOp,
  type WorldMarkingRecord,
  type WorldMarkingSnapshot,
} from './types.ts';

export interface MarkingValidationContext {
  readonly spec: RingSpec;
  readonly playerPos: RingPos;
  readonly tick: number;
  readonly lastPlaceTick: number;
  readonly featureSource: FeatureSource | null;
  readonly spawnAnchor: RingPos | null;
}

const MAX_SAFE_RING_COORD = 1e15;

function isFinitePos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object') return false;
  const p = pos as Partial<RingPos>;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    Math.abs(p.ts0) <= MAX_SAFE_RING_COORD &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    Math.abs(p.s) <= MAX_SAFE_RING_COORD &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    Math.abs(p.u) <= MAX_SAFE_RING_COORD &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h) &&
    Math.abs(p.h) <= MAX_SAFE_RING_COORD
  );
}

function isValidSeq(seq: unknown): seq is number {
  return (
    typeof seq === 'number' &&
    Number.isSafeInteger(seq) &&
    seq >= 1 &&
    seq < Number.MAX_SAFE_INTEGER
  );
}

function isValidMarkingId(id: unknown): id is string {
  if (typeof id !== 'string' || id.length > 64) return false;
  const trimmed = id.trim();
  return (
    trimmed.length > 0 &&
    trimmed !== '__proto__' &&
    trimmed !== 'constructor' &&
    trimmed !== 'prototype'
  );
}

function safeNormPos(pos: RingPos, circumferenceM: number): RingPos | null {
  if (!isFinitePos(pos) || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
    return null;
  }
  const norm = normaliseMarkingPosSafe(pos, circumferenceM);
  return isFinitePos(norm) ? norm : null;
}

function normalizeFiniteUnit(raw: unknown): Vec3 | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const x = raw[0];
  const y = raw[1];
  const z = raw[2];
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return null;
  }
  const len = Math.sqrt(x * x + y * y + z * z);
  if (!Number.isFinite(len) || len < 0.95 || len > 1.05) return null;
  return [x / len, y / len, z / len];
}

function validateOrthonormalFrame(
  normalRaw: unknown,
  tangentRaw: unknown,
): {
  normal: Vec3;
  tangent: Vec3;
} | null {
  const normal = normalizeFiniteUnit(normalRaw);
  const tangent = normalizeFiniteUnit(tangentRaw);
  if (!normal || !tangent) return null;
  const dot = normal[0] * tangent[0] + normal[1] * tangent[1] + normal[2] * tangent[2];
  if (!Number.isFinite(dot) || Math.abs(dot) > 0.1) return null;
  // Re-orthogonalize tangent strictly perpendicular to normal.
  const tx = tangent[0] - dot * normal[0];
  const ty = tangent[1] - dot * normal[1];
  const tz = tangent[2] - dot * normal[2];
  const tLen = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (!Number.isFinite(tLen) || tLen <= 1e-6) return null;
  return { normal, tangent: [tx / tLen, ty / tLen, tz / tLen] };
}

function sanitizeAuthor(author: unknown): string {
  if (typeof author !== 'string') return MARKING_AUTHOR_LOCAL;
  const trimmed = author.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return MARKING_AUTHOR_LOCAL;
  return trimmed;
}

/** Deterministic 2 km region cell key for density-cap enforcement (aligned to 22-multiplayer.md). */
export function markingCellKey(pos: RingPos, circumferenceM: number): string {
  const norm = safeNormPos(pos, circumferenceM);
  if (!norm) return '0:0';
  const cellS = Math.floor(absS(norm) / MARKING_CELL_SIZE_M);
  const cellU = Math.floor(norm.u / MARKING_CELL_SIZE_M);
  return `${cellS}:${cellU}`;
}

/**
 * Pure deterministic weathering factor in `[0, 1]` (`0` = freshly painted, `1` = fully weathered).
 * Exposed markings weather over `MARKING_EXPOSED_WEATHERING_S` (48 sim-hours); sheltered cave /
 * overhang markings weather `10x` slower (`MARKING_SHELTER_WEATHERING_SCALE`). Zero `Date.now()`.
 */
export function computeWeathering(
  record: Pick<WorldMarkingRecord, 'createdSimS' | 'sheltered'> | null | undefined,
  simTimeS: number,
): number {
  if (!record || !Number.isFinite(simTimeS) || !Number.isFinite(record.createdSimS)) return 0;
  const elapsed = simTimeS - record.createdSimS;
  if (elapsed <= 0) return 0;
  const rate = record.sheltered ? MARKING_SHELTER_WEATHERING_SCALE : 1;
  const w = (elapsed * rate) / MARKING_EXPOSED_WEATHERING_S;
  return Math.min(w, 1);
}

function distance3M(a: RingPos, b: RingPos, circumferenceM: number): number {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  return Math.sqrt(ds * ds + du * du + dh * dh);
}

function distanceHorizM(a: RingPos, b: RingPos, circumferenceM: number): number {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  return Math.sqrt(ds * ds + du * du);
}

/** Validates a marking placement request against bounds, reach, frame, protected zones, caps, and cooldown. */
export function validateMarkingPlacement(
  log: RingMarkingLog,
  req: StampMarkingRequest,
  ctx: MarkingValidationContext,
): MarkingRejectReason | null {
  if (!req || typeof req !== 'object' || !ctx || !ctx.spec || typeof ctx.spec !== 'object') {
    return 'invalid-stamp';
  }
  if (!isValidStampId(req.stampId)) return 'invalid-stamp';
  if (!isValidPigmentId(req.pigment)) return 'invalid-pigment';
  if (!isFinitePos(req.pos)) return 'invalid-pos';
  if (!validateOrthonormalFrame(req.normal, req.tangent)) return 'invalid-frame';

  const radiusM = req.radiusM ?? MARKING_DEFAULT_RADIUS_M;
  if (
    typeof radiusM !== 'number' ||
    !Number.isFinite(radiusM) ||
    radiusM < MARKING_MIN_RADIUS_M ||
    radiusM > MARKING_MAX_RADIUS_M
  ) {
    return 'invalid-radius';
  }

  const C = ctx.spec.circumferenceM;
  const halfW = ctx.spec.widthM * 0.5;
  const radiusR = ctx.spec.radiusM;
  if (
    !(C > 0) ||
    !Number.isFinite(C) ||
    !(halfW > 0) ||
    !Number.isFinite(halfW) ||
    !(radiusR > 0) ||
    !Number.isFinite(radiusR)
  ) {
    return 'out-of-bounds';
  }
  if (Math.abs(req.pos.u) > halfW) return 'out-of-bounds';
  const normPos = safeNormPos(req.pos, C);
  if (!normPos) return 'invalid-pos';
  if (isMarkingPosOnOptionBWindow(ctx.spec, normPos)) return 'out-of-bounds';

  const normPlayer = safeNormPos(ctx.playerPos, C);
  if (normPlayer) {
    const reach = distance3M(normPlayer, normPos, C);
    if (!Number.isFinite(reach) || reach > MAX_MARKING_REACH_M + 1e-4) {
      return 'out-of-reach';
    }
  } else {
    return 'out-of-reach';
  }

  if (
    !Number.isFinite(ctx.tick) ||
    Number.isNaN(ctx.lastPlaceTick) ||
    ctx.tick - ctx.lastPlaceTick < MARKING_PLACE_COOLDOWN_TICKS
  ) {
    return 'cooldown';
  }

  if (log.count >= MAX_MARKINGS_PER_RING) return 'ring-cap';

  const cellKey = markingCellKey(normPos, C);
  if (log.cellCount(cellKey) >= MAX_MARKINGS_PER_CELL) return 'cell-cap';

  // Protected zones: spawn vista anchor + notable ring landmarks (float64 wrap across s = 0).
  if (ctx.spawnAnchor && isFinitePos(ctx.spawnAnchor)) {
    const normAnchor = safeNormPos(ctx.spawnAnchor, C);
    if (normAnchor && distanceHorizM(normPos, normAnchor, C) < MARKING_PROTECTED_RADIUS_M) {
      return 'protected-zone';
    }
  }
  if (ctx.featureSource) {
    let nearby: ReturnType<FeatureSource['featuresNear']> | null = null;
    try {
      nearby = ctx.featureSource.featuresNear(ctx.spec, normPos, MARKING_PROTECTED_RADIUS_M);
    } catch {
      nearby = null;
    }
    if (Array.isArray(nearby)) {
      for (let i = 0; i < nearby.length; i++) {
        const f = nearby[i];
        if (!f || !isFinitePos(f.pos)) continue;
        const normFeature = safeNormPos(f.pos, C);
        if (normFeature && distanceHorizM(normPos, normFeature, C) < MARKING_PROTECTED_RADIUS_M) {
          return 'protected-zone';
        }
      }
    }
  }

  return null;
}

/** Deterministic per-ring surface marking state and op log. */
export class RingMarkingLog {
  readonly ringKey: RingKey;
  #nextSeq = 1;
  #records = new Map<string, WorldMarkingRecord>();
  #recordCells = new Map<string, string>();
  #cellCounts = new Map<string, number>();
  #ops: WorldMarkingOp[] = [];

  constructor(ringKey: RingKey) {
    this.ringKey = ringKey;
  }

  get count(): number {
    return this.#records.size;
  }

  get nextSeq(): number {
    return this.#nextSeq;
  }

  cellCount(cellKey: string): number {
    return this.#cellCounts.get(cellKey) ?? 0;
  }

  get(id: string): WorldMarkingRecord | undefined {
    return this.#records.get(id);
  }

  list(): WorldMarkingRecord[] {
    return Array.from(this.#records.values());
  }

  /** Internal zero-allocation iterator for hot sim loops (do not mutate during iteration). */
  valuesUnsafe(): IterableIterator<WorldMarkingRecord> {
    return this.#records.values();
  }

  ops(): readonly WorldMarkingOp[] {
    return this.#ops.slice();
  }

  #bumpCell(cellKey: string, delta: number): void {
    const next = (this.#cellCounts.get(cellKey) ?? 0) + delta;
    if (next <= 0) this.#cellCounts.delete(cellKey);
    else this.#cellCounts.set(cellKey, next);
  }

  #allocSeq(): number {
    if (this.#nextSeq >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError('world-markings: sequence space exhausted');
    }
    const seq = this.#nextSeq;
    this.#nextSeq = seq + 1;
    return seq;
  }

  #pushOp(op: WorldMarkingOp): void {
    this.#ops.push(op);
    if (this.#ops.length > MARKING_MAX_OP_HISTORY) {
      this.#ops.splice(0, this.#ops.length - MARKING_MAX_OP_HISTORY);
    }
  }

  /** Applies a validated stamp op and returns the stored marking record and multiplayer-ready op. */
  applyStamp(
    pos: RingPos,
    normal: Vec3,
    tangent: Vec3,
    radiusM: number,
    stampId: MarkingStampId,
    pigment: MarkingPigmentId,
    sheltered: boolean,
    simTimeS: number,
    circumferenceM: number,
    author: string = MARKING_AUTHOR_LOCAL,
    explicitId?: string,
  ): { marking: WorldMarkingRecord; op: WorldMarkingOp } {
    if (!isValidStampId(stampId)) {
      throw new RangeError('world-markings: invalid stampId');
    }
    if (!isValidPigmentId(pigment)) {
      throw new RangeError('world-markings: invalid pigment');
    }
    if (!isFinitePos(pos)) {
      throw new RangeError('world-markings: non-finite surface position');
    }
    if (!Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
      throw new RangeError('world-markings: non-positive or non-finite circumferenceM');
    }
    if (explicitId !== undefined && !isValidMarkingId(explicitId)) {
      throw new RangeError('world-markings: invalid explicitId');
    }
    const frame = validateOrthonormalFrame(normal, tangent);
    if (!frame) throw new RangeError('world-markings: non-orthonormal surface frame');
    const normPos = safeNormPos(pos, circumferenceM);
    if (!normPos) {
      throw new RangeError('world-markings: position overflows ring normalisation');
    }
    const safeRadiusM = Number.isFinite(radiusM)
      ? Math.min(MARKING_MAX_RADIUS_M, Math.max(MARKING_MIN_RADIUS_M, radiusM))
      : MARKING_DEFAULT_RADIUS_M;
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const safeAuthor = sanitizeAuthor(author);
    const seq = this.#allocSeq();
    const id = explicitId !== undefined ? explicitId : `m-${seq}`;
    const cellKey = markingCellKey(normPos, circumferenceM);

    const prevCell = this.#recordCells.get(id);
    if (prevCell !== undefined) this.#bumpCell(prevCell, -1);

    const marking: WorldMarkingRecord = {
      id,
      pos: normPos,
      normal: frame.normal,
      tangent: frame.tangent,
      radiusM: safeRadiusM,
      stampId,
      pigment,
      sheltered: Boolean(sheltered),
      author: safeAuthor,
      createdSimS: safeSimS,
      seq,
    };
    const op: WorldMarkingOp = {
      kind: 'stamp',
      seq,
      author: safeAuthor,
      simTimeS: safeSimS,
      id,
      pos: normPos,
      normal: frame.normal,
      tangent: frame.tangent,
      radiusM: marking.radiusM,
      stampId,
      pigment,
      sheltered: marking.sheltered,
    };

    this.#records.set(id, marking);
    this.#recordCells.set(id, cellKey);
    this.#bumpCell(cellKey, 1);
    this.#pushOp(op);
    return { marking, op };
  }

  /** Erases a marking by id and appends a deterministic `erase` op (`null` if id not present). */
  applyErase(
    id: string,
    simTimeS: number,
    author: string = MARKING_AUTHOR_LOCAL,
  ): WorldMarkingOp | null {
    if (!this.#records.has(id)) return null;
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const safeAuthor = sanitizeAuthor(author);
    const seq = this.#allocSeq();
    const prevCell = this.#recordCells.get(id);
    if (prevCell !== undefined) this.#bumpCell(prevCell, -1);
    this.#recordCells.delete(id);
    this.#records.delete(id);
    const op: WorldMarkingOp = {
      kind: 'erase',
      seq,
      author: safeAuthor,
      simTimeS: safeSimS,
      id,
    };
    this.#pushOp(op);
    return op;
  }

  /**
   * Queries nearby markings within `maxDistM` of `origin` using exact float64 `deltaPosS` wrap
   * across `s = 0`, sorted deterministically by ascending distance then `id`.
   */
  queryNearby(
    spec: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
    origin: RingPos,
    maxDistM = 160,
    maxCount = 64,
    simTimeS = 0,
  ): readonly VisibleWorldMarking[] {
    if (
      !spec ||
      this.#records.size === 0 ||
      !isFinitePos(origin) ||
      !(spec.circumferenceM > 0) ||
      !Number.isFinite(spec.circumferenceM) ||
      !(maxDistM > 0) ||
      !Number.isFinite(maxDistM) ||
      !(maxCount > 0)
    ) {
      return [];
    }
    const limit = Number.isFinite(maxCount) ? Math.floor(maxCount) : this.#records.size;
    if (limit <= 0) return [];
    const C = spec.circumferenceM;
    const normOrigin = safeNormPos(origin, C);
    if (!normOrigin) return [];
    const found: VisibleWorldMarking[] = [];
    for (const record of this.#records.values()) {
      if (isMarkingPosOnOptionBWindow(spec, record.pos)) continue;
      const distM = distance3M(normOrigin, record.pos, C);
      if (Number.isFinite(distM) && distM <= maxDistM) {
        found.push({
          record,
          distM,
          weathering: computeWeathering(record, simTimeS),
        });
      }
    }
    found.sort(
      (a, b) =>
        a.distM - b.distM || (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0),
    );
    return found.length > limit ? found.slice(0, limit) : found;
  }

  /** Exports a versioned, JSON-serialisable snapshot for private OPFS/IndexedDB persistence. */
  exportSnapshot(): WorldMarkingSnapshot {
    return {
      version: MARKING_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      nextSeq: this.#nextSeq,
      markings: this.list().map((r) => ({
        ...r,
        pos: { ...r.pos },
        normal: [r.normal[0], r.normal[1], r.normal[2]],
        tangent: [r.tangent[0], r.tangent[1], r.tangent[2]],
      })),
      ops: this.#ops.map((o) =>
        o.kind === 'stamp'
          ? {
              ...o,
              pos: { ...o.pos },
              normal: [o.normal[0], o.normal[1], o.normal[2]],
              tangent: [o.tangent[0], o.tangent[1], o.tangent[2]],
            }
          : { ...o },
      ),
    };
  }

  /**
   * Atomically validates and imports a persisted snapshot. Invalid, corrupted, wrong-ring, or
   * over-cap snapshots return `false` without mutating any live state.
   */
  importSnapshot(
    raw: unknown,
    circumferenceM: number,
    halfWidthM?: number,
    spec?: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
  ): boolean {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return false;
    if (halfWidthM !== undefined && (!Number.isFinite(halfWidthM) || !(halfWidthM > 0))) {
      return false;
    }
    const snap = raw as Partial<WorldMarkingSnapshot>;
    if (snap.version !== MARKING_SNAPSHOT_VERSION) return false;
    if (snap.ringKey !== this.ringKey) return false;
    if (!isValidSeq(snap.nextSeq)) {
      return false;
    }
    if (!Array.isArray(snap.markings) || !Array.isArray(snap.ops)) return false;
    if (snap.markings.length > MAX_MARKINGS_PER_RING) return false;
    if (snap.ops.length > MARKING_MAX_OP_HISTORY) return false;

    const nextRecords = new Map<string, WorldMarkingRecord>();
    const nextRecordCells = new Map<string, string>();
    const nextCellCounts = new Map<string, number>();
    let maxSeq = 0;

    for (let i = 0; i < snap.markings.length; i++) {
      const item = snap.markings[i] as Partial<WorldMarkingRecord> | undefined;
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      if (!isValidMarkingId(item.id)) {
        return false;
      }
      if (nextRecords.has(item.id)) return false;
      if (!isFinitePos(item.pos)) return false;
      if (
        halfWidthM !== undefined &&
        Number.isFinite(halfWidthM) &&
        Math.abs(item.pos.u) > halfWidthM
      ) {
        return false;
      }
      const frame = validateOrthonormalFrame(item.normal, item.tangent);
      if (!frame) return false;
      if (
        typeof item.radiusM !== 'number' ||
        !Number.isFinite(item.radiusM) ||
        item.radiusM < MARKING_MIN_RADIUS_M ||
        item.radiusM > MARKING_MAX_RADIUS_M
      ) {
        return false;
      }
      if (!isValidStampId(item.stampId) || !isValidPigmentId(item.pigment)) return false;
      if (typeof item.sheltered !== 'boolean') return false;
      if (
        typeof item.author !== 'string' ||
        item.author.trim().length === 0 ||
        item.author.length > 64
      ) {
        return false;
      }
      if (typeof item.createdSimS !== 'number' || !Number.isFinite(item.createdSimS)) return false;
      if (!isValidSeq(item.seq)) {
        return false;
      }
      if (item.seq > maxSeq) maxSeq = item.seq;

      const normPos = safeNormPos(item.pos, circumferenceM);
      if (!normPos) return false;
      if (spec && isMarkingPosOnOptionBWindow(spec, normPos)) return false;
      const cellKey = markingCellKey(normPos, circumferenceM);
      const cellNext = (nextCellCounts.get(cellKey) ?? 0) + 1;
      if (cellNext > MAX_MARKINGS_PER_CELL) return false;
      nextCellCounts.set(cellKey, cellNext);
      nextRecordCells.set(item.id, cellKey);
      nextRecords.set(item.id, {
        id: item.id,
        pos: normPos,
        normal: frame.normal,
        tangent: frame.tangent,
        radiusM: item.radiusM,
        stampId: item.stampId,
        pigment: item.pigment,
        sheltered: item.sheltered,
        author: item.author.trim(),
        createdSimS: item.createdSimS,
        seq: item.seq,
      });
    }

    const nextOps: WorldMarkingOp[] = [];
    for (let i = 0; i < snap.ops.length; i++) {
      const op = snap.ops[i] as Partial<WorldMarkingOp> | undefined;
      if (!op || typeof op !== 'object' || Array.isArray(op)) return false;
      if (!isValidSeq(op.seq)) return false;
      if (typeof op.author !== 'string' || op.author.trim().length === 0 || op.author.length > 64) {
        return false;
      }
      if (typeof op.simTimeS !== 'number' || !Number.isFinite(op.simTimeS)) return false;
      if (!isValidMarkingId(op.id)) return false;
      if (op.seq > maxSeq) maxSeq = op.seq;

      if (op.kind === 'stamp') {
        if (!isFinitePos(op.pos)) return false;
        if (
          halfWidthM !== undefined &&
          Number.isFinite(halfWidthM) &&
          Math.abs(op.pos.u) > halfWidthM
        ) {
          return false;
        }
        const normPos = safeNormPos(op.pos, circumferenceM);
        if (!normPos) return false;
        const frame = validateOrthonormalFrame(op.normal, op.tangent);
        if (!frame) return false;
        if (
          typeof op.radiusM !== 'number' ||
          !Number.isFinite(op.radiusM) ||
          op.radiusM < MARKING_MIN_RADIUS_M ||
          op.radiusM > MARKING_MAX_RADIUS_M
        ) {
          return false;
        }
        if (!isValidStampId(op.stampId) || !isValidPigmentId(op.pigment)) return false;
        if (typeof op.sheltered !== 'boolean') return false;
        nextOps.push({
          kind: 'stamp',
          seq: op.seq,
          author: op.author.trim(),
          simTimeS: op.simTimeS,
          id: op.id,
          pos: normPos,
          normal: frame.normal,
          tangent: frame.tangent,
          radiusM: op.radiusM,
          stampId: op.stampId,
          pigment: op.pigment,
          sheltered: op.sheltered,
        });
      } else if (op.kind === 'erase') {
        nextOps.push({
          kind: 'erase',
          seq: op.seq,
          author: op.author.trim(),
          simTimeS: op.simTimeS,
          id: op.id,
        });
      } else {
        return false;
      }
    }

    this.#records = nextRecords;
    this.#recordCells = nextRecordCells;
    this.#cellCounts = nextCellCounts;
    this.#ops = nextOps;
    this.#nextSeq = Math.max(snap.nextSeq, maxSeq + 1);
    return true;
  }

  /** Re-anchors saved timestamps on cross-epoch (`free` <-> `real`) load; no-op within same epoch. */
  reanchorTimestamps(clock: Clock): number {
    if (this.#records.size === 0 && this.#ops.length === 0) return 0;
    const stamps: number[] = [];
    for (const rec of this.#records.values()) stamps.push(rec.createdSimS);
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i];
      if (op) stamps.push(op.simTimeS);
    }
    const shiftS = computeSimTimestampShiftS(stamps, clock);
    if (shiftS === 0) return 0;
    for (const [id, rec] of this.#records) {
      this.#records.set(id, {
        ...rec,
        createdSimS: shiftSimTimestamp(rec.createdSimS, shiftS),
      });
    }
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i] as WorldMarkingOp;
      this.#ops[i] = {
        ...op,
        simTimeS: shiftSimTimestamp(op.simTimeS, shiftS),
      };
    }
    return shiftS;
  }
}

/** Deterministic pure replay of a `WorldMarkingOp` stream into a fresh `RingMarkingLog`. */
export function replayMarkingOps(
  ringKey: RingKey,
  ops: readonly WorldMarkingOp[],
  circumferenceM: number,
): RingMarkingLog {
  const log = new RingMarkingLog(ringKey);
  if (!Array.isArray(ops) || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) return log;

  const valid: WorldMarkingOp[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op || typeof op !== 'object' || Array.isArray(op)) continue;
    if (!isValidSeq(op.seq)) continue;
    if (!isValidMarkingId(op.id)) continue;
    if (op.kind !== 'stamp' && op.kind !== 'erase') continue;
    valid.push(op);
  }

  valid.sort((a, b) => {
    if (a.seq !== b.seq) return a.seq < b.seq ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    const ka = a.kind === 'stamp' ? 0 : 1;
    const kb = b.kind === 'stamp' ? 0 : 1;
    return ka - kb;
  });

  for (let i = 0; i < valid.length; i++) {
    const op = valid[i];
    if (!op) continue;
    if (op.kind === 'stamp') {
      const normPos = safeNormPos(op.pos, circumferenceM);
      if (
        !isValidStampId(op.stampId) ||
        !isValidPigmentId(op.pigment) ||
        !isFinitePos(op.pos) ||
        !validateOrthonormalFrame(op.normal, op.tangent) ||
        !normPos
      ) {
        continue;
      }
      if (!log.get(op.id)) {
        if (log.count >= MAX_MARKINGS_PER_RING) continue;
        if (log.cellCount(markingCellKey(normPos, circumferenceM)) >= MAX_MARKINGS_PER_CELL) {
          continue;
        }
      }
      log.applyStamp(
        op.pos,
        op.normal,
        op.tangent,
        op.radiusM,
        op.stampId,
        op.pigment,
        op.sheltered,
        op.simTimeS,
        circumferenceM,
        op.author,
        op.id,
      );
    } else {
      log.applyErase(op.id, op.simTimeS, op.author);
    }
  }
  return log;
}
