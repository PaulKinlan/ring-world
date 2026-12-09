import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import {
  climateAt,
  climateInto,
  createClimateSample,
  LAND_MOISTURE_FLOOR,
  LAPSE_C_PER_M,
  MAX_RAIN_MM,
  MIN_RAIN_MM,
  marchAcross,
  marchRow,
  RAINOUT_LENGTH_M,
  RECHARGE_LENGTH_M,
  ringClimate,
} from './climate.ts';

const ctxFor = (name: string, overrides = presets.small) =>
  ringContext(ringSpecFromName(name, overrides).spec);

function landRain(ctx: ReturnType<typeof ringContext>): number[] {
  const out: number[] = [];
  for (let j = 0; j < 40; j++) {
    for (let i = 0; i < 200; i++) {
      const s = (i + 0.37) / 200;
      const u = -0.7 + (1.4 * (j + 0.5)) / 40;
      const g = ringClimate(ctx);
      // Land by the climate grid's own coarse heights.
      const c = climateAt(ctx, s, u);
      const x = Math.floor(s * g.ns);
      const y = Math.round(((u + 1) / 2) * (g.nu - 1));
      if ((g.heightM[y * g.ns + x] as number) > ctx.waterLevelM) out.push(c.rainMm);
    }
  }
  return out.sort((a, b) => a - b);
}

const median = (xs: number[]) => xs[Math.floor(xs.length / 2)] as number;

