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
import { createSeaSmokePass, flag, SEA_SMOKE_PASS_ORDER } from './pass.ts';
import { SEA_SMOKE_MAX_ALT_M, type SeaSmokeHeightSampler } from './placement.ts';

/** Open frigid fjord water (-18 m depth everywhere). */
const frigidFjordSampler: SeaSmokeHeightSampler = () => -18;
/** Dry alpine land (+24 m everywhere, zero fjord water). */
const dryLandSampler: SeaSmokeHeightSampler = () => 24;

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
    name: 'test-sea-smoke-depth-occluder',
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

describe('SeaSmokePass (WebGPU, ?flags=sea-smoke)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders silver-cyan fjord sea-smoke on Metal 3, hits warm 0-probe cache, freezes under reducedMotion, animates when unreduced, excludes non-polar/vacuum/wrecked/high-alt/land/O’Neill windows, and honors reversed-Z occlusion with 0 GPU errors', async () => {
    const all = [{ id: 'sea-smoke', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'sea-smoke')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'sea-smoke')).toBe(true);
    expect(SEA_SMOKE_PASS_ORDER).toBe(PASS_ORDER.clouds + 75);

    const fjordRing: RingSpec = {
      ...debugRing(),
      seed: 506385n,
      generator: 'alpine-fjord-v1',
    };
    const desertRing: RingSpec = { ...fjordRing, generator: 'desert-dunes-v1' };
    const vacuumRing: RingSpec = {
      ...fjordRing,
      atmosphere: { ...fjordRing.atmosphere, density: 0 },
    };
    const wreckedRing: RingSpec = { ...fjordRing, condition: 'wrecked' };
    const oneillRing: RingSpec = {
      ...fjordRing,
      radiusM: 3200,
      circumferenceM: 2 * Math.PI * 3200,
      widthM: 24000,
      ends: 'caps',
      bands: 6,
    };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 18,
        yaw: 0,
        pitch: -0.06,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const pass = createSeaSmokePass({
      heightSampler: frigidFjordSampler,
      packOptions: { spawnChance: 0.9 },
    });
    pass.setDebugOverride({
      sunDir: [0.95, 0.22, 0.21],
      sunVisible: 0.9,
      skyLight: 0.85,
    });

    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sea-smoke', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(desertRing);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Strict 0-draw & 0-px skips: non-polar, vacuum, wrecked, high-altitude, dry land.
    const desertFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('non-polar');
    expect(rgbTotals(desertFrame.rgba).total).toBe(0);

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

    r.setRing(fjordRing);
    view.set({ h: SEA_SMOKE_MAX_ALT_M + 80 }, true);
    const highFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('high-altitude');
    expect(rgbTotals(highFrame.rgba).total).toBe(0);

    view.set({ h: 18 }, true);
    pass.setHeightSampler(dryLandSampler);
    const dryFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('no-fjord-water');
    expect(rgbTotals(dryFrame.rgba).total).toBe(0);

    // 2. O'Neill Option B Window Strip skips with 0 draws & 0 RGB; Land Strip renders cleanly.
    pass.setHeightSampler(frigidFjordSampler);
    r.setRing(oneillRing);
    const circ = oneillRing.circumferenceM;
    view.set({ s: circ * (3 / 12), u: 0, h: 18, timeS: 10.0 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(rgbTotals(winFrame.rgba).total).toBe(0);

    // Defaulted capped `oneill-banded-v1` (omitted `bands`, cool red star) also excludes window strips
    const { bands: _omittedBands, ...oneillNoBands } = oneillRing;
    r.setRing({
      ...oneillNoBands,
      generator: 'oneill-banded-v1',
      star: { ...oneillRing.star, starClass: 'red', luminositySun: 0.2 },
    });
    const defWinFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(rgbTotals(defWinFrame.rgba).total).toBe(0);
    r.setRing(oneillRing);

    view.set({ s: circ * (1 / 12), u: 0, h: 18, timeS: 10.0 }, true);
    const landFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.getStats().visibleCount).toBeGreaterThan(0);
    expect(rgbTotals(landFrame.rgba).lit).toBeGreaterThan(250);

    // 3. Arctic fjord: silver-cyan curling steam renders, 2nd frame hits warm 0-probe cache,
    // animated steam curls across time, and reducedMotion freezes to exact 0 changed pixels.
    r.setRing(fjordRing);
    view.set({ s: 1200, u: 0, h: 18, timeS: 10.0 }, true);
    const t0Frame = await captureFrame(r);
    const t0Stats = pass.getStats();
    const t0Rgb = rgbTotals(t0Frame.rgba);
    expect(t0Stats.drawCalls).toBe(1);
    expect(t0Stats.visibleCount).toBeGreaterThan(8);
    expect(t0Stats.cacheHit).toBe(false);
    expect(t0Rgb.lit).toBeGreaterThan(300);
    // Cool silver-cyan palette: blue and green stay >= warm red.
    expect(t0Rgb.b).toBeGreaterThanOrEqual(t0Rgb.r * 0.95);
    expect(t0Rgb.g).toBeGreaterThanOrEqual(t0Rgb.r * 0.9);

    view.set({ timeS: 26.0 }, true);
    const t1Frame = await captureFrame(r);
    expect(pass.getStats().cacheHit).toBe(true);
    expect(pass.getStats().probesThisFrame).toBe(0);
    expect(diffRgbPixels(t0Frame.rgba, t1Frame.rgba)).toBeGreaterThan(100);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rm0 = await captureFrame(r);
    view.set({ timeS: 45.0 }, true);
    const rm1 = await captureFrame(r);
    expect(diffRgbPixels(rm0.rgba, rm1.rgba)).toBe(0);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // 4. Reversed-Z foreground occlusion (depth = 0.5) guarantees exact 0-pixel bleed.
    const occPass = createSeaSmokePass({
      heightSampler: frigidFjordSampler,
      packOptions: { spawnChance: 0.9 },
    });
    occPass.setDebugOverride({ sunDir: [0.95, 0.22, 0.21], sunVisible: 0.9, skyLight: 0.85 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => depthOccluderPass(0.5) } },
        { id: 'sea-smoke', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(fjordRing);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.getStats().drawCalls).toBe(1);
    expect(rgbTotals(occFrame.rgba).total).toBe(0);
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const fjordRing: RingSpec = {
      ...debugRing(),
      seed: 506385n,
      generator: 'glacial-icecap-v1',
    };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 18,
        yaw: 0,
        pitch: -0.06,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createSeaSmokePass({
      heightSampler: frigidFjordSampler,
      packOptions: { spawnChance: 0.9 },
    });
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sea-smoke', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(fjordRing);
    await probe.start();

    const benchPass = createSeaSmokePass({
      heightSampler: frigidFjordSampler,
      packOptions: { spawnChance: 0.9 },
    });
    benchPass.setDebugOverride({ sunDir: [0.95, 0.22, 0.21], sunVisible: 0.9, skyLight: 0.85 });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sea-smoke', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(fjordRing);
    await rBench.start();

    for (let i = 0; i < 4; i++) {
      rBench.frame(500 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    const hist = obs.hist('gpu.sea-smoke');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(1000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    const stats = benchPass.getStats();
    expect(stats.drawCalls).toBe(1);
    expect(stats.visibleCount).toBeGreaterThan(0);
    expect(stats.cacheHit).toBe(true);
    expect(stats.probesThisFrame).toBe(0);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      // Real budget: <= 0.30 ms standalone 1080p (< 0.08 ms coalesced; ~0.254 ms isolated) on hardware GPU; Rule-9 10x CI cap = 3.0 ms HW / 25.0 ms SwiftShader.
      console.info(
        `gpu.sea-smoke ${isSoftware ? '320x180' : '1080p'} high (f16=${stats.usedF16}, sw=${isSoftware}, drawn=${stats.visibleCount}, calls=${stats.drawCalls}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.sea-smoke',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 3.0,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }
  });
});
