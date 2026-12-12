// Deterministic proglacial lagoon & fjord floating brash-ice & ice-pancake floes placement
// (`?flags=brash-ice`, verified-free order 329 = PASS_ORDER.clouds + 19).
// Wrap-safe 64 m concentric outward frigid-water grid (`-35.0 m <= h <= -1.0 m`, `+-640 m`,
// `high: 80` / `low: 40` cap) with warm-frame 0-probe floe cell cache AND dedicated AGL cache
// (steady high-altitude `AGL > 1,800 m` frames execute exact 0 probes!), zero per-frame
// allocations, generator- & stellar-climate gating ('glacial-rich' on glacial-lagoons-v1 /
// glacial-icecap-v1 / alpine-fjord-v1, 'cool-selective' on cool stars `luminositySun <= 0.65`,
// strict 0-draw 'warm-skip' on desert-dunes-v1 / coral-atoll-v1 / salt-flats-v1 / mesa-buttes-v1 /
// badlands-hoodoos-v1 / volcanic-caldera-v1 / cloud-forest-v1 and warm non-glacial rings),
// strict pre-probe O'Neill Option B `-8 m` glass exclusion (even 6 & odd 3 bands, 1.5% + half-span
// margin), and strict 0-draw skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating floating brash-ice & ice-pancake floes (`?flags=brash-ice`). */
export const BRASH_ICE_FLAG = 'brash-ice';

/**
 * Pass order: verified-free slot `PASS_ORDER.clouds + 19 = 329` (strictly before `PASS_ORDER.resolve` `800`).
 */
export const BRASH_ICE_PASS_ORDER = PASS_ORDER.clouds + 19; // 329

/** Single instanced horizontal brash-ice floe cluster quad (`draw(6, visible)`). */
export const BRASH_ICE_VERTS_PER_INSTANCE = 6;
/** Maximum visible brash-ice floe clusters per frame (`low: 40`, `high: 80`). */
export const BRASH_ICE_MAX_INSTANCES = 80;
export const BRASH_ICE_LOW_INSTANCES = 40;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const BRASH_ICE_INSTANCE_FLOATS = 12;
export const BRASH_ICE_INSTANCE_BYTES = BRASH_ICE_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const BRASH_ICE_UNIFORM_FLOATS = 16;
export const BRASH_ICE_UNIFORM_BYTES = BRASH_ICE_UNIFORM_FLOATS * 4;

/** Maximum camera AGL (m) above which floating lagoon brash-ice fast-skips cleanly with 0 draws. */
export const BRASH_ICE_MAX_AGL_M = 1800;
/** Frigid proglacial lagoon & fjord water depth band (`-35.0 m <= h <= -1.0 m`). */
export const BRASH_ICE_MIN_WATER_H_M = -35.0;
export const BRASH_ICE_MAX_WATER_H_M = -1.0;
/** Stellar luminosity threshold below which non-glacial worlds qualify for cool-selective brash ice. */
export const BRASH_ICE_COOL_STAR_MAX_LUM = 0.65;
/** WCAG-calm premultiplied HDR cap (`<= 0.42`). */
export const BRASH_ICE_HDR_CAP = 0.42;
/** Default frigid-water grid cell size (64 m) and search radius (`+-10` -> 640 m). */
export const BRASH_ICE_CELL_SIZE_M = 64;
export const BRASH_ICE_GRID_RADIUS = 10;
export const BRASH_ICE_FAR_FADE_M = 640;

const WINDOW_STRIP_MARGIN = 0.015;
const AGL_CACHE_CELL_M = 32;

const GLACIAL_RICH_GENERATORS = new Set<string>([
  'glacial-lagoons-v1',
  'glacial-icecap-v1',
  'alpine-fjord-v1',
]);
const WARM_SKIP_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'coral-atoll-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'badlands-hoodoos-v1',
  'volcanic-caldera-v1',
  'cloud-forest-v1',
]);

export type BrashIceBiomeMode = 'glacial-rich' | 'cool-selective' | 'warm-skip';

export type BrashIceSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'warm-skip'
  | 'high-altitude'
  | 'no-frigid-water'
  | 'zero-viewport';

export interface BrashIcePassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: BrashIceSkipReason;
  usedF16: boolean;
  lastUploadedBytes: number;
}

