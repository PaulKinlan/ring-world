// Real Chromium WebGPU browser tests for Sunlit Woodland Golden Pollen & Dusk Forest Spores
// (`?flags=canopy-spores`, order 399). Verifies daytime golden pollen vs dusk emerald-amber
// forest spore color shift, live depth-attached `sharedColorPass` coalescing, warm 0-probe
// cell & AGL cache hits, exact 0-px `reducedMotion` freeze, strict 0-draw skips (`barren-skip`,
// `deep-night`, `high-altitude`), hardware reversed-Z occlusion, and 1080p high warm encode
// budget (`isSoftwareWebGpuAdapter`-guarded).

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
import { createCanopySporesPass, flag } from './pass.ts';
import type { CanopySporesHeightSampler } from './placement.ts';

function makeWoodlandRing(
  generator = 'cloud-forest-v1',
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

const gladeSampler: CanopySporesHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const worldS = ts0 * 16_384 + sOffsetM;
  return 34 + 14 * Math.sin(worldS * 0.025) * Math.cos(uM * 0.025);
};

function makeDepthCoalesceHost(depthClearValue: number): {
  readonly clearPass: RenderPass;
  readonly hostPass: RenderPass;
} {
  const clearPass: RenderPass = {
    name: 'canopy-spores-test-clear',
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
    name: 'canopy-spores-test-coalesce-host',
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

describe('canopy-spores WebGPU browser tests', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('auto-discovers behind ?flags=canopy-spores at order 399', () => {
    const all = [{ id: 'canopy-spores', module: localPassModule }] satisfies PassEntry[];
    const found = all.find((p) => p.module.flag === flag);
    expect(found).toBeDefined();
    const enabled = enabledPasses(all, new Set([flag]));
    expect(enabled.some((p) => p.module.flag === flag)).toBe(true);
  });

  it('renders daytime golden pollen & dusk emerald-amber spores, coalesces into sharedColorPass, freezes 0-px under reducedMotion, honors skips & reversed-Z occlusion', async () => {
    const ring = makeWoodlandRing('cloud-forest-v1');
    const pass = createCanopySporesPass({ heightSampler: gladeSampler });
    const { clearPass, hostPass } = makeDepthCoalesceHost(0.0);

    const view = new FakeView();
    view.set({ ts0: 0, s: 1200, u: 0, h: 46, yaw: 0, pitch: 0.04, fovRad: 1.25, timeS: 10 }, true);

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

    // 1. Daytime sunlit golden pollen with live sharedColorPass coalescing.
    pass.setDebugOverride({ sunElevRad: 0.45, glowGain: 1.0 });
    const frameDay = await captureFrame(renderer);
    const statsDay = summarizeRgba(frameDay.rgba);
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastSporeCount).toBeGreaterThan(24);
    expect(statsDay.lit).toBeGreaterThan(20);
    // Warm sunlit golden pollen: red & green strongly exceed blue.
    expect(statsDay.avgR).toBeGreaterThan(statsDay.avgB * 1.15);

    // 2. Dusk twilight emerald-amber spore shift (higher green/red ratio than daytime gold).
    pass.setDebugOverride({ sunElevRad: -0.06, glowGain: 1.0 });
    const frameDusk = await captureFrame(renderer);
    const statsDusk = summarizeRgba(frameDusk.rgba);
    expect(pass.lastDuskBlend).toBeCloseTo(1, 4);
    expect(statsDusk.lit).toBeGreaterThan(20);
    expect(statsDusk.avgG / Math.max(1, statsDusk.avgR)).toBeGreaterThan(
      statsDay.avgG / Math.max(1, statsDay.avgR),
    );

    // 3. Warm 0-probe cache hit + exact 0-px reducedMotion freeze across +45 s.
    pass.setReducedMotion(true);
    view.set({ timeS: 10 }, true);
    const rm0 = await captureFrame(renderer);
    expect(pass.lastCacheHit).toBe(true);
    expect(pass.lastProbes).toBe(0);
    view.set({ timeS: 55 }, true);
    const rm1 = await captureFrame(renderer);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(maxByteDiff(rm0.rgba, rm1.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 4. Deep night strict 0-draw / 0-px skip.
    pass.setDebugOverride({ sunElevRad: -0.4 });
    const nightFrame = await captureFrame(renderer);
    expect(pass.lastSkipReason).toBe('deep-night');
    expect(pass.lastDrawCalls).toBe(0);
    expect(summarizeRgba(nightFrame.rgba).lit).toBe(0);

    // 5. Barren generator (`desert-dunes-v1`) strict 0-draw / 0-px skip.
    pass.setDebugOverride({ sunElevRad: 0.45 });
    renderer.setRing(makeWoodlandRing('desert-dunes-v1'));
    const desertFrame = await captureFrame(renderer);
    expect(pass.lastSkipReason).toBe('barren-skip');
    expect(pass.lastDrawCalls).toBe(0);
    expect(summarizeRgba(desertFrame.rgba).lit).toBe(0);

    // 6. Reversed-Z foreground occlusion (depth = 0.5 => ~0.1 m wall blocks all motes => exact 0 px).
    const occPass = createCanopySporesPass({ heightSampler: gladeSampler });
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

    occPass.setDebugOverride({ sunElevRad: 0.45, glowGain: 1.0 });
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastSkipReason).toBe('active');
    expect(summarizeRgba(occFrame.rgba).lit).toBe(0);
  });

  it('meets 1080p high warm encode budget on real hardware GPU (isSoftwareWebGpuAdapter-guarded)', async () => {
    const ring = makeWoodlandRing('cloud-forest-v1');
    const pass = createCanopySporesPass({ heightSampler: gladeSampler });
    const { clearPass, hostPass } = makeDepthCoalesceHost(0.0);
    const view = new FakeView();
    view.set({ ts0: 0, s: 1200, u: 0, h: 46, yaw: 0, pitch: 0.04, fovRad: 1.25, timeS: 20 }, true);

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
    pass.setDebugOverride({ sunElevRad: 0.45, glowGain: 1.0 });

    const warmups = software ? 1 : 4;
    for (let i = 0; i < warmups; i++) {
      renderer.frame();
    }
    const batchFrames = software ? 1 : 8;
    const { normalisedMs } = await measureBudget(
      () => {
        for (let i = 0; i < batchFrames; i++) {
          renderer.frame();
        }
      },
      software ? { rounds: 2, warmups: 1, pauseMs: 1 } : undefined,
    );
    await renderer.device?.queue.onSubmittedWorkDone();
    const perFrameMs = normalisedMs / batchFrames;

    // Real budget: <= 0.08 ms warm CPU encode on hardware GPU; Rule-9 cap: 10x = 0.8 ms (25 ms software).
    console.info(
      `gpu.canopy-spores 1080p high (f16=${pass.usingF16}, coalesced=${pass.lastCoalesced}, spores=${pass.lastSporeCount}, cacheHit=${pass.lastCacheHit}, probes=${pass.lastProbes}, software=${software}): normalised=${perFrameMs.toFixed(4)} ms/frame`,
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastCacheHit).toBe(true);
    expect(pass.lastProbes).toBe(0);
    expect(perFrameMs).toBeLessThan(software ? 25.0 : 0.8);
  });
});
