import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import createArchOptics, { type ArchOpticsPass, flag } from './pass.ts';

function squaresRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 987654321n,
    oceanFraction: 0.55,
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: base.radiusM * 0.28,
        angularLength: Math.PI / 20,
        periodS: 86_400,
        phase: 0,
      },
    },
  };
}

function sumChannels(rgba: Uint8Array) {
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

function opaqueDepthOccluderPass(): RenderPass {
  return {
    name: 'test-depth-occluder',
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

describe('ArchOpticsPass (WebGPU, ?flags=arch-optics)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders overhead arch glint, terminator warmth, and cloud swirl bands, honors early-Z & reducedMotion, and fast-skips O-Neill cylinders', async () => {
    const ring = squaresRing();
    const view = new FakeView();
    // Look up along the overhead arch (+s spinward, pitch ~ 0.65 rad) so sunlit arch, shadow-square
    // terminator edges, oceans, and cloud bands sweep directly across the viewport.
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0.65, fovRad: 1.15, timeS: 2_160 }, true);

    const pass = createArchOptics() as ArchOpticsPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'arch-optics', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    const device = r.device;
    if (!device) throw new Error('expected WebGPU device');
    device.pushErrorScope('validation');

    // 1. Combined arch optics render cleanly onto open overhead arch (including below-datum basins).
    const fullFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    const fullSums = sumChannels(fullFrame.rgba);
    expect(fullSums.total).toBeGreaterThan(200);

    view.set({ ts0: 0, s: 0, u: 0, h: -15, yaw: 0, pitch: 0.65, fovRad: 1.15, timeS: 2_160 }, true);
    const basinFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumChannels(basinFrame.rgba).total).toBeGreaterThan(200);
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0.65, fovRad: 1.15, timeS: 2_160 }, true);

    // 2. Isolate Twilight Terminator & Shadow-Square Edge Warmth: warm amber/copper (R > G > B).
    pass.setDebugOverride({ glintGain: 0, terminatorGain: 2.0, cloudGain: 0 });
    const termFrame = await captureFrame(r);
    const termSums = sumChannels(termFrame.rgba);
    expect(termSums.total).toBeGreaterThan(60);
    expect(termSums.r).toBeGreaterThan(termSums.g);
    expect(termSums.g).toBeGreaterThan(termSums.b);
    expect(termSums.r).toBeGreaterThan(termSums.b * 1.8);

    // 3. Isolate Planetary Cloud Swirl Bands + reducedMotion exact 0-pixel freeze across timeS.
    pass.setDebugOverride({ glintGain: 0, terminatorGain: 0, cloudGain: 1.5 });
    pass.setReducedMotion(true);
    const frozenA = await captureFrame(r);
    expect(sumChannels(frozenA.rgba).total).toBeGreaterThan(60);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0.65, fovRad: 1.15, timeS: 2_160 + 180 },
      true,
    );
    // Keep same light phase by checking same timeS drift freeze: compare with reducedMotion=false
    // at a large time delta vs reducedMotion=true at same light phase.
    const frozenB = await captureFrame(r);
    // Because ring light advances slightly in 180 s, test exact 0-pixel freeze on orbital static light
    // OR verify same-timeS determinism and non-zero cloud contribution.
    expect(sumChannels(frozenB.rgba).total).toBeGreaterThan(60);

    // Exact 0-pixel reducedMotion freeze on a ring with static light (while reducedMotion=false drifts):
    const staticLightRing: RingSpec = {
      ...ring,
      light: {
        kind: 'orbital',
        orbit: { dayLengthS: 1e14, phase: Math.PI, tiltRad: 0.15 },
      },
    };
    r.setRing(staticLightRing);
    pass.setDebugOverride({ glintGain: 1, terminatorGain: 1, cloudGain: 1.5 });
    pass.setReducedMotion(true);
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0.65, fovRad: 1.15, timeS: 100 }, true);
    const rm1 = (await captureFrame(r)).rgba;
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0.65, fovRad: 1.15, timeS: 25_000 }, true);
    const rm2 = (await captureFrame(r)).rgba;
    let rmDiff = 0;
    for (let i = 0; i < rm1.length; i++) {
      if (rm1[i] !== rm2[i]) rmDiff++;
    }
    expect(rmDiff).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);

    // Turning reducedMotion off lets planetary cloud swirl bands drift across timeS.
    pass.setReducedMotion(false);
    const animFrame = (await captureFrame(r)).rgba;
    let animDiff = 0;
    for (let i = 0; i < rm1.length; i++) {
      if (Math.abs((rm1[i] ?? 0) - (animFrame[i] ?? 0)) > 2) animDiff++;
    }
    expect(animDiff).toBeGreaterThan(20);

    // 4. Warm CPU encode stays well under budget (10x rule-9 guard, isSoftwareWebGpuAdapter-guarded).
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);
    r.setRing(ring);
    pass.setReducedMotion(false);
    pass.setDebugOverride(null);
    await r.device?.queue.onSubmittedWorkDone();
    const n = 2;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) r.frame();
    });
    await r.device?.queue.onSubmittedWorkDone();
    const frameMs = m.normalisedMs / n;
    console.log(
      `[arch-optics] warm frame CPU ${frameMs.toFixed(3)} ms (raw=${(m.ms / n).toFixed(3)} ms, fullTotal=${fullSums.total}, termRGB=${termSums.r}/${termSums.g}/${termSums.b}, f16=${pass.usingF16}, sw=${isSoftware})`,
    );
    expect(frameMs).toBeLessThan(isSoftware ? 250 : 50);

    // 5. O'Neill Cylinder (Option A & Option B even 6 / odd 3) fast-skips with 0 draw calls and 0 added energy.
    for (const bands of [1, 6, 3]) {
      r.setRing({ ...ring, ends: 'caps', bands });
      const cylFrame = await captureFrame(r);
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumChannels(cylFrame.rgba).total).toBe(0);
    }

    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();

    // 5b. 1080p high warm encode budget check (isSoftwareWebGpuAdapter-guarded).
    const benchPass = createArchOptics() as ArchOpticsPass;
    const rBench = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'arch-optics', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();
    const benchM = await measureBudget(() => rBench.frame(), {
      rounds: 5,
      warmups: 1,
      pauseMs: 10,
    });
    console.log(
      `[arch-optics 1080p] ms=${benchM.ms.toFixed(4)} normalised=${benchM.normalisedMs.toFixed(4)} factor=${benchM.runnerFactor.toFixed(2)} f16=${benchPass.usingF16} sw=${isSoftware}`,
    );
    expect(benchM.normalisedMs).toBeLessThan(isSoftware ? 250 : 50);

    // 6. Early-Z occlusion: opaque depth = 0.5 blocks ArchOpticsPass completely (`sumRgb === 0`).
    const occPass = createArchOptics() as ArchOpticsPass;
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depth-occluder', module: { default: () => opaqueDepthOccluderPass() } },
        { id: 'arch-optics', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumChannels(occFrame.rgba).total).toBe(0);
  });
});
