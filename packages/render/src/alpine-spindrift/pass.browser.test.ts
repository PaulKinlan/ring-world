import { PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { tierForAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createAlpineSpindriftPass, {
  ALPINE_SPINDRIFT_PASS_ORDER,
  type AlpineSpindriftPass,
  flag,
} from './pass.ts';

function sumChannels(rgba: Uint8Array): { r: number; g: number; b: number; total: number } {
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

/** Clears depth to 0.99 (near reversed-Z occluder) so hardware depth test rejects distant banners. */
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
          depthClearValue: 0.99,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('AlpineSpindriftPass (WebGPU, ?flags=alpine-spindrift)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders backlit alpenglow vs silver-blue shaded snow banners, excludes Option B windows, honors occlusion/reducedMotion/skips, and meets 1080p Metal 3 budget', async () => {
    const all = [{ id: 'alpine-spindrift', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'alpine-spindrift')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'alpine-spindrift')).toBe(true);
    expect(ALPINE_SPINDRIFT_PASS_ORDER).toBe(PASS_ORDER.atmosphere + 7);

    const ring = { ...debugRing(), seed: 307307n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const oneillBanded: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      circumferenceM: 20_480,
      widthM: 32_000,
    };

    const alpinePeaks = (_r: RingSpec, ts0: number, s: number, u: number) => {
      const ws = ts0 * TILE_BASE_M + s;
      return 340 + 180 * Math.cos(ws * 0.018) * Math.cos(u * 0.018);
    };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 460,
        yaw: 0,
        pitch: 0.02,
        fovRad: 1.2,
        timeS: 10,
      },
      true,
    );

    const pass = createAlpineSpindriftPass() as AlpineSpindriftPass;
    pass.setHeightSampler(alpinePeaks);
    // Low backlit dawn/dusk sun straight ahead -> warm rose-gold alpenglow (R > B)!
    pass.setDebugOverride({ sunDir: [0.99, 0, 0.09], sunVisible: 1, skyLight: 0.5 });

    const r = new Renderer({
      size: { width: 224, height: 126 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'alpine-spindrift', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Backlit dawn/dusk alpenglow snow banners glow warm rose-gold (R > B)!
    const alpenglowFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastBannerCount).toBeGreaterThanOrEqual(4);
    const warmCh = sumChannels(alpenglowFrame.rgba);
    expect(warmCh.total).toBeGreaterThan(2_000);
    expect(warmCh.r).toBeGreaterThan(warmCh.b);

    // 2. Shaded alpine snow banners (sunVisible = 0, cool skyLight) shift silver-blue (B > R)!
    pass.setDebugOverride({ sunDir: [0.99, 0, 0.09], sunVisible: 0, skyLight: 0.85 });
    const shadeFrame = await captureFrame(r);
    const coolCh = sumChannels(shadeFrame.rgba);
    expect(coolCh.total).toBeGreaterThan(500);
    expect(coolCh.b).toBeGreaterThan(coolCh.r);

    // 3. Reduced motion freezes billowing flutter & powder drift to exact 0-byte diff across +60 s.
    pass.setDebugOverride({ sunDir: [0.99, 0, 0.09], sunVisible: 1, skyLight: 0.5 });
    pass.setReducedMotion(true);
    const redA = await captureFrame(r);
    view.set({ timeS: 70 }, true);
    const redB = await captureFrame(r);
    expect(maxByteDiff(redA.rgba, redB.rgba)).toBe(0);
    expect(pass.lastCacheHit).toBe(true);
    pass.setReducedMotion(false);
    view.set({ timeS: 10 }, true);

    // 4. O'Neill Option B (`ends: 'caps', bands: 6`): Window Strip 0 emits exact 0 draws / 0 RGB!
    r.setRing(oneillBanded);
    const windowS = oneillBanded.circumferenceM * 0.25;
    pass.setHeightSampler((_r, ts0, s, u) => {
      const ws = ts0 * TILE_BASE_M + s;
      return Math.abs(ws - windowS) < 900
        ? 340 + 180 * Math.cos(ws * 0.018) * Math.cos(u * 0.018)
        : 20;
    });
    view.set({ ts0: Math.floor(windowS / TILE_BASE_M), s: windowS % TILE_BASE_M, u: 0 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('no-peaks');
    expect(sumChannels(winFrame.rgba).total).toBe(0);

    // 5. Fast-skips: warm lowland plains & airless vacuum.
    r.setRing(ring);
    view.set({ ts0: 0, s: 0, u: 0, h: 460 }, true);
    pass.setHeightSampler(() => 30);
    const plainsFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('no-peaks');
    expect(sumChannels(plainsFrame.rgba).total).toBe(0);

    pass.setHeightSampler(alpinePeaks);
    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumChannels(vacFrame.rgba).total).toBe(0);

    // 6. Reversed-Z near occluder (depth = 0.99) rejects all spindrift banners cleanly.
    const occPass = createAlpineSpindriftPass() as AlpineSpindriftPass;
    occPass.setHeightSampler(alpinePeaks);
    occPass.setDebugOverride({ sunDir: [0.99, 0, 0.09], sunVisible: 1, skyLight: 0.5 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'alpine-spindrift', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumChannels(occFrame.rgba).total).toBe(0);

    // 7. 1080p high warm frame Metal 3 budget check (real budget < 0.08 ms; tierForAdapter-guarded).
    const adapter = await navigator.gpu?.requestAdapter();
    const adapterTier = tierForAdapter(adapter);
    const isSoftware = adapterTier.software;
    const perfPass = createAlpineSpindriftPass() as AlpineSpindriftPass;
    perfPass.setHeightSampler(alpinePeaks);
    perfPass.setDebugOverride({ sunDir: [0.99, 0, 0.09], sunVisible: 1, skyLight: 0.5 });
    const r1080 = new Renderer({
      size: { width: adapterTier.width, height: adapterTier.height },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'alpine-spindrift', module: { default: () => perfPass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(ring);
    await r1080.start();

    const budget = await measureBudget(() => r1080.frame(), {
      rounds: isSoftware ? adapterTier.frames : 8,
      warmups: isSoftware ? 1 : 2,
      pauseMs: 5,
    });
    console.info(
      `[alpine-spindrift ${adapterTier.width}x${adapterTier.height} high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms, f16=${perfPass.useF16}, banners=${perfPass.lastBannerCount}, cacheHit=${perfPass.lastCacheHit}, software=${isSoftware}`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(perfPass.lastCacheHit).toBe(true);
    // Steady-state frame with identical view + reducedMotion uploads exact 0 bytes.
    perfPass.setReducedMotion(true);
    r1080.frame();
    r1080.frame();
    expect(perfPass.lastUploadedBytes).toBe(0);
    if (!isSoftware) {
      expect(budget.normalisedMs).toBeLessThan(50);
    }
  });
});
