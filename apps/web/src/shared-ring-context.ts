import type { RingSpec } from '@arcward/core';
import { type RingContext, ringContext } from '@arcward/worldgen';

const mainRingContextCache = new WeakMap<RingSpec, RingContext>();

/**
 * Shares one immutable `@arcward/worldgen` `RingContext` per `RingSpec` across lazy
 * main-thread M2-M6 feature controllers so WalkCache, water-carve provinces, and transit
 * lattices are built once per ring rather than duplicated across concurrent flags.
 */
export function sharedMainRingContext(spec: RingSpec): RingContext {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('sharedMainRingContext: spec must be a RingSpec object');
  }
  let ctx = mainRingContextCache.get(spec);
  if (!ctx) {
    ctx = ringContext(spec);
    mainRingContextCache.set(spec, ctx);
  }
  return ctx;
}
