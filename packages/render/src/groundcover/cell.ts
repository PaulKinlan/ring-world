// Pure TypeScript mirror of ground cover world-anchored cell hashing, density/clumping,
// habitat filtering, outer-25% distance fade, and ring/frustum grid framing.
//
// All hash arithmetic uses exact 32-bit unsigned integer ops (`Math.imul` / `>>> 0`) so
// CPU tests and groundcover.wgsl agree bit-for-bit on every cell coordinate.
import {
  CIRC_QUANTUM_M,
  floorMod,
  type Quality,
  type RingPos,
  TILE_BASE_M,
  wrapTs,
} from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import {
  CELL_WASM_BATCH_CAP,
  FRAME_WASM_BATCH_CAP,
  getGroundcoverCellWasmRuntime,
} from './wasm/runtime.ts';

/** World-anchored cell spacing in metres (`0.5 m` per cell -> `40,000 cells/ha`). */
export const CELL_SIZE_M = 0.5;
/** Cells along one edge of a level-0 terrain tile (`64 m / 0.5 m = 128`). */
export const CELLS_PER_TILE_EDGE = TILE_BASE_M / CELL_SIZE_M;
/** Cells per hectare (`10,000 m² / 0.25 m² = 40,000`). */
export const CELLS_PER_HA = 10_000 / (CELL_SIZE_M * CELL_SIZE_M);
/** Exact along-ring periodic wrap count (`CIRC_QUANTUM_M / 0.5 m = 524,288` cells). */
export const CELL_WRAP_COUNT = CIRC_QUANTUM_M / CELL_SIZE_M;
/** Cross-ring u integer hash wrap (`2^24` cells = `8,388,608 m`, exact multiple of 16 for clump noise). */
export const CELL_WRAP_U_COUNT = 1 << 24;
/** Side of the 5x5 level-0 tile lookup window around the camera (covers `>= 128 m` in every dir). */
export const TILE_WINDOW_SIDE = 5;
export const TILE_WINDOW_HALF = (TILE_WINDOW_SIDE - 1) / 2;
export const TILE_WINDOW_COUNT = TILE_WINDOW_SIDE * TILE_WINDOW_SIDE;

/** Ground cover draw radius by quality tier (metres). */
export const GROUNDCOVER_RANGE_M: Record<Quality, number> = {
  low: 30,
  high: 90,
};

/** Blades begin fading at `0.75 * maxRangeM` and reach 0 at `maxRangeM` (outer 25%). */
export const FADE_START_FRACTION = 0.75;

/** Ground cover disables above this flying speed (metres per second). */
export const MAX_GROUNDCOVER_SPEED_MPS = 50;

/** Angular slack (radians) added to each half field of view before culling. */
export const FRUSTUM_MARGIN_RAD = 0.08;
/**
 * Lateral slack (metres) outside the view cone inside which clumps are still kept, so a blade
 * that leans into view from a root just off screen is drawn. Matches `CONE_MARGIN_M` in scatter.wgsl.
 */
export const CONE_MARGIN_M = 0.75;

/**
 * The three wind terms of groundcover.wgsl: `sin/cos(rate * t + kS * s + kU * u)`.
 * `s` and `u` are world metres, so the shader needs a phase for the floating origin
 * (`computeWindPhasesInto`). Each `kS` is a whole number of cycles per `CIRC_QUANTUM_M`,
 * which every circumference is a multiple of, so the pattern has no seam at `s = 0`.
 * Matches `WIND_KS` / `WIND_KU` in groundcover.wgsl (cell.test.ts compares them).
 */
export const WIND_TERMS: readonly { rate: number; kS: number; kU: number }[] = [
  { rate: 1, kS: (7927 * 2 * Math.PI) / CIRC_QUANTUM_M, kU: 0.11 },
  { rate: 2, kS: (20026 * 2 * Math.PI) / CIRC_QUANTUM_M, kU: 0.31 },
  { rate: 4, kS: (52152 * 2 * Math.PI) / CIRC_QUANTUM_M, kU: -0.9 },
];

export interface GroundCoverCellSample {
  readonly cellS: number;
  readonly cellU: number;
  readonly jitterS: number;
  readonly jitterU: number;
  readonly worldS: number;
  readonly worldU: number;
  readonly spawnDraw: number;
  readonly effectiveDensity: number;
  readonly clumpWeight: number;
  readonly heightU: number;
  readonly angleRad: number;
  readonly tintU: number;
  readonly speciesPickU: number;
  readonly fade: number;
  readonly visible: boolean;
}

export interface GridFrame {
  /** Whether drawing should proceed (false if speed > 50 m/s or disabled). */
  enabled: boolean;
  maxRangeM: number;
  fadeStartM: number;
  /** Level-0 tile corner `(tableTileTs0, tableTileTu)` of the 3x3 lookup table. */
  tableTileTs0: number;
  tableTileTu: number;
  /** Offset of `(tableTileTs0, tableTileTu)` from the floating origin, metres. */
  tableOriginDs: number;
  tableOriginDu: number;
  /** Wrapped world cell index of `(tableTileTs0 * 128)` for deterministic hashing. */
  tableWrapCellS: number;
  /** Wrapped u cell index of `(tableTileTu * 128)`. */
  tableWrapCellU: number;
  /** Camera position in metres relative to the floating origin (`s, u`). */
  camDs: number;
  camDu: number;
  /** Inclusive-exclusive cell bounds `[minCellS, maxCellS)` relative to the 3x3 table corner. */
  minRelCellS: number;
  maxRelCellS: number;
  minRelCellU: number;
  maxRelCellU: number;
  cols: number;
  rows: number;
  instanceCount: number;
  /**
   * Cosine of the half-angle, about the camera yaw, of the horizontal directions the pitched
   * view frustum can see; `-1` when it sees every direction (looking straight down or up).
   */
  coneCos: number;
}

export function createGridFrame(): GridFrame {
  return {
    enabled: false,
    maxRangeM: GROUNDCOVER_RANGE_M.low,
    fadeStartM: GROUNDCOVER_RANGE_M.low * FADE_START_FRACTION,
    tableTileTs0: 0,
    tableTileTu: 0,
    tableOriginDs: 0,
    tableOriginDu: 0,
    tableWrapCellS: 0,
    tableWrapCellU: 0,
    camDs: 0,
    camDu: 0,
    minRelCellS: 0,
    maxRelCellS: 0,
    minRelCellU: 0,
    maxRelCellU: 0,
    cols: 0,
    rows: 0,
    instanceCount: 0,
    coneCos: -1,
  };
}

