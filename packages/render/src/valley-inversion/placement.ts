// Deterministic dawn & dusk mountain-valley radiation fog sea placement
// (`?flags=valley-inversion`, unused order 378 = PASS_ORDER.clouds + 68).
// Wrap-safe 120 m basin grid with warm-frame 0-probe per-cell cache, zero per-frame allocations,
// enclosed inland valley detection (18 m <= h <= 220 m flanked by surrounding ridges
// maxNeighborH - h >= 40 m, rejecting open oceans, flat coastal plains & high peaks),
// strict exclusion of arid desert-dunes-v1 & mesa-buttes-v1, solar elevation gating
// sunElevRad in [-0.06, 0.34], O'Neill Option B glass window-strip exclusion (even 6 & odd 3
// bands checked at BOTH center and +-halfSpanM span edges), and strict 0-draw fast-skips.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating dawn & dusk mountain-valley radiation fog sea (`?flags=valley-inversion`). */
export const VALLEY_INVERSION_FLAG = 'valley-inversion';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 68 = 378` (strictly after `subsun-glint` `377`
 * and strictly before `PASS_ORDER.resolve` `800`).
 */
export const VALLEY_INVERSION_PASS_ORDER = PASS_ORDER.clouds + 68; // 378

/** Single instanced horizontal fog-sea deck quad per valley basin (`draw(6, visible)`). */
export const VALLEY_INVERSION_VERTS_PER_INSTANCE = 6;
/** Maximum visible valley fog-sea decks per frame (`low: 32`, `high: 64`). */
export const VALLEY_INVERSION_MAX_INSTANCES = 64;
export const VALLEY_INVERSION_LOW_INSTANCES = 32;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const VALLEY_INVERSION_INSTANCE_FLOATS = 12;
export const VALLEY_INVERSION_INSTANCE_BYTES = VALLEY_INVERSION_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const VALLEY_INVERSION_UNIFORM_FLOATS = 16;
export const VALLEY_INVERSION_UNIFORM_BYTES = VALLEY_INVERSION_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which radiation fog cannot condense. */
export const VALLEY_INVERSION_MIN_DENSITY = 0.02;
/** Dawn/dusk low-sun elevation window (rad): -3.4 deg to +19.5 deg. */
export const VALLEY_INVERSION_MIN_SUN_ELEV_RAD = -0.06;
export const VALLEY_INVERSION_MAX_SUN_ELEV_RAD = 0.34;
/** Camera altitude ceiling above which valley inversion fog fast-skips with 0 draws. */
export const VALLEY_INVERSION_MAX_ALTITUDE_M = 2400;
/** Enclosed inland valley floor height band (m). */
export const VALLEY_INVERSION_MIN_FLOOR_M = 18;
export const VALLEY_INVERSION_MAX_FLOOR_M = 220;
/** Minimum surrounding ridge relief above valley floor (`maxNeighborH - h >= 40 m`). */
export const VALLEY_INVERSION_MIN_RELIEF_M = 40;
/** WCAG-calm premultiplied HDR cap. */
export const VALLEY_INVERSION_HDR_CAP = 0.32;
/** Default basin grid cell size (120 m) and search radius (`+-8` -> 960 m). */
export const VALLEY_INVERSION_CELL_SIZE_M = 120;
export const VALLEY_INVERSION_GRID_RADIUS = 8;

const WINDOW_STRIP_MARGIN = 0.015;
const ARID_GENERATORS = new Set<string>(['desert-dunes-v1', 'mesa-buttes-v1']);

export type ValleyInversionSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'arid'
  | 'high-sun'
  | 'deep-night'
  | 'high-altitude'
  | 'no-basins'
  | 'zero-viewport';

export interface ValleyInversionPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: ValleyInversionSkipReason;
  lastTwilightStrength: number;
  usedF16: boolean;
  lastUploadedBytes: number;
}

export type ValleyInversionHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultValleyInversionHeightSampler(
  ring: RingSpec,
  sM: number,
  uM: number,
): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackValleyInversionOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly probeStepM?: number;
  readonly spawnChance?: number;
}

export interface PackValleyInversionResult {
  readonly skipReason: ValleyInversionSkipReason;
  readonly visibleCount: number;
  readonly cacheHit: boolean;
  readonly probesThisFrame: number;
  readonly twilightStrength: number;
}

interface CachedBasinAnchor {
  readonly absS: number;
  readonly absU: number;
  readonly fogZ: number;
  readonly halfSpanS: number;
  readonly halfSpanU: number;
  readonly yawRad: number;
  readonly intensity: number;
  readonly phase01: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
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
  return 0x73c1a5e9;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[ -C/2, +C/2 )`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/**
 * Returns the O'Neill Option B `(land + window)` band pair count for `ring` (`0` for open rings
 * and Option A continuous habitats). Matches `windowBandPairCount` for explicit even (`6` -> `3`)
 * and odd (`3` -> `3`) `bands >= 2` (capped `<= 12`), and normalizes omitted/non-finite `bands`
 * on capped trimmed lowercase `'oneill-banded-v1'` to `3` pairs (`3L+3W`).
 */
