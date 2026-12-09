// Biosphere derivation: continuous star-spectrum pigment baseline, gravity buckling scaling,
// condition profiles, and ring-wide strangeness (design 12; L1, L4).
import type { ProvinceStyleData } from '@arcward/content';
import type { Condition, LightScheme, Rgb, RingKey, RingSpec, Seed, StarSpec } from '@arcward/core';
import { clamp, dcos, dpow, dsin, dsqrt, lerp, smoothstep } from '@arcward/detmath';
import { ringKey } from '@arcward/ringspec';
import { deriveSeed, Pcg32 } from '@arcward/rng';

/** Canonical runtime flag name gating activation of generated flora when wired into runtime paths. */
export const TREE_OF_LIFE_FLAG = 'tree-of-life';

/** Deepest native kingdoms generated per ring; `'drifters'` joins at high strangeness (L1). */
export type KingdomId = 'flora' | 'fauna' | 'drifters';

/** How sharply daylight transitions drive native diurnal behaviour (design 12). */
export type DuskResponse = 'sharp' | 'gradual' | 'erratic';

/** Minimum and maximum lineage count emitted for any ring (design 12). */
export const MIN_LINEAGES = 6;
export const MAX_LINEAGES = 20;

/** Strangeness threshold at or above which the third kingdom (`'drifters'`) arises. */
export const DRIFTER_STRANGENESS_THRESHOLD = 0.7;

const INV_SQRT3 = 1 / dsqrt(3);
const MIN_GRAVITY_SCALE = 0.25;
const MAX_GRAVITY_SCALE = 4.0;
const NEG_ONE_THIRD = -1 / 3;

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

export interface TreeOfLifeOptions {
  /** Optional `[0, 1]` override until `RingSpec.strangeness` lands in its own contract PR. */
  strangenessOverride?: number;
  /** Optional province styles overriding `@arcward/content`'s built-in `provinceStyles`. */
  provinceStyles?: readonly ProvinceStyleData[];
}

/** Ring-wide native biosphere parameters shared by every clade on the ring. */
export interface Biosphere {
  readonly ringKey: RingKey;
  readonly seed: Seed;
  readonly strangeness: number;
  readonly treeDepth: number;
  readonly primaryLeafRgb: Rgb;
  readonly secondaryLeafRgb: Rgb;
  readonly barkBaseRgb: Rgb;
  readonly heightScale: number;
  readonly aquaticFraction: number;
  readonly duskResponse: DuskResponse;
  readonly solarTracking: number;
  readonly diversityFactor: number;
  readonly dominanceSkew: number;
  readonly kingdoms: readonly KingdomId[];
  readonly lineageCount: number;
}

/**
 * Euler-buckling trunk height multiplier `h / h0 = (g / g0)^(-1/3)` with `g0 = 1.0` (design 12).
 * Yields `~1.494` at `0.3 g`, `1.0` at `1.0 g`, and `~0.874` at `1.5 g`.
 */
export function gravityHeightScale(gravityG: number): number {
  if (!Number.isFinite(gravityG) || gravityG <= 0) {
    throw new RangeError(`gravityHeightScale: gravityG must be finite and > 0, got ${gravityG}`);
  }
  if (gravityG === 1) return 1;
  return clamp(dpow(gravityG, NEG_ONE_THIRD), MIN_GRAVITY_SCALE, MAX_GRAVITY_SCALE);
}

/** Rotates a linear RGB triple deterministically around the neutral grey axis `(1, 1, 1)`. */
export function rotateLinearHue(rgb: Rgb, angleRad: number, minV = 0.02, maxV = 0.96): Rgb {
  const lo = finiteOr(minV, 0.02);
  const hi = Math.max(lo, finiteOr(maxV, 0.96));
  const safeAngle = finiteOr(angleRad, 0);
  const c = dcos(safeAngle);
  const s = dsin(safeAngle);
  const k = INV_SQRT3;
  const r = finiteOr(rgb?.[0] ?? 0, 0);
  const g = finiteOr(rgb?.[1] ?? 0, 0);
  const b = finiteOr(rgb?.[2] ?? 0, 0);
  const dot = (r + g + b) * k;
  const oneMinusC = 1 - c;
  const cx = k * (b - g);
  const cy = k * (r - b);
  const cz = k * (g - r);
  return [
    clamp(r * c + cx * s + k * dot * oneMinusC, lo, hi),
    clamp(g * c + cy * s + k * dot * oneMinusC, lo, hi),
    clamp(b * c + cz * s + k * dot * oneMinusC, lo, hi),
  ];
}

