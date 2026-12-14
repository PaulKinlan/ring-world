// Lightweight ring-spec ground resolver split out of `player/system.ts` so `fauna`, `ecology`,
// and `weather-terminator` do not transitively import `water/controller.ts`, `water/wasm`,
// `player/capsule.ts`, `player/wasm`, or `craft/control.ts` (#5751).
import type { Ground, RingSpec } from '@arcward/core';
import { groundFor, needsWorldGeneratorLoad } from '@arcward/worldgen';
import { sharedRingContext } from '../water/state.ts';
import { createFlatGround, isValidCircumference, markImmutableGround } from './geom.ts';

const worldgenGroundCache = new WeakMap<RingSpec, Ground>();

/** True when `ring` carries full RingSpec metadata and valid positive dimensions for `@arcward/worldgen`. */
export function isFullRingSpec(ring: RingSpec | null | undefined): boolean {
  return (
    ring != null &&
    typeof ring === 'object' &&
    typeof ring.seed === 'bigint' &&
    typeof ring.ringClass === 'string' &&
    isValidCircumference(ring.circumferenceM) &&
    Number.isFinite(ring.widthM) &&
    ring.widthM > 0
  );
}

/**
 * Default `Ground` for a ring: `@arcward/worldgen`'s `groundFor(ringContext(ring))` for full
 * `RingSpec`s (cached per spec), or a flat `h = 0` stand-in for partial/degenerate fixtures.
 */
export function defaultGroundForRing(ring: RingSpec): Ground {
  if (!ring || typeof ring !== 'object') {
    return createFlatGround(64, 0);
  }
  let g = worldgenGroundCache.get(ring);
  if (g) return g;
  if (!isFullRingSpec(ring)) {
    g = createFlatGround(isValidCircumference(ring.circumferenceM) ? ring.circumferenceM : 64, 0);
    worldgenGroundCache.set(ring, g);
    return g;
  }
  try {
    g = groundFor(sharedRingContext(ring));
    markImmutableGround(g);
    if (!needsWorldGeneratorLoad(ring)) {
      worldgenGroundCache.set(ring, g);
    }
    return g;
  } catch {
    return createFlatGround(ring.circumferenceM, 0);
  }
}
