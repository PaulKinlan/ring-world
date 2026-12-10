// Pure subterranean acoustic & enclosure probing helpers shared by `underground-caves/boot.ts`
// and unit tests. Kept separate from `boot.ts` so Vite/Rolldown cleanly splits the lazy runtime.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { CaveKind, CaveSample, CaveTheme, RingContext } from '@arcward/worldgen';

const MIN_ATMOS_DENSITY = 0.03;
const DEFAULT_PROBE_DIST_M = 6;
/** Conservative seam margin (fraction of one Option B pair) around glass skylight bays. */
export const CAVE_OPTION_B_SEAM_MARGIN = 0.04;

function mulModFinite(a: number, b: number, mod: number): number {
  const m = Math.abs(mod);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  const sign = a < 0 !== b < 0 ? -1 : 1;
  const x = Math.abs(a) % m;
  const y = Math.abs(b) % m;
  if (x === 0 || y === 0) return 0;
  if (x * y < 9e15) {
    const r = (x * y) % m;
    return r === 0 ? 0 : sign * r;
  }
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1`,
 * capped at `12` pairs). Returns `0` on open rings and explicit Option A (`bands < 2`).
 */
export function resolveCaveOptionBPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    const raw = Math.floor(spec.bands);
    if (raw < 2) return 0;
    return raw % 2 === 0 ? Math.min(12, Math.floor(raw / 2)) : Math.min(12, raw);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)`. */
export function wrapCaveAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  let w: number;
  if (Math.abs(ts0) <= 1e10 && Math.abs(s) <= 1e12) {
    w = floorMod(ts0 * TILE_BASE_M + s, circumferenceM);
  } else {
    const tileMod = floorMod(TILE_BASE_M, circumferenceM);
    const tsPart = mulModFinite(ts0 % circumferenceM, tileMod, circumferenceM);
    const sPart = s % circumferenceM;
    w = floorMod(tsPart + sPart, circumferenceM);
  }
  return !Number.isFinite(w) || w === 0 ? 0 : w;
}

/** True when `pos` lies over an O'Neill Option B transparent glass skylight bay (no subterranean cave). */
export function isCavePosOnOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  margin = CAVE_OPTION_B_SEAM_MARGIN,
): boolean {
  const pairs = resolveCaveOptionBPairs(spec);
  if (
    pairs <= 0 ||
    !spec ||
    !pos ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.2, margin)) : 0;
  const sAbs = wrapCaveAbsS(pos, spec.circumferenceM);
  const phase = floorMod((sAbs / spec.circumferenceM) * pairs, 1);
  return phase >= 0.5 - safeMargin || phase < safeMargin;
}

const VALID_CAVE_KINDS: ReadonlySet<string> = new Set<CaveKind>([
  'none',
  'tunnel',
  'cavern',
  'sinkhole',
  'undercroft',
  'starwell',
]);

const VALID_CAVE_THEMES: ReadonlySet<string> = new Set<CaveTheme>([
  'root-hall',
  'ember-tube',
  'ice-hollow',
  'sea-cave',
  'slot-cave',
  'undercroft',
]);

const THEME_MOISTURE_BIAS: Readonly<Record<CaveTheme, number>> = {
  'root-hall': 0.08,
  'ember-tube': -0.18,
  'ice-hollow': 0.12,
  'sea-cave': 0.25,
  'slot-cave': -0.08,
  undercroft: -0.05,
};

function sanitizeCaveKind(kind: unknown): CaveKind {
  return typeof kind === 'string' && VALID_CAVE_KINDS.has(kind) ? (kind as CaveKind) : 'none';
}

function sanitizeCaveTheme(theme: unknown): CaveTheme {
  return typeof theme === 'string' && VALID_CAVE_THEMES.has(theme)
    ? (theme as CaveTheme)
    : 'root-hall';
}

function clamp01(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  return Math.min(x, 1);
}

function clampFinite(x: number | undefined, lo: number, hi: number, fallback: number): number {
  if (x === undefined || !Number.isFinite(x)) return fallback;
  return Math.max(lo, Math.min(hi, x));
}

export type CaveDensitySampler = (ts0: number, s: number, u: number, h: number) => number;

