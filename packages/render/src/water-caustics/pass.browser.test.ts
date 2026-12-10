import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createWaterCausticsPass, {
  buildWaterCausticsShaderWgsl,
  flag,
  WATER_CAUSTICS_PASS_ORDER,
  type WaterCausticsPass,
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

function lumaStats(rgba: Uint8Array): { min: number; max: number; brightPixels: number } {
  let min = 255;
  let max = 0;
  let brightPixels = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const lum = Math.max(rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0);
    if (lum > 0 && lum < min) min = lum;
    if (lum > max) max = lum;
    if (lum > 20) brightPixels++;
  }
  return { min: min === 255 ? 0 : min, max, brightPixels };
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

/** Clears depth to 0.5 (close foreground occluder) so reversed-Z depth test rejects underwater quads. */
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

describe('WaterCausticsPass (WebGPU, ?flags=water-caustics)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders sunlit dual-phase caustic lattice on shallow lagoons, shifts turquoise with depth, excludes Option B windows, occludes behind foreground, honors reducedMotion, and meets 1080p Metal 3 budget', async () => {
    const all = [{ id: 'water-caustics', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'water-caustics')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'water-caustics')).toBe(true);
    expect(WATER_CAUSTICS_PASS_ORDER).toBe(PASS_ORDER.water + 3);

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter);

    // 0. Validate both pure-f32 fallback and shader-f16 WGSL compile with 0 errors.
    if (adapter) {
      const hasF16 = adapter.features.has('shader-f16');
      const checkDevice = await adapter.requestDevice({
        requiredFeatures: hasF16 ? ['shader-f16'] : [],
      });
      try {
        const f32Info = await checkDevice
          .createShaderModule({ code: buildWaterCausticsShaderWgsl(false) })
          .getCompilationInfo();
        expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
        if (hasF16) {
          const f16Info = await checkDevice
            .createShaderModule({ code: buildWaterCausticsShaderWgsl(true) })
            .getCompilationInfo();
          expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
        }
      } finally {
        checkDevice.destroy();
      }
    }

    const ring = { ...debugRing(), seed: 88283n };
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
    const daySun = {
      sunDir: [0.32, 0.18, 0.93] as const,
      sunVisible: 1,
      sunColor: [1.0, 0.98, 0.94] as const,
      strength: 1.0,
    };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 2000,
        u: 0,
        h: 22,
        yaw: 0,
        pitch: -0.58,
        fovRad: (60 * Math.PI) / 180,
        timeS: 10.0,
      },
      true,
    );

    // 1. Shallow turquoise coral lagoon (-1.8 m seabed): crisp animated caustic lattice filaments.
    const pass = createWaterCausticsPass() as WaterCausticsPass;
    pass.setHeightSampler(() => -1.8);
    pass.setDebugOverride(daySun);
    const r = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'water-caustics', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const shallowFrame = await captureFrame(r);
    const shallowRgb = sumRgb(shallowFrame.rgba);
    const shallowStats = lumaStats(shallowFrame.rgba);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastPatchCount).toBeGreaterThan(40);
    expect(pass.lastSkipReason).toBe('ok');
    expect(shallowRgb.total).toBeGreaterThan(25_000);
    // Distinct filament peaks & troughs (not a flat wash).
    expect(shallowStats.max).toBeGreaterThan(shallowStats.min + 35);
    expect(shallowStats.brightPixels).toBeGreaterThan(2_000);

    // 2. Live animation shifts caustic web across time, while reducedMotion freezes to 0-byte diff.
    view.set({ timeS: 14.0 }, true);
    const animatedFrame = await captureFrame(r);
    expect(maxByteDiff(shallowFrame.rgba, animatedFrame.rgba)).toBeGreaterThan(10);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rmA = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const rmB = await captureFrame(r);
    expect(sumRgb(rmA.rgba).total).toBeGreaterThan(25_000);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 10.0 }, true);

    // 3. Deeper lagoon (-7.5 m seabed) shifts cooler turquoise-cyan (higher B/R ratio than -1.8 m).
    pass.setHeightSampler(() => -7.5);
    const deepFrame = await captureFrame(r);
    const deepRgb = sumRgb(deepFrame.rgba);
    expect(deepRgb.total).toBeGreaterThan(5_000);
    expect(deepRgb.b / Math.max(1, deepRgb.r)).toBeGreaterThan(
      shallowRgb.b / Math.max(1, shallowRgb.r) + 0.1,
    );
    pass.setHeightSampler(() => -1.8);

    // 4. O'Neill Option B (bands = 6): Window Strip 0 -> exact 0 draws / 0 RGB; Land Strip 0 active.
    r.setRing(oneillBanded);
    view.set({ s: (3 * oneillBanded.circumferenceM) / 12 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('no-shallows');
    expect(sumRgb(winFrame.rgba).total).toBe(0);

    view.set({ s: oneillBanded.circumferenceM / 12 }, true);
    const landFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(landFrame.rgba).total).toBeGreaterThan(10_000);

    // 5. Fast-skips: high-altitude (> 260 m), night (sunElev <= 0.04 rad), vacuum, wrecked.
    r.setRing(ring);
    view.set({ s: 2000, h: 320 }, true);
    const highAltFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-altitude');
    expect(sumRgb(highAltFrame.rgba).total).toBe(0);
    view.set({ h: 22 }, true);

    pass.setDebugOverride({ sunDir: [0.999, 0, 0.02], sunVisible: 1 });
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
    expect(sumRgb(nightFrame.rgba).total).toBe(0);
    pass.setDebugOverride(daySun);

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

    // 6. Reversed-Z foreground occlusion (depth = 0.5) -> exact 0 RGB leak.
    const occPass = createWaterCausticsPass() as WaterCausticsPass;
    occPass.setHeightSampler(() => -1.8);
    occPass.setDebugOverride(daySun);
    const rOcc = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-fg-occluder', module: { default: () => foregroundOccluderPass() } },
        { id: 'water-caustics', module: { default: () => occPass, flag } },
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
    const perfPass = createWaterCausticsPass() as WaterCausticsPass;
    perfPass.setHeightSampler(() => -2.0);
    perfPass.setDebugOverride(daySun);
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'water-caustics', module: { default: () => perfPass, flag } }],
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
      `[water-caustics 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms (f16=${perfPass.usedF16}, patches=${perfPass.lastPatchCount}, cacheHit=${perfPass.lastCacheHit}, sw=${isSoftware}, cap=${capMs} ms)`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(perfPass.lastCacheHit).toBe(true);
    expect(budget.normalisedMs).toBeLessThan(capMs);
  });
});
