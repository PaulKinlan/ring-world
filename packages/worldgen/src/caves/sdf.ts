// Pure deterministic 3D cave SDF: winding tunnels, deep caverns, undercroft corridors,
// province themes, skylight shafts, and density carving (`applyCavesToDensity`).
// Strictly foundation-safe (`h <= foundationH + 0.5 => carveM === 0`) and surface-safe.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { clamp, dsqrt, smoothstep } from '@arcward/detmath';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
} from '../context/ring-context.ts';
import { FOUNDATION_SHELL_MARGIN_M } from '../volume/foundation.ts';
import { VOLUME_BAND_M } from '../volume/types.ts';
import { type EntranceHit, sampleEntranceCylinderAt } from './entrances.ts';
import { isCavePosInOneillWindow } from './profiles.ts';
import {
  CAVE_MOD_CELL_M,
  CAVERN_CELL_M,
  type CaveContext,
  type CaveKind,
  type CaveSample,
  type CaveTheme,
  createCaveSample,
  FOUNDATION_TAPER_M,
  getCaveContext,
  MIN_ROCK_COVER_CAVERN_M,
  normaliseCaveTS,
  type ProvinceCaveProfile,
  SURFACE_TAPER_INNER_M,
  SURFACE_TAPER_OUTER_M,
  TUNNEL_CELL_M,
  UNDERCROFT_GRID_M,
  UNDERCROFT_HEIGHT_M,
  UNDERCROFT_WIDTH_M,
  wrapCellCoord,
} from './types.ts';
import {
  caveSampleIntoWasm,
  evalCaveColumnDensitiesWasm,
  type MutableCaveColumnHeader,
} from './wasm/runtime.ts';

const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const INV_U32_TO_SIGNED = 2 / 4294967295;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_TUNNEL_CELL = 1 / TUNNEL_CELL_M;
const INV_CAVERN_CELL = 1 / CAVERN_CELL_M;
const INV_MOD_CELL = 1 / CAVE_MOD_CELL_M;
const UNDERCROFT_HALF_W = UNDERCROFT_WIDTH_M * 0.5; // 3 m
const UNDERCROFT_JUNCTION_HALF_W = 5;
const UNDERCROFT_JUNCTION_H = UNDERCROFT_HEIGHT_M + 1; // 6 m
const UNDERCROFT_MIN_COVER_M = UNDERCROFT_HEIGHT_M + SURFACE_TAPER_OUTER_M; // 13 m

const scratchBlend = createProvinceBlend();
const scratchTS: [number, number] = [0, 0];
const scratchCell: [number, number] = [0, 0];

// 1-slot exact column MRU for fast 18^3 vertical chunk loops (zero approximation).
let lastColCtxRef: WeakRef<RingContext> | null = null;
let lastColCctx: CaveContext | null = null;
let lastColRawTs0 = -1;
let lastColRawS = Number.NaN;
let lastColTs0 = -1;
let lastColS = Number.NaN;
let lastColU = Number.NaN;
let lastColEnt: EntranceHit | null = null;
let lastColDistS = 0;
let lastColDistU = 0;
let lastColTunIx = 0;
let lastColTunFx = 0;
let lastColTunIy = 0;
let lastColTunFy = 0;
let lastColCavIx = 0;
let lastColCavFx = 0;
let lastColCavIy = 0;
let lastColCavFy = 0;
let lastColHasProvince = false;
let lastColInGlass = false;
let lastColTunnelGain = 1;
let lastColCavernGain = 1;
let lastColVertStretch = 1;
let lastColTheme: CaveTheme = 'root-hall';
let lastColEpoch = 0;

const wasmColHeader: MutableCaveColumnHeader = {
  colEpoch: 0,
  waterLevelM: 0,
  halfWidthM: 0,
  u: 0,
  distS: 0,
  distU: 0,
  cctx: null,
  tunIx: 0,
  tunFx: 0,
  tunIy: 0,
  tunFy: 0,
  cavIx: 0,
  cavFx: 0,
  cavIy: 0,
  cavFy: 0,
  modIx: 0,
  modFx: 0,
  modIy: 0,
  modFy: 0,
  ent: null,
  hasProvince: false,
  tunnelGain: 1,
  cavernGain: 1,
  vertStretch: 1,
  theme: 'root-hall',
};
const wasmColDensityScratch = createCaveSample();

