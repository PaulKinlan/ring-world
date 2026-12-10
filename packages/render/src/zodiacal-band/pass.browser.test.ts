import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createZodiacalBandPass, flag, type ZodiacalBandPass } from './pass.ts';

function openNightRing(atmosDensity = 1.0): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 2_000_000,
    circumferenceM: 2_000_000 * 2 * Math.PI,
    ends: undefined,
    atmosphere: { ...base.atmosphere, density: atmosDensity },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function closedCylinderRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands: 6,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function sumRegion(
  rgba: Uint8Array,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { r: number; g: number; b: number; total: number; lit: number; count: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * width * 4;
    for (let x = x0; x < x1; x++) {
      const i = row + x * 4;
      const pr = rgba[i] ?? 0;
      const pg = rgba[i + 1] ?? 0;
      const pb = rgba[i + 2] ?? 0;
      r += pr;
      g += pg;
      b += pb;
      if (pr + pg + pb > 4) lit++;
      count++;
    }
  }
  return { r, g, b, total: r + g + b, lit, count };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/** Clears depth to reversed-Z 0.25 (opaque foreground terrain ridge). */
function terrainSilhouettePass(): RenderPass {
  return {
    name: 'test-terrain-silhouette',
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

describe('ZodiacalBandPass (WebGPU, ?flags=zodiacal-band)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders tilted pearly zodiacal light pyramid, anti-solar gegenschein counterglow, stays crisp on airless open rings, fast-skips daylight & cylinders, occludes behind terrain depth, and freezes 0-byte under reducedMotion', async () => {
    const ring = openNightRing(1.0);
    const view = new FakeView();
    // Look above post-sunset horizon toward the zodiacal cone (sunElev = -0.25, sunAz = 0)
    view.set({ ts0: 0, s: 0, u: 0, h: 200, yaw: 0, pitch: 0.35, fovRad: 1.1, timeS: 10 }, true);

    const pass = createZodiacalBandPass();
    pass.setDebugOverride({
      sunElevRad: -0.25,
      sunAzRad: 0,
      eclipticTiltRad: 0.42,
      strength: 1.0,
      timeS: 10,
    });
    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'zodiacal-band', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();
    const device = renderer.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Zodiacal light pyramid above post-sunset horizon: warm pearly-ivory cone brighter than far corners
    const coneFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('active');
    const fullCone = sumRegion(coneFrame.rgba, 192, 0, 0, 192, 128);
    expect(fullCone.lit).toBeGreaterThan(4_000);
    // Warm pearly-ivory hue (R > B)
    expect(fullCone.r).toBeGreaterThan(fullCone.b);

    // 2. Gegenschein counterglow directly opposite the sun (yaw = pi, pitch = +0.25 => elongDeg = 180° at center!)
    view.set({ yaw: Math.PI, pitch: 0.25, fovRad: 0.85 }, true);
    const gegenFrame = await captureFrame(renderer);
    const centerPatch = sumRegion(gegenFrame.rgba, 192, 76, 48, 116, 80);
    const topLeftCorner = sumRegion(gegenFrame.rgba, 192, 0, 0, 32, 24);
    expect(centerPatch.total / centerPatch.count).toBeGreaterThan(
      (topLeftCorner.total / topLeftCorner.count) * 1.6,
    );
    // Gegenschein counterglow leans pale silver-blue (B >= R)
    expect(centerPatch.b).toBeGreaterThanOrEqual(centerPatch.r);

    // 3. Airless/vacuum open ring stays active and slightly crisper than dense atmosphere
    view.set({ yaw: 0, pitch: 0.35, fovRad: 1.1 }, true);
    renderer.setRing(openNightRing(0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    const vacStats = sumRegion(vacFrame.rgba, 192, 0, 0, 192, 128);
    expect(vacStats.total).toBeGreaterThan(fullCone.total);
    renderer.setRing(ring);

    // 4. reducedMotion: exact 0-byte freeze across +60 s
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: -0.25, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const rmA = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: -0.25, sunAzRad: 0, strength: 1.0, timeS: 70 });
    const rmB = await captureFrame(renderer);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 5. Daylight fast-skip (> 0.04 rad)
    pass.setDebugOverride({ sunElevRad: 0.35, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const dayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('daylight');
    expect(sumRegion(dayFrame.rgba, 192, 0, 0, 192, 128).lit).toBe(0);

    // 6. Closed O'Neill cylinder fast-skip
    pass.setDebugOverride({ sunElevRad: -0.25, sunAzRad: 0, strength: 1.0, timeS: 10 });
    renderer.setRing(closedCylinderRing());
    const cylFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(sumRegion(cylFrame.rgba, 192, 0, 0, 192, 128).lit).toBe(0);
    expect(await device?.popErrorScope()).toBeNull();

    // 7. Opaque terrain silhouette (depth = 0.25): exact 0-pixel bleed
    const occPass = createZodiacalBandPass();
    occPass.setDebugOverride({ sunElevRad: -0.25, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const occRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-terrain-silhouette', module: { default: () => terrainSilhouettePass() } },
        { id: 'zodiacal-band', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(ring);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumRegion(occFrame.rgba, 160, 0, 0, 160, 90).lit).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = openNightRing(1.0);
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 200, yaw: 0, pitch: 0.35, fovRad: 1.05, timeS: 20 }, true);

    const pass: ZodiacalBandPass = createZodiacalBandPass();
    pass.setDebugOverride({ sunElevRad: -0.25, sunAzRad: 0, strength: 1.0, timeS: 20 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'zodiacal-band', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();
    const device = renderer.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    const budget = await measureBudget(
      () => {
        renderer.frame();
      },
      { rounds: 8, warmups: 2, pauseMs: 5 },
    );

    console.info(
      `[zodiacal-band] 1080p high frame encode: ms=${budget.ms.toFixed(4)} normalised=${budget.normalisedMs.toFixed(4)} (factor=${budget.runnerFactor.toFixed(2)}), f16=${pass.usingF16}, software=${isSoftware}`,
    );
    // Real Metal 3 budget: < 0.5 ms full frame; CI cap 10x = 5.0 ms (50 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(budget.normalisedMs).toBeLessThan(isSoftware ? 50.0 : 5.0);
    expect(await device?.popErrorScope()).toBeNull();
  });
});
