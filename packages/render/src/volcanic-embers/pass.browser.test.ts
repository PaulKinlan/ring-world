import { PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createVolcanicEmbersPass, {
  flag,
  VOLCANIC_EMBERS_PASS_ORDER,
  type VolcanicEmbersPass,
} from './pass.ts';
import type { VolcanicEmbersHeightSampler } from './placement.ts';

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

const calderaRidgeSampler: VolcanicEmbersHeightSampler = (_ring, ts0, sOff, uM) => {
  const ws = ts0 * TILE_BASE_M + sOff;
  return 185 + 65 * Math.sin(ws * 0.045) * Math.cos(uM * 0.045);
};

/** Clears depth to 0.5 (close foreground occluder) so reversed-Z rejects distant embers cleanly. */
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

describe('VolcanicEmbersPass (WebGPU, ?flags=volcanic-embers)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders fiery amber-crimson rising caldera embers brighter at night than day, excludes glacial & Option B windows, occludes behind foreground, honors reducedMotion, and meets 1080p Metal 3 budget', async () => {
    const all = [{ id: 'volcanic-embers', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'volcanic-embers')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'volcanic-embers')).toBe(true);
    expect(VOLCANIC_EMBERS_PASS_ORDER).toBe(PASS_ORDER.clouds + 51);

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter);

    const calderaRing: RingSpec = {
      ...debugRing(),
      seed: 73361n,
      generator: 'volcanic-caldera-v1',
    };
    const glacialRing: RingSpec = { ...calderaRing, generator: 'glacial-icecap-v1' };
    const vacuumRing: RingSpec = {
      ...calderaRing,
      atmosphere: { ...calderaRing.atmosphere, density: 0 },
    };
    const wreckedRing: RingSpec = { ...calderaRing, condition: 'wrecked' };
    const oneillBanded: RingSpec = {
      ...calderaRing,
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
        s: 2000,
        u: 0,
        h: 225,
        yaw: 0,
        pitch: 0.06,
        fovRad: (60 * Math.PI) / 180,
        timeS: 10.0,
      },
      true,
    );

    // 1. Night/twilight volcanic caldera: glowing crimson-amber-gold embers (R >> G >> B).
    const pass = createVolcanicEmbersPass() as VolcanicEmbersPass;
    pass.setHeightSampler(calderaRidgeSampler);
    pass.setDebugOverride({ sunDir: [0.99, 0, -0.12], sunVisible: 0 });
    const r = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'volcanic-embers', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(calderaRing);
    await r.start();
    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    const nightFrame = await captureFrame(r);
    const nightRgb = sumRgb(nightFrame.rgba);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastEmberCount).toBeGreaterThan(120);
    expect(pass.lastSkipReason).toBe('ok');
    expect(nightRgb.total).toBeGreaterThan(15_000);
    expect(nightRgb.r).toBeGreaterThan(nightRgb.g * 1.3);
    expect(nightRgb.g).toBeGreaterThan(nightRgb.b * 1.5);

    // 2. Daytime sparks glow subtly dimmer than night/twilight embers.
    pass.setDebugOverride({ sunDir: [0.2, 0.2, 0.96], sunVisible: 1 });
    const dayFrame = await captureFrame(r);
    const dayRgb = sumRgb(dayFrame.rgba);
    expect(dayRgb.total).toBeGreaterThan(5_000);
    expect(nightRgb.total).toBeGreaterThan(dayRgb.total * 1.2);
    pass.setDebugOverride({ sunDir: [0.99, 0, -0.12], sunVisible: 0 });

    // 3. Live rising spiral & flicker animate across time, while reducedMotion freezes to 0-byte diff.
    view.set({ timeS: 14.0 }, true);
    const movedFrame = await captureFrame(r);
    expect(maxByteDiff(nightFrame.rgba, movedFrame.rgba)).toBeGreaterThan(10);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rmA = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const rmB = await captureFrame(r);
    expect(sumRgb(rmA.rgba).total).toBeGreaterThan(15_000);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 10.0 }, true);

    // 4. O'Neill Option B (bands = 6): Window Strip 0 -> exact 0 draws / 0 RGB; Land Strip 0 active.
    r.setRing(oneillBanded);
    view.set({ s: (3 * oneillBanded.circumferenceM) / 12 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('no-vents');
    expect(sumRgb(winFrame.rgba).total).toBe(0);

    view.set({ s: oneillBanded.circumferenceM / 12 }, true);
    const landFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(landFrame.rgba).total).toBeGreaterThan(8_000);

    // 5. Fast-skips: glacial-icecap-v1, high-altitude (> 1,200 m AGL), vacuum, wrecked, flat ocean.
    r.setRing(glacialRing);
    view.set({ s: 2000 }, true);
    const glacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('non-volcanic');
    expect(sumRgb(glacFrame.rgba).total).toBe(0);

    r.setRing(calderaRing);
    view.set({ h: 1600 }, true);
    const highAltFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-altitude');
    expect(sumRgb(highAltFrame.rgba).total).toBe(0);
    view.set({ h: 225 }, true);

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

    r.setRing(calderaRing);
    pass.setHeightSampler(() => 0);
    const flatFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('no-vents');
    expect(sumRgb(flatFrame.rgba).total).toBe(0);
    expect(await device?.popErrorScope()).toBeNull();

    // 6. Reversed-Z foreground occlusion (depth = 0.5) -> exact 0 RGB leak.
    const occPass = createVolcanicEmbersPass() as VolcanicEmbersPass;
    occPass.setHeightSampler(calderaRidgeSampler);
    occPass.setDebugOverride({ sunDir: [0.99, 0, -0.12], sunVisible: 0 });
    const rOcc = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-fg-occluder', module: { default: () => foregroundOccluderPass() } },
        { id: 'volcanic-embers', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(calderaRing);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumRgb(occFrame.rgba).total).toBe(0);

    // 7. 1080p high warm-frame CPU submission budget (CI 10x+ & software-adapter guarded).
    const perfPass = createVolcanicEmbersPass() as VolcanicEmbersPass;
    perfPass.setHeightSampler(calderaRidgeSampler);
    perfPass.setDebugOverride({ sunDir: [0.99, 0, -0.12], sunVisible: 0 });
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'volcanic-embers', module: { default: () => perfPass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(calderaRing);
    await r1080.start();

    const budget = await measureBudget(() => r1080.frame(), {
      rounds: 8,
      warmups: 2,
      pauseMs: 5,
    });
    const capMs = isSoftware ? 50.0 : 5.0;
    console.info(
      `[volcanic-embers 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms (f16=${perfPass.usedF16}, embers=${perfPass.lastEmberCount}, cacheHit=${perfPass.lastCacheHit}, sw=${isSoftware}, cap=${capMs} ms)`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(perfPass.lastCacheHit).toBe(true);
    expect(budget.normalisedMs).toBeLessThan(capMs);
  });
});
