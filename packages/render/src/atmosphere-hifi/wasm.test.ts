// WAT/WASM SIMD parity, binary size/imports, workerd/CSP TS fallback & measureBudget tests (#736).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { skyPresetById } from '../sky/presets.ts';
import {
  buildMultiScatterLutCpu,
  buildMultiScatterLutCpuTs,
  buildSkyViewLutCpu,
  buildSkyViewLutCpuTs,
  buildTransmittanceLutCpu,
  buildTransmittanceLutCpuTs,
  evalMultiScatterPointCpu,
  integrateSkyRayCpu,
  integrateSlabTransmittanceCpu,
  uToTransCos,
  vToSkyViewEl,
} from './luts.ts';
import { HIFI_TWO_PI, type HifiAtmosParams, hifiAtmosParams, lutSlabDistanceM } from './model.ts';
import { LUTS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  buildTransmittanceLutWasm,
  hasAtmosHifiLutsWasmRuntime,
  resetAtmosHifiLutsWasmCacheForTests,
  setForceAtmosHifiLutsWasmFallback,
} from './wasm/index.ts';

const hereDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(hereDir, 'wasm', 'luts-kernel.wasm');
const buildScriptPath = join(hereDir, 'wasm', 'build.ts');

function hasWat2Wasm(): boolean {
  if (existsSync('/opt/homebrew/bin/wat2wasm')) return true;
  try {
    execFileSync('wat2wasm', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

describe('render/atmosphere-hifi WAT/WASM SIMD LUT kernel (#736)', () => {
  afterEach(() => {
    setForceAtmosHifiLutsWasmFallback(false);
    resetAtmosHifiLutsWasmCacheForTests();
  });

  it('keeps binary <= 4,096 B, zero imports, byte-exact bytes.ts, and matching build.ts --check', () => {
    const fileBytes = new Uint8Array(readFileSync(wasmPath));
    expect(fileBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(fileBytes)).toBe(true);

    const decoded = new Uint8Array(Buffer.from(LUTS_KERNEL_WASM_B64, 'base64'));
    expect(Buffer.compare(fileBytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(hasAtmosHifiLutsWasmRuntime()).toBe(true);

    if (hasWat2Wasm()) {
      expect(() =>
        execFileSync('node', [buildScriptPath, '--check'], { stdio: 'pipe' }),
      ).not.toThrow();
    }
  });

  it('instantiates cleanly without atob and falls back safely when WebAssembly is disabled or throws', () => {
    const params = hifiAtmosParams(skyPresetById('great').spec);
    const refTrans = buildTransmittanceLutCpuTs(params, 16, 8, 8);
    const refMs = buildMultiScatterLutCpuTs(params, refTrans, 8, 6);

    const origAtob = globalThis.atob;
    const origWasm = globalThis.WebAssembly;
    try {
      // 1) Pure-JS B64_LUT decoder without global atob
      resetAtmosHifiLutsWasmCacheForTests();
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(hasAtmosHifiLutsWasmRuntime()).toBe(true);
      const noAtobTrans = buildTransmittanceLutCpu(params, 16, 8, 8);
      expect(maxAbsDiff(noAtobTrans.data, refTrans.data)).toBeLessThan(1e-5);

      // 2) WebAssembly === undefined fallback
      resetAtmosHifiLutsWasmCacheForTests();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      expect(hasAtmosHifiLutsWasmRuntime()).toBe(false);
      expect(buildTransmittanceLutCpu(params, 16, 8, 8).data).toEqual(refTrans.data);
      expect(buildMultiScatterLutCpu(params, refTrans, 8, 6).data).toEqual(refMs.data);
      const refSky = buildSkyViewLutCpuTs(params, refTrans, refMs, 10, [0, 0, 1], 1, 16, 8, 6);
      expect(buildSkyViewLutCpu(params, refTrans, refMs, 10, [0, 0, 1], 1, 16, 8, 6).data).toEqual(
        refSky.data,
      );

      // 3) CSP / workerd WebAssembly.Module throws fallback
      resetAtmosHifiLutsWasmCacheForTests();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = {
        ...origWasm,
        Module: class {
          constructor() {
            throw new Error('CSP wasm compile disabled');
          }
        },
      };
      expect(hasAtmosHifiLutsWasmRuntime()).toBe(false);
      expect(buildTransmittanceLutCpu(params, 16, 8, 8).data).toEqual(refTrans.data);
    } finally {
      (globalThis as { atob?: unknown }).atob = origAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = origWasm;
      resetAtmosHifiLutsWasmCacheForTests();
    }
  });

  it('matches TS reference <= 1e-5 across all 3 LUTs and guards vacuum/edge/non-finite inputs', () => {
    setForceAtmosHifiLutsWasmFallback(false);
    for (const presetId of ['great', 'orbital'] as const) {
      const params = hifiAtmosParams(skyPresetById(presetId).spec);

      const tW = buildTransmittanceLutCpu(params, 128, 32, 48);
      const tT = buildTransmittanceLutCpuTs(params, 128, 32, 48);
      expect(maxAbsDiff(tW.data, tT.data)).toBeLessThan(1e-5);

      const mW = buildMultiScatterLutCpu(params, tW, 32, 20);
      const mT = buildMultiScatterLutCpuTs(params, tT, 32, 20);
      expect(maxAbsDiff(mW.data, mT.data)).toBeLessThan(1e-5);

      const sW = buildSkyViewLutCpu(params, tW, mW, 1000, [0.4, 0.2, 0.894427], 1.0, 96, 48, 20);
      const sT = buildSkyViewLutCpuTs(params, tT, mT, 1000, [0.4, 0.2, 0.894427], 1.0, 96, 48, 20);
      expect(maxAbsDiff(sW.data, sT.data)).toBeLessThan(1e-5);

      // Above-atmosphere camera (dist <= 0 for upward rays)
      const highSkyW = buildSkyViewLutCpu(
        params,
        tW,
        mW,
        params.airThicknessM + 500,
        [0, 0, 1],
        1,
        16,
        8,
        8,
      );
      const highSkyT = buildSkyViewLutCpuTs(
        params,
        tT,
        mT,
        params.airThicknessM + 500,
        [0, 0, 1],
        1,
        16,
        8,
        8,
      );
      expect(maxAbsDiff(highSkyW.data, highSkyT.data)).toBeLessThan(1e-5);
    }

    // Vacuum / non-finite / zero-dim guards fall back cleanly without trapping
    const base = skyPresetById('great').spec;
    const vac = hifiAtmosParams({ ...base, atmosphere: { ...base.atmosphere, haze: 0 } });
    expect(buildTransmittanceLutCpu(vac, 8, 4, 4).data[0]).toBe(1);
    expect(buildMultiScatterLutCpu(vac, buildTransmittanceLutCpu(vac, 8, 4, 4), 4, 4).data[0]).toBe(
      0,
    );
    expect(buildTransmittanceLutCpu(hifiAtmosParams(base), 0, 0, 0).data.length).toBe(0);

    const nanParams: HifiAtmosParams = {
      ...hifiAtmosParams(base),
      camHMetres: undefined as never,
    } as HifiAtmosParams;
    const safeTrans = buildTransmittanceLutCpu(nanParams, 8, 4, 4);
    const safeMs = buildMultiScatterLutCpu(nanParams, safeTrans, 4, 4);
    const svNaN = buildSkyViewLutCpu(
      nanParams,
      safeTrans,
      safeMs,
      Number.NaN,
      [0, 0, 1],
      1,
      8,
      4,
      4,
    );
    expect(svNaN.data.length).toBe(8 * 4 * 4);
  });

  it('bounds linear memory at 256 pages (16 MiB) and fails closed on oversized LUTs (#5830)', () => {
    const mod = new WebAssembly.Module(Buffer.from(LUTS_KERNEL_WASM_B64, 'base64'));
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(6 * 65_536);
    expect(() => mem.grow(251)).toThrow(RangeError);

    const params = hifiAtmosParams(skyPresetById('great').spec);
    expect(buildTransmittanceLutWasm(params, 2048, 2048, 8)).toBeNull();
  });

  it('meets Rule-9 CPU budgets for Transmittance, MultiScatter, and SkyView LUT bakes via measureBudget', async () => {
    const params = hifiAtmosParams(skyPresetById('great').spec);
    const trans = buildTransmittanceLutCpu(params, 128, 32, 48);
    const ms = buildMultiScatterLutCpu(params, trans, 32, 20);

    const tStats = await measureBudget(
      () => {
        buildTransmittanceLutCpu(params, 128, 32, 48);
      },
      { rounds: 6, warmups: 2, pauseMs: 1 },
    );
    const mStats = await measureBudget(
      () => {
        buildMultiScatterLutCpu(params, trans, 32, 20);
      },
      { rounds: 3, warmups: 1, pauseMs: 1 },
    );
    const sStats = await measureBudget(
      () => {
        buildSkyViewLutCpu(params, trans, ms, 1000, [0.4, 0.2, 0.894427], 1.0, 192, 96, 24);
      },
      { rounds: 3, warmups: 1, pauseMs: 1 },
    );
    console.info(
      `[atmosphere-hifi-wasm] trans=${tStats.normalisedMs.toFixed(2)}ms ms=${mStats.normalisedMs.toFixed(2)}ms sv=${sStats.normalisedMs.toFixed(2)}ms (factor=${sStats.runnerFactor.toFixed(2)})`,
    );
    // Real budgets: trans <= 3 ms, ms <= 40 ms, sv <= 20 ms; 10x Rule-9 CI ceilings.
    expect(tStats.normalisedMs).toBeLessThan(30);
    expect(mStats.normalisedMs).toBeLessThan(400);
    expect(sStats.normalisedMs).toBeLessThan(200);
  });

  it('matches scalar point formulas and non-multiple-of-4 / size=1 edge cases (#6675)', () => {
    setForceAtmosHifiLutsWasmFallback(false);
    for (const presetId of ['great', 'orbital'] as const) {
      const params = hifiAtmosParams(skyPresetById(presetId).spec);
      for (const steps of [1, 2, 3, 5, 17] as const) {
        const tW = buildTransmittanceLutCpu(params, 17, 5, steps);
        const tT = buildTransmittanceLutCpuTs(params, 17, 5, steps);
        expect(maxAbsDiff(tW.data, tT.data)).toBeLessThan(1e-5);
        for (let j = 0; j < 5; j++) {
          const h = (j / 4) * params.airThicknessM;
          for (let i = 0; i < 17; i++) {
            const ref = integrateSlabTransmittanceCpu(params, h, uToTransCos(i / 16), steps);
            const idx = (j * 17 + i) * 4;
            expect(Math.abs((tT.data[idx] ?? 0) - ref[0])).toBeLessThan(1e-6);
            expect(Math.abs((tT.data[idx + 1] ?? 0) - ref[1])).toBeLessThan(1e-6);
            expect(Math.abs((tT.data[idx + 2] ?? 0) - ref[2])).toBeLessThan(1e-6);
          }
        }
      }

      const tRef = buildTransmittanceLutCpuTs(params, 16, 8, 12);
      const mW = buildMultiScatterLutCpu(params, tRef, 9, 7);
      const mT = buildMultiScatterLutCpuTs(params, tRef, 9, 7);
      expect(maxAbsDiff(mW.data, mT.data)).toBeLessThan(1e-5);
      for (const j of [0, 4, 8]) {
        const h = (j / 8) * params.airThicknessM;
        for (const i of [0, 3, 5, 8]) {
          const ref = evalMultiScatterPointCpu(params, tRef, h, (i / 8) * 2 - 1, 7);
          const idx = (j * 9 + i) * 4;
          expect(Math.abs((mT.data[idx] ?? 0) - ref.psiMs[0])).toBeLessThan(1e-6);
          expect(Math.abs((mT.data[idx + 1] ?? 0) - ref.psiMs[1])).toBeLessThan(1e-6);
          expect(Math.abs((mT.data[idx + 2] ?? 0) - ref.psiMs[2])).toBeLessThan(1e-6);
        }
      }

      const sunDir: readonly [number, number, number] = [0.4, 0.2, 0.894427];
      const sW = buildSkyViewLutCpu(params, tRef, mT, 200, sunDir, 0.8, 17, 7, 9);
      const sT = buildSkyViewLutCpuTs(params, tRef, mT, 200, sunDir, 0.8, 17, 7, 9);
      expect(maxAbsDiff(sW.data, sT.data)).toBeLessThan(1e-5);
      for (const j of [0, 3, 6]) {
        const el = vToSkyViewEl(j / 6);
        const dz = Math.sin(el);
        const cosEl = Math.cos(el);
        const dist = lutSlabDistanceM(200, dz, params.airThicknessM);
        for (const i of [0, 5, 16]) {
          const az = (i / 16) * HIFI_TWO_PI;
          const ref = integrateSkyRayCpu(
            params,
            tRef,
            mT,
            200,
            [Math.cos(az) * cosEl, Math.sin(az) * cosEl, dz],
            sunDir,
            0.8,
            dist,
            9,
          );
          const idx = (j * 17 + i) * 4;
          expect(Math.abs((sT.data[idx] ?? 0) - ref.inScatter[0])).toBeLessThan(1e-5);
          expect(Math.abs((sT.data[idx + 1] ?? 0) - ref.inScatter[1])).toBeLessThan(1e-5);
          expect(Math.abs((sT.data[idx + 2] ?? 0) - ref.inScatter[2])).toBeLessThan(1e-5);
        }
      }

      // size=1 and 1x1 LUT boundaries
      const t1W = buildTransmittanceLutCpu(params, 1, 1, 1);
      const t1T = buildTransmittanceLutCpuTs(params, 1, 1, 1);
      expect(maxAbsDiff(t1W.data, t1T.data)).toBeLessThan(1e-5);
      const m1W = buildMultiScatterLutCpu(params, t1W, 1, 3);
      const m1T = buildMultiScatterLutCpuTs(params, t1T, 1, 3);
      expect(maxAbsDiff(m1W.data, m1T.data)).toBeLessThan(1e-5);
      const s1W = buildSkyViewLutCpu(params, t1W, m1W, 0, sunDir, 1, 1, 1, 3);
      const s1T = buildSkyViewLutCpuTs(params, t1T, m1T, 0, sunDir, 1, 1, 1, 3);
      expect(maxAbsDiff(s1W.data, s1T.data)).toBeLessThan(1e-5);
    }
  });
});