function ensureWasmColumnProvince(): void {
  const ctx = lastColCtxRef?.deref();
  if (ctx === undefined || lastColCctx === null) return;
  ensureColumnProvince(ctx, lastColCctx, lastColTs0, lastColS, lastColU);
}

function isValidCaveRingContext(ctx: RingContext | undefined | null): ctx is RingContext {
  return (
    !!ctx &&
    typeof ctx === 'object' &&
    !Array.isArray(ctx) &&
    !!ctx.spec &&
    typeof ctx.spec === 'object' &&
    !Array.isArray(ctx.spec) &&
    Number.isFinite(ctx.tilesAround0) &&
    ctx.tilesAround0 > 0 &&
    Number.isFinite(ctx.halfWidthM) &&
    ctx.halfWidthM > 0 &&
    Number.isFinite(ctx.invTilesAround0) &&
    ctx.invTilesAround0 > 0 &&
    Number.isFinite(ctx.invHalfWidthM) &&
    ctx.invHalfWidthM > 0
  );
}

function isCaveSampleOut(out: CaveSample | undefined | null): out is CaveSample {
  return !!out && typeof out === 'object' && !Array.isArray(out);
}

function resetCaveSample(out: CaveSample): void {
  out.carveM = 0;
  out.kind = 'none';
  out.theme = 'root-hall';
  out.skylightFactor = 0;
  out.flooded = false;
}

function avalancheSigned(h0: number): number {
  let h = h0 | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85eb_ca77);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae3d);
  return ((h ^ (h >>> 16)) >>> 0) * INV_U32_TO_SIGNED - 1;
}

/**
 * Smooth, periodic-along-s trilinear value noise in `[-1, 1]` using quintic fade
 * and per-corner 32-bit epoch folding for great-ring seam invariance.
 */
function evalNoise3(
  seed: number,
  ix0: number,
  fx: number,
  iy0: number,
  fy: number,
  iz0: number,
  fz: number,
  periodX: number,
): number {
  const ix1 = ix0 + 1 >= periodX ? 0 : ix0 + 1;
  const iy1 = iy0 + 1;
  const iz1 = iz0 + 1;

  const ix0Hi = Math.floor(ix0 / 0x1_0000_0000) | 0;
  const ix1Hi = Math.floor(ix1 / 0x1_0000_0000) | 0;
  const s0 = ix0Hi === 0 ? seed : (seed ^ Math.imul(ix0Hi, 0x9e37_79b1)) | 0;
  const s1 = ix1Hi === 0 ? seed : (seed ^ Math.imul(ix1Hi, 0x9e37_79b1)) | 0;

  const x0 = Math.imul(ix0 | 0, P2) | 0;
  const x1 = Math.imul(ix1 | 0, P2) | 0;
  const y0 = Math.imul(iy0 | 0, P3) | 0;
  const y1 = Math.imul(iy1 | 0, P3) | 0;
  const z0 = Math.imul(iz0 | 0, P4) | 0;
  const z1 = Math.imul(iz1 | 0, P4) | 0;

  const a00 = (s0 + x0 + y0) | 0;
  const a10 = (s1 + x1 + y0) | 0;
  const a01 = (s0 + x0 + y1) | 0;
  const a11 = (s1 + x1 + y1) | 0;

  const c000 = avalancheSigned((a00 + z0) | 0);
  const c100 = avalancheSigned((a10 + z0) | 0);
  const c010 = avalancheSigned((a01 + z0) | 0);
  const c110 = avalancheSigned((a11 + z0) | 0);
  const c001 = avalancheSigned((a00 + z1) | 0);
  const c101 = avalancheSigned((a10 + z1) | 0);
  const c011 = avalancheSigned((a01 + z1) | 0);
  const c111 = avalancheSigned((a11 + z1) | 0);

  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);

  const x00 = c000 + ux * (c100 - c000);
  const x10 = c010 + ux * (c110 - c010);
  const x01 = c001 + ux * (c101 - c001);
  const x11 = c011 + ux * (c111 - c011);

  const y0v = x00 + uy * (x10 - x00);
  const y1v = x01 + uy * (x11 - x01);
  return y0v + uz * (y1v - y0v);
}

