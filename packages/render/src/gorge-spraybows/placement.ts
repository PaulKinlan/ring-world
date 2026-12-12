// Deterministic sunlit gorge & cascade mist spray-bows placement
// (`?flags=gorge-spraybows`, unused order 396 = PASS_ORDER.clouds + 86).
// Wrap-safe 72 m concentric outward gorge/cascade grid with warm-frame 0-probe cell cache,
// zero per-frame allocations, steep wet cliff/gorge relief detection near water/lowlands,
// generator-aware gating ('gorge-rich' on karst-towers-v1 / alpine-fjord-v1 / cloud-forest-v1 /
// braided-delta-v1, strict 0-draw 'dry-biome' skip on desert-dunes-v1 / salt-flats-v1 /
// mesa-buttes-v1 / volcanic-caldera-v1 / glacial-icecap-v1), strict O'Neill Option B glass
// window-strip exclusion (even 6 & odd 3 bands, 1.5% + half-span margin pre-probe), and
// strict 0-draw skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating sunlit gorge & cascade mist spray-bows (`?flags=gorge-spraybows`). */
export const GORGE_SPRAYBOWS_FLAG = 'gorge-spraybows';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 86 = 396` (strictly before `PASS_ORDER.resolve` `800`).
 */
export const GORGE_SPRAYBOWS_PASS_ORDER = PASS_ORDER.clouds + 86; // 396

/** Single instanced vertical mist spray-bow billboard quad (`draw(6, visible)`). */
export const GORGE_SPRAYBOWS_VERTS_PER_INSTANCE = 6;
/** Maximum visible gorge mist spray-bows per frame (`low: 24`, `high: 48`). */
export const GORGE_SPRAYBOWS_MAX_INSTANCES = 48;
export const GORGE_SPRAYBOWS_LOW_INSTANCES = 24;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const GORGE_SPRAYBOWS_INSTANCE_FLOATS = 12;
export const GORGE_SPRAYBOWS_INSTANCE_BYTES = GORGE_SPRAYBOWS_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const GORGE_SPRAYBOWS_UNIFORM_FLOATS = 16;
export const GORGE_SPRAYBOWS_UNIFORM_BYTES = GORGE_SPRAYBOWS_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density required for suspended waterfall spray mist. */
export const GORGE_SPRAYBOWS_MIN_DENSITY = 0.02;
/** Minimum solar elevation (rad) & solar visibility required to refract prismatic spray-bows. */
export const GORGE_SPRAYBOWS_MIN_SUN_ELEV_RAD = 0.08;
export const GORGE_SPRAYBOWS_MIN_SUN_VIS = 0.12;
/** Maximum camera altitude (m) above which localized gorge spray-bows fast-skip cleanly. */
export const GORGE_SPRAYBOWS_MAX_ALT_M = 1600;
/** Minimum vertical relief (m) across the 4-neighbor gorge probe cross (`probeStepM = 20 m`). */
export const GORGE_SPRAYBOWS_MIN_RELIEF_M = 12;
/** Lowland / water-adjacent floor bounds (`-12 m <= minNeighbor <= 85 m`). */
export const GORGE_SPRAYBOWS_MIN_FLOOR_H_M = -12;
export const GORGE_SPRAYBOWS_MAX_FLOOR_H_M = 85;
/** WCAG-calm premultiplied HDR cap (`<= 0.34`). */
export const GORGE_SPRAYBOWS_HDR_CAP = 0.34;
/** Default gorge grid cell size (72 m), probe step (20 m), and search radius (`+-10` -> 720 m). */
export const GORGE_SPRAYBOWS_CELL_SIZE_M = 72;
export const GORGE_SPRAYBOWS_PROBE_STEP_M = 20;
export const GORGE_SPRAYBOWS_GRID_RADIUS = 10;
export const GORGE_SPRAYBOWS_FAR_FADE_M = 720;

const WINDOW_STRIP_MARGIN = 0.015;

const GORGE_RICH_GENERATORS = new Set<string>([
  'karst-towers-v1',
  'alpine-fjord-v1',
  'cloud-forest-v1',
  'braided-delta-v1',
]);
const DRY_EXCLUDED_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
  'glacial-icecap-v1',
]);

export type GorgeSpraybowsBiomeMode = 'gorge-rich' | 'standard' | 'dry-excluded';

export type GorgeSpraybowsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'vacuum'
  | 'dry-biome'
  | 'night'
  | 'high-altitude'
  | 'no-gorges'
  | 'zero-viewport';

export interface GorgeSpraybowsPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: GorgeSpraybowsSkipReason;
  usedF16: boolean;
  lastUploadedBytes: number;
}

export type GorgeSpraybowsHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultGorgeSpraybowsHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackGorgeSpraybowsOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly probeStepM?: number;
  readonly maxInstances?: number;
  readonly spawnChance?: number;
}

export interface PackGorgeSpraybowsResult {
  readonly skipReason: GorgeSpraybowsSkipReason;
  readonly visibleCount: number;
  readonly cacheHit: boolean;
  readonly probesThisFrame: number;
}

interface CachedGorgeSpraybowAnchor {
  readonly absS: number;
  readonly absU: number;
  readonly baseZ: number;
  readonly halfWidthM: number;
  readonly heightM: number;
  readonly driftS: number;
  readonly driftU: number;
  readonly arcTilt: number;
  readonly intensity: number;
  readonly phase01: number;
  readonly shimmerFreq: number;
  readonly seed01: number;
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
    return Number(BigInt.asUintN(32, seed ^ (seed >> 21n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x4e7c92a5;
}

/** Overflow-safe wrapped circumferential camera coordinate `s` on `[0, circumferenceM)`. */
export function wrapGorgeSpraybowsAbsS(
  pos: { readonly ts0: number; readonly s: number },
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tsMod = floorMod(ts0, circumferenceM);
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const base = floorMod(tsMod * tileMod, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = floorMod(base + sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[-C/2, +C/2)`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/**
 * Normalizes O'Neill Option B land/window strip pair count across explicit `bands`
 * (even `6 -> 3`, odd `3 -> 3`, capped `<= 12`) and defaulted `'oneill-banded-v1'` (`-> 3`).
 */
