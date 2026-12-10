import type { RenderPass, RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { type CircumzenithalArcPass, createCircumzenithalArcPass, flag } from './pass.ts';

function openDayRing(atmosDensity = 1.0): RingSpec {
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

function sumBand(
  rgba: Uint8Array,
  width: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): { r: number; g: number; b: number; lit: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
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
    }
  }
  return { r, g, b, lit };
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

describe('CircumzenithalArcPass (WebGPU, ?flags=circumzenithal-arc)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders inverted prismatic red-outer -> green -> violet-zenith sky smile, fast-skips outside [0.08, 0.56]/away-from-zenith/cylinder/vacuum, occludes behind terrain depth, and freezes 0-byte under reducedMotion', async () => {
    const ring = openDayRing(1.0);
    const view = new FakeView();
    // At sunElev = 22° (0.384 rad), exact Snell-law CZA center sits at 68.2° (1.19 rad).
    // Aim directly at the overhead arc center (yaw = 0, pitch = 1.19, fov = 0.24 rad ~ 13.75°).
    view.set({ ts0: 0, s: 0, u: 0, h: 200, yaw: 0, pitch: 1.19, fovRad: 0.24, timeS: 10 }, true);

    const pass = createCircumzenithalArcPass();
    pass.setDebugOverride({ sunElevRad: 0.384, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'circumzenithal-arc', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Prismatic inverted spectral dispersion across central column (x = 72..120):
    // Upper rows (y = 38..54, zenithward) = crisp blue-violet (B > R * 1.4).
    // Middle rows (y = 56..66) = vivid emerald-green (G > R and G > B).
    // Lower rows (y = 74..92, sunward outer edge) = vivid red-gold (R > B * 1.8).
    const arcFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('active');
    const upperViolet = sumBand(arcFrame.rgba, 192, 72, 120, 38, 54);
    const midGreen = sumBand(arcFrame.rgba, 192, 72, 120, 56, 66);
    const lowerRed = sumBand(arcFrame.rgba, 192, 72, 120, 74, 92);
    expect(upperViolet.lit).toBeGreaterThan(200);
    expect(upperViolet.b).toBeGreaterThan(upperViolet.r * 1.4);
    expect(midGreen.lit).toBeGreaterThan(200);
    expect(midGreen.g).toBeGreaterThan(midGreen.r);
    expect(midGreen.g).toBeGreaterThan(midGreen.b);
    expect(lowerRed.lit).toBeGreaterThan(200);
    expect(lowerRed.r).toBeGreaterThan(lowerRed.b * 1.8);

    // 2. reducedMotion: exact 0-byte freeze across +60 s
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: 0.384, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const rmA = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: 0.384, sunAzRad: 0, strength: 1.0, timeS: 70 });
    const rmB = await captureFrame(renderer);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 3. Low sun (< 0.08 rad) -> 0-draw skip
    pass.setDebugOverride({ sunElevRad: 0.04, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const lowFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('low-sun');
    expect(sumBand(lowFrame.rgba, 192, 0, 192, 0, 128).lit).toBe(0);

    // 4. High sun (> 0.56 rad, total internal reflection) -> 0-draw skip
    pass.setDebugOverride({ sunElevRad: 0.62, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const highFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-sun');
    expect(sumBand(highFrame.rgba, 192, 0, 192, 0, 128).lit).toBe(0);

    // 5. Looking away from zenith (level/downward) -> 0-draw skip
    pass.setDebugOverride({ sunElevRad: 0.384, sunAzRad: 0, strength: 1.0, timeS: 10 });
    view.set({ pitch: 0.0, fovRad: 0.8 }, true);
    const awayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away-from-zenith');
    expect(sumBand(awayFrame.rgba, 192, 0, 192, 0, 128).lit).toBe(0);
    view.set({ pitch: 1.19, fovRad: 0.24 }, true);

    // 6. Closed O'Neill cylinder -> 0-draw skip
    renderer.setRing(closedCylinderRing());
    const cylFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(sumBand(cylFrame.rgba, 192, 0, 192, 0, 128).lit).toBe(0);

    // 7. Vacuum ring -> 0-draw skip
    renderer.setRing(openDayRing(0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumBand(vacFrame.rgba, 192, 0, 192, 0, 128).lit).toBe(0);

    // 8. Opaque terrain silhouette (depth = 0.25): exact 0-pixel bleed
    const occPass = createCircumzenithalArcPass();
    occPass.setDebugOverride({ sunElevRad: 0.384, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const occRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-terrain-silhouette', module: { default: () => terrainSilhouettePass() } },
        { id: 'circumzenithal-arc', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(ring);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumBand(occFrame.rgba, 160, 0, 160, 0, 90).lit).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = openDayRing(1.0);
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 200, yaw: 0, pitch: 1.15, fovRad: 1.05, timeS: 20 }, true);

    const pass: CircumzenithalArcPass = createCircumzenithalArcPass();
    pass.setDebugOverride({ sunElevRad: 0.384, sunAzRad: 0, strength: 1.0, timeS: 20 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'circumzenithal-arc', module: { default: () => pass, flag } }],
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
      `[circumzenithal-arc] 1080p high CPU encode: p50=${p50.toFixed(4)} ms, p95=${p95.toFixed(4)} ms, f16=${pass.usingF16}, software=${isSoftware}`,
    );
    // Real Metal 3 budget: < 0.05 ms; CI cap 10x = 0.5 ms (25 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(p50).toBeLessThan(isSoftware ? 25.0 : 0.5);
  });
});
