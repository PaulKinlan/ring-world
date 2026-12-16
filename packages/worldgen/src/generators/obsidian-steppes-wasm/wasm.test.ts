// Differential 0-ULP / <= 1e-12 parity, pure-TS fallback, wat2wasm --check guard,
// and @arcward/perfkit measureBudget tests for `obsidian-steppes-kernel.wasm`
// (`obsidian-steppes-v1`, Refs #736, #2219).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { obsidianSteppesV1Generator } from '../obsidian-steppes-v1.ts';
import { resolveWat2Wasm } from './build.ts';
import { OBSIDIAN_STEPPES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeObsidianSteppesWasmBase64,
  disposeObsidianSteppesWasmInstance,
  evalObsidianSteppesTileWasm,
  getObsidianSteppesTileRuntime,
  getObsidianSteppesWasmBytes,
  getObsidianSteppesWasmMemoryBytesForTest,
  getObsidianSteppesWasmModule,
  OBSIDIAN_STEPPES_WASM_MAX_BYTES,
  OBSIDIAN_STEPPES_WASM_MAX_PAGES,
  resetObsidianSteppesWasmForTest,
  setObsidianSteppesWasmDisabledForTest,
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
): {
  minH: number;
  maxH: number;
  hasWater: boolean;
  hasSand: boolean;
  hasRock: boolean;
  hasGrass: boolean;
} {
  setObsidianSteppesWasmDisabledForTest(false);
  const wasmTile = obsidianSteppesV1Generator.generateTile(ctx, { level, ts, tu });
  setObsidianSteppesWasmDisabledForTest(true);
  const tsTile = obsidianSteppesV1Generator.generateTile(ctx, { level, ts, tu });
  setObsidianSteppesWasmDisabledForTest(false);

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

describe('obsidian-steppes-kernel WAT/WASM module for obsidian-steppes-v1 (Refs #736, #2219)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setObsidianSteppesWasmDisabledForTest(false);
    resetObsidianSteppesWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static <= 2-page memory (0 memory.grow), atob/Buffer-free, and passes --check', () => {
    const watSrc = readFileSync(join(wasmDir, 'obsidian-steppes-kernel.wat'), 'utf8');
    expect(stripWatComments(watSrc)).not.toContain('memory.grow');
    expect(watSrc).toContain('(memory (export "mem") 2 2)');

    const rtSrc = stripTsComments(readFileSync(join(wasmDir, 'runtime.ts'), 'utf8'));
    expect(rtSrc).not.toMatch(/\batob\b|\bBuffer\b/);
    const genSrc = stripTsComments(
      readFileSync(join(wasmDir, '../obsidian-steppes-v1.ts'), 'utf8'),
    );
    expect(genSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const runtimeBytes = getObsidianSteppesWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'obsidian-steppes-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(OBSIDIAN_STEPPES_WASM_MAX_BYTES);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeObsidianSteppesWasmBase64(OBSIDIAN_STEPPES_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(OBSIDIAN_STEPPES_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);
    expect(decodeObsidianSteppesWasmBase64('!bad!').byteLength).toBe(0);
    expect(decodeObsidianSteppesWasmBase64('').byteLength).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getObsidianSteppesWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const ctx = ringContext(
      ringSpecFromName('obsidian-mem-check', {
        ...presets.small,
        generator: 'obsidian-steppes-v1',
      }).spec,
    );
    const rt = getObsidianSteppesTileRuntime(ctx, 4);
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBeLessThanOrEqual(
        OBSIDIAN_STEPPES_WASM_MAX_PAGES * 65_536,
      );
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined or Module() throws', () => {
    const { spec } = ringSpecFromName('obsidian-no-wasm', {
      ...presets.small,
      generator: 'obsidian-steppes-v1',
    });
    const ctx = ringContext(spec);
    const baseline = obsidianSteppesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });

    resetObsidianSteppesWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getObsidianSteppesWasmModule()).toBeNull();
    expect(getObsidianSteppesTileRuntime(ctx, 4)).toBeNull();

    const fallbackTile = obsidianSteppesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
    expect(fallbackTile.heights).toEqual(baseline.heights);
    expect(fallbackTile.material).toEqual(baseline.material);
    expect(Math.abs(fallbackTile.minH - baseline.minH)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(fallbackTile.maxH - baseline.maxH)).toBeLessThanOrEqual(1e-12);

    vi.unstubAllGlobals();
    resetObsidianSteppesWasmForTest();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm disallowed');
      },
      configurable: true,
    });
    try {
      expect(getObsidianSteppesTileRuntime(ctx, 4)).toBeNull();
      const cspTile = obsidianSteppesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
      expect(cspTile.heights).toEqual(baseline.heights);
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
      resetObsidianSteppesWasmForTest();
    }
  });

  it('matches pure-TS 0-ULP across open rings (small, bishop, great), s = 0 / C seams, stepped mesas, obsidian scarps, and rift lakes', () => {
    const specs = [
      ringSpecFromName('obsidian-open-small', {
        ...presets.small,
        generator: 'obsidian-steppes-v1',
      }).spec,
      ringSpecFromName('obsidian-open-bishop', {
        ...presets.bishop,
        generator: 'obsidian-steppes-v1',
      }).spec,
      ringSpecFromName('obsidian-open-great', {
        ...presets.great,
        generator: 'obsidian-steppes-v1',
      }).spec,
    ];

    let sawWater = false;
    let sawSand = false;
    let sawRock = false;
    let sawGrass = false;

    for (const spec of specs) {
      const ctx = ringContext(spec);
      const lastTs0 = ctx.tilesAround0 - 1;
      const midSteppeTu = Math.floor((ctx.halfWidthM * 0.25) / 64);
      const mesaTu = Math.floor((ctx.halfWidthM * 0.8) / 64);

      for (const [level, ts, tu] of [
        [0, 0, 0],
        [0, lastTs0, 0],
        [0, ctx.tilesAround0, 0],
        [0, -1, 0],
        [0, 5, 1],
        [0, 12, midSteppeTu],
        [0, 12, -midSteppeTu],
        [0, 17, mesaTu],
        [0, 17, -mesaTu],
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

      // Scan coarse field to verify every material branch if not already covered.
      if (!sawSand || !sawWater || !sawRock || !sawGrass) {
        for (let is = 0; is < 8; is++) {
          const sNorm = is / 8;
          for (let iu = 0; iu < 16; iu++) {
            const uNorm = -0.9 + (iu / 15) * 1.8;
            const s = obsidianSteppesV1Generator.sampleCoarse(ctx, sNorm, uNorm);
            const needThis =
              (s.material === ctx.materialIds.sand && !sawSand) ||
              (s.water && !sawWater) ||
              (s.material === ctx.materialIds.rock && !sawRock) ||
              (s.material === ctx.materialIds.grass && !sawGrass);
            if (needThis) {
              const tileTs = Math.floor((sNorm * spec.circumferenceM) / TILE_BASE_M);
              const tileTu = Math.floor((uNorm * ctx.halfWidthM) / TILE_BASE_M);
              const r = expectTileParity(ctx, 0, tileTs, tileTu);
              if (r.hasWater) sawWater = true;
              if (r.hasSand) sawSand = true;
              if (r.hasRock) sawRock = true;
              if (r.hasGrass) sawGrass = true;
            }
          }
        }
      }

      // Exact s = 0 / C wrap seam continuity on WASM output.
      const tileLast = obsidianSteppesV1Generator.generateTile(ctx, {
        level: 0,
        ts: lastTs0,
        tu: 0,
      });
      const tileZero = obsidianSteppesV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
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
    const cylSpecA = ringSpecFromName('obsidian-cyl-a', {
      ...cylinderPresets.islandThree,
      generator: 'obsidian-steppes-v1',
    }).spec;
    const altCylPreset =
      cylPresetList.find((p) => p !== cylinderPresets.islandThree) ?? cylPresetList[0];
    const cylSpecB = ringSpecFromName('obsidian-cyl-b', {
      ...altCylPreset,
      generator: 'obsidian-steppes-v1',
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
    const zeroOct = evalObsidianSteppesTileWasm(cylCtxA, 1, 0, 0, 0, 120, 20, 8, -12);
    expect(zeroOct).not.toBeNull();
    expect(zeroOct?.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(evalObsidianSteppesTileWasm(cylCtxA, 1, 0, 0, 4, Number.NaN, 20, 8, -12)).toBeNull();

    // Independent output buffers across consecutive calls
    const first = obsidianSteppesV1Generator.generateTile(cylCtxA, { level: 0, ts: 0, tu: 0 });
    const snapshotH = new Float32Array(first.heights);
    const snapshotM = new Uint8Array(first.material);
    obsidianSteppesV1Generator.generateTile(cylCtxA, { level: 0, ts: 25, tu: 6 });
    expect(first.heights).toEqual(snapshotH);
    expect(first.material).toEqual(snapshotM);
  });

  it('meets Rule-9 10x normalisedMs L0 tile budget via @arcward/perfkit measureBudget', async () => {
    const ctx = ringContext(
      ringSpecFromName('obsidian-perf-wasm', {
        ...presets.bishop,
        generator: 'obsidian-steppes-v1',
      }).spec,
    );

    setObsidianSteppesWasmDisabledForTest(false);
    const wasmBudget = await measureBudget(
      () => obsidianSteppesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 }),
      { rounds: 5, warmups: 2 },
    );

    setObsidianSteppesWasmDisabledForTest(true);
    const tsBudget = await measureBudget(
      () => obsidianSteppesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 }),
      { rounds: 3, warmups: 1 },
    );
    setObsidianSteppesWasmDisabledForTest(false);

    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[obsidian-steppes-wasm] L0 tile: wasm=${wasmBudget.ms.toFixed(3)} ms (norm=${wasmBudget.normalisedMs.toFixed(3)} ms, factor=${wasmBudget.runnerFactor.toFixed(2)}) vs ts=${tsBudget.ms.toFixed(3)} ms (~${infoSpeedup.toFixed(1)}x info; real budget 20 ms, Rule-9 10x cap 200 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 20 ms -> 10x CI cap 200 ms; zero wall-clock ratio assertions).
    expect(wasmBudget.normalisedMs).toBeLessThan(200);
  });

  it('releases linear memory to 0 B after idle timeout, rejects mem.grow past 2 pages, and meets L6 budget', async () => {
    resetObsidianSteppesWasmForTest();
    expect(getObsidianSteppesWasmMemoryBytesForTest()).toBe(0);

    vi.useFakeTimers();
    try {
      const { spec } = ringSpecFromName('obsidian-idle', {
        ...presets.small,
        generator: 'obsidian-steppes-v1',
      });
      const ctx = ringContext(spec);
      const first = obsidianSteppesV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
      expect(getObsidianSteppesWasmMemoryBytesForTest()).toBe(
        OBSIDIAN_STEPPES_WASM_MAX_PAGES * 65_536,
      );

      const rt = getObsidianSteppesTileRuntime(ctx, 8);
      expect(rt).not.toBeNull();
      expect(() => rt?.exports.mem.grow(1)).toThrow(RangeError);

      vi.advanceTimersByTime(999);
      expect(getObsidianSteppesWasmMemoryBytesForTest()).toBe(
        OBSIDIAN_STEPPES_WASM_MAX_PAGES * 65_536,
      );
      vi.advanceTimersByTime(1);
      expect(getObsidianSteppesWasmMemoryBytesForTest()).toBe(0);

      const second = obsidianSteppesV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
      expect(getObsidianSteppesWasmMemoryBytesForTest()).toBe(
        OBSIDIAN_STEPPES_WASM_MAX_PAGES * 65_536,
      );
      expect(second.heights).toEqual(first.heights);
      expect(second.material).toEqual(first.material);

      disposeObsidianSteppesWasmInstance();
      expect(getObsidianSteppesWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
    }

    const { spec: perfSpec } = ringSpecFromName('obsidian-perf-l6', {
      ...presets.small,
      generator: 'obsidian-steppes-v1',
    });
    const perfCtx = ringContext(perfSpec);
    const l6Key = { level: 6, ts: 14, tu: 0 };
    const l6Wasm = await measureBudget(() => {
      obsidianSteppesV1Generator.generateTile(perfCtx, l6Key);
    });
    expect(l6Wasm.normalisedMs).toBeLessThan(200);
  });
});