/** 32-bit integer finalizer matching WGSL `hashU32`. */
export function hashU32(xIn: number): number {
  let x = xIn >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x >>> 0;
}

/** Deterministic 2D integer cell hash matching WGSL `hashCell2D`. */
export function hashCell2D(cs: number, cu: number, salt: number): number {
  const hs = Math.imul(cs | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cu | 0, 0x85ebca77) >>> 0;
  const hs2 = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashU32((hs ^ hu ^ hs2) >>> 0);
}

/** Maps a 32-bit unsigned integer into `[0, 1)` matching WGSL `hashToUnit`. */
export function hashToUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Smooth spatial macro-noise on integer world cell coordinates `(cs, cu)` at ~8 m patch scale.
 * Returns a symmetrically centered value in `[0, 1)` (mean `0.5`) matching WGSL `cellClumpNoise`.
 */
export function cellClumpNoise(cs: number, cu: number): number {
  // Coarse lattice = 16 cells (= 8 m), wraps cleanly mod CELL_WRAP_COUNT/16 and CELL_WRAP_U_COUNT/16.
  const wrapSCount = CELL_WRAP_COUNT / 16;
  const wrapUCount = CELL_WRAP_U_COUNT / 16;
  const wcs = floorMod(cs, CELL_WRAP_COUNT);
  const wcu = floorMod(cu, CELL_WRAP_U_COUNT);
  const ls = Math.floor(wcs / 16);
  const lu = Math.floor(wcu / 16);
  const fx = (wcs - ls * 16) / 16;
  const fy = (wcu - lu * 16) / 16;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const ws0 = floorMod(ls, wrapSCount);
  const ws1 = floorMod(ls + 1, wrapSCount);
  const wu0 = floorMod(lu, wrapUCount);
  const wu1 = floorMod(lu + 1, wrapUCount);
  const n00 = hashToUnit(hashCell2D(ws0, wu0, 71));
  const n10 = hashToUnit(hashCell2D(ws1, wu0, 71));
  const n01 = hashToUnit(hashCell2D(ws0, wu1, 71));
  const n11 = hashToUnit(hashCell2D(ws1, wu1, 71));
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/**
 * Size fade factor in `[0, 1]`: `1` inside `0.75 * maxRangeM`, smoothstep to `0` at `maxRangeM`.
 */
export function computeFadeFactor(distM: number, maxRangeM: number): number {
  if (!Number.isFinite(distM) || !Number.isFinite(maxRangeM) || maxRangeM <= 0) return 0;
  if (distM <= 0) return 1;
  if (distM >= maxRangeM) return 0;
  const fadeStart = maxRangeM * FADE_START_FRACTION;
  if (distM <= fadeStart) return 1;
  return 1 - smoothstep(fadeStart, maxRangeM, distM);
}

/**
 * Mean-preserving clumped occupancy probability for a cell given species `densityPerHa`
 * and `clumping` in `[0, 1]`. Guarantees expectation equals `densityPerHa / CELLS_PER_HA`.
 */
export function effectiveCellDensity(
  densityPerHa: number,
  clumping: number,
  clumpNoise01: number,
): number {
  if (!Number.isFinite(densityPerHa)) return 0;
  const baseP = Math.max(0, Math.min(1, densityPerHa / CELLS_PER_HA));
  if (baseP <= 0 || baseP >= 1) return baseP;
  const safeClump = Number.isFinite(clumping) ? Math.max(0, Math.min(1, clumping)) : 0;
  const safeNoise = Number.isFinite(clumpNoise01) ? clumpNoise01 : 0.5;
  const maxAmp = Math.min(0.85, (1 - baseP) / baseP);
  const amp = safeClump * maxAmp;
  const u = safeNoise * 2 - 1; // symmetric in [-1, 1], mean 0
  return Math.max(0, Math.min(1, baseP * (1 + amp * u)));
}

/** Clumping amplitude of one species, as used by `effectiveCellDensity` and scatter.wgsl. */
export function clumpAmplitude(densityPerHa: number, clumping: number): number {
  if (!Number.isFinite(densityPerHa) || !Number.isFinite(clumping)) return 0;
  const baseP = Math.max(0, Math.min(1, densityPerHa / CELLS_PER_HA));
  if (baseP <= 0 || baseP >= 1) return 0;
  return Math.max(0, Math.min(1, clumping)) * Math.min(0.85, (1 - baseP) / baseP);
}

/**
 * Upper bound on `effectiveCellDensity` over a set of species, given the largest base
 * probability and the smallest and largest clumping amplitude among them. Where the clump
 * noise is below its mean, a larger amplitude lowers the density, so the bound there uses
 * the smallest amplitude. Matches the early rejection in scatter.wgsl.
 */
export function clumpDensityUpperBound(
  maxBaseP: number,
  minAmp: number,
  maxAmp: number,
  clumpNoise01: number,
): number {
  const u = clumpNoise01 * 2 - 1;
  const amp = u > 0 ? maxAmp : minAmp;
  return Math.max(0, Math.min(1, maxBaseP * (1 + amp * u)));
}

/**
 * Height inside one terrain quad at `(bx, by)` in `[0, 1]`, on the same two triangles the
 * terrain mesh draws (terrain/mesh.ts splits every quad along `v00 - v11`).
 * Matches `triangleLerp` in scatter.wgsl.
 */
export function triangleLerp(
  v00: number,
  v10: number,
  v01: number,
  v11: number,
  bx: number,
  by: number,
): number {
  return bx >= by
    ? v00 + (v10 - v00) * bx + (v11 - v10) * by
    : v00 + (v01 - v00) * by + (v11 - v01) * bx;
}

/**
 * Half-angle (radians, about the camera yaw) of the horizontal directions of every ray in
 * the pitched view frustum, with `FRUSTUM_MARGIN_RAD` of slack. Below `PI / 2` unless the
 * frustum contains the vertical direction, when every direction is visible and it is `PI`.
 *
 * Along a side edge the forward component is linear in the vertical screen coordinate, so
 * the widest direction is at a corner: `atan2(tanHalfH, cos(pitch) - tanHalfV * |sin(pitch)|)`.
 */
export function frustumAzimuthHalfAngle(pitch: number, fovRad: number, aspect: number): number {
  const halfFov = Math.max(0.1, fovRad) * 0.5;
  const halfV = Math.min(Math.PI * 0.49, halfFov + FRUSTUM_MARGIN_RAD);
  const halfH = Math.min(
    Math.PI * 0.49,
    Math.atan(Math.tan(Math.min(Math.PI * 0.49, halfFov)) * Math.max(0.25, aspect)) +
      FRUSTUM_MARGIN_RAD,
  );
  const minFwd = Math.cos(pitch) - Math.tan(halfV) * Math.abs(Math.sin(pitch));
  if (minFwd <= 0.02) return Math.PI;
  return Math.atan2(Math.tan(halfH), minFwd);
}

/**
 * Whether a point at horizontal offset `(toS, toU)` from the camera is further than
 * `CONE_MARGIN_M` outside the view cone. Matches the cone test in scatter.wgsl.
 */
export function outsideViewCone(
  toS: number,
  toU: number,
  fwdS: number,
  fwdU: number,
  coneCos: number,
): boolean {
  if (coneCos <= -1) return false;
  const fwd = toS * fwdS + toU * fwdU;
  const lat = Math.sqrt(Math.max(0, toS * toS + toU * toU - fwd * fwd));
  const coneSin = Math.sqrt(Math.max(0, 1 - coneCos * coneCos));
  return lat * coneCos - fwd * coneSin > CONE_MARGIN_M;
}

/**
 * Writes the three wind phases for this frame into `out[offset .. offset + 3)`: the time
 * term plus the floating origin's own position, so that
 * `phase + kS * (s - origin.s) + kU * (u - origin.u)` is the same for a blade whichever
 * origin the frame uses. Computed in doubles, then reduced to `[0, 2 PI)`.
 */
export function computeWindPhasesInto(
  timeS: number,
  originAbsS: number,
  originU: number,
  out: Float32Array | Float64Array,
  offset = 0,
): void {
  const tau = Math.PI * 2;
  const s = floorMod(originAbsS, CIRC_QUANTUM_M);
  for (let i = 0; i < WIND_TERMS.length; i++) {
    const t = WIND_TERMS[i] as { rate: number; kS: number; kU: number };
    out[offset + i] = floorMod(t.rate * timeS + t.kS * s + t.kU * originU, tau);
  }
}

/** Wraps an arbitrary world cell coordinate along `s` into `[0, CELL_WRAP_COUNT)`. */
export function wrapWorldCellS(ts0: number, sOffsetM: number): number {
  const qTiles = CIRC_QUANTUM_M / TILE_BASE_M; // 4096
  const tilePart = floorMod(ts0, qTiles) * CELLS_PER_TILE_EDGE;
  const localCell = Math.floor(sOffsetM / CELL_SIZE_M);
  return floorMod(tilePart + localCell, CELL_WRAP_COUNT);
}

/** Evaluates a single world-anchored cell deterministically using the exact GPU formulas. */
export function evalCellSample(params: {
  wrapCellS: number;
  cellU: number;
  tableWrapCellS?: number;
  relCellS?: number;
  relCellU?: number;
  camDs: number;
  camDu: number;
  tableOriginDs: number;
  tableOriginDu: number;
  maxRangeM: number;
  densityPerHa: number;
  clumping: number;
  slopeTan: number;
  slopeMaxDeg: number;
  heightM: number;
  altitudeMinM: number;
  altitudeMaxM: number;
  materialAllowed: boolean;
}): GroundCoverCellSample {
  const cs = floorMod(params.wrapCellS, CELL_WRAP_COUNT);
  const cu = floorMod(params.cellU, CELL_WRAP_U_COUNT);
  const jx = hashToUnit(hashCell2D(cs, cu, 11));
  const jy = hashToUnit(hashCell2D(cs, cu, 23));
  const spawnDraw = hashToUnit(hashCell2D(cs, cu, 37));
  const heightU = hashToUnit(hashCell2D(cs, cu, 53));
  const angleRad = hashToUnit(hashCell2D(cs, cu, 67)) * Math.PI * 2;
  const tintU = hashToUnit(hashCell2D(cs, cu, 83));
  const speciesPickU = hashToUnit(hashCell2D(cs, cu, 97));

  const clump = cellClumpNoise(cs, cu);
  const effDensity = effectiveCellDensity(params.densityPerHa, params.clumping, clump);

  const relS = params.relCellS ?? cs - (params.tableWrapCellS ?? cs);
  const relU = params.relCellU ?? 0;
  const worldS = params.tableOriginDs + (relS + jx) * CELL_SIZE_M;
  const worldU = params.tableOriginDu + (relU + jy) * CELL_SIZE_M;
  const dx = worldS - params.camDs;
  const dy = worldU - params.camDu;
  const distSq = dx * dx + dy * dy;
  const distM = Number.isFinite(distSq) ? Math.sqrt(distSq) : Math.hypot(dx, dy);
  const fade = computeFadeFactor(distM, params.maxRangeM);

  const maxSlopeTan = Math.tan((params.slopeMaxDeg * Math.PI) / 180);
  const habitatOk =
    params.materialAllowed &&
    params.slopeTan <= maxSlopeTan &&
    params.heightM >= params.altitudeMinM &&
    params.heightM <= params.altitudeMaxM;

  const visible = habitatOk && fade > 0 && spawnDraw < effDensity;

  return {
    cellS: cs,
    cellU: cu,
    jitterS: jx,
    jitterU: jy,
    worldS,
    worldU,
    spawnDraw,
    effectiveDensity: effDensity,
    clumpWeight: clump,
    heightU,
    angleRad,
    tintU,
    speciesPickU,
    fade,
    visible,
  };
}

function normAngleSigned(a: number): number {
  let x = a % (Math.PI * 2);
  if (x > Math.PI) x -= Math.PI * 2;
  if (x <= -Math.PI) x += Math.PI * 2;
  return x;
}

interface SectorBoundsScratch {
  minOffsetS: number;
  maxOffsetS: number;
  minOffsetU: number;
  maxOffsetU: number;
  coneCos: number;
}

const sectorScratch: SectorBoundsScratch = {
  minOffsetS: 0,
  maxOffsetS: 0,
  minOffsetU: 0,
  maxOffsetU: 0,
  coneCos: -1,
};

function computeFrustumSectorBounds(
  yaw: number,
  pitch: number,
  fovRad: number,
  aspect: number,
  maxRangeM: number,
  out: SectorBoundsScratch,
): void {
  const halfAz = frustumAzimuthHalfAngle(pitch, fovRad, aspect);
  let minOffsetS = -maxRangeM;
  let maxOffsetS = maxRangeM;
  let minOffsetU = -maxRangeM;
  let maxOffsetU = maxRangeM;
  let coneCos = -1;

  if (halfAz < Math.PI * 0.5) {
    coneCos = Math.cos(halfAz);
    const aMin = yaw - halfAz;
    const aMax = yaw + halfAz;
    const c1 = Math.cos(aMin) * maxRangeM;
    const s1 = Math.sin(aMin) * maxRangeM;
    const c2 = Math.cos(aMax) * maxRangeM;
    const s2 = Math.sin(aMax) * maxRangeM;

    minOffsetS = Math.min(0, c1, c2);
    maxOffsetS = Math.max(0, c1, c2);
    minOffsetU = Math.min(0, s1, s2);
    maxOffsetU = Math.max(0, s1, s2);

    if (Math.abs(normAngleSigned(yaw - 0)) <= halfAz) maxOffsetS = maxRangeM;
    if (Math.abs(normAngleSigned(yaw - Math.PI)) <= halfAz) minOffsetS = -maxRangeM;
    if (Math.abs(normAngleSigned(yaw - Math.PI * 0.5)) <= halfAz) maxOffsetU = maxRangeM;
    if (Math.abs(normAngleSigned(yaw + Math.PI * 0.5)) <= halfAz) minOffsetU = -maxRangeM;

    minOffsetS = Math.max(-maxRangeM, minOffsetS - CONE_MARGIN_M);
    maxOffsetS = Math.min(maxRangeM, maxOffsetS + CONE_MARGIN_M);
    minOffsetU = Math.max(-maxRangeM, minOffsetU - CONE_MARGIN_M);
    maxOffsetU = Math.min(maxRangeM, maxOffsetU + CONE_MARGIN_M);
  }

  out.minOffsetS = minOffsetS;
  out.maxOffsetS = maxOffsetS;
  out.minOffsetU = minOffsetU;
  out.maxOffsetU = maxOffsetU;
  out.coneCos = coneCos;
}

/**
 * Computes the camera-anchored 3x3 level-0 tile table framing and visible cell bounds into `out`
 * with zero heap allocation.
 */
export function computeGridFrameInto(
  cam: RingPos,
  origin: { absS: number; u: number },
  circumferenceM: number,
  yaw: number,
  pitch: number,
  fovRad: number,
  aspect: number,
  quality: Quality,
  speedMps: number,
  enabledOverride: boolean,
  out: GridFrame,
): GridFrame {
  const maxRangeM = GROUNDCOVER_RANGE_M[quality];
  out.maxRangeM = maxRangeM;
  out.fadeStartM = maxRangeM * FADE_START_FRACTION;

  if (
    !enabledOverride ||
    !Number.isFinite(speedMps) ||
    speedMps > MAX_GROUNDCOVER_SPEED_MPS ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(origin.absS) ||
    !Number.isFinite(origin.u) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch) ||
    !Number.isFinite(fovRad) ||
    !Number.isFinite(aspect)
  ) {
    out.enabled = false;
    out.cols = 0;
    out.rows = 0;
    out.instanceCount = 0;
    return out;
  }

  // Locate the level-0 tile containing the camera, then center a TILE_WINDOW_SIDE window around it.
  const camTileCarry = Math.floor(cam.s / TILE_BASE_M);
  const camTileTs0 = wrapTs(cam.ts0 + camTileCarry, 0, circumferenceM);
  const camTileTu = Math.floor(cam.u / TILE_BASE_M);
  const localInTileS = cam.s - camTileCarry * TILE_BASE_M;

  const tableTileTs0 = wrapTs(camTileTs0 - TILE_WINDOW_HALF, 0, circumferenceM);
  const tableTileTu = camTileTu - TILE_WINDOW_HALF;

  const origX = floorMod(origin.absS, circumferenceM);
  const origTs0 = Math.floor(origX / TILE_BASE_M);
  const origS = origX - origTs0 * TILE_BASE_M;

  const tableOriginDs = deltaAlong(origTs0, origS, tableTileTs0, 0, circumferenceM);
  const tableOriginDu = tableTileTu * TILE_BASE_M - origin.u;

  // Camera position relative to the floating origin (`origin`), metres.
  const camDs = tableOriginDs + TILE_WINDOW_HALF * TILE_BASE_M + localInTileS;
  const camDu = cam.u - origin.u;

  // Camera position relative to the tile window corner, in cell units.
  const camRelCellS = TILE_WINDOW_HALF * CELLS_PER_TILE_EDGE + localInTileS / CELL_SIZE_M;
  const camRelCellU = (cam.u - tableTileTu * TILE_BASE_M) / CELL_SIZE_M;

  // Horizontal AABB in metres around the sector of ground the pitched frustum can see inside
  // `maxRangeM`, grown by the cone margin; the whole circle when it can see every direction.
  computeFrustumSectorBounds(yaw, pitch, fovRad, aspect, maxRangeM, sectorScratch);

  // Clamp strictly inside the TILE_WINDOW_SIDE^2 level-0 tile table so lookup is always in bounds.
  const maxTableCell = TILE_WINDOW_SIDE * CELLS_PER_TILE_EDGE; // 640
  const minRelCellS = Math.max(
    0,
    Math.floor(camRelCellS + sectorScratch.minOffsetS / CELL_SIZE_M) - 1,
  );
  const maxRelCellS = Math.min(
    maxTableCell,
    Math.ceil(camRelCellS + sectorScratch.maxOffsetS / CELL_SIZE_M) + 1,
  );
  const minRelCellU = Math.max(
    0,
    Math.floor(camRelCellU + sectorScratch.minOffsetU / CELL_SIZE_M) - 1,
  );
  const maxRelCellU = Math.min(
    maxTableCell,
    Math.ceil(camRelCellU + sectorScratch.maxOffsetU / CELL_SIZE_M) + 1,
  );

  const cols = Math.max(0, maxRelCellS - minRelCellS);
  const rows = Math.max(0, maxRelCellU - minRelCellU);

  out.enabled = cols > 0 && rows > 0;
  out.tableTileTs0 = tableTileTs0;
  out.tableTileTu = tableTileTu;
  out.tableOriginDs = tableOriginDs;
  out.tableOriginDu = tableOriginDu;
  out.tableWrapCellS = wrapWorldCellS(tableTileTs0, 0);
  out.tableWrapCellU = floorMod(tableTileTu * CELLS_PER_TILE_EDGE, CELL_WRAP_U_COUNT);
  out.camDs = camDs;
  out.camDu = camDu;
  out.minRelCellS = minRelCellS;
  out.maxRelCellS = maxRelCellS;
  out.minRelCellU = minRelCellU;
  out.maxRelCellU = maxRelCellU;
  out.cols = cols;
  out.rows = rows;
  out.instanceCount = cols * rows;
  out.coneCos = sectorScratch.coneCos;
  return out;
}

