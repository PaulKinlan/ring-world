// Shared validation, author sanitization, grid snapping, record cloning/ops helpers,
// and SoA/shelter helpers for modular building logs (`packages/sim/src/building/log.ts`, #1370).
import { absS, floorMod, fromAbsS, type Ground, type RingPos, TILE_BASE_M } from '@arcward/core';
import { getBuildingPartSpec } from './catalog.ts';
import { normaliseBuildingPosSafe } from './option-b.ts';
import { evaluateEnclosedShelterGrid } from './shelter-grid.ts';
import {
  BUILDING_AUTHOR_LOCAL,
  BUILDING_GRID_M,
  BUILDING_MAX_AUTHOR_LEN,
  BUILDING_MAX_PARTS,
  BUILDING_STEP_H_M,
  type BuildingAuthorKind,
  type BuildingOp,
  type BuildingPartInstanceBuffer,
  type BuildingPartRecord,
  type BuildingSerializedPart,
  type BuildingShelterEvaluation,
} from './types.ts';

const MAX_SAFE_RING_COORD = 1e15;
export const MAX_IMPORT_PART_SCAN = 2048;
export const MAX_IMPORT_OP_SCAN = 4096;
const FORBIDDEN_AUTHORS = new Set(['__proto__', 'constructor', 'prototype']);

export function wrapRad(rad: number): number {
  const twoPi = Math.PI * 2;
  const w = floorMod(rad + Math.PI, twoPi) - Math.PI;
  return w === -Math.PI ? Math.PI : w;
}

export function clampBuildingScale(scale: unknown): number {
  return typeof scale === 'number' && Number.isFinite(scale) && scale > 0
    ? Math.min(4, Math.max(0.25, scale))
    : 1;
}

export function normalizeAuthorString(author: unknown): string | null {
  if (typeof author !== 'string') return null;
  // Keep clean author IDs intact instead of allocating a string per character.
  let cleaned = '';
  let start = 0;
  for (let i = 0; i < author.length; i++) {
    const code = author.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) continue;
    cleaned += author.slice(start, i);
    start = i + 1;
  }
  const text = start === 0 ? author : cleaned + author.slice(start);
  const trimmed = text.trim().slice(0, BUILDING_MAX_AUTHOR_LEN);
  if (trimmed.length === 0 || FORBIDDEN_AUTHORS.has(trimmed)) return null;
  return trimmed;
}

export function sanitizeBuildingAuthor(author: unknown): string {
  return normalizeAuthorString(author) ?? BUILDING_AUTHOR_LOCAL;
}

export function sanitizeBuildingAuthorKind(kind: unknown): BuildingAuthorKind {
  return kind === 'agent' ? 'agent' : 'human';
}

export function clonePartRecord(p: BuildingPartRecord): BuildingPartRecord {
  return {
    id: p.id,
    kind: p.kind,
    ...(p.mat !== undefined ? { mat: p.mat } : {}),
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

export function serializePartRecord(p: BuildingPartRecord): BuildingSerializedPart {
  // Populate optional metadata directly, without a temporary object per field.
  const part: { -readonly [K in keyof BuildingSerializedPart]: BuildingSerializedPart[K] } = {
    id: p.id,
    kind: p.kind,
    ...(p.mat !== undefined ? { mat: p.mat } : null),
    pos: { ts0: p.pos.ts0, s: p.pos.s, u: p.pos.u, h: p.pos.h },
    yawRad: p.yawRad,
    scaleX: p.scaleX,
    scaleY: p.scaleY,
    scaleZ: p.scaleZ,
    patina: p.patina,
    seed: p.seed,
    createdTick: p.createdTick,
  };
  if (p.author !== undefined) part.author = p.author;
  if (p.authorKind !== undefined) part.authorKind = p.authorKind;
  if (p.seq !== undefined) part.seq = p.seq;
  return part;
}

export function cloneBuildingOp(op: BuildingOp): BuildingOp {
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
        ...(p.mat !== undefined ? { mat: p.mat } : {}),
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

export function recordFromSerialized(part: BuildingSerializedPart): BuildingPartRecord {
  const spec = getBuildingPartSpec(part.kind);
  return {
    id: part.id,
    kind: part.kind,
    ...(part.mat !== undefined ? { mat: part.mat } : {}),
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

export function applyOpToParts(
  target: BuildingPartRecord[],
  op: BuildingOp,
  maxParts: number,
): void {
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

export function isPosFinite(pos: Readonly<RingPos> | null | undefined): pos is RingPos {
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

export function isValidPartId(id: unknown): id is number {
  return (
    typeof id === 'number' && Number.isSafeInteger(id) && id >= 1 && id < Number.MAX_SAFE_INTEGER
  );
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
  const norm = normaliseBuildingPosSafe(pos, safeC);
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
    norm.s = Math.round(norm.s / BUILDING_GRID_M) * BUILDING_GRID_M;
    res = normaliseBuildingPosSafe(norm, safeC);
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
  const target = out ?? res;
  target.ts0 = res.ts0;
  target.s = res.s === 0 ? 0 : res.s;
  target.u = snappedU === 0 ? 0 : snappedU;
  target.h = snappedH === 0 ? 0 : snappedH;
  return target;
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
    mat: new Uint8Array(cap),
    scaleX: new Float32Array(cap),
    scaleY: new Float32Array(cap),
    scaleZ: new Float32Array(cap),
    enclosed: new Uint8Array(cap),
    patina: new Float32Array(cap),
    seed: new Uint32Array(cap),
  };
}

export function safeGroundHeightAt(ground: Ground, ts0: number, s: number, u: number): number {
  try {
    const h = ground.heightAt(ts0, s, u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

export function approxTerrainSlopeRad(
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
  return evaluateEnclosedShelterGrid(parts, circumferenceM, buf, out);
}

export function tilesForCircumference(circumferenceM: number): number {
  return circumferenceM / TILE_BASE_M;
}
