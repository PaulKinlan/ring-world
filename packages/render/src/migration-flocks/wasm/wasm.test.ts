import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import { packMigrationFlocksInto } from '../model.ts';
import {
  createMigrationFlocksPackResult,
  createMigrationFlocksScratch,
  MIGRATION_FLOCKS_INSTANCE_FLOATS,
  MIGRATION_FLOCKS_MAX_INSTANCES,
} from '../types.ts';
import { resolveWat2Wasm } from './build.ts';
import { RENDER_FLOCKS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeBase64Pure,
  disposeMigrationFlocksWasmInstance,
  FLOCKS_KERNEL_WASM_BYTE_LENGTH,
  isMigrationFlocksWasmActive,
  isMigrationFlocksWasmAvailable,
  resetMigrationFlocksWasmRuntimeForTest,
  setMigrationFlocksWasmEnabled,
} from './runtime.ts';

function uint32Words(f32: Float32Array, count: number): number[] {
  const words = new Uint32Array(
    f32.buffer,
    f32.byteOffset,
    count * MIGRATION_FLOCKS_INSTANCE_FLOATS,
  );
  return Array.from(words);
}

describe('render/migration-flocks WAT/WASM 60 Hz kernel', () => {
  const savedWebAssembly = globalThis.WebAssembly;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: savedWebAssembly,
      configurable: true,
      writable: true,
    });
    resetMigrationFlocksWasmRuntimeForTest();
  });

  it('compiles synchronously under <= 4,096 B with zero host imports, fixed-width SIMD (0 relaxed), and static 1-page memory', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'flocks-kernel.wasm')));
    const b64Bytes = decodeBase64Pure(RENDER_FLOCKS_KERNEL_WASM_B64);

    expect(diskBytes.byteLength).toBeGreaterThan(0);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(FLOCKS_KERNEL_WASM_BYTE_LENGTH).toBe(diskBytes.byteLength);
    expect(b64Bytes).toEqual(diskBytes);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toEqual(expect.arrayContaining(['memory', 'pack_flocks']));

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    const watCode = readFileSync(join(wasmDir, 'flocks-kernel.wat'), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith(';;'))
      .join('\n');
    expect(watCode).not.toContain('memory.grow');
    expect(watCode).toMatch(/\b(v128|f64x2|f32x4|i32x4|i8x16)\./);
    expect(watCode).not.toMatch(/relaxed_/);
    const rtSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    expect(rtSrc).not.toContain('Date.now');

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    resetMigrationFlocksWasmRuntimeForTest();
    expect(isMigrationFlocksWasmAvailable()).toBe(true);
    expect(isMigrationFlocksWasmActive()).toBe(true);
    setMigrationFlocksWasmEnabled(false);
    expect(isMigrationFlocksWasmActive()).toBe(false);
    expect(isMigrationFlocksWasmAvailable()).toBe(true);
  });

  it('matches pure-TS across ring presets, Option B strips, large coordinates, and animTimes', () => {
    const rawSmall = ringSpecFromName('flocks-wasm-small', { ringClass: 'small' }).spec;
    const rawGreat = ringSpecFromName('flocks-wasm-great', { ringClass: 'great' }).spec;
    const smallSpec: RingSpec = {
      ...rawSmall,
      condition: 'pristine',
      atmosphere: { ...rawSmall.atmosphere, density: 1.0 },
    };
    const greatSpec: RingSpec = {
      ...rawGreat,
      condition: 'pristine',
      atmosphere: { ...rawGreat.atmosphere, density: 1.0 },
    };
    const cylEvenSpec: RingSpec = {
      ...smallSpec,
      ends: 'caps',
      bands: 6,
      radiusM: 2_400,
      circumferenceM: 2 * Math.PI * 2_400,
      widthM: 12_000,
    };
    const cylOddSpec: RingSpec = { ...cylEvenSpec, bands: 3 };

    const scenarios = [
      { spec: smallSpec, camS: 1000, camU: 50, camH: 220, yaw: 0.3, pitch: 0.15, timeS: 0 },
      { spec: smallSpec, camS: 5000, camU: -120, camH: 450, yaw: -1.2, pitch: 0.22, timeS: 34.5 },
      {
        spec: greatSpec,
        camS: 9.6e11 - 400,
        camU: 100,
        camH: 800,
        yaw: 0.0,
        pitch: 0.1,
        timeS: 912.25,
      },
      {
        spec: cylEvenSpec,
        camS: cylEvenSpec.circumferenceM * 0.25,
        camU: 0,
        camH: 250,
        yaw: 0.2,
        pitch: 0.12,
        timeS: 18,
      },
      {
        spec: cylOddSpec,
        camS: cylOddSpec.circumferenceM * 0.08,
        camU: 20,
        camH: 300,
        yaw: 1.5,
        pitch: 0.08,
        timeS: 42,
      },
    ];

    const outWasm = new Float32Array(
      MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_FLOATS,
    );
    const outTs = new Float32Array(
      MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_FLOATS,
    );
    const scratchW = createMigrationFlocksScratch();
    const scratchT = createMigrationFlocksScratch();
    const resW = createMigrationFlocksPackResult();
    const resT = createMigrationFlocksPackResult();
    let totalVisible = 0;

    for (const sc of scenarios) {
      setMigrationFlocksWasmEnabled(true);
      packMigrationFlocksInto(
        outWasm,
        scratchW,
        resW,
        sc.spec,
        sc.camS,
        sc.camU,
        sc.camH,
        sc.yaw,
        sc.pitch,
        1.15,
        16 / 9,
        sc.timeS,
        { intensity: 0.9, seasonQuarter: 2 },
        true,
      );

      setMigrationFlocksWasmEnabled(false);
      packMigrationFlocksInto(
        outTs,
        scratchT,
        resT,
        sc.spec,
        sc.camS,
        sc.camU,
        sc.camH,
        sc.yaw,
        sc.pitch,
        1.15,
        16 / 9,
        sc.timeS,
        { intensity: 0.9, seasonQuarter: 2 },
        true,
      );

      expect(resW).toEqual(resT);
      expect(uint32Words(outWasm, resW.visibleCount)).toEqual(
        uint32Words(outTs, resT.visibleCount),
      );
      totalVisible += resW.visibleCount;
    }
    expect(totalVisible).toBeGreaterThan(200);
  });

  it('degrades transparently to pure-TS when WebAssembly is unavailable or throws', () => {
    const rawSpec = ringSpecFromName('flocks-wasm-fallback', { ringClass: 'small' }).spec;
    const spec: RingSpec = {
      ...rawSpec,
      condition: 'pristine',
      atmosphere: { ...rawSpec.atmosphere, density: 1.0 },
    };
    const outRef = new Float32Array(
      MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_FLOATS,
    );
    const outTest = new Float32Array(
      MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_FLOATS,
    );
    const scratch = createMigrationFlocksScratch();
    const resRef = createMigrationFlocksPackResult();
    const resTest = createMigrationFlocksPackResult();

    setMigrationFlocksWasmEnabled(false);
    packMigrationFlocksInto(
      outRef,
      scratch,
      resRef,
      spec,
      1200,
      0,
      240,
      0.1,
      0.14,
      1.15,
      16 / 9,
      15.5,
      { intensity: 0.95, seasonQuarter: 1 },
      true,
    );
    expect(resRef.visibleCount).toBeGreaterThan(0);
    const refWords = uint32Words(outRef, resRef.visibleCount);

    // Missing WebAssembly global
    resetMigrationFlocksWasmRuntimeForTest();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(isMigrationFlocksWasmAvailable()).toBe(false);
    expect(isMigrationFlocksWasmActive()).toBe(false);
    packMigrationFlocksInto(
      outTest,
      scratch,
      resTest,
      spec,
      1200,
      0,
      240,
      0.1,
      0.14,
      1.15,
      16 / 9,
      15.5,
      { intensity: 0.95, seasonQuarter: 1 },
      true,
    );
    expect(uint32Words(outTest, resTest.visibleCount)).toEqual(refWords);

    // Throwing WebAssembly.Module constructor
    resetMigrationFlocksWasmRuntimeForTest();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: {
        Module: () => {
          throw new Error('blocked');
        },
        Instance: savedWebAssembly.Instance,
        Memory: savedWebAssembly.Memory,
      },
      configurable: true,
      writable: true,
    });
    expect(isMigrationFlocksWasmAvailable()).toBe(false);
    packMigrationFlocksInto(
      outTest,
      scratch,
      resTest,
      spec,
      1200,
      0,
      240,
      0.1,
      0.14,
      1.15,
      16 / 9,
      15.5,
      { intensity: 0.95, seasonQuarter: 1 },
      true,
    );
    expect(uint32Words(outTest, resTest.visibleCount)).toEqual(refWords);
  });

  it('accelerates 60 Hz packMigrationFlocksInto within Rule-9 10x ceiling via measureBudget', async () => {
    const rawBench = ringSpecFromName('flocks-wasm-bench', { ringClass: 'small' }).spec;
    const spec: RingSpec = {
      ...rawBench,
      condition: 'pristine',
      atmosphere: { ...rawBench.atmosphere, density: 1.0 },
    };
    const out = new Float32Array(MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_FLOATS);
    const scratch = createMigrationFlocksScratch();
    const res = createMigrationFlocksPackResult();
    const state = { intensity: 1.0, seasonQuarter: 2 };

    const iters = 1_000;
    let sink = 0;

    setMigrationFlocksWasmEnabled(true);
    const mWasm = await measureBudget(
      () => {
        for (let k = 0; k < iters; k++) {
          packMigrationFlocksInto(
            out,
            scratch,
            res,
            spec,
            1000 + k * 0.25,
            40,
            240,
            0.05,
            0.12,
            1.15,
            16 / 9,
            10.0 + k * 0.016,
            state,
            true,
            { maxInstances: 320 },
          );
          sink += res.visibleCount;
        }
      },
      { warmups: 2, rounds: 8 },
    );

    setMigrationFlocksWasmEnabled(false);
    const mTs = await measureBudget(
      () => {
        for (let k = 0; k < iters; k++) {
          packMigrationFlocksInto(
            out,
            scratch,
            res,
            spec,
            1000 + k * 0.25,
            40,
            240,
            0.05,
            0.12,
            1.15,
            16 / 9,
            10.0 + k * 0.016,
            state,
            true,
            { maxInstances: 320 },
          );
          sink += res.visibleCount;
        }
      },
      { warmups: 2, rounds: 8 },
    );
    expect(sink).toBeGreaterThan(0);

    const usWasm = (mWasm.normalisedMs * 1000) / iters;
    const usTs = (mTs.normalisedMs * 1000) / iters;
    console.info(
      `[render/migration-flocks-wasm] 60Hz pack: WASM=${usWasm.toFixed(3)} us vs TS=${usTs.toFixed(3)} us (${(usTs / usWasm).toFixed(2)}x)`,
    );
    // Real 60 Hz migration-flocks pack budget: < 150 us/frame (10x Rule-9 CI ceiling 1500 us).
    expect(usWasm).toBeLessThan(1500);
  });

  it('defers base64 decode and LUT build lazily until first WASM use (#5645)', async () => {
    vi.resetModules();
    const fillSpy = vi.spyOn(Int16Array.prototype, 'fill');
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      const rt = await import('./runtime.ts');
      expect(fillSpy).not.toHaveBeenCalled();
      expect(modSpy).not.toHaveBeenCalled();
      expect(rt.FLOCKS_KERNEL_WASM_BYTE_LENGTH).toBeGreaterThan(0);
      expect(fillSpy).not.toHaveBeenCalled();

      expect(rt.isMigrationFlocksWasmAvailable()).toBe(true);
      expect(fillSpy).toHaveBeenCalledTimes(1);
      expect(modSpy).toHaveBeenCalledTimes(1);
    } finally {
      fillSpy.mockRestore();
      modSpy.mockRestore();
    }
  });

  it('disposes the 64 KiB instance after idle and re-instantiates from cached Module without recompiling', () => {
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');

    expect(isMigrationFlocksWasmActive()).toBe(true);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 50);
    expect(isMigrationFlocksWasmActive()).toBe(true);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS + 10);
    expect(isMigrationFlocksWasmActive()).toBe(true);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(2);

    disposeMigrationFlocksWasmInstance();
    expect(isMigrationFlocksWasmActive()).toBe(true);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(3);
  });
});
