// Zero-ULP differential parity, static 2-page WASM budget, Linux CI absent-wat2wasm safety,
// Option B 3L+3W cylinder parity, 1 AU seam parity, and Rule-9 measureBudget tests for
// `redwood-calderas-v1` WAT/WASM L0 tile kernel (Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { redwoodCalderasV1Generator } from '../redwood-calderas-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { REDWOOD_CALDERAS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeRedwoodCalderasWasmBase64,
  disposeRedwoodCalderasWasm,
  getRedwoodCalderasWasmBytes,
  getRedwoodCalderasWasmMemoryBytesForTest,
  getRedwoodCalderasWasmModule,
  REDWOOD_CALDERAS_WASM_MAX_BYTES,
  REDWOOD_CALDERAS_WASM_MAX_PAGES,
  resetRedwoodCalderasWasmForTest,
  setRedwoodCalderasWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectTilesZeroUlpEqual(
  a: ReturnType<typeof redwoodCalderasV1Generator.generateTile>,
  b: ReturnType<typeof redwoodCalderasV1Generator.generateTile>,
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

describe('redwood-calderas-kernel WAT/WASM module for redwood-calderas-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.useRealTimers();
    setRedwoodCalderasWasmDisabledForTest(false);
    resetRedwoodCalderasWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, fixed-width SIMD (0 Relaxed), static <= 2-page memory (0 memory.grow), atob/Buffer/Date.now-free, and passes --check', () => {
    const bytes = readFileSync(join(wasmDir, 'redwood-calderas-kernel.wasm'));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(REDWOOD_CALDERAS_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getRedwoodCalderasWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      const inst = new WebAssembly.Instance(mod);
      const mem = inst.exports.mem as WebAssembly.Memory;
      expect(mem.buffer.byteLength).toBe(REDWOOD_CALDERAS_WASM_MAX_PAGES * 65_536);
      expect(() => mem.grow(1)).toThrow();
    }

    const watSrc = readFileSync(join(wasmDir, 'redwood-calderas-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(watSrc).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "mem") 2 2)');
    expect(watSrc).toMatch(/\b(v128|i32x4|f64x2)\./);
    expect(watSrc).not.toContain('relaxed');

    const rtSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8').replace(/\/\/.*$/gm, '');
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);
    expect(rtSrc).toContain('createWasmIdleController');
    expect(decodeRedwoodCalderasWasmBase64(REDWOOD_CALDERAS_KERNEL_WASM_B64)).toEqual(
      getRedwoodCalderasWasmBytes(),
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
      ['small', { ...presets.small, generator: 'redwood-calderas-v1' }],
      ['bishop', { ...presets.bishop, generator: 'redwood-calderas-v1' }],
      ['great', { ...presets.great, generator: 'redwood-calderas-v1' }],
    ] as const) {
      const ctx = ringContext(ringSpecFromName(`redwood-wasm-${label}`, overrides).spec);
      for (const key of [
        { level: 0, ts: 0, tu: 0 },
        { level: 0, ts: -1, tu: 0 },
        { level: 0, ts: ctx.tilesAround0 - 1, tu: 12 },
        { level: 3, ts: 2, tu: -4 },
        { level: 6, ts: 1, tu: 0 },
        { level: 10, ts: 0, tu: 0 },
      ]) {
        setRedwoodCalderasWasmDisabledForTest(false);
        const w = redwoodCalderasV1Generator.generateTile(ctx, key);
        setRedwoodCalderasWasmDisabledForTest(true);
        const t = redwoodCalderasV1Generator.generateTile(ctx, key);
        expectTilesZeroUlpEqual(w, t, `${label} L${key.level} (${key.ts},${key.tu})`);
      }
    }
  });

  it('matches pure-TS 0-ULP across Option A & Option B 3L+3W cylinders (incl. glass, mullions, non-PoT L7 ts=2) and keeps buffers independent', () => {
    for (const [label, overrides] of [
      ['islandThree', { ...cylinderPresets.islandThree, generator: 'redwood-calderas-v1' }],
      [
        'islandThreeBanded',
        { ...cylinderPresets.islandThreeBanded, generator: 'redwood-calderas-v1' },
      ],
    ] as const) {
      const ctx = ringContext(ringSpecFromName(`redwood-wasm-${label}`, overrides).spec);
      for (const key of [
        { level: 0, ts: 0, tu: 0 },
        { level: 0, ts: Math.floor(ctx.tilesAround0 * 0.165), tu: 0 },
        { level: 0, ts: Math.floor(ctx.tilesAround0 * 0.25), tu: 0 },
        { level: 3, ts: 3, tu: 1 },
        { level: 7, ts: 2, tu: 0 },
      ]) {
        setRedwoodCalderasWasmDisabledForTest(false);
        const w = redwoodCalderasV1Generator.generateTile(ctx, key);
        setRedwoodCalderasWasmDisabledForTest(true);
        const t = redwoodCalderasV1Generator.generateTile(ctx, key);
        expectTilesZeroUlpEqual(w, t, `${label} L${key.level} (${key.ts},${key.tu})`);
      }
    }

    // Output buffer independence across sequential tile calls.
    setRedwoodCalderasWasmDisabledForTest(false);
    const ctx = ringContext(
      ringSpecFromName('redwood-wasm-indep', {
        ...presets.small,
        generator: 'redwood-calderas-v1',
      }).spec,
    );
    const t0 = redwoodCalderasV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    const snapH = t0.heights.slice();
    const snapM = t0.material.slice();
    const t1 = redwoodCalderasV1Generator.generateTile(ctx, { level: 0, ts: 17, tu: 4 });
    expect(t0.heights).toEqual(snapH);
    expect(t0.material).toEqual(snapM);
    expect(t0.heights).not.toBe(t1.heights);
    expect(t0.material).not.toBe(t1.material);
  });

  it('releases linear memory to 0 B after 1,000 ms idle timeout and preserves 0-ULP parity on re-instantiation', () => {
    vi.useFakeTimers();
    try {
      expect(getRedwoodCalderasWasmMemoryBytesForTest()).toBe(0);
      const ctx = ringContext(
        ringSpecFromName('redwood-wasm-idle', {
          ...presets.small,
          generator: 'redwood-calderas-v1',
        }).spec,
      );
      const key = { level: 0, ts: 5, tu: 2 };
      setRedwoodCalderasWasmDisabledForTest(false);
      const first = redwoodCalderasV1Generator.generateTile(ctx, key);
      expect(getRedwoodCalderasWasmMemoryBytesForTest()).toBe(
        REDWOOD_CALDERAS_WASM_MAX_PAGES * 65_536,
      );

      vi.advanceTimersByTime(999);
      expect(getRedwoodCalderasWasmMemoryBytesForTest()).toBe(
        REDWOOD_CALDERAS_WASM_MAX_PAGES * 65_536,
      );
      vi.advanceTimersByTime(1);
      expect(getRedwoodCalderasWasmMemoryBytesForTest()).toBe(0);

      const second = redwoodCalderasV1Generator.generateTile(ctx, key);
      expect(getRedwoodCalderasWasmMemoryBytesForTest()).toBe(
        REDWOOD_CALDERAS_WASM_MAX_PAGES * 65_536,
      );
      expectTilesZeroUlpEqual(second, first, 'idle re-instantiation');

      disposeRedwoodCalderasWasm();
      expect(getRedwoodCalderasWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('redwood-wasm-bench', {
        ...presets.small,
        generator: 'redwood-calderas-v1',
      }).spec,
    );
    setRedwoodCalderasWasmDisabledForTest(false);
    const wM = await measureBudget(
      () => redwoodCalderasV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 2 }),
      { rounds: 7, warmups: 2 },
    );
    setRedwoodCalderasWasmDisabledForTest(true);
    const tM = await measureBudget(
      () => redwoodCalderasV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 2 }),
      { rounds: 5, warmups: 1 },
    );
    setRedwoodCalderasWasmDisabledForTest(false);
    console.info(
      `[redwood-calderas-wasm] L0 tile: wasm=${wM.ms.toFixed(3)} ms (norm=${wM.normalisedMs.toFixed(3)} ms, factor=${wM.runnerFactor.toFixed(2)}) vs ts=${tM.ms.toFixed(3)} ms (~${(tM.ms / wM.ms).toFixed(1)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );
    expect(wM.normalisedMs).toBeLessThan(20);
  });
});
