import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { createGalacticBandPass, flag, type GalacticBandPass } from './pass.ts';

function orbitalTestRing(atmosDensity: number): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 135792468n,
    atmosphere: { ...base.atmosphere, density: atmosDensity },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function sumRegion(
  rgba: Uint8Array,
  width: number,
  yStart: number,
  yEnd: number,
): { r: number; g: number; b: number; total: number; litPixels: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let litPixels = 0;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const pr = rgba[idx] ?? 0;
      const pg = rgba[idx + 1] ?? 0;
      const pb = rgba[idx + 2] ?? 0;
      r += pr;
      g += pg;
      b += pb;
      if (pr + pg + pb > 4) litPixels++;
    }
  }
  return { r, g, b, total: r + g + b, litPixels };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/**
 * Clears the entire depth buffer to reversed-Z 0.5 (opaque foreground geometry) before sky passes,
 * verifying that `GalacticBandPass` hardware-occludes 100% of solid pixels via `depthCompare: 'equal'`.
 */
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

describe('GalacticBandPass (WebGPU, ?flags=galactic-band)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders oblique galactic dust-lane & deep-space stars on night/airless skies, fast-skips daylight, and freezes cleanly under reducedMotion', async () => {
    const ring = orbitalTestRing(1.0);
    const halfCirc = ring.circumferenceM * 0.5;
    const view = new FakeView();
    // Look across-ring (+u) into open deep space away from the overhead arch band.
    view.set(
      { ts0: 0, s: halfCirc, u: 0, h: 40, yaw: Math.PI * 0.5, pitch: 0.55, fovRad: 1.2, timeS: 0 },
      true,
    );

    const pass = createGalacticBandPass();
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'galactic-band', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Night open sky: draws galactic band + multi-spectral starfield cleanly with 0 GPU errors.
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    const nightStats = sumRegion(nightFrame.rgba, 160, 0, 90);
    expect(nightStats.total).toBeGreaterThan(250);
    expect(nightStats.litPixels).toBeGreaterThan(80);

    // 2. Reduced-motion freezes animation cleanly to exact 0-byte diff across +60 s.
    pass.setReducedMotion(true);
    pass.setAnimationTime(0);
    const frozenA = await captureFrame(r);
    pass.setAnimationTime(60);
    const frozenB = await captureFrame(r);
    expect(maxByteDiff(frozenA.rgba, frozenB.rgba)).toBe(0);

    // 3. Bright atmospheric noon (s = 0) => strict 0-draw fast-skip and 0-pixel output.
    pass.setReducedMotion(false);
    pass.setAnimationTime(null);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 40, yaw: Math.PI * 0.5, pitch: 0.55, fovRad: 1.2, timeS: 0 },
      true,
    );
    const dayFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);
    expect(sumRegion(dayFrame.rgba, 160, 0, 90).total).toBe(0);

    // 4. Airless ring at noon (density = 0) => still renders deep-space galaxy & stars!
    const airless = orbitalTestRing(0);
    r.setRing(airless);
    const airlessNoonFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    const airlessStats = sumRegion(airlessNoonFrame.rgba, 160, 0, 90);
    expect(airlessStats.total).toBeGreaterThan(250);

    // 5. Option A continuous-land O'Neill cylinder => strict 0-draw skip even at night.
    r.setRing({ ...ring, ends: 'caps', bands: 1 });
    view.set(
      { ts0: 0, s: halfCirc, u: 0, h: 40, yaw: Math.PI * 0.5, pitch: 0.55, fovRad: 1.2, timeS: 0 },
      true,
    );
    await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);

    // 6. Regression #2681: Option B capped O'Neill cylinder on an odd-dimension canvas (161x91) so
    // center pixel (80, 45) has exact ndc = (0, 0) -> dir = (0, +1, 0) -> a === 0. Looking from the
    // cylinder axis directly into the solid end-cap disc must emit 0 leaked deep-space pixels.
    const capRing: RingSpec = {
      ...ring,
      radiusM: 3_200,
      widthM: 3_200,
      ends: 'caps',
      bands: 3,
      atmosphere: { ...ring.atmosphere, density: 0 },
    };
    const capView = new FakeView();
    capView.set(
      { ts0: 0, s: halfCirc, u: 0, h: 3_200, yaw: Math.PI * 0.5, pitch: 0, fovRad: 1.0, timeS: 0 },
      true,
    );
    const passCap = createGalacticBandPass();
    const rCap = new Renderer({
      size: { width: 161, height: 91 },
      view: capView,
      flags: new Set([flag]),
      passes: [{ id: 'galactic-band', module: { default: () => passCap, flag } }],
      quality: 'high',
    });
    renderers.push(rCap);
    rCap.setRing(capRing);
    await rCap.start();
    const capFrame = await captureFrame(rCap);
    expect(passCap.lastDrawn).toBe(true);
    expect(sumRegion(capFrame.rgba, 161, 0, 91).total).toBe(0);
  });

  it('hardware-occludes 100% of solid foreground geometry via reversed-Z early-Z and meets 1080p high encode budget', async () => {
    const ring = orbitalTestRing(1.0);
    const halfCirc = ring.circumferenceM * 0.5;
    const view = new FakeView();
    view.set(
      { ts0: 0, s: halfCirc, u: 0, h: 40, yaw: Math.PI * 0.5, pitch: 0.55, fovRad: 1.2, timeS: 0 },
      true,
    );

    // Foreground depth occluder sets depth = 0.5 across all pixels -> GalacticBandPass must leak 0 pixels!
    const passOccluded = createGalacticBandPass();
    const rOccluded = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => opaqueDepthOccluderPass() } },
        { id: 'galactic-band', module: { default: () => passOccluded, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOccluded);
    rOccluded.setRing(ring);
    await rOccluded.start();
    const occludedFrame = await captureFrame(rOccluded);
    expect(passOccluded.lastDrawn).toBe(true);
    expect(sumRegion(occludedFrame.rgba, 128, 0, 72).total).toBe(0);

    // 1080p high warm encode timing check (Rule 9: real CPU frame budget < 0.5 ms/frame,
    // 10x CI headroom cap < 5.0 ms normalised via @arcward/perfkit measureBudget).
    const passPerf: GalacticBandPass = createGalacticBandPass();
    const rPerf = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'galactic-band', module: { default: () => passPerf, flag } }],
      quality: 'high',
    });
    renderers.push(rPerf);
    rPerf.setRing(ring);
    await rPerf.start();

    const framesPerRound = 10;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < framesPerRound; i++) {
          rPerf.frame();
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const perFrameNormMs = stats.normalisedMs / framesPerRound;
    const perFrameRawMs = stats.ms / framesPerRound;
    console.info(
      `[galactic-band] 1080p high warm frame CPU: normalised=${perFrameNormMs.toFixed(4)} ms/frame, raw=${perFrameRawMs.toFixed(4)} ms/frame (runner=${stats.runnerFactor.toFixed(2)}, passEncode=${passPerf.lastEncodeCpuMs.toFixed(4)} ms)`,
    );
    expect(passPerf.lastDrawn).toBe(true);
    expect(perFrameNormMs).toBeLessThan(5.0);
  });
});
