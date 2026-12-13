// Deterministic continuous per-ring province surface & atmospheric mutations over the 19-surface
// Wave 39 PBR library (Design 72 §4.2, #5673). Zero edits to terrain elevation math or ring-v1
// heightfield golden hashes.
import { provinceStyles as defaultProvinceStyles, type ProvinceStyleData } from '@arcward/content';
import type { Rgb, RingSpec } from '@arcward/core';
import { clamp, lerp } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import {
  type Biosphere,
  jitterRgb,
  mixRgb,
  rotateLinearHue,
} from '../life/tree-of-life/biosphere.ts';
import { deriveStarPigmentPalette } from '../life/tree-of-life/flora-grammar.ts';

/** Total PBR surface layers across terrestrial (0..12) + Nano Banana 3 alien (13..18) packs. */
export const SURFACE_LIBRARY_COUNT = 19;

/** First layer index belonging to the 6 Wave 39 Nano Banana 3 alien surfaces (`13..18`). */
export const ALIEN_SURFACE_START_INDEX = 13;

/** Continuous deterministic per-ring mutation applied on top of one `ProvinceStyleData`. */
export interface RingProvinceMutation {
  readonly styleId: string;
  /** Four remixed PBR surface layer indices `[flatCover, slopeTalus, cliffBedrock, wetMargin]` in `0..18`. */
  readonly layerIndices: readonly [number, number, number, number];
  /** Snow/cap PBR surface layer index in `0..18`. */
  readonly snowLayerIndex: number;
  /** Multiplier applied to province sedimentary strata vertical repeat spacing. */
  readonly strataStepMul: number;
  /** Additive delta applied to province strata tint modulation strength. */
  readonly strataStrengthDelta: number;
  /** Mutated linear RGB strata band colour A (`[0.02, 0.96]`). */
  readonly strataColorA: Rgb;
  /** Mutated linear RGB strata band colour B (`[0.02, 0.96]`). */
  readonly strataColorB: Rgb;
  /** Continuous surface wetness bias (`[-0.35, +0.45]`). */
  readonly wetnessBias: number;
  /** Continuous linear roughness offset (`[-0.22, +0.22]`). */
  readonly roughnessOffset: number;
  /** Continuous texture tiling scale multiplier (`[0.65, 1.45]`). */
  readonly tileScaleMul: number;
  /** Atmospheric fog hue shift target in grounded linear RGB (`[0.02, 0.96]`). */
  readonly fogHueShiftRgb: Rgb;
  /** Additive RGB delta applied to province palette offsets (`[-0.18, +0.18]`). */
  readonly paletteOffsetDelta: readonly [number, number, number];
  /** Star-spectrum synced primary far-forest macro canopy colour (`[0.02, 0.96]`). */
  readonly canopyColorA: Rgb;
  /** Star-spectrum synced secondary far-forest grove accent colour (`[0.02, 0.96]`). */
  readonly canopyColorB: Rgb;
}

interface ProvinceBaseline {
  readonly layers: readonly [number, number, number, number];
  readonly snowLayer: number;
  readonly strataA: Rgb;
  readonly strataB: Rgb;
}

// Baseline layer indices matching `packages/render/src/terrain/materials/{manifest,provinces}.ts`:
// 0 rock-layered, 1 rock-broken, 2 rock-smooth, 3 scree, 4 sand, 5 dry-soil, 6 wet-mud,
// 7 moss, 8 bark-furrowed, 9 bark-smooth, 10 ice, 11 salt-crust, 12 pebbles,
// 13 builder-alloy-plate, 14 xenomoss-lattice, 15 columnar-basalt, 16 monolith-relief,
// 17 chitin-strata, 18 alien-bark-plated.
const PROVINCE_BASELINES: Readonly<Record<string, ProvinceBaseline>> = {
  'banded-reach': {
    layers: [4, 3, 0, 12],
    snowLayer: 11,
    strataA: [0.72, 0.56, 0.36],
    strataB: [0.24, 0.14, 0.12],
  },
  redwold: {
    layers: [7, 5, 1, 6],
    snowLayer: 10,
    strataA: [0.46, 0.24, 0.2],
    strataB: [0.22, 0.14, 0.15],
  },
  'blue-shelf': {
    layers: [10, 3, 2, 6],
    snowLayer: 10,
    strataA: [0.5, 0.62, 0.74],
    strataB: [0.18, 0.24, 0.36],
  },
  'needle-sea': {
    layers: [4, 1, 0, 12],
    snowLayer: 10,
    strataA: [0.44, 0.41, 0.36],
    strataB: [0.18, 0.19, 0.22],
  },
  'stillwater-pans': {
    layers: [11, 4, 2, 6],
    snowLayer: 11,
    strataA: [0.68, 0.64, 0.58],
    strataB: [0.34, 0.34, 0.38],
  },
  'bloom-downs': {
    layers: [7, 5, 1, 6],
    snowLayer: 10,
    strataA: [0.38, 0.42, 0.28],
    strataB: [0.18, 0.17, 0.16],
  },
};