function evalNoiseAtGrid(
  seed: number,
  tilesAround0: number,
  nTs0: number,
  nS: number,
  u: number,
  hScaled: number,
  cellM: number,
  invCellM: number,
  periodS: number,
): number {
  wrapCellCoord(nTs0, nS, tilesAround0, cellM, periodS, scratchCell);
  const ix0 = scratchCell[0];
  const fx = scratchCell[1];
  const uy = u * invCellM;
  const iy0 = Math.floor(uy);
  const hz = hScaled;
  const iz0 = Math.floor(hz);
  return evalNoise3(seed, ix0, fx, iy0, uy - iy0, iz0, hz - iz0, periodS);
}

function ensureColumnProvince(
  ctx: RingContext,
  cctx: CaveContext,
  nTs0: number,
  nS: number,
  u: number,
): void {
  if (lastColHasProvince) return;
  let sNorm = (nTs0 + nS * INV_TILE_BASE) * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  sampleProvinceInto(ctx, sNorm, u * ctx.invHalfWidthM, scratchBlend);

  let tunnelG = 0;
  let cavernG = 0;
  let vStretch = 0;
  let bestW = -1;
  let domTheme: CaveTheme = 'root-hall';
  for (let i = 0; i < scratchBlend.count; i++) {
    const w = scratchBlend.weights[i] as number;
    const prof = cctx.provinceProfiles[
      scratchBlend.styleIndices[i] as number
    ] as ProvinceCaveProfile;
    tunnelG += w * prof.tunnelGain;
    cavernG += w * prof.cavernGain;
    vStretch += w * prof.verticalStretch;
    if (w > bestW) {
      bestW = w;
      domTheme = prof.theme;
    }
  }
  const genProf = cctx.generatorProfile;
  const baseTunnel = tunnelG > 0 ? tunnelG : 1;
  const baseCavern = cavernG > 0 ? cavernG : 1;
  const baseStretch = vStretch > 0.25 ? vStretch : 1;
  lastColTunnelGain = genProf.tunnelScale === 1 ? baseTunnel : baseTunnel * genProf.tunnelScale;
  lastColCavernGain = genProf.cavernScale === 1 ? baseCavern : baseCavern * genProf.cavernScale;
  lastColVertStretch =
    genProf.verticalStretchScale === 1 ? baseStretch : baseStretch * genProf.verticalStretchScale;
  lastColTheme = genProf.themeOverride ?? domTheme;
  lastColHasProvince = true;
  wasmColHeader.hasProvince = true;
  wasmColHeader.tunnelGain = lastColTunnelGain;
  wasmColHeader.cavernGain = lastColCavernGain;
  wasmColHeader.vertStretch = lastColVertStretch;
  wasmColHeader.theme = lastColTheme;
}

/** Orthogonal builders' undercroft corridor + junction distance directly above `floorH`. */
function evalUndercroftCarve(
  ctx: RingContext,
  u: number,
  distS: number,
  distU: number,
  floorDist: number,
  cover: number,
): number {
  if (
    cover < UNDERCROFT_MIN_COVER_M ||
    floorDist <= 0 ||
    floorDist >= UNDERCROFT_JUNCTION_H ||
    Math.abs(u) > ctx.halfWidthM * 0.9
  ) {
    return 0;
  }

  if (distS >= UNDERCROFT_JUNCTION_HALF_W && distU >= UNDERCROFT_JUNCTION_HALF_W) {
    return 0;
  }

  let best = 0;
  // Junction hall where two orthogonal 512 m grid corridors cross.
  if (distS < UNDERCROFT_JUNCTION_HALF_W && distU < UNDERCROFT_JUNCTION_HALF_W) {
    const clearH = Math.min(UNDERCROFT_JUNCTION_HALF_W - distS, UNDERCROFT_JUNCTION_HALF_W - distU);
    const clearV = Math.min(floorDist, UNDERCROFT_JUNCTION_H - floorDist);
    if (clearH > 0 && clearV > 0) {
      best = Math.min(clearH, clearV);
    }
  }

  if (floorDist < UNDERCROFT_HEIGHT_M) {
    const ceilingClear = UNDERCROFT_HEIGHT_M - floorDist;
    const clearV = Math.min(floorDist, ceilingClear);
    if (distS < UNDERCROFT_HALF_W) {
      const cS = Math.min(UNDERCROFT_HALF_W - distS, clearV);
      if (cS > best) best = cS;
    }
    if (distU < UNDERCROFT_HALF_W) {
      const cU = Math.min(UNDERCROFT_HALF_W - distU, clearV);
      if (cU > best) best = cU;
    }
  }
  return best;
}

