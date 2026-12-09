import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { climateInto, createClimateSample, ringClimate } from '../climate.ts';
import {
  getClimateKernelWasmBytes,
  getClimateKernelWasmModule,
  isClimateWasmAvailable,
  setClimateWasmDisabledForTest,
  tryBuildClimateGridWasm,
  trySampleClimateWasm,
} from './index.ts';

describe('worldgen/climate WAT/WASM kernel (#1479)', () => {
  it('ships a valid <= 4,096 B synchronous WebAssembly module', () => {
    const bytes = getClimateKernelWasmBytes();
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(getClimateKernelWasmModule()).not.toBeNull();
    expect(isClimateWasmAvailable()).toBe(true);
  });

  it('matches pure-TypeScript heightM, rain grids, and climateInto samples bit-for-bit across presets and rim/seam edges', () => {
    for (const [name, overrides] of Object.entries(presets)) {
      const spec = ringSpecFromName(`climate-wasm-${name}`, overrides).spec;
      setClimateWasmDisabledForTest(false);
      const ctxW = ringContext(spec);
      const gW = ringClimate(ctxW);
      const sampleW = createClimateSample();

      setClimateWasmDisabledForTest(true);
      const ctxT = ringContext(spec);
      const gT = ringClimate(ctxT);
      const sampleT = createClimateSample();

      try {
        expect(gW.ns).toBe(gT.ns);
        expect(gW.nu).toBe(gT.nu);
        expect(gW.windSign).toBe(gT.windSign);

        for (let i = 0; i < gW.heightM.length; i++) {
          if (gW.heightM[i] !== gT.heightM[i]) {
            throw new Error(
              `heightM mismatch preset=${name} idx=${i}: wasm=${gW.heightM[i]} ts=${gT.heightM[i]}`,
            );
          }
        }
        for (let i = 0; i < gW.rain.length; i++) {
          if (gW.rain[i] !== gT.rain[i]) {
            throw new Error(
              `rain mismatch preset=${name} idx=${i}: wasm=${gW.rain[i]} ts=${gT.rain[i]}`,
            );
          }
        }

        // Cover random points plus exact rim boundaries (u = +-1) and seam wraps (s < 0, s >= 1).
        const edgeCoords: Array<readonly [number, number, number | undefined]> = [
          [0, -1, undefined],
          [0.5, 1, undefined],
          [1 - 1e-12, 1, 2400],
          [-1e-6, -0.95, 0],
          [1.25, 0, 850],
        ];
        for (let k = 0; k < 64; k++) {
          edgeCoords.push([(k * 0.6180339887) % 1, ((k * 0.414213562) % 2) - 1, undefined]);
        }

        for (const [s, u, groundM] of edgeCoords) {
          setClimateWasmDisabledForTest(false);
          climateInto(ctxW, s, u, sampleW, groundM);
          setClimateWasmDisabledForTest(true);
          climateInto(ctxT, s, u, sampleT, groundM);
          expect(sampleW.rainMm).toBe(sampleT.rainMm);
          expect(sampleW.tempC).toBe(sampleT.tempC);
          expect(sampleW.wetness).toBe(sampleT.wetness);
        }
      } finally {
        setClimateWasmDisabledForTest(false);
      }
    }
  });

  it('accelerates ringClimate and climateInto over pure-TS cleanly via @arcward/perfkit', async () => {
    // 1. ringClimate grid construction speedup on Great Ring (1024 x 25)
    const rounds = 4;
    const warmups = 1;
    const wasmCtxs = Array.from({ length: rounds + warmups }, (_, i) =>
      ringContext(ringSpecFromName(`climate-grid-wasm-${i}`, presets.great).spec),
    );
    const tsCtxs = Array.from({ length: rounds + warmups }, (_, i) =>
      ringContext(ringSpecFromName(`climate-grid-ts-${i}`, presets.great).spec),
    );

    let wi = 0;
    setClimateWasmDisabledForTest(false);
    const mGridW = await measureBudget(
      () => {
        ringClimate(wasmCtxs[wi++] as ReturnType<typeof ringContext>);
      },
      { rounds, warmups },
    );

    let ti = 0;
    setClimateWasmDisabledForTest(true);
    const mGridT = await measureBudget(
      () => {
        ringClimate(tsCtxs[ti++] as ReturnType<typeof ringContext>);
      },
      { rounds, warmups },
    );

    // 2. Per-sample climateInto speedup
    setClimateWasmDisabledForTest(false);
    const ctxW = ringContext(ringSpecFromName('climate-bench-wasm', presets.great).spec);
    ringClimate(ctxW);
    const out = createClimateSample();
    const n = 50_000;
    const mWasm = await measureBudget(
      () => {
        for (let k = 0; k < n; k++) climateInto(ctxW, k / n, ((k * 7) % 200) / 100 - 1, out);
      },
      { rounds: 4, warmups: 1 },
    );

    setClimateWasmDisabledForTest(true);
    const ctxT = ringContext(ringSpecFromName('climate-bench-ts', presets.great).spec);
    ringClimate(ctxT);
    const mTs = await measureBudget(
      () => {
        for (let k = 0; k < n; k++) climateInto(ctxT, k / n, ((k * 7) % 200) / 100 - 1, out);
      },
      { rounds: 4, warmups: 1 },
    );
    setClimateWasmDisabledForTest(false);

    const nsW = (mWasm.normalisedMs * 1e6) / n;
    const nsT = (mTs.normalisedMs * 1e6) / n;
    console.log(
      `[worldgen/climate-wasm] great grid: WASM=${mGridW.normalisedMs.toFixed(2)} ms vs TS=${mGridT.normalisedMs.toFixed(2)} ms (${(mGridT.normalisedMs / mGridW.normalisedMs).toFixed(2)}x) | climateInto: WASM=${nsW.toFixed(1)} ns vs TS=${nsT.toFixed(1)} ns (${(nsT / nsW).toFixed(2)}x)`,
    );
    // Real ringClimate Great-ring WASM budget: < 5.0 ms; 10x CI cap 50.0 ms (AGENTS.md Rule 9)
    expect(mGridW.normalisedMs).toBeLessThan(50);
    // Real climateInto per-sample WASM budget: < 200 ns; 10x CI cap 2000 ns (AGENTS.md Rule 9)
    expect(nsW).toBeLessThan(2000);
  });

  it('rejects malformed build/sample inputs before the kernel instead of trapping (#1644)', () => {
    setClimateWasmDisabledForTest(false);
    const ctx = ringContext(ringSpecFromName('climate-wasm-harden', presets.small).spec);
    const g = ringClimate(ctx);
    const k = { landKeep: 0.9, seaKeep: 0.9, landMeanK: 0.95, seaMeanK: 0.95, perLength: 1 };
    type Ctx = typeof ctx;
    type K = typeof k;

    // Build: nullish ctx, bad wind sign, missing or non-finite step constants.
    expect(tryBuildClimateGridWasm(null as unknown as Ctx, g.ns, g.nu, 1, k, k, 1)).toBeNull();
    expect(tryBuildClimateGridWasm(ctx, g.ns, g.nu, 0 as 1, k, k, 1)).toBeNull();
    expect(tryBuildClimateGridWasm(ctx, g.ns, g.nu, 1, null as unknown as K, k, 1)).toBeNull();
    for (const field of ['landKeep', 'seaKeep', 'landMeanK', 'seaMeanK', 'perLength'] as const) {
      const bad = { ...k, [field]: Number.NaN };
      expect(tryBuildClimateGridWasm(ctx, g.ns, g.nu, 1, bad, k, 1)).toBeNull();
      expect(tryBuildClimateGridWasm(ctx, g.ns, g.nu, 1, k, bad, 1)).toBeNull();
    }
    // A huge (finite) builder skew makes row y overflow the kernel's i32 floor: refused up front.
    expect(
      tryBuildClimateGridWasm({ ...ctx, builderSkew: 1e300 }, g.ns, g.nu, 1, k, k, 1),
    ).toBeNull();
    expect(
      tryBuildClimateGridWasm({ ...ctx, builderSkew: -1e300 }, g.ns, g.nu, 1, k, k, 1),
    ).toBeNull();
    // ... and ringClimate on such a context falls back to the TypeScript build, staying finite.
    const skewed = ringClimate({ ...ctx, builderSkew: 1e300 });
    expect(skewed.rain.every((v) => Number.isFinite(v))).toBe(true);
    // A valid build still goes through the kernel afterwards.
    expect(tryBuildClimateGridWasm(ctx, g.ns, g.nu, 1, k, k, 1)).not.toBeNull();

    // Sample: nullish grid/out, non-Float32Array grids, missing noiseOctaves.
    const out = createClimateSample();
    type G = typeof g;
    expect(trySampleClimateWasm(null as unknown as G, 0, 0.2, 0, out)).toBe(false);
    expect(trySampleClimateWasm(g, 0, 0.2, 0, null as unknown as typeof out)).toBe(false);
    expect(
      trySampleClimateWasm(
        { ...g, heightM: Array.from(g.heightM) as unknown as Float32Array },
        0,
        0.2,
        0,
        out,
      ),
    ).toBe(false);
    expect(
      trySampleClimateWasm(
        { ...g, rain: new Float64Array(g.rain) as unknown as Float32Array },
        0,
        0.2,
        0,
        out,
      ),
    ).toBe(false);
    expect(
      trySampleClimateWasm({ ...g, noiseOctaves: undefined } as unknown as G, 0, 0.2, 0, out),
    ).toBe(false);
    expect(out).toEqual(createClimateSample());

    // Valid sampling is unaffected and matches the pure-TypeScript path bit-for-bit.
    const want = createClimateSample();
    expect(trySampleClimateWasm(g, ctx.waterLevelM, 0.37, -0.4, out)).toBe(true);
    climateInto(ctx, 0.37, -0.4, want);
    expect(out).toEqual(want);
    setClimateWasmDisabledForTest(true);
    try {
      const ctxT = ringContext(ctx.spec);
      expect(climateInto(ctxT, 0.37, -0.4, createClimateSample())).toEqual(want);
    } finally {
      setClimateWasmDisabledForTest(false);
    }
  });
});
