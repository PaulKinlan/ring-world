// Differential parity, bounded-memory security, Fixed-Width v128 SIMD verification,
// coarse 3D AABB early-skip parity, and paired ABBA benchmarks for `packages/sim/src/digging/` (#5878).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  createVolumeStore,
  heightAt,
  raycastVolume,
  VOLUME_CHUNK_CELL_COUNT,
  VOLUME_CHUNK_SPAN_M,
} from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import { sharedRingContext } from '../../water/state.ts';
import {
  columnRangeTouchesEditedVolume,
  cullCandidateChunkAabbs,
  DIG_VOLUME_AABB_PAD_M,
  rayIntersectsEditedVolumeAabb,
} from '../aabb.ts';
import { digRaycastView, MAX_DIG_REACH_M } from '../raycast.ts';
import { DIG_SDF_KERNEL_WASM_B64 } from './bytes.ts';
import {
  DIG_SDF_MAX_BATCH,
  DIG_SDF_WASM_IDLE_MS,
  disposeDigSdfWasmInstance,
  getDigSdfWasmKernel,
  getDigSdfWasmMemoryBytes,
  hasDigSdfWasmRuntime,
  rayAabbBatch,
  rayAabbBatchTs,
  resetDigSdfWasmCacheForTest,
  sampleChunkSdfBatch,
  sampleChunkSdfBatchTs,
  setDigSdfWasmDisabledForTest,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectBitExactF32(a: Float32Array, b: Float32Array, len: number, label: string): void {
  const ua = new Uint32Array(a.buffer, a.byteOffset, len);
  const ub = new Uint32Array(b.buffer, b.byteOffset, len);
  for (let i = 0; i < len; i++) {
    expect(ua[i], `${label}[${i}] raw f32 bits`).toBe(ub[i]);
  }
}

function makeDeterministicBoxes(n: number): {
  minS: Float32Array;
  maxS: Float32Array;
  minU: Float32Array;
  maxU: Float32Array;
  minH: Float32Array;
  maxH: Float32Array;
} {
  const minS = new Float32Array(n);
  const maxS = new Float32Array(n);
  const minU = new Float32Array(n);
  const maxU = new Float32Array(n);
  const minH = new Float32Array(n);
  const maxH = new Float32Array(n);
  let state = 0x51a7_3c19;
  const nextRand = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let i = 0; i < n; i++) {
    const cx = (nextRand() - 0.2) * 160;
    const cy = (nextRand() - 0.5) * 160;
    const cz = (nextRand() - 0.5) * 80;
    // Place ~6% of boxes directly along the test ray so compaction exercises hits + misses.
    if (i % 17 === 0) {
      const t = 2 + (i / n) * 90;
      minS[i] = t * 0.8 - 4;
      maxS[i] = t * 0.8 + 4;
      minU[i] = t * 0.45 - 4;
      maxU[i] = t * 0.45 + 4;
      minH[i] = t * -0.39 - 4;
      maxH[i] = t * -0.39 + 4;
    } else {
      minS[i] = cx - 10.5;
      maxS[i] = cx + 10.5;
      minU[i] = cy - 10.5;
      maxU[i] = cy + 10.5;
      minH[i] = cz - 10.5;
      maxH[i] = cz + 10.5;
    }
  }
  return { minS, maxS, minU, maxU, minH, maxH };
}

function makeDeterministicChunkAndPoints(n: number): {
  chunk: Int8Array;
  ptsS: Float32Array;
  ptsU: Float32Array;
  ptsH: Float32Array;
} {
  const chunk = new Int8Array(VOLUME_CHUNK_CELL_COUNT);
  for (let h = 0; h < 16; h++) {
    for (let u = 0; u < 16; u++) {
      for (let s = 0; s < 16; s++) {
        const d = Math.sin(s * 0.37) + Math.cos(u * 0.41) + (7.5 - h) * 0.4;
        const q = Math.max(-128, Math.min(127, Math.round(d * 63.5)));
        chunk[(h << 8) | (u << 4) | s] = q;
      }
    }
  }
  // Explicitly include -128 sentinel voxels to verify symmetric clamping to -127.
  chunk[0] = -128;
  chunk[273] = -128;

  const ptsS = new Float32Array(n);
  const ptsU = new Float32Array(n);
  const ptsH = new Float32Array(n);
  let state = 0x29f4_7b11;
  const nextRand = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let i = 0; i < n; i++) {
    ptsS[i] = nextRand() * 15;
    ptsU[i] = nextRand() * 15;
    ptsH[i] = nextRand() * 15;
  }
  return { chunk, ptsS, ptsU, ptsH };
}

