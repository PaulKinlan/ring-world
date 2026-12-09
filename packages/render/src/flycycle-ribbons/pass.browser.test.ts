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
  buildFlycycleRibbonsShaderWgsl,
  createFlycycleRibbonsPass,
  FLYCYCLE_RIBBONS_PASS_ORDER,
  FLYCYCLE_RIBBONS_SHADER_WGSL,
  flag,
} from './pass.ts';

function rgbTotals(rgba: Uint8Array): {
  r: number;
  g: number;
  b: number;
  total: number;
  lit: number;
} {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const cr = rgba[i] ?? 0;
    const cg = rgba[i + 1] ?? 0;
    const cb = rgba[i + 2] ?? 0;
    r += cr;
    g += cg;
    b += cb;
    if (cr + cg + cb > 6) lit++;
  }
  return { r, g, b, total: r + g + b, lit };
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
    name: 'test-flycycle-depth-occluder',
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

describe('FlycycleRibbonsPass (WebGPU, ?flags=flycycle-ribbons)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('compiles f32 & f16 WGSL, renders glowing ion-glide ribbons on Metal 3, stays crisp at t=43200, freezes under reducedMotion, and excludes Option B windows', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'flycycle-ribbons')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'flycycle-ribbons')).toBe(true);
    expect(FLYCYCLE_RIBBONS_PASS_ORDER).toBe(PASS_ORDER.clouds + 113);

    const ring = { ...debugRing(), seed: 368519n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing = { ...ring, condition: 'wrecked' as const };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 180,
        yaw: 0,
        pitch: 0.14,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const pass = createFlycycleRibbonsPass({
      packOptions: { spawnChance: 0.92, minDistM: 180, maxDistM: 6500 },
    });

    const r = new Renderer({
      size: { width: 192, height: 108 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'flycycle-ribbons', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // Verify getCompilationInfo on f32 fallback (and f16 if supported).
    if (device) {
      const mod32 = device.createShaderModule({
        label: 'flycycle-ribbons-f32-smoke',
        code: FLYCYCLE_RIBBONS_SHADER_WGSL,
      });
      const info32 = await mod32.getCompilationInfo();
      expect(info32.messages.filter((m) => m.type === 'error')).toEqual([]);

      if (device.features.has('shader-f16')) {
        const mod16 = device.createShaderModule({
          label: 'flycycle-ribbons-f16-smoke',
          code: buildFlycycleRibbonsShaderWgsl(true),
        });
        const info16 = await mod16.getCompilationInfo();
        expect(info16.messages.filter((m) => m.type === 'error')).toEqual([]);
      }
    }

    // 1. Airless, wrecked, and underground fast-skips emit 0 draws & 0 pixels.
    const vacFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('vacuum');
    expect(rgbTotals(vacFrame.rgba).total).toBe(0);

    r.setRing(wreckedRing);
    const wreckedFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('wrecked');
    expect(rgbTotals(wreckedFrame.rgba).total).toBe(0);

    r.setRing(ring);
    view.set({ h: -30 }, true);
    const ugFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('underground');
    expect(rgbTotals(ugFrame.rgba).total).toBe(0);
    view.set({ h: 180 }, true);

    // 2. Daytime cerulean-cyan / golden-amber ion contrail ribbons.
    pass.setDebugOverride({ sunElevRad: 0.72, sunVisible: 1.0 });
    const dayFrame = await captureFrame(r);
    const dayTotals = rgbTotals(dayFrame.rgba);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.visibleCount).toBeGreaterThan(4);
    expect(dayTotals.lit).toBeGreaterThan(80);
    if (device?.features.has('shader-f16')) {
      expect(pass.stats.usedF16).toBe(true);
    }

    // 3. Twilight glow increases warm R ratio vs noon blue tint.
    pass.setDebugOverride({ sunElevRad: 0.04, sunVisible: 0.95 });
    const twilightFrame = await captureFrame(r);
    const twilightTotals = rgbTotals(twilightFrame.rgba);
    expect(twilightTotals.lit).toBeGreaterThan(60);
    expect(twilightTotals.r / Math.max(1, twilightTotals.b)).toBeGreaterThan(
      dayTotals.r / Math.max(1, dayTotals.b),
    );

    // 4. Midday timeS = 43_200 animation remains sharp without f16 phase quantization,
    //    and reducedMotion freezes 100% identically across +60 s.
    pass.setDebugOverride({ sunElevRad: 0.72, sunVisible: 1.0 });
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
    expect(rgbTotals(frozenA.rgba).lit).toBeGreaterThan(80);
    expect(diffRgbPixels(frozenA.rgba, frozenB.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 5. O'Neill Option B glass window exclusion: Window Strip 1 vs Land Strip 0.
    const oneillOptionB: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };
    r.setRing(oneillOptionB);
    pass.setPackOptions({ minDistM: 180, maxDistM: 1100, spawnChance: 0.92 });
    view.set(
      {
        ts0: 0,
        s: oneillOptionB.circumferenceM * (1.5 / 6),
        u: 0,
        h: 300,
        yaw: Math.PI * 0.5,
        pitch: 0.18,
        fovRad: 1.1,
        timeS: 10.0,
      },
      true,
    );
    const winFrame = await captureFrame(r);
    expect(pass.stats.visibleCount).toBe(0);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('no-ribbons');
    expect(rgbTotals(winFrame.rgba).total).toBe(0);

    view.set(
      {
        ts0: 0,
        s: oneillOptionB.circumferenceM * (0.5 / 6),
        u: 0,
        h: 300,
        yaw: Math.PI * 0.5,
        pitch: 0.18,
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

    // 6. Reversed-Z near occluder (depth = 0.5) cleanly occludes distant ribbons.
    const occPass = createFlycycleRibbonsPass({
      packOptions: { spawnChance: 0.92, minDistM: 180, maxDistM: 6500 },
    });
    occPass.setDebugOverride({ sunElevRad: 0.72, sunVisible: 1.0 });
    view.set({ ts0: 0, s: 0, u: 0, h: 180, yaw: 0, pitch: 0.14, fovRad: 1.15, timeS: 10 }, true);
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-flycycle-depth-occluder', module: { default: () => depthOccluderPass(0.5) } },
        { id: 'flycycle-ribbons', module: { default: () => occPass, flag } },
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
    const ring = { ...debugRing(), seed: 368519n };
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 180, yaw: 0, pitch: 0.14, fovRad: 1.15, timeS: 10.0 }, true);

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createFlycycleRibbonsPass();
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'flycycle-ribbons', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createFlycycleRibbonsPass();
    benchPass.setDebugOverride({ sunElevRad: 0.72, sunVisible: 1.0 });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'flycycle-ribbons', module: { default: () => benchPass, flag } }],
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
      `[flycycle-ribbons/browser] CPU frame: normalised=${cpuBudget.normalisedMs.toFixed(4)}ms rawMedian=${cpuBudget.ms.toFixed(4)}ms factor=${cpuBudget.runnerFactor.toFixed(2)} sw=${isSoftware}`,
    );
    expect(cpuBudget.normalisedMs).toBeLessThan(isSoftware ? 50.0 : 5.0);

    const hist = obs.hist('gpu.flycycle-ribbons');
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
        `gpu.flycycle-ribbons ${isSoftware ? '320x180' : '1080p'} high (f16=${benchPass.stats.usedF16}, sw=${isSoftware}, count=${benchPass.stats.visibleCount}): p50=${p50.toFixed(4)}ms p95=${p95.toFixed(4)}ms (n=${hist.count})`,
      );
      expect(p50).toBeLessThan(isSoftware ? 25.0 : 0.6);
    }
  });
});
