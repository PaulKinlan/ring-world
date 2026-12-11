// Deterministic op-log, placement validation, spatial queries, weathering patina, and atomic
// snapshot import/export for Resonance Echo-Stones (docs/tasks/audio-echo-stones.md, #193).
// Zero wall-clock (`Date.now()`) calls: all time derives strictly from caller-supplied `simTimeS`.
import { deltaPosS, type RingKey, type RingPos, type RingSpec, type Water } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { FeatureSource } from '../atlas/state.ts';
import { type CairnPhrase, isValidCairnPhrase } from '../cairns/phrases.ts';
import { computeSimTimestampShiftS, shiftSimTimestamp } from '../clock/timestamp-bridge.ts';
import type { Clock } from '../core/types.ts';
import { isSurfaceWater } from '../water/state.ts';
import { isEchoStonePosOnOptionBWindow, normaliseEchoStonePosSafe } from './option-b.ts';
import {
  ECHO_STONE_AUDIBLE_RANGE_M,
  ECHO_STONE_AUTHOR_LOCAL,
  ECHO_STONE_COOLDOWN_TICKS,
  ECHO_STONE_MAX_OP_HISTORY,
  ECHO_STONE_MAX_WATER_DEPTH_M,
  ECHO_STONE_PROTECTED_RADIUS_M,
  ECHO_STONE_SNAPSHOT_VERSION,
  ECHO_STONE_WEATHERING_WINDOW_S,
  type EchoCadence,
  type EchoStoneOp,
  type EchoStoneRecord,
  type EchoStoneRejectReason,
  type EchoStoneSnapshot,
  type EchoTimbre,
  isValidEchoCadence,
  isValidEchoTimbre,
  MAX_ECHO_STONE_PLACE_REACH_M,
  MAX_ECHO_STONES_PER_RING,
  type NearbyEchoStone,
  type PlaceEchoStoneRequest,
} from './types.ts';
import {
  createEchoStoneSpatialBuffer,
  type EchoStoneSpatialBuffer,
  scanCachedEchoStonesNearby,
} from './wasm/runtime.ts';

const MAX_ECHO_COORD = 1e15;

