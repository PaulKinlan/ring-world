// Tests for generated ring survival profiles, sector danger rating, golden fingerprints,
// and the Rule-9 < 2 us/call microbench (docs/tasks/worldgen-survival-profile.md).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Condition, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/survival-profile.json' with { type: 'json' };
import { goldenSurvivalCases } from './golden-cases.ts';
import { createSectorDanger, sectorDangerAt, survivalProfileOf } from './profile.ts';

function cloneWithCondition(spec: RingSpec, condition: Condition): RingSpec {
  return { ...structuredClone(spec), condition };
}

describe('survivalProfileOf (design 75 section 5)', () => {
  it('computes finite deterministic profiles for all five golden ring presets', () => {
    for (const name of Object.keys(presets).sort()) {
      const spec = ringSpecFromName(`golden-${name}`, presets[name]).spec;
      const a = survivalProfileOf(spec);
      const b = survivalProfileOf(ringSpecFromName(`golden-${name}`, presets[name]).spec);
      expect(a).toEqual(b);
      expect(a.waterRate).toBeGreaterThan(0);
      expect(a.foodRate).toBeGreaterThan(0);
      expect(a.coldNightDropC).toBeGreaterThan(0);
      expect(Number.isFinite(a.heatBiasC)).toBe(true);
      expect(a.airlessSectorShare).toBeGreaterThanOrEqual(0);
      expect(a.airlessSectorShare).toBeLessThanOrEqual(1);
      expect(a.salvageRichness).toBeGreaterThan(0);
      expect(a.lifeRichness).toBeGreaterThan(0);
    }
  });

  it('makes pristine rings strictly gentler than wrecked rings on every rate', () => {
    for (const name of Object.keys(presets).sort()) {
      const base = ringSpecFromName(`survival-order-${name}`, presets[name]).spec;
      const pristine = survivalProfileOf(cloneWithCondition(base, 'pristine'));
      const weathered = survivalProfileOf(cloneWithCondition(base, 'weathered'));
      const failing = survivalProfileOf(cloneWithCondition(base, 'failing'));
      const wrecked = survivalProfileOf(cloneWithCondition(base, 'wrecked'));

      expect(pristine.waterRate, `${name} waterRate`).toBeLessThan(wrecked.waterRate);
      expect(pristine.foodRate, `${name} foodRate`).toBeLessThan(wrecked.foodRate);
      expect(pristine.coldNightDropC, `${name} coldNightDropC`).toBeLessThan(
        wrecked.coldNightDropC,
      );
      expect(pristine.airlessSectorShare, `${name} airlessSectorShare`).toBeLessThan(
        wrecked.airlessSectorShare,
      );
      expect(pristine.lifeRichness, `${name} lifeRichness`).toBeGreaterThan(wrecked.lifeRichness);

      expect(weathered.waterRate).toBeLessThan(wrecked.waterRate);
      expect(failing.salvageRichness).toBeGreaterThan(1);
      expect(pristine.salvageRichness).toBeLessThan(failing.salvageRichness);
    }
  });

  it('gives the failing first ring salvageRichness strictly above 1', () => {
    const firstRing = cloneWithCondition(
      ringSpecFromName('first-ring', presets.tuned).spec,
      'failing',
    );
    const p = survivalProfileOf(firstRing);
    expect(p.salvageRichness).toBeGreaterThan(1);
    expect(p.airlessSectorShare).toBeGreaterThan(0);
  });

  it('reflects light-scheme day lengths and dry climates without ringClass switches', () => {
    const greatBase = ringSpecFromName('long-day', {
      ...presets.great,
      dayLengthS: 9.1 * 86_400,
    }).spec;
    const smallBase = ringSpecFromName('short-day', {
      ...presets.small,
      dayLengthS: 4_500,
    }).spec;
    const sharedAtmo = { ...greatBase.atmosphere, density: 1 };
    const greatWeathered = survivalProfileOf({
      ...cloneWithCondition(greatBase, 'weathered'),
      atmosphere: sharedAtmo,
    });
    const smallWeathered = survivalProfileOf({
      ...cloneWithCondition(smallBase, 'weathered'),
      atmosphere: sharedAtmo,
    });
    expect(greatWeathered.coldNightDropC).toBeGreaterThan(smallWeathered.coldNightDropC);

    const lush = survivalProfileOf({
      ...structuredClone(ringSpecFromName('climate-wet', presets.tuned).spec),
      condition: 'weathered',
      oceanFraction: 0.75,
    });
    const dry = survivalProfileOf({
      ...structuredClone(ringSpecFromName('climate-dry', presets.tuned).spec),
      condition: 'weathered',
      oceanFraction: 0.02,
      generator: 'desert-dunes-v1',
    });
    expect(dry.waterRate).toBeGreaterThan(lush.waterRate);

    const deadLight = survivalProfileOf({
      ...structuredClone(ringSpecFromName('dead-lamp', presets.bishop).spec),
      condition: 'wrecked',
      light: {
        kind: 'artificial',
        artificial: { kind: 'axis-line', dayLengthS: 7200, phase: 0, condition: 0 },
      },
    });
    const liveLight = survivalProfileOf({
      ...structuredClone(ringSpecFromName('live-lamp', presets.bishop).spec),
      condition: 'wrecked',
      light: {
        kind: 'artificial',
        artificial: { kind: 'axis-line', dayLengthS: 7200, phase: 0, condition: 1 },
      },
    });
    expect(deadLight.heatBiasC).toBeLessThan(liveLight.heatBiasC);
  });
});

