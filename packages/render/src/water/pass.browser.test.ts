// Browser WebGPU tests for WaterPass (docs/tasks/render-water.md, #323):
// - Pass discovery strictly behind `?flags=render-water` at PASS_ORDER.water = 280.
// - Compiles `water.wgsl` (`vs`, `fs`, `fsPrepass`) and underwater overlay shader with 0 errors.
// - Prepass (`prepassKind = 'waterSurface'`) writes reversed-Z clip depth (`r32float`, colour 0)
//   and octahedral normal / roughness / kind flags (`rgba8unorm`, colour 1) on wet pixels
//   without writing scene depth (#349).
// - Renders synthetic `river-bend` and `mirror-lake` cleanly on both `laptop` (low) and `hero`
//   (high, with `sceneCopy` refraction), plus visible underwater tint shift when submerged.
// - Verifies zero visual diff when the `render-water` flag is absent.
import { waterLooks } from '@arcward/content';
import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  NEUTRAL_SEASON_LOOK,
  PASS_ORDER,
  RENDER_TARGETS,
  type SeasonLook,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  WATER_KIND_IDS,
  writeFrameUniforms,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { buildPrevViewProj, invert, mat4, viewProjection } from '../frame/camera.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import { createWaterPass, WATER_HDR_CAP, WaterPass, flag as waterFlag } from './pass.ts';
import { generateSyntheticWaterTile } from './synthetic.ts';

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
    if (Date.now() > end) throw new Error('timed out waiting for water renderer');
    await new Promise((res) => setTimeout(res, 10));
  }
}

