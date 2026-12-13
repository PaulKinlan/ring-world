import {
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  type RingSpec,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterAll, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createGpu, type Gpu } from '../device/device.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { createHiZPyramid } from '../hiz/index.ts';
import { GroundCoverPass } from './pass.ts';

let sharedGpu: Gpu | null = null;
async function getGpu(): Promise<Gpu | null> {
  if (!(await navigator.gpu?.requestAdapter())) return null;
  if (!sharedGpu) sharedGpu = await createGpu();
  return sharedGpu;
}

afterAll(() => {
  sharedGpu?.device.destroy();
  sharedGpu = null;
});

function makeGrassTile(ringKey: string, key: TileKey, grassId: number): TileData {
  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(2.0);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(grassId);
  return { key, ringKey, heights, material, minH: 2.0, maxH: 2.0 };
}

async function renderWallDepth(
  device: GPUDevice,
  depthTex: GPUTexture,
  wallClipZ: number,
  xRangeNdc: [number, number],
): Promise<void> {
  const code = /* wgsl */ `
struct WallRange { minX: f32, maxX: f32, depthZ: f32, pad: f32 };
@group(0) @binding(0) var<uniform> wr: WallRange;
@vertex fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = select(wr.minX, wr.maxX, (vid & 1u) != 0u);
  let y = select(-1.0, 1.0, (vid & 2u) != 0u);
  return vec4<f32>(x, y, wr.depthZ, 1.0);
}
@fragment fn fs() {}
`;
  const mod = device.createShaderModule({ label: 'gc.hiz-wall', code });
  const buf = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(buf, 0, new Float32Array([xRangeNdc[0], xRangeNdc[1], wallClipZ, 0]));
  const pipe = await device.createRenderPipelineAsync({
    label: 'gc.hiz-wall',
    layout: 'auto',
    vertex: { module: mod, entryPoint: 'vs' },
    fragment: { module: mod, entryPoint: 'fs', targets: [] },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
    primitive: { topology: 'triangle-strip' },
  });
  const bg = device.createBindGroup({
    layout: pipe.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: buf } }],
  });
  const enc = device.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [],
    depthStencilAttachment: {
      view: depthTex.createView(),
      depthClearValue: 0,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    },
  });
  pass.setPipeline(pipe);
  pass.setBindGroup(0, bg);
  pass.draw(4);
  pass.end();
  device.queue.submit([enc.finish()]);
  await device.queue.onSubmittedWorkDone();
  buf.destroy();
}