/** Batch 2D integer cell hashing using `cell-kernel.wasm` with transparent pure-TS fallback. */
export function hashCell2DBatchInto(
  csArr: Float64Array | Int32Array | readonly number[],
  cuArr: Float64Array | Int32Array | readonly number[],
  salt: number,
  count: number,
  out: Uint32Array,
  wrapCoords = false,
): Uint32Array {
  const safeCount = Math.max(0, Math.min(count, csArr.length, cuArr.length, out.length));
  const rt = safeCount > 0 ? getGroundcoverCellWasmRuntime() : null;
  if (rt !== null) {
    const wrapFlag = wrapCoords ? 1 : 0;
    const salt32 = salt >>> 0;
    for (let base = 0; base < safeCount; base += CELL_WASM_BATCH_CAP) {
      const n = Math.min(CELL_WASM_BATCH_CAP, safeCount - base);
      for (let i = 0; i < n; i++) {
        rt.inCs[i] = csArr[base + i] ?? 0;
        rt.inCu[i] = cuArr[base + i] ?? 0;
      }
      rt.exports.hashBatch(n, salt32, wrapFlag);
      out.set(rt.outHashU32.subarray(0, n), base);
    }
    return out;
  }

  for (let i = 0; i < safeCount; i++) {
    const rawCs = csArr[i] ?? 0;
    const rawCu = cuArr[i] ?? 0;
    const cs = wrapCoords ? floorMod(rawCs, CELL_WRAP_COUNT) : rawCs;
    const cu = wrapCoords ? floorMod(rawCu, CELL_WRAP_U_COUNT) : rawCu;
    out[i] = hashCell2D(cs, cu, salt);
  }
  return out;
}

