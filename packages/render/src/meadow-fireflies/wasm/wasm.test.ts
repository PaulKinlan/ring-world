// Differential 0-ULP / Uint32 bitwise parity, exact groundSampler call parity, pure-TS
// fallback, static 1-page memory & build.ts --check guard, and @arcward/perfkit measureBudget
// tests for `fireflies-kernel.wasm` (`meadow-fireflies`, Paul Request #13, Refs #736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createMeadowFirefliesScratch,
  MEADOW_FIREFLIES_INSTANCE_FLOATS,
  type MeadowHeightSampler,
  packMeadowFirefliesInto,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { MEADOW_FIREFLIES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeMeadowFirefliesWasmBase64,
  getMeadowFirefliesWasmBytes,
  getMeadowFirefliesWasmModule,
  getMeadowFirefliesWasmRuntime,
  MEADOW_FIREFLIES_WASM_MAX_PAGES,
  resetMeadowFirefliesWasmForTest,
  setMeadowFirefliesWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function makeGreatRingSpec(): RingSpec {
  const r = 150_000_000_000;
  return {
    ...debugRing(),
    ringClass: 'great',
    seed: 0x1234_5678_9abc_def0n,
    radiusM: r,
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

function expectPackBitExact(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  daylight: number,
  sampler: MeadowHeightSampler,
): void {
  const wasmCalls: Array<[number, number]> = [];
  const tsCalls: Array<[number, number]> = [];
  const wasmSampler: MeadowHeightSampler = (r, absS, u) => {
    wasmCalls.push([absS, u]);
    return sampler(r, absS, u);
  };
  const tsSampler: MeadowHeightSampler = (r, absS, u) => {
    tsCalls.push([absS, u]);
    return sampler(r, absS, u);
  };

  const wScratch = createMeadowFirefliesScratch();
  const tScratch = createMeadowFirefliesScratch();

  setMeadowFirefliesWasmDisabledForTest(false);
  const wVisible = packMeadowFirefliesInto(ring, camAbsS, camU, daylight, wasmSampler, wScratch);
  setMeadowFirefliesWasmDisabledForTest(true);
  const tVisible = packMeadowFirefliesInto(ring, camAbsS, camU, daylight, tsSampler, tScratch);
  setMeadowFirefliesWasmDisabledForTest(false);

  // Exact groundSampler call count and coordinate parity!
  expect(wasmCalls.length).toBe(tsCalls.length);
  for (let i = 0; i < wasmCalls.length; i++) {
    expect(wasmCalls[i]?.[0]).toBe(tsCalls[i]?.[0]);
    expect(wasmCalls[i]?.[1]).toBe(tsCalls[i]?.[1]);
  }

  expect(wVisible).toBe(tVisible);
  expect(wScratch.anchorCount).toBe(tScratch.anchorCount);
  expect(wScratch.lastProbeCount).toBe(tScratch.lastProbeCount);

  const wLen = wVisible * MEADOW_FIREFLIES_INSTANCE_FLOATS;
  const wBits = new Uint32Array(wScratch.instances.buffer, 0, wLen);
  const tBits = new Uint32Array(tScratch.instances.buffer, 0, wLen);
  for (let i = 0; i < wLen; i++) {
    expect(wBits[i]).toBe(tBits[i]);
  }

  // Also verify warm cache hit (same cell) matches bit-for-bit with 0 probes!
  setMeadowFirefliesWasmDisabledForTest(false);
  const wWarm = packMeadowFirefliesInto(
    ring,
    camAbsS + 0.35,
    camU + 0.25,
    daylight,
    wasmSampler,
    wScratch,
  );
  setMeadowFirefliesWasmDisabledForTest(true);
  const tWarm = packMeadowFirefliesInto(
    ring,
    camAbsS + 0.35,
    camU + 0.25,
    daylight,
    tsSampler,
    tScratch,
  );
  setMeadowFirefliesWasmDisabledForTest(false);

  expect(wWarm).toBe(tWarm);
  expect(wScratch.lastCacheHit).toBe(tScratch.lastCacheHit);
  expect(wScratch.lastProbeCount).toBe(tScratch.lastProbeCount);
  const wWarmLen = wWarm * MEADOW_FIREFLIES_INSTANCE_FLOATS;
  const wWarmBits = new Uint32Array(wScratch.instances.buffer, 0, wWarmLen);
  const tWarmBits = new Uint32Array(tScratch.instances.buffer, 0, wWarmLen);
  for (let i = 0; i < wWarmLen; i++) {
    expect(wWarmBits[i]).toBe(tWarmBits[i]);
  }
}

describe('fireflies-kernel WAT/WASM module for meadow-fireflies (#736)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setMeadowFirefliesWasmDisabledForTest(false);
    resetMeadowFirefliesWasmForTest();
  });

  it('is valid, <= 4,096 B, static 1-page (64 KiB), zero-import, atob-free decoded, and passes build.ts --check', () => {
    const runtimeBytes = getMeadowFirefliesWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'fireflies-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeMeadowFirefliesWasmBase64(MEADOW_FIREFLIES_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(MEADOW_FIREFLIES_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getMeadowFirefliesWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const rt = getMeadowFirefliesWasmRuntime();
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBe(MEADOW_FIREFLIES_WASM_MAX_PAGES * 65_536);
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined or compile throws', () => {
    const ring = debugRing();
    const sBase = createMeadowFirefliesScratch();
    const sampler: MeadowHeightSampler = () => 30;
    const baseVis = packMeadowFirefliesInto(ring, 1200, 0, 0.2, sampler, sBase);

    resetMeadowFirefliesWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getMeadowFirefliesWasmModule()).toBeNull();
    expect(getMeadowFirefliesWasmRuntime()).toBeNull();

    const sNoWasm = createMeadowFirefliesScratch();
    const noWasmVis = packMeadowFirefliesInto(ring, 1200, 0, 0.2, sampler, sNoWasm);
    expect(noWasmVis).toBe(baseVis);
    expect(sNoWasm.instances.subarray(0, noWasmVis * 12)).toEqual(
      sBase.instances.subarray(0, baseVis * 12),
    );

    resetMeadowFirefliesWasmForTest();
    vi.stubGlobal('WebAssembly', {
      ...WebAssembly,
      Module: () => {
        throw new Error('CSP disallowed');
      },
    });
    const sCsp = createMeadowFirefliesScratch();
    const cspVis = packMeadowFirefliesInto(ring, 1200, 0, 0.2, sampler, sCsp);
    expect(cspVis).toBe(baseVis);
  });

  it('matches pure TS bit-for-bit across Open Ringworld, Great Ringworld (9.42e11 m), O’Neill Option A & Option B (bands 6 & 3), wrap seams, and NaN/±Inf/-0', () => {
    const open = debugRing();
    const great = makeGreatRingSpec();
    const oneillA = makeOneillSpec(1);
    const oneillB6 = makeOneillSpec(6);
    const oneillB3 = makeOneillSpec(3);

    const terrainVar: MeadowHeightSampler = (_r, absS, u) => {
      // Deterministic varied elevation hitting water, meadow, and alpine snowline
      const wave = Math.sin(absS * 0.04) * 35 + Math.cos(u * 0.05) * 25;
      return 32 + wave;
    };
    const flatMeadow: MeadowHeightSampler = () => 28;
    const mixedBadH: MeadowHeightSampler = (_r, absS) =>
      Math.floor(absS / 16) % 7 === 0 ? Number.NaN : 26;

    // 1. Open Ringworld across daylight regimes & s = 0 / C seams
    for (const daylight of [0.0, 0.38, 1.0]) {
      expectPackBitExact(open, 1_200, 0, daylight, terrainVar);
      expectPackBitExact(open, open.circumferenceM - 4, 0, daylight, flatMeadow);
      expectPackBitExact(open, 4, 0, daylight, flatMeadow);
      expectPackBitExact(open, -4, 0, daylight, flatMeadow);
    }

    // 2. Great Ringworld (circumference = 942,477,796,076 m, totalCellsS > 2^31!) across wrap seams
    expectPackBitExact(great, great.circumferenceM - 8, 120, 0.15, flatMeadow);
    expectPackBitExact(great, 8, -120, 0.85, terrainVar);

    // 3. O'Neill Option A (bands = 1) and Option B (bands = 6 & odd bands = 3)
    expectPackBitExact(oneillA, oneillA.circumferenceM - 3, 200, 0.0, flatMeadow);
    expectPackBitExact(oneillB6, oneillB6.circumferenceM / 12, 0, 0.25, flatMeadow); // Land Strip 0
    expectPackBitExact(oneillB6, (3 * oneillB6.circumferenceM) / 12, 0, 0.25, flatMeadow); // Window Strip 0
    expectPackBitExact(oneillB6, oneillB6.circumferenceM / 6 - 12, 0, 0.9, flatMeadow); // Mullion shoulder
    expectPackBitExact(oneillB3, oneillB3.circumferenceM / 6 - 10, 0, 0.1, terrainVar); // Odd bands=3
    expectPackBitExact(
      oneillB6,
      oneillB6.circumferenceM / 12,
      oneillB6.widthM * 0.5 - 8,
      0.5,
      flatMeadow,
    ); // Rim wall clamp

    // 4. NaN, ±Infinity, and -0 safety & parity
    expectPackBitExact(open, -0, -0, -0, mixedBadH);
    const scratch = createMeadowFirefliesScratch();
    expect(packMeadowFirefliesInto(open, Number.NaN, 0, 0.5, flatMeadow, scratch)).toBe(0);
    expect(
      packMeadowFirefliesInto(open, Number.POSITIVE_INFINITY, 0, 0.5, flatMeadow, scratch),
    ).toBe(0);
  });

  it('isolates alternating MeadowFirefliesScratch instances and respects oversized capacity fallback', () => {
    const ring = debugRing();
    const sA = createMeadowFirefliesScratch(192);
    const sB = createMeadowFirefliesScratch(192);
    const flat = () => 30;

    const aCold = packMeadowFirefliesInto(ring, 500, 0, 0.0, flat, sA);
    const bCold = packMeadowFirefliesInto(ring, 2500, 0, 1.0, () => 40, sB);
    const aWarm = packMeadowFirefliesInto(ring, 500.5, 0.2, 0.0, flat, sA);
    expect(sA.lastCacheHit).toBe(true);
    expect(sA.lastProbeCount).toBe(0);
    expect(aWarm).toBe(aCold);
    expect(bCold).toBeGreaterThan(10);

    // Custom capacity > WASM max (256) falls back cleanly to TS
    const sBig = createMeadowFirefliesScratch(320);
    const bigVis = packMeadowFirefliesInto(ring, 500, 0, 0.0, flat, sBig);
    setMeadowFirefliesWasmDisabledForTest(true);
    const sBigTs = createMeadowFirefliesScratch(320);
    const bigTsVis = packMeadowFirefliesInto(ring, 500, 0, 0.0, flat, sBigTs);
    setMeadowFirefliesWasmDisabledForTest(false);
    expect(bigVis).toBe(bigTsVis);
    expect(sBig.instances.subarray(0, bigVis * 12)).toEqual(
      sBigTs.instances.subarray(0, bigTsVis * 12),
    );
  });

  it('meets Rule-9 10x CPU budget (warm < 2.5 ms, cold < 20.0 ms) via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const scratch = createMeadowFirefliesScratch();
    const sampler: MeadowHeightSampler = () => 30;

    // Warm cache-hit budget (real < 0.25 ms -> Rule-9 10x CI cap = 2.5 ms)
    packMeadowFirefliesInto(ring, 1200, 0, 0.0, sampler, scratch);
    const warm = await measureBudget(
      () => {
        packMeadowFirefliesInto(ring, 1200.25, 0.1, 0.0, sampler, scratch);
      },
      { rounds: 5, warmups: 2, pauseMs: 5 },
    );

    // Cold cache-miss budget (real < 2.0 ms -> Rule-9 10x CI cap = 20.0 ms)
    let toggle = 0;
    const cold = await measureBudget(
      () => {
        toggle = (toggle + 1) & 1;
        packMeadowFirefliesInto(ring, toggle === 0 ? 1200 : 3200, 0, 0.0, sampler, scratch);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    console.log(
      `[meadow-fireflies-wasm] warm=${warm.normalisedMs.toFixed(4)} ms (raw=${warm.ms.toFixed(4)}), cold=${cold.normalisedMs.toFixed(4)} ms (raw=${cold.ms.toFixed(4)}, factor=${cold.runnerFactor.toFixed(2)})`,
    );

    expect(warm.normalisedMs).toBeLessThan(2.5);
    expect(cold.normalisedMs).toBeLessThan(20.0);
  });
});
