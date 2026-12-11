// Types for vista hunts (idea G7, design 57, task `worldgen-vista-hunt`). A hunt is plain data:
// it crosses threads as a message and is stored with a solved postcard.
import type {
  FeatureKind,
  FeatureRef,
  LightSample,
  Orientation,
  RingKey,
  RingPos,
  RingSpec,
} from '@arcward/core';

/** Feature flag for everything that shows a hunt (design 57). */
export const VISTA_HUNTS_FLAG = 'vista-hunts' as const;

/**
 * The light functions a hunt needs, with the signatures of `@arcward/light`. The caller passes
 * them in (`import * as light from '@arcward/light'`) because `@arcward/worldgen` and
 * `@arcward/light` are both layer 4 and may not import each other.
 */
export interface VistaLight {
  dayLengthS(spec: RingSpec): number;
  dayFractionAt(spec: RingSpec, absS: number, timeS: number): number;
  timeForDayFraction(spec: RingSpec, absS: number, fraction: number): number;
  lightAt(spec: RingSpec, absS: number, u: number, timeS: number): LightSample;
}

export type VistaTemplateId =
  | 'star-goes-dark'
  | 'arch-in-still-water'
  | 'first-light'
  | 'noon-summit'
  | 'night-watch'
  | 'last-light';

/** What the light is doing during the window: the star coming out, going, at its height, or gone. */
export type VistaPhase = 'rising' | 'falling' | 'noon' | 'dark';

/** What the photograph has to frame: the star, or the arch of the ring along the spin direction. */
export type VistaSubject = 'star' | 'arch';

/** A kind of notable feature, or the landing ground when a ring has no feature in reach. */
export type VistaPlaceKind = FeatureKind | 'landing';

/** One template: a predicate over (pose, time), as data, plus where to search for a place. */
export interface VistaTemplate {
  readonly id: VistaTemplateId;
  /** The time half of the predicate. */
  readonly phase: VistaPhase;
  /** The framing half of the predicate. */
  readonly subject: VistaSubject;
  /** The search strategy: which kinds of place fit (best first) and where to look first. */
  readonly search: {
    readonly kinds: readonly FeatureKind[];
    /** `'walk'`: around the landing ground first. `'sector'`: the wider landmarks first. */
    readonly first: 'walk' | 'sector';
  };
}

export interface VistaPlace {
  /** Where to stand (ground level). */
  readonly pos: RingPos;
  readonly kind: VistaPlaceKind;
  /** The notable feature; absent for the landing ground. */
  readonly feature?: FeatureRef;
  /** Seed for `@arcward/address`'s `featureName(kind, nameSeed)`; absent for the landing ground. */
  readonly nameSeed?: number;
  /** Name of the province style the place lies in, as the clue gives it. */
  readonly province: string;
  /** Straight-line distance from the landing ground, metres (not shown in clues). */
  readonly distanceFromStartM: number;
}

/**
 * When the photograph can be taken, in the place's own local day. The window comes round once
 * every `dayLengthS`: `startTimeS` and `endTimeS` are one occurrence in simulation time, and the
 * predicate accepts every later or earlier one.
 */
export interface VistaWindow {
  readonly phase: VistaPhase;
  /** Local day fractions in [0, 1); 0 is midnight. `endFraction` may be below `startFraction`. */
  readonly startFraction: number;
  readonly endFraction: number;
  readonly startTimeS: number;
  readonly endTimeS: number;
  readonly dayLengthS: number;
}

export interface VistaTolerance {
  /** How far from the place the camera may stand, metres along the ground. */
  readonly distanceM: number;
  /** How far off the subject the camera may point when no field of view is known, radians. */
  readonly aimRad: number;
}

export interface VistaPose {
  readonly pos: RingPos;
  readonly look: Orientation;
}

/** The day's hunt for a ring. */
export interface VistaHunt {
  readonly v: 1;
  readonly ringKey: RingKey;
  /** The UTC day, `YYYY-MM-DD`. */
  readonly date: string;
  /** Whole days since 1970-01-01 UTC. */
  readonly dayIndex: number;
  readonly template: VistaTemplateId;
  readonly subject: VistaSubject;
  readonly place: VistaPlace;
  readonly window: VistaWindow;
  /** Names a province, a kind of place and a time of day. No coordinates. */
  readonly clue: string;
  /** The plainer second clue, for when the player asks. Still no coordinates. */
  readonly plainClue: string;
  readonly tolerance: VistaTolerance;
  /** One pose and time that solve the hunt (line of sight is the sim's to check). */
  readonly solution: { readonly pose: VistaPose; readonly timeS: number };
}

/** Each part of the predicate at a pose and time, so a near miss can say what is missing. */
export interface VistaFacts {
  readonly place: boolean;
  readonly time: boolean;
  readonly framed: boolean;
  /** Ground distance from the place, metres (`Infinity` when the pose is not finite). */
  readonly distanceM: number;
  /** Local day fraction at the place. */
  readonly dayFraction: number;
  /** Unit directions (local frame: x = +s, y = +u, z = up), any one of which is the subject. */
  readonly subjectDirs: readonly (readonly [number, number, number])[];
  /** Angle between the camera and the nearest subject direction, radians. */
  readonly aimErrorRad: number;
}
