// STAND-IN for @arcward/light (task light) until it merges: the two functions the app
// shell uses, with the signatures of plan section 9. Ignores the position along the ring.
import type { RingSpec } from '@arcward/core';

export function dayLengthS(spec: RingSpec): number {
  const l = spec.light;
  if (l.kind === 'squares') return l.plates.periodS / l.plates.count;
  if (l.kind === 'orbital') return l.orbit.dayLengthS;
  return l.artificial.dayLengthS;
}

export function timeForDayFraction(spec: RingSpec, _absS: number, fraction: number): number {
  return fraction * dayLengthS(spec);
}
