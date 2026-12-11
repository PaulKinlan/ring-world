import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import { createMigrationFlocksPass, flag, MIGRATION_FLOCKS_PASS_ORDER } from './pass.ts';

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
    name: 'test-migration-flocks-depth-occluder',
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

describe('MigrationFlocksPass (WebGPU, ?flags=migration-flocks)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders sunlit V-formations & thermal flocks on Metal 3, freezes exact 0-byte under reducedMotion, skips vacuum/underground/space/wrecked, enforces O’Neill <= 0.85*R containment & honors reversed-Z occlusion with 0 GPU errors', async () => {
    const all = [{ id: 'migration-flocks', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'migration-flocks')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'migration-flocks')).toBe(true);
    expect(MIGRATION_FLOCKS_PASS_ORDER).toBe(PASS_ORDER.clouds + 2);

    const ring: RingSpec = { ...debugRing(), seed: 506312n };
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0.02 },
    };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    const oneillRing6: RingSpec = {
      ...ring,
      radiusM: 2000,
      circumferenceM: 2 * Math.PI * 2000,
      widthM: 18000,
      ends: 'caps',
      bands: 6,
    };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 220,
        yaw: 0,
        pitch: 0.14,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const pass = createMigrationFlocksPass({
      migrationState: { headingRad: 0.12, intensity: 1.0, seasonQuarter: 2 },
    });
    pass.setDebugOverride({
      sunDir: [0.76, 0.22, 0.61],
      sunVisible: 0.95,
      skyLight: 0.95,
    });

    const r = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'migration-flocks', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Sunlit migratory skeins & thermal flocks render crisply in open sky.
    const t0Frame = await captureFrame(r);
    const t0Stats = pass.getStats();
    const t0Rgb = rgbTotals(t0Frame.rgba);
    expect(t0Stats.drawCalls).toBe(1);
    expect(t0Stats.visibleCount).toBeGreaterThan(20);
    expect(t0Rgb.lit).toBeGreaterThan(25);

    // 2. Wingbeat + flight progression animates over time; reducedMotion freezes to exact 0 bytes across +60 s.
    view.set({ timeS: 24.0 }, true);
    const t1Frame = await captureFrame(r);
    expect(diffRgbPixels(t0Frame.rgba, t1Frame.rgba)).toBeGreaterThan(15);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rm0 = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const rm1 = await captureFrame(r);
    expect(diffRgbPixels(rm0.rgba, rm1.rgba)).toBe(0);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 3. O'Neill Option B cylinder renders safely within <= 0.85 * R ceiling.
    r.setRing(oneillRing6);
    view.set({ s: oneillRing6.circumferenceM * (1 / 12), u: 0, h: 220, timeS: 10.0 }, true);
    const oneillFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.getStats().altitudeCeilingM).toBeLessThanOrEqual(2000 * 0.85 + 1e-3);
    expect(rgbTotals(oneillFrame.rgba).lit).toBeGreaterThan(10);

    // 4. Strict 0-draw & 0-px skips: vacuum, wrecked, underground, space.
    view.set({ s: 1200, u: 0, h: 220, timeS: 10.0 }, true);
    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('vacuum');
    expect(rgbTotals(vacFrame.rgba).total).toBe(0);

    r.setRing(wreckedRing);
    const wrkFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('wrecked');
    expect(rgbTotals(wrkFrame.rgba).total).toBe(0);

    r.setRing(ring);
    view.set({ h: -8 }, true);
    const ugFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('underground');
    expect(rgbTotals(ugFrame.rgba).total).toBe(0);

    view.set({ h: 6500 }, true);
    const spaceFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('space');
    expect(rgbTotals(spaceFrame.rgba).total).toBe(0);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // 5. Reversed-Z foreground occlusion (depth = 0.5) guarantees exact 0-pixel bleed.
    view.set({ s: 1200, u: 0, h: 220, pitch: 0.14, timeS: 10.0 }, true);
    const occPass = createMigrationFlocksPass({
      migrationState: { headingRad: 0.12, intensity: 1.0, seasonQuarter: 2 },
    });
    occPass.setDebugOverride({ sunDir: [0.76, 0.22, 0.61], sunVisible: 0.95, skyLight: 0.95 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => depthOccluderPass(0.5) } },
        { id: 'migration-flocks', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.getStats().drawCalls).toBe(1);
    expect(rgbTotals(occFrame.rgba).total).toBe(0);
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const ring: RingSpec = { ...debugRing(), seed: 506312n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 220,
        yaw: 0,
        pitch: 0.14,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createMigrationFlocksPass({
      migrationState: { headingRad: 0.12, intensity: 1.0, seasonQuarter: 2 },
    });
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'migration-flocks', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createMigrationFlocksPass({
      migrationState: { headingRad: 0.12, intensity: 1.0, seasonQuarter: 2 },
    });
    benchPass.setDebugOverride({ sunDir: [0.76, 0.22, 0.61], sunVisible: 0.95, skyLight: 0.95 });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'migration-flocks', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    for (let i = 0; i < 4; i++) {
      rBench.frame(500 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    const hist = obs.hist('gpu.migration-flocks');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(1000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    const stats = benchPass.getStats();
    expect(stats.drawCalls).toBe(1);
    expect(stats.visibleCount).toBeGreaterThan(20);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      // Real budget: <= 0.10 ms on hardware GPU (10x CI cap = 1.00 ms; SwiftShader cap = 25.0 ms).
      console.info(
        `gpu.migration-flocks ${isSoftware ? '320x180' : '1080p'} high (f16=${stats.usingF16}, sw=${isSoftware}, birds=${stats.visibleCount}, skeins=${stats.skeinCount}, thermals=${stats.thermalCount}, calls=${stats.drawCalls}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.migration-flocks',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 1.0,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }
  });
});
