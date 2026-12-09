// Deterministic, organic analytic height & material function for the terrain workbench,
// browser tests, and GPU check so render-terrain does not wait for worldgen-terrain.
//
// Properties:
// - Every along-ring wavenumber is an integer multiple of 2*pi / CIRC_QUANTUM_M (262,144 m),
//   so s wraps bit-for-bit identically across ts = 0 on every valid ring circumference.
// - Non-orthogonal rotated wave vectors produce natural ridges, valleys, coastlines, and
//   highland peaks (no axis-aligned checkerboard artifacts).
// - Smooth Nyquist roll-off fades fine octaves from 8*stepM down to 3*stepM so coarse and
//   fine tiles agree smoothly with zero aliasing or visible LOD steps.
import {
  CIRC_QUANTUM_M,
  floorMod,
  type MaterialId,
  type RingKey,
  type RingSpec,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  type TileKey,
  tileEdgeM,
} from '@arcward/core';
import { getSyntheticWasmRuntime } from './synthetic-wasm/index.ts';

const TAU = Math.PI * 2;

interface RotatedWave {
  /** Integer cycles per CIRC_QUANTUM_M (262,144 m) along s — guarantees exact periodic wrap. */
  ns: number;
  /** Cycles per CIRC_QUANTUM_M along u (non-orthogonal, irrational-ratio skew). */
  nu: number;
  /** Effective wavelength in metres (CIRC_QUANTUM_M / hypot(ns, nu)), for smooth LOD roll-off. */
  waveM: number;
  /** Amplitude in metres. */
  amp: number;
  phase: number;
  ridged: boolean;
}

function makeWave(
  ns: number,
  nu: number,
  amp: number,
  phase: number,
  ridged: boolean,
): RotatedWave {
  return {
    ns,
    nu,
    waveM: CIRC_QUANTUM_M / Math.hypot(ns, nu),
    amp,
    phase,
    ridged,
  };
}

// Multi-scale rotated wave bank from ~180 km continents down to ~24 m local undulations.
// Strong mid-range ridge amplitudes give realistic 15-35 degree mountain slopes so directional
// lighting shows crisp sculptural relief at every altitude from 2 m to 50 km.
const WAVES: readonly RotatedWave[] = [
  makeWave(1, 0.62, 160, 0.35, false), // ~222 km broad continental basins
  makeWave(2, -1.45, 130, 1.1, false), // ~106 km regional uplands
  makeWave(4, 2.9, 150, 2.25, true), // ~53 km mountain ranges
  makeWave(9, -6.4, 115, 0.75, true), // ~24 km alpine ridges
  makeWave(19, 14.2, 75, 1.9, false), // ~11 km valleys & foothills
  makeWave(41, -27.5, 58, 2.8, true), // ~5.3 km rocky spurs
  makeWave(89, 61.3, 36, 0.5, true), // ~2.4 km hills & escarpments
  makeWave(193, -131.7, 20, 1.6, true), // ~1.1 km ridges & gullies
  makeWave(409, 283.1, 10, 2.5, false), // ~528 m local hills
  makeWave(881, -607.3, 4.6, 0.9, true), // ~245 m rocky outcrops
  makeWave(1877, 1301.9, 1.9, 1.8, false), // ~115 m rolling slopes
  makeWave(3989, -2767.4, 0.75, 0.4, false), // ~54 m ground undulations
  makeWave(8191, 5683.2, 0.25, 2.1, false), // ~26 m footstep detail
];

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Pure TypeScript reference implementation of `syntheticHeightRaw`.
 */
export function syntheticHeightRawTs(
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
  sampleStepM = 0,
): number {
  // Exact integer modulo into [0, CIRC_QUANTUM_M) before trig so great-ring positions
  // (ts0 ~ 1.5e10) match s = 0 bit-for-bit with zero precision loss.
  const qTiles = CIRC_QUANTUM_M / TILE_BASE_M; // 4096
  const carry = Math.floor(sOffsetM / TILE_BASE_M);
  const localS = sOffsetM - carry * TILE_BASE_M;
  const sNorm = (floorMod(ts0 + carry, qTiles) * TILE_BASE_M + localS) / CIRC_QUANTUM_M;
  const uNorm = uM / CIRC_QUANTUM_M;

  // Mild domain warp (exact periodic in sNorm) to break any residual linearity.
  const warpS = 0.008 * Math.sin(TAU * (2 * sNorm + 1.3 * uNorm) + 0.6);
  const warpU = 0.008 * Math.cos(TAU * (1.7 * uNorm - 2 * sNorm) + 1.4);
  const sw = sNorm + warpS;
  const uw = uNorm + warpU;

  let h = 55; // lush coastal valleys, rolling hills, rocky ridges, and snow-capped peaks
  const fadeLo = sampleStepM * 3;
  const fadeHi = sampleStepM * 8;

  for (let i = 0; i < WAVES.length; i++) {
    const w = WAVES[i] as RotatedWave;
    let weight = 1;
    if (sampleStepM > 0) {
      if (w.waveM <= fadeLo) continue;
      if (w.waveM < fadeHi) {
        weight = smoothstep(fadeLo, fadeHi, w.waveM);
      }
    }
    const arg = TAU * (w.ns * sw + w.nu * uw) + w.phase;
    const s = Math.sin(arg);
    if (w.ridged) {
      // Smooth ridged crest (C1 continuous, avoids sharp-corner aliasing).
      const ridge = 1 - Math.sqrt(s * s + 0.04);
      h += w.amp * weight * (ridge * 1.4 - 0.45);
    } else {
      h += w.amp * weight * s;
    }
  }

  // Rim spill mountains rising near u = +-W/2 (docs/design/03).
  const halfW = ring.widthM * 0.5;
  if (halfW > 0) {
    const rimFrac = Math.abs(uM) / halfW;
    if (rimFrac > 0.72) {
      const rim = smoothstep(0.72, 1.0, rimFrac);
      const peak = Math.min(ring.rimWallHeightM * 0.5, 2200);
      h += rim * rim * peak;
    }
  }

  return h;
}

