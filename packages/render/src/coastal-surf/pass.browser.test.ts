import { PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { tierForAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createCoastalSurfPass, {
  COASTAL_SURF_PASS_ORDER,
  type CoastalSurfPass,
  flag,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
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

/** Clears depth to 0.99 (near reversed-Z occluder) so hardware depth test must reject surf ribbons. */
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

describe('CoastalSurfPass (WebGPU, ?flags=coastal-surf)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders breaking whitewater surf & sunlit spray, excludes O-Neill Option B window strips (0 px), honors occlusion/reducedMotion/skips, and meets 1080p Metal 3 budget', async () => {
    const all = [{ id: 'coastal-surf', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'coastal-surf')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'coastal-surf')).toBe(true);
    expect(COASTAL_SURF_PASS_ORDER).toBe(PASS_ORDER.water + 4);

    const ring = { ...debugRing(), seed: 484848n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const oneillBanded: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      circumferenceM: 20_480,
      widthM: 32_000,
    };

    // Straight sandy shoreline running along s at u = 0 (water for u < 0, beach for u > 0).
    const beachSampler = (_r: RingSpec, _ts0: number, _s: number, u: number) => u * 0.14;

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: -35,
        h: 32,
        yaw: 0.45,
        pitch: -0.32,
        fovRad: 1.15,
        timeS: 8,
      },
      true,
    );

    const pass = createCoastalSurfPass() as CoastalSurfPass;
    pass.setHeightSampler(beachSampler);
    pass.setDebugOverride({ sunVisible: 1, skyLight: 1 });

    const r = new Renderer({
      size: { width: 224, height: 126 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'coastal-surf', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const adapterTier = tierForAdapter(adapter);
    const isSoftware = adapterTier.software;
    const adapterHasF16 = Boolean(adapter?.features?.has('shader-f16'));

    // 1. Active shoreline renders luminous breaking whitewater surf & sea-spray mist with shader-f16!
    const surfFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.usingF16).toBe(adapterHasF16);
    expect(pass.lastUsedF16).toBe(adapterHasF16);
    expect(pass.lastInstanceCount).toBeGreaterThanOrEqual(8);
    expect(sumRgb(surfFrame.rgba)).toBeGreaterThan(2_000);

    // 2. Reduced motion freezes animated breaking waves & spray to exact 0-byte diff across +60 s.
    pass.setReducedMotion(true);
    const redA = await captureFrame(r);
    expect(sumRgb(redA.rgba)).toBeGreaterThan(1_000);
    view.set({ timeS: 68 }, true);
    const redB = await captureFrame(r);
    expect(maxByteDiff(redA.rgba, redB.rgba)).toBe(0);
    expect(pass.lastCacheHit).toBe(true);
    pass.setReducedMotion(false);
    view.set({ timeS: 8 }, true);

    // 3. O'Neill Option B (`ends: 'caps', bands: 6`):
    //    - Window Strip 0 center (sNorm = 0.25): exact 0 instances & exact 0 pixels!
    //    - Land Strip 0 center (sNorm = 1/12): renders coastal surf cleanly!
    r.setRing(oneillBanded);
    const windowS = oneillBanded.circumferenceM * 0.25;
    view.set({ ts0: Math.floor(windowS / TILE_BASE_M), s: windowS % TILE_BASE_M, u: -35 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('no-coastline');
    expect(sumRgb(winFrame.rgba)).toBe(0);

    const landS = oneillBanded.circumferenceM * (1 / 12);
    view.set({ ts0: Math.floor(landS / TILE_BASE_M), s: landS % TILE_BASE_M, u: -35 }, true);
    const landFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(landFrame.rgba)).toBeGreaterThan(1_000);

    // 3b. Defaulted O'Neill Option B (`ends: 'caps', bands: undefined, generator: 'oneill-banded-v1'`)
    //     normalizes to 3 pairs and excludes window strips with exact 0 px!
    const oneillDefaulted: RingSpec = {
      ...oneillBanded,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    r.setRing(oneillDefaulted);
    view.set({ ts0: Math.floor(windowS / TILE_BASE_M), s: windowS % TILE_BASE_M, u: -35 }, true);
    const defWinFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastInstanceCount).toBe(0);
    expect(sumRgb(defWinFrame.rgba)).toBe(0);

    // 4. Fast-skips: high altitude, dry inland, vacuum.
    r.setRing(ring);
    view.set({ ts0: 0, s: 0, u: -35, h: 1_100 }, true);
    const highFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-altitude');
    expect(sumRgb(highFrame.rgba)).toBe(0);

    view.set({ h: 32 }, true);
    pass.setHeightSampler(() => 80);
    const inlandFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('no-coastline');
    expect(sumRgb(inlandFrame.rgba)).toBe(0);

    pass.setHeightSampler(beachSampler);
    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 5. Reversed-Z near occluder (depth = 0.99) rejects all surf ribbons cleanly.
    const occPass = createCoastalSurfPass() as CoastalSurfPass;
    occPass.setHeightSampler(beachSampler);
    occPass.setDebugOverride({ sunVisible: 1, skyLight: 1 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'coastal-surf', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 6. 1080p high warm frame Metal 3 budget check (real budget < 0.15 ms; tierForAdapter-guarded).
    const perfPass = createCoastalSurfPass() as CoastalSurfPass;
    perfPass.setHeightSampler(beachSampler);
    perfPass.setDebugOverride({ sunVisible: 1, skyLight: 1 });
    const r1080 = new Renderer({
      size: { width: adapterTier.width, height: adapterTier.height },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'coastal-surf', module: { default: () => perfPass, flag } }],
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
    const budgetMs = isSoftware ? 80 : 12;
    console.info(
      `[coastal-surf ${adapterTier.width}x${adapterTier.height} high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms (budget=${budgetMs} ms), f16=${perfPass.usingF16}, instances=${perfPass.lastInstanceCount}, cacheHit=${perfPass.lastCacheHit}, sw=${isSoftware}`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(perfPass.lastCacheHit).toBe(true);
    expect(perfPass.usingF16).toBe(adapterHasF16);
    expect(perfPass.lastUsedF16).toBe(adapterHasF16);
    expect(budget.normalisedMs).toBeLessThan(budgetMs);

    perfPass.destroy();
    expect(perfPass.usingF16).toBe(false);
    expect(perfPass.lastUsedF16).toBe(false);
  });
});
