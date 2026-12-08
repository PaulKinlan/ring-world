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
}

/** Everything in this package, as loaded from one set of folders. */
export interface ContentSet {
  ringClasses: readonly RingClassData[];
  starClasses: readonly StarClassData[];
  materials: readonly MaterialData[];
  provinceStyles: readonly ProvinceStyleData[];
}