function resolveColumnState(ctx: RingContext, ts0: number, s: number, u: number): void {
  if (
    lastColCtxRef?.deref() === ctx &&
    lastColRawTs0 === ts0 &&
    lastColRawS === s &&
    lastColU === u &&
    lastColCctx !== null
  ) {
    return;
  }
  const cctx = getCaveContext(ctx);
  normaliseCaveTS(ctx.tilesAround0, ts0, s, scratchTS);
  const nTs0 = scratchTS[0];
  const nS = scratchTS[1];

  const prevCtx = lastColCtxRef?.deref();
  if (prevCtx !== ctx || lastColTs0 !== nTs0 || lastColS !== nS || lastColU !== u) {
    const inGlass = isCavePosInOneillWindow(ctx.spec, nTs0, nS);
    const ent = inGlass ? null : sampleEntranceCylinderAt(ctx, cctx, nTs0, nS, u);
    if (prevCtx !== ctx) lastColCtxRef = new WeakRef(ctx);
    lastColCctx = cctx;
    lastColTs0 = nTs0;
    lastColS = nS;
    lastColU = u;
    lastColInGlass = inGlass;
    lastColEnt = ent;
    lastColHasProvince = false;

    const sOff = (nTs0 & 7) * TILE_BASE_M + nS;
    lastColDistS = sOff <= 256 ? sOff : UNDERCROFT_GRID_M - sOff;
    const uMod = floorMod(u, UNDERCROFT_GRID_M);
    lastColDistU = uMod <= 256 ? uMod : UNDERCROFT_GRID_M - uMod;

    wrapCellCoord(nTs0, nS, ctx.tilesAround0, TUNNEL_CELL_M, cctx.tunnelPeriodS, scratchCell);
    lastColTunIx = scratchCell[0];
    lastColTunFx = scratchCell[1];
    const tuy = u * INV_TUNNEL_CELL;
    lastColTunIy = Math.floor(tuy);
    lastColTunFy = tuy - lastColTunIy;

    wrapCellCoord(nTs0, nS, ctx.tilesAround0, CAVERN_CELL_M, cctx.cavernPeriodS, scratchCell);
    lastColCavIx = scratchCell[0];
    lastColCavFx = scratchCell[1];
    const cuy = u * INV_CAVERN_CELL;
    lastColCavIy = Math.floor(cuy);
    lastColCavFy = cuy - lastColCavIy;

    wrapCellCoord(nTs0, nS, ctx.tilesAround0, CAVE_MOD_CELL_M, cctx.modPeriodS, scratchCell);
    const modIx = scratchCell[0];
    const modFx = scratchCell[1];
    const muy = u * INV_MOD_CELL;
    const modIy = Math.floor(muy);
    const modFy = muy - modIy;

    lastColEpoch += 1;
    wasmColHeader.colEpoch = lastColEpoch;
    wasmColHeader.waterLevelM = ctx.waterLevelM;
    wasmColHeader.halfWidthM = ctx.halfWidthM;
    wasmColHeader.u = u;
    wasmColHeader.distS = lastColDistS;
    wasmColHeader.distU = lastColDistU;
    wasmColHeader.cctx = cctx;
    wasmColHeader.tunIx = lastColTunIx;
    wasmColHeader.tunFx = lastColTunFx;
    wasmColHeader.tunIy = lastColTunIy;
    wasmColHeader.tunFy = lastColTunFy;
    wasmColHeader.cavIx = lastColCavIx;
    wasmColHeader.cavFx = lastColCavFx;
    wasmColHeader.cavIy = lastColCavIy;
    wasmColHeader.cavFy = lastColCavFy;
    wasmColHeader.modIx = modIx;
    wasmColHeader.modFx = modFx;
    wasmColHeader.modIy = modIy;
    wasmColHeader.modFy = modFy;
    wasmColHeader.ent = lastColEnt;
    wasmColHeader.hasProvince = false;
  }
  lastColRawTs0 = ts0;
  lastColRawS = s;
}

