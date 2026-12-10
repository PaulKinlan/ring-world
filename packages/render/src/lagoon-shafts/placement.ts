// Deterministic sunlit coral-atoll & lagoon underwater light shafts placement
// (`?flags=lagoon-shafts`, unused order 321 = PASS_ORDER.clouds + 11).
// Wrap-safe 56 m concentric outward shallow-water grid (`-16 m <= h <= -1.2 m`) with warm-frame
// 0-probe cell cache, zero per-frame allocations, generator-aware gating ('lagoon-rich' on
// coral-atoll-v1 / archipelago-v1 / braided-delta-v1 / alpine-fjord-v1 / glacial-lagoons-v1,
// strict 0-draw 'excluded-biome' skip on desert-dunes-v1 / salt-flats-v1 / mesa-buttes-v1 /
// volcanic-caldera-v1 / glacial-icecap-v1), strict pre-probe O'Neill Option B glass window-strip
// exclusion (even 6 & odd 3 bands, 1.5% + half-span margin so recessed `-8 m` structural glass
// NEVER renders underwater shafts), and strict 0-draw skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  getLagoonShaftsWasmKernel,
  LAGOON_SHAFTS_ANCHOR_F64_STRIDE,
  LAGOON_SHAFTS_MAX_WASM_CELLS,
  type LagoonShaftsWasmKernel,
} from './wasm/index.ts';