function isFinitePos(pos: RingPos | undefined | null): pos is RingPos {
  return (
    !!pos &&
    typeof pos.ts0 === 'number' &&
    typeof pos.s === 'number' &&
    typeof pos.u === 'number' &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h) &&
    Math.abs(pos.ts0) <= MAX_ECHO_COORD &&
    Math.abs(pos.s) <= MAX_ECHO_COORD &&
    Math.abs(pos.u) <= MAX_ECHO_COORD &&
    Math.abs(pos.h) <= MAX_ECHO_COORD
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

function cloneRecord(rec: EchoStoneRecord): EchoStoneRecord {
  return {
    id: rec.id,
    pos: clonePos(rec.pos),
    timbre: rec.timbre,
    cadence: rec.cadence,
    phrase: clonePhrase(rec.phrase),
    author: rec.author,
    createdSimS: rec.createdSimS,
    seq: rec.seq,
  };
}

function cloneOp(op: EchoStoneOp): EchoStoneOp {
  if (op.kind === 'place') {
    return {
      kind: 'place',
      seq: op.seq,
      author: op.author,
      simTimeS: op.simTimeS,
      id: op.id,
      pos: clonePos(op.pos),
      timbre: op.timbre,
      cadence: op.cadence,
      phrase: clonePhrase(op.phrase),
    };
  }
  return {
    kind: 'remove',
    seq: op.seq,
    author: op.author,
    simTimeS: op.simTimeS,
    id: op.id,
  };
}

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

function sanitizeAuthor(author: unknown): string {
  if (typeof author !== 'string') return ECHO_STONE_AUTHOR_LOCAL;
  const trimmed = author.trim();
  return trimmed.length > 0 && trimmed.length <= 64 ? trimmed : ECHO_STONE_AUTHOR_LOCAL;
}

function safeNormPos(pos: RingPos, circumferenceM: number): RingPos | null {
  if (!isFinitePos(pos)) return null;
  if (Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const norm = normaliseEchoStonePosSafe(pos, circumferenceM);
    return isFinitePos(norm) ? norm : null;
  }
  return clonePos(pos);
}

function withinRadius2D(a: RingPos, b: RingPos, circumferenceM: number, radiusSq: number): boolean {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  return Number.isFinite(ds) && Number.isFinite(du) && ds * ds + du * du < radiusSq;
}

/**
 * Deterministic weathering patina in `[0, 1]` computed purely from simulation time
 * (`0` fresh, `1` fully weathered after `ECHO_STONE_WEATHERING_WINDOW_S`).
 */
export function computeEchoPatina(
  stone: Pick<EchoStoneRecord, 'createdSimS'> | null | undefined,
  simTimeS: number,
  windowS = ECHO_STONE_WEATHERING_WINDOW_S,
): number {
  if (
    !stone ||
    !Number.isFinite(simTimeS) ||
    !Number.isFinite(stone.createdSimS) ||
    !Number.isFinite(windowS) ||
    windowS <= 0
  ) {
    return 0;
  }
  const ageS = simTimeS - stone.createdSimS;
  if (ageS <= 0) return 0;
  return Math.min(1, ageS / windowS);
}

export interface EchoStoneValidationContext {
  readonly spec: RingSpec;
  readonly playerPos: RingPos;
  readonly tick: number;
  readonly lastPlaceTick: number;
  readonly water?: Water | null;
  readonly featureSource?: FeatureSource | null;
  readonly spawnAnchor?: RingPos | null;
}

/**
 * Validates an Echo-Stone placement request against closed enums, ring bounds, reach, cooldown,
 * ring capacity, water depth (`<= 0.4 m`), and protected zones (`35 m` across `s = 0` seam).
 * Returns `null` when valid, or the first rejection reason.
 */
export function validateEchoStonePlacement(
  log: RingEchoStoneLog,
  req: PlaceEchoStoneRequest,
  ctx: EchoStoneValidationContext,
): EchoStoneRejectReason | null {
  if (!req || typeof req !== 'object' || !isValidEchoTimbre(req.timbre)) return 'invalid-timbre';
  if (!isValidEchoCadence(req.cadence)) return 'invalid-cadence';
  if (!isValidCairnPhrase(req.phrase)) return 'invalid-phrase';
  if (!ctx || typeof ctx !== 'object' || !ctx.spec) return 'out-of-bounds';
  if (!isFinitePos(req.pos) || !isFinitePos(ctx.playerPos)) return 'invalid-pos';

  const C = ctx.spec.circumferenceM;
  const W = ctx.spec.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) return 'out-of-bounds';
  if (Math.abs(req.pos.u) > W * 0.5) return 'out-of-bounds';

  const normPos = safeNormPos(req.pos, C);
  const normPlayer = safeNormPos(ctx.playerPos, C);
  if (!normPos || !normPlayer) return 'invalid-pos';

  if (isEchoStonePosOnOptionBWindow(ctx.spec, normPos)) return 'out-of-bounds';

  const ds = deltaPosS(normPlayer, normPos, C);
  const du = normPos.u - normPlayer.u;
  const dh = normPos.h - normPlayer.h;
  const distM = Math.hypot(ds, du, dh);
  if (!Number.isFinite(distM) || distM > MAX_ECHO_STONE_PLACE_REACH_M + 1e-6) {
    return 'out-of-reach';
  }

  if (!req.ignoreCooldown) {
    const corruptLastTick =
      ctx.lastPlaceTick !== Number.NEGATIVE_INFINITY && !Number.isFinite(ctx.lastPlaceTick);
    if (
      !Number.isFinite(ctx.tick) ||
      corruptLastTick ||
      ctx.tick - ctx.lastPlaceTick < ECHO_STONE_COOLDOWN_TICKS
    ) {
      return 'cooldown';
    }
  }

  if (log.count >= MAX_ECHO_STONES_PER_RING) {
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
      (!Number.isFinite(sample.depthM) || sample.depthM > ECHO_STONE_MAX_WATER_DEPTH_M)
    ) {
      return 'in-water';
    }
  }

  const protectedSq = ECHO_STONE_PROTECTED_RADIUS_M * ECHO_STONE_PROTECTED_RADIUS_M;
  if (ctx.spawnAnchor && isFinitePos(ctx.spawnAnchor)) {
    const anchor = safeNormPos(ctx.spawnAnchor, C);
    if (anchor && withinRadius2D(anchor, normPos, C, protectedSq)) {
      return 'protected-zone';
    }
  }

  if (ctx.featureSource) {
    let nearby: ReturnType<FeatureSource['featuresNear']> | null = null;
    try {
      nearby = ctx.featureSource.featuresNear(ctx.spec, normPos, ECHO_STONE_PROTECTED_RADIUS_M);
    } catch {
      nearby = null;
    }
    if (Array.isArray(nearby)) {
      for (let i = 0; i < nearby.length; i++) {
        const f = nearby[i];
        if (!f || !isFinitePos(f.pos)) continue;
        const featurePos = safeNormPos(f.pos, C);
        if (featurePos && withinRadius2D(featurePos, normPos, C, protectedSq)) {
          return 'protected-zone';
        }
      }
    }
  }

  return null;
}

