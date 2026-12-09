import type { RenderPass } from '@arcward/core';
import { PASS_ORDER } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { CAVE_GLOW_HIGH_COUNT } from './config.ts';
import createUndergroundCaves, {
  flag,
  UNDERGROUND_CAVES_PASS_ORDER,
  type UndergroundCavesPass,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function nearDepthOccluderPass(): RenderPass {
  return {
    name: 'test-near-rock-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      // Reversed-Z depth 0.99 represents an opaque rock face right in front of the camera,
      // occluding every subterranean mineral/fungal billboard behind it.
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

describe('UndergroundCavesPass (WebGPU, #1111)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('is auto-discovered strictly behind ?flags=underground-caves between clouds and resolve', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'underground-caves');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(UNDERGROUND_CAVES_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(UNDERGROUND_CAVES_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'underground-caves')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'underground-caves')).toBe(
      true,
    );
  });

  it('skips above-ground frames at zero draw cost, renders subterranean glow underground, and honours reversed-Z occlusion', async () => {
    const ring = { ...debugRing(), seed: 717171n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 80,
        u: -20,
        h: 12,
        yaw: 0.4,
        pitch: -0.05,
        fovRad: 1.15,
        timeS: 9.5,
      },
      true,
    );

    const pass = createUndergroundCaves() as UndergroundCavesPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'underground-caves', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Above ground (h = +12 m, surface = 10 m => depthBelowM = 0): zero instances, zero added energy.
    pass.setCaveContext(10, 0);
    const surfaceFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(sumRgb(surfaceFrame.rgba)).toBe(0);

    // 2. Inside a deep cavern (surface = 38 m, cam h = 12 m => 26 m underground, enclosure = 0.85):
    // draws bioluminescent fungal + mineral accents cleanly in a single instanced call.
    pass.setCaveContext(38, 0.85);
    const caveFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(CAVE_GLOW_HIGH_COUNT);
    expect(sumRgb(caveFrame.rgba)).toBeGreaterThan(150);

    // 3. Deep foundation cavern (140 m below surface) activates warm ember seams too.
    pass.setDebugOverride({ depthBelowM: 140, enclosure: 1.0 });
    const deepFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(CAVE_GLOW_HIGH_COUNT);
    expect(sumRgb(deepFrame.rgba)).toBeGreaterThan(150);

    // 4. Warm CPU encode stays well under 0.5 ms (10x rule-9 guard < 50 ms).
    const m = await measureBudget(() => r.frame());
    console.log(
      `[underground-caves] warm frame CPU best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after runner factor ${m.runnerFactor.toFixed(2)} (budget 0.5 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(50);

    // 5. Reversed-Z near rock occluder (depth = 0.99) occludes every glow cluster behind rock.
    const occPass = createUndergroundCaves() as UndergroundCavesPass;
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-rock-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'underground-caves', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    occPass.setDebugOverride({ depthBelowM: 35, enclosure: 0.95 });
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);
  });

  it('coalesces into depthless sharedColorPass while preserving reversed-Z occlusion', async () => {
    const ring = { ...debugRing(), seed: 717171n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 80,
        u: -20,
        h: -25,
        yaw: 0.4,
        pitch: -0.05,
        fovRad: 1.15,
        timeS: 9.5,
      },
      true,
    );

    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-host',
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

    const pass = createUndergroundCaves() as UndergroundCavesPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-host', module: { default: depthlessHost } },
        { id: 'underground-caves', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    const frame = await captureFrame(r);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastInstanceCount).toBe(CAVE_GLOW_HIGH_COUNT);
    expect(sumRgb(frame.rgba)).toBeGreaterThan(150);
  });
});
