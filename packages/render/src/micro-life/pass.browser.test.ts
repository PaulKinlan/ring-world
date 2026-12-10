import { FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { ONEILL_CYLINDER_PRESETS } from '../sky/oneill.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { MICRO_LIFE_HIGH_COUNT } from './config.ts';
import * as localPassModule from './pass.ts';
import createMicroLife, { flag, MICRO_LIFE_PASS_ORDER, type MicroLifePass } from './pass.ts';

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > diff) diff = d;
  }
  return diff;
}

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function nearDepthOccluderPass(): RenderPass {
  return {
    name: 'test-near-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      // Reversed-Z depth 0.99 represents an opaque wall right in front of the camera (~0.05 m),
      // occluding every airborne micro-life particle behind it.
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.99,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('MicroLifePass (WebGPU, #192 PR 2)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('is auto-discovered strictly behind ?flags=micro-life at order between clouds and resolve', () => {
    const all = [{ id: 'micro-life', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'micro-life');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(MICRO_LIFE_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(MICRO_LIFE_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'micro-life')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'micro-life')).toBe(true);
  });

  it('renders dusk fireflies and sunlit pollen on atmospheric rings, skips vacuum rings, and honours reversed-Z occlusion', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = adapter ? isSoftwareWebGpuAdapter(adapter) : true;
    const ring = { ...debugRing(), seed: 424242n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 120,
        u: 40,
        h: 4,
        yaw: 0.25,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 14.2,
      },
      true,
    );

    const pass = createMicroLife() as MicroLifePass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'micro-life', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();
    const device = r.device;
    if (!device) throw new Error('Expected initialized GPUDevice');
    const expectF16 = device.features.has('shader-f16');
    expect(pass.usingF16).toBe(expectF16);
    device.pushErrorScope('validation');

    // 1. Vacuum ring fast-path: zero instances drawn and zero added energy.
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 2. Atmospheric night fireflies draw cleanly in a single instanced call.
    r.setRing(ring);
    pass.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.25 });
    const nightFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(MICRO_LIFE_HIGH_COUNT);
    expect(pass.lastUsedF16).toBe(expectF16);
    expect(sumRgb(nightFrame.rgba)).toBeGreaterThan(150);

    // 2b. Reduced motion freezes fireflies/pollen to exact 0-byte pixel diff across +40 s.
    pass.setReducedMotion(true);
    const frozenA = await captureFrame(r);
    expect(sumRgb(frozenA.rgba)).toBeGreaterThan(100);
    view.set({ timeS: 54.2 }, true);
    const frozenB = await captureFrame(r);
    expect(maxByteDiff(frozenA.rgba, frozenB.rgba)).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 14.2 }, true);

    // 3. Atmospheric daylight pollen + wind debris draw cleanly too.
    pass.setDebugOverride({ skyLight: 0.95, sunVisible: 1, gustStrength: 0.8 });
    const dayFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(MICRO_LIFE_HIGH_COUNT);
    expect(sumRgb(dayFrame.rgba)).toBeGreaterThan(40);

    // 4. Warm CPU encode stays well under 0.5 ms (10x rule-9 guard < 50 ms).
    const m = await measureBudget(() => r.frame());
    console.log(
      `[micro-life] warm frame CPU best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after runner factor ${m.runnerFactor.toFixed(2)} f16=${pass.usingF16} sw=${isSoftware} (budget 0.5 ms)`,
    );
    if (!isSoftware) {
      expect(m.normalisedMs).toBeLessThan(50);
    }

    // 4b. O'Neill Option B 3L+3W glass bay skips with 0 GPU draws while land strip draws cleanly.
    const banded = ONEILL_CYLINDER_PRESETS['island-three-banded'];
    const optBRing = {
      ...ring,
      radiusM: banded.radiusM,
      widthM: banded.widthM,
      circumferenceM: banded.circumferenceM,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    r.setRing(optBRing);
    const glassAbsS = 0.25 * optBRing.circumferenceM;
    const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
    view.set({ ts0: glassTs0, s: glassAbsS - glassTs0 * TILE_BASE_M, u: 0, h: 4 }, true);
    const glassFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(sumRgb(glassFrame.rgba)).toBe(0);

    const landAbsS = 0.083 * optBRing.circumferenceM;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    view.set({ ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M, u: 0, h: 4 }, true);
    await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(MICRO_LIFE_HIGH_COUNT);
    expect(pass.lastUsedF16).toBe(expectF16);

    view.set({ ts0: 0, s: 120, u: 40, h: 4, timeS: 14.2 }, true);
    expect(await device.popErrorScope()).toBeNull();

    // 5. Reversed-Z near occluder (depth = 0.99) occludes every particle cleanly.
    const occPass = createMicroLife() as MicroLifePass;
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'micro-life', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    occPass.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);
  });

  it('coalesces into preceding depthless Clouds-order pass, preserves reversed-Z occlusion, and skips coalescing when hasDepth=true (#736 PR 2/2)', async () => {
    const ring = { ...debugRing(), seed: 424242n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 120,
        u: 40,
        h: 4,
        yaw: 0.25,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 14.2,
      },
      true,
    );

    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-clouds-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depthless-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        });
        rp.end();
      },
      destroy() {},
    });

    const depthHost = (): RenderPass => ({
      name: 'test-depth-atmo-host',
      order: PASS_ORDER.atmosphere,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depth-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        rp.end();
      },
      destroy() {},
    });

    // 1. Depthless host (matches CloudsPass composite) + unoccluded MicroLifePass.
    const passNoDepth = createMicroLife() as MicroLifePass;
    const rNoDepth = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'micro-life', module: { default: () => passNoDepth, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rNoDepth);
    rNoDepth.setRing(ring);
    await rNoDepth.start();
    passNoDepth.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.25 });
    const noDepthFrame = await captureFrame(rNoDepth);
    expect(passNoDepth.lastCoalesced).toBe(true);
    expect(passNoDepth.lastInstanceCount).toBe(MICRO_LIFE_HIGH_COUNT);
    expect(sumRgb(noDepthFrame.rgba)).toBeGreaterThan(150);

    // 2. Depthless host + near occluder (0.99): texture_depth_2d read still occludes all particles.
    const passNoDepthOcc = createMicroLife() as MicroLifePass;
    const rNoDepthOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'micro-life', module: { default: () => passNoDepthOcc, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rNoDepthOcc);
    rNoDepthOcc.setRing(ring);
    await rNoDepthOcc.start();
    passNoDepthOcc.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });
    const noDepthOccFrame = await captureFrame(rNoDepthOcc);
    expect(passNoDepthOcc.lastCoalesced).toBe(true);
    expect(sumRgb(noDepthOccFrame.rgba)).toBe(0);

    const writableDepthHost = (): RenderPass => ({
      name: 'test-writable-depth-host',
      order: PASS_ORDER.water,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'writable-depth-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: {
            view: ctx.depthView,
            depthLoadOp: 'load',
            depthStoreOp: 'store',
            depthReadOnly: false,
          },
        });
        rp.end();
      },
      destroy() {},
    });

    // 3. Read-only depth host (AtmospherePass, hasDepth=true, hasReadOnlyDepth=true): coalesces cleanly
    //    into the shared pass while preserving reversed-Z depth occlusion (#2080).
    const passDepth = createMicroLife() as MicroLifePass;
    const rDepth = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'test-depth-atmo-host', module: { default: depthHost } },
        { id: 'micro-life', module: { default: () => passDepth, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rDepth);
    rDepth.setRing(ring);
    await rDepth.start();
    passDepth.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });
    const depthOccFrame = await captureFrame(rDepth);
    expect(passDepth.lastCoalesced).toBe(true);
    expect(sumRgb(depthOccFrame.rgba)).toBe(0);

    // 3b. Writable depth host (hasDepth=true, hasReadOnlyDepth=false): falls back standalone safely.
    const passWritableDepth = createMicroLife() as MicroLifePass;
    const rWritableDepth = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'test-writable-depth-host', module: { default: writableDepthHost } },
        { id: 'micro-life', module: { default: () => passWritableDepth, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rWritableDepth);
    rWritableDepth.setRing(ring);
    await rWritableDepth.start();
    passWritableDepth.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });
    const writableOccFrame = await captureFrame(rWritableDepth);
    expect(passWritableDepth.lastCoalesced).toBe(false);
    expect(sumRgb(writableOccFrame.rgba)).toBe(0);

    // 4. Coalesced sharedColorPass under 2x TAA dynamic resolution (internal 128x72 vs output 256x144)
    //    must size viewport/scissor to internal targets with zero WebGPU validation errors (#1290).
    const gpu = await createGpu();
    const { device } = gpu;
    const colorTex = device.createTexture({
      size: { width: 128, height: 72 },
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTex = device.createTexture({
      size: { width: 128, height: 72 },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const dynPass = createMicroLife() as MicroLifePass;
    try {
      await dynPass.init(device, ring);
      dynPass.setDebugOverride({ skyLight: 0.02, sunVisible: 0, gustStrength: 0.5 });
      device.pushErrorScope('validation');
      const enc = device.createCommandEncoder();
      const rp = enc.beginRenderPass({
        colorAttachments: [{ view: colorTex.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      dynPass.encode({
        device,
        encoder: enc,
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        frameUniforms: frameBuf,
        view: { ts0: 0, s: 120, u: 30, h: 12, yaw: 0.25, pitch: 0.05, fovRad: 1.15, timeS: 4.2 },
        origin: { absS: 120, u: 30, h: 12 },
        ring,
        timeS: 4.2,
        quality: 'high',
        width: 256,
        height: 144,
        targets: { internalWidth: 128, internalHeight: 72, outputWidth: 256, outputHeight: 144 },
        sharedColorPass: { encoder: rp, hasDepth: false },
      } as unknown as HifiFrameContext);
      rp.end();
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
      const err = await device.popErrorScope();
      expect(err).toBeNull();
      expect(dynPass.lastCoalesced).toBe(true);
    } finally {
      dynPass.destroy();
      frameBuf.destroy();
      depthTex.destroy();
      colorTex.destroy();
      device.destroy();
    }
  });
});
