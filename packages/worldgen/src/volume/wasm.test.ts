import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { evalBaseHeightNormalised } from '../terrain/layers.ts';
import { baseFoundationHeightAt } from './foundation.ts';
import {
  evalBaseFoundationWasm,
  evalBaseHeightWasm,
  fillBaseGridRectWasm,
  getBaseKernelWasmBytes,
  getBaseKernelWasmModule,
  getVolumeKernelWasmBytes,
  getVolumeKernelWasmModule,
  isVolumeWasmActive,
} from './wasm/index.ts';

describe('volume WASM kernels (#1513)', () => {
  it('stays strictly <= 4,096 bytes per module and compiles synchronously', () => {
    const baseBytes = getBaseKernelWasmBytes();
    const volBytes = getVolumeKernelWasmBytes();
    expect(baseBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(volBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(baseBytes)).toBe(true);
    expect(WebAssembly.validate(volBytes)).toBe(true);
    expect(getBaseKernelWasmModule()).not.toBeNull();
    expect(getVolumeKernelWasmModule()).not.toBeNull();
    expect(isVolumeWasmActive()).toBe(true);
  });

  it('matches evalBaseHeightNormalised, 16x16 grids, and baseFoundationHeightAt bit-for-bit across all 5 ring classes', () => {
    const presetEntries = [
      ['small', presets.small],
      ['bishop', presets.bishop],
      ['tuned', presets.tuned],
      ['great', presets.great],
      ['orbital', presets.orbital],
    ] as const;

    for (const [, preset] of presetEntries) {
      const ctx = ringContext(ringSpecFromName('amber-hollow', preset).spec);
      const samples: Array<[number, number, number]> = [
        [0, 0, 0],
        [0, 12.345, -ctx.halfWidthM * 0.4],
        [ctx.tilesAround0 - 1, 63.5, ctx.halfWidthM * 0.85],
        [Math.floor(ctx.tilesAround0 * 0.37), 31.25, -ctx.halfWidthM * 0.92],
        [ctx.tilesAround0 - 1, 62.75, ctx.halfWidthM * 0.15],
        [17, 45.125, -1234.5],
      ];

      for (const [ts0, s, u] of samples) {
        for (const oct of [0, 1, 6, TERRAIN_OCTAVES]) {
          const ref = evalBaseHeightNormalised(ctx, ts0, s, u, oct);
          const got = evalBaseHeightWasm(ctx, ts0, s, u, oct);
          expect(got).toBe(ref);
        }
        const groundH = evalBaseHeightNormalised(ctx, ts0, s, u, TERRAIN_OCTAVES);
        const fRef = baseFoundationHeightAt(ctx, ts0, s, u, groundH);
        const fGot = evalBaseFoundationWasm(ctx, ts0, s, u, groundH);
        expect(fGot).toBe(fRef);
      }

      const seamSamples: Array<[number, number, number, number, number]> = [
        [0, -5.5, ctx.tilesAround0 - 1, 58.5, 1234.5],
        [ctx.tilesAround0, 0.25, 0, 0.25, -5678.9],
        [-1, 64.5, 0, 0.5, 0],
      ];
      for (const [rawTs0, rawS, nTs0, nS, u] of seamSamples) {
        const ref = evalBaseHeightNormalised(ctx, nTs0, nS, u, TERRAIN_OCTAVES);
        const got = evalBaseHeightWasm(ctx, rawTs0, rawS, u, TERRAIN_OCTAVES);
        expect(got).toBe(ref);
      }

      const grid = new Float64Array(256);
      expect(fillBaseGridRectWasm(ctx, 0, 0, -100, 16, 16, 1, grid)).toBe(true);
      for (let lu = 0; lu < 16; lu++) {
        for (let ls = 0; ls < 16; ls++) {
          const ref = evalBaseHeightNormalised(ctx, 0, ls, -100 + lu, TERRAIN_OCTAVES);
          expect(grid[lu * 16 + ls]).toBe(ref);
        }
      }
    }
  });
});
