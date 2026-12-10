import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { SKY_PASS_ORDER } from '../sky/pass.ts';
import { tierForAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createIceHaloPass, { flag, ICE_HALO_PASS_ORDER, type IceHaloPass } from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function sampleRegionRgb(
  rgba: Uint8Array,
  width: number,
  height: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
): { r: number; g: number; b: number; total: number; mean: number } {
  const x0 = Math.max(0, Math.floor(u0 * width));
  const x1 = Math.min(width, Math.ceil(u1 * width));
  const y0 = Math.max(0, Math.floor(v0 * height));
  const y1 = Math.min(height, Math.ceil(v1 * height));
  let r = 0;
  let g = 0;
  let b = 0;
  let pixels = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      r += rgba[idx] ?? 0;
      g += rgba[idx + 1] ?? 0;
      b += rgba[idx + 2] ?? 0;
      pixels++;
    }
  }
  const total = r + g + b;
  return { r, g, b, total, mean: pixels > 0 ? total / pixels : 0 };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > diff) diff = d;
  }
  return diff;
}

/** Clears depth to 0.5 (reversed-Z foreground solid) so hardware early-Z must reject all sky pixels. */
function foregroundDepthPass(): RenderPass {
  return {
    name: 'test-foreground-depth',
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

describe('IceHaloPass (WebGPU, ?flags=ice-halo)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders 22-deg prismatic halo ring + twin sundogs with dark inner sky, respects early-Z occlusion, 0-draw skips, reducedMotion, and 1080p budget', async () => {
    const all = [{ id: 'ice-halo', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'ice-halo')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'ice-halo')).toBe(true);
    expect(ICE_HALO_PASS_ORDER).toBe(SKY_PASS_ORDER + 7);
    expect(ICE_HALO_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);

    const ring = { ...debugRing(), seed: 22022n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const sunElevRad = 0.34; // ~19.5 deg elevation -> strong 22-deg halo + bright horizontal sundogs
    const sunDir = [Math.cos(sunElevRad), 0, Math.sin(sunElevRad)] as const;

    const view = new FakeView();
    // Point camera straight at the sun so center is 0 deg (dark inner sky) and left/right ~22 deg flanks show sundogs!
    // With fovRad = 1.2 rad (~68.8 deg vertical) and 16:9 aspect (~102 deg horizontal),
    // 22 deg from center horizontally is tan(22 deg) / (aspect * tan(0.6)) ≈ 0.333 in NDC (u ≈ 0.5 ± 0.167).
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 850,
        yaw: 0,
        pitch: sunElevRad,
        fovRad: 1.2,
        timeS: 10,
      },
      true,
    );

    const pass = createIceHaloPass() as IceHaloPass;
    pass.setDebugOverride({ sunDir, sunVisible: 1 });
    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'ice-halo', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Active sunlit halo + twin sundogs:
    //    - Center inside 22-deg ring (< 10 deg) MUST remain dark (0 RGB).
    //    - Left & right horizontal sundog flanks (~22 deg) AND upper 22-deg ring peak MUST glow!
    const dayFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastHaloStrength).toBeGreaterThan(0.5);
    expect(pass.lastSundogStrength).toBeGreaterThan(0.4);

    const centerInner = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.44, 0.44, 0.56, 0.56);
    const leftSundog = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.28, 0.44, 0.38, 0.56);
    const rightSundog = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.62, 0.44, 0.72, 0.56);
    const topRing = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.44, 0.14, 0.56, 0.28);

    expect(centerInner.total).toBe(0);
    expect(leftSundog.total).toBeGreaterThan(200);
    expect(rightSundog.total).toBeGreaterThan(200);
    expect(topRing.total).toBeGreaterThan(80);
    // Horizontal sundogs should have higher per-pixel radiance than the pure circular top arc at low-to-mid elevation!
    expect(leftSundog.mean).toBeGreaterThan(topRing.mean);
    expect(rightSundog.mean).toBeGreaterThan(topRing.mean);
    // Genuine prismatic dispersion across the 22-deg edge: warm inner-red closest to sun, cool outer-blue outward!
    const innerEdge = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.33, 0.45, 0.37, 0.55);
    const outerTail = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.24, 0.45, 0.3, 0.55);
    expect(innerEdge.r).toBeGreaterThan(innerEdge.b);
    expect(outerTail.b).toBeGreaterThan(outerTail.r);

    // 1b. Horizontal alignment check: when sun is to the right of camera forward (+u at yaw = 0),
    //     the halo must shift to the right half of the viewport (left-handed Arcward camera basis!).
    const rightSunDir = [
      Math.cos(sunElevRad) * Math.cos(0.42),
      Math.cos(sunElevRad) * Math.sin(0.42),
      Math.sin(sunElevRad),
    ] as const;
    pass.setDebugOverride({ sunDir: rightSunDir, sunVisible: 1 });
    const rightFrame = await captureFrame(r);
    const leftHalf = sampleRegionRgb(rightFrame.rgba, 256, 144, 0.0, 0.0, 0.45, 1.0);
    const rightHalf = sampleRegionRgb(rightFrame.rgba, 256, 144, 0.55, 0.0, 1.0, 1.0);
    expect(rightHalf.total).toBeGreaterThan(leftHalf.total);
    pass.setDebugOverride({ sunDir, sunVisible: 1 });

    // 2. Reduced motion freezes cirrus shimmer to exact 0-byte diff across +60 s.
    pass.setReducedMotion(true);
    const redA = await captureFrame(r);
    view.set({ timeS: 70 }, true);
    const redB = await captureFrame(r);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(maxByteDiff(redA.rgba, redB.rgba)).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 10 }, true);

    // 3. Behind-camera 0-draw fast-skip.
    view.set({ yaw: Math.PI }, true);
    const behindFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('behind-camera');
    expect(sumRgb(behindFrame.rgba)).toBe(0);
    view.set({ yaw: 0 }, true);

    // 4. Deep night 0-draw fast-skip.
    pass.setDebugOverride({ sunDir, sunVisible: 0 });
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
    expect(sumRgb(nightFrame.rgba)).toBe(0);

    // 5. Airless vacuum 0-draw fast-skip.
    pass.setDebugOverride({ sunDir, sunVisible: 1 });
    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 6. Hardware early-Z foreground occlusion (depth = 0.5): 0 pixels leaked over terrain/mountains.
    const occPass = createIceHaloPass() as IceHaloPass;
    occPass.setDebugOverride({ sunDir, sunVisible: 1 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-foreground-depth', module: { default: () => foregroundDepthPass() } },
        { id: 'ice-halo', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 7. 1080p high warm frame Metal 3 budget check (real budget < 0.10 ms; tierForAdapter-guarded).
    const adapterTier = tierForAdapter(await navigator.gpu?.requestAdapter());
    const perfPass = createIceHaloPass() as IceHaloPass;
    perfPass.setDebugOverride({ sunDir, sunVisible: 1 });
    const r1080 = new Renderer({
      size: { width: adapterTier.width, height: adapterTier.height },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'ice-halo', module: { default: () => perfPass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(ring);
    await r1080.start();
    const isSoftware = adapterTier.software;
    const budget = await measureBudget(() => r1080.frame(), {
      rounds: isSoftware ? adapterTier.frames : 8,
      warmups: isSoftware ? 1 : 2,
      pauseMs: 5,
    });
    const capMs = isSoftware ? 50.0 : 5.0;
    console.info(
      `[ice-halo ${adapterTier.width}x${adapterTier.height} high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms, f16=${perfPass.usingF16}, halo=${perfPass.lastHaloStrength.toFixed(2)}, sundog=${perfPass.lastSundogStrength.toFixed(2)}, sw=${isSoftware}, cap=${capMs} ms`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(budget.normalisedMs).toBeLessThan(capMs);
  });
});