/** Batch view-cone culling using `cell-kernel.wasm` with transparent pure-TS fallback. */
export function outsideViewConeBatchInto(
  toSArr: Float64Array,
  toUArr: Float64Array,
  count: number,
  fwdS: number,
  fwdU: number,
  coneCos: number,
  out: Uint8Array,
): Uint8Array {
  const safeCount = Math.max(0, Math.min(count, toSArr.length, toUArr.length, out.length));
  const rt = safeCount > 0 ? getGroundcoverCellWasmRuntime() : null;
  if (rt !== null) {
    for (let base = 0; base < safeCount; base += CELL_WASM_BATCH_CAP) {
      const n = Math.min(CELL_WASM_BATCH_CAP, safeCount - base);
      rt.inCs.set(toSArr.subarray(base, base + n));
      rt.inCu.set(toUArr.subarray(base, base + n));
      rt.exports.coneBatch(n, fwdS, fwdU, coneCos);
      out.set(rt.outVisible.subarray(0, n), base);
    }
    return out;
  }

  for (let i = 0; i < safeCount; i++) {
    out[i] = outsideViewCone(toSArr[i] ?? 0, toUArr[i] ?? 0, fwdS, fwdU, coneCos) ? 1 : 0;
  }
  return out;
}

/**
 * Batch world-anchored clump noise, effective density, spawn draw, and outer-25% fade
 * via `cell-kernel.wasm` (`0`-ULP identical pure-TS fallback when WASM is unavailable).
 */
