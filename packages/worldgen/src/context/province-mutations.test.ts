import { provinceStyles } from '@arcward/content';
import type { Rgb, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { generateBiosphere } from '../life/tree-of-life/biosphere.ts';
import {
  ALIEN_SURFACE_START_INDEX,
  deriveRingProvinceMutations,
  type RingProvinceMutation,
  SURFACE_LIBRARY_COUNT,
} from './province-mutations.ts';

function expectGroundedRgb(rgb: Rgb, label: string): void {
  expect(rgb, `${label} length`).toHaveLength(3);
  for (let i = 0; i < 3; i++) {
    const v = rgb[i] as number;
    expect(Number.isFinite(v), `${label}[${i}] finite`).toBe(true);
    expect(v, `${label}[${i}] >= 0.02`).toBeGreaterThanOrEqual(0.02);
    expect(v, `${label}[${i}] <= 0.96`).toBeLessThanOrEqual(0.96);
  }
}

function expectValidMutation(m: RingProvinceMutation, label: string): void {
  expect(m.layerIndices).toHaveLength(4);
  for (let i = 0; i < 4; i++) {
    const idx = m.layerIndices[i] as number;
    expect(Number.isInteger(idx), `${label}.layerIndices[${i}] int`).toBe(true);
    expect(idx, `${label}.layerIndices[${i}] >= 0`).toBeGreaterThanOrEqual(0);
    expect(idx, `${label}.layerIndices[${i}] < ${SURFACE_LIBRARY_COUNT}`).toBeLessThan(
      SURFACE_LIBRARY_COUNT,
    );
  }
  expect(Number.isInteger(m.snowLayerIndex), `${label}.snowLayerIndex int`).toBe(true);
  expect(m.snowLayerIndex).toBeGreaterThanOrEqual(0);
  expect(m.snowLayerIndex).toBeLessThan(SURFACE_LIBRARY_COUNT);

  expect(Number.isFinite(m.strataStepMul) && m.strataStepMul >= 0.5 && m.strataStepMul <= 2.0).toBe(
    true,
  );
  expect(
    Number.isFinite(m.strataStrengthDelta) &&
      m.strataStrengthDelta >= -0.35 &&
      m.strataStrengthDelta <= 0.45,
  ).toBe(true);
  expect(Number.isFinite(m.wetnessBias) && m.wetnessBias >= -0.4 && m.wetnessBias <= 0.5).toBe(
    true,
  );
  expect(
    Number.isFinite(m.roughnessOffset) && m.roughnessOffset >= -0.25 && m.roughnessOffset <= 0.25,
  ).toBe(true);
  expect(Number.isFinite(m.tileScaleMul) && m.tileScaleMul >= 0.6 && m.tileScaleMul <= 1.5).toBe(
    true,
  );

  expectGroundedRgb(m.strataColorA, `${label}.strataColorA`);
  expectGroundedRgb(m.strataColorB, `${label}.strataColorB`);
  expectGroundedRgb(m.fogHueShiftRgb, `${label}.fogHueShiftRgb`);
  expectGroundedRgb(m.canopyColorA, `${label}.canopyColorA`);
  expectGroundedRgb(m.canopyColorB, `${label}.canopyColorB`);

  expect(m.paletteOffsetDelta).toHaveLength(3);
  for (let i = 0; i < 3; i++) {
    const d = m.paletteOffsetDelta[i] as number;
    expect(Number.isFinite(d)).toBe(true);
    expect(Math.abs(d)).toBeLessThanOrEqual(0.22);
  }
}

describe('province-mutations (worldgen-flora-and-province-mutations)', () => {
  it('is bit-exact deterministic per ring seed and covers every province style', () => {
    const spec = ringSpecFromName('amber-hollow').spec;
    const bio = generateBiosphere(spec, { strangenessOverride: 0.5 });

    const a = deriveRingProvinceMutations(spec, bio);
    const b = deriveRingProvinceMutations(spec, bio);
    expect(a).toEqual(b);

    const ids = Object.keys(a).sort();
    const expectedIds = provinceStyles.map((s) => s.id).sort();
    expect(ids).toEqual(expectedIds);
    for (const id of ids) {
      const m = a[id];
      expect(m).toBeDefined();
      expect(m?.styleId).toBe(id);
      expectValidMutation(m as RingProvinceMutation, id);
    }
  });

  it('stays close to base province styles at strangeness = 0.05', () => {
    const spec = ringSpecFromName('calm-world-check').spec;
    const bio = generateBiosphere(spec, { strangenessOverride: 0.05 });
    const table = deriveRingProvinceMutations(spec, bio);

    let alienSurfaceHits = 0;
    for (const m of Object.values(table)) {
      expectValidMutation(m, `calm:${m.styleId}`);
      expect(Math.abs(m.strataStepMul - 1)).toBeLessThan(0.12);
      expect(Math.abs(m.strataStrengthDelta)).toBeLessThan(0.06);
      expect(Math.abs(m.wetnessBias)).toBeLessThan(0.06);
      expect(Math.abs(m.roughnessOffset)).toBeLessThan(0.05);
      expect(Math.abs(m.tileScaleMul - 1)).toBeLessThan(0.08);
      for (const d of m.paletteOffsetDelta) {
        expect(Math.abs(d)).toBeLessThan(0.04);
      }
      for (const idx of m.layerIndices) {
        if (idx >= ALIEN_SURFACE_START_INDEX) alienSurfaceHits++;
      }
    }
    // Familiar low-strangeness rings stay predominantly terrestrial.
    expect(alienSurfaceHits).toBeLessThanOrEqual(2);
  });

  it('explores all 19 PBR surfaces (0..18) and substantial mutations at strangeness = 0.85', () => {
    const seenSurfaces = new Set<number>();
    let alienHits = 0;
    let totalSlots = 0;
    let strongMutationCount = 0;

    for (let i = 0; i < 48; i++) {
      const spec: RingSpec = ringSpecFromName(`strange-province-ring-${i}`).spec;
      const bio = generateBiosphere(spec, { strangenessOverride: 0.85 });
      const table = deriveRingProvinceMutations(spec, bio);

      for (const m of Object.values(table)) {
        expectValidMutation(m, `strange-${i}:${m.styleId}`);
        for (const idx of m.layerIndices) {
          seenSurfaces.add(idx);
          totalSlots++;
          if (idx >= ALIEN_SURFACE_START_INDEX) alienHits++;
        }
        seenSurfaces.add(m.snowLayerIndex);
        if (
          Math.abs(m.strataStepMul - 1) > 0.1 ||
          Math.abs(m.wetnessBias) > 0.08 ||
          Math.abs(m.roughnessOffset) > 0.05
        ) {
          strongMutationCount++;
        }
      }
    }

    // Every single surface in the 19-surface Wave 39 library (0..18) must be reachable.
    expect(seenSurfaces.size).toBe(SURFACE_LIBRARY_COUNT);
    for (let s = 0; s < SURFACE_LIBRARY_COUNT; s++) {
      expect(seenSurfaces.has(s), `surface ${s} observed at strangeness=0.85`).toBe(true);
    }
    expect(alienHits / totalSlots).toBeGreaterThan(0.25);
    expect(strongMutationCount).toBeGreaterThan(100);
  });

  it('syncs canopyColorA/B to ring star spectrum and separates distinct ring seeds', () => {
    const base = ringSpecFromName('canopy-sync-ring').spec;
    const yellowSpec: RingSpec = {
      ...base,
      star: {
        starClass: 'yellow',
        colorRGB: [1, 0.94, 0.84],
        luminositySun: 1,
        angularRadiusRad: 0.00465,
      },
    };
    const redSpec: RingSpec = {
      ...base,
      star: {
        starClass: 'red',
        colorRGB: [1, 0.45, 0.25],
        luminositySun: 0.08,
        angularRadiusRad: 0.006,
      },
    };

    const yellowBio = generateBiosphere(yellowSpec, { strangenessOverride: 0.35 });
    const redBio = generateBiosphere(redSpec, { strangenessOverride: 0.35 });

    const yellowMut = deriveRingProvinceMutations(yellowSpec, yellowBio).redwold;
    const redMut = deriveRingProvinceMutations(redSpec, redBio).redwold;
    expect(yellowMut).toBeDefined();
    expect(redMut).toBeDefined();

    // Yellow-star canopy has higher green component relative to red/blue than red-star plum canopy.
    const yellowGreenDom =
      (yellowMut?.canopyColorA[1] ?? 0) -
      0.5 * ((yellowMut?.canopyColorA[0] ?? 0) + (yellowMut?.canopyColorA[2] ?? 0));
    const redGreenDom =
      (redMut?.canopyColorA[1] ?? 0) -
      0.5 * ((redMut?.canopyColorA[0] ?? 0) + (redMut?.canopyColorA[2] ?? 0));
    expect(yellowGreenDom).toBeGreaterThan(redGreenDom + 0.08);
  });
});