export function gorgeSpraybowsOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const base = windowBandPairCount(ring);
  if (Number.isFinite(base) && base > 0) {
    return Math.min(12, Math.floor(base));
  }
  const bands = ring.bands;
  if (typeof bands === 'number' && Number.isFinite(bands) && bands >= 2) {
    const pairs = bands >= 4 && bands % 2 === 0 ? bands / 2 : bands;
    return Math.min(12, Math.max(1, Math.floor(pairs)));
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (bands === undefined && gen === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

/**
 * Classifies generator suitability for sunlit waterfall & gorge mist spray-bows:
 * - `'dry-excluded'` (`0`-draw skip): `desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`,
 *   `volcanic-caldera-v1`, `glacial-icecap-v1`
 * - `'gorge-rich'`: `karst-towers-v1`, `alpine-fjord-v1`, `cloud-forest-v1`, `braided-delta-v1`
 * - `'standard'`: `ring-v1`, `oneill-banded-v1`, `oneill-habitat-v1`, etc.
 */
export function gorgeSpraybowsBiomeMode(
  ring: RingSpec | null | undefined,
): GorgeSpraybowsBiomeMode {
  const gen = typeof ring?.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (DRY_EXCLUDED_GENERATORS.has(gen)) return 'dry-excluded';
  if (GORGE_RICH_GENERATORS.has(gen)) return 'gorge-rich';
  return 'standard';
}

/**
 * True when circumferential coordinate `absSM` (or either mist-arc edge `absSM +- halfSpanM`)
 * falls inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles both even (`6`), odd (`3`), and defaulted `'oneill-banded-v1'` band counts cleanly.
 */
export function isGorgeSpraybowInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
  halfSpanM = 0,
): boolean {
  if (!ring) return false;
  const pairs = gorgeSpraybowsOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const spanNorm = Math.max(0, halfSpanM) / circ;
  const margin = WINDOW_STRIP_MARGIN + spanNorm;
  const sNorm = floorMod(absSM, circ) / circ;
  const useHelper = windowBandPairCount(ring) > 0;
  const inStrip = (u: number): boolean =>
    useHelper ? isOneillWindowStrip(ring, u) : floorMod(u * pairs, 1) >= 0.5;
  if (inStrip(sNorm)) return true;
  if (inStrip(floorMod(sNorm + margin, 1))) return true;
  if (inStrip(floorMod(sNorm - margin, 1))) return true;
  return false;
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when disabled,
 * wrecked, airless (`density <= 0.02`), dry/volcanic/glacial biome, night (`sunElevRad < 0.08`
 * or `sunVisible <= 0.12`), or above `1,600 m` altitude.
 */
export function gorgeSpraybowsSkipReason(
  ring: RingSpec | null | undefined,
  sunElevRad: number,
  sunVisible: number,
  camAltM: number,
  active = true,
): GorgeSpraybowsSkipReason {
  if (!active || !ring) return 'disabled';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= GORGE_SPRAYBOWS_MIN_DENSITY) return 'vacuum';
  if (gorgeSpraybowsBiomeMode(ring) === 'dry-excluded') return 'dry-biome';
  if (
    !Number.isFinite(sunElevRad) ||
    sunElevRad < GORGE_SPRAYBOWS_MIN_SUN_ELEV_RAD ||
    !Number.isFinite(sunVisible) ||
    sunVisible <= GORGE_SPRAYBOWS_MIN_SUN_VIS
  ) {
    return 'night';
  }
  if (!Number.isFinite(camAltM) || camAltM > GORGE_SPRAYBOWS_MAX_ALT_M) return 'high-altitude';
  return 'ok';
}

/** Warm-frame 0-probe cache storing discovered steep wet gorge/cascade mist spray-bow anchors. */
export class GorgeSpraybowsCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: GorgeSpraybowsHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #probeStepM = 0;
  #spawnChance = 0;
  readonly anchors: CachedGorgeSpraybowAnchor[] = [];
  readonly #cellMap = new BoundedCellCache<CachedGorgeSpraybowAnchor>();

  clear(): void {
    this.#ringRef = null;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.anchors.length = 0;
    this.#cellMap.clear();
  }

  sync(
    ring: RingSpec,
    sampler: GorgeSpraybowsHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    probeStepM: number,
    spawnChance: number,
  ): { cacheHit: boolean; probes: number } {
    if (
      this.#ringRef === ring &&
      this.#samplerRef === sampler &&
      this.#centerCellS === centerCellS &&
      this.#centerCellU === centerCellU &&
      this.#cellSizeM === cellSizeM &&
      this.#gridRadius === gridRadius &&
      this.#probeStepM === probeStepM &&
      this.#spawnChance === spawnChance
    ) {
      return { cacheHit: true, probes: 0 };
    }

    this.#ringRef = ring;
    this.#samplerRef = sampler;
    this.#centerCellS = centerCellS;
    this.#centerCellU = centerCellU;
    this.#cellSizeM = cellSizeM;
    this.#gridRadius = gridRadius;
    this.#probeStepM = probeStepM;
    this.#spawnChance = spawnChance;
    this.anchors.length = 0;

    const biomeMode = gorgeSpraybowsBiomeMode(ring);
    if (biomeMode === 'dry-excluded') {
      return { cacheHit: false, probes: 0 };
    }

    const effectiveSpawn = biomeMode === 'gorge-rich' ? spawnChance : spawnChance * 0.62;
    const circ = ring.circumferenceM;
    const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
    const halfWidth = ring.widthM * 0.5 - cellSizeM;
    const seedLo = seedLowBits(ring.seed);
    let probes = 0;

    this.#cellMap.ensureScope(
      ring,
      ring.seed,
      circ,
      ring.widthM,
      ring.ends ?? '',
      gorgeSpraybowsOneillBandPairCount(ring),
      typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '',
      sampler,
      cellSizeM,
      probeStepM,
      effectiveSpawn,
      centerCellS,
      centerCellU,
      totalCellsS,
    );

    const evaluateCell = (cellS: number, cellU: number): CachedGorgeSpraybowAnchor | null => {
      const roll = hashCell(seedLo, cellS, cellU, 0x19d1);
      if (roll > effectiveSpawn) return null;

      const jS = hashCell(seedLo, cellS, cellU, 0x2f63);
      const jU = hashCell(seedLo, cellS, cellU, 0x45b7);
      const absS = floorMod((cellS + 0.16 + 0.68 * jS) * cellSizeM, circ);
      const absU = (cellU + 0.16 + 0.68 * jU) * cellSizeM;
      if (Math.abs(absU) > halfWidth) return null;

      const rSpan = hashCell(seedLo, cellS, cellU, 0x5c39);
      const halfWidthM = 16 + rSpan * 18; // 32..68 m curved mist spray-bow span

      // Strictly exclude O'Neill Option B glass window strips BEFORE probing height.
      if (isGorgeSpraybowInOneillWindow(ring, absS, halfWidthM)) return null;

      // 5-point gorge/cascade cross probe: detect steep wet cliff relief adjacent to water/lowland.
      const h0 = sampler(ring, absS, absU);
      const hPS = sampler(ring, floorMod(absS + probeStepM, circ), absU);
      const hMS = sampler(ring, floorMod(absS - probeStepM, circ), absU);
      const hPU = sampler(ring, absS, absU + probeStepM);
      const hMU = sampler(ring, absS, absU - probeStepM);
      probes += 5;

      if (
        !Number.isFinite(h0) ||
        !Number.isFinite(hPS) ||
        !Number.isFinite(hMS) ||
        !Number.isFinite(hPU) ||
        !Number.isFinite(hMU)
      ) {
        return null;
      }

      const minH = Math.min(h0, hPS, hMS, hPU, hMU);
      const maxH = Math.max(h0, hPS, hMS, hPU, hMU);
      const reliefM = maxH - minH;

      // Require wet lowland/water basin near a steep cliff/cascade drop (`relief >= 12 m`).
      if (
        minH < GORGE_SPRAYBOWS_MIN_FLOOR_H_M ||
        minH > GORGE_SPRAYBOWS_MAX_FLOOR_H_M ||
        h0 > GORGE_SPRAYBOWS_MAX_FLOOR_H_M + 35 ||
        reliefM < GORGE_SPRAYBOWS_MIN_RELIEF_M
      ) {
        return null;
      }

      const rHeight = hashCell(seedLo, cellS, cellU, 0x7391);
      const rTilt = hashCell(seedLo, cellS, cellU, 0x8ad5);
      const rPhase = hashCell(seedLo, cellS, cellU, 0xa13b);
      const rShimmer = hashCell(seedLo, cellS, cellU, 0xb78f);
      const rSeed = hashCell(seedLo, cellS, cellU, 0xce41);

      // Spray drifts gently down-slope away from the cliff wall toward the water basin.
      const gradS = hPS - hMS;
      const gradU = hPU - hMU;
      const gradLen = Math.hypot(gradS, gradU) || 1;
      const driftS = -gradS / gradLen;
      const driftU = -gradU / gradLen;

      const reliefStrength = smoothstep(GORGE_SPRAYBOWS_MIN_RELIEF_M, 42, reliefM);
      const heightM = 12 + 16 * (0.3 + 0.7 * rHeight); // 12..28 m tall luminous mist arc
      const baseZ = Math.max(0.5, minH) + 1.4 + 3.6 * rSeed;
      const arcTilt = (rTilt - 0.5) * 0.24; // gentle +-0.12 natural bow tilt
      const shimmerFreq = 0.85 + 0.5 * rShimmer;
      const biomeScale = biomeMode === 'gorge-rich' ? 1.0 : 0.78;
      const intensity = clamp(biomeScale * (0.45 + 0.55 * reliefStrength), 0.3, 1.0);

      return {
        absS,
        absU,
        baseZ,
        halfWidthM,
        heightM,
        driftS,
        driftU,
        arcTilt,
        intensity,
        phase01: rPhase,
        shimmerFreq,
        seed01: rSeed,
      };
    };

    // Concentric outward shell traversal ensures 360-degree symmetric spray-bow discovery
    // around the camera even when maxInstances caps the drawn count.
    const tryCell = (dsCell: number, duCell: number): void => {
      const cellS = floorMod(centerCellS + dsCell, totalCellsS);
      const cellU = centerCellU + duCell;
      const key = this.#cellMap.keyFor(cellS, cellU, totalCellsS);
      const cached = key !== null ? this.#cellMap.get(key) : undefined;
      if (cached !== undefined) {
        if (cached !== null) this.anchors.push(cached);
        return;
      }
      const evaluated = evaluateCell(cellS, cellU);
      if (key !== null) this.#cellMap.set(key, evaluated);
      if (evaluated !== null) this.anchors.push(evaluated);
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

    return { cacheHit: false, probes };
  }
}

