import type { RenderPass } from '@arcward/core';
import { PASS_ORDER } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import createTerminatorWeather, {
  flag,
  TERMINATOR_WEATHER_PASS_ORDER,
  type TerminatorWeatherPass,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

describe('TerminatorWeatherPass (WebGPU, #1106 PR 2/2)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('auto-discovers strictly behind ?flags=terminator-weather between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'weather-terminator');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(TERMINATOR_WEATHER_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(TERMINATOR_WEATHER_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'weather-terminator')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'weather-terminator')).toBe(
      true,
    );
  });

  it('skips vacuum & noon frames, renders dawn mist on ground depth with zero sky bleed, and meets CPU budget', async () => {
    const ring = { ...debugRing(), seed: 919191n };
    const vacRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const absS = 1_200;
    const dawnT = timeForDayFraction(ring, absS, 0.25);
    const noonT = timeForDayFraction(ring, absS, 0.5);

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: absS,
        u: 0,
        h: 8,
        yaw: 0,
        pitch: -0.15,
        fovRad: 1.15,
        timeS: dawnT,
      },
      true,
    );

    const pass = createTerminatorWeather() as TerminatorWeatherPass;
    let currentDepth = 0.0004; // reversed-Z ~125 m ground distance
    const depthStage: RenderPass = {
      name: 'test-depth-switch',
      order: 200,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          colorAttachments: [
            {
              view: ctx.colorView,
              clearValue: { r: 0.02, g: 0.02, b: 0.02, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
          depthStencilAttachment: {
            view: ctx.depthView,
            depthClearValue: currentDepth,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
        rp.end();
      },
      destroy() {},
    };

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depth-switch', module: { default: () => depthStage } },
        { id: 'weather-terminator', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);

    // 1. Vacuum ring fast-path skip (0 draws).
    r.setRing(vacRing);
    await r.start();
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);

    // 2. Atmospheric ring at noon fast-path skip (0 draws).
    r.setRing(ring);
    view.set(
      { ts0: 0, s: absS, u: 0, h: 8, yaw: 0, pitch: -0.15, fovRad: 1.15, timeS: noonT },
      true,
    );
    const noonFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);
    expect(sumRgb(noonFrame.rgba)).toBe(sumRgb(vacFrame.rgba));

    // 3. Atmospheric ring at dawn on ground depth -> draws visible warm dawn mist.
    view.set(
      { ts0: 0, s: absS, u: 0, h: 8, yaw: 0, pitch: -0.15, fovRad: 1.15, timeS: dawnT },
      true,
    );
    const dawnGroundFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    expect(sumRgb(dawnGroundFrame.rgba)).toBeGreaterThan(sumRgb(noonFrame.rgba) + 2_000);

    // 4. Sky depth (`0.0`, infinite far plane) at dawn -> exact zero sky bleed vs noon baseline.
    currentDepth = 0.0;
    const dawnSkyFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    expect(sumRgb(dawnSkyFrame.rgba)).toBe(sumRgb(noonFrame.rgba));

    // 5. Warm CPU encode stays well under 0.5 ms (10x Rule 9 CI guard < 50 ms).
    currentDepth = 0.0004;
    const m = await measureBudget(() => r.frame(), { warmups: 1, rounds: 3 });
    console.log(
      `[weather-terminator] warm frame CPU best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after runner factor ${m.runnerFactor.toFixed(2)} (budget 0.5 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(50);
  });

  it('coalesces into preceding depthless Clouds-order pass and skips coalescing when hasDepth=true', async () => {
    const ring = { ...debugRing(), seed: 919191n };
    const absS = 1_200;
    const dawnT = timeForDayFraction(ring, absS, 0.25);

    const view = new FakeView();
    view.set(
      { ts0: 0, s: absS, u: 0, h: 8, yaw: 0, pitch: -0.15, fovRad: 1.15, timeS: dawnT },
      true,
    );

    const groundDepth = (): RenderPass => ({
      name: 'test-ground-depth',
      order: 200,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          colorAttachments: [
            {
              view: ctx.colorView,
              clearValue: { r: 0.02, g: 0.02, b: 0.02, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
          depthStencilAttachment: {
            view: ctx.depthView,
            depthClearValue: 0.0004,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
        rp.end();
      },
      destroy() {},
    });

    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-clouds-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depthless-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        });
        rp.end();
      },
      destroy() {},
    });

    const depthHost = (): RenderPass => ({
      name: 'test-depth-atmo-host',
      order: PASS_ORDER.atmosphere,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depth-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        rp.end();
      },
      destroy() {},
    });

    // 1. Depthless host (matches CloudsPass composite): coalesces cleanly.
    const passCoalesced = createTerminatorWeather() as TerminatorWeatherPass;
    const rCoalesced = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-ground-depth', module: { default: groundDepth } },
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'weather-terminator', module: { default: () => passCoalesced, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoalesced);
    rCoalesced.setRing(ring);
    await rCoalesced.start();
    const coalescedFrame = await captureFrame(rCoalesced);
    expect(passCoalesced.lastDrawn).toBe(true);
    expect(passCoalesced.lastCoalesced).toBe(true);
    expect(sumRgb(coalescedFrame.rgba)).toBeGreaterThan(2_000);

    // 2. Depth-attached host (`hasDepth=true`): falls back safely to standalone depthless pass.
    const passFallback = createTerminatorWeather() as TerminatorWeatherPass;
    const rFallback = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-ground-depth', module: { default: groundDepth } },
        { id: 'test-depth-atmo-host', module: { default: depthHost } },
        { id: 'weather-terminator', module: { default: () => passFallback, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rFallback);
    rFallback.setRing(ring);
    await rFallback.start();
    const fallbackFrame = await captureFrame(rFallback);
    expect(passFallback.lastDrawn).toBe(true);
    expect(passFallback.lastCoalesced).toBe(false);
    expect(sumRgb(fallbackFrame.rgba)).toBeGreaterThan(2_000);
  });
});