export type BrashIceHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultBrashIceHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackBrashIceOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly spawnChance?: number;
}

export interface PackBrashIceResult {
  readonly skipReason: BrashIceSkipReason;
  readonly visibleCount: number;
  readonly cacheHit: boolean;
  readonly probesThisFrame: number;
}

interface CachedBrashIceAnchor {
  readonly absS: number;
  readonly absU: number;
  readonly baseZ: number;
  readonly halfSpanM: number;
  readonly cosYaw: number;
  readonly sinYaw: number;
  readonly aspect: number;
  readonly pancakeBias: number;
  readonly intensity: number;
  readonly phase01: number;
  readonly depthWeight: number;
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
    return Number(BigInt.asUintN(32, seed ^ (seed >> 19n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x7a4d2c95;
}

/** Overflow-safe wrapped circumferential position in `[0, circumferenceM)` (`-0 -> 0`). */
export function wrapBrashIceAbsS(
  view: Readonly<Pick<ViewState, 'ts0' | 's'>> | null | undefined,
  circumferenceM: number,
): number {
  if (!view || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(view.ts0) ? view.ts0 : 0;
  const s = Number.isFinite(view.s) ? view.s : 0;
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const ts0Mod = floorMod(ts0, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = floorMod(ts0Mod * tileMod + sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[-C/2, +C/2)`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!Number.isFinite(absS) || !Number.isFinite(camS)) return 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return absS - camS;
  const half = circumferenceM * 0.5;
  const d = floorMod(absS - camS + half, circumferenceM) - half;
  return d === 0 ? 0 : d;
}

function isBrashIceWrecked(ring: RingSpec | null | undefined): boolean {
  if (!ring || typeof ring !== 'object') return false;
  if ((ring as { wrecked?: unknown }).wrecked === true) return true;
  return typeof ring.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked';
}

/** True when the ring's star is cool (`red` / `orange` / `luminositySun <= 0.65`). */
export function isBrashIceCoolStar(ring: RingSpec | null | undefined): boolean {
  const star = ring?.star;
  if (!star) return false;
  const starClass = typeof star.starClass === 'string' ? star.starClass.trim().toLowerCase() : '';
  if (starClass === 'red' || starClass === 'orange') return true;
  return (
    typeof star.luminositySun === 'number' &&
    Number.isFinite(star.luminositySun) &&
    star.luminositySun <= BRASH_ICE_COOL_STAR_MAX_LUM
  );
}

/**
 * Classifies generator & stellar climate suitability for floating proglacial brash-ice:
 * - `'warm-skip'` (`0`-draw skip): `desert-dunes-v1`, `coral-atoll-v1`, `salt-flats-v1`,
 *   `mesa-buttes-v1`, `badlands-hoodoos-v1`, `volcanic-caldera-v1`, `cloud-forest-v1` (and warm
 *   stars on non-glacial worlds)
 * - `'glacial-rich'`: `glacial-lagoons-v1`, `glacial-icecap-v1`, `alpine-fjord-v1`
 * - `'cool-selective'`: other generators orbiting a cool star (`luminositySun <= 0.65` or `red`/`orange`)
 */
export function brashIceBiomeMode(ring: RingSpec | null | undefined): BrashIceBiomeMode {
  const gen = typeof ring?.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (WARM_SKIP_GENERATORS.has(gen)) return 'warm-skip';
  if (GLACIAL_RICH_GENERATORS.has(gen)) return 'glacial-rich';
  return isBrashIceCoolStar(ring) ? 'cool-selective' : 'warm-skip';
}

/**
 * True when circumferential coordinate `absSM` (or either floe-cluster edge `absSM +- halfSpanM`)
 * falls inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles both even (`6`) and odd (`3`) band counts cleanly so recessed `-8 m` Option B structural
 * glass NEVER renders floating brash-ice floes.
 */
export function isBrashIceInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
  halfSpanM = 0,
): boolean {
  if (!ring || !Number.isFinite(absSM) || windowBandPairCount(ring) <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const safeSpan = Number.isFinite(halfSpanM) ? Math.max(0, halfSpanM) : 0;
  const spanNorm = safeSpan / circ;
  const margin = WINDOW_STRIP_MARGIN + spanNorm;
  const sNorm = floorMod(absSM, circ) / circ;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, floorMod(sNorm + margin, 1))) return true;
  if (isOneillWindowStrip(ring, floorMod(sNorm - margin, 1))) return true;
  return false;
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when disabled,
 * wrecked, warm-skip biome, or above `1,800 m` AGL.
 */
export function brashIceSkipReason(
  ring: RingSpec | null | undefined,
  camAglM: number,
  active = true,
): BrashIceSkipReason {
  if (!active || !ring) return 'disabled';
  if (isBrashIceWrecked(ring)) return 'wrecked';
  if (brashIceBiomeMode(ring) === 'warm-skip') return 'warm-skip';
  if (!Number.isFinite(camAglM) || camAglM > BRASH_ICE_MAX_AGL_M) return 'high-altitude';
  return 'ok';
}

/**
 * Warm-frame 0-probe cache storing discovered frigid-water brash-ice floe clusters AND an
 * independent dedicated camera AGL cache (so steady high-altitude frames execute exact 0 probes
 * and cross-cell high-altitude flights never corrupt the floe cell cache).
 */
export class BrashIceCellCache {
  // Floe grid cache key
  #ringRef: RingSpec | null = null;
  #samplerRef: BrashIceHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #spawnChance = 0;
  readonly anchors: CachedBrashIceAnchor[] = [];
  readonly #cellMap = new BoundedCellCache<CachedBrashIceAnchor>();

  // Dedicated independent camera ground-height / AGL cache key
  #aglRingRef: RingSpec | null = null;
  #aglSamplerRef: BrashIceHeightSampler | null = null;
  #aglCellS = Number.NaN;
  #aglCellU = Number.NaN;
  #aglGroundH = 0;

  clear(): void {
    this.#ringRef = null;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.anchors.length = 0;
    this.#cellMap.clear();
    this.#aglRingRef = null;
    this.#aglSamplerRef = null;
    this.#aglCellS = Number.NaN;
    this.#aglCellU = Number.NaN;
    this.#aglGroundH = 0;
  }

  /**
   * Returns cached camera surface height `(camS, camU)` with dedicated independent key.
   * Steady high-altitude frames in the same 32 m cell always return `probes = 0` & `cacheHit = true`.
   */
  sampleGroundH(
    ring: RingSpec,
    sampler: BrashIceHeightSampler,
    camS: number,
    camU: number,
  ): { groundH: number; cacheHit: boolean; probes: number } {
    const circ = ring.circumferenceM;
    const totalS = Math.max(1, Math.round(circ / AGL_CACHE_CELL_M));
    const cs = floorMod(Math.floor(floorMod(camS, circ) / AGL_CACHE_CELL_M), totalS);
    const cu = Math.floor(camU / AGL_CACHE_CELL_M);
    if (
      this.#aglRingRef === ring &&
      this.#aglSamplerRef === sampler &&
      this.#aglCellS === cs &&
      this.#aglCellU === cu
    ) {
      return { groundH: this.#aglGroundH, cacheHit: true, probes: 0 };
    }
    const raw = sampler(ring, camS, camU);
    const groundH = Number.isFinite(raw) ? raw : 0;
    this.#aglRingRef = ring;
    this.#aglSamplerRef = sampler;
    this.#aglCellS = cs;
    this.#aglCellU = cu;
    this.#aglGroundH = groundH;
    return { groundH, cacheHit: false, probes: 1 };
  }

  sync(
    ring: RingSpec,
    sampler: BrashIceHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    spawnChance: number,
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
      return { cacheHit: true, probes: 0 };
    }

    this.#ringRef = ring;
    this.#samplerRef = sampler;
    this.#centerCellS = centerCellS;
    this.#centerCellU = centerCellU;
    this.#cellSizeM = cellSizeM;
    this.#gridRadius = gridRadius;
    this.#spawnChance = spawnChance;
    this.anchors.length = 0;

    const biomeMode = brashIceBiomeMode(ring);
    if (biomeMode === 'warm-skip') {
      return { cacheHit: false, probes: 0 };
    }

    const effectiveSpawn = biomeMode === 'glacial-rich' ? spawnChance : spawnChance * 0.5;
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
      windowBandPairCount(ring),
      typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '',
      sampler,
      cellSizeM,
      0,
      effectiveSpawn,
      centerCellS,
      centerCellU,
      totalCellsS,
    );

    const evaluateCell = (cellS: number, cellU: number): CachedBrashIceAnchor | null => {
      const roll = hashCell(seedLo, cellS, cellU, 0x1d23);
      if (roll > effectiveSpawn) return null;

      const jS = hashCell(seedLo, cellS, cellU, 0x3177);
      const jU = hashCell(seedLo, cellS, cellU, 0x45cb);
      const absS = floorMod((cellS + 0.14 + 0.72 * jS) * cellSizeM, circ);
      const absU = (cellU + 0.14 + 0.72 * jU) * cellSizeM;
      if (Math.abs(absU) > halfWidth) return null;

      const rSpan = hashCell(seedLo, cellS, cellU, 0x5a1f);
      const halfSpanM = 11 + rSpan * 15; // 22..52 m brash-ice & pancake cluster mosaic

      // Strictly exclude O'Neill Option B glass window strips BEFORE probing bathymetry so
      // recessed `-8 m` Option B structural glass NEVER receives floating brash ice!
      if (isBrashIceInOneillWindow(ring, absS, halfSpanM)) return null;

      const h = sampler(ring, absS, absU);
      probes += 1;
      if (!Number.isFinite(h) || h < BRASH_ICE_MIN_WATER_H_M || h > BRASH_ICE_MAX_WATER_H_M) {
        return null;
      }

      const rYaw = hashCell(seedLo, cellS, cellU, 0x6e73);
      const rAspect = hashCell(seedLo, cellS, cellU, 0x82c7);
      const rPancake = hashCell(seedLo, cellS, cellU, 0x971b);
      const rPhase = hashCell(seedLo, cellS, cellU, 0xab6f);
      const rSeed = hashCell(seedLo, cellS, cellU, 0xbfc3);

      // Densest brash ice in cold sheltered proglacial lagoons (-2..-24 m), tapering at margins.
      const shallowFade = smoothstep(-1.0, -3.5, h);
      const deepFade = 1 - smoothstep(-26.0, -35.0, h);
      const depthWeight = clamp(0.35 + 0.65 * shallowFade * deepFade, 0.25, 1.0);

      const baseZ = 0.06 + 0.08 * rSeed; // +0.06..+0.14 m floating cleanly on sea level
      const yaw = rYaw * Math.PI * 2;
      const aspect = 0.72 + 0.56 * rAspect;
      const biomeScale = biomeMode === 'glacial-rich' ? 1.0 : 0.76;
      const intensity = clamp(biomeScale * depthWeight * (0.7 + 0.3 * rSpan), 0.28, 1.0);

      return {
        absS,
        absU,
        baseZ,
        halfSpanM,
        cosYaw: Math.cos(yaw),
        sinYaw: Math.sin(yaw),
        aspect,
        pancakeBias: rPancake,
        intensity,
        phase01: rPhase,
        depthWeight,
        seed01: rSeed,
      };
    };

    // Concentric outward shell iteration guarantees 360-degree symmetric brash-ice floe coverage
    // around the explorer even when `maxInstances` caps over wide proglacial lagoons.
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
 * Packs visible proglacial lagoon & fjord brash-ice floe clusters into `out` (`3 x vec4<f32>`
 * = 48 B per instance) with zero per-frame allocations, warm 0-probe floe cache, and dedicated
 * 0-probe AGL cache.
 */
export function packBrashIceInto(
  out: Float32Array,
  cache: BrashIceCellCache,
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camH: number,
  sampler: BrashIceHeightSampler = defaultBrashIceHeightSampler,
  active = true,
  options?: PackBrashIceOptions,
): PackBrashIceResult {
  if (!active || !ring) {
    return { skipReason: 'disabled', visibleCount: 0, cacheHit: false, probesThisFrame: 0 };
  }
  if (isBrashIceWrecked(ring)) {
    return { skipReason: 'wrecked', visibleCount: 0, cacheHit: false, probesThisFrame: 0 };
  }
  if (brashIceBiomeMode(ring) === 'warm-skip') {
    return { skipReason: 'warm-skip', visibleCount: 0, cacheHit: false, probesThisFrame: 0 };
  }

  const circ = ring.circumferenceM;
  const widthM = ring.widthM;
  if (
    !Number.isFinite(circ) ||
    circ <= 0 ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    !Number.isFinite(camS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(camH)
  ) {
    return { skipReason: 'no-frigid-water', visibleCount: 0, cacheHit: false, probesThisFrame: 0 };
  }

  // Dedicated independent AGL cache: steady high-altitude frames execute exact 0 probes!
  const aglSample = cache.sampleGroundH(ring, sampler, camS, camU);
  const surfaceH = Math.max(0, aglSample.groundH);
  const camAglM = camH - surfaceH;
  if (!Number.isFinite(camAglM) || camAglM > BRASH_ICE_MAX_AGL_M) {
    return {
      skipReason: 'high-altitude',
      visibleCount: 0,
      cacheHit: aglSample.cacheHit,
      probesThisFrame: aglSample.probes,
    };
  }

  const outCapacity = Math.floor(out.length / BRASH_ICE_INSTANCE_FLOATS);
  if (outCapacity <= 0) {
    return {
      skipReason: 'no-frigid-water',
      visibleCount: 0,
      cacheHit: aglSample.cacheHit,
      probesThisFrame: aglSample.probes,
    };
  }

  const rawCell = options?.cellSizeM;
  const cellSizeM =
    typeof rawCell === 'number' && Number.isFinite(rawCell)
      ? Math.max(16, rawCell)
      : BRASH_ICE_CELL_SIZE_M;
  const rawRadius = options?.gridRadius;
  const gridRadius =
    typeof rawRadius === 'number' && Number.isFinite(rawRadius)
      ? Math.max(1, Math.min(16, Math.floor(rawRadius)))
      : BRASH_ICE_GRID_RADIUS;
  const rawMax = options?.maxInstances;
  const reqMax =
    typeof rawMax === 'number' && Number.isFinite(rawMax)
      ? Math.floor(rawMax)
      : BRASH_ICE_MAX_INSTANCES;
  const maxInstances = Math.max(1, Math.min(outCapacity, reqMax));
  const rawSpawn = options?.spawnChance;
  const spawnChance = clamp(
    typeof rawSpawn === 'number' && Number.isFinite(rawSpawn) ? rawSpawn : 0.76,
    0.05,
    1,
  );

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
    spawnChance,
  );
  const totalProbes = aglSample.probes + syncRes.probes;
  const allCacheHit = aglSample.cacheHit && syncRes.cacheHit;

  const farDistM = Math.max(cellSizeM * gridRadius, BRASH_ICE_FAR_FADE_M);
  const farDistSq = farDistM * farDistM;
  const anchors = cache.anchors;
  let visible = 0;

  for (let i = 0; i < anchors.length && visible < maxInstances; i += 1) {
    const a = anchors[i];
    if (!a) continue;
    const dS = wrapDeltaS(a.absS, camS, circ);
    const dU = a.absU - camU;
    const distSq = dS * dS + dU * dU;
    if (distSq > farDistSq) continue;

    const base = visible * BRASH_ICE_INSTANCE_FLOATS;
    // vec4 posSpan = (deltaS, deltaU, baseZ, halfSpanM)
    out[base + 0] = dS;
    out[base + 1] = dU;
    out[base + 2] = a.baseZ;
    out[base + 3] = a.halfSpanM;
    // vec4 shape = (cosYaw, sinYaw, aspect, pancakeBias)
    out[base + 4] = a.cosYaw;
    out[base + 5] = a.sinYaw;
    out[base + 6] = a.aspect;
    out[base + 7] = a.pancakeBias;
    // vec4 attrib = (intensity, phase01, depthWeight, seed01)
    out[base + 8] = a.intensity;
    out[base + 9] = a.phase01;
    out[base + 10] = a.depthWeight;
    out[base + 11] = a.seed01;
    visible += 1;
  }

  if (visible === 0) {
    return {
      skipReason: 'no-frigid-water',
      visibleCount: 0,
      cacheHit: allCacheHit,
      probesThisFrame: totalProbes,
    };
  }

  return {
    skipReason: 'ok',
    visibleCount: visible,
    cacheHit: allCacheHit,
    probesThisFrame: totalProbes,
  };
}