export function evalClumpDensityFadeBatchInto(
  csArr: Float64Array,
  cuArr: Float64Array,
  distMArr: Float64Array,
  count: number,
  densityPerHa: number,
  clumping: number,
  maxRangeM: number,
  outClump: Float64Array,
  outEffDensity: Float64Array,
  outSpawnDraw: Float64Array,
  outFade: Float64Array,
): void {
  const safeCount = Math.max(
    0,
    Math.min(
      count,
      csArr.length,
      cuArr.length,
      distMArr.length,
      outClump.length,
      outEffDensity.length,
      outSpawnDraw.length,
      outFade.length,
    ),
  );
  const rt = safeCount > 0 ? getGroundcoverCellWasmRuntime() : null;
  if (rt !== null) {
    for (let base = 0; base < safeCount; base += CELL_WASM_BATCH_CAP) {
      const n = Math.min(CELL_WASM_BATCH_CAP, safeCount - base);
      rt.inCs.set(csArr.subarray(base, base + n));
      rt.inCu.set(cuArr.subarray(base, base + n));
      rt.inRelS.set(distMArr.subarray(base, base + n));
      rt.exports.patchBatch(n, densityPerHa, clumping, maxRangeM);
      outClump.set(rt.outClump.subarray(0, n), base);
      outEffDensity.set(rt.outEffDens.subarray(0, n), base);
      outSpawnDraw.set(rt.outSpawnDraw.subarray(0, n), base);
      outFade.set(rt.outFade.subarray(0, n), base);
    }
    return;
  }

  for (let i = 0; i < safeCount; i++) {
    const cs = floorMod(csArr[i] ?? 0, CELL_WRAP_COUNT);
    const cu = floorMod(cuArr[i] ?? 0, CELL_WRAP_U_COUNT);
    const clump = cellClumpNoise(cs, cu);
    outClump[i] = clump;
    outEffDensity[i] = effectiveCellDensity(densityPerHa, clumping, clump);
    outSpawnDraw[i] = hashToUnit(hashCell2D(cs, cu, 37));
    outFade[i] = computeFadeFactor(distMArr[i] ?? 0, maxRangeM);
  }
}

export interface EvalCellSampleBatchInput {
  readonly count: number;
  readonly wrapCellS: Float64Array;
  readonly cellU: Float64Array;
  readonly relCellS?: Float64Array;
  readonly relCellU?: Float64Array;
  readonly tableWrapCellS?: number;
  readonly slopeTan: Float64Array;
  readonly heightM: Float64Array;
  readonly materialAllowed: Uint8Array;
  readonly camDs: number;
  readonly camDu: number;
  readonly tableOriginDs: number;
  readonly tableOriginDu: number;
  readonly maxRangeM: number;
  readonly densityPerHa: number;
  readonly clumping: number;
  readonly slopeMaxDeg: number;
  readonly altitudeMinM: number;
  readonly altitudeMaxM: number;
}

