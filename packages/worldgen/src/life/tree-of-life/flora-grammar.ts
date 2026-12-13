// Per-ring procedural alien flora grammars and star-spectrum pigment palettes (Design 72 §4.1, #5673).
import type { Rgb, RingSpec, StarSpec } from '@arcward/core';
import { clamp, lerp, smoothstep } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import {
  type Biosphere,
  gravityHeightScale,
  jitterRgb,
  mixRgb,
  rotateLinearHue,
} from './biosphere.ts';
import type { Lineage, Symmetry } from './lineages.ts';

/** Five ring-native procedural alien canopy architectures (Design 72 §4.1). */
export const ALIEN_CANOPY_ARCHETYPES = [
  'ribbed-dome',
  'spiral-spire',
  'lantern-bough',
  'terraced-fungal-shelf',
  'crystal-reed-cluster',
] as const;

export type AlienCanopyArchetype = (typeof ALIEN_CANOPY_ARCHETYPES)[number];

/** Colour-free alpha-relief frond card identifiers (Design 71 §3.3, #5677). */
export const FROND_CARD_IDS = [
  'crimson-dome-frond',
  'orchid-spire-petal',
  'turquoise-frond-fan',
  'mirror-willow-ribbon',
] as const;

export type FrondCardId = (typeof FROND_CARD_IDS)[number];

/** Physically grounded photosynthetic pigment palette derived from a ring's star class and strangeness. */
export interface StarPigmentPalette {
  readonly leafColours: readonly [Rgb, Rgb];
  readonly barkColour: Rgb;
  readonly autumnColour: Rgb;
  readonly duskGlowRgb?: Rgb;
  readonly duskGlowStrength?: number;
}

/** Deterministic per-lineage / per-species alien botanical architecture grammar. */
export interface FloraGrammar {
  readonly archetype: AlienCanopyArchetype;
  readonly frondCardId: FrondCardId;
  /** Helical trunk twist rate along vertical axis, radians per metre. */
  readonly trunkTwistRadPerM: number;
  /** Golden-angle or whorl divergence angle between successive branches, degrees. */
  readonly phyllotaxisDeg: number;
  readonly branchSymmetry: Symmetry;
  /** Number of vertical canopy/shelf/whorl tiers (2..6). */
  readonly tierCount: number;
  /** Nominal canopy horizontal-span to height ratio. */
  readonly canopyAspectRatio: number;
  /** Euler-buckling gravity height multiplier `gravityHeightScale(ring.gravityG)`. */
  readonly gravityScale: number;
  readonly leafColours: readonly [Rgb, Rgb];
  readonly barkColour: Rgb;
  readonly autumnColour: Rgb;
  readonly duskGlowRgb?: Rgb;
  readonly duskGlowStrength?: number;
}

const DEFAULT_FROND_BY_ARCHETYPE: Readonly<Record<AlienCanopyArchetype, FrondCardId>> = {
  'ribbed-dome': 'crimson-dome-frond',
  'spiral-spire': 'orchid-spire-petal',
  'lantern-bough': 'mirror-willow-ribbon',
  'terraced-fungal-shelf': 'crimson-dome-frond',
  'crystal-reed-cluster': 'turquoise-frond-fan',
};

const GOLDEN_ANGLE_DEG = 137.507764;

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function clampRgb(rgb: Rgb, minV = 0.02, maxV = 0.96): Rgb {
  return [
    clamp(finiteOr(rgb[0], 0.2), minV, maxV),
    clamp(finiteOr(rgb[1], 0.2), minV, maxV),
    clamp(finiteOr(rgb[2], 0.2), minV, maxV),
  ];
}

function classifyStarSpectralFamily(
  star: StarSpec,
): 'yellow' | 'orange' | 'red' | 'white' | 'binary' {
  const cls = typeof star?.starClass === 'string' ? star.starClass.toLowerCase() : '';
  if (cls === 'binary' || cls.includes('dual')) return 'binary';
  if (cls === 'yellow' || cls.startsWith('g')) return 'yellow';
  if (cls === 'orange' || cls.startsWith('k')) return 'orange';
  if (cls === 'red' || cls.startsWith('m')) return 'red';
  if (cls === 'white' || cls.startsWith('a') || cls.startsWith('f') || cls.startsWith('b')) {
    return 'white';
  }

  // Open StarClass fallback derived smoothly from linear star colorRGB.
  const sr = finiteOr(star?.colorRGB?.[0] ?? 1.0, 1.0);
  const sg = finiteOr(star?.colorRGB?.[1] ?? 0.9, 0.9);
  const sb = finiteOr(star?.colorRGB?.[2] ?? 0.82, 0.82);
  const peak = Math.max(sr, sg, sb, 1e-4);
  const redness = (sr - sb) / peak;
  if (redness >= 0.62) return 'red';
  if (redness >= 0.34) return 'orange';
  if (redness <= -0.02) return 'white';
  return 'yellow';
}

