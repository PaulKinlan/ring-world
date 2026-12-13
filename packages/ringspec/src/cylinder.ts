// What a closed O'Neill cylinder (`ends: 'caps'`) gets from its strips when the overrides do not
// say (design 36, decisions 2026-12-09-oneill-cylinder-first-version and
// 2026-12-10-cylinder-light-sources): its world generator and its physical light sources. One
// source for the ring spec generator and the render presets, so a shared `?ends=caps&bands=N` link
// and the preset switcher build the same kind of world.

import type { CylinderLightSource, RingSpec, WorldGeneratorId } from '@arcward/core';
import { TWO_PI } from './constants.ts';

/** Generator of a continuous-land closed cylinder (`bands` 1). */
export const CYLINDER_HABITAT_GENERATOR: WorldGeneratorId = 'oneill-habitat-v1';
/** Generator of a closed cylinder with alternating land and window strips (`bands` >= 2). */
export const CYLINDER_BANDED_GENERATOR: WorldGeneratorId = 'oneill-banded-v1';

/** Wall irradiance, W/m^2, that an axial lamp gives at full output (about one solar constant). */
export const AXIAL_LAMP_WALL_IRRADIANCE_W_M2 = 1_000;
/** Largest beam tilt from a window's normal for 45 degree mirrors, radians. */
export const MIRROR_45_MAX_TILT_RAD = Math.PI / 4;

/** The generator a closed cylinder with `bands` circumferential strips needs. */
export function cylinderGeneratorFor(bands: number): WorldGeneratorId {
  return Number.isFinite(bands) && bands >= 2
    ? CYLINDER_BANDED_GENERATOR
    : CYLINDER_HABITAT_GENERATOR;
}

/** The habitat's day: its light cycle, in seconds, and the day fraction at `timeS = 0`. */
export interface CylinderDayClock {
  readonly dayLengthS: number;
  readonly phase: number;
}

function wrap01(x: number): number {
  const f = x - Math.floor(x);
  return f >= 1 ? 0 : f;
}

/** A cylinder's day clock from its light scheme: the built light's cycle, else one spin. */
export function cylinderDayClock(spec: Pick<RingSpec, 'light' | 'rotationS'>): CylinderDayClock {
  const light = spec.light;
  if (light.kind === 'artificial') {
    return {
      dayLengthS: light.artificial.dayLengthS,
      phase: wrap01(light.artificial.phase / TWO_PI),
    };
  }
  if (light.kind === 'orbital') {
    return { dayLengthS: light.orbit.dayLengthS, phase: wrap01(light.orbit.phase / TWO_PI) };
  }
  return { dayLengthS: spec.rotationS, phase: 0 };
}

/**
 * Light sources of a closed cylinder of radius `radiusM` with `bands` circumferential strips: with
 * window strips (`bands` >= 2, an even count) the star enters through them, redirected by 45
 * degree mirrors; continuous land has no window, so one axial lamp lights it. The lamp's power per
 * metre is `E * 2 pi R`, which gives the wall the full-output irradiance `E`.
 */
export function cylinderSourcesFor(
  radiusM: number,
  clock: CylinderDayClock,
  bands: number,
): readonly CylinderLightSource[] {
  const strips = Number.isFinite(bands) ? Math.floor(bands) : 1;
  if (strips >= 2) {
    return [
      {
        kind: 'sun-through-windows',
        // Ring specs carry an even strip count (`normaliseBands`); an odd caller rounds up.
        bands: strips % 2 === 0 ? strips : strips + 1,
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

/** The light sources a generated closed cylinder gets: from its radius, strips and day clock. */
export function cylinderLightSourcesFor(
  spec: Pick<RingSpec, 'radiusM' | 'bands' | 'light' | 'rotationS'>,
): readonly CylinderLightSource[] {
  return cylinderSourcesFor(spec.radiusM, cylinderDayClock(spec), spec.bands ?? 1);
}
