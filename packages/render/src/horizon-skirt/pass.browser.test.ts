import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  type OverviewData,
  RENDER_TARGETS,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGpu, type Gpu } from '../device/device.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { SKIRT_FLAG } from './geometry.ts';
import * as localPassModule from './pass.ts';
import { OverviewSkirtPass } from './pass.ts';

function makeSolidOverview(
  key: string,
  width: number,
  height: number,
  rows: [number, number],
  rgba: [number, number, number, number],
  elevationM: number,
): OverviewData {
  const count = rows[1] - rows[0];
  const albedo = new Uint8Array(width * count * 4);
  for (let i = 0; i < width * count; i++) {
    albedo[i * 4] = rgba[0];
    albedo[i * 4 + 1] = rgba[1];
    albedo[i * 4 + 2] = rgba[2];
    albedo[i * 4 + 3] = rgba[3];
  }
  const heights = new Float32Array(width * count);
  heights.fill(elevationM);
  return { ringKey: key, width, height, rows, albedo, heights };
}

function f16ToF32(h: number): number {
  const s = (h >>> 15) & 1;
  const e = (h >>> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return (s ? -1 : 1) * 2 ** -14 * (m / 1024);
  if (e === 31) return m ? Number.NaN : s ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  return (s ? -1 : 1) * 2 ** (e - 15) * (1 + m / 1024);
}

async function readRgba16fPixel(
  device: GPUDevice,
  tex: GPUTexture,
  x: number,
  y: number,
): Promise<[number, number, number, number]> {
  const buf = device.createBuffer({
    size: 256,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture: tex, origin: { x, y } },
    { buffer: buf, bytesPerRow: 256 },
    { width: 1, height: 1 },
  );
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const u16 = new Uint16Array(buf.getMappedRange(0, 8));
  const out: [number, number, number, number] = [
    f16ToF32(u16[0] as number),
    f16ToF32(u16[1] as number),
    f16ToF32(u16[2] as number),
    f16ToF32(u16[3] as number),
  ];
  buf.unmap();
  buf.destroy();
  return out;
}

describe('OverviewSkirtPass (WebGPU)', () => {
  let gpu: Gpu | null = null;

  beforeAll(async () => {
    gpu = await createGpu();
  }, 60_000);

  afterAll(() => {
    gpu?.device.destroy();
    gpu = null;
  });

  it('is discovered strictly behind ?flags=overview-skirt', () => {
    const all = [{ id: 'horizon-skirt', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'horizon-skirt');
    expect(entry?.module.flag).toBe(SKIRT_FLAG);
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'horizon-skirt')).toBe(false);
    expect(enabledPasses(all, new Set([SKIRT_FLAG])).some((e) => e.id === 'horizon-skirt')).toBe(
      true,
    );
  });

  it('skips draw until all bands upload, fills open horizon behind terrain, respects reversed-Z depth, and resets on setRing', async () => {
    if (!gpu) throw new Error('WebGPU unavailable');
    const { device } = gpu;
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const key = ringKey(spec);
    const W = 64;
    const H = 64;

    const colorTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depthTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const writer = new FrameUniformWriter();
    const view = {
      ...emptyViewState(),
      ts0: 10,
      s: 12,
      u: 0,
      h: 1200,
      yaw: 0,
      pitch: -0.25,
      fovRad: 1.0,
    };
    writer.write({
      ring: spec,
      view,
      toCamera: new Float64Array([0, 0, 0]),
      width: W,
      height: H,
      frameIndex: 0,
      exposure: 1,
    });
    device.queue.writeBuffer(frameBuf, 0, writer.data);

    const pass = new OverviewSkirtPass({ biasBaseM: 18, biasSlope: 0.008 });
    const encodeFrame = (clearDepth: number, clearColor: GPUColorDict) => {
      const encoder = device.createCommandEncoder();
      const clearPass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: colorTex.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: clearColor,
          },
        ],
        depthStencilAttachment: {
          view: depthTex.createView(),
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
          depthClearValue: clearDepth,
        },
      });
      clearPass.end();
      const ctx: FrameContext = {
        device,
        encoder,
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        frameUniforms: frameBuf,
        view,
        origin: { absS: 10 * 64 + 12, u: 0, h: 1200 },
        ring: spec,
        timeS: 0,
        quality: 'high',
        width: W,
        height: H,
      };
      pass.encode(ctx);
      device.queue.submit([encoder.finish()]);
    };

    device.pushErrorScope('validation');
    await pass.init(device, spec);
    expect(pass.ready).toBe(false);

    // 1. Before uploadOverview -> leaves cleared black untouched.
    encodeFrame(0, { r: 0, g: 0, b: 0, a: 1 });
    expect(await readRgba16fPixel(device, colorTex, 32, 40)).toEqual([0, 0, 0, 1]);

    // 2. Partial first band -> still waits so uninitialised rows never flash.
    pass.uploadOverview(makeSolidOverview(key, 64, 16, [0, 8], [240, 120, 30, 0], 100));
    expect(pass.ready).toBe(false);
    encodeFrame(0, { r: 0, g: 0, b: 0, a: 1 });
    expect(await readRgba16fPixel(device, colorTex, 32, 40)).toEqual([0, 0, 0, 1]);

    // 3. Second band completes overview -> skirt fills empty reversed-Z (depth = 0) ground pixel.
    pass.uploadOverview(makeSolidOverview(key, 64, 16, [8, 16], [240, 120, 30, 0], 100));
    expect(pass.ready).toBe(true);
    encodeFrame(0, { r: 0, g: 0, b: 0, a: 1 });
    const lit = await readRgba16fPixel(device, colorTex, 32, 40);
    expect(lit[0]).toBeGreaterThan(0.2);
    expect(lit[0]).toBeGreaterThan(lit[2] * 2);

    // 4. Closer pre-existing terrain depth (reversed Z = 0.5) must strictly occlude the skirt.
    encodeFrame(0.5, { r: 0, g: 0.75, b: 0, a: 1 });
    const occluded = await readRgba16fPixel(device, colorTex, 32, 40);
    expect(occluded[0]).toBe(0);
    expect(occluded[1]).toBeCloseTo(0.75, 2);

    // 5. setRing clears readiness until the new ring's overview bands arrive.
    pass.setRing(ringSpecFromName('amber-hollow', presets.small).spec);
    expect(pass.ready).toBe(false);
    encodeFrame(0, { r: 0, g: 0, b: 0, a: 1 });
    expect(await readRgba16fPixel(device, colorTex, 32, 40)).toEqual([0, 0, 0, 1]);

    // 6. Warm encode CPU measurement via calibrated measureBudget.
    pass.uploadOverview(makeSolidOverview(key, 64, 16, [0, 16], [200, 180, 140, 0], 100));
    const n = 20;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        const encoder = device.createCommandEncoder();
        pass.encode({
          device,
          encoder,
          colorView: colorTex.createView(),
          depthView: depthTex.createView(),
          frameUniforms: frameBuf,
          view,
          origin: { absS: 10 * 64 + 12, u: 0, h: 1200 },
          ring: spec,
          timeS: 0,
          quality: 'high',
          width: W,
          height: H,
        });
        encoder.finish();
      }
    });
    const encodeMs = m.normalisedMs / n;
    console.log(
      `[horizon-skirt] encodeMs=${encodeMs.toFixed(3)} (raw=${(m.ms / n).toFixed(3)}, factor=${m.runnerFactor.toFixed(2)}x)`,
    );
    expect(encodeMs).toBeLessThan(1.0); // real encode budget < 0.05 ms (10x+ CI margin)

    // 7. Idempotent teardown.
    pass.destroy();
    pass.destroy();
    encodeFrame(0, { r: 0, g: 0, b: 0, a: 1 });

    const err = await device.popErrorScope();
    expect(err).toBeNull();
    colorTex.destroy();
    depthTex.destroy();
    frameBuf.destroy();
  }, 60_000);

  it('supports M1.5 prepass + coalesced equal-depth shading and reflects grazing sky on distant water (#1090)', async () => {
    if (!gpu) throw new Error('WebGPU unavailable');
    const { device } = gpu;
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const key = ringKey(spec);
    const W = 64;
    const H = 64;

    const colorTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depthTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const normalTex = device.createTexture({
      size: { width: W, height: H },
      format: RENDER_TARGETS.normalRoughness.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const motionTex = device.createTexture({
      size: { width: W, height: H },
      format: RENDER_TARGETS.motion.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const writer = new FrameUniformWriter();
    // Low grazing view over the ocean horizon so Fresnel sky reflection is prominent.
    const view = {
      ...emptyViewState(),
      ts0: 10,
      s: 12,
      u: 0,
      h: 220,
      yaw: 0,
      pitch: -0.04,
      fovRad: 1.0,
    };
    writer.write({
      ring: spec,
      view,
      toCamera: new Float64Array([0, 0, 0]),
      width: W,
      height: H,
      frameIndex: 0,
      exposure: 1,
    });
    device.queue.writeBuffer(frameBuf, 0, writer.data);

    const pass = new OverviewSkirtPass();
    const renderHifi = async (
      rgba: [number, number, number, number],
      seq: number,
    ): Promise<[number, number, number, number]> => {
      pass.uploadOverview(makeSolidOverview(key, 64, 16, [0, 16], rgba, 0));
      const encoder = device.createCommandEncoder();
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      const hifiCtx: HifiFrameContext = {
        device,
        encoder,
        colorView,
        depthView,
        frameUniforms: frameBuf,
        view,
        origin: { absS: 10 * 64 + 12, u: 0, h: 220 },
        ring: spec,
        timeS: 0,
        quality: 'high',
        width: W,
        height: H,
        frameSeq: seq,
        prepassRan: false,
      };
      pass.preparePrepass(hifiCtx);
      expect(pass.hasPrepassWork).toBe(true);
      const prepassEnc = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: normalTex.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0.5, g: 0.5, b: 1, a: 0 },
          },
          {
            view: motionTex.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 2, g: 2, b: 0, a: 0 },
          },
        ],
        depthStencilAttachment: {
          view: depthView,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
          depthClearValue: 0,
        },
      });
      pass.prepass(hifiCtx, prepassEnc);
      prepassEnc.end();

      // Open a read-only-depth colour pass (like TerrainPass in M1.5) and coalesce skirt into it.
      const sharedEnc = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: colorView,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
        depthStencilAttachment: {
          view: depthView,
          depthReadOnly: true,
        },
      });
      hifiCtx.prepassRan = true;
      hifiCtx.sharedColorPass = { encoder: sharedEnc, hasDepth: true };
      pass.encode(hifiCtx);
      sharedEnc.end();
      device.queue.submit([encoder.finish()]);
      return readRgba16fPixel(device, colorTex, 32, 42);
    };

    device.pushErrorScope('validation');
    await pass.init(device, spec);
    // Same dark ocean albedo: matte land (alpha = 0) vs reflective distant sea (alpha = 255).
    const mattePx = await renderHifi([8, 22, 46, 0], 1);
    const waterPx = await renderHifi([8, 22, 46, 255], 2);
    expect(mattePx[2]).toBeGreaterThan(0.01);
    // Grazing Fresnel sky reflection should lift distant water radiance clearly above matte albedo
    // while staying calibrated to WaterPass / TerrainPass horizon radiance (no >1.0 cyan blow-out, #1319).
    expect(waterPx[2]).toBeGreaterThan(mattePx[2] * 1.4);
    expect(waterPx[0] + waterPx[1] + waterPx[2]).toBeGreaterThan(
      (mattePx[0] + mattePx[1] + mattePx[2]) * 1.4,
    );
    expect(Math.max(waterPx[0], waterPx[1], waterPx[2])).toBeLessThan(0.85);

    // Night / total eclipse (sunVis == 0): ocean sky reflection collapses to dark night fill
    // instead of leaking daytime cyan skyBase (#1319).
    writer.lightFill = (_ring, _view, sunDir, sunColor, _light, time) => {
      sunDir[0] = 0;
      sunDir[1] = 0;
      sunDir[2] = 1;
      sunDir[3] = 0;
      sunColor[0] = 1;
      sunColor[1] = 1;
      sunColor[2] = 1;
      sunColor[3] = 0.01;
      time[0] = 0;
      time[1] = 0;
    };
    writer.write({
      ring: spec,
      view,
      toCamera: new Float64Array([0, 0, 0]),
      width: W,
      height: H,
      frameIndex: 3,
      exposure: 1,
    });
    device.queue.writeBuffer(frameBuf, 0, writer.data);
    const nightWaterPx = await renderHifi([8, 22, 46, 255], 3);
    expect(Math.max(nightWaterPx[0], nightWaterPx[1], nightWaterPx[2])).toBeLessThan(0.05);

    pass.destroy();
    const err = await device.popErrorScope();
    expect(err).toBeNull();
    colorTex.destroy();
    depthTex.destroy();
    normalTex.destroy();
    motionTex.destroy();
    frameBuf.destroy();
  }, 60_000);

  it('never occludes a deep foreground valley when coarse overviewHeights floats 260 m above resident terrain while still filling the distant horizon', async () => {
    if (!gpu) throw new Error('WebGPU unavailable');
    const { device } = gpu;
    const spec = ringSpecFromName('delvor-furraszen', presets.small).spec;
    const key = ringKey(spec);
    const W = 64;
    const H = 64;

    const colorTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depthTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const writer = new FrameUniformWriter();

    const pass = new OverviewSkirtPass();
    device.pushErrorScope('validation');
    await pass.init(device, spec);
    // Coarse overview texel sits at +260 m (olive green) — 260 m ABOVE the real 0 m valley floor!
    pass.uploadOverview(makeSolidOverview(key, 64, 16, [0, 16], [60, 82, 38, 0], 260));

    const mockTerrain = {
      name: 'terrain',
      order: 200,
      stats: { selectedTiles: 256, drawnTiles: 256, residentTiles: 256 },
      sampleResidentHeight: (_ts0: number, sOffsetM: number, uM: number) =>
        Math.hypot(sOffsetM, uM) <= 16_000 ? 0 : null,
    };

    // 1. Valley flight at h = 208 m looking down (-10 deg) at foreground lake/trees (r ~ 1.1 km).
    // Pre-seed reversed-Z depth for a 0 m valley lake pixel at r = 1,100 m (z = near / 1100 ~ 0.000091)
    // painted vivid lake blue (0.1, 0.4, 0.9). Without the fix, the +260 m olive skirt floats at
    // ~240 m above the lake (closer to camera -> higher reversed-Z depth) and overwrites it olive-green!
    const valleyView = {
      ...emptyViewState(),
      ts0: 0,
      s: 0,
      u: 0,
      h: 208,
      yaw: 0.26,
      pitch: -0.18,
      fovRad: 1.0,
    };
    writer.write({
      ring: spec,
      view: valleyView,
      toCamera: new Float64Array([0, 0, 0]),
      width: W,
      height: H,
      frameIndex: 0,
      exposure: 1,
    });
    device.queue.writeBuffer(frameBuf, 0, writer.data);

    const enc1 = device.createCommandEncoder();
    const clear1 = enc1.beginRenderPass({
      colorAttachments: [
        {
          view: colorTex.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0.1, g: 0.4, b: 0.9, a: 1 },
        },
      ],
      depthStencilAttachment: {
        view: depthTex.createView(),
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 0.00009,
      },
    });
    clear1.end();
    pass.encode({
      device,
      encoder: enc1,
      colorView: colorTex.createView(),
      depthView: depthTex.createView(),
      frameUniforms: frameBuf,
      view: valleyView,
      origin: { absS: 0, u: 0, h: 208 },
      ring: spec,
      timeS: 0,
      quality: 'high',
      width: W,
      height: H,
      passes: [mockTerrain],
    } as unknown as HifiFrameContext);
    device.queue.submit([enc1.finish()]);

    const valleyPx = await readRgba16fPixel(device, colorTex, 32, 36);
    expect(
      valleyPx[2],
      'lake blue preserved (never occluded by +260 m olive overview skirt)',
    ).toBeCloseTo(0.9, 1);
    expect(valleyPx[0]).toBeCloseTo(0.1, 1);

    // 2. High-altitude flight (h = 2,500 m, pitch = -0.04) beyond CDLOD coverage (depth = 0):
    // distant curved horizon (> 30 km) STILL renders seamlessly!
    const highView = {
      ...emptyViewState(),
      ts0: 0,
      s: 0,
      u: 0,
      h: 2500,
      yaw: 0.26,
      pitch: -0.04,
      fovRad: 1.0,
    };
    writer.write({
      ring: spec,
      view: highView,
      toCamera: new Float64Array([0, 0, 0]),
      width: W,
      height: H,
      frameIndex: 1,
      exposure: 1,
    });
    device.queue.writeBuffer(frameBuf, 0, writer.data);

    const enc2 = device.createCommandEncoder();
    const clear2 = enc2.beginRenderPass({
      colorAttachments: [
        {
          view: colorTex.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
      depthStencilAttachment: {
        view: depthTex.createView(),
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 0,
      },
    });
    clear2.end();
    pass.encode({
      device,
      encoder: enc2,
      colorView: colorTex.createView(),
      depthView: depthTex.createView(),
      frameUniforms: frameBuf,
      view: highView,
      origin: { absS: 0, u: 0, h: 2500 },
      ring: spec,
      timeS: 0,
      quality: 'high',
      width: W,
      height: H,
      passes: [mockTerrain],
    } as unknown as HifiFrameContext);
    device.queue.submit([enc2.finish()]);

    const farHorizonPx = await readRgba16fPixel(device, colorTex, 32, 36);
    expect(
      farHorizonPx[1],
      'distant horizon beyond CDLOD coverage still fills seamlessly',
    ).toBeGreaterThan(0.05);

    // 3. Hardware shader-f16, tracked specialized pipelines, and finite hue-preserving HDR cap
    //    under extreme 1e6 star radiance (zero NaN/Inf overflow into rgba16float).
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.usingF16).toBe(device.features.has('shader-f16'));

    writer.lightFill = (_ring, _v, sunDir, sunColor, light, time) => {
      const inv = 1 / Math.hypot(0.4, 0.3, 0.86);
      sunDir[0] = 0.4 * inv;
      sunDir[1] = 0.3 * inv;
      sunDir[2] = 0.86 * inv;
      sunDir[3] = 1;
      sunColor[0] = 1e6;
      sunColor[1] = 1e5;
      sunColor[2] = 1e3;
      sunColor[3] = 0.0046;
      light.fill(0);
      time[0] = 0;
      time[1] = 0.5;
    };
    writer.write({
      ring: spec,
      view: highView,
      toCamera: new Float64Array([0, 0, 0]),
      width: W,
      height: H,
      frameIndex: 2,
      exposure: 1,
    });
    device.queue.writeBuffer(frameBuf, 0, writer.data);
    const enc3 = device.createCommandEncoder();
    const clear3 = enc3.beginRenderPass({
      colorAttachments: [
        {
          view: colorTex.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
      depthStencilAttachment: {
        view: depthTex.createView(),
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 0,
      },
    });
    clear3.end();
    pass.encode({
      device,
      encoder: enc3,
      colorView: colorTex.createView(),
      depthView: depthTex.createView(),
      frameUniforms: frameBuf,
      view: highView,
      origin: { absS: 0, u: 0, h: 2500 },
      ring: spec,
      timeS: 0,
      quality: 'high',
      width: W,
      height: H,
      passes: [mockTerrain],
    } as unknown as HifiFrameContext);
    device.queue.submit([enc3.finish()]);

    const hdrPx = await readRgba16fPixel(device, colorTex, 32, 36);
    expect(Number.isFinite(hdrPx[0])).toBe(true);
    expect(Number.isFinite(hdrPx[1])).toBe(true);
    expect(Number.isFinite(hdrPx[2])).toBe(true);
    expect(Math.max(hdrPx[0], hdrPx[1], hdrPx[2])).toBeLessThanOrEqual(8.05);
    expect(hdrPx[0]).toBeGreaterThan(hdrPx[2] * 2);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    const err = await device.popErrorScope();
    expect(err).toBeNull();
    colorTex.destroy();
    depthTex.destroy();
    frameBuf.destroy();
  }, 60_000);
});