/** Feature flag gating sunlit lagoon underwater light shafts (`?flags=lagoon-shafts`). */
export const LAGOON_SHAFTS_FLAG = 'lagoon-shafts';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 11 = 321` (strictly before `PASS_ORDER.resolve` `800`).
 */
export const LAGOON_SHAFTS_PASS_ORDER = PASS_ORDER.clouds + 11; // 321

/** Single instanced refracted underwater light curtain quad (`draw(6, visible)`). */
export const LAGOON_SHAFTS_VERTS_PER_INSTANCE = 6;
/** Maximum visible lagoon underwater light shafts per frame (`low: 32`, `high: 64`). */
export const LAGOON_SHAFTS_MAX_INSTANCES = 64;
export const LAGOON_SHAFTS_LOW_INSTANCES = 32;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const LAGOON_SHAFTS_INSTANCE_FLOATS = 12;
export const LAGOON_SHAFTS_INSTANCE_BYTES = LAGOON_SHAFTS_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const LAGOON_SHAFTS_UNIFORM_FLOATS = 16;
export const LAGOON_SHAFTS_UNIFORM_BYTES = LAGOON_SHAFTS_UNIFORM_FLOATS * 4;

/** Minimum solar elevation (rad) & solar visibility required to project underwater sun shafts. */
export const LAGOON_SHAFTS_MIN_SUN_ELEV_RAD = 0.1;
export const LAGOON_SHAFTS_MIN_SUN_VIS = 0.12;
/** Maximum camera AGL above sea level (m) beyond which subsurface light shafts fast-skip. */
export const LAGOON_SHAFTS_MAX_ALT_M = 220;
/** Clear shallow reef/lagoon depth band (`-16.0 m <= h <= -1.2 m`). */
export const LAGOON_SHAFTS_MIN_WATER_H_M = -16.0;
export const LAGOON_SHAFTS_MAX_WATER_H_M = -1.2;
/** WCAG-calm premultiplied HDR cap (`<= 0.34`). */
export const LAGOON_SHAFTS_HDR_CAP = 0.34;
/** Default shallow-water grid cell size (56 m) and search radius (`+-8` -> 448 m). */
export const LAGOON_SHAFTS_CELL_SIZE_M = 56;
export const LAGOON_SHAFTS_GRID_RADIUS = 8;
export const LAGOON_SHAFTS_FAR_FADE_M = 448;

const WINDOW_STRIP_MARGIN = 0.015;
const MAX_REFRACT_TILT_SPAN_M = 12;

const LAGOON_RICH_GENERATORS = new Set<string>([
  'coral-atoll-v1',
  'archipelago-v1',
  'braided-delta-v1',
  'alpine-fjord-v1',
  'glacial-lagoons-v1',
]);
const EXCLUDED_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
  'glacial-icecap-v1',
]);

export type LagoonShaftsBiomeMode = 'lagoon-rich' | 'standard' | 'excluded-biome';

export type LagoonShaftsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'excluded-biome'
  | 'night'
  | 'high-altitude'
  | 'no-shallows'
  | 'zero-viewport';

export interface LagoonShaftsPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: LagoonShaftsSkipReason;
  usedF16: boolean;
  lastUploadedBytes?: number;
}

export type LagoonShaftsHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultLagoonShaftsHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackLagoonShaftsOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly spawnChance?: number;
}

export interface PackLagoonShaftsResult {
  readonly skipReason: LagoonShaftsSkipReason;
  readonly visibleCount: number;
  readonly cacheHit: boolean;
  readonly probesThisFrame: number;
}

interface CachedLagoonShaftAnchor {
  readonly absS: number;
  readonly absU: number;
  readonly floorZ: number;
  readonly halfWidthM: number;
  readonly beamDepthM: number;
  readonly spreadFactor: number;
  readonly rippleFreq: number;
  readonly seed01: number;
  readonly intensity: number;
  readonly phase01: number;
  readonly clarityWeight: number;
  readonly bandBias: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hashCell(seedLo: number, ix: number, iy: number, salt: number): number {
  let h = (seedLo ^ Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ salt) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function seedLowBits(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    return Number(BigInt.asUintN(32, seed ^ (seed >> 17n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x3a9c74d1;
}

function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function mulModFinite(a: number, b: number, mod: number): number {
  const aMod = floorMod(a, mod);
  const bMod = floorMod(b, mod);
  const direct = aMod * bMod;
  if (Number.isFinite(direct)) {
    return normalizeZero(floorMod(direct, mod));
  }
  const bInt = Math.trunc(bMod);
  let res = normalizeZero(floorMod(aMod * (bMod - bInt), mod));
  let cur = aMod;
  let rem = bInt;
  while (rem > 0) {
    if (rem % 2 === 1) {
      res = floorMod(res + cur, mod);
    }
    rem = Math.floor(rem / 2);
    if (rem > 0) {
      cur = floorMod(cur + cur, mod);
    }
  }
  return normalizeZero(res);
}

/**
 * Overflow-safe circumferential wrap `(ts0 * TILE_BASE_M + s) mod circumferenceM`
 * without forming `ts0 * TILE_BASE_M` directly (stays exact even near `Number.MAX_VALUE`).
 */
export function wrapLagoonShaftsAbsS(ts0: number, s: number, circumferenceM: number): number {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    const raw = safeTs0 * TILE_BASE_M + safeS;
    return Number.isFinite(raw) ? normalizeZero(raw) : 0;
  }
  const tsMod = mulModFinite(safeTs0, TILE_BASE_M, circumferenceM);
  const sMod = floorMod(safeS, circumferenceM);
  return normalizeZero(floorMod(tsMod + sMod, circumferenceM));
}

/**
 * Number of alternating O'Neill Option B `(land + window)` strip pairs for `ring` (`0` for open
 * rings or Option A continuous land).
 */
export function lagoonShaftsOneillBandPairCount(ring: RingSpec | null | undefined): number {
  return windowBandPairCount(ring);
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[-C/2, +C/2)`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/**
 * Classifies generator suitability for sunlit shallow-lagoon underwater light shafts:
 * - `'excluded-biome'` (`0`-draw skip): `desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`,
 *   `volcanic-caldera-v1`, `glacial-icecap-v1`
 * - `'lagoon-rich'`: `coral-atoll-v1`, `archipelago-v1`, `braided-delta-v1`, `alpine-fjord-v1`,
 *   `glacial-lagoons-v1`
 * - `'standard'`: `ring-v1`, `oneill-banded-v1`, `oneill-habitat-v1`, etc.
 */
export function lagoonShaftsBiomeMode(ring: RingSpec | null | undefined): LagoonShaftsBiomeMode {
  const gen = typeof ring?.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (EXCLUDED_GENERATORS.has(gen)) return 'excluded-biome';
  if (LAGOON_RICH_GENERATORS.has(gen)) return 'lagoon-rich';
  return 'standard';
}