/**
 * Evaluates the organic analytic height at exact ring coordinates `(ts0, s, u)`.
 * `sampleStepM` smoothly fades out waves near the Nyquist limit (`3*stepM .. 8*stepM`).
 */
export function syntheticHeightRaw(
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
  sampleStepM = 0,
): number {
  const rt = getSyntheticWasmRuntime();
  if (rt !== null) {
    return rt.exports.evalHeightRaw(
      ts0,
      sOffsetM,
      uM,
      sampleStepM,
      ring.widthM * 0.5,
      Math.min(ring.rimWallHeightM * 0.5, 2200),
    );
  }
  return syntheticHeightRawTs(ring, ts0, sOffsetM, uM, sampleStepM);
}

/** Pure TypeScript fallback for `syntheticHeightAt`. */
export function syntheticHeightAtTs(
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
  sampleStepM = 0,
): number {
  const h = syntheticHeightRawTs(ring, ts0, sOffsetM, uM, sampleStepM);
  return Math.max(0, h);
}

/** Full-detail walked ground height (water clamped at h = 0). */
export function syntheticHeightAt(
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
  sampleStepM = 0,
): number {
  const h = syntheticHeightRaw(ring, ts0, sOffsetM, uM, sampleStepM);
  return Math.max(0, h);
}

/** Material id (0..5) matching packages/content/src/materials/*.json. */
export function syntheticMaterial(heightM: number, slope: number): MaterialId {
  if (heightM <= 0.25) return 0; // water
  if (heightM <= 12 && slope < 0.28) return 1; // sand
  if (heightM > 360 && slope < 0.6) return 4; // snow
  if (slope > 0.36 || heightM > 280) return 3; // rock
  return 2; // grass
}

/** Pure TypeScript fallback for `generateSyntheticTile`. */
export function generateSyntheticTileTs(ring: RingSpec, ringKey: RingKey, key: TileKey): TileData {
  const edgeM = tileEdgeM(key.level);
  const stepM = edgeM / TILE_QUADS; // 2^level metres
  const tileTs0 = key.ts * (1 << key.level);
  const baseU = key.tu * edgeM;

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);

  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  // Fill 67 x 67 heights: sample (1, 1) is the tile corner (0, 0); (0, *) and (66, *) are border samples.
  for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
    const uM = baseU + (gy - 1) * stepM;
    const rowOff = gy * TILE_HEIGHT_SAMPLES;
    for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
      const sOffM = (gx - 1) * stepM;
      const h = syntheticHeightAtTs(ring, tileTs0, sOffM, uM, stepM);
      heights[rowOff + gx] = h;
      if (gx >= 1 && gx <= TILE_QUADS + 1 && gy >= 1 && gy <= TILE_QUADS + 1) {
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }
  }

  // Derive 65 x 65 material ids from vertex height and finite-difference slope.
  const inv2Step = 1 / (2 * stepM);
  for (let j = 0; j < TILE_MATERIAL_SAMPLES; j++) {
    const hy = j + 1;
    const rowM = j * TILE_MATERIAL_SAMPLES;
    const rowH = hy * TILE_HEIGHT_SAMPLES;
    for (let i = 0; i < TILE_MATERIAL_SAMPLES; i++) {
      const hx = i + 1;
      const h = heights[rowH + hx] ?? 0;
      const dhds = ((heights[rowH + hx + 1] ?? h) - (heights[rowH + hx - 1] ?? h)) * inv2Step;
      const dhdu =
        ((heights[rowH + TILE_HEIGHT_SAMPLES + hx] ?? h) -
          (heights[rowH - TILE_HEIGHT_SAMPLES + hx] ?? h)) *
        inv2Step;
      const slope = Math.hypot(dhds, dhdu);
      material[rowM + i] = syntheticMaterial(h, slope);
    }
  }

  return {
    key,
    ringKey,
    heights,
    material,
    minH,
    maxH,
  };
}

/** Generates a complete TileData (67x67 heights with 1-texel border, 65x65 materials). */
export function generateSyntheticTile(ring: RingSpec, ringKey: RingKey, key: TileKey): TileData {
  const rt = getSyntheticWasmRuntime();
  if (rt === null) {
    return generateSyntheticTileTs(ring, ringKey, key);
  }
  const edgeM = tileEdgeM(key.level);
  const stepM = edgeM / TILE_QUADS; // 2^level metres
  const tileTs0 = key.ts * (1 << key.level);
  const baseU = key.tu * edgeM;

  rt.exports.generateTile(
    tileTs0,
    baseU,
    stepM,
    ring.widthM * 0.5,
    Math.min(ring.rimWallHeightM * 0.5, 2200),
  );

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  heights.set(rt.heightsView);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  material.set(rt.materialView);

  return {
    key,
    ringKey,
    heights,
    material,
    minH: rt.metaF64[0] ?? Number.POSITIVE_INFINITY,
    maxH: rt.metaF64[1] ?? Number.NEGATIVE_INFINITY,
  };
}
