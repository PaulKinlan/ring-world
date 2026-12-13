import type { HabitatBiomeKind, HabitatRingInput } from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { clamp01 } from './shared.ts';

/** Default base gain for `habitat-acoustics` (O'Neill FDN reverb + biome micro-ambience). */
export const AUDIO_DIRECTOR_HABITAT_BASE_GAIN = 0.15;

/** Live status snapshot for the `habitat-acoustics` AudioWorklet bridge. */
export interface AudioDirectorHabitatStatus {
  readonly active: boolean;
  readonly isEnclosedCylinder: boolean;
  readonly rt60S: number;
  readonly aglM: number;
  readonly stormIntensity: number;
  readonly reducedMotion: boolean;
}

/** Extracts `@arcward/audio` `HabitatRingInput` from a live `RingSpec` (O'Neill caps vs open rim). */
export function ringSpecToHabitatRing(spec: RingSpec | null | undefined): HabitatRingInput | null {
  if (!spec || typeof spec !== 'object') return null;
  return {
    seed: spec.seed,
    ends: spec.ends,
    bands: spec.bands,
    radiusM: spec.radiusM,
    widthM: spec.widthM,
    gravityG: spec.gravityG,
    atmosphere: spec.atmosphere,
  };
}

/** Derives habitat micro-ambience biome weights from local terrain height & AGL altitude. */
export function deriveHabitatBiomeMix(
  groundH: number,
  aglM: number,
  oceanFraction = 0.4,
): {
  readonly biome: HabitatBiomeKind;
  readonly forestCanopy: number;
  readonly meadowOpenness: number;
  readonly coastProximity: number;
} {
  const safeGround = Number.isFinite(groundH) ? groundH : 12;
  const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 2;
  const hasOcean = Number.isFinite(oceanFraction) && oceanFraction > 0.05;

  if (safeAgl > 550 || safeGround > 450) {
    return { biome: 'alpine', forestCanopy: 0.1, meadowOpenness: 0.45, coastProximity: 0 };
  }
  if (hasOcean && safeGround <= 10) {
    const prox = clamp01(1 - Math.max(0, safeGround) / 12);
    return {
      biome: 'coast',
      forestCanopy: 0.15,
      meadowOpenness: 0.35,
      coastProximity: Math.max(0.35, prox),
    };
  }
  if (safeGround > 160) {
    return { biome: 'meadow', forestCanopy: 0.3, meadowOpenness: 0.75, coastProximity: 0 };
  }
  return { biome: 'forest', forestCanopy: 0.65, meadowOpenness: 0.3, coastProximity: 0 };
}
