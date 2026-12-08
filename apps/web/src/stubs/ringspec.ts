// STAND-IN for @arcward/ringspec (task ringspec, #25) until it merges. Same signatures as
// docs/tasks/ringspec.md; the numbers are plausible, not the real generator's.
import {
  CIRC_QUANTUM_M,
  GEN_VERSION,
  type LightScheme,
  type RingKey,
  type RingOverrides,
  type RingSpec,
  type Seed,
} from '@arcward/core';

const G = 9.80665;

/** FNV-1a 64 of the name. The real seed comes from rng.seedFromName. */
function seedOf(name: string): Seed {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(name)) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h;
}

export function ringSpecFromName(
  name: string,
  overrides: RingOverrides = {},
): { spec: RingSpec; corrected: RingOverrides } {
  return ringSpecFromSeed(seedOf(name), name, overrides);
}

export function ringSpecFromSeed(
  seed: Seed,
  name: string,
  overrides: RingOverrides = {},
): { spec: RingSpec; corrected: RingOverrides } {
  const corrected: RingOverrides = { ...overrides };
  const radiusWanted = overrides.radiusM ?? 1.5e7;
  const circumferenceM = Math.max(
    CIRC_QUANTUM_M,
    Math.round((2 * Math.PI * radiusWanted) / CIRC_QUANTUM_M) * CIRC_QUANTUM_M,
  );
  const radiusM = circumferenceM / (2 * Math.PI);
  if (overrides.radiusM !== undefined) corrected.radiusM = Math.round(radiusM);
  const gravityG = overrides.gravityG ?? 1;
  const spinMps = Math.sqrt(gravityG * G * radiusM);
  const dayLengthS = overrides.dayLengthS ?? 86_400;
  let light: LightScheme;
  switch (overrides.light) {
    case 'squares':
      light = {
        kind: 'squares',
        plates: {
          count: 8,
          plateRadiusM: radiusM / 2,
          angularLength: 0.4,
          periodS: dayLengthS * 8,
          phase: 0,
        },
      };
      break;
    case 'artificial':
      light = {
        kind: 'artificial',
        artificial: { kind: 'axis-line', dayLengthS, phase: 0, condition: 1 },
      };
      break;
    default:
      light = { kind: 'orbital', orbit: { tiltRad: 0.3, dayLengthS, phase: 0 } };
  }
  const spec: RingSpec = {
    gen: GEN_VERSION,
    name,
    seed,
    ringClass: overrides.ringClass ?? 'orbital',
    radiusM,
    widthM: overrides.widthM ?? 1.6e6,
    circumferenceM,
    gravityG,
    spinMps,
    rotationS: circumferenceM / spinMps,
    star: {
      starClass: overrides.starClass ?? 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.96, 0.9],
      angularRadiusRad: 0.0047,
    },
    light,
    oceanFraction: overrides.oceanFraction ?? 0.3,
    atmosphere: { density: 1, tintRGB: [0.5, 0.7, 1], haze: 0.2 },
    condition: 'weathered',
    rimWallHeightM: 1e6,
  };
  return { spec, corrected };
}

export function ringKey(spec: RingSpec): RingKey {
  return `${spec.gen}:${spec.seed.toString(16).padStart(16, '0')}:0`;
}

/** Sector edge, metres: 10,000 km on big rings, smaller on small ones (07). */
export function sectorSizeM(spec: RingSpec): number {
  return Math.min(1e7, Math.max(1e4, Math.round(spec.circumferenceM / 4096)));
}