describe('GroundCoverPass Reversed-Z Hi-Z Occlusion (WebGPU, #5376)', () => {
  it('culls clumps behind an occluding depth wall while keeping foreground and clear-sky counts 100% intact', async () => {
    const gpu = await getGpu();
    if (!gpu) return;
    const { device } = gpu;
    device.pushErrorScope('validation');

    const W = 256;
    const H = 144;
    const ring = debugRing() as RingSpec;
    const ringKey = computeRingKey(ring);
    const grassId = 2;

    const pass = new GroundCoverPass({ initialQuality: 'high', hizCull: false });
    await pass.init(device, ring);

    // Preload 3x3 tiles round (ts: 1, tu: 0)
    for (let du = -1; du <= 1; du++) {
      for (let ds = -1; ds <= 1; ds++) {
        pass.preloadTile(makeGrassTile(ringKey, { level: 0, ts: 1 + ds, tu: du }, grassId));
      }
    }

    const uniformsBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const colorTex = device.createTexture({
      size: [W, H],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTex = device.createTexture({
      size: [W, H],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });

    const f32 = new Float32Array(FRAME_UNIFORM_FLOATS);
    const O = FRAME_UNIFORM_OFFSETS;
    const camView = { ts0: 1, s: 32, u: 32, h: 4.5, yaw: 0, pitch: -0.18, fovRad: 1.05, timeS: 1 };
    const vp = mat4();
    viewProjection(camView.yaw, camView.pitch, camView.fovRad, W / H, vp);
    const invVp = mat4();
    invert(vp, invVp);
    f32.set(vp, O.viewProj);
    f32.set(invVp, O.invViewProj);
    f32.set(vp, O.prevViewProj);
    f32[O.viewport] = W;
    f32[O.viewport + 1] = H;
    f32[O.viewport + 2] = 1 / W;
    f32[O.viewport + 3] = 1 / H;
    f32[O.cameraRing] = camView.ts0 * 64 + camView.s;
    f32[O.cameraRing + 1] = camView.u;
    f32[O.cameraRing + 2] = camView.h;
    f32[O.ring] = ring.radiusM ?? 1000;
    f32[O.internalSize] = W;
    f32[O.internalSize + 1] = H;
    f32[O.internalSize + 2] = 1 / W;
    f32[O.internalSize + 3] = 1 / H;
    f32[O.outputSize] = W;
    f32[O.outputSize + 1] = H;
    f32[O.outputSize + 2] = 1 / W;
    f32[O.outputSize + 3] = 1 / H;
    f32[O.exposure] = 1;
    f32[O.exposure + 1] = 1;
    f32[O.sunDir + 3] = 1;
    f32[O.sunDir + 2] = 0.6;
    device.queue.writeBuffer(uniformsBuf, 0, f32);

    const hiz = createHiZPyramid(device);
    hiz.ensureSize(W, H);

    const colorView = colorTex.createView();
    const depthView = depthTex.createView();
    const runScatterOnly = async (): Promise<{ clumps: number; rocks: number }> => {
      const enc = device.createCommandEncoder();
      const ctx = {
        device,
        encoder: enc,
        frameUniforms: uniformsBuf,
        view: camView,
        ring,
        origin: { ts0: 1, tu: 0, absS: 64, u: 0 },
        colorView,
        depthView,
        width: W,
        height: H,
        quality: 'high',
        timeS: 1,
        dtS: 1 / 60,
        frameSeq: 1,
      } as unknown as FrameContext;
      pass.preparePrepass(ctx);
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
      return pass.readInstanceCounts();
    };

    // 1. Clear-sky depth (depth = 0): Hi-Z disabled vs enabled must have IDENTICAL clump count (0 false culls)
    await renderWallDepth(device, depthTex, 0.0, [-1, 1]);
    {
      const enc = device.createCommandEncoder();
      hiz.encode(enc, depthView, W, H);
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    }
    pass.setHiZCullEnabled(false);
    const baselineCounts = await runScatterOnly();
    expect(baselineCounts.clumps).toBeGreaterThan(200);

    pass.setHiZPyramid(hiz.textureView, hiz.mip0Width, hiz.mip0Height, hiz.mipCount, false);
    pass.setHiZCullEnabled(true);
    const skyCounts = await runScatterOnly();
    expect(skyCounts.clumps).toBe(baselineCounts.clumps);
    expect(skyCounts.rocks).toBe(baselineCounts.rocks);

    // 2. Place a close reversed-Z ridge/wall at depth = 0.05 (~4 m from near=0.2) across full screen -> culls all groundcover behind 4 m!
    await renderWallDepth(device, depthTex, 0.05, [-1, 1]);
    {
      const enc = device.createCommandEncoder();
      hiz.encode(enc, depthView, W, H);
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    }
    const ridgeCounts = await runScatterOnly();
    // 3. Also test foreground clump preservation (half-screen wall on right side x in [0, 1] leaves left side x in [-1, 0] 100% visible)
    await renderWallDepth(device, depthTex, 0.05, [0.05, 1]);
    {
      const enc = device.createCommandEncoder();
      hiz.encode(enc, depthView, W, H);
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    }
    const halfCounts = await runScatterOnly();
    console.info(
      `[groundcover-hiz] clumps baseline=${baselineCounts.clumps}, clearSky=${skyCounts.clumps}, halfRidge=${halfCounts.clumps}, fullRidge=${ridgeCounts.clumps}`,
    );
    expect(ridgeCounts.clumps).toBeLessThan(baselineCounts.clumps * 0.35);
    expect(halfCounts.clumps).toBeGreaterThan(ridgeCounts.clumps);
    expect(halfCounts.clumps).toBeLessThan(baselineCounts.clumps);

    pass.destroy();
    hiz.destroy();
    colorTex.destroy();
    depthTex.destroy();
    uniformsBuf.destroy();
    const err = await device.popErrorScope();
    expect(err?.message ?? null).toBeNull();
  });
});
