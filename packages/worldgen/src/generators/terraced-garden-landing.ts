import type { RingContext } from '../context/ring-context.ts';

/** Keep the landing inside the flat grand canal bed (|uNorm| < 0.045), even on cylinders. */
export function gardenLandingRadius(ctx: RingContext): number {
  return Math.min(512, ctx.halfWidthM * 0.04);
}
