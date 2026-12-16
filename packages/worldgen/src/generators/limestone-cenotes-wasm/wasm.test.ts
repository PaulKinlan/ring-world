// Differential 0-ULP Float32Array & Uint8Array parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `limestone-cenotes-kernel.wasm`
// (`limestone-cenotes-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { limestoneCenotesV1Generator } from '../limestone-cenotes-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { LIMESTONE_CENOTES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeLimestoneCenotesWasmBase64,
  disposeLimestoneCenotesWasm,
  evalLimestoneCenotesTileWasm,
  getLimestoneCenotesTileRuntime,
  getLimestoneCenotesWasmBytes,
  getLimestoneCenotesWasmMemoryBytesForTest,
  getLimestoneCenotesWasmModule,
  LIMESTONE_CENOTES_WASM_MAX_BYTES,
  LIMESTONE_CENOTES_WASM_MAX_PAGES,
  resetLimestoneCenotesWasmForTest,
  setLimestoneCenotesWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function stripWatComments(src: string): string {
  return src.replace(/;;.*$/gm, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

interface ParitySummary {
  minH: number;
  maxH: number;
  hasWater: boolean;
  hasSand: boolean;
  hasRock: boolean;
  hasGrass: boolean;
}

function expectTileParity(ctx: RingContext, level: number, ts: number, tu: number): ParitySummary {
  setLimestoneCenotesWasmDisabledForTest(false);
  const wasmTile = limestoneCenotesV1Generator.generateTile(ctx, { level, ts, tu });
  setLimestoneCenotesWasmDisabledForTest(true);
  const tsTile = limestoneCenotesV1Generator.generateTile(ctx, { level, ts, tu });
  setLimestoneCenotesWasmDisabledForTest(false);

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
  let hasGrass = false;
  const ids = ctx.materialIds;
  for (let i = 0; i < wasmTile.material.length; i++) {
    const m = wasmTile.material[i];
    expect(m).toBe(tsTile.material[i]);
    if (m === ids.water) hasWater = true;
    if (m === ids.sand) hasSand = true;
    if (m === ids.rock) hasRock = true;
    if (m === ids.grass) hasGrass = true;
  }

  return {
    minH: wasmTile.minH,
    maxH: wasmTile.maxH,
    hasWater,
    hasSand,
    hasRock,
    hasGrass,
  };
}

describe('limestone-cenotes-kernel WAT/WASM module for limestone-cenotes-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setLimestoneCenotesWasmDisabledForTest(false);
    resetLimestoneCenotesWasmForTest();
  });

  it('is valid, <= 4,096 B, fixed-width SIMD only, zero-import, static <= 2-page memory (0 memory.grow), atob/Buffer-free, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'limestone-cenotes-kernel.wat'), 'utf8');
    const cleanWat = stripWatComments(watSrc);
    expect(cleanWat).not.toContain('memory.grow');
    expect(cleanWat).not.toContain('relaxed');
    expect(cleanWat).toMatch(/\b(v128|i32x4|f64x2)\./);
    expect(watSrc).toContain('(memory (export "mem") 2 2)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b|\bDate\.now\b/);
    const genSrc = stripTsComments(
      readFileSync(join(wasmDir, '../limestone-cenotes-v1.ts'), 'utf8'),
    );
    expect(genSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const runtimeBytes = getLimestoneCenotesWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'limestone-cenotes-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(LIMESTONE_CENOTES_WASM_MAX_BYTES);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeLimestoneCenotesWasmBase64(LIMESTONE_CENOTES_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(LIMESTONE_CENOTES_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);
    expect(decodeLimestoneCenotesWasmBase64('!bad!').byteLength).toBe(0);
    expect(decodeLimestoneCenotesWasmBase64('').byteLength).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getLimestoneCenotesWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      expect(
        WebAssembly.Module.exports(mod)
          .map((e) => e.name)
          .sort(),
      ).toEqual(['evalLimestoneCenotesTile', 'mem']);
    }

    const ctx = ringContext(
      ringSpecFromName('cenotes-mem-check', {
        ...presets.small,
        generator: 'limestone-cenotes-v1',
      }).spec,
    );
    const rt = getLimestoneCenotesTileRuntime(ctx, 4);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        LIMESTONE_CENOTES_WASM_MAX_PAGES * 65_536,
      );
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined or Module() throws', () => {
    const { spec } = ringSpecFromName('cenotes-no-wasm', {
      ...presets.small,
      generator: 'limestone-cenotes-v1',
    });
    const ctx = ringContext(spec);
    const baseline = limestoneCenotesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });

    resetLimestoneCenotesWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getLimestoneCenotesWasmModule()).toBeNull();
    expect(getLimestoneCenotesTileRuntime(ctx, 4)).toBeNull();

    const fallbackTile = limestoneCenotesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
    expect(fallbackTile.heights).toEqual(baseline.heights);
    expect(fallbackTile.material).toEqual(baseline.material);
    expect(Math.abs(fallbackTile.minH - baseline.minH)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(fallbackTile.maxH - baseline.maxH)).toBeLessThanOrEqual(1e-12);

    vi.unstubAllGlobals();
    resetLimestoneCenotesWasmForTest();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm disallowed');
      },
      configurable: true,
    });
    try {
      expect(getLimestoneCenotesTileRuntime(ctx, 4)).toBeNull();
      const cspTile = limestoneCenotesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
      expect(cspTile.heights).toEqual(baseline.heights);
      expect(cspTile.material).toEqual(baseline.material);
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
      resetLimestoneCenotesWasmForTest();
    }
  });

  it('matches pure-TS 0-ULP across open rings (small, bishop, great), s = 0 / C seams, cenote pools, rim benches, and karst plateaus', () => {
    const specs = [
      ringSpecFromName('cenotes-open-small', {
        ...presets.small,
        generator: 'limestone-cenotes-v1',
      }).spec,
      ringSpecFromName('cenotes-open-bishop', {
        ...presets.bishop,
        generator: 'limestone-cenotes-v1',
      }).spec,
      ringSpecFromName('cenotes-open-great', {
        ...presets.great,
        generator: 'limestone-cenotes-v1',
      }).spec,
    ];

    let sawWater = false;
    let sawSand = false;
    let sawRock = false;
    let sawGrass = false;

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const lastTs0 = ctx.tilesAround0 - 1;
      const midBeltTu = Math.floor((ctx.halfWidthM * 0.25) / TILE_BASE_M);
      const karstTu = Math.floor((ctx.halfWidthM * 0.72) / TILE_BASE_M);

      for (const [level, ts, tu] of [
        [0, 0, 0],
        [0, lastTs0, 0],
        [0, ctx.tilesAround0, 0],
        [0, -1, 0],
        [0, 5, 1],
        [0, 12, midBeltTu],
        [0, 12, -midBeltTu],
        [0, 17, karstTu],
        [0, 17, -karstTu],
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
        if (res.hasSand) sawSand = true;
        if (res.hasRock) sawRock = true;
        if (res.hasGrass) sawGrass = true;
      }

      if (!sawSand || !sawWater || !sawRock || !sawGrass) {
        for (let iu = 0; iu < 24; iu++) {
          const uNorm = -0.8 + (iu / 23) * 1.6;
          const s = limestoneCenotesV1Generator.sampleCoarse(ctx, 0.25, uNorm);
          if (
            (s.material === ctx.materialIds.sand && !sawSand) ||
            (s.water && !sawWater) ||
            (s.material === ctx.materialIds.rock && !sawRock) ||
            (s.material === ctx.materialIds.grass && !sawGrass)
          ) {
            const tileTs = Math.floor((0.25 * spec.circumferenceM) / TILE_BASE_M);
            const tileTu = Math.floor((uNorm * ctx.halfWidthM) / TILE_BASE_M);
            const r = expectTileParity(ctx, 0, tileTs, tileTu);
            if (r.hasWater) sawWater = true;
            if (r.hasSand) sawSand = true;
            if (r.hasRock) sawRock = true;
            if (r.hasGrass) sawGrass = true;
          }
        }
      }

      const tileLast = limestoneCenotesV1Generator.generateTile(ctx, {
        level: 0,
        ts: lastTs0,
        tu: 0,
      });
      const tileZero = limestoneCenotesV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        expect(tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
          tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1] ?? 0,
          4,
        );
      }
    }

    expect(sawWater).toBe(true);
    expect(sawSand).toBe(true);
    expect(sawRock).toBe(true);
    expect(sawGrass).toBe(true);
  });

  it('matches pure-TS across closed cylinders (incl. non-PoT L7 ts=2), NaN/-0 guards, multi-ring isolation, and buffer independence', () => {
    const cylPresetList = Object.values(cylinderPresets);
    const cylSpecA = ringSpecFromName('cenotes-cyl-a', {
      ...cylinderPresets.islandThree,
      generator: 'limestone-cenotes-v1',
    }).spec;
    const altCylPreset =
      cylPresetList.find((p) => p !== cylinderPresets.islandThree) ?? cylPresetList[0];
    const cylSpecB = ringSpecFromName('cenotes-cyl-b', {
      ...altCylPreset,
      generator: 'limestone-cenotes-v1',
    }).spec;

    const cylCtxA = ringContext(cylSpecA);
    expectTileParity(cylCtxA, 7, 0, 0);
    expectTileParity(cylCtxA, 7, 2, 0);

    const plateauTu = Math.floor((cylCtxA.halfWidthM * 0.7) / TILE_BASE_M);
    for (const [level, ts, tu] of [
      [0, 0, 0],
      [0, cylCtxA.tilesAround0 - 1, 0],
      [0, 12, plateauTu],
      [0, 12, -plateauTu],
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

    // Interleaved two-ring alternating calls verify hash cache invalidation
    expectTileParity(cylCtxA, 0, 1, 0);
    expectTileParity(cylCtxB, 0, 1, 0);
    expectTileParity(cylCtxA, 0, 2, 1);

    // Zero-octave & runtime guard fallbacks
    const zeroOct = evalLimestoneCenotesTileWasm(cylCtxA, 1, 0, 0, 0, 120, 20, 8, -8);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalLimestoneCenotesTileWasm(cylCtxA, 1, 0, 0, 4, Number.NaN, 20, 8, -8)).toBeNull();

    // Independent output buffers across consecutive calls
    const first = limestoneCenotesV1Generator.generateTile(cylCtxA, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    limestoneCenotesV1Generator.generateTile(cylCtxA, { level: 0, ts: 25, tu: 6 });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('cenotes-perf-wasm', {
        ...presets.bishop,
        generator: 'limestone-cenotes-v1',
      }).spec,
    );

    setLimestoneCenotesWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => limestoneCenotesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 }),
      { rounds: 5, warmups: 2 },
    );

    setLimestoneCenotesWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => limestoneCenotesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 }),
      { rounds: 3, warmups: 1 },
    );
    setLimestoneCenotesWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[limestone-cenotes-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 20 ms, Rule-9 10x cap 200 ms)`,
    );

    expect(wasmBudget.normalisedMs).toBeLessThan(200);
  });

  it('releases linear memory to 0 B after idle timeout and preserves 0-ULP parity on re-instantiation', () => {
    resetLimestoneCenotesWasmForTest();
    expect(getLimestoneCenotesWasmMemoryBytesForTest()).toBe(0);

    vi.useFakeTimers();
    const ctx = ringContext(
      ringSpecFromName('cenotes-idle', {
        ...presets.small,
        generator: 'limestone-cenotes-v1',
      }).spec,
    );
    const first = limestoneCenotesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
    expect(getLimestoneCenotesWasmMemoryBytesForTest()).toBe(
      LIMESTONE_CENOTES_WASM_MAX_PAGES * 65_536,
    );

    vi.advanceTimersByTime(999);
    expect(getLimestoneCenotesWasmMemoryBytesForTest()).toBe(
      LIMESTONE_CENOTES_WASM_MAX_PAGES * 65_536,
    );
    vi.advanceTimersByTime(1);
    expect(getLimestoneCenotesWasmMemoryBytesForTest()).toBe(0);

    const second = limestoneCenotesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
    expect(getLimestoneCenotesWasmMemoryBytesForTest()).toBe(
      LIMESTONE_CENOTES_WASM_MAX_PAGES * 65_536,
    );
    expect(second.heights).toEqual(first.heights);
    expect(second.material).toEqual(first.material);

    disposeLimestoneCenotesWasm();
    expect(getLimestoneCenotesWasmMemoryBytesForTest()).toBe(0);
  });
});
