import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createTwilightArchPass, flag, type TwilightArchPass } from './pass.ts';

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

function sumFrame(rgba: Uint8Array): {
  r: number;
  g: number;
  b: number;
  total: number;
  lit: number;
} {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const pr = rgba[i] ?? 0;
    const pg = rgba[i + 1] ?? 0;
    const pb = rgba[i + 2] ?? 0;
    r += pr;
    g += pg;
    b += pb;
    if (pr + pg + pb > 4) lit++;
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

/** Clears depth to reversed-Z 0.25 (solid terrain silhouette) to verify exact 0-pixel bleed. */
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

describe('TwilightArchPass (WebGPU, ?flags=twilight-arch)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders rose-pink Belt of Venus over indigo Antitwilight Arch, deep-night Zodiacal Light, fast-skips cylinders/vacuum/daylight, and freezes under reducedMotion', async () => {
    const ring = orbitalRing();
    const view = new FakeView();
    // Look directly toward the anti-solar horizon (yaw = 0, antiAzimuthRad = 0, pitch = 0.14 rad ~ 8°).
    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.14, fovRad: 1.1, timeS: 0 }, true);

    const pass = createTwilightArchPass();
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'twilight-arch', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Dawn/Dusk Belt of Venus + Antitwilight Shadow Arch: warm rose-pink band (R > G) above cool arch.
    pass.setDebugOverride({ sunElevRad: -0.01, antiAzimuthRad: 0 });
    const twFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastRegime).toBe('twilight');
    const twStats = sumFrame(twFrame.rgba);
    expect(twStats.total).toBeGreaterThan(250);
    expect(twStats.r).toBeGreaterThan(twStats.g);

    // 2. Deep-night Zodiacal Light & Gegenschein (`sunElev = -0.45 rad`): pearlescent cool-ivory glow distinct from twilight.
    pass.setDebugOverride({ sunElevRad: -0.45, antiAzimuthRad: 0 });
    const zodFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastRegime).toBe('zodiacal');
    const zodStats = sumFrame(zodFrame.rgba);
    expect(zodStats.total).toBeGreaterThan(100);
    expect(zodStats.b).toBeGreaterThanOrEqual(zodStats.r);
    expect(maxByteDiff(twFrame.rgba, zodFrame.rgba)).toBeGreaterThan(5);

    // 3. Reduced motion freezes frames to exact 0-byte diff across +60 s with 0-byte upload dedup.
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: -0.01, antiAzimuthRad: 0, timeS: 0 });
    const frozenA = await captureFrame(r);
    pass.setDebugOverride({ sunElevRad: -0.01, antiAzimuthRad: 0, timeS: 60 });
    const frozenB = await captureFrame(r);
    expect(maxByteDiff(frozenA.rgba, frozenB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);

    // 4. Midday, closed O'Neill cylinder, and vacuum fast-skip with strict 0 draws & 0 pixels.
    pass.setReducedMotion(false);
    pass.setDebugOverride(null);
    const dayFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('daylight');
    expect(sumFrame(dayFrame.rgba).total).toBe(0);

    r.setRing(orbitalRing({ ends: 'caps', bands: 6 }));
    await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');

    r.setRing(orbitalRing({ atmosphere: { ...ring.atmosphere, density: 0 } }));
    pass.setDebugOverride({ sunElevRad: -0.01 });
    await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
  });

  it('strictly depth-gates open sky (0 bleed on terrain silhouettes) and meets 1080p high encode budget', async () => {
    const ring = orbitalRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.14, fovRad: 1.1, timeS: 0 }, true);

    // Opaque terrain silhouette depth = 0.25 -> exact 0-pixel bleed!
    const passOcc = createTwilightArchPass();
    passOcc.setDebugOverride({ sunElevRad: -0.01, antiAzimuthRad: 0 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => opaqueTerrainOccluderPass() } },
        { id: 'twilight-arch', module: { default: () => passOcc, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(passOcc.lastDrawCalls).toBe(1);
    expect(sumFrame(occFrame.rgba).total).toBe(0);

    // 1080p high warm encode budget check via @arcward/perfkit measureBudget
    // (AGENTS.md Rule 9: real budget 0.5 ms hardware / 5.0 ms software -> 10x CI cap 5.0 ms / 50.0 ms).
    const passPerf: TwilightArchPass = createTwilightArchPass();
    passPerf.setDebugOverride({ sunElevRad: -0.01, antiAzimuthRad: 0 });
    const rPerf = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'twilight-arch', module: { default: () => passPerf, flag } }],
      quality: 'high',
    });
    renderers.push(rPerf);
    rPerf.setRing(ring);
    await rPerf.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);
    const m = await measureBudget(
      () => {
        rPerf.frame();
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    console.info(
      `[twilight-arch] 1080p high warm frame normalised=${m.normalisedMs.toFixed(4)} ms (raw=${m.ms.toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)}, f16=${passPerf.usingF16}, sw=${isSoftware})`,
    );
    expect(passPerf.lastDrawCalls).toBe(1);
    expect(m.normalisedMs).toBeLessThan(isSoftware ? 50.0 : 5.0);
  });
});
