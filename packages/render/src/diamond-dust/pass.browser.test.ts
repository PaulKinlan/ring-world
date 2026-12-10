import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createDiamondDustPass, {
  DIAMOND_DUST_PASS_ORDER,
  type DiamondDustPass,
  flag,
} from './pass.ts';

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

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > diff) diff = d;
  }
  return diff;
}

/** Clears depth to 0.5 (close foreground occluder) so reversed-Z depth test rejects distant glints. */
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

describe('DiamondDustPass (WebGPU, ?flags=diamond-dust)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders prismatic sunlit alpine diamond-dust sparkles above snowline, excludes warm lowlands & Option B windows, occludes behind foreground, honors reducedMotion, and meets 1080p Metal 3 budget', async () => {
    const all = [{ id: 'diamond-dust', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'diamond-dust')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'diamond-dust')).toBe(true);
    expect(DIAMOND_DUST_PASS_ORDER).toBe(PASS_ORDER.clouds + 91);

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter);

    const ring = { ...debugRing(), seed: 61358n };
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
    const crispSun = {
      sunDir: [0.45, 0.25, 0.85] as const,
      sunVisible: 1,
      sunColor: [1.0, 0.98, 0.96] as const,
      strength: 1.0,
    };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 2000,
        u: 0,
        h: 432,
        yaw: 0,
        pitch: 0.04,
        fovRad: (60 * Math.PI) / 180,
        timeS: 10.0,
      },
      true,
    );

    // 1. Frigid sunlit snowfield (420 m > snowline, AGL = 12 m): prismatic diamond-dust glints.
    const pass = createDiamondDustPass() as DiamondDustPass;
    pass.setHeightSampler(() => 420);
    pass.setDebugOverride(crispSun);
    const r = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'diamond-dust', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const activeFrame = await captureFrame(r);
    const activeRgb = sumRgb(activeFrame.rgba);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCrystalCount).toBeGreaterThan(80);
    expect(pass.lastSkipReason).toBe('ok');
    expect(activeRgb.total).toBeGreaterThan(15_000);

    // 2. Live drift & tumble twinkle animate across time, while reducedMotion freezes to 0-byte diff.
    view.set({ timeS: 13.0 }, true);
    const movedFrame = await captureFrame(r);
    expect(maxByteDiff(activeFrame.rgba, movedFrame.rgba)).toBeGreaterThan(10);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rmA = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const rmB = await captureFrame(r);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(sumRgb(rmA.rgba).total).toBeGreaterThan(15_000);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 10.0 }, true);

    // 3. O'Neill Option B (bands = 6): Window Strip 0 -> exact 0 draws / 0 RGB; Land Strip 0 active.
    r.setRing(oneillBanded);
    view.set({ s: (3 * oneillBanded.circumferenceM) / 12 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('warm-air');
    expect(sumRgb(winFrame.rgba).total).toBe(0);

    view.set({ s: oneillBanded.circumferenceM / 12 }, true);
    const landFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(landFrame.rgba).total).toBeGreaterThan(10_000);

    // 4. Fast-skips: warm lowland (< snowline), high-altitude (> 180 m AGL), night, vacuum, wrecked.
    r.setRing(ring);
    pass.setHeightSampler(() => 40);
    view.set({ s: 2000, h: 55 }, true);
    const warmFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('warm-air');
    expect(sumRgb(warmFrame.rgba).total).toBe(0);

    pass.setHeightSampler(() => 420);
    view.set({ h: 680 }, true);
    const highAltFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-altitude');
    expect(sumRgb(highAltFrame.rgba).total).toBe(0);
    view.set({ h: 432 }, true);

    pass.setDebugOverride({ sunDir: [0.999, 0, 0.01], sunVisible: 1 });
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
    expect(sumRgb(nightFrame.rgba).total).toBe(0);
    pass.setDebugOverride(crispSun);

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

    // 5. Reversed-Z foreground occlusion (depth = 0.5) -> exact 0 RGB leak.
    const occPass = createDiamondDustPass() as DiamondDustPass;
    occPass.setHeightSampler(() => 420);
    occPass.setDebugOverride(crispSun);
    const rOcc = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-fg-occluder', module: { default: () => foregroundOccluderPass() } },
        { id: 'diamond-dust', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumRgb(occFrame.rgba).total).toBe(0);

    // 6. 1080p high warm-frame CPU submission budget (hardware budget < 0.05 ms; CI 10x+ &
    //    software-adapter guarded).
    const perfPass = createDiamondDustPass() as DiamondDustPass;
    perfPass.setHeightSampler(() => 420);
    perfPass.setDebugOverride(crispSun);
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'diamond-dust', module: { default: () => perfPass, flag } }],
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
      `[diamond-dust 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms (f16=${perfPass.usedF16}, crystals=${perfPass.lastCrystalCount}, cacheHit=${perfPass.lastCacheHit}, sw=${isSoftware}, cap=${capMs} ms)`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(perfPass.lastCacheHit).toBe(true);
    expect(budget.normalisedMs).toBeLessThan(capMs);
  });
});
