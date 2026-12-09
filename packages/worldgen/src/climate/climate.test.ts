import { measureBudget } from '@arcward/perfkit';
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
import {
  setClimateWasmDisabledForTest,
  tryBuildClimateGridWasm,
  trySampleClimateWasm,
} from './wasm/index.ts';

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

  it('builds the grid quickly (budget 20 ms per ring; fails only at 10x)', async () => {
    // Warm up the JIT across small, bishop (windSign -1), and great (1024-wide rim path).
    ringClimate(ctxFor('climate-perf-warm-small', presets.small));
    ringClimate(ctxFor('climate-perf-warm-bishop', presets.bishop));
    ringClimate(ctxFor('climate-perf-warm-great', presets.great));
    const rounds = 5;
    const warmups = 1;
    for (const [name, overrides] of Object.entries(presets)) {
      const ctxs = Array.from({ length: rounds + warmups }, (_, r) =>
        ctxFor(`climate-perf-${name}-${r}`, overrides),
      );
      let runIdx = 0;
      let size = '';
      const m = await measureBudget(
        () => {
          const ctx = ctxs[runIdx++] as ReturnType<typeof ringContext>;
          const g = ringClimate(ctx);
          size = `${g.ns} x ${g.nu}`;
        },
        { rounds, warmups },
      );
      console.log(
        `climate grid ${name}: ${m.ms.toFixed(2)} ms (${m.normalisedMs.toFixed(2)} ms norm, runner ${m.runnerFactor.toFixed(2)}, ${size})`,
      );
      expect(m.normalisedMs).toBeLessThan(200);
    }
    const ctx = ctxFor('climate-perf-sample');
    ringClimate(ctx);
    const out = createClimateSample();
    const n = 100_000;
    const sampleM = await measureBudget(
      () => {
        for (let k = 0; k < n; k++) climateInto(ctx, k / n, ((k * 7) % 200) / 100 - 1, out);
      },
      { rounds: 3, warmups: 1 },
    );
    const ns = (sampleM.ms * 1e6) / n;
    const normNs = (sampleM.normalisedMs * 1e6) / n;
    // Real budget 1 µs a sample.
    console.log(
      `climateInto: ${ns.toFixed(0)} ns a sample (${normNs.toFixed(0)} ns norm, runner ${sampleM.runnerFactor.toFixed(2)})`,
    );
    expect(normNs).toBeLessThan(10_000);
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

  it('prevents WASM activeGridRef cross-ring aliasing, validates WASM/march bounds, and guards NaN density/condition (#1842)', () => {
    // 1. Direct tryBuildClimateGridWasm for ring B must invalidate ring A's activeGridRef cache.
    const ctxA = ctxFor('climate-alias-a', presets.small);
    const ctxB = ctxFor('climate-alias-b', presets.small);
    const gridA = ringClimate(ctxA);
    const baselineA = climateAt(ctxA, 0.37, 0.25);

    const kDummy = {
      landKeep: 0.9,
      seaKeep: 0.9,
      landMeanK: 0.95,
      seaMeanK: 0.95,
      perLength: 1,
    };
    const rebuiltB = tryBuildClimateGridWasm(ctxB, gridA.ns, gridA.nu, 1, kDummy, kDummy, 12345);
    expect(rebuiltB).not.toBeNull();
    // Sampling ctxA again must reload gridA instead of returning ctxB's overwritten linear memory.
    const afterB = climateAt(ctxA, 0.37, 0.25);
    expect(afterB).toEqual(baselineA);

    // 2. Malformed WASM build/sample inputs reject cleanly without trapping.
    expect(tryBuildClimateGridWasm(ctxA, 256, 1, 1, kDummy, kDummy, 1)).toBeNull();
    expect(tryBuildClimateGridWasm(ctxA, 12.5, 25, 1, kDummy, kDummy, 1)).toBeNull();
    const out = createClimateSample();
    expect(trySampleClimateWasm(gridA, 0, Number.NaN, 0, out)).toBe(false);
    expect(trySampleClimateWasm(gridA, Number.NaN, 0.2, 0, out)).toBe(false);
    expect(
      trySampleClimateWasm(
        { ...gridA, nu: 1, heightM: new Float32Array(gridA.ns) },
        0,
        0.2,
        0,
        out,
      ),
    ).toBe(false);
    expect(trySampleClimateWasm({ ...gridA, heightM: new Float32Array(4) }, 0, 0.2, 0, out)).toBe(
      false,
    );
    expect(
      trySampleClimateWasm({ ...gridA, noiseOctaves: { firstPeriodX: 0 } }, 0, 0.2, 0, out),
    ).toBe(false);
    expect(
      trySampleClimateWasm(
        { ...gridA, noiseOctaves: { firstPeriodX: 0x4000_0000 } },
        0,
        0.2,
        0,
        out,
      ),
    ).toBe(false);

    // 3. NaN atmosphere.density or artificial.condition must not poison seaLevelTempC to NaN.
    const baseSpec = ringSpecFromName('climate-nan-spec', presets.small).spec;
    const nanSpec = {
      ...baseSpec,
      atmosphere: { ...baseSpec.atmosphere, density: Number.NaN },
      light: {
        kind: 'artificial' as const,
        artificial: {
          kind: 'axis-line' as const,
          dayLengthS: 86_400,
          phase: 0,
          condition: Number.NaN,
        },
      },
    };
    const nanCtx = ringContext(nanSpec);
    const nanSample = climateAt(nanCtx, 0.4, 0.1);
    expect(Number.isFinite(nanSample.tempC)).toBe(true);
    expect(Number.isFinite(nanSample.rainMm)).toBe(true);
    expect(Number.isFinite(nanSample.wetness)).toBe(true);

    // 4. marchRow / marchAcross reject short output buffers and non-finite waterM / qCentre.
    const h = new Float32Array([10, 20, 30]);
    const shortOut = new Float64Array(2);
    const fullOut = new Float64Array(3);
    expect(() => marchRow(h, 1, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, shortOut)).toThrow(
      RangeError,
    );
    expect(() =>
      marchRow(h, 1, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, fullOut, shortOut),
    ).toThrow(RangeError);
    expect(() =>
      marchRow(h, 1, Number.NaN, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, fullOut),
    ).toThrow(RangeError);
    expect(() =>
      marchAcross(h, 0.5, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, shortOut),
    ).toThrow(RangeError);
    expect(() =>
      marchAcross(h, Number.NaN, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, fullOut),
    ).toThrow(RangeError);
    expect(() =>
      marchAcross(
        h,
        0.5,
        Number.POSITIVE_INFINITY,
        20_000,
        RAINOUT_LENGTH_M,
        RECHARGE_LENGTH_M,
        fullOut,
      ),
    ).toThrow(RangeError);
  });

  it('keeps valid-input climate bits unchanged on both the WASM and TypeScript paths (#1644)', () => {
    // FNV-1a over the float64 bits of grids and samples for every preset. The digest was
    // taken on main before the #1644 guards and must not move: guards only add early-outs.
    const bits = new Float64Array(1);
    const bytes = new Uint8Array(bits.buffer);
    let hash = 0x811c9dc5;
    const put = (x: number) => {
      bits[0] = x;
      for (let b = 0; b < 8; b++) hash = Math.imul(hash ^ (bytes[b] as number), 0x01000193);
    };
    for (const disabled of [false, true]) {
      setClimateWasmDisabledForTest(disabled);
      try {
        for (const [name, overrides] of Object.entries(presets)) {
          const ctx = ctxFor(`climate-pin-${name}`, overrides);
          const g = ringClimate(ctx);
          for (let i = 0; i < g.rain.length; i += 7) {
            put(g.rain[i] as number);
            put(g.heightM[i] as number);
          }
          put(g.seaLevelTempC);
          put(g.windSign);
          put(g.noiseOctaves.firstPeriodX);
          const c = createClimateSample();
          for (let k = 0; k < 256; k++) {
            const s = ((k * 0.6180339887) % 1.3) - 0.15;
            const u = ((k * 0.414213562) % 2.4) - 1.2;
            climateInto(ctx, s, u, c);
            put(c.rainMm);
            put(c.tempC);
            put(c.wetness);
            climateInto(ctx, s, u, c, (k % 50) * 37 - 300);
            put(c.rainMm);
            put(c.tempC);
            put(c.wetness);
          }
        }
      } finally {
        setClimateWasmDisabledForTest(false);
      }
    }
    const h = new Float32Array([-50, 10, 400, 1200, -5, 30, 2500, 80, -200, 15]);
    for (const ws of [1, -1] as const) {
      const out = new Float64Array(h.length);
      const q = new Float64Array(h.length);
      marchRow(h, ws, 0, 30_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, out, q);
      for (const v of out) put(v);
      for (const v of q) put(v);
      marchAcross(h, 0.7, 0, 30_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, out);
      for (const v of out) put(v);
    }
    expect((hash >>> 0).toString(16)).toBe('4e5484dc');
  });

  it('guards malformed contexts, specs, outputs and march buffers without touching valid paths (#1644)', () => {
    const ctx = ctxFor('climate-harden');
    const g = ringClimate(ctx);

    // 1. ringClimate rejects malformed contexts on a cache miss instead of building NaN grids.
    expect(() => ringClimate(null as unknown as typeof ctx)).toThrow(RangeError);
    expect(() => ringClimate({} as unknown as typeof ctx)).toThrow(RangeError);
    expect(() => ringClimate({ ...ctx, spec: null } as unknown as typeof ctx)).toThrow(RangeError);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => ringClimate({ ...ctx, waterLevelM: bad })).toThrow(RangeError);
    }
    for (const bad of [Number.NaN, Number.NEGATIVE_INFINITY, 0, -4]) {
      expect(() => ringClimate({ ...ctx, builderPeriodS: bad })).toThrow(RangeError);
    }

    // 2. A non-finite province period falls back to a 2-cell noise period and stays finite.
    const nanProv = { ...ctx, provincePeriodS: Number.NaN };
    expect(ringClimate(nanProv).noiseOctaves.firstPeriodX).toBe(2);
    const nanProvSample = climateAt(nanProv, 0.3, 0.2);
    expect(Number.isFinite(nanProvSample.rainMm)).toBe(true);
    expect(Number.isFinite(nanProvSample.tempC)).toBe(true);
    expect(Number.isFinite(nanProvSample.wetness)).toBe(true);
    // The finite-period path is untouched: same context fields give the same grid.
    expect(ringClimate({ ...ctx }).rain).toEqual(g.rain);

    // 3. Missing light / artificial / atmosphere blocks read as working light and 1 atm.
    const spec = ctx.spec;
    const tempOf = (s: unknown) => ringClimate({ ...ctx, spec: s as typeof spec }).seaLevelTempC;
    const working = {
      ...spec,
      light: {
        kind: 'artificial' as const,
        artificial: { kind: 'axis-line' as const, dayLengthS: 86_400, phase: 0, condition: 1 },
      },
    };
    expect(tempOf({ ...working, light: { kind: 'artificial' } })).toBe(tempOf(working));
    const oneAtm = { ...spec, atmosphere: { ...spec.atmosphere, density: 1 } };
    expect(tempOf({ ...spec, atmosphere: undefined })).toBe(tempOf(oneAtm));
    expect(tempOf({ ...spec, light: undefined })).toBe(
      tempOf({
        ...spec,
        light: { kind: 'orbital', orbit: { tiltRad: 0, dayLengthS: 1, phase: 0 } },
      }),
    );

    // 4. climateInto with a nullish/primitive out falls back to a fresh sample.
    const want = climateAt(ctx, 0.41, -0.3);
    for (const badOut of [null, undefined, 0]) {
      expect(
        climateInto(ctx, 0.41, -0.3, badOut as unknown as ReturnType<typeof createClimateSample>),
      ).toEqual(want);
    }
    // -0 coordinates sample exactly like +0.
    expect(climateAt(ctx, -0, -0)).toEqual(climateAt(ctx, 0, 0));

    // 5. marchRow / marchAcross reject non-typed buffers and invalid wind signs.
    const h = new Float32Array([10, 20, 30]);
    const out = new Float64Array(3);
    const asF32 = (x: unknown) => x as Float32Array;
    const asF64 = (x: unknown) => x as Float64Array;
    for (const bad of [
      null,
      undefined,
      [10, 20, 30],
      { length: 3 },
      new DataView(new ArrayBuffer(24)),
    ]) {
      expect(() =>
        marchRow(asF32(bad), 1, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, out),
      ).toThrow(RangeError);
      expect(() =>
        marchRow(h, 1, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, asF64(bad)),
      ).toThrow(RangeError);
      expect(() =>
        marchAcross(asF32(bad), 0.5, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, out),
      ).toThrow(RangeError);
      expect(() =>
        marchAcross(h, 0.5, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, asF64(bad)),
      ).toThrow(RangeError);
    }
    expect(() =>
      marchRow(h, 1, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, out, asF64({ length: 3 })),
    ).toThrow(RangeError);
    for (const ws of [0, 2, Number.NaN]) {
      expect(() =>
        marchRow(h, ws as 1, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, out),
      ).toThrow(RangeError);
    }
    // An explicit null qIn is treated as "not given".
    const a = new Float64Array(3);
    const b = new Float64Array(3);
    marchRow(h, -1, 0, 20_000, RAINOUT_LENGTH_M, RECHARGE_LENGTH_M, a);
    marchRow(
      h,
      -1,
      0,
      20_000,
      RAINOUT_LENGTH_M,
      RECHARGE_LENGTH_M,
      b,
      null as unknown as undefined,
    );
    expect(Array.from(b)).toEqual(Array.from(a));
  });
});