describe('climate fields', () => {
  it('are deterministic and in range for every preset', () => {
    for (const [name, overrides] of Object.entries(presets)) {
      const a = ctxFor(`climate-${name}`, overrides);
      const b = ctxFor(`climate-${name}`, overrides);
      for (let k = 0; k < 200; k++) {
        const s = (k * 0.6180339887) % 1;
        const u = ((k * 0.414213562) % 2) - 1;
        const ca = climateAt(a, s, u);
        const cb = climateAt(b, s, u);
        expect(ca).toEqual(cb);
        expect(ca.rainMm).toBeGreaterThanOrEqual(MIN_RAIN_MM);
        expect(ca.rainMm).toBeLessThanOrEqual(MAX_RAIN_MM);
        expect(ca.tempC).toBeGreaterThan(-60);
        expect(ca.tempC).toBeLessThan(45);
        expect(ca.wetness).toBeGreaterThan(0);
        expect(ca.wetness).toBeLessThan(1);
      }
    }
  });

  it('wraps seamlessly at s = 0 and changes smoothly', () => {
    const ctx = ctxFor('climate-seam');
    for (const u of [-0.9, -0.3, 0, 0.5]) {
      const a = climateAt(ctx, 0, u);
      const b = climateAt(ctx, 1 - 1e-12, u);
      expect(Math.abs(a.rainMm - b.rainMm)).toBeLessThan(1e-3);
      expect(Math.abs(a.tempC - b.tempC)).toBeLessThan(1e-6);
    }
    // 100 m steps never jump.
    const step = 100 / ctx.spec.circumferenceM;
    let prev = climateAt(ctx, 0.25, 0.1);
    for (let k = 1; k < 200; k++) {
      const c = climateAt(ctx, 0.25 + k * step, 0.1);
      expect(Math.abs(c.rainMm - prev.rainMm)).toBeLessThan(5);
      expect(Math.abs(c.tempC - prev.tempC)).toBeLessThan(0.05);
      prev = c;
    }
  });

  it('cools with height at the standard lapse rate', () => {
    const ctx = ctxFor('climate-lapse');
    const lo = climateAt(ctx, 0.4, 0.2, 0);
    const hi = climateAt(ctx, 0.4, 0.2, 3000);
    expect(lo.tempC - hi.tempC).toBeCloseTo(3000 * LAPSE_C_PER_M, 9);
  });

  it('dries out downwind of the sea (continental interiors and rain shadows)', () => {
    let coast = 0;
    let coastN = 0;
    let inland = 0;
    let inlandN = 0;
    for (let r = 0; r < 6; r++) {
      const ctx = ctxFor(`climate-wind-${r}`, { ...presets.small, oceanFraction: 0.35 });
      const g = ringClimate(ctx);
      for (let j = 4; j < g.nu - 4; j++) {
        let landRun = -1;
        // Start the walk just downwind of a sea cell so runs are counted from a coast.
        for (let k = 0; k < 2 * g.ns; k++) {
          const i = g.windSign === 1 ? k % g.ns : (2 * g.ns - 1 - k) % g.ns;
          const land = (g.heightM[j * g.ns + i] as number) > ctx.waterLevelM;
          if (!land) {
            landRun = 0;
            continue;
          }
          if (landRun < 0) continue;
          landRun++;
          if (k < g.ns) continue;
          const rain = g.rain[j * g.ns + i] as number;
          if (landRun <= 2) {
            coast += rain;
            coastN++;
          } else if (landRun >= 12) {
            inland += rain;
            inlandN++;
          }
        }
      }
    }
    expect(coastN).toBeGreaterThan(50);
    expect(inlandN).toBeGreaterThan(20);
    expect(coast / coastN).toBeGreaterThan(1.3 * (inland / inlandN));
  });

  it('makes desert rings dry and water rings wet', () => {
    const dry = landRain(ctxFor('climate-dry', { ...presets.small, oceanFraction: 0.02 }));
    const wet = landRain(ctxFor('climate-wet', { ...presets.small, oceanFraction: 0.85 }));
    expect(dry.length).toBeGreaterThan(100);
    expect(wet.length).toBeGreaterThan(20);
    expect(median(dry)).toBeLessThan(300);
    expect(median(wet)).toBeGreaterThan(2 * median(dry));
  });

  it('settles to the floor on a short all-land ring whatever the start (cyclic fixed point)', () => {
    // Bishop-sized: 256 cells of 25 km, flat land all round, both wind directions.
    for (const wind of [1, -1] as const) {
      const out = new Float64Array(256);
      marchRow(
        new Float32Array(256).fill(100),
        wind,
        0,
        25_000,
        RAINOUT_LENGTH_M,
        RECHARGE_LENGTH_M,
        out,
      );
      for (const r of out) expect(r).toBeCloseTo(LAND_MOISTURE_FLOOR, 9);
    }
  });

  it('rains out within one cell on huge cells instead of carrying a wet band inland', () => {
    // Great-ring-like spacing: cells of 939,000 km, one sea cell then land.
    const cellM = 9.39e11 / 1024;
    const h = new Float32Array(1024).fill(100);
    h[10] = -100;
    const out = new Float64Array(1024);
    marchRow(h, 1, 0, cellM, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, out);
    // The first land cell's mean is barely above the floor (its wet strip is ~0.2% of it).
    expect(out[11] as number).toBeLessThan(LAND_MOISTURE_FLOOR + 0.01);
    expect(out[12] as number).toBeCloseTo(LAND_MOISTURE_FLOOR, 6);
    // With short cells the coast is wet and dries over about the rainout length.
    const fine = new Float64Array(1024);
    const hf = new Float32Array(1024).fill(100);
    for (let i = 0; i < 100; i++) hf[i] = -100;
    marchRow(hf, 1, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, fine);
    expect(fine[100] as number).toBeGreaterThan(0.9);
    // (Cell 100 also climbs off the beach, so measure from cell 101.)
    const oneLength = 101 + RAINOUT_LENGTH_M / 20_000;
    const expected = LAND_MOISTURE_FLOOR + ((fine[101] as number) - LAND_MOISTURE_FLOOR) / Math.E;
    expect(fine[oneLength] as number).toBeCloseTo(expected, 2);
  });

  it('marchRow gives mirrored results under reversed windSign on mixed sea and mountains', () => {
    const n = 128;
    const fwd = new Float32Array(n);
    const rev = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const h = i < 40 ? -200 : i === 70 ? 3200 : i < 70 ? 200 + (i - 40) * 60 : 400;
      fwd[i] = h;
      rev[n - 1 - i] = h;
    }
    const outFwd = new Float64Array(n);
    const outRev = new Float64Array(n);
    const qFwd = new Float64Array(n);
    const qRev = new Float64Array(n);
    marchRow(fwd, 1, 0, 50_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, outFwd, qFwd);
    marchRow(rev, -1, 0, 50_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, outRev, qRev);
    for (let i = 0; i < n; i++) {
      expect(outRev[n - 1 - i]).toBe(outFwd[i]);
      expect(qRev[n - 1 - i]).toBe(qFwd[i]);
    }
  });

  it('climateInto reuses its output object', () => {
    const ctx = ctxFor('climate-into');
    const out = createClimateSample();
    expect(climateInto(ctx, 0.1, 0.2, out)).toBe(out);
    expect(out).toEqual(climateAt(ctx, 0.1, 0.2));
  });

  async function bestOf(runs: number, fn: (run: number) => number, pauseMs = 100): Promise<number> {
    let best = Number.POSITIVE_INFINITY;
    for (let r = 0; r < runs; r++) {
      if (r > 0 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
      const v = fn(r);
      if (v < best) best = v;
    }
    return best;
  }

  it('builds the grid quickly (budget 20 ms per ring; fails only at 10x)', async () => {
    // Warm up the JIT across small, bishop (windSign -1), and great (1024-wide rim path),
    // then take the best of six spaced fresh builds per preset: CI runners share CPU across
    // concurrent packages, so unspaced retries land inside a single burst.
    ringClimate(ctxFor('climate-perf-warm-small', presets.small));
    ringClimate(ctxFor('climate-perf-warm-bishop', presets.bishop));
    ringClimate(ctxFor('climate-perf-warm-great', presets.great));
    const runs = 6;
    for (const [name, overrides] of Object.entries(presets)) {
      const ctxs = Array.from({ length: runs }, (_, r) =>
        ctxFor(`climate-perf-${name}-${r}`, overrides),
      );
      let size = '';
      const best = await bestOf(
        runs,
        (r) => {
          const ctx = ctxs[r] as ReturnType<typeof ringContext>;
          const t0 = performance.now();
          const g = ringClimate(ctx);
          const elapsed = performance.now() - t0;
          size = `${g.ns} x ${g.nu}`;
          return elapsed;
        },
        150,
      );
      console.log(`climate grid ${name}: ${best.toFixed(2)} ms (${size})`);
      expect(best).toBeLessThan(200);
    }
    const ctx = ctxFor('climate-perf-sample');
    ringClimate(ctx);
    const out = createClimateSample();
    const n = 100_000;
    const ns = await bestOf(3, () => {
      const t0 = performance.now();
      for (let k = 0; k < n; k++) climateInto(ctx, k / n, ((k * 7) % 200) / 100 - 1, out);
      return ((performance.now() - t0) * 1e6) / n;
    });
    // Real budget 1 µs a sample.
    console.log(`climateInto: ${ns.toFixed(0)} ns a sample`);
    expect(ns).toBeLessThan(10_000);
  });

  it('guards empty marchAcross, non-positive/non-finite step lengths, and non-finite climateInto args (#911)', () => {
    const out = new Float64Array([1, 2, 3]);
    marchAcross(new Float32Array(0), 0.5, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, out);
    expect(Array.from(out)).toEqual([1, 2, 3]);
    expect('-1' in out).toBe(false);

    const h = new Float32Array([10, 20, 30]);
    for (const bad of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => marchRow(h, 1, 0, bad, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, out)).toThrow(
        RangeError,
      );
      expect(() => marchRow(h, 1, 0, 20_000, bad, RECHARGE_LENGTH_M, out)).toThrow(RangeError);
      expect(() => marchRow(h, 1, 0, 20_000, RAINOUT_LENGTH_M, bad, out)).toThrow(RangeError);
      expect(() => marchAcross(h, 0.5, 0, bad, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, out)).toThrow(
        RangeError,
      );
    }

    const ctx = ctxFor('climate-guards');
    const sample = createClimateSample();
    expect(() => climateInto(ctx, Number.NaN, 0, sample)).toThrow(RangeError);
    expect(() => climateInto(ctx, 0.5, Number.POSITIVE_INFINITY, sample)).toThrow(RangeError);
    expect(() => climateInto(ctx, 0.5, 0, sample, Number.NaN)).toThrow(RangeError);
  });
});
