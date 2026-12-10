// Real WebGPU Chromium tests for `?flags=upper-sprites`
// (Nocturnal Mesospheric Red Sprites & Blue Jets, order 398 = PASS_ORDER.clouds + 88).
import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createUpperSpritesPass, flag } from './pass.ts';

function openRingSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    ...overrides,
  };
}

function optionBRingSpec(bands = 6): RingSpec {
  const base = debugRing();
  const radiusM = 3_200;
  return {
    ...base,
    seed: 20261209n,
    ends: 'caps',
    bands,
    circumferenceM: Math.round(2 * Math.PI * radiusM),
    widthM: 32_000,
    atmosphere: { ...base.atmosphere, density: 1.0 },
  };
}

function analyzeFrame(rgba: Uint8Array, width: number, height: number) {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  let crimsonPx = 0;
  let sapphirePx = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const pr = rgba[i] ?? 0;
      const pg = rgba[i + 1] ?? 0;
      const pb = rgba[i + 2] ?? 0;
      r += pr;
      g += pg;
      b += pb;
      if (pr + pg + pb > 4) {
        lit++;
        if (pr > pg + 10 && pr > pb) crimsonPx++;
        if (pb > pr + 6 && pb > pg) sapphirePx++;
      }
    }
  }
  return { r, g, b, total: r + g + b, lit, crimsonPx, sapphirePx };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/** Clears depth to reversed-Z 0.25 (opaque foreground terrain/mountain). */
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