/** Perturbs each linear RGB channel uniformly within `[-spread, +spread]` and clamps safely. */
export function jitterRgb(base: Rgb, rng: Pcg32, spread: number, minV = 0.02, maxV = 0.96): Rgb {
  const lo = finiteOr(minV, 0.02);
  const hi = Math.max(lo, finiteOr(maxV, 0.96));
  const s = Number.isFinite(spread) ? Math.abs(spread) : 0;
  const r = finiteOr(base?.[0] ?? 0, 0);
  const g = finiteOr(base?.[1] ?? 0, 0);
  const b = finiteOr(base?.[2] ?? 0, 0);
  return [
    clamp(r + rng.range(-s, s), lo, hi),
    clamp(g + rng.range(-s, s), lo, hi),
    clamp(b + rng.range(-s, s), lo, hi),
  ];
}

/** Linearly mixes two linear RGB colours using deterministic `lerp`. */
export function mixRgb(a: Rgb, b: Rgb, t: number, minV = 0.02, maxV = 0.96): Rgb {
  const lo = finiteOr(minV, 0.02);
  const hi = Math.max(lo, finiteOr(maxV, 0.96));
  const tt = finiteOr(t, 0);
  const ar = finiteOr(a?.[0] ?? 0, 0);
  const ag = finiteOr(a?.[1] ?? 0, 0);
  const ab = finiteOr(a?.[2] ?? 0, 0);
  const br = finiteOr(b?.[0] ?? 0, 0);
  const bg = finiteOr(b?.[1] ?? 0, 0);
  const bb = finiteOr(b?.[2] ?? 0, 0);
  return [
    clamp(lerp(ar, br, tt), lo, hi),
    clamp(lerp(ag, bg, tt), lo, hi),
    clamp(lerp(ab, bb, tt), lo, hi),
  ];
}

function conditionProfile(condition: Condition): {
  baseDepth: number;
  diversityFactor: number;
  dominanceSkew: number;
} {
  switch (condition) {
    case 'pristine':
      return { baseDepth: 3, diversityFactor: 0.95, dominanceSkew: 0.18 };
    case 'weathered':
      return { baseDepth: 4, diversityFactor: 1.0, dominanceSkew: 0.34 };
    case 'failing':
      return { baseDepth: 4, diversityFactor: 0.65, dominanceSkew: 0.85 };
    case 'wrecked':
      return { baseDepth: 2, diversityFactor: 0.4, dominanceSkew: 0.72 };
    default:
      return { baseDepth: 4, diversityFactor: 1.0, dominanceSkew: 0.34 };
  }
}

function lightProfile(light: LightScheme): { duskResponse: DuskResponse; dayLengthS: number } {
  if (!light || typeof light !== 'object') {
    return { duskResponse: 'gradual', dayLengthS: 86_400 };
  }
  switch (light.kind) {
    case 'squares': {
      const plates = light.plates;
      const period =
        plates && Number.isFinite(plates.periodS) && plates.periodS > 0 ? plates.periodS : 86_400;
      const count = plates && Number.isFinite(plates.count) && plates.count >= 1 ? plates.count : 1;
      return {
        duskResponse: 'sharp',
        dayLengthS: period / count,
      };
    }
    case 'orbital': {
      const orbit = light.orbit;
      return {
        duskResponse: 'gradual',
        dayLengthS:
          orbit && Number.isFinite(orbit.dayLengthS) && orbit.dayLengthS > 0
            ? orbit.dayLengthS
            : 86_400,
      };
    }
    case 'artificial': {
      const artificial = light.artificial;
      const cond = finiteOr(artificial?.condition ?? 0.5, 0.5);
      return {
        duskResponse: cond < 0.7 ? 'erratic' : 'gradual',
        dayLengthS:
          artificial && Number.isFinite(artificial.dayLengthS) && artificial.dayLengthS > 0
            ? artificial.dayLengthS
            : 86_400,
      };
    }
    default:
      return { duskResponse: 'gradual', dayLengthS: 86_400 };
  }
}