/**
 * Packs visible sunlit gorge & cascade mist spray-bow instances into `out` (`3 x vec4<f32>`
 * = 48 B per instance) with zero per-frame allocations and warm-frame 0-probe caching.
 */
export function packGorgeSpraybowsInto(
  out: Float32Array,
  cache: GorgeSpraybowsCellCache,
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camAltM: number,
  sunElevRad: number,
  sunVisible: number,
  sampler: GorgeSpraybowsHeightSampler = defaultGorgeSpraybowsHeightSampler,
  active = true,
  options?: PackGorgeSpraybowsOptions,
): PackGorgeSpraybowsResult {
  const skip = gorgeSpraybowsSkipReason(ring, sunElevRad, sunVisible, camAltM, active);
  if (skip !== 'ok' || !ring) {
    return { skipReason: skip, visibleCount: 0, cacheHit: false, probesThisFrame: 0 };
  }

  const cellSizeM = Math.max(24, options?.cellSizeM ?? GORGE_SPRAYBOWS_CELL_SIZE_M);
  const gridRadius = Math.max(1, Math.min(16, options?.gridRadius ?? GORGE_SPRAYBOWS_GRID_RADIUS));
  const probeStepM = Math.max(6, options?.probeStepM ?? GORGE_SPRAYBOWS_PROBE_STEP_M);
  const maxInstances = Math.max(
    1,
    Math.min(
      Math.floor(out.length / GORGE_SPRAYBOWS_INSTANCE_FLOATS),
      options?.maxInstances ?? GORGE_SPRAYBOWS_MAX_INSTANCES,
    ),
  );
  const spawnChance = clamp(options?.spawnChance ?? 0.72, 0.05, 1);

  const circ = ring.circumferenceM;
  const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
  const centerCellS = floorMod(Math.floor(floorMod(camS, circ) / cellSizeM), totalCellsS);
  const centerCellU = Math.floor(camU / cellSizeM);

  const syncRes = cache.sync(
    ring,
    sampler,
    centerCellS,
    centerCellU,
    cellSizeM,
    gridRadius,
    probeStepM,
    spawnChance,
  );

  const farDistM = Math.max(cellSizeM * gridRadius, GORGE_SPRAYBOWS_FAR_FADE_M);
  const farDistSq = farDistM * farDistM;
  const anchors = cache.anchors;
  const sunStrength = clamp(
    sunVisible * smoothstep(GORGE_SPRAYBOWS_MIN_SUN_ELEV_RAD, 0.32, sunElevRad),
    0.2,
    1.0,
  );

  let visible = 0;
  for (let i = 0; i < anchors.length && visible < maxInstances; i += 1) {
    const a = anchors[i];
    if (!a) continue;
    const dS = wrapDeltaS(a.absS, camS, circ);
    const dU = a.absU - camU;
    const distSq = dS * dS + dU * dU;
    if (distSq > farDistSq) continue;

    const base = visible * GORGE_SPRAYBOWS_INSTANCE_FLOATS;
    // vec4 posSpan = (deltaS, deltaU, baseZ, halfWidthM)
    out[base + 0] = dS;
    out[base + 1] = dU;
    out[base + 2] = a.baseZ;
    out[base + 3] = a.halfWidthM;
    // vec4 shape = (heightM, driftS, driftU, arcTilt)
    out[base + 4] = a.heightM;
    out[base + 5] = a.driftS;
    out[base + 6] = a.driftU;
    out[base + 7] = a.arcTilt;
    // vec4 attrib = (intensity, phase01, shimmerFreq, seed01)
    out[base + 8] = clamp(a.intensity * sunStrength, 0.2, 1.0);
    out[base + 9] = a.phase01;
    out[base + 10] = a.shimmerFreq;
    out[base + 11] = a.seed01;
    visible += 1;
  }

  if (visible === 0) {
    return {
      skipReason: 'no-gorges',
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