function baseStarPigments(family: 'yellow' | 'orange' | 'red' | 'white' | 'binary'): {
  leafA: Rgb;
  leafB: Rgb;
  bark: Rgb;
  autumn: Rgb;
  glow: Rgb;
} {
  switch (family) {
    case 'yellow':
      return {
        leafA: [0.16, 0.56, 0.13],
        leafB: [0.42, 0.66, 0.15],
        bark: [0.27, 0.19, 0.12],
        autumn: [0.74, 0.44, 0.09],
        glow: [0.56, 0.88, 0.32],
      };
    case 'orange':
      return {
        leafA: [0.62, 0.18, 0.1],
        leafB: [0.8, 0.36, 0.12],
        bark: [0.26, 0.15, 0.12],
        autumn: [0.72, 0.16, 0.08],
        glow: [0.92, 0.56, 0.22],
      };
    case 'red':
      return {
        leafA: [0.24, 0.07, 0.26],
        leafB: [0.38, 0.12, 0.24],
        bark: [0.16, 0.1, 0.12],
        autumn: [0.44, 0.18, 0.11],
        glow: [0.78, 0.36, 0.86],
      };
    case 'white':
      return {
        leafA: [0.18, 0.58, 0.54],
        leafB: [0.44, 0.74, 0.72],
        bark: [0.28, 0.3, 0.32],
        autumn: [0.64, 0.76, 0.82],
        glow: [0.34, 0.88, 0.92],
      };
    case 'binary':
      return {
        leafA: [0.14, 0.58, 0.62],
        leafB: [0.78, 0.28, 0.18],
        bark: [0.24, 0.18, 0.22],
        autumn: [0.74, 0.48, 0.24],
        glow: [0.42, 0.84, 0.9],
      };
  }
}

/**
 * Maps a ring's stellar spectral class (`yellow`, `orange`, `red`, `white`, `binary`, or open custom
 * star classes via `colorRGB`) and `[0, 1]` strangeness to a physically grounded photosynthetic
 * pigment palette.
 */
export function deriveStarPigmentPalette(
  star: StarSpec,
  strangeness: number,
  rng: Pcg32,
): StarPigmentPalette {
  if (!star || typeof star !== 'object') {
    throw new RangeError('deriveStarPigmentPalette: star must be an object');
  }
  if (!(rng instanceof Pcg32)) {
    throw new RangeError('deriveStarPigmentPalette: rng must be a Pcg32 instance');
  }
  const s = clamp(finiteOr(strangeness, 0.25), 0, 1);
  const family = classifyStarSpectralFamily(star);
  const base = baseStarPigments(family);
  const lum = Math.max(0.01, finiteOr(star.luminositySun, 1.0));
  const lumScale = lerp(0.78, 1.04, smoothstep(0.04, 1.5, lum));

  // Preserve clear spectral-class separation at low/moderate strangeness while allowing wider
  // exploration on high-strangeness rings.
  const hueBudget = family === 'red' ? s * 0.45 : s * 0.95;
  const hueShiftA = rng.range(-hueBudget, hueBudget);
  const hueShiftB =
    family === 'binary'
      ? hueShiftA + rng.range(-0.32, 0.32)
      : hueShiftA * 0.85 + rng.range(-0.2, 0.2) * (0.4 + s);
  const spread = lerp(0.025, 0.08, s);

  const scaleLum = (rgb: Rgb): Rgb =>
    clampRgb([rgb[0] * lumScale, rgb[1] * lumScale, rgb[2] * lumScale]);

  const leafA = jitterRgb(rotateLinearHue(scaleLum(base.leafA), hueShiftA), rng, spread);
  const leafB = jitterRgb(rotateLinearHue(scaleLum(base.leafB), hueShiftB), rng, spread);
  const barkColour = jitterRgb(
    rotateLinearHue(base.bark, hueShiftA * 0.35),
    rng,
    spread * 0.55,
    0.03,
    0.76,
  );
  const autumnColour = jitterRgb(rotateLinearHue(base.autumn, hueShiftA * 0.65), rng, spread);

  if (s >= 0.55) {
    const duskGlowRgb = jitterRgb(
      rotateLinearHue(base.glow, hueShiftA * 0.5),
      rng,
      0.06,
      0.06,
      0.95,
    );
    const duskGlowStrength = clamp(
      lerp(0.18, 0.72, (s - 0.55) / 0.45) + rng.range(-0.05, 0.08),
      0.15,
      0.85,
    );
    return {
      leafColours: [leafA, leafB],
      barkColour,
      autumnColour,
      duskGlowRgb,
      duskGlowStrength,
    };
  }

  return {
    leafColours: [leafA, leafB],
    barkColour,
    autumnColour,
  };
}

