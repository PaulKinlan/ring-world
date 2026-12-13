// Fixed-Width v128 SIMD bounds, 0-ULP edge parity, and CompileError fallback tests
// for @arcward/worldgen/volume kernels (Refs #5376, Design 64 / 70).
import { normalisePos } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { evalBaseHeightNormalised, heightAt } from '../terrain/layers.ts';
import { fillPaddedChunk } from './field.ts';
import { baseFoundationHeightAt } from './foundation.ts';
import { groundWithVolume } from './ground.ts';
import { raycastVolume } from './raycast.ts';
import { createVolumeStore } from './store.ts';
import {
  evalBaseFoundationWasm,
  evalBaseHeightWasm,
  getBaseKernelWasmBytes,
  getVolumeKernelWasmBytes,
  setForceVolumeTsFallback,
} from './wasm/index.ts';

function createUlebReader(bytes: Uint8Array): {
  pos: () => number;
  seek: (p: number) => void;
  uleb: () => number;
  byte: () => number;
} {
  let cursor = 8;
  return {
    pos: () => cursor,
    seek: (p: number) => {
      cursor = p;
    },
    byte: () => bytes[cursor++] ?? 0,
    uleb: () => {
      let val = 0;
      let shift = 0;
      while (cursor < bytes.length) {
        const b = bytes[cursor++] ?? 0;
        val |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) return val;
        shift += 7;
      }
      return val;
    },
  };
}

function readMemoryBounds(bytes: Uint8Array): { hasMax: boolean; min: number; max: number } {
  const r = createUlebReader(bytes);
  while (r.pos() < bytes.length) {
    const id = r.byte();
    const size = r.uleb();
    const end = r.pos() + size;
    if (id === 5) {
      const count = r.uleb();
      expect(count).toBe(1);
      const flags = r.uleb();
      const min = r.uleb();
      const max = (flags & 1) !== 0 ? r.uleb() : -1;
      return { hasMax: (flags & 1) !== 0, min, max };
    }
    r.seek(end);
  }
  throw new Error('WASM memory section missing');
}

function scanSimdOpcodes(bytes: Uint8Array): { fixedCount: number; relaxedCount: number } {
  const r = createUlebReader(bytes);
  let fixedCount = 0;
  let relaxedCount = 0;
  while (r.pos() < bytes.length) {
    const id = r.byte();
    const size = r.uleb();
    const end = r.pos() + size;
    if (id === 10) {
      const n = r.uleb();
      for (let i = 0; i < n; i++) {
        const fSize = r.uleb();
        const fEnd = r.pos() + fSize;
        while (r.pos() < fEnd) {
          if (r.byte() === 0xfd && r.pos() < fEnd) {
            const op = r.uleb();
            if (op >= 0x100 && op <= 0x114) relaxedCount++;
            else if (op <= 0xff) fixedCount++;
          }
        }
        r.seek(fEnd);
      }
    }
    r.seek(end);
  }
  return { fixedCount, relaxedCount };
}