export function valleyInversionOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (
    gen === 'oneill-banded-v1' &&
    (rawBands === undefined || typeof rawBands !== 'number' || !Number.isFinite(rawBands))
  ) {
    return 3;
  }
  return 0;
}

function isWindowStripPhase(sNorm: number, pairs: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  return floorMod(floorMod(sNorm, 1) * pairs, 1) >= 0.5;
}

/**
 * Overflow-safe modular circumferential coordinate for any `RingPos` (`ts0`, `s`) in `[0, circM)`,
 * remaining finite even at extreme `ts0 = 1e305`.
 */
export function wrapValleyInversionAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circM: number,
): number {
  if (
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return Number.NaN;
  }
  const tiles = circM / TILE_BASE_M;
  const tileS = floorMod(pos.ts0, tiles) * TILE_BASE_M;
  return floorMod(tileS + floorMod(pos.s, circM), circM);
}

/**
 * True when circumferential coordinate `absSM` (or either span edge `absSM +- halfSpanM`) falls
 * inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles explicit even (`6`), odd (`3`), and defaulted `'oneill-banded-v1'` cylinders cleanly.
 */
export function isValleyInversionInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
  halfSpanM = 0,
): boolean {
  const pairs = valleyInversionOneillBandPairCount(ring);
  if (!ring || pairs <= 0 || !Number.isFinite(absSM)) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const spanNorm = Number.isFinite(halfSpanM) ? Math.max(0, halfSpanM) / circ : 0;
  const margin = WINDOW_STRIP_MARGIN + spanNorm;
  const sNorm = floorMod(absSM, circ) / circ;
  if (isWindowStripPhase(sNorm, pairs)) return true;
  if (isWindowStripPhase(sNorm + margin, pairs)) return true;
  if (isWindowStripPhase(sNorm - margin, pairs)) return true;
  return false;
}

/** Multi-tile overflow-safe O'Neill Option B glass-bay exclusion helper for any `RingPos`. */
export function isValleyInversionPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  halfSpanM = 0,
): boolean {
  if (!ring || !pos) return false;
  const absSM = wrapValleyInversionAbsS(pos, ring.circumferenceM);
  if (!Number.isFinite(absSM)) return false;
  return isValleyInversionInOneillWindow(ring, absSM, halfSpanM);
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when inactive,
 * airless, wrecked, arid (`desert-dunes-v1` / `mesa-buttes-v1`), bright midday (`> 0.34 rad`),
 * deep night (`< -0.06 rad`), or above `2,400 m` altitude.
 */
export function valleyInversionSkipReason(
  ring: RingSpec | null | undefined,
  sunElevRad: number,
  camH: number,
  active = true,
): ValleyInversionSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= VALLEY_INVERSION_MIN_DENSITY) return 'vacuum';
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (ARID_GENERATORS.has(gen)) return 'arid';
  if (!Number.isFinite(sunElevRad)) return 'deep-night';
  if (sunElevRad > VALLEY_INVERSION_MAX_SUN_ELEV_RAD) return 'high-sun';
  if (sunElevRad < VALLEY_INVERSION_MIN_SUN_ELEV_RAD) return 'deep-night';
  if (!Number.isFinite(camH) || camH > VALLEY_INVERSION_MAX_ALTITUDE_M) return 'high-altitude';
  return 'ok';
}

/** Smooth dawn/dusk radiation-fog prominence peaking near `sunElev = +4..+10 deg`. */
export function valleyInversionTwilightStrength(sunElevRad: number): number {
  if (!Number.isFinite(sunElevRad)) return 0;
  const rise = smoothstep(VALLEY_INVERSION_MIN_SUN_ELEV_RAD, 0.05, sunElevRad);
  const burnOff = 1 - smoothstep(0.18, VALLEY_INVERSION_MAX_SUN_ELEV_RAD, sunElevRad);
  return clamp(rise * burnOff, 0, 1);
}

