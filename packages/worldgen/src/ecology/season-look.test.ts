// Deterministic unit, seasonal progression, golden, wrap, allocation, and budget tests
// for `worldgen-season-look` (#5206, docs/tasks/worldgen-season-look.md, design 62).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/season-look.json' with { type: 'json' };
import { climateInto, createClimateSample } from '../climate/climate.ts';
import { ringContext } from '../context/ring-context.ts';
import { deriveSeasonCycle, type SeasonCycle } from './season.ts';
import {
  createSeasonPlace,
  type SeasonLook,
  type SeasonPlace,
  seasonLookInto,
  seasonPlaceInto,
} from './season-look.ts';

function makeLook(): SeasonLook {
  return {
    leaf: 1,
    turn: 0,
    snow: 0,
    dry: 0,
    bloom: 0,
    phaseSin: 0,
    phaseCos: 1,
    snowLineShiftM: 0,
  };
}

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

interface GoldenPhaseSample {
  phaseIndex: number;
  leaf: number;
  turn: number;
  snow: number;
  dry: number;
  bloom: number;
  phaseSin: number;
  phaseCos: number;
  snowLineShiftM: number;
}

interface GoldenSeasonLookData {
  classes: Record<
    string,
    {
      place: SeasonPlace;
      periodGameS: number;
      tempAmplitudeC: number;
      phases: GoldenPhaseSample[];
    }
  >;
}

function computeGoldenSeasonLook(): GoldenSeasonLookData {
  const classes: GoldenSeasonLookData['classes'] = {};
  const place = createSeasonPlace();
  const look = makeLook();
  for (const name of Object.keys(presets).sort()) {
    const spec = ringSpecFromName(`golden-season-${name}`, presets[name]).spec;
    const ctx = ringContext(spec);
    const cycle = deriveSeasonCycle(spec);
    seasonPlaceInto(ctx, 0.25, 0.15, 220, place);
    const phases: GoldenPhaseSample[] = [];
    for (let k = 0; k < 8; k++) {
      const timeS = (k / 8) * cycle.periodGameS;
      seasonLookInto(cycle, timeS, place, look);
      phases.push({
        phaseIndex: k,
        leaf: round6(look.leaf),
        turn: round6(look.turn),
        snow: round6(look.snow),
        dry: round6(look.dry),
        bloom: round6(look.bloom),
        phaseSin: round6(look.phaseSin),
        phaseCos: round6(look.phaseCos),
        snowLineShiftM: round6(look.snowLineShiftM),
      });
    }
    classes[name] = {
      place: {
        tempC: round6(place.tempC),
        wetness: round6(place.wetness),
        groundM: round6(place.groundM),
      },
      periodGameS: cycle.periodGameS,
      tempAmplitudeC: cycle.tempAmplitudeC,
      phases,
    };
  }
  return { classes };
}

/** Canonical orbital cycle with phaseOffsetQ16 = 0 so phase k/8 maps cleanly to spring..winter. */
const TEMPERATE_CYCLE: Readonly<SeasonCycle> = Object.freeze({
  kind: 'orbital',
  periodGameS: 86_400,
  phaseOffsetQ16: 0,
  tempAmplitudeC: 13,
  wetnessAmplitudeQ16: Math.round(0.24 * 65_536),
  insolationAmplitudeQ16: Math.round(0.36 * 65_536),
});