const DEFAULT_BASELINE: ProvinceBaseline = PROVINCE_BASELINES['bloom-downs'] as ProvinceBaseline;

// Per-slot candidate pools covering the full 19-surface library (`0..18`).
const FLAT_TERRESTRIAL = [4, 5, 7, 10, 11] as const;
const FLAT_ALIEN = [14, 16, 18, 13] as const;

const SLOPE_TERRESTRIAL = [1, 3, 4, 5, 8, 9, 12] as const;
const SLOPE_ALIEN = [17, 18, 14, 16] as const;

const CLIFF_TERRESTRIAL = [0, 1, 2, 8, 9] as const;
const CLIFF_ALIEN = [15, 13, 16, 17] as const;

const WET_TERRESTRIAL = [6, 12, 4, 7, 10, 11] as const;
const WET_ALIEN = [13, 14, 16, 17, 18] as const;

const SNOW_TERRESTRIAL = [10, 11, 4, 2] as const;
const SNOW_ALIEN = [16, 13, 17] as const;

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function clampSurface(index: number): number {
  return clamp(Math.round(index), 0, SURFACE_LIBRARY_COUNT - 1);
}

function pickRemixedLayer(
  baseLayer: number,
  terrestrialPool: readonly number[],
  alienPool: readonly number[],
  strangeness: number,
  rng: Pcg32,
): number {
  // At strangeness = 0.05 -> ~3% swap chance; at strangeness = 0.85 -> ~82% swap chance.
  const swapProb = clamp(strangeness * strangeness * 0.55 + strangeness * 0.5, 0, 0.92);
  if (rng.nextFloat() >= swapProb) {
    return clampSurface(baseLayer);
  }
  const alienShare = clamp(lerp(0.08, 0.68, strangeness), 0.05, 0.82);
  const pool = rng.nextFloat() < alienShare ? alienPool : terrestrialPool;
  return clampSurface(rng.pick(pool));
}

