import { describe, expect, it } from 'vitest';
import { CIRC_QUANTUM_M, TILE_BASE_M, tileEdgeM } from './coords.ts';
import {
  CYLINDER_CIRC_QUANTUM_M,
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  type RingOverrides,
  type RingSpec,
} from './ring-spec.ts';

describe('ring-spec parametric geometry & generator contract (#2219)', () => {
  it('defines backward-compatible defaults for open rings', () => {
    expect(DEFAULT_RING_ENDS).toBe('rim');
    expect(DEFAULT_RING_BANDS).toBe(1);
    expect(DEFAULT_WORLD_GENERATOR).toBe('ring-v1');
  });

  it('aligns CYLINDER_CIRC_QUANTUM_M to level-6 tiles (LOCAL_CELL0_M) and divides CIRC_QUANTUM_M cleanly', () => {
    expect(CYLINDER_CIRC_QUANTUM_M).toBe(4096);
    expect(CYLINDER_CIRC_QUANTUM_M).toBe(tileEdgeM(6));
    expect(CYLINDER_CIRC_QUANTUM_M % tileEdgeM(5)).toBe(0);
    expect(CYLINDER_CIRC_QUANTUM_M % TILE_BASE_M).toBe(0);
    expect(CIRC_QUANTUM_M % CYLINDER_CIRC_QUANTUM_M).toBe(0);
  });

  it('keeps ends, bands, and generator strictly optional on RingSpec and RingOverrides', () => {
    const legacySpec: RingSpec = {
      gen: '1',
      name: 'legacy-ring',
      seed: 1n,
      ringClass: 'small',
      radiusM: 1_000_000,
      widthM: 100_000,
      circumferenceM: CIRC_QUANTUM_M * 24,
      gravityG: 1,
      spinMps: 3130,
      rotationS: 2000,
      star: {
        starClass: 'yellow',
        luminositySun: 1,
        colorRGB: [1, 1, 1],
        angularRadiusRad: 0.0046,
      },
      light: { kind: 'orbital', orbit: { tiltRad: 0.2, dayLengthS: 86400, phase: 0 } },
      oceanFraction: 0.4,
      atmosphere: { density: 1, tintRGB: [0.6, 0.75, 1], haze: 0.2 },
      condition: 'pristine',
      rimWallHeightM: 10_000,
    };
    expect(legacySpec.ends).toBeUndefined();
    expect(legacySpec.bands).toBeUndefined();
    expect(legacySpec.generator).toBeUndefined();
    expect(legacySpec.terrainVersion).toBeUndefined();

    const cylinderSpec: RingSpec = {
      ...legacySpec,
      name: 'island-three',
      circumferenceM: CYLINDER_CIRC_QUANTUM_M * 10,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      terrainVersion: 2,
    };
    expect(cylinderSpec.ends).toBe('caps');
    expect(cylinderSpec.bands).toBe(6);
    expect(cylinderSpec.generator).toBe('oneill-banded-v1');
    expect(cylinderSpec.terrainVersion).toBe(2);

    const overrides: RingOverrides = {
      ends: 'caps',
      bands: 6,
      generator: 'oneill-habitat-v1',
    };
    expect(overrides.ends).toBe('caps');
    expect(overrides.bands).toBe(6);
    expect(overrides.generator).toBe('oneill-habitat-v1');
  });
});