export interface CaveEnclosureProbeResult {
  /** Combined geometric cave enclosure in `[0, 1]`. */
  readonly enclosure: number;
  /** Overhead ceiling / rock roof coverage in `[0, 1]`. */
  readonly ceilingCover: number;
  /** Cardinal horizontal rock wall coverage in `[0, 1]`. */
  readonly wallCover: number;
}

/**
 * Probes local geometric enclosure around `pos` using a positive-solid SDF sampler
 * (`density > 0` is solid terrain/rock, matching `@arcward/worldgen`'s volume SDF convention).
 * Distinguishes open trenches/canyons (low enclosure) from roofed dug tunnels & caverns (high enclosure).
 */
export function probeCaveEnclosure(
  sampleDensity: CaveDensitySampler,
  pos: Readonly<RingPos>,
  probeDistM = DEFAULT_PROBE_DIST_M,
): CaveEnclosureProbeResult {
  if (
    !pos ||
    typeof sampleDensity !== 'function' ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
  ) {
    return { enclosure: 0, ceilingCover: 0, wallCover: 0 };
  }
  const d =
    Number.isFinite(probeDistM) && probeDistM > 0.25
      ? Math.min(probeDistM, 64)
      : DEFAULT_PROBE_DIST_M;

  const isSolid = (ds: number, du: number, dh: number): boolean => {
    try {
      const v = sampleDensity(pos.ts0, pos.s + ds, pos.u + du, pos.h + dh);
      return Number.isFinite(v) && v > 0;
    } catch {
      return false;
    }
  };

  const nearRoof = isSolid(0, 0, d);
  const highRoof = isSolid(0, 0, d * 2);
  const ceilingCover = nearRoof ? 1 : highRoof ? 0.65 : 0;

  let walls = 0;
  if (isSolid(d, 0, 0)) walls++;
  if (isSolid(-d, 0, 0)) walls++;
  if (isSolid(0, d, 0)) walls++;
  if (isSolid(0, -d, 0)) walls++;
  const wallCover = walls * 0.25;

  const enclosure = clamp01(
    ceilingCover > 0 ? 0.6 * ceilingCover + 0.4 * wallCover : 0.2 * wallCover,
  );
  return { enclosure, ceilingCover, wallCover };
}

export interface CaveAcousticInput {
  readonly spec: RingSpec;
  readonly pos: Readonly<RingPos>;
  /** Local unedited terrain surface height in metres (falls back to `h = 0` datum if omitted). */
  readonly groundH?: number;
  /** Optional geometric probe result from `probeCaveEnclosure`. */
  readonly probe?: CaveEnclosureProbeResult;
  /** Optional count of nearby carved tunnel/cavern edits. */
  readonly editCount?: number;
  /** Optional deterministic 3D natural cave sample at `pos` from `@arcward/worldgen`. */
  readonly cave?: Readonly<CaveSample>;
}

export interface CaveAcousticState {
  /** Subterranean depth below surface in metres (`>= 0`). */
  readonly depthBelowM: number;
  /** Acoustic enclosure in `[0, 1]` fed to `SoundscapeParams.enclosure`. */
  readonly enclosure: number;
  /** Deep-chamber impulse RT60 scaling in `[0, 1]` fed to `CaveReverb` (`SoundscapeParams.caveDepth`). */
  readonly caveDepth: number;
  /** Subterranean moisture drip cadence in `[0, 1]` fed to `SoundscapeParams.dripActivity`. */
  readonly dripActivity: number;
  /** Linear `CaveReverb` wet gain multiplier in `[0, 1.4]` (`0` above ground or in vacuum). */
  readonly caveGain: number;
  /** Estimated `CaveReverb` RT60 decay time in seconds (`0` when inactive). */
  readonly rt60EstS: number;
  /** Active natural cave classification at `pos` (`'none'` outside natural caves). */
  readonly caveKind: CaveKind;
  /** Subterranean biome/structural theme at `pos` (`'root-hall'` default). */
  readonly caveTheme: CaveTheme;
  /** Normalized `[0, 1]` sky/viewport daylight exposure inside shafts, mouths, and starwells. */
  readonly skylightFactor: number;
  /** True when `pos` lies inside a flooded natural cave below `waterLevelM`. */
  readonly flooded: boolean;
}