describe('sectorDangerAt (allocation-free sector danger rating)', () => {
  it('populates out cleanly across wrapped coordinates and flags rim thin-air and wrecked hazards', () => {
    const spec = cloneWithCondition(ringSpecFromName('danger-spec', presets.tuned).spec, 'failing');
    const out = createSectorDanger();

    const ret = sectorDangerAt(spec, 12_345, 0, out);
    expect(ret).toBe(out);
    expect([0, 1, 2, 3]).toContain(out.rating);
    expect(['dry', 'cold', 'thin-air', 'breach', 'dark', 'none']).toContain(out.cause);

    // Circumferential wrap agreement: s === s + circumferenceM.
    const a = createSectorDanger();
    const b = createSectorDanger();
    sectorDangerAt(spec, 40_000, -10_000, a);
    sectorDangerAt(spec, 40_000 + spec.circumferenceM, -10_000, b);
    expect(a).toEqual(b);

    // High rim edge on a low-density atmosphere triggers thin-air hazard.
    const thinSpec: RingSpec = {
      ...cloneWithCondition(spec, 'weathered'),
      atmosphere: { ...spec.atmosphere, density: 0.4 },
    };
    sectorDangerAt(thinSpec, 50_000, thinSpec.widthM * 0.49, out);
    expect(out.rating).toBeGreaterThanOrEqual(2);
    expect(out.cause).toBe('thin-air');

    // Invalid inputs fail loudly.
    expect(() => sectorDangerAt(spec, Number.NaN, 0, out)).toThrow(RangeError);
    expect(() => sectorDangerAt(spec, 0, 0, null as never)).toThrow(RangeError);
  });

  it('meets Rule-9 <= 10x CPU budget for 4,000 sectorDangerAt calls (< 2 us/call real budget)', async () => {
    const spec = cloneWithCondition(
      ringSpecFromName('danger-bench', presets.tuned).spec,
      'failing',
    );
    const out = createSectorDanger();
    // Prime cache before timing steady-state per-sector evaluation.
    sectorDangerAt(spec, 0, 0, out);

    const N = 4000;
    const budget = await measureBudget(
      () => {
        let sum = 0;
        for (let i = 0; i < N; i++) {
          const s = (i * 19_301) % spec.circumferenceM;
          const u = (((i % 17) - 8) / 8) * (spec.widthM * 0.45);
          sectorDangerAt(spec, s, u, out);
          sum += out.rating;
        }
        return sum;
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    const usPerCall = (budget.normalisedMs * 1000) / N;
    console.log(
      `[survival-profile] sectorDangerAt ${N} calls: ${budget.normalisedMs.toFixed(3)} ms (${usPerCall.toFixed(3)} us/call, runner=${budget.runnerFactor.toFixed(2)})`,
    );
    // Real budget: < 2 us/call (8.0 ms for 4,000 calls); Rule-9 CI guard 10x (80 ms).
    expect(budget.normalisedMs).toBeLessThan(80);
  });
});

describe('survival-profile golden fingerprints (Node)', () => {
  it('match golden/1-dev/survival-profile.json', () => {
    const now = goldenSurvivalCases();
    if (process.env.GOLDEN_UPDATE) {
      const target = fileURLToPath(
        new URL('../../golden/1-dev/survival-profile.json', import.meta.url),
      );
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(now).toEqual(golden);
  });
});
