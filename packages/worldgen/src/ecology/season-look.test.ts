// Season look at a place and time (design 62, #5206). `GOLDEN_UPDATE=1` rewrites
// golden/1-dev/season-look.json; any change there changes how every ring looks through the
// year and needs a reason in the PR.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSeasonLook, NEUTRAL_SEASON_LOOK, type SeasonLook } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/season-look.json' with { type: 'json' };
import { ringContext } from '../context/ring-context.ts';
import { deriveSeasonCycle, type SeasonCycle } from './season.ts';
import {
  createSeasonPlace,
  type SeasonPlace,
  seasonLookInto,
  seasonPhaseTurns,
  seasonPlaceInto,
} from './season-look.ts';

const FIELDS = [
  'leaf',
  'turn',
  'snow',
  'dry',
  'bloom',
  'phaseSin',
  'phaseCos',
  'snowLineShiftM',
] as const;

/** A strong orbital year, for rule tests that should not depend on any seed. */
const STRONG: SeasonCycle = {
  kind: 'orbital',
  periodGameS: 100_000,
  phaseOffsetQ16: 0,
  tempAmplitudeC: 12,
  wetnessAmplitudeQ16: 0.2 * 65_536,
  insolationAmplitudeQ16: 0.3 * 65_536,
};
/** Time at a phase (turns) of a cycle with no phase offset. */
const at = (cycle: SeasonCycle, turns: number): number => turns * cycle.periodGameS;
const place = (tempC: number, wetness: number, groundM = 0): SeasonPlace => ({
  tempC,
  wetness,
  groundM,
});
const look = (cycle: SeasonCycle, turns: number, p: SeasonPlace): SeasonLook =>
  seasonLookInto(cycle, at(cycle, turns), p, createSeasonLook());

function goldenCases(): Record<string, Record<string, number[]>> {
  const out: Record<string, Record<string, number[]>> = {};
  for (const name of Object.keys(presets).sort()) {
    const spec = ringSpecFromName(`golden-${name}`, presets[name] ?? {}).spec;
    const ctx = ringContext(spec);
    const cycle = deriveSeasonCycle(spec);
    const p = seasonPlaceInto(ctx, 0.3, 0.1, 400, createSeasonPlace());
    const l = createSeasonLook();
    const rows: Record<string, number[]> = { place: [p.tempC, p.wetness].map(round) };
    const offset = cycle.phaseOffsetQ16 / 65_536;
    for (let k = 0; k < 8; k++) {
      // Eight phases of the year, starting at spring rising.
      const turns = (k / 8 - offset + 1) % 1;
      seasonLookInto(cycle, turns * cycle.periodGameS, p, l);
      rows[`phase${k}`] = FIELDS.map((f) => round(l[f]));
    }
    out[name] = rows;
  }
  return out;
}
function round(v: number): number {
  return Math.round(v * 1e6) / 1e6 + 0; // + 0 turns -0 into 0 for JSON
}

