// Real Metal 3 WebGPU integration test for TreePass conservative Hi-Z occlusion culling (#5376, #5374):
// renders an occluding stone ridge into scene depth, builds a multi-mip reversed-Z min Hi-Z pyramid
// via `createHiZPyramid`, and proves occluded behind-ridge trees are culled cleanly while foreground
// and ridge-peeking trees render with zero false-culls, <0.05% pixel diff, and zero GPU validation errors.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type RenderPass,
  type TreeMesh,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { createHiZPyramid, type HiZPyramid } from '../hiz/pyramid.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { TreePass, flag as treesFlag } from './pass.ts';
import { generateSyntheticTreeMesh } from './synthetic.ts';

const W = 512;
const H = 288;

function makeRidgeOccluderPass(
  onDepthReady: (ctx: FrameContext, hiz: HiZPyramid) => void,
): RenderPass & { destroy(): void } {
  let device: GPUDevice | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let bindGroup: GPUBindGroup | null = null;
  let boundUniforms: GPUBuffer | null = null;
  let hiz: HiZPyramid | null = null;
  let bgl: GPUBindGroupLayout | null = null;

  const wgsl = /* wgsl */ `${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  // Large opaque ridge wall at camera-relative x = 60 m, spanning full lower terrain [-200, 24] up to world h = 34 m.
  var corners = array<vec3<f32>, 6>(
    vec3<f32>(60.0, -200.0, -200.0),
    vec3<f32>(60.0,  200.0, -200.0),
    vec3<f32>(60.0,  200.0,   24.0),
    vec3<f32>(60.0, -200.0, -200.0),
    vec3<f32>(60.0,  200.0,   24.0),
    vec3<f32>(60.0, -200.0,   24.0),
  );
  return frame.viewProj * vec4<f32>(corners[min(vid, 5u)], 1.0);
}

@fragment
fn fs() -> @location(0) vec4<f32> {
  return vec4<f32>(0.24, 0.25, 0.28, 1.0);
}
`;

  return {
    name: 'ridge-occluder',
    order: 200,
    async init(dev: GPUDevice) {
      device = dev;
      const mod = dev.createShaderModule({ label: 'ridge-occluder', code: wgsl });
      bgl = dev.createBindGroupLayout({
        entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
      });
      pipeline = await dev.createRenderPipelineAsync({
        label: 'ridge-occluder',
        layout: dev.createPipelineLayout({ bindGroupLayouts: [bgl] }),
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      });
      hiz = createHiZPyramid(dev, { label: 'trees-test-hiz' });
    },
    setRing() {},
    encode(ctx: FrameContext) {
      if (!device || !pipeline || !bgl || !hiz) return;
      if (boundUniforms !== ctx.frameUniforms || !bindGroup) {
        bindGroup = device.createBindGroup({
          layout: bgl,
          entries: [{ binding: 0, resource: { buffer: ctx.frameUniforms } }],
        });
        boundUniforms = ctx.frameUniforms;
      }
      const rpass = ctx.encoder.beginRenderPass({
        label: 'ridge-occluder',
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthLoadOp: 'load',
          depthStoreOp: 'store',
        },
      });
      rpass.setViewport(0, 0, ctx.width, ctx.height, 0, 1);
      rpass.setScissorRect(0, 0, ctx.width, ctx.height);
      rpass.setPipeline(pipeline);
      rpass.setBindGroup(0, bindGroup);
      rpass.draw(6);
      rpass.end();

      hiz.encode(ctx.encoder, ctx.depthView, ctx.width, ctx.height);
      onDepthReady(ctx, hiz);
    },
    destroy() {
      hiz?.destroy();
      hiz = null;
      bindGroup = null;
      boundUniforms = null;
      pipeline = null;
      bgl = null;
      device = null;
    },
  };
}

async function waitFor(pred: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out waiting for Renderer');
    await new Promise((res) => setTimeout(res, 2));
  }
}

