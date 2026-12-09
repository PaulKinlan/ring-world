import type { RenderPass, RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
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
    const all = discoverPasses();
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
});
