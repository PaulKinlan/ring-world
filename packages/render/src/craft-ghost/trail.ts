// Deterministic ghost-craft ribbon trail & holographic beacon packing for CraftGhostPass
// (`?flags=craft-ghost`, Refs #331, #1115). Hot wrapping, cylindrical placement, sorting,
// and uniform serialization run in the zero-import WebAssembly kernel (`./wasm/ghost-kernel.wat`)
// with automatic pure-TS fallback.
import { deltaPosS, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { cylinderCamRelPos } from '../wgsl/index.ts';
import {
  GHOST_TRAIL_IN_STRIDE,
  GHOST_TRIG_FAST_RANGE,
  getGhostKernel,
  isWithinGhostTrigFastRange,
  MAX_GHOST_CHUNK_NODES,
} from './wasm/runtime.ts';

/** Canonical URL flag gating craft ghost replay & holographic beacon (`?flags=craft-ghost`). */
export const CRAFT_GHOST_FLAG = 'craft-ghost';

/** Runs right after boost gates (`332`) and strictly before resolve (`800`). */
export const CRAFT_GHOST_PASS_ORDER = PASS_ORDER.clouds + 24;

/** Maximum trailing ribbon nodes behind the ghost silhouette (plus 1 craft silhouette). */
export const MAX_GHOST_TRAIL_POINTS = 32;
export const MAX_GHOST_INSTANCES = MAX_GHOST_TRAIL_POINTS + 1; // 33

/** Visibility radius (metres) for ghost craft + ribbon wake. */
export const GHOST_MAX_DISTANCE_M = 45_000;

export const GHOST_HEADER_VEC4S = 4;
export const GHOST_ITEM_VEC4S = 2;
export const GHOST_UNIFORM_VEC4S = GHOST_HEADER_VEC4S + MAX_GHOST_INSTANCES * GHOST_ITEM_VEC4S; // 70
export const GHOST_UNIFORM_FLOATS = GHOST_UNIFORM_VEC4S * 4; // 280
export const GHOST_UNIFORM_BYTES = GHOST_UNIFORM_FLOATS * 4; // 1,120 B

export type GhostDisplayMode = 'pb' | 'champion';

export interface GhostTrailNodeInput {
  readonly pos: RingPos;
  readonly age01?: number;
  readonly boostActive?: boolean;
}

export interface GhostRenderInput {
  readonly pos: RingPos;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly roll?: number;
  readonly speedMps?: number;
  readonly boostActive?: boolean;
  readonly mode?: GhostDisplayMode;
  readonly trail?: readonly GhostTrailNodeInput[];
}

export interface GhostPackScratch {
  readonly relX: Float32Array;
  readonly relY: Float32Array;
  readonly relZ: Float32Array;
  readonly dist: Float32Array;
  /** 0 = trail node, 1 = ghost craft silhouette + beacon */
  readonly kind: Uint8Array;
  readonly fwdS: Float32Array;
  readonly fwdU: Float32Array;
  readonly ageOrBoost: Float32Array;
  readonly scaleOrRoll: Float32Array;
  readonly order: Uint16Array;
}

export interface PackedGhostResult {
  instanceCount: number;
}

function clampFinite(value: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(lo, Math.min(hi, value));
}

function writeNormBasis(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
  out: Float32Array,
  offset: number,
  wVal: number,
): void {
  const len = Math.hypot(x, y, z);
  const ok = Number.isFinite(len) && len > 1e-6;
  const inv = ok ? 1 / len : 0;
  out[offset] = ok ? x * inv : fx;
  out[offset + 1] = ok ? y * inv : fy;
  out[offset + 2] = ok ? z * inv : fz;
  out[offset + 3] = Number.isFinite(wVal) ? wVal : 0;
}

export function createGhostPackScratch(): GhostPackScratch {
  const n = MAX_GHOST_INSTANCES;
  return {
    relX: new Float32Array(n),
    relY: new Float32Array(n),
    relZ: new Float32Array(n),
    dist: new Float32Array(n),
    kind: new Uint8Array(n),
    fwdS: new Float32Array(n),
    fwdU: new Float32Array(n),
    ageOrBoost: new Float32Array(n),
    scaleOrRoll: new Float32Array(n),
    order: new Uint16Array(n),
  };
}

function numOrNaN(v: number | undefined): number {
  return typeof v === 'number' ? v : Number.NaN;
}

/** Pure-TS reference implementation of {@link packGhostInto} used as fallback and parity oracle. */
export function packGhostIntoTs(
  outUniforms: Float32Array,
  scratch: GhostPackScratch,
  ring: Readonly<RingSpec>,
  camPos: Readonly<RingPos>,
  camYaw: number,
  camPitch: number,
  timeS: number,
  reducedMotion: boolean,
  ghost: GhostRenderInput | null | undefined,
  outResult: PackedGhostResult,
): PackedGhostResult {
  if (!outUniforms || !scratch || !ring || !camPos || !ghost?.pos) {
    outResult.instanceCount = 0;
    return outResult;
  }

  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1e6;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 1e5;
  const camH = Number.isFinite(camPos.h) ? camPos.h : 0;
  const camU = Number.isFinite(camPos.u) ? camPos.u : 0;
  const maxDistSq = GHOST_MAX_DISTANCE_M * GHOST_MAX_DISTANCE_M;

  let count = 0;

  // Pack trailing ribbon nodes (newest to oldest, capped at MAX_GHOST_TRAIL_POINTS).
  const trail = Array.isArray(ghost.trail) ? ghost.trail : [];
  let prevPos: RingPos = ghost.pos;
  for (let i = 0; i < trail.length && count < MAX_GHOST_TRAIL_POINTS; i++) {
    const node = trail[i];
    if (!node?.pos) continue;
    const ds = deltaPosS(camPos, node.pos, circM);
    const nodeU = Number.isFinite(node.pos.u) ? node.pos.u : 0;
    const du = nodeU - camU;
    const nodeH = Number.isFinite(node.pos.h) ? node.pos.h : camH;
    const dh = nodeH - camH;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) continue;
    const distSq = ds * ds + du * du + dh * dh;
    if (!Number.isFinite(distSq) || distSq > maxDistSq) continue;

    const [rx, ry, rz] = cylinderCamRelPos(ds, du, nodeH, camH, radiusM);
    if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) continue;

    // Direction toward previous (newer) node along course tangent.
    const tDs = deltaPosS(node.pos, prevPos, circM);
    const tDu = (Number.isFinite(prevPos.u) ? prevPos.u : 0) - nodeU;
    const tLen = Math.hypot(tDs, tDu);
    const fs = Number.isFinite(tLen) && tLen > 1e-4 ? tDs / tLen : 1;
    const fu = Number.isFinite(tLen) && tLen > 1e-4 ? tDu / tLen : 0;

    scratch.relX[count] = rx;
    scratch.relY[count] = ry;
    scratch.relZ[count] = rz;
    scratch.dist[count] = Math.sqrt(distSq);
    scratch.kind[count] = 0;
    scratch.fwdS[count] = fs;
    scratch.fwdU[count] = fu;
    scratch.ageOrBoost[count] = clampFinite(node.age01, 0, 1, i / MAX_GHOST_TRAIL_POINTS);
    scratch.scaleOrRoll[count] = node.boostActive ? 1.45 : 1.0;
    scratch.order[count] = count;
    count++;
    prevPos = node.pos;
  }

  // Pack ghost silhouette + overhead beacon marker.
  {
    const ds = deltaPosS(camPos, ghost.pos, circM);
    const gU = Number.isFinite(ghost.pos.u) ? ghost.pos.u : 0;
    const du = gU - camU;
    const gH = Number.isFinite(ghost.pos.h) ? ghost.pos.h : camH;
    const dh = gH - camH;
    if (Number.isFinite(ds) && Number.isFinite(du) && Number.isFinite(dh)) {
      const distSq = ds * ds + du * du + dh * dh;
      if (Number.isFinite(distSq) && distSq <= maxDistSq) {
        const [rx, ry, rz] = cylinderCamRelPos(ds, du, gH, camH, radiusM);
        if (Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(rz)) {
          const gYaw = typeof ghost.yaw === 'number' && Number.isFinite(ghost.yaw) ? ghost.yaw : 0;
          scratch.relX[count] = rx;
          scratch.relY[count] = ry;
          scratch.relZ[count] = rz;
          scratch.dist[count] = Math.sqrt(distSq);
          scratch.kind[count] = 1;
          scratch.fwdS[count] = Math.cos(gYaw);
          scratch.fwdU[count] = Math.sin(gYaw);
          scratch.ageOrBoost[count] = ghost.boostActive ? 1 : 0;
          scratch.scaleOrRoll[count] = clampFinite(ghost.roll, -1.5, 1.5, 0);
          scratch.order[count] = count;
          count++;
        }
      }
    }
  }

  if (count === 0) {
    outResult.instanceCount = 0;
    return outResult;
  }

  // Sort back-to-front cleanly on pre-allocated indices (0 allocations).
  for (let i = 1; i < count; i++) {
    const cur = scratch.order[i] as number;
    const curDist = scratch.dist[cur] as number;
    let j = i - 1;
    while (j >= 0 && (scratch.dist[scratch.order[j] as number] as number) < curDist) {
      scratch.order[j + 1] = scratch.order[j] as number;
      j--;
    }
    scratch.order[j + 1] = cur;
  }

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const safePitch = Number.isFinite(camPitch) ? camPitch : 0;
  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const cosY = Math.cos(safeYaw);
  const sinY = Math.sin(safeYaw);
  const cosP = Math.cos(safePitch);
  const sinP = Math.sin(safePitch);

  writeNormBasis(-sinY, cosY, 0, 0, 1, 0, outUniforms, 0, safeTime);
  writeNormBasis(-sinP * cosY, -sinP * sinY, cosP, 0, 0, 1, outUniforms, 4, reducedMotion ? 1 : 0);
  // Header vec4[2]: modeCode (0=pb cyan, 1=champion gold), maxDistM, speedMps, count
  outUniforms[8] = ghost.mode === 'champion' ? 1 : 0;
  outUniforms[9] = GHOST_MAX_DISTANCE_M;
  outUniforms[10] = clampFinite(ghost.speedMps, 0, 2000, 0);
  outUniforms[11] = count;
  // Header vec4[3]: reserved
  outUniforms[12] = 0;
  outUniforms[13] = 0;
  outUniforms[14] = 0;
  outUniforms[15] = 0;

  let base = GHOST_HEADER_VEC4S * 4;
  for (let i = 0; i < count; i++) {
    const idx = scratch.order[i] as number;
    outUniforms[base] = scratch.relX[idx] as number;
    outUniforms[base + 1] = scratch.relY[idx] as number;
    outUniforms[base + 2] = scratch.relZ[idx] as number;
    outUniforms[base + 3] = scratch.kind[idx] as number;
    outUniforms[base + 4] = scratch.fwdS[idx] as number;
    outUniforms[base + 5] = scratch.fwdU[idx] as number;
    outUniforms[base + 6] = scratch.ageOrBoost[idx] as number;
    outUniforms[base + 7] = scratch.scaleOrRoll[idx] as number;
    base += GHOST_ITEM_VEC4S * 4;
  }

  outResult.instanceCount = count;
  return outResult;
}

