import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { syntheticHeightRaw } from '../../terrain/synthetic.ts';
import {
  createSpaceTethersPackScratch,
  packSpaceTethersInto,
  SPACE_TETHER_INSTANCE_FLOATS,
  type SpaceTetherGroundSampler,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  decodeSpaceTethersWasmBase64,
  getSpaceTethersWasmBytes,
  getSpaceTethersWasmModule,
  resetSpaceTethersWasmForTest,
  setSpaceTethersWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const MAX_SYNC_WASM_BYTES = 4096;

function u32Bits(buf: Float32Array, count: number): number[] {
  const view = new Uint32Array(buf.buffer, buf.byteOffset, count * SPACE_TETHER_INSTANCE_FLOATS);
  return Array.from(view);
}

function captureSamplerParity(
  ring: RingSpec,
  viewPos: { ts0: number; s: number; u: number; h: number },
  drawDistM: number,
  maxVisible = 24,
  baseSampler: SpaceTetherGroundSampler = syntheticHeightRaw,
): {
  readonly count: number;
  readonly bits: number[];
  readonly calls: Array<readonly [number, number, number]>;
  readonly cacheCount: number;
} {
  const calls: Array<readonly [number, number, number]> = [];
  const wrappedSampler: SpaceTetherGroundSampler = (r, ts0, sOff, u) => {
    calls.push([ts0, sOff, u]);
    return baseSampler(r, ts0, sOff, u);
  };
  const scratch = createSpaceTethersPackScratch(maxVisible);
  const count = packSpaceTethersInto(scratch, ring, viewPos, drawDistM, wrappedSampler);
  return {
    count,
    bits: u32Bits(scratch.instances, count),
    calls,
    cacheCount: scratch.cacheCount,
  };
}

describe('space-tethers wasm kernel', () => {
  afterEach(() => {
    resetSpaceTethersWasmForTest();
    vi.restoreAllMocks();
  });

  it('embeds a <= 4,096 B zero-import static 1-page module matching build.ts --check', () => {
    const wasmBytes = getSpaceTethersWasmBytes();
    const committed = new Uint8Array(readFileSync(join(wasmDir, 'tethers-kernel.wasm')));
    expect(wasmBytes.byteLength).toBe(committed.byteLength);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(Array.from(wasmBytes.subarray(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(
      Array.from(decodeSpaceTethersWasmBase64(Buffer.from(committed).toString('base64'))),
    ).toEqual(Array.from(committed));

    const mod = getSpaceTethersWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      const inst = new WebAssembly.Instance(mod, {});
      const mem = inst.exports.mem;
      expect(mem).toBeInstanceOf(WebAssembly.Memory);
      expect((mem as WebAssembly.Memory).buffer.byteLength).toBe(65_536);
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('maintains 0-ULP bitwise output and exact groundSampler call parity across Open, Great, and O’Neill presets', () => {
    const great = ringSpecFromName('wasm-great', presets.great).spec;
    const islandA = ringSpecFromName('wasm-island-a', cylinderPresets.islandThree).spec;
    const islandB = ringSpecFromName('wasm-island-b', cylinderPresets.islandThreeBanded).spec;
    const oddBanded: RingSpec = { ...islandB, bands: 3, seed: 424242n };
    const weathered: RingSpec = { ...great, condition: 'weathered' };
    const failing: RingSpec = { ...great, condition: 'failing' };
    const cliffySampler: SpaceTetherGroundSampler = (_r, ts0, sOff, u) => {
      const n = Math.sin(ts0 * 0.037 + sOff * 0.011 + u * 0.0023);
      return n > 0.1 ? 35 + n * 40 : -8;
    };

    const cases: Array<{
      readonly name: string;
      readonly ring: RingSpec;
      readonly viewPos: { ts0: number; s: number; u: number; h: number };
      readonly drawDistM: number;
      readonly maxVisible?: number;
      readonly sampler?: SpaceTetherGroundSampler;
    }> = [
      {
        name: 'great-default',
        ring: great,
        viewPos: { ts0: 120, s: 18.5, u: -400, h: 90 },
        drawDistM: 16_000,
      },
      {
        name: 'great-wrap-before-seam',
        ring: great,
        viewPos: { ts0: Math.floor(great.circumferenceM / 64) - 1, s: 55.25, u: 120, h: 110 },
        drawDistM: 18_000,
      },
      {
        name: 'great-wrap-after-seam',
        ring: great,
        viewPos: { ts0: 0, s: 1.5, u: 120, h: 110 },
        drawDistM: 18_000,
      },
      {
        name: 'oneill-option-a',
        ring: islandA,
        viewPos: { ts0: 10, s: 8, u: 250, h: 65 },
        drawDistM: 16_000,
        sampler: () => 42,
      },
      {
        name: 'oneill-option-b-6bands',
        ring: islandB,
        viewPos: { ts0: 20, s: 12, u: -300, h: 80 },
        drawDistM: 24_000,
        sampler: () => 55,
      },
      {
        name: 'oneill-option-b-3bands-cliffy',
        ring: oddBanded,
        viewPos: { ts0: 5, s: 32, u: 100, h: 50 },
        drawDistM: 20_000,
        sampler: cliffySampler,
      },
      {
        name: 'weathered',
        ring: weathered,
        viewPos: { ts0: 400, s: 4, u: 0, h: 70 },
        drawDistM: 16_000,
      },
      {
        name: 'failing-capped',
        ring: failing,
        viewPos: { ts0: 400, s: 4, u: 0, h: 70 },
        drawDistM: 28_000,
        maxVisible: 5,
      },
    ];

    for (const c of cases) {
      setSpaceTethersWasmDisabledForTest(false);
      const wasmRes = captureSamplerParity(
        c.ring,
        c.viewPos,
        c.drawDistM,
        c.maxVisible ?? 24,
        c.sampler,
      );
      setSpaceTethersWasmDisabledForTest(true);
      const tsRes = captureSamplerParity(
        c.ring,
        c.viewPos,
        c.drawDistM,
        c.maxVisible ?? 24,
        c.sampler,
      );

      expect(wasmRes.count, `${c.name} count`).toBe(tsRes.count);
      expect(wasmRes.cacheCount, `${c.name} cacheCount`).toBe(tsRes.cacheCount);
      expect(wasmRes.bits, `${c.name} 0-ULP instance bits`).toEqual(tsRes.bits);
      expect(wasmRes.calls, `${c.name} sampler calls`).toEqual(tsRes.calls);
    }
  });

  it('preserves 0 sampler calls on warm cache hits and isolates interleaved scratch instances', () => {
    const great = ringSpecFromName('wasm-multi', presets.great).spec;
    const islandB = ringSpecFromName('wasm-multi-b', cylinderPresets.islandThreeBanded).spec;
    let callsA = 0;
    const samplerA: SpaceTetherGroundSampler = (r, ts0, sOff, u) => {
      callsA++;
      return syntheticHeightRaw(r, ts0, sOff, u);
    };
    const samplerB: SpaceTetherGroundSampler = () => 60;

    const scratchA = createSpaceTethersPackScratch();
    const scratchB = createSpaceTethersPackScratch();
    const viewA1 = { ts0: 50, s: 12, u: 0, h: 90 };
    const viewA2 = { ts0: 50, s: 28, u: 140, h: 95 }; // Same 2.4km cell -> warm cache hit.
    const viewB = { ts0: 8, s: 4, u: 0, h: 60 };

    const cA1 = packSpaceTethersInto(scratchA, great, viewA1, 16_000, samplerA);
    expect(cA1).toBeGreaterThan(0);
    const coldCallsA = callsA;
    expect(coldCallsA).toBeGreaterThan(0);

    // Overwrite WASM linear memory with scratchB on a different ring, then warm-hit scratchA.
    const cB = packSpaceTethersInto(scratchB, islandB, viewB, 16_000, samplerB);
    expect(cB).toBeGreaterThan(0);

    const cA2 = packSpaceTethersInto(scratchA, great, viewA2, 16_000, samplerA);
    expect(callsA).toBe(coldCallsA); // Strict zero sampler calls on warm hit after scratch switch!

    setSpaceTethersWasmDisabledForTest(true);
    const refScratch = createSpaceTethersPackScratch();
    packSpaceTethersInto(refScratch, great, viewA1, 16_000, syntheticHeightRaw);
    const cTsA2 = packSpaceTethersInto(refScratch, great, viewA2, 16_000, syntheticHeightRaw);
    expect(cA2).toBe(cTsA2);
    expect(u32Bits(scratchA.instances, cA2)).toEqual(u32Bits(refScratch.instances, cTsA2));
  });

  it('falls back cleanly to pure TS when WebAssembly is unavailable, compilation throws, or inputs are non-finite', () => {
    const great = ringSpecFromName('wasm-fb', presets.great).spec;
    const view = { ts0: 80, s: 10, u: 0, h: 80 };

    setSpaceTethersWasmDisabledForTest(true);
    const tsRef = createSpaceTethersPackScratch();
    const tsCount = packSpaceTethersInto(tsRef, great, view, 16_000);
    const tsBits = u32Bits(tsRef.instances, tsCount);
    resetSpaceTethersWasmForTest();

    // Missing WebAssembly global
    const origWa = globalThis.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      const sMissing = createSpaceTethersPackScratch();
      const cMissing = packSpaceTethersInto(sMissing, great, view, 16_000);
      expect(cMissing).toBe(tsCount);
      expect(u32Bits(sMissing.instances, cMissing)).toEqual(tsBits);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWa,
        configurable: true,
        writable: true,
      });
    }

    // CSP compile error throw
    resetSpaceTethersWasmForTest();
    vi.spyOn(WebAssembly, 'Module').mockImplementation(() => {
      throw new WebAssembly.CompileError('blocked by CSP');
    });
    const sCsp = createSpaceTethersPackScratch();
    const cCsp = packSpaceTethersInto(sCsp, great, view, 16_000);
    expect(cCsp).toBe(tsCount);
    expect(u32Bits(sCsp.instances, cCsp)).toEqual(tsBits);

    // Non-finite & -0 inputs must never crash or throw
    resetSpaceTethersWasmForTest();
    const sEdge = createSpaceTethersPackScratch();
    expect(packSpaceTethersInto(sEdge, great, { ts0: Number.NaN, s: 0, u: 0, h: 80 })).toBe(0);
    expect(
      packSpaceTethersInto(sEdge, great, { ts0: 0, s: Number.POSITIVE_INFINITY, u: 0, h: 80 }),
    ).toBe(0);
    const negZeroCount = packSpaceTethersInto(sEdge, great, { ts0: -0, s: -0, u: -0, h: 80 });
    expect(negZeroCount).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < negZeroCount * SPACE_TETHER_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(sEdge.instances[i])).toBe(true);
    }
  });

  it('meets Rule-9 perfkit CPU budgets for warm cache-hit and cold cell-miss packing', async () => {
    const great = ringSpecFromName('wasm-perf', presets.great).spec;
    const scratch = createSpaceTethersPackScratch();
    const view = { ts0: 120, s: 12, u: 0, h: 90 };
    expect(packSpaceTethersInto(scratch, great, view, 16_000)).toBeGreaterThan(0);

    const warm = await measureBudget(
      () => {
        let total = 0;
        for (let i = 0; i < 200; i++) {
          total += packSpaceTethersInto(scratch, great, view, 16_000);
        }
        return total;
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );
    console.info(
      `[space-tethers wasm warm perf] 200x pack: ms=${warm.ms.toFixed(4)}ms (norm=${warm.normalisedMs.toFixed(4)}ms, perFrame=${(warm.ms / 200).toFixed(4)}ms, factor=${warm.runnerFactor.toFixed(2)})`,
    );
    // Rule-9: real budget is 5.0 ms per 200x warm pack batch (0.025 ms/frame); CI asserts at 10x (50.0 ms).
    expect(warm.normalisedMs).toBeLessThan(50.0);

    let step = 0;
    const cold = await measureBudget(
      () => {
        step++;
        scratch.cacheRing = null;
        return packSpaceTethersInto(
          scratch,
          great,
          { ts0: 120 + step * 50, s: 12, u: 0, h: 90 },
          16_000,
        );
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );
    console.info(
      `[space-tethers wasm cold perf] 1x cold cell scan: ms=${cold.ms.toFixed(4)}ms (norm=${cold.normalisedMs.toFixed(4)}ms, factor=${cold.runnerFactor.toFixed(2)})`,
    );
    // Rule-9: real budget is 5.0 ms per cold 2.4km cell scan; CI asserts at 10x (50.0 ms).
    expect(cold.normalisedMs).toBeLessThan(50.0);
  });
});
