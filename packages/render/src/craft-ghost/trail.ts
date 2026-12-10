// Deterministic ghost-craft ribbon trail & holographic beacon packing for CraftGhostPass
// (`?flags=craft-ghost`, Refs #331, #1115).
import { deltaPosS, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { cylinderCamRelPos } from '../wgsl/index.ts';

/** Canonical URL flag gating craft ghost replay & holographic beacon (`?flags=craft-ghost`). */
export const CRAFT_GHOST_FLAG = 'craft-ghost';

/** Runs right after boost gates (`332`) and strictly before resolve (`800`). */
export const CRAFT_GHOST_PASS_ORDER = PASS_ORDER.clouds + 24;
/** Hue-preserving linear HDR output ceiling matching `GG_MAX_HDR` in `ghost.wgsl`. */
export const CRAFT_GHOST_MAX_HDR = 2.6;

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

function floorMod(value: number, period: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(period) || period <= 0) return 0;
  const r = ((value % period) + period) % period;
  return r === 0 ? 0 : r;
}

/**
 * Overflow-safe wrapped along-ring delta `to - from` in `[-circM/2, circM/2]`.
 * Uses exact `deltaPosS` on canonical tile-quantised rings and falls back cleanly to modular
 * `TILE_BASE_M` arithmetic on non-quantised cylinder circumferences or extreme `ts0` values.
 */
export function safeGhostDeltaS(
  from: Pick<RingPos, 'ts0' | 's'>,
  to: Pick<RingPos, 'ts0' | 's'>,
  circM: number,
): number {
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(from.ts0) ||
    !Number.isFinite(from.s) ||
    !Number.isFinite(to.ts0) ||
    !Number.isFinite(to.s)
  ) {
    return Number.NaN;
  }
  const tilesPerCirc = circM / TILE_BASE_M;
  if (
    Number.isFinite(tilesPerCirc) &&
    tilesPerCirc > 0 &&
    Math.abs(tilesPerCirc - Math.round(tilesPerCirc)) < 1e-6
  ) {
    try {
      const exact = deltaPosS(
        { ts0: from.ts0, s: from.s, u: 0, h: 0 },
        { ts0: to.ts0, s: to.s, u: 0, h: 0 },
        circM,
      );
      if (Number.isFinite(exact)) return exact === 0 ? 0 : exact;
    } catch {
      // Fall through to modular fallback on edge inputs.
    }
  }
  const tFrom = floorMod(from.ts0, tilesPerCirc);
  const tTo = floorMod(to.ts0, tilesPerCirc);
  const dsTiles = (tTo - tFrom) * TILE_BASE_M;
  const sFrom = floorMod(from.s, circM);
  const sTo = floorMod(to.s, circM);
  let d = floorMod(dsTiles + (sTo - sFrom), circM);
  if (d > circM * 0.5) d -= circM;
  return d === 0 ? 0 : d;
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
    const ds = safeGhostDeltaS(camPos, node.pos, circM);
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
    const tDs = safeGhostDeltaS(node.pos, prevPos, circM);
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
    const ds = safeGhostDeltaS(camPos, ghost.pos, circM);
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
  const animTime = reducedMotion ? 0 : floorMod(safeTime, 3_600);
  const cosY = Math.cos(safeYaw);
  const sinY = Math.sin(safeYaw);
  const cosP = Math.cos(safePitch);
  const sinP = Math.sin(safePitch);

  writeNormBasis(-sinY, cosY, 0, 0, 1, 0, outUniforms, 0, animTime);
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