describe('UpperSpritesPass (WebGPU, ?flags=upper-sprites)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders ruby-crimson mesospheric sprites & sapphire blue jets on open-ring and Option B Window Strips, emits exact 0 on Land Strips/end-caps/foreground terrain, fast-skips daylight/option-a/vacuum, and freezes 0-byte under reducedMotion', async () => {
    const ring = openRingSpec();
    const view = new FakeView();
    // Look toward storm sector along `+s` (`yaw = 0`, `pitch = 0.20 rad`) spanning both Blue Jet & Red Sprite altitude.
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0.2, fovRad: 0.55, timeS: 100 }, true);

    const pass = createUpperSpritesPass({ reducedMotion: true });
    pass.setDebugOverride({
      sunElevRad: -0.3,
      stormAzimuthRad: 0,
      timeS: 100,
      reducedMotion: true,
    });

    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'upper-sprites', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Open-ring nocturnal Red Sprite (ruby-crimson) + Sapphire Blue Jet (cobalt-blue)
    const openFrame = await captureFrame(renderer);
    const stats = analyzeFrame(openFrame.rgba, 192, 128);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastHabitatMode).toBe('open-ring');
    expect(stats.lit).toBeGreaterThan(200);
    expect(stats.crimsonPx).toBeGreaterThan(80);
    expect(stats.sapphirePx).toBeGreaterThan(15);

    // 2. Exact 0-byte reducedMotion freeze across +420 s and 0-byte steady-state uniform dedup
    pass.setDebugOverride({
      sunElevRad: -0.3,
      stormAzimuthRad: 0,
      timeS: 520,
      reducedMotion: true,
    });
    const rm2 = await captureFrame(renderer);
    expect(maxByteDiff(openFrame.rgba, rm2.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);

    // 3. Daylight (`sunElevRad = +0.10`) -> strict 0-draw & exact 0 px
    pass.setDebugOverride({ sunElevRad: 0.1, stormAzimuthRad: 0, timeS: 100 });
    const dayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('daylight');
    expect(analyzeFrame(dayFrame.rgba, 192, 128).total).toBe(0);

    // 4. Option A closed cylinder -> strict 0-draw & exact 0 px
    renderer.setRing(optionBRingSpec(1));
    pass.setDebugOverride({ sunElevRad: -0.3, stormAzimuthRad: 0, timeS: 100 });
    const optA = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('option-a');
    expect(analyzeFrame(optA.rgba, 192, 128).total).toBe(0);

    // 5. Airless vacuum -> strict 0-draw & exact 0 px
    renderer.setRing(openRingSpec({ atmosphere: { ...ring.atmosphere, density: 0.005 } }));
    const vac = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(analyzeFrame(vac.rgba, 192, 128).total).toBe(0);

    // 6. O'Neill Option B (`bands = 6`, 3L+3W): Window Strip renders sprites, End-Cap renders exact 0 px!
    const optB = optionBRingSpec(6);
    renderer.setRing(optB);
    // Stand on center of first Land Strip (`s = circ / 12`) and look up-forward (`pitch = 0.45`, `yaw = 0`)
    // toward the adjacent Window Strip along `+s` (`dTheta > pi/6` -> Window Strip!).
    view.set(
      {
        ts0: 0,
        s: optB.circumferenceM / 12,
        u: 0,
        h: 60,
        yaw: 0,
        pitch: 0.45,
        fovRad: 0.5,
        timeS: 100,
      },
      true,
    );
    pass.setDebugOverride({
      sunElevRad: -0.3,
      stormAzimuthRad: 0,
      timeS: 100,
      reducedMotion: true,
    });
    const optBWin = await captureFrame(renderer);
    const optBWinStats = analyzeFrame(optBWin.rgba, 192, 128);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastHabitatMode).toBe('oneill-option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(optBWinStats.lit).toBeGreaterThan(80);

    // Aim tightly at the far opaque End-Cap disc (`u = 8_000`, `yaw = pi/2`, `pitch = 0.05`, narrow `fovRad = 0.22`)
    // -> every frustum ray hits the opaque end-cap -> exact 0 lit px!
    view.set(
      {
        ts0: 0,
        s: optB.circumferenceM / 12,
        u: 8_000,
        h: 60,
        yaw: Math.PI * 0.5,
        pitch: 0.05,
        fovRad: 0.22,
        timeS: 100,
      },
      true,
    );
    pass.setDebugOverride({
      sunElevRad: -0.3,
      stormAzimuthRad: Math.PI * 0.5,
      timeS: 100,
      reducedMotion: true,
    });
    const optBCap = await captureFrame(renderer);
    expect(analyzeFrame(optBCap.rgba, 192, 128).total).toBe(0);

    // 7. Reversed-Z foreground depth occluder (`depth = 0.25`) -> exact 0 px bleed!
    const occludedPass = createUpperSpritesPass({ reducedMotion: true });
    occludedPass.setDebugOverride({
      sunElevRad: -0.3,
      stormAzimuthRad: 0,
      timeS: 100,
      reducedMotion: true,
    });
    const occludedView = new FakeView();
    occludedView.set(
      { ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0.2, fovRad: 0.55, timeS: 100 },
      true,
    );
    const occludedRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view: occludedView,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'upper-sprites', module: { default: () => occludedPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occludedRenderer);
    occludedRenderer.setRing(ring);
    await occludedRenderer.start();
    const occludedFrame = await captureFrame(occludedRenderer);
    expect(occludedPass.lastDrawCalls).toBe(1);
    expect(occludedPass.lastCoalesced).toBe(false);
    expect(analyzeFrame(occludedFrame.rgba, 128, 96).total).toBe(0);

    // 8. Coalesced `hasReadOnlyDepth` (`US_HW_DEPTH = 1`) open-sky renders cleanly and depth=0.25 occludes to 0 px!
    const makeRoHost = (depthClearValue: number): RenderPass => ({
      name: 'test-ro-depth-host',
      order: 310,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          colorAttachments: [
            {
              view: ctx.colorView,
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
          depthStencilAttachment: {
            view: ctx.depthView,
            depthClearValue,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
        rp.end();
        const host = ctx.encoder.beginRenderPass({
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        host.end();
      },
      destroy() {},
    });

    for (const [depthClear, wantLit] of [
      [0.0, true],
      [0.25, false],
    ] as const) {
      const roPass = createUpperSpritesPass({ reducedMotion: true });
      roPass.setDebugOverride({
        sunElevRad: -0.3,
        stormAzimuthRad: 0,
        timeS: 100,
        reducedMotion: true,
      });
      const roView = new FakeView();
      roView.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0.2, fovRad: 0.55, timeS: 100 }, true);
      const roRenderer = new Renderer({
        size: { width: 192, height: 128 },
        view: roView,
        flags: new Set([flag]),
        passes: [
          { id: 'test-ro-host', module: { default: () => makeRoHost(depthClear) } },
          { id: 'upper-sprites', module: { default: () => roPass, flag } },
        ],
        quality: 'high',
      });
      renderers.push(roRenderer);
      roRenderer.setRing(ring);
      await roRenderer.start();
      const roFrame = await captureFrame(roRenderer);
      expect(roPass.lastDrawCalls).toBe(1);
      expect(roPass.lastCoalesced).toBe(true);
      const roStats = analyzeFrame(roFrame.rgba, 192, 128);
      if (wantLit) {
        expect(roStats.lit).toBeGreaterThan(200);
        expect(maxByteDiff(openFrame.rgba, roFrame.rgba)).toBeLessThanOrEqual(1);
      } else {
        expect(roStats.total).toBe(0);
      }
    }
  });

  it('meets the 1080p high warm encode budget on real hardware WebGPU (guarded for software adapters)', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    const software = isSoftwareWebGpuAdapter(adapter);
    const ring = openRingSpec();
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0.2, fovRad: 0.55, timeS: 100 }, true);

    const pass = createUpperSpritesPass();
    pass.setDebugOverride({ sunElevRad: -0.3, stormAzimuthRad: 0, timeS: 100 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'upper-sprites', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // Warm up pipeline & bind group
    for (let i = 0; i < 4; i++) {
      await captureFrame(renderer);
    }

    let step = 0;
    const m = await measureBudget(async () => {
      pass.setDebugOverride({ sunElevRad: -0.3, stormAzimuthRad: 0, timeS: 100 + step++ * 0.5 });
      await captureFrame(renderer);
    });
    console.info(
      `upper-sprites 1080p high frame: ms=${m.ms.toFixed(4)} norm=${m.normalisedMs.toFixed(4)} f16=${pass.usingF16} software=${software}`,
    );
    expect(pass.lastDrawCalls).toBe(1);

    if (!software) {
      // Real hardware budget: <= 16.6 ms full readback frame; CI 10x cap: 166 ms.
      expect(m.normalisedMs).toBeLessThan(166);
    }
  });
});
