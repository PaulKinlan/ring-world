// Real Chromium WebGPU browser tests for Alpine & Glacial Wind-Sheared Snowfall Squall Curtains
// (`?flags=snow-squalls`, order 395). Verifies sunlit silver-blue wind-sheared snowfall curtains,
// live depth-attached `sharedColorPass` coalescing, warm 0-probe cache hits, exact 0-px
// `reducedMotion` freeze, strict 0-draw skips (`warm-arid`, `vacuum`), hardware reversed-Z
// occlusion, and 1080p high warm encode budget (`isSoftwareWebGpuAdapter`-guarded).

import type { FrameContext, RenderPass, RingSpec } from '@arcward/core';
import { PASS_ORDER } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import { createSnowSquallsPass, flag } from './pass.ts';
import type { SnowSquallsHeightSampler } from './placement.ts';

function makeGlacialRing(
  generator = 'glacial-icecap-v1',
  overrides: Partial<RingSpec> = {},
): RingSpec {
  const base = debugRing();
  return {
    ...base,
    ...overrides,
    atmosphere: {
      ...base.atmosphere,
      ...(overrides.atmosphere ?? {}),
    },
    generator,
  } as unknown as RingSpec;
}

const fjordSampler: SnowSquallsHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const worldS = ts0 * 16_384 + sOffsetM;
  return 40 + 70 * Math.sin(worldS * 0.018) * Math.cos(uM * 0.018);
};

function makeDepthCoalesceHost(depthClearValue: number): {
  readonly clearPass: RenderPass;
  readonly hostPass: RenderPass;
} {
  const clearPass: RenderPass = {
    name: 'snow-squalls-test-clear',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx: FrameContext) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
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

  const hostPass: RenderPass = {
    name: 'snow-squalls-test-coalesce-host',
    order: PASS_ORDER.clouds,
    async init() {},
    setRing() {},
    encode(ctx: FrameContext) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthReadOnly: true,
        },
      });
      rp.end();
    },
    destroy() {},
  };

  return { clearPass, hostPass };
}

function summarizeRgba(rgba: Uint8Array) {
  let lit = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] ?? 0;
    const g = rgba[i + 1] ?? 0;
    const b = rgba[i + 2] ?? 0;
    if (r + g + b > 6) {
      lit++;
      sumR += r;
      sumG += g;
      sumB += b;
    }
  }
  return {
    lit,
    avgR: lit > 0 ? sumR / lit : 0,
    avgG: lit > 0 ? sumG / lit : 0,
    avgB: lit > 0 ? sumB / lit : 0,
  };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