/** Per-ring deterministic Resonance Echo-Stone op-log and active stone index. */
export class RingEchoStoneLog {
  readonly ringKey: RingKey;
  readonly #stones = new Map<string, EchoStoneRecord>();
  readonly #ops: EchoStoneOp[] = [];
  #nextSeq = 1;
  #dirty = false;
  #spatialBuf: EchoStoneSpatialBuffer | null = null;
  readonly #spatialRecords: EchoStoneRecord[] = [];
  #spatialDirty = true;

  constructor(ringKey: RingKey) {
    this.ringKey = ringKey;
  }

  get count(): number {
    return this.#stones.size;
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

  get(id: string): EchoStoneRecord | null {
    const rec = this.#stones.get(id);
    return rec ? cloneRecord(rec) : null;
  }

  list(): EchoStoneRecord[] {
    const out: EchoStoneRecord[] = [];
    for (const rec of this.#stones.values()) out.push(cloneRecord(rec));
    out.sort((a, b) =>
      a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    return out;
  }

  #allocSeq(explicitSeq?: number): number {
    if (this.#nextSeq >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError('echo-stone sequence space exhausted');
    }
    const seq =
      explicitSeq !== undefined && isValidSeq(explicitSeq) && explicitSeq >= this.#nextSeq
        ? explicitSeq
        : this.#nextSeq;
    this.#nextSeq = seq + 1;
    return seq;
  }

  #pushOp(op: EchoStoneOp): void {
    this.#ops.push(op);
    while (this.#ops.length > ECHO_STONE_MAX_OP_HISTORY) {
      this.#ops.shift();
    }
  }

  /** Appends a `place` op and stores the Echo-Stone record. */
  applyPlace(
    pos: RingPos,
    timbre: EchoTimbre,
    cadence: EchoCadence,
    phrase: Readonly<CairnPhrase>,
    simTimeS: number,
    circumferenceM = 0,
    author = ECHO_STONE_AUTHOR_LOCAL,
    explicitId?: string,
    explicitSeq?: number,
    emitObs = true,
  ): { readonly stone: EchoStoneRecord; readonly op: EchoStoneOp } {
    const seq = this.#allocSeq(explicitSeq);
    const id = isValidId(explicitId) ? explicitId : `es:${seq}`;
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const safeAuthor = sanitizeAuthor(author);
    const normPos = safeNormPos(pos, circumferenceM) ?? clonePos(pos);
    const safePhrase = clonePhrase(phrase);

    const record: EchoStoneRecord = {
      id,
      pos: normPos,
      timbre,
      cadence,
      phrase: safePhrase,
      author: safeAuthor,
      createdSimS: safeSimS,
      seq,
    };
    this.#stones.set(id, record);

    const op: EchoStoneOp = {
      kind: 'place',
      seq,
      author: safeAuthor,
      simTimeS: safeSimS,
      id,
      pos: clonePos(normPos),
      timbre,
      cadence,
      phrase: clonePhrase(safePhrase),
    };
    this.#pushOp(op);
    this.#dirty = true;
    this.#spatialDirty = true;
    if (emitObs) {
      obs.count('echo_stones.place', 1);
      obs.event('echo_stones.place', { id, timbre, cadence, seq });
    }
    return { stone: cloneRecord(record), op: cloneOp(op) };
  }

  /** Removes an Echo-Stone by `id`, recording a deterministic `remove` op. */
  applyRemove(
    id: string,
    simTimeS: number,
    author = ECHO_STONE_AUTHOR_LOCAL,
    explicitSeq?: number,
    emitObs = true,
  ): EchoStoneOp | null {
    if (!this.#stones.has(id)) return null;
    this.#stones.delete(id);

    const seq = this.#allocSeq(explicitSeq);
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const op: EchoStoneOp = {
      kind: 'remove',
      seq,
      author: sanitizeAuthor(author),
      simTimeS: safeSimS,
      id,
    };
    this.#pushOp(op);
    this.#dirty = true;
    this.#spatialDirty = true;
    if (emitObs) {
      obs.count('echo_stones.remove', 1);
      obs.event('echo_stones.remove', { id, seq });
    }
    return cloneOp(op);
  }

  #syncSpatial(): EchoStoneSpatialBuffer {
    const needed = Math.max(this.#stones.size, MAX_ECHO_STONES_PER_RING);
    let buf = this.#spatialBuf;
    if (!buf || buf.ts0.length < needed) {
      buf = createEchoStoneSpatialBuffer(needed);
      this.#spatialBuf = buf;
      this.#spatialDirty = true;
    }
    if (this.#spatialDirty) {
      let i = 0;
      for (const rec of this.#stones.values()) {
        if (i >= buf.ts0.length) break;
        this.#spatialRecords[i] = rec;
        buf.ts0[i] = rec.pos.ts0;
        buf.s[i] = rec.pos.s;
        buf.u[i] = rec.pos.u;
        buf.h[i] = rec.pos.h;
        buf.createdSimS[i] = rec.createdSimS;
        i++;
      }
      this.#spatialRecords.length = i;
      buf.count = i;
      buf.version++;
      this.#spatialDirty = false;
    }
    return buf;
  }

  /**
   * Queries nearby Echo-Stones within `maxDistM` of `origin` using float64 `deltaPosS` wrap
   * across the `s = 0` seam, ordered deterministically by ascending distance then `id`.
   */
  queryNearby(
    spec: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
    origin: RingPos,
    maxDistM = ECHO_STONE_AUDIBLE_RANGE_M,
    maxCount = 8,
    simTimeS = 0,
  ): NearbyEchoStone[] {
    if (!spec) return [];
    const C = spec.circumferenceM;
    if (
      this.#stones.size === 0 ||
      !Number.isFinite(C) ||
      C <= 0 ||
      !isFinitePos(origin) ||
      !Number.isFinite(maxDistM) ||
      maxDistM < 0 ||
      !Number.isFinite(maxCount) ||
      maxCount <= 0
    ) {
      return [];
    }
    const normOrigin = safeNormPos(origin, C);
    if (!normOrigin) return [];

    const limit = Math.floor(maxCount);
    const buf = this.#syncSpatial();
    const scan = scanCachedEchoStonesNearby(
      buf,
      normOrigin.ts0,
      normOrigin.s,
      normOrigin.u,
      normOrigin.h,
      C,
      simTimeS,
      maxDistM,
      ECHO_STONE_WEATHERING_WINDOW_S,
    );
    const out: NearbyEchoStone[] = [];
    for (let k = 0; k < scan.count; k++) {
      const rec = this.#spatialRecords[scan.indices[k] as number];
      if (!rec) continue;
      if (isEchoStonePosOnOptionBWindow(spec, rec.pos)) continue;
      out.push({
        stone: cloneRecord(rec),
        distanceM: scan.distancesM[k] as number,
        patina: scan.patinas[k] as number,
      });
    }
    out.sort((a, b) => {
      if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
      return a.stone.id < b.stone.id ? -1 : a.stone.id > b.stone.id ? 1 : 0;
    });
    if (out.length > limit) out.length = limit;
    return out;
  }

  /** Deep-cloned plain-object snapshot safe for `structuredClone` and OPFS JSON storage. */
  exportSnapshot(): EchoStoneSnapshot {
    const stones = this.list();
    const ops: EchoStoneOp[] = new Array(this.#ops.length);
    for (let i = 0; i < this.#ops.length; i++) {
      ops[i] = cloneOp(this.#ops[i] as EchoStoneOp);
    }
    return {
      version: ECHO_STONE_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      nextSeq: this.#nextSeq,
      stones,
      ops,
    };
  }

  /**
   * Validates and atomically replaces state from `raw`. Invalid, corrupt, or wrong-ring
   * payloads return `false` and emit `echo_stones.store.rejected` without mutating live state.
   */
  importSnapshot(
    raw: unknown,
    circumferenceM = 0,
    spec?: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'widthM' | 'ends' | 'bands' | 'generator'>>,
  ): boolean {
    const reject = (reason: string): false => {
      obs.count('echo_stones.store.rejected', 1);
      obs.event('echo_stones.store.rejected', { reason });
      return false;
    };

    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return reject('not-object');
    if (circumferenceM !== 0 && (!Number.isFinite(circumferenceM) || circumferenceM < 0)) {
      return reject('invalid-circumference');
    }
    const snap = raw as Partial<EchoStoneSnapshot>;
    if (snap.version !== ECHO_STONE_SNAPSHOT_VERSION) return reject('version');
    if (snap.ringKey !== this.ringKey) return reject('ringKeyMismatch');
    if (!Array.isArray(snap.stones) || !Array.isArray(snap.ops)) return reject('invalid-arrays');
    if (snap.stones.length > MAX_ECHO_STONES_PER_RING) return reject('capacity-exceeded');
    if (snap.ops.length > ECHO_STONE_MAX_OP_HISTORY * 8) return reject('ops-history-exceeded');
    if (
      typeof snap.nextSeq !== 'number' ||
      !Number.isSafeInteger(snap.nextSeq) ||
      snap.nextSeq < 1 ||
      snap.nextSeq >= Number.MAX_SAFE_INTEGER
    ) {
      return reject('invalid-seq');
    }

    const nextMap = new Map<string, EchoStoneRecord>();
    let maxSeq = snap.nextSeq - 1;

    for (let i = 0; i < snap.stones.length; i++) {
      const s = snap.stones[i] as Partial<EchoStoneRecord> | undefined;
      if (
        !s ||
        typeof s !== 'object' ||
        Array.isArray(s) ||
        !isValidId(s.id) ||
        !isFinitePos(s.pos) ||
        !isValidEchoTimbre(s.timbre) ||
        !isValidEchoCadence(s.cadence) ||
        !isValidCairnPhrase(s.phrase) ||
        (s.author !== undefined && typeof s.author !== 'string') ||
        typeof s.createdSimS !== 'number' ||
        !Number.isFinite(s.createdSimS) ||
        !isValidSeq(s.seq)
      ) {
        return reject('invalid-stone');
      }
      if (nextMap.has(s.id)) return reject('duplicate-id');
      const normPos = safeNormPos(s.pos, circumferenceM);
      if (!normPos) return reject('invalid-stone-pos');
      if (spec) {
        if (
          typeof spec.widthM === 'number' &&
          Number.isFinite(spec.widthM) &&
          spec.widthM > 0 &&
          Math.abs(normPos.u) > spec.widthM * 0.5
        ) {
          return reject('out-of-bounds');
        }
        if (isEchoStonePosOnOptionBWindow(spec, normPos)) {
          return reject('option-b-window');
        }
      }
      if (s.seq > maxSeq) maxSeq = s.seq;
      nextMap.set(s.id, {
        id: s.id,
        pos: normPos,
        timbre: s.timbre,
        cadence: s.cadence,
        phrase: clonePhrase(s.phrase),
        author: sanitizeAuthor(s.author),
        createdSimS: s.createdSimS,
        seq: s.seq,
      });
    }

    const parsedOps: EchoStoneOp[] = [];
    for (let i = 0; i < snap.ops.length; i++) {
      const op = snap.ops[i] as Partial<EchoStoneOp> | undefined;
      if (
        !op ||
        typeof op !== 'object' ||
        Array.isArray(op) ||
        !isValidId(op.id) ||
        !isValidSeq(op.seq) ||
        (op.author !== undefined && typeof op.author !== 'string') ||
        typeof op.simTimeS !== 'number' ||
        !Number.isFinite(op.simTimeS)
      ) {
        return reject('invalid-op');
      }
      if (op.seq > maxSeq) maxSeq = op.seq;
      if (op.kind === 'place') {
        if (
          !isFinitePos(op.pos) ||
          !isValidEchoTimbre(op.timbre) ||
          !isValidEchoCadence(op.cadence) ||
          !isValidCairnPhrase(op.phrase)
        ) {
          return reject('invalid-place-op');
        }
        const normPos = safeNormPos(op.pos, circumferenceM);
        if (!normPos) return reject('invalid-place-op');
        parsedOps.push({
          kind: 'place',
          seq: op.seq,
          author: sanitizeAuthor(op.author),
          simTimeS: op.simTimeS,
          id: op.id,
          pos: normPos,
          timbre: op.timbre,
          cadence: op.cadence,
          phrase: clonePhrase(op.phrase),
        });
      } else if (op.kind === 'remove') {
        parsedOps.push({
          kind: 'remove',
          seq: op.seq,
          author: sanitizeAuthor(op.author),
          simTimeS: op.simTimeS,
          id: op.id,
        });
      } else {
        return reject('unknown-op-kind');
      }
    }

    const retainedStart = Math.max(0, parsedOps.length - ECHO_STONE_MAX_OP_HISTORY);
    this.#stones.clear();
    for (const [id, rec] of nextMap) this.#stones.set(id, rec);
    this.#ops.length = 0;
    for (let i = retainedStart; i < parsedOps.length; i++) {
      this.#ops.push(parsedOps[i] as EchoStoneOp);
    }
    this.#nextSeq = Math.max(snap.nextSeq, maxSeq + 1);
    this.#dirty = false;
    this.#spatialDirty = true;
    return true;
  }

  /** Re-anchors saved timestamps on cross-epoch (`free` <-> `real`) load; no-op within same epoch. */
  reanchorTimestamps(clock: Clock): number {
    if (this.#stones.size === 0 && this.#ops.length === 0) return 0;
    const stamps: number[] = [];
    for (const rec of this.#stones.values()) stamps.push(rec.createdSimS);
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i];
      if (op) stamps.push(op.simTimeS);
    }
    const shiftS = computeSimTimestampShiftS(stamps, clock);
    if (shiftS === 0) return 0;
    for (const [id, rec] of this.#stones) {
      this.#stones.set(id, {
        ...rec,
        createdSimS: shiftSimTimestamp(rec.createdSimS, shiftS),
      });
    }
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i] as EchoStoneOp;
      this.#ops[i] = {
        ...op,
        simTimeS: shiftSimTimestamp(op.simTimeS, shiftS),
      };
    }
    this.#dirty = true;
    this.#spatialDirty = true;
    return shiftS;
  }
}