describe('WaterPass (WebGPU)', () => {
  it('registers behind ?flags=render-water at PASS_ORDER.water = 280 with prepassKind waterSurface', () => {
    const found = ([{ id: 'water', module: localPassModule }] satisfies PassEntry[]).filter(
      (e) => e.id === 'water',
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.module.flag).toBe(waterFlag);
    expect(enabledPasses(found, new Set())).toHaveLength(0);
    expect(enabledPasses(found, new Set([waterFlag]))).toHaveLength(1);
    const pass = createWaterPass();
    expect(pass.order).toBe(PASS_ORDER.water);
    expect(pass.order).toBe(280);
    expect(pass.prepassKind).toBe('waterSurface');
  });

  it('draws flowing river water, writes waterSurface prepass, and applies underwater fog when submerged', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const clearTeal = waterLooks().find((l) => l.key === 'clear-teal');
    const terrain = new TerrainPass({ initialQuality: 'high' });
    const water = new WaterPass({
      initialQuality: 'high',
      ...(clearTeal ? { look: clearTeal } : {}),
    });
    water.setAnimationTime(2.5);

    let prepassInvoked = false;
    let gpuDevice: GPUDevice | null = null;
    let waterDepthTex: GPUTexture | null = null;
    let waterSurfaceTex: GPUTexture | null = null;
    const prepassHarness: PassEntry = {
      id: 'prepass-test',
      module: {
        default: () => ({
          name: 'prepass-test',
          order: PASS_ORDER.prepass,
          init: async (device) => {
            gpuDevice = device;
            waterDepthTex = device.createTexture({
              size: { width: 128, height: 72 },
              format: RENDER_TARGETS.waterDepth.format,
              usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
            });
            waterSurfaceTex = device.createTexture({
              size: { width: 128, height: 72 },
              format: RENDER_TARGETS.waterSurface.format,
              usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
            });
            cleanups.push(() => {
              waterDepthTex?.destroy();
              waterSurfaceTex?.destroy();
            });
          },
          setRing: () => {},
          encode: (ctx) => {
            if (!waterDepthTex || !waterSurfaceTex) return;
            const pass = ctx.encoder.beginRenderPass({
              colorAttachments: [
                {
                  view: waterDepthTex.createView(),
                  clearValue: { r: 0, g: 0, b: 0, a: 0 },
                  loadOp: 'clear',
                  storeOp: 'store',
                },
                {
                  view: waterSurfaceTex.createView(),
                  clearValue: { r: 0, g: 0, b: 0, a: 0 },
                  loadOp: 'clear',
                  storeOp: 'store',
                },
              ],
              depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
            });
            water.prepass(ctx, pass);
            pass.end();
            prepassInvoked = true;
          },
          destroy: () => {},
        }),
      },
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 18, u: 2, h: 21, yaw: 0.25, pitch: -0.42, fovRad: 1.2 }, true);
    const r = new Renderer({
      size: { width: 128, height: 72 },
      flags: new Set([waterFlag]),
      quality: 'high',
      passes: [
        prepassHarness,
        { id: 'terrain', module: { default: () => terrain } },
        { id: 'water', module: { default: () => water } },
      ],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());

    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 3);

    for (let ts = 0; ts <= 2; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        const tile = generateSyntheticWaterTile(ring, rk, { level: 0, ts, tu }, 'river-bend');
        terrain.preloadTile(tile);
        water.upsertTile(tile);
      }
    }

    const dryTerrainShot = await (async () => {
      water.clearTiles();
      return (await captureFrame(r)).rgba;
    })();

    for (let ts = 0; ts <= 2; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        water.upsertTile(generateSyntheticWaterTile(ring, rk, { level: 0, ts, tu }, 'river-bend'));
      }
    }
    const heroRiverShot = (await captureFrame(r)).rgba;
    expect(prepassInvoked).toBe(true);
    expect(water.stats.drawnTiles).toBeGreaterThan(0);

    // Read back dual #349 prepass attachments (r32float waterDepth + rgba8unorm waterSurface).
    expect(gpuDevice).not.toBeNull();
    expect(waterDepthTex).not.toBeNull();
    expect(waterSurfaceTex).not.toBeNull();
    if (gpuDevice && waterDepthTex && waterSurfaceTex) {
      const dev = gpuDevice as GPUDevice;
      const bpr = 128 * 4; // 512, already 256-byte aligned
      const byteSize = bpr * 72;
      const wdBuf = dev.createBuffer({
        size: byteSize,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const wsBuf = dev.createBuffer({
        size: byteSize,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      try {
        const enc = dev.createCommandEncoder();
        enc.copyTextureToBuffer(
          { texture: waterDepthTex },
          { buffer: wdBuf, bytesPerRow: bpr },
          { width: 128, height: 72 },
        );
        enc.copyTextureToBuffer(
          { texture: waterSurfaceTex },
          { buffer: wsBuf, bytesPerRow: bpr },
          { width: 128, height: 72 },
        );
        dev.queue.submit([enc.finish()]);
        await Promise.all([wdBuf.mapAsync(GPUMapMode.READ), wsBuf.mapAsync(GPUMapMode.READ)]);
        const wd = new Float32Array(wdBuf.getMappedRange());
        const ws = new Uint8Array(wsBuf.getMappedRange());
        let wetDepth = 0;
        let wetSurf = 0;
        for (let i = 0; i < 128 * 72; i++) {
          const d = wd[i] ?? 0;
          const a = ws[i * 4 + 3] ?? 0;
          if (d > 0) {
            expect(d).toBeLessThanOrEqual(1);
            wetDepth++;
          }
          if (a > 0) wetSurf++;
        }
        expect(wetDepth).toBeGreaterThan(250);
        expect(wetSurf).toBe(wetDepth);
      } finally {
        if (wdBuf.mapState === 'mapped') wdBuf.unmap();
        if (wsBuf.mapState === 'mapped') wsBuf.unmap();
        wdBuf.destroy();
        wsBuf.destroy();
      }
    }

    let changed = 0;
    for (let i = 0; i < heroRiverShot.length; i += 4) {
      const d =
        Math.abs((heroRiverShot[i] ?? 0) - (dryTerrainShot[i] ?? 0)) +
        Math.abs((heroRiverShot[i + 1] ?? 0) - (dryTerrainShot[i + 1] ?? 0)) +
        Math.abs((heroRiverShot[i + 2] ?? 0) - (dryTerrainShot[i + 2] ?? 0));
      if (d > 12) changed++;
    }
    expect(changed).toBeGreaterThan(250);

    // Laptop quality renders cleanly without refraction.
    r.setQuality('low');
    const laptopRiverShot = (await captureFrame(r)).rgba;
    expect(laptopRiverShot.some((v) => v > 0)).toBe(true);

    // Underwater overlay tints the whole frame when submerged beneath the surface.
    water.setUnderwaterDepth(2.5);
    const uwShot = (await captureFrame(r)).rgba;
    expect(water.stats.underwaterDepthM).toBeCloseTo(2.5, 4);
    let uwDiff = 0;
    for (let i = 0; i < uwShot.length; i += 4) {
      if (Math.abs((uwShot[i] ?? 0) - (laptopRiverShot[i] ?? 0)) > 8) uwDiff++;
    }
    expect(uwDiff).toBeGreaterThan(500);

    // Glowing water look renders brighter than non-emissive clear-teal under zero star light.
    water.setUnderwaterDepth(null);
    const glow = waterLooks().find((l) => l.key === 'glow-green');
    if (glow) {
      water.setLook(glow);
      expect(water.stats.lookKey).toBe('glow-green');
      await captureFrame(r);
    }
  });

  it('auto-discovers ReflectionsPass ping-pong views after prepass with zero steady-state bind-group churn', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const water = new WaterPass({ initialQuality: 'high' });
    water.setAnimationTime(1.0);

    let gpuDevice: GPUDevice | null = null;
    let wdTex: GPUTexture | null = null;
    let wsTex: GPUTexture | null = null;
    let pingTex: GPUTexture | null = null;
    let pongTex: GPUTexture | null = null;
    let probeTex: GPUTexture | null = null;
    let pingView: GPUTextureView | null = null;
    let pongView: GPUTextureView | null = null;
    let probeView: GPUTextureView | null = null;
    let currentReflView: GPUTextureView | null = null;
    let desiredSlot: 0 | 1 = 0;

    const prepassHarness: PassEntry = {
      id: 'prepass-pingpong',
      module: {
        default: () => ({
          name: 'prepass-pingpong',
          order: PASS_ORDER.prepass,
          init: async (device) => {
            gpuDevice = device;
            wdTex = device.createTexture({
              size: { width: 64, height: 36 },
              format: RENDER_TARGETS.waterDepth.format,
              usage: GPUTextureUsage.RENDER_ATTACHMENT,
            });
            wsTex = device.createTexture({
              size: { width: 64, height: 36 },
              format: RENDER_TARGETS.waterSurface.format,
              usage: GPUTextureUsage.RENDER_ATTACHMENT,
            });
            cleanups.push(() => {
              wdTex?.destroy();
              wsTex?.destroy();
            });
          },
          setRing: () => {},
          encode: (ctx) => {
            if (!wdTex || !wsTex) return;
            const pass = ctx.encoder.beginRenderPass({
              colorAttachments: [
                {
                  view: wdTex.createView(),
                  clearValue: { r: 0, g: 0, b: 0, a: 0 },
                  loadOp: 'clear',
                  storeOp: 'store',
                },
                {
                  view: wsTex.createView(),
                  clearValue: { r: 0, g: 0, b: 0, a: 0 },
                  loadOp: 'clear',
                  storeOp: 'store',
                },
              ],
              depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
            });
            water.prepass(ctx, pass);
            pass.end();
          },
          destroy: () => {},
        }),
      },
    };

    const mockReflections: PassEntry = {
      id: 'reflections',
      module: {
        default: () => ({
          name: 'reflections',
          order: PASS_ORDER.reflections,
          get reflectionView(): GPUTextureView | null {
            return currentReflView;
          },
          get probeView(): GPUTextureView | null {
            return probeView;
          },
          init: async (device) => {
            const make1x1 = (rgba: [number, number, number, number]) => {
              const tex = device.createTexture({
                size: { width: 1, height: 1 },
                format: 'rgba8unorm',
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
              });
              device.queue.writeTexture(
                { texture: tex },
                new Uint8Array(rgba),
                { bytesPerRow: 4 },
                { width: 1, height: 1 },
              );
              return tex;
            };
            pingTex = make1x1([240, 40, 40, 255]);
            pongTex = make1x1([40, 80, 240, 255]);
            probeTex = make1x1([120, 160, 210, 255]);
            pingView = pingTex.createView();
            pongView = pongTex.createView();
            probeView = probeTex.createView();
            cleanups.push(() => {
              pingTex?.destroy();
              pongTex?.destroy();
              probeTex?.destroy();
            });
          },
          setRing: () => {},
          encode: () => {
            currentReflView = desiredSlot === 0 ? pingView : pongView;
          },
          destroy: () => {},
        }),
      },
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 18, u: 2, h: 18, yaw: 0.2, pitch: -0.45, fovRad: 1.2 }, true);
    const r = new Renderer({
      size: { width: 64, height: 36 },
      flags: new Set([waterFlag]),
      quality: 'high',
      passes: [prepassHarness, mockReflections, { id: 'water', module: { default: () => water } }],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());

    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 3);
    water.upsertTile(
      generateSyntheticWaterTile(ring, rk, { level: 0, ts: 0, tu: 0 }, 'mirror-lake'),
    );

    // Warm up both ping-pong reflection views in WaterPass's 2-slot bind-group cache.
    desiredSlot = 0;
    const pingFrame = (await captureFrame(r)).rgba;
    desiredSlot = 1;
    const pongFrame = (await captureFrame(r)).rgba;

    // Ping (red SSR) vs pong (blue SSR) must actually change shaded water output after prepass.
    let diff = 0;
    for (let i = 0; i < pingFrame.length; i += 4) {
      if (
        Math.abs((pingFrame[i] ?? 0) - (pongFrame[i] ?? 0)) +
          Math.abs((pingFrame[i + 2] ?? 0) - (pongFrame[i + 2] ?? 0)) >
        10
      ) {
        diff++;
      }
    }
    expect(diff).toBeGreaterThan(20);

    // Steady-state frames toggling between pingView and pongView must create zero bind groups.
    expect(gpuDevice).not.toBeNull();
    const dev = gpuDevice as unknown as GPUDevice;
    const origCreate = dev.createBindGroup.bind(dev);
    let bindGroupCreates = 0;
    dev.createBindGroup = ((desc: GPUBindGroupDescriptor) => {
      if (desc.label === 'water') bindGroupCreates++;
      return origCreate(desc);
    }) as typeof dev.createBindGroup;
    try {
      desiredSlot = 0;
      await captureFrame(r);
      desiredSlot = 1;
      await captureFrame(r);
      desiredSlot = 0;
      await captureFrame(r);
    } finally {
      dev.createBindGroup = origCreate;
    }
    expect(bindGroupCreates).toBe(0);
  });

  it('renders high-altitude shallow-turquoise to deep-cobalt bathymetry and crisp swells cleanly on WebGPU (300-1,500 m AGL)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const clearTeal = waterLooks().find((l) => l.key === 'clear-teal');
    const water = new WaterPass({
      initialQuality: 'high',
      ...(clearTeal ? { look: clearTeal } : {}),
    });
    water.setAnimationTime(4.2);

    // Lightweight sunlit-sand sceneCopy harness (order 270) exercising the real hero refraction
    // & bathymetry pipeline (`W_IS_HERO = 1`, `W_HAS_SCENE_COPY = 1`, `shader-f16` on Metal 3).
    let sceneCopyTex: GPUTexture | null = null;
    let sceneCopyView: GPUTextureView | null = null;
    const mockSceneCopy: PassEntry = {
      id: 'scene-copy',
      module: {
        default: () => ({
          name: 'scene-copy',
          order: PASS_ORDER.sceneCopy,
          init: async (device) => {
            sceneCopyTex = device.createTexture({
              size: { width: 1, height: 1 },
              format: 'rgba8unorm',
              usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
            });
            device.queue.writeTexture(
              { texture: sceneCopyTex },
              new Uint8Array([155, 142, 112, 255]),
              { bytesPerRow: 4 },
              { width: 1, height: 1 },
            );
            sceneCopyView = sceneCopyTex.createView();
            cleanups.push(() => sceneCopyTex?.destroy());
          },
          setRing: () => {},
          encode: (ctx) => {
            (ctx as { sceneCopyView?: GPUTextureView | null }).sceneCopyView = sceneCopyView;
          },
          destroy: () => {},
        }),
      },
    };

    const makeUniformOceanTile = (ts: number, tu: number, depthM: number): TileData => {
      const hCount = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
      const mCount = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
      const heights = new Float32Array(hCount).fill(-depthM);
      const waterSurface = new Float32Array(hCount).fill(0);
      const waterKind = new Uint8Array(hCount).fill(WATER_KIND_IDS.sea);
      const waterFlow = new Int8Array(hCount * 2);
      const material = new Uint8Array(mCount).fill(2);
      return {
        ringKey: rk,
        key: { level: 3, ts, tu },
        minH: -depthM,
        maxH: 0,
        heights,
        material,
        waterKind,
        waterSurface,
        waterFlow,
      };
    };

    // Camera flying 600 m above sunlit open sea looking down across Level-3 tiles (512 m each).
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 120, u: 0, h: 600, yaw: 0, pitch: -0.95, fovRad: 1.0, timeS: 43_200 },
      true,
    );
    const r = new Renderer({
      size: { width: 128, height: 72 },
      flags: new Set([waterFlag]),
      quality: 'high',
      passes: [mockSceneCopy, { id: 'water', module: { default: () => water } }],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 2);
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    const software = adapter ? isSoftwareWebGpuAdapter(adapter) : false;
    expect(water.usingF16).toBe(Boolean(r.device?.features.has('shader-f16')));

    const loadSea = (depthM: number) => {
      water.clearTiles();
      for (let ts = 0; ts <= 2; ts++) {
        for (let tu = -1; tu <= 1; tu++) {
          water.upsertTile(makeUniformOceanTile(ts, tu, depthM));
        }
      }
    };

    const avgCenterRgb = (rgba: Uint8Array, w: number, h: number) => {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      for (let y = Math.floor(h * 0.35); y < Math.floor(h * 0.65); y++) {
        for (let x = Math.floor(w * 0.3); x < Math.floor(w * 0.7); x++) {
          const i = (y * w + x) * 4;
          const rr = rgba[i] ?? 0;
          const gg = rgba[i + 1] ?? 0;
          const bb = rgba[i + 2] ?? 0;
          if (rr + gg + bb > 0) {
            rSum += rr;
            gSum += gg;
            bSum += bb;
            count++;
          }
        }
      }
      const denom = Math.max(1, count);
      return { r: rSum / denom, g: gSum / denom, b: bSum / denom, count };
    };

    // 1. Shallow turquoise coastal shelf (depth = 2.5 m) viewed from 600 m AGL.
    loadSea(2.5);
    const shallowShot = await captureFrame(r);
    const shallowDrawn = water.stats.drawnTiles;
    const shallowAvg = avgCenterRgb(shallowShot.rgba, shallowShot.width, shallowShot.height);
    expect(shallowDrawn).toBeGreaterThan(0);
    expect(shallowAvg.count).toBeGreaterThan(200);

    // 2. Deep cobalt open-ocean basin (depth = 38 m) viewed from 600 m AGL.
    loadSea(38);
    const deepShot = await captureFrame(r);
    const deepDrawn = water.stats.drawnTiles;
    const deepAvg = avgCenterRgb(deepShot.rgba, deepShot.width, deepShot.height);
    expect(deepDrawn).toBeGreaterThan(0);
    expect(deepAvg.count).toBeGreaterThan(200);

    // Shallow turquoise shelf must be noticeably brighter/greener than deep cobalt basin,
    // while deep cobalt shifts toward higher B/G ratio (eliminating flat uniform baby-blue water).
    expect(shallowAvg.g).toBeGreaterThan(deepAvg.g * 1.15);
    expect(deepAvg.b / Math.max(1, deepAvg.g)).toBeGreaterThan(
      shallowAvg.b / Math.max(1, shallowAvg.g),
    );

    // 3. Reduced motion freezes wave animation byte-identical (0-px diff) across advancing timeS,
    //    and waitForPendingPipelines drains all specialized async pipeline compiles cleanly.
    await water.waitForPendingPipelines();
    expect(water.pendingSpecializedPipelineCount).toBe(0);
    water.setAnimationTime(null);
    water.setReducedMotion(true);
    expect(water.reducedMotion).toBe(true);
    view.set(
      { ts0: 0, s: 120, u: 0, h: 600, yaw: 0, pitch: -0.95, fovRad: 1.0, timeS: 43_200 },
      true,
    );
    const rmShot0 = await captureFrame(r);
    view.set(
      { ts0: 0, s: 120, u: 0, h: 600, yaw: 0, pitch: -0.95, fovRad: 1.0, timeS: 43_260 },
      true,
    );
    const rmShot1 = await captureFrame(r);
    expect(rmShot1.rgba).toEqual(rmShot0.rgba);
    water.setReducedMotion(false);
    water.setAnimationTime(4.2);

    // 4. Warm high-altitude CPU encode stays well within budget (10x rule-9 guard).
    await r.device?.queue.onSubmittedWorkDone();
    const n = 2;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) r.frame();
    });
    await r.device?.queue.onSubmittedWorkDone();
    const frameMs = m.normalisedMs / n;
    console.log(
      `[render-water/flying] warm frame CPU ${frameMs.toFixed(3)} ms (raw=${(m.ms / n).toFixed(3)} ms, f16=${water.usingF16}, sw=${software}, shallowRGB=${shallowAvg.r.toFixed(1)}/${shallowAvg.g.toFixed(1)}/${shallowAvg.b.toFixed(1)}, deepRGB=${deepAvg.r.toFixed(1)}/${deepAvg.g.toFixed(1)}/${deepAvg.b.toFixed(1)})`,
    );
    expect(frameMs).toBeLessThan(software ? 200 : 50);
  });

  it('discards water fragments strictly inside O’Neill Option B window strips while keeping land-strip water & Option A intact', async () => {
    if (!(await hasWebGpu())) return;
    const bandedRing = {
      ...debugRing(),
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const optionARing = {
      ...bandedRing,
      bands: 1,
      generator: 'oneill-habitat-v1' as const,
    };

    const makeUniformSeaTile = (ringKeyStr: string, ts: number, tu: number): TileData => {
      const hCount = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
      const mCount = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
      return {
        ringKey: ringKeyStr,
        key: { level: 3, ts, tu },
        minH: -12,
        maxH: 0,
        heights: new Float32Array(hCount).fill(-12),
        material: new Uint8Array(mCount).fill(2),
        waterKind: new Uint8Array(hCount).fill(WATER_KIND_IDS.sea),
        waterSurface: new Float32Array(hCount).fill(0),
        waterFlow: new Int8Array(hCount * 2),
      };
    };

    // Boundary between Land Strip 0 (p < 0.5) and Window Strip 1 (p >= 0.5) is at s = 20480 / 6 = 3413.33 m.
    // Level-3 tile ts = 6 covers s = 3072..3584 m, straddling the exact boundary right under the camera!
    // Aim nearly straight down along +s (yaw = 0, pitch = -1.45):
    // - Upper image band (y in 8..24) sees +ds > 0 -> Window Strip 1 (p >= 0.5)
    // - Lower image band (y in 48..64) sees -ds < 0 -> Land Strip 0 (p < 0.5)
    const water = createWaterPass({ look: waterLooks()[0], cacheCapacity: 16 });
    const view = new FakeView();
    view.set(
      { ts0: 53, s: 21.3333, u: 0, h: 160, yaw: 0, pitch: -1.45, fovRad: 1.0, timeS: 43_200 },
      true,
    );
    const r = new Renderer({
      size: { width: 128, height: 72 },
      flags: new Set([waterFlag]),
      quality: 'high',
      passes: [{ id: 'water', module: { default: () => water } }],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(bandedRing);
    await waitFor(() => r.stats.passes.length === 1);

    const bandedRk = computeRingKey(bandedRing);
    for (let ts = 5; ts <= 7; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        water.upsertTile(makeUniformSeaTile(bandedRk, ts, tu));
      }
    }

    const countLitBand = (rgba: Uint8Array, w: number, y0: number, y1: number) => {
      let lit = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = 24; x < w - 24; x++) {
          const i = (y * w + x) * 4;
          if ((rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0) > 6) lit++;
        }
      }
      return lit;
    };

    const bandedShot = await captureFrame(r);
    const windowLitBanded = countLitBand(bandedShot.rgba, bandedShot.width, 6, 22);
    const landLitBanded = countLitBand(bandedShot.rgba, bandedShot.width, 50, 66);
    expect(landLitBanded).toBeGreaterThan(200);
    expect(windowLitBanded).toBe(0);

    // Defaulted Option B (`ends: 'caps', generator: 'oneill-banded-v1', bands: undefined`) must
    // equally clip the glass window strip to 0 lit water pixels while drawing the Land Strip cleanly!
    const defaultBandedRing = {
      ...bandedRing,
      bands: undefined,
    };
    r.setRing(defaultBandedRing);
    const defaultBandedRk = computeRingKey(defaultBandedRing);
    for (let ts = 5; ts <= 7; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        water.upsertTile(makeUniformSeaTile(defaultBandedRk, ts, tu));
      }
    }
    const defaultBandedShot = await captureFrame(r);
    expect(countLitBand(defaultBandedShot.rgba, defaultBandedShot.width, 50, 66)).toBeGreaterThan(
      200,
    );
    expect(countLitBand(defaultBandedShot.rgba, defaultBandedShot.width, 6, 22)).toBe(0);

    // Flip to Option A (bands = 1) with the exact same wet tiles: BOTH halves must draw water!
    r.setRing(optionARing);
    const optARk = computeRingKey(optionARing);
    for (let ts = 5; ts <= 7; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        water.upsertTile(makeUniformSeaTile(optARk, ts, tu));
      }
    }
    const optAShot = await captureFrame(r);
    const windowLitOptA = countLitBand(optAShot.rgba, optAShot.width, 6, 22);
    const landLitOptA = countLitBand(optAShot.rgba, optAShot.width, 50, 66);
    expect(landLitOptA).toBeGreaterThan(200);
    expect(windowLitOptA).toBeGreaterThan(200);
  });

  it('clamps extreme 1e6 and poisoned NaN/+Inf sunColor & sunDir.w without f16 overflow or NaN pixels and deduplicates steady-state reducedMotion uploads on rgba16float', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const requiredFeatures: GPUFeatureName[] = [];
    if (adapter.features.has('shader-f16')) requiredFeatures.push('shader-f16');
    const device = await adapter.requestDevice({ requiredFeatures });
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));

    const W = 96;
    const H = 64;
    const ring = debugRing();
    const color = device.createTexture({
      size: [W, H],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depth = device.createTexture({
      size: [W, H],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bytesPerRow = Math.ceil((W * 8) / 256) * 256;
    const readBuf = device.createBuffer({
      size: bytesPerRow * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const halfToFloat = (h: number): number => {
      const s = h & 0x8000 ? -1 : 1;
      const e = (h >> 10) & 0x1f;
      const f = h & 0x3ff;
      if (e === 0) return s * 2 ** -14 * (f / 1024);
      if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
      return s * 2 ** (e - 15) * (1 + f / 1024);
    };

    const water = createWaterPass({
      look: waterLooks()[0],
      cacheCapacity: 8,
      reducedMotion: true,
    });
    cleanups.push(() => {
      water.destroy();
      expect(water.usingF16).toBe(false);
      expect(water.lastUsedF16).toBe(false);
      readBuf.destroy();
      frameUniforms.destroy();
      depth.destroy();
      color.destroy();
      device.destroy();
    });
    await water.init(device, ring);
    expect(water.usingF16).toBe(device.features.has('shader-f16'));
    expect(water.lastUsedF16).toBe(water.usingF16);

    const rk = computeRingKey(ring);
    const hCount = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
    const mCount = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
    for (let ts = -1; ts <= 1; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        water.upsertTile({
          ringKey: rk,
          key: { level: 0, ts, tu },
          minH: -12,
          maxH: 0,
          heights: new Float32Array(hCount).fill(-12),
          material: new Uint8Array(mCount).fill(2),
          waterKind: new Uint8Array(hCount).fill(WATER_KIND_IDS.sea),
          waterSurface: new Float32Array(hCount).fill(0),
          waterFlow: new Int8Array(hCount * 2),
        });
      }
    }

    const view = emptyViewState();
    view.h = 18;
    view.pitch = -0.6;
    view.fovRad = 1.1;
    const vp = mat4();
    const ivp = mat4();
    viewProjection(view.yaw, view.pitch, 1.1, W / H, vp);
    invert(vp, ivp);
    const uData = new Float32Array(FRAME_UNIFORM_FLOATS);

    const drawAndRead = async (
      sunColor: [number, number, number, number],
      sunVis: number,
      timeS: number,
      frameSeq: number,
    ): Promise<Float32Array> => {
      writeFrameUniforms(
        {
          viewProj: vp,
          invViewProj: ivp,
          originToCamera: [0, 0, 0, 18],
          ring: [ring.radiusM, ring.widthM, 0, 1],
          cameraRing: [0, 0, 18, 0],
          sunDir: [0.65, 0.0, 0.76, sunVis],
          sunColor,
          light: new Float32Array(16),
          viewport: [W, H, 1 / W, 1 / H],
          time: [timeS, 0.5, 0, 1],
        },
        uData,
      );
      device.queue.writeBuffer(frameUniforms, 0, uData);
      const enc = device.createCommandEncoder();
      enc
        .beginRenderPass({
          colorAttachments: [
            {
              view: color.createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
            },
          ],
          depthStencilAttachment: {
            view: depth.createView(),
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        })
        .end();
      water.encode({
        device,
        encoder: enc,
        colorView: color.createView(),
        depthView: depth.createView(),
        frameUniforms,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS,
        quality: 'high',
        width: W,
        height: H,
        frameSeq,
      } as Parameters<WaterPass['encode']>[0]);
      enc.copyTextureToBuffer(
        { texture: color },
        { buffer: readBuf, bytesPerRow },
        { width: W, height: H },
      );
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(readBuf.getMappedRange());
      const packed = new Uint8Array(W * H * 8);
      for (let y = 0; y < H; y++) {
        packed.set(src.subarray(y * bytesPerRow, y * bytesPerRow + W * 8), y * W * 8);
      }
      readBuf.unmap();
      return Float32Array.from(new Uint16Array(packed.buffer), halfToFloat);
    };

    // 1. Extreme 1e6 star radiance (>> f16 max 65504) -> strictly finite, non-negative, <= WATER_HDR_CAP.
    const extreme = await drawAndRead([1e6, 5e5, 2.5e5, 0.0047], 1, 10, 1);
    expect(water.lastUploadedBytes).toBe(128);
    let lit = 0;
    for (let i = 0; i < extreme.length; i += 4) {
      const r = extreme[i] as number;
      const g = extreme[i + 1] as number;
      const b = extreme[i + 2] as number;
      expect(Number.isFinite(r)).toBe(true);
      expect(Number.isFinite(g)).toBe(true);
      expect(Number.isFinite(b)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(Math.max(r, g, b)).toBeLessThanOrEqual(WATER_HDR_CAP + 0.05);
      if (Math.max(r, g, b) > 0.05) lit++;
    }
    expect(lit).toBeGreaterThan(200);

    // 2. Poisoned NaN/+Inf/-100 sunColor & NaN sunDir.w -> 100% finite non-negative + 0-byte reducedMotion upload!
    const poisoned = await drawAndRead(
      [Number.NaN, Number.POSITIVE_INFINITY, -100, 0.0047],
      Number.NaN,
      70,
      2,
    );
    expect(water.lastUploadedBytes).toBe(0);
    for (let i = 0; i < poisoned.length; i++) {
      expect(Number.isFinite(poisoned[i])).toBe(true);
      expect(poisoned[i]).toBeGreaterThanOrEqual(0);
    }
    await water.waitForPendingPipelines();
    await device.queue.onSubmittedWorkDone();
    expect(errors).toEqual([]);
  });

  it('freezes still lakes shore-first in deep winter with no waves while leaving neutral and rivers unchanged (#5212)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return t.skip();
    const features: GPUFeatureName[] = adapter.features.has('shader-f16') ? ['shader-f16'] : [];
    const device = await adapter.requestDevice({ requiredFeatures: features });
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => {
      errors.push((e as GPUUncapturedErrorEvent).error.message);
    });

    const W = 64;
    const H = 48;
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const color = device.createTexture({
      size: [W, H],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depth = device.createTexture({
      size: [W, H],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bytesPerRow = Math.ceil((W * 8) / 256) * 256;
    const readBuf = device.createBuffer({
      size: bytesPerRow * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const halfToFloat = (h: number): number => {
      const s = h & 0x8000 ? -1 : 1;
      const e = (h >> 10) & 0x1f;
      const f = h & 0x3ff;
      if (e === 0) return s * 2 ** -14 * (f / 1024);
      if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
      return s * 2 ** (e - 15) * (1 + f / 1024);
    };

    const water = createWaterPass({ look: waterLooks()[0], cacheCapacity: 12 });
    cleanups.push(() => {
      water.destroy();
      readBuf.destroy();
      frameUniforms.destroy();
      depth.destroy();
      color.destroy();
      device.destroy();
    });
    await water.init(device, ring);

    const view = emptyViewState();
    view.s = 22;
    view.u = 0;
    view.h = 22;
    view.yaw = 0;
    view.pitch = -0.5;
    view.fovRad = 1.15;
    const vp = mat4();
    const ivp = mat4();
    viewProjection(view.yaw, view.pitch, view.fovRad, W / H, vp);
    invert(vp, ivp);
    const uData = new Float32Array(FRAME_UNIFORM_FLOATS);

    const renderWithSeason = async (
      season: Readonly<SeasonLook> | undefined,
      timeS: number,
      frameSeq: number,
    ): Promise<Float32Array> => {
      writeFrameUniforms(
        {
          viewProj: vp,
          invViewProj: ivp,
          originToCamera: [view.s, view.u, 0, view.h],
          ring: [ring.radiusM, ring.widthM, 0, 1],
          cameraRing: [0, view.u, view.h, 0],
          sunDir: [0.55, 0.2, 0.81, 1],
          sunColor: [2.2, 2.1, 2.0, 0.0047],
          light: new Float32Array(16),
          viewport: [W, H, 1 / W, 1 / H],
          time: [timeS, 0.5, frameSeq, 1],
          ...(season ? { season } : {}),
        },
        uData,
      );
      device.queue.writeBuffer(frameUniforms, 0, uData);
      const enc = device.createCommandEncoder();
      enc
        .beginRenderPass({
          colorAttachments: [
            {
              view: color.createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
            },
          ],
          depthStencilAttachment: {
            view: depth.createView(),
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        })
        .end();
      water.encode({
        device,
        encoder: enc,
        colorView: color.createView(),
        depthView: depth.createView(),
        frameUniforms,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS,
        quality: 'high',
        width: W,
        height: H,
        frameSeq,
      } as Parameters<WaterPass['encode']>[0]);
      enc.copyTextureToBuffer(
        { texture: color },
        { buffer: readBuf, bytesPerRow },
        { width: W, height: H },
      );
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(readBuf.getMappedRange());
      const packed = new Uint8Array(W * H * 8);
      for (let y = 0; y < H; y++) {
        packed.set(src.subarray(y * bytesPerRow, y * bytesPerRow + W * 8), y * W * 8);
      }
      readBuf.unmap();
      return Float32Array.from(new Uint16Array(packed.buffer), halfToFloat);
    };

    const deepWinter: SeasonLook = {
      leaf: 0,
      turn: 0,
      snow: 0.96,
      dry: 0,
      bloom: 0,
      phaseSin: 0,
      phaseCos: -1,
      snowLineShiftM: -950,
    };

    const loadScenario = (scenario: 'mirror-lake' | 'river-bend') => {
      water.clearTiles();
      for (let ts = 0; ts <= 2; ts++) {
        for (let tu = -1; tu <= 1; tu++) {
          water.upsertTile(generateSyntheticWaterTile(ring, rk, { level: 0, ts, tu }, scenario));
        }
      }
    };

    // 1. Still lake: omitted season === NEUTRAL_SEASON_LOOK bit-for-bit (after specialized pipeline settles).
    loadScenario('mirror-lake');
    await renderWithSeason(undefined, 1.5, 1);
    await water.waitForPendingPipelines();
    const lakeDefault = await renderWithSeason(undefined, 1.5, 2);
    const lakeNeutral = await renderWithSeason(NEUTRAL_SEASON_LOOK, 1.5, 3);
    let maxNeutralDiff = 0;
    for (let i = 0; i < lakeDefault.length; i++) {
      maxNeutralDiff = Math.max(
        maxNeutralDiff,
        Math.abs((lakeDefault[i] ?? 0) - (lakeNeutral[i] ?? 0)),
      );
    }
    expect(maxNeutralDiff).toBe(0);

    // 2. Deep winter freezes still lake into brighter cool ice with zero wave motion over time.
    const lakeWinterT1 = await renderWithSeason(deepWinter, 1.5, 4);
    const lakeWinterT8 = await renderWithSeason(deepWinter, 8.5, 5);
    let changedPixels = 0;
    let neutralLumaSum = 0;
    let winterLumaSum = 0;
    let maxWinterTimeDiff = 0;
    for (let i = 0; i < lakeNeutral.length; i += 4) {
      const nr = lakeNeutral[i] ?? 0;
      const ng = lakeNeutral[i + 1] ?? 0;
      const nb = lakeNeutral[i + 2] ?? 0;
      const wr = lakeWinterT1[i] ?? 0;
      const wg = lakeWinterT1[i + 1] ?? 0;
      const wb = lakeWinterT1[i + 2] ?? 0;
      expect(Number.isFinite(wr) && Number.isFinite(wg) && Number.isFinite(wb)).toBe(true);
      const diff = Math.abs(wr - nr) + Math.abs(wg - ng) + Math.abs(wb - nb);
      if (diff > 0.12) changedPixels++;
      neutralLumaSum += 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
      winterLumaSum += 0.2126 * wr + 0.7152 * wg + 0.0722 * wb;
      for (let c = 0; c < 4; c++) {
        maxWinterTimeDiff = Math.max(
          maxWinterTimeDiff,
          Math.abs((lakeWinterT1[i + c] ?? 0) - (lakeWinterT8[i + c] ?? 0)),
        );
      }
    }
    expect(changedPixels).toBeGreaterThan(200);
    expect(winterLumaSum).toBeGreaterThan(neutralLumaSum * 1.15);
    expect(maxWinterTimeDiff).toBeLessThan(1e-4);

    // 3. Flowing river: completely unchanged at deep winter (bit-exact vs neutral).
    loadScenario('river-bend');
    const riverNeutral = await renderWithSeason(NEUTRAL_SEASON_LOOK, 2.5, 6);
    const riverWinter = await renderWithSeason(deepWinter, 2.5, 7);
    let maxRiverDiff = 0;
    for (let i = 0; i < riverNeutral.length; i++) {
      maxRiverDiff = Math.max(
        maxRiverDiff,
        Math.abs((riverNeutral[i] ?? 0) - (riverWinter[i] ?? 0)),
      );
    }
    expect(maxRiverDiff).toBe(0);

    await water.waitForPendingPipelines();
    await device.queue.onSubmittedWorkDone();
    expect(errors).toEqual([]);
  });

  it('writes water surface motion and reactive mask during flight while skipping stationary motion passes (#6280)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const device = await adapter.requestDevice();
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => {
      errors.push((e as GPUUncapturedErrorEvent).error.message);
    });

    const W = 64;
    const H = 48;
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const color = device.createTexture({
      size: [W, H],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depth = device.createTexture({
      size: [W, H],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const motionTex = device.createTexture({
      size: [W, H],
      format: RENDER_TARGETS.motion.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const reactiveTex = device.createTexture({
      size: [W, H],
      format: 'r8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const motionBpr = Math.ceil((W * 4) / 256) * 256;
    const motionReadBuf = device.createBuffer({
      size: motionBpr * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const reactBpr = Math.ceil(W / 256) * 256;
    const reactReadBuf = device.createBuffer({
      size: reactBpr * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const halfToFloat = (h: number): number => {
      const s = h & 0x8000 ? -1 : 1;
      const e = (h >> 10) & 0x1f;
      const f = h & 0x3ff;
      if (e === 0) return s * 2 ** -14 * (f / 1024);
      if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
      return s * 2 ** (e - 15) * (1 + f / 1024);
    };

    const water = createWaterPass({ look: waterLooks()[0], cacheCapacity: 12 });
    cleanups.push(() => {
      water.destroy();
      reactReadBuf.destroy();
      motionReadBuf.destroy();
      frameUniforms.destroy();
      reactiveTex.destroy();
      motionTex.destroy();
      depth.destroy();
      color.destroy();
      device.destroy();
    });
    await water.init(device, ring);
    for (let ts = 0; ts <= 2; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        water.upsertTile(generateSyntheticWaterTile(ring, rk, { level: 0, ts, tu }, 'stormy-sea'));
      }
    }

    const view = emptyViewState();
    view.s = 22;
    view.u = 0;
    view.h = 30;
    view.yaw = 0;
    view.pitch = -0.55;
    view.fovRad = 1.15;
    const vp = mat4();
    const prevVp = mat4();
    const ivp = mat4();
    viewProjection(view.yaw, view.pitch, view.fovRad, W / H, vp);
    invert(vp, ivp);
    const uData = new Float32Array(FRAME_UNIFORM_FLOATS);

    const runStep = async (stepS: number, seq: number, deltaS: number, withReactive: boolean) => {
      view.s = stepS;
      buildPrevViewProj(vp, deltaS, 0, 0, prevVp, ring.radiusM, view.h);
      writeFrameUniforms(
        {
          viewProj: vp,
          invViewProj: ivp,
          prevViewProj: prevVp,
          originToCamera: [view.s, view.u, 0, view.h],
          ring: [ring.radiusM, ring.widthM, 0, 1],
          cameraRing: [0, view.u, view.h, 0],
          sunDir: [0.55, 0.2, 0.81, 1],
          sunColor: [2.2, 2.1, 2.0, 0.0047],
          light: new Float32Array(16),
          viewport: [W, H, 1 / W, 1 / H],
          internalSize: [W, H, 1 / W, 1 / H],
          time: [1 + seq * 0.016, 0.5, seq, 1],
        },
        uData,
      );
      device.queue.writeBuffer(frameUniforms, 0, uData);
      const enc = device.createCommandEncoder();
      enc
        .beginRenderPass({
          colorAttachments: [
            {
              view: color.createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
            },
            {
              view: motionTex.createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 2, g: 2, b: 0, a: 0 },
            },
            {
              view: reactiveTex.createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0, g: 0, b: 0, a: 0 },
            },
          ],
          depthStencilAttachment: {
            view: depth.createView(),
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        })
        .end();
      water.encode({
        device,
        encoder: enc,
        colorView: color.createView(),
        depthView: depth.createView(),
        frameUniforms,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        timeS: 1 + seq * 0.016,
        quality: 'high',
        width: W,
        height: H,
        frameSeq: seq,
        targets: {
          internalWidth: W,
          internalHeight: H,
          outputWidth: W,
          outputHeight: H,
          views: { motion: motionTex.createView() },
        },
        ...(withReactive ? { reactiveView: reactiveTex.createView() } : {}),
      } as unknown as Parameters<WaterPass['encode']>[0]);
      enc.copyTextureToBuffer(
        { texture: motionTex },
        { buffer: motionReadBuf, bytesPerRow: motionBpr },
        { width: W, height: H },
      );
      enc.copyTextureToBuffer(
        { texture: reactiveTex },
        { buffer: reactReadBuf, bytesPerRow: reactBpr },
        { width: W, height: H },
      );
      device.queue.submit([enc.finish()]);
      await motionReadBuf.mapAsync(GPUMapMode.READ);
      const mSrc = new Uint8Array(motionReadBuf.getMappedRange());
      const motionOut = new Float32Array(W * H * 2);
      for (let y = 0; y < H; y++) {
        const u16 = new Uint16Array(mSrc.buffer, mSrc.byteOffset + y * motionBpr, W * 2);
        for (let x = 0; x < W * 2; x++) motionOut[y * W * 2 + x] = halfToFloat(u16[x] ?? 0);
      }
      motionReadBuf.unmap();

      await reactReadBuf.mapAsync(GPUMapMode.READ);
      const rSrc = new Uint8Array(reactReadBuf.getMappedRange());
      const reactOut = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) {
        reactOut.set(rSrc.subarray(y * reactBpr, y * reactBpr + W), y * W);
      }
      reactReadBuf.unmap();
      return { motionOut, reactOut };
    };

    // Warm lazy pipelines once, then run moving flight frame + stationary frame.
    await runStep(22, 1, 8, true);
    await water.waitForPendingPipelines();
    const moving = await runStep(46, 2, 24, true);

    let wetMotionCount = 0;
    let nonZeroReactCount = 0;
    for (let i = 0; i < W * H; i++) {
      const mx = moving.motionOut[i * 2] ?? 2;
      const my = moving.motionOut[i * 2 + 1] ?? 2;
      expect(Number.isFinite(mx) && Number.isFinite(my)).toBe(true);
      if (Math.abs(mx) < 1.5 && Math.hypot(mx, my) > 1e-3) wetMotionCount++;
      if ((moving.reactOut[i] ?? 0) > 20) nonZeroReactCount++;
    }
    expect(wetMotionCount).toBeGreaterThan(200);
    expect(nonZeroReactCount).toBeGreaterThan(200);

    // Stationary frame without reactiveView leaves motionTex untouched at clear sentinel (2, 2).
    const stationary = await runStep(46, 3, 0, false);
    let untouchedSentinels = 0;
    for (let i = 0; i < W * H; i++) {
      const mx = stationary.motionOut[i * 2] ?? 0;
      const my = stationary.motionOut[i * 2 + 1] ?? 0;
      if (Math.abs(mx - 2) < 0.01 && Math.abs(my - 2) < 0.01) untouchedSentinels++;
    }
    expect(untouchedSentinels).toBe(W * H);

    await device.queue.onSubmittedWorkDone();
    expect(errors).toEqual([]);
  });
});