/** Minimal `@arcward/worldgen` subset used by `probeNaturalCaveAt`. */
export interface NaturalCaveWorldgenApi {
  heightAt(ctx: RingContext, ts0: number, s: number, u: number): number;
  baseFoundationHeightAt(
    ctx: RingContext,
    ts0: number,
    s: number,
    u: number,
    groundH: number,
  ): number;
  caveSampleInto(
    ctx: RingContext,
    ts0: number,
    s: number,
    u: number,
    h: number,
    surfaceH: number,
    foundationH: number,
    out: CaveSample,
  ): void;
  applyCavesToDensity(baseDensityM: number, cave: CaveSample): number;
}

export interface NaturalCaveProbeResult {
  readonly groundH: number | undefined;
  readonly probe: CaveEnclosureProbeResult | undefined;
  readonly cave: CaveSample | undefined;
}

/**
 * Evaluates terrain surface elevation, deterministic 3D natural cave classification (`caveSampleInto`),
 * and 6-point cave-aware geometric enclosure (`applyCavesToDensity`) into caller-provided scratch structs.
 */
export function probeNaturalCaveAt(
  wg: NaturalCaveWorldgenApi,
  wctx: RingContext,
  pos: Readonly<RingPos>,
  outCave: CaveSample,
  probeCaveScratch: CaveSample,
  probeDistM = DEFAULT_PROBE_DIST_M,
): NaturalCaveProbeResult {
  if (
    !wg ||
    !wctx ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
  ) {
    return { groundH: undefined, probe: undefined, cave: undefined };
  }

  const halfW = Number.isFinite(wctx.halfWidthM) && wctx.halfWidthM > 0 ? wctx.halfWidthM : 0;
  const clampU = (uVal: number) => (halfW > 0 ? Math.max(-halfW, Math.min(halfW, uVal)) : uVal);

  let groundH: number | undefined;
  let centerFoundationH: number | undefined;
  let sampledCave: CaveSample | undefined;
  try {
    const centerU = clampU(pos.u);
    const gh = wg.heightAt(wctx, pos.ts0, pos.s, centerU);
    if (Number.isFinite(gh)) {
      groundH = gh;
      const fh = wg.baseFoundationHeightAt(wctx, pos.ts0, pos.s, centerU, gh);
      if (Number.isFinite(fh)) {
        centerFoundationH = fh;
        wg.caveSampleInto(wctx, pos.ts0, pos.s, centerU, pos.h, gh, fh, outCave);
        sampledCave = outCave;
      }
    }

    const probe = probeCaveEnclosure(
      (pTs0, pS, pU, pH) => {
        const clampedU = clampU(pU);
        const isCenterCol = pTs0 === pos.ts0 && pS === pos.s && clampedU === centerU;
        const pGh =
          isCenterCol && groundH !== undefined ? groundH : wg.heightAt(wctx, pTs0, pS, clampedU);
        if (!Number.isFinite(pGh)) return -1;
        const baseDensity = pGh - pH;
        const pFh =
          isCenterCol && centerFoundationH !== undefined
            ? centerFoundationH
            : wg.baseFoundationHeightAt(wctx, pTs0, pS, clampedU, pGh);
        if (!Number.isFinite(pFh)) return baseDensity;
        wg.caveSampleInto(wctx, pTs0, pS, clampedU, pH, pGh, pFh, probeCaveScratch);
        return wg.applyCavesToDensity(baseDensity, probeCaveScratch);
      },
      pos,
      probeDistM,
    );

    return { groundH, probe, cave: sampledCave };
  } catch {
    return { groundH: undefined, probe: undefined, cave: undefined };
  }
}

/**
 * Maps player subterranean depth, geometric rock enclosure, nearby dug tunnel edits, natural 3D cave
 * chambers/skylights/flooding, and ring physical atmosphere/moisture into sanitized `CaveReverb`
 * acoustic coupling parameters.
 */