/**
 * Wraps the ghost craft and up to 32 trailing wake nodes across `s = 0` via `deltaPosS`
 * and `cylinderCamRelPos`, sorts back-to-front, and packs into `outUniforms` with zero allocs.
 */
export function packGhostInto(
  outUniforms: Float32Array,
  scratch: GhostPackScratch,
  ring: Readonly<RingSpec>,
  camPos: Readonly<RingPos>,
  camYaw: number,
  camPitch: number,
  timeS: number,
  reducedMotion: boolean,
  ghost: GhostRenderInput | null | undefined,
  outResult: PackedGhostResult,
): PackedGhostResult {
  if (!outUniforms || !scratch || !ring || !camPos || !ghost?.pos) {
    outResult.instanceCount = 0;
    return outResult;
  }

  const kernel = getGhostKernel();
  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1e6;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 1e5;
  if (
    kernel === null ||
    circM / (2 * radiusM) > GHOST_TRIG_FAST_RANGE ||
    !isWithinGhostTrigFastRange(camYaw) ||
    !isWithinGhostTrigFastRange(camPitch) ||
    !isWithinGhostTrigFastRange(ghost.yaw)
  ) {
    return packGhostIntoTs(
      outUniforms,
      scratch,
      ring,
      camPos,
      camYaw,
      camPitch,
      timeS,
      reducedMotion,
      ghost,
      outResult,
    );
  }

  const camTs0 = numOrNaN(camPos.ts0);
  const camS = numOrNaN(camPos.s);
  const camU = Number.isFinite(camPos.u) ? camPos.u : 0;
  const camH = Number.isFinite(camPos.h) ? camPos.h : 0;
  const gPos = ghost.pos;
  const gTs0 = numOrNaN(gPos.ts0);
  const gS = numOrNaN(gPos.s);
  const gU = numOrNaN(gPos.u);
  const gH = numOrNaN(gPos.h);
  const gYaw = numOrNaN(ghost.yaw);
  const gRoll = numOrNaN(ghost.roll);
  const gSpeed = numOrNaN(ghost.speedMps);
  const gBoost = ghost.boostActive ? 1 : 0;
  const modeCode = ghost.mode === 'champion' ? 1 : 0;
  const rmFlag = reducedMotion ? 1 : 0;

  const trail = Array.isArray(ghost.trail) ? ghost.trail : [];
  const inBuf = kernel.trailInF64;
  let count = 0;

  if (trail.length <= MAX_GHOST_CHUNK_NODES) {
    let slot = 0;
    for (let i = 0; i < trail.length; i++) {
      const node = trail[i];
      if (!node?.pos) continue;
      const p = node.pos;
      const off = slot * GHOST_TRAIL_IN_STRIDE;
      inBuf[off] = numOrNaN(p.ts0);
      inBuf[off + 1] = numOrNaN(p.s);
      inBuf[off + 2] = numOrNaN(p.u);
      inBuf[off + 3] = numOrNaN(p.h);
      inBuf[off + 4] = numOrNaN(node.age01);
      inBuf[off + 5] = node.boostActive ? 1 : 0;
      inBuf[off + 6] = i;
      slot++;
    }
    count = kernel.exports.pack_ghost_single(
      slot,
      gTs0,
      gS,
      gU,
      gH,
      gYaw,
      gRoll,
      gSpeed,
      gBoost,
      modeCode,
      camTs0,
      camS,
      camU,
      camH,
      numOrNaN(camYaw),
      numOrNaN(camPitch),
      numOrNaN(timeS),
      rmFlag,
      circM,
      radiusM,
      TILE_BASE_M,
    );
  } else {
    kernel.exports.begin_ghost_pack(gTs0, gS, gU);
    let packedTrail = 0;
    let i = 0;
    while (i < trail.length && packedTrail < MAX_GHOST_TRAIL_POINTS) {
      let slot = 0;
      while (i < trail.length && slot < MAX_GHOST_CHUNK_NODES) {
        const node = trail[i];
        if (node?.pos) {
          const p = node.pos;
          const off = slot * GHOST_TRAIL_IN_STRIDE;
          inBuf[off] = numOrNaN(p.ts0);
          inBuf[off + 1] = numOrNaN(p.s);
          inBuf[off + 2] = numOrNaN(p.u);
          inBuf[off + 3] = numOrNaN(p.h);
          inBuf[off + 4] = numOrNaN(node.age01);
          inBuf[off + 5] = node.boostActive ? 1 : 0;
          inBuf[off + 6] = i;
          slot++;
        }
        i++;
      }
      if (slot > 0) {
        packedTrail = kernel.exports.pack_ghost_trail_chunk(
          slot,
          camTs0,
          camS,
          camU,
          camH,
          circM,
          radiusM,
          TILE_BASE_M,
        );
      }
    }
    count = kernel.exports.finish_ghost_pack(
      gTs0,
      gS,
      gU,
      gH,
      gYaw,
      gRoll,
      gSpeed,
      gBoost,
      modeCode,
      camTs0,
      camS,
      camU,
      camH,
      numOrNaN(camYaw),
      numOrNaN(camPitch),
      numOrNaN(timeS),
      rmFlag,
      circM,
      radiusM,
      TILE_BASE_M,
    );
  }

  if (count === 0) {
    outResult.instanceCount = 0;
    return outResult;
  }
  const src = kernel.uniformOutF32;
  const floats = (GHOST_HEADER_VEC4S + count * GHOST_ITEM_VEC4S) * 4;
  for (let k = 0; k < floats; k++) outUniforms[k] = src[k] ?? 0;
  outResult.instanceCount = count;
  return outResult;
}