/**
 * True when circumferential coordinate `absSM` (or either light-curtain span edge `absSM +- halfSpanM`)
 * falls inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles both even (`6`) and odd (`3`) band counts cleanly so recessed `-8 m` Option B structural
 * glass NEVER renders underwater light shafts.
 */
export function isLagoonShaftInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
  halfSpanM = 0,
): boolean {
  const pairs = lagoonShaftsOneillBandPairCount(ring);
  if (!ring || pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0 || !Number.isFinite(absSM)) return false;
  const safeHalfSpan = Number.isFinite(halfSpanM) ? Math.max(0, halfSpanM) : 0;
  const spanNorm = safeHalfSpan / circ;
  const margin = WINDOW_STRIP_MARGIN + spanNorm;
  const sNorm = floorMod(absSM, circ) / circ;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, floorMod(sNorm + margin, 1))) return true;
  if (isOneillWindowStrip(ring, floorMod(sNorm - margin, 1))) return true;
  return false;
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when disabled,
 * wrecked, excluded biome, night (`sunElevRad < 0.10` or `sunVisible <= 0.12`), or
 * above `220 m` altitude AGL.
 */
export function lagoonShaftsSkipReason(
  ring: RingSpec | null | undefined,
  sunElevRad: number,
  sunVisible: number,
  camAltM: number,
  active = true,
): LagoonShaftsSkipReason {
  if (!active || !ring) return 'disabled';
  if (typeof ring.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked') {
    return 'wrecked';
  }
  if (lagoonShaftsBiomeMode(ring) === 'excluded-biome') return 'excluded-biome';
  if (
    !Number.isFinite(sunElevRad) ||
    sunElevRad < LAGOON_SHAFTS_MIN_SUN_ELEV_RAD ||
    !Number.isFinite(sunVisible) ||
    sunVisible <= LAGOON_SHAFTS_MIN_SUN_VIS
  ) {
    return 'night';
  }
  if (!Number.isFinite(camAltM) || camAltM > LAGOON_SHAFTS_MAX_ALT_M) return 'high-altitude';
  return 'ok';
}

let activeWasmOwner: LagoonShaftsCellCache | null = null;
let activeWasmKernel: LagoonShaftsWasmKernel | null = null;
const SYNC_CACHE_HIT = { cacheHit: true, probes: 0 } as const;

