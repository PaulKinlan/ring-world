import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  RENDER_TARGETS,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import * as prepassModule from '../prepass/pass.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import {
  createWorldScreensPass,
  flag,
  WORLD_SCREENS_MIPS_WGSL,
  WORLD_SCREENS_SHADER_WGSL,
  type WorldScreensPass,
} from './pass.ts';
import type { WorldScreenInput } from './screens.ts';

const TEX_BINDING = 0x04;
const TEX_COPY_DST = 0x02;
const TEX_RENDER = 0x10;

/**
 * A near wall covering the left half of the view (u < 0) at 5 m, drawn before the screens at
 * order 245. It writes depth in `encode` and, under `render-hifi`, in the shared prepass too.
 */
const OCCLUDER_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
fn corner(vid: u32) -> vec2<f32> {
  return vec2<f32>(select(0.0, 1.0, (vid & 1u) != 0u), select(0.0, 1.0, (vid & 2u) != 0u));
}
@vertex fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let c = corner(vid);
  let p = vec3<f32>(5.0, mix(-30.0, 0.0, c.x), mix(-30.0, 30.0, c.y));
  return frame.viewProj * vec4<f32>(p, 1.0);
}
@fragment fn fs() -> @location(0) vec4<f32> { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
struct PrepassOut { @location(0) n: vec4<f32>, @location(1) m: vec2<f32> };
@fragment fn fsPrepass() -> PrepassOut { return PrepassOut(vec4<f32>(0.0, 0.5, 0.5, 0.0), vec2<f32>(0.0)); }
`;

function createOccluder(): RenderPass {
  let lit: GPURenderPipeline | null = null;
  let pre: GPURenderPipeline | null = null;
  let layout: GPUBindGroupLayout | null = null;
  let device: GPUDevice | null = null;
  let bg: GPUBindGroup | null = null;
  let boundFrame: GPUBuffer | null = null;
  const bind = (ctx: FrameContext): GPUBindGroup => {
    if (!bg || boundFrame !== ctx.frameUniforms) {
      bg = (device as GPUDevice).createBindGroup({
        layout: layout as GPUBindGroupLayout,
        entries: [{ binding: 0, resource: { buffer: ctx.frameUniforms } }],
      });
      boundFrame = ctx.frameUniforms;
    }
    return bg;
  };
  return {
    name: 'test-occluder',
    order: 245,
    prepassKind: 'opaque',
    async init(d: GPUDevice) {
      device = d;
      layout = d.createBindGroupLayout({
        entries: [{ binding: 0, visibility: 0x1 | 0x2, buffer: { type: 'uniform' } }],
      });
      const pl = d.createPipelineLayout({ bindGroupLayouts: [layout] });
      const module = d.createShaderModule({ code: OCCLUDER_WGSL });
      const primitive: GPUPrimitiveState = { topology: 'triangle-strip', cullMode: 'none' };
      lit = d.createRenderPipeline({
        layout: pl,
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        primitive,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater-equal',
        },
      });
      pre = d.createRenderPipeline({
        layout: pl,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fsPrepass',
          targets: [
            { format: RENDER_TARGETS.normalRoughness.format },
            { format: RENDER_TARGETS.motion.format },
          ],
        },
        primitive,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      });
    },
    setRing() {},
    prepass(ctx: FrameContext, pass: GPURenderPassEncoder) {
      if (!pre) return;
      pass.setPipeline(pre);
      pass.setBindGroup(0, bind(ctx));
      pass.draw(4);
    },
    encode(ctx: FrameContext) {
      if (!lit) return;
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: { view: ctx.depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
      });
      rp.setPipeline(lit);
      rp.setBindGroup(0, bind(ctx));
      rp.draw(4);
      rp.end();
    },
    destroy() {
      lit = null;
      pre = null;
    },
  };
}

/** A solid-colour picture in a plain unorm texture (sRGB values, as canvas/HTML draw). */
function solidTexture(device: GPUDevice, rgba: [number, number, number, number], w = 64, h = 48) {
  const tex = device.createTexture({
    size: { width: w, height: h },
    format: 'rgba8unorm',
    usage: TEX_BINDING | TEX_COPY_DST | TEX_RENDER,
  });
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4);
  device.queue.writeTexture(
    { texture: tex },
    data,
    { bytesPerRow: w * 4 },
    { width: w, height: h },
  );
  return tex;
}

function regionStats(
  shot: { width: number; height: number; rgba: Uint8Array },
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): { red: number; maxR: number } {
  let red = 0;
  let maxR = 0;
  for (let y = Math.floor(y0 * shot.height); y < Math.floor(y1 * shot.height); y++) {
    for (let x = Math.floor(x0 * shot.width); x < Math.floor(x1 * shot.width); x++) {
      const i = (y * shot.width + x) * 4;
      const r = shot.rgba[i] ?? 0;
      const g = shot.rgba[i + 1] ?? 0;
      const b = shot.rgba[i + 2] ?? 0;
      maxR = Math.max(maxR, r);
      if (r > 120 && r > g + 60 && r > b + 60) red++;
    }
  }
  return { red, maxR };
}

const ring: RingSpec = { ...debugRing(), seed: 4898n };

function makeView(): FakeView {
  const view = new FakeView();
  view.set({ ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1.0, timeS: 12 * 3600 }, true);
  return view;
}

/** A 6 m x 3 m screen 10 m ahead, centred on the view, facing the camera. */
function screenAhead(texture: GPUTexture, version = 1): WorldScreenInput {
  return {
    id: 'board',
    pose: { pos: { ts0: 0, s: 10, u: 0, h: 2 }, yawRad: Math.PI },
    sizeM: [6, 3],
    texture,
    version,
  };
}

describe('WorldScreensPass (WebGPU, ?flags=world-screens)', () => {
  const renderers: Renderer[] = [];
  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  for (const hifi of [false, true]) {
    it(`draws the picture, hides it behind nearer geometry, and costs 0 draws when empty (${hifi ? 'prepass' : 'depth write'} path)`, async () => {
      const pass = createWorldScreensPass() as WorldScreensPass;
      const passes: PassEntry[] = [
        { id: 'test-occluder', module: { default: createOccluder } },
        { id: 'world-screens', module: { default: () => pass, flag } },
      ];
      if (hifi) passes.unshift({ id: 'prepass', module: prepassModule });
      const r = new Renderer({
        size: { width: 160, height: 90 },
        view: makeView(),
        flags: new Set(hifi ? [flag, 'render-hifi'] : [flag]),
        passes,
        quality: 'high',
      });
      renderers.push(r);
      r.setRing(ring);
      await r.start();
      const device = r.device as GPUDevice;
      expect(device).not.toBeNull();
      device.pushErrorScope('validation');

      pass.setScreens([]);
      r.frame(100);
      expect(pass.stats.drawCalls).toBe(0);
      expect(pass.stats.prepassDrawCalls).toBe(0);

      const red = solidTexture(device, [255, 24, 16, 255]);
      pass.setScreens([screenAhead(red)]);
      const shot = await captureFrame(r);
      expect(pass.stats.drawCalls).toBe(1);
      expect(pass.stats.usedPrepassDepth).toBe(hifi);
      if (hifi) expect(pass.stats.prepassDrawCalls).toBe(1);

      // Right half of the screen (u > 0) is in front of nothing: red picture.
      const right = regionStats(shot, 0.55, 0.75, 0.4, 0.6);
      // Left half is behind the 5 m wall: no red at all.
      const left = regionStats(shot, 0.25, 0.45, 0.4, 0.6);
      expect(right.red).toBeGreaterThan(50);
      expect(left.red).toBe(0);

      // Same version: no rebuild. New version: one rebuild.
      r.frame(200);
      expect(pass.stats.mipRebuilds).toBe(0);
      pass.setScreens([screenAhead(red, 2)]);
      r.frame(300);
      expect(pass.stats.mipRebuilds).toBe(1);

      expect(await device.popErrorScope()).toBeNull();
    });
  }

  it('compiles both shader modules without errors', async () => {
    const adapter = await navigator.gpu.requestAdapter();
    expect(adapter).not.toBeNull();
    if (!adapter) return;
    const device = await adapter.requestDevice();
    for (const code of [WORLD_SCREENS_SHADER_WGSL, WORLD_SCREENS_MIPS_WGSL]) {
      const info = await device.createShaderModule({ code }).getCompilationInfo();
      expect(info.messages.filter((m) => m.type === 'error')).toEqual([]);
    }
    device.destroy();
  });

  it('meets the GPU budget with four screens in view (Rule 9: fails only at 10x)', async () => {
    let isSoftware = false;
    let timestamps = false;
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view: makeView(),
      flags: new Set([flag]),
      passes: [{ id: 'world-screens', module: { default: createWorldScreensPass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestamps = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const pass = createWorldScreensPass() as WorldScreensPass;
    const r = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 2560, height: 1440 },
      view: makeView(),
      flags: new Set([flag]),
      passes: [{ id: 'world-screens', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    const device = r.device as GPUDevice;
    const tex = solidTexture(device, [240, 240, 240, 255], 512, 384);
    pass.setScreens(
      [
        [4, -1.2, 1.2, 0.9],
        [6, 1.5, 1.6, 1.2],
        [12, -3, 3, 2],
        [25, 4, 6, 3.5],
      ].map(([s, u, w, h], i) => ({
        id: `s${i}`,
        pose: { pos: { ts0: 0, s: s as number, u: u as number, h: 2 }, yawRad: Math.PI },
        sizeM: [w as number, h as number] as [number, number],
        texture: tex,
        version: 1,
      })),
    );
    const hist = obs.hist('gpu.world-screens');
    hist.reset();
    const frames = isSoftware ? 6 : 24;
    for (let i = 0; i < frames; i++) {
      r.frame(1000 + i * 16.67);
      await device.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(pass.stats.drawCalls).toBe(4);
    if (timestamps && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      console.info(
        `gpu.world-screens ${isSoftware ? '320x180' : '1440p'} 4 screens: p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      // Real budget 0.15 ms (hero, 4 screens); Rule 9 cap 10x.
      assertHardwareGpuTimestampBudget({
        label: 'gpu.world-screens',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 1.5,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }
  });

  it('coalesces into open sharedColorPass under prepass and avoids depthReadOnly write conflict otherwise (#6150)', async () => {
    const roHostPass: RenderPass = {
      name: 'ro-host',
      order: PASS_ORDER.groundcover + 6,
      async init() {},
      setRing() {},
      encode(ctx: FrameContext) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'ro-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        rp.end();
      },
      destroy() {},
    };

    // 1. HiFi prepass path (`litTestPipeline`, depthWriteEnabled: false) coalesces cleanly into `ro-host`.
    const prepassPass = createWorldScreensPass() as WorldScreensPass;
    const rHifi = new Renderer({
      size: { width: 160, height: 90 },
      view: makeView(),
      flags: new Set([flag, 'render-hifi']),
      passes: [
        { id: 'prepass', module: prepassModule },
        { id: 'test-occluder', module: { default: createOccluder } },
        { id: 'ro-host', module: { default: () => roHostPass } },
        { id: 'world-screens', module: { default: () => prepassPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rHifi);
    rHifi.setRing(ring);
    await rHifi.start();
    const devHifi = rHifi.device as GPUDevice;
    devHifi.pushErrorScope('validation');
    const redHifi = solidTexture(devHifi, [255, 24, 16, 255]);
    prepassPass.setScreens([screenAhead(redHifi)]);
    const shot = await captureFrame(rHifi);
    expect(await devHifi.popErrorScope()).toBeNull();
    expect(prepassPass.stats.drawCalls).toBe(1);
    expect(prepassPass.stats.usedPrepassDepth).toBe(true);
    expect(prepassPass.lastCoalesced).toBe(true);
    expect(rHifi.stats.coalescedGpuPasses?.['ro-host']).toContain('world-screens');
    expect(regionStats(shot, 0.55, 0.75, 0.4, 0.6).red).toBeGreaterThan(50);
    expect(regionStats(shot, 0.25, 0.45, 0.4, 0.6).red).toBe(0);

    // 2. Non-prepass path (`litPipeline`, depthWriteEnabled: true) avoids read-only host safely.
    const rwPass = createWorldScreensPass() as WorldScreensPass;
    const rM1 = new Renderer({
      size: { width: 160, height: 90 },
      view: makeView(),
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: createOccluder } },
        { id: 'ro-host', module: { default: () => roHostPass } },
        { id: 'world-screens', module: { default: () => rwPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rM1);
    rM1.setRing(ring);
    await rM1.start();
    const devM1 = rM1.device as GPUDevice;
    devM1.pushErrorScope('validation');
    const redM1 = solidTexture(devM1, [255, 24, 16, 255]);
    rwPass.setScreens([screenAhead(redM1)]);
    await captureFrame(rM1);
    expect(await devM1.popErrorScope()).toBeNull();
    expect(rwPass.stats.drawCalls).toBe(1);
    expect(rwPass.stats.usedPrepassDepth).toBe(false);
    expect(rwPass.lastCoalesced).toBe(false);
  });
});
