import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import * as localPassModule from './pass.ts';
import createSignalCairnsPass, {
  flag,
  SIGNAL_CAIRNS_PASS_ORDER,
  type SignalCairnsPass,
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

describe('SignalCairnsPass (WebGPU, ?flags=signal-cairns)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('registers behind ?flags=signal-cairns at order between clouds and resolve', () => {
    const all = [{ id: 'signal-cairns', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'signal-cairns');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(SIGNAL_CAIRNS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(SIGNAL_CAIRNS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'signal-cairns')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'signal-cairns')).toBe(true);
  });

  it('skips empty/inactive at 0 draws, renders cairns & beacons, honors reversed-Z occlusion and coalescing', async () => {
    const ring = { ...debugRing(), seed: 777n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 1.7,
        yaw: 0,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 12.0,
      },
      true,
    );

    const pass = createSignalCairnsPass() as SignalCairnsPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'signal-cairns', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Empty cairn list emits 0 instances & 0 pixels.
    const emptyFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('empty');
    expect(sumRgb(emptyFrame.rgba)).toBe(0);

    // 2. Trail Cairn + distant Signal Beacon render cleanly in view along +s.
    pass.setCairns([
      { kind: 'cairn', pos: { ts0: 0, s: 12, u: -1.5, h: 0 }, charge: 1, scale: 1.2 },
      { kind: 'beacon', pos: { ts0: 0, s: 45, u: 4, h: 0 }, charge: 1, scale: 1.4 },
    ]);
    const litFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(litFrame.rgba)).toBeGreaterThan(200);

    // 2b. Lap cairn renders its own rose-violet hue (higher B/G ratio than amber beacons) and
    // stays visibly rendered directly overhead on the cylinder arch (#4981).
    const channelTotals = (rgba: Uint8Array) => {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        rSum += rgba[i] ?? 0;
        gSum += rgba[i + 1] ?? 0;
        bSum += rgba[i + 2] ?? 0;
      }
      return { r: rSum, g: gSum, b: bSum };
    };
    pass.setCairns([{ kind: 'beacon', pos: { ts0: 0, s: 30, u: 0, h: 0 }, charge: 1, scale: 1.4 }]);
    const beaconOnly = channelTotals((await captureFrame(r)).rgba);
    pass.setCairns([{ kind: 'lap', pos: { ts0: 0, s: 30, u: 0, h: 0 }, charge: 1, scale: 1.4 }]);
    const lapOnly = channelTotals((await captureFrame(r)).rgba);
    expect(lapOnly.r + lapOnly.g + lapOnly.b).toBeGreaterThan(200);
    // Amber beacon glows warm yellow-orange (G > B), whereas rose-violet lap cairn has B > G.
    expect(beaconOnly.g).toBeGreaterThan(beaconOnly.b);
    expect(lapOnly.b).toBeGreaterThan(lapOnly.g);

    // Overhead arch check: opposite side of an Island Three cylinder (ds = C/2), looking straight up.
    const cylCirc = 20_480;
    const cylRing = {
      ...ring,
      ends: 'caps' as const,
      circumferenceM: cylCirc,
      radiusM: cylCirc / (2 * Math.PI),
      widthM: 32_000,
    };
    r.setRing(cylRing);
    pass.setCairns([
      {
        kind: 'lap',
        pos: { ts0: Math.floor(cylCirc / 2 / 64), s: 0, u: 0, h: 0 },
        charge: 1,
        scale: 1.25,
      },
    ]);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 1.7,
        yaw: 0,
        pitch: 1.54,
        fovRad: 1.15,
        timeS: 12.0,
      },
      true,
    );
    const overheadLap = channelTotals((await captureFrame(r)).rgba);
    expect(pass.lastInstanceCount).toBe(1);
    expect(overheadLap.r + overheadLap.g + overheadLap.b).toBeGreaterThan(50);
    expect(overheadLap.b).toBeGreaterThan(overheadLap.g);

    // Restore ring & cairns for reduced-motion check below.
    r.setRing(ring);
    pass.setCairns([
      { kind: 'cairn', pos: { ts0: 0, s: 12, u: -1.5, h: 0 }, charge: 1, scale: 1.2 },
      { kind: 'beacon', pos: { ts0: 0, s: 45, u: 4, h: 0 }, charge: 1, scale: 1.4 },
    ]);

    // 3. Reduced motion freezes the 0.25 Hz lantern pulse exact 0-byte across +60 s (with static solar angle).
    const staticSunRing = {
      ...ring,
      light: { kind: 'orbital' as const, orbit: { tiltRad: 0.4, dayLengthS: 1e12, phase: 0.25 } },
    };
    r.setRing(staticSunRing);
    pass.setReducedMotion(true);
    await captureFrame(r);
    await pass.waitForPendingPipelines();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 1.7,
        yaw: 0,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 12.0,
      },
      true,
    );
    const reducedA = await captureFrame(r);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 1.7,
        yaw: 0,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 72.0,
      },
      true,
    );
    const reducedB = await captureFrame(r);
    expect(sumRgb(reducedA.rgba)).toBeGreaterThan(200);
    let reducedDiff = 0;
    for (let i = 0; i < reducedA.rgba.length; i++) {
      if (reducedA.rgba[i] !== reducedB.rgba[i]) reducedDiff++;
    }
    expect(reducedDiff).toBe(0);

    // 4. Reversed-Z near occluder (depth = 0.99) occludes every cairn behind it cleanly.
    const occPass = createSignalCairnsPass() as SignalCairnsPass;
    occPass.setCairns([{ kind: 'beacon', pos: { ts0: 0, s: 25, u: 0, h: 0 }, charge: 1 }]);
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'signal-cairns', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 5. Coalescing into preceding depthless Clouds-order pass renders cleanly.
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
    const coalPass = createSignalCairnsPass() as SignalCairnsPass;
    coalPass.setCairns([
      { kind: 'cairn', pos: { ts0: 0, s: 12, u: 0, h: 0 }, charge: 1 },
      { kind: 'beacon', pos: { ts0: 0, s: 32, u: 2, h: 0 }, charge: 1 },
    ]);
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'signal-cairns', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(150);

    // 6. Rule-9 budget verification via measureBudget (real budget <= 0.30 ms; 10x CI cap 30 ms).
    await coalPass.waitForPendingPipelines();
    const m = await measureBudget(() => rCoal.frame());
    console.info(
      `[render-signal-cairns] frame CPU+submit: best=${m.ms.toFixed(3)} ms (${m.normalisedMs.toFixed(3)} ms norm, f16=${coalPass.usingF16}, factor ${m.runnerFactor.toFixed(2)}, 10x CI cap 30 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(30);
  });
});