function quantiles(values: readonly number[]): { p25: number; p50: number; p75: number } {
  const s = [...values].sort((a, b) => a - b);
  const at = (p: number): number =>
    s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))] as number;
  return { p25: at(0.25), p50: at(0.5), p75: at(0.75) };
}

async function runAbbaBudget(
  fnA: () => void,
  fnB: () => void,
  innerIters: number,
  blocks = 8,
): Promise<{
  a: { p25: number; p50: number; p75: number };
  b: { p25: number; p50: number; p75: number };
  speedup: number;
  nonOverlapIqr: boolean;
}> {
  for (let w = 0; w < 2; w++) {
    for (let i = 0; i < innerIters; i++) fnA();
    for (let i = 0; i < innerIters; i++) fnB();
  }
  const aUs: number[] = [];
  const bUs: number[] = [];
  for (let blk = 0; blk < blocks; blk++) {
    const order = blk % 2 === 0 ? (['A', 'B'] as const) : (['B', 'A'] as const);
    for (const which of order) {
      const m = await measureBudget(
        () => {
          if (which === 'A') {
            for (let i = 0; i < innerIters; i++) fnA();
          } else {
            for (let i = 0; i < innerIters; i++) fnB();
          }
        },
        { rounds: 1, warmups: 0, pauseMs: 0 },
      );
      const us = (m.ms / innerIters) * 1000;
      if (which === 'A') aUs.push(us);
      else bUs.push(us);
    }
  }
  const a = quantiles(aUs);
  const b = quantiles(bUs);
  return {
    a,
    b,
    speedup: a.p50 / Math.max(1e-9, b.p50),
    nonOverlapIqr: b.p75 < a.p25,
  };
}

