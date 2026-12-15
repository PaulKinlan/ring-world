// Floating-origin rebase safety regression tests for M1.5 temporal passes (#189):
// Drives the live WebGPU Renderer + HifiTargets + PrepassPass + TerrainPass + SceneCopyPass +
// ResolvePass (?flags=render-hifi,taa) across REBASE_M (1,000 m) and across the ts = 0 wrap seam
// on a great ring (R = 9.6e11 m), verifying:
// 1. GPU-written prepass `motion` vectors (`rg16float`) stay identical (<= 0.01 px delta) on a
//    smooth forward step crossing REBASE_M vs an identical non-rebasing sequence at matching jitter.
// 2. ResolvePass (?flags=taa) keeps temporal history intact across REBASE_M (`teleported === false`)
//    with zero 1-frame smear, zero NaNs, and zero WebGPU validation errors.
import {
  floorMod,
  PASS_ORDER,
  RENDER_TARGETS,
  type RingKey,
  type RingSpec,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { HIFI_FLAG } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { REBASE_M } from '../frame/view.ts';
import { MOTION_CLEAR_VALUE, PrepassPass } from '../prepass/pass.ts';
import { SceneCopyPass } from '../scene-copy/pass.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { selectTiles } from '../terrain/select.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { halfToFloat } from './harness.ts';
import { ResolvePass, flag as resolveFlag } from './pass.ts';

const W = 160;
const H = 90;
const SW_W = 128;
const SW_H = 72;

let cachedSoftware: boolean | undefined;
async function isSoftware(): Promise<boolean> {
  if (cachedSoftware === undefined) {
    const adapter = await navigator.gpu?.requestAdapter();
    cachedSoftware = isSoftwareWebGpuAdapter(adapter);
  }
  return cachedSoftware;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((res) => setTimeout(res, 10));
  }
}

function makeFlatTile(ringKey: RingKey, key: TileKey, heightM = 25, materialId = 2): TileData {
  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  heights.fill(heightM);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  material.fill(materialId);
  return {
    key,
    ringKey,
    heights,
    material,
    minH: heightM,
    maxH: heightM,
  };
}

function preloadFrameTiles(
  terrain: TerrainPass,
  ring: RingSpec,
  rk: RingKey,
  cam: {
    ts0: number;
    s: number;
    u: number;
    h: number;
    yaw: number;
    pitch: number;
    fovRad: number;
  },
  viewportW: number,
  viewportH: number,
  tileCache: Map<string, TileData>,
  uploadedKeys: Set<string>,
  flatHeightM?: number,
): void {
  const selected = selectTiles({
    ring,
    cam: { ts0: cam.ts0, s: cam.s, u: cam.u, h: cam.h },
    yaw: cam.yaw,
    pitch: cam.pitch,
    fovRad: cam.fovRad,
    aspect: viewportW / viewportH,
    viewportHeight: viewportH,
    quality: 'low',
    refH: flatHeightM ?? 0,
    frustumCull: true,
    heightBoundsM: [-200, 1200],
  });
  for (const tile of selected) {
    const id = `${tile.key.level}:${tile.key.ts}:${tile.key.tu}`;
    if (uploadedKeys.has(id)) continue;
    uploadedKeys.add(id);
    let data = tileCache.get(id);
    if (!data) {
      data =
        flatHeightM !== undefined
          ? makeFlatTile(rk, tile.key, flatHeightM, 2)
          : generateSyntheticTile(ring, rk, tile.key);
      tileCache.set(id, data);
    }
    terrain.preloadTile(data);
  }
}

