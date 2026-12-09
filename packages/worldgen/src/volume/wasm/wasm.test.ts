// Zero-import WAT/WASM binary, B64_LUT atob-free decode, differential parity, edge-case,
// and @arcward/perfkit Rule-9 budget tests for `packages/worldgen/src/volume/wasm/` (Refs #736).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalisePos, type RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { heightAt } from '../../terrain/layers.ts';
import { sampleDensityAt, sampleVolumeInto } from '../field.ts';
import { groundWithVolume } from '../ground.ts';
import { raycastVolume } from '../raycast.ts';
import { createVolumeStore } from '../store.ts';
import { type VolumeSample, voxelIndex } from '../types.ts';
import { VOLUME_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeVolumeWasmB64,
  getVolumeKernelRuntime,
  getVolumeKernelWasmBytes,
  getVolumeKernelWasmModule,
  MAX_RAY_SLAB_CHUNKS,
  setForceVolumeTsFallback,
} from './runtime.ts';

const volumeWasmPath = join(dirname(fileURLToPath(import.meta.url)), 'volume-kernel.wasm');

describe('worldgen/volume zero-import WAT/WASM kernel (Refs #736)', () => {
  afterEach(() => {
    setForceVolumeTsFallback(false);
  });

  it('keeps volume-kernel.wasm <= 4,096 B, zero imports, static 8-page memory, and atob-free B64_LUT decode', () => {
    const fileBytes = new Uint8Array(readFileSync(volumeWasmPath));
    expect(fileBytes.byteLength).toBeGreaterThan(0);
    expect(fileBytes.byteLength).toBeLessThanOrEqual(4096);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(getVolumeKernelWasmModule()).toBeInstanceOf(WebAssembly.Module);

    const rt = getVolumeKernelRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(8 * 65_536);

    // Pure-JS B64_LUT decoder must work cleanly when global `atob` is unavailable.
    const originalAtob = globalThis.atob;
    (globalThis as { atob?: unknown }).atob = undefined;
    try {
      const decoded = decodeVolumeWasmB64(VOLUME_KERNEL_WASM_B64);
      expect(Buffer.compare(decoded, fileBytes)).toBe(0);
      expect(Buffer.compare(getVolumeKernelWasmBytes(), fileBytes)).toBe(0);
    } finally {
      (globalThis as { atob?: unknown }).atob = originalAtob;
    }
  });

  it('matches TS fallback bit-for-bit across open rings, O-Neill cylinders, s=0 seams, foundation clamps, and -128 sentinels', () => {
    const specs = [
      ['small', presets.small],
      ['great', presets.great],
      ['islandThree', cylinderPresets.islandThree],
      ['islandThreeBanded', cylinderPresets.islandThreeBanded],
    ] as const;

    for (const [name, preset] of specs) {
      const ctx = ringContext(ringSpecFromName(`vol-field-wasm-${name}`, preset).spec);
      const store = createVolumeStore(ctx);
      const anchorTs0 = ctx.tilesAround0 - 1;
      const anchorS = 63.25;
      const anchorU = -48;
      const gH = heightAt(ctx, anchorTs0, anchorS, anchorU);

      store.applyBrush({
        kind: 'dig',
        centre: normalisePos(
          { ts0: anchorTs0, s: anchorS, u: anchorU, h: gH - 2.5 },
          ctx.spec.circumferenceM,
        ),
        radiusM: 6,
        strength: 1,
      });
      store.applyBrush({
        kind: 'fill',
        centre: normalisePos(
          { ts0: 0, s: 4.5, u: anchorU + 5, h: gH + 5 },
          ctx.spec.circumferenceM,
        ),
        radiusM: 4.5,
        material: ctx.materialIds.sand,
        strength: 1,
      });

      const sWasm: VolumeSample = { densityM: 0, material: 0 };
      const sTs: VolumeSample = { densityM: 0, material: 0 };

      for (let ds = -4; ds <= 8; ds += 1.35) {
        for (let dh = -8; dh <= 8; dh += 1.6) {
          const h = gH + dh;
          setForceVolumeTsFallback(false);
          const dWasm = sampleDensityAt(ctx, store, anchorTs0, anchorS + ds, anchorU + 0.3, h);
          sampleVolumeInto(ctx, store, anchorTs0, anchorS + ds, anchorU + 0.3, h, sWasm);

          setForceVolumeTsFallback(true);
          const dTs = sampleDensityAt(ctx, store, anchorTs0, anchorS + ds, anchorU + 0.3, h);
          sampleVolumeInto(ctx, store, anchorTs0, anchorS + ds, anchorU + 0.3, h, sTs);

          expect(dWasm).toBe(dTs);
          expect(sWasm.densityM).toBe(sTs.densityM);
          expect(sWasm.material).toBe(sTs.material);
        }
      }

      // Raycast across seam + edited dig/fill & degenerate rays (0-dist, NaN dir, -0 coords).
      const rayWasm = raycastVolume(
        ctx,
        store,
        { ts0: anchorTs0, s: 58, u: anchorU + 0.25, h: gH + 20 },
        [0.45, 0.08, -0.85],
        80,
      );
      setForceVolumeTsFallback(true);
      const rayTs = raycastVolume(
        ctx,
        store,
        { ts0: anchorTs0, s: 58, u: anchorU + 0.25, h: gH + 20 },
        [0.45, 0.08, -0.85],
        80,
      );
      expect(rayWasm).toEqual(rayTs);

      setForceVolumeTsFallback(false);
      expect(
        raycastVolume(ctx, store, { ts0: -0, s: -0, u: -0, h: 10 }, [Number.NaN, 0, -1], 40).hit,
      ).toBe(false);
      expect(raycastVolume(ctx, store, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0, -1], 0).hit).toBe(
        false,
      );
    }

    // Malformed -128 sentinel inside a stored chunk must match TS fallback identically.
    const ctx = ringContext(ringSpecFromName('sentinel-128', presets.small).spec);
    const store = createVolumeStore(ctx);
    const baseH = heightAt(ctx, 1, 10, 0);
    store.applyBrush({
      kind: 'dig',
      centre: { ts0: 1, s: 10, u: 0, h: baseH - 1 },
      radiusM: 4,
      strength: 1,
    });
    const keys = store.listEditedChunks();
    const rec = keys[0] ? store.getRecord(keys[0].cs, keys[0].cu, keys[0].ch) : undefined;
    if (rec && keys[0]) {
      const hMod = (((Math.floor(baseH) - keys[0].ch * 16) % 16) + 16) % 16;
      rec.sdf[voxelIndex(10, 0, hMod)] = -128;
      setForceVolumeTsFallback(false);
      const dW = sampleDensityAt(ctx, store, 1, 10.2, 0.2, Math.floor(baseH) + 0.2);
      setForceVolumeTsFallback(true);
      const dT = sampleDensityAt(ctx, store, 1, 10.2, 0.2, Math.floor(baseH) + 0.2);
      expect(dW).toBe(dT);
    }

    // Large > MAX_RAY_SLAB_CHUNKS (> 512 chunks) automatic TS fallback parity.
    const bigCtx = ringContext(ringSpecFromName('big-slab-ray', presets.great).spec);
    const bigStore = createVolumeStore(bigCtx);
    const bH = heightAt(bigCtx, 2, 8, 0);
    for (let k = 0; k < MAX_RAY_SLAB_CHUNKS + 20; k += 1) {
      bigStore.applyBrush({
        kind: 'dig',
        centre: { ts0: 2 + k, s: 8, u: 0, h: bH - 1 },
        radiusM: 2,
        strength: 1,
      });
    }
    expect(bigStore.editedChunkCount).toBeGreaterThan(MAX_RAY_SLAB_CHUNKS);
    setForceVolumeTsFallback(false);
    const bigW = raycastVolume(
      bigCtx,
      bigStore,
      { ts0: 2, s: 4, u: 0, h: bH + 15 },
      [0.6, 0, -0.8],
      50,
    );
    setForceVolumeTsFallback(true);
    const bigT = raycastVolume(
      bigCtx,
      bigStore,
      { ts0: 2, s: 4, u: 0, h: bH + 15 },
      [0.6, 0, -0.8],
      50,
    );
    expect(bigW).toEqual(bigT);

    // Check groundWithVolume sweep + heightAt edge consistency.
    const gv = groundWithVolume(ctx, store);
    setForceVolumeTsFallback(false);
    const gwH = gv.heightAt(1, 10.2, 0.2);
    setForceVolumeTsFallback(true);
    const gtH = gv.heightAt(1, 10.2, 0.2);
    expect(gwH).toBe(gtH);
  });

  it('meets Rule-9 <= 10x CPU budgets via measureBudget without relative ratio assertions', async () => {
    const ctx = ringContext(ringSpecFromName('vol-field-bench', presets.bishop).spec);
    const store = createVolumeStore(ctx);
    const baseH = heightAt(ctx, 2, 20, -100);
    store.applyBrush({
      kind: 'dig',
      centre: { ts0: 2, s: 20, u: -100, h: baseH - 2 },
      radiusM: 7,
      strength: 1,
    });
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: 2, s: 32, u: -95, h: baseH + 4 },
      radiusM: 5,
      material: ctx.materialIds.sand,
      strength: 1,
    });

    const sampleOut: VolumeSample = { densityM: 0, material: 0 };
    const origin: RingPos = { ts0: 2, s: 12, u: -108, h: baseH + 24 };

    setForceVolumeTsFallback(false);
    const densWasm = await measureBudget(() => {
      let acc = 0;
      for (let i = 0; i < 400; i++) {
        const s = 18.2 + (i % 16) * 0.65;
        const u = -102 + (i % 10) * 0.7;
        const h = baseH - 2 + (i % 7) * 0.5;
        acc += sampleDensityAt(ctx, store, 2, s, u, h);
        sampleVolumeInto(ctx, store, 2, s, u, h, sampleOut);
        acc += sampleOut.densityM;
      }
      return acc;
    });

    setForceVolumeTsFallback(true);
    let densTs: Awaited<ReturnType<typeof measureBudget>>;
    try {
      densTs = await measureBudget(() => {
        let acc = 0;
        for (let i = 0; i < 400; i++) {
          const s = 18.2 + (i % 16) * 0.65;
          const u = -102 + (i % 10) * 0.7;
          const h = baseH - 2 + (i % 7) * 0.5;
          acc += sampleDensityAt(ctx, store, 2, s, u, h);
          sampleVolumeInto(ctx, store, 2, s, u, h, sampleOut);
          acc += sampleOut.densityM;
        }
        return acc;
      });
    } finally {
      setForceVolumeTsFallback(false);
    }

    const rayWasm = await measureBudget(() => {
      let acc = 0;
      for (let i = 0; i < 60; i++) {
        const hit = raycastVolume(
          ctx,
          store,
          { ts0: origin.ts0, s: origin.s + (i % 12), u: origin.u + (i % 14), h: origin.h },
          [0.35, 0.08, -0.82],
          90,
        );
        if (hit.hit) acc += hit.distM;
      }
      return acc;
    });

    setForceVolumeTsFallback(true);
    let rayTs: Awaited<ReturnType<typeof measureBudget>>;
    try {
      rayTs = await measureBudget(() => {
        let acc = 0;
        for (let i = 0; i < 60; i++) {
          const hit = raycastVolume(
            ctx,
            store,
            { ts0: origin.ts0, s: origin.s + (i % 12), u: origin.u + (i % 14), h: origin.h },
            [0.35, 0.08, -0.82],
            90,
          );
          if (hit.hit) acc += hit.distM;
        }
        return acc;
      });
    } finally {
      setForceVolumeTsFallback(false);
    }

    console.info(
      `[worldgen-volume-wasm] 800x sampleDensity/Volume: WASM=${densWasm.normalisedMs.toFixed(2)} ms vs TS=${densTs.normalisedMs.toFixed(2)} ms ` +
        `(${(densTs.normalisedMs / Math.max(1e-6, densWasm.normalisedMs)).toFixed(2)}x); ` +
        `60x edited raycastVolume: WASM=${rayWasm.normalisedMs.toFixed(2)} ms vs TS=${rayTs.normalisedMs.toFixed(2)} ms ` +
        `(${(rayTs.normalisedMs / Math.max(1e-6, rayWasm.normalisedMs)).toFixed(2)}x, runner=${rayWasm.runnerFactor.toFixed(2)})`,
    );

    // Real budgets: <= 3.0 ms (800x edited sampleDensity/Volume), <= 8.0 ms (60x edited raycast); Rule-9 10x CI ceilings = 30 ms / 80 ms.
    expect(densWasm.normalisedMs).toBeLessThan(30);
    expect(rayWasm.normalisedMs).toBeLessThan(80);
  });
});
