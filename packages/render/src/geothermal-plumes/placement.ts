// Deterministic ring-seeded volcanic fumarole steam plumes & geothermal hot-spring vents
// (`?flags=geothermal-plumes`, order 304). Zero per-frame allocations, wrap-safe across
// s = 0 / C on both Ringworlds and O'Neill Cylinders, strictly excludes Option B window strips
// (`isOneillWindowStrip`), and fast-skips with 0 draws on airless or wrecked worlds.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { GEOTHERMAL_PLUMES_WASM_MAX_PUFFS, getGeothermalPlumesWasmRuntime } from './wasm/index.ts';

export const GEOTHERMAL_PLUMES_FLAG = 'geothermal-plumes';
/** Runs after atmosphere (300) and valley-mist (302), before waterfalls (305) & clouds (310). */
export const GEOTHERMAL_PLUMES_PASS_ORDER = PASS_ORDER.atmosphere + 4; // 304

export const GEOTHERMAL_CELL_M = 768;
export const GEOTHERMAL_DEFAULT_DRAW_DIST_M = 4_000;
export const GEOTHERMAL_FADE_START_FRAC = 0.8; // 3.2 km fade start at 4.0 km max range
export const GEOTHERMAL_MAX_PUFFS = 320;

/** 8 floats = 32 bytes per packed rising steam billow puff (2 x vec4<f32>). */
export const GEOTHERMAL_PUFF_FLOATS = 8;
export const GEOTHERMAL_PUFF_BYTES = GEOTHERMAL_PUFF_FLOATS * 4;

export type GeothermalGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface GeothermalPackScratch {
  readonly instances: Float32Array;
}

export interface GeothermalPlumesPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastSkippedReason: 'none' | 'disabled' | 'uninhabitable' | 'empty';
  lastBindGroupRebuilds: number;
}

export function createGeothermalPackScratch(
  maxPuffs: number = GEOTHERMAL_MAX_PUFFS,
): GeothermalPackScratch {
  return {
    instances: new Float32Array(Math.max(1, maxPuffs) * GEOTHERMAL_PUFF_FLOATS),
  };
}

export function hashU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

export function ringSeedToU32(seed: bigint | number): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashU32(n >>> 0);
}

export function hashVentCell(seedU32: number, cellS: number, cellU: number, salt: number): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashU32((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

export function hashToUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function detFmod(a: number, b: number): number {
  return a - Math.trunc(a / b) * b;
}

function detFloorMod(a: number, n: number): number {
  const m = detFmod(a, n);
  if (m === 0) return 0;
  if (m < 0) {
    const w = m + n;
    return w >= n ? 0 : w;
  }
  return m;
}

function detTrig(x: number, needCos: 0 | 1): number {
  const qf = Math.floor(x * 0.6366197723675814 + 0.5);
  let r = x - qf * 1.5707963267341256;
  r = r - qf * 6.077100506301006e-11;
  r = r - qf * 2.0222662487959506e-21;
  const r2 = r * r;
  const idx = ((qf | 0) + needCos) & 3;
  const sign = idx >= 2 ? -1.0 : 1.0;
  if ((idx & 1) !== 0) {
    let poly = 2.08767569878681e-9;
    poly = -2.755731922398589e-7 + r2 * poly;
    poly = 2.48015873015873e-5 + r2 * poly;
    poly = -0.001388888888888889 + r2 * poly;
    poly = 0.041666666666666664 + r2 * poly;
    poly = -0.5 + r2 * poly;
    return sign * (1.0 + r2 * poly);
  }
  let poly = 1.6059043836821613e-10;
  poly = -2.505210838544172e-8 + r2 * poly;
  poly = 2.7557319223985893e-6 + r2 * poly;
  poly = -1.984126984126984e-4 + r2 * poly;
  poly = 0.008333333333333333 + r2 * poly;
  poly = -0.16666666666666666 + r2 * poly;
  return sign * (r + r * (r2 * poly));
}

function detDeltaAlong(ats0: number, as: number, bts0: number, bs: number, c: number): number {
  const tiles = c / 64;
  const halfTiles = tiles * 0.5;
  let dt = detFmod(bts0 - ats0, tiles);
  if (dt > halfTiles) dt -= tiles;
  else if (dt < -halfTiles) dt += tiles;
  const halfCirc = c * 0.5;
  let d = detFmod(dt * 64 + (bs - as), c);
  if (d > halfCirc) d -= c;
  else if (d <= -halfCirc) d += c;
  return d;
}

function isStripWinDet(sNorm: number, pairs: number): boolean {
  return detFloorMod(detFloorMod(sNorm, 1) * pairs, 1) >= 0.5;
}

function isWindowDet(worldS: number, c: number, pairs: number, dNorm: number): boolean {
  const sNorm = detFloorMod(worldS, c) / c;
  return (
    isStripWinDet(sNorm, pairs) ||
    isStripWinDet(sNorm + dNorm, pairs) ||
    isStripWinDet(sNorm - dNorm, pairs)
  );
}

/**
 * Pure fast-skip gate: returns skip reason when geothermal steam plumes should issue `0` draws
 * (airless worlds `atmosphere.density <= 0.02`, or `condition === 'wrecked'`).
 */
export function geothermalPlumesSkipReason(
  ring: RingSpec | null | undefined,
): 'none' | 'uninhabitable' {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return 'uninhabitable';
  }
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= 0.02) {
    return 'uninhabitable';
  }
  if (ring.condition === 'wrecked') {
    return 'uninhabitable';
  }
  return 'none';
}

