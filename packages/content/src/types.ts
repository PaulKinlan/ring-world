import type { LightKind, MaterialId, Rgb, RingClass, StarClass } from '@arcward/core';

/** [min, max], inclusive. */
export type Range = readonly [number, number];

export interface LightOption {
  kind: LightKind;
  /** Relative weight among this class's options. */
  weight: number;
  /** Day length range, seconds. Absent for `orbital`, where one rotation is one day. */
  dayLengthS?: Range;
  /** `squares` only. */
  plateCount?: Range;
  /** `orbital` only. */
  tiltRad?: Range;
  /** `artificial` only. */
  artificialKinds?: readonly ('axis-line' | 'track-sun')[];
}

/** Optional curated stellar and atmospheric scattering signature for a ring class (#287). */
export interface RingAtmosphereProfile {
  /** Preferred star class id when per-class D1 atmosphere signatures are enabled. */
  starClass?: StarClass;
  /** Linear RGB multiplier tinted onto natural star light (renormalised to peak 1). */
  starTint?: Rgb;
  /** Linear RGB multiplier tinted onto luminaire light when `light.kind === 'artificial'`. */
  artificialStarTint?: Rgb;
  /** Baseline linear RGB Rayleigh/haze scattering tint (before per-seed jitter and normalisation). */
  tintRGB: Rgb;
  /** Air density range relative to Earth sea level (01-physics-and-scale.md). */
  density?: Range;
  /** Art-directed haze strength range in `[0, 1]`. */
  haze?: Range;
}

export interface RingClassData {
  id: RingClass;
  name: string;
  summary: string;
  /** The star sits inside the ring, on its axis: night only by shadow squares (02). */
  starInside: boolean;
  /** Relative chance that a ring generated from a name is this class. */
  drawWeight: number;
  radiusM: Range;
  widthM: Range;
  gravityG: Range;
  rimWallHeightM: Range;
  /** Edge of a named sector (07), a whole multiple of CIRC_QUANTUM_M. */
  sectorSizeM: number;
  /** Resident terrain tile pool hint by quality. */
  tilePool: { low: number; high: number };
  light: readonly LightOption[];
  /** The worked example in design section 01. */
  reference: { radiusM: number; widthM: number; gravityG: number };
  /** Optional curated stellar temperature and atmospheric scattering profile (#287). */
  atmosphereProfile?: RingAtmosphereProfile;
}

export interface StarClassData {
  id: StarClass;
  name: string;
  spectralType: string;
  drawWeight: number;
  temperatureK: number;
  luminositySun: Range;
  typicalLuminositySun: number;
  radiusSun: number;
  /** Linear RGB. */
  colorRGB: Rgb;
  /** sqrt(typicalLuminositySun) AU: Earth's sunlight. */
  typicalDistanceM: number;
  angularRadiusRad: number;
  notes?: string;
}

export interface MaterialData {
  id: MaterialId;
  key: string;
  name: string;
  /** Linear RGB albedo. */
  baseColorRGB: Rgb;
  roughness: number;
}

export interface ProvinceStyleData {
  id: string;
  name: string;
  concept: string;
  drawWeight: number;
  heightAmplitudeM: number;
  ridgeWeight: number;
  terraceStepM: number;
  /** Linear RGB added to a material's base colour, by material key. */
  paletteOffsets: Readonly<Record<string, Rgb>>;
  /** Key of the water look (src/water/) used here; `default` when absent. */
  waterLook?: string;
}

/** Everything in this package, as loaded from one set of folders. */
export interface ContentSet {
  ringClasses: readonly RingClassData[];
  starClasses: readonly StarClassData[];
  materials: readonly MaterialData[];
  provinceStyles: readonly ProvinceStyleData[];
}

export type PlantKind = 'tree' | 'groundcover';

export type PlantCrown = 'round' | 'cone' | 'umbrella' | 'column' | 'weeping';

export type PlantLeaf = 'card' | 'needle' | 'frond';

export interface PlantShape {
  /** Radius ratio from base to tip (0..1; smaller tapers faster). */
  trunkTaper: number;
  /** Child branch angle from parent axis [min, max], degrees. */
  branchAngleDeg: Range;
  /** Child branches spawned at each branching node [min, max], integers. */
  branchesPerNode: Range;
  /** Child branch length relative to parent length (0..1). */
  lengthRatio: number;
  /** Recursive branching depth, integer 2..4. */
  levels: number;
  /** Vertical bend bias: -1 droops downward, +1 bends upward. */
  gravitropism: number;
  /** Crown silhouette envelope. */
  crown: PlantCrown;
  /** Foliage primitive placed on the outer two levels. */
  leaf: PlantLeaf;
  /** Characteristic leaf card, needle cluster or frond size, metres. */
  leafSizeM: number;
  /** Relative foliage density along the outer two levels (0..1]. */
  leafDensity: number;
}

export interface PlantSpeciesBase {
  id: string;
  /** Optional display name for workbenches and editors. */
  name?: string;
  /** Province style ids where this species can grow. */
  provinceStyles: readonly string[];
  /** Material keys (e.g. 'grass', 'sand', 'rock', 'snow') where this species can root. */
  materials: readonly string[];
  /** Maximum terrain slope in degrees (0..90). */
  slopeMaxDeg: number;
  /** Elevation band [min, max] above province datum, metres. */
  altitudeM: Range;
  /** Moisture preference: -1 arid, 0 neutral, +1 shoreline / wet. */
  waterAffinity: number;
  /** Target density in individuals per hectare (10,000 m²) in ideal habitat. */
  densityPerHa: number;
  /** Spatial clustering strength: 0 uniform, 1 tight clumps. */
  clumping: number;
  /** Mature height range [min, max], metres. */
  heightM: Range;
  /** Linear RGB albedo of bark (or lower stem for ground cover). */
  barkColour: Rgb;
  /** Linear RGB [a, b] foliage colours; per-instance tint interpolates between them. */
  leafColours: readonly [Rgb, Rgb];
  /**
   * Whether the plant drops its leaves (trees) or dies back (ground cover) in the cold season
   * (62-the-land-through-the-year). Absent counts as evergreen (choice SL3): read it with
   * `leafHabitOf`.
   */
  leafHabit?: PlantLeafHabit;
  /**
   * Linear RGB the foliage turns to before it falls. Absent means a warm amber (choice SL5):
   * read it with `autumnColourOf`.
   */
  autumnColour?: Rgb;
}

/** Evergreen plants keep their foliage all year; deciduous ones turn and drop it. */
export type PlantLeafHabit = 'evergreen' | 'deciduous';

export interface TreeSpecies extends PlantSpeciesBase {
  kind: 'tree';
  shape: PlantShape;
}

export interface GroundcoverSpecies extends PlantSpeciesBase {
  kind: 'groundcover';
  shape?: undefined;
}

export type PlantSpecies = TreeSpecies | GroundcoverSpecies;