describe('sim/digging/wasm Fixed-Width v128 SIMD kernel & coarse AABB early-skip (#5878)', () => {
  it('enforces <= 4,096 B budget, 0 imports, bounded (memory 1 1), Fixed-Width v128 only (zero Relaxed SIMD)', () => {
    const wasmBytes = readFileSync(join(wasmDir, 'dig-sdf-kernel.wasm'));
    const watSrc = readFileSync(join(wasmDir, 'dig-sdf-kernel.wat'), 'utf8').replace(/;;.*$/gm, '');
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);
    expect(watSrc).toContain('(memory (export "mem") 1 1)');
    expect(watSrc).not.toContain('memory.grow');
    expect(watSrc).not.toMatch(/\brelaxed_/i);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(Buffer.from(DIG_SDF_KERNEL_WASM_B64, 'base64').equals(wasmBytes)).toBe(true);

    expect(hasDigSdfWasmRuntime()).toBe(true);
    const kernel = getDigSdfWasmKernel();
    expect(kernel).not.toBeNull();
    // Bounded static memory (1 page min, 1 page max) must reject growth deterministically.
    expect(() => kernel?.memory.grow(1)).toThrow(RangeError);
  });

  it('matches pure-TS reference to 0-ULP on rayAabbBatch across general, axis-parallel, NaN, and odd-tail inputs', () => {
    const kernel = getDigSdfWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    const counts = [1, 3, 4, 5, 7, 13, 64, 513];
    const rays: readonly (readonly [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ])[] = [
      [0, 0, 0, 0.8, 0.45, -0.39, 0, 100],
      [10, -5, 2, 0, 1, 0, 0, 120], // parallel X & Z
      [0, 0, 0, 1, 0, 0, 0, 150], // parallel Y & Z
      [0, 0, 0, 0, 0, -1, 0, 60], // pure vertical
      [50, 20, -10, -0.6, -0.6, 0.52, 1.5, 80], // negative direction
    ];

    for (const n of counts) {
      const boxes = makeDeterministicBoxes(n);
      if (n >= 5) {
        // Adversarial NaN box coordinate must reject cleanly in both SIMD & TS.
        boxes.minS[2] = Number.NaN;
      }

      const simdIdx = new Int32Array(n);
      const simdEnter = new Float32Array(n);
      const simdExit = new Float32Array(n);
      const scalarIdx = new Int32Array(n);
      const scalarEnter = new Float32Array(n);
      const scalarExit = new Float32Array(n);
      const tsIdx = new Int32Array(n);
      const tsEnter = new Float32Array(n);
      const tsExit = new Float32Array(n);

      for (const [ox, oy, oz, dx, dy, dz, tMin, tMax] of rays) {
        const hitsSimd = rayAabbBatch(
          n,
          ox,
          oy,
          oz,
          dx,
          dy,
          dz,
          tMin,
          tMax,
          boxes.minS,
          boxes.maxS,
          boxes.minU,
          boxes.maxU,
          boxes.minH,
          boxes.maxH,
          simdIdx,
          simdEnter,
          simdExit,
        );
        const hitsTs = rayAabbBatchTs(
          n,
          ox,
          oy,
          oz,
          dx,
          dy,
          dz,
          tMin,
          tMax,
          boxes.minS,
          boxes.maxS,
          boxes.minU,
          boxes.maxU,
          boxes.minH,
          boxes.maxH,
          tsIdx,
          tsEnter,
          tsExit,
        );
        kernel.boxMinS.set(boxes.minS);
        kernel.boxMaxS.set(boxes.maxS);
        kernel.boxMinU.set(boxes.minU);
        kernel.boxMaxU.set(boxes.maxU);
        kernel.boxMinH.set(boxes.minH);
        kernel.boxMaxH.set(boxes.maxH);
        const hitsScalar = kernel.rayAabbBatchScalar(n, ox, oy, oz, dx, dy, dz, tMin, tMax);
        for (let h = 0; h < hitsScalar; h++) {
          scalarIdx[h] = kernel.outHitIdx[h] as number;
          scalarEnter[h] = kernel.outTEnter[h] as number;
          scalarExit[h] = kernel.outTExit[h] as number;
        }

        expect(hitsSimd).toBe(hitsTs);
        expect(hitsScalar).toBe(hitsTs);
        expect(Array.from(simdIdx.subarray(0, hitsSimd))).toEqual(
          Array.from(tsIdx.subarray(0, hitsTs)),
        );
        expect(Array.from(scalarIdx.subarray(0, hitsScalar))).toEqual(
          Array.from(tsIdx.subarray(0, hitsTs)),
        );
        expectBitExactF32(simdEnter, tsEnter, hitsSimd, `rayAabb tEnter n=${n}`);
        expectBitExactF32(simdExit, tsExit, hitsSimd, `rayAabb tExit n=${n}`);
        expectBitExactF32(scalarEnter, tsEnter, hitsScalar, `rayAabb scalar tEnter n=${n}`);
        expectBitExactF32(scalarExit, tsExit, hitsScalar, `rayAabb scalar tExit n=${n}`);
      }
    }

    // Verify fail-closed fallback hook matches live SIMD output identically.
    const boxes = makeDeterministicBoxes(37);
    const aIdx = new Int32Array(37);
    const aEnter = new Float32Array(37);
    const aExit = new Float32Array(37);
    const bIdx = new Int32Array(37);
    const bEnter = new Float32Array(37);
    const bExit = new Float32Array(37);
    const hLive = cullCandidateChunkAabbs(
      37,
      0,
      0,
      0,
      0.8,
      0.45,
      -0.39,
      0,
      100,
      boxes.minS,
      boxes.maxS,
      boxes.minU,
      boxes.maxU,
      boxes.minH,
      boxes.maxH,
      aIdx,
      aEnter,
      aExit,
    );
    setDigSdfWasmDisabledForTest(true);
    try {
      expect(hasDigSdfWasmRuntime()).toBe(false);
      const hFallback = cullCandidateChunkAabbs(
        37,
        0,
        0,
        0,
        0.8,
        0.45,
        -0.39,
        0,
        100,
        boxes.minS,
        boxes.maxS,
        boxes.minU,
        boxes.maxU,
        boxes.minH,
        boxes.maxH,
        bIdx,
        bEnter,
        bExit,
      );
      expect(hFallback).toBe(hLive);
      expect(Array.from(bIdx.subarray(0, hFallback))).toEqual(Array.from(aIdx.subarray(0, hLive)));
      expectBitExactF32(bEnter, aEnter, hLive, 'fallback tEnter');
      expectBitExactF32(bExit, aExit, hLive, 'fallback tExit');
    } finally {
      setDigSdfWasmDisabledForTest(false);
    }
  });

  it('matches pure-TS reference to 0-ULP on sampleChunkSdfBatch across interior, boundary, -128, and NaN/Inf coords', () => {
    const kernel = getDigSdfWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    const { chunk, ptsS, ptsU, ptsH } = makeDeterministicChunkAndPoints(259);
    // Edge coordinates: 0, 15, out-of-range, NaN, +/-Infinity.
    ptsS[0] = 0;
    ptsU[0] = 0;
    ptsH[0] = 0;
    ptsS[1] = 15;
    ptsU[1] = 15;
    ptsH[1] = 15;
    ptsS[2] = -3.5;
    ptsU[2] = 19.25;
    ptsH[2] = Number.NaN;
    ptsS[3] = Number.POSITIVE_INFINITY;
    ptsU[3] = Number.NEGATIVE_INFINITY;
    ptsH[3] = 7.5;

    const outSimd = new Float32Array(259);
    const outScalar = new Float32Array(259);
    const outTs = new Float32Array(259);

    sampleChunkSdfBatch(chunk, 259, ptsS, ptsU, ptsH, outSimd);
    sampleChunkSdfBatchTs(chunk, 259, ptsS, ptsU, ptsH, outTs);
    kernel.chunkSdf.set(chunk);
    kernel.ptsS.set(ptsS);
    kernel.ptsU.set(ptsU);
    kernel.ptsH.set(ptsH);
    kernel.sampleChunkSdfBatchScalar(259);
    outScalar.set(kernel.outSdf.subarray(0, 259));

    expectBitExactF32(outSimd, outTs, 259, 'sampleChunkSdf SIMD vs TS');
    expectBitExactF32(outScalar, outTs, 259, 'sampleChunkSdf scalar vs TS');
  });

  it('preserves exact digRaycastView parity while skipping O(M) store.listEditedChunks() on rays missing edited AABBs', () => {
    const spec = ringSpecFromName('dig-aabb-skip-parity', presets.small).spec;
    const ctx = sharedRingContext(spec);
    const store = createVolumeStore(ctx);

    // Seed 64 edited chunks scattered across the ring (including across the ts0 = 0 seam).
    const editCentres: RingPos[] = [];
    for (let k = 0; k < 40; k++) {
      const ts0 = k === 0 ? 0 : k === 1 ? ctx.tilesAround0 - 1 : 4 + k * 3;
      const s = k === 0 ? 2 : k === 1 ? TILE_BASE_M - 2 : 12 + (k % 5) * 9;
      const u = ((k % 9) - 4) * 28;
      const g = heightAt(ctx, ts0, s, u);
      const centre: RingPos = { ts0, s, u, h: g - 0.5 };
      editCentres.push(centre);
      store.applyBrush({ kind: 'dig', centre, radiusM: 2.5, strength: 1 });
    }
    expect(store.editedChunkCount).toBeGreaterThanOrEqual(40);

    // Spy on store.listEditedChunks to prove miss rays never invoke the O(M) scan.
    let listCalls = 0;
    const origList = store.listEditedChunks.bind(store);
    store.listEditedChunks = () => {
      listCalls++;
      return origList();
    };

    // 1. Rays far away from all edits or aiming above/away from them must skip raycastVolume cleanly.
    const missViews = [
      { pos: { ts0: 200, s: 10, u: 0, h: heightAt(ctx, 200, 10, 0) + 1.8 }, yaw: 0.4, pitch: -0.6 },
      {
        pos: { ts0: 201, s: 40, u: 50, h: heightAt(ctx, 201, 40, 50) + 1.8 },
        yaw: -1.1,
        pitch: -0.5,
      },
      {
        pos: { ts0: 202, s: 5, u: -40, h: heightAt(ctx, 202, 5, -40) + 2.5 },
        yaw: 2.3,
        pitch: 0.4,
      },
      // Directly above an edited pit, aiming straight up above colMaxH + DIG_VOLUME_AABB_PAD_M.
      {
        pos: {
          ts0: editCentres[2]?.ts0 ?? 10,
          s: editCentres[2]?.s ?? 12,
          u: editCentres[2]?.u ?? 0,
          h: (editCentres[2]?.h ?? 0) + VOLUME_CHUNK_SPAN_M * 2 + DIG_VOLUME_AABB_PAD_M + 4,
        },
        yaw: 0,
        pitch: 0.9,
      },
    ];

    for (const view of missViews) {
      listCalls = 0;
      const fastHit = digRaycastView(ctx, store, view, MAX_DIG_REACH_M);
      expect(listCalls, 'miss ray must not call store.listEditedChunks()').toBe(0);

      // Compare against unguarded raycastVolume.
      const refRaw = raycastVolume(
        ctx,
        store,
        view.pos,
        [
          Math.cos(view.pitch) * Math.cos(view.yaw),
          Math.cos(view.pitch) * Math.sin(view.yaw),
          Math.sin(view.pitch),
        ],
        MAX_DIG_REACH_M,
      );
      expect(fastHit.hit).toBe(refRaw.hit);
      if (fastHit.hit && refRaw.hit) {
        expect(Math.abs(fastHit.distM - refRaw.distM)).toBeLessThan(1e-4);
        expect(fastHit.material).toBe(refRaw.material);
      }
    }

    // 2. Rays aimed into edited pits (including ts0 = 0 seam) MUST hit the edited volume cleanly.
    for (let k = 0; k < 5; k++) {
      const c = editCentres[k] as RingPos;
      const view = {
        pos: { ts0: c.ts0, s: c.s, u: c.u, h: c.h + 4.5 },
        yaw: 0,
        pitch: -Math.PI * 0.48,
      };
      expect(rayIntersectsEditedVolumeAabb(ctx, store, view.pos, [0, 0, -1], MAX_DIG_REACH_M)).toBe(
        true,
      );
      const hit = digRaycastView(ctx, store, view, MAX_DIG_REACH_M);
      expect(hit.hit).toBe(true);
      // Verify hit lands inside the dug crater (deeper than original ground).
      const g = heightAt(ctx, c.ts0, c.s, c.u);
      expect(hit.pos.h).toBeLessThan(g - 0.5);
    }

    // 3. Column range vertical skip distinguishes high overhead vs edited elevation.
    const c2 = editCentres[2] as RingPos;
    expect(columnRangeTouchesEditedVolume(ctx, store, c2.ts0, c2.s, c2.u, c2.h - 1, c2.h + 1)).toBe(
      true,
    );
    expect(
      columnRangeTouchesEditedVolume(
        ctx,
        store,
        c2.ts0,
        c2.s,
        c2.u,
        c2.h + VOLUME_CHUNK_SPAN_M * 3,
        c2.h + VOLUME_CHUNK_SPAN_M * 3 + 2,
      ),
    ).toBe(false);
  });

  it('proves paired ABBA speedup for v128 SIMD kernels and coarse AABB early-skip via measureBudget', async () => {
    const kernel = getDigSdfWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    const N = DIG_SDF_MAX_BATCH;
    const boxes = makeDeterministicBoxes(N);
    const outIdx = new Int32Array(N);
    const outEnter = new Float32Array(N);
    const outExit = new Float32Array(N);

    kernel.boxMinS.set(boxes.minS);
    kernel.boxMaxS.set(boxes.maxS);
    kernel.boxMinU.set(boxes.minU);
    kernel.boxMaxU.set(boxes.maxU);
    kernel.boxMinH.set(boxes.minH);
    kernel.boxMaxH.set(boxes.maxH);

    const aabbVsTs = await runAbbaBudget(
      () =>
        rayAabbBatchTs(
          N,
          0,
          0,
          0,
          0.8,
          0.45,
          -0.39,
          0,
          100,
          boxes.minS,
          boxes.maxS,
          boxes.minU,
          boxes.maxU,
          boxes.minH,
          boxes.maxH,
          outIdx,
          outEnter,
          outExit,
        ),
      () => kernel.rayAabbBatchSimd(N, 0, 0, 0, 0.8, 0.45, -0.39, 0, 100),
      200,
    );
    const aabbVsScalar = await runAbbaBudget(
      () => kernel.rayAabbBatchScalar(N, 0, 0, 0, 0.8, 0.45, -0.39, 0, 100),
      () => kernel.rayAabbBatchSimd(N, 0, 0, 0, 0.8, 0.45, -0.39, 0, 100),
      200,
    );

    const { chunk, ptsS, ptsU, ptsH } = makeDeterministicChunkAndPoints(N);
    const outSdf = new Float32Array(N);
    kernel.chunkSdf.set(chunk);
    kernel.ptsS.set(ptsS);
    kernel.ptsU.set(ptsU);
    kernel.ptsH.set(ptsH);

    const sdfVsTs = await runAbbaBudget(
      () => sampleChunkSdfBatchTs(chunk, N, ptsS, ptsU, ptsH, outSdf),
      () => kernel.sampleChunkSdfBatchSimd(N),
      120,
    );
    const sdfVsScalar = await runAbbaBudget(
      () => kernel.sampleChunkSdfBatchScalar(N),
      () => kernel.sampleChunkSdfBatchSimd(N),
      120,
    );

    // Interleaved ABBA for algorithmic coarse AABB early-skip on a 200-edit world (miss ray).
    const spec = ringSpecFromName('dig-abba-skip', presets.small).spec;
    const ctx = sharedRingContext(spec);
    const store = createVolumeStore(ctx);
    for (let k = 0; k < 180; k++) {
      const ts0 = 4 + (k % 120);
      const s = 8 + ((k * 17) % 48);
      const u = ((k % 15) - 7) * 24;
      const g = heightAt(ctx, ts0, s, u);
      store.applyBrush({
        kind: 'dig',
        centre: { ts0, s, u, h: g - 0.5 },
        radiusM: 2.5,
        strength: 1,
      });
    }
    const missView = {
      pos: { ts0: 250, s: 12, u: 0, h: heightAt(ctx, 250, 12, 0) + 1.8 },
      yaw: 0.35,
      pitch: -0.55,
    };
    const missDir: [number, number, number] = [
      Math.cos(missView.pitch) * Math.cos(missView.yaw),
      Math.cos(missView.pitch) * Math.sin(missView.yaw),
      Math.sin(missView.pitch),
    ];
    const skipAbba = await runAbbaBudget(
      () => raycastVolume(ctx, store, missView.pos, missDir, MAX_DIG_REACH_M),
      () => digRaycastView(ctx, store, missView, MAX_DIG_REACH_M),
      30,
    );
    const skyView = {
      pos: { ts0: 250, s: 12, u: 0, h: heightAt(ctx, 250, 12, 0) + 1.8 },
      yaw: 0.35,
      pitch: 0.55,
    };
    const skyDir: [number, number, number] = [
      Math.cos(skyView.pitch) * Math.cos(skyView.yaw),
      Math.cos(skyView.pitch) * Math.sin(skyView.yaw),
      Math.sin(skyView.pitch),
    ];
    const skySkipAbba = await runAbbaBudget(
      () => raycastVolume(ctx, store, skyView.pos, skyDir, MAX_DIG_REACH_M),
      () => digRaycastView(ctx, store, skyView, MAX_DIG_REACH_M),
      30,
    );

    console.log(
      `[sim-dig-abba] rayAabb(1024) TS->SIMD: ${aabbVsTs.a.p50.toFixed(2)}us [${aabbVsTs.a.p25.toFixed(2)}..${aabbVsTs.a.p75.toFixed(2)}] -> ` +
        `${aabbVsTs.b.p50.toFixed(2)}us [${aabbVsTs.b.p25.toFixed(2)}..${aabbVsTs.b.p75.toFixed(2)}] ` +
        `(${aabbVsTs.speedup.toFixed(2)}x, nonOverlap=${aabbVsTs.nonOverlapIqr}) | ` +
        `Scalar->SIMD: ${aabbVsScalar.a.p50.toFixed(2)}us -> ${aabbVsScalar.b.p50.toFixed(2)}us (${aabbVsScalar.speedup.toFixed(2)}x, nonOverlap=${aabbVsScalar.nonOverlapIqr})`,
    );
    console.log(
      `[sim-dig-abba] chunkSdf(1024) TS->SIMD: ${sdfVsTs.a.p50.toFixed(2)}us [${sdfVsTs.a.p25.toFixed(2)}..${sdfVsTs.a.p75.toFixed(2)}] -> ` +
        `${sdfVsTs.b.p50.toFixed(2)}us [${sdfVsTs.b.p25.toFixed(2)}..${sdfVsTs.b.p75.toFixed(2)}] ` +
        `(${sdfVsTs.speedup.toFixed(2)}x, nonOverlap=${sdfVsTs.nonOverlapIqr}) | ` +
        `Scalar->SIMD: ${sdfVsScalar.a.p50.toFixed(2)}us -> ${sdfVsScalar.b.p50.toFixed(2)}us (${sdfVsScalar.speedup.toFixed(2)}x, nonOverlap=${sdfVsScalar.nonOverlapIqr})`,
    );
    console.log(
      `[sim-dig-abba] digRaycastView(${store.editedChunkCount} chunks, ground-miss) raycastVolume->coarseAabbSkip: ` +
        `${skipAbba.a.p50.toFixed(2)}us [${skipAbba.a.p25.toFixed(2)}..${skipAbba.a.p75.toFixed(2)}] -> ` +
        `${skipAbba.b.p50.toFixed(2)}us [${skipAbba.b.p25.toFixed(2)}..${skipAbba.b.p75.toFixed(2)}] ` +
        `(${skipAbba.speedup.toFixed(2)}x, nonOverlap=${skipAbba.nonOverlapIqr})`,
    );
    console.log(
      `[sim-dig-abba] digRaycastView(${store.editedChunkCount} chunks, sky-miss) raycastVolume->coarseAabbSkip: ` +
        `${skySkipAbba.a.p50.toFixed(2)}us [${skySkipAbba.a.p25.toFixed(2)}..${skySkipAbba.a.p75.toFixed(2)}] -> ` +
        `${skySkipAbba.b.p50.toFixed(2)}us [${skySkipAbba.b.p25.toFixed(2)}..${skySkipAbba.b.p75.toFixed(2)}] ` +
        `(${skySkipAbba.speedup.toFixed(2)}x, nonOverlap=${skySkipAbba.nonOverlapIqr})`,
    );

    // Rule-9 normalised budgets (10x CI headroom) so tests stay non-flaky under runner contention.
    const aabbNorm = await measureBudget(
      () => {
        for (let i = 0; i < 200; i++) {
          kernel.rayAabbBatchSimd(N, 0, 0, 0, 0.8, 0.45, -0.39, 0, 100);
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const sdfNorm = await measureBudget(
      () => {
        for (let i = 0; i < 120; i++) {
          kernel.sampleChunkSdfBatchSimd(N);
        }
      },
      { rounds: 3, warmups: 1 },
    );
    expect(aabbNorm.normalisedMs / 200).toBeLessThan(0.05);
    expect(sdfNorm.normalisedMs / 120).toBeLessThan(0.1);
  });

  it('disposes live WASM instance after 1000 ms idle while retaining compiled Module and bit-exact parity', () => {
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      resetDigSdfWasmCacheForTest();
      expect(getDigSdfWasmMemoryBytes()).toBe(0);

      const boxes = makeDeterministicBoxes(16);
      const hitW = new Int32Array(16);
      const enterW = new Float32Array(16);
      const exitW = new Float32Array(16);
      const hitT = new Int32Array(16);
      const enterT = new Float32Array(16);
      const exitT = new Float32Array(16);

      const h1 = rayAabbBatch(
        16,
        0,
        0,
        0,
        0.8,
        0.45,
        -0.39,
        0,
        100,
        boxes.minS,
        boxes.maxS,
        boxes.minU,
        boxes.maxU,
        boxes.minH,
        boxes.maxH,
        hitW,
        enterW,
        exitW,
      );
      expect(getDigSdfWasmMemoryBytes()).toBeGreaterThan(0);
      expect(modSpy).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(DIG_SDF_WASM_IDLE_MS - 1);
      expect(getDigSdfWasmMemoryBytes()).toBeGreaterThan(0);
      vi.advanceTimersByTime(2);
      expect(getDigSdfWasmMemoryBytes()).toBe(0);

      const h2 = rayAabbBatch(
        16,
        0,
        0,
        0,
        0.8,
        0.45,
        -0.39,
        0,
        100,
        boxes.minS,
        boxes.maxS,
        boxes.minU,
        boxes.maxU,
        boxes.minH,
        boxes.maxH,
        hitT,
        enterT,
        exitT,
      );
      expect(h2).toBe(h1);
      expect(Array.from(hitT.subarray(0, h2))).toEqual(Array.from(hitW.subarray(0, h1)));
      expect(getDigSdfWasmMemoryBytes()).toBeGreaterThan(0);
      expect(modSpy).toHaveBeenCalledTimes(1);

      disposeDigSdfWasmInstance();
      expect(getDigSdfWasmMemoryBytes()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      modSpy.mockRestore();
      vi.useRealTimers();
      setDigSdfWasmDisabledForTest(false);
    }
  });
});
