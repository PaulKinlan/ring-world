// Deterministic op-log, placement validation, spatial visibility/chime-audio queries,
// weathering patina, and atomic snapshot import/export for physical world artifacts (#194).
import { deltaPosS, type RingKey, type RingPos, type RingSpec, type Water } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { FeatureSource } from '../atlas/state.ts';
import { type CairnPhrase, isValidCairnPhrase } from '../cairns/phrases.ts';
import { computeSimTimestampShiftS, shiftSimTimestamp } from '../clock/timestamp-bridge.ts';
import type { Clock } from '../core/types.ts';
import { isSurfaceWater } from '../water/state.ts';
import { stepRiverBottle } from './advect.ts';
import {
  isArtifactPosOnOptionBWindow,
  isArtifactRingVacuum,
  normaliseArtifactPosSafe,
} from './option-b.ts';
import {
  ARTIFACT_AUTHOR_LOCAL,
  ARTIFACT_COOLDOWN_TICKS,
  ARTIFACT_MAX_OP_HISTORY,
  ARTIFACT_PROTECTED_RADIUS_M,
  ARTIFACT_SNAPSHOT_VERSION,
  ARTIFACT_WEATHERING_WINDOW_S,
  type ArtifactOp,
  type ArtifactRecord,
  type ArtifactRejectReason,
  type ArtifactSnapshot,
  type AudibleChime,
  BOTTLE_MIN_LAUNCH_DEPTH_M,
  BOTTLE_VISIBLE_RANGE_M,
  type BottleRecord,
  CHIME_AUDIBLE_RANGE_M,
  CHIME_MAX_WATER_DEPTH_M,
  CHIME_VISIBLE_RANGE_M,
  type ChimeMaterial,
  type ChimeRecord,
  type ChimeScale,
  isValidChimeMaterial,
  isValidChimeScale,
  MAX_ARTIFACT_PLACE_REACH_M,
  MAX_BOTTLES_PER_RING,
  MAX_CHIMES_PER_RING,
  type PlaceBottleRequest,
  type PlaceChimeRequest,
  type VisibleArtifact,
} from './types.ts';
import {
  type ArtifactSpatialBuffer,
  createArtifactSpatialBuffer,
  scanCachedAudibleChimes,
  scanCachedVisibleArtifacts,
} from './wasm/runtime.ts';

const MAX_SAFE_RING_COORD = 1e15;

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
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_SAFE_RING_COORD &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_SAFE_RING_COORD &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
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

function cloneBottle(rec: BottleRecord): BottleRecord {
  return {
    id: rec.id,
    kind: 'bottle',
    originPos: clonePos(rec.originPos),
    pos: clonePos(rec.pos),
    phrase: clonePhrase(rec.phrase),
    state: rec.state,
    traveledM: rec.traveledM,
    author: rec.author,
    createdSimS: rec.createdSimS,
    lastSimS: rec.lastSimS,
    seq: rec.seq,
  };
}

function cloneChime(rec: ChimeRecord): ChimeRecord {
  return {
    id: rec.id,
    kind: 'chime',
    pos: clonePos(rec.pos),
    scale: rec.scale,
    material: rec.material,
    author: rec.author,
    createdSimS: rec.createdSimS,
    seq: rec.seq,
  };
}

function cloneRecord(rec: ArtifactRecord): ArtifactRecord {
  return rec.kind === 'bottle' ? cloneBottle(rec) : cloneChime(rec);
}

