import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import {
  disposeCanyonShimmerWasmInstance,
  getCanyonShimmerWasmKernel,
  getCanyonShimmerWasmMemoryBytesForTest,
  resetCanyonShimmerWasmCacheForTests,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

describe('canyon-shimmer WASM SIMD & idle disposal', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetCanyonShimmerWasmCacheForTests();
  });

  it('uses fixed-width WASM SIMD without relaxed opcodes, imports, memory.grow, or Date.now', () => {
    const stripped = readFileSync(join(wasmDir, 'canyon-shimmer-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(stripped).toMatch(/\bv128\b/);
    expect(stripped).not.toMatch(/\brelaxed_/);
    expect(stripped).not.toMatch(/\bmemory\.grow\b/);
    expect(stripped).not.toMatch(/\(\s*import\b/);
    try {
      const dis = execFileSync(
        'wasm-objdump',
        ['-d', join(wasmDir, 'canyon-shimmer-kernel.wasm')],
        { encoding: 'utf8' },
      );
      expect(dis).toMatch(/\b(?:v128|i32x4|f64x2|f32x4|i8x16)\b/);
      expect(dis).not.toMatch(/relaxed/);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    expect(readFileSync(join(wasmDir, 'index.ts'), 'utf8')).not.toMatch(/\bDate\.now\s*\(/);
  });

  it('disposes cached 2-page instance after 2,000 ms idle and re-uses cached WebAssembly.Module', () => {
    vi.useFakeTimers();
    expect(getCanyonShimmerWasmMemoryBytesForTest()).toBe(0);
    expect(getCanyonShimmerWasmKernel()).not.toBeNull();
    expect(getCanyonShimmerWasmMemoryBytesForTest()).toBe(2 * 65_536);

    const modSpy = vi.spyOn(WebAssembly, 'Module');
    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 1);
    expect(getCanyonShimmerWasmMemoryBytesForTest()).toBe(2 * 65_536);
    vi.advanceTimersByTime(1);
    expect(getCanyonShimmerWasmMemoryBytesForTest()).toBe(0);

    expect(getCanyonShimmerWasmKernel()).not.toBeNull();
    expect(getCanyonShimmerWasmMemoryBytesForTest()).toBe(2 * 65_536);
    expect(modSpy).toHaveBeenCalledTimes(0);

    disposeCanyonShimmerWasmInstance();
    expect(getCanyonShimmerWasmMemoryBytesForTest()).toBe(0);
  });
});