function selectArchetype(
  biosphere: Biosphere,
  lineage: Lineage,
  ring: RingSpec,
  rng: Pcg32,
): AlienCanopyArchetype {
  const s = clamp(finiteOr(biosphere.strangeness, 0.25), 0, 1);
  const gravityG = finiteOr(ring.gravityG, 1.0);
  const crown = lineage.floraPlan?.crown;
  const leaf = lineage.floraPlan?.leaf;

  // Ecological niche weights per Design 72 §4.1.
  let wDome = 1.0;
  let wSpire = 1.0;
  let wLantern = 0.8 + s * 0.9;
  let wShelf = 0.85;
  let wReed = 0.85;

  if (crown === 'round' || crown === 'umbrella') wDome += 1.25;
  if (crown === 'cone' || leaf === 'needle' || lineage.symmetry === 'spiral') wSpire += 1.35;
  if (crown === 'weeping' || biosphere.duskResponse === 'sharp') wLantern += 1.35;
  if (gravityG > 1.2 || lineage.habitat === 'wall' || lineage.surface === 'chitin') {
    wShelf += 1.5;
  }
  if (
    gravityG < 0.75 ||
    biosphere.aquaticFraction >= 0.48 ||
    crown === 'column' ||
    lineage.surface === 'glassy'
  ) {
    wReed += 1.5;
  }

  // Spread clades on the same ring so multi-lineage rings express distinct archetypes.
  const slotBoost = 0.75;
  const slot = lineage.index % ALIEN_CANOPY_ARCHETYPES.length;
  if (slot === 0) wDome += slotBoost;
  else if (slot === 1) wSpire += slotBoost;
  else if (slot === 2) wLantern += slotBoost;
  else if (slot === 3) wShelf += slotBoost;
  else wReed += slotBoost;

  const total = wDome + wSpire + wLantern + wShelf + wReed;
  let pick = rng.nextFloat() * total;
  if (pick < wDome) return 'ribbed-dome';
  pick -= wDome;
  if (pick < wSpire) return 'spiral-spire';
  pick -= wSpire;
  if (pick < wLantern) return 'lantern-bough';
  pick -= wLantern;
  if (pick < wShelf) return 'terraced-fungal-shelf';
  return 'crystal-reed-cluster';
}

function archetypeMetrics(
  archetype: AlienCanopyArchetype,
  gravityScale: number,
  strangeness: number,
  symmetry: Symmetry,
  rng: Pcg32,
): {
  trunkTwistRadPerM: number;
  phyllotaxisDeg: number;
  branchSymmetry: Symmetry;
  tierCount: number;
  canopyAspectRatio: number;
} {
  const gAspect = clamp(1 / gravityScale, 0.72, 1.38);
  switch (archetype) {
    case 'ribbed-dome':
      return {
        trunkTwistRadPerM: rng.range(0.02, 0.14) * (0.5 + strangeness),
        phyllotaxisDeg: rng.range(60, 78),
        branchSymmetry: 'radial',
        tierCount: rng.nextFloat() < 0.5 ? 2 : 3,
        canopyAspectRatio: clamp(rng.range(1.12, 1.55) * gAspect, 0.85, 1.9),
      };
    case 'spiral-spire':
      return {
        trunkTwistRadPerM: rng.range(0.32, 0.85) * (0.7 + 0.6 * strangeness),
        phyllotaxisDeg: GOLDEN_ANGLE_DEG + rng.range(-4.5, 4.5),
        branchSymmetry: 'spiral',
        tierCount: clamp(Math.round(rng.range(4, 6)), 4, 6),
        canopyAspectRatio: clamp(rng.range(0.34, 0.58) * gAspect, 0.28, 0.78),
      };
    case 'lantern-bough':
      return {
        trunkTwistRadPerM: rng.range(0.08, 0.28),
        phyllotaxisDeg: rng.range(88, 128),
        branchSymmetry: symmetry === 'spiral' ? 'spiral' : 'radial',
        tierCount: clamp(Math.round(rng.range(2, 4)), 2, 4),
        canopyAspectRatio: clamp(rng.range(0.98, 1.45) * gAspect, 0.8, 1.75),
      };
    case 'terraced-fungal-shelf':
      return {
        trunkTwistRadPerM: rng.range(0.05, 0.22),
        phyllotaxisDeg: GOLDEN_ANGLE_DEG + rng.range(-12, 12),
        branchSymmetry: 'spiral',
        tierCount: clamp(Math.round(rng.range(4, 6)), 4, 6),
        canopyAspectRatio: clamp(rng.range(0.88, 1.38) * gAspect, 0.72, 1.7),
      };
    case 'crystal-reed-cluster':
      return {
        trunkTwistRadPerM: rng.range(0.0, 0.08),
        phyllotaxisDeg: rng.range(68, 96),
        branchSymmetry: 'radial',
        tierCount: clamp(Math.round(rng.range(2, 4)), 2, 4),
        canopyAspectRatio: clamp(rng.range(0.45, 0.82) * gAspect, 0.35, 1.05),
      };
  }
}

