// Pure deterministic placement & zero-allocation instance packing for Niven's Ringworld
// 1,600 km rim-wall containment buttresses, jagged dredged spill-mountain spires, and sunlit
// stratospheric cloud-shelf caps (`?flags=rim-spires`, order 258).
// Runs strictly on open Ringworld habitats (`ends !== 'caps'` & `rimWallHeightM > 0`), with
// instant 0-draw fast-skip on O'Neill capped cylinders, underground cameras, or disabled state.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Overflow-safe modular circumferential coordinate `absS mod C` for huge `ts0`. */
export function wrapRimSpiresAbsS(ts0: number, s: number, C: number): number {
  if (!Number.isFinite(C) || !(C > 0)) return 0;
  const sMod = Number.isFinite(s) ? floorMod(s, C) : 0;
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  if (safeTs0 === 0) return sMod;
  const tilesPerWrap = C / TILE_BASE_M;
  if (Number.isFinite(tilesPerWrap) && tilesPerWrap > 0) {
    return floorMod(floorMod(safeTs0, tilesPerWrap) * TILE_BASE_M + sMod, C);
  }
  return floorMod(floorMod(safeTs0, C) * floorMod(TILE_BASE_M, C) + sMod, C);
}

function deltaWrapped(camAbsS: number, targetAbsS: number, C: number): number {
  const d = floorMod(targetAbsS - camAbsS, C);
  return d > C * 0.5 ? d - C : d;
}

/** Feature flag gating Niven Ringworld rim-wall buttresses & spill-mountain spires. */
export const RIM_SPIRES_FLAG = 'rim-spires';

/**
 * Pass order inside the `[PASS_ORDER.terrain, PASS_ORDER.sceneCopy)` opaque-to-sky coalesced
 * band: strictly after terrain (200), horizon-skirt (210), trees (220), models (230),
 * groundcover (240), and inscriptions (255), and strictly before sky (260), sceneCopy (270),
 * reflections (275), water (280), and atmosphere (300) so foreground terrain occludes rim walls
 * via reversed-Z depth while water reflections capture the towering rim silhouettes.
 */
export const RIM_SPIRES_PASS_ORDER = PASS_ORDER.groundcover + 18; // 258

/** Maximum instanced rim-wall buttress + spill-mountain sectors packed per frame. */
export const RIM_SPIRES_MAX_INSTANCES = 128;

/** Number of `f32` scalars per packed `RimSpireInstance` (`64 B`, 16B aligned). */
export const RIM_SPIRE_INSTANCE_FLOATS = 16;

/** Byte stride per packed `RimSpireInstance`. */
export const RIM_SPIRE_INSTANCE_BYTES = RIM_SPIRE_INSTANCE_FLOATS * 4;

/** Number of `f32` scalars per mesh vertex (`posZone: vec4f`, `normBand: vec4f` = `32 B`). */
export const RIM_SPIRE_VERTEX_FLOATS = 8;

/** Byte stride per mesh vertex (`32 B`). */
export const RIM_SPIRE_VERTEX_BYTES = RIM_SPIRE_VERTEX_FLOATS * 4;

/** Camera depth below local terrain surface (m) that triggers strict 0-draw underground skip. */
export const RIM_SPIRES_UNDERGROUND_MARGIN_M = 12;

/** Half-window of sectors visited along each rim wall around the camera (`<= 53` per wall, `<= 106` total). */
export const RIM_SPIRES_HALF_SPAN_CELLS = 26;

/** Optional signed ground elevation sampler (defaults to `syntheticHeightRaw`). */
export type RimSpiresGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type RimSpiresSkipReason =
  | 'none'
  | 'disabled'
  | 'cylinder-capped'
  | 'no-rim-wall'
  | 'underground'
  | 'empty';

export interface RimSpiresPassStats {
  lastVisibleCount: number;
  lastSpinwardCount: number;
  lastAntispinwardCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastSkippedReason: RimSpiresSkipReason;
  lastBindGroupRebuilds: number;
  lastUploadedBytes: number;
  lastUsedF16: boolean;
}

export interface RimSpiresPackScratch {
  readonly instances: Float32Array<ArrayBuffer>;
}

