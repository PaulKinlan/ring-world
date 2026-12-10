import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import * as localPassModule from './pass.ts';
import createCraftSlipstreamPass, {
  CRAFT_SLIPSTREAM_PASS_ORDER,
  type CraftSlipstreamPass,
  flag,
} from './pass.ts';
import { SLIPSTREAM_ELEMENTS_PER_NODE } from './slipstream.ts';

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

describe('CraftSlipstreamPass (WebGPU, ?flags=craft-slipstream)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders wingtip slipstream ribbons & Mach shock rings on Metal 3, honors dormant/stationary/reducedMotion/occlusion, and coalesces cleanly', async () => {
    const all = [{ id: 'craft-slipstream', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-slipstream')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'craft-slipstream')).toBe(true);
    expect(CRAFT_SLIPSTREAM_PASS_ORDER).toBe(PASS_ORDER.clouds + 36);

    const ring = { ...debugRing(), seed: 736777n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50,
        yaw: 0,
        pitch: 0.04,
        fovRad: 1.15,
        timeS: 6.2,
      },
      true,
    );

    const sampleNodes = [
      {
        pos: { ts0: 0, s: 120, u: 0, h: 52 },
        velS: 140,
        velU: 6,
        velH: 2,
        rollRad: 0.18,
        widthM: 10,
        lengthM: 70,
        intensity: 1.15,
        boostFactor: 1.0,
      },
      {
        pos: { ts0: 0, s: 165, u: 8, h: 56 },
        velS: 140,
        velU: 4,
        velH: 2,
        rollRad: 0.18,
        widthM: 10,
        lengthM: 70,
        intensity: 1.0,
        boostFactor: 0.9,
      },
    ];

    const pass = createCraftSlipstreamPass() as CraftSlipstreamPass;
    pass.setNodes(sampleNodes);
    pass.setCraftState({ tier: 'flycycle', speedMps: 0.2, boostActive: false });

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'craft-slipstream', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Stationary craft skips with zero draws.
    const idleFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('stationary');
    expect(sumRgb(idleFrame.rgba)).toBe(0);

    // 2. Dormant setActive(false) emits zero draws even at high speed.
    pass.setCraftState({ tier: 'ship', speedMps: 380, boostActive: true });
    pass.setActive(false);
    const mutedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(mutedFrame.rgba)).toBe(0);

    // 3. Active Ship + Mach boost draws glowing wingtip trails & shock halo.
    pass.setActive(true);
    const activeFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2 * SLIPSTREAM_ELEMENTS_PER_NODE);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(80);

    // 4. Reduced motion freezes shimmer cleanly while keeping steady trails & 0-byte upload dedup.
    pass.setReducedMotion(true);
    const reducedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2 * SLIPSTREAM_ELEMENTS_PER_NODE);
    expect(sumRgb(reducedFrame.rgba)).toBeGreaterThan(80);
    view.set({ timeS: 120.5 }, true);
    const reducedFrame2 = await captureFrame(r);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.lastUsedF16).toBe(pass.usingF16);
    expect(sumRgb(reducedFrame2.rgba)).toBe(sumRgb(reducedFrame.rgba));
    view.set({ timeS: 6.2 }, true);

    // 5. Reversed-Z near occluder (depth = 0.99) occludes every slipstream ribbon cleanly.
    const occPass = createCraftSlipstreamPass() as CraftSlipstreamPass;
    occPass.setNodes(sampleNodes);
    occPass.setCraftState({ tier: 'ship', speedMps: 380, boostActive: true });
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'craft-slipstream', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 6. Coalescing into preceding depthless pass (Clouds order) succeeds cleanly.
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
    const coalPass = createCraftSlipstreamPass() as CraftSlipstreamPass;
    coalPass.setNodes(sampleNodes);
    coalPass.setCraftState({ tier: 'flycycle', speedMps: 95, boostActive: false });
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'craft-slipstream', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(60);

    const m = await measureBudget(() => rCoal.frame(), { rounds: 5, warmups: 1, pauseMs: 10 });
    expect(m.normalisedMs).toBeLessThan(50);

    // 7. Hardware Early-Z (hasReadOnlyDepth: true, CS_HW_DEPTH=1) matches depthless pixel parity
    //    both unoccluded and occluded by near foreground depth = 0.99.
    const roOpenHost = (): RenderPass => ({
      name: 'test-ro-open-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'ro-open-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        rp.end();
      },
      destroy() {},
    });
    const roPass = createCraftSlipstreamPass() as CraftSlipstreamPass;
    roPass.setNodes(sampleNodes);
    roPass.setCraftState({ tier: 'ship', speedMps: 380, boostActive: true });
    roPass.setReducedMotion(false);
    const rRoOpen = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-ro-open-host', module: { default: roOpenHost } },
        { id: 'craft-slipstream', module: { default: () => roPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rRoOpen);
    rRoOpen.setRing(ring);
    await rRoOpen.start();
    const roOpenFrame = await captureFrame(rRoOpen);
    expect(roPass.lastCoalesced).toBe(true);
    let maxChannelDiff = 0;
    for (let i = 0; i < activeFrame.rgba.length; i++) {
      const d = Math.abs((activeFrame.rgba[i] ?? 0) - (roOpenFrame.rgba[i] ?? 0));
      if (d > maxChannelDiff) maxChannelDiff = d;
    }
    expect(maxChannelDiff).toBeLessThanOrEqual(2);

    const roOccHost = (): RenderPass => ({
      name: 'test-ro-occ-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'ro-occ-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        rp.end();
      },
      destroy() {},
    });
    const roOccPass = createCraftSlipstreamPass() as CraftSlipstreamPass;
    roOccPass.setNodes(sampleNodes);
    roOccPass.setCraftState({ tier: 'ship', speedMps: 380, boostActive: true });
    const rRoOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'test-ro-occ-host', module: { default: roOccHost } },
        { id: 'craft-slipstream', module: { default: () => roOccPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rRoOcc);
    rRoOcc.setRing(ring);
    await rRoOcc.start();
    const roOccFrame = await captureFrame(rRoOcc);
    expect(roOccPass.lastCoalesced).toBe(true);
    expect(sumRgb(roOccFrame.rgba)).toBe(0);
  });
});