function cloneOp(op: ArtifactOp): ArtifactOp {
  if (op.kind === 'place-bottle') {
    return {
      kind: 'place-bottle',
      seq: op.seq,
      author: op.author,
      simTimeS: op.simTimeS,
      id: op.id,
      pos: clonePos(op.pos),
      phrase: clonePhrase(op.phrase),
    };
  }
  if (op.kind === 'place-chime') {
    return {
      kind: 'place-chime',
      seq: op.seq,
      author: op.author,
      simTimeS: op.simTimeS,
      id: op.id,
      pos: clonePos(op.pos),
      scale: op.scale,
      material: op.material,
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

function sanitizeAuthor(author: unknown): string {
  if (typeof author !== 'string') return ARTIFACT_AUTHOR_LOCAL;
  const trimmed = author.trim();
  return trimmed.length > 0 && trimmed.length <= 64 ? trimmed : ARTIFACT_AUTHOR_LOCAL;
}

function normArtifactPos(pos: RingPos, circumferenceM: number): RingPos {
  if (Number.isFinite(circumferenceM) && circumferenceM > 0) {
    return normaliseArtifactPosSafe(pos, circumferenceM);
  }
  return clonePos(pos);
}

/** Deterministic non-zero uint32 chime tuning seed derived from record identity and placement. */
export function computeChimeSeed(rec: Pick<ChimeRecord, 'id' | 'seq' | 'pos'>): number {
  if (!rec || typeof rec.id !== 'string' || !rec.pos) return 1;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < rec.id.length; i++) {
    h ^= rec.id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= rec.seq >>> 0;
  h = Math.imul(h, 16777619);
  h ^= Math.round(rec.pos.ts0) >>> 0;
  h = Math.imul(h, 16777619);
  h ^= Math.round(rec.pos.u * 10) | 0;
  h = Math.imul(h, 16777619);
  const out = h >>> 0;
  return out === 0 ? 1 : out;
}

/** Deterministic weathering patina in `[0, 1]` computed strictly from `simTimeS - createdSimS`. */
export function computeArtifactPatina(
  artifact: Pick<ArtifactRecord, 'createdSimS'> | null | undefined,
  simTimeS: number,
  windowS = ARTIFACT_WEATHERING_WINDOW_S,
): number {
  if (
    !artifact ||
    !Number.isFinite(simTimeS) ||
    !Number.isFinite(artifact.createdSimS) ||
    !Number.isFinite(windowS) ||
    windowS <= 0
  ) {
    return 0;
  }
  const ageS = simTimeS - artifact.createdSimS;
  if (ageS <= 0) return 0;
  return Math.min(1, ageS / windowS);
}

export interface ArtifactValidationContext {
  readonly spec: RingSpec;
  readonly playerPos: RingPos;
  readonly tick: number;
  readonly lastPlaceTick: number;
  readonly water?: Water | null;
  readonly featureSource?: FeatureSource | null;
  readonly spawnAnchor?: RingPos | null;
}

function validateCommonPlacement(
  pos: RingPos,
  ignoreCooldown: boolean | undefined,
  ctx: ArtifactValidationContext,
): { readonly reason: ArtifactRejectReason | null; readonly normPos: RingPos | null } {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec) {
    return { reason: 'out-of-bounds', normPos: null };
  }
  if (!isFinitePos(pos) || !isFinitePos(ctx.playerPos)) {
    return { reason: 'invalid-pos', normPos: null };
  }
  const C = ctx.spec.circumferenceM;
  const W = ctx.spec.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) {
    return { reason: 'out-of-bounds', normPos: null };
  }
  if (Math.abs(pos.u) > W * 0.5) {
    return { reason: 'out-of-bounds', normPos: null };
  }

  const normPos = normArtifactPos(pos, C);
  if (!isFinitePos(normPos)) {
    return { reason: 'invalid-pos', normPos: null };
  }
  if (isArtifactPosOnOptionBWindow(ctx.spec, normPos)) {
    return { reason: 'out-of-bounds', normPos: null };
  }

  const normPlayer = normArtifactPos(ctx.playerPos, C);
  const ds = deltaPosS(normPlayer, normPos, C);
  const du = normPos.u - normPlayer.u;
  const dh = normPos.h - normPlayer.h;
  const distM = Math.hypot(ds, du, dh);
  if (!Number.isFinite(distM) || distM > MAX_ARTIFACT_PLACE_REACH_M + 1e-6) {
    return { reason: 'out-of-reach', normPos: null };
  }

  if (!ignoreCooldown) {
    const corruptLastTick =
      ctx.lastPlaceTick !== Number.NEGATIVE_INFINITY && !Number.isFinite(ctx.lastPlaceTick);
    if (
      !Number.isFinite(ctx.tick) ||
      corruptLastTick ||
      ctx.tick - ctx.lastPlaceTick < ARTIFACT_COOLDOWN_TICKS
    ) {
      return { reason: 'cooldown', normPos: null };
    }
  }

  const protectedSq = ARTIFACT_PROTECTED_RADIUS_M * ARTIFACT_PROTECTED_RADIUS_M;
  if (ctx.spawnAnchor && isFinitePos(ctx.spawnAnchor)) {
    const normAnchor = normArtifactPos(ctx.spawnAnchor, C);
    const sDs = deltaPosS(normAnchor, normPos, C);
    const sDu = normPos.u - normAnchor.u;
    if (Number.isFinite(sDs) && sDs * sDs + sDu * sDu < protectedSq) {
      return { reason: 'protected-zone', normPos: null };
    }
  }

  if (ctx.featureSource) {
    let nearby: ReturnType<FeatureSource['featuresNear']> | null = null;
    try {
      nearby = ctx.featureSource.featuresNear(ctx.spec, normPos, ARTIFACT_PROTECTED_RADIUS_M);
    } catch {
      nearby = null;
    }
    if (Array.isArray(nearby)) {
      for (let i = 0; i < nearby.length; i++) {
        const f = nearby[i];
        if (!f || !isFinitePos(f.pos)) continue;
        const normFeature = normArtifactPos(f.pos, C);
        const fDs = deltaPosS(normFeature, normPos, C);
        const fDu = normPos.u - normFeature.u;
        if (Number.isFinite(fDs) && fDs * fDs + fDu * fDu < protectedSq) {
          return { reason: 'protected-zone', normPos: null };
        }
      }
    }
  }

  return { reason: null, normPos };
}

/** Validates a river-bottle drop request against closed phrase, river/stream depth, bounds, reach, cooldown, zones, and capacity. */
export function validateBottlePlacement(
  log: RingArtifactLog,
  req: PlaceBottleRequest,
  ctx: ArtifactValidationContext,
): ArtifactRejectReason | null {
  if (!req || typeof req !== 'object' || !isValidCairnPhrase(req.phrase)) return 'invalid-phrase';
  const common = validateCommonPlacement(req.pos, req.ignoreCooldown, ctx);
  if (common.reason || !common.normPos) return common.reason ?? 'invalid-pos';
  if (log.bottleCount >= MAX_BOTTLES_PER_RING) return 'capacity';

  if (!ctx.water) return 'not-in-water';
  let sample: ReturnType<Water['waterAt']> | null = null;
  try {
    sample = ctx.water.waterAt(common.normPos.ts0, common.normPos.s, common.normPos.u);
  } catch {
    return 'not-in-water';
  }
  if (!sample || (sample.kind !== 'river' && sample.kind !== 'stream')) {
    return 'not-in-water';
  }
  if (!Number.isFinite(sample.depthM) || sample.depthM < BOTTLE_MIN_LAUNCH_DEPTH_M) {
    return 'shallow-water';
  }
  return null;
}

/** Validates a wind-chime hang request against closed enums, dry/shallow ground, bounds, reach, cooldown, zones, and capacity. */
export function validateChimePlacement(
  log: RingArtifactLog,
  req: PlaceChimeRequest,
  ctx: ArtifactValidationContext,
): ArtifactRejectReason | null {
  if (!req || typeof req !== 'object' || !isValidChimeScale(req.scale)) return 'invalid-scale';
  if (!isValidChimeMaterial(req.material)) return 'invalid-material';
  const common = validateCommonPlacement(req.pos, req.ignoreCooldown, ctx);
  if (common.reason || !common.normPos) return common.reason ?? 'invalid-pos';
  if (log.chimeCount >= MAX_CHIMES_PER_RING) return 'capacity';

  if (ctx.water) {
    let sample: ReturnType<Water['waterAt']> | null = null;
    try {
      sample = ctx.water.waterAt(common.normPos.ts0, common.normPos.s, common.normPos.u);
    } catch {
      return 'in-water';
    }
    if (
      sample &&
      isSurfaceWater(sample.kind) &&
      (!Number.isFinite(sample.depthM) || sample.depthM > CHIME_MAX_WATER_DEPTH_M)
    ) {
      return 'in-water';
    }
  }
  return null;
}

/** Per-ring deterministic artifact op-log, active spatial index, and drifting bottle registry. */
export class RingArtifactLog {
  readonly ringKey: RingKey;
  readonly #bottles = new Map<string, BottleRecord>();
  readonly #drifting = new Map<string, BottleRecord>();
  readonly #chimes = new Map<string, ChimeRecord>();
  readonly #ops: ArtifactOp[] = [];
  #nextSeq = 1;
  #dirty = false;
  #visBuf: ArtifactSpatialBuffer | null = null;
  readonly #visRecords: ArtifactRecord[] = [];
  #visDirty = true;
  #chimeBuf: ArtifactSpatialBuffer | null = null;
  readonly #chimeRecords: ChimeRecord[] = [];
  #chimeDirty = true;

  constructor(ringKey: RingKey) {
    this.ringKey = ringKey;
  }

  get bottleCount(): number {
    return this.#bottles.size;
  }

  get driftingCount(): number {
    return this.#drifting.size;
  }

  get chimeCount(): number {
    return this.#chimes.size;
  }

  get count(): number {
    return this.#bottles.size + this.#chimes.size;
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

  get(id: string): ArtifactRecord | null {
    const b = this.#bottles.get(id);
    if (b) return cloneBottle(b);
    const c = this.#chimes.get(id);
    return c ? cloneChime(c) : null;
  }

  list(): ArtifactRecord[] {
    const out: ArtifactRecord[] = [];
    for (const b of this.#bottles.values()) out.push(cloneBottle(b));
    for (const c of this.#chimes.values()) out.push(cloneChime(c));
    out.sort((a, b) => a.seq - b.seq);
    return out;
  }

  #allocSeq(explicitSeq?: number): number {
    if (this.#nextSeq >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError('artifact sequence space exhausted');
    }
    const seq =
      explicitSeq !== undefined && isValidSeq(explicitSeq) && explicitSeq >= this.#nextSeq
        ? explicitSeq
        : this.#nextSeq;
    this.#nextSeq = seq + 1;
    return seq;
  }

  #pushOp(op: ArtifactOp): void {
    this.#ops.push(op);
    while (this.#ops.length > ARTIFACT_MAX_OP_HISTORY) {
      this.#ops.shift();
    }
  }

  /** Appends a `place-bottle` op and registers the active drifting bottle. */
  applyPlaceBottle(
    pos: RingPos,
    phrase: Readonly<CairnPhrase>,
    simTimeS: number,
    circumferenceM: number,
    author = ARTIFACT_AUTHOR_LOCAL,
    explicitId?: string,
    explicitSeq?: number,
  ): { readonly bottle: BottleRecord; readonly op: ArtifactOp } {
    const seq = this.#allocSeq(explicitSeq);
    const id = isValidId(explicitId) ? explicitId : `b:${seq}`;
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const safeAuthor = sanitizeAuthor(author);
    const normPos = normArtifactPos(pos, circumferenceM);
    const safePhrase = clonePhrase(phrase);

    // Ensure unique id across both bottles and chimes if explicitId matched.
    this.#chimes.delete(id);
    const record: BottleRecord = {
      id,
      kind: 'bottle',
      originPos: clonePos(normPos),
      pos: normPos,
      phrase: safePhrase,
      state: 'drifting',
      traveledM: 0,
      author: safeAuthor,
      createdSimS: safeSimS,
      lastSimS: safeSimS,
      seq,
    };
    this.#bottles.set(id, record);
    this.#drifting.set(id, record);

    const op: ArtifactOp = {
      kind: 'place-bottle',
      seq,
      author: safeAuthor,
      simTimeS: safeSimS,
      id,
      pos: clonePos(normPos),
      phrase: clonePhrase(safePhrase),
    };
    this.#pushOp(op);
    this.#dirty = true;
    this.#visDirty = true;
    this.#chimeDirty = true;
    obs.count('artifacts.place', 1);
    obs.event('artifacts.place', { id, kind: 'bottle', seq });
    return { bottle: cloneBottle(record), op: cloneOp(op) };
  }

  /** Appends a `place-chime` op and registers the wind chime. */
  applyPlaceChime(
    pos: RingPos,
    scale: ChimeScale,
    material: ChimeMaterial,
    simTimeS: number,
    circumferenceM: number,
    author = ARTIFACT_AUTHOR_LOCAL,
    explicitId?: string,
    explicitSeq?: number,
  ): { readonly chime: ChimeRecord; readonly op: ArtifactOp } {
    const seq = this.#allocSeq(explicitSeq);
    const id = isValidId(explicitId) ? explicitId : `ch:${seq}`;
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const safeAuthor = sanitizeAuthor(author);
    const normPos = normArtifactPos(pos, circumferenceM);

    this.#bottles.delete(id);
    this.#drifting.delete(id);
    const record: ChimeRecord = {
      id,
      kind: 'chime',
      pos: normPos,
      scale,
      material,
      author: safeAuthor,
      createdSimS: safeSimS,
      seq,
    };
    this.#chimes.set(id, record);

    const op: ArtifactOp = {
      kind: 'place-chime',
      seq,
      author: safeAuthor,
      simTimeS: safeSimS,
      id,
      pos: clonePos(normPos),
      scale,
      material,
    };
    this.#pushOp(op);
    this.#dirty = true;
    this.#visDirty = true;
    this.#chimeDirty = true;
    obs.count('artifacts.place', 1);
    obs.event('artifacts.place', { id, kind: 'chime', seq, scale, material });
    return { chime: cloneChime(record), op: cloneOp(op) };
  }

  /** Removes a bottle or chime by `id`, recording a deterministic `remove` op. */
  applyRemove(
    id: string,
    simTimeS: number,
    author = ARTIFACT_AUTHOR_LOCAL,
    explicitSeq?: number,
  ): ArtifactOp | null {
    const bottle = this.#bottles.get(id);
    const chime = this.#chimes.get(id);
    if (!bottle && !chime) return null;
    const kind = bottle ? 'bottle' : 'chime';
    if (bottle) {
      this.#bottles.delete(id);
      this.#drifting.delete(id);
    } else {
      this.#chimes.delete(id);
    }

    const seq = this.#allocSeq(explicitSeq);
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const op: ArtifactOp = {
      kind: 'remove',
      seq,
      author: sanitizeAuthor(author),
      simTimeS: safeSimS,
      id,
    };
    this.#pushOp(op);
    this.#dirty = true;
    this.#visDirty = true;
    this.#chimeDirty = true;
    obs.count('artifacts.remove', 1);
    obs.event('artifacts.remove', { id, kind, seq });
    return cloneOp(op);
  }

  /**
   * Advances all `'drifting'` bottles by `dtS`. Strictly O(1) zero-allocation when `#drifting.size === 0`.
   * @returns number of bottles that transitioned to `'beached'` during this step.
   */
  stepDrifting(
    spec: Pick<RingSpec, 'circumferenceM' | 'widthM'> &
      Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
    water: Water,
    dtS: number,
  ): number {
    if (this.#drifting.size === 0) return 0;
    let settled = 0;
    let changed = false;
    for (const bottle of this.#drifting.values()) {
      const stepped = stepRiverBottle(bottle, spec, water, dtS);
      if (stepped) changed = true;
      if (bottle.state !== 'drifting') {
        this.#drifting.delete(bottle.id);
        settled++;
        obs.count('artifacts.bottle.settle', 1);
        obs.event('artifacts.bottle.settle', {
          id: bottle.id,
          traveledM: Math.round(bottle.traveledM * 100) / 100,
          seq: bottle.seq,
        });
      }
    }
    if (changed) {
      this.#dirty = true;
      this.#visDirty = true;
    }
    return settled;
  }

  #syncVisible(): ArtifactSpatialBuffer {
    const needed = Math.max(
      this.#bottles.size + this.#chimes.size,
      MAX_BOTTLES_PER_RING + MAX_CHIMES_PER_RING,
    );
    let buf = this.#visBuf;
    if (!buf || buf.ts0.length < needed) {
      buf = createArtifactSpatialBuffer(needed);
      this.#visBuf = buf;
      this.#visDirty = true;
    }
    if (this.#visDirty) {
      let i = 0;
      for (const b of this.#bottles.values()) {
        if (i >= buf.ts0.length) break;
        this.#visRecords[i] = b;
        buf.ts0[i] = b.pos.ts0;
        buf.s[i] = b.pos.s;
        buf.u[i] = b.pos.u;
        buf.h[i] = b.pos.h;
        buf.createdSimS[i] = b.createdSimS;
        buf.kind[i] = 0;
        i++;
      }
      for (const c of this.#chimes.values()) {
        if (i >= buf.ts0.length) break;
        this.#visRecords[i] = c;
        buf.ts0[i] = c.pos.ts0;
        buf.s[i] = c.pos.s;
        buf.u[i] = c.pos.u;
        buf.h[i] = c.pos.h;
        buf.createdSimS[i] = c.createdSimS;
        buf.kind[i] = 1;
        i++;
      }
      this.#visRecords.length = i;
      buf.count = i;
      buf.version++;
      this.#visDirty = false;
    }
    return buf;
  }

  #syncChimes(): ArtifactSpatialBuffer {
    const needed = Math.max(this.#chimes.size, MAX_CHIMES_PER_RING);
    let buf = this.#chimeBuf;
    if (!buf || buf.ts0.length < needed) {
      buf = createArtifactSpatialBuffer(needed);
      this.#chimeBuf = buf;
      this.#chimeDirty = true;
    }
    if (this.#chimeDirty) {
      let i = 0;
      for (const c of this.#chimes.values()) {
        if (i >= buf.ts0.length) break;
        this.#chimeRecords[i] = c;
        buf.ts0[i] = c.pos.ts0;
        buf.s[i] = c.pos.s;
        buf.u[i] = c.pos.u;
        buf.h[i] = c.pos.h;
        buf.createdSimS[i] = c.createdSimS;
        buf.kind[i] = 1;
        i++;
      }
      this.#chimeRecords.length = i;
      buf.count = i;
      buf.version++;
      this.#chimeDirty = false;
    }
    return buf;
  }

  /**
   * Queries visible bottles (`<= 4 km`) and wind chimes (`<= 6 km`) across the `s = 0` seam,
   * ordered by nearest distance then `id`.
   */
  queryVisible(
    spec: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
    origin: RingPos,
    simTimeS: number,
    maxCount = 12,
  ): VisibleArtifact[] {
    if (!spec) return [];
    const C = spec.circumferenceM;
    if (
      this.count === 0 ||
      !Number.isFinite(C) ||
      C <= 0 ||
      !isFinitePos(origin) ||
      !Number.isFinite(maxCount) ||
      maxCount <= 0
    ) {
      return [];
    }
    const normOrigin = normArtifactPos(origin, C);
    const limit = Math.floor(maxCount);
    const buf = this.#syncVisible();
    const scan = scanCachedVisibleArtifacts(
      buf,
      normOrigin.ts0,
      normOrigin.s,
      normOrigin.u,
      normOrigin.h,
      C,
      simTimeS,
      BOTTLE_VISIBLE_RANGE_M,
      CHIME_VISIBLE_RANGE_M,
      ARTIFACT_WEATHERING_WINDOW_S,
    );
    const out: VisibleArtifact[] = [];
    for (let k = 0; k < scan.count; k++) {
      const rec = this.#visRecords[scan.indices[k] as number];
      if (!rec) continue;
      if (isArtifactPosOnOptionBWindow(spec, rec.pos)) continue;
      out.push({
        artifact: cloneRecord(rec),
        distanceM: scan.distancesM[k] as number,
        patina: scan.patinas[k] as number,
      });
    }

    out.sort((a, b) => {
      if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
      return a.artifact.id < b.artifact.id ? -1 : a.artifact.id > b.artifact.id ? 1 : 0;
    });
    if (out.length > limit) out.length = limit;
    return out;
  }

  /**
   * Queries audible wind chimes inside `CHIME_AUDIBLE_RANGE_M` (`180 m`) with smooth distance
   * attenuation and camera-frame stereo panning (`right = (-sin(yaw), cos(yaw))`), nearest first.
   * Honestly silent (`[]`) on airless vacuum rings and excludes Option B glass-bay chimes.
   */
  queryAudibleChimes(
    spec: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'atmosphere' | 'ends' | 'bands' | 'generator'>>,
    listenerPos: RingPos,
    listenerYaw: number,
  ): AudibleChime[] {
    if (!spec || this.#chimes.size === 0) return [];
    if (isArtifactRingVacuum(spec)) return [];
    const C = spec.circumferenceM;
    if (!Number.isFinite(C) || C <= 0 || !isFinitePos(listenerPos)) return [];

    const normListener = normArtifactPos(listenerPos, C);
    const safeYaw = Number.isFinite(listenerYaw) ? listenerYaw : 0;
    const rx = -Math.sin(safeYaw);
    const ry = Math.cos(safeYaw);
    const buf = this.#syncChimes();
    const scan = scanCachedAudibleChimes(
      buf,
      normListener.ts0,
      normListener.s,
      normListener.u,
      normListener.h,
      C,
      rx,
      ry,
      CHIME_AUDIBLE_RANGE_M,
    );
    const out: AudibleChime[] = [];
    for (let k = 0; k < scan.count; k++) {
      const c = this.#chimeRecords[scan.indices[k] as number];
      if (!c) continue;
      if (isArtifactPosOnOptionBWindow(spec, c.pos)) continue;
      out.push({
        chime: cloneChime(c),
        distanceM: scan.distancesM[k] as number,
        gain: scan.gains[k] as number,
        pan: scan.pans[k] as number,
        seed: computeChimeSeed(c),
      });
    }

    out.sort((a, b) => {
      if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
      return a.chime.id < b.chime.id ? -1 : a.chime.id > b.chime.id ? 1 : 0;
    });
    return out;
  }

  /** Deep-cloned plain-object snapshot safe for `structuredClone` and OPFS JSON storage. */
  exportSnapshot(): ArtifactSnapshot {
    const bottles: BottleRecord[] = [];
    for (const b of this.#bottles.values()) bottles.push(cloneBottle(b));
    bottles.sort((a, b) => a.seq - b.seq);

    const chimes: ChimeRecord[] = [];
    for (const c of this.#chimes.values()) chimes.push(cloneChime(c));
    chimes.sort((a, b) => a.seq - b.seq);

    const ops: ArtifactOp[] = new Array(this.#ops.length);
    for (let i = 0; i < this.#ops.length; i++) {
      ops[i] = cloneOp(this.#ops[i] as ArtifactOp);
    }

    return {
      version: ARTIFACT_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      nextSeq: this.#nextSeq,
      bottles,
      chimes,
      ops,
    };
  }

  /**
   * Atomically validates and replaces state from `raw`. Invalid snapshots return `false` and emit
   * `obs.event('artifacts.store.rejected', ...)` without mutating live state.
   */
  importSnapshot(
    raw: unknown,
    circumferenceM: number,
    spec?: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'widthM' | 'ends' | 'bands' | 'generator'>>,
  ): boolean {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      obs.event('artifacts.store.rejected', { reason: 'not-object' });
      return false;
    }
    if (circumferenceM !== 0 && (!Number.isFinite(circumferenceM) || circumferenceM < 0)) {
      obs.event('artifacts.store.rejected', { reason: 'invalid-circumference' });
      return false;
    }
    const snap = raw as Partial<ArtifactSnapshot>;
    if (snap.version !== ARTIFACT_SNAPSHOT_VERSION) {
      obs.event('artifacts.store.rejected', { reason: 'version', version: snap.version });
      return false;
    }
    if (snap.ringKey !== this.ringKey) {
      obs.event('artifacts.store.rejected', {
        reason: 'ringKeyMismatch',
        expected: this.ringKey,
        got: snap.ringKey,
      });
      return false;
    }
    if (!Array.isArray(snap.bottles) || !Array.isArray(snap.chimes) || !Array.isArray(snap.ops)) {
      obs.event('artifacts.store.rejected', { reason: 'invalid-arrays' });
      return false;
    }
    if (
      !Number.isSafeInteger(snap.nextSeq) ||
      (snap.nextSeq as number) < 1 ||
      (snap.nextSeq as number) >= Number.MAX_SAFE_INTEGER
    ) {
      obs.event('artifacts.store.rejected', { reason: 'invalid-seq' });
      return false;
    }
    if (snap.bottles.length > MAX_BOTTLES_PER_RING || snap.chimes.length > MAX_CHIMES_PER_RING) {
      obs.event('artifacts.store.rejected', { reason: 'capacity-exceeded' });
      return false;
    }
    if (snap.ops.length > ARTIFACT_MAX_OP_HISTORY * 8) {
      obs.event('artifacts.store.rejected', { reason: 'ops-history-exceeded' });
      return false;
    }

    const seenIds = new Set<string>();
    const nextBottles = new Map<string, BottleRecord>();
    const nextDrifting = new Map<string, BottleRecord>();
    const nextChimes = new Map<string, ChimeRecord>();
    let maxSeq = (snap.nextSeq as number) - 1;

    for (let i = 0; i < snap.bottles.length; i++) {
      const b = snap.bottles[i] as Partial<BottleRecord> | undefined;
      if (
        !b ||
        Array.isArray(b) ||
        b.kind !== 'bottle' ||
        !isValidId(b.id) ||
        seenIds.has(b.id) ||
        !isFinitePos(b.originPos) ||
        !isFinitePos(b.pos) ||
        !isValidCairnPhrase(b.phrase) ||
        (b.state !== 'drifting' && b.state !== 'beached') ||
        !Number.isFinite(b.traveledM) ||
        (b.traveledM as number) < 0 ||
        !Number.isFinite(b.createdSimS) ||
        !Number.isFinite(b.lastSimS) ||
        !isValidSeq(b.seq)
      ) {
        obs.event('artifacts.store.rejected', { reason: 'invalid-bottle', index: i });
        return false;
      }
      const normOrigin = normArtifactPos(b.originPos, circumferenceM);
      const normPos = normArtifactPos(b.pos, circumferenceM);
      if (!isFinitePos(normOrigin) || !isFinitePos(normPos)) {
        obs.event('artifacts.store.rejected', { reason: 'invalid-bottle', index: i });
        return false;
      }
      if (spec) {
        if (
          typeof spec.widthM === 'number' &&
          Number.isFinite(spec.widthM) &&
          spec.widthM > 0 &&
          Math.abs(normPos.u) > spec.widthM * 0.5
        ) {
          obs.event('artifacts.store.rejected', { reason: 'out-of-bounds', index: i });
          return false;
        }
        if (isArtifactPosOnOptionBWindow(spec, normPos)) {
          obs.event('artifacts.store.rejected', { reason: 'option-b-window', index: i });
          return false;
        }
      }
      seenIds.add(b.id);
      if ((b.seq as number) > maxSeq) maxSeq = b.seq as number;
      const rec: BottleRecord = {
        id: b.id,
        kind: 'bottle',
        originPos: normOrigin,
        pos: normPos,
        phrase: clonePhrase(b.phrase),
        state: b.state,
        traveledM: b.traveledM as number,
        author: sanitizeAuthor(b.author),
        createdSimS: b.createdSimS as number,
        lastSimS: Math.max(b.createdSimS as number, b.lastSimS as number),
        seq: b.seq as number,
      };
      nextBottles.set(b.id, rec);
      if (rec.state === 'drifting') nextDrifting.set(b.id, rec);
    }

    for (let i = 0; i < snap.chimes.length; i++) {
      const c = snap.chimes[i] as Partial<ChimeRecord> | undefined;
      if (
        !c ||
        Array.isArray(c) ||
        c.kind !== 'chime' ||
        !isValidId(c.id) ||
        seenIds.has(c.id) ||
        !isFinitePos(c.pos) ||
        !isValidChimeScale(c.scale) ||
        !isValidChimeMaterial(c.material) ||
        !Number.isFinite(c.createdSimS) ||
        !isValidSeq(c.seq)
      ) {
        obs.event('artifacts.store.rejected', { reason: 'invalid-chime', index: i });
        return false;
      }
      const normPos = normArtifactPos(c.pos, circumferenceM);
      if (!isFinitePos(normPos)) {
        obs.event('artifacts.store.rejected', { reason: 'invalid-chime', index: i });
        return false;
      }
      if (spec) {
        if (
          typeof spec.widthM === 'number' &&
          Number.isFinite(spec.widthM) &&
          spec.widthM > 0 &&
          Math.abs(normPos.u) > spec.widthM * 0.5
        ) {
          obs.event('artifacts.store.rejected', { reason: 'out-of-bounds', index: i });
          return false;
        }
        if (isArtifactPosOnOptionBWindow(spec, normPos)) {
          obs.event('artifacts.store.rejected', { reason: 'option-b-window', index: i });
          return false;
        }
      }
      seenIds.add(c.id);
      if ((c.seq as number) > maxSeq) maxSeq = c.seq as number;
      nextChimes.set(c.id, {
        id: c.id,
        kind: 'chime',
        pos: normPos,
        scale: c.scale,
        material: c.material,
        author: sanitizeAuthor(c.author),
        createdSimS: c.createdSimS as number,
        seq: c.seq as number,
      });
    }

    const nextOps: ArtifactOp[] = [];
    const opStart = Math.max(0, snap.ops.length - ARTIFACT_MAX_OP_HISTORY);
    for (let i = 0; i < snap.ops.length; i++) {
      const op = snap.ops[i] as Partial<ArtifactOp> | undefined;
      if (
        !op ||
        typeof op !== 'object' ||
        Array.isArray(op) ||
        !isValidId(op.id) ||
        !isValidSeq(op.seq) ||
        !Number.isFinite(op.simTimeS)
      ) {
        obs.event('artifacts.store.rejected', { reason: 'invalid-op', index: i });
        return false;
      }
      if ((op.seq as number) > maxSeq) maxSeq = op.seq as number;
      if (op.kind === 'place-bottle') {
        if (!isFinitePos(op.pos) || !isValidCairnPhrase(op.phrase)) {
          obs.event('artifacts.store.rejected', { reason: 'invalid-bottle-op', index: i });
          return false;
        }
        const normPos = normArtifactPos(op.pos, circumferenceM);
        if (!isFinitePos(normPos)) {
          obs.event('artifacts.store.rejected', { reason: 'invalid-bottle-op', index: i });
          return false;
        }
        if (i >= opStart) {
          nextOps.push({
            kind: 'place-bottle',
            seq: op.seq as number,
            author: sanitizeAuthor(op.author),
            simTimeS: op.simTimeS as number,
            id: op.id,
            pos: normPos,
            phrase: clonePhrase(op.phrase),
          });
        }
      } else if (op.kind === 'place-chime') {
        if (
          !isFinitePos(op.pos) ||
          !isValidChimeScale(op.scale) ||
          !isValidChimeMaterial(op.material)
        ) {
          obs.event('artifacts.store.rejected', { reason: 'invalid-chime-op', index: i });
          return false;
        }
        const normPos = normArtifactPos(op.pos, circumferenceM);
        if (!isFinitePos(normPos)) {
          obs.event('artifacts.store.rejected', { reason: 'invalid-chime-op', index: i });
          return false;
        }
        if (i >= opStart) {
          nextOps.push({
            kind: 'place-chime',
            seq: op.seq as number,
            author: sanitizeAuthor(op.author),
            simTimeS: op.simTimeS as number,
            id: op.id,
            pos: normPos,
            scale: op.scale,
            material: op.material,
          });
        }
      } else if (op.kind === 'remove') {
        if (i >= opStart) {
          nextOps.push({
            kind: 'remove',
            seq: op.seq as number,
            author: sanitizeAuthor(op.author),
            simTimeS: op.simTimeS as number,
            id: op.id,
          });
        }
      } else {
        obs.event('artifacts.store.rejected', { reason: 'unknown-op-kind', index: i });
        return false;
      }
    }

    this.#bottles.clear();
    this.#drifting.clear();
    this.#chimes.clear();
    for (const [id, rec] of nextBottles) this.#bottles.set(id, rec);
    for (const [id, rec] of nextDrifting) this.#drifting.set(id, rec);
    for (const [id, rec] of nextChimes) this.#chimes.set(id, rec);
    this.#ops.length = 0;
    for (let i = 0; i < nextOps.length; i++) this.#ops.push(nextOps[i] as ArtifactOp);
    this.#nextSeq = maxSeq + 1;
    this.#dirty = false;
    this.#visDirty = true;
    this.#chimeDirty = true;
    return true;
  }

  /** Re-anchors saved timestamps on cross-epoch (`free` <-> `real`) load; no-op within same epoch. */
  reanchorTimestamps(clock: Clock): number {
    if (this.#bottles.size === 0 && this.#chimes.size === 0 && this.#ops.length === 0) return 0;
    const stamps: number[] = [];
    for (const b of this.#bottles.values()) stamps.push(b.createdSimS, b.lastSimS);
    for (const c of this.#chimes.values()) stamps.push(c.createdSimS);
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i];
      if (op) stamps.push(op.simTimeS);
    }
    const shiftS = computeSimTimestampShiftS(stamps, clock);
    if (shiftS === 0) return 0;
    for (const [id, b] of this.#bottles) {
      const nextCreated = shiftSimTimestamp(b.createdSimS, shiftS);
      const nextLast = Math.max(nextCreated, shiftSimTimestamp(b.lastSimS, shiftS));
      const next: BottleRecord = {
        ...b,
        createdSimS: nextCreated,
        lastSimS: nextLast,
      };
      this.#bottles.set(id, next);
      if (this.#drifting.has(id)) {
        this.#drifting.set(id, next);
      }
    }
    for (const [id, c] of this.#chimes) {
      this.#chimes.set(id, {
        ...c,
        createdSimS: shiftSimTimestamp(c.createdSimS, shiftS),
      });
    }
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i] as ArtifactOp;
      this.#ops[i] = {
        ...op,
        simTimeS: shiftSimTimestamp(op.simTimeS, shiftS),
      };
    }
    this.#dirty = true;
    this.#visDirty = true;
    this.#chimeDirty = true;
    return shiftS;
  }

  /** Deterministically replays validated `ArtifactOp`s into a fresh log without live obs pollution. */
  static replay(
    ringKey: RingKey,
    ops: readonly ArtifactOp[],
    circumferenceM: number,
  ): RingArtifactLog {
    const log = new RingArtifactLog(ringKey);
    if (!Array.isArray(ops)) return log;
    const ordered: ArtifactOp[] = [];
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
      ordered.push(op);
    }
    ordered.sort((a, b) => {
      if (a.seq !== b.seq) return a.seq < b.seq ? -1 : 1;
      if (a.id !== b.id) return a.id < b.id ? -1 : 1;
      return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
    });

    for (let i = 0; i < ordered.length; i++) {
      const op = ordered[i] as ArtifactOp;
      if (op.seq >= log.#nextSeq) {
        log.#nextSeq = op.seq + 1;
      }
      const safeAuthor = sanitizeAuthor(op.author);

      if (op.kind === 'place-bottle') {
        if (!isFinitePos(op.pos) || !isValidCairnPhrase(op.phrase)) continue;
        const normPos = normArtifactPos(op.pos, circumferenceM);
        if (!isFinitePos(normPos)) continue;
        if (!log.#bottles.has(op.id) && log.#bottles.size >= MAX_BOTTLES_PER_RING) continue;
        log.#chimes.delete(op.id);
        const rec: BottleRecord = {
          id: op.id,
          kind: 'bottle',
          originPos: clonePos(normPos),
          pos: normPos,
          phrase: clonePhrase(op.phrase),
          state: 'drifting',
          traveledM: 0,
          author: safeAuthor,
          createdSimS: op.simTimeS,
          lastSimS: op.simTimeS,
          seq: op.seq,
        };
        log.#bottles.set(op.id, rec);
        log.#drifting.set(op.id, rec);
        log.#pushOp({
          kind: 'place-bottle',
          seq: op.seq,
          author: safeAuthor,
          simTimeS: op.simTimeS,
          id: op.id,
          pos: clonePos(normPos),
          phrase: clonePhrase(op.phrase),
        });
      } else if (op.kind === 'place-chime') {
        if (
          !isFinitePos(op.pos) ||
          !isValidChimeScale(op.scale) ||
          !isValidChimeMaterial(op.material)
        ) {
          continue;
        }
        const normPos = normArtifactPos(op.pos, circumferenceM);
        if (!isFinitePos(normPos)) continue;
        if (!log.#chimes.has(op.id) && log.#chimes.size >= MAX_CHIMES_PER_RING) continue;
        log.#bottles.delete(op.id);
        log.#drifting.delete(op.id);
        log.#chimes.set(op.id, {
          id: op.id,
          kind: 'chime',
          pos: normPos,
          scale: op.scale,
          material: op.material,
          author: safeAuthor,
          createdSimS: op.simTimeS,
          seq: op.seq,
        });
        log.#pushOp({
          kind: 'place-chime',
          seq: op.seq,
          author: safeAuthor,
          simTimeS: op.simTimeS,
          id: op.id,
          pos: clonePos(normPos),
          scale: op.scale,
          material: op.material,
        });
      } else if (op.kind === 'remove') {
        const existed = log.#bottles.delete(op.id) || log.#chimes.delete(op.id);
        log.#drifting.delete(op.id);
        if (existed) {
          log.#pushOp({
            kind: 'remove',
            seq: op.seq,
            author: safeAuthor,
            simTimeS: op.simTimeS,
            id: op.id,
          });
        }
      }
    }
    return log;
  }
}

/** Replays a sequence of `ArtifactOp`s deterministically into a fresh `RingArtifactLog`. */
export function replayArtifactOps(
  ringKey: RingKey,
  ops: readonly ArtifactOp[],
  circumferenceM: number,
): RingArtifactLog {
  return RingArtifactLog.replay(ringKey, ops, circumferenceM);
}