/**
 * Evaluates deterministic cave carving at `(ts0, s, u, h)` into preallocated `out` (`0` heap allocations).
 * Guarantees `carveM === 0` for `h <= foundationH + FOUNDATION_SHELL_MARGIN_M`, and for
 * `h >= surfaceH - 4 m` outside `caveEntrancesNear` radii.
 */
export function caveSampleInto(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
  surfaceH: number,
  foundationH: number,
  out: CaveSample,
): void {
  caveSampleIntoTs(ctx, ts0, s, u, h, surfaceH, foundationH, out);
}

/** Internal single-point Wasm evaluation path exposed for bit-exact parity testing against `caveSampleIntoTs`. */
export function caveSampleIntoWithWasm(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
  surfaceH: number,
  foundationH: number,
  out: CaveSample,
): void {
  if (!isCaveSampleOut(out)) return;
  if (
    !isValidCaveRingContext(ctx) ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h) ||
    !Number.isFinite(surfaceH) ||
    !Number.isFinite(foundationH)
  ) {
    resetCaveSample(out);
    return;
  }
  const floorDist = h - (foundationH + FOUNDATION_SHELL_MARGIN_M);
  if (floorDist <= 0) {
    resetCaveSample(out);
    return;
  }
  resolveColumnState(ctx, ts0, s, u);
  if (lastColInGlass) {
    resetCaveSample(out);
    return;
  }
  if (!caveSampleIntoWasm(wasmColHeader, h, surfaceH, foundationH, ensureWasmColumnProvince, out)) {
    caveSampleIntoTs(ctx, ts0, s, u, h, surfaceH, foundationH, out);
  }
}

