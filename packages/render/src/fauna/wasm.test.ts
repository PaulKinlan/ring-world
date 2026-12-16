// Synchronous zero-import WAT/WASM parity, edge-case, workerd-fallback, and budget tests
// for `packages/render/src/fauna/` (0 raw performance.now() calls).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RENDER_WASM_TIER1_IDLE_MS } from '../wasm-idle.ts';
import {
  buildFaunaBatchFromItems,
  createFaunaPackScratch,
  generateProceduralFaunaBatch,
  packFaunaBatchInto,
  packFaunaBatchIntoTs,
} from './batch.ts';
import { FAUNA_INSTANCE_FLOATS, FAUNA_PLAN_COUNT, type FaunaRenderBatch } from './types.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import { FAUNA_BATCH_KERNEL_WASM_B64, FAUNA_BATCH_KERNEL_WASM_BYTES } from './wasm/bytes.ts';
import {
  disposeFaunaWasmInstance,
  FAUNA_WASM_INITIAL_PAGES,
  FAUNA_WASM_MAX_PAGES,
  getFaunaBatchWasmModule,
  getFaunaWasmMemoryBytesForTest,
  isFaunaWasmSupported,
  packFaunaBatchIntoWasm,
  resetFaunaWasmForTests,
  setFaunaWasmEnabledForTests,
} from './wasm.ts';

function assertScratchParity(
  actual: ReturnType<typeof createFaunaPackScratch>,
  expected: ReturnType<typeof createFaunaPackScratch>,
  eps = 1e-5,
): void {
  expect(actual.totalPacked).toBe(expected.totalPacked);
  for (let p = 0; p < FAUNA_PLAN_COUNT; p++) {
    expect(actual.bucketLens[p]).toBe(expected.bucketLens[p]);
    expect(actual.bucketOffsets[p]).toBe(expected.bucketOffsets[p]);
  }
  const nFloats = expected.totalPacked * FAUNA_INSTANCE_FLOATS;
  for (let i = 0; i < nFloats; i++) {
    const a = actual.outInstances[i] ?? 0;
    const b = expected.outInstances[i] ?? 0;
    expect(Math.abs(a - b)).toBeLessThanOrEqual(eps);
  }
}

