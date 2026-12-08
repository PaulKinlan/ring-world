// Shared by this package's tests only.
import { CIRC_QUANTUM_M, emptyInputState, type InputState, type RingSpec } from '@arcward/core';

/** A small ring: 16 quanta, about 4,194 km round. Only circumferenceM matters to sim-core. */
export function testRing(circumferenceM = 16 * CIRC_QUANTUM_M): RingSpec {
  return { circumferenceM, radiusM: circumferenceM / (2 * Math.PI), widthM: 1_000_000 } as RingSpec;
}

export function input(over: Partial<InputState> = {}): InputState {
  return { ...emptyInputState(), ...over };
}
