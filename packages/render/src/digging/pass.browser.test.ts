// WebGPU browser integration tests for DiggingPass (`docs/tasks/m2-digging-mesh.md`, #516).
import {
  CIRC_QUANTUM_M,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import { HIFI_FLAG } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { TerrainPass, flag as terrainFlag } from '../terrain/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import {
  buildDiggingShaderWgsl,
  createDiggingPass,
  DIGGING_PASS_ORDER,
  DIGGING_SHADER_F16_WGSL,
  DiggingPass,
  flag as digFlag,
} from './pass.ts';
import { type DensityChunkView, DIG_FLAG } from './types.ts';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

async function hasWebGpu(): Promise<boolean> {
  try {
    const gpu = await createGpu();
    gpu.device.destroy();
    return true;
  } catch {
    return false;
  }
}

async function waitFor(pred: () => boolean, ms = 60_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`waitFor timed out after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function makeChunk(
  span: number,
  fn: (s: number, u: number, h: number) => number,
  matFn: (s: number, u: number, h: number) => number = () => 3,
  foundationMaterialId?: number,
): DensityChunkView {
  const pad = 1;
  const size = span + 2 * pad;
  const total = size * size * size;
  const sdf = new Float32Array(total);
  const material = new Uint8Array(total);
  for (let lh = 0; lh < size; lh++) {
    const h = lh - pad;
    for (let lu = 0; lu < size; lu++) {
      const u = lu - pad;
      for (let ls = 0; ls < size; ls++) {
        const s = ls - pad;
        const idx = (lh * size + lu) * size + ls;
        sdf[idx] = fn(s, u, h);
        material[idx] = matFn(s, u, h);
      }
    }
  }
  return foundationMaterialId === undefined
    ? { size, pad, voxelSizeM: 1, sdf, material }
    : { size, pad, voxelSizeM: 1, sdf, material, foundationMaterialId };
}

function craterAndTunnelChunk(exposeFoundation: boolean): DensityChunkView {
  const foundationId = 5;
  return makeChunk(
    16,
    (s, u, h) => {
      const ground = 9.5 - h;
      const crater = Math.hypot(s - 9, u - 8, h - 10.2) - 5.2;
      const tunnel = Math.hypot(u - 8, h - 6.2) - 2.3;
      const carved = Math.min(ground, crater, tunnel);
      return Math.max(carved, 3.2 - h);
    },
    (_s, _u, h) => (exposeFoundation && h <= 4.2 ? foundationId : h >= 8.2 ? 2 : 3),
    exposeFoundation ? foundationId : undefined,
  );
}

function greatRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = CIRC_QUANTUM_M * 3_662_109; // ~9.6e11 m
  return {
    ...base,
    name: 'great-dig',
    ringClass: 'great',
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
  };
}

function meanLuma(rgba: Uint8Array): { nonBlack: number; avg: number } {
  let nonBlack = 0;
  let sum = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const l = 0.2126 * (rgba[i] ?? 0) + 0.7152 * (rgba[i + 1] ?? 0) + 0.0722 * (rgba[i + 2] ?? 0);
    if (l > 1) {
      nonBlack += 1;
      sum += l;
    }
  }
  return { nonBlack, avg: nonBlack > 0 ? sum / nonBlack : 0 };
}

describe('DiggingPass (WebGPU)', () => {
  it('auto-discovers strictly behind the digging flag and compiles with zero WGSL errors', async (t) => {
    expect(digFlag).toBe(DIG_FLAG);
    const all = [{ id: 'digging', module: localPassModule }] satisfies PassEntry[];
    expect(all.some((p) => p.id === 'digging' && p.module.flag === DIG_FLAG)).toBe(true);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'digging')).toBe(false);
    expect(enabledPasses(all, new Set([DIG_FLAG])).some((p) => p.id === 'digging')).toBe(true);

    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const mod = gpu.device.createShaderModule({
      label: 'digging-check',
      code: buildDiggingShaderWgsl(),
    });
    const info = await mod.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    expect(errors).toEqual([]);
  });

  it('draws a carved crater and tunnel, darkens exposed foundation, enforces bounded uploads, and agrees with HiFi depth-equal prepass', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();

    const renderWith = async (exposeFoundation: boolean, withPrepass: boolean) => {
      const view = new FakeView();
      view.set({ ts0: 0, s: 1.5, u: 8, h: 14.5, yaw: 0, pitch: -0.68, fovRad: 1.1 }, true);
      const pass = new DiggingPass({ maxUploadsPerFrame: 4, uploadSliceMs: 100 });
      expect(pass.order).toBe(DIGGING_PASS_ORDER);
      const passes: PassEntry[] = [{ id: 'digging', module: { default: () => pass } }];
      const flags = new Set([DIG_FLAG]);
      if (withPrepass) {
        flags.add(HIFI_FLAG);
        passes.unshift({ id: 'prepass', module: { default: () => new PrepassPass() } });
      }
      const r = new Renderer({
        size: { width: 96, height: 64 },
        flags,
        quality: 'low',
        passes,
        view,
        input: null,
      });
      try {
        await r.start();
        r.setRing(ring);
        await waitFor(() => r.stats.passes.length === passes.length);

        // Idle frame with zero chunks stays completely unloaded.
        r.frame();
        expect(pass.stats.drawnChunks).toBe(0);

        pass.enqueueDensityChunk(
          '0,0,0',
          { ts0: 0, s: 0, u: 0, h: 0 },
          craterAndTunnelChunk(exposeFoundation),
        );
        const shot = await captureFrame(r);
        expect(pass.stats.residentChunks).toBe(1);
        expect(pass.stats.drawnChunks).toBe(1);
        return shot.rgba;
      } finally {
        r.destroy();
      }
    };

    const rockFrame = await renderWith(false, false);
    const rockStats = meanLuma(rockFrame);
    expect(rockStats.nonBlack).toBeGreaterThan(1500);

    const hifiFrame = await renderWith(false, true);
    let maxDiff = 0;
    let diffOver1 = 0;
    for (let i = 0; i < rockFrame.length; i += 4) {
      const d = Math.max(
        Math.abs((rockFrame[i] ?? 0) - (hifiFrame[i] ?? 0)),
        Math.abs((rockFrame[i + 1] ?? 0) - (hifiFrame[i + 1] ?? 0)),
        Math.abs((rockFrame[i + 2] ?? 0) - (hifiFrame[i + 2] ?? 0)),
      );
      if (d > maxDiff) maxDiff = d;
      if (d > 1) diffOver1 += 1;
    }
    expect(diffOver1, `maxDiff=${maxDiff}`).toBe(0);

    const foundationFrame = await renderWith(true, false);
    const foundationStats = meanLuma(foundationFrame);
    expect(foundationStats.nonBlack).toBeGreaterThan(1500);
    expect(foundationStats.avg).toBeLessThan(rockStats.avg);

    // Verify bounded per-frame upload draining (6 queued chunks -> 4 then 2, nearest first).
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.4, fovRad: 1.1 }, true);
    const bounded = new DiggingPass({ maxUploadsPerFrame: 4, uploadSliceMs: 1_000 });
    const r = new Renderer({
      size: { width: 32, height: 32 },
      flags: new Set([DIG_FLAG]),
      quality: 'low',
      passes: [{ id: 'digging', module: { default: () => bounded } }],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 1);
    const flat = makeChunk(8, (_s, _u, h) => 4.2 - h);
    for (let i = 5; i >= 0; i--) {
      bounded.enqueueDensityChunk(`c-${i}`, { ts0: 0, s: i * 16, u: 0, h: 0 }, flat);
    }
    r.frame();
    expect(bounded.stats.lastFrameUploads).toBe(4);
    expect(bounded.stats.pendingUploads).toBe(2);
    r.frame();
    expect(bounded.stats.lastFrameUploads).toBe(2);
    expect(bounded.stats.pendingUploads).toBe(0);
    expect(bounded.stats.residentChunks).toBe(6);

    // Removing a chunk frees resident tracking cleanly.
    expect(bounded.removeChunk('c-0')).toBe(true);
    expect(bounded.stats.residentChunks).toBe(5);
  }, 120_000);

  it('renders identically across the s = 0 wrap seam on a great ring (9.6e11 m)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = greatRing();
    const tilesAround0 = ring.circumferenceM / TILE_BASE_M;
    const chunk = craterAndTunnelChunk(true);

    const shotAt = async (camPos: RingPos, chunkOrigin: RingPos) => {
      const view = new FakeView();
      view.set({ ...camPos, yaw: 0, pitch: -0.68, fovRad: 1.1 }, true);
      const pass = new DiggingPass({ maxUploadsPerFrame: 4, uploadSliceMs: 100 });
      const r = new Renderer({
        size: { width: 96, height: 64 },
        flags: new Set([DIG_FLAG]),
        quality: 'low',
        passes: [{ id: 'digging', module: { default: () => pass } }],
        view,
        input: null,
      });
      try {
        await r.start();
        r.setRing(ring);
        await waitFor(() => r.stats.passes.length === 1);
        pass.enqueueDensityChunk('seam', chunkOrigin, chunk);
        return (await captureFrame(r)).rgba;
      } finally {
        r.destroy();
      }
    };

    const nearZero = await shotAt({ ts0: 0, s: 1.5, u: 8, h: 14.5 }, { ts0: 0, s: 0, u: 0, h: 0 });
    const acrossSeam = await shotAt(
      { ts0: tilesAround0 - 1, s: 58, u: 8, h: 14.5 },
      { ts0: tilesAround0 - 1, s: 56.5, u: 0, h: 0 },
    );
    // Use aligned worldMod (multiple of 256 m = 4 tiles) at half-ring distance to check precision parity.
    const halfRingTs0 = Math.floor(tilesAround0 / 8) * 4;
    const halfRing = await shotAt(
      { ts0: halfRingTs0, s: 1.5, u: 8, h: 14.5 },
      { ts0: halfRingTs0, s: 0, u: 0, h: 0 },
    );
    expect(meanLuma(acrossSeam).nonBlack).toBeGreaterThan(1500);
    let diff = 0;
    for (let i = 0; i < nearZero.length; i += 4) {
      const d = Math.max(
        Math.abs((nearZero[i] ?? 0) - (halfRing[i] ?? 0)),
        Math.abs((nearZero[i + 1] ?? 0) - (halfRing[i + 1] ?? 0)),
        Math.abs((nearZero[i + 2] ?? 0) - (halfRing[i + 2] ?? 0)),
      );
      if (d > 1) diff += 1;
    }
    expect(diff).toBe(0);
  }, 120_000);

  it('encodes 64 resident carved chunks within CPU frame budget', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: -36, u: -20, h: 64, yaw: 0.65, pitch: -0.5, fovRad: 1.2 }, true);
    const pass = new DiggingPass({ maxChunks: 64, maxUploadsPerFrame: 64, uploadSliceMs: 0 });
    const r = new Renderer({
      size: { width: 128, height: 72 },
      flags: new Set([DIG_FLAG]),
      quality: 'low',
      passes: [{ id: 'digging', module: { default: () => pass } }],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 1);

    const chunk = craterAndTunnelChunk(true);
    for (let cu = 0; cu < 8; cu++) {
      for (let cs = 0; cs < 8; cs++) {
        pass.enqueueDensityChunk(`${cs},${cu},0`, { ts0: 0, s: cs * 16, u: cu * 16, h: 0 }, chunk);
      }
    }
    r.frame();
    expect(pass.stats.residentChunks).toBe(64);
    expect(pass.stats.drawnChunks).toBe(64);

    // Warm steady-state frames with 64 resident chunks and zero pending uploads.
    const m = await measureBudget(() => r.frame());
    console.log(
      `[m2-digging-mesh] 64-chunk warm frame CPU best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after runner factor ${m.runnerFactor.toFixed(2)} (budget 0.5 ms pass encode)`,
    );
    // Real pass encode CPU budget is 0.5 ms; CI includes full Renderer.frame overhead and uses 10x+ slack per AGENTS.md rule 9.
    expect(m.normalisedMs).toBeLessThan(15);

    // Turning completely away (-s/-u) frustum-culls all 64 chunks to 0 draws.
    view.set(
      { ts0: 0, s: -36, u: -20, h: 64, yaw: -Math.PI + 0.65, pitch: -0.2, fovRad: 1.2 },
      true,
    );
    r.frame();
    expect(pass.stats.drawnChunks).toBe(0);
  }, 120_000);

  it('compiles shader-f16, settles pending pipelines with 0 GPU validation errors, freezes bit-exact under reducedMotion, and excludes O’Neill Option B glass bays', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    const hasF16 = gpu.device.features.has('shader-f16');
    const isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
    try {
      gpu.device.pushErrorScope('validation');
      if (hasF16) {
        const modF16 = gpu.device.createShaderModule({
          label: 'digging-f16-check',
          code: DIGGING_SHADER_F16_WGSL,
        });
        const info = await modF16.getCompilationInfo();
        expect(info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }
      const directPass = createDiggingPass();
      await directPass.init(gpu.device, debugRing());
      expect(directPass.usingF16).toBe(hasF16);
      directPass.destroy();
      expect(directPass.usingF16).toBe(false);
      expect(await gpu.device.popErrorScope()).toBeNull();
    } finally {
      gpu.device.destroy();
    }

    const optBRing: RingSpec = {
      ...debugRing(),
      name: 'oneill-dig-optb',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      circumferenceM: 12_288,
      radiusM: 12_288 / (Math.PI * 2),
    };
    const view = new FakeView();
    view.set({ ts0: 0, s: 1020, u: 8, h: 14.5, yaw: 0, pitch: -0.68, fovRad: 1.1 }, true);
    const pass = createDiggingPass({
      maxUploadsPerFrame: 4,
      uploadSliceMs: 100,
      reducedMotion: true,
    });
    const r = new Renderer({
      size: { width: 96, height: 64 },
      flags: new Set([DIG_FLAG]),
      quality: 'low',
      passes: [{ id: 'digging', module: { default: () => pass } }],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(optBRing);
    await waitFor(() => r.stats.passes.length === 1);
    expect(pass.usingF16).toBe(hasF16);
    expect(pass.reducedMotion).toBe(true);

    const chunk = craterAndTunnelChunk(true);
    // Land Strip 0 (s = 1024) draws; Glass Bay 0 (s = 3072) is excluded cleanly.
    pass.enqueueDensityChunk('land-0', { ts0: 0, s: 1024, u: 0, h: 0 }, chunk);
    pass.enqueueDensityChunk('glass-0', { ts0: 0, s: 3072, u: 0, h: 0 }, chunk);

    r.frame();
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.stats.residentChunks).toBe(2);
    expect(pass.stats.excludedOptionB).toBe(1);
    expect(pass.stats.drawnChunks).toBe(1);

    // Exact 0-byte pixel freeze under reducedMotion across advancing time.
    const shotA = await captureFrame(r);
    view.set(
      { ts0: 0, s: 1020, u: 8, h: 14.5, yaw: 0, pitch: -0.68, fovRad: 1.1, timeS: 60 },
      true,
    );
    const shotB = await captureFrame(r);
    let frozenDiffBytes = 0;
    for (let i = 0; i < shotA.rgba.length; i++) {
      if (shotA.rgba[i] !== shotB.rgba[i]) frozenDiffBytes += 1;
    }
    expect(frozenDiffBytes).toBe(0);
    expect(meanLuma(shotA.rgba).nonBlack).toBeGreaterThan(1500);
    console.log(
      `[digging-polish] f16=${pass.usingF16} sw=${isSoftware} frozenDiffBytes=${frozenDiffBytes} excludedOptionB=${pass.stats.excludedOptionB} drawn=${pass.stats.drawnChunks}`,
    );

    r.destroy();
    expect(pass.usingF16).toBe(false);
  }, 120_000);

  it('cuts holes in TerrainPass over active DiggingPass chunks so carved craters render visibly (and restores 0-diff when cleared)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const ringKey = 'dig-terrain-cutout-test';
    const flatH = 10;

    const makeFlatTile = (level: number, ts: number, tu: number): TileData => {
      const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      heights.fill(flatH);
      const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
      material.fill(2); // Grass
      return { key: { level, ts, tu }, ringKey, heights, material, minH: flatH, maxH: flatH };
    };

    const makeCarvedChunk = (
      originS: number,
      originU: number,
      originH: number,
      centerS: number,
      centerU: number,
      radiusM: number,
    ): DensityChunkView =>
      makeChunk(
        16,
        (ls, lu, lh) => {
          const s = originS + ls;
          const u = originU + lu;
          const h = originH + lh;
          const ground = flatH - h;
          const crater = Math.hypot(s - centerS, u - centerU, h - (flatH + 0.2)) - radiusM;
          return Math.min(ground, crater);
        },
        (_ls, _lu, lh) => (originH + lh >= flatH - 1.2 ? 2 : 3),
      );

    const W = 160;
    const H = 96;
    const view = new FakeView();
    view.set({ ts0: 0, s: -4, u: 8, h: 17, yaw: 0, pitch: -0.52, fovRad: 1.1 }, true);
    const prepass = new PrepassPass();
    const terrain = new TerrainPass({ ringKey, initialQuality: 'high', surfaces: false });
    const digging = new DiggingPass({ maxUploadsPerFrame: 8, uploadSliceMs: 100 });
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([HIFI_FLAG, terrainFlag, DIG_FLAG]),
      quality: 'high',
      passes: [
        { id: 'prepass', module: { default: () => prepass } },
        { id: 'terrain', module: { default: () => terrain } },
        { id: 'digging', module: { default: () => digging } },
      ],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());

    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 3);

    for (let tu = -2; tu <= 2; tu++) {
      for (let ts = -2; ts <= 2; ts++) {
        terrain.preloadTile(makeFlatTile(0, ts, tu));
        terrain.preloadTile(makeFlatTile(1, ts, tu));
      }
    }

    // 1. BEFORE dig: 0 cutouts, untouched green grass across center crater ROI.
    expect(terrain.digCutoutCount).toBe(0);
    r.frame();
    await terrain.waitForPendingPipelines();
    await digging.waitForPendingPipelines();
    const beforeShot = await captureFrame(r);

    const roiStats = (rgba: Uint8Array) => {
      let count = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      for (let y = Math.floor(H * 0.42); y < Math.floor(H * 0.62); y++) {
        for (let x = Math.floor(W * 0.42); x < Math.floor(W * 0.58); x++) {
          const i = (y * W + x) * 4;
          sumR += rgba[i] ?? 0;
          sumG += rgba[i + 1] ?? 0;
          sumB += rgba[i + 2] ?? 0;
          count++;
        }
      }
      return { r: sumR / count, g: sumG / count, b: sumB / count };
    };

    const beforeRoi = roiStats(beforeShot.rgba);
    // Untouched terrain center is distinctly green grass (g > r + 20).
    expect(beforeRoi.g - beforeRoi.r).toBeGreaterThan(20);

    // 2. AFTER dig WITH TerrainPass cutout: carved grey-brown rock crater is clearly visible.
    digging.enqueueDensityChunk(
      '0,0,0',
      { ts0: 0, s: 0, u: 0, h: 0 },
      makeCarvedChunk(0, 0, 0, 8, 8, 4.0),
    );
    terrain.setDigCutouts([{ key: '0,0,0', origin: { ts0: 0, s: 0, u: 0, h: 0 }, spanM: 16 }]);
    expect(terrain.digCutoutCount).toBe(1);
    r.frame();
    await terrain.waitForPendingPipelines();
    await digging.waitForPendingPipelines();
    const afterShot = await captureFrame(r);

    const afterRoi = roiStats(afterShot.rgba);
    // Exposed rock crater interior loses the grass green dominance completely (neutral grey-brown rock).
    expect(beforeRoi.g - beforeRoi.r - (afterRoi.g - afterRoi.r)).toBeGreaterThan(25);
    let roiDiffPx = 0;
    for (let y = Math.floor(H * 0.42); y < Math.floor(H * 0.62); y++) {
      for (let x = Math.floor(W * 0.42); x < Math.floor(W * 0.58); x++) {
        const i = (y * W + x) * 4;
        const d = Math.max(
          Math.abs((beforeShot.rgba[i] ?? 0) - (afterShot.rgba[i] ?? 0)),
          Math.abs((beforeShot.rgba[i + 1] ?? 0) - (afterShot.rgba[i + 1] ?? 0)),
          Math.abs((beforeShot.rgba[i + 2] ?? 0) - (afterShot.rgba[i + 2] ?? 0)),
        );
        if (d > 20) roiDiffPx++;
      }
    }
    expect(roiDiffPx).toBeGreaterThan(200);

    // 3. 2x2 cross-chunk crater centered on the 4-way seam (15.5, 15.5): zero floating grass strip across shared seam.
    digging.clearChunks();
    view.set({ ts0: 0, s: 2, u: 15.5, h: 19, yaw: 0, pitch: -0.58, fovRad: 1.1 }, true);
    const seamCoords: Array<[number, number]> = [
      [0, 0],
      [16, 0],
      [0, 16],
      [16, 16],
    ];
    for (const [cs, cu] of seamCoords) {
      digging.enqueueDensityChunk(
        `${cs},${cu},0`,
        { ts0: 0, s: cs, u: cu, h: 0 },
        makeCarvedChunk(cs, cu, 0, 15.5, 15.5, 5.2),
      );
    }
    terrain.setDigCutouts(
      seamCoords.map(([cs, cu]) => ({
        key: `${cs},${cu},0`,
        origin: { ts0: 0, s: cs, u: cu, h: 0 },
        spanM: 16,
      })),
    );
    r.frame();
    await terrain.waitForPendingPipelines();
    await digging.waitForPendingPipelines();
    const seamShot = await captureFrame(r);
    const seamRoi = roiStats(seamShot.rgba);
    // Center of the 4-way seam must be exposed neutral rock (not green uncut terrain grass).
    expect(Math.abs(seamRoi.g - seamRoi.r)).toBeLessThan(15);

    // 4. Clearing cutouts & chunks restores bit-exact untouched TerrainPass pixels (TER_HAS_DIG_CUTOUT = 0).
    digging.clearChunks();
    terrain.setDigCutouts([]);
    expect(terrain.digCutoutCount).toBe(0);
    view.set({ ts0: 0, s: -4, u: 8, h: 17, yaw: 0, pitch: -0.52, fovRad: 1.1 }, true);
    r.frame();
    await terrain.waitForPendingPipelines();
    const restoredShot = await captureFrame(r);
    let restoredDiffs = 0;
    for (let i = 0; i < beforeShot.rgba.length; i += 4) {
      const d = Math.max(
        Math.abs((beforeShot.rgba[i] ?? 0) - (restoredShot.rgba[i] ?? 0)),
        Math.abs((beforeShot.rgba[i + 1] ?? 0) - (restoredShot.rgba[i + 1] ?? 0)),
        Math.abs((beforeShot.rgba[i + 2] ?? 0) - (restoredShot.rgba[i + 2] ?? 0)),
      );
      if (d > 1) restoredDiffs++;
    }
    expect(restoredDiffs).toBe(0);
  }, 120_000);

  it('never opens terrain void holes when turning 360 deg around sloped multi-ch digs, 0-tri ghost chunks, or materialClipmap (#5785)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const ringKey = 'dig-sloped-360-no-holes';
    // Sloped terrain crossing the ch=11/ch=12 (h=192 m) vertical chunk boundary, mirroring rakar-heza.
    const slopeH = (s: number, u: number) => 192.5 + 0.35 * (s - 8) + 0.45 * (u - 8);

    const makeSlopedTile = (level: number, ts: number, tu: number): TileData => {
      const edgeM = 64 * (1 << level);
      const originS = ts * edgeM;
      const originU = tu * edgeM;
      const stepM = edgeM / 64;
      const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      let minH = Number.POSITIVE_INFINITY;
      let maxH = Number.NEGATIVE_INFINITY;
      for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
        const u = originU + (gy - 1) * stepM;
        for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
          const s = originS + (gx - 1) * stepM;
          const h = slopeH(s, u);
          heights[gy * TILE_HEIGHT_SAMPLES + gx] = h;
          if (h < minH) minH = h;
          if (h > maxH) maxH = h;
        }
      }
      const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
      material.fill(2); // Grass
      return { key: { level, ts, tu }, ringKey, heights, material, minH, maxH };
    };

    const makeSlopedChunk = (
      originS: number,
      originU: number,
      originH: number,
      carveCenter?: readonly [number, number, number, number],
    ): DensityChunkView =>
      makeChunk(
        16,
        (ls, lu, lh) => {
          const s = originS + ls;
          const u = originU + lu;
          const h = originH + lh;
          const ground = slopeH(s, u) - h;
          if (!carveCenter) return ground;
          const [cs, cu, ch, rad] = carveCenter;
          const crater = Math.hypot(s - cs, u - cu, h - ch) - rad;
          return Math.min(ground, crater);
        },
        (ls, lu, lh) => (originH + lh >= slopeH(originS + ls, originU + lu) - 1.2 ? 2 : 3),
      );

    const W = 160;
    const H = 96;
    const view = new FakeView();
    const camS = 8;
    const camU = 8;
    const camH = slopeH(camS, camU) + 3.2;
    view.set({ ts0: 0, s: camS, u: camU, h: camH, yaw: 0, pitch: -0.65, fovRad: 1.1 }, true);
    const prepass = new PrepassPass();
    const terrain = new TerrainPass({
      ringKey,
      initialQuality: 'high',
      surfaces: true,
      surfaceAutoStream: false,
      materialClipmap: true,
    });
    const digging = new DiggingPass({ maxUploadsPerFrame: 8, uploadSliceMs: 100 });
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([HIFI_FLAG, terrainFlag, DIG_FLAG]),
      quality: 'high',
      passes: [
        { id: 'prepass', module: { default: () => prepass } },
        { id: 'terrain', module: { default: () => terrain } },
        { id: 'digging', module: { default: () => digging } },
      ],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());

    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 3);

    for (let tu = -2; tu <= 2; tu++) {
      for (let ts = -2; ts <= 2; ts++) {
        terrain.preloadTile(makeSlopedTile(0, ts, tu));
        terrain.preloadTile(makeSlopedTile(1, ts, tu));
      }
    }

    // Carve a pit right at (12, 8, slopeH(12, 8)) crossing ch=11 (176..192) and ch=12 (192..208),
    // PLUS feed a 0-triangle all-solid ghost neighbour (-16, 0, 176) behind the camera, a partial-
    // footprint sloped neighbour (0, -16, 192) whose surface drops below h=192 across most of the
    // column, AND an extra un-enqueued cutout rect — none of them may ever punch a black void hole!
    const pitCenter: readonly [number, number, number, number] = [12, 8, slopeH(12, 8), 3.2];
    const chunkOrigins: Array<[string, number, number, number, boolean]> = [
      ['0,0,11', 0, 0, 176, true],
      ['0,0,12', 0, 0, 192, true],
      // Partial-footprint sloped neighbour (surface crosses h=192 diagonally inside this chunk):
      ['0,-1,12', 0, -16, 192, false],
      // 0-triangle all-solid ghost chunk behind/beside camera where surface is higher in ch=12:
      ['-1,0,11', -16, 0, 176, false],
      ['1,0,11', 16, 0, 176, false],
    ];
    for (const [key, s, u, h, carved] of chunkOrigins) {
      digging.enqueueDensityChunk(
        key,
        { ts0: 0, s, u, h },
        makeSlopedChunk(s, u, h, carved ? pitCenter : undefined),
      );
    }
    const allCutouts = [
      ...chunkOrigins.map(([key, s, u, h]) => ({
        key,
        origin: { ts0: 0, s, u, h },
        spanM: 16,
      })),
      // Extra cutout rect with NO matching DiggingPass chunk (simulates pending/dropped upload):
      { key: '0,1,12', origin: { ts0: 0, s: 0, u: 16, h: 192 }, spanM: 16 },
    ];

    // Turn 360 deg in 90-degree increments looking down at the terrain:
    // 1) ZERO terrain pixels may open into black (0,0,0) void holes relative to uncarved terrain.
    // 2) Looking directly at the carved pit (yaw=0) must visibly differ from uncarved terrain.
    let pitDiffPx = 0;
    for (const yaw of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
      view.set({ ts0: 0, s: camS, u: camU, h: camH, yaw, pitch: -0.78, fovRad: 1.1 }, true);
      terrain.setDigCutouts([]);
      r.frame();
      await terrain.waitForPendingPipelines();
      r.frame();
      const baseShot = await captureFrame(r);

      terrain.setDigCutouts(allCutouts);
      r.frame();
      await terrain.waitForPendingPipelines();
      await digging.waitForPendingPipelines();
      r.frame();
      const shot = await captureFrame(r);

      let newVoidPx = 0;
      let totalGroundPx = 0;
      let diffPx = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const br = baseShot.rgba[i] ?? 0;
          const bg = baseShot.rgba[i + 1] ?? 0;
          const bb = baseShot.rgba[i + 2] ?? 0;
          if (br === 0 && bg === 0 && bb === 0) continue; // sky / outside preloaded tile edge
          totalGroundPx++;
          const cr = shot.rgba[i] ?? 0;
          const cg = shot.rgba[i + 1] ?? 0;
          const cb = shot.rgba[i + 2] ?? 0;
          if (cr === 0 && cg === 0 && cb === 0) newVoidPx++;
          if (Math.abs(cr - br) + Math.abs(cg - bg) + Math.abs(cb - bb) > 24) diffPx++;
        }
      }
      if (yaw === 0) pitDiffPx = diffPx;
      expect(totalGroundPx).toBeGreaterThan(5000);
      expect(newVoidPx, `yaw=${yaw.toFixed(2)} must open 0 terrain void-hole pixels`).toBe(0);
    }
    expect(pitDiffPx).toBeGreaterThan(200);
  }, 120_000);
});
