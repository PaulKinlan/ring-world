// Differential 0-ULP / Uint32 bitwise parity, exact groundSampler call parity, pure-TS
// fallback, static 1-page memory & build.ts --check guard, and @arcward/perfkit measureBudget
// tests for `caustics-kernel.wasm` (`water-caustics`, Paul Request #13, Refs #736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createWaterCausticsScratch,
  packWaterCausticsInto,
  WATER_CAUSTICS_INSTANCE_FLOATS,
  type WaterCausticsHeightSampler,
  type WaterCausticsPackResult,
  type WaterCausticsSkipReason,
  type WaterCausticsViewInput,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { WATER_CAUSTICS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeWaterCausticsWasmBase64,
  getWaterCausticsWasmBytes,
  getWaterCausticsWasmModule,
  getWaterCausticsWasmRuntime,
  resetWaterCausticsWasmForTest,
  setWaterCausticsWasmDisabledForTest,
  WATER_CAUSTICS_WASM_MAX_PAGES,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const DAY_SUN = { sunDir: [0.4, 0.2, 0.85] as const, sunVisible: 1 };

function makeRes(): WaterCausticsPackResult {
  return {
    skip: true,
    reason: 'uninitialized' as WaterCausticsSkipReason,
    patchCount: 0,
    strength: 0,
    cacheHit: false,
    probes: 0,
  };
}

function makeView(ts0: number, s: number, u = 0, h = 24): WaterCausticsViewInput {
  return { ts0, s, u, h, yaw: 0, pitch: -0.4, fovRad: 1.05 };
}

function makeGreatRingSpec(): RingSpec {
  return {
    ...debugRing(),
    ringClass: 'great',
    seed: 0x1234_5678_9abc_def0n,
    radiusM: 150_000_000_000,
    circumferenceM: 942_477_796_076,
    widthM: 1_609_344_000,
    ends: 'rim',
    bands: 1,
  };
}

function makeOneillSpec(bands: number): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    ringClass: 'oneill',
    seed: 0x4f4e_4549_4c4cn,
    radiusM: circumferenceM / (Math.PI * 2),
    circumferenceM,
    widthM: 32_000,
    ends: 'caps',
    bands,
  };
}

function expectCausticsBitExact(
  ring: RingSpec,
  view: WaterCausticsViewInput,
  sampler: WaterCausticsHeightSampler,
): void {
  const wCalls: Array<[number, number, number]> = [];
  const tCalls: Array<[number, number, number]> = [];
  const wSampler: WaterCausticsHeightSampler = (r, ts0, sOff, u) => {
    wCalls.push([ts0, sOff, u]);
    return sampler(r, ts0, sOff, u);
  };
  const tSampler: WaterCausticsHeightSampler = (r, ts0, sOff, u) => {
    tCalls.push([ts0, sOff, u]);
    return sampler(r, ts0, sOff, u);
  };

  const wScratch = createWaterCausticsScratch();
  const tScratch = createWaterCausticsScratch();
  const wOut = makeRes();
  const tOut = makeRes();

  setWaterCausticsWasmDisabledForTest(false);
  packWaterCausticsInto(wScratch, ring, view, 12.0, false, wSampler, DAY_SUN, wOut);
  setWaterCausticsWasmDisabledForTest(true);
  packWaterCausticsInto(tScratch, ring, view, 12.0, false, tSampler, DAY_SUN, tOut);
  setWaterCausticsWasmDisabledForTest(false);

  // Exact groundSampler call count & coordinate parity!
  expect(wCalls.length).toBe(tCalls.length);
  for (let i = 0; i < wCalls.length; i++) {
    expect(wCalls[i]?.[0]).toBe(tCalls[i]?.[0]);
    expect(wCalls[i]?.[1]).toBe(tCalls[i]?.[1]);
    expect(wCalls[i]?.[2]).toBe(tCalls[i]?.[2]);
  }

  expect(wOut).toEqual(tOut);
  expect(wScratch.patchCount).toBe(tScratch.patchCount);

  const wLen = wOut.patchCount * WATER_CAUSTICS_INSTANCE_FLOATS;
  const wBits = new Uint32Array(wScratch.instances.buffer, 0, wLen);
  const tBits = new Uint32Array(tScratch.instances.buffer, 0, wLen);
  for (let i = 0; i < wLen; i++) {
    expect(wBits[i]).toBe(tBits[i]);
  }

  // Verify warm cache hit (same cell) matches bit-for-bit with 0 probes!
  const warmView = makeView(view.ts0, view.s + 0.5, view.u + 0.25, view.h);
  setWaterCausticsWasmDisabledForTest(false);
  packWaterCausticsInto(wScratch, ring, warmView, 13.5, false, wSampler, DAY_SUN, wOut);
  setWaterCausticsWasmDisabledForTest(true);
  packWaterCausticsInto(tScratch, ring, warmView, 13.5, false, tSampler, DAY_SUN, tOut);
  setWaterCausticsWasmDisabledForTest(false);

  expect(wOut).toEqual(tOut);
  const wWarmLen = wOut.patchCount * WATER_CAUSTICS_INSTANCE_FLOATS;
  const wWarmBits = new Uint32Array(wScratch.instances.buffer, 0, wWarmLen);
  const tWarmBits = new Uint32Array(tScratch.instances.buffer, 0, wWarmLen);
  for (let i = 0; i < wWarmLen; i++) {
    expect(wWarmBits[i]).toBe(tWarmBits[i]);
  }
}