export interface RimSpiresPackResult {
  totalCount: number;
  spinwardCount: number;
  antispinwardCount: number;
}

/** Allocates reusable CPU instance staging scratch (zero per-frame heap allocations). */
export function createRimSpiresPackScratch(
  maxInstances = RIM_SPIRES_MAX_INSTANCES,
): RimSpiresPackScratch {
  const cap = Math.max(1, Math.min(RIM_SPIRES_MAX_INSTANCES, Math.floor(maxInstances)));
  return {
    instances: new Float32Array(new ArrayBuffer(cap * RIM_SPIRE_INSTANCE_BYTES)),
  };
}

/** Deterministic 32-bit FNV-like fold of a `bigint` ring seed. */
export function rimSpireRingSeedToU32(seed: unknown): number {
  if (typeof seed !== 'bigint') return 0x72696d73;
  const low = Number(seed & 0xffffffffn) >>> 0;
  const high = Number((seed >> 32n) & 0xffffffffn) >>> 0;
  let h = (low ^ Math.imul(high ^ 0x5bd1e995, 0x85ebca6b) ^ 0x72696d73) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** Deterministic unsigned 32-bit integer hash for a `(side, cs, salt)` rim sector. */
export function hashRimSpireCell(
  seedU32: number,
  sideBit: number,
  cs: number,
  salt: number,
): number {
  let h = (seedU32 ^ Math.imul(sideBit | 0, 0x9e3779b1)) >>> 0;
  h = (h ^ Math.imul(cs | 0, 0x85ebca77)) >>> 0;
  h = (h ^ Math.imul(salt | 0, 0xc2b2ae3d)) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39) >>> 0;
  h ^= h >>> 15;
  return h >>> 0;
}

/** Maps a 32-bit unsigned hash cleanly into `[0, 1)`. */
export function hashRimSpireToUnit(h: number): number {
  return (h >>> 0) / 4_294_967_296;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) ? v : fallback;
}

/**
 * Pure fast-skip gate:
 * - `'cylinder-capped'` on closed O'Neill cylinders (`ends === 'caps'`),
 * - `'no-rim-wall'` when ring geometry or `rimWallHeightM` is missing / non-positive,
 * - `'underground'` when camera is strictly below local terrain surface (`camH < camGroundH - 12 m`),
 * - `'none'` otherwise.
 */
export function rimSpiresSkipReason(
  ring: RingSpec | null | undefined,
  camH: number,
  camGroundH: number,
): 'none' | 'cylinder-capped' | 'no-rim-wall' | 'underground' {
  if (!ring) return 'no-rim-wall';
  if (ring.ends === 'caps') return 'cylinder-capped';
  if (
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    !Number.isFinite(ring.rimWallHeightM) ||
    ring.rimWallHeightM <= 0
  ) {
    return 'no-rim-wall';
  }
  if (
    Number.isFinite(camH) &&
    Number.isFinite(camGroundH) &&
    camH < camGroundH - RIM_SPIRES_UNDERGROUND_MARGIN_M
  ) {
    return 'underground';
  }
  return 'none';
}

/** Computes exact world-anchored circumferential sector spacing & count for a Ringworld's rim walls. */
export function computeRimSpireSectorGrid(ring: RingSpec): {
  readonly rimH: number;
  readonly cellsAround: number;
  readonly actualCellS: number;
} {
  const C = ring.circumferenceM;
  const rimH = clamp(ring.rimWallHeightM, 200, 1_600_000);
  const targetCellS = clamp(rimH * 2.4, 1_600, 5_000_000);
  const cellsAround = Math.max(8, Math.round(C / targetCellS));
  const actualCellS = C / cellsAround;
  return { rimH, cellsAround, actualCellS };
}

// Dredged spill-mountain geological palettes (linear RGB: slate-obsidian, highland granite,
// iron-ochre shale, alpine gneiss).
const SPIRE_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.24, 0.27, 0.33],
  [0.32, 0.31, 0.29],
  [0.36, 0.28, 0.23],
  [0.26, 0.3, 0.31],
];

