// Seed plus overrides to a RingSpec (task ringspec; design 01, 02, 03, 07).
// Ring and star classes are open sets: nothing here compares a class id with a literal.
// What a class does comes from its data in @arcward/content.

import {
  type LightOption,
  type RingClassData,
  ringClasses,
  type StarClassData,
  starClasses,
} from '@arcward/content';
import {
  CIRC_QUANTUM_M,
  type Condition,
  CYLINDER_CIRC_QUANTUM_M,
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  GEN_VERSION,
  type LightScheme,
  type Rgb,
  type RingEnds,
  type RingOverrides,
  type RingSpec,
  type Seed,
  type WorldGeneratorId,
} from '@arcward/core';
import { dsqrt } from '@arcward/detmath';
import { seedFromName } from '@arcward/rng';
import {
  ARTIFICIAL_CONDITION,
  ATMOSPHERE_DENSITY,
  ATMOSPHERE_HAZE,
  AU_M,
  CONDITION_WEIGHTS,
  CYLINDER_RADIUS_RANGE_M,
  CYLINDER_WIDTH_RANGE_M,
  G0,
  MAX_CYLINDER_BANDS,
  NIGHT_FRACTION,
  OCEAN_FRACTION,
  PLATE_ECLIPSE_MARGIN,
  PLATE_MIN_STAR_RADII,
  PLATE_RADIUS_FRACTION,
  RAYLEIGH_TINT,
  SUN_RADIUS_M,
  TINT_JITTER,
  TWO_PI,
} from './constants.ts';
import { cylinderGeneratorFor, cylinderLightSourcesFor } from './cylinder.ts';
import {
  clampTo,
  inRange,
  lerp,
  logDistance,
  logLerp,
  type Range,
  stream,
  unit,
  usable,
  weighted,
} from './draw.ts';

/** Feature flag enabling data-driven per-class stellar and atmospheric scattering profiles (#287). */
export const CLASS_ATMOSPHERE_FLAG = 'class-atmosphere';

/** Optional generation switches for `ringSpecFromSeed` / `ringSpecFromName`. */
export interface RingSpecOptions {
  /**
   * Apply each ring class's optional `atmosphereProfile` from `@arcward/content` (preferred
   * star class unless overridden or constrained by `starInside` radius, subtle star/luminaire
   * spectral tint, baseline Rayleigh/haze tint, density range, and haze range). Defaults to
   * `false` so M1 link goldens and reference baselines stay bit-for-bit unchanged.
   */
  readonly classAtmosphere?: boolean;
  /**
   * Optional terrain elevation generator version (`#5876`, `#5950`):
   * - `undefined` or `1` (default): omitted on `RingSpec` so legacy golden fixtures and `/w/`
   *   shared worlds stay bit-exact `v1` with identical `ringKey` / `specFingerprint`.
   * - `2`: Wave 45-A organic smooth-terrain generator (`spec.terrainVersion = 2`).
   */
  readonly terrainVersion?: 1 | 2;
}

/** Parses `?terrainVersion=1|2` query/option values cleanly; returns `undefined` otherwise. */
export function parseTerrainVersionParam(value: unknown): 1 | 2 | undefined {
  if (value === 1 || value === 2) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '1') return 1;
    if (trimmed === '2') return 2;
  }
  return undefined;
}

const MAX_GENERATOR_ID_LENGTH = 64;