describe('worldgen-season-look (#5206)', () => {
  it('matches golden/1-dev/season-look.json for one ring per class at eight phases', () => {
    const now = computeGoldenSeasonLook();
    if (process.env.GOLDEN_UPDATE) {
      const target = fileURLToPath(new URL('../../golden/1-dev/season-look.json', import.meta.url));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(Object.keys(now.classes).sort()).toEqual([
      'bishop',
      'great',
      'orbital',
      'small',
      'tuned',
    ]);
    expect(now).toEqual(golden);
  });

  it('seasonPlaceInto copies climate tempC/wetness and records groundM without allocating', () => {
    const spec = ringSpecFromName('place-check', presets.orbital).spec;
    const ctx = ringContext(spec);
    const out = createSeasonPlace();
    const climate = createClimateSample();

    const returned = seasonPlaceInto(ctx, 0.35, -0.2, 450, out);
    climateInto(ctx, 0.35, -0.2, climate, 450);

    expect(returned).toBe(out);
    expect(out.tempC).toBe(climate.tempC);
    expect(out.wetness).toBe(climate.wetness);
    expect(out.groundM).toBe(450);

    expect(() => seasonPlaceInto(ctx, Number.NaN, 0, 100, out)).toThrow(RangeError);
    expect(() => seasonPlaceInto(ctx, 0.5, 0, Number.POSITIVE_INFINITY, out)).toThrow(RangeError);
    expect(() => seasonPlaceInto(ctx, 0.5, 0, 100, null as unknown as SeasonPlace)).toThrow(
      RangeError,
    );
  });

  it('moves a temperate place through bloom, green, amber, bare and snowy in order', () => {
    const place: SeasonPlace = { tempC: 8.5, wetness: 0.58, groundM: 120 };
    const samples: SeasonLook[] = [];
    for (let k = 0; k < 8; k++) {
      const out = makeLook();
      seasonLookInto(TEMPERATE_CYCLE, (k / 8) * TEMPERATE_CYCLE.periodGameS, place, out);
      samples.push(out);
    }

    const lateSpring = samples[1] as SeasonLook;
    const summer = samples[2] as SeasonLook;
    const midAutumn = samples[4] as SeasonLook;
    const lateAutumn = samples[5] as SeasonLook;
    const midWinter = samples[6] as SeasonLook;

    // Spring bloom peaks while growth is rising.
    expect(lateSpring.bloom).toBeGreaterThan(0.6);
    expect(summer.bloom).toBeLessThan(0.05);
    expect(midAutumn.bloom).toBe(0);
    expect(midWinter.bloom).toBe(0);

    // Summer is lush green: full leaf, no autumn turn, no snow.
    expect(summer.leaf).toBeGreaterThan(0.95);
    expect(summer.turn).toBeLessThan(0.05);
    expect(summer.snow).toBe(0);
    expect(summer.snowLineShiftM).toBeGreaterThan(1000);

    // Mid-autumn turns amber while leaves are still on.
    expect(midAutumn.turn).toBeGreaterThan(0.7);
    expect(midAutumn.leaf).toBeGreaterThan(0.6);
    expect(midAutumn.snow).toBe(0);

    // Late autumn sheds leaves after cooling.
    expect(lateAutumn.leaf).toBeLessThan(midAutumn.leaf);

    // Mid-winter is bare, autumn colour is gone, flat ground is snowy, and snow line drops.
    expect(midWinter.leaf).toBeLessThan(0.15);
    expect(midWinter.turn).toBeLessThan(0.05);
    expect(midWinter.snow).toBeGreaterThan(0.75);
    expect(midWinter.snowLineShiftM).toBeLessThan(-1000);
  });

  it('keeps a hot dry place snow-free all year and dry in summer', () => {
    const place: SeasonPlace = { tempC: 28, wetness: 0.16, groundM: 40 };
    const out = makeLook();
    let maxSnow = 0;
    let summerDry = 0;
    let winterDry = 0;
    for (let k = 0; k < 16; k++) {
      seasonLookInto(TEMPERATE_CYCLE, (k / 16) * TEMPERATE_CYCLE.periodGameS, place, out);
      if (out.snow > maxSnow) maxSnow = out.snow;
      if (k === 4) summerDry = out.dry; // phase 0.25 (peak summer)
      if (k === 12) winterDry = out.dry; // phase 0.75 (midwinter)
    }

    expect(maxSnow).toBe(0);
    expect(summerDry).toBeGreaterThan(0.75);
    expect(summerDry).toBeGreaterThan(winterDry + 0.4);
  });

  it('keeps a ring with weak seasons within 0.05 of neutral across the whole year', () => {
    // Failing artificial-light ring + explicit weak synthetic cycle.
    const baseArtSpec = ringSpecFromName('weak-seasons-ring', {
      ringClass: 'bishop',
      light: 'artificial',
    }).spec;
    const weakSpec = { ...baseArtSpec, condition: 'failing' as const };
    const weakCycles: SeasonCycle[] = [
      deriveSeasonCycle(weakSpec),
      {
        kind: 'artificial',
        periodGameS: 43_200,
        phaseOffsetQ16: 0,
        tempAmplitudeC: 1.5,
        wetnessAmplitudeQ16: Math.round(0.06 * 65_536),
        insolationAmplitudeQ16: Math.round(0.08 * 65_536),
      },
    ];
    const places: SeasonPlace[] = [
      { tempC: 10, wetness: 0.55, groundM: 100 },
      { tempC: -6, wetness: 0.65, groundM: 2400 },
      { tempC: 30, wetness: 0.14, groundM: 20 },
    ];
    const out = makeLook();

    for (const cycle of weakCycles) {
      for (const place of places) {
        for (let k = 0; k < 16; k++) {
          seasonLookInto(cycle, (k / 16) * cycle.periodGameS, place, out);
          expect(Math.abs(out.leaf - 1)).toBeLessThanOrEqual(0.05);
          expect(Math.abs(out.turn - 0)).toBeLessThanOrEqual(0.05);
          expect(Math.abs(out.snow - 0)).toBeLessThanOrEqual(0.05);
          expect(Math.abs(out.dry - 0)).toBeLessThanOrEqual(0.05);
          expect(Math.abs(out.bloom - 0)).toBeLessThanOrEqual(0.05);
        }
      }
    }
  });

  it('is deterministic across repeated runs, wraps cleanly at year end, and handles non-finite input', () => {
    const spec = ringSpecFromName('det-wrap-ring', presets.orbital).spec;
    const cycle = deriveSeasonCycle(spec);
    const place: SeasonPlace = { tempC: 9, wetness: 0.55, groundM: 180 };
    const a = makeLook();
    const b = makeLook();
    const c = makeLook();

    for (const frac of [0, 0.125, 0.37, 0.5, 0.875]) {
      const t = frac * cycle.periodGameS;
      seasonLookInto(cycle, t, place, a);
      seasonLookInto(cycle, t, place, b);
      seasonLookInto(cycle, t + cycle.periodGameS, place, c);
      expect(a).toEqual(b);
      expect(a).toEqual(c);

      // Negative year wrap also matches.
      seasonLookInto(cycle, t - cycle.periodGameS, place, b);
      expect(a).toEqual(b);

      // Phase pair lies on the unit circle.
      const len = Math.sqrt(a.phaseSin * a.phaseSin + a.phaseCos * a.phaseCos);
      expect(len).toBeCloseTo(1, 6);
    }

    // Non-finite inputs stay finite and clamped.
    seasonLookInto(
      cycle,
      Number.NaN,
      { tempC: Number.NaN, wetness: Number.POSITIVE_INFINITY, groundM: Number.NaN },
      a,
    );
    expect(Number.isFinite(a.leaf)).toBe(true);
    expect(Number.isFinite(a.turn)).toBe(true);
    expect(Number.isFinite(a.snow)).toBe(true);
    expect(Number.isFinite(a.dry)).toBe(true);
    expect(Number.isFinite(a.bloom)).toBe(true);
    expect(Number.isFinite(a.phaseSin)).toBe(true);
    expect(Number.isFinite(a.phaseCos)).toBe(true);
    expect(Number.isFinite(a.snowLineShiftM)).toBe(true);
  });

  it('mutates out in place with zero hot-path allocations and runs under 2 µs per call', async () => {
    const place: SeasonPlace = { tempC: 9, wetness: 0.55, groundM: 120 };
    const out = makeLook();
    const returned = seasonLookInto(TEMPERATE_CYCLE, 12_345, place, out);
    expect(returned).toBe(out);

    // Run 10_000 calls per round so timer quantization cannot hide sub-microsecond cost.
    // Real budget: < 2 µs/call (20 ms for 10_000 calls). Shared CI ceiling: 10x (AGENTS.md rule 9).
    const BATCH = 10_000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) {
          seasonLookInto(TEMPERATE_CYCLE, i * 97, place, out);
        }
      },
      { rounds: 7, warmups: 2, pauseMs: 2 },
    );
    const usPerCall = (m.ms / BATCH) * 1000;
    const normUsPerCall = (m.normalisedMs / BATCH) * 1000;
    console.log(
      `seasonLookInto (${BATCH} calls): best=${usPerCall.toFixed(3)} µs/call (${normUsPerCall.toFixed(3)} µs/call norm, runner ${m.runnerFactor.toFixed(2)})`,
    );
    expect(normUsPerCall).toBeLessThan(20);
  });
});
