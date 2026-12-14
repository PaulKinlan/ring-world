// Shared closed O'Neill cylinder defaults & physical light-source rules (#5944).
// Used by both `ringSpecFromSeed` (plain `/r/<name>?ends=caps` links) and render's
// `ONEILL_CYLINDER_PRESETS` switcher so both paths agree on generator, light clock, and sources.
import {
  type CylinderLightSource,
  DEFAULT_RING_BANDS,
  floorMod,
  type RingSpec,
  type WorldGeneratorId,
} from '@arcward/core';
import { MAX_CYLINDER_BANDS, TWO_PI } from './constants.ts';

/** Wall irradiance, W/m^2, that an axial lamp gives at full output (about one solar constant). */
const AXIAL_LAMP_WALL_IRRADIANCE_W_M2 = 1_000;
/** Largest beam tilt from a window's normal for 45 degree mirrors, radians. */
const MIRROR_45_MAX_TILT_RAD = Math.PI / 4;
const DEFAULT_BANDED_PAIR_COUNT = 3;

function isBandedOneillGenerator(gen: unknown): boolean {
  return typeof gen === 'string' && gen.trim().toLowerCase() === 'oneill-banded-v1';
}

function cylinderBandPairCount(bands: number | undefined, generator?: unknown): number {
  if (typeof bands !== 'number' || !Number.isFinite(bands)) {
    return isBandedOneillGenerator(generator) ? DEFAULT_BANDED_PAIR_COUNT : 0;
  }
  const n = Math.floor(bands);
  if (n < 2) return 0;
  const pairs = n % 2 === 0 ? n / 2 : n;
  return Math.min(MAX_CYLINDER_BANDS, Math.max(1, pairs));
}

/** A cylinder's day: the clock its light sources run on, taken from its base ring spec. */
export interface CylinderDayClock {
  /** Seconds in one day, > 0. */
  readonly dayLengthS: number;
  /** Day fraction at `timeS = 0`, in [0, 1). */
  readonly phase: number;
}

/**
 * Default world generator id for a closed cylinder with `bands` circumferential strips:
 * banded cylinders (`bands >= 2`) use `'oneill-banded-v1'`, continuous ones `'oneill-habitat-v1'`.
 */
export function cylinderGeneratorFor(bands?: number): WorldGeneratorId {
  return typeof bands === 'number' && Number.isFinite(bands) && Math.floor(bands) >= 2
    ? 'oneill-banded-v1'
    : 'oneill-habitat-v1';
}

/**
 * Day clock of a ring spec for its cylinder sources: the orbital or artificial scheme's own
 * `dayLengthS` and `phase`, otherwise (squares) one spin `rotationS` from phase 0. A scheme's
 * `phase` is in radians (`light` reads it as `phase / 2 pi` of a day), while a source's `phase`
 * is a day fraction, so the clock divides by `2 pi` and wraps into `[0, 1)`.
 */
export function cylinderDayClock(base: Pick<RingSpec, 'light' | 'rotationS'>): CylinderDayClock {
  const light = base.light;
  if (light.kind === 'orbital') {
    return { dayLengthS: light.orbit.dayLengthS, phase: floorMod(light.orbit.phase / TWO_PI, 1) };
  }
  if (light.kind === 'artificial') {
    return {
      dayLengthS: light.artificial.dayLengthS,
      phase: floorMod(light.artificial.phase / TWO_PI, 1),
    };
  }
  return { dayLengthS: base.rotationS, phase: 0 };
}

/**
 * Physical light sources of a closed cylinder of radius `radiusM` whose strip count is `bands`:
 * with window strips (`bands >= 2`) sunlight enters via 45 degree external mirrors; continuous
 * land (`bands < 2`) is lit by one axial lamp sized to the cylinder wall area. Odd `bands` n
 * read as n pairs (2n strips), matching `windowBandPairCount`.
 */
export function cylinderSourcesFor(
  radiusM: number,
  clock: CylinderDayClock,
  bands: number,
): readonly CylinderLightSource[] {
  const pairs = cylinderBandPairCount(bands);
  if (pairs >= 1) {
    return [
      {
        kind: 'sun-through-windows',
        bands: 2 * pairs,
        dayLengthS: clock.dayLengthS,
        phase: clock.phase,
        maxTiltRad: MIRROR_45_MAX_TILT_RAD,
      },
    ];
  }
  return [
    {
      kind: 'axial-line',
      powerWPerM: AXIAL_LAMP_WALL_IRRADIANCE_W_M2 * TWO_PI * radiusM,
      dayLengthS: clock.dayLengthS,
      phase: clock.phase,
    },
  ];
}

/**
 * Shared physical `lightSources` for a closed cylinder spec (`ends === 'caps'`), or `undefined`
 * for open rings (`ends !== 'caps'`).
 */
export function cylinderLightSourcesFor(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'radiusM' | 'light' | 'rotationS' | 'generator'>,
): readonly CylinderLightSource[] | undefined {
  if (spec.ends !== 'caps') return undefined;
  const pairs = cylinderBandPairCount(spec.bands, spec.generator);
  const effectiveBands = pairs >= 1 ? 2 * pairs : DEFAULT_RING_BANDS;
  return cylinderSourcesFor(spec.radiusM, cylinderDayClock(spec), effectiveBands);
}