function deriveSingleProvinceMutation(
  style: ProvinceStyleData,
  spec: RingSpec,
  biosphere: Biosphere,
  starLeafA: Rgb,
  starLeafB: Rgb,
): RingProvinceMutation {
  const s = clamp(finiteOr(biosphere.strangeness, 0.25), 0, 1);
  const rng = new Pcg32(deriveSeed(spec.seed, 'province-mutation', style.id));
  const base = PROVINCE_BASELINES[style.id] ?? DEFAULT_BASELINE;

  const flatLayer = pickRemixedLayer(base.layers[0], FLAT_TERRESTRIAL, FLAT_ALIEN, s, rng);
  const slopeLayer = pickRemixedLayer(base.layers[1], SLOPE_TERRESTRIAL, SLOPE_ALIEN, s, rng);
  const cliffLayer = pickRemixedLayer(base.layers[2], CLIFF_TERRESTRIAL, CLIFF_ALIEN, s, rng);
  const wetLayer = pickRemixedLayer(base.layers[3], WET_TERRESTRIAL, WET_ALIEN, s, rng);
  const snowLayerIndex = pickRemixedLayer(
    base.snowLayer,
    SNOW_TERRESTRIAL,
    SNOW_ALIEN,
    s * 0.85,
    rng,
  );

  const strataStepMul = clamp(1 + rng.range(-0.42, 0.68) * s, 0.55, 1.75);
  const strataStrengthDelta = clamp(rng.range(-0.22, 0.34) * s, -0.25, 0.35);

  const hueShift = rng.range(-1.25, 1.25) * s;
  const strataSpread = lerp(0.015, 0.08, s);
  const strataColorA = jitterRgb(rotateLinearHue(base.strataA, hueShift), rng, strataSpread);
  const strataColorB = jitterRgb(rotateLinearHue(base.strataB, hueShift * 0.85), rng, strataSpread);

  const oceanTilt = (clamp(finiteOr(spec.oceanFraction, 0.4), 0, 1) - 0.4) * 0.25;
  const wetnessBias = clamp((rng.range(-0.34, 0.4) + oceanTilt) * s, -0.35, 0.45);
  const roughnessOffset = clamp(rng.range(-0.2, 0.2) * s, -0.22, 0.22);
  const tileScaleMul = clamp(1 + rng.range(-0.32, 0.4) * s, 0.65, 1.45);

  const atmoTint: Rgb = [
    clamp(finiteOr(spec.atmosphere?.tintRGB?.[0] ?? 0.45, 0.45), 0.05, 0.92),
    clamp(finiteOr(spec.atmosphere?.tintRGB?.[1] ?? 0.55, 0.55), 0.05, 0.92),
    clamp(finiteOr(spec.atmosphere?.tintRGB?.[2] ?? 0.68, 0.68), 0.05, 0.92),
  ];
  const fogTarget = rotateLinearHue(mixRgb(atmoTint, starLeafA, 0.35), hueShift * 0.6);
  const fogHueShiftRgb = jitterRgb(
    mixRgb([0.5, 0.5, 0.5], fogTarget, clamp(0.15 + s * 0.78, 0.1, 0.95)),
    rng,
    lerp(0.01, 0.05, s),
  );

  const offsetCap = lerp(0.012, 0.16, s);
  const paletteOffsetDelta: readonly [number, number, number] = [
    clamp(rng.range(-offsetCap, offsetCap), -0.18, 0.18),
    clamp(rng.range(-offsetCap, offsetCap), -0.18, 0.18),
    clamp(rng.range(-offsetCap, offsetCap), -0.18, 0.18),
  ];

  // Sync far-forest canopy macro hues to the ring's star-spectrum FloraGrammar palette + biosphere.
  const canopyBaseA = mixRgb(starLeafA, biosphere.primaryLeafRgb, 0.35);
  const canopyBaseB = mixRgb(starLeafB, biosphere.secondaryLeafRgb, 0.35);
  const styleGrassOff = style.paletteOffsets.grass ?? [0, 0, 0];
  const shiftTone = (rgb: Rgb, w: number): Rgb => [
    clamp(rgb[0] + finiteOr(styleGrassOff[0], 0) * w, 0.02, 0.96),
    clamp(rgb[1] + finiteOr(styleGrassOff[1], 0) * w, 0.02, 0.96),
    clamp(rgb[2] + finiteOr(styleGrassOff[2], 0) * w, 0.02, 0.96),
  ];
  const canopyColorA = jitterRgb(shiftTone(canopyBaseA, 0.35), rng, lerp(0.01, 0.045, s));
  const canopyColorB = jitterRgb(shiftTone(canopyBaseB, 0.35), rng, lerp(0.01, 0.045, s));

  return {
    styleId: style.id,
    layerIndices: [flatLayer, slopeLayer, cliffLayer, wetLayer],
    snowLayerIndex,
    strataStepMul,
    strataStrengthDelta,
    strataColorA,
    strataColorB,
    wetnessBias,
    roughnessOffset,
    tileScaleMul,
    fogHueShiftRgb,
    paletteOffsetDelta,
    canopyColorA,
    canopyColorB,
  };
}

/**
 * Derives a deterministic continuous `RingProvinceMutation` table keyed by `ProvinceStyleData.id`,
 * remixing all 19 Wave 39 PBR terrain surfaces (`0..18`), strata, wetness, roughness, fog hue, and
 * star-synced far-forest canopies without perturbing `ring-v1` heightfields.
 */
export function deriveRingProvinceMutations(
  spec: RingSpec,
  biosphere: Biosphere,
  styles: readonly ProvinceStyleData[] = defaultProvinceStyles,
): Readonly<Record<string, RingProvinceMutation>> {
  if (!spec || typeof spec !== 'object' || typeof spec.seed !== 'bigint') {
    throw new RangeError('deriveRingProvinceMutations: spec must be a RingSpec with a bigint seed');
  }
  if (!biosphere || typeof biosphere !== 'object' || typeof biosphere.seed !== 'bigint') {
    throw new RangeError('deriveRingProvinceMutations: biosphere must be a valid Biosphere object');
  }

  const s = clamp(finiteOr(biosphere.strangeness, 0.25), 0, 1);
  const starRng = new Pcg32(deriveSeed(spec.seed, 'province-mutation:star-canopy'));
  const starPalette = deriveStarPigmentPalette(spec.star, s, starRng);
  const sortedStyles = [...styles].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const out: Record<string, RingProvinceMutation> = {};
  for (let i = 0; i < sortedStyles.length; i++) {
    const style = sortedStyles[i] as ProvinceStyleData;
    out[style.id] = deriveSingleProvinceMutation(
      style,
      spec,
      biosphere,
      starPalette.leafColours[0],
      starPalette.leafColours[1],
    );
  }
  return out;
}