/** Warm-frame 0-probe cache storing discovered sunlit shallow-lagoon underwater shaft anchors. */
export class LagoonShaftsCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: LagoonShaftsHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #spawnChance = 0;
  #anchorCount = 0;
  #flatAnchors: Float64Array | null = null;
  #hasFlatSnapshot = false;
  #residentKernel: LagoonShaftsWasmKernel | null = null;
  #anchorsDirty = false;
  readonly #anchorsList: CachedLagoonShaftAnchor[] = [];

  get anchors(): readonly CachedLagoonShaftAnchor[] {
    if (this.#anchorsDirty) {
      this.#rebuildAnchorObjects();
    }
    return this.#anchorsList;
  }

  /** @internal */
  get _anchorCount(): number {
    return this.#anchorCount;
  }

  clear(): void {
    this.#ringRef = null;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.#anchorCount = 0;
    this.#hasFlatSnapshot = false;
    this.#residentKernel = null;
    this.#anchorsDirty = false;
    this.#anchorsList.length = 0;
    if (activeWasmOwner === this) {
      activeWasmOwner = null;
    }
  }

  #ensureFlatCapacity(neededAnchors: number): Float64Array {
    const neededFloats = neededAnchors * LAGOON_SHAFTS_ANCHOR_F64_STRIDE;
    if (this.#flatAnchors === null || this.#flatAnchors.length < neededFloats) {
      this.#flatAnchors = new Float64Array(neededFloats);
    }
    return this.#flatAnchors;
  }

  #snapshotFromKernel(k: LagoonShaftsWasmKernel): void {
    if (this.#hasFlatSnapshot || this.#anchorCount === 0) {
      this.#hasFlatSnapshot = true;
      return;
    }
    const floats = this.#anchorCount * LAGOON_SHAFTS_ANCHOR_F64_STRIDE;
    const dst = this.#ensureFlatCapacity(this.#anchorCount);
    dst.set(k.anchorsF64.subarray(0, floats));
    this.#hasFlatSnapshot = true;
  }

  /** @internal */
  _ensureResidentInWasm(k: LagoonShaftsWasmKernel): boolean {
    if (this.#anchorCount > LAGOON_SHAFTS_MAX_WASM_CELLS) return false;
    if (activeWasmOwner === this && activeWasmKernel === k) return true;
    if (activeWasmOwner !== null && activeWasmOwner !== this && activeWasmKernel === k) {
      activeWasmOwner.#snapshotFromKernel(k);
    }
    if (this.#anchorCount > 0) {
      const floats = this.#anchorCount * LAGOON_SHAFTS_ANCHOR_F64_STRIDE;
      if (this.#hasFlatSnapshot && this.#flatAnchors !== null) {
        k.anchorsF64.set(this.#flatAnchors.subarray(0, floats));
      } else if (this.#residentKernel !== null) {
        this.#snapshotFromKernel(this.#residentKernel);
        if (this.#flatAnchors !== null) {
          k.anchorsF64.set(this.#flatAnchors.subarray(0, floats));
        }
      } else {
        return false;
      }
    }
    this.#residentKernel = k;
    activeWasmOwner = this;
    activeWasmKernel = k;
    return true;
  }

  #rebuildAnchorObjects(): void {
    this.#anchorsDirty = false;
    this.#anchorsList.length = 0;
    if (this.#anchorCount === 0) return;

    let src: Float64Array | null = null;
    if (activeWasmOwner === this && activeWasmKernel !== null && !this.#hasFlatSnapshot) {
      src = activeWasmKernel.anchorsF64;
    } else if (this.#hasFlatSnapshot && this.#flatAnchors !== null) {
      src = this.#flatAnchors;
    } else if (this.#residentKernel !== null) {
      this.#snapshotFromKernel(this.#residentKernel);
      src = this.#flatAnchors;
    }
    if (src === null) return;

    for (let i = 0; i < this.#anchorCount; i += 1) {
      const off = i * LAGOON_SHAFTS_ANCHOR_F64_STRIDE;
      this.#anchorsList.push({
        absS: src[off + 0] as number,
        absU: src[off + 1] as number,
        floorZ: src[off + 2] as number,
        halfWidthM: src[off + 3] as number,
        beamDepthM: src[off + 4] as number,
        spreadFactor: src[off + 5] as number,
        rippleFreq: src[off + 6] as number,
        seed01: src[off + 7] as number,
        intensity: src[off + 8] as number,
        phase01: src[off + 9] as number,
        clarityWeight: src[off + 10] as number,
        bandBias: src[off + 11] as number,
      });
    }
  }

  sync(
    ring: RingSpec,
    sampler: LagoonShaftsHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    spawnChance: number,
    forceTs = false,
  ): { cacheHit: boolean; probes: number } {
    if (
      this.#ringRef === ring &&
      this.#samplerRef === sampler &&
      this.#centerCellS === centerCellS &&
      this.#centerCellU === centerCellU &&
      this.#cellSizeM === cellSizeM &&
      this.#gridRadius === gridRadius &&
      this.#spawnChance === spawnChance
    ) {
      return SYNC_CACHE_HIT;
    }

    this.#ringRef = ring;
    this.#samplerRef = sampler;
    this.#centerCellS = centerCellS;
    this.#centerCellU = centerCellU;
    this.#cellSizeM = cellSizeM;
    this.#gridRadius = gridRadius;
    this.#spawnChance = spawnChance;
    this.#anchorCount = 0;
    this.#hasFlatSnapshot = false;
    this.#anchorsDirty = true;
    this.#anchorsList.length = 0;

    const biomeMode = lagoonShaftsBiomeMode(ring);
    if (biomeMode === 'excluded-biome') {
      return { cacheHit: false, probes: 0 };
    }

    const effectiveSpawn = biomeMode === 'lagoon-rich' ? spawnChance : spawnChance * 0.65;
    const circ = ring.circumferenceM;
    const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
    const halfWidth = ring.widthM * 0.5 - cellSizeM;
    const seedLo = seedLowBits(ring.seed);
    const biomeScale = biomeMode === 'lagoon-rich' ? 1.0 : 0.78;
    const bands = windowBandPairCount(ring);

    const k = forceTs ? null : getLagoonShaftsWasmKernel();
    if (
      k !== null &&
      gridRadius <= 14 &&
      Number.isFinite(circ) &&
      circ > 0 &&
      circ <= 1e15 &&
      Number.isFinite(cellSizeM) &&
      Number.isFinite(halfWidth)
    ) {
      if (activeWasmOwner !== null && activeWasmOwner !== this && activeWasmKernel === k) {
        activeWasmOwner.#snapshotFromKernel(k);
      }
      const candCount = k.exports.prepLagoonCells(
        seedLo,
        centerCellS,
        centerCellU,
        totalCellsS,
        cellSizeM,
        circ,
        halfWidth,
        gridRadius,
        effectiveSpawn,
        bands,
      );
      const { candAbsS, candAbsU, candH } = k;
      for (let idx = 0; idx < candCount; idx += 1) {
        candH[idx] = sampler(ring, candAbsS[idx] as number, candAbsU[idx] as number);
      }
      this.#anchorCount = k.exports.evalLagoonAnchors(candCount, seedLo, biomeScale);
      this.#residentKernel = k;
      activeWasmOwner = this;
      activeWasmKernel = k;
      return { cacheHit: false, probes: candCount };
    }

    let probes = 0;
    const maxCells = (gridRadius * 2 + 1) * (gridRadius * 2 + 1);
    const dst = this.#ensureFlatCapacity(maxCells);
    let outCount = 0;

    // Concentric outward shell traversal ensures 360-degree symmetric underwater shaft placement
    // around the camera even when maxInstances caps over wide clear coral reefs.
    const tryCell = (dsCell: number, duCell: number): void => {
      const cellS = floorMod(centerCellS + dsCell, totalCellsS);
      const cellU = centerCellU + duCell;

      const roll = hashCell(seedLo, cellS, cellU, 0x1b47);
      if (roll > effectiveSpawn) return;

      const jS = hashCell(seedLo, cellS, cellU, 0x2e89);
      const jU = hashCell(seedLo, cellS, cellU, 0x42c3);
      const absS = floorMod((cellS + 0.16 + 0.68 * jS) * cellSizeM, circ);
      const absU = (cellU + 0.16 + 0.68 * jU) * cellSizeM;
      if (Math.abs(absU) > halfWidth) return;

      const rSpan = hashCell(seedLo, cellS, cellU, 0x56f1);
      const halfWidthM = 9 + rSpan * 13; // 18..44 m shimmering light-curtain span

      // Strictly exclude O'Neill Option B glass window strips BEFORE probing bathymetry so
      // recessed `-8 m` Option B structural glass NEVER receives underwater light shafts!
      if (isLagoonShaftInOneillWindow(ring, absS, halfWidthM + MAX_REFRACT_TILT_SPAN_M)) return;

      const h = sampler(ring, absS, absU);
      probes += 1;
      if (
        !Number.isFinite(h) ||
        h < LAGOON_SHAFTS_MIN_WATER_H_M ||
        h > LAGOON_SHAFTS_MAX_WATER_H_M
      ) {
        return;
      }

      const rSpread = hashCell(seedLo, cellS, cellU, 0x6b2d);
      const rRipple = hashCell(seedLo, cellS, cellU, 0x7f65);
      const rPhase = hashCell(seedLo, cellS, cellU, 0x93a1);
      const rSeed = hashCell(seedLo, cellS, cellU, 0xa7d9);
      const rBand = hashCell(seedLo, cellS, cellU, 0xbc13);

      // Crystal-clear tropical/fjord water clarity peaks between -2.5 m and -11 m depth.
      const shallowFade = smoothstep(-1.2, -3.0, h);
      const deepFade = 1 - smoothstep(-12.5, -16.0, h);
      const clarityWeight = clamp(0.35 + 0.65 * shallowFade * deepFade, 0.25, 1.0);

      const floorZ = h + 0.12;
      const beamDepthM = clamp(-0.05 - floorZ, 1.0, 15.8);
      const spreadFactor = 0.22 + 0.34 * rSpread;
      const rippleFreq = 0.85 + 0.55 * rRipple;
      const intensity = clamp(biomeScale * clarityWeight * (0.72 + 0.28 * rSpan), 0.28, 1.0);

      const off = outCount * LAGOON_SHAFTS_ANCHOR_F64_STRIDE;
      dst[off + 0] = absS;
      dst[off + 1] = absU;
      dst[off + 2] = floorZ;
      dst[off + 3] = halfWidthM;
      dst[off + 4] = beamDepthM;
      dst[off + 5] = spreadFactor;
      dst[off + 6] = rippleFreq;
      dst[off + 7] = rSeed;
      dst[off + 8] = intensity;
      dst[off + 9] = rPhase;
      dst[off + 10] = clarityWeight;
      dst[off + 11] = (rBand - 0.5) * 0.4;
      outCount += 1;
    };

    tryCell(0, 0);
    for (let shell = 1; shell <= gridRadius; shell += 1) {
      for (let d = -shell; d <= shell; d += 1) {
        tryCell(d, -shell);
        tryCell(d, shell);
      }
      for (let d = -shell + 1; d <= shell - 1; d += 1) {
        tryCell(-shell, d);
        tryCell(shell, d);
      }
    }

    this.#anchorCount = outCount;
    this.#hasFlatSnapshot = true;
    this.#residentKernel = null;
    if (activeWasmOwner === this) {
      activeWasmOwner = null;
    }
    return { cacheHit: false, probes };
  }
}