/**
 * Derives a deterministic `FloraGrammar` for one lineage on `ring`, combining star-spectrum
 * photosynthetic pigments, gravity scaling, dusk bioluminescence, and one of the 5 alien canopy
 * archetypes.
 */
export function deriveFloraGrammar(
  biosphere: Biosphere,
  lineage: Lineage,
  ring: RingSpec,
): FloraGrammar {
  if (!biosphere || typeof biosphere !== 'object' || typeof biosphere.seed !== 'bigint') {
    throw new RangeError('deriveFloraGrammar: biosphere must be a valid Biosphere object');
  }
  if (!lineage || typeof lineage !== 'object' || typeof lineage.seed !== 'bigint') {
    throw new RangeError('deriveFloraGrammar: lineage must be a valid Lineage object');
  }
  if (!ring || typeof ring !== 'object' || !ring.star) {
    throw new RangeError('deriveFloraGrammar: ring must be a valid RingSpec object');
  }

  const seed = deriveSeed(lineage.seed, 'flora-grammar', lineage.index, ring.star.starClass);
  const rng = new Pcg32(seed);
  const s = clamp(finiteOr(biosphere.strangeness, 0.25), 0, 1);
  const gravityScale = gravityHeightScale(ring.gravityG);

  const archetype = selectArchetype(biosphere, lineage, ring, rng);
  const defaultFrond = DEFAULT_FROND_BY_ARCHETYPE[archetype];
  const frondCardId: FrondCardId =
    s >= 0.78 && rng.nextFloat() < 0.22 ? rng.pick(FROND_CARD_IDS) : defaultFrond;

  const metrics = archetypeMetrics(archetype, gravityScale, s, lineage.symmetry, rng);
  const starPalette = deriveStarPigmentPalette(ring.star, s, rng);

  // Blend star-spectrum baseline with lineage-inherited clade hues so sibling clades stay cohesive
  // yet still carry the ring's stellar photosynthetic signature.
  const lineageWeight = lerp(0.22, 0.38, s);
  const leafA = mixRgb(starPalette.leafColours[0], lineage.baseColour, lineageWeight);
  const leafB = mixRgb(starPalette.leafColours[1], lineage.accentColour, lineageWeight);
  const barkColour = lineage.floraPlan
    ? mixRgb(starPalette.barkColour, lineage.floraPlan.barkColour, 0.35, 0.03, 0.78)
    : starPalette.barkColour;

  const isLantern = archetype === 'lantern-bough';
  const wantsGlow = isLantern || s >= 0.6 || biosphere.duskResponse === 'sharp';

  if (wantsGlow) {
    const glowBase = starPalette.duskGlowRgb ?? rotateLinearHue(leafB, 0.9, 0.08, 0.95);
    const duskGlowRgb = jitterRgb(glowBase, rng, 0.04, 0.08, 0.95);
    const duskGlowStrength = isLantern
      ? clamp(lerp(0.55, 0.92, s) + rng.range(-0.06, 0.06), 0.45, 0.96)
      : clamp(
          (starPalette.duskGlowStrength ?? lerp(0.22, 0.62, s)) +
            (biosphere.duskResponse === 'sharp' ? 0.12 : 0),
          0.18,
          0.85,
        );
    return {
      archetype,
      frondCardId,
      ...metrics,
      gravityScale,
      leafColours: [leafA, leafB],
      barkColour,
      autumnColour: starPalette.autumnColour,
      duskGlowRgb,
      duskGlowStrength,
    };
  }

  return {
    archetype,
    frondCardId,
    ...metrics,
    gravityScale,
    leafColours: [leafA, leafB],
    barkColour,
    autumnColour: starPalette.autumnColour,
  };
}