describe('volume Fixed-Width v128 SIMD bounds, parity, and fallback (#5376)', () => {
  it('enforces bounded linear memory, <= 4,096 B, Fixed-Width v128 SIMD, and 0 Relaxed SIMD', () => {
    const baseBytes = getBaseKernelWasmBytes();
    const volBytes = getVolumeKernelWasmBytes();
    expect(baseBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(volBytes.byteLength).toBeLessThanOrEqual(4096);

    expect(readMemoryBounds(baseBytes)).toEqual({ hasMax: true, min: 2, max: 2 });
    expect(readMemoryBounds(volBytes)).toEqual({ hasMax: true, min: 8, max: 8 });

    const baseSimd = scanSimdOpcodes(baseBytes);
    const volSimd = scanSimdOpcodes(volBytes);
    expect(baseSimd.fixedCount).toBeGreaterThan(0);
    expect(baseSimd.relaxedCount).toBe(0);
    expect(volSimd.fixedCount).toBeGreaterThan(0);
    expect(volSimd.relaxedCount).toBe(0);
  });

  it('preserves 0-ULP Object.is parity on -0.0, Great-Ring seam, rim, and subnormals', () => {
    const ctx = ringContext(ringSpecFromName('simd-edge', presets.orbital).spec);
    const edgeCoords: Array<[number, number, number]> = [
      [0, -0.0, -0.0],
      [0, 1e-310, -1e-310],
      [ctx.tilesAround0 - 1, 63.9999, ctx.halfWidthM * 0.91],
      [ctx.tilesAround0, 0.0, -ctx.halfWidthM * 0.85],
    ];
    for (const [ts0, s, u] of edgeCoords) {
      for (const oct of [0, 1, TERRAIN_OCTAVES]) {
        const ref = evalBaseHeightNormalised(ctx, ts0, s, u, oct);
        const got = evalBaseHeightWasm(ctx, ts0, s, u, oct);
        expect(Object.is(got, ref)).toBe(true);
      }
      const h = evalBaseHeightNormalised(ctx, ts0, s, u, TERRAIN_OCTAVES);
      const fRef = baseFoundationHeightAt(ctx, ts0, s, u, h);
      const fGot = evalBaseFoundationWasm(ctx, ts0, s, u, h);
      expect(Object.is(fGot, fRef)).toBe(true);
    }

    const store = createVolumeStore(ctx);
    const baseH = heightAt(ctx, 5, 18.4, 12);
    store.applyBrush({
      kind: 'dig',
      centre: normalisePos({ ts0: 5, s: 18.4, u: 12, h: baseH - 1.5 }, ctx.spec.circumferenceM),
      radiusM: 5.5,
      strength: 1,
    });
    const key = store.listEditedChunks()[0];
    if (!key) throw new Error('Expected edited chunk');
    const gv = groundWithVolume(ctx, store);

    const wasmChunk = fillPaddedChunk(ctx, store, key, undefined, { spanVoxels: 32, lod: 0 });
    const wasmH = gv.heightAt(5, 18.4, 12);
    const wasmRay = raycastVolume(
      ctx,
      store,
      { ts0: 5, s: 14, u: 10, h: baseH + 16 },
      [0.45, 0.25, -0.85],
      60,
    );

    setForceVolumeTsFallback(true);
    try {
      const tsChunk = fillPaddedChunk(ctx, store, key, undefined, { spanVoxels: 32, lod: 0 });
      const tsH = gv.heightAt(5, 18.4, 12);
      const tsRay = raycastVolume(
        ctx,
        store,
        { ts0: 5, s: 14, u: 10, h: baseH + 16 },
        [0.45, 0.25, -0.85],
        60,
      );
      expect(wasmChunk.sdf).toEqual(tsChunk.sdf);
      expect(wasmChunk.material).toEqual(tsChunk.material);
      expect(Object.is(wasmH, tsH)).toBe(true);
      expect(Object.is(wasmRay.distM, tsRay.distM)).toBe(true);
      expect(wasmRay.material).toBe(tsRay.material);
    } finally {
      setForceVolumeTsFallback(false);
    }
  });

  it('degrades transparently to pure TS with 0-ULP parity on no-SIMD WebAssembly.CompileError', async () => {
    const ctx = ringContext(ringSpecFromName('simd-fallback', presets.small).spec);
    const refH = evalBaseHeightNormalised(ctx, 5, 18.4, 12, TERRAIN_OCTAVES);
    const refFound = baseFoundationHeightAt(ctx, 5, 18.4, 12, refH);
    const store = createVolumeStore(ctx);
    const baseH = heightAt(ctx, 5, 18.4, 12);
    store.applyBrush({
      kind: 'dig',
      centre: normalisePos({ ts0: 5, s: 18.4, u: 12, h: baseH - 1.5 }, ctx.spec.circumferenceM),
      radiusM: 5.5,
      strength: 1,
    });
    const key = store.listEditedChunks()[0];
    if (!key) throw new Error('Expected edited chunk');
    const refChunk = fillPaddedChunk(ctx, store, key);
    const refGroundH = groundWithVolume(ctx, store).heightAt(5, 18.4, 12);
    const refRay = raycastVolume(
      ctx,
      store,
      { ts0: 5, s: 14, u: 10, h: baseH + 16 },
      [0.45, 0.25, -0.85],
      60,
    );

    vi.resetModules();
    vi.spyOn(WebAssembly, 'Module').mockImplementation((() => {
      throw new WebAssembly.CompileError('v128 SIMD unsupported');
    }) as never);
    try {
      const wasmMod = await import('./wasm/index.ts');
      const fieldMod = await import('./field.ts');
      const foundMod = await import('./foundation.ts');
      const groundMod = await import('./ground.ts');
      const rayMod = await import('./raycast.ts');

      expect(wasmMod.isVolumeWasmActive()).toBe(false);
      expect(wasmMod.getBaseKernelWasmModule()).toBeNull();
      expect(wasmMod.getVolumeKernelWasmModule()).toBeNull();
      expect(Object.is(wasmMod.evalBaseHeightFast(ctx, 5, 18.4, 12, TERRAIN_OCTAVES), refH)).toBe(
        true,
      );
      expect(Object.is(foundMod.baseFoundationHeightAt(ctx, 5, 18.4, 12, refH), refFound)).toBe(
        true,
      );

      const fbChunk = fieldMod.fillPaddedChunk(ctx, store, key);
      const fbGroundH = groundMod.groundWithVolume(ctx, store).heightAt(5, 18.4, 12);
      const fbRay = rayMod.raycastVolume(
        ctx,
        store,
        { ts0: 5, s: 14, u: 10, h: baseH + 16 },
        [0.45, 0.25, -0.85],
        60,
      );
      expect(fbChunk.sdf).toEqual(refChunk.sdf);
      expect(fbChunk.material).toEqual(refChunk.material);
      expect(Object.is(fbGroundH, refGroundH)).toBe(true);
      expect(Object.is(fbRay.distM, refRay.distM)).toBe(true);
    } finally {
      vi.restoreAllMocks();
      vi.resetModules();
    }
  });
});
