import { provinceStyles } from '@arcward/content';
import { describe, expect, it } from 'vitest';
import {
  applyRingProvinceMutation,
  EXTENDED_SURFACE_IDS_19,
  type RingProvinceMutation,
  resolveMutatedSurfaceIndex,
} from './province-mutations.ts';
import { buildProvinceSurfaceSet, resolveProvinceSurfaceSet } from './provinces.ts';

function firstBaseProvinceSet() {
  const style = provinceStyles[0];
  if (!style) throw new Error('expected at least one province style');
  return buildProvinceSurfaceSet(style);
}

describe('ring-seeded province surface mutations across 19 PBR surfaces (#5677)', () => {
  it('lists all 19 distinct terrain surfaces (13 terrestrial + 6 Wave 39 alien) with safe 13-layer fallbacks', () => {
    expect(EXTENDED_SURFACE_IDS_19).toHaveLength(19);
    expect(new Set(EXTENDED_SURFACE_IDS_19).size).toBe(19);

    // Under 19-surface mode, every index 0..18 resolves directly.
    for (let i = 0; i < 19; i++) {
      expect(resolveMutatedSurfaceIndex(i, 19)).toBe(i);
    }
    // Under pre-#5647 13-surface mode, indices 13..18 fall back deterministically into [0..12].
    for (let i = 13; i < 19; i++) {
      const fb = resolveMutatedSurfaceIndex(i, 13);
      expect(fb).toBeGreaterThanOrEqual(0);
      expect(fb).toBeLessThan(13);
    }
    // Out-of-bounds / NaN inputs clamp safely.
    expect(resolveMutatedSurfaceIndex(-5, 19)).toBe(0);
    expect(resolveMutatedSurfaceIndex(99, 19)).toBe(18);
    expect(resolveMutatedSurfaceIndex(Number.NaN, 19)).toBe(0);
  });

  it('remixes 19-surface layers, strata, wetness, roughness, tile scale, canopy, and fog hue cleanly', () => {
    const base = firstBaseProvinceSet();

    const mutation: RingProvinceMutation = {
      styleId: base.id,
      layerIndices: [14, 17, 15, 13], // xenomoss-lattice, chitin-strata, columnar-basalt, builder-alloy-plate
      snowLayerIndex: 16, // monolith-relief
      strataStepMul: 1.5,
      strataStrengthDelta: 0.25,
      strataColorA: [0.42, 0.22, 0.34],
      strataColorB: [0.24, 0.16, 0.28],
      wetnessBias: 0.22,
      roughnessOffset: -0.1,
      tileScaleMul: 1.25,
      fogHueShiftRgb: [0.09, -0.04, 0.12],
      paletteOffsetDelta: [0.06, -0.02, 0.04],
      tintDeltas: [
        [0.12, -0.05, 0.04],
        [0.05, 0.02, -0.03],
        [-0.04, 0.03, 0.08],
        [0.0, 0.06, 0.06],
      ],
      canopyColorA: [0.58, 0.14, 0.24],
      canopyColorB: [0.76, 0.26, 0.34],
    };

    const res19 = applyRingProvinceMutation(base, mutation, { availableSurfaceCount: 19 });
    expect(res19.mutationApplied).toBe(true);
    expect(res19.layers).toEqual([
      'xenomoss-lattice',
      'chitin-strata',
      'columnar-basalt',
      'builder-alloy-plate',
    ]);
    expect(res19.snowLayer).toBe('monolith-relief');
    expect(res19.resolvedLayerIndices).toEqual([14, 17, 15, 13]);
    expect(res19.extendedLayers).toEqual([
      'xenomoss-lattice',
      'chitin-strata',
      'columnar-basalt',
      'builder-alloy-plate',
    ]);
    // resolveProvinceSurfaceSet wires mutation cleanly + supports provinceMutations: false A/B bypass.
    const wired = resolveProvinceSurfaceSet(base.id, { mutation });
    expect(wired.layers).toEqual(res19.layers);
    const abDisabled = resolveProvinceSurfaceSet(base.id, {
      mutation,
      provinceMutations: false,
    });
    expect(abDisabled.layers).toEqual(resolveProvinceSurfaceSet(base.id).layers);
    expect(res19.strataStepM).toBeCloseTo(base.strataStepM * 1.5, 4);
    expect(res19.strataStrength).toBeGreaterThanOrEqual(0);
    expect(res19.strataStrength).toBeLessThanOrEqual(1);
    expect(res19.wetnessBias).toBeCloseTo(0.22, 4);
    expect(res19.fogHueShiftRgb).toEqual([0.09, -0.04, 0.12]);
    expect(res19.canopyColorA).toEqual([0.58, 0.14, 0.24]);
    expect(res19.canopyColorB).toEqual([0.76, 0.26, 0.34]);
    expect(res19.tileScaleMul).toBeCloseTo(base.tileScaleMul * 1.25, 4);
    for (let s = 0; s < 4; s++) {
      expect(res19.roughness[s]).toBeGreaterThanOrEqual(0.08);
      expect(res19.roughness[s]).toBeLessThanOrEqual(0.99);
    }

    // 13-layer fallback maps alien indices 14/17/15/13 safely into terrestrial layers [0..12].
    const res13 = applyRingProvinceMutation(base, mutation, { availableSurfaceCount: 13 });
    expect(res13.mutationApplied).toBe(true);
    for (const idx of res13.resolvedLayerIndices) {
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(13);
    }
  });

  it('supports instant A/B bypass via enabled=false or null mutation and clamps extreme values safely', () => {
    const base = firstBaseProvinceSet();

    const bypassed = applyRingProvinceMutation(
      base,
      {
        styleId: base.id,
        layerIndices: [15, 16, 17, 18],
        strataStepMul: 2.0,
        strataStrengthDelta: 0.4,
        wetnessBias: 0.3,
        roughnessOffset: -0.2,
        tileScaleMul: 1.4,
        fogHueShiftRgb: [0.15, 0.1, -0.1],
      },
      { enabled: false },
    );
    expect(bypassed.mutationApplied).toBe(false);
    expect(bypassed.layers).toEqual(base.layers);
    expect(bypassed.roughness).toEqual(base.roughness);
    expect(bypassed.fogHueShiftRgb).toEqual([0, 0, 0]);

    const nullMut = applyRingProvinceMutation(base, null);
    expect(nullMut.mutationApplied).toBe(false);

    // Non-finite / wild values must clamp strictly to safe physical ranges.
    const clamped = applyRingProvinceMutation(base, {
      styleId: base.id,
      layerIndices: [Number.NaN, 999, -4, 18],
      strataStepMul: Number.POSITIVE_INFINITY,
      strataStrengthDelta: 50,
      wetnessBias: 10,
      roughnessOffset: -10,
      tileScaleMul: -5,
      fogHueShiftRgb: [2.5, -9, Number.NaN],
    });
    expect(clamped.mutationApplied).toBe(true);
    for (const ch of clamped.fogHueShiftRgb) {
      expect(Number.isFinite(ch)).toBe(true);
      expect(ch).toBeGreaterThanOrEqual(-0.18);
      expect(ch).toBeLessThanOrEqual(0.18);
    }
    for (const r of clamped.roughness) {
      expect(Number.isFinite(r)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(0.08);
      expect(r).toBeLessThanOrEqual(0.99);
    }

    // Worldgen 0.5-centered fog tints recenter cleanly into [-0.18, 0.18] preserving hue instead of saturating to gray (#6620).
    const wgCentered = applyRingProvinceMutation(base, {
      styleId: base.id,
      layerIndices: [14, 15, 16, 13],
      strataStepMul: 1,
      strataStrengthDelta: 0,
      wetnessBias: 0,
      roughnessOffset: 0,
      tileScaleMul: 1,
      fogHueShiftRgb: [0.32, 0.47, 0.62],
    });
    expect(wgCentered.fogHueShiftRgb[0]).toBeCloseTo(-0.09, 5);
    expect(wgCentered.fogHueShiftRgb[1]).toBeCloseTo(-0.015, 5);
    expect(wgCentered.fogHueShiftRgb[2]).toBeCloseTo(0.06, 5);
  });
});
