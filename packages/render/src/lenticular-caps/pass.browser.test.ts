import { floorMod, PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createLenticularCapsPass, {
  flag,
  LENTICULAR_CAPS_PASS_ORDER,
  type LenticularCapsPass,
} from './pass.ts';
import type { LenticularHeightSampler } from './placement.ts';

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

/** Deterministic prominent alpine peak array (640 m spacing) for reliable browser tests. */
const alpineRangeSampler: LenticularHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const ws = ts0 * TILE_BASE_M + sOffsetM;
  const ls = floorMod(ws, 640) - 320;
  const lu = floorMod(uM + 320, 640) - 320;
  return 60 + 540 * Math.exp(-(ls * ls + lu * lu) / (2 * 145 * 145));
};

/** Clears depth to 0.5 (close foreground occluder) so reversed-Z depth test rejects distant clouds. */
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

describe('LenticularCapsPass (WebGPU, ?flags=lenticular-caps)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders stacked daytime pearl-white & dawn/dusk apricot alpenglow lenticular saucers, excludes Option B windows, occludes behind foreground, honors reducedMotion, and meets 1080p Metal 3 budget', async () => {
    const all = [{ id: 'lenticular-caps', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'lenticular-caps')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'lenticular-caps')).toBe(true);
    expect(LENTICULAR_CAPS_PASS_ORDER).toBe(PASS_ORDER.clouds + 7);

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter);

    const ring = { ...debugRing(), seed: 91317n };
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

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 640,
        u: 0,
        h: 620,
        yaw: 0,
        pitch: 0.08,
        fovRad: (60 * Math.PI) / 180,
        timeS: 10.0,
      },
      true,
    );

    // 1. Daytime sunlit pearl-white stacked lenticular saucers.
    const pass = createLenticularCapsPass() as LenticularCapsPass;
    pass.setHeightSampler(alpineRangeSampler);
    pass.setDebugOverride({
      sunDir: [0.25, 0.2, 0.94],
      sunVisible: 1,
      sunColor: [1.0, 0.98, 0.96],
      skyLight: 1.0,
    });
    const r = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'lenticular-caps', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const dayFrame = await captureFrame(r);
    const dayRgb = sumRgb(dayFrame.rgba);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastPeakCount).toBeGreaterThan(4);
    expect(pass.lastTierCount).toBeGreaterThanOrEqual(pass.lastPeakCount * 2);
    expect(pass.lastSkipReason).toBe('ok');
    expect(dayRgb.total).toBeGreaterThan(25_000);

    // 2. Dawn/dusk backlit apricot-crimson alpenglow (low sun ahead behind the peaks -> R >> B).
    pass.setDebugOverride({
      sunDir: [0.99, 0.0, 0.09],
      sunVisible: 1,
      sunColor: [1.0, 0.88, 0.78],
      skyLight: 0.72,
    });
    const alpenFrame = await captureFrame(r);
    const alpenRgb = sumRgb(alpenFrame.rgba);
    expect(alpenRgb.total).toBeGreaterThan(20_000);
    expect(alpenRgb.r).toBeGreaterThan(alpenRgb.b * 1.25);

    // 3. Exact 0-byte reducedMotion freeze across +60 s.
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

    // 4. O'Neill Option B (bands = 6): isolated peak inside Window Strip 0 -> exact 0 draws / 0 RGB;
    //    Land Strip 0 peaks render cleanly.
    const windowCenterS = (3 * oneillBanded.circumferenceM) / 12; // 5120 m
    const windowOnlyPeak: LenticularHeightSampler = (_r, ts0, sOff, uM) => {
      const ws = floorMod(ts0 * TILE_BASE_M + sOff, oneillBanded.circumferenceM);
      const dS = ws - windowCenterS;
      return 60 + 500 * Math.exp(-(dS * dS + uM * uM) / (2 * 160 * 160));
    };
    r.setRing(oneillBanded);
    pass.setHeightSampler(windowOnlyPeak);
    view.set({ s: windowCenterS - 640 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('no-peaks');
    expect(sumRgb(winFrame.rgba).total).toBe(0);

    pass.setHeightSampler(alpineRangeSampler);
    view.set({ s: oneillBanded.circumferenceM / 12 }, true);
    const landFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(landFrame.rgba).total).toBeGreaterThan(10_000);

    // 5. Fast-skips: vacuum, wrecked, flat ocean.
    r.setRing(vacuumRing);
    view.set({ s: 640 }, true);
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
    pass.setHeightSampler(() => 0);
    const flatFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('no-peaks');
    expect(sumRgb(flatFrame.rgba).total).toBe(0);

    // 6. Reversed-Z foreground occlusion (depth = 0.5) -> exact 0 RGB leak.
    const occPass = createLenticularCapsPass() as LenticularCapsPass;
    occPass.setHeightSampler(alpineRangeSampler);
    occPass.setDebugOverride({ sunDir: [0.3, 0.2, 0.9], sunVisible: 1, skyLight: 1.0 });
    const rOcc = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-fg-occluder', module: { default: () => foregroundOccluderPass() } },
        { id: 'lenticular-caps', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumRgb(occFrame.rgba).total).toBe(0);

    // 7. 1080p high warm-frame CPU submission budget (hardware budget < 0.06 ms; CI 10x+ &
    //    software-adapter guarded).
    const perfPass = createLenticularCapsPass() as LenticularCapsPass;
    perfPass.setHeightSampler(alpineRangeSampler);
    perfPass.setDebugOverride({ sunDir: [0.3, 0.2, 0.9], sunVisible: 1, skyLight: 1.0 });
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'lenticular-caps', module: { default: () => perfPass, flag } }],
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
      `[lenticular-caps 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms (f16=${perfPass.usedF16}, peaks=${perfPass.lastPeakCount}, tiers=${perfPass.lastTierCount}, cacheHit=${perfPass.lastCacheHit}, sw=${isSoftware}, cap=${capMs} ms)`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(perfPass.lastCacheHit).toBe(true);
    expect(budget.normalisedMs).toBeLessThan(capMs);
  });
});