async function readMotionBuffer(
  device: GPUDevice,
  motionTex: GPUTexture,
  width: number,
  height: number,
): Promise<Float32Array> {
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const readBuf = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  try {
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer(
      { texture: motionTex },
      { buffer: readBuf, bytesPerRow },
      { width, height },
    );
    device.queue.submit([enc.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const u16 = new Uint16Array(readBuf.getMappedRange());
    const out = new Float32Array(width * height * 2);
    const strideU16 = bytesPerRow / 2;
    for (let y = 0; y < height; y++) {
      const srcRow = y * strideU16;
      const dstRow = y * width * 2;
      for (let x = 0; x < width; x++) {
        out[dstRow + x * 2] = halfToFloat(u16[srcRow + x * 2] ?? 0);
        out[dstRow + x * 2 + 1] = halfToFloat(u16[srcRow + x * 2 + 1] ?? 0);
      }
    }
    readBuf.unmap();
    return out;
  } finally {
    readBuf.destroy();
  }
}

function lumaAt(rgba: Uint8Array, pixelIndex: number): number {
  const o = pixelIndex * 4;
  return (
    (0.2126 * (rgba[o] ?? 0) + 0.7152 * (rgba[o + 1] ?? 0) + 0.0722 * (rgba[o + 2] ?? 0)) / 255
  );
}

describe('floating-origin rebase temporal safety (#189)', () => {
  it('writes identical GPU motion vectors (<= 0.01 px) and smear-free TAA across a 1,000 m rebase on a great ring', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const sw = await isSoftware();
    const width = sw ? SW_W : W;
    const height = sw ? SW_H : H;
    const holdFrames = sw ? 2 : 4;
    const ring = debugRing(9.6e11);
    const rk = computeRingKey(ring);
    const camBase = { ts0: 0, u: 0, h: 65, yaw: 0, pitch: -0.68, fovRad: 0.9 };

    const posAt = (absS: number) => {
      const ts0 = Math.floor(absS / TILE_BASE_M);
      return {
        ...camBase,
        ts0,
        s: absS - ts0 * TILE_BASE_M,
      };
    };

    const makeSequence = (seedS: number) =>
      sw
        ? [posAt(seedS), posAt(818), posAt(918), posAt(968), posAt(1018)]
        : [posAt(seedS), posAt(768), posAt(818), posAt(868), posAt(918), posAt(968), posAt(1018)];

    // Both sequences render identical world positions ending at 1018 m at identical frame/jitter indices:
    // - Run A starts at 0 m -> final step (1018 m > REBASE_M = 1000 m) rebases origin mid-sequence.
    // - Run B starts at 1020 m on frame 0 (rebases once at warmup), resets TAA cleanly on frame 1,
    //   and follows the same positions with zero rebases during the sequence.
    const seqRebase = makeSequence(0);
    const seqNoRebase = makeSequence(1020);
    const flatTileCache = new Map<string, TileData>();

    const run = async (seq: ReturnType<typeof makeSequence>) => {
      const terrain = new TerrainPass({
        initialQuality: 'low',
        cacheConfig: { uploadBytesPerFrame: 8 * 1024 * 1024 },
      });
      const resolve = new ResolvePass({ taa: true });
      const errors: string[] = [];
      const view = new FakeView();
      const first = seq[0];
      if (!first) throw new Error('empty sequence');
      view.set(first, true);
      const r = new Renderer({
        size: { width, height },
        flags: new Set([HIFI_FLAG, resolveFlag]),
        quality: 'low',
        passes: [
          { id: 'prepass', module: { default: () => new PrepassPass(), flag: HIFI_FLAG } },
          { id: 'terrain', module: { default: () => terrain } },
          { id: 'scene-copy', module: { default: () => new SceneCopyPass(), flag: HIFI_FLAG } },
          { id: 'resolve', module: { default: () => resolve, flag: resolveFlag } },
        ],
        view,
        input: null,
        onDevice: (gpu) => {
          gpu.device.addEventListener('uncapturederror', (e) => {
            errors.push((e as GPUUncapturedErrorEvent).error.message);
          });
        },
      });
      cleanups.push(() => r.destroy());
      await r.start();
      r.setRing(ring);
      await waitFor(() => r.stats.passes.includes('terrain') && r.stats.passes.includes('resolve'));
      expect(r.stats.passes.indexOf('prepass')).toBeLessThan(r.stats.passes.indexOf('terrain'));
      expect(r.stats.passes.indexOf('terrain')).toBeLessThan(r.stats.passes.indexOf('resolve'));
      expect(PASS_ORDER.resolve).toBe(800);

      const uploadedKeys = new Set<string>();
      let rebasesBeforeStep = 0;
      let teleportedOnStep = false;
      for (let i = 0; i < seq.length - 1; i++) {
        const step = seq[i];
        if (!step) continue;
        preloadFrameTiles(terrain, ring, rk, step, width, height, flatTileCache, uploadedKeys, 25);
        view.set(step, true);
        r.frame();
        // Wait after the warmup frame so lazy async `terrain.prepass` / `terrain.equal` pipelines
        // settle before measuring steady-state motion vectors without adding an extra frame (#6555).
        if (i === 0) await terrain.waitForPendingPipelines();
      }
      rebasesBeforeStep = r.stats.rebases;
      const rebaseStep = seq[seq.length - 1];
      if (!rebaseStep) throw new Error('missing rebase step');
      preloadFrameTiles(
        terrain,
        ring,
        rk,
        rebaseStep,
        width,
        height,
        flatTileCache,
        uploadedKeys,
        25,
      );
      view.set(rebaseStep, true);
      // Capture both GPU `motion` and tonemapped RGBA from the exact rebase frame.
      const rebaseShot = await captureFrame(r);
      teleportedOnStep = r.uniforms.teleported;
      const motionTex = r.hifiTargets.frame.textures.motion as GPUTexture;
      expect(motionTex.format).toBe(RENDER_TARGETS.motion.format);
      const iw = r.stats.internalWidth;
      const ih = r.stats.internalHeight;
      const motion = await readMotionBuffer(r.device as GPUDevice, motionTex, iw, ih);

      // Hold still right after the step to confirm TAA stays clean & converged.
      for (let k = 0; k < holdFrames; k++) {
        view.set(rebaseStep, true);
        r.frame();
      }
      const settledShot = await captureFrame(r);
      return {
        rebasesBeforeStep,
        rebasesEnd: r.stats.rebases,
        teleportedOnStep,
        iw,
        ih,
        motion,
        rebaseShot,
        settledShot,
        resolved: resolve.stats.resolved,
        skipped: resolve.stats.skipped,
        errors,
      };
    };

    const withRebase = await run(seqRebase);
    const noRebase = await run(seqNoRebase);

    expect(REBASE_M).toBe(1000);
    expect(withRebase.errors).toEqual([]);
    expect(noRebase.errors).toEqual([]);
    expect(withRebase.skipped).toBe(0);
    expect(withRebase.resolved).toBe(seqRebase.length + 1 + holdFrames);
    expect(withRebase.rebasesBeforeStep).toBe(0);
    expect(withRebase.rebasesEnd).toBe(1);
    expect(noRebase.rebasesBeforeStep).toBe(1);
    expect(noRebase.rebasesEnd).toBe(1);
    expect(withRebase.teleportedOnStep).toBe(false);
    expect(withRebase.iw).toBe(noRebase.iw);
    expect(withRebase.ih).toBe(noRebase.ih);

    // Every written terrain pixel must carry matching screen-space motion (<= 0.01 px delta).
    const iw = withRebase.iw;
    const ih = withRebase.ih;
    let terrainPixels = 0;
    let maxErrPx = 0;
    let maxAbsMotionPx = 0;
    for (let i = 0; i < iw * ih; i++) {
      const mxA = withRebase.motion[i * 2] ?? 0;
      const myA = withRebase.motion[i * 2 + 1] ?? 0;
      const mxB = noRebase.motion[i * 2] ?? 0;
      const myB = noRebase.motion[i * 2 + 1] ?? 0;
      expect(Number.isFinite(mxA) && Number.isFinite(myA)).toBe(true);
      const isSkyA =
        Math.abs(mxA - MOTION_CLEAR_VALUE) < 0.05 && Math.abs(myA - MOTION_CLEAR_VALUE) < 0.05;
      const isSkyB =
        Math.abs(mxB - MOTION_CLEAR_VALUE) < 0.05 && Math.abs(myB - MOTION_CLEAR_VALUE) < 0.05;
      expect(isSkyA).toBe(isSkyB);
      if (isSkyA) continue;
      terrainPixels++;
      maxAbsMotionPx = Math.max(maxAbsMotionPx, Math.abs(mxA * iw), Math.abs(myA * ih));
      const errPx = Math.max(Math.abs((mxA - mxB) * iw), Math.abs((myA - myB) * ih));
      if (errPx > maxErrPx) maxErrPx = errPx;
    }
    expect(terrainPixels).toBeGreaterThan(iw * ih * 0.25);
    expect(maxAbsMotionPx).toBeGreaterThan(0.5);
    expect(maxErrPx).toBeLessThanOrEqual(0.01);

    // Resolved TAA output across and after the rebase must match the non-rebasing run cleanly.
    const checkShotMatch = (a: Uint8Array, b: Uint8Array) => {
      let sumDiff = 0;
      let nonBlack = 0;
      const pxCount = width * height;
      for (let i = 0; i < pxCount; i++) {
        const la = lumaAt(a, i);
        const lb = lumaAt(b, i);
        if (la > 0.02) nonBlack++;
        sumDiff += Math.abs(la - lb);
      }
      expect(nonBlack).toBeGreaterThan(pxCount * 0.5);
      expect(sumDiff / pxCount).toBeLessThan(0.005);
    };
    checkShotMatch(withRebase.rebaseShot.rgba, noRebase.rebaseShot.rgba);
    checkShotMatch(withRebase.settledShot.rgba, noRebase.settledShot.rgba);
  }, 90_000);

  it('crosses both the ts = 0 wrap seam and REBASE_M on hilly great-ring terrain with zero WebGPU errors or dropouts', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const sw = await isSoftware();
    const width = sw ? SW_W : W;
    const height = sw ? SW_H : H;
    const stepCount = sw ? 14 : 18;
    const stepSpacingM = sw ? 85 : 65;
    const ring = debugRing(9.6e11);
    const rk = computeRingKey(ring);
    const totalTiles = ring.circumferenceM / TILE_BASE_M;
    const startTs0 = totalTiles - 2;
    const h0 = syntheticHeightAt(ring, startTs0, 32, 0);
    const seq = Array.from({ length: stepCount }, (_, i) => {
      const absOff = 32 + i * stepSpacingM;
      const carry = Math.floor(absOff / TILE_BASE_M);
      return {
        ts0: floorMod(startTs0 + carry, totalTiles),
        s: absOff - carry * TILE_BASE_M,
        u: 0,
        h: h0 + 180,
        yaw: 0.04,
        pitch: -0.62,
        fovRad: 0.95,
      };
    });

    const terrain = new TerrainPass({
      initialQuality: 'low',
      cacheConfig: { uploadBytesPerFrame: 8 * 1024 * 1024 },
    });
    const resolve = new ResolvePass({ taa: true });
    const errors: string[] = [];
    const view = new FakeView();
    const first = seq[0];
    if (!first) throw new Error('empty seam sequence');
    view.set(first, true);
    const r = new Renderer({
      size: { width, height },
      flags: new Set([HIFI_FLAG, resolveFlag]),
      quality: 'low',
      passes: [
        { id: 'prepass', module: { default: () => new PrepassPass(), flag: HIFI_FLAG } },
        { id: 'terrain', module: { default: () => terrain } },
        { id: 'scene-copy', module: { default: () => new SceneCopyPass(), flag: HIFI_FLAG } },
        { id: 'resolve', module: { default: () => resolve, flag: resolveFlag } },
      ],
      view,
      input: null,
      onDevice: (gpu) => {
        gpu.device.addEventListener('uncapturederror', (e) => {
          errors.push((e as GPUUncapturedErrorEvent).error.message);
        });
      },
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.includes('terrain') && r.stats.passes.includes('resolve'));

    const synTileCache = new Map<string, TileData>();
    const uploadedKeys = new Set<string>();
    let anyUnexpectedTeleport = false;
    for (let i = 0; i < seq.length; i++) {
      const step = seq[i];
      if (!step) continue;
      preloadFrameTiles(terrain, ring, rk, step, width, height, synTileCache, uploadedKeys);
      view.set(step, true);
      r.frame();
      if (i > 0 && r.uniforms.teleported) anyUnexpectedTeleport = true;
    }
    const shot = await captureFrame(r);
    let nonBlack = 0;
    for (let i = 0; i < width * height; i++) {
      if (lumaAt(shot.rgba, i) > 0.02) nonBlack++;
    }
    expect(errors).toEqual([]);
    expect(anyUnexpectedTeleport).toBe(false);
    expect(r.stats.rebases).toBeGreaterThanOrEqual(1);
    expect(resolve.stats.resolved).toBe(seq.length + 1);
    expect(nonBlack).toBeGreaterThan(width * height * 0.5);
  }, 90_000);
});