function ownProp<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Star-spectrum-coupled atmospheric sky scatter bases for v2 procedural rings (#6609). */
const STAR_SKY_TINTS: Readonly<Record<string, Rgb>> = {
  red: [0.54, 0.34, 0.86],
  orange: [0.34, 0.56, 0.96],
  yellow: [0.16, 0.48, 1.0],
  white: [0.11, 0.3, 1.0],
  binary: [0.26, 0.62, 1.0],
};
const TINT_JITTER_V2 = 0.32;

function blendSkyTint(starClassId: string, profileTint: Rgb | undefined): Rgb {
  const starBase = STAR_SKY_TINTS[starClassId] ?? RAYLEIGH_TINT;
  if (!profileTint) return starBase;
  return [
    starBase[0] * 0.72 + profileTint[0] * 0.28,
    starBase[1] * 0.72 + profileTint[1] * 0.28,
    starBase[2] * 0.72 + profileTint[2] * 0.28,
  ];
}

function tintStarColor(base: Rgb, tint: Rgb | undefined): Rgb {
  if (!tint) return [base[0], base[1], base[2]];
  const r = Number.isFinite(tint[0]) ? Math.max(0, base[0] * tint[0]) : base[0];
  const g = Number.isFinite(tint[1]) ? Math.max(0, base[1] * tint[1]) : base[1];
  const b = Number.isFinite(tint[2]) ? Math.max(0, base[2] * tint[2]) : base[2];
  const top = Math.max(r, g, b);
  if (!Number.isFinite(top) || top <= 0) return [base[0], base[1], base[2]];
  return [r / top, g / top, b / top];
}

export interface RingSpecResult {
  spec: RingSpec;
  /**
   * The overrides as built: every key that was passed, with the value actually used.
   * Equal to the input where nothing needed correcting. Feeding it back in builds the
   * same ring and returns itself, so the address bar can show it (07).
   */
  corrected: RingOverrides;
}

/**
 * The circumference for a radius, a whole number of `quantumM` (default `CIRC_QUANTUM_M`,
 * or `CYLINDER_CIRC_QUANTUM_M` for closed cylinders), kept inside `range` where it can be.
 */
export function quantiseCircumference(
  radiusM: number,
  range: Range,
  quantumM: number = CIRC_QUANTUM_M,
): number {
  const q = Number.isFinite(quantumM) && quantumM > 0 ? quantumM : CIRC_QUANTUM_M;
  const circPerRadN = TWO_PI / q;
  const rawMaxQuantumN = Math.floor(Number.MAX_VALUE / q);
  const maxQuantumN = Number.isFinite(rawMaxQuantumN) ? rawMaxQuantumN : Number.MAX_SAFE_INTEGER;
  const loR = Array.isArray(range) ? range[0] : Number.NaN;
  const hiR = Array.isArray(range) ? range[1] : Number.NaN;
  const lo = Number.isFinite(loR)
    ? Math.max(1, Math.min(maxQuantumN, Math.ceil(circPerRadN * Math.max(0, loR))))
    : 1;
  const hi = Number.isFinite(hiR)
    ? Math.min(maxQuantumN, Math.floor(circPerRadN * Math.max(0, hiR)))
    : maxQuantumN;
  let n = Number.isFinite(radiusM) ? Math.round(circPerRadN * Math.max(0, radiusM)) : lo;
  if (lo <= hi) n = Math.min(Math.max(n, lo), hi);
  else n = Math.min(Math.max(1, n), maxQuantumN);
  const circ = Math.max(1, n) * q;
  return Number.isFinite(circ) && circ > 0 ? circ : q;
}

function normaliseBands(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 1) return DEFAULT_RING_BANDS;
  const clamped = Math.min(MAX_CYLINDER_BANDS, Math.max(2, Math.round(raw)));
  return clamped % 2 === 0 ? clamped : Math.min(MAX_CYLINDER_BANDS, clamped + 1);
}

/** v = sqrt(g r), m/s (01). */
export function spinFor(radiusM: number, gravityG: number): number {
  if (!Number.isFinite(radiusM) || !Number.isFinite(gravityG) || radiusM <= 0 || gravityG <= 0) {
    return 0;
  }
  const prod = gravityG * G0 * radiusM;
  if (Number.isFinite(prod)) return dsqrt(prod);
  const factored = dsqrt(gravityG) * dsqrt(G0) * dsqrt(radiusM);
  return Number.isFinite(factored) ? factored : Number.MAX_VALUE;
}

function nearestByLog<T>(items: readonly T[], v: number, range: (t: T) => Range): T {
  let best = items[0] as T;
  let bestD = Number.POSITIVE_INFINITY;
  for (const it of items) {
    const d = logDistance(v, range(it));
    if (d < bestD) {
      best = it;
      bestD = d;
    }
  }
  return best;
}

/**
 * Pick among items whose range holds `v`: the drawn one if it does, else a weighted draw
 * among those that do, else the one whose range is nearest.
 */
function fitting<T>(
  items: readonly T[],
  drawn: T,
  v: number,
  range: (t: T) => Range,
  weight: (t: T) => number,
  u: number,
): T {
  if (inRange(v, range(drawn))) return drawn;
  const fit = items.filter((t) => inRange(v, range(t)));
  if (fit.length > 0) return weighted(fit, weight, u);
  return nearestByLog(items, v, range);
}

