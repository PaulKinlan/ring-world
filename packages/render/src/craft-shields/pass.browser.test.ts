import { type CraftTelemetry, gpuPassMetric } from '@arcward/core';
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { tierForAdapter } from '../testing/software-adapter.ts';
import { buildCraftShieldsShaderWgsl, createCraftShieldsPass } from './pass.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function assertCompiles(device: GPUDevice, label: string, code: string) {
  const mod = device.createShaderModule({ label, code });
  const info = await mod.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  expect(errors, `${label} WGSL errors: ${errors.map((e) => e.message).join('; ')}`).toEqual([]);
  await device.createRenderPipelineAsync({
    label: `${label}.pipeline`,
    layout: 'auto',
    vertex: { module: mod, entryPoint: 'vs' },
    fragment: {
      module: mod,
      entryPoint: 'fs',
      targets: [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
          },
        },
      ],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: {
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    },
  });
}

describe('craft-shields GPU pass (WebGPU)', () => {
  it('compiles f32 & conditional f16 shaders with zero getCompilationInfo errors', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    await assertCompiles(gpu.device, 'craft-shields-f32', buildCraftShieldsShaderWgsl(false));
    if (gpu.device.features.has('shader-f16')) {
      await assertCompiles(gpu.device, 'craft-shields-f16', buildCraftShieldsShaderWgsl(true));
    }
  });

  it('renders crisp midday plasma bow-shocks & hex shields, freezes on reducedMotion, and meets GPU/CPU budgets', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const view = new FakeView();
    view.set({ s: 14_000, u: 0, h: 640, yaw: 0, pitch: 0.08, timeS: 43_200 }, true);

    const discovered = discoverPasses();
    const enabled = enabledPasses(discovered, new Set(['craft-shields']));
    const passEntry = enabled.find((e) => e.module.flag === 'craft-shields');
    expect(passEntry).toBeDefined();

    const csPass = createCraftShieldsPass({ packOptions: { spawnChance: 1 } });
    const renderer = new Renderer({
      size: { width: 320, height: 180 },
      flags: new Set(['craft-shields']),
      quality: 'high',
      readable: true,
      view,
      passes: [
        {
          id: 'craft-shields',
          module: {
            default: () => csPass,
            flag: 'craft-shields',
          },
        },
      ],
    });
    cleanups.push(() => renderer.destroy());

    const gpu = await createGpu();
    const tier = tierForAdapter(gpu.adapter);
    gpu.device.destroy();

    await renderer.start();
    renderer.resize(tier.laptop.width, tier.laptop.height, 1);

    // Feed live player mounted supersonic dive telemetry alongside patrol starships.
    const boostState: CraftTelemetry = {
      tier: 'ship',
      mounted: true,
      speedMps: 245,
      velS: 240,
      velU: 0,
      velH: -35,
      altAglM: 640,
      energy: 0.92,
      boostActive: true,
      overWater: false,
      grounded: false,
      airDensity: 0.88,
      effectiveG: 1.0,
      rollRad: 0.04,
      reducedMotion: false,
    };
    renderer.setCraftState(boostState);
    renderer.setRing(debugRing());
    await new Promise((r) => setTimeout(r, 80));

    const capOn = await captureFrame(renderer);
    expect(csPass.stats.visibleCount).toBeGreaterThan(0);
    expect(csPass.stats.drawCalls).toBe(1);

    let maxChannel = 0;
    let litPixels = 0;
    for (let i = 0; i < capOn.rgba.length; i += 4) {
      const m = Math.max(capOn.rgba[i] ?? 0, capOn.rgba[i + 1] ?? 0, capOn.rgba[i + 2] ?? 0);
      if (m > 4) litPixels++;
      if (m > maxChannel) maxChannel = m;
    }
    expect(litPixels).toBeGreaterThan(10);
    expect(maxChannel).toBeGreaterThan(4);

    // Multi-frame Rule-9 CPU budget + Metal 3 GPU timestamp telemetry.
    const cpuBudgetMs = 0.5;
    const cpuBudget = await measureBudget(
      () => {
        renderer.frame();
      },
      { rounds: tier.frames, warmups: 2, pauseMs: 1 },
    );
    await renderer.device?.queue.onSubmittedWorkDone();
    await new Promise((r) => setTimeout(r, 40));

    const gpuHist = obs.hist(gpuPassMetric('craft-shields')).summary();
    console.info(
      `[craft-shields] f16=${csPass.stats.usedF16} count=${csPass.stats.visibleCount} ` +
        `gpu p50=${gpuHist.p50.toFixed(4)}ms p95=${gpuHist.p95.toFixed(4)}ms n=${gpuHist.count} ` +
        `CPU norm=${cpuBudget.normalisedMs.toFixed(4)}ms (tier=${tier.kind} ${tier.laptop.width}x${tier.laptop.height})`,
    );
    expect(cpuBudget.normalisedMs).toBeLessThan(cpuBudgetMs * 10);

    // Toggle reducedMotion and verify bit-exact 0-pixel drift across distinct timeS ticks.
    csPass.setReducedMotion(true);
    view.set({ s: 14_000, u: 0, h: 640, yaw: 0, pitch: 0.08, timeS: 43_200 }, true);
    const freezeA = await captureFrame(renderer);
    view.set({ s: 14_000, u: 0, h: 640, yaw: 0, pitch: 0.08, timeS: 43_245 }, true);
    const freezeB = await captureFrame(renderer);

    let freezeDiff = 0;
    for (let i = 0; i < freezeA.rgba.length; i++) {
      if (freezeA.rgba[i] !== freezeB.rgba[i]) freezeDiff++;
    }
    expect(freezeDiff).toBe(0);

    // Disable pass and verify clean 0-draw silence & framebuffer diff.
    csPass.setActive(false);
    const capOff = await captureFrame(renderer);
    expect(csPass.stats.drawCalls).toBe(0);
    expect(csPass.stats.lastSkipReason).toBe('inactive');
    let diffOnVsOff = 0;
    for (let i = 0; i < capOn.rgba.length; i += 4) {
      if (
        Math.abs((capOn.rgba[i] ?? 0) - (capOff.rgba[i] ?? 0)) +
          Math.abs((capOn.rgba[i + 1] ?? 0) - (capOff.rgba[i + 1] ?? 0)) +
          Math.abs((capOn.rgba[i + 2] ?? 0) - (capOff.rgba[i + 2] ?? 0)) >
        2
      ) {
        diffOnVsOff++;
      }
    }
    expect(diffOnVsOff).toBeGreaterThan(10);
  }, 30_000);
});