/** Warm-frame 0-probe cache storing discovered inland valley-inversion basins. */
export class ValleyInversionCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: ValleyInversionHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #probeStepM = 0;
  #spawnChance = 0;
  readonly anchors: CachedBasinAnchor[] = [];
  readonly #syncResult = { cacheHit: false, probes: 0 };
  readonly #packResult: {
    skipReason: ValleyInversionSkipReason;
    visibleCount: number;
    cacheHit: boolean;
    probesThisFrame: number;
    twilightStrength: number;
  } = {
    skipReason: 'uninitialized',
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    twilightStrength: 0,
  };

  clear(): void {
    this.#ringRef = null;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.anchors.length = 0;
  }

  writePackResult(
    skipReason: ValleyInversionSkipReason,
    visibleCount: number,
    cacheHit: boolean,
    probesThisFrame: number,
    twilightStrength: number,
  ): PackValleyInversionResult {
    this.#packResult.skipReason = skipReason;
    this.#packResult.visibleCount = visibleCount;
    this.#packResult.cacheHit = cacheHit;
    this.#packResult.probesThisFrame = probesThisFrame;
    this.#packResult.twilightStrength = twilightStrength;
    return this.#packResult;
  }

  sync(
    ring: RingSpec,
    sampler: ValleyInversionHeightSampler,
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
      this.#syncResult.cacheHit = true;
      this.#syncResult.probes = 0;
      return this.#syncResult;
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

    const circ = ring.circumferenceM;
    const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
    const halfWidth = ring.widthM * 0.5 - cellSizeM;
    const seedLo = seedLowBits(ring.seed);
    let probes = 0;

    for (let duCell = -gridRadius; duCell <= gridRadius; duCell++) {
      const iu = centerCellU + duCell;
      const cellCenterU = (iu + 0.5) * cellSizeM;
      if (Math.abs(cellCenterU) > halfWidth) continue;

      for (let dsCell = -gridRadius; dsCell <= gridRadius; dsCell++) {
        const isWrap = floorMod(centerCellS + dsCell, totalCellsS);
        const cellCenterS = (isWrap + 0.5) * cellSizeM;

        // O'Neill Option B glass window-strip exclusion at cell center.
        if (isValleyInversionInOneillWindow(ring, cellCenterS, 0)) continue;

        const rSpawn = hashCell(seedLo, isWrap, iu, 0x1e4a9b23);
        if (rSpawn > spawnChance) continue;

        const rSpanS = hashCell(seedLo, isWrap, iu, 0x2c6d1f87);
        const rSpanU = hashCell(seedLo, isWrap, iu, 0x3b8e4a19);
        const halfSpanS = 72 + rSpanS * 34;
        const halfSpanU = 72 + rSpanU * 34;

        const jitS = (hashCell(seedLo, isWrap, iu, 0x4d92b731) - 0.5) * cellSizeM * 0.55;
        const jitU = (hashCell(seedLo, isWrap, iu, 0x5f18c645) - 0.5) * cellSizeM * 0.55;
        const absS = floorMod(cellCenterS + jitS, circ);
        const absU = cellCenterU + jitU;
        if (Math.abs(absU) > halfWidth) continue;

        // O'Neill Option B glass window-strip exclusion at BOTH center and +-halfSpanS edges!
        if (isValleyInversionInOneillWindow(ring, absS, halfSpanS)) continue;

        const h = sampler(ring, absS, absU);
        probes++;
        if (
          !Number.isFinite(h) ||
          h < VALLEY_INVERSION_MIN_FLOOR_M ||
          h > VALLEY_INVERSION_MAX_FLOOR_M
        ) {
          continue;
        }

        // Probe surrounding ridges at +-probeStepM to confirm enclosed inland basin relief >= 40 m.
        const hSp = sampler(ring, floorMod(absS + probeStepM, circ), absU);
        const hSm = sampler(ring, floorMod(absS - probeStepM, circ), absU);
        const hUp = sampler(ring, absS, absU + probeStepM);
        const hUm = sampler(ring, absS, absU - probeStepM);
        probes += 4;
        if (
          !Number.isFinite(hSp) ||
          !Number.isFinite(hSm) ||
          !Number.isFinite(hUp) ||
          !Number.isFinite(hUm)
        ) {
          continue;
        }

        const maxNeighborH = Math.max(hSp, hSm, hUp, hUm);
        const relief = maxNeighborH - h;
        if (relief < VALLEY_INVERSION_MIN_RELIEF_M) {
          // Flat coastal plain or plateau without enclosing valley ridges: reject.
          continue;
        }
        // Require at least 2 raised enclosing valley walls so mist pools inside basins, not exposed spurs.
        const raisedSides =
          (hSp - h >= 18 ? 1 : 0) +
          (hSm - h >= 18 ? 1 : 0) +
          (hUp - h >= 18 ? 1 : 0) +
          (hUm - h >= 18 ? 1 : 0);
        if (raisedSides < 2) {
          continue;
        }

        // Fog deck sits cleanly in the lower-mid basin so surrounding mountain peaks & karst spires rise above!
        const fogZ = h + clamp(relief * 0.38, 14, 56);
        const yawRad = hashCell(seedLo, isWrap, iu, 0x6a3c8e51) * Math.PI * 2;
        const phase01 = hashCell(seedLo, isWrap, iu, 0x7c5e2d93);
        const reliefGain = clamp((relief - VALLEY_INVERSION_MIN_RELIEF_M) / 90, 0.35, 1.0);

        this.anchors.push({
          absS,
          absU,
          fogZ,
          halfSpanS,
          halfSpanU,
          yawRad,
          intensity: 0.58 + 0.42 * reliefGain,
          phase01,
        });
      }
    }

    this.#syncResult.cacheHit = false;
    this.#syncResult.probes = probes;
    return this.#syncResult;
  }
}