export interface EvalCellSampleBatchOut {
  readonly cellS: Int32Array;
  readonly cellU: Int32Array;
  readonly jitterS: Float64Array;
  readonly jitterU: Float64Array;
  readonly worldS: Float64Array;
  readonly worldU: Float64Array;
  readonly spawnDraw: Float64Array;
  readonly effectiveDensity: Float64Array;
  readonly clumpWeight: Float64Array;
  readonly heightU: Float64Array;
  readonly angleRad: Float64Array;
  readonly tintU: Float64Array;
  readonly speciesPickU: Float64Array;
  readonly fade: Float64Array;
  readonly visible: Uint8Array;
}

/**
 * Evaluates a batch of `count` ground-cover cell samples in `cell-kernel.wasm` chunks of 2,048
 * with `0`-ULP pure-TS fallback when WASM is unavailable or coordinates exceed `1e140`.
 */
export function evalCellSampleBatchInto(
  input: EvalCellSampleBatchInput,
  out: EvalCellSampleBatchOut,
): void {
  const safeCount = Math.max(0, Math.min(input.count, input.wrapCellS.length, input.cellU.length));
  if (safeCount === 0) return;

  const hasRelS = input.relCellS !== undefined ? 1 : 0;
  const hasRelU = input.relCellU !== undefined ? 1 : 0;
  const tableWrapS = input.tableWrapCellS ?? 0;
  const useTableWrapS = input.tableWrapCellS !== undefined;
  const maxSlopeTan = Math.tan((input.slopeMaxDeg * Math.PI) / 180);

  const canUseWasm =
    Math.abs(input.camDs) < 1e140 &&
    Math.abs(input.camDu) < 1e140 &&
    Math.abs(input.tableOriginDs) < 1e140 &&
    Math.abs(input.tableOriginDu) < 1e140;

  const rt = canUseWasm ? getGroundcoverCellWasmRuntime() : null;
  if (rt !== null) {
    const effectiveHasRelS = hasRelS || !useTableWrapS ? 1 : 0;
    if (!hasRelS && !useTableWrapS) rt.inRelS.fill(0);
    rt.params[0] = tableWrapS;
    rt.params[1] = input.camDs;
    rt.params[2] = input.camDu;
    rt.params[3] = input.tableOriginDs;
    rt.params[4] = input.tableOriginDu;
    rt.params[5] = input.maxRangeM;
    rt.params[6] = input.densityPerHa;
    rt.params[7] = input.clumping;
    rt.params[8] = maxSlopeTan;
    rt.params[9] = input.altitudeMinM;
    rt.params[10] = input.altitudeMaxM;

    for (let base = 0; base < safeCount; base += CELL_WASM_BATCH_CAP) {
      const n = Math.min(CELL_WASM_BATCH_CAP, safeCount - base);
      rt.inCs.set(input.wrapCellS.subarray(base, base + n));
      rt.inCu.set(input.cellU.subarray(base, base + n));
      if (input.relCellS) rt.inRelS.set(input.relCellS.subarray(base, base + n));
      if (input.relCellU) rt.inRelU.set(input.relCellU.subarray(base, base + n));
      rt.inSlopeTan.set(input.slopeTan.subarray(base, base + n));
      rt.inHeightM.set(input.heightM.subarray(base, base + n));
      rt.inMatAllowed.set(input.materialAllowed.subarray(base, base + n));

      rt.exports.cellBatch(n, effectiveHasRelS, hasRelU);

      out.cellS.set(rt.outCellS.subarray(0, n), base);
      out.cellU.set(rt.outCellU.subarray(0, n), base);
      out.jitterS.set(rt.outJitterS.subarray(0, n), base);
      out.jitterU.set(rt.outJitterU.subarray(0, n), base);
      out.worldS.set(rt.outWorldS.subarray(0, n), base);
      out.worldU.set(rt.outWorldU.subarray(0, n), base);
      out.spawnDraw.set(rt.outSpawnDraw.subarray(0, n), base);
      out.effectiveDensity.set(rt.outEffDens.subarray(0, n), base);
      out.clumpWeight.set(rt.outClump.subarray(0, n), base);
      out.heightU.set(rt.outHeightU.subarray(0, n), base);
      out.angleRad.set(rt.outAngle.subarray(0, n), base);
      out.tintU.set(rt.outTintU.subarray(0, n), base);
      out.speciesPickU.set(rt.outSpeciesU.subarray(0, n), base);
      out.fade.set(rt.outFade.subarray(0, n), base);
      out.visible.set(rt.outVisible.subarray(0, n), base);
    }
    return;
  }

  for (let i = 0; i < safeCount; i++) {
    const cs = floorMod(input.wrapCellS[i] ?? 0, CELL_WRAP_COUNT);
    const cu = floorMod(input.cellU[i] ?? 0, CELL_WRAP_U_COUNT);
    const jx = hashToUnit(hashCell2D(cs, cu, 11));
    const jy = hashToUnit(hashCell2D(cs, cu, 23));
    const spawnDraw = hashToUnit(hashCell2D(cs, cu, 37));
    const heightU = hashToUnit(hashCell2D(cs, cu, 53));
    const angleRad = hashToUnit(hashCell2D(cs, cu, 67)) * Math.PI * 2;
    const tintU = hashToUnit(hashCell2D(cs, cu, 83));
    const speciesPickU = hashToUnit(hashCell2D(cs, cu, 97));
    const clump = cellClumpNoise(cs, cu);
    const effDensity = effectiveCellDensity(input.densityPerHa, input.clumping, clump);
    const relS = input.relCellS ? (input.relCellS[i] ?? 0) : cs - (input.tableWrapCellS ?? cs);
    const relU = input.relCellU ? (input.relCellU[i] ?? 0) : 0;
    const worldS = input.tableOriginDs + (relS + jx) * CELL_SIZE_M;
    const worldU = input.tableOriginDu + (relU + jy) * CELL_SIZE_M;
    const dx = worldS - input.camDs;
    const dy = worldU - input.camDu;
    const distSq = dx * dx + dy * dy;
    const distM = Number.isFinite(distSq) ? Math.sqrt(distSq) : Math.hypot(dx, dy);
    const fade = computeFadeFactor(distM, input.maxRangeM);
    const slopeTan = input.slopeTan[i] ?? 0;
    const heightM = input.heightM[i] ?? 0;
    const matAllowed = (input.materialAllowed[i] ?? 0) !== 0;
    const habitatOk =
      matAllowed &&
      slopeTan <= maxSlopeTan &&
      heightM >= input.altitudeMinM &&
      heightM <= input.altitudeMaxM;

    out.cellS[i] = cs | 0;
    out.cellU[i] = cu | 0;
    out.jitterS[i] = jx;
    out.jitterU[i] = jy;
    out.worldS[i] = worldS;
    out.worldU[i] = worldU;
    out.spawnDraw[i] = spawnDraw;
    out.effectiveDensity[i] = effDensity;
    out.clumpWeight[i] = clump;
    out.heightU[i] = heightU;
    out.angleRad[i] = angleRad;
    out.tintU[i] = tintU;
    out.speciesPickU[i] = speciesPickU;
    out.fade[i] = fade;
    out.visible[i] = habitatOk && fade > 0 && spawnDraw < effDensity ? 1 : 0;
  }
}

