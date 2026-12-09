import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import {
  buildTractorBeamsShaderWgsl,
  createTractorBeamsPass,
  flag,
  TRACTOR_BEAMS_PASS_ORDER,
  TRACTOR_BEAMS_SHADER_WGSL,
} from './pass.ts';

function rgbTotals(rgba: Uint8Array): { total: number; lit: number } {
  let total = 0;
  let lit = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const sum = (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
    total += sum;
    if (sum > 6) lit++;
  }
  return { total, lit };
}

function diffRgbPixels(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
      changed++;
    }
  }
  return changed;
}

function depthOccluderPass(depthClearValue: number): RenderPass {
  return {
    name: 'test-tractor-depth-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('TractorBeamsPass (WebGPU, ?flags=tractor-beams)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('compiles f32 & f16 WGSL, renders holographic docking beams on Metal 3, animates sharply at t=43200, freezes on reducedMotion, and honors Option B windows', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'tractor-beams')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'tractor-beams')).toBe(true);
    expect(TRACTOR_BEAMS_PASS_ORDER).toBe(PASS_ORDER.clouds + 101);

    const ring = { ...debugRing(), seed: 369421n };
    const wreckedRing = { ...ring, condition: 'wrecked' as const };
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 95, yaw: 0, pitch: 0.08, fovRad: 1.15, timeS: 10.0 }, true);

    const pass = createTractorBeamsPass({
      groundSampler: () => 22,
      packOptions: { spawnChance: 0.92, minDistM: 50, maxDistM: 4200 },
    });

    const r = new Renderer({
      size: { width: 192, height: 108 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'tractor-beams', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(wreckedRing);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    if (device) {
      const mod32 = device.createShaderModule({
        label: 'tractor-beams-f32-smoke',
        code: TRACTOR_BEAMS_SHADER_WGSL,
      });
      const info32 = await mod32.getCompilationInfo();
      expect(info32.messages.filter((m) => m.type === 'error')).toEqual([]);

      if (device.features.has('shader-f16')) {
        const mod16 = device.createShaderModule({
          label: 'tractor-beams-f16-smoke',
          code: buildTractorBeamsShaderWgsl(true),
        });
        const info16 = await mod16.getCompilationInfo();
        expect(info16.messages.filter((m) => m.type === 'error')).toEqual([]);
      }
    }

    // 1. Wrecked & underground fast-skips emit 0 draws & 0 pixels.
    const wreckedFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('wrecked');
    expect(rgbTotals(wreckedFrame.rgba).total).toBe(0);

    r.setRing(ring);
    view.set({ h: -25 }, true);
    const ugFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('underground');
    expect(rgbTotals(ugFrame.rgba).total).toBe(0);
    view.set({ h: 95 }, true);

    // 2. Active holographic beams + ascending guidance rings draw cleanly.
    pass.setDebugOverride({ sunElevRad: 0.7, sunVisible: 1.0 });
    const dayFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.visibleCount).toBeGreaterThan(4);
    expect(rgbTotals(dayFrame.rgba).lit).toBeGreaterThan(40);
    if (device?.features.has('shader-f16')) {
      expect(pass.stats.usedF16).toBe(true);
    }

    // 3. Sharp ascending pulse animation at midday t = 43_200 -> 43_200.6, vs 0-px reducedMotion freeze.
    view.set({ timeS: 43_200.0 }, true);
    const midA = await captureFrame(r);
    view.set({ timeS: 43_200.6 }, true);
    const midB = await captureFrame(r);
    expect(diffRgbPixels(midA.rgba, midB.rgba)).toBeGreaterThan(10);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const frozenA = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const frozenB = await captureFrame(r);
    expect(rgbTotals(frozenA.rgba).lit).toBeGreaterThan(40);
    expect(diffRgbPixels(frozenA.rgba, frozenB.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 4. O'Neill Option B glass window exclusion: Window Strip 1 vs Land Strip 0.
    const oneillOptionB: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };
    r.setRing(oneillOptionB);
    pass.setPackOptions({ minDistM: 40, maxDistM: 900, spawnChance: 0.92 });
    view.set(
      {
        ts0: 0,
        s: oneillOptionB.circumferenceM * (1.5 / 6),
        u: 0,
        h: 120,
        yaw: Math.PI * 0.5,
        pitch: 0.08,
        fovRad: 1.1,
        timeS: 10.0,
      },
      true,
    );
    const winFrame = await captureFrame(r);
    expect(pass.stats.visibleCount).toBe(0);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('no-beams');
    expect(rgbTotals(winFrame.rgba).total).toBe(0);

    view.set(
      {
        ts0: 0,
        s: oneillOptionB.circumferenceM * (0.5 / 6),
        u: 0,
        h: 120,
        yaw: Math.PI * 0.5,
        pitch: 0.08,
        fovRad: 1.1,
        timeS: 10.0,
      },
      true,
    );
    const landFrame = await captureFrame(r);
    expect(pass.stats.visibleCount).toBeGreaterThan(0);
    expect(pass.stats.drawCalls).toBe(1);
    expect(rgbTotals(landFrame.rgba).total).toBeGreaterThan(0);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // 5. Reversed-Z occlusion check.
    const occPass = createTractorBeamsPass({
      groundSampler: () => 22,
      packOptions: { spawnChance: 0.92, minDistM: 50, maxDistM: 4200 },
    });
    occPass.setDebugOverride({ sunElevRad: 0.7, sunVisible: 1.0 });
    view.set({ ts0: 0, s: 0, u: 0, h: 95, yaw: 0, pitch: 0.08, fovRad: 1.15, timeS: 10 }, true);
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-tractor-depth-occluder', module: { default: () => depthOccluderPass(0.5) } },
        { id: 'tractor-beams', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.stats.drawCalls).toBe(1);
    expect(rgbTotals(occFrame.rgba).total).toBe(0);
  });

  it('meets GPU timestamp & normalized CPU encode budgets on hardware GPUs (with SwiftShader CI cap)', async () => {
    const ring = { ...debugRing(), seed: 369421n };
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 95, yaw: 0, pitch: 0.08, fovRad: 1.15, timeS: 10.0 }, true);

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createTractorBeamsPass({ groundSampler: () => 22 });
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'tractor-beams', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createTractorBeamsPass({ groundSampler: () => 22 });
    benchPass.setDebugOverride({ sunElevRad: 0.7, sunVisible: 1.0 });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'tractor-beams', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    const cpuBudget = await measureBudget(() => rBench.frame(1016.67), {
      rounds: isSoftware ? 6 : 20,
      warmups: 3,
      pauseMs: 1,
    });
    console.info(
      `[tractor-beams/browser] CPU frame: normalised=${cpuBudget.normalisedMs.toFixed(4)}ms rawMedian=${cpuBudget.ms.toFixed(4)}ms factor=${cpuBudget.runnerFactor.toFixed(2)} sw=${isSoftware}`,
    );
    expect(cpuBudget.normalisedMs).toBeLessThan(isSoftware ? 50.0 : 5.0);

    const hist = obs.hist('gpu.tractor-beams');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(2000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(benchPass.stats.drawCalls).toBe(1);
    expect(benchPass.stats.visibleCount).toBeGreaterThan(0);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      console.info(
        `gpu.tractor-beams ${isSoftware ? '320x180' : '1080p'} high (f16=${benchPass.stats.usedF16}, sw=${isSoftware}, count=${benchPass.stats.visibleCount}): p50=${p50.toFixed(4)}ms p95=${p95.toFixed(4)}ms (n=${hist.count})`,
      );
      expect(p50).toBeLessThan(isSoftware ? 25.0 : 0.6);
    }
  });
});