/** Pure TypeScript reference path for `caveSampleInto` (also used as fallback when Wasm is unavailable). */
export function caveSampleIntoTs(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
  surfaceH: number,
  foundationH: number,
  out: CaveSample,
): void {
  if (!isCaveSampleOut(out)) return;
  if (
    !isValidCaveRingContext(ctx) ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h) ||
    !Number.isFinite(surfaceH) ||
    !Number.isFinite(foundationH)
  ) {
    resetCaveSample(out);
    return;
  }

  const floorH = foundationH + FOUNDATION_SHELL_MARGIN_M;
  const floorDist = h - floorH;
  if (floorDist <= 0) {
    resetCaveSample(out);
    return;
  }

  resolveColumnState(ctx, ts0, s, u);
  if (lastColInGlass) {
    resetCaveSample(out);
    return;
  }
  const cctx = lastColCctx as CaveContext;
  const nTs0 = lastColTs0;
  const nS = lastColS;

  let bestCarve = 0;
  let bestKind: CaveKind = 'none';
  let bestTheme: CaveTheme = 'root-hall';
  let skylight = 0;

  // 1. Parent-owned sinkhole / mouth / starwell shaft.
  const hit = lastColEnt;
  if (hit !== null) {
    const e = hit.entrance;
    if (h <= e.topHM && h >= e.bottomHM) {
      let effR = e.radiusM;
      if (e.kind !== 'starwell') {
        const mod = evalNoiseAtGrid(
          cctx.modSeed,
          ctx.tilesAround0,
          nTs0,
          nS,
          u,
          h * INV_MOD_CELL,
          CAVE_MOD_CELL_M,
          INV_MOD_CELL,
          cctx.modPeriodS,
        );
        // Strictly <= e.radiusM so carving never leaks outside caveEntrancesNear(e.radiusM).
        effR = e.radiusM * (0.88 + 0.12 * mod);
      }
      const radClear = effR - hit.distHoriz;
      const topClear = e.topHM - h;
      const botClear = e.kind === 'starwell' ? floorDist * 2.0 : h - e.bottomHM;
      const shaftCarve = Math.min(radClear, topClear, botClear);
      if (shaftCarve > 0) {
        bestCarve = shaftCarve;
        bestKind = e.kind === 'starwell' ? 'starwell' : 'sinkhole';
        bestTheme = e.theme;
        const heightFrac = clamp(1 - (e.topHM - h) / Math.max(12, e.depthM * 1.25), 0.25, 1);
        const radFrac = clamp(1 - 0.5 * (hit.distHoriz / Math.max(1, effR)), 0, 1);
        skylight = clamp(heightFrac * radFrac, 0.15, 1);
      }
    }
  }

  // 2. Outside entrances, everything above surfaceH - 8 m is guaranteed solid surface skin.
  const surfDist = surfaceH - h;
  if (surfDist <= SURFACE_TAPER_OUTER_M) {
    out.carveM = bestCarve;
    out.kind = bestKind;
    out.theme = bestTheme;
    out.skylightFactor = skylight;
    out.flooded = bestCarve > 0 && h < ctx.waterLevelM;
    return;
  }

  const cover = surfaceH - floorH;

  // 3. Orthogonal builders' undercroft directly over floorH (`13 m+` cover).
  const underCarve = evalUndercroftCarve(ctx, u, lastColDistS, lastColDistU, floorDist, cover);
  if (underCarve > bestCarve) {
    bestCarve = underCarve;
    bestKind = 'undercroft';
    bestTheme = 'undercroft';
  }

  // 4. Natural underground chambers & tunnels (with smooth 6 m floor taper & 8..14 m top taper).
  const botEnv = floorDist >= FOUNDATION_TAPER_M ? 1 : smoothstep(0, FOUNDATION_TAPER_M, floorDist);
  const topEnv =
    surfDist >= SURFACE_TAPER_INNER_M
      ? 1
      : smoothstep(SURFACE_TAPER_OUTER_M, SURFACE_TAPER_INNER_M, surfDist);
  const envelope = Math.min(botEnv, topEnv);

  if (envelope > 0) {
    ensureColumnProvince(ctx, cctx, nTs0, nS, u);

    let naturalCarve = 0;
    let naturalKind: CaveKind = 'none';

    // 4a. Deep caverns (15-45 m scale) strictly gated to >= 40 m rock cover.
    if (cover >= MIN_ROCK_COVER_CAVERN_M) {
      const cavH = h / (80 * Math.max(0.7, lastColVertStretch));
      const cavIz = Math.floor(cavH);
      const cavVal = evalNoise3(
        cctx.cavernSeed,
        lastColCavIx,
        lastColCavFx,
        lastColCavIy,
        lastColCavFy,
        cavIz,
        cavH - cavIz,
        cctx.cavernPeriodS,
      );
      const cavThresh = 0.36 - 0.08 * (lastColCavernGain - 1);
      if (cavVal > cavThresh) {
        naturalCarve = (cavVal - cavThresh) * 72 * envelope * lastColCavernGain;
        naturalKind = 'cavern';
      }
    }

    // 4b. Winding tunnels from intersection of two 3D noise isosurfaces (early-skip on |n1|).
    const tunH = h / (28 * lastColVertStretch);
    const tIz = Math.floor(tunH);
    const tFz = tunH - tIz;

    const tunThresh = clamp(0.19 * lastColTunnelGain, 0.06, 0.28);
    const n1 = evalNoise3(
      cctx.tunnelSeedA,
      lastColTunIx,
      lastColTunFx,
      lastColTunIy,
      lastColTunFy,
      tIz,
      tFz,
      cctx.tunnelPeriodS,
    );
    if (Math.abs(n1) < tunThresh) {
      const n2 = evalNoise3(
        cctx.tunnelSeedB,
        lastColTunIx,
        lastColTunFx,
        lastColTunIy,
        lastColTunFy,
        tIz,
        tFz,
        cctx.tunnelPeriodS,
      );
      const rSq = n1 * n1 + n2 * n2;
      if (rSq < tunThresh * tunThresh) {
        const tunCarve = (tunThresh - dsqrt(rSq)) * 36 * envelope;
        if (tunCarve > naturalCarve) {
          naturalCarve = tunCarve;
          naturalKind = 'tunnel';
        }
      }
    }

    // Fine organic wall roughness strictly inside already-open natural caves (zero cost in solid rock).
    if (naturalCarve > 0) {
      const mod = evalNoiseAtGrid(
        cctx.modSeed,
        ctx.tilesAround0,
        nTs0,
        nS,
        u,
        h * INV_MOD_CELL,
        CAVE_MOD_CELL_M,
        INV_MOD_CELL,
        cctx.modPeriodS,
      );
      naturalCarve = Math.max(0, naturalCarve + mod * 0.9 * envelope);
      if (naturalCarve > bestCarve) {
        bestCarve = naturalCarve;
        bestKind = naturalKind;
        bestTheme =
          floorDist < 12 && cover >= 90 && lastColTheme !== 'undercroft'
            ? 'ember-tube'
            : lastColTheme;
      }
    }
  }

  out.carveM = bestCarve;
  out.kind = bestCarve > 0 ? bestKind : 'none';
  out.theme = bestCarve > 0 ? bestTheme : 'root-hall';
  out.skylightFactor = bestCarve > 0 ? skylight : 0;
  out.flooded = bestCarve > 0 && h < ctx.waterLevelM;
}

