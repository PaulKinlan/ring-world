// Differential 0-ULP / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `badlands-hoodoos-kernel.wasm`
// (`badlands-hoodoos-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { badlandsHoodoosV1Generator } from '../badlands-hoodoos-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { BADLANDS_HOODOOS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  BADLANDS_HOODOOS_WASM_MAX_BYTES,
  BADLANDS_HOODOOS_WASM_MAX_PAGES,
  decodeBadlandsHoodoosWasmBase64,
  disposeBadlandsHoodoosWasm,
  evalBadlandsHoodoosTileWasm,
  getBadlandsHoodoosTileRuntime,
  getBadlandsHoodoosWasmBytes,
  getBadlandsHoodoosWasmMemoryBytesForTest,
  getBadlandsHoodoosWasmModule,
  resetBadlandsHoodoosWasmForTest,
  setBadlandsHoodoosWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
}

function expectTileParity(
  ctx: RingContext,
  level: number,
  ts: number,
  tu: number,
): { minH: number; maxH: number; hasWater: boolean; hasSand: boolean; hasRock: boolean } {
  setBadlandsHoodoosWasmDisabledForTest(false);
  const wasmTile = badlandsHoodoosV1Generator.generateTile(ctx, { level, ts, tu });
  setBadlandsHoodoosWasmDisabledForTest(true);
  const tsTile = badlandsHoodoosV1Generator.generateTile(ctx, { level, ts, tu });
  setBadlandsHoodoosWasmDisabledForTest(false);

  expect(wasmTile.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  expect(wasmTile.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  expect(Number.isFinite(wasmTile.minH)).toBe(true);
  expect(Number.isFinite(wasmTile.maxH)).toBe(true);
  expect(Math.abs(wasmTile.minH - tsTile.minH)).toBeLessThanOrEqual(1e-12);
  expect(Math.abs(wasmTile.maxH - tsTile.maxH)).toBeLessThanOrEqual(1e-12);

  const wBits = new Uint32Array(
    wasmTile.heights.buffer,
    wasmTile.heights.byteOffset,
    wasmTile.heights.length,
  );
  const tBits = new Uint32Array(
    tsTile.heights.buffer,
    tsTile.heights.byteOffset,
    tsTile.heights.length,
  );
  for (let i = 0; i < wBits.length; i++) {
    expect(wBits[i]).toBe(tBits[i]);
  }
  let hasWater = false;
  let hasSand = false;
  let hasRock = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.sand) hasSand = true;
    if (m === ids.rock) hasRock = true;
  }
  return { minH: wasmTile.minH, maxH: wasmTile.maxH, hasWater, hasSand, hasRock };
}

