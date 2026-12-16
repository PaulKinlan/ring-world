// Zero-ULP differential parity, static 2-page WASM budget, Linux CI absent-wat2wasm safety,
// Option B 3L+3W cylinder parity, 1 AU seam parity, and Rule-9 measureBudget tests for
// `bioluminescent-fjords-v1` WAT/WASM L0 tile kernel (Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { bioluminescentFjordsV1Generator } from '../bioluminescent-fjords-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { BIOLUMINESCENT_FJORDS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  BIOLUMINESCENT_FJORDS_WASM_MAX_BYTES,
  BIOLUMINESCENT_FJORDS_WASM_MAX_PAGES,
  decodeBioluminescentFjordsWasmBase64,
  disposeBioluminescentFjordsWasmInstance,
  getBioluminescentFjordsTileRuntime,
  getBioluminescentFjordsWasmBytes,
  getBioluminescentFjordsWasmMemoryBytesForTest,
  getBioluminescentFjordsWasmModule,
  resetBioluminescentFjordsWasmForTest,
  setBioluminescentFjordsWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectTilesZeroUlpEqual(
  a: ReturnType<typeof bioluminescentFjordsV1Generator.generateTile>,
  b: ReturnType<typeof bioluminescentFjordsV1Generator.generateTile>,
  label: string,
): void {
  expect(a.heights.length, `${label} heights length`).toBe(b.heights.length);
  for (let i = 0; i < a.heights.length; i++) {
    expect(Object.is(a.heights[i], b.heights[i]), `${label} height[${i}]`).toBe(true);
  }
  expect(a.material, `${label} material`).toEqual(b.material);
  expect(Object.is(a.minH, b.minH), `${label} minH`).toBe(true);
  expect(Object.is(a.maxH, b.maxH), `${label} maxH`).toBe(true);
}