/** Pure TypeScript reference implementation of `packLagoonShaftsInto` (used on fallback/tests). */
export function packLagoonShaftsIntoTs(
  out: Float32Array,
  cache: LagoonShaftsCellCache,
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camAltM: number,
  sunElevRad: number,
  sunVisible: number,
  sampler: LagoonShaftsHeightSampler = defaultLagoonShaftsHeightSampler,
  active = true,
  options?: PackLagoonShaftsOptions,
): PackLagoonShaftsResult {
  return packLagoonShaftsImpl(
    out,
    cache,
    ring,
    camS,
    camU,
    camAltM,
    sunElevRad,
    sunVisible,
    sampler,
    active,
    options,
    true,
  );
}

/**
 * Packs visible sunlit coral-atoll & lagoon underwater light shaft instances into `out`
 * (`3 x vec4<f32>` = 48 B per instance) with zero per-frame allocations and warm 0-probe caching.
 */
export function packLagoonShaftsInto(
  out: Float32Array,
  cache: LagoonShaftsCellCache,
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camAltM: number,
  sunElevRad: number,
  sunVisible: number,
  sampler: LagoonShaftsHeightSampler = defaultLagoonShaftsHeightSampler,
  active = true,
  options?: PackLagoonShaftsOptions,
): PackLagoonShaftsResult {
  return packLagoonShaftsImpl(
    out,
    cache,
    ring,
    camS,
    camU,
    camAltM,
    sunElevRad,
    sunVisible,
    sampler,
    active,
    options,
    false,
  );
}