function packGeothermalPlumesCore(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  plumeTimeS: number,
  scratch: GeothermalPackScratch,
  groundSampler: GeothermalGroundSampler,
  allowWasm: boolean,
): number {
  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    return 0;
  }

  const maxDist = Number.isFinite(drawDistanceM)
    ? Math.max(300, Math.min(8_000, drawDistanceM))
    : GEOTHERMAL_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * GEOTHERMAL_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / GEOTHERMAL_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = ringSeedToU32(ring.seed);
  const isCylinder = ring.ends === 'caps';
  const maxAllowedH = isCylinder ? Math.max(50, ring.radiusM * 0.38) : Number.POSITIVE_INFINITY;
  const halfSafeW = W * 0.44;
  const safeTime = Number.isFinite(plumeTimeS) ? plumeTimeS : 0;
  const pairs = windowBandPairCount(ring);
  const dNorm = pairs > 0 ? 60 / C : 0;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / GEOTHERMAL_CELL_M);
  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / GEOTHERMAL_CELL_M) + 1;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.36));

  const out = scratch.instances;
  const maxPuffs = Math.floor(out.length / GEOTHERMAL_PUFF_FLOATS);
  if (maxPuffs <= 0) return 0;

  const rt = allowWasm ? getGeothermalPlumesWasmRuntime() : null;
  if (
    rt !== null &&
    maxPuffs <= GEOTHERMAL_PLUMES_WASM_MAX_PUFFS &&
    Number.isSafeInteger(cellsAround) &&
    cellsAround <= 0x7fffffff &&
    Math.abs(cam.ts0) < 1e14 &&
    Math.abs(cam.s) < 1e14 &&
    Math.abs(camCellU) + radiusU < 0x1000000
  ) {
    const pF = rt.paramsF64;
    pF[0] = C;
    pF[1] = actualCellS;
    pF[2] = halfSafeW;
    pF[3] = cam.ts0;
    pF[4] = cam.s;
    pF[5] = cam.u;
    pF[6] = cam.h;
    pF[7] = maxDist;
    pF[8] = fadeStart;
    pF[9] = maxDistSq;
    pF[10] = fwdS;
    pF[11] = fwdU;
    pF[12] = coneCos;
    pF[13] = safeTime;
    pF[14] = dNorm;

    const pI = rt.paramsI32;
    pI[0] = seedU32 | 0;
    pI[1] = pairs;

    const cand = rt.candF64;
    let count = 0;

    for (let duCell = -radiusU; duCell <= radiusU && count < maxPuffs; duCell++) {
      const cu = camCellU + duCell;
      const cellCenterU = (cu + 0.5) * GEOTHERMAL_CELL_M;
      if (Math.abs(cellCenterU) > halfSafeW + GEOTHERMAL_CELL_M * 0.5) continue;

      for (let dsCell = -radiusS; dsCell <= radiusS && count < maxPuffs; dsCell++) {
        if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
        const cs = detFloorMod(camCellS + dsCell, cellsAround);
        if (rt.exports.evalVent(cs | 0, cu | 0) === 0) continue;

        const vTs0 = cand[0] as number;
        const vS = cand[1] as number;
        const ventU = cand[2] as number;
        const groundH = groundSampler(ring, vTs0, vS, ventU);
        if (!Number.isFinite(groundH) || groundH <= 3.5 || groundH > maxAllowedH) continue;

        count = rt.exports.emitPlume(count, maxPuffs, cs | 0, cu | 0, groundH);
      }
    }

    const src = rt.outInstances;
    for (let i = 0; i < count; i++) {
      const o = i * GEOTHERMAL_PUFF_FLOATS;
      out[o] = src[o] as number;
      out[o + 1] = src[o + 1] as number;
      out[o + 2] = src[o + 2] as number;
      out[o + 3] = src[o + 3] as number;
      out[o + 4] = src[o + 4] as number;
      out[o + 5] = src[o + 5] as number;
      out[o + 6] = src[o + 6] as number;
      out[o + 7] = src[o + 7] as number;
    }
    return count;
  }

  let count = 0;

  for (let duCell = -radiusU; duCell <= radiusU && count < maxPuffs; duCell++) {
    const cu = camCellU + duCell;
    const cellCenterU = (cu + 0.5) * GEOTHERMAL_CELL_M;
    if (Math.abs(cellCenterU) > halfSafeW + GEOTHERMAL_CELL_M * 0.5) continue;

    for (let dsCell = -radiusS; dsCell <= radiusS && count < maxPuffs; dsCell++) {
      if (cellsAround <= radiusS * 2 && dsCell === radiusS && cellsAround % 2 === 0) continue;
      const cs = detFloorMod(camCellS + dsCell, cellsAround);

      // ~26% of 768 m cells host a volcanic fumarole or hot-spring steam vent.
      const spawnU = hashToUnit(hashVentCell(seedU32, cs, cu, 23));
      if (spawnU >= 0.26) continue;

      const jx = hashToUnit(hashVentCell(seedU32, cs, cu, 41));
      const jy = hashToUnit(hashVentCell(seedU32, cs, cu, 59));
      const ventS = detFloorMod((cs + 0.15 + jx * 0.7) * actualCellS, C);
      const ventU = (cu + 0.15 + jy * 0.7) * GEOTHERMAL_CELL_M;
      if (Math.abs(ventU) > halfSafeW) continue;
      if (pairs > 0 && isWindowDet(ventS, C, pairs, dNorm)) continue;

      const vTs0 = Math.floor(ventS / TILE_BASE_M);
      const vS = ventS - vTs0 * TILE_BASE_M;
      const vDs = detDeltaAlong(cam.ts0, cam.s, vTs0, vS, C);
      const vDu = ventU - cam.u;
      const horizSq = vDs * vDs + vDu * vDu;
      if (horizSq > maxDistSq) continue;

      if (horizSq > 14_400) {
        const horiz = Math.sqrt(horizSq);
        if ((vDs * fwdS + vDu * fwdU) / horiz < coneCos) continue;
      }

      const groundH = groundSampler(ring, vTs0, vS, ventU);
      // Dry rocky highland ridges & geothermal terraces (> 3.5 m above water).
      if (!Number.isFinite(groundH) || groundH <= 3.5 || groundH > maxAllowedH) continue;

      const dhBase = groundH - cam.h;
      const dist3dSq = horizSq + dhBase * dhBase;
      if (dist3dSq > maxDistSq) continue;

      const dist3d = Math.sqrt(dist3dSq);
      const distFade = 1.0 - smoothstep(fadeStart, maxDist, dist3d);
      if (distFade <= 0.015) continue;

      // Taller geyser-like plumes on volcanic shoulders (> 80 m), softer hot-spring steam in basins.
      const isVolcanic = groundH >= 80.0;
      const plumeHeightM =
        (isVolcanic ? 58.0 : 34.0) + hashToUnit(hashVentCell(seedU32, cs, cu, 73)) * 38.0;
      const puffCount = 6 + (hashVentCell(seedU32, cs, cu, 89) % 4); // 6..9 rising billows
      const driftYaw = hashToUnit(hashVentCell(seedU32, cs, cu, 101)) * Math.PI * 2;
      const driftCos = detTrig(driftYaw, 1);
      const driftSin = detTrig(driftYaw, 0);
      const riseRate = 0.065 + hashToUnit(hashVentCell(seedU32, cs, cu, 113)) * 0.045;
      const ventPhase = hashToUnit(hashVentCell(seedU32, cs, cu, 131));

      for (let p = 0; p < puffCount && count < maxPuffs; p++) {
        const baseFrac = p / puffCount;
        // Continuous rising conveyor cycle in [0..1) per puff; freezes cleanly when safeTime = 0.
        const age = (baseFrac + ventPhase + safeTime * riseRate) % 1.0;
        const riseH = 2.0 + age * plumeHeightM;
        const driftDist = age * age * (isVolcanic ? 26.0 : 16.0);
        const swirlSeed = hashToUnit(hashVentCell(seedU32, cs, cu, 151 + p * 17));
        const lateralWiggle =
          detTrig(age * Math.PI * 2 + swirlSeed * 6.2831853, 0) * (2.5 + age * 4.5);

        const puffDs = vDs + driftCos * driftDist - driftSin * lateralWiggle;
        const puffDu = vDu + driftSin * driftDist + driftCos * lateralWiggle;
        const puffH = groundH + riseH;
        // Expanding buoyant billow radius (physical metres, ZERO camera-distance shrinking!).
        const radiusM = (isVolcanic ? 5.2 : 3.8) + age * (isVolcanic ? 15.5 : 10.5);

        // Smooth fade-in right above the vent mouth and dissipation at plume top.
        const ageAlpha = smoothstep(0.0, 0.14, age) * (1.0 - smoothstep(0.58, 1.0, age));
        const opacity = ageAlpha * distFade * (isVolcanic ? 0.56 : 0.44);
        if (opacity <= 0.015) continue;

        const o = count * GEOTHERMAL_PUFF_FLOATS;
        // posRadius: ds, du, absH, physical radiusM
        out[o] = puffDs;
        out[o + 1] = puffDu;
        out[o + 2] = puffH;
        out[o + 3] = radiusM;
        // meta: opacity, age [0..1], swirlSeed [0..1], rotAngleRad
        out[o + 4] = opacity;
        out[o + 5] = age;
        out[o + 6] = swirlSeed;
        out[o + 7] = swirlSeed * 6.2831853 + age * (swirlSeed > 0.5 ? 1.4 : -1.4);
        count++;
      }
    }
  }

  return count;
}

/**
 * Pure TypeScript reference implementation of `packGeothermalPlumesInto`, used as automatic
 * fallback when WebAssembly is disabled or parameters exceed WASM bounds.
 */
export function packGeothermalPlumesIntoTs(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  plumeTimeS: number,
  scratch: GeothermalPackScratch,
  groundSampler: GeothermalGroundSampler = syntheticHeightAt,
): number {
  return packGeothermalPlumesCore(
    ring,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    plumeTimeS,
    scratch,
    groundSampler,
    false,
  );
}

/**
 * Deterministically evaluates & packs up to `GEOTHERMAL_MAX_PUFFS` rising backlit steam puffs
 * venting from volcanic highland shoulders & geothermal basins within `drawDistanceM` (default
 * 4.0 km) around `cam`. Zero heap allocations per call. Pass `plumeTimeS = 0` under
 * `reducedMotion` for exact static freeze.
 */
export function packGeothermalPlumesInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  plumeTimeS: number,
  scratch: GeothermalPackScratch,
  groundSampler: GeothermalGroundSampler = syntheticHeightAt,
): number {
  return packGeothermalPlumesCore(
    ring,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    plumeTimeS,
    scratch,
    groundSampler,
    true,
  );
}
