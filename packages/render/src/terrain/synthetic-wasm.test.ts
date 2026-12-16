// WAT/WASM parity, binary size/imports, workerd/CSP TS fallback & measureBudget tests (#736).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { RENDER_WASM_TIER1B_IDLE_MS } from '../wasm-idle.ts';
import {
  generateSyntheticTile,
  generateSyntheticTileTs,
  syntheticHeightAt,
  syntheticHeightRaw,
  syntheticHeightRawTs,
} from './synthetic.ts';
import { SYNTHETIC_KERNEL_WASM_B64 } from './synthetic-wasm/bytes.ts';
import {
  disposeSyntheticWasmInstance,
  hasSyntheticWasmInstanceForTests,
  hasSyntheticWasmRuntime,
  resetSyntheticWasmCacheForTests,
  setForceSyntheticWasmFallback,
} from './synthetic-wasm/index.ts';

const hereDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(hereDir, 'synthetic-wasm', 'synthetic-kernel.wasm');
const buildScriptPath = join(hereDir, 'synthetic-wasm', 'build.ts');

function hasWat2Wasm(): boolean {
  if (existsSync('/opt/homebrew/bin/wat2wasm')) return true;
  try {
    execFileSync('wat2wasm', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

describe('render/terrain/synthetic WAT/WASM kernel (#736)', () => {
  afterEach(() => {
    setForceSyntheticWasmFallback(false);
    resetSyntheticWasmCacheForTests();
  });

  it('keeps binary <= 4,096 B, zero imports, byte-exact bytes.ts, and matching build.ts --check', () => {
    const fileBytes = new Uint8Array(readFileSync(wasmPath));
    expect(fileBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(fileBytes)).toBe(true);

    const decoded = new Uint8Array(Buffer.from(SYNTHETIC_KERNEL_WASM_B64, 'base64'));
    expect(Buffer.compare(fileBytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(hasSyntheticWasmRuntime()).toBe(true);

    if (hasWat2Wasm()) {
      expect(() =>
        execFileSync('node', [buildScriptPath, '--check'], { stdio: 'pipe' }),
      ).not.toThrow();
    }
  });

  it('instantiates cleanly without atob and falls back safely when WebAssembly is disabled or throws', () => {
    const ring = debugRing();
    const key = { level: 0, ts: 3, tu: -1 } as const;
    const refTile = generateSyntheticTileTs(ring, 'r', key);

    const origAtob = globalThis.atob;
    const origWasm = globalThis.WebAssembly;
    try {
      // 1) Pure-JS B64_LUT path without global atob
      resetSyntheticWasmCacheForTests();
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(hasSyntheticWasmRuntime()).toBe(true);
      const noAtobTile = generateSyntheticTile(ring, 'r', key);
      expect(noAtobTile.heights.length).toBe(refTile.heights.length);

      // 2) WebAssembly === undefined fallback
      resetSyntheticWasmCacheForTests();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      expect(hasSyntheticWasmRuntime()).toBe(false);
      const noWasmTile = generateSyntheticTile(ring, 'r', key);
      expect(noWasmTile.heights).toEqual(refTile.heights);
      expect(noWasmTile.material).toEqual(refTile.material);

      // 3) WebAssembly.Module throws (CSP / workerd) fallback
      resetSyntheticWasmCacheForTests();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = {
        ...origWasm,
        Module: class {
          constructor() {
            throw new Error('CSP wasm compile disabled');
          }
        },
      };
      expect(hasSyntheticWasmRuntime()).toBe(false);
      const cspTile = generateSyntheticTile(ring, 'r', key);
      expect(cspTile.heights).toEqual(refTile.heights);
      expect(cspTile.material).toEqual(refTile.material);
    } finally {
      (globalThis as { atob?: unknown }).atob = origAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = origWasm;
      resetSyntheticWasmCacheForTests();
    }
  });

  it('matches TS reference across LOD levels, rim spill, great-ring ts0, and non-finite edge inputs', () => {
    const ring = debugRing(4 * CIRC_QUANTUM_M);
    setForceSyntheticWasmFallback(false);

    const cases = [
      { level: 0, ts: 7, tu: -2 },
      { level: 0, ts: 0, tu: 450 }, // near rim spill mountain slope
      { level: 3, ts: 511, tu: 0 },
      { level: 7, ts: 31, tu: -4 },
      { level: 12, ts: 0, tu: 0 },
    ];

    for (const key of cases) {
      const wasmTile = generateSyntheticTile(ring, 'r', key);
      const tsTile = generateSyntheticTileTs(ring, 'r', key);

      let maxHDiff = 0;
      for (let i = 0; i < wasmTile.heights.length; i++) {
        const d = Math.abs((wasmTile.heights[i] ?? 0) - (tsTile.heights[i] ?? 0));
        if (d > maxHDiff) maxHDiff = d;
      }
      expect(maxHDiff).toBeLessThan(1e-4);
      expect(Math.abs(wasmTile.minH - tsTile.minH)).toBeLessThan(1e-6);
      expect(Math.abs(wasmTile.maxH - tsTile.maxH)).toBeLessThan(1e-6);

      // Check material parity
      let matDiffs = 0;
      for (let i = 0; i < wasmTile.material.length; i++) {
        if (wasmTile.material[i] !== tsTile.material[i]) matDiffs++;
      }
      expect(matDiffs).toBe(0);
    }

    // Scalar parity on great-ring positions & rim & sampleStepM
    const pointCoords = [
      [0, 0, 0, 0],
      [1.5e10, 12.5, -24000, 1],
      [1.5e10 + 7, 13.7, 29000, 128],
      [-5, -100, 500, 0],
    ] as const;
    for (const [ts0, sOff, uM, step] of pointCoords) {
      const w = syntheticHeightRaw(ring, ts0, sOff, uM, step);
      const t = syntheticHeightRawTs(ring, ts0, sOff, uM, step);
      expect(Math.abs(w - t)).toBeLessThan(1e-9);
    }

    // Non-finite / zero-width safety (never throws or produces unexpected trap)
    expect(Number.isNaN(syntheticHeightRaw(ring, Number.NaN, 0, 0, 0))).toBe(true);
    expect(Number.isNaN(syntheticHeightRaw(ring, 0, Number.POSITIVE_INFINITY, 0, 0))).toBe(true);
    expect(Number.isFinite(syntheticHeightAt({ ...ring, widthM: 0 }, 0, 10, 50000, 1))).toBe(true);
    expect(
      Number.isNaN(
        syntheticHeightRaw({ ...ring, rimWallHeightM: Number.NaN }, 0, 0, ring.widthM * 0.45, 0),
      ),
    ).toBe(true);
  });

  it('bounds linear memory statically at 1 page and rejects growth (#5830)', () => {
    const mod = new WebAssembly.Module(Buffer.from(SYNTHETIC_KERNEL_WASM_B64, 'base64'));
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
  });

  it('meets Rule-9 tile generation CPU ceiling via measureBudget', async () => {
    const ring = debugRing();
    const key = { level: 0, ts: 7, tu: -2 } as const;

    const stats = await measureBudget(
      () => {
        generateSyntheticTile(ring, 'r', key);
      },
      { rounds: 8, warmups: 2, pauseMs: 1 },
    );
    console.info(
      `[synthetic-wasm] level-0 67x67 tile norm=${stats.normalisedMs.toFixed(3)} ms (raw=${stats.ms.toFixed(3)} ms, factor=${stats.runnerFactor.toFixed(2)}, real budget 0.60 ms)`,
    );
    // Real budget: <= 0.60 ms per level-0 67x67 synthetic tile; 10x Rule-9 CI ceiling.
    expect(stats.normalisedMs).toBeLessThan(6.0);
  });

  it('uses fixed-width SIMD only (0 relaxed) and disposes 64 KiB memory on idle without recompiling', () => {
    const watSrc = readFileSync(join(hereDir, 'synthetic-wasm', 'synthetic-kernel.wat'), 'utf8');
    const simdOps = watSrc.match(/\b(?:v128|f64x2|f32x4|i64x2|i32x4)\.[a-z0-9_]+/g) ?? [];
    expect(simdOps.length).toBeGreaterThan(0);
    expect(watSrc).not.toMatch(/relaxed_|laneselect/);

    vi.useFakeTimers();
    try {
      resetSyntheticWasmCacheForTests();
      const ring = debugRing();
      const key = { level: 0, ts: 2, tu: 1 } as const;

      const first = generateSyntheticTile(ring, 'r', key);
      expect(hasSyntheticWasmInstanceForTests()).toBe(true);
      expect(vi.getTimerCount()).toBe(1);

      const modSpy = vi.spyOn(WebAssembly, 'Module');
      const instSpy = vi.spyOn(WebAssembly, 'Instance');

      vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 50);
      expect(hasSyntheticWasmInstanceForTests()).toBe(true);
      syntheticHeightRaw(ring, 1, 8, 120, 4);
      vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 50);
      expect(hasSyntheticWasmInstanceForTests()).toBe(true);

      vi.advanceTimersByTime(60);
      expect(hasSyntheticWasmInstanceForTests()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      const second = generateSyntheticTile(ring, 'r', key);
      expect(hasSyntheticWasmInstanceForTests()).toBe(true);
      expect(modSpy).not.toHaveBeenCalled();
      expect(instSpy).toHaveBeenCalledTimes(1);
      expect(second.minH).toBe(first.minH);

      disposeSyntheticWasmInstance();
      expect(hasSyntheticWasmInstanceForTests()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});