describe('season look (design 62)', () => {
  it('matches golden values for one ring per class at eight phases', () => {
    const now = goldenCases();
    if (process.env.GOLDEN_UPDATE) {
      const target = fileURLToPath(new URL('../../golden/1-dev/season-look.json', import.meta.url));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(now).toEqual(golden);
  });

  it('takes a temperate place through green, amber, bare and snowy in order', () => {
    const p = place(4, 0.6);
    const spring = look(STRONG, 0.1, p);
    const summer = look(STRONG, 0.3, p);
    const autumn = look(STRONG, 0.55, p);
    const winter = look(STRONG, 0.75, p);
    expect(summer.leaf).toBeGreaterThan(0.95);
    expect(summer.turn).toBeLessThan(0.05);
    expect(summer.snow).toBe(0);
    expect(spring.bloom).toBeGreaterThan(0.5);
    expect(autumn.turn).toBeGreaterThan(0.5);
    expect(autumn.leaf).toBeGreaterThan(0.5);
    expect(winter.leaf).toBeLessThan(0.1);
    expect(winter.snow).toBeGreaterThan(0.5);
    expect(winter.snowLineShiftM).toBeLessThan(-1000);
    expect(summer.snowLineShiftM).toBeGreaterThan(1000);

    // In order through the year: first full turn, then bare, then snow.
    const firstAbove = (pick: (l: SeasonLook) => number, v: number): number => {
      for (let i = 0; i < 400; i++) {
        const t = 0.25 + i / 800; // summer peak onwards, half a year
        if (pick(look(STRONG, t, p)) > v) return t;
      }
      return Number.POSITIVE_INFINITY;
    };
    const turned = firstAbove((l) => l.turn, 0.5);
    const bare = firstAbove((l) => 1 - l.leaf, 0.9);
    const snowy = firstAbove((l) => l.snow, 0.5);
    expect(turned).toBeLessThan(bare);
    expect(bare).toBeLessThan(Number.POSITIVE_INFINITY);
    expect(snowy).toBeLessThan(Number.POSITIVE_INFINITY);
    expect(turned).toBeLessThan(snowy);
  });

  it('brings leaves back green in spring', () => {
    const p = place(4, 0.6);
    const late = look(STRONG, 0.05, p);
    expect(late.turn).toBeLessThan(0.05);
    expect(look(STRONG, 0.15, p).leaf).toBeGreaterThan(0.9);
  });

  it('never snows on a hot dry place, and dries it in summer', () => {
    const p = place(27, 0.15);
    let maxSnow = 0;
    for (let i = 0; i < 64; i++) maxSnow = Math.max(maxSnow, look(STRONG, i / 64, p).snow);
    expect(maxSnow).toBe(0);
    expect(look(STRONG, 0.25, p).dry).toBeGreaterThan(0.6);
    expect(look(STRONG, 0.75, p).dry).toBeLessThan(look(STRONG, 0.25, p).dry);
  });

  it('keeps a hot wet place in leaf all year (tropics)', () => {
    const p = place(28, 0.7);
    for (let i = 0; i < 64; i++) {
      const l = look(STRONG, i / 64, p);
      expect(l.leaf).toBeGreaterThan(0.95);
      expect(l.turn).toBeLessThan(0.05);
      expect(l.dry).toBeLessThan(0.05);
    }
  });

  it('stays within 0.05 of neutral on rings with weak seasons', () => {
    const weak = [1, 2.5, 3.5, 4].map((tempAmplitudeC) => ({ ...STRONG, tempAmplitudeC }));
    // Real weak rings too: every artificial-light ring among a spread of seeds.
    for (let i = 0; i < 40; i++) {
      const spec = ringSpecFromName(`weak-${i}`, {}).spec;
      const cycle = deriveSeasonCycle(spec);
      if (cycle.kind === 'artificial') weak.push(cycle);
    }
    expect(weak.length).toBeGreaterThan(4);
    for (const cycle of weak) {
      for (const p of [place(14, 0.5), place(10, 0.3), place(18, 0.6)]) {
        for (let i = 0; i < 32; i++) {
          const l = seasonLookInto(cycle, (i / 32) * cycle.periodGameS, p, createSeasonLook());
          for (const f of ['leaf', 'turn', 'snow', 'dry', 'bloom'] as const) {
            expect(
              Math.abs(l[f] - NEUTRAL_SEASON_LOOK[f]),
              `${f} amp ${cycle.tempAmplitudeC}`,
            ).toBeLessThan(0.05);
          }
          // The snow line still moves a little (cooling over the lapse rate), but not far.
          expect(Math.abs(l.snowLineShiftM)).toBeLessThan(700);
        }
      }
    }
  });

  it('is the same in two runs, wraps at the end of the year, and keeps the phase on the circle', () => {
    const spec = ringSpecFromName('amber-hollow', {}).spec;
    const cycle = deriveSeasonCycle(spec);
    const p = seasonPlaceInto(ringContext(spec), 0.42, -0.2, 120, createSeasonPlace());
    for (let i = 0; i < 16; i++) {
      const t = 1234.5 + i * 7919.25;
      const a = seasonLookInto(cycle, t, p, createSeasonLook());
      const b = seasonLookInto(cycle, t, p, createSeasonLook());
      const c = seasonLookInto(cycle, t + 3 * cycle.periodGameS, p, createSeasonLook());
      expect(b).toEqual(a);
      for (const f of FIELDS) expect(c[f]).toBeCloseTo(a[f], 6);
      expect(Math.hypot(a.phaseSin, a.phaseCos)).toBeCloseTo(1, 9);
    }
    expect(seasonPhaseTurns(cycle, cycle.periodGameS * 5)).toBeCloseTo(
      cycle.phaseOffsetQ16 / 65_536,
      9,
    );
  });

  it('is smooth: no jump between nearby times', () => {
    const p = place(4, 0.6);
    let prev = look(STRONG, 0, p);
    for (let i = 1; i <= 2000; i++) {
      const l = look(STRONG, i / 2000, p);
      for (const f of ['leaf', 'turn', 'snow', 'dry', 'bloom'] as const) {
        expect(Math.abs(l[f] - prev[f]), `${f} at ${i}`).toBeLessThan(0.03);
      }
      prev = l;
    }
  });

  it('survives bad input with a sanitised look', () => {
    const l = seasonLookInto(
      { ...STRONG, periodGameS: Number.NaN, tempAmplitudeC: Number.NaN },
      Number.NaN,
      place(Number.NaN, Number.NaN, Number.NaN),
      createSeasonLook(),
    );
    for (const f of FIELDS) expect(Number.isFinite(l[f]), f).toBe(true);
  });

  it('reads the place from the climate, colder higher up', () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', {}).spec);
    const low = seasonPlaceInto(ctx, 0.3, 0.1, 0, createSeasonPlace());
    const high = seasonPlaceInto(ctx, 0.3, 0.1, 3000, createSeasonPlace());
    expect(high.tempC).toBeLessThan(low.tempC - 10);
    expect(high.groundM).toBe(3000);
    expect(low.wetness).toBeGreaterThan(0);
    expect(low.wetness).toBeLessThan(1);
  });

  it('allocates nothing and runs in under 2 µs a call', async () => {
    const cycle = deriveSeasonCycle(ringSpecFromName('amber-hollow', {}).spec);
    const p = place(6, 0.5);
    const out = createSeasonLook();
    const N = 20_000;
    const m = await measureBudget(
      () => {
        let acc = 0;
        for (let i = 0; i < N; i++) acc += seasonLookInto(cycle, i * 13.7, p, out).leaf;
        return acc;
      },
      { rounds: 5, warmups: 1 },
    );
    const perCallUs = (m.normalisedMs * 1000) / N;
    console.log(
      `[season-look] ${perCallUs.toFixed(3)} µs a call (runner ${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 2 µs a call (design 62 task file); rule 9 guard at 10x.
    expect(perCallUs).toBeLessThan(20);
    // Same object back every time: nothing new is made per call.
    expect(seasonLookInto(cycle, 5, p, out)).toBe(out);
  });
});