describe('TreePass conservative Hi-Z occlusion culling (WebGPU, #5376, #5374)', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('culls occluded behind-ridge forest while preserving foreground and ridge-peeking trees with <0.05% diff', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const isSw = await isSoftwareWebGpuAdapter(adapter);

    const gpuErrors: string[] = [];
    const ring = { ...debugRing(), radiusM: 1_000_000, circumferenceM: 40_960, widthM: 8_192 };
    const rk = computeRingKey(ring);
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1.1 }, true);

    const trees = new TreePass({
      initialQuality: 'high',
      windStrength: 0,
      frustumCull: true,
      hizCull: false,
      bakeViewsPerFrame: 16,
    });

    let attachHiZ = true;
    const ridge = makeRidgeOccluderPass((_ctx, hiz) => {
      if (!attachHiZ || !hiz.textureView) return;
      trees.setHiZPyramid({
        textureView: hiz.textureView,
        mipCount: hiz.mipCount,
        mip0Width: hiz.mip0Width,
        mip0Height: hiz.mip0Height,
        usePrevViewProj: false,
        biasEpsilon: 1e-4,
      });
    });

    const renderer = new Renderer({
      size: { width: W, height: H },
      readable: true,
      flags: new Set([treesFlag]),
      quality: 'high',
      view,
      input: null,
      passes: [
        { id: 'ridge-occluder', module: { default: () => ridge } },
        { id: 'trees', module: { default: () => trees, flag: treesFlag } },
      ],
      onFatal: (msg) => gpuErrors.push(msg),
    });
    cleanups.push(() => renderer.destroy());

    await renderer.start();
    const device = renderer.device;
    expect(device).not.toBeNull();
    if (!device) return;
    device.pushErrorScope('validation');

    renderer.setRing(ring);
    await waitFor(() => renderer.stats.passes.includes('trees'));
    await trees.waitForPendingPipelines();

    const mesh: TreeMesh = generateSyntheticTreeMesh(ring.seed, 0, 0);
    expect(trees.preloadMesh(mesh)).toBe(true);

    // Populate one PLANT_TILE_LEVEL (256 m) tile at ts=0, tu=0:
    // - 24 occluded trees behind the 34 m ridge (s = 120..200 m, u = -20..+20 m, h = 0 m, scale = 0.6 -> well below 34 m!)
    // - 6 foreground trees in front of the ridge (s = 28..40 m, u = -10..+10 m, h = 0 m, scale = 0.8)
    // - 4 tall peeking trees behind the ridge with elevated bases (s = 125 m, h = 26 m -> top > 34 m ridge!)
    const totalInstances = 34;
    const instances = new Float32Array(totalInstances * PLANT_INSTANCE_FLOATS);
    let idx = 0;
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 6; col++) {
        const o = idx * PLANT_INSTANCE_FLOATS;
        instances[o + PLANT_FIELD.ds] = 120 + row * 22;
        instances[o + PLANT_FIELD.du] = -20 + col * 8;
        instances[o + PLANT_FIELD.h] = 0;
        instances[o + PLANT_FIELD.scale] = 0.6;
        instances[o + PLANT_FIELD.species] = 0;
        instances[o + PLANT_FIELD.variant] = 0;
        instances[o + PLANT_FIELD.yaw] = idx * 0.4;
        instances[o + PLANT_FIELD.tint] = 0.5;
        idx++;
      }
    }
    for (let i = 0; i < 6; i++) {
      const o = idx * PLANT_INSTANCE_FLOATS;
      instances[o + PLANT_FIELD.ds] = 28 + (i % 2) * 10;
      instances[o + PLANT_FIELD.du] = -10 + i * 4;
      instances[o + PLANT_FIELD.h] = 0;
      instances[o + PLANT_FIELD.scale] = 0.8;
      instances[o + PLANT_FIELD.species] = 0;
      instances[o + PLANT_FIELD.variant] = 0;
      instances[o + PLANT_FIELD.yaw] = i * 0.7;
      instances[o + PLANT_FIELD.tint] = 0.5;
      idx++;
    }
    for (let i = 0; i < 4; i++) {
      const o = idx * PLANT_INSTANCE_FLOATS;
      instances[o + PLANT_FIELD.ds] = 125;
      instances[o + PLANT_FIELD.du] = -12 + i * 8;
      instances[o + PLANT_FIELD.h] = 26;
      instances[o + PLANT_FIELD.scale] = 1.0;
      instances[o + PLANT_FIELD.species] = 0;
      instances[o + PLANT_FIELD.variant] = 0;
      instances[o + PLANT_FIELD.yaw] = i * 0.9;
      instances[o + PLANT_FIELD.tint] = 0.5;
      idx++;
    }
    expect(
      trees.preloadTile({
        key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
        ringKey: rk,
        count: totalInstances,
        instances,
      }),
    ).toBe(true);

    // 1. Hi-Z disabled baseline: all 34 trees pass frustum cull.
    const shotOff = await captureFrame(renderer);
    const countsOff = await trees.readVisibleCounts();
    expect(countsOff).not.toBeNull();
    expect(countsOff?.total).toBe(34);

    // 2. Enable conservative Hi-Z culling: all 24 behind-ridge occluded trees drop out while
    //    every foreground (6) + ridge-peeking (4) tree stays intact (total = 10, 0 false-culls).
    trees.setHiZCullEnabled(true);
    const shotOn = await captureFrame(renderer);
    const countsOn = await trees.readVisibleCounts();
    expect(countsOn).not.toBeNull();
    expect(countsOn?.total).toBe(10);

    // Zero visual regression over visible foreground + peeking silhouettes (< 0.05% pixel delta).
    const totalPixels = W * H;
    let diffPixels = 0;
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      const dr = Math.abs((shotOff.rgba[p] ?? 0) - (shotOn.rgba[p] ?? 0));
      const dg = Math.abs((shotOff.rgba[p + 1] ?? 0) - (shotOn.rgba[p + 1] ?? 0));
      const db = Math.abs((shotOff.rgba[p + 2] ?? 0) - (shotOn.rgba[p + 2] ?? 0));
      if (dr > 2 || dg > 2 || db > 2) diffPixels++;
    }
    const diffPct = (diffPixels / totalPixels) * 100;
    console.info(
      `[trees-hiz-cull] sw=${isSw} visible=${countsOff?.total}->${countsOn?.total} diffPct=${diffPct.toFixed(4)}%`,
    );
    expect(diffPct).toBeLessThan(0.05);

    // 3. Clearing Hi-Z pyramid restores all 34 trees cleanly with fallback texture.
    attachHiZ = false;
    trees.setHiZPyramid(null);
    await captureFrame(renderer);
    const countsCleared = await trees.readVisibleCounts();
    expect(countsCleared?.total).toBe(34);

    // 4. Re-attaching Hi-Z then toggling setHiZCullEnabled(false) also restores 34 cleanly.
    attachHiZ = true;
    await captureFrame(renderer);
    expect((await trees.readVisibleCounts())?.total).toBe(10);
    trees.setHiZCullEnabled(false);
    await captureFrame(renderer);
    expect((await trees.readVisibleCounts())?.total).toBe(34);

    const gpuErr = await device.popErrorScope();
    expect(gpuErr).toBeNull();
    expect(gpuErrors).toEqual([]);
  }, 60_000);
});
