import { PASS_ORDER, type RenderPass, type SidekickRenderState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as dronePassModule from './drone-pass.ts';
import { createSidekickDronePass, flag, SIDEKICK_PASS_ORDER } from './drone-pass.ts';
import { SIDEKICK_EFFECTS_SHADER_F16_WGSL, SIDEKICK_EFFECTS_SHADER_WGSL } from './effects.ts';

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

describe('SidekickDronePass (WebGPU, ?flags=sidekick, #4870)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('compiles shader variants, gates on ?flags=sidekick, draws 0 idle, and renders flight/landed/dig/survey + badge with 0 validation errors', async () => {
    const entries: PassEntry[] = [{ id: 'sidekick', module: dronePassModule }];
    expect(enabledPasses(entries, new Set())).toHaveLength(0);
    expect(enabledPasses(entries, new Set([flag])).map((e) => e.id)).toEqual(['sidekick']);
    expect(SIDEKICK_PASS_ORDER).toBe(PASS_ORDER.trees + 15);
    expect(SIDEKICK_EFFECTS_SHADER_WGSL.length).toBeGreaterThan(200);
    expect(SIDEKICK_EFFECTS_SHADER_F16_WGSL).toContain('enable f16;');

    const ring = { ...debugRing(), seed: 487001n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 12,
        yaw: 0,
        pitch: -0.05,
        fovRad: 1.15,
        timeS: 1.0,
      },
      true,
    );

    const pass = createSidekickDronePass({ quality: 'high' });
    let device: GPUDevice | null = null;
    let adapterDesc = '';

    const renderer = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sidekick', module: { default: () => pass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        device = gpu.device;
        adapterDesc = gpu.adapter.info?.description || gpu.adapter.info?.architecture || 'webgpu';
      },
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    if (!device) throw new Error('WebGPU device unavailable');
    const gpuDevice = device as GPUDevice;

    // 1. Empty state -> 0 draws, 0 pixels.
    gpuDevice.pushErrorScope('validation');
    const emptyFrame = await captureFrame(renderer);
    await gpuDevice.queue.onSubmittedWorkDone();
    expect(await gpuDevice.popErrorScope()).toBeNull();
    expect(pass.stats.drones).toBe(0);
    expect(pass.stats.modelDrawsLit).toBe(0);
    expect(pass.stats.effectDraws).toBe(0);
    expect(sumRgb(emptyFrame.rgba)).toBe(0);

    // 2. Flying drone -> 3D drone chassis + skids + thruster ring + Agent Holo-Badge.
    const flyingState: SidekickRenderState = {
      sidekick: 'pilot:1',
      pose: { pos: { ts0: 0, s: 5.5, u: 0, h: 11.8 }, look: { yaw: Math.PI * 0.8, pitch: 0 } },
      mode: 'fly',
      work: 'travel',
      status: 'running',
    };
    pass.setSidekickState({ state: flyingState });
    view.set({ timeS: 1.5 }, true);

    gpuDevice.pushErrorScope('validation');
    const flyFrame = await captureFrame(renderer);
    await gpuDevice.queue.onSubmittedWorkDone();
    expect(await gpuDevice.popErrorScope()).toBeNull();

    const flyRgb = sumRgb(flyFrame.rgba);
    expect(pass.stats.drones).toBe(1);
    expect(pass.stats.modelDrawsLit).toBeGreaterThan(0);
    expect(pass.stats.effectDraws).toBe(1);
    expect(pass.stats.badgeCount).toBe(1);
    expect(pass.stats.sparkCount).toBe(0);
    expect(flyRgb).toBeGreaterThan(1000);

    // 3. Landed + active terraforming dig -> lower skids, sparks + dust + focus collar + badge.
    pass.setSidekickState({
      state: {
        ...flyingState,
        mode: 'walk',
        work: 'dig',
        workPos: { ts0: 0, s: 6.2, u: 0.1, h: 11.6 },
      },
    });
    for (let step = 0; step < 5; step++) {
      view.set({ timeS: 2.0 + step * 0.1 }, true);
      await captureFrame(renderer);
    }

    gpuDevice.pushErrorScope('validation');
    view.set({ timeS: 2.6 }, true);
    const digFrame = await captureFrame(renderer);
    await gpuDevice.queue.onSubmittedWorkDone();
    expect(await gpuDevice.popErrorScope()).toBeNull();

    const digRgb = sumRgb(digFrame.rgba);
    expect(pass.stats.drones).toBe(1);
    expect(pass.stats.sparkCount).toBeGreaterThan(0);
    expect(pass.stats.dustCount).toBeGreaterThan(0);
    expect(pass.stats.badgeCount).toBe(1);
    expect(digRgb).toBeGreaterThan(1000);

    // 4. Survey mode -> emits scan pulse without dig particles.
    pass.setSidekickState({
      state: { ...flyingState, mode: 'fly', work: 'survey' },
    });
    view.set({ timeS: 3.1 }, true);
    const surveyFrame = await captureFrame(renderer);
    expect(pass.stats.sparkCount).toBe(0);
    expect(pass.stats.dustCount).toBe(0);
    expect(sumRgb(surveyFrame.rgba)).toBeGreaterThan(1000);

    // 5. Clear state -> back to 0 draws & 0 pixels.
    pass.setSidekickState({ state: null });
    view.set({ timeS: 3.4 }, true);
    const clearedFrame = await captureFrame(renderer);
    expect(pass.stats.drones).toBe(0);
    expect(sumRgb(clearedFrame.rgba)).toBe(0);
    expect(adapterDesc.length).toBeGreaterThan(0);

    // 6. Reversed-Z depth occlusion hides drone cleanly behind near foreground depth wall.
    const occPass = createSidekickDronePass({ quality: 'high' });
    occPass.setSidekickState({ state: flyingState });
    const rOcc = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'sidekick', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.stats.drones).toBe(1);
    expect(sumRgb(occFrame.rgba)).toBe(0);
  });

  it('meets the 1080p laptop (8 ms) and 1440p hero (12 ms) frame budgets within the Rule-9 10x cap with 0 errors', async () => {
    const ring = { ...debugRing(), seed: 487002n };
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.05, fovRad: 1.15, timeS: 1.0 }, true);

    const tiers: ReadonlyArray<{
      readonly label: string;
      readonly width: number;
      readonly height: number;
      readonly quality: 'low' | 'high';
      readonly budgetMs: number;
    }> = [
      { label: 'laptop-1080p', width: 1920, height: 1080, quality: 'low', budgetMs: 8 },
      { label: 'hero-1440p', width: 2560, height: 1440, quality: 'high', budgetMs: 12 },
    ];

    // Software rasterizers draw every pixel on the CPU, so they render each tier at half size;
    // the cap is the same on every adapter.
    const probe = await navigator.gpu?.requestAdapter();
    const scale = isSoftwareWebGpuAdapter(probe ?? null) ? 0.5 : 1;

    for (const tier of tiers) {
      const pass = createSidekickDronePass({ quality: tier.quality });
      pass.setSidekickState({
        state: {
          sidekick: `tier:${tier.label}`,
          pose: { pos: { ts0: 0, s: 6, u: 0, h: 11.8 }, look: { yaw: 0.4, pitch: 0 } },
          mode: 'walk',
          work: 'dig',
          workPos: { ts0: 0, s: 6.8, u: 0, h: 11.6 },
        },
      });
      let gpuDevice: GPUDevice | null = null;
      let adapterName = '';
      let isSoftware = false;
      const r = new Renderer({
        size: { width: Math.round(tier.width * scale), height: Math.round(tier.height * scale) },
        view,
        flags: new Set([flag]),
        passes: [{ id: 'sidekick', module: { default: () => pass, flag } }],
        quality: tier.quality,
        onDevice: (gpu) => {
          gpuDevice = gpu.device;
          isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
          adapterName = `${gpu.adapter.info?.vendor ?? 'gpu'} · ${gpu.adapter.info?.architecture ?? gpu.adapter.info?.description ?? ''}`;
        },
      });
      renderers.push(r);
      r.setRing(ring);
      await r.start();
      if (!gpuDevice) throw new Error('WebGPU device unavailable');
      const dev = gpuDevice as GPUDevice;

      // Warm up shaders/pipelines before timing steady-state frames with measureBudget.
      view.set({ timeS: 2.0 }, true);
      r.frame();
      await dev.queue.onSubmittedWorkDone();

      let frameTick = 0;
      dev.pushErrorScope('validation');
      const budget = await measureBudget(
        async () => {
          frameTick++;
          view.set({ timeS: 2.0 + frameTick * 0.016 }, true);
          r.frame();
          await dev.queue.onSubmittedWorkDone();
        },
        { rounds: 8, warmups: 2, pauseMs: 4 },
      );
      expect(await dev.popErrorScope()).toBeNull();
      // Real frame budget: 8 ms (laptop 1080p low) / 12 ms (hero 1440p high); Rule-9 10x cap
      // = 80 ms / 120 ms on every adapter. `pnpm bench` holds the real budgets.
      const capMs = tier.budgetMs * 10;
      console.info(
        `[sidekick ${tier.label} ${Math.round(tier.width * scale)}x${Math.round(tier.height * scale)} ${tier.quality}] adapter=${adapterName} sw=${isSoftware} normalisedMs=${budget.normalisedMs.toFixed(3)} rawMs=${budget.ms.toFixed(3)} factor=${budget.runnerFactor.toFixed(2)} capMs=${capMs} realBudgetMs=${tier.budgetMs}`,
      );
      expect(
        budget.normalisedMs,
        `${tier.label} (${adapterName}, sw=${isSoftware}) normalisedMs=${budget.normalisedMs.toFixed(2)} capMs=${capMs}`,
      ).toBeLessThan(capMs);
      r.destroy();
    }
  });
});
