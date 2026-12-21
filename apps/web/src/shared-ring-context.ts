import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  ensureGeneratorForSpec,
  needsWorldGeneratorLoad,
  type RingContext,
  ringContext,
} from '@arcward/worldgen';

/** Transit must not survey fallback terrain. Keep warm/default scans synchronous. */
export function prepareMainRingGenerator(spec: RingSpec): Promise<boolean> | null {
  if (!needsWorldGeneratorLoad(spec)) return null;
  return ensureGeneratorForSpec(spec).then(
    () => !needsWorldGeneratorLoad(spec),
    (err: unknown) => {
      obs.error(err, { kind: 'transit.generator' });
      return false;
    },
  );
}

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
