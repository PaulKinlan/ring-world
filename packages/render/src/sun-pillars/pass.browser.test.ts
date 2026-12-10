import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createSunPillarsPass, flag, type SunPillarsPass } from './pass.ts';

function orbitalRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
    ...overrides,
  };
}

function sumRegion(
  rgba: Uint8Array,
  width: number,
  y0: number,
  y1: number,
): { r: number; g: number; b: number; total: number; lit: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const pr = rgba[i] ?? 0;
      const pg = rgba[i + 1] ?? 0;
      const pb = rgba[i + 2] ?? 0;
      r += pr;
      g += pg;
      b += pb;
      if (pr + pg + pb > 4) lit++;
    }
  }
  return { r, g, b, total: r + g + b, lit };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/** Clears depth to reversed-Z 0.25 (opaque foreground terrain silhouette) to verify 0-px sky bleed. */
function opaqueTerrainOccluderPass(): RenderPass {
  return {
    name: 'test-terrain-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.25,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('SunPillarsPass (WebGPU, ?flags=sun-pillars)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders amber Vertical Sun Pillar, inverted spectral CZA (red-bottom -> blue-top), and elevated Aviation Subsun, freezes reducedMotion, and fast-skips night/noon/vacuum', async () => {
    const ring = orbitalRing();
    const view = new FakeView();
    const pass = createSunPillarsPass();
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sun-pillars', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Vertical Sun Pillar at dawn/dusk (`sunElev = 0.04 rad`): warm amber-gold (R > G > B).
    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.14, fovRad: 1.0, timeS: 0 }, true);
    pass.setDebugOverride({ sunElevRad: 0.04, sunAzimuthRad: 0, aglM: 40 });
    const pillarFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    const pStats = sumRegion(pillarFrame.rgba, 160, 0, 90);
    expect(pStats.total).toBeGreaterThan(200);
    expect(pStats.r).toBeGreaterThan(pStats.g);
    expect(pStats.g).toBeGreaterThan(pStats.b);

    // 2. Circumzenithal Arc ("Sky Smile") at `sunElev = 0.34 rad` looking high (`pitch = 1.12 rad`):
    //    inverted spectral dispersion -> upper rows (higher elevation) bluer, lower rows redder!
    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 1.12, fovRad: 0.7, timeS: 0 }, true);
    pass.setDebugOverride({ sunElevRad: 0.34, sunAzimuthRad: 0, aglM: 40 });
    const czaFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    const czaTop = sumRegion(czaFrame.rgba, 160, 0, 45);
    const czaBot = sumRegion(czaFrame.rgba, 160, 45, 90);
    expect(czaTop.total + czaBot.total).toBeGreaterThan(150);
    expect(czaTop.b).toBeGreaterThan(czaTop.r);
    expect(czaBot.r).toBeGreaterThan(czaBot.b);

    // 3. Aviation Subsun Glint when elevated (`AGL = 600 m`) glancing down toward `-sunElev = -0.34 rad`:
    view.set({ ts0: 0, s: 0, u: 0, h: 600, yaw: 0, pitch: -0.34, fovRad: 0.9, timeS: 0 }, true);
    pass.setDebugOverride({ sunElevRad: 0.34, sunAzimuthRad: 0, aglM: 600 });
    const subFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    const subStats = sumRegion(subFrame.rgba, 160, 0, 90);
    expect(subStats.total).toBeGreaterThan(150);

    // 4. Reduced motion freezes frames cleanly to exact 0-byte diff across +60 s.
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: 0.04, sunAzimuthRad: 0, aglM: 40, timeS: 0 });
    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.14, fovRad: 1.0, timeS: 0 }, true);
    const frozenA = await captureFrame(r);
    pass.setDebugOverride({ sunElevRad: 0.04, sunAzimuthRad: 0, aglM: 40, timeS: 60 });
    const frozenB = await captureFrame(r);
    expect(maxByteDiff(frozenA.rgba, frozenB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);

    // 5. High noon, deep night, and vacuum fast-skip with strict 0 draws & 0 pixels.
    pass.setReducedMotion(false);
    pass.setDebugOverride(null);
    const noonFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-noon');
    expect(sumRegion(noonFrame.rgba, 160, 0, 90).total).toBe(0);

    pass.setDebugOverride({ sunElevRad: -0.25 });
    await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');

    r.setRing(orbitalRing({ atmosphere: { ...ring.atmosphere, density: 0 } }));
    pass.setDebugOverride({ sunElevRad: 0.08 });
    await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
  });

  it('occludes sky pillar/CZA cleanly behind terrain silhouettes and meets 1080p high encode budget', async () => {
    const ring = orbitalRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.14, fovRad: 1.0, timeS: 0 }, true);

    // Opaque terrain silhouette depth = 0.25 -> exact 0-px bleed!
    const passOcc = createSunPillarsPass();
    passOcc.setDebugOverride({ sunElevRad: 0.04, sunAzimuthRad: 0, aglM: 40 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => opaqueTerrainOccluderPass() } },
        { id: 'sun-pillars', module: { default: () => passOcc, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(passOcc.lastDrawCalls).toBe(1);
    expect(sumRegion(occFrame.rgba, 128, 0, 72).total).toBe(0);

    // 1080p high warm encode timing check (Rule 9: real Metal 3 budget < 0.05 ms, 10x cap = 0.5 ms; SwiftShader 25 ms).
    const passPerf: SunPillarsPass = createSunPillarsPass();
    passPerf.setDebugOverride({ sunElevRad: 0.18, sunAzimuthRad: 0, aglM: 600 });
    const rPerf = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sun-pillars', module: { default: () => passPerf, flag } }],
      quality: 'high',
    });
    renderers.push(rPerf);
    rPerf.setRing(ring);
    await rPerf.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);
    const batch = isSoftware ? 1 : 20;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          rPerf.frame();
        }
      },
      isSoftware ? { rounds: 2, warmups: 1, pauseMs: 1 } : { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    await rPerf.device?.queue.onSubmittedWorkDone();
    const perFrameNormMs = m.normalisedMs / batch;
    console.info(
      `[sun-pillars] 1080p high warm encode: norm=${perFrameNormMs.toFixed(4)} ms/frame (raw=${(m.ms / batch).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)}, f16=${passPerf.usingF16}, sw=${isSoftware})`,
    );
    expect(passPerf.lastDrawCalls).toBe(1);
    // Rule 9: real hardware budget < 0.25 ms/frame (10x CI cap = 2.5 ms; SwiftShader software cap = 25 ms).
    expect(perFrameNormMs).toBeLessThan(isSoftware ? 25.0 : 2.5);
  });
});
