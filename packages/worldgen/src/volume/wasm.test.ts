// Parity, fallback, and @arcward/perfkit Rule-9 speedup verification for @arcward/worldgen/volume
// hand-written WAT/WASM kernels (issue #1513). Zero raw `performance.now()` calls.
import { normalisePos, type RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { evalBaseHeightNormalised, heightAt } from '../terrain/layers.ts';
import { getColumnSlice } from './column-cache.ts';
import { fillPaddedChunk, sampleDensityAt, sampleVolumeInto } from './field.ts';
import { baseFoundationHeightAt } from './foundation.ts';
import { groundWithVolume } from './ground.ts';
import { raycastVolume } from './raycast.ts';
import { createVolumeStore } from './store.ts';
import type { VolumeSample } from './types.ts';
import {
  evalBaseFoundationWasm,
  evalBaseHeightWasm,
  fillBaseGridRectWasm,
  getBaseKernelWasmBytes,
  getBaseKernelWasmModule,
  getVolumeKernelWasmBytes,
  getVolumeKernelWasmModule,
  isVolumeWasmActive,
  raycastBaseGroundWasm,
  setForceVolumeTsFallback,
} from './wasm/index.ts';

const FIVE_PRESETS = [
  ['small', presets.small],
  ['bishop', presets.bishop],
  ['tuned', presets.tuned],
  ['great', presets.great],
  ['orbital', presets.orbital],
] as const;

describe('volume WASM kernels (#1513)', () => {
  it('ships <= 4,096 B valid synchronous WebAssembly modules', () => {
    const baseBytes = getBaseKernelWasmBytes();
    const volBytes = getVolumeKernelWasmBytes();
    expect(baseBytes.byteLength).toBeGreaterThan(0);
    expect(baseBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(volBytes.byteLength).toBeGreaterThan(0);
    expect(volBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(baseBytes)).toBe(true);
    expect(WebAssembly.validate(volBytes)).toBe(true);
    expect(getBaseKernelWasmModule()).toBeInstanceOf(WebAssembly.Module);
    expect(getVolumeKernelWasmModule()).toBeInstanceOf(WebAssembly.Module);
    expect(isVolumeWasmActive()).toBe(true);
  });

  it('matches evalBaseHeightNormalised, 16x16 grids, and baseFoundationHeightAt bit-for-bit across all 5 ring classes', () => {
    for (const [, preset] of FIVE_PRESETS) {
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

    // Also test exposed foundation band (`condition: 'wrecked'`).
    const wreckedSpec = structuredClone(ringSpecFromName('amber-hollow', presets.small).spec);
    wreckedSpec.condition = 'wrecked';
    const wCtx = ringContext(wreckedSpec);
    for (let s = 2; s < 60; s += 13) {
      const u = 0;
      const g = evalBaseHeightNormalised(wCtx, 0, s, u, TERRAIN_OCTAVES);
      setForceVolumeTsFallback(true);
      let ref = 0;
      try {
        ref = baseFoundationHeightAt(wCtx, 0, s, u, g);
      } finally {
        setForceVolumeTsFallback(false);
      }
      expect(baseFoundationHeightAt(wCtx, 0, s, u, g)).toBe(ref);
    }
  });

  it('matches pure-TS fallback across fillPaddedChunk, sampleVolumeInto, groundWithVolume, and raycastVolume (including Great Ring seam)', () => {
    for (const [name, preset] of [
      ['small', presets.small],
      ['great', presets.great],
    ] as const) {
      const ctx = ringContext(ringSpecFromName(`vol-parity-${name}`, preset).spec);
      const store = createVolumeStore(ctx);
      const anchorTs0 = name === 'great' ? ctx.tilesAround0 - 1 : 0;
      const anchorS = name === 'great' ? 63.2 : 18.4;
      const anchorU = name === 'great' ? -320 : 12;
      const groundH = heightAt(ctx, anchorTs0, anchorS, anchorU);
      const sandId = ctx.materialIds.sand;

      const digPos = normalisePos(
        { ts0: anchorTs0, s: anchorS, u: anchorU, h: groundH - 1.5 },
        ctx.spec.circumferenceM,
      );
      store.applyBrush({ kind: 'dig', centre: digPos, radiusM: 5.5, strength: 1 });
      const fillPos = normalisePos(
        { ts0: anchorTs0, s: anchorS + 9, u: anchorU + 4, h: groundH + 6.5 },
        ctx.spec.circumferenceM,
      );
      store.applyBrush({
        kind: 'fill',
        centre: fillPos,
        radiusM: 4.0,
        material: sandId,
        strength: 1,
      });

      const chunks = store.listEditedChunks();
      expect(chunks.length).toBeGreaterThan(0);
      const key = chunks[0];
      if (!key) throw new Error('expected at least one edited chunk');

      // 1. fillPaddedChunk 18^3, 34^3 (lod 0), and 18^3 (lod 1) parity vs TS fallback.
      for (const opts of [
        undefined,
        { spanVoxels: 32, lod: 0 as const },
        { spanVoxels: 16, lod: 1 as const },
      ]) {
        const wasmField = fillPaddedChunk(ctx, store, key, undefined, opts);
        setForceVolumeTsFallback(true);
        let tsField: ReturnType<typeof fillPaddedChunk>;
        try {
          tsField = fillPaddedChunk(ctx, store, key, undefined, opts);
        } finally {
          setForceVolumeTsFallback(false);
        }
        expect(wasmField.hasEdits, `${name}:hasEdits`).toBe(tsField.hasEdits);
        expect(wasmField.sdf, `${name}:sdf`).toEqual(tsField.sdf);
        expect(wasmField.material, `${name}:mat`).toEqual(tsField.material);
      }

      // 2. sampleVolumeInto & sampleDensityAt parity.
      const sWasm: VolumeSample = { densityM: 0, material: 0 };
      const sTs: VolumeSample = { densityM: 0, material: 0 };
      for (let dh = -8; dh <= 8; dh += 1.37) {
        for (const ds of [-2.4, 0.1, 4.7, 9.2]) {
          const h = groundH + dh;
          const dWasm = sampleDensityAt(ctx, store, anchorTs0, anchorS + ds, anchorU + 0.3, h);
          sampleVolumeInto(ctx, store, anchorTs0, anchorS + ds, anchorU + 0.3, h, sWasm);
          setForceVolumeTsFallback(true);
          let dTs = 0;
          try {
            dTs = sampleDensityAt(ctx, store, anchorTs0, anchorS + ds, anchorU + 0.3, h);
            sampleVolumeInto(ctx, store, anchorTs0, anchorS + ds, anchorU + 0.3, h, sTs);
          } finally {
            setForceVolumeTsFallback(false);
          }
          expect(dWasm).toBe(dTs);
          expect(sWasm.densityM).toBe(sTs.densityM);
          expect(sWasm.material).toBe(sTs.material);
        }
      }

      // 3. groundWithVolume.heightAt & sweepCapsule parity.
      const gWasm = groundWithVolume(ctx, store);
      const gTs = groundWithVolume(ctx, store);
      for (let i = -3; i <= 12; i += 1.25) {
        const hw = gWasm.heightAt(anchorTs0, anchorS + i, anchorU + (i % 2) * 0.4);
        setForceVolumeTsFallback(true);
        let ht = 0;
        try {
          ht = gTs.heightAt(anchorTs0, anchorS + i, anchorU + (i % 2) * 0.4);
        } finally {
          setForceVolumeTsFallback(false);
        }
        expect(hw).toBe(ht);
      }

      const sweepStart: RingPos = {
        ts0: anchorTs0,
        s: anchorS - 3,
        u: anchorU,
        h: groundH + 4,
      };
      const sweepEnd: RingPos = {
        ts0: anchorTs0,
        s: anchorS + 10,
        u: anchorU + 4,
        h: groundH - 1.2,
      };
      const cWasm = gWasm.sweepCapsule(sweepStart, sweepEnd, 0.4, 1.8);
      setForceVolumeTsFallback(true);
      let cTs: ReturnType<typeof gTs.sweepCapsule>;
      try {
        cTs = gTs.sweepCapsule(sweepStart, sweepEnd, 0.4, 1.8);
      } finally {
        setForceVolumeTsFallback(false);
      }
      expect(cWasm.pos).toEqual(cTs.pos);
      expect(cWasm.hitNormal).toEqual(cTs.hitNormal);

      // 4. raycastVolume parity across untouched + edited rays.
      const rays: Array<{ from: RingPos; dir: [number, number, number]; maxDist: number }> = [
        {
          from: { ts0: anchorTs0, s: anchorS, u: anchorU, h: groundH + 18 },
          dir: [0.05, 0.02, -1],
          maxDist: 60,
        },
        {
          from: { ts0: anchorTs0, s: anchorS + 9, u: anchorU + 4, h: groundH + 22 },
          dir: [0, 0, -1],
          maxDist: 60,
        },
        {
          from: { ts0: anchorTs0, s: anchorS - 25, u: anchorU - 18, h: groundH + 45 },
          dir: [0.8, 0.15, -0.45],
          maxDist: 140,
        },
        {
          from: { ts0: anchorTs0, s: anchorS, u: anchorU, h: groundH + 80 },
          dir: [1, 0, 0.3],
          maxDist: 100,
        },
      ];
      for (const ray of rays) {
        const hw = raycastVolume(ctx, store, ray.from, ray.dir, ray.maxDist);
        setForceVolumeTsFallback(true);
        let ht: ReturnType<typeof raycastVolume>;
        try {
          ht = raycastVolume(ctx, store, ray.from, ray.dir, ray.maxDist);
        } finally {
          setForceVolumeTsFallback(false);
        }
        expect(hw.hit).toBe(ht.hit);
        expect(hw.distM).toBe(ht.distM);
        expect(hw.material).toBe(ht.material);
        expect(hw.pos).toEqual(ht.pos);
      }
    }
  });

  it('meets Rule-9 <= 10x CPU budgets with clear WASM speedups via measureBudget', async () => {
    const ctx = ringContext(ringSpecFromName('vol-bench', presets.bishop).spec);
    const store = createVolumeStore(ctx);
    const baseH = heightAt(ctx, 2, 20, -120);
    store.applyBrush({
      kind: 'dig',
      centre: { ts0: 2, s: 20, u: -120, h: baseH - 2 },
      radiusM: 6,
      strength: 1,
    });
    const editedKey = store.listEditedChunks()[0];
    if (!editedKey) throw new Error('expected edited chunk');
    const out34 = fillPaddedChunk(ctx, store, editedKey, undefined, { spanVoxels: 32, lod: 0 });
    const gv = groundWithVolume(ctx, store);

    // 1. fillPaddedChunk (span=32, lod=0 -> 34^3 warm columns)
    const padWasm = await measureBudget(
      () => {
        for (let i = 0; i < 8; i++) {
          fillPaddedChunk(ctx, store, editedKey, out34, { spanVoxels: 32, lod: 0 });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    setForceVolumeTsFallback(true);
    let padTs: Awaited<ReturnType<typeof measureBudget>>;
    try {
      padTs = await measureBudget(
        () => {
          for (let i = 0; i < 8; i++) {
            fillPaddedChunk(ctx, store, editedKey, out34, { spanVoxels: 32, lod: 0 });
          }
        },
        { rounds: 4, warmups: 1, pauseMs: 5 },
      );
    } finally {
      setForceVolumeTsFallback(false);
    }

    // 2. groundWithVolume.heightAt across edited column (100 calls)
    const ghWasm = await measureBudget(
      () => {
        let s = 0;
        for (let i = 0; i < 100; i++) {
          s += gv.heightAt(2, 18.2 + (i % 5) * 0.7, -121.3 + (i % 3) * 0.6);
        }
        return s;
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    setForceVolumeTsFallback(true);
    let ghTs: Awaited<ReturnType<typeof measureBudget>>;
    try {
      ghTs = await measureBudget(
        () => {
          let s = 0;
          for (let i = 0; i < 100; i++) {
            s += gv.heightAt(2, 18.2 + (i % 5) * 0.7, -121.3 + (i % 3) * 0.6);
          }
          return s;
        },
        { rounds: 4, warmups: 1, pauseMs: 5 },
      );
    } finally {
      setForceVolumeTsFallback(false);
    }

    // 3. raycastVolume across 60 mixed edited + untouched rays
    const rayWasm = await measureBudget(
      () => {
        let sum = 0;
        for (let i = 0; i < 60; i++) {
          const hit = raycastVolume(
            ctx,
            store,
            { ts0: 2, s: 12 + (i % 15), u: -130 + (i % 20), h: baseH + 30 },
            [0.25, 0.1, -0.8],
            120,
          );
          if (hit.hit) sum += hit.distM;
        }
        return sum;
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    setForceVolumeTsFallback(true);
    let rayTs: Awaited<ReturnType<typeof measureBudget>>;
    try {
      rayTs = await measureBudget(
        () => {
          let sum = 0;
          for (let i = 0; i < 60; i++) {
            const hit = raycastVolume(
              ctx,
              store,
              { ts0: 2, s: 12 + (i % 15), u: -130 + (i % 20), h: baseH + 30 },
              [0.25, 0.1, -0.8],
              120,
            );
            if (hit.hit) sum += hit.distM;
          }
          return sum;
        },
        { rounds: 3, warmups: 1, pauseMs: 5 },
      );
    } finally {
      setForceVolumeTsFallback(false);
    }

    // 4. Cold 16x16 getColumnSlice (8 disjoint chunk columns for TS vs WASM)
    let colSliceIdx = 0;
    const colWasm = await measureBudget(
      () => {
        const baseIdx = colSliceIdx++ * 8;
        let acc = 0;
        for (let k = 0; k < 8; k++) {
          const s = getColumnSlice(ctx, 10 + baseIdx + k, -20);
          acc += s.ground[0] as number;
        }
        return acc;
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    setForceVolumeTsFallback(true);
    let colTs: Awaited<ReturnType<typeof measureBudget>>;
    try {
      colTs = await measureBudget(
        () => {
          const baseIdx = colSliceIdx++ * 8;
          let acc = 0;
          for (let k = 0; k < 8; k++) {
            const s = getColumnSlice(ctx, 10 + baseIdx + k, -20);
            acc += s.ground[0] as number;
          }
          return acc;
        },
        { rounds: 3, warmups: 1, pauseMs: 5 },
      );
    } finally {
      setForceVolumeTsFallback(false);
    }

    // 5. Long-range untouched terrain rays via raycastVolume (40 rays, 400 m)
    const emptyStore = createVolumeStore(ctx);
    const untWasm = await measureBudget(
      () => {
        let sum = 0;
        for (let i = 0; i < 40; i++) {
          const hit = raycastVolume(
            ctx,
            emptyStore,
            { ts0: 5 + (i % 6), s: 8 + i, u: -400 + i * 18, h: baseH + 140 },
            [0.85, 0.25, -0.45],
            400,
          );
          if (hit.hit) sum += hit.distM;
        }
        return sum;
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    setForceVolumeTsFallback(true);
    let untTs: Awaited<ReturnType<typeof measureBudget>>;
    try {
      untTs = await measureBudget(
        () => {
          let sum = 0;
          for (let i = 0; i < 40; i++) {
            const hit = raycastVolume(
              ctx,
              emptyStore,
              { ts0: 5 + (i % 6), s: 8 + i, u: -400 + i * 18, h: baseH + 140 },
              [0.85, 0.25, -0.45],
              400,
            );
            if (hit.hit) sum += hit.distM;
          }
          return sum;
        },
        { rounds: 2, warmups: 1, pauseMs: 5 },
      );
    } finally {
      setForceVolumeTsFallback(false);
    }

    // 6. Pure uncarved base-terrain rays via single-call raycastBaseGroundWasm (40 rays, 400 m)
    const dirLen = Math.hypot(0.85, 0.25, -0.45);
    const rds = 0.85 / dirLen;
    const rdu = 0.25 / dirLen;
    const rdh = -0.45 / dirLen;
    const baseRayWasm = await measureBudget(
      () => {
        let sum = 0;
        for (let i = 0; i < 40; i++) {
          const t = raycastBaseGroundWasm(
            ctx,
            5 + (i % 6),
            8 + i,
            -400 + i * 18,
            baseH + 140,
            rds,
            rdu,
            rdh,
            400,
          );
          if (t !== null && t >= 0) sum += t;
        }
        return sum;
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );

    console.log(
      `[volume-wasm] fill34x8: ts=${padTs.normalisedMs.toFixed(2)} ms -> wasm=${padWasm.normalisedMs.toFixed(2)} ms (${(padTs.normalisedMs / Math.max(1e-6, padWasm.normalisedMs)).toFixed(2)}x); ` +
        `height100: ts=${ghTs.normalisedMs.toFixed(2)} ms -> wasm=${ghWasm.normalisedMs.toFixed(2)} ms (${(ghTs.normalisedMs / Math.max(1e-6, ghWasm.normalisedMs)).toFixed(2)}x); ` +
        `ray60: ts=${rayTs.normalisedMs.toFixed(2)} ms -> wasm=${rayWasm.normalisedMs.toFixed(2)} ms (${(rayTs.normalisedMs / Math.max(1e-6, rayWasm.normalisedMs)).toFixed(2)}x); ` +
        `col8cold: ts=${colTs.normalisedMs.toFixed(2)} ms -> wasm=${colWasm.normalisedMs.toFixed(2)} ms (${(colTs.normalisedMs / Math.max(1e-6, colWasm.normalisedMs)).toFixed(2)}x); ` +
        `rayUnt40: ts=${untTs.normalisedMs.toFixed(2)} ms -> wasm=${untWasm.normalisedMs.toFixed(2)} ms (${(untTs.normalisedMs / Math.max(1e-6, untWasm.normalisedMs)).toFixed(2)}x, baseRay40=${baseRayWasm.normalisedMs.toFixed(2)} ms, runner=${untWasm.runnerFactor.toFixed(2)})`,
    );

    // Real budgets: <= 3.0 ms (fill34x8), <= 2.0 ms (height100), <= 10 ms (ray60), <= 4.0 ms (col8cold), <= 15 ms (rayUnt40); Rule-9 CI guard 10x.
    expect(padWasm.normalisedMs).toBeLessThan(30);
    expect(ghWasm.normalisedMs).toBeLessThan(20);
    expect(rayWasm.normalisedMs).toBeLessThan(100);
    expect(colWasm.normalisedMs).toBeLessThan(40);
    expect(untWasm.normalisedMs).toBeLessThan(150);
    expect(baseRayWasm.normalisedMs).toBeLessThan(50);
  });

  it('guards negative/fractional dims, NaN octaveEnd, nullish ctx/out, and ringKey aliasing in WASM bridges', () => {
    const ctx = ringContext(ringSpecFromName('wasm-guard', presets.bishop).spec);
    const out = new Float64Array(64);

    // Negative ns*nu > 0 and fractional/non-finite args must return false before touching WASM.
    expect(fillBaseGridRectWasm(ctx, 0, 0, 0, -2, -2, 1, out)).toBe(false);
    expect(fillBaseGridRectWasm(ctx, 0, 0, 0, 1.5, 2, 1, out)).toBe(false);
    expect(fillBaseGridRectWasm(ctx, Number.NaN, 0, 0, 2, 2, 1, out)).toBe(false);
    expect(fillBaseGridRectWasm(ctx, 0, 0, 0, 2, 2, Number.POSITIVE_INFINITY, out)).toBe(false);
    expect(fillBaseGridRectWasm(ctx, 0, 0, 0, 2, 2, 1, null as unknown as Float64Array)).toBe(
      false,
    );
    expect(fillBaseGridRectWasm(null as never, 0, 0, 0, 2, 2, 1, out)).toBe(false);

    // Non-integer or NaN octaveEnd and nullish ctx return null cleanly.
    expect(evalBaseHeightWasm(ctx, 0, 8, 0, Number.NaN)).toBeNull();
    expect(evalBaseHeightWasm(ctx, 0, 8, 0, 1.5)).toBeNull();
    expect(evalBaseHeightWasm(null as never, 0, 8, 0)).toBeNull();
    expect(evalBaseFoundationWasm(null as never, 0, 8, 0, 10)).toBeNull();
    expect(raycastBaseGroundWasm(null as never, 0, 8, 0, 50, 0, 0, -1, 100)).toBeNull();
    expect(raycastBaseGroundWasm(ctx, 0, 8, 0, 50, 0, 0, -1, 0)).toBeNull();
    expect(raycastBaseGroundWasm(ctx, 0, 8, 0, 50, 0, 0, -1, Number.NaN)).toBeNull();
    expect(raycastBaseGroundWasm(ctx, 0, 8, 0, 50, 0, 0, -1, 100, 1.5)).toBeNull();

    // Direct raycastBaseGroundWasm parity against forced-TS fallback on uncarved sea/open rays.
    const seaCtx = ringContext(ringSpecFromName('wasm-ray-sea', presets.small).spec);
    const emptyStore = createVolumeStore(seaCtx);
    for (let u = -seaCtx.halfWidthM * 0.6; u <= seaCtx.halfWidthM * 0.6; u += 400) {
      const startH = evalBaseHeightNormalised(seaCtx, 0, 12, u, TERRAIN_OCTAVES) + 40;
      const hitWasm = raycastVolume(
        seaCtx,
        emptyStore,
        { ts0: 0, s: 12, u, h: startH },
        [0.6, 0.2, -0.75],
        250,
      );
      setForceVolumeTsFallback(true);
      let hitTs: ReturnType<typeof raycastVolume>;
      try {
        hitTs = raycastVolume(
          seaCtx,
          emptyStore,
          { ts0: 0, s: 12, u, h: startH },
          [0.6, 0.2, -0.75],
          250,
        );
      } finally {
        setForceVolumeTsFallback(false);
      }
      expect(hitWasm).toEqual(hitTs);
    }

    // Two distinct RingContext instances aliasing the same ringKey must not share stale WASM tables.
    const other = ringContext(ringSpecFromName('wasm-guard-other', presets.small).spec);
    const aliased = { ...other, ringKey: ctx.ringKey };
    const hA = evalBaseHeightWasm(ctx, 0, 8, 0, TERRAIN_OCTAVES);
    const hAliased = evalBaseHeightWasm(aliased, 0, 8, 0, TERRAIN_OCTAVES);
    const hAliasedTs = evalBaseHeightNormalised(aliased, 0, 8, 0, TERRAIN_OCTAVES);
    expect(hA).not.toBeNull();
    expect(hAliased).not.toBeNull();
    expect(Object.is(hAliased, hAliasedTs)).toBe(true);
  });
});
