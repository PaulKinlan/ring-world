// Snap-grid modular building validation, structural log, enclosed-shelter detection,
// and zero-allocation SoA sync (`packages/sim/src/building/log.ts`, #1370).
import {
  absS,
  deltaPosS,
  floorMod,
  fromAbsS,
  type Ground,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { RIM_MARGIN_M } from '../craft/tuning.ts';
import { getBuildingPartSpec, isValidBuildingPartKind } from './catalog.ts';
import { isBuildingSiteOnOptionBWindow, normaliseBuildingPosSafe } from './option-b.ts';
import {
  BUILDING_AUTHOR_LOCAL,
  BUILDING_DEFAULT_MAX_OPS,
  BUILDING_GRID_M,
  BUILDING_MAX_AUTHOR_LEN,
  BUILDING_MAX_PARTS,
  BUILDING_MAX_SLOPE_RAD,
  BUILDING_SHELTER_RADIUS_M,
  BUILDING_SNAPSHOT_VERSION,
  BUILDING_STEP_H_M,
  type BuildingAuthorKind,
  type BuildingOp,
  type BuildingPartInstanceBuffer,
  type BuildingPartRecord,
  type BuildingPlaceOutcome,
  type BuildingPlaceRequest,
  type BuildingRemoveOptions,
  type BuildingRollbackResult,
  type BuildingSerializedPart,
  type BuildingShelterEvaluation,
  type BuildingSnapshot,
  MAX_BUILDING_PLACE_REACH_M,
  type ReplayBuildingOpsOptions,
} from './types.ts';
import { evaluateEnclosedShelterWasm } from './wasm/index.ts';

function wrapRad(rad: number): number {
  const twoPi = Math.PI * 2;
  const w = floorMod(rad + Math.PI, twoPi) - Math.PI;
  return w === -Math.PI ? Math.PI : w;
}

const MAX_SAFE_RING_COORD = 1e15;
const MAX_IMPORT_PART_SCAN = 2048;
const MAX_IMPORT_OP_SCAN = 4096;
const FORBIDDEN_AUTHORS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeAuthorString(author: unknown): string | null {
  if (typeof author !== 'string') return null;
  let cleaned = '';
  for (let i = 0; i < author.length; i++) {
    const code = author.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += author[i];
  }
  const trimmed = cleaned.trim().slice(0, BUILDING_MAX_AUTHOR_LEN);
  if (trimmed.length === 0 || FORBIDDEN_AUTHORS.has(trimmed)) return null;
  return trimmed;
}

export function sanitizeBuildingAuthor(author: unknown): string {
  return normalizeAuthorString(author) ?? BUILDING_AUTHOR_LOCAL;
}

export function sanitizeBuildingAuthorKind(kind: unknown): BuildingAuthorKind {
  return kind === 'agent' ? 'agent' : 'human';
}

function clonePartRecord(p: BuildingPartRecord): BuildingPartRecord {
  return {
    id: p.id,
    kind: p.kind,
    kindId: p.kindId,
    pos: { ts0: p.pos.ts0, s: p.pos.s, u: p.pos.u, h: p.pos.h },
    yawRad: p.yawRad,
    scaleX: p.scaleX,
    scaleY: p.scaleY,
    scaleZ: p.scaleZ,
    enclosed: p.enclosed,
    patina: p.patina,
    seed: p.seed,
    createdTick: p.createdTick,
    ...(p.author !== undefined ? { author: p.author } : {}),
    ...(p.authorKind !== undefined ? { authorKind: p.authorKind } : {}),
    ...(p.seq !== undefined ? { seq: p.seq } : {}),
  };
}

function serializePartRecord(p: BuildingPartRecord): BuildingSerializedPart {
  return {
    id: p.id,
    kind: p.kind,
    pos: { ts0: p.pos.ts0, s: p.pos.s, u: p.pos.u, h: p.pos.h },
    yawRad: p.yawRad,
    scaleX: p.scaleX,
    scaleY: p.scaleY,
    scaleZ: p.scaleZ,
    patina: p.patina,
    seed: p.seed,
    createdTick: p.createdTick,
    ...(p.author !== undefined ? { author: p.author } : {}),
    ...(p.authorKind !== undefined ? { authorKind: p.authorKind } : {}),
    ...(p.seq !== undefined ? { seq: p.seq } : {}),
  };
}

function cloneBuildingOp(op: BuildingOp): BuildingOp {
  if (op.kind === 'place') {
    const p = op.part;
    return {
      kind: 'place',
      seq: op.seq,
      tick: op.tick,
      author: op.author,
      authorKind: op.authorKind,
      part: {
        id: p.id,
        kind: p.kind,
        pos: { ts0: p.pos.ts0, s: p.pos.s, u: p.pos.u, h: p.pos.h },
        yawRad: p.yawRad,
        scaleX: p.scaleX,
        scaleY: p.scaleY,
        scaleZ: p.scaleZ,
        patina: p.patina,
        seed: p.seed,
        createdTick: p.createdTick,
        ...(p.author !== undefined ? { author: p.author } : {}),
        ...(p.authorKind !== undefined ? { authorKind: p.authorKind } : {}),
        ...(p.seq !== undefined ? { seq: p.seq } : {}),
      },
    };
  }
  return {
    kind: 'remove',
    seq: op.seq,
    tick: op.tick,
    author: op.author,
    authorKind: op.authorKind,
    partId: op.partId,
  };
}

function recordFromSerialized(part: BuildingSerializedPart): BuildingPartRecord {
  const spec = getBuildingPartSpec(part.kind);
  return {
    id: part.id,
    kind: part.kind,
    kindId: spec.kindId,
    pos: { ts0: part.pos.ts0, s: part.pos.s, u: part.pos.u, h: part.pos.h },
    yawRad: part.yawRad,
    scaleX: part.scaleX,
    scaleY: part.scaleY,
    scaleZ: part.scaleZ,
    enclosed: false,
    patina: part.patina,
    seed: part.seed,
    createdTick: part.createdTick,
    ...(part.author !== undefined ? { author: part.author } : {}),
    ...(part.authorKind !== undefined ? { authorKind: part.authorKind } : {}),
    ...(part.seq !== undefined ? { seq: part.seq } : {}),
  };
}

function applyOpToParts(target: BuildingPartRecord[], op: BuildingOp, maxParts: number): void {
  if (op.kind === 'place') {
    for (let i = 0; i < target.length; i++) {
      if (target[i]?.id === op.part.id) {
        target[i] = recordFromSerialized(op.part);
        return;
      }
    }
    if (target.length < maxParts) {
      target.push(recordFromSerialized(op.part));
    }
    return;
  }
  for (let i = 0; i < target.length; i++) {
    if (target[i]?.id === op.partId) {
      target.splice(i, 1);
      return;
    }
  }
}

/** Snaps `pos` onto `BUILDING_GRID_M × BUILDING_STEP_H_M` cleanly across the `ts0 = 0` seam. */
export function snapBuildingGridPos(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  out?: RingPos,
): RingPos {
  if (!isPosFinite(pos)) {
    if (out) {
      out.ts0 = 0;
      out.s = 0;
      out.u = 0;
      out.h = 0;
      return out;
    }
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const safeC = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 64;
  const norm = normaliseBuildingPosSafe({ ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h }, safeC);
  if (!isPosFinite(norm)) {
    if (out) {
      out.ts0 = 0;
      out.s = 0;
      out.u = 0;
      out.h = 0;
      return out;
    }
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  let res: RingPos;
  if (safeC >= TILE_BASE_M && TILE_BASE_M % BUILDING_GRID_M === 0 && safeC % TILE_BASE_M === 0) {
    // Tile-local snap preserves exact Float64 ts0 across arbitrary Great Ring circumferences (#1522).
    const snappedTileS = Math.round(norm.s / BUILDING_GRID_M) * BUILDING_GRID_M;
    res = normaliseBuildingPosSafe({ ts0: norm.ts0, s: snappedTileS, u: norm.u, h: norm.h }, safeC);
  } else {
    const totalS = absS(norm);
    const snappedAbsS = floorMod(Math.round(totalS / BUILDING_GRID_M) * BUILDING_GRID_M, safeC);
    res = fromAbsS(snappedAbsS, safeC);
  }
  if (!isPosFinite(res)) {
    if (out) {
      out.ts0 = 0;
      out.s = 0;
      out.u = 0;
      out.h = 0;
      return out;
    }
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const snappedU = Math.round(norm.u / BUILDING_GRID_M) * BUILDING_GRID_M;
  const snappedH = Math.round(norm.h / BUILDING_STEP_H_M) * BUILDING_STEP_H_M;
  if (out) {
    out.ts0 = res.ts0;
    out.s = res.s === 0 ? 0 : res.s;
    out.u = snappedU === 0 ? 0 : snappedU;
    out.h = snappedH === 0 ? 0 : snappedH;
    return out;
  }
  return {
    ts0: res.ts0,
    s: res.s === 0 ? 0 : res.s,
    u: snappedU === 0 ? 0 : snappedU,
    h: snappedH === 0 ? 0 : snappedH,
  };
}

/** Preallocates a fixed-capacity zero-copy SoA instance buffer for `render-building`. */
export function createBuildingInstanceBuffer(
  capacity = BUILDING_MAX_PARTS,
): BuildingPartInstanceBuffer {
  const cap = Number.isFinite(capacity) && capacity > 0 ? Math.trunc(capacity) : BUILDING_MAX_PARTS;
  return {
    capacity: cap,
    count: 0,
    ts0: new Float64Array(cap),
    s: new Float32Array(cap),
    u: new Float64Array(cap),
    h: new Float32Array(cap),
    yawRad: new Float32Array(cap),
    partKindId: new Uint8Array(cap),
    scaleX: new Float32Array(cap),
    scaleY: new Float32Array(cap),
    scaleZ: new Float32Array(cap),
    enclosed: new Uint8Array(cap),
    patina: new Float32Array(cap),
    seed: new Uint32Array(cap),
  };
}

function safeGroundHeightAt(ground: Ground, ts0: number, s: number, u: number): number {
  try {
    const h = ground.heightAt(ts0, s, u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

function approxTerrainSlopeRad(
  ground: Ground,
  pos: Readonly<RingPos>,
  circumferenceM: number,
): number {
  const eps = 1.0;
  const hCenter = safeGroundHeightAt(ground, pos.ts0, pos.s, pos.u);
  const pPlusS = normaliseBuildingPosSafe(
    { ts0: pos.ts0, s: pos.s + eps, u: pos.u, h: 0 },
    circumferenceM,
  );
  const hPlusS = safeGroundHeightAt(ground, pPlusS.ts0, pPlusS.s, pPlusS.u);
  const hPlusU = safeGroundHeightAt(ground, pos.ts0, pos.s, pos.u + eps);
  const dS = (hPlusS - hCenter) / eps;
  const dU = (hPlusU - hCenter) / eps;
  return Math.atan(Math.hypot(dS, dU));
}

function isPosFinite(pos: Readonly<RingPos> | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    typeof pos.ts0 === 'number' &&
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_SAFE_RING_COORD &&
    typeof pos.s === 'number' &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_SAFE_RING_COORD &&
    typeof pos.u === 'number' &&
    Number.isFinite(pos.u) &&
    Math.abs(pos.u) <= MAX_SAFE_RING_COORD &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.h) &&
    Math.abs(pos.h) <= MAX_SAFE_RING_COORD
  );
}

function isValidPartId(id: unknown): id is number {
  return (
    typeof id === 'number' && Number.isSafeInteger(id) && id >= 1 && id < Number.MAX_SAFE_INTEGER
  );
}

function countBits4(mask: number): number {
  let c = 0;
  if ((mask & 1) !== 0) c++;
  if ((mask & 2) !== 0) c++;
  if ((mask & 4) !== 0) c++;
  if ((mask & 8) !== 0) c++;
  return c;
}

/**
 * Evaluates enclosed-shelter status zero-allocation from placed parts and populates
 * `buf.enclosed` per instance (`1` inside an enclosed beacon/roof+3-wall shelter).
 */
export function evaluateEnclosedShelterInto(
  parts: readonly BuildingPartRecord[],
  circumferenceM: number,
  buf: BuildingPartInstanceBuffer | null,
  out: BuildingShelterEvaluation,
): BuildingShelterEvaluation {
  const count = parts.length;
  if (
    count > 0 &&
    Number.isFinite(circumferenceM) &&
    circumferenceM > 0 &&
    evaluateEnclosedShelterWasm(parts, circumferenceM, buf, out)
  ) {
    return out;
  }
  for (let i = 0; i < count; i++) {
    const p = parts[i];
    if (p) p.enclosed = false;
    if (buf && i < buf.capacity) buf.enclosed[i] = 0;
  }
  out.sheltered = false;
  out.shelterCenter = null;
  out.radiusM = BUILDING_SHELTER_RADIUS_M;
  out.wallCount = 0;
  out.roofCount = 0;
  if (count === 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return out;

  const rMax = BUILDING_SHELTER_RADIUS_M;
  const rMaxSq = rMax * rMax;

  // Evaluate all shelter-beacon anchors first, then roof-slate anchors, so an open beacon
  // elsewhere on the ring never masks a fully enclosed shelter (#1522).
  let bestWalls = 0;
  let bestRoofs = 0;
  let winningAnchor: BuildingPartRecord | null = null;

  for (let pass = 0; pass < 2 && !winningAnchor; pass++) {
    const targetKind = pass === 0 ? 'shelter-beacon' : 'roof-slate';
    for (let a = 0; a < count; a++) {
      const anchor = parts[a];
      if (!anchor || anchor.kind !== targetKind || !isPosFinite(anchor.pos)) continue;

      let wallCount = 0;
      let roofCount = 0;
      let quadrantMask = 0;
      for (let i = 0; i < count; i++) {
        const p = parts[i];
        if (!p || !isValidBuildingPartKind(p.kind) || !isPosFinite(p.pos)) continue;
        const ds = deltaPosS(anchor.pos, p.pos, circumferenceM);
        const du = p.pos.u - anchor.pos.u;
        const dh = p.pos.h - anchor.pos.h;
        if (
          !Number.isFinite(ds) ||
          !Number.isFinite(du) ||
          !Number.isFinite(dh) ||
          ds * ds + du * du > rMaxSq ||
          Math.abs(dh) > 6.5
        ) {
          continue;
        }

        const spec = getBuildingPartSpec(p.kind);
        if (spec.roofCover) {
          roofCount++;
        } else if (spec.wallSupport) {
          wallCount++;
          if (Math.abs(ds) >= Math.abs(du)) {
            quadrantMask |= ds >= 0 ? 1 : 2;
          } else {
            quadrantMask |= du >= 0 ? 4 : 8;
          }
        }
      }

      if (wallCount >= 3 && countBits4(quadrantMask) >= 3 && roofCount >= 1) {
        winningAnchor = anchor;
        out.wallCount = wallCount;
        out.roofCount = roofCount;
        break;
      }
      if (wallCount + roofCount > bestWalls + bestRoofs) {
        bestWalls = wallCount;
        bestRoofs = roofCount;
      }
    }
  }

  if (!winningAnchor) {
    out.wallCount = bestWalls;
    out.roofCount = bestRoofs;
    return out;
  }

  out.sheltered = true;
  out.shelterCenter = {
    ts0: winningAnchor.pos.ts0,
    s: winningAnchor.pos.s,
    u: winningAnchor.pos.u,
    h: winningAnchor.pos.h,
  };
  for (let i = 0; i < count; i++) {
    const p = parts[i];
    if (!p) continue;
    const ds = deltaPosS(winningAnchor.pos, p.pos, circumferenceM);
    const du = p.pos.u - winningAnchor.pos.u;
    const dh = p.pos.h - winningAnchor.pos.h;
    const inside =
      Number.isFinite(ds) &&
      Number.isFinite(du) &&
      Number.isFinite(dh) &&
      ds * ds + du * du <= rMaxSq &&
      Math.abs(dh) <= 6.5;
    p.enclosed = inside;
    if (buf && i < buf.capacity) buf.enclosed[i] = inside ? 1 : 0;
  }
  return out;
}

export class RingBuildingLog {
  readonly parts: BuildingPartRecord[] = [];
  readonly #ops: BuildingOp[] = [];
  readonly #baselineParts: BuildingPartRecord[] = [];
  nextId = 1;
  nextSeq = 1;
  maxParts = BUILDING_MAX_PARTS;
  maxOps = BUILDING_DEFAULT_MAX_OPS;
  dirty = true;

  get ops(): readonly BuildingOp[] {
    return this.#ops.map(cloneBuildingOp);
  }

  opsByAuthor(author: string): readonly BuildingOp[] {
    const target = normalizeAuthorString(author);
    if (!target) return [];
    const out: BuildingOp[] = [];
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i];
      if (op && op.author === target) out.push(cloneBuildingOp(op));
    }
    return out;
  }

  partsByAuthor(author: string): readonly BuildingPartRecord[] {
    const target = normalizeAuthorString(author);
    if (!target) return [];
    const out: BuildingPartRecord[] = [];
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      if (part && (part.author ?? BUILDING_AUTHOR_LOCAL) === target) {
        out.push(part);
      }
    }
    return out;
  }

  #resolvedMaxParts(): number {
    return Number.isFinite(this.maxParts) && this.maxParts > 0
      ? Math.trunc(this.maxParts)
      : BUILDING_MAX_PARTS;
  }

  #resolvedMaxOps(): number {
    return Number.isFinite(this.maxOps) && this.maxOps >= 1
      ? Math.trunc(this.maxOps)
      : BUILDING_DEFAULT_MAX_OPS;
  }

  #pushOp(op: BuildingOp): void {
    this.#ops.push(op);
    const cap = this.#resolvedMaxOps();
    const maxParts = this.#resolvedMaxParts();
    while (this.#ops.length > cap) {
      const evicted = this.#ops.shift();
      if (evicted) applyOpToParts(this.#baselineParts, evicted, maxParts);
    }
  }

  place(
    req: BuildingPlaceRequest,
    ring: RingSpec,
    playerPos: Readonly<RingPos>,
    ground: Ground | null,
    currentTick: number,
  ): BuildingPlaceOutcome {
    if (!req || typeof req !== 'object' || !isValidBuildingPartKind(req.kind)) {
      return { placed: false, reason: 'invalid-part' };
    }
    if (!isPosFinite(req.pos) || !isPosFinite(playerPos)) {
      return { placed: false, reason: 'invalid-pos' };
    }
    if (
      !Number.isFinite(this.maxParts) ||
      this.maxParts <= 0 ||
      this.parts.length >= this.maxParts
    ) {
      return { placed: false, reason: 'capacity-full' };
    }

    const C = ring?.circumferenceM;
    if (
      !ring ||
      typeof ring !== 'object' ||
      !Number.isFinite(C) ||
      C <= 0 ||
      !Number.isFinite(ring.widthM) ||
      ring.widthM <= 0 ||
      !Number.isFinite(ring.radiusM) ||
      ring.radiusM <= 0
    ) {
      return { placed: false, reason: 'out-of-bounds' };
    }
    const snapped = snapBuildingGridPos(req.pos, C);
    if (!isPosFinite(snapped)) {
      return { placed: false, reason: 'invalid-pos' };
    }
    const maxU = Math.max(0, ring.widthM * 0.5 - RIM_MARGIN_M);
    if (Math.abs(snapped.u) > maxU) {
      return { placed: false, reason: 'out-of-bounds' };
    }
    if (isBuildingSiteOnOptionBWindow(ring, snapped)) {
      return { placed: false, reason: 'out-of-bounds' };
    }

    const reachDs = deltaPosS(playerPos, snapped, C);
    const reachDu = snapped.u - playerPos.u;
    const reachDh = snapped.h - playerPos.h;
    const reachM = Math.hypot(reachDs, reachDu, reachDh);
    if (!Number.isFinite(reachM) || reachM > MAX_BUILDING_PLACE_REACH_M) {
      return { placed: false, reason: 'out-of-reach' };
    }

    // Collision / duplicate cell guard.
    for (let i = 0; i < this.parts.length; i++) {
      const ex = this.parts[i];
      if (!ex) continue;
      const ds = Math.abs(deltaPosS(ex.pos, snapped, C));
      const du = Math.abs(ex.pos.u - snapped.u);
      const dh = Math.abs(ex.pos.h - snapped.h);
      if (ds < 0.75 && du < 0.75 && dh < 0.75) {
        return { placed: false, reason: 'occupied' };
      }
    }

    // Structural support & slope validation.
    const finiteGround = ground ? safeGroundHeightAt(ground, snapped.ts0, snapped.s, snapped.u) : 0;
    const onGround = Math.abs(snapped.h - finiteGround) <= 1.25;
    if (onGround && ground) {
      const slope = approxTerrainSlopeRad(ground, snapped, C);
      if (slope > BUILDING_MAX_SLOPE_RAD) {
        return { placed: false, reason: 'steep-slope' };
      }
    }

    let hasPartSupport = false;
    if (!onGround) {
      for (let i = 0; i < this.parts.length; i++) {
        const ex = this.parts[i];
        if (!ex) continue;
        const ds = Math.abs(deltaPosS(ex.pos, snapped, C));
        const du = Math.abs(ex.pos.u - snapped.u);
        const dh = snapped.h - ex.pos.h;
        if (
          Math.hypot(ds, du) <= BUILDING_GRID_M * 1.45 &&
          dh >= 0 &&
          dh <= BUILDING_STEP_H_M + 0.6
        ) {
          hasPartSupport = true;
          break;
        }
      }
    }
    if (!onGround && !hasPartSupport) {
      return { placed: false, reason: 'unsupported' };
    }

    const spec = getBuildingPartSpec(req.kind);
    const yawRad =
      req.yawRad !== undefined && Number.isFinite(req.yawRad) ? wrapRad(req.yawRad) : 0;
    const scaleX =
      req.scaleX !== undefined && Number.isFinite(req.scaleX) && req.scaleX > 0
        ? Math.min(4, Math.max(0.25, req.scaleX))
        : 1;
    const scaleY =
      req.scaleY !== undefined && Number.isFinite(req.scaleY) && req.scaleY > 0
        ? Math.min(4, Math.max(0.25, req.scaleY))
        : 1;
    const scaleZ =
      req.scaleZ !== undefined && Number.isFinite(req.scaleZ) && req.scaleZ > 0
        ? Math.min(4, Math.max(0.25, req.scaleZ))
        : 1;
    if (
      !Number.isSafeInteger(this.nextId) ||
      this.nextId < 1 ||
      this.nextId >= Number.MAX_SAFE_INTEGER
    ) {
      throw new RangeError('sim/building: part id space exhausted');
    }
    if (
      !Number.isSafeInteger(this.nextSeq) ||
      this.nextSeq < 1 ||
      this.nextSeq >= Number.MAX_SAFE_INTEGER
    ) {
      throw new RangeError('sim/building: op sequence space exhausted');
    }
    const seed =
      req.seed !== undefined && Number.isFinite(req.seed)
        ? req.seed >>> 0
        : (this.nextId * 2654435761) >>> 0;
    const safeCreatedTick = Number.isFinite(currentTick) ? Math.max(0, Math.trunc(currentTick)) : 0;
    const author = sanitizeBuildingAuthor(req.author);
    const authorKind = sanitizeBuildingAuthorKind(req.authorKind);
    const seq = this.nextSeq++;

    const record: BuildingPartRecord = {
      id: this.nextId++,
      kind: req.kind,
      kindId: spec.kindId,
      pos: snapped,
      yawRad,
      scaleX,
      scaleY,
      scaleZ,
      enclosed: false,
      patina: 0,
      seed,
      createdTick: safeCreatedTick,
      author,
      authorKind,
      seq,
    };
    this.parts.push(record);
    this.#pushOp({
      kind: 'place',
      seq,
      tick: safeCreatedTick,
      author,
      authorKind,
      part: serializePartRecord(record),
    });
    this.dirty = true;
    return { placed: true, reason: 'ok', part: record };
  }

  clear(): void {
    this.parts.length = 0;
    this.#ops.length = 0;
    this.#baselineParts.length = 0;
    this.nextId = 1;
    this.nextSeq = 1;
    this.dirty = true;
  }

  remove(partId: number, opts?: BuildingRemoveOptions): boolean {
    if (!Number.isSafeInteger(partId) || partId < 1) return false;
    for (let i = 0; i < this.parts.length; i++) {
      if (this.parts[i]?.id === partId) {
        if (
          !Number.isSafeInteger(this.nextSeq) ||
          this.nextSeq < 1 ||
          this.nextSeq >= Number.MAX_SAFE_INTEGER
        ) {
          throw new RangeError('sim/building: op sequence space exhausted');
        }
        this.parts.splice(i, 1);
        const author = sanitizeBuildingAuthor(opts?.author);
        const authorKind = sanitizeBuildingAuthorKind(opts?.authorKind);
        const tick =
          opts?.tick !== undefined && Number.isFinite(opts.tick)
            ? Math.max(0, Math.trunc(opts.tick))
            : 0;
        this.#pushOp({
          kind: 'remove',
          seq: this.nextSeq++,
          tick,
          author,
          authorKind,
          partId,
        });
        this.dirty = true;
        return true;
      }
    }
    return false;
  }

  /**
   * Removes every building op and part attributed to `author` (both active op-log entries and
   * compacted/legacy baseline parts), then deterministically replays surviving ops so any parts
   * from other authors that `author` had removed are restored (design 22 moderator rollback).
   */
  rollbackByAuthor(author: string): BuildingRollbackResult {
    const target = normalizeAuthorString(author);
    if (!target) {
      return { author: '', removedOps: 0, removedParts: 0, restoredParts: 0 };
    }

    const prevIds = new Set<number>();
    for (let i = 0; i < this.parts.length; i++) {
      const p = this.parts[i];
      if (p) prevIds.add(p.id);
    }

    let baselineRemoved = 0;
    for (let i = this.#baselineParts.length - 1; i >= 0; i--) {
      const p = this.#baselineParts[i];
      if (p && (p.author ?? BUILDING_AUTHOR_LOCAL) === target) {
        this.#baselineParts.splice(i, 1);
        baselineRemoved++;
      }
    }

    let removedOps = 0;
    const survivingOps: BuildingOp[] = [];
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i];
      if (!op) continue;
      if (op.author === target) {
        removedOps++;
      } else {
        survivingOps.push(op);
      }
    }
    this.#ops.length = 0;
    for (let i = 0; i < survivingOps.length; i++) {
      this.#ops.push(survivingOps[i] as BuildingOp);
    }

    if (removedOps === 0 && baselineRemoved === 0) {
      return { author: target, removedOps: 0, removedParts: 0, restoredParts: 0 };
    }

    const maxParts = this.#resolvedMaxParts();
    const rebuilt: BuildingPartRecord[] = [];
    for (let i = 0; i < this.#baselineParts.length && rebuilt.length < maxParts; i++) {
      rebuilt.push(clonePartRecord(this.#baselineParts[i] as BuildingPartRecord));
    }
    for (let i = 0; i < this.#ops.length; i++) {
      applyOpToParts(rebuilt, this.#ops[i] as BuildingOp, maxParts);
    }

    const nextIds = new Set<number>();
    for (let i = 0; i < rebuilt.length; i++) {
      const p = rebuilt[i];
      if (p) nextIds.add(p.id);
    }

    let removedParts = 0;
    for (const id of prevIds) {
      if (!nextIds.has(id)) removedParts++;
    }
    let restoredParts = 0;
    for (const id of nextIds) {
      if (!prevIds.has(id)) restoredParts++;
    }

    this.parts.length = 0;
    for (let i = 0; i < rebuilt.length; i++) {
      this.parts.push(rebuilt[i] as BuildingPartRecord);
    }
    this.dirty = true;
    return { author: target, removedOps, removedParts, restoredParts };
  }

  syncToBuffer(
    buf: BuildingPartInstanceBuffer,
    currentTick: number,
    circumferenceM: number,
    shelterOut: BuildingShelterEvaluation,
  ): void {
    const n = Math.min(this.parts.length, buf.capacity);
    const safeTick = Number.isFinite(currentTick) ? currentTick : 0;
    buf.count = n;
    for (let i = 0; i < n; i++) {
      const p = this.parts[i];
      if (!p) continue;
      buf.ts0[i] = p.pos.ts0;
      buf.s[i] = p.pos.s;
      buf.u[i] = p.pos.u;
      buf.h[i] = p.pos.h;
      buf.yawRad[i] = p.yawRad;
      buf.partKindId[i] = p.kindId;
      buf.scaleX[i] = p.scaleX;
      buf.scaleY[i] = p.scaleY;
      buf.scaleZ[i] = p.scaleZ;
      const created = Number.isFinite(p.createdTick) ? p.createdTick : 0;
      const ageTicks = Math.max(0, safeTick - created);
      const baseAgePatina = Math.min(1, ageTicks / 216_000);
      const offset =
        typeof p.patinaOffset === 'number' && Number.isFinite(p.patinaOffset) ? p.patinaOffset : 0;
      p.patina = Math.max(0, Math.min(1, baseAgePatina + offset));
      buf.patina[i] = p.patina;
      buf.seed[i] = p.seed;
    }
    evaluateEnclosedShelterInto(this.parts, circumferenceM, buf, shelterOut);
    this.dirty = false;
  }

  exportSnapshot(): BuildingSnapshot {
    const out: BuildingSerializedPart[] = new Array(this.parts.length);
    for (let i = 0; i < this.parts.length; i++) {
      out[i] = serializePartRecord(this.parts[i] as BuildingPartRecord);
    }
    return {
      v: BUILDING_SNAPSHOT_VERSION,
      nextId: this.nextId,
      parts: out,
      nextSeq: this.nextSeq,
      ops: this.#ops.map(cloneBuildingOp),
    };
  }

  importSnapshot(
    raw: unknown,
    circumferenceM: number,
    maxAbsUM?: number,
    ring?:
      | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
      | null,
  ): boolean {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return false;
    if (maxAbsUM !== undefined && (!Number.isFinite(maxAbsUM) || maxAbsUM <= 0)) return false;
    const snap = raw as Partial<BuildingSnapshot>;
    if (snap.v !== BUILDING_SNAPSHOT_VERSION || !Array.isArray(snap.parts)) return false;

    const maxAllowed = this.#resolvedMaxParts();
    const scanLimit = Math.min(snap.parts.length, Math.max(maxAllowed * 4, MAX_IMPORT_PART_SCAN));
    const imported: BuildingPartRecord[] = [];
    let maxId = 0;
    let maxSeq = 0;
    const seenIds = new Set<number>();
    for (let i = 0; i < scanLimit && imported.length < maxAllowed; i++) {
      const rawPart = snap.parts[i] as Partial<BuildingSerializedPart> | undefined;
      if (!rawPart || typeof rawPart !== 'object' || !isValidBuildingPartKind(rawPart.kind)) {
        continue;
      }
      if (!isPosFinite(rawPart.pos)) continue;
      const pos = normaliseBuildingPosSafe(
        { ts0: rawPart.pos.ts0, s: rawPart.pos.s, u: rawPart.pos.u, h: rawPart.pos.h },
        circumferenceM,
      );
      if (!isPosFinite(pos)) continue;
      if (maxAbsUM !== undefined && Math.abs(pos.u) > maxAbsUM) continue;
      if (ring && isBuildingSiteOnOptionBWindow(ring, pos)) continue;
      let id: number;
      if (isValidPartId(rawPart.id) && !seenIds.has(rawPart.id)) {
        id = rawPart.id;
      } else {
        let candidate = maxId + 1;
        if (!isValidPartId(candidate) || seenIds.has(candidate)) {
          candidate = 1;
          while (seenIds.has(candidate) && candidate < Number.MAX_SAFE_INTEGER) {
            candidate++;
          }
        }
        if (!isValidPartId(candidate)) continue;
        id = candidate;
      }
      seenIds.add(id);
      if (id > maxId) maxId = id;
      const spec = getBuildingPartSpec(rawPart.kind);
      const partAuthor =
        rawPart.author !== undefined ? sanitizeBuildingAuthor(rawPart.author) : undefined;
      const partAuthorKind =
        rawPart.authorKind !== undefined
          ? sanitizeBuildingAuthorKind(rawPart.authorKind)
          : undefined;
      const partSeq =
        typeof rawPart.seq === 'number' && isValidPartId(rawPart.seq) ? rawPart.seq : undefined;
      if (partSeq !== undefined && partSeq > maxSeq) maxSeq = partSeq;
      imported.push({
        id,
        kind: rawPart.kind,
        kindId: spec.kindId,
        pos,
        yawRad:
          typeof rawPart.yawRad === 'number' && Number.isFinite(rawPart.yawRad)
            ? wrapRad(rawPart.yawRad)
            : 0,
        scaleX:
          typeof rawPart.scaleX === 'number' &&
          Number.isFinite(rawPart.scaleX) &&
          rawPart.scaleX > 0
            ? Math.min(4, Math.max(0.25, rawPart.scaleX))
            : 1,
        scaleY:
          typeof rawPart.scaleY === 'number' &&
          Number.isFinite(rawPart.scaleY) &&
          rawPart.scaleY > 0
            ? Math.min(4, Math.max(0.25, rawPart.scaleY))
            : 1,
        scaleZ:
          typeof rawPart.scaleZ === 'number' &&
          Number.isFinite(rawPart.scaleZ) &&
          rawPart.scaleZ > 0
            ? Math.min(4, Math.max(0.25, rawPart.scaleZ))
            : 1,
        enclosed: false,
        patina:
          typeof rawPart.patina === 'number' && Number.isFinite(rawPart.patina)
            ? Math.max(0, Math.min(1, rawPart.patina))
            : 0,
        seed:
          typeof rawPart.seed === 'number' && Number.isFinite(rawPart.seed)
            ? rawPart.seed >>> 0
            : id,
        createdTick:
          typeof rawPart.createdTick === 'number' && Number.isFinite(rawPart.createdTick)
            ? Math.max(0, Math.trunc(rawPart.createdTick))
            : 0,
        ...(partAuthor !== undefined ? { author: partAuthor } : {}),
        ...(partAuthorKind !== undefined ? { authorKind: partAuthorKind } : {}),
        ...(partSeq !== undefined ? { seq: partSeq } : {}),
      });
    }

    // Validate optional op-log tail against imported parts so tampered ops can never resurrect
    // out-of-bounds or phantom parts that are absent from `snap.parts`.
    const validatedOps: BuildingOp[] = [];
    const placedInOps = new Set<number>();
    let opsValid = Array.isArray(snap.ops) && snap.ops.length > 0;
    if (opsValid && Array.isArray(snap.ops)) {
      const opCap = this.#resolvedMaxOps();
      const opScan = Math.min(snap.ops.length, MAX_IMPORT_OP_SCAN);
      const seenSeq = new Set<number>();
      let prevSeq = 0;
      for (let i = 0; i < opScan; i++) {
        const rawOp = snap.ops[i] as Partial<BuildingOp> | undefined;
        if (!rawOp || typeof rawOp !== 'object') {
          opsValid = false;
          break;
        }
        const seq = rawOp.seq;
        if (typeof seq !== 'number' || !isValidPartId(seq) || seenSeq.has(seq) || seq <= prevSeq) {
          opsValid = false;
          break;
        }
        seenSeq.add(seq);
        prevSeq = seq;
        if (seq > maxSeq) maxSeq = seq;
        const tick =
          typeof rawOp.tick === 'number' && Number.isFinite(rawOp.tick)
            ? Math.max(0, Math.trunc(rawOp.tick))
            : 0;
        const author = sanitizeBuildingAuthor(rawOp.author);
        const authorKind = sanitizeBuildingAuthorKind(rawOp.authorKind);

        if (rawOp.kind === 'place') {
          const rp = rawOp.part as Partial<BuildingSerializedPart> | undefined;
          if (
            !rp ||
            typeof rp !== 'object' ||
            !isValidPartId(rp.id) ||
            !isValidBuildingPartKind(rp.kind) ||
            !isPosFinite(rp.pos)
          ) {
            opsValid = false;
            break;
          }
          const pos = normaliseBuildingPosSafe(
            { ts0: rp.pos.ts0, s: rp.pos.s, u: rp.pos.u, h: rp.pos.h },
            circumferenceM,
          );
          if (
            !isPosFinite(pos) ||
            (maxAbsUM !== undefined && Math.abs(pos.u) > maxAbsUM) ||
            (ring && isBuildingSiteOnOptionBWindow(ring, pos))
          ) {
            opsValid = false;
            break;
          }
          placedInOps.add(rp.id);
          if (rp.id > maxId) maxId = rp.id;
          validatedOps.push({
            kind: 'place',
            seq,
            tick,
            author,
            authorKind,
            part: {
              id: rp.id,
              kind: rp.kind,
              pos,
              yawRad:
                typeof rp.yawRad === 'number' && Number.isFinite(rp.yawRad)
                  ? wrapRad(rp.yawRad)
                  : 0,
              scaleX:
                typeof rp.scaleX === 'number' && Number.isFinite(rp.scaleX) && rp.scaleX > 0
                  ? Math.min(4, Math.max(0.25, rp.scaleX))
                  : 1,
              scaleY:
                typeof rp.scaleY === 'number' && Number.isFinite(rp.scaleY) && rp.scaleY > 0
                  ? Math.min(4, Math.max(0.25, rp.scaleY))
                  : 1,
              scaleZ:
                typeof rp.scaleZ === 'number' && Number.isFinite(rp.scaleZ) && rp.scaleZ > 0
                  ? Math.min(4, Math.max(0.25, rp.scaleZ))
                  : 1,
              patina:
                typeof rp.patina === 'number' && Number.isFinite(rp.patina)
                  ? Math.max(0, Math.min(1, rp.patina))
                  : 0,
              seed: typeof rp.seed === 'number' && Number.isFinite(rp.seed) ? rp.seed >>> 0 : rp.id,
              createdTick:
                typeof rp.createdTick === 'number' && Number.isFinite(rp.createdTick)
                  ? Math.max(0, Math.trunc(rp.createdTick))
                  : tick,
              author,
              authorKind,
              seq,
            },
          });
        } else if (rawOp.kind === 'remove') {
          if (!isValidPartId(rawOp.partId)) {
            opsValid = false;
            break;
          }
          validatedOps.push({
            kind: 'remove',
            seq,
            tick,
            author,
            authorKind,
            partId: rawOp.partId,
          });
        } else {
          opsValid = false;
          break;
        }
      }
      if (snap.ops.length > opCap) {
        opsValid = false;
      }
    }

    let acceptedBaseline: BuildingPartRecord[] = [];
    let acceptedOps: BuildingOp[] = [];
    if (opsValid) {
      const candidateBaseline: BuildingPartRecord[] = [];
      for (let i = 0; i < imported.length; i++) {
        const p = imported[i] as BuildingPartRecord;
        if (!placedInOps.has(p.id)) candidateBaseline.push(clonePartRecord(p));
      }
      const checkParts: BuildingPartRecord[] = candidateBaseline.map(clonePartRecord);
      for (let i = 0; i < validatedOps.length; i++) {
        applyOpToParts(checkParts, validatedOps[i] as BuildingOp, maxAllowed);
      }
      const matchesImported =
        checkParts.length === imported.length && checkParts.every((cp) => seenIds.has(cp.id));
      if (matchesImported) {
        acceptedBaseline = candidateBaseline;
        acceptedOps = validatedOps;
      } else {
        acceptedBaseline = imported.map(clonePartRecord);
        acceptedOps = [];
      }
    } else {
      acceptedBaseline = imported.map(clonePartRecord);
      acceptedOps = [];
    }

    const fallbackNext = isValidPartId(maxId + 1) ? maxId + 1 : Number.MAX_SAFE_INTEGER;
    const fallbackNextSeq = isValidPartId(maxSeq + 1) ? maxSeq + 1 : Number.MAX_SAFE_INTEGER;
    this.parts.length = 0;
    for (let i = 0; i < imported.length; i++) {
      this.parts.push(imported[i] as BuildingPartRecord);
    }
    this.#baselineParts.length = 0;
    for (let i = 0; i < acceptedBaseline.length; i++) {
      this.#baselineParts.push(acceptedBaseline[i] as BuildingPartRecord);
    }
    this.#ops.length = 0;
    for (let i = 0; i < acceptedOps.length; i++) {
      this.#ops.push(acceptedOps[i] as BuildingOp);
    }
    this.nextId =
      typeof snap.nextId === 'number' &&
      Number.isSafeInteger(snap.nextId) &&
      snap.nextId > maxId &&
      snap.nextId < Number.MAX_SAFE_INTEGER
        ? snap.nextId
        : fallbackNext;
    this.nextSeq =
      typeof snap.nextSeq === 'number' &&
      Number.isSafeInteger(snap.nextSeq) &&
      snap.nextSeq > maxSeq &&
      snap.nextSeq < Number.MAX_SAFE_INTEGER
        ? snap.nextSeq
        : fallbackNextSeq;
    this.dirty = true;
    return true;
  }
}

/**
 * Replays a deterministic sequence of `BuildingOp`s into a fresh array of `BuildingPartRecord`s
 * without mutating live world state (supports `excludeAuthor` for offline moderation replay).
 */
export function replayBuildingOps(
  ops: readonly BuildingOp[],
  circumferenceM: number,
  opts: ReplayBuildingOpsOptions = {},
): BuildingPartRecord[] {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return [];
  const maxParts =
    opts.maxParts !== undefined && Number.isFinite(opts.maxParts) && opts.maxParts > 0
      ? Math.trunc(opts.maxParts)
      : BUILDING_MAX_PARTS;
  const maxAbsUM =
    opts.maxAbsUM !== undefined && Number.isFinite(opts.maxAbsUM) && opts.maxAbsUM > 0
      ? opts.maxAbsUM
      : undefined;
  const exclude =
    opts.excludeAuthor !== undefined ? normalizeAuthorString(opts.excludeAuthor) : null;

  const out: BuildingPartRecord[] = [];
  if (Array.isArray(opts.baseline)) {
    for (let i = 0; i < opts.baseline.length && out.length < maxParts; i++) {
      const bp = opts.baseline[i];
      if (
        !bp ||
        typeof bp !== 'object' ||
        !isValidPartId(bp.id) ||
        !isValidBuildingPartKind(bp.kind)
      ) {
        continue;
      }
      const author = sanitizeBuildingAuthor(bp.author);
      if (exclude !== null && author === exclude) continue;
      if (!isPosFinite(bp.pos)) continue;
      const pos = normaliseBuildingPosSafe(
        { ts0: bp.pos.ts0, s: bp.pos.s, u: bp.pos.u, h: bp.pos.h },
        circumferenceM,
      );
      if (!isPosFinite(pos) || (maxAbsUM !== undefined && Math.abs(pos.u) > maxAbsUM)) continue;
      out.push(
        recordFromSerialized({
          ...bp,
          pos,
          author,
          authorKind: sanitizeBuildingAuthorKind(bp.authorKind),
        }),
      );
    }
  }

  if (!Array.isArray(ops)) return out;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op || typeof op !== 'object') continue;
    const author = sanitizeBuildingAuthor(op.author);
    if (exclude !== null && author === exclude) continue;
    if (op.kind === 'place') {
      const rp = op.part;
      if (
        !rp ||
        typeof rp !== 'object' ||
        !isValidPartId(rp.id) ||
        !isValidBuildingPartKind(rp.kind) ||
        !isPosFinite(rp.pos)
      ) {
        continue;
      }
      const pos = normaliseBuildingPosSafe(
        { ts0: rp.pos.ts0, s: rp.pos.s, u: rp.pos.u, h: rp.pos.h },
        circumferenceM,
      );
      if (!isPosFinite(pos) || (maxAbsUM !== undefined && Math.abs(pos.u) > maxAbsUM)) continue;
      applyOpToParts(
        out,
        {
          kind: 'place',
          seq: op.seq,
          tick: op.tick,
          author,
          authorKind: sanitizeBuildingAuthorKind(op.authorKind),
          part: {
            ...rp,
            pos,
            author,
            authorKind: sanitizeBuildingAuthorKind(op.authorKind),
          },
        },
        maxParts,
      );
    } else if (op.kind === 'remove' && isValidPartId(op.partId)) {
      applyOpToParts(out, op, maxParts);
    }
  }
  return out;
}

export function tilesForCircumference(circumferenceM: number): number {
  return circumferenceM / TILE_BASE_M;
}