/** The light options a class may use. `squares` needs the star inside the ring (02). */
function lightOptions(rc: RingClassData): readonly LightOption[] {
  const opts = rc.light.filter((o) => o.kind !== 'squares' || rc.starInside);
  if (opts.length === 0) throw new Error(`ring class "${rc.id}" has no usable light option`);
  return opts;
}

/** The nearest valid option to an impossible one: the class's most likely scheme. */
function likeliestOption(opts: readonly LightOption[]): LightOption {
  let best = opts[0] as LightOption;
  for (const o of opts) if (o.weight > best.weight) best = o;
  return best;
}

function rangeOf(r: Range | undefined, what: string, rc: RingClassData): Range {
  if (!r) throw new Error(`ring class "${rc.id}": light option needs ${what}`);
  return r;
}

/**
 * Build a ring from a seed. `name` is carried into the spec for display only; it does not
 * change what is generated.
 */
export function ringSpecFromSeed(
  seed: Seed,
  name: string,
  overrides: RingOverrides = {},
  options?: RingSpecOptions,
): RingSpecResult {
  if (typeof seed !== 'bigint') {
    throw new RangeError(`ringSpecFromSeed: seed must be a bigint, got ${typeof seed}`);
  }
  if (typeof name !== 'string') {
    throw new RangeError(`ringSpecFromSeed: name must be a string, got ${typeof name}`);
  }
  const o =
    overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};
  const corrected: RingOverrides = {};
  if (ringClasses.length === 0) throw new Error('no ring classes in content');
  if (starClasses.length === 0) throw new Error('no star classes in content');

  // Parametric ends, bands, and world generator (#2219). Omitted on open rings for bit-exact goldens.
  const ownEnds = ownProp(o, 'ends');
  const ownBands = ownProp(o, 'bands');
  const ownGenerator = ownProp(o, 'generator');
  const ownRingClass = ownProp(o, 'ringClass');
  const ownRadiusM = ownProp(o, 'radiusM');
  const ownStarClass = ownProp(o, 'starClass');
  const ownWidthM = ownProp(o, 'widthM');
  const ownGravityG = ownProp(o, 'gravityG');
  const ownLight = ownProp(o, 'light');
  const ownDayLengthS = ownProp(o, 'dayLengthS');
  const ownOceanFraction = ownProp(o, 'oceanFraction');

  const ends: RingEnds = ownEnds === 'caps' ? 'caps' : DEFAULT_RING_ENDS;
  const isCylinder = ends === 'caps';
  if (ownEnds !== undefined) corrected.ends = ends;
  const bands = ownBands !== undefined ? normaliseBands(ownBands) : DEFAULT_RING_BANDS;
  if (ownBands !== undefined) corrected.bands = bands;
  const defaultGenerator: WorldGeneratorId = isCylinder
    ? cylinderGeneratorFor(bands)
    : DEFAULT_WORLD_GENERATOR;
  let generator: WorldGeneratorId = defaultGenerator;
  if (ownGenerator !== undefined) {
    const trimmed = typeof ownGenerator === 'string' ? ownGenerator.trim().toLowerCase() : '';
    generator =
      trimmed.length > 0 && trimmed.length <= MAX_GENERATOR_ID_LENGTH && !hasControlChars(trimmed)
        ? trimmed
        : defaultGenerator;
    corrected.generator = generator;
  }

  // Ring class: weighted draw; an override naming a class that exists wins.
  const uClass = unit(seed, 'class');
  const drawnClass = weighted(ringClasses, (c) => c.drawWeight, uClass);
  let rc: RingClassData = drawnClass;
  const radiusGiven = usable(ownRadiusM, true);
  if (ownRingClass !== undefined) {
    rc = ringClasses.find((c) => c.id === ownRingClass) ?? drawnClass;
    corrected.ringClass = rc.id;
  } else if (radiusGiven) {
    // A radius without a class picks the class that fits it (07: radius "instead of" class).
    rc = fitting(
      ringClasses,
      drawnClass,
      ownRadiusM as number,
      (c) => c.radiusM,
      (c) => c.drawWeight,
      uClass,
    );
  }
  if (isCylinder && rc.starInside) {
    // Closed O'Neill cylinders orbit outside their star; swap off any starInside class cleanly.
    const orbitClass = ringClasses.find((c) => !c.starInside);
    if (orbitClass) {
      rc = orbitClass;
      if (ownRingClass !== undefined) corrected.ringClass = rc.id;
    }
  }

  const validOptions =
    options && typeof options === 'object' && !Array.isArray(options) ? options : undefined;
  const useClassAtmosphere = Boolean(
    validOptions && ownProp(validOptions, 'classAtmosphere') === true,
  );
  const terrainVersion = validOptions
    ? ownProp(validOptions, 'terrainVersion') === 2
      ? 2
      : undefined
    : undefined;
  const profile = useClassAtmosphere ? rc.atmosphereProfile : undefined;
  const profileStar =
    profile?.starClass !== undefined
      ? starClasses.find((s) => s.id === profile.starClass)
      : undefined;

  // Star class: v2 procedural rings keep the seed-drawn star spectrum (all 5 star classes)
  // while v1 retains profile.starClass for bit-exact legacy /w/ shared keys & ref-* baselines (#6609).
  const uStar = unit(seed, 'star');
  const drawnStar = weighted(starClasses, (s) => s.drawWeight, uStar);
  const baseStar = terrainVersion === 2 ? drawnStar : (profileStar ?? drawnStar);
  let sc: StarClassData = baseStar;
  const starGiven = ownStarClass !== undefined;
  if (starGiven) {
    sc = starClasses.find((s) => s.id === ownStarClass) ?? baseStar;
    corrected.starClass = sc.id;
  }

  // Radius, and where the star is inside the ring, the star's luminosity (03: for a ring
  // round its own star, the radius follows the star, at Earth's sunlight, r = sqrt(L) AU).
  const uLum = unit(seed, 'luminosity');
  let circumferenceM: number;
  let luminositySun: number;
  let starDistanceM: number;
  if (rc.starInside) {
    let r0: number;
    if (radiusGiven) {
      r0 = clampTo(ownRadiusM as number, rc.radiusM);
      if (!starGiven) {
        // From the built (quantised) radius, so feeding `corrected` back picks the same star.
        const au = quantiseCircumference(r0, rc.radiusM) / TWO_PI / AU_M;
        const need = au * au;
        sc = fitting(
          starClasses,
          baseStar,
          need,
          (s) => s.luminositySun,
          (s) => s.drawWeight,
          uStar,
        );
      }
    } else {
      r0 = clampTo(dsqrt(logLerp(sc.luminositySun, uLum)) * AU_M, rc.radiusM);
    }
    circumferenceM = quantiseCircumference(r0, rc.radiusM);
    const r = circumferenceM / TWO_PI;
    // Earth's sunlight at this radius, unless the star cannot shine that brightly.
    const au = r / AU_M;
    luminositySun = clampTo(au * au, sc.luminositySun);
    starDistanceM = r;
  } else {
    const activeRadiusRange: Range = isCylinder ? CYLINDER_RADIUS_RANGE_M : rc.radiusM;
    const activeQuantumM = isCylinder ? CYLINDER_CIRC_QUANTUM_M : CIRC_QUANTUM_M;
    const r0 = radiusGiven
      ? clampTo(ownRadiusM as number, activeRadiusRange)
      : logLerp(activeRadiusRange, unit(seed, 'radius'));
    circumferenceM = quantiseCircumference(r0, activeRadiusRange, activeQuantumM);
    luminositySun = logLerp(sc.luminositySun, uLum);
    // The ring orbits where the star gives Earth's sunlight.
    starDistanceM = dsqrt(luminositySun) * AU_M;
  }
  const radiusM = circumferenceM / TWO_PI;
  if (ownRadiusM !== undefined) corrected.radiusM = radiusM;

  // Width and gravity.
  const activeWidthRange: Range = isCylinder ? CYLINDER_WIDTH_RANGE_M : rc.widthM;
  const widthM = usable(ownWidthM, true)
    ? clampTo(ownWidthM, activeWidthRange)
    : logLerp(activeWidthRange, unit(seed, 'width'));
  if (ownWidthM !== undefined) corrected.widthM = widthM;
  const gravityG = usable(ownGravityG, true)
    ? clampTo(ownGravityG, rc.gravityG)
    : lerp(rc.gravityG, unit(seed, 'gravity'));
  if (ownGravityG !== undefined) corrected.gravityG = gravityG;

  // Spin (01).
  const spinMps = spinFor(radiusM, gravityG);
  const rotationS = circumferenceM / spinMps;

  // Condition, used by artificial light.
  const condition = weighted(CONDITION_WEIGHTS, (c) => c[1], unit(seed, 'condition'))[0];

  // Light scheme (02).
  const opts = lightOptions(rc);
  const drawnOpt = weighted(opts, (l) => l.weight, unit(seed, 'light'));
  let opt = drawnOpt;
  if (ownLight !== undefined) {
    opt = opts.find((l) => l.kind === ownLight) ?? likeliestOption(opts);
    corrected.light = opt.kind;
  } else if (isCylinder) {
    opt = opts.find((l) => l.kind === 'artificial') ?? drawnOpt;
  }
  const dayGiven = usable(ownDayLengthS, true);
  const uDay = unit(seed, 'day');
  const phase = TWO_PI * unit(seed, 'phase');
  let light: LightScheme;
  let dayLengthS: number;
  if (opt.kind === 'squares') {
    const pc = rangeOf(opt.plateCount, 'plateCount', rc);
    const count = Math.min(Math.floor(lerp([pc[0], pc[1] + 1], unit(seed, 'plates'))), pc[1]);
    const dr = rangeOf(opt.dayLengthS, 'dayLengthS', rc);
    dayLengthS = dayGiven ? clampTo(ownDayLengthS as number, dr) : logLerp(dr, uDay);
    const night = lerp(NIGHT_FRACTION, unit(seed, 'night'));
    const starRadiusM = sc.radiusSun * SUN_RADIUS_M;
    const angularLength = (TWO_PI * night) / count;
    // A plate of arc θ at radius p hides a star of radius R from the ring (radius r) when
    // p θ / (r - p) ≥ 2 R / r, that is p ≥ 1 / (θ / 2R + 1 / r). Asking for twice the
    // star's width keeps a full night through most of each plate's passage.
    const eclipseRadiusM =
      1 / (angularLength / (2 * PLATE_ECLIPSE_MARGIN * starRadiusM) + 1 / radiusM);
    const plateRadiusM = Math.max(
      radiusM * lerp(PLATE_RADIUS_FRACTION, unit(seed, 'plateRadius')),
      PLATE_MIN_STAR_RADII * starRadiusM,
      eclipseRadiusM,
    );
    light = {
      kind: 'squares',
      plates: {
        count,
        plateRadiusM,
        angularLength,
        // One plate passes overhead per day, so the plate ring turns once in count days.
        periodS: dayLengthS * count,
        phase,
      },
    };
  } else if (opt.kind === 'orbital') {
    // One rotation is one day (02 option B), so a day override cannot hold.
    dayLengthS = rotationS;
    light = {
      kind: 'orbital',
      orbit: {
        tiltRad: lerp(rangeOf(opt.tiltRad, 'tiltRad', rc), unit(seed, 'tilt')),
        dayLengthS,
        phase,
      },
    };
  } else {
    const kinds = opt.artificialKinds;
    if (!kinds || kinds.length === 0) {
      throw new Error(`ring class "${rc.id}": artificial light needs artificialKinds`);
    }
    const dr = rangeOf(opt.dayLengthS, 'dayLengthS', rc);
    dayLengthS = dayGiven ? clampTo(ownDayLengthS as number, dr) : logLerp(dr, uDay);
    light = {
      kind: 'artificial',
      artificial: {
        kind: stream(seed, 'artificialKind').pick(kinds),
        dayLengthS,
        phase,
        condition: ARTIFICIAL_CONDITION[condition],
      },
    };
  }
  if (ownDayLengthS !== undefined) corrected.dayLengthS = dayLengthS;

  // Seas and air.
  const oceanStream = stream(seed, 'ocean');
  const rawOcean = usable(ownOceanFraction, false)
    ? clampTo(ownOceanFraction, [0, 1])
    : lerp(OCEAN_FRACTION, (oceanStream.nextFloat() + oceanStream.nextFloat()) / 2);
  const oceanFraction = rawOcean === 0 ? 0 : rawOcean;
  if (ownOceanFraction !== undefined) corrected.oceanFraction = oceanFraction;

  const tintStream = stream(seed, 'tint');
  const v2ProceduralSky = useClassAtmosphere && terrainVersion === 2;
  const baseTint = v2ProceduralSky
    ? blendSkyTint(sc.id, profile?.tintRGB)
    : (profile?.tintRGB ?? RAYLEIGH_TINT);
  const tintJitter = v2ProceduralSky ? TINT_JITTER_V2 : TINT_JITTER;
  const raw = baseTint.map((c) => {
    const jitter = 1 + tintJitter * (2 * tintStream.nextFloat() - 1);
    return Number.isFinite(c) ? Math.max(0, c * jitter) : 0;
  });
  const top = Math.max(...raw);
  const tintRGB = (Number.isFinite(top) && top > 0
    ? raw.map((c) => c / top)
    : [...RAYLEIGH_TINT]) as unknown as Rgb;

  const naturalStarTint =
    starGiven || (v2ProceduralSky && profile?.starClass !== sc.id) ? undefined : profile?.starTint;
  const activeStarTint =
    profile === undefined
      ? undefined
      : light.kind === 'artificial'
        ? (profile.artificialStarTint ?? naturalStarTint)
        : naturalStarTint;

  const spec: RingSpec = {
    gen: GEN_VERSION,
    name,
    seed,
    ringClass: rc.id,
    radiusM,
    widthM,
    circumferenceM,
    gravityG,
    spinMps,
    rotationS,
    star: {
      starClass: sc.id,
      luminositySun,
      colorRGB: tintStarColor(sc.colorRGB, activeStarTint),
      angularRadiusRad: (sc.radiusSun * SUN_RADIUS_M) / starDistanceM,
    },
    light,
    oceanFraction,
    atmosphere: {
      density: lerp(profile?.density ?? ATMOSPHERE_DENSITY, unit(seed, 'density')),
      tintRGB,
      haze: lerp(profile?.haze ?? ATMOSPHERE_HAZE, unit(seed, 'haze')),
    },
    condition: condition as Condition,
    rimWallHeightM: isCylinder ? radiusM : lerp(rc.rimWallHeightM, unit(seed, 'rimWall')),
    ...(terrainVersion === 2 ? { terrainVersion: 2 as const } : {}),
  };
  if (ends !== DEFAULT_RING_ENDS) spec.ends = ends;
  if (bands !== DEFAULT_RING_BANDS) spec.bands = bands;
  if (generator !== DEFAULT_WORLD_GENERATOR) spec.generator = generator;
  if (isCylinder) {
    const lightSources = cylinderLightSourcesFor(spec);
    if (lightSources) spec.lightSources = lightSources;
  }
  return { spec, corrected: canonicalOverrides(corrected) };
}

