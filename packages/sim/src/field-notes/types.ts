// The facts a photo's field note is written from (idea W9, design 49, task
// `sim-field-note-facts`, #4915). Every string in the bundle is one of three kinds, and none of
// them can be a player's words:
//   - a word from a closed list in this file or in the packages below (`'ridge'`, `'rain'`);
//   - a `ContentWord`: an id or name from the game's own content tables (a province style);
//   - a `GeneratedName`: a name the generator makes from a seed, kept next to that seed.
// The types say so (a plain `string` does not fit anywhere), and `fieldNoteFactsAreGenerated`
// checks it again at run time for a bundle that has crossed a worker or storage boundary.
import type { FeatureKind, Orientation, RingPos, RingSpec, Water, WaterKind } from '@arcward/core';
import type {
  EcologicalRole,
  FaunaBodyPlan,
  Gait,
  Habitat,
  KingdomId,
  PrecipKind,
  SeasonQuarter,
  SurfaceKind,
} from '@arcward/worldgen';

declare const generatedName: unique symbol;
declare const contentWord: unique symbol;

/** A name made by the generator from a seed. Only this folder can make one. */
export type GeneratedName = string & { readonly [generatedName]: true };
/** An id or name from the game's own content tables. Only this folder can make one. */
export type ContentWord = string & { readonly [contentWord]: true };

/** Where the camera is and where it points: yaw 0 = spinward, +pi/2 = +u; pitch up positive. */
export interface FieldNotePose {
  readonly pos: RingPos;
  readonly look: Orientation;
}

export const FIELD_NOTE_MAX_FEATURES = 3;
export const FIELD_NOTE_MAX_LINEAGES = 4;

export const FIELD_NOTE_TERRAIN_FORMS = [
  'open-water',
  'shore',
  'flat',
  'rolling',
  'steep',
  'cliff',
  'foundation',
] as const;
/** The lie of the land under the camera. */
export type FieldNoteTerrainForm = (typeof FIELD_NOTE_TERRAIN_FORMS)[number];

export type FieldNoteWaterKind = Exclude<WaterKind, 'none' | 'groundwater'>;

export interface FieldNoteProvince {
  readonly styleId: ContentWord;
  readonly name: ContentWord;
}

export interface FieldNoteTerrain {
  readonly form: FieldNoteTerrainForm;
  /** Ground height under the camera, metres. */
  readonly groundM: number;
  /** How far the camera is above that ground, metres (0 when standing in a dug hole or below). */
  readonly aboveGroundM: number;
  readonly slopeDeg: number;
  /** Material key of the ground under the camera. */
  readonly material: ContentWord | null;
  /** Surface water under the camera, when the caller passed a water source. */
  readonly water: FieldNoteWaterKind | null;
}

/** What the middle of the picture lands on. */
export interface FieldNoteSubject {
  readonly kind: 'ground' | 'water' | 'arch' | 'sky';
  readonly distanceM: number | null;
  readonly water: FieldNoteWaterKind | null;
}

export const FIELD_NOTE_HEADINGS = ['spinward', 'antispinward', 'plus-rim', 'minus-rim'] as const;
/** The quarter of the ring a direction points into. */
export type FieldNoteHeading = (typeof FIELD_NOTE_HEADINGS)[number];

export interface FieldNoteFeature {
  readonly kind: FeatureKind;
  readonly name: GeneratedName;
  /** The seed `name` was made from, so anyone can make it again and compare. */
  readonly nameSeed: number;
  /** Direction from the camera on the ground plane, degrees: 0 = spinward, 90 = +u. */
  readonly bearingDeg: number;
  readonly heading: FieldNoteHeading;
  /** Angle from the middle of the picture, degrees; positive is the +yaw side. */
  readonly offsetDeg: number;
  readonly distanceM: number;
}

export const FIELD_NOTE_SHARES = ['dominant', 'common', 'scattered'] as const;
export type FieldNoteShare = (typeof FIELD_NOTE_SHARES)[number];

