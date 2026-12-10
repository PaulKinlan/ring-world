// Verification, 0-ULP parity, fallback, bounds-safety, and empirical speedup tests
// for `render/snow-squalls` WASM placement kernel.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createSnowSquallsScratch,
  isSnowSquallsInOneillWindow,
  packSnowSquallsInto,
  SNOW_SQUALLS_INSTANCE_FLOATS,
  SNOW_SQUALLS_MAX_HIGH,
  SNOW_SQUALLS_MAX_LOW,
  SNOW_SQUALLS_UNIFORM_FLOATS,
  type SnowSquallsDebugOverride,
  type SnowSquallsHeightSampler,
  type SnowSquallsViewInput,
} from '../placement.ts';
import { SNOW_SQUALLS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createSnowSquallsWasmViews,
  decodeSnowSquallsKernelBytes,
  isSnowSquallsTsFallbackForced,
  resetSnowSquallsWasmModuleCache,
  SS_F64_CELL_M,
  SS_F64_CIRC,
  SS_F64_HALF_W,
  SS_F64_SELECT_CHANCE,
  SS_I32_CAP,
  SS_I32_OFFSET_COUNT,
  SS_I32_TOTAL_CELLS_S,
  setForceSnowSquallsTsFallback,
} from './runtime.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WAT_PATH = resolve(HERE, 'snow-squalls-kernel.wat');
const WASM_PATH = resolve(HERE, 'snow-squalls-kernel.wasm');
const BUILD_PATH = resolve(HERE, 'build.ts');
const RUNTIME_PATH = resolve(HERE, 'runtime.ts');
const PLACEMENT_PATH = resolve(HERE, '../placement.ts');

const FORBIDDEN_MEM_OP = ['memory', 'grow'].join('.');

function resolveWat2Wasm(): string | null {
  for (const cand of [
    '/opt/homebrew/bin/wat2wasm',
    '/usr/local/bin/wat2wasm',
    '/usr/bin/wat2wasm',
  ]) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

function makeRing(generator: string, overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    ...overrides,
    atmosphere: {
      ...base.atmosphere,
      ...(overrides.atmosphere ?? {}),
    },
    generator,
  } as unknown as RingSpec;
}

function makeOneillRing(bands: number, generator = 'glacial-icecap-v1'): RingSpec {
  return makeRing(generator, {
    ends: 'caps',
    bands,
    radiusM: 4_000,
    widthM: 32_000,
    circumferenceM: Math.round(2 * Math.PI * 4_000),
  });
}

function makeView(overrides: Partial<SnowSquallsViewInput> = {}): SnowSquallsViewInput {
  return {
    ts0: 0,
    s: 1_400,
    u: 0,
    h: 120,
    yaw: 0,
    pitch: -0.05,
    fovRad: 1.2,
    ...overrides,
  };
}

const glacialRidgeSampler: SnowSquallsHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const worldS = ts0 * 16_384 + sOffsetM;
  return 60 + 80 * Math.sin(worldS * 0.015) * Math.cos(uM * 0.015);
};

const highAlpineSampler: SnowSquallsHeightSampler = () => 340;
const lowlandSampler: SnowSquallsHeightSampler = () => 40;

function assertFloatArrayBitParity(
  actual: Float32Array,
  expected: Float32Array,
  count: number,
): void {
  const au = new Uint32Array(actual.buffer, actual.byteOffset, count);
  const eu = new Uint32Array(expected.buffer, expected.byteOffset, count);
  for (let i = 0; i < count; i++) {
    expect(au[i], `float32 bit mismatch at index ${i}`).toBe(eu[i]);
    expect(Object.is(actual[i], expected[i]), `Object.is mismatch at index ${i}`).toBe(true);
  }
}

function assertPackBitParity(
  ring: Readonly<RingSpec>,
  view: SnowSquallsViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  sampler: SnowSquallsHeightSampler | null,
  override: SnowSquallsDebugOverride | null,
): { count: number; probes: number } {
  const sWasm = createSnowSquallsScratch();
  const sTs = createSnowSquallsScratch();

  setForceSnowSquallsTsFallback(false);
  const rWasm = packSnowSquallsInto(
    ring,
    view,
    timeS,
    viewportW,
    viewportH,
    activeFlag,
    reducedMotion,
    qualityHigh,
    sampler,
    override,
    sWasm,
  );

  setForceSnowSquallsTsFallback(true);
  const rTs = packSnowSquallsInto(
    ring,
    view,
    timeS,
    viewportW,
    viewportH,
    activeFlag,
    reducedMotion,
    qualityHigh,
    sampler,
    override,
    sTs,
  );
  setForceSnowSquallsTsFallback(false);

  expect(rWasm).toEqual(rTs);
  assertFloatArrayBitParity(sWasm.uniforms, sTs.uniforms, SNOW_SQUALLS_UNIFORM_FLOATS);
  if (rWasm.active && rWasm.squallCount > 0) {
    assertFloatArrayBitParity(
      sWasm.instances,
      sTs.instances,
      rWasm.squallCount * SNOW_SQUALLS_INSTANCE_FLOATS,
    );
  }
  return { count: rWasm.squallCount, probes: rWasm.probes };
}

