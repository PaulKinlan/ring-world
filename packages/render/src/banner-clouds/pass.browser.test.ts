// Real WebGPU Chromium tests for `?flags=banner-clouds`
// (Summit Lee-Side Orographic Banner Cloud Plumes).
import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { type BannerCloudsPass, createBannerCloudsPass, flag } from './pass.ts';
import { shortestDeltaS } from './placement.ts';
import type { BannerCloudsHeightSampler } from './types.ts';

function alpinePeakSampler(peakS: number, peakU: number, peakH = 560): BannerCloudsHeightSampler {
  return (ring, sM, uM) => {
    const ds = shortestDeltaS(sM, peakS, ring.circumferenceM);
    const du = uM - peakU;
    const r2 = ds * ds + du * du;
    return 120 + (peakH - 120) * Math.exp(-r2 / (95 * 95));
  };
}

function islandThreeRing(bands: 1 | 3 | 6): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands,
    atmosphere: { ...base.atmosphere, density: 1.0 },
  };
}

function sumFrame(rgba: Uint8Array): {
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
    const pr = rgba[i] ?? 0;
    const pg = rgba[i + 1] ?? 0;
    const pb = rgba[i + 2] ?? 0;
    r += pr;
    g += pg;
    b += pb;
    if (pr + pg + pb > 4) lit++;
  }
  return { r, g, b, total: r + g + b, lit };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/** Clears depth to reversed-Z 0.5 (immediate foreground ridge blocking distant summits). */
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
          depthClearValue: 0.5,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('BannerCloudsPass (WebGPU, ?flags=banner-clouds)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders sunlit lee-side summit banner cloud plumes, warms at twilight, freezes 0-byte under reducedMotion, excludes O Neill Option B window strips, occludes behind near depth, and fast-skips calm-wind & vacuum', async () => {
    const ring = debugRing();
    // Place a sharp 560 m alpine peak at `(s = 0, u = +320 m)` and look straight toward `+u` (`yaw = PI/2`)
    // while wind blows along `+s` (`windDirRad = 0`), streaming the banner plume right across the frame!
    const sampler = alpinePeakSampler(0, 320, 560);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 110, u: 0, h: 550, yaw: Math.PI / 2, pitch: -0.02, fovRad: 0.85, timeS: 10 },
      true,
    );

    const pass = createBannerCloudsPass({ heightSampler: sampler });
    pass.setDebugOverride({
      windSpeedMps: 12,
      windDirRad: 0,
      sunVisible: 1.0,
      skyLight: 0.9,
      sunElevRad: 0.6,
      timeS: 10,
    });

    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'banner-clouds', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Sunlit midday plume renders crisply with warm-frame 0-probe cache hit on frame 2
    const noonFrame = await captureFrame(renderer);
    const noonStats = sumFrame(noonFrame.rgba);
    expect(pass.lastStats.drawCalls).toBe(1);
    expect(pass.lastStats.visibleCount).toBeGreaterThanOrEqual(1);
    expect(noonStats.lit).toBeGreaterThan(200);

    // Second frame confirms 0-probe warm cache hit
    await captureFrame(renderer);
    expect(pass.lastStats.cacheHit).toBe(true);
    expect(pass.lastStats.probesThisFrame).toBe(0);

    // 2. Twilight low sun shifts plume toward warm peach-gold (`R/B` strictly higher than midday)
    pass.setDebugOverride({
      windSpeedMps: 12,
      windDirRad: 0,
      sunVisible: 0.9,
      skyLight: 0.6,
      sunElevRad: 0.02,
      timeS: 10,
    });
    const twilightFrame = await captureFrame(renderer);
    const twStats = sumFrame(twilightFrame.rgba);
    expect(twStats.lit).toBeGreaterThan(150);
    expect(twStats.r / Math.max(1, twStats.b)).toBeGreaterThan(
      noonStats.r / Math.max(1, noonStats.b),
    );

    // 3. Live motion vs exact 0-byte reducedMotion freeze across +25 s
    pass.setDebugOverride({
      windSpeedMps: 12,
      windDirRad: 0,
      sunVisible: 1.0,
      skyLight: 0.9,
      sunElevRad: 0.6,
      timeS: 10,
    });
    const live1 = await captureFrame(renderer);
    pass.setDebugOverride({
      windSpeedMps: 12,
      windDirRad: 0,
      sunVisible: 1.0,
      skyLight: 0.9,
      sunElevRad: 0.6,
      timeS: 35,
    });
    const live2 = await captureFrame(renderer);
    expect(maxByteDiff(live1.rgba, live2.rgba)).toBeGreaterThan(2);

    pass.setReducedMotion(true);
    pass.setDebugOverride({
      windSpeedMps: 12,
      windDirRad: 0,
      sunVisible: 1.0,
      skyLight: 0.9,
      sunElevRad: 0.6,
      timeS: 10,
    });
    const rm1 = await captureFrame(renderer);
    pass.setDebugOverride({
      windSpeedMps: 12,
      windDirRad: 0,
      sunVisible: 1.0,
      skyLight: 0.9,
      sunElevRad: 0.6,
      timeS: 35,
    });
    const rm2 = await captureFrame(renderer);
    expect(maxByteDiff(rm1.rgba, rm2.rgba)).toBe(0);
    expect(pass.lastStats.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 4. Calm wind & airless vacuum -> strict 0-draw & exact 0 px
    pass.setDebugOverride({ windSpeedMps: 0.5, windDirRad: 0, sunVisible: 1.0, skyLight: 0.9 });
    const calmFrame = await captureFrame(renderer);
    expect(pass.lastStats.drawCalls).toBe(0);
    expect(pass.lastStats.lastSkipReason).toBe('calm-wind');
    expect(sumFrame(calmFrame.rgba).total).toBe(0);

    pass.setDebugOverride({ windSpeedMps: 12, windDirRad: 0, sunVisible: 1.0, skyLight: 0.9 });
    renderer.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.0 } });
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastStats.drawCalls).toBe(0);
    expect(pass.lastStats.lastSkipReason).toBe('vacuum');
    expect(sumFrame(vacFrame.rgba).total).toBe(0);

    // 5. O'Neill Option B Window Strip peak excluded (`0` draws) vs Land Strip peak active
    const optB = islandThreeRing(6);
    const winPeakS = (optB.circumferenceM * 3) / 12;
    pass.setHeightSampler(alpinePeakSampler(winPeakS, 320, 560));
    renderer.setRing(optB);
    view.set(
      {
        ts0: 0,
        s: winPeakS + 100,
        u: 0,
        h: 550,
        yaw: Math.PI / 2,
        pitch: -0.02,
        fovRad: 0.85,
        timeS: 10,
      },
      true,
    );
    const winFrame = await captureFrame(renderer);
    expect(pass.lastStats.drawCalls).toBe(0);
    expect(pass.lastStats.lastSkipReason).toBe('no-summits');
    expect(sumFrame(winFrame.rgba).total).toBe(0);

    // 6. Reversed-Z foreground depth occlusion (`depth = 0.5`) -> exact 0 leak
    const occPass = createBannerCloudsPass({ heightSampler: sampler });
    occPass.setDebugOverride({
      windSpeedMps: 12,
      windDirRad: 0,
      sunVisible: 1.0,
      skyLight: 0.9,
      sunElevRad: 0.6,
      timeS: 10,
    });
    view.set(
      { ts0: 0, s: 110, u: 0, h: 550, yaw: Math.PI / 2, pitch: -0.02, fovRad: 0.85, timeS: 10 },
      true,
    );
    const occRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'banner-clouds', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(ring);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastStats.drawCalls).toBe(1);
    expect(sumFrame(occFrame.rgba).total).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = debugRing();
    const sampler = alpinePeakSampler(0, 320, 560);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 110, u: 0, h: 550, yaw: Math.PI / 2, pitch: -0.02, fovRad: 1.05, timeS: 10 },
      true,
    );

    const pass: BannerCloudsPass = createBannerCloudsPass({ heightSampler: sampler });
    pass.setDebugOverride({ windSpeedMps: 12, windDirRad: 0, sunVisible: 1.0, skyLight: 0.9 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'banner-clouds', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    // Warm up cache before benchmarking warm frame CPU encode budget.
    for (let i = 0; i < 4; i++) {
      renderer.frame();
    }
    const budget = await measureBudget(() => {
      renderer.frame();
    });

    console.info(
      `[banner-clouds] 1080p high CPU encode: raw=${budget.ms.toFixed(4)} ms, norm=${budget.normalisedMs.toFixed(4)} ms, factor=${budget.runnerFactor.toFixed(2)}, f16=${pass.usingF16}, cacheHit=${pass.lastStats.cacheHit}, probes=${pass.lastStats.probesThisFrame}, software=${isSoftware}`,
    );
    // Real Metal 3 budget: <= 0.15 ms; CI cap 10x = 1.5 ms (25 ms on software WebGPU CI).
    expect(pass.lastStats.drawCalls).toBe(1);
    expect(pass.lastStats.cacheHit).toBe(true);
    expect(pass.lastStats.probesThisFrame).toBe(0);
    expect(budget.normalisedMs).toBeLessThan(isSoftware ? 25.0 : 1.5);
  });
});