export interface GridFrameBatchInput {
  readonly count: number;
  readonly camTs0: Float64Array;
  readonly camS: Float64Array;
  readonly camU: Float64Array;
  readonly originAbsS: Float64Array;
  readonly originU: Float64Array;
  readonly circumferenceM: Float64Array;
  readonly yaw: Float64Array;
  readonly pitch: Float64Array;
  readonly fovRad: Float64Array;
  readonly aspect: Float64Array;
  readonly quality: readonly Quality[];
  readonly speedMps: Float64Array;
  readonly enabledOverride: Uint8Array;
}

export interface GridFrameBatchOut {
  readonly enabled: Uint8Array;
  readonly maxRangeM: Float64Array;
  readonly fadeStartM: Float64Array;
  readonly tableTileTs0: Float64Array;
  readonly tableTileTu: Float64Array;
  readonly tableOriginDs: Float64Array;
  readonly tableOriginDu: Float64Array;
  readonly tableWrapCellS: Float64Array;
  readonly tableWrapCellU: Float64Array;
  readonly camDs: Float64Array;
  readonly camDu: Float64Array;
  readonly minRelCellS: Float64Array;
  readonly maxRelCellS: Float64Array;
  readonly minRelCellU: Float64Array;
  readonly maxRelCellU: Float64Array;
  readonly cols: Float64Array;
  readonly rows: Float64Array;
  readonly instanceCount: Float64Array;
  readonly coneCos: Float64Array;
}

const batchScalarGrid = createGridFrame();

/**
 * Batch camera-anchored ring/grid framing using `cell-kernel.wasm` in chunks of 512 frames,
 * with `0`-ULP pure-TS fallback when WASM is unavailable or extreme synthetic coordinates overflow.
 */