function packLagoonShaftsImpl(
  out: Float32Array,
  cache: LagoonShaftsCellCache,
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camAltM: number,
  sunElevRad: number,
  sunVisible: number,
  sampler: LagoonShaftsHeightSampler,
  active: boolean,
  options: PackLagoonShaftsOptions | undefined,
  forceTs: boolean,
): PackLagoonShaftsResult {
  const skip = lagoonShaftsSkipReason(ring, sunElevRad, sunVisible, camAltM, active);
  if (skip !== 'ok' || !ring) {
    return { skipReason: skip, visibleCount: 0, cacheHit: false, probesThisFrame: 0 };
  }

  const cellSizeM = Math.max(16, options?.cellSizeM ?? LAGOON_SHAFTS_CELL_SIZE_M);
  const gridRadius = Math.max(1, Math.min(14, options?.gridRadius ?? LAGOON_SHAFTS_GRID_RADIUS));
  const maxInstances = Math.max(
    1,
    Math.min(
      Math.floor(out.length / LAGOON_SHAFTS_INSTANCE_FLOATS),
      options?.maxInstances ?? LAGOON_SHAFTS_MAX_INSTANCES,
    ),
  );
  const spawnChance = clamp(options?.spawnChance ?? 0.74, 0.05, 1);

  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0 || !Number.isFinite(camS) || !Number.isFinite(camU)) {
    return { skipReason: 'no-shallows', visibleCount: 0, cacheHit: false, probesThisFrame: 0 };
  }
  const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
  const wrappedCamS = floorMod(camS, circ);
  const centerCellS = floorMod(Math.floor(wrappedCamS / cellSizeM), totalCellsS);
  const centerCellU = Math.floor(camU / cellSizeM);

  const syncRes = cache.sync(
    ring,
    sampler,
    centerCellS,
    centerCellU,
    cellSizeM,
    gridRadius,
    spawnChance,
    forceTs,
  );

  const anchorCount = cache._anchorCount;
  if (anchorCount === 0) {
    return {
      skipReason: 'no-shallows',
      visibleCount: 0,
      cacheHit: syncRes.cacheHit,
      probesThisFrame: syncRes.probes,
    };
  }

  const farDistM = Math.max(cellSizeM * gridRadius, LAGOON_SHAFTS_FAR_FADE_M);
  const farDistSq = farDistM * farDistM;
  const sunStrength = clamp(
    sunVisible * smoothstep(LAGOON_SHAFTS_MIN_SUN_ELEV_RAD, 0.36, sunElevRad),
    0.22,
    1.0,
  );

  const k = forceTs ? null : getLagoonShaftsWasmKernel();
  if (
    k !== null &&
    maxInstances <= LAGOON_SHAFTS_MAX_WASM_CELLS &&
    circ > 0 &&
    Math.abs(camS) < 4 * circ &&
    Number.isFinite(camU) &&
    Number.isFinite(farDistSq) &&
    cache._ensureResidentInWasm(k)
  ) {
    const visible = k.exports.packLagoonShafts(
      anchorCount,
      camS,
      camU,
      circ,
      farDistSq,
      sunStrength,
      maxInstances,
    );
    if (visible > 0) {
      const slice =
        visible < k.outSlices.length
          ? (k.outSlices[visible] as Float32Array)
          : k.outF32.subarray(0, visible * LAGOON_SHAFTS_INSTANCE_FLOATS);
      out.set(slice);
      return {
        skipReason: 'ok',
        visibleCount: visible,
        cacheHit: syncRes.cacheHit,
        probesThisFrame: syncRes.probes,
      };
    }
    return {
      skipReason: 'no-shallows',
      visibleCount: 0,
      cacheHit: syncRes.cacheHit,
      probesThisFrame: syncRes.probes,
    };
  }

  const anchors = cache.anchors;
  let visible = 0;
  for (let i = 0; i < anchors.length && visible < maxInstances; i += 1) {
    const a = anchors[i];
    if (!a) continue;
    const dS = wrapDeltaS(a.absS, camS, circ);
    const dU = a.absU - camU;
    const distSq = dS * dS + dU * dU;
    if (distSq > farDistSq) continue;

    const base = visible * LAGOON_SHAFTS_INSTANCE_FLOATS;
    // vec4 posSpan = (deltaS, deltaU, floorZ, halfWidthM)
    out[base + 0] = dS;
    out[base + 1] = dU;
    out[base + 2] = a.floorZ;
    out[base + 3] = a.halfWidthM;
    // vec4 shape = (beamDepthM, spreadFactor, rippleFreq, seed01)
    out[base + 4] = a.beamDepthM;
    out[base + 5] = a.spreadFactor;
    out[base + 6] = a.rippleFreq;
    out[base + 7] = a.seed01;
    // vec4 attrib = (intensity, phase01, clarityWeight, bandBias)
    out[base + 8] = clamp(a.intensity * sunStrength, 0.2, 1.0);
    out[base + 9] = a.phase01;
    out[base + 10] = a.clarityWeight;
    out[base + 11] = a.bandBias;
    visible += 1;
  }

  if (visible === 0) {
    return {
      skipReason: 'no-shallows',
      visibleCount: 0,
      cacheHit: syncRes.cacheHit,
      probesThisFrame: syncRes.probes,
    };
  }

  return {
    skipReason: 'ok',
    visibleCount: visible,
    cacheHit: syncRes.cacheHit,
    probesThisFrame: syncRes.probes,
  };
}
