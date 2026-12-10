import { floorMod, PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createSunGlitterPass, { flag, SUN_GLITTER_PASS_ORDER, type SunGlitterPass } from './pass.ts';
import type { SunGlitterHeightSampler } from './placement.ts';

function sumRgb(rgba: Uint8Array): { r: number; g: number; b: number; total: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    r += rgba[i] ?? 0;
    g += rgba[i + 1] ?? 0;
    b += rgba[i + 2] ?? 0;
  }
  return { r, g, b, total: r + g + b };
}

function sampleRegionRgb(
  rgba: Uint8Array,
  width: number,
  height: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
): { r: number; g: number; b: number; total: number } {
  const x0 = Math.max(0, Math.floor(u0 * width));
  const x1 = Math.min(width, Math.ceil(u1 * width));
  const y0 = Math.max(0, Math.floor(v0 * height));
  const y1 = Math.min(height, Math.ceil(v1 * height));
  let r = 0;
  let g = 0;
  let b = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      r += rgba[idx] ?? 0;
      g += rgba[idx + 1] ?? 0;
      b += rgba[idx + 2] ?? 0;
    }
  }
  return { r, g, b, total: r + g + b };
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

/** Clears depth to 0.5 (close foreground occluder) so reversed-Z rejects ocean glints cleanly. */
function foregroundOccluderPass(): RenderPass {
  return {
    name: 'test-fg-occluder',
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

describe('SunGlitterPass (WebGPU, ?flags=sun-glitter)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders sparkling golden-silver ocean glitter road toward the sun, skips away-from-sun/night/Option B windows, occludes behind foreground, honors reducedMotion, and meets 1080p Metal 3 budget', async () => {
    const all = [{ id: 'sun-glitter', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'sun-glitter')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'sun-glitter')).toBe(true);
    expect(SUN_GLITTER_PASS_ORDER).toBe(PASS_ORDER.water + 9);

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter);

    const ring = { ...debugRing(), seed: 44289n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing = { ...ring, condition: 'wrecked' as const };
    const oneillBanded: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20480,
      widthM: 8000,
    };

    const goldenSun = {
      sunDir: [Math.cos(0.16), 0, Math.sin(0.16)] as const,
      sunVisible: 1,
      sunColor: [1.0, 0.96, 0.9] as const,
      strength: 1.0,
    };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 2000,
        u: 0,
        h: 240,
        yaw: 0,
        pitch: -0.18,
        fovRad: (60 * Math.PI) / 180,
        timeS: 10.0,
      },
      true,
    );

    // 1. Golden-hour ocean sun-glitter sparkle road straight ahead along +s.
    const pass = createSunGlitterPass() as SunGlitterPass;
    pass.setHeightSampler(() => -28);
    pass.setDebugOverride(goldenSun);
    const r = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sun-glitter', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const glitterFrame = await captureFrame(r);
    const totalRgb = sumRgb(glitterFrame.rgba);
    const centerStrip = sampleRegionRgb(glitterFrame.rgba, 320, 180, 0.35, 0.4, 0.65, 0.95);
    const outerLeft = sampleRegionRgb(glitterFrame.rgba, 320, 180, 0.0, 0.4, 0.15, 0.95);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastPatchCount).toBeGreaterThan(40);
    expect(pass.lastSkipReason).toBe('ok');
    expect(totalRgb.total).toBeGreaterThan(20_000);
    // Warm golden glitter at low 9-deg sun (R > B) concentrated along the center solar azimuth road.
    expect(totalRgb.r).toBeGreaterThan(totalRgb.b * 1.2);
    expect(centerStrip.total).toBeGreaterThan(outerLeft.total * 2);

    // 2. Live wave-facet twinkle animates across time, while reducedMotion freezes to 0-byte diff.
    view.set({ timeS: 13.0 }, true);
    const movedFrame = await captureFrame(r);
    expect(maxByteDiff(glitterFrame.rgba, movedFrame.rgba)).toBeGreaterThan(10);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rmA = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const rmB = await captureFrame(r);
    expect(sumRgb(rmA.rgba).total).toBeGreaterThan(20_000);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 10.0 }, true);

    // 3. Looking away from the sun (yaw = PI) -> strict 0-draw away-from-sun skip + 0 RGB.
    view.set({ yaw: Math.PI }, true);
    const awayFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away-from-sun');
    expect(sumRgb(awayFrame.rgba).total).toBe(0);
    view.set({ yaw: 0 }, true);

    // 4. O'Neill Option B (bands = 6): axial glitter road inside Window Strip 0 -> 0 draws / 0 RGB;
    //    same axial road inside Land Strip 0 -> active!
    const windowCenterS = (3 * oneillBanded.circumferenceM) / 12; // 5120 m
    const landCenterS = oneillBanded.circumferenceM / 12; // 1706.7 m
    const axialSun = {
      sunDir: [0, Math.cos(0.18), Math.sin(0.18)] as const,
      sunVisible: 1,
      sunColor: [1.0, 0.96, 0.9] as const,
      strength: 1.0,
    };
    const windowOceanOnly: SunGlitterHeightSampler = (_r, ts0, sOff) => {
      const ws = floorMod(ts0 * TILE_BASE_M + sOff, oneillBanded.circumferenceM);
      return Math.abs(ws - windowCenterS) < 1600 ? -24 : 30;
    };

    r.setRing(oneillBanded);
    pass.setDebugOverride(axialSun);
    pass.setHeightSampler(windowOceanOnly);
    view.set({ s: windowCenterS, u: -2000, yaw: Math.PI * 0.5 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('no-ocean');
    expect(sumRgb(winFrame.rgba).total).toBe(0);

    pass.setHeightSampler(() => -24);
    view.set({ s: landCenterS, u: -2000, yaw: Math.PI * 0.5 }, true);
    const landFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(landFrame.rgba).total).toBeGreaterThan(8_000);

    // 5. Fast-skips: night, vacuum, wrecked, dry land.
    r.setRing(ring);
    view.set({ s: 2000, u: 0, yaw: 0 }, true);
    pass.setDebugOverride({ sunDir: [1, 0, 0.004], sunVisible: 1 });
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
    expect(sumRgb(nightFrame.rgba).total).toBe(0);
    pass.setDebugOverride(goldenSun);

    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba).total).toBe(0);

    r.setRing(wreckedRing);
    const wreckFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(sumRgb(wreckFrame.rgba).total).toBe(0);

    r.setRing(ring);
    pass.setHeightSampler(() => 25);
    const dryFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('no-ocean');
    expect(sumRgb(dryFrame.rgba).total).toBe(0);

    // 6. Reversed-Z foreground occlusion (depth = 0.5) -> exact 0 RGB leak.
    const occPass = createSunGlitterPass() as SunGlitterPass;
    occPass.setHeightSampler(() => -28);
    occPass.setDebugOverride(goldenSun);
    const rOcc = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-fg-occluder', module: { default: () => foregroundOccluderPass() } },
        { id: 'sun-glitter', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumRgb(occFrame.rgba).total).toBe(0);

    // 7. 1080p high warm-frame CPU submission budget (hardware budget < 0.05 ms; CI 10x+ &
    //    software-adapter guarded).
    const perfPass = createSunGlitterPass() as SunGlitterPass;
    perfPass.setHeightSampler(() => -28);
    perfPass.setDebugOverride(goldenSun);
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sun-glitter', module: { default: () => perfPass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(ring);
    await r1080.start();

    const budget = await measureBudget(() => r1080.frame(), {
      rounds: 8,
      warmups: 2,
      pauseMs: 5,
    });
    const capMs = isSoftware ? 50.0 : 5.0;
    console.info(
      `[sun-glitter 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms (f16=${perfPass.usedF16}, patches=${perfPass.lastPatchCount}, cacheHit=${perfPass.lastCacheHit}, sw=${isSoftware}, cap=${capMs} ms)`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(perfPass.lastCacheHit).toBe(true);
    expect(budget.normalisedMs).toBeLessThan(capMs);
  });
});
