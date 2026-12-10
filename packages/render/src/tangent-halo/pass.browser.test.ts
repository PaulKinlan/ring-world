// Real WebGPU Chromium tests for `?flags=tangent-halo`
// (Solar Upper Tangent Arc & Circumscribed Ice Halo — Open Ring + O'Neill Option B Window Sky).
import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createTangentHaloPass, flag, type TangentHaloPass } from './pass.ts';

function openRingSpec(atmosDensity = 1.0): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: atmosDensity },
  };
}

function islandThreeRing(bands: 1 | 3 | 6): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands,
    atmosphere: { ...base.atmosphere, density: 1.0 },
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

/** Clears depth to reversed-Z 0.25 (opaque foreground terrain). */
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

describe('TangentHaloPass (WebGPU, ?flags=tangent-halo)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders low-sun gull-wing upper tangent arc & high-sun circumscribed oval on open rings and strictly through Option B windows (exact 0 on land strips, end-caps & foreground depth), fast-skips option-a/vacuum/night/away, and freezes 0-byte under reducedMotion', async () => {
    const openRing = openRingSpec(1.0);
    const optB6 = islandThreeRing(6);
    const optB3 = islandThreeRing(3);
    const optA = islandThreeRing(1);
    const view = new FakeView();

    // Sun at `sunElevRad = 0.14 rad (8°), sunAzimuthRad = 0`.
    // The 22° (`0.384 rad`) upper tangent cusp sits right at `pitch = 0.14 + 0.384 = 0.524 rad (30° = PI/6)`!
    // That hits BOTH open-ring upper sky AND Option B Window Strip 0 dead-center from `s = C/12`!
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 6,
        fovRad: 0.45,
        timeS: 43_200,
      },
      true,
    );

    const pass = createTangentHaloPass();
    pass.setDebugOverride({ sunElevRad: 0.14, sunAzimuthRad: 0, sunVisible: 0.95, timeS: 10 });

    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'tangent-halo', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(openRing);
    await renderer.start();

    // 1. Low-sun gull-wing upper tangent arc (`circumMorph == 0`) on open ring
    const lowFrame = await captureFrame(renderer);
    const lowStats = sumFrame(lowFrame.rgba);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('open-ring');
    expect(pass.lastCircumMorph).toBe(0);
    expect(lowStats.lit).toBeGreaterThan(800);

    // 2. High-sun circumscribed oval (`sunElevRad = 0.72 rad`, `circumMorph == 1`):
    //    Look 22° BELOW the high sun (`pitch = 0.72 - 0.384 = 0.336 rad`):
    //    - At low sun (`0.14`), nothing appears below the sun; at high sun (`0.72`), the lower arc of the circumscribed oval lights up!
    view.set(
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: 0, pitch: 0.336, fovRad: 0.4, timeS: 43_200 },
      true,
    );
    pass.setDebugOverride({ sunElevRad: 0.72, sunAzimuthRad: 0, sunVisible: 0.95, timeS: 10 });
    const highLowerFrame = await captureFrame(renderer);
    expect(pass.lastCircumMorph).toBe(1);
    expect(sumFrame(highLowerFrame.rgba).lit).toBeGreaterThan(600);

    // 3. Option B cylinder through Window Strip 0 (`pitch = 30°`, `sunElevRad = 0.14`, `bands = 6` vs odd `3` byte-identical)
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 6,
        fovRad: 0.3,
        timeS: 43_200,
      },
      true,
    );
    pass.setDebugOverride({ sunElevRad: 0.14, sunAzimuthRad: 0, sunVisible: 0.95, timeS: 10 });
    renderer.setRing(optB6);
    const winB6 = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('oneill-option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(sumFrame(winB6.rgba).lit).toBeGreaterThan(500);

    renderer.setRing(optB3);
    const winB3 = await captureFrame(renderer);
    expect(pass.lastBandPairs).toBe(3);
    expect(maxByteDiff(winB6.rgba, winB3.rgba)).toBe(0);

    // 4. Option B opposite Land Strip 1 (`pitch = 60°`, `sunElevRad = 0.66` so cusp sits at 60° on Land Strip 1) -> exact 0 px!
    renderer.setRing(optB6);
    pass.setDebugOverride({ sunElevRad: 0.66, sunAzimuthRad: 0, sunVisible: 0.95, timeS: 10 });
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 3,
        fovRad: 0.25,
        timeS: 43_200,
      },
      true,
    );
    const landFrame = await captureFrame(renderer);
    expect(sumFrame(landFrame.rgba).total).toBe(0);

    // 5. Option B End-Cap disc (`u = +8 km, yaw = PI/2`, sun aligned along +u) -> exact 0 px!
    const hubPitch = Math.atan2(optB6.radiusM - 40, optB6.widthM * 0.5 - 8_000);
    pass.setDebugOverride({
      sunElevRad: Math.max(0.05, hubPitch - 0.384 + 0.384),
      sunAzimuthRad: Math.PI / 2,
      sunVisible: 0.95,
      timeS: 10,
    });
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 8_000,
        h: 40,
        yaw: Math.PI / 2,
        pitch: hubPitch,
        fovRad: 0.22,
        timeS: 43_200,
      },
      true,
    );
    const capFrame = await captureFrame(renderer);
    expect(sumFrame(capFrame.rgba).total).toBe(0);

    // 6. reducedMotion exact 0-byte freeze across +400 s
    renderer.setRing(openRing);
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 6,
        fovRad: 0.45,
        timeS: 43_200,
      },
      true,
    );
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: 0.14, sunAzimuthRad: 0, sunVisible: 0.95, timeS: 10 });
    const rm1 = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: 0.14, sunAzimuthRad: 0, sunVisible: 0.95, timeS: 410 });
    const rm2 = await captureFrame(renderer);
    expect(maxByteDiff(rm1.rgba, rm2.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 7. Strict 0-draw skips: Option A, vacuum, night, away
    renderer.setRing(optA);
    const optAFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('option-a');
    expect(sumFrame(optAFrame.rgba).total).toBe(0);

    renderer.setRing(openRingSpec(0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumFrame(vacFrame.rgba).total).toBe(0);

    renderer.setRing(openRing);
    pass.setDebugOverride({ sunElevRad: -0.1, sunAzimuthRad: 0, sunVisible: 0, timeS: 0 });
    const nightFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
    expect(sumFrame(nightFrame.rgba).total).toBe(0);

    pass.setDebugOverride({ sunElevRad: 0.14, sunAzimuthRad: 0, sunVisible: 0.95, timeS: 10 });
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: Math.PI,
        pitch: 0.2,
        fovRad: 0.45,
        timeS: 43_200,
      },
      true,
    );
    const awayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away');
    expect(sumFrame(awayFrame.rgba).total).toBe(0);

    // 8. Reversed-Z foreground terrain occlusion (`depth = 0.25`) -> exact 0 bleed
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 6,
        fovRad: 0.45,
        timeS: 43_200,
      },
      true,
    );
    const occPass = createTangentHaloPass();
    occPass.setDebugOverride({ sunElevRad: 0.14, sunAzimuthRad: 0, sunVisible: 0.95, timeS: 10 });
    const occRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'tangent-halo', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(openRing);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumFrame(occFrame.rgba).total).toBe(0);

    // Reversed-Z HW Early-Z (`greater-equal` on `ro-depth`, `TH_HW_DEPTH = 1`):
    // unoccluded sky (`depth = 0.0`) still renders active tangent halo, while foreground occluder (`depth = 0.25`) culls it to exact 0.
    const wrapRoDepth = (inner: TangentHaloPass): RenderPass => ({
      name: inner.name,
      order: inner.order,
      init: (device) => inner.init(device),
      setRing: (ring) => inner.setRing(ring),
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        try {
          inner.encode({
            ...ctx,
            sharedColorPass: { encoder: rp, hasDepth: true, hasReadOnlyDepth: true },
          } as unknown as Parameters<TangentHaloPass['encode']>[0]);
        } finally {
          rp.end();
        }
      },
      destroy: () => inner.destroy(),
    });

    const roView = new FakeView();
    roView.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: Math.PI / 6,
        fovRad: 0.45,
        timeS: 43_200,
      },
      true,
    );
    const roSkyInner = createTangentHaloPass();
    roSkyInner.setDebugOverride({
      sunElevRad: 0.14,
      sunAzimuthRad: 0,
      sunVisible: 0.95,
      timeS: 10,
    });
    const roSkyRenderer = new Renderer({
      size: { width: 192, height: 128 },
      view: roView,
      flags: new Set([flag]),
      passes: [{ id: 'tangent-halo', module: { default: () => wrapRoDepth(roSkyInner), flag } }],
      quality: 'high',
    });
    renderers.push(roSkyRenderer);
    roSkyRenderer.setRing(openRingSpec(1.0));
    await roSkyRenderer.start();
    const roSkyFrame = await captureFrame(roSkyRenderer);
    expect(roSkyInner.lastCoalesced).toBe(true);
    expect(roSkyInner.lastDrawCalls).toBe(1);
    expect(sumFrame(roSkyFrame.rgba).lit).toBeGreaterThan(800);

    const roOccInner = createTangentHaloPass();
    roOccInner.setDebugOverride({
      sunElevRad: 0.14,
      sunAzimuthRad: 0,
      sunVisible: 0.95,
      timeS: 10,
    });
    const roOccRenderer = new Renderer({
      size: { width: 192, height: 128 },
      view: roView,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'tangent-halo', module: { default: () => wrapRoDepth(roOccInner), flag } },
      ],
      quality: 'high',
    });
    renderers.push(roOccRenderer);
    roOccRenderer.setRing(openRingSpec(1.0));
    await roOccRenderer.start();
    const roOccFrame = await captureFrame(roOccRenderer);
    expect(roOccInner.lastCoalesced).toBe(true);
    expect(roOccInner.lastDrawCalls).toBe(1);
    expect(sumFrame(roOccFrame.rgba).total).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = openRingSpec(1.0);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: Math.PI / 6, fovRad: 1.05, timeS: 43_200 },
      true,
    );

    const pass: TangentHaloPass = createTangentHaloPass();
    pass.setDebugOverride({ sunElevRad: 0.14, sunAzimuthRad: 0, sunVisible: 0.95, timeS: 10 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'tangent-halo', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    const warmups = isSoftware ? 1 : 4;
    for (let i = 0; i < warmups; i++) {
      renderer.frame();
    }
    const batchFrames = isSoftware ? 1 : 16;
    const sample = await measureBudget(
      () => {
        for (let i = 0; i < batchFrames; i++) {
          renderer.frame();
        }
      },
      isSoftware ? { rounds: 2, warmups: 1, pauseMs: 1 } : undefined,
    );
    await renderer.device?.queue.onSubmittedWorkDone();
    const perFrameMs = sample.normalisedMs / batchFrames;
    const rawPerFrameMs = sample.ms / batchFrames;

    console.info(
      `[tangent-halo] 1080p high frame encode+submit: raw=${rawPerFrameMs.toFixed(4)} ms/frame, normalised=${perFrameMs.toFixed(4)} ms/frame (factor=${sample.runnerFactor.toFixed(2)}), f16=${pass.usingF16}, software=${isSoftware}`,
    );
    // Real Metal 3 budget: <= 0.2 ms; CI cap 10x = 2.0 ms (25 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(perFrameMs).toBeLessThan(isSoftware ? 25.0 : 2.0);
  });
});
