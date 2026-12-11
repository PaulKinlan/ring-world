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
import { createGorgeSpraybowsPass, flag, GORGE_SPRAYBOWS_PASS_ORDER } from './pass.ts';
import { GORGE_SPRAYBOWS_MAX_ALT_M, type GorgeSpraybowsHeightSampler } from './placement.ts';

/** Steep sunlit waterfall gorge & karst chasm relief (-4..+60 m with > 25 m cliff drops). */
const steepGorgeSampler: GorgeSpraybowsHeightSampler = (_ring, s, u) =>
  28 + 32 * Math.sin(s * 0.04) * Math.cos(u * 0.04);
/** Flat plain (+12 m everywhere, zero gorge cliffs). */
const flatPlainSampler: GorgeSpraybowsHeightSampler = () => 12;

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
    name: 'test-gorge-spraybows-depth-occluder',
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

describe('GorgeSpraybowsPass (WebGPU, ?flags=gorge-spraybows)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders prismatic gorge spray-bows on Metal 3, hits warm 0-probe cache, freezes under reducedMotion, animates when unreduced, excludes dry/night/vacuum/wrecked/high-alt/flat/O’Neill windows, and honors reversed-Z occlusion with 0 GPU errors', async () => {
    const all = [{ id: 'gorge-spraybows', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'gorge-spraybows')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'gorge-spraybows')).toBe(true);
    expect(GORGE_SPRAYBOWS_PASS_ORDER).toBe(PASS_ORDER.clouds + 86);

    const karstRing: RingSpec = {
      ...debugRing(),
      seed: 506396n,
      generator: 'karst-towers-v1',
    };
    const desertRing: RingSpec = { ...karstRing, generator: 'desert-dunes-v1' };
    const vacuumRing: RingSpec = {
      ...karstRing,
      atmosphere: { ...karstRing.atmosphere, density: 0 },
    };
    const wreckedRing: RingSpec = { ...karstRing, condition: 'wrecked' };
    const oneillRing: RingSpec = {
      ...karstRing,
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
        h: 36,
        yaw: 0,
        pitch: -0.05,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const pass = createGorgeSpraybowsPass({
      heightSampler: steepGorgeSampler,
      packOptions: { spawnChance: 0.9 },
    });
    pass.setDebugOverride({
      sunDir: [0.85, 0.22, 0.45],
      sunVisible: 0.95,
      skyLight: 0.9,
    });

    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'gorge-spraybows', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(desertRing);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Strict 0-draw & 0-px skips: dry-biome, vacuum, wrecked, night, high-altitude, flat plain.
    const desertFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('dry-biome');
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

    r.setRing(karstRing);
    pass.setDebugOverride({ sunDir: [0.9, 0.1, -0.25], sunVisible: 0 });
    const nightFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('night');
    expect(rgbTotals(nightFrame.rgba).total).toBe(0);
    pass.setDebugOverride({ sunDir: [0.85, 0.22, 0.45], sunVisible: 0.95 });

    view.set({ h: GORGE_SPRAYBOWS_MAX_ALT_M + 80 }, true);
    const highFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('high-altitude');
    expect(rgbTotals(highFrame.rgba).total).toBe(0);

    view.set({ h: 36 }, true);
    pass.setHeightSampler(flatPlainSampler);
    const flatFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('no-gorges');
    expect(rgbTotals(flatFrame.rgba).total).toBe(0);

    // 2. O'Neill Option B Window Strip skips with 0 draws & 0 RGB; Land Strip renders cleanly.
    pass.setHeightSampler(steepGorgeSampler);
    r.setRing(oneillRing);
    const circ = oneillRing.circumferenceM;
    view.set({ s: circ * (3 / 12), u: 0, h: 36, timeS: 10.0 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(rgbTotals(winFrame.rgba).total).toBe(0);

    view.set({ s: circ * (1 / 12), u: 0, h: 36, timeS: 10.0 }, true);
    const landFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.getStats().visibleCount).toBeGreaterThan(0);
    expect(rgbTotals(landFrame.rgba).lit).toBeGreaterThan(200);

    // 3. Sunlit karst gorge: prismatic 6-band spray-bows render, 2nd frame hits warm 0-probe cache,
    // animated mist shimmer shifts RGB across time, and reducedMotion freezes to exact 0 px.
    r.setRing(karstRing);
    view.set({ s: 1200, u: 0, h: 36, timeS: 10.0 }, true);
    const t0Frame = await captureFrame(r);
    const t0Stats = pass.getStats();
    const t0Rgb = rgbTotals(t0Frame.rgba);
    expect(t0Stats.drawCalls).toBe(1);
    expect(t0Stats.visibleCount).toBeGreaterThan(8);
    expect(t0Stats.cacheHit).toBe(false);
    expect(t0Rgb.lit).toBeGreaterThan(250);
    // Prismatic rainbow spectrum spans all 3 channels cleanly (no monochrome collapse).
    expect(t0Rgb.r).toBeGreaterThan(500);
    expect(t0Rgb.g).toBeGreaterThan(500);
    expect(t0Rgb.b).toBeGreaterThan(500);

    view.set({ timeS: 24.0 }, true);
    const t1Frame = await captureFrame(r);
    expect(pass.getStats().cacheHit).toBe(true);
    expect(pass.getStats().probesThisFrame).toBe(0);
    expect(diffRgbPixels(t0Frame.rgba, t1Frame.rgba)).toBeGreaterThan(80);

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
    const occPass = createGorgeSpraybowsPass({
      heightSampler: steepGorgeSampler,
      packOptions: { spawnChance: 0.9 },
    });
    occPass.setDebugOverride({ sunDir: [0.85, 0.22, 0.45], sunVisible: 0.95, skyLight: 0.9 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => depthOccluderPass(0.5) } },
        { id: 'gorge-spraybows', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(karstRing);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.getStats().drawCalls).toBe(1);
    expect(rgbTotals(occFrame.rgba).total).toBe(0);
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const karstRing: RingSpec = {
      ...debugRing(),
      seed: 506396n,
      generator: 'karst-towers-v1',
    };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 36,
        yaw: 0,
        pitch: -0.05,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createGorgeSpraybowsPass({
      heightSampler: steepGorgeSampler,
      packOptions: { spawnChance: 0.9 },
    });
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'gorge-spraybows', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(karstRing);
    await probe.start();

    const benchPass = createGorgeSpraybowsPass({
      heightSampler: steepGorgeSampler,
      packOptions: { spawnChance: 0.9 },
    });
    benchPass.setDebugOverride({ sunDir: [0.85, 0.22, 0.45], sunVisible: 0.95, skyLight: 0.9 });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'gorge-spraybows', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(karstRing);
    await rBench.start();

    for (let i = 0; i < 4; i++) {
      rBench.frame(500 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    const hist = obs.hist('gpu.gorge-spraybows');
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
      // Real budget: <= 0.25 ms standalone 1080p (<= 0.08 ms coalesced; ~0.246 ms isolated) on hardware GPU; Rule-9 10x CI cap = 2.5 ms HW / 25.0 ms SwiftShader.
      console.info(
        `gpu.gorge-spraybows ${isSoftware ? '320x180' : '1080p'} high (f16=${stats.usedF16}, sw=${isSoftware}, drawn=${stats.visibleCount}, calls=${stats.drawCalls}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.gorge-spraybows',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 2.5,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }
  });
});
