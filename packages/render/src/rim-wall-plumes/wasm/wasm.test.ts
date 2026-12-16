// Bit-exact Uint32Array differential parity, static-memory WASM budget, fallback,
// Linux CI absent-wat2wasm safety, and Rule-9 measureBudget tests for `rim-wall-plumes/wasm`.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import { RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import { packRimWallPlumesInto } from '../model.ts';
import {
  createRimWallPlumesPackResult,
  createRimWallPlumesScratch,
  RIM_WALL_PLUMES_INSTANCE_FLOATS,
  RIM_WALL_PLUMES_MAX_INSTANCES,
} from '../types.ts';
import { resolveWat2Wasm } from './build.ts';
import { RIM_WALL_PLUMES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeRimWallPlumesWasmB64,
  disposeRimWallPlumesWasmInstance,
  getRimWallPlumesWasmBytes,
  getRimWallPlumesWasmRuntime,
  isRimWallPlumesWasmActive,
  RIM_WALL_PLUMES_WASM_MAX_BYTES,
  RIM_WALL_PLUMES_WASM_MAX_PAGES,
  resetRimWallPlumesWasmForTests,
  setForceRimWallPlumesTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectFloatArraysBitEqual(
  wasmArr: Float32Array,
  tsArr: Float32Array,
  countFloats: number,
): void {
  const waU32 = new Uint32Array(wasmArr.buffer, wasmArr.byteOffset, countFloats);
  const tsU32 = new Uint32Array(tsArr.buffer, tsArr.byteOffset, countFloats);
  for (let i = 0; i < countFloats; i++) {
    expect(waU32[i]).toBe(tsU32[i]);
  }
}

describe('render/rim-wall-plumes WASM kernel', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetRimWallPlumesWasmForTests();
  });

  it('keeps binary <= 4,096 B with 0 imports, static 1-page memory, fixed-width SIMD (0 relaxed), and matches .wat/.wasm', () => {
    const wasmBytes = readFileSync(join(wasmDir, 'plumes-kernel.wasm'));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(RIM_WALL_PLUMES_WASM_MAX_BYTES);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(RIM_WALL_PLUMES_WASM_MAX_PAGES * 65_536);
    expect(() => mem.grow(1)).toThrow();

    const watSrc = readFileSync(join(wasmDir, 'plumes-kernel.wat'), 'utf8').replace(/;;.*$/gm, '');
    expect(watSrc).not.toContain('memory.grow');
    expect(watSrc).toMatch(/\b(v128|f64x2|f32x4|i32x4|i8x16)\./);
    expect(watSrc).not.toMatch(/relaxed_/);
    const rtSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8').replace(/\/\/.*$/gm, '');
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    expect(rtSrc).not.toContain('Date.now');
    expect(decodeRimWallPlumesWasmB64(RIM_WALL_PLUMES_KERNEL_WASM_B64)).toEqual(
      getRimWallPlumesWasmBytes(),
    );
    expect(isRimWallPlumesWasmActive()).toBe(true);

    const wat2wasm = resolveWat2Wasm();
    if (wat2wasm !== null) {
      const checkOut = execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
        encoding: 'utf8',
      });
      expect(checkOut).toContain('OK: plumes-kernel.wasm');
    }
  });

  it('matches pure-TS 0-ULP across open-ring, Option A, Option B (bands 6 & 3), frustum cull, 1 AU seam, and missing WebAssembly', () => {
    const base = debugRing();
    const cases: Array<{
      ring: RingSpec;
      camS: number;
      camU: number;
      camH: number;
      yaw: number;
      pitch: number;
    }> = [
      {
        ring: { ...base, widthM: 40_000 },
        camS: 1_240,
        camU: 15_000,
        camH: 600,
        yaw: Math.PI * 0.5,
        pitch: 0.05,
      },
      {
        ring: {
          ...base,
          radiusM: 2_400,
          circumferenceM: 2 * Math.PI * 2_400,
          widthM: 18_000,
          ends: 'caps',
          bands: 0,
        },
        camS: 3_500,
        camU: 0,
        camH: 400,
        yaw: Math.PI * 0.5,
        pitch: 0.08,
      },
      {
        ring: {
          ...base,
          radiusM: 2_400,
          circumferenceM: 2 * Math.PI * 2_400,
          widthM: 18_000,
          ends: 'caps',
          bands: 6,
        },
        camS: 2 * Math.PI * 2_400 * (1 / 12),
        camU: 5_500,
        camH: 400,
        yaw: Math.PI * 0.5,
        pitch: 0.08,
      },
      {
        ring: {
          ...base,
          radiusM: 2_400,
          circumferenceM: 2 * Math.PI * 2_400,
          widthM: 18_000,
          ends: 'caps',
          bands: 3,
        },
        camS: 2 * Math.PI * 2_400 * (1 / 12),
        camU: -5_500,
        camH: 400,
        yaw: -Math.PI * 0.5,
        pitch: 0.08,
      },
      {
        ring: { ...base, radiusM: 149_597_870_700, circumferenceM: 9.4e11, widthM: 40_000 },
        camS: 9.4e11 - 400,
        camU: 16_000,
        camH: 600,
        yaw: Math.PI * 0.5,
        pitch: 0.04,
      },
      {
        ring: { ...base, widthM: 40_000 },
        camS: 1_240,
        camU: 15_000,
        camH: 600,
        yaw: -Math.PI * 0.5, // looking strictly away -> frustum culled
        pitch: -0.2,
      },
    ];

    const wasmOut = new Float32Array(
      RIM_WALL_PLUMES_MAX_INSTANCES * RIM_WALL_PLUMES_INSTANCE_FLOATS,
    );
    const tsOut = new Float32Array(RIM_WALL_PLUMES_MAX_INSTANCES * RIM_WALL_PLUMES_INSTANCE_FLOATS);
    const scratch = createRimWallPlumesScratch();
    const resW = createRimWallPlumesPackResult();
    const resT = createRimWallPlumesPackResult();

    for (const c of cases) {
      wasmOut.fill(0);
      tsOut.fill(0);
      setForceRimWallPlumesTsFallback(false);
      packRimWallPlumesInto(
        wasmOut,
        scratch,
        resW,
        c.ring,
        c.camS,
        c.camU,
        c.camH,
        c.yaw,
        c.pitch,
        1.15,
        16 / 9,
        true,
      );
      setForceRimWallPlumesTsFallback(true);
      packRimWallPlumesInto(
        tsOut,
        scratch,
        resT,
        c.ring,
        c.camS,
        c.camU,
        c.camH,
        c.yaw,
        c.pitch,
        1.15,
        16 / 9,
        true,
      );
      expect(resW.skipReason).toBe(resT.skipReason);
      expect(resW.habitatMode).toBe(resT.habitatMode);
      expect(resW.visibleCount).toBe(resT.visibleCount);
      expect(resW.excludedOptionB).toBe(resT.excludedOptionB);
      expect(resW.frustumCulled).toBe(resT.frustumCulled);
      expect(resW.maxPlumeTopM).toBe(resT.maxPlumeTopM);
      expectFloatArraysBitEqual(
        wasmOut,
        tsOut,
        resW.visibleCount * RIM_WALL_PLUMES_INSTANCE_FLOATS,
      );
    }

    const g = globalThis as { WebAssembly?: unknown };
    const origWa = g.WebAssembly;
    try {
      g.WebAssembly = undefined;
      resetRimWallPlumesWasmForTests();
      expect(isRimWallPlumesWasmActive()).toBe(false);
      packRimWallPlumesInto(
        wasmOut,
        scratch,
        resW,
        cases[0]?.ring ?? base,
        1_240,
        15_000,
        600,
        Math.PI * 0.5,
        0.05,
        1.15,
        16 / 9,
        true,
      );
      expect(resW.visibleCount).toBeGreaterThan(0);
    } finally {
      g.WebAssembly = origWa;
      resetRimWallPlumesWasmForTests();
    }
  });

  it('beats TS cleanly across open-ring and Option B within Rule-9 measureBudget limits', async () => {
    const base = debugRing();
    const openRing: RingSpec = { ...base, widthM: 40_000 };
    const optBRing: RingSpec = {
      ...base,
      radiusM: 3_200,
      circumferenceM: 20_000,
      widthM: 12_000,
      ends: 'caps',
      bands: 6,
    };
    const out = new Float32Array(RIM_WALL_PLUMES_MAX_INSTANCES * RIM_WALL_PLUMES_INSTANCE_FLOATS);
    const scratch = createRimWallPlumesScratch();
    const res = createRimWallPlumesPackResult();
    const N = 400;

    setForceRimWallPlumesTsFallback(false);
    const wOpen = await measureBudget(
      () => {
        for (let k = 0; k < N; k++) {
          packRimWallPlumesInto(
            out,
            scratch,
            res,
            openRing,
            1000 + k,
            15_000,
            600,
            Math.PI * 0.5,
            0.05,
            1.15,
            16 / 9,
            true,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setForceRimWallPlumesTsFallback(true);
    const tOpen = await measureBudget(
      () => {
        for (let k = 0; k < N; k++) {
          packRimWallPlumesInto(
            out,
            scratch,
            res,
            openRing,
            1000 + k,
            15_000,
            600,
            Math.PI * 0.5,
            0.05,
            1.15,
            16 / 9,
            true,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    setForceRimWallPlumesTsFallback(false);
    const wOptB = await measureBudget(
      () => {
        for (let k = 0; k < N; k++) {
          packRimWallPlumesInto(
            out,
            scratch,
            res,
            optBRing,
            1000 + k,
            0,
            400,
            Math.PI * 0.5,
            0.05,
            1.15,
            16 / 9,
            true,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setForceRimWallPlumesTsFallback(true);
    const tOptB = await measureBudget(
      () => {
        for (let k = 0; k < N; k++) {
          packRimWallPlumesInto(
            out,
            scratch,
            res,
            optBRing,
            1000 + k,
            0,
            400,
            Math.PI * 0.5,
            0.05,
            1.15,
            16 / 9,
            true,
          );
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const wOpenUs = (wOpen.normalisedMs * 1000) / N;
    const tOpenUs = (tOpen.normalisedMs * 1000) / N;
    const wOptBUs = (wOptB.normalisedMs * 1000) / N;
    const tOptBUs = (tOptB.normalisedMs * 1000) / N;
    console.info(
      `[rim-wall-plumes-wasm] open: WASM=${wOpenUs.toFixed(3)}us vs TS=${tOpenUs.toFixed(3)}us (${(tOpenUs / wOpenUs).toFixed(2)}x); optB: WASM=${wOptBUs.toFixed(3)}us vs TS=${tOptBUs.toFixed(3)}us (${(tOptBUs / wOptBUs).toFixed(2)}x)`,
    );
    expect(wOpen.normalisedMs / N).toBeLessThan(0.8);
    expect(wOptB.normalisedMs / N).toBeLessThan(0.8);
  });

  it('disposes the 64 KiB instance after idle and re-instantiates from cached Module without recompiling', () => {
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');

    const r1 = getRimWallPlumesWasmRuntime();
    expect(r1).not.toBeNull();
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 50);
    expect(getRimWallPlumesWasmRuntime()).toBe(r1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS + 10);
    const r2 = getRimWallPlumesWasmRuntime();
    expect(r2).not.toBeNull();
    expect(r2).not.toBe(r1);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(2);

    disposeRimWallPlumesWasmInstance();
    const r3 = getRimWallPlumesWasmRuntime();
    expect(r3).not.toBeNull();
    expect(r3).not.toBe(r2);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(3);
  });
});
