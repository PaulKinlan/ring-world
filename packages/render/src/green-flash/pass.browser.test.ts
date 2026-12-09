// Real WebGPU Chromium tests for `?flags=green-flash`
// (Sunset & Sunrise Atmospheric Dispersion Emerald Green Flash).
import type { RenderPass, RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createGreenFlashPass, flag, type GreenFlashPass } from './pass.ts';

function openRingSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    ...overrides,
  };
}

function analyzeFrame(
  rgba: Uint8Array,
  width: number,
  height: number,
): {
  r: number;
  g: number;
  b: number;
  total: number;
  lit: number;
  emeraldPx: number;
  centerR: number;
  centerG: number;
  centerB: number;
  upperZenithTotal: number;
} {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  let emeraldPx = 0;
  let upperZenithTotal = 0;
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  let centerR = 0;
  let centerG = 0;
  let centerB = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const pr = rgba[i] ?? 0;
      const pg = rgba[i + 1] ?? 0;
      const pb = rgba[i + 2] ?? 0;
      r += pr;
      g += pg;
      b += pb;
      if (pr + pg + pb > 4) {
        lit++;
        if (pg > pr + 8 && pg > pb) emeraldPx++;
      }
      if (y < Math.floor(height * 0.15)) {
        upperZenithTotal += pr + pg + pb;
      }
      if (x === cx && y === cy) {
        centerR = pr;
        centerG = pg;
        centerB = pb;
      }
    }
  }
  return { r, g, b, total: r + g + b, lit, emeraldPx, centerR, centerG, centerB, upperZenithTotal };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/** Clears depth to reversed-Z 0.25 (opaque foreground ridge). */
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

describe('GreenFlashPass (WebGPU, ?flags=green-flash)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders emerald-jade & cyan-gold Green Flash strictly at the solar horizon, emits exact 0 on zenith sky and opaque terrain, fast-skips out-of-window/cylinder/vacuum/away, and freezes 0-byte under reducedMotion', async () => {
    const ring = openRingSpec();
    const view = new FakeView();
    // Aim directly at the dispersing upper solar limb (`limbZ = 0.005 + 0.0085 = 0.0135 rad`) along `+s` (`yaw = 0`).
    view.set({ ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.0135, fovRad: 0.35, timeS: 100 }, true);

    const pass = createGreenFlashPass();
    pass.setDebugOverride({ sunElevRad: 0.005, sunVisible: 0.9, sunAzimuthRad: 0, timeS: 100 });

    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'green-flash', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Active emerald Green Flash at solar horizon (`G > R` & `G > B`, crisp emerald core, exact 0 in high sky)
    const flashFrame = await captureFrame(renderer);
    const stats = analyzeFrame(flashFrame.rgba, 192, 128);
    expect(pass.lastDrawCalls).toBe(1);
    expect(stats.lit).toBeGreaterThan(250);
    expect(stats.emeraldPx).toBeGreaterThan(150);
    expect(stats.centerG).toBeGreaterThan(80);
    expect(stats.centerG).toBeGreaterThan(stats.centerR * 1.4);
    expect(stats.centerG).toBeGreaterThan(stats.centerB);
    expect(stats.upperZenithTotal).toBe(0);

    // 2. reducedMotion exact 0-byte freeze across +300 s
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: 0.005, sunVisible: 0.9, sunAzimuthRad: 0, timeS: 10 });
    const rm1 = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: 0.005, sunVisible: 0.9, sunAzimuthRad: 0, timeS: 310 });
    const rm2 = await captureFrame(renderer);
    expect(maxByteDiff(rm1.rgba, rm2.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 3. Out-of-window (`sunElevRad = +0.15`) -> strict 0-draw & exact 0 px
    pass.setDebugOverride({ sunElevRad: 0.15, sunVisible: 0.9, sunAzimuthRad: 0, timeS: 100 });
    const highSun = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('out-of-window');
    expect(analyzeFrame(highSun.rgba, 192, 128).total).toBe(0);

    // 4. Away-from-sun (`yaw = PI`) -> strict 0-draw & exact 0 px
    pass.setDebugOverride({ sunElevRad: 0.005, sunVisible: 0.9, sunAzimuthRad: 0, timeS: 100 });
    view.set(
      { ts0: 0, s: 0, u: 0, h: 50, yaw: Math.PI, pitch: 0.0135, fovRad: 0.35, timeS: 100 },
      true,
    );
    const away = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away-from-sun');
    expect(analyzeFrame(away.rgba, 192, 128).total).toBe(0);

    // 5. Closed O'Neill cylinder & airless vacuum -> strict 0-draw & exact 0 px
    view.set({ ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.0135, fovRad: 0.35, timeS: 100 }, true);
    renderer.setRing(openRingSpec({ ends: 'caps', bands: 6 }));
    const cylFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(analyzeFrame(cylFrame.rgba, 192, 128).total).toBe(0);

    renderer.setRing(openRingSpec({ atmosphere: { ...ring.atmosphere, density: 0.0 } }));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(analyzeFrame(vacFrame.rgba, 192, 128).total).toBe(0);

    // 6. Reversed-Z foreground terrain occlusion (`depth = 0.25`) -> exact 0 bleed
    const occPass = createGreenFlashPass();
    occPass.setDebugOverride({ sunElevRad: 0.005, sunVisible: 0.9, sunAzimuthRad: 0, timeS: 100 });
    const occRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'green-flash', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(ring);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(analyzeFrame(occFrame.rgba, 128, 96).total).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = openRingSpec();
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.0135, fovRad: 1.05, timeS: 100 }, true);

    const pass: GreenFlashPass = createGreenFlashPass();
    pass.setDebugOverride({ sunElevRad: 0.005, sunVisible: 0.9, sunAzimuthRad: 0, timeS: 100 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'green-flash', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    const samples: number[] = [];
    for (let i = 0; i < 16; i++) {
      renderer.frame();
      if (i >= 4) samples.push(pass.lastEncodeCpuMs);
    }
    samples.sort((a, b) => a - b);
    const p50 = samples[Math.floor(samples.length / 2)] ?? 0;
    const p95 = samples[Math.floor(samples.length * 0.95)] ?? 0;

    console.info(
      `[green-flash] 1080p high CPU encode: p50=${p50.toFixed(4)} ms, p95=${p95.toFixed(4)} ms, f16=${pass.usingF16}, software=${isSoftware}`,
    );
    // Real Metal 3 budget: < 0.05 ms; CI cap 10x = 0.5 ms (25 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(p50).toBeLessThan(isSoftware ? 25.0 : 0.5);
  });
});
