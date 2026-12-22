import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { type ArchEarthshinePass, createArchEarthshinePass, flag } from './pass.ts';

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

describe('ArchEarthshinePass (WebGPU, ?flags=arch-earthshine)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders cerulean-emerald meridian archlight bounce, culls cross-ring off-meridian views, scales with Rayleigh density & eclipse totality, fast-skips daylight/cylinder/vacuum, occludes behind terrain depth, and freezes 0-byte under reducedMotion', async () => {
    const ring = openNightRing(1.0);
    const view = new FakeView();
    // Look upward along the spinward ring meridian plane (yaw = 0 => dir.y = 0 down the center column!)
    view.set({ ts0: 0, s: 0, u: 0, h: 200, yaw: 0, pitch: 0.78, fovRad: 1.15, timeS: 10 }, true);

    const pass = createArchEarthshinePass();
    pass.setDebugOverride({
      sunElevRad: -0.25,
      sunVisible: 0,
      oppArchIllum: 1.0,
      strength: 1.0,
      timeS: 10,
    });
    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'arch-earthshine', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Along-meridian night view: central meridian glows cerulean-emerald (G > R, B > R), brighter than lateral edges
    const meridianFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('active');
    const centerStrip = sumRegion(meridianFrame.rgba, 192, 76, 16, 116, 112);
    const leftEdge = sumRegion(meridianFrame.rgba, 192, 0, 16, 24, 112);
    expect(centerStrip.lit).toBeGreaterThan(2_500);
    expect(centerStrip.g).toBeGreaterThan(centerStrip.r * 1.4);
    expect(centerStrip.b).toBeGreaterThan(centerStrip.r * 1.4);
    expect(centerStrip.total / centerStrip.count).toBeGreaterThan(
      (leftEdge.total / leftEdge.count) * 1.8,
    );

    // 2. Cross-ring view well off the meridian plane (yaw = pi/2, pitch = 0.2, narrow FOV => |dir.y| > 0.8): exact 0 lit px
    view.set({ yaw: Math.PI * 0.5, pitch: 0.2, fovRad: 0.45 }, true);
    const crossFrame = await captureFrame(renderer);
    expect(sumRegion(crossFrame.rgba, 192, 0, 0, 192, 128).lit).toBe(0);
    view.set({ yaw: 0, pitch: 0.78, fovRad: 1.15 }, true);

    // 3. Rayleigh atmospheric density scaling: dense air (1.2) > thin air (0.15)
    renderer.setRing(openNightRing(0.15));
    const thinFrame = await captureFrame(renderer);
    renderer.setRing(openNightRing(1.2));
    const denseFrame = await captureFrame(renderer);
    expect(sumRegion(denseFrame.rgba, 192, 0, 0, 192, 128).total).toBeGreaterThan(
      sumRegion(thinFrame.rgba, 192, 0, 0, 192, 128).total * 1.3,
    );
    renderer.setRing(ring);

    // 4. Shadow-square eclipse totality (sunElev = 0.45, sunVisible = 0): active!
    pass.setDebugOverride({
      sunElevRad: 0.45,
      sunVisible: 0,
      oppArchIllum: 1.0,
      strength: 1.0,
      timeS: 10,
    });
    const eclipseFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRegion(eclipseFrame.rgba, 192, 0, 0, 192, 128).lit).toBeGreaterThan(2_000);

    // 5. reducedMotion: exact 0-byte freeze across +60 s and 0-byte steady-state uniform dedup
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: -0.25, sunVisible: 0, strength: 1.0, timeS: 10 });
    const rmA = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: -0.25, sunVisible: 0, strength: 1.0, timeS: 70 });
    const rmB = await captureFrame(renderer);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 6. Un-eclipsed daylight fast-skip -> 0 draws, 0 lit px
    pass.setDebugOverride({ sunElevRad: 0.45, sunVisible: 1.0, strength: 1.0, timeS: 10 });
    const dayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('daylight');
    expect(sumRegion(dayFrame.rgba, 192, 0, 0, 192, 128).lit).toBe(0);

    // 7. Closed O'Neill cylinder fast-skip -> 0 draws, 0 lit px
    pass.setDebugOverride({ sunElevRad: -0.25, sunVisible: 0, strength: 1.0, timeS: 10 });
    renderer.setRing(closedCylinderRing());
    const cylFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(sumRegion(cylFrame.rgba, 192, 0, 0, 192, 128).lit).toBe(0);

    // 8. Vacuum ring fast-skip -> 0 draws, 0 lit px
    renderer.setRing(openNightRing(0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRegion(vacFrame.rgba, 192, 0, 0, 192, 128).lit).toBe(0);

    // 9. Opaque terrain silhouette (depth = 0.25): exact 0-pixel bleed
    const occPass = createArchEarthshinePass();
    occPass.setDebugOverride({ sunElevRad: -0.25, sunVisible: 0, strength: 1.0, timeS: 10 });
    const occRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-terrain-silhouette', module: { default: () => terrainSilhouettePass() } },
        { id: 'arch-earthshine', module: { default: () => occPass, flag } },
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
    view.set({ ts0: 0, s: 0, u: 0, h: 200, yaw: 0, pitch: 0.78, fovRad: 1.05, timeS: 20 }, true);

    const pass: ArchEarthshinePass = createArchEarthshinePass();
    pass.setDebugOverride({ sunElevRad: -0.25, sunVisible: 0, strength: 1.0, timeS: 20 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'arch-earthshine', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    renderer.frame();
    const budget = await measureBudget(
      () => {
        renderer.frame();
      },
      isSoftware ? { rounds: 2, warmups: 1, pauseMs: 1 } : { rounds: 10, warmups: 4, pauseMs: 5 },
    );
    await renderer.device?.queue.onSubmittedWorkDone();

    console.info(
      `[arch-earthshine] 1080p high CPU encode: normalised=${budget.normalisedMs.toFixed(4)} ms, f16=${pass.usingF16}, software=${isSoftware}`,
    );
    // Measures a whole renderer frame, not this pass alone: real frame CPU budget 0.5 ms,
    // Rule-9 10x cap = 5.0 ms on every adapter (the pass's own 0.05 ms is held by `pnpm bench`).
    expect(pass.lastDrawCalls).toBe(1);
    expect(budget.normalisedMs).toBeLessThan(5.0);
  });
});
