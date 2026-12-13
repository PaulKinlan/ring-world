import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { climateInto, createClimateSample, ringClimate } from '../climate.ts';
import {
  getClimateKernelWasmBytes,
  getClimateKernelWasmModule,
  isClimateWasmAvailable,
  setClimateWasmDisabledForTest,
  tryMarchAndBlurClimateWasm,
  trySampleClimateWasm,
} from './index.ts';

describe('worldgen/climate WAT/WASM kernel (#1479, #5376)', () => {
  it('ships a valid <= 4,096 B zero-import bounded-memory Fixed-Width v128 WebAssembly module', () => {
    const bytes = getClimateKernelWasmBytes();
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = getClimateKernelWasmModule();
    expect(mod).not.toBeNull();
    expect(isClimateWasmAvailable()).toBe(true);
    // Zero external imports: fdlibm dexp is inlined for 0-ULP standalone execution.
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module)).toEqual([]);
    // Strictly bounded 4-page linear memory (256 KiB, maxPages = 4).
    const inst = new WebAssembly.Instance(mod as WebAssembly.Module);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(4 * 65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });

  it('matches pure-TypeScript heightM, rain grids, and climateInto samples bit-for-bit (0-ULP Object.is) across presets and rim/seam edges', () => {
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
          if (!Object.is(gW.heightM[i], gT.heightM[i])) {
            throw new Error(
              `heightM mismatch preset=${name} idx=${i}: wasm=${gW.heightM[i]} ts=${gT.heightM[i]}`,
            );
          }
        }
        for (let i = 0; i < gW.rain.length; i++) {
          if (!Object.is(gW.rain[i], gT.rain[i])) {
            throw new Error(
              `rain mismatch preset=${name} idx=${i}: wasm=${gW.rain[i]} ts=${gT.rain[i]}`,
            );
          }
        }

        // Cover random points plus exact rim boundaries (u = +-1), signed zero, and seam wraps.
        const edgeCoords: Array<readonly [number, number, number | undefined]> = [
          [0, -1, undefined],
          [-0, -0, undefined],
          [-0, 0, -0],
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
          expect(Object.is(sampleW.rainMm, sampleT.rainMm)).toBe(true);
          expect(Object.is(sampleW.tempC, sampleT.tempC)).toBe(true);
          expect(Object.is(sampleW.wetness, sampleT.wetness)).toBe(true);
        }
      } finally {
        setClimateWasmDisabledForTest(false);
      }
    }
  });

  it('matches pure-TS bit-for-bit on custom generators and O-Neill Option B via tryMarchAndBlurClimateWasm without aliasing', () => {
    const customSpecs = [
      ringSpecFromName('climate-custom-mangrove', {
        ...presets.small,
        generator: 'mangrove-deltas-v1',
      }).spec,
      {
        ...ringSpecFromName('climate-custom-oneill', cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands: 6,
        generator: 'oneill-banded-v1' as const,
      },
    ];
    for (const spec of customSpecs) {
      setClimateWasmDisabledForTest(false);
      const ctxW = ringContext(spec);
      const gW = ringClimate(ctxW);

      setClimateWasmDisabledForTest(true);
      const ctxT = ringContext(spec);
      const gT = ringClimate(ctxT);
      setClimateWasmDisabledForTest(false);

      for (let i = 0; i < gW.rain.length; i++) {
        if (!Object.is(gW.rain[i], gT.rain[i])) {
          throw new Error(`custom rain mismatch idx=${i}: wasm=${gW.rain[i]} ts=${gT.rain[i]}`);
        }
      }
    }

    // Verify tryMarchAndBlurClimateWasm rejects malformed inputs and invalidates activeGridRef.
    const ctxRef = ringContext(ringSpecFromName('climate-march-alias', presets.small).spec);
    const refSampleBefore = createClimateSample();
    climateInto(ctxRef, 0.37, 0.25, refSampleBefore);

    const kDummy = {
      landKeep: 0.9,
      seaKeep: 0.9,
      landMeanK: 0.95,
      seaMeanK: 0.95,
      perLength: 1,
    };
    expect(
      tryMarchAndBlurClimateWasm(null as unknown as Float32Array, 256, 25, 1, 0, kDummy, kDummy),
    ).toBeNull();
    expect(
      tryMarchAndBlurClimateWasm(new Float32Array(16), 256, 25, 1, 0, kDummy, kDummy),
    ).toBeNull();
    expect(
      tryMarchAndBlurClimateWasm(
        new Float32Array(256 * 25),
        256,
        25,
        1,
        Number.NaN,
        kDummy,
        kDummy,
      ),
    ).toBeNull();
    const marched = tryMarchAndBlurClimateWasm(
      new Float32Array(256 * 25).fill(500),
      256,
      25,
      1,
      0,
      kDummy,
      kDummy,
    );
    expect(marched).toBeInstanceOf(Float32Array);

    const refSampleAfter = createClimateSample();
    climateInto(ctxRef, 0.37, 0.25, refSampleAfter);
    expect(refSampleAfter).toEqual(refSampleBefore);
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

  it('rejects non-Float32Array heightM/rain buffers cleanly in trySampleClimateWasm', () => {
    const { spec } = ringSpecFromName('climate-bad-buf', presets.small);
    const g = ringClimate(ringContext(spec));
    const sample = createClimateSample();

    expect(
      trySampleClimateWasm(
        { ...g, heightM: new Array(g.heightM.length).fill(0) as unknown as Float32Array },
        0,
        0.5,
        0,
        sample,
      ),
    ).toBe(false);
    expect(
      trySampleClimateWasm(
        { ...g, rain: new Float64Array(g.rain.length) as unknown as Float32Array },
        0,
        0.5,
        0,
        sample,
      ),
    ).toBe(false);
  });
});