export interface FieldNoteLineage {
  readonly name: GeneratedName;
  readonly nameSeed: number;
  readonly kingdom: KingdomId;
  readonly habitat: Habitat;
  readonly surface: SurfaceKind;
  readonly gait: Gait;
  /** Its part in the food web, when the ring's ecology knows it. */
  readonly role: EcologicalRole | null;
  /** For an animal, how it is built. `null` for plants and drifters. */
  readonly body: FaunaBodyPlan | null;
  readonly share: FieldNoteShare;
}

export const FIELD_NOTE_SKIES = ['clear', 'broken', 'overcast'] as const;
export const FIELD_NOTE_WINDS = ['calm', 'breeze', 'strong', 'gale'] as const;
export const FIELD_NOTE_AIRS = ['clear', 'hazy', 'thick'] as const;
export const FIELD_NOTE_STORMS = ['none', 'near', 'overhead'] as const;
export const FIELD_NOTE_PRECIP_LEVELS = ['none', 'light', 'heavy'] as const;

export interface FieldNoteWeather {
  readonly sky: (typeof FIELD_NOTE_SKIES)[number];
  readonly precip: PrecipKind;
  readonly precipLevel: (typeof FIELD_NOTE_PRECIP_LEVELS)[number];
  readonly wind: (typeof FIELD_NOTE_WINDS)[number];
  readonly windMps: number;
  /** Where the wind blows toward. */
  readonly windHeading: FieldNoteHeading;
  readonly tempC: number;
  readonly air: (typeof FIELD_NOTE_AIRS)[number];
  readonly storm: (typeof FIELD_NOTE_STORMS)[number];
}

export const FIELD_NOTE_PHASES = ['day', 'dawn', 'dusk', 'night'] as const;
export type FieldNotePhase = (typeof FIELD_NOTE_PHASES)[number];

export interface FieldNoteStar {
  /** How this ring makes day and night. */
  readonly scheme: RingSpec['light']['kind'];
  readonly phase: FieldNotePhase;
  /** How much of the star shows, 0 to 1. */
  readonly visible: number;
  /** Angle above the local horizon, degrees. */
  readonly elevationDeg: number;
  /** Direction on the ground plane, degrees: 0 = spinward, 90 = +u. */
  readonly azimuthDeg: number;
  /** The star's disc is inside the picture and showing. */
  readonly inFrame: boolean;
}

export const FIELD_NOTE_ECLIPSES = ['none', 'partial', 'total'] as const;
/** A shadow square across the star: `partial` while it crosses, `total` when it covers. */
export type FieldNoteEclipse = (typeof FIELD_NOTE_ECLIPSES)[number];

/** True facts about what a photo shows. Plain data: survives `JSON` and `structuredClone`. */
export interface FieldNoteFacts {
  readonly v: 1;
  /** The address sector the camera stands in. `null` only for a pose off the ring. */
  readonly place: { readonly sector: GeneratedName } | null;
  readonly province: FieldNoteProvince | null;
  readonly terrain: FieldNoteTerrain | null;
  readonly subject: FieldNoteSubject | null;
  /** Named features in the frame, most notable first. */
  readonly features: readonly FieldNoteFeature[];
  /** Plant and animal lineages of this province, most abundant first. */
  readonly lineages: readonly FieldNoteLineage[];
  readonly weather: FieldNoteWeather | null;
  readonly season: SeasonQuarter | null;
  readonly star: FieldNoteStar;
  readonly eclipse: FieldNoteEclipse;
}

/** Sources a caller can pass or switch off. A missing source contributes nothing. */
export interface FieldNoteOptions {
  /** Surface water (`createWater(ctx)`), for water under the camera and in the frame. */
  readonly water?: Water | null;
  /** Ground height after digging and building, when the caller has it. */
  readonly heightAt?: ((ts0: number, s: number, u: number) => number) | null;
  /** Width over height of the picture. Default 16:9. `fovDeg` is the vertical field of view. */
  readonly aspect?: number;
  readonly features?: boolean;
  readonly lineages?: boolean;
  readonly weather?: boolean;
}

/** Every string type reachable in `T`. Used to prove no field admits a plain `string`. */
export type FieldNoteStrings<T> = T extends string
  ? T
  : T extends readonly (infer E)[]
    ? FieldNoteStrings<E>
    : T extends object
      ? { [K in keyof T]: FieldNoteStrings<T[K]> }[keyof T]
      : never;