/**
 * Applies a sampled `CaveSample` onto a terrain volume density (`baseDensityM > 0` = rock, `< 0` = air),
 * clamping the signed distance cleanly to `[-VOLUME_BAND_M, VOLUME_BAND_M]` with NaN guards.
 */
export function applyCavesToDensity(baseDensityM: number, cave: CaveSample): number {
  const safeBase = Number.isFinite(baseDensityM) ? baseDensityM : 0;
  const carveM =
    cave &&
    typeof cave === 'object' &&
    !Array.isArray(cave) &&
    Number.isFinite(cave.carveM) &&
    cave.carveM > 0
      ? cave.carveM
      : 0;
  const combined = carveM > 0 ? Math.min(safeBase, -carveM) : safeBase;
  const clamped = clamp(combined, -VOLUME_BAND_M, VOLUME_BAND_M);
  return clamped === 0 ? 0 : clamped;
}

/**
 * Evaluates a vertical column of `count` heights `[hStart, hStart + count)` at `(ts0, s, u)`
 * in a single synchronous WebAssembly call, matching `caveSampleInto` + `applyCavesToDensity`
 * bit-for-bit (`Float64Array` out). Falls back cleanly to pure TS when Wasm is unavailable.
 */
export function evalCaveColumnDensitiesInto(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  hStart: number,
  count: number,
  surfaceH: number,
  foundationH: number,
  outDensity: Float64Array,
  outOffset = 0,
): void {
  if (
    !(outDensity instanceof Float64Array) ||
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    !Number.isSafeInteger(outOffset) ||
    outOffset < 0 ||
    outOffset + count > outDensity.length
  ) {
    return;
  }
  if (
    !isValidCaveRingContext(ctx) ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(hStart) ||
    !Number.isFinite(surfaceH) ||
    !Number.isFinite(foundationH)
  ) {
    outDensity.fill(0, outOffset, outOffset + count);
    return;
  }
  resolveColumnState(ctx, ts0, s, u);
  if (lastColInGlass) {
    for (let lh = 0; lh < count; lh++) {
      outDensity[outOffset + lh] = clamp(surfaceH - (hStart + lh), -VOLUME_BAND_M, VOLUME_BAND_M);
    }
    return;
  }
  if (
    evalCaveColumnDensitiesWasm(
      wasmColHeader,
      hStart,
      count,
      surfaceH,
      foundationH,
      ensureWasmColumnProvince,
      outDensity,
      outOffset,
    )
  ) {
    return;
  }
  for (let lh = 0; lh < count; lh++) {
    const h = hStart + lh;
    caveSampleIntoTs(ctx, ts0, s, u, h, surfaceH, foundationH, wasmColDensityScratch);
    outDensity[outOffset + lh] = applyCavesToDensity(surfaceH - h, wasmColDensityScratch);
  }
}