describe('snow-squalls WebGPU browser tests', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('auto-discovers behind ?flags=snow-squalls at order 395', () => {
    const all = [{ id: 'snow-squalls', module: localPassModule }] satisfies PassEntry[];
    const found = all.find((p) => p.module.flag === flag);
    expect(found).toBeDefined();
    const enabled = enabledPasses(all, new Set([flag]));
    expect(enabled.some((p) => p.module.flag === flag)).toBe(true);
  });

  it('renders sunlit silver-blue wind-sheared snow curtains, coalesces into sharedColorPass, freezes 0-px under reducedMotion, honors skips & reversed-Z occlusion', async () => {
    const ring = makeGlacialRing('glacial-icecap-v1');
    const pass = createSnowSquallsPass({ heightSampler: fjordSampler });
    const { clearPass, hostPass } = makeDepthCoalesceHost(0.0);

    const view = new FakeView();
    view.set(
      { ts0: 0, s: 1400, u: 0, h: 120, yaw: 0, pitch: -0.05, fovRad: 1.25, timeS: 10 },
      true,
    );

    const renderer = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'clear', module: { default: () => clearPass } },
        { id: 'host', module: { default: () => hostPass } },
        { id: flag, module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Active sunlit silver-blue snow-squall curtains with live sharedColorPass coalescing.
    pass.setDebugOverride({ sunElevRad: 0.42, densityGain: 1.0 });
    const frameA = await captureFrame(renderer);
    const statsA = summarizeRgba(frameA.rgba);
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastSquallCount).toBeGreaterThan(8);
    expect(statsA.lit).toBeGreaterThan(250);
    // Cool sunlit silver-blue snow tint: blue >= red.
    expect(statsA.avgB).toBeGreaterThanOrEqual(statsA.avgR * 0.95);

    // 2. Warm 0-probe cache hit + exact 0-px reducedMotion freeze across +45 s.
    pass.setReducedMotion(true);
    view.set({ timeS: 10 }, true);
    const rm0 = await captureFrame(renderer);
    expect(pass.lastCacheHit).toBe(true);
    expect(pass.lastProbes).toBe(0);
    view.set({ timeS: 55 }, true);
    const rm1 = await captureFrame(renderer);
    expect(maxByteDiff(rm0.rgba, rm1.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 3. Warm/arid generator (`desert-dunes-v1`) strict 0-draw / 0-px skip.
    renderer.setRing(makeGlacialRing('desert-dunes-v1'));
    const desertFrame = await captureFrame(renderer);
    expect(pass.lastSkipReason).toBe('warm-arid');
    expect(pass.lastDrawCalls).toBe(0);
    expect(summarizeRgba(desertFrame.rgba).lit).toBe(0);

    // 4. Vacuum ring strict 0-draw / 0-px skip.
    renderer.setRing(
      makeGlacialRing('glacial-icecap-v1', {
        atmosphere: { ...ring.atmosphere, density: 0.0 },
      }),
    );
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(pass.lastDrawCalls).toBe(0);
    expect(summarizeRgba(vacFrame.rgba).lit).toBe(0);

    // 5. Reversed-Z foreground occlusion (depth = 0.5 => ~0.1 m wall blocks all squalls => exact 0 px).
    const occPass = createSnowSquallsPass({ heightSampler: fjordSampler });
    const occHost = makeDepthCoalesceHost(0.5);
    const occRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'clear', module: { default: () => occHost.clearPass } },
        { id: 'host', module: { default: () => occHost.hostPass } },
        { id: flag, module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(ring);
    await occRenderer.start();

    occPass.setDebugOverride({ sunElevRad: 0.42, densityGain: 1.0 });
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastSkipReason).toBe('active');
    expect(summarizeRgba(occFrame.rgba).lit).toBe(0);
  });

  it('meets 1080p high warm encode budget on real hardware GPU (isSoftwareWebGpuAdapter-guarded)', async () => {
    const ring = makeGlacialRing('glacial-icecap-v1');
    const pass = createSnowSquallsPass({ heightSampler: fjordSampler });
    const { clearPass, hostPass } = makeDepthCoalesceHost(0.0);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 1400, u: 0, h: 120, yaw: 0, pitch: -0.05, fovRad: 1.25, timeS: 20 },
      true,
    );

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'clear', module: { default: () => clearPass } },
        { id: 'host', module: { default: () => hostPass } },
        { id: flag, module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const software = isSoftwareWebGpuAdapter(adapter ?? null);
    pass.setDebugOverride({ sunElevRad: 0.42, densityGain: 1.0 });

    const warmups = software ? 1 : 4;
    for (let i = 0; i < warmups; i++) {
      renderer.frame();
    }
    const batchFrames = software ? 1 : 16;
    const sample = await measureBudget(
      () => {
        for (let i = 0; i < batchFrames; i++) {
          renderer.frame();
        }
      },
      software ? { rounds: 2, warmups: 1, pauseMs: 1 } : undefined,
    );
    await renderer.device?.queue.onSubmittedWorkDone();
    const perFrameMs = sample.normalisedMs / batchFrames;
    const rawPerFrameMs = sample.ms / batchFrames;

    // Real budget: <= 0.2 ms warm frame encode+submit on hardware GPU; Rule-9 cap: 10x = 2.0 ms (25 ms software).
    console.info(
      `gpu.snow-squalls 1080p high (f16=${pass.usingF16}, coalesced=${pass.lastCoalesced}, squalls=${pass.lastSquallCount}, cacheHit=${pass.lastCacheHit}, probes=${pass.lastProbes}, software=${software}): raw=${rawPerFrameMs.toFixed(4)} ms/frame, normalised=${perFrameMs.toFixed(4)} ms/frame (factor=${sample.runnerFactor.toFixed(2)})`,
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastCacheHit).toBe(true);
    expect(pass.lastProbes).toBe(0);
    expect(perFrameMs).toBeLessThan(software ? 25.0 : 2.0);
  });
});
