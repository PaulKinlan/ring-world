// A fixed ring for workbenches and tests, until @arcward/ringspec is used to make real ones.
import { CIRC_QUANTUM_M, GEN_VERSION, type RingSpec } from '@arcward/core';

const DEFAULT_CIRC_M = 2 * Math.PI * 1e6;
const MAX_RING_CIRC_M = Math.floor(1e300 / CIRC_QUANTUM_M) * CIRC_QUANTUM_M;

/** An orbital-class ring of about 1,000 km radius, or the circumference given (rounded to CIRC_QUANTUM_M). */
export function debugRing(circumferenceM = DEFAULT_CIRC_M): RingSpec {
  const safeCirc =
    Number.isFinite(circumferenceM) && circumferenceM > 0
      ? Math.min(circumferenceM, MAX_RING_CIRC_M)
      : DEFAULT_CIRC_M;
  const C = Math.max(1, Math.round(safeCirc / CIRC_QUANTUM_M)) * CIRC_QUANTUM_M;
  const radiusM = C / (2 * Math.PI);
  const gravityG = 1;
  const spinMps = Math.sqrt(gravityG * 9.80665 * radiusM);
  return {
    gen: GEN_VERSION,
    name: 'debug',
    seed: 0n,
    ringClass: 'orbital',
    radiusM,
    widthM: 50_000,
    circumferenceM: C,
    gravityG,
    spinMps,
    rotationS: C / spinMps,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.96, 0.9],
      angularRadiusRad: 0.0047,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.2, dayLengthS: 86_400, phase: 0 } },
    oceanFraction: 0.3,
    atmosphere: { density: 1, tintRGB: [0.5, 0.7, 1], haze: 0.3 },
    condition: 'pristine',
    rimWallHeightM: 1000,
  };
}
