import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import type { StarwellBeamRenderInput } from './beams.ts';
import createStarwellBeamsPass, {
  flag,
  STARWELL_BEAMS_PASS_ORDER,
  type StarwellBeamsPass,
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

describe('StarwellBeamsPass GPU (WebGPU Metal 3)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    for (const r of renderers.splice(0)) {
      r.destroy();
    }
  });

  it('gates on bare /, skips vacuum/empty/inactive, renders azure Starwell shafts, occludes in reversed-Z, and coalesces cleanly', async () => {
    const ring = debugRing();
    const discovered = discoverPasses();

    // 1. Flag gating on bare / vs ?flags=starwell-beams.
    expect(enabledPasses(discovered, new Set()).some((p) => p.id === 'starwell-beams')).toBe(false);
    const flagged = enabledPasses(discovered, new Set([flag])).find(
      (p) => p.id === 'starwell-beams',
    );
    expect(flagged).toBeDefined();
    expect(STARWELL_BEAMS_PASS_ORDER).toBe(PASS_ORDER.clouds + 46);

    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0.08, fovRad: 1.15, timeS: 7.4 }, true);
    const pass = createStarwellBeamsPass() as StarwellBeamsPass;

    const sampleBeams: StarwellBeamRenderInput[] = [
      {
        pos: { ts0: 0, s: 120, u: 0, h: 0 },
        radiusM: 48,
        heightM: 520,
        intensity: 1.2,
        kind: 'skylight',
        phaseOffset: 0.1,
      },
      {
        pos: { ts0: 0, s: 240, u: 25, h: -20 },
        radiusM: 44,
        heightM: 640,
        intensity: 1.1,
        kind: 'biovent',
        phaseOffset: 0.55,
      },
    ];

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'starwell-beams', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 2. Empty beams -> zero draw.
    const emptyFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('empty');
    expect(sumRgb(emptyFrame.rgba)).toBe(0);

    // 3. Inactive pass -> zero draw.
    pass.setBeams(sampleBeams);
    pass.setActive(false);
    const mutedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(mutedFrame.rgba)).toBe(0);

    // 4. Vacuum -> zero draw.
    pass.setActive(true);
    r.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } });
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 5. Active azure Starwell beams emit luminous azure-cyan shafts.
    r.setRing(ring);
    pass.setSkyLight(0.9);
    const activeFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(80);

    // 6. Reduced motion keeps visible steady optical shafts cleanly.
    pass.setReducedMotion(true);
    const reducedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(sumRgb(reducedFrame.rgba)).toBeGreaterThan(80);

    // 7. Reversed-Z near occluder (depth = 0.99) occludes every Starwell shaft cleanly.
    const occPass = createStarwellBeamsPass() as StarwellBeamsPass;
    occPass.setBeams(sampleBeams);
    occPass.setSkyLight(0.9);
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'starwell-beams', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastInstanceCount).toBe(2);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 8. Coalescing into preceding depthless pass (Clouds order) succeeds cleanly.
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
    const coalPass = createStarwellBeamsPass() as StarwellBeamsPass;
    coalPass.setBeams(sampleBeams);
    coalPass.setSkyLight(0.9);
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'starwell-beams', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(60);

    const frameBudget = await measureBudget(
      async () => {
        await captureFrame(r);
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    // real budget: <= 5.0 ms frame-capture render target cost; 10x shared-CI ceiling = 50 ms.
    console.info(
      `[starwell-beams] measureBudget normalisedMs=${frameBudget.normalisedMs.toFixed(3)} ms`,
    );
    expect(frameBudget.normalisedMs).toBeLessThan(50);
  });
});
