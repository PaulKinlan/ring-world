// Tests first for `worldgen-edible-life` (design 75 section 4): same seed, same answers; every ring
// with life feeds a new arrival; seas are salt; still water in hot provinces trends to `filter`.
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { createWater } from '../../water/water-at.ts';
import { generateTreeOfLife } from '../tree-of-life/assemblage.ts';
import {
  deriveEdibility,
  edibilityOf,
  MIN_ARRIVAL_SAFE_FOODS,
  ringEdibility,
} from './edibility.ts';
import { createEdibleHits, edibleNear } from './edible-near.ts';
import { classifyWater, waterSafetyAt } from './water-safety.ts';

const PRESET_NAMES = Object.keys(presets).sort();

function golden(name: string): RingSpec {
  return ringSpecFromName(`golden-${name}`, presets[name]).spec;
}

function safeIds(spec: RingSpec): string[] {
  const r = ringEdibility(spec);
  return r.arrival.speciesIds.filter((id) => {
    const e = r.bySpecies.get(id);
    return e !== undefined && e.part !== 'none' && e.risk === 0;
  });
}

describe('worldgen-edible-life', () => {
  it('gives the same answers for the same seed, from independently built specs', () => {
    for (const name of PRESET_NAMES) {
      const a = ringEdibility(golden(name));
      const b = ringEdibility(golden(name));
      expect(a).not.toBe(b); // different spec objects, no shared cache entry
      expect([...b.bySpecies]).toEqual([...a.bySpecies]);
      expect(b.arrival).toEqual(a.arrival);
    }
  });

  it('feeds every arrival: at least three safe foods in the arrival province of every ring', () => {
    const names = [
      ...PRESET_NAMES.map((n) => ({ name: `golden-${n}`, preset: n })),
      ...[
        'amber-hollow',
        'cold-meridian',
        'glass-veil',
        'ninefold',
        'saltmarch',
        'umber-reach',
      ].flatMap((name) => PRESET_NAMES.map((preset) => ({ name, preset }))),
    ];
    for (const { name, preset } of names) {
      const spec = ringSpecFromName(name, presets[preset]).spec;
      const r = ringEdibility(spec);
      expect(r.arrival.speciesIds.length, `${name}/${preset} arrival assemblage`).toBeGreaterThan(
        0,
      );
      expect(safeIds(spec).length, `${name}/${preset} safe foods`).toBeGreaterThanOrEqual(
        MIN_ARRIVAL_SAFE_FOODS,
      );
    }
  });

  it('derives edibility from traits and seed, never from names', () => {
    const spec = golden('great');
    const tree = generateTreeOfLife(spec);
    for (const sp of tree.species) {
      const e = deriveEdibility(sp, tree.biosphere.strangeness);
      // Same traits and seed, different id: same answer.
      expect(
        deriveEdibility({ ...sp, id: `renamed-${sp.id}`, nameSeed: 0 }, tree.biosphere.strangeness),
      ).toEqual(e);
      if (sp.kingdom === 'drifters' || sp.role === 'pollinator') expect(e.part).toBe('none');
      if (e.part === 'animal-product') expect(e.needsCooking).toBe(true);
      if (e.part === 'none') expect(e.food).toBe(0);
      else expect(e.food).toBeGreaterThan(0);
      expect(e.food).toBeLessThanOrEqual(1);
    }
    // Stranger rings make more of the same life risky to eat.
    const riskAt = (strangeness: number) =>
      tree.species.reduce((sum, sp) => sum + deriveEdibility(sp, strangeness).risk, 0);
    expect(riskAt(1)).toBeGreaterThan(riskAt(0));
    expect(edibilityOf(spec, 'no-such-species')).toEqual({
      part: 'none',
      food: 0,
      risk: 0,
      needsCooking: false,
    });
  });

  it('classifies seas as salt on real rings', () => {
    for (const name of ['small', 'great']) {
      const spec = golden(name);
      const ctx = ringContext(spec);
      const water = createWater(ctx);
      let seas = 0;
      for (let i = 0; i < 64 && seas < 4; i++) {
        for (const uf of [-0.9, -0.5, 0, 0.5, 0.9]) {
          const s = (i / 64) * spec.circumferenceM;
          const u = uf * ctx.halfWidthM;
          const ts0 = Math.floor(s / 64);
          if (water.waterAt(ts0, s - ts0 * 64, u).kind !== 'sea') continue;
          expect(waterSafetyAt(spec, s, u), `${name} sea at ${s},${u}`).toBe('salt');
          seas++;
        }
      }
      expect(seas, `${name} has sampled sea`).toBeGreaterThan(0);
    }
  });

  it('trends still water to filter as provinces get hotter, and keeps running water safe', () => {
    const filterShare = (tempC: number) => {
      let filter = 0;
      for (let k = 0; k < 100; k++)
        if (classifyWater('lake', tempC, 0.5, (k + 0.5) / 100) === 'filter') filter++;
      return filter / 100;
    };
    expect(filterShare(8)).toBe(0);
    expect(filterShare(18)).toBeGreaterThan(filterShare(8));
    expect(filterShare(26)).toBeGreaterThan(filterShare(18));
    expect(filterShare(34)).toBe(1);
    expect(classifyWater('river', 18, 0.5, 0.1)).toBe('safe');
    expect(classifyWater('stream', 34, 0.1, 0.1)).toBe('filter');
    expect(classifyWater('groundwater', 34, 0.1, 0.1)).toBe('safe');
    expect(classifyWater('lake', 20, 0.05, 0.9)).toBe('salt'); // dry closed basin
    expect(classifyWater('lake', 31, 0.2, 0.1)).toBe('foul');
    expect(classifyWater('none', 20, 0.5, 0.5)).toBe('foul');
    const spec = golden('small');
    expect(waterSafetyAt(spec, Number.NaN, 0)).toBe('foul');
    expect(waterSafetyAt(spec, 1234.5, 10)).toBe(
      waterSafetyAt(spec, 1234.5 + spec.circumferenceM, 10),
    );
  });

  it('lists foods near a place in reused hit objects, safest first, within the radius', () => {
    const spec = golden('tuned');
    const hits = createEdibleHits(8);
    const before = [...hits];
    const n = edibleNear(spec, 0, 0, 100, hits);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(hits.length);
    expect(new Set(hits)).toEqual(new Set(before)); // same objects, refilled in place
    const ids = hits.slice(0, n).map((h) => h.speciesId);
    expect(new Set(ids).size).toBe(n);
    for (let i = 0; i < n; i++) {
      const h = hits[i];
      expect(h?.part).not.toBe('none');
      expect(h?.distanceM).toBeLessThanOrEqual(100 + 1e-9);
      expect(h?.cover).toBeGreaterThan(0);
      if (i > 0) expect(h?.risk).toBeGreaterThanOrEqual(hits[i - 1]?.risk ?? 0);
      expect(edibilityOf(spec, h?.speciesId ?? '')).toMatchObject({ part: h?.part, risk: h?.risk });
    }
    const again = createEdibleHits(8);
    expect(edibleNear(golden('tuned'), 0, 0, 100, again)).toBe(n);
    expect(again.slice(0, n).map((h) => h.speciesId)).toEqual(ids);
    expect(edibleNear(spec, 0, 0, 100, [])).toBe(0);
    expect(edibleNear(spec, Number.NaN, 0, 100, hits)).toBe(0);
    expect(edibleNear(spec, 0, 0, 100, createEdibleHits(2))).toBeLessThanOrEqual(2);
  });

  it('stays inside the 0.1 ms budget for a 100 m radius (warm)', async () => {
    // Real budget: 0.1 ms per query (task worldgen-edible-life). Rule 9: assert under 10x.
    const BUDGET_MS = 0.1;
    const QUERIES = 200;
    const spec = golden('great');
    const hits = createEdibleHits(16);
    edibleNear(spec, 0, 0, 100, hits); // warm the province candidate cache
    let i = 0;
    const m = await measureBudget(
      () => {
        for (let q = 0; q < QUERIES; q++) edibleNear(spec, (i++ % 40) * 7, 0, 100, hits);
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    const perQuery = m.normalisedMs / QUERIES;
    console.log(
      `edibleNear(100 m): ${(perQuery * 1000).toFixed(1)} us/query (budget ${BUDGET_MS * 1000} us)`,
    );
    expect(perQuery).toBeLessThan(BUDGET_MS * 10);
  });
});