/**
 * Packs visible valley-inversion fog-sea deck instances into `out` (12 floats / 48 bytes per
 * instance) with zero per-frame allocations on warm frames.
 */
export function packValleyInversionInto(
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camH: number,
  sunElevRad: number,
  active: boolean,
  sampler: ValleyInversionHeightSampler,
  cache: ValleyInversionCellCache,
  out: Float32Array,
  opts?: PackValleyInversionOptions,
): PackValleyInversionResult {
  const skip = valleyInversionSkipReason(ring, sunElevRad, camH, active);
  if (skip !== 'ok' || !ring) {
    return cache.writePackResult(skip, 0, false, 0, 0);
  }

  const twilightStrength = valleyInversionTwilightStrength(sunElevRad);
  if (twilightStrength <= 0.005) {
    return cache.writePackResult(sunElevRad > 0.14 ? 'high-sun' : 'deep-night', 0, false, 0, 0);
  }

  const cellSizeM = opts?.cellSizeM ?? VALLEY_INVERSION_CELL_SIZE_M;
  const gridRadius = opts?.gridRadius ?? VALLEY_INVERSION_GRID_RADIUS;
  const probeStepM = opts?.probeStepM ?? 140;
  const spawnChance = opts?.spawnChance ?? 0.9;
  const maxByBuf = Math.floor(out.length / VALLEY_INVERSION_INSTANCE_FLOATS);
  const maxInstances = Math.min(
    maxByBuf,
    opts?.maxInstances ?? VALLEY_INVERSION_MAX_INSTANCES,
    VALLEY_INVERSION_MAX_INSTANCES,
  );
  if (maxInstances <= 0) {
    return cache.writePackResult('uninitialized', 0, false, 0, 0);
  }

  const circ = ring.circumferenceM;
  if (
    !Number.isFinite(circ) ||
    circ <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !Number.isFinite(camS) ||
    !Number.isFinite(camU)
  ) {
    return cache.writePackResult('no-basins', 0, false, 0, twilightStrength);
  }
  const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
  const centerCellS = floorMod(Math.floor(floorMod(camS, circ) / cellSizeM), totalCellsS);
  const centerCellU = Math.floor(camU / cellSizeM);

  const synced = cache.sync(
    ring,
    sampler,
    centerCellS,
    centerCellU,
    cellSizeM,
    gridRadius,
    probeStepM,
    spawnChance,
  );

  const anchors = cache.anchors;
  const maxDistM = (gridRadius + 0.5) * cellSizeM;
  const maxDistSq = maxDistM * maxDistM;
  let visible = 0;

  for (let i = 0; i < anchors.length && visible < maxInstances; i++) {
    const a = anchors[i];
    if (!a) continue;
    const ds = wrapDeltaS(a.absS, camS, circ);
    const du = a.absU - camU;
    const d2 = ds * ds + du * du;
    if (d2 > maxDistSq) continue;

    const base = visible * VALLEY_INVERSION_INSTANCE_FLOATS;
    // vec4[0]: ds, du, fogZ, intensity * twilightStrength
    out[base] = ds;
    out[base + 1] = du;
    out[base + 2] = a.fogZ;
    out[base + 3] = a.intensity * twilightStrength;
    // vec4[1]: halfSpanS, halfSpanU, cosYaw, sinYaw
    out[base + 4] = a.halfSpanS;
    out[base + 5] = a.halfSpanU;
    out[base + 6] = Math.cos(a.yawRad);
    out[base + 7] = Math.sin(a.yawRad);
    // vec4[2]: phase01, maxDistM, reserved, reserved
    out[base + 8] = a.phase01;
    out[base + 9] = maxDistM;
    out[base + 10] = 0;
    out[base + 11] = 0;
    visible++;
  }

  if (visible === 0) {
    return cache.writePackResult('no-basins', 0, synced.cacheHit, synced.probes, twilightStrength);
  }

  return cache.writePackResult('ok', visible, synced.cacheHit, synced.probes, twilightStrength);
}