describe('caustics-kernel WAT/WASM module for water-caustics (#736)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setWaterCausticsWasmDisabledForTest(false);
    resetWaterCausticsWasmForTest();
  });

  it('is valid, <= 4,096 B, static 1-page (64 KiB), zero-import, atob-free decoded, and passes build.ts --check', () => {
    const runtimeBytes = getWaterCausticsWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'caustics-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeWaterCausticsWasmBase64(WATER_CAUSTICS_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(WATER_CAUSTICS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getWaterCausticsWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const rt = getWaterCausticsWasmRuntime();
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBe(WATER_CAUSTICS_WASM_MAX_PAGES * 65_536);
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined or compile throws', () => {
    const ring = debugRing();
    const sBase = createWaterCausticsScratch();
    const rBase = makeRes();
    const sampler: WaterCausticsHeightSampler = () => -2.2;
    packWaterCausticsInto(sBase, ring, makeView(0, 1200), 12.0, false, sampler, DAY_SUN, rBase);

    resetWaterCausticsWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getWaterCausticsWasmModule()).toBeNull();
    expect(getWaterCausticsWasmRuntime()).toBeNull();

    const sNoWasm = createWaterCausticsScratch();
    const rNoWasm = makeRes();
    packWaterCausticsInto(sNoWasm, ring, makeView(0, 1200), 12.0, false, sampler, DAY_SUN, rNoWasm);
    expect(rNoWasm).toEqual(rBase);
    expect(sNoWasm.instances.subarray(0, rNoWasm.patchCount * 8)).toEqual(
      sBase.instances.subarray(0, rBase.patchCount * 8),
    );

    resetWaterCausticsWasmForTest();
    vi.stubGlobal('WebAssembly', {
      ...WebAssembly,
      Module: () => {
        throw new Error('CSP disallowed');
      },
    });
    const sCsp = createWaterCausticsScratch();
    const rCsp = makeRes();
    packWaterCausticsInto(sCsp, ring, makeView(0, 1200), 12.0, false, sampler, DAY_SUN, rCsp);
    expect(rCsp).toEqual(rBase);
  });

  it('matches pure TS bit-for-bit across Open Ringworld, Great Ringworld (9.42e11 m), O’Neill Option A & B (bands 6 & 3), wrap seams, and NaN/±Inf/-0', () => {
    const open = debugRing();
    const great = makeGreatRingSpec();
    const oneillA = makeOneillSpec(1);
    const oneillB6 = makeOneillSpec(6);
    const oneillB3 = makeOneillSpec(3);

    const variableLagoon: WaterCausticsHeightSampler = (_r, ts0, sOff, u) => {
      const absS = ts0 * 64 + sOff;
      // Mix dry islands, deep trench, and shallow [-10, -0.3] m bathymetry
      return -3.8 + Math.sin(absS * 0.03) * 4.5 + Math.cos(u * 0.04) * 3.5;
    };
    const flatLagoon: WaterCausticsHeightSampler = () => -2.4;
    const mixedBadLagoon: WaterCausticsHeightSampler = (_r, ts0, sOff) =>
      (ts0 + Math.floor(sOff)) % 5 === 0 ? Number.NaN : -1.8;

    // 1. Open Ringworld across lagoon, dry/deep exclusions, and s = 0 / C seams
    expectCausticsBitExact(open, makeView(0, 1_200, 0), variableLagoon);
    expectCausticsBitExact(open, makeView(0, open.circumferenceM - 8, 0), flatLagoon);
    expectCausticsBitExact(open, makeView(0, 8, 0), flatLagoon);
    expectCausticsBitExact(open, makeView(0, -12, 0), flatLagoon);

    // 2. Great Ringworld (942,477,796,076 m, totalCellsS > 2^31) across wrap seam
    const greatLastTs = Math.floor((great.circumferenceM - 16) / 64);
    const greatLastOff = great.circumferenceM - 16 - greatLastTs * 64;
    expectCausticsBitExact(great, makeView(greatLastTs, greatLastOff, 64), flatLagoon);
    expectCausticsBitExact(great, makeView(0, 12, -64), variableLagoon);

    // 3. O'Neill Option A (bands = 1) & Option B (bands = 6 & odd bands = 3)
    expectCausticsBitExact(oneillA, makeView(0, oneillA.circumferenceM - 6, 100), flatLagoon);
    expectCausticsBitExact(oneillB6, makeView(0, oneillB6.circumferenceM / 12, 0), flatLagoon);
    expectCausticsBitExact(
      oneillB6,
      makeView(0, (3 * oneillB6.circumferenceM) / 12, 0),
      flatLagoon,
    );
    expectCausticsBitExact(oneillB6, makeView(0, oneillB6.circumferenceM / 6 - 16, 0), flatLagoon);
    expectCausticsBitExact(
      oneillB3,
      makeView(0, oneillB3.circumferenceM / 6 - 12, 0),
      variableLagoon,
    );

    // 4. NaN, ±Infinity, and -0 safety & parity
    expectCausticsBitExact(open, makeView(-0, -0, -0), mixedBadLagoon);
    const scratch = createWaterCausticsScratch();
    const res = makeRes();
    packWaterCausticsInto(
      scratch,
      open,
      makeView(Number.NaN, 0, 0),
      Number.NaN,
      false,
      flatLagoon,
      DAY_SUN,
      res,
    );
    expect(Number.isFinite(res.patchCount)).toBe(true);
    packWaterCausticsInto(
      scratch,
      open,
      makeView(0, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
      12.0,
      false,
      flatLagoon,
      DAY_SUN,
      res,
    );
    expect(Number.isFinite(res.patchCount)).toBe(true);
  });

  it('isolates alternating WaterCausticsScratch instances and meets Rule-9 10x CPU budget', async () => {
    const ring = debugRing();
    const sA = createWaterCausticsScratch();
    const sB = createWaterCausticsScratch();
    const resA = makeRes();
    const resB = makeRes();
    const shallowA: WaterCausticsHeightSampler = () => -1.5;
    const shallowB: WaterCausticsHeightSampler = () => -6.2;

    packWaterCausticsInto(sA, ring, makeView(0, 1200), 12.0, false, shallowA, DAY_SUN, resA);
    packWaterCausticsInto(sB, ring, makeView(0, 3600), 12.0, false, shallowB, DAY_SUN, resB);
    packWaterCausticsInto(sA, ring, makeView(0, 1204), 12.5, false, shallowA, DAY_SUN, resA);
    expect(resA.cacheHit).toBe(true);
    expect(resA.probes).toBe(0);
    expect(sA.instances[6]).toBeCloseTo(1.5, 4);

    // Warm cache-hit budget (real < 0.25 ms -> Rule-9 10x CI cap = 2.5 ms)
    const warm = await measureBudget(
      () => {
        packWaterCausticsInto(sA, ring, makeView(0, 1204), 12.5, false, shallowA, DAY_SUN, resA);
      },
      { rounds: 5, warmups: 2, pauseMs: 5 },
    );

    // Cold cache-miss budget (real < 2.0 ms -> Rule-9 10x CI cap = 20.0 ms)
    let toggle = 0;
    const cold = await measureBudget(
      () => {
        toggle = (toggle + 1) & 1;
        packWaterCausticsInto(
          sA,
          ring,
          makeView(0, toggle === 0 ? 1200 : 3600),
          12.5,
          false,
          shallowA,
          DAY_SUN,
          resA,
        );
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    console.log(
      `[water-caustics-wasm] warm=${warm.normalisedMs.toFixed(4)} ms (raw=${warm.ms.toFixed(4)}), cold=${cold.normalisedMs.toFixed(4)} ms (raw=${cold.ms.toFixed(4)}, factor=${cold.runnerFactor.toFixed(2)})`,
    );

    expect(warm.normalisedMs).toBeLessThan(2.5);
    expect(cold.normalisedMs).toBeLessThan(20.0);
  });
});
