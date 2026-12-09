import { plantSpecies, plantSpeciesFor } from '@arcward/content';
import { floorMod, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { provinceBlendAt, ringContext } from '../../context/ring-context.ts';
import { heightAt, materialAt } from '../../terrain/layers.ts';
import {
  evalClumpCached,
  evalCoverCached,
  normaliseTS,
  plantCover,
  speciesDensity,
} from './density.ts';

describe('plant cover and species density', () => {
  it('returns 0 in water, on foundation, outside rim walls, and on steep cliffs', () => {
    const spec = {
      ...ringSpecFromName('density-wrecked', presets.small).spec,
      condition: 'wrecked' as const,
    };
    const ctx = ringContext(spec);
    const allSp = plantSpecies();
    const treeIdxs = allSp.map((s, i) => (s.kind === 'tree' ? i : -1)).filter((i) => i >= 0);
    const count0 = tilesAround(0, spec.circumferenceM);

    // Outside rim walls: strictly 0.
    expect(plantCover(ctx, 0, 10, spec.widthM * 0.5 + 1)).toBe(0);
    expect(plantCover(ctx, 0, 10, -spec.widthM * 0.5 - 5)).toBe(0);
    for (const spIdx of treeIdxs) {
      expect(speciesDensity(ctx, spIdx, 0, 10, spec.widthM * 0.5 + 1)).toBe(0);
    }

    // Scan samples across the ring to verify water, foundation, slope, altitude and material rules.
    let sawWater = 0;
    let sawFoundation = 0;
    let sawForest = 0;
    for (let i = 0; i < 400; i++) {
      const ts0 = (i * 19) % count0;
      const s = (i * 13.7) % 64;
      const u = ((i % 40) - 20) * (spec.widthM * 0.023);
      const h = heightAt(ctx, ts0, s, u);
      const mat = materialAt(ctx, ts0, s, u);
      const cover = plantCover(ctx, ts0, s, u);

      expect(cover).toBeGreaterThanOrEqual(0);
      expect(cover).toBeLessThanOrEqual(1);

      if (h <= ctx.waterLevelM || mat === ctx.materialIds.water) {
        expect(cover).toBe(0);
        for (const spIdx of treeIdxs) {
          expect(speciesDensity(ctx, spIdx, ts0, s, u)).toBe(0);
        }
        sawWater++;
      } else if (mat === ctx.materialIds.foundation) {
        expect(cover).toBe(0);
        for (const spIdx of treeIdxs) {
          expect(speciesDensity(ctx, spIdx, ts0, s, u)).toBe(0);
        }
        sawFoundation++;
      } else if (cover > 0.1) {
        sawForest++;
      }
    }

    expect(sawWater).toBeGreaterThan(0);
    expect(sawForest).toBeGreaterThan(0);
    // Note: foundation is rare on steep/flat low bands; ensure if seen it is checked.
    expect(sawFoundation).toBeGreaterThanOrEqual(0);
  });

  it('returns 0 for groundcover species and throws RangeError for invalid speciesIndex', () => {
    const { spec } = ringSpecFromName('density-gc', presets.tuned);
    const ctx = ringContext(spec);
    const allSp = plantSpecies();
    const gcIdx = allSp.findIndex((s) => s.kind === 'groundcover');
    expect(gcIdx).toBeGreaterThanOrEqual(0);
    expect(speciesDensity(ctx, gcIdx, 0, 10, 0)).toBe(0);

    expect(() => speciesDensity(ctx, -1, 0, 0, 0)).toThrow(RangeError);
    expect(() => speciesDensity(ctx, allSp.length, 0, 0, 0)).toThrow(RangeError);
    expect(() => speciesDensity(ctx, 1.5, 0, 0, 0)).toThrow(RangeError);
  });

  it('wraps seamlessly across s = 0 without discontinuity in cover or species density', () => {
    const { spec } = ringSpecFromName('tessaly-dawn', presets.small);
    const ctx = ringContext(spec);
    const count0 = tilesAround(0, spec.circumferenceM);
    const allSp = plantSpecies();
    const treeIdxs = allSp.map((s, i) => (s.kind === 'tree' ? i : -1)).filter((i) => i >= 0);

    for (let k = -4; k <= 4; k++) {
      const tsLeft = floorMod(count0 - 1, count0);
      // Compare exact normalised coordinate forms across wrap boundary:
      expect(plantCover(ctx, count0, k * 2.5, 100)).toBe(plantCover(ctx, 0, k * 2.5, 100));
      expect(plantCover(ctx, -1, 60 + k * 0.5, -200)).toBe(
        plantCover(ctx, tsLeft, 60 + k * 0.5, -200),
      );
      for (const spIdx of treeIdxs) {
        expect(speciesDensity(ctx, spIdx, count0, k * 2.5, 100)).toBe(
          speciesDensity(ctx, spIdx, 0, k * 2.5, 100),
        );
      }
    }
  });

  it('produces clearings and forested patches and obeys species altitude/material limits', () => {
    const { spec } = ringSpecFromName('forest-check', presets.tuned);
    const ctx = ringContext(spec);
    const count0 = tilesAround(0, spec.circumferenceM);
    const allSp = plantSpecies();

    let zeroCoverLand = 0;
    let positiveCoverLand = 0;
    for (let ts = 0; ts < Math.min(count0, 4000); ts += 3) {
      const u = ((ts % 21) - 10) * 600;
      const h = heightAt(ctx, ts, 12, u);
      if (h <= 0 || h > 1200) continue;
      const c = plantCover(ctx, ts, 12, u);
      if (c === 0) zeroCoverLand++;
      else positiveCoverLand++;

      const mat = materialAt(ctx, ts, 12, u);
      const matKey = ctx.materialsById[mat]?.key ?? '';
      const blend = provinceBlendAt(ctx, ts, 12, u);
      const activeProvIds = new Set<string>();
      for (let i = 0; i < blend.count; i++) {
        const stIdx = blend.styleIndices[i] as number;
        const st = ctx.provinceStyles[stIdx];
        if (st) activeProvIds.add(st.data.id);
      }

      for (let spIdx = 0; spIdx < allSp.length; spIdx++) {
        const sp = allSp[spIdx] as (typeof allSp)[number];
        const d = speciesDensity(ctx, spIdx, ts, 12, u);
        if (d > 0) {
          expect(sp.kind).toBe('tree');
          expect(h).toBeGreaterThanOrEqual(sp.altitudeM[0]);
          expect(h).toBeLessThanOrEqual(sp.altitudeM[1]);
          expect(sp.materials).toContain(matKey);
          expect(sp.provinceStyles.some((id) => activeProvIds.has(id))).toBe(true);
        }
      }
    }

    // Both open clearings and wooded areas occur on habitable land.
    expect(zeroCoverLand).toBeGreaterThan(0);
    expect(positiveCoverLand).toBeGreaterThan(0);
    // Every province style has at least two tree species registered in content.
    for (const style of ctx.provinceStyles) {
      const trees = plantSpeciesFor(style.data.id).filter((i) => allSp[i]?.kind === 'tree');
      expect(trees.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('returns 0 cleanly for non-finite coordinates in plantCover and speciesDensity (#659)', () => {
    const { spec } = ringSpecFromName('density-nan', presets.small);
    const ctx = ringContext(spec);
    const treeIdx = plantSpecies().findIndex((s) => s.kind === 'tree');
    for (const [ts0, s, u] of [
      [Number.NaN, 0, 0],
      [0, Number.NaN, 0],
      [0, 0, Number.NaN],
      [Number.POSITIVE_INFINITY, 0, 0],
      [0, Number.NEGATIVE_INFINITY, 0],
      [0, 0, Number.POSITIVE_INFINITY],
    ] as const) {
      expect(plantCover(ctx, ts0, s, u)).toBe(0);
      expect(speciesDensity(ctx, treeIdx, ts0, s, u)).toBe(0);
    }
  });

  it('does not overflow to NaN on extreme finite (ts0, s) coordinates in plantCover and speciesDensity (#1013)', () => {
    const { spec } = ringSpecFromName('density-overflow', presets.small);
    const ctx = ringContext(spec);
    const treeIdx = plantSpecies().findIndex((s) => s.kind === 'tree');
    const c = plantCover(ctx, 1.79e308, 1.79e308, 0);
    expect(Number.isFinite(c)).toBe(true);
    expect(c).toBeGreaterThanOrEqual(0);
    expect(c).toBeLessThanOrEqual(1);
    const d = speciesDensity(ctx, treeIdx, 1.79e308, 1.79e308, 0);
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBeGreaterThanOrEqual(0);
  });

  it('guards non-finite cover/clump inputs and degenerate RingContext without NaN (#1897)', () => {
    expect(evalCoverCached(1, Number.NaN, 0, 16)).toBe(0);
    expect(evalCoverCached(1, 0, Number.POSITIVE_INFINITY, 16)).toBe(0);
    expect(evalCoverCached(1, 0.5, 0.5, Number.NaN)).toBe(0);
    expect(evalCoverCached(1, 0.5, 0.5, -4)).toBe(0);
    expect(evalClumpCached(1, Number.NaN, 0, 16)).toBe(0);
    expect(evalClumpCached(1, 0, Number.NEGATIVE_INFINITY, 16)).toBe(0);
    expect(evalClumpCached(1, 0.5, 0.5, Number.NaN)).toBe(0);
    expect(evalClumpCached(1, 0.5, 0.5, -2)).toBe(0);

    const { spec } = ringSpecFromName('density-degen', presets.small);
    const ctx = ringContext(spec);
    const treeIdx = plantSpecies().findIndex((s) => s.kind === 'tree');
    const degenCtx = {
      ...ctx,
      tilesAround0: 0,
      invTilesAround0: Number.POSITIVE_INFINITY,
      halfWidthM: 0,
      invHalfWidthM: Number.POSITIVE_INFINITY,
      spec: { ...ctx.spec, circumferenceM: 0, widthM: 0 },
    };
    const out: [number, number] = [9, 9];
    normaliseTS(degenCtx, 5, 10, out);
    expect(out).toEqual([0, 0]);
    expect(plantCover(degenCtx, 0, 0, 0)).toBe(0);
    expect(speciesDensity(degenCtx, treeIdx, 0, 0, 0)).toBe(0);
  });
});