describe('packages/render/fauna WASM kernel', () => {
  afterEach(() => {
    vi.useRealTimers();
    setFaunaWasmEnabledForTests(true);
    resetFaunaWasmForTests();
  });

  it('validates compiled <= 4,096 B fixed-width SIMD (0 Relaxed), zero-import, Date.now-free WASM module parity with committed bytes', () => {
    expect(FAUNA_BATCH_KERNEL_WASM_BYTES).toBeGreaterThan(0);
    expect(FAUNA_BATCH_KERNEL_WASM_BYTES).toBeLessThanOrEqual(4096);

    const decoded = Buffer.from(FAUNA_BATCH_KERNEL_WASM_B64, 'base64');
    expect(decoded.byteLength).toBe(FAUNA_BATCH_KERNEL_WASM_BYTES);
    expect(decoded[0]).toBe(0x00);
    expect(decoded[1]).toBe(0x61);
    expect(decoded[2]).toBe(0x73);
    expect(decoded[3]).toBe(0x6d);

    const dir = dirname(fileURLToPath(import.meta.url));
    const committed = readFileSync(join(dir, 'wasm', 'batch-kernel.wasm'));
    expect(Buffer.compare(decoded, committed)).toBe(0);
    expect(WebAssembly.validate(decoded)).toBe(true);
    const watText = readFileSync(join(dir, 'wasm', 'batch-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(watText).toMatch(/\b(v128|f64x2|f32x4|i64x2|i32x4)\./);
    expect(watText).not.toMatch(/\brelaxed/i);
    expect(watText).not.toContain('memory.grow');
    expect(watText).toContain(
      `(memory (export "memory") ${FAUNA_WASM_INITIAL_PAGES} ${FAUNA_WASM_MAX_PAGES})`,
    );

    const rtText = readFileSync(join(dir, 'wasm.ts'), 'utf8').replace(/\/\/.*$/gm, '');
    expect(rtText).not.toMatch(/\bDate\.now\b/);
    expect(rtText).toContain('createWasmIdleController');

    const mod = getFaunaBatchWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    }
    expect(isFaunaWasmSupported()).toBe(true);
    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(dir, 'wasm', 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('matches TS reference across seam wrap, arbitrary yaw, multi-scale batches, and cap limits', () => {
    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const ringlet = ringSpecFromName('amber-reach', presets.ringlet).spec;
    const camTs0 = Math.round(great.circumferenceM / 64) - 2;
    const camGreat = { ts0: camTs0, s: 48.5, u: -12.3, h: 11.4 };

    const b1024 = generateProceduralFaunaBatch(great, 'great-1024', camGreat, 1024, 380);
    for (const yaw of [0, 0.85, 2.35, -1.7]) {
      const wasmScratch = createFaunaPackScratch(2048);
      const tsScratch = createFaunaPackScratch(2048);
      const nWasm = packFaunaBatchInto(b1024, camGreat, yaw, great, wasmScratch, 420, 2048);
      const nTs = packFaunaBatchIntoTs(b1024, camGreat, yaw, great, tsScratch, 420, 2048);
      expect(nWasm).toBe(nTs);
      expect(nWasm).toBeGreaterThan(200);
      assertScratchParity(wasmScratch, tsScratch);
    }

    // Large batch capped below total visible (`4096` items -> `maxVisible = 200`).
    const camRinglet = { ts0: 2, s: 10, u: 5, h: 4 };
    const b4096 = generateProceduralFaunaBatch(ringlet, 'ringlet-4096', camRinglet, 4096, 300);
    const sW = createFaunaPackScratch(256);
    const sT = createFaunaPackScratch(256);
    expect(packFaunaBatchInto(b4096, camRinglet, 1.2, ringlet, sW, 420, 200)).toBe(
      packFaunaBatchIntoTs(b4096, camRinglet, 1.2, ringlet, sT, 420, 200),
    );
    expect(sW.totalPacked).toBe(200);
    assertScratchParity(sW, sT);
  });

  it('handles NaN/Infinity fields, partial sim typed arrays, invalid species, and edge cases identically', () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const cam = { ts0: 5, s: 20, u: 0, h: 10 };
    const baseBatch = buildFaunaBatchFromItems('edge-cases', [
      { ts0: 5, s: 35, u: 2, h: 10, yawRad: 0.4, speedMps: 5, bodyPlan: 'grazer' },
      { ts0: 5, s: 40, u: -3, h: 12, yawRad: Number.NaN, speedMps: 3, bodyPlan: 'glider' },
      { ts0: Number.NaN, s: 30, u: 0, h: 10, yawRad: 0, speedMps: 2, bodyPlan: 'shoaler' },
      {
        ts0: 5,
        s: Number.POSITIVE_INFINITY,
        u: 0,
        h: 10,
        yawRad: 0,
        speedMps: 2,
        bodyPlan: 'burrower',
      },
      {
        ts0: 5,
        s: 32,
        u: 0,
        h: Number.NEGATIVE_INFINITY,
        yawRad: 0,
        speedMps: 2,
        bodyPlan: 'construct',
      },
    ]);
    // Corrupt some optional arrays and add out-of-range speciesId
    const customBatch: FaunaRenderBatch = {
      ...baseBatch,
      ts0: new Int32Array([5, 5, 5, 5, 5]),
      s: new Float32Array([35, 40, 30, Number.POSITIVE_INFINITY, 32]),
      pitchRad: new Float32Array([0.1, Number.NaN, 0, 0, 0]),
      speedMps: new Float32Array([5]), // shorter than limit=5 -> items >= 1 fall through
      velS: new Float32Array([0, 6, 0, 0, 3]),
      velU: new Float32Array([0, 8, 0, 0, 4]),
      gaitPhase: new Float32Array([1.1, Number.NaN]),
      speciesId: new Uint16Array([0, 1, 99, 3, 4]), // idx 2 out of bounds species
    };

    const sW = createFaunaPackScratch(16);
    const sT = createFaunaPackScratch(16);
    expect(packFaunaBatchInto(customBatch, cam, 0, small, sW, 420, 16)).toBe(
      packFaunaBatchIntoTs(customBatch, cam, 0, small, sT, 420, 16),
    );
    assertScratchParity(sW, sT);

    // Invalid camera / ring inputs fast-zero identically.
    expect(
      packFaunaBatchInto(customBatch, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, 0, small, sW),
    ).toBe(0);
    expect(packFaunaBatchInto(null, cam, 0, small, sW)).toBe(0);
    expect(packFaunaBatchInto(customBatch, cam, 0, { circumferenceM: 0 }, sW)).toBe(0);
  });

  it('falls back seamlessly to TS reference when WASM is unavailable (workerd CSP safety)', () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const cam = { ts0: 4, s: 10, u: 0, h: 8 };
    const batch = generateProceduralFaunaBatch(small, 'fallback-test', cam, 256, 300);
    const sWasm = createFaunaPackScratch(256);
    const sFallback = createFaunaPackScratch(256);

    const nWasm = packFaunaBatchInto(batch, cam, 0.25, small, sWasm, 420, 256);
    try {
      setFaunaWasmEnabledForTests(false);
      const nFallback = packFaunaBatchInto(batch, cam, 0.25, small, sFallback, 420, 256);
      expect(nFallback).toBe(nWasm);
      assertScratchParity(sFallback, sWasm);
    } finally {
      setFaunaWasmEnabledForTests(true);
    }
  });

  it('bounds linear memory at 64 pages (4 MiB) and fails closed when cap exceeds budget (#5830)', () => {
    const mod = getFaunaBatchWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      const inst = new WebAssembly.Instance(mod);
      const mem = inst.exports.memory as WebAssembly.Memory;
      expect(mem.buffer.byteLength).toBe(FAUNA_WASM_INITIAL_PAGES * 65_536);
      expect(() => mem.grow(FAUNA_WASM_MAX_PAGES - FAUNA_WASM_INITIAL_PAGES + 1)).toThrow(
        RangeError,
      );
    }

    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const cam = { ts0: 4, s: 10, u: 0, h: 8 };
    const batch = generateProceduralFaunaBatch(small, 'mem-cap-test', cam, 4, 300);
    const scratch = createFaunaPackScratch(4);
    expect(
      packFaunaBatchIntoWasm(batch, cam, 0, small.circumferenceM, 420, 500_000, 4, scratch),
    ).toBe(-1);
  });

  it('releases linear memory to 0 B after idle timeout while keeping Module cached and preserving parity', () => {
    vi.useFakeTimers();
    try {
      resetFaunaWasmForTests();
      expect(getFaunaWasmMemoryBytesForTest()).toBe(0);
      const small = ringSpecFromName('amber-hollow', presets.small).spec;
      const cam = { ts0: 4, s: 10, u: 0, h: 8 };
      const batch = generateProceduralFaunaBatch(small, 'idle-test', cam, 512, 300);
      const firstScratch = createFaunaPackScratch(512);
      const nFirst = packFaunaBatchInto(batch, cam, 0.25, small, firstScratch, 420, 512);
      expect(nFirst).toBeGreaterThan(0);
      expect(getFaunaWasmMemoryBytesForTest()).toBeGreaterThanOrEqual(
        FAUNA_WASM_INITIAL_PAGES * 65_536,
      );
      const modBefore = getFaunaBatchWasmModule();

      vi.advanceTimersByTime(RENDER_WASM_TIER1_IDLE_MS - 1);
      expect(getFaunaWasmMemoryBytesForTest()).toBeGreaterThan(0);

      vi.advanceTimersByTime(1);
      expect(getFaunaWasmMemoryBytesForTest()).toBe(0);
      expect(getFaunaBatchWasmModule()).toBe(modBefore);

      const secondScratch = createFaunaPackScratch(512);
      const nSecond = packFaunaBatchInto(batch, cam, 0.25, small, secondScratch, 420, 512);
      expect(nSecond).toBe(nFirst);
      expect(getFaunaWasmMemoryBytesForTest()).toBeGreaterThanOrEqual(
        FAUNA_WASM_INITIAL_PAGES * 65_536,
      );
      assertScratchParity(secondScratch, firstScratch, 0);

      disposeFaunaWasmInstance();
      expect(getFaunaWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('meets normalized CPU packing budget for 1,024 / 2,048 / 4,096 creatures via measureBudget', async () => {
    const tuned = ringSpecFromName('amber-hollow', presets.tuned).spec;
    const cam = { ts0: 15, s: 12, u: 0, h: 8 };
    const batch1024 = generateProceduralFaunaBatch(tuned, 'fauna-wasm-1024', cam, 1024, 360);
    const scratch1024 = createFaunaPackScratch(1024);
    const tsScratch1024 = createFaunaPackScratch(1024);
    const w1024 = await measureBudget(() => {
      packFaunaBatchInto(batch1024, cam, 0.3, tuned, scratch1024, 420, 1024);
    });
    const t1024 = await measureBudget(() => {
      packFaunaBatchIntoTs(batch1024, cam, 0.3, tuned, tsScratch1024, 420, 1024);
    });
    console.log(
      `[render-fauna-wasm] pack 1024 fauna: wasm=${w1024.ms.toFixed(4)} ms (norm=${w1024.normalisedMs.toFixed(4)} ms) vs ts=${t1024.ms.toFixed(4)} ms (~${(t1024.ms / Math.max(1e-6, w1024.ms)).toFixed(2)}x, packed=${scratch1024.totalPacked})`,
    );

    const batch = generateProceduralFaunaBatch(tuned, 'fauna-wasm-budget', cam, 2048, 360);
    const scratch = createFaunaPackScratch(2048);

    const m = await measureBudget(() => {
      packFaunaBatchInto(batch, cam, 0.3, tuned, scratch, 420, 2048);
    });

    console.log(
      `[render-fauna-wasm] pack 2048 fauna: raw=${m.ms.toFixed(4)} ms norm=${m.normalisedMs.toFixed(4)} ms (factor=${m.runnerFactor.toFixed(2)}, packed=${scratch.totalPacked}, budget=0.35 ms, 10x=3.5 ms)`,
    );
    expect(scratch.totalPacked).toBeGreaterThan(500);
    // AGENTS.md Rule 9: CI asserts 10x real 0.35 ms budget only.
    expect(m.normalisedMs).toBeLessThan(3.5);

    const batch4096 = generateProceduralFaunaBatch(tuned, 'fauna-wasm-4096', cam, 4096, 360);
    const scratch4096 = createFaunaPackScratch(4096);
    const tsScratch4096 = createFaunaPackScratch(4096);
    const w4096 = await measureBudget(() => {
      packFaunaBatchInto(batch4096, cam, 0.3, tuned, scratch4096, 420, 4096);
    });
    const t4096 = await measureBudget(() => {
      packFaunaBatchIntoTs(batch4096, cam, 0.3, tuned, tsScratch4096, 420, 4096);
    });
    console.log(
      `[render-fauna-wasm] pack 4096 fauna: wasm=${w4096.ms.toFixed(4)} ms (norm=${w4096.normalisedMs.toFixed(4)} ms) vs ts=${t4096.ms.toFixed(4)} ms (~${(t4096.ms / Math.max(1e-6, w4096.ms)).toFixed(2)}x, packed=${scratch4096.totalPacked})`,
    );
    expect(w4096.normalisedMs).toBeLessThan(7.0);

    // Sloped 2,048-fauna parity & budget verification (#6522).
    const slopeS = new Float32Array(2048);
    const slopeU = new Float32Array(2048);
    for (let i = 0; i < 2048; i++) {
      slopeS[i] = i % 17 === 0 ? Number.NaN : Math.sin(i * 0.31) * 0.4;
      slopeU[i] = i % 23 === 0 ? Number.POSITIVE_INFINITY : Math.cos(i * 0.19) * 0.4;
    }
    const slopedBatch: FaunaRenderBatch = { ...batch, groundSlopeS: slopeS, groundSlopeU: slopeU };
    const sw = createFaunaPackScratch(2048);
    const st = createFaunaPackScratch(2048);
    expect(packFaunaBatchInto(slopedBatch, cam, 0.3, tuned, sw, 420, 2048)).toBe(
      packFaunaBatchIntoTs(slopedBatch, cam, 0.3, tuned, st, 420, 2048),
    );
    assertScratchParity(sw, st);
  });
});