/** Same keys, fixed order, so equal overrides compare and serialise equal. */
function canonicalOverrides(c: RingOverrides): RingOverrides {
  const out: RingOverrides = {};
  if (c.ringClass !== undefined) out.ringClass = c.ringClass;
  if (c.radiusM !== undefined) out.radiusM = c.radiusM;
  if (c.widthM !== undefined) out.widthM = c.widthM;
  if (c.light !== undefined) out.light = c.light;
  if (c.dayLengthS !== undefined) out.dayLengthS = c.dayLengthS;
  if (c.gravityG !== undefined) out.gravityG = c.gravityG;
  if (c.oceanFraction !== undefined) out.oceanFraction = c.oceanFraction;
  if (c.starClass !== undefined) out.starClass = c.starClass;
  if (c.ends !== undefined) out.ends = c.ends;
  if (c.bands !== undefined) out.bands = c.bands;
  if (c.generator !== undefined) out.generator = c.generator;
  return out;
}

/**
 * Build a ring from its name. The name must already be normalised
 * (`normaliseRingName` in @arcward/address): this hashes exactly the string given.
 */
export function ringSpecFromName(
  name: string,
  overrides: RingOverrides = {},
  options?: RingSpecOptions,
): RingSpecResult {
  if (typeof name !== 'string') {
    throw new RangeError(`ringSpecFromName: name must be a string, got ${typeof name}`);
  }
  return ringSpecFromSeed(seedFromName(name), name, overrides, options);
}