function starPigmentBaseline(
  star: StarSpec,
  strangeness: number,
  rng: Pcg32,
): { primaryLeafRgb: Rgb; secondaryLeafRgb: Rgb; barkBaseRgb: Rgb } {
  const sr = finiteOr(star?.colorRGB?.[0] ?? 1, 1);
  const sg = finiteOr(star?.colorRGB?.[1] ?? 0.88, 0.88);
  const sb = finiteOr(star?.colorRGB?.[2] ?? 0.83, 0.83);
  const peak = Math.max(sr, sg, sb, 1e-4);
  const redness = clamp((sr - sb) / peak, -0.4, 1.0);
  const coolShift = smoothstep(0.25, 0.82, redness);
  const blueShift = smoothstep(0.08, -0.25, redness);
  const lumFactor = smoothstep(0.01, 0.95, Math.max(0, finiteOr(star?.luminositySun ?? 1, 1)));

  // Familiar yellow-star chlorophyll baseline, shifting continuously toward bright teal under
  // hotter blue-white light and dark high-absorption plum/violet under dim red light.
  const yellowPrimary: Rgb = [0.18, 0.56, 0.12];
  const whitePrimary: Rgb = [0.22, 0.63, 0.34];
  const redPrimary: Rgb = [0.16, 0.05, 0.17];

  const yellowSecondary: Rgb = [0.44, 0.68, 0.14];
  const whiteSecondary: Rgb = [0.4, 0.72, 0.5];
  const redSecondary: Rgb = [0.27, 0.09, 0.18];

  const yellowBark: Rgb = [0.26, 0.19, 0.12];
  const redBark: Rgb = [0.14, 0.09, 0.11];

  const absorbScale = lerp(0.58, 1.0, lumFactor);
  let primary = mixRgb(mixRgb(yellowPrimary, whitePrimary, blueShift), redPrimary, coolShift);
  let secondary = mixRgb(
    mixRgb(yellowSecondary, whiteSecondary, blueShift),
    redSecondary,
    coolShift,
  );
  let bark = mixRgb(yellowBark, redBark, coolShift * 0.75);

  primary = [
    clamp(primary[0] * absorbScale, 0.02, 0.92),
    clamp(primary[1] * absorbScale, 0.02, 0.92),
    clamp(primary[2] * absorbScale, 0.02, 0.92),
  ];
  secondary = [
    clamp(secondary[0] * absorbScale, 0.03, 0.94),
    clamp(secondary[1] * absorbScale, 0.03, 0.94),
    clamp(secondary[2] * absorbScale, 0.03, 0.94),
  ];

  // Strangeness widens hue exploration while tempering rotation under extreme red absorption.
  const hueBudget = strangeness * lerp(1.55, 0.45, coolShift);
  const hueAngle = rng.range(-hueBudget, hueBudget);
  const spread = lerp(0.03, 0.1, strangeness) * lerp(1.0, 0.45, coolShift);
  primary = jitterRgb(rotateLinearHue(primary, hueAngle), rng, spread);
  secondary = jitterRgb(rotateLinearHue(secondary, hueAngle * 0.85), rng, spread);
  bark = jitterRgb(rotateLinearHue(bark, hueAngle * 0.35), rng, spread * 0.6, 0.03, 0.75);

  return { primaryLeafRgb: primary, secondaryLeafRgb: secondary, barkBaseRgb: bark };
}

/** Derives the ring's deterministic biosphere parameters strictly from `spec` (and optional override). */
export function generateBiosphere(spec: RingSpec, opts: TreeOfLifeOptions = {}): Biosphere {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('generateBiosphere: spec must be an object');
  }
  if (typeof spec.seed !== 'bigint') {
    throw new RangeError(`generateBiosphere: spec.seed must be a bigint, got ${typeof spec.seed}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const key = ringKey(spec);
  const bioSeed = deriveSeed(spec.seed, 'biosphere');
  const rng = new Pcg32(bioSeed);
  const rawStrangeness =
    safeOpts.strangenessOverride !== undefined
      ? safeOpts.strangenessOverride
      : new Pcg32(deriveSeed(spec.seed, 'biosphere:strangeness')).nextFloat();
  if (!Number.isFinite(rawStrangeness)) {
    throw new RangeError(`generateBiosphere: strangeness must be finite, got ${rawStrangeness}`);
  }
  if (!Number.isFinite(spec.oceanFraction)) {
    throw new RangeError(
      `generateBiosphere: oceanFraction must be finite, got ${spec.oceanFraction}`,
    );
  }
  const strangeness = clamp(rawStrangeness, 0, 1);
  const cond = conditionProfile(spec.condition);
  const light = lightProfile(spec.light);
  const aquaticFraction = clamp(spec.oceanFraction, 0, 1);
  const heightScale = gravityHeightScale(spec.gravityG);
  const solarTracking = smoothstep(3_600, 172_800, Math.max(0, light.dayLengthS));
  const hasDrifters = strangeness >= DRIFTER_STRANGENESS_THRESHOLD;
  const kingdoms: readonly KingdomId[] = hasDrifters
    ? ['flora', 'fauna', 'drifters']
    : ['flora', 'fauna'];
  const rawCount =
    lerp(MIN_LINEAGES, 16, cond.diversityFactor) + rng.range(-1, 2.5) + (hasDrifters ? 2 : 0);
  const lineageCount = clamp(Math.round(rawCount), MIN_LINEAGES, MAX_LINEAGES);
  const treeDepth = clamp(
    cond.baseDepth + (strangeness > 0.65 && cond.baseDepth < 4 ? 1 : 0),
    2,
    4,
  );
  const pigments = starPigmentBaseline(spec.star, strangeness, rng);

  return {
    ringKey: key,
    seed: bioSeed,
    strangeness,
    treeDepth,
    primaryLeafRgb: pigments.primaryLeafRgb,
    secondaryLeafRgb: pigments.secondaryLeafRgb,
    barkBaseRgb: pigments.barkBaseRgb,
    heightScale,
    aquaticFraction,
    duskResponse: light.duskResponse,
    solarTracking,
    diversityFactor: cond.diversityFactor,
    dominanceSkew: cond.dominanceSkew,
    kingdoms,
    lineageCount,
  };
}