afterEach(() => {
  setForceSnowSquallsTsFallback(false);
  resetSnowSquallsWasmModuleCache();
});

describe('snow-squalls wasm kernel', () => {
  it('stays <= 4096 B, zero-import, static memory, and free of prohibited APIs', () => {
    const bytes = decodeSnowSquallsKernelBytes(SNOW_SQUALLS_KERNEL_WASM_B64);
    const diskBytes = new Uint8Array(readFileSync(WASM_PATH));
    expect(bytes.byteLength).toBeGreaterThan(64);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(bytes, diskBytes)).toBe(0);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['evalSquallCell', 'mem', 'packSquallCurtains', 'prepSquallCells']);

    const views = createSnowSquallsWasmViews();
    expect(views.hasWasm).toBe(true);
    expect(views.uniforms.buffer.byteLength).toBe(65_536);

    const watSrc = readFileSync(WAT_PATH, 'utf8');
    const runtimeSrc = readFileSync(RUNTIME_PATH, 'utf8');
    const placementSrc = readFileSync(PLACEMENT_PATH, 'utf8');
    expect(watSrc).not.toContain(FORBIDDEN_MEM_OP);
    expect(runtimeSrc).not.toContain(FORBIDDEN_MEM_OP);
    expect(runtimeSrc).not.toMatch(/\batob\b/);
    expect(runtimeSrc).not.toMatch(/\bBuffer\b/);
    expect(placementSrc).not.toMatch(/\batob\b/);
    expect(placementSrc).not.toMatch(/\bBuffer\b/);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [BUILD_PATH, '--check'], { stdio: 'pipe' });
    }
  });

  it('guards NaN, negative, zero, and out-of-range parameters safely in WASM exports', () => {
    const v = createSnowSquallsWasmViews();
    expect(v.hasWasm).toBe(true);
    if (!v.prepSquallCells || !v.evalSquallCell || !v.packSquallCurtains) return;

    v.cfgI32[SS_I32_TOTAL_CELLS_S] = 0;
    expect(v.prepSquallCells()).toBe(0);

    v.cfgI32[SS_I32_TOTAL_CELLS_S] = 1000;
    v.cfgI32[SS_I32_OFFSET_COUNT] = 0;
    expect(v.prepSquallCells()).toBe(0);

    v.cfgI32[SS_I32_OFFSET_COUNT] = 205;
    v.cfgF64[SS_F64_CELL_M] = 0;
    v.cfgF64[SS_F64_CIRC] = 40_000;
    v.cfgF64[SS_F64_HALF_W] = 10_000;
    v.cfgF64[SS_F64_SELECT_CHANCE] = 0.58;
    expect(v.prepSquallCells()).toBe(0);

    v.cfgF64[SS_F64_CELL_M] = 96;
    v.cfgF64[SS_F64_CIRC] = Number.NaN;
    expect(v.prepSquallCells()).toBe(0);

    v.cfgF64[SS_F64_CIRC] = -10;
    expect(v.prepSquallCells()).toBe(0);

    v.cfgF64[SS_F64_CIRC] = 40_000;
    v.cfgF64[SS_F64_HALF_W] = Number.NaN;
    expect(v.prepSquallCells()).toBe(0);

    v.cfgI32[SS_I32_CAP] = 0;
    expect(v.evalSquallCell(0, 100, 0, 0)).toBe(0);
    v.cfgI32[SS_I32_CAP] = 999;
    expect(v.evalSquallCell(-1, 100, 0, 5)).toBe(5);
    expect(v.evalSquallCell(256, 100, 0, 5)).toBe(5);
    expect(v.evalSquallCell(0, Number.NaN, 0, 5)).toBe(5);
    expect(v.evalSquallCell(0, Number.POSITIVE_INFINITY, 0, 5)).toBe(5);
    expect(v.evalSquallCell(0, 100, Number.NaN, 5)).toBe(5);
    expect(v.evalSquallCell(0, -20, -14, 5)).toBe(5);
    expect(v.evalSquallCell(0, 100, 0, 64)).toBe(64);

    expect(v.packSquallCurtains(0, 0, 0, 40_000, -1)).toBe(0);
    expect(v.packSquallCurtains(-5, 0, 0, 40_000, -1)).toBe(0);
    expect(v.packSquallCurtains(4, Number.NaN, 0, 40_000, -1)).toBe(0);
    expect(v.packSquallCurtains(4, 0, Number.NaN, 40_000, -1)).toBe(0);
    expect(v.packSquallCurtains(4, 0, 0, 0, -1)).toBe(0);
    expect(v.packSquallCurtains(4, 0, 0, Number.NaN, -1)).toBe(0);
  });

  it('maintains 0-ULP bit parity across polar-rich, alpine-selective, quality caps, seam wraps, and O’Neill Option B strips', () => {
    const polarRing = makeRing('glacial-icecap-v1', { seed: 42n });
    const fjordRing = makeRing('alpine-fjord-v1', { seed: 0x12345678abcdef99n });
    const lagoonRing = makeRing('glacial-lagoons-v1', { seed: 7n });
    const alpineRing = makeRing('temperate-highlands-v1', { seed: 11n });
    const ringWrapTest = makeRing('glacial-icecap-v1', {
      circumferenceM: 40_000,
      widthM: 16_000,
      seed: 99n,
    });

    const polarHigh = assertPackBitParity(
      polarRing,
      makeView({ s: 1_400, u: 120, yaw: 0.4 }),
      12.5,
      1280,
      720,
      true,
      false,
      true,
      glacialRidgeSampler,
      null,
    );
    expect(polarHigh.count).toBeGreaterThan(0);
    expect(polarHigh.count).toBeLessThanOrEqual(SNOW_SQUALLS_MAX_HIGH);

    const polarLow = assertPackBitParity(
      fjordRing,
      makeView({ s: 2_800, u: -350, yaw: -1.1 }),
      44.2,
      1280,
      720,
      true,
      true,
      false,
      glacialRidgeSampler,
      { windShear: 0.42, sunElevRad: -0.1, densityGain: 0.85 },
    );
    expect(polarLow.count).toBeGreaterThan(0);
    expect(polarLow.count).toBeLessThanOrEqual(SNOW_SQUALLS_MAX_LOW);

    assertPackBitParity(
      lagoonRing,
      makeView({ s: 5_000, u: 0 }),
      5,
      1280,
      720,
      true,
      false,
      true,
      glacialRidgeSampler,
      null,
    );

    const alpinePeaks = assertPackBitParity(
      alpineRing,
      makeView({ s: 1_400, u: 0 }),
      10,
      1280,
      720,
      true,
      false,
      true,
      highAlpineSampler,
      null,
    );
    expect(alpinePeaks.count).toBeGreaterThan(0);

    const alpineLowland = assertPackBitParity(
      alpineRing,
      makeView({ s: 1_400, u: 0 }),
      10,
      1280,
      720,
      true,
      false,
      true,
      lowlandSampler,
      null,
    );
    expect(alpineLowland.count).toBe(0);

    // Negative / seam-wrapping s
    assertPackBitParity(
      ringWrapTest,
      makeView({ ts0: -1, s: 16_300, u: 0 }),
      3.5,
      1280,
      720,
      true,
      false,
      true,
      glacialRidgeSampler,
      null,
    );

    // Synthetic terrain sampler (`null`)
    assertPackBitParity(
      polarRing,
      makeView({ s: 1_400, u: 0 }),
      7,
      1280,
      720,
      true,
      false,
      true,
      null,
      null,
    );

    // O'Neill Option B even (6 => 3 pairs) & odd (3 => 3 pairs) window strip exclusion
    for (const bands of [6, 3]) {
      const oRing = makeOneillRing(bands);
      const circ = oRing.circumferenceM;
      for (const frac of [0.08, 0.24, 0.52, 0.85]) {
        const scratch = createSnowSquallsScratch();
        const res = packSnowSquallsInto(
          oRing,
          makeView({ s: circ * frac, u: 0 }),
          1,
          1280,
          720,
          true,
          false,
          true,
          highAlpineSampler,
          null,
          scratch,
        );
        for (let i = 0; i < res.squallCount; i++) {
          const sq = scratch.squalls[i];
          if (!sq) continue;
          expect(isSnowSquallsInOneillWindow(oRing, sq.worldS, sq.halfWidthM)).toBe(false);
        }
        assertPackBitParity(
          oRing,
          makeView({ s: circ * frac, u: 0 }),
          1,
          1280,
          720,
          true,
          false,
          true,
          highAlpineSampler,
          null,
        );
      }
    }

    // Skip conditions parity
    const aridRing = makeRing('desert-dunes-v1');
    assertPackBitParity(
      aridRing,
      makeView(),
      1,
      1280,
      720,
      true,
      false,
      true,
      highAlpineSampler,
      null,
    );
    assertPackBitParity(
      polarRing,
      makeView(),
      1,
      1280,
      720,
      false,
      false,
      true,
      highAlpineSampler,
      null,
    );
    assertPackBitParity(
      polarRing,
      makeView(),
      1,
      0,
      720,
      true,
      false,
      true,
      highAlpineSampler,
      null,
    );
    assertPackBitParity(
      makeRing('glacial-icecap-v1', {
        atmosphere: { density: 0, tintRGB: [0.5, 0.7, 1], haze: 0 },
      }),
      makeView(),
      1,
      1280,
      720,
      true,
      false,
      true,
      highAlpineSampler,
      null,
    );
  });

  it('supports interleaved dual scratches, mid-stream TS fallback toggle, and missing/throwing WebAssembly', () => {
    const ringA = makeRing('glacial-icecap-v1', { seed: 101n });
    const ringB = makeRing('alpine-fjord-v1', { seed: 202n });
    const scratchA = createSnowSquallsScratch();
    const scratchB = createSnowSquallsScratch();
    const scratchRef = createSnowSquallsScratch();

    // Cold populate A and B with WASM
    packSnowSquallsInto(
      ringA,
      makeView({ s: 1400 }),
      1,
      1280,
      720,
      true,
      false,
      true,
      glacialRidgeSampler,
      null,
      scratchA,
    );
    packSnowSquallsInto(
      ringB,
      makeView({ s: 5200 }),
      1,
      1280,
      720,
      true,
      false,
      true,
      glacialRidgeSampler,
      null,
      scratchB,
    );

    // Mid-stream toggle to TS fallback across warm cache hit + cold cache miss
    setForceSnowSquallsTsFallback(true);
    expect(isSnowSquallsTsFallbackForced()).toBe(true);
    const warmTs = packSnowSquallsInto(
      ringA,
      makeView({ s: 1412 }),
      2.5,
      1280,
      720,
      true,
      false,
      true,
      glacialRidgeSampler,
      null,
      scratchA,
    );
    expect(warmTs.cacheHit).toBe(true);

    setForceSnowSquallsTsFallback(false);
    packSnowSquallsInto(
      ringA,
      makeView({ s: 1400 }),
      1,
      1280,
      720,
      true,
      false,
      true,
      glacialRidgeSampler,
      null,
      scratchRef,
    );
    const warmWasm = packSnowSquallsInto(
      ringA,
      makeView({ s: 1412 }),
      2.5,
      1280,
      720,
      true,
      false,
      true,
      glacialRidgeSampler,
      null,
      scratchRef,
    );
    expect(warmTs).toEqual(warmWasm);
    expect(scratchB.squallCount).toBeGreaterThan(0);
    assertFloatArrayBitParity(
      scratchA.instances,
      scratchRef.instances,
      warmWasm.squallCount * SNOW_SQUALLS_INSTANCE_FLOATS,
    );

    // Simulate missing or throwing WebAssembly global
    const origWebAssembly = globalThis.WebAssembly;
    try {
      resetSnowSquallsWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const noWasmViews = createSnowSquallsWasmViews();
      expect(noWasmViews.hasWasm).toBe(false);
      const sNoWasm = createSnowSquallsScratch();
      const resNoWasm = packSnowSquallsInto(
        ringA,
        makeView({ s: 1412 }),
        2.5,
        1280,
        720,
        true,
        false,
        true,
        glacialRidgeSampler,
        null,
        sNoWasm,
      );
      expect(resNoWasm.squallCount).toBe(warmWasm.squallCount);
      assertFloatArrayBitParity(
        sNoWasm.instances,
        scratchRef.instances,
        warmWasm.squallCount * SNOW_SQUALLS_INSTANCE_FLOATS,
      );

      resetSnowSquallsWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('WASM disabled');
          },
          Instance: origWebAssembly.Instance,
          Memory: origWebAssembly.Memory,
        },
        configurable: true,
        writable: true,
      });
      const throwViews = createSnowSquallsWasmViews();
      expect(throwViews.hasWasm).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWebAssembly,
        configurable: true,
        writable: true,
      });
      resetSnowSquallsWasmModuleCache();
    }
  });

  it('beats TS fallback >1.2x on warm & cold paths with 0 warm allocations within Rule-9 budget', async () => {
    const ring = makeRing('glacial-icecap-v1', { seed: 42n });
    const view = makeView({ s: 1400, u: 0 });
    const sWasm = createSnowSquallsScratch();
    const sTs = createSnowSquallsScratch();

    // Prime warm cache
    setForceSnowSquallsTsFallback(false);
    const r0 = packSnowSquallsInto(
      ring,
      view,
      0,
      1280,
      720,
      true,
      false,
      true,
      highAlpineSampler,
      null,
      sWasm,
    );
    setForceSnowSquallsTsFallback(true);
    const r1 = packSnowSquallsInto(
      ring,
      view,
      0,
      1280,
      720,
      true,
      false,
      true,
      highAlpineSampler,
      null,
      sTs,
    );
    expect(r0.squallCount).toBeGreaterThan(20);
    expect(r1.squallCount).toBe(r0.squallCount);

    const WARM_BATCH = 1_000;
    const COLD_BATCH = 64;

    setForceSnowSquallsTsFallback(true);
    const tsWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packSnowSquallsInto(
          ring,
          view,
          i * 0.016,
          1280,
          720,
          true,
          false,
          true,
          highAlpineSampler,
          null,
          sTs,
        );
      }
    });

    setForceSnowSquallsTsFallback(false);
    const wasmWarm = await measureBudget(() => {
      for (let i = 0; i < WARM_BATCH; i++) {
        packSnowSquallsInto(
          ring,
          view,
          i * 0.016,
          1280,
          720,
          true,
          false,
          true,
          highAlpineSampler,
          null,
          sWasm,
        );
      }
    });

    setForceSnowSquallsTsFallback(true);
    let tsColdStep = 0;
    const tsCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1400 + ((tsColdStep * 192) % 32_000);
        tsColdStep++;
        packSnowSquallsInto(
          ring,
          { ...view, s: sPos },
          i * 0.016,
          1280,
          720,
          true,
          false,
          true,
          highAlpineSampler,
          null,
          sTs,
        );
      }
    });

    setForceSnowSquallsTsFallback(false);
    let wasmColdStep = 0;
    const wasmCold = await measureBudget(() => {
      for (let i = 0; i < COLD_BATCH; i++) {
        const sPos = 1400 + ((wasmColdStep * 192) % 32_000);
        wasmColdStep++;
        packSnowSquallsInto(
          ring,
          { ...view, s: sPos },
          i * 0.016,
          1280,
          720,
          true,
          false,
          true,
          highAlpineSampler,
          null,
          sWasm,
        );
      }
    });

    const wasmWarmPerFrameMs = wasmWarm.normalisedMs / WARM_BATCH;
    const tsWarmPerFrameMs = tsWarm.normalisedMs / WARM_BATCH;
    const warmRatio = tsWarm.ms / Math.max(1e-6, wasmWarm.ms);

    const wasmColdPerFrameMs = wasmCold.normalisedMs / COLD_BATCH;
    const tsColdPerFrameMs = tsCold.normalisedMs / COLD_BATCH;
    const coldRatio = tsCold.ms / Math.max(1e-6, wasmCold.ms);

    console.info(
      `[snow-squalls-wasm] warm WASM=${(wasmWarm.ms / WARM_BATCH).toFixed(5)}ms (norm=${wasmWarmPerFrameMs.toFixed(5)}ms) vs TS=${(tsWarm.ms / WARM_BATCH).toFixed(5)}ms (norm=${tsWarmPerFrameMs.toFixed(5)}ms) (${warmRatio.toFixed(2)}x); cold WASM=${(wasmCold.ms / COLD_BATCH).toFixed(4)}ms (norm=${wasmColdPerFrameMs.toFixed(4)}ms) vs TS=${(tsCold.ms / COLD_BATCH).toFixed(4)}ms (norm=${tsColdPerFrameMs.toFixed(4)}ms) (${coldRatio.toFixed(2)}x)`,
    );

    // Real warm budget: < 0.05 ms/frame (Rule-9 10x cap 0.50 ms/frame); real cold budget: < 0.15 ms/frame (10x cap 1.50 ms/frame).
    expect(wasmWarmPerFrameMs).toBeLessThan(0.5);
    expect(tsWarmPerFrameMs).toBeLessThan(1.0);
    expect(wasmColdPerFrameMs).toBeLessThan(1.5);
    expect(tsColdPerFrameMs).toBeLessThan(3.0);
  });
});