export function computeGridFrameBatchInto(
  input: GridFrameBatchInput,
  out: GridFrameBatchOut,
): void {
  const safeCount = Math.max(0, input.count);
  if (safeCount === 0) return;

  const rt = getGroundcoverCellWasmRuntime();
  if (rt !== null) {
    for (let base = 0; base < safeCount; base += FRAME_WASM_BATCH_CAP) {
      const n = Math.min(FRAME_WASM_BATCH_CAP, safeCount - base);
      for (let i = 0; i < n; i++) {
        const idx = base + i;
        const quality = input.quality[idx] ?? 'low';
        const maxRangeM = GROUNDCOVER_RANGE_M[quality];
        out.maxRangeM[idx] = maxRangeM;
        out.fadeStartM[idx] = maxRangeM * FADE_START_FRACTION;

        const cTs0 = input.camTs0[idx] ?? 0;
        const cS = input.camS[idx] ?? 0;
        const cU = input.camU[idx] ?? 0;
        const oAbsS = input.originAbsS[idx] ?? 0;
        const oU = input.originU[idx] ?? 0;
        const circM = input.circumferenceM[idx] ?? 0;
        const yaw = input.yaw[idx] ?? 0;
        const pitch = input.pitch[idx] ?? 0;
        const fovRad = input.fovRad[idx] ?? 0;
        const aspect = input.aspect[idx] ?? 0;
        const speedMps = input.speedMps[idx] ?? 0;
        const enabledOverride = (input.enabledOverride[idx] ?? 0) !== 0;

        const valid =
          enabledOverride &&
          Number.isFinite(speedMps) &&
          speedMps <= MAX_GROUNDCOVER_SPEED_MPS &&
          Number.isFinite(cTs0) &&
          Number.isFinite(cS) &&
          Number.isFinite(cU) &&
          Number.isFinite(oAbsS) &&
          Number.isFinite(oU) &&
          Number.isFinite(circM) &&
          circM > 0 &&
          Number.isFinite(yaw) &&
          Number.isFinite(pitch) &&
          Number.isFinite(fovRad) &&
          Number.isFinite(aspect) &&
          Math.abs(cTs0) < 1e14 &&
          Math.abs(oAbsS) < 1e20;

        if (!valid) {
          rt.fInValid[i] = 0;
          continue;
        }

        computeFrustumSectorBounds(yaw, pitch, fovRad, aspect, maxRangeM, sectorScratch);
        rt.fInValid[i] = 1;
        rt.fInCamTs0[i] = cTs0;
        rt.fInCamS[i] = cS;
        rt.fInCamU[i] = cU;
        rt.fInOrigAbsS[i] = oAbsS;
        rt.fInOrigU[i] = oU;
        rt.fInCircM[i] = circM;
        rt.fInMinOffS[i] = sectorScratch.minOffsetS;
        rt.fInMaxOffS[i] = sectorScratch.maxOffsetS;
        rt.fInMinOffU[i] = sectorScratch.minOffsetU;
        rt.fInMaxOffU[i] = sectorScratch.maxOffsetU;
        out.coneCos[idx] = sectorScratch.coneCos;
      }

      rt.exports.frameBatch(n);

      for (let i = 0; i < n; i++) {
        const idx = base + i;
        if (rt.fInValid[i] === 0) {
          // Check whether invalid input or extreme numeric fallback (>1e14 / 1e20).
          const cTs0 = input.camTs0[idx] ?? 0;
          const oAbsS = input.originAbsS[idx] ?? 0;
          if (Math.abs(cTs0) >= 1e14 || Math.abs(oAbsS) >= 1e20) {
            batchScalarGrid.coneCos = out.coneCos[idx] ?? -1;
            computeGridFrameInto(
              { ts0: cTs0, s: input.camS[idx] ?? 0, u: input.camU[idx] ?? 0, h: 0 },
              { absS: oAbsS, u: input.originU[idx] ?? 0 },
              input.circumferenceM[idx] ?? 0,
              input.yaw[idx] ?? 0,
              input.pitch[idx] ?? 0,
              input.fovRad[idx] ?? 0,
              input.aspect[idx] ?? 0,
              input.quality[idx] ?? 'low',
              input.speedMps[idx] ?? 0,
              (input.enabledOverride[idx] ?? 0) !== 0,
              batchScalarGrid,
            );
            out.enabled[idx] = batchScalarGrid.enabled ? 1 : 0;
            out.cols[idx] = batchScalarGrid.cols;
            out.rows[idx] = batchScalarGrid.rows;
            out.instanceCount[idx] = batchScalarGrid.instanceCount;
            if (batchScalarGrid.enabled) {
              out.tableTileTs0[idx] = batchScalarGrid.tableTileTs0;
              out.tableTileTu[idx] = batchScalarGrid.tableTileTu;
              out.tableOriginDs[idx] = batchScalarGrid.tableOriginDs;
              out.tableOriginDu[idx] = batchScalarGrid.tableOriginDu;
              out.tableWrapCellS[idx] = batchScalarGrid.tableWrapCellS;
              out.tableWrapCellU[idx] = batchScalarGrid.tableWrapCellU;
              out.camDs[idx] = batchScalarGrid.camDs;
              out.camDu[idx] = batchScalarGrid.camDu;
              out.minRelCellS[idx] = batchScalarGrid.minRelCellS;
              out.maxRelCellS[idx] = batchScalarGrid.maxRelCellS;
              out.minRelCellU[idx] = batchScalarGrid.minRelCellU;
              out.maxRelCellU[idx] = batchScalarGrid.maxRelCellU;
              out.coneCos[idx] = batchScalarGrid.coneCos;
            }
          } else {
            out.enabled[idx] = 0;
            out.cols[idx] = 0;
            out.rows[idx] = 0;
            out.instanceCount[idx] = 0;
          }
          continue;
        }
        out.enabled[idx] = rt.fOutEnabled[i] ?? 0;
        out.cols[idx] = rt.fOutCols[i] ?? 0;
        out.rows[idx] = rt.fOutRows[i] ?? 0;
        out.instanceCount[idx] = rt.fOutInstances[i] ?? 0;
        out.tableTileTs0[idx] = rt.fOutTileTs0[i] ?? 0;
        out.tableTileTu[idx] = rt.fOutTileTu[i] ?? 0;
        out.tableOriginDs[idx] = rt.fOutOrigDs[i] ?? 0;
        out.tableOriginDu[idx] = rt.fOutOrigDu[i] ?? 0;
        out.tableWrapCellS[idx] = rt.fOutWrapCellS[i] ?? 0;
        out.tableWrapCellU[idx] = rt.fOutWrapCellU[i] ?? 0;
        out.camDs[idx] = rt.fOutCamDs[i] ?? 0;
        out.camDu[idx] = rt.fOutCamDu[i] ?? 0;
        out.minRelCellS[idx] = rt.fOutMinCs[i] ?? 0;
        out.maxRelCellS[idx] = rt.fOutMaxCs[i] ?? 0;
        out.minRelCellU[idx] = rt.fOutMinCu[i] ?? 0;
        out.maxRelCellU[idx] = rt.fOutMaxCu[i] ?? 0;
      }
    }
    return;
  }

  for (let i = 0; i < safeCount; i++) {
    batchScalarGrid.enabled = false;
    batchScalarGrid.cols = 0;
    batchScalarGrid.rows = 0;
    batchScalarGrid.instanceCount = 0;
    computeGridFrameInto(
      { ts0: input.camTs0[i] ?? 0, s: input.camS[i] ?? 0, u: input.camU[i] ?? 0, h: 0 },
      { absS: input.originAbsS[i] ?? 0, u: input.originU[i] ?? 0 },
      input.circumferenceM[i] ?? 0,
      input.yaw[i] ?? 0,
      input.pitch[i] ?? 0,
      input.fovRad[i] ?? 0,
      input.aspect[i] ?? 0,
      input.quality[i] ?? 'low',
      input.speedMps[i] ?? 0,
      (input.enabledOverride[i] ?? 0) !== 0,
      batchScalarGrid,
    );
    out.enabled[i] = batchScalarGrid.enabled ? 1 : 0;
    out.maxRangeM[i] = batchScalarGrid.maxRangeM;
    out.fadeStartM[i] = batchScalarGrid.fadeStartM;
    out.cols[i] = batchScalarGrid.cols;
    out.rows[i] = batchScalarGrid.rows;
    out.instanceCount[i] = batchScalarGrid.instanceCount;
    if (
      batchScalarGrid.enabled ||
      ((input.enabledOverride[i] ?? 0) !== 0 &&
        (input.speedMps[i] ?? 0) <= MAX_GROUNDCOVER_SPEED_MPS &&
        (input.circumferenceM[i] ?? 0) > 0 &&
        Number.isFinite(input.camTs0[i]) &&
        Number.isFinite(input.camS[i]) &&
        Number.isFinite(input.camU[i]) &&
        Number.isFinite(input.originAbsS[i]) &&
        Number.isFinite(input.originU[i]) &&
        Number.isFinite(input.yaw[i]) &&
        Number.isFinite(input.pitch[i]) &&
        Number.isFinite(input.fovRad[i]) &&
        Number.isFinite(input.aspect[i]))
    ) {
      out.tableTileTs0[i] = batchScalarGrid.tableTileTs0;
      out.tableTileTu[i] = batchScalarGrid.tableTileTu;
      out.tableOriginDs[i] = batchScalarGrid.tableOriginDs;
      out.tableOriginDu[i] = batchScalarGrid.tableOriginDu;
      out.tableWrapCellS[i] = batchScalarGrid.tableWrapCellS;
      out.tableWrapCellU[i] = batchScalarGrid.tableWrapCellU;
      out.camDs[i] = batchScalarGrid.camDs;
      out.camDu[i] = batchScalarGrid.camDu;
      out.minRelCellS[i] = batchScalarGrid.minRelCellS;
      out.maxRelCellS[i] = batchScalarGrid.maxRelCellS;
      out.minRelCellU[i] = batchScalarGrid.minRelCellU;
      out.maxRelCellU[i] = batchScalarGrid.maxRelCellU;
      out.coneCos[i] = batchScalarGrid.coneCos;
    }
  }
}