/**
 * Replays a sequence of `EchoStoneOp`s deterministically into a fresh `RingEchoStoneLog`
 * without polluting live telemetry counters.
 */
export function replayEchoStoneOps(
  ringKey: RingKey,
  ops: readonly EchoStoneOp[],
  circumferenceM = 0,
): RingEchoStoneLog {
  const log = new RingEchoStoneLog(ringKey);
  if (!Array.isArray(ops)) return log;
  const validOps: EchoStoneOp[] = [];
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
      if (
        !isFinitePos(op.pos) ||
        !isValidEchoTimbre(op.timbre) ||
        !isValidEchoCadence(op.cadence) ||
        !isValidCairnPhrase(op.phrase)
      ) {
        continue;
      }
    } else if (op.kind !== 'remove') {
      continue;
    }
    validOps.push(op);
  }

  validOps.sort((a, b) => {
    if (a.seq !== b.seq) return a.seq < b.seq ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    if (a.kind === b.kind) return 0;
    return a.kind === 'place' ? -1 : 1;
  });

  for (let i = 0; i < validOps.length; i++) {
    const op = validOps[i] as EchoStoneOp;
    if (op.kind === 'place') {
      if (log.count >= MAX_ECHO_STONES_PER_RING && !log.get(op.id)) continue;
      log.applyPlace(
        op.pos,
        op.timbre,
        op.cadence,
        op.phrase,
        op.simTimeS,
        circumferenceM,
        op.author,
        op.id,
        op.seq,
        false,
      );
    } else {
      log.applyRemove(op.id, op.simTimeS, op.author, op.seq, false);
    }
  }
  return log;
}