describe('badlands-hoodoos-kernel WAT/WASM module for badlands-hoodoos-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setBadlandsHoodoosWasmDisabledForTest(false);
    resetBadlandsHoodoosWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, fixed-width SIMD (0 Relaxed), static <= 2-page memory (0 memory.grow), atob/Buffer/Date.now-free, and passes --check', () => {
    const watSrc = stripWatComments(
      readFileSync(join(wasmDir, 'badlands-hoodoos-kernel.wat'), 'utf8'),
    );
    expect(watSrc).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "mem") 2 2)');
    expect(watSrc).toMatch(/\b(v128|i32x4|f64x2)\./);
    expect(watSrc).not.toContain('relaxed');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);
    expect(rtSrc).toContain('createWasmIdleController');
    const genSrc = stripTsComments(
      readFileSync(join(wasmDir, '../badlands-hoodoos-v1.ts'), 'utf8'),
    );
    expect(genSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const runtimeBytes = getBadlandsHoodoosWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'badlands-hoodoos-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(BADLANDS_HOODOOS_WASM_MAX_BYTES);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeBadlandsHoodoosWasmBase64(BADLANDS_HOODOOS_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(BADLANDS_HOODOOS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);
    expect(decodeBadlandsHoodoosWasmBase64('!bad!').byteLength).toBe(0);
    expect(decodeBadlandsHoodoosWasmBase64('').byteLength).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getBadlandsHoodoosWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('badlands-mem-check', {
        ...presets.small,
        generator: 'badlands-hoodoos-v1',
      }).spec,
    );
    const rt = getBadlandsHoodoosTileRuntime(ctx, 4);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        BADLANDS_HOODOOS_WASM_MAX_PAGES * 65_536,
      );
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined or Module() throws', () => {
    const { spec } = ringSpecFromName('badlands-no-wasm', {
      ...presets.small,
      generator: 'badlands-hoodoos-v1',
    });
    const ctx = ringContext(spec);
    const baseline = badlandsHoodoosV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });

    resetBadlandsHoodoosWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getBadlandsHoodoosWasmModule()).toBeNull();
    expect(getBadlandsHoodoosTileRuntime(ctx, 4)).toBeNull();

    const fallbackTile = badlandsHoodoosV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
    expect(fallbackTile.heights).toEqual(baseline.heights);
    expect(fallbackTile.material).toEqual(baseline.material);
    expect(Math.abs(fallbackTile.minH - baseline.minH)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(fallbackTile.maxH - baseline.maxH)).toBeLessThanOrEqual(1e-12);

    vi.unstubAllGlobals();
    resetBadlandsHoodoosWasmForTest();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm disallowed');
      },
      configurable: true,
    });
    try {
      expect(getBadlandsHoodoosTileRuntime(ctx, 4)).toBeNull();
      const cspTile = badlandsHoodoosV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
      expect(cspTile.heights).toEqual(baseline.heights);
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
      resetBadlandsHoodoosWasmForTest();
    }
  });

  it('matches pure-TS 0-ULP across open rings (small, bishop, great), s = 0 / C seams, benches, hoodoos, arroyos, and tinaja pools', () => {
    const specs = [
      ringSpecFromName('badlands-open-small', {
        ...presets.small,
        generator: 'badlands-hoodoos-v1',
      }).spec,
      ringSpecFromName('badlands-open-bishop', {
        ...presets.bishop,
        generator: 'badlands-hoodoos-v1',
      }).spec,
      ringSpecFromName('badlands-open-great', {
        ...presets.great,
        generator: 'badlands-hoodoos-v1',
      }).spec,
    ];

    let sawWater = false;
    let sawRock = false;
    let sawSand = false;
    let sawHighBench = false;

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const lastTs0 = ctx.tilesAround0 - 1;
      const rimTu = Math.floor((ctx.halfWidthM * 0.92) / 64);

      for (const [level, ts, tu] of [
        [0, 0, 0],
        [0, lastTs0, 0],
        [0, ctx.tilesAround0, 0],
        [0, -1, 0],
        [0, 5, 1],
        [0, 14, -2],
        [0, 17, rimTu],
        [0, 17, -rimTu],
        [1, 3, -4],
        [3, 2, 4],
        [5, 0, 0],
        [5, 3, -1],
        [6, 1, 0],
        [9, 0, 0],
        [12, 0, 0],
      ] as const) {
        const res = expectTileParity(ctx, level, ts, tu);
        if (res.hasWater) sawWater = true;
        if (res.hasRock) sawRock = true;
        if (res.hasSand) sawSand = true;
        if (res.maxH > 120) sawHighBench = true;
      }

      // Scan coarse field to include at least one submerged desert tinaja tile for water-id parity.
      if (!sawWater) {
        outer: for (let iu = 0; iu < 24; iu++) {
          const uNorm = -0.65 + (iu / 23) * 1.3;
          for (let is = 0; is < 48; is++) {
            const sNorm = is / 48;
            const cSample = badlandsHoodoosV1Generator.sampleCoarse(ctx, sNorm, uNorm);
            if (cSample.water) {
              const tinTs = Math.floor((sNorm * spec.circumferenceM) / TILE_BASE_M);
              const tinTu = Math.floor((uNorm * ctx.halfWidthM) / TILE_BASE_M);
              const tinRes = expectTileParity(ctx, 0, tinTs, tinTu);
              if (tinRes.hasWater) {
                sawWater = true;
                break outer;
              }
            }
          }
        }
      }

      // Exact s = 0 / C wrap seam continuity on WASM output.
      const tileLast = badlandsHoodoosV1Generator.generateTile(ctx, {
        level: 0,
        ts: lastTs0,
        tu: 0,
      });
      const tileZero = badlandsHoodoosV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        expect(tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
          tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1] ?? 0,
          4,
        );
      }
    }

    expect(sawRock).toBe(true);
    expect(sawSand).toBe(true);
    expect(sawHighBench).toBe(true);
    expect(sawWater).toBe(true);
  });

  it('matches pure-TS across closed cylinders (incl. non-PoT L7 ts=2), NaN/-0 guards, multi-ring isolation, and buffer independence', () => {
    const cylPresetList = Object.values(cylinderPresets);
    const cylSpecA = ringSpecFromName('badlands-cyl-a', {
      ...cylinderPresets.islandThree,
      generator: 'badlands-hoodoos-v1',
    }).spec;
    const altCylPreset =
      cylPresetList.find((p) => p !== cylinderPresets.islandThree) ?? cylPresetList[0];
    const cylSpecB = ringSpecFromName('badlands-cyl-b', {
      ...altCylPreset,
      generator: 'badlands-hoodoos-v1',
    }).spec;

    const cylCtxA = ringContext(cylSpecA);
    expectTileParity(cylCtxA, 7, 0, 0);
    expectTileParity(cylCtxA, 7, 2, 0);

    const capTu = Math.floor((cylCtxA.halfWidthM * 0.94) / 64);
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, cylCtxA.tilesAround0 - 1, 0],
      [0, 12, capTu],
      [0, 12, -capTu],
      [6, 0, 0],
      [6, 5, 0],
    ] as const) {
      expectTileParity(cylCtxA, level, ts, tu);
    }

    const cylCtxB = ringContext(cylSpecB);
    expectTileParity(cylCtxB, 0, 0, 0);
    expectTileParity(cylCtxB, 0, cylCtxB.tilesAround0 - 1, 0);
    expectTileParity(cylCtxB, 2, 4, -3);

    // -0 coordinate parity
    expectTileParity(cylCtxA, 0, -0, -0);

    // Interleaved two-ring alternating calls to verify seed hash cache invalidation
    expectTileParity(cylCtxA, 0, 1, 0);
    expectTileParity(cylCtxB, 0, 1, 0);
    expectTileParity(cylCtxA, 0, 2, 1);

    // Zero-octave & runtime guard fallbacks
    const zeroOct = evalBadlandsHoodoosTileWasm(cylCtxA, 1, 0, 0, 0, 120, 20, 8, -4);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalBadlandsHoodoosTileWasm(cylCtxA, 1, 0, 0, 4, Number.NaN, 20, 8, -4)).toBeNull();

    // Independent output buffers across consecutive calls
    const first = badlandsHoodoosV1Generator.generateTile(cylCtxA, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    badlandsHoodoosV1Generator.generateTile(cylCtxA, { level: 0, ts: 25, tu: 6 });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('releases linear memory to 0 B after 1,000 ms idle timeout and preserves 0-ULP parity on re-instantiation', () => {
    vi.useFakeTimers();
    try {
      expect(getBadlandsHoodoosWasmMemoryBytesForTest()).toBe(0);
      const ctx = ringContext(
        ringSpecFromName('badlands-wasm-idle', {
          ...presets.small,
          generator: 'badlands-hoodoos-v1',
        }).spec,
      );
      const key = { level: 0, ts: 5, tu: 1 };
      setBadlandsHoodoosWasmDisabledForTest(false);
      const first = badlandsHoodoosV1Generator.generateTile(ctx, key);
      expect(getBadlandsHoodoosWasmMemoryBytesForTest()).toBe(
        BADLANDS_HOODOOS_WASM_MAX_PAGES * 65_536,
      );

      vi.advanceTimersByTime(999);
      expect(getBadlandsHoodoosWasmMemoryBytesForTest()).toBe(
        BADLANDS_HOODOOS_WASM_MAX_PAGES * 65_536,
      );
      vi.advanceTimersByTime(1);
      expect(getBadlandsHoodoosWasmMemoryBytesForTest()).toBe(0);

      const second = badlandsHoodoosV1Generator.generateTile(ctx, key);
      expect(getBadlandsHoodoosWasmMemoryBytesForTest()).toBe(
        BADLANDS_HOODOOS_WASM_MAX_PAGES * 65_536,
      );
      expect(second.heights).toEqual(first.heights);
      expect(second.material).toEqual(first.material);
      expect(Object.is(second.minH, first.minH)).toBe(true);
      expect(Object.is(second.maxH, first.maxH)).toBe(true);

      disposeBadlandsHoodoosWasm();
      expect(getBadlandsHoodoosWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('badlands-perf-wasm', {
        ...presets.bishop,
        generator: 'badlands-hoodoos-v1',
      }).spec,
    );

    setBadlandsHoodoosWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => badlandsHoodoosV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 }),
      { rounds: 5, warmups: 2 },
    );

    setBadlandsHoodoosWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => badlandsHoodoosV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 }),
      { rounds: 3, warmups: 1 },
    );
    setBadlandsHoodoosWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[badlands-hoodoos-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 20 ms, Rule-9 10x cap 200 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 20 ms -> 10x CI cap 200 ms; zero wall-clock ratio assertions).
    expect(wasmBudget.normalisedMs).toBeLessThan(200);
  });
});