export function computeCaveAcousticCoupling(input: CaveAcousticInput): CaveAcousticState {
  if (!input?.spec || !input.pos) {
    return {
      depthBelowM: 0,
      enclosure: 0,
      caveDepth: 0,
      dripActivity: 0,
      caveGain: 0,
      rt60EstS: 0,
      caveKind: 'none',
      caveTheme: 'root-hall',
      skylightFactor: 0,
      flooded: false,
    };
  }
  const { spec, pos, groundH, probe, editCount, cave } = input;
  if (isCavePosOnOptionBWindow(spec, pos)) {
    return {
      depthBelowM: 0,
      enclosure: 0,
      caveDepth: 0,
      dripActivity: 0,
      caveGain: 0,
      rt60EstS: 0,
      caveKind: 'none',
      caveTheme: 'root-hall',
      skylightFactor: 1,
      flooded: false,
    };
  }
  const h = Number.isFinite(pos.h) ? pos.h : 0;
  const depthBelowM =
    groundH !== undefined && Number.isFinite(groundH) ? Math.max(0, groundH - h) : Math.max(0, -h);

  const rawKind = cave ? sanitizeCaveKind(cave.kind) : 'none';
  const inNaturalCave =
    cave !== undefined && Number.isFinite(cave.carveM) && cave.carveM > 0 && rawKind !== 'none';
  const caveKind: CaveKind = inNaturalCave ? rawKind : 'none';
  const caveTheme: CaveTheme = inNaturalCave ? sanitizeCaveTheme(cave.theme) : 'root-hall';
  const skylightFactor = inNaturalCave ? clampFinite(cave.skylightFactor, 0, 1, 0) : 0;
  const flooded = inNaturalCave && Boolean(cave.flooded);

  const probeEnc = clampFinite(probe?.enclosure, 0, 1, 0);
  const depthEnc = depthBelowM > 1.2 ? clamp01((depthBelowM - 1.2) / 14) : 0;
  const safeEdits = Number.isFinite(editCount) && (editCount ?? 0) > 0 ? (editCount as number) : 0;
  const editBoost = depthBelowM > 1.2 || probeEnc > 0.2 ? Math.min(0.15, safeEdits * 0.03) : 0;
  const rawEnclosure = clamp01(Math.max(probeEnc, depthEnc) + editBoost);
  const enclosure = clamp01(rawEnclosure * (1 - 0.45 * skylightFactor));

  const rawAtmos = spec.atmosphere?.density;
  const atmos = Number.isFinite(rawAtmos) ? Math.max(0, rawAtmos) : 0;
  const silentHulk =
    typeof spec.condition === 'string' && spec.condition.trim().toLowerCase() === 'wrecked';
  const activeUnderground =
    depthBelowM > 1.2 || enclosure > 0.25 || (inNaturalCave && enclosure > 0.08);
  if (!activeUnderground || silentHulk || atmos < MIN_ATMOS_DENSITY) {
    return {
      depthBelowM,
      enclosure: activeUnderground ? enclosure : 0,
      caveDepth: 0,
      dripActivity: 0,
      caveGain: 0,
      rt60EstS: 0,
      caveKind,
      caveTheme,
      skylightFactor,
      flooded,
    };
  }

  const airScale = clamp01((atmos - MIN_ATMOS_DENSITY) / (0.35 - MIN_ATMOS_DENSITY));
  const depthNorm = clamp01((depthBelowM - 1.2) / 45);
  let chamberBias = 0;
  if (inNaturalCave) {
    if (caveKind === 'cavern') chamberBias = 0.18;
    else if (caveKind === 'undercroft') chamberBias = 0.14;
    else if (caveKind === 'sinkhole' || caveKind === 'starwell') {
      chamberBias = -0.08 * skylightFactor;
    } else if (caveTheme === 'slot-cave') {
      chamberBias = 0.06;
    }
  }
  const caveDepth = clamp01(depthNorm * (0.45 + 0.55 * enclosure) + enclosure * 0.18 + chamberBias);

  const ocean = clamp01(spec.oceanFraction ?? 0);
  const themeMoisture = inNaturalCave ? (THEME_MOISTURE_BIAS[caveTheme] ?? 0) : 0;
  const floodBoost = flooded ? 0.3 : 0;
  const dripActivity =
    ocean > 0 || depthBelowM > 3.5 || flooded || (inNaturalCave && caveTheme === 'sea-cave')
      ? clamp01(
          ((0.2 + 0.5 * ocean + 0.3 * caveDepth) * enclosure +
            themeMoisture * enclosure +
            floodBoost) *
            airScale,
        )
      : 0;

  const caveGain = clamp01(0.35 + 0.65 * enclosure) * (0.85 + 0.35 * caveDepth) * airScale;
  const rt60EstS = 0.45 + 2.15 * caveDepth;

  return {
    depthBelowM,
    enclosure,
    caveDepth,
    dripActivity,
    caveGain,
    rt60EstS,
    caveKind,
    caveTheme,
    skylightFactor,
    flooded,
  };
}