describe('bioluminescent-fjords-kernel WAT/WASM module for bioluminescent-fjords-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    setBioluminescentFjordsWasmDisabledForTest(false);
    resetBioluminescentFjordsWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), atob/Buffer-free, and passes --check', () => {
    const bytes = readFileSync(join(wasmDir, 'bioluminescent-fjords-kernel.wasm'));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(BIOLUMINESCENT_FJORDS_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getBioluminescentFjordsWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      const inst = new WebAssembly.Instance(mod);
      const mem = inst.exports.mem as WebAssembly.Memory;
      expect(mem.buffer.byteLength).toBe(BIOLUMINESCENT_FJORDS_WASM_MAX_PAGES * 65_536);
      expect(() => mem.grow(1)).toThrow();
    }

    const watSrc = readFileSync(join(wasmDir, 'bioluminescent-fjords-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(watSrc).not.toContain('memory.grow');

    const rtSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8').replace(/\/\/.*$/gm, '');
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    expect(decodeBioluminescentFjordsWasmBase64(BIOLUMINESCENT_FJORDS_KERNEL_WASM_B64)).toEqual(
      getBioluminescentFjordsWasmBytes(),
    );

    if (resolveWat2Wasm() !== null) {
      const out = execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
        encoding: 'utf8',
      });
      expect(out).toContain('wasm check passed');
    }
  });

  it('matches pure-TS 0-ULP across open rings (small, bishop, great), s = 0 / C seams, and coarse/fine LODs', () => {
    for (const [label, overrides] of [
      ['small', { ...presets.small, generator: 'bioluminescent-fjords-v1' }],
      ['bishop', { ...presets.bishop, generator: 'bioluminescent-fjords-v1' }],
      ['great', { ...presets.great, generator: 'bioluminescent-fjords-v1' }],
    ] as const) {
      const ctx = ringContext(ringSpecFromName(`fjords-wasm-${label}`, overrides).spec);
      for (const key of [
        { level: 0, ts: 0, tu: 0 },
        { level: 0, ts: -1, tu: 0 },
        { level: 0, ts: ctx.tilesAround0 - 1, tu: 12 },
        { level: 3, ts: 2, tu: -4 },
        { level: 6, ts: 1, tu: 0 },
        { level: 10, ts: 0, tu: 0 },
      ]) {
        setBioluminescentFjordsWasmDisabledForTest(false);
        const w = bioluminescentFjordsV1Generator.generateTile(ctx, key);
        setBioluminescentFjordsWasmDisabledForTest(true);
        const t = bioluminescentFjordsV1Generator.generateTile(ctx, key);
        expectTilesZeroUlpEqual(w, t, `${label} L${key.level} (${key.ts},${key.tu})`);
      }
    }
  });

  it('matches pure-TS 0-ULP across Option A & Option B 3L+3W cylinders (incl. glass, mullions, non-PoT L7 ts=2) and keeps buffers independent', () => {
    for (const [label, overrides] of [
      ['islandThree', { ...cylinderPresets.islandThree, generator: 'bioluminescent-fjords-v1' }],
      [
        'islandThreeBanded',
        { ...cylinderPresets.islandThreeBanded, generator: 'bioluminescent-fjords-v1' },
      ],
    ] as const) {
      const ctx = ringContext(ringSpecFromName(`fjords-wasm-${label}`, overrides).spec);
      for (const key of [
        { level: 0, ts: 0, tu: 0 },
        { level: 0, ts: Math.floor(ctx.tilesAround0 * 0.165), tu: 0 },
        { level: 0, ts: Math.floor(ctx.tilesAround0 * 0.25), tu: 0 },
        { level: 3, ts: 3, tu: 1 },
        { level: 7, ts: 2, tu: 0 },
      ]) {
        setBioluminescentFjordsWasmDisabledForTest(false);
        const w = bioluminescentFjordsV1Generator.generateTile(ctx, key);
        setBioluminescentFjordsWasmDisabledForTest(true);
        const t = bioluminescentFjordsV1Generator.generateTile(ctx, key);
        expectTilesZeroUlpEqual(w, t, `${label} L${key.level} (${key.ts},${key.tu})`);
      }
    }

    // Output buffer independence across sequential tile calls.
    setBioluminescentFjordsWasmDisabledForTest(false);
    const ctx = ringContext(
      ringSpecFromName('fjords-wasm-indep', {
        ...presets.small,
        generator: 'bioluminescent-fjords-v1',
      }).spec,
    );
    const t0 = bioluminescentFjordsV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    const snapH = t0.heights.slice();
    const snapM = t0.material.slice();
    const t1 = bioluminescentFjordsV1Generator.generateTile(ctx, { level: 0, ts: 17, tu: 4 });
    expect(t0.heights).toEqual(snapH);
    expect(t0.material).toEqual(snapM);
    expect(t0.heights).not.toBe(t1.heights);
    expect(t0.material).not.toBe(t1.material);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('fjords-wasm-bench', {
        ...presets.small,
        generator: 'bioluminescent-fjords-v1',
      }).spec,
    );
    setBioluminescentFjordsWasmDisabledForTest(false);
    const wM = await measureBudget(
      () => bioluminescentFjordsV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 2 }),
      { rounds: 7, warmups: 2 },
    );
    setBioluminescentFjordsWasmDisabledForTest(true);
    const tM = await measureBudget(
      () => bioluminescentFjordsV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 2 }),
      { rounds: 5, warmups: 1 },
    );
    setBioluminescentFjordsWasmDisabledForTest(false);
    console.info(
      `[bioluminescent-fjords-wasm] L0 tile: wasm=${wM.ms.toFixed(3)} ms (norm=${wM.normalisedMs.toFixed(3)} ms, factor=${wM.runnerFactor.toFixed(2)}) vs ts=${tM.ms.toFixed(3)} ms (~${(tM.ms / wM.ms).toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );
    expect(wM.normalisedMs).toBeLessThan(20);
  });

  it('releases linear memory to 0 B after idle timeout, rejects mem.grow past 2 pages, and meets L6 budget', async () => {
    resetBioluminescentFjordsWasmForTest();
    expect(getBioluminescentFjordsWasmMemoryBytesForTest()).toBe(0);

    vi.useFakeTimers();
    try {
      const { spec } = ringSpecFromName('fjords-idle', {
        ...presets.small,
        generator: 'bioluminescent-fjords-v1',
      });
      const ctx = ringContext(spec);
      const first = bioluminescentFjordsV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
      expect(getBioluminescentFjordsWasmMemoryBytesForTest()).toBe(
        BIOLUMINESCENT_FJORDS_WASM_MAX_PAGES * 65_536,
      );

      const rt = getBioluminescentFjordsTileRuntime(ctx, 8);
      expect(rt).not.toBeNull();
      expect(() => rt?.exports.mem.grow(1)).toThrow(RangeError);

      vi.advanceTimersByTime(999);
      expect(getBioluminescentFjordsWasmMemoryBytesForTest()).toBe(
        BIOLUMINESCENT_FJORDS_WASM_MAX_PAGES * 65_536,
      );
      vi.advanceTimersByTime(1);
      expect(getBioluminescentFjordsWasmMemoryBytesForTest()).toBe(0);

      const second = bioluminescentFjordsV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
      expect(getBioluminescentFjordsWasmMemoryBytesForTest()).toBe(
        BIOLUMINESCENT_FJORDS_WASM_MAX_PAGES * 65_536,
      );
      expect(second.heights).toEqual(first.heights);
      expect(second.material).toEqual(first.material);

      disposeBioluminescentFjordsWasmInstance();
      expect(getBioluminescentFjordsWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
    }

    const { spec: perfSpec } = ringSpecFromName('fjords-perf-l6', {
      ...presets.small,
      generator: 'bioluminescent-fjords-v1',
    });
    const perfCtx = ringContext(perfSpec);
    const l6Key = { level: 6, ts: 14, tu: 0 };
    const l6Wasm = await measureBudget(() => {
      bioluminescentFjordsV1Generator.generateTile(perfCtx, l6Key);
    });
    expect(l6Wasm.normalisedMs).toBeLessThan(20);
  });
});