/**
 * Flat-SoA variant of {@link packGhostInto} reading `7`-float64-stride trail records
 * `[ts0, s, u, h, age01, boostFlag, origIdx]` directly into the WASM kernel (or pure-TS fallback).
 */
export function packGhostSoAInto(
  outUniforms: Float32Array,
  scratch: GhostPackScratch,
  ring: Readonly<RingSpec>,
  camPos: Readonly<RingPos>,
  camYaw: number,
  camPitch: number,
  timeS: number,
  reducedMotion: boolean,
  ghost: Omit<GhostRenderInput, 'trail'> | null | undefined,
  trailSoA: Float64Array,
  trailCount: number,
  outResult: PackedGhostResult,
): PackedGhostResult {
  if (!outUniforms || !scratch || !ring || !camPos || !ghost?.pos) {
    outResult.instanceCount = 0;
    return outResult;
  }
  const total = Math.max(
    0,
    Math.min(trailCount | 0, (trailSoA.length / GHOST_TRAIL_IN_STRIDE) | 0),
  );
  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1e6;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 1e5;
  const kernel = getGhostKernel();

  if (
    kernel !== null &&
    circM / (2 * radiusM) <= GHOST_TRIG_FAST_RANGE &&
    isWithinGhostTrigFastRange(camYaw) &&
    isWithinGhostTrigFastRange(camPitch) &&
    isWithinGhostTrigFastRange(ghost.yaw)
  ) {
    const camTs0 = numOrNaN(camPos.ts0);
    const camS = numOrNaN(camPos.s);
    const camU = Number.isFinite(camPos.u) ? camPos.u : 0;
    const camH = Number.isFinite(camPos.h) ? camPos.h : 0;
    const gPos = ghost.pos;
    const gTs0 = numOrNaN(gPos.ts0);
    const gS = numOrNaN(gPos.s);
    const gU = numOrNaN(gPos.u);
    const gH = numOrNaN(gPos.h);
    const gYaw = numOrNaN(ghost.yaw);
    const gRoll = numOrNaN(ghost.roll);
    const gSpeed = numOrNaN(ghost.speedMps);
    const gBoost = ghost.boostActive ? 1 : 0;
    const modeCode = ghost.mode === 'champion' ? 1 : 0;
    const rmFlag = reducedMotion ? 1 : 0;
    const inBuf = kernel.trailInF64;

    let count = 0;
    if (total <= MAX_GHOST_CHUNK_NODES) {
      if (total > 0) inBuf.set(trailSoA.subarray(0, total * GHOST_TRAIL_IN_STRIDE));
      count = kernel.exports.pack_ghost_single(
        total,
        gTs0,
        gS,
        gU,
        gH,
        gYaw,
        gRoll,
        gSpeed,
        gBoost,
        modeCode,
        camTs0,
        camS,
        camU,
        camH,
        numOrNaN(camYaw),
        numOrNaN(camPitch),
        numOrNaN(timeS),
        rmFlag,
        circM,
        radiusM,
        TILE_BASE_M,
      );
    } else {
      kernel.exports.begin_ghost_pack(gTs0, gS, gU);
      let packedTrail = 0;
      for (
        let base = 0;
        base < total && packedTrail < MAX_GHOST_TRAIL_POINTS;
        base += MAX_GHOST_CHUNK_NODES
      ) {
        const chunk = Math.min(MAX_GHOST_CHUNK_NODES, total - base);
        inBuf.set(
          trailSoA.subarray(base * GHOST_TRAIL_IN_STRIDE, (base + chunk) * GHOST_TRAIL_IN_STRIDE),
        );
        packedTrail = kernel.exports.pack_ghost_trail_chunk(
          chunk,
          camTs0,
          camS,
          camU,
          camH,
          circM,
          radiusM,
          TILE_BASE_M,
        );
      }
      count = kernel.exports.finish_ghost_pack(
        gTs0,
        gS,
        gU,
        gH,
        gYaw,
        gRoll,
        gSpeed,
        gBoost,
        modeCode,
        camTs0,
        camS,
        camU,
        camH,
        numOrNaN(camYaw),
        numOrNaN(camPitch),
        numOrNaN(timeS),
        rmFlag,
        circM,
        radiusM,
        TILE_BASE_M,
      );
    }
    if (count === 0) {
      outResult.instanceCount = 0;
      return outResult;
    }
    const src = kernel.uniformOutF32;
    const floats = (GHOST_HEADER_VEC4S + count * GHOST_ITEM_VEC4S) * 4;
    for (let k = 0; k < floats; k++) outUniforms[k] = src[k] ?? 0;
    outResult.instanceCount = count;
    return outResult;
  }

  // Pure-TS fallback for SoA
  const nodes: GhostTrailNodeInput[] = new Array(total);
  for (let i = 0; i < total; i++) {
    const off = i * GHOST_TRAIL_IN_STRIDE;
    const rawAge = trailSoA[off + 4];
    nodes[i] = {
      pos: {
        ts0: trailSoA[off] ?? Number.NaN,
        s: trailSoA[off + 1] ?? Number.NaN,
        u: trailSoA[off + 2] ?? Number.NaN,
        h: trailSoA[off + 3] ?? Number.NaN,
      },
      age01: rawAge,
      boostActive: (trailSoA[off + 5] ?? 0) !== 0,
    };
  }
  return packGhostIntoTs(
    outUniforms,
    scratch,
    ring,
    camPos,
    camYaw,
    camPitch,
    timeS,
    reducedMotion,
    { ...ghost, trail: nodes },
    outResult,
  );
}