/**
 * Deterministically evaluates and packs Rim-Wall Containment Buttresses, Jagged Spill-Mountain
 * Spires, and Sunlit Stratospheric Cloud-Shelf Caps along both spinward (`+W/2`) and
 * antispinward (`-W/2`) open Ringworld edges. Zero heap allocations per call when `outResult`
 * is reused.
 */
export function packRimSpiresInto(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  scratch: RimSpiresPackScratch,
  outResult?: RimSpiresPackResult,
): number {
  if (outResult) {
    outResult.totalCount = 0;
    outResult.spinwardCount = 0;
    outResult.antispinwardCount = 0;
  }

  if (
    ring.ends === 'caps' ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    !Number.isFinite(ring.rimWallHeightM) ||
    ring.rimWallHeightM <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    return 0;
  }

  const C = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const rimH = clamp(ring.rimWallHeightM, 200, 1_600_000);
  const targetCellS = clamp(rimH * 2.4, 1_600, 5_000_000);
  const cellsAround = Math.max(8, Math.round(C / targetCellS));
  const actualCellS = C / cellsAround;
  const spanCells = Math.min(Math.floor(cellsAround / 2), RIM_SPIRES_HALF_SPAN_CELLS);

  const g = Math.max(0.1, finiteOr(ring.gravityG, 1));
  const atmoDensity = clamp(finiteOr(ring.atmosphere?.density, 1), 0, 2);
  const atmoHaze = clamp(finiteOr(ring.atmosphere?.haze, 0.25), 0, 1);
  // Air shell scale height (~60 km at 1g, capped to 95% of rim wall height just like sky/geometry.ts).
  const airThickM = Math.min(60_000 / g, Math.max(100, rimH * 0.95));
  const hasClouds = atmoDensity > 0.04;
  const baseCloudAlpha = hasClouds
    ? clamp((atmoDensity - 0.04) * 0.85 + atmoHaze * 0.35, 0.15, 1.0)
    : 0.0;

  // Inward spill-mountain talus depth scales with rim wall height, bounded cleanly inside the ring floor.
  const baseInwardDepthM = clamp(rimH * 1.45, 900, Math.min(halfW * 0.24, rimH * 2.0));
  // Aerial-perspective reference distance scales cleanly with ring width & atmospheric density.
  const hazeDistRefM =
    atmoDensity <= 0.01
      ? 1e12
      : clamp(
          (halfW * 1.35) / Math.max(0.25, atmoDensity * (0.65 + atmoHaze * 0.9)),
          12_000,
          1.6e9,
        );

  const seedU32 = rimSpireRingSeedToU32(ring.seed);
  const camAbsS = wrapRimSpiresAbsS(cam.ts0, cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.88, safeFov * 0.9 + 0.52));
  const closeKeepDist = Math.max(actualCellS * 2.5, rimH * 2.5);
  const closeKeepSq = closeKeepDist * closeKeepDist;

  const out = scratch.instances;
  const maxInstances = Math.floor(out.length / RIM_SPIRE_INSTANCE_FLOATS);
  let count = 0;
  let spinwardCount = 0;
  let antispinwardCount = 0;

  // Visit nearer rim wall first so even tight custom instance caps favor the closer wall.
  const firstSide = cam.u >= 0 ? 1 : -1;
  for (let sideIdx = 0; sideIdx < 2 && count < maxInstances; sideIdx++) {
    const side = sideIdx === 0 ? firstSide : -firstSide;
    const sideBit = side > 0 ? 1 : 2;
    const uWall = side * halfW;
    const duWall = uWall - cam.u;
    // Proper 180-degree planar rotation (det = sideSign^2 = +1) preserving outward CW winding:
    // `-W/2` wall (`side = -1`) faces `+u` (`sideSign = +1`); `+W/2` wall (`side = +1`) faces `-u` (`sideSign = -1`).
    const sideSign = -side;

    for (let dsCell = -spanCells; dsCell <= spanCells && count < maxInstances; dsCell++) {
      if (cellsAround % 2 === 0 && dsCell === spanCells && spanCells * 2 === cellsAround) {
        continue;
      }
      const cs = floorMod(camCellS + dsCell, cellsAround);
      const jitter = (hashRimSpireToUnit(hashRimSpireCell(seedU32, sideBit, cs, 17)) - 0.5) * 0.16;
      const centerS = floorMod((cs + 0.5 + jitter) * actualCellS, C);
      const ds = deltaWrapped(camAbsS, centerS, C);

      const horizSq = ds * ds + duWall * duWall;
      if (horizSq > closeKeepSq) {
        const horiz = Math.sqrt(horizSq);
        if ((ds * fwdS + duWall * fwdU) / horiz < coneCos) continue;
      }

      const hVar = hashRimSpireToUnit(hashRimSpireCell(seedU32, sideBit, cs, 31));
      const spireVar = hashRimSpireToUnit(hashRimSpireCell(seedU32, sideBit, cs, 53));
      const depthVar = hashRimSpireToUnit(hashRimSpireCell(seedU32, sideBit, cs, 71));
      const cloudVar = hashRimSpireToUnit(hashRimSpireCell(seedU32, sideBit, cs, 97));
      const phaseVar = hashRimSpireToUnit(hashRimSpireCell(seedU32, sideBit, cs, 113));
      const palHash = hashRimSpireCell(seedU32, sideBit, cs, 139);
      const pal = SPIRE_PALETTES[palHash % SPIRE_PALETTES.length] as readonly [
        number,
        number,
        number,
      ];

      const buttressHeightM = rimH * (0.9 + 0.1 * hVar);
      // Spill-mountain peaks pile up dramatically against the scrith buttress wall, reaching well
      // into the stratosphere (on orbital 1 km walls ~60-90% of wall height; on 1,600 km Niven
      // walls ~45-78% of wall height for dramatic horizon silhouettes).
      const maxSpireRatio = Math.min(0.92, Math.max(0.54, (airThickM * 2.4) / buttressHeightM));
      const minSpireRatio = Math.min(maxSpireRatio - 0.12, 0.44);
      const spireHeightFrac = clamp(
        minSpireRatio + (maxSpireRatio - minSpireRatio) * spireVar,
        0.38,
        0.92,
      );
      const inwardDepthM = baseInwardDepthM * (0.78 + 0.44 * depthVar);

      // Stratospheric cloud-shelf cap clings to the upper spire shoulders inside the air shell.
      const airFrac = clamp(airThickM / buttressHeightM, 0.08, 0.92);
      const cloudShelfFrac = hasClouds
        ? clamp(Math.min(spireHeightFrac * 0.84, airFrac * (0.58 + 0.28 * cloudVar)), 0.18, 0.74)
        : 0.0;
      const cloudAlpha = hasClouds ? baseCloudAlpha * (0.65 + 0.35 * cloudVar) : 0.0;
      const snowLineFrac = clamp(0.46 + 0.22 * (1 - spireVar), 0.42, 0.72);
      const tintVar = 0.88 + 0.24 * phaseVar;

      const o = count * RIM_SPIRE_INSTANCE_FLOATS;
      out[o] = ds;
      out[o + 1] = duWall;
      out[o + 2] = 0.0;
      out[o + 3] = actualCellS;

      out[o + 4] = inwardDepthM;
      out[o + 5] = buttressHeightM;
      out[o + 6] = spireHeightFrac;
      out[o + 7] = sideSign;

      out[o + 8] = pal[0] * tintVar;
      out[o + 9] = pal[1] * tintVar;
      out[o + 10] = pal[2] * tintVar;
      out[o + 11] = phaseVar;

      out[o + 12] = cloudShelfFrac;
      out[o + 13] = cloudAlpha;
      out[o + 14] = hazeDistRefM;
      out[o + 15] = snowLineFrac;

      count++;
      if (side > 0) spinwardCount++;
      else antispinwardCount++;
    }
  }

  if (outResult) {
    outResult.totalCount = count;
    outResult.spinwardCount = spinwardCount;
    outResult.antispinwardCount = antispinwardCount;
  }
  return count;
}

/** Default signed terrain height sampler used for underground fast-skip checks. */
export const DEFAULT_RIM_SPIRES_GROUND_SAMPLER: RimSpiresGroundSampler = syntheticHeightRaw;
