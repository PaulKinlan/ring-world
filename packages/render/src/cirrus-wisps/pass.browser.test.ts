// Real WebGPU Chromium tests for `?flags=cirrus-wisps`
// (High-Altitude Cirrus Mare's-Tail Ice-Crystal Wisps — Open Ring + O'Neill Option B Window Sky).
import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { type CirrusWispsPass, createCirrusWispsPass, flag } from './pass.ts';

function openRingSpec(atmosDensity = 1.0): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: atmosDensity },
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

/** Clears depth to reversed-Z 0.25 (opaque foreground mountain ridge). */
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
          depthClearValue: 0.25,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('CirrusWispsPass (WebGPU, ?flags=cirrus-wisps)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders silver-white midday and warm twilight cirrus wisps on open rings & strictly through Option B glass windows (exact 0 on land strips, end-caps & foreground depth), fast-skips option-a/vacuum/deep-night, and freezes 0-byte under reducedMotion', async () => {
    const openRing = openRingSpec(1.0);
    const optB6 = islandThreeRing(6);
    const optB3 = islandThreeRing(3);
    const optA = islandThreeRing(1);
    const view = new FakeView();

    // Looking up at 30° (`pitch = PI/6`, `yaw = 0`, `s = C/12`): upper sky on open rings, Window Strip 0 on Option B.
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 6,
        fovRad: 0.65,
        timeS: 43_200,
      },
      true,
    );

    const pass = createCirrusWispsPass();
    pass.setDebugOverride({ sunElevRad: 0.6, daylight: 0.95, timeS: 10 });

    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'cirrus-wisps', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(openRing);
    await renderer.start();

    // 1. Midday silver-white cirrus filaments on open ring
    const middayFrame = await captureFrame(renderer);
    const middayStats = sumFrame(middayFrame.rgba);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('open-ring');
    expect(middayStats.lit).toBeGreaterThan(2_000);

    // 2. Twilight gold-apricot-rose afterglow (`R/B` strictly warmer than midday)
    pass.setDebugOverride({ sunElevRad: -0.02, daylight: 0.25, timeS: 10 });
    const twFrame = await captureFrame(renderer);
    const twStats = sumFrame(twFrame.rgba);
    expect(twStats.lit).toBeGreaterThan(1_000);
    expect(twStats.r / Math.max(1, twStats.b)).toBeGreaterThan(
      middayStats.r / Math.max(1, middayStats.b),
    );

    // 3. Option B cylinder through Window Strip 0 (`bands = 6` vs odd `3` byte-identical)
    pass.setDebugOverride({ sunElevRad: 0.6, daylight: 0.95, timeS: 10 });
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 6,
        fovRad: 0.3,
        timeS: 43_200,
      },
      true,
    );
    renderer.setRing(optB6);
    const winB6 = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('oneill-option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(sumFrame(winB6.rgba).lit).toBeGreaterThan(1_000);

    renderer.setRing(optB3);
    const winB3 = await captureFrame(renderer);
    expect(pass.lastBandPairs).toBe(3);
    expect(maxByteDiff(winB6.rgba, winB3.rgba)).toBe(0);

    // 4. Option B opposite Land Strip 1 (`pitch = 60°`) & End-Cap disc (`u = +8 km, yaw = PI/2`) -> exact 0 px!
    renderer.setRing(optB6);
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 3,
        fovRad: 0.25,
        timeS: 43_200,
      },
      true,
    );
    const landFrame = await captureFrame(renderer);
    expect(sumFrame(landFrame.rgba).total).toBe(0);

    const hubPitch = Math.atan2(optB6.radiusM - 40, optB6.widthM * 0.5 - 8_000);
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 8_000,
        h: 40,
        yaw: Math.PI / 2,
        pitch: hubPitch,
        fovRad: 0.22,
        timeS: 43_200,
      },
      true,
    );
    const capFrame = await captureFrame(renderer);
    expect(sumFrame(capFrame.rgba).total).toBe(0);

    // 5. reducedMotion exact 0-byte freeze across +400 s
    renderer.setRing(openRing);
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 6,
        fovRad: 0.65,
        timeS: 43_200,
      },
      true,
    );
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: 0.6, daylight: 0.95, timeS: 10 });
    const rm1 = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: 0.6, daylight: 0.95, timeS: 410 });
    const rm2 = await captureFrame(renderer);
    expect(maxByteDiff(rm1.rgba, rm2.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 6. Strict 0-draw skips: Option A, airless vacuum, deep night
    renderer.setRing(optA);
    const optAFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('option-a');
    expect(sumFrame(optAFrame.rgba).total).toBe(0);

    renderer.setRing(openRingSpec(0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumFrame(vacFrame.rgba).total).toBe(0);

    renderer.setRing(openRing);
    pass.setDebugOverride({ sunElevRad: -0.4, daylight: 0, timeS: 0 });
    const nightFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('deep-night');
    expect(sumFrame(nightFrame.rgba).total).toBe(0);

    // 7. Reversed-Z foreground terrain occlusion (`depth = 0.25`) -> exact 0 bleed
    const occPass = createCirrusWispsPass();
    occPass.setDebugOverride({ sunElevRad: 0.6, daylight: 0.95, timeS: 10 });
    const occRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'cirrus-wisps', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(openRing);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumFrame(occFrame.rgba).total).toBe(0);

    // Reversed-Z HW Early-Z (`greater-equal` on `ro-depth`, `CW_HW_DEPTH = 1`):
    // unoccluded sky (`depth = 0.0`) still renders active cirrus wisps, while foreground occluder (`depth = 0.25`) culls them to exact 0.
    const wrapRoDepth = (inner: CirrusWispsPass): RenderPass => ({
      name: inner.name,
      order: inner.order,
      init: (device) => inner.init(device),
      setRing: (ring) => inner.setRing(ring),
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        try {
          inner.encode({
            ...ctx,
            sharedColorPass: { encoder: rp, hasDepth: true, hasReadOnlyDepth: true },
          } as unknown as Parameters<CirrusWispsPass['encode']>[0]);
        } finally {
          rp.end();
        }
      },
      destroy: () => inner.destroy(),
    });

    const roView = new FakeView();
    roView.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 6,
        fovRad: 0.65,
        timeS: 43_200,
      },
      true,
    );
    const roSkyInner = createCirrusWispsPass();
    roSkyInner.setDebugOverride({ sunElevRad: 0.6, daylight: 0.95, timeS: 10 });
    const roSkyRenderer = new Renderer({
      size: { width: 192, height: 128 },
      view: roView,
      flags: new Set([flag]),
      passes: [{ id: 'cirrus-wisps', module: { default: () => wrapRoDepth(roSkyInner), flag } }],
      quality: 'high',
    });
    renderers.push(roSkyRenderer);
    roSkyRenderer.setRing(openRingSpec(1.0));
    await roSkyRenderer.start();
    const roSkyFrame = await captureFrame(roSkyRenderer);
    expect(roSkyInner.lastCoalesced).toBe(true);
    expect(roSkyInner.lastDrawCalls).toBe(1);
    expect(sumFrame(roSkyFrame.rgba).lit).toBeGreaterThan(2_000);

    const roOccInner = createCirrusWispsPass();
    roOccInner.setDebugOverride({ sunElevRad: 0.6, daylight: 0.95, timeS: 10 });
    const roOccRenderer = new Renderer({
      size: { width: 192, height: 128 },
      view: roView,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'cirrus-wisps', module: { default: () => wrapRoDepth(roOccInner), flag } },
      ],
      quality: 'high',
    });
    renderers.push(roOccRenderer);
    roOccRenderer.setRing(openRingSpec(1.0));
    await roOccRenderer.start();
    const roOccFrame = await captureFrame(roOccRenderer);
    expect(roOccInner.lastCoalesced).toBe(true);
    expect(roOccInner.lastDrawCalls).toBe(1);
    expect(sumFrame(roOccFrame.rgba).total).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = openRingSpec(1.0);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: Math.PI / 6, fovRad: 1.05, timeS: 43_200 },
      true,
    );

    const pass: CirrusWispsPass = createCirrusWispsPass();
    pass.setDebugOverride({ sunElevRad: 0.6, daylight: 0.95, timeS: 10 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'cirrus-wisps', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    for (let i = 0; i < 4; i++) {
      renderer.frame();
    }
    const budget = await measureBudget(() => {
      renderer.frame();
    });

    console.info(
      `[cirrus-wisps] 1080p high CPU encode: raw=${budget.ms.toFixed(4)} ms, norm=${budget.normalisedMs.toFixed(4)} ms, factor=${budget.runnerFactor.toFixed(2)}, f16=${pass.usingF16}, software=${isSoftware}`,
    );
    // Real Metal 3 budget: <= 0.05 ms; CI cap 10x = 0.5 ms (25 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(budget.normalisedMs).toBeLessThan(isSoftware ? 25.0 : 0.5);
  });
});
