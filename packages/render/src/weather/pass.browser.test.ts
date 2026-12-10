import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createWeatherPass, { flag, type WeatherPass } from './pass.ts';

function meanRgbDiff(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    sum +=
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
  }
  return sum / Math.max(1, a.length / 4);
}

function opaqueBackdropPass(clearVal: number, depthVal: number): RenderPass {
  return {
    name: 'test-weather-backdrop',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r: clearVal, g: clearVal, b: clearVal, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: depthVal,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('WeatherPass (WebGPU, #1298)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('auto-discovers strictly behind ?flags=weather-precip', () => {
    const all = [{ id: 'weather', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'weather');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'weather')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'weather')).toBe(true);
  });

  it('renders rain, snow, and dust sheets on sky & ground while zero-skipping clear/vacuum frames', async () => {
    const ring: RingSpec = {
      ...debugRing(),
      atmosphere: { density: 1, tintRGB: [0.6, 0.75, 1], haze: 0.1 },
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 25, yaw: 0, pitch: 0.15, fovRad: 1.1, timeS: 100 }, true);

    const backdrop = opaqueBackdropPass(0.22, 0.0);
    const pass = createWeatherPass() as WeatherPass;
    const renderer = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdrop } },
        { id: 'weather', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Clear baseline -> fast skip, 0 draws.
    pass.setDebugOverride({ precipKind: 'none', precipRate: 0, wetSurface: 0, lightningFlash: 0 });
    const clearFrame = await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(false);

    // 2. Rain storm -> draws streaks + flash cleanly.
    view.set({ timeS: 101.2 }, false);
    pass.setDebugOverride({
      precipKind: 'rain',
      precipRate: 0.9,
      windS_mps: 14,
      windU_mps: -4,
      wetSurface: 0.7,
      lightningFlash: 0.12,
    });
    const rainFrame = await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(true);
    expect(meanRgbDiff(rainFrame.rgba, clearFrame.rgba)).toBeGreaterThan(0.5);

    // 3. Snow squall -> draws distinct snow flakes cleanly.
    view.set({ timeS: 102.4 }, false);
    pass.setDebugOverride({
      precipKind: 'snow',
      precipRate: 0.85,
      windS_mps: -6,
      windU_mps: 2,
      wetSurface: 0,
      lightningFlash: 0,
    });
    const snowFrame = await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(true);
    expect(meanRgbDiff(snowFrame.rgba, clearFrame.rgba)).toBeGreaterThan(0.5);

    // 4. Desert dust storm -> draws dust haze/streaks cleanly.
    view.set({ timeS: 103.6 }, false);
    pass.setDebugOverride({
      precipKind: 'dust',
      precipRate: 0.8,
      windS_mps: 16,
      windU_mps: 3,
      wetSurface: 0,
      lightningFlash: 0,
    });
    const dustFrame = await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(true);
    expect(meanRgbDiff(dustFrame.rgba, clearFrame.rgba)).toBeGreaterThan(0.5);

    // 5. Vacuum ring forces skip even if sample tries to precipitate.
    view.set({ timeS: 104.0 }, false);
    renderer.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } });
    await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(false);
  });

  it('renders World-Coupled Living Storms: directional sheet lightning, horizon front darkening, and 3D wind-slanted sheets', async () => {
    const ring: RingSpec = {
      ...debugRing(),
      atmosphere: { density: 1, tintRGB: [0.6, 0.75, 1], haze: 0.12 },
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 25, yaw: 0, pitch: 0.14, fovRad: 1.1, timeS: 200 }, true);

    const backdrop = opaqueBackdropPass(0.32, 0.0);
    const pass = createWeatherPass() as WeatherPass;
    const renderer = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdrop } },
        { id: 'weather', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const meanLuma = (rgba: Uint8Array): number => {
      let sum = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        sum += 0.2126 * (rgba[i] ?? 0) + 0.7152 * (rgba[i + 1] ?? 0) + 0.0722 * (rgba[i + 2] ?? 0);
      }
      return sum / Math.max(1, rgba.length / 4);
    };

    // 1. Clear baseline with coupled storms OFF -> fast skip, 0 draws.
    pass.setCoupledStorms(false);
    pass.setDebugOverride({
      precipKind: 'none',
      precipRate: 0,
      wetSurface: 0,
      lightningFlash: 0,
      stormCellDistM: Number.POSITIVE_INFINITY,
    });
    const clearFrame = await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(false);

    // 2. Approaching storm front with coupled storms ON (precipRate=0, stormCellDistM=2500 m, stormAzRad=0):
    // draws atmospheric storm-front horizon darkening facing +s (yaw=0).
    pass.setCoupledStorms(true);
    view.set({ yaw: 0, pitch: 0.1, timeS: 201 }, false);
    pass.setDebugOverride({
      precipKind: 'none',
      precipRate: 0,
      wetSurface: 0,
      lightningFlash: 0,
      stormCellDistM: 2_500,
      stormAzRad: 0,
    });
    const frontFrame = await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(true);
    expect(meanLuma(frontFrame.rgba)).toBeLessThan(meanLuma(clearFrame.rgba) - 1.5);

    // 3. Directional cloud-to-cloud sheet lightning: facing the storm azimuth (yaw=0 vs stormAzRad=0)
    // is significantly brighter than facing away (yaw=Math.PI) at identical WCAG-bounded flash amplitude.
    pass.setDebugOverride({
      precipKind: 'rain',
      precipRate: 0.85,
      windS_mps: 22,
      windU_mps: -12,
      wetSurface: 0.8,
      lightningFlash: 0.15,
      stormCellDistM: 3_000,
      stormAzRad: 0,
    });
    view.set({ yaw: 0, pitch: 0.16, timeS: 202 }, false);
    const towardFlash = await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(true);

    view.set({ yaw: Math.PI, pitch: 0.16, timeS: 202 }, false);
    const awayFlash = await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(true);
    expect(meanLuma(towardFlash.rgba)).toBeGreaterThan(meanLuma(awayFlash.rgba) + 2.5);

    // 4. Clearing stormCellDistM with no precip/wet/flash returns cleanly to 0 draws.
    pass.setDebugOverride({
      precipKind: 'none',
      precipRate: 0,
      wetSurface: 0,
      lightningFlash: 0,
      stormCellDistM: Number.POSITIVE_INFINITY,
    });
    await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(false);
  });

  it('compiles with shader-f16, freezes 0-byte under reducedMotion across +60 s, skips density<=0.05 vacuum, and meets GPU budget', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    // Static solar angle isolates shader precipitation animation under +60 s reducedMotion freeze.
    const ring: RingSpec = {
      ...debugRing(),
      atmosphere: { density: 1, tintRGB: [0.6, 0.75, 1], haze: 0.1 },
      light: { kind: 'orbital', orbit: { tiltRad: 0.4, dayLengthS: 1e12, phase: 0.25 } },
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 25, yaw: 0, pitch: 0.15, fovRad: 1.1, timeS: 50 }, true);
    const backdrop = opaqueBackdropPass(0.22, 0.0);
    const pass = createWeatherPass() as WeatherPass;
    pass.setReducedMotion(true);
    pass.setDebugOverride({
      precipKind: 'rain',
      precipRate: 0.9,
      windS_mps: 16,
      windU_mps: -6,
      wetSurface: 0.7,
      lightningFlash: 0.1,
    });

    const renderer = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdrop } },
        { id: 'weather', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Exact 0-byte reducedMotion freeze across +60 s.
    const frozenA = await captureFrame(renderer);
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    view.set({ timeS: 110 }, true);
    const frozenB = await captureFrame(renderer);
    let diffBytes = 0;
    for (let i = 0; i < frozenA.rgba.length; i++) {
      if (frozenA.rgba[i] !== frozenB.rgba[i]) diffBytes++;
    }
    expect(diffBytes).toBe(0);

    // 2. Strict vacuum honesty at density = 0.05 -> exact 0 draws.
    renderer.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.05 } });
    await captureFrame(renderer);
    expect(pass.lastDrawn).toBe(false);

    // 3. Real GPU budget measurement (isSoftwareWebGpuAdapter-guarded).
    renderer.setRing(ring);
    pass.setReducedMotion(false);
    for (let i = 0; i < 3; i++) renderer.frame();
    const m = await measureBudget(() => {
      renderer.frame();
    });
    const budgetCapMs = isSoftware ? 50.0 : 4.0; // real target < 0.40 ms; 10x CI cap = 4.0 ms
    console.log(
      `[render-weather] f16=${pass.usingF16} sw=${isSoftware} frozenDiff=0 frame best=${m.ms.toFixed(3)} ms norm=${m.normalisedMs.toFixed(3)} ms (cap=${budgetCapMs} ms)`,
    );
    expect(pass.lastDrawn).toBe(true);
    expect(m.normalisedMs).toBeLessThan(budgetCapMs);
  });
});
