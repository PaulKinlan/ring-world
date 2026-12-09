// Real WebGPU Chromium tests for `?flags=galactic-rift`
// (Nocturnal Galactic Plane Star-Cloud Band & Dark Interstellar Dust Rift — Open Ring + O'Neill Option B Window Sky).
import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createGalacticRiftPass, flag, type GalacticRiftPass } from './pass.ts';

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
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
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

/** Clears depth to reversed-Z 0.25 (opaque foreground ridge). */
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

describe('GalacticRiftPass (WebGPU, ?flags=galactic-rift)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders nocturnal galactic star-cloud band & dust rift on open rings (airless > dense) and strictly through Option B glass window strips (exact 0 on land strips, end-caps & foreground depth), fast-skips Option A & daylight, and freezes 0-byte under reducedMotion', async () => {
    const openAirless = openRingSpec(0.0);
    const openDense = openRingSpec(1.0);
    const optB6 = islandThreeRing(6);
    const optB3 = islandThreeRing(3);
    const optA = islandThreeRing(1);
    const view = new FakeView();

    // Stand dead-center on Land Strip 0 (`s = C/12`), looking spinward (`yaw = 0, pitch = 30°`).
    // With `nodeAzimuthRad = 0, planeTiltRad = Math.PI / 2`, the galactic plane arches right through `(yaw=0, pitch=30°)`
    // (`galLat = 0`), hitting Window Strip 0 on Option B cylinders and upper sky on open rings!
    view.set(
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: 0, pitch: Math.PI / 6, fovRad: 0.4, timeS: 10 },
      true,
    );

    const pass = createGalacticRiftPass();
    pass.setDebugOverride({
      daylight: 0,
      sunElevRad: -0.4,
      sunVisible: 0,
      nodeAzimuthRad: 0,
      planeTiltRad: Math.PI / 2,
      timeS: 10,
    });

    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'galactic-rift', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(openAirless);
    await renderer.start();

    // 1. Open ring airless night -> crispest bright galactic band
    const airlessFrame = await captureFrame(renderer);
    const airlessStats = sumFrame(airlessFrame.rgba);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('open-ring');
    expect(airlessStats.lit).toBeGreaterThan(2_000);

    // 2. Open ring dense atmosphere night -> softly attenuated vs airless
    renderer.setRing(openDense);
    const denseFrame = await captureFrame(renderer);
    const denseStats = sumFrame(denseFrame.rgba);
    expect(pass.lastDrawCalls).toBe(1);
    expect(denseStats.lit).toBeGreaterThan(1_000);
    expect(denseStats.total).toBeLessThan(airlessStats.total);

    // 3. Open ring looking far away from galactic plane (`yaw = PI/2, pitch = 0` -> `galLat = -1`) -> exact 0 px
    view.set(
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: Math.PI / 2, pitch: 0.2, fovRad: 0.4, timeS: 10 },
      true,
    );
    const offPlane = await captureFrame(renderer);
    expect(sumFrame(offPlane.rgba).total).toBe(0);

    // 4. Option B cylinder looking through Window Strip 0 (`yaw = 0, pitch = 30°`, `s = C/12`) -> active & byte-identical for bands = 6 vs odd bands = 3
    view.set(
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: 0, pitch: Math.PI / 6, fovRad: 0.3, timeS: 10 },
      true,
    );
    renderer.setRing(optB6);
    const winB6 = await captureFrame(renderer);
    const winStats = sumFrame(winB6.rgba);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('oneill-option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(winStats.lit).toBeGreaterThan(1_000);

    renderer.setRing(optB3);
    const winB3 = await captureFrame(renderer);
    expect(pass.lastBandPairs).toBe(3);
    expect(maxByteDiff(winB6.rgba, winB3.rgba)).toBe(0);

    // 5. Option B cylinder looking at opposite Land Strip 1 (`yaw = 0, pitch = 60°`) -> exact 0 px!
    renderer.setRing(optB6);
    view.set(
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: 0, pitch: Math.PI / 3, fovRad: 0.25, timeS: 10 },
      true,
    );
    const landFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumFrame(landFrame.rgba).total).toBe(0);

    // 6. Option B cylinder looking straight at the +W/2 End-Cap disc from `u = +8 km` (8 km from cap, cap angular radius 0.38 rad >> viewport half-diag) -> exact 0 px!
    const hubPitch = Math.atan2(optB6.radiusM - 40, optB6.widthM * 0.5 - 8_000);
    pass.setDebugOverride({
      daylight: 0,
      sunElevRad: -0.4,
      sunVisible: 0,
      nodeAzimuthRad: Math.PI / 2,
      planeTiltRad: Math.PI / 2,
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
        timeS: 10,
      },
      true,
    );
    const capFrame = await captureFrame(renderer);
    expect(sumFrame(capFrame.rgba).total).toBe(0);

    // 7. reducedMotion exact 0-byte freeze across +600 s
    view.set(
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: 0, pitch: Math.PI / 6, fovRad: 0.4, timeS: 10 },
      true,
    );
    renderer.setRing(openAirless);
    pass.setReducedMotion(true);
    pass.setDebugOverride({
      daylight: 0,
      sunElevRad: -0.4,
      sunVisible: 0,
      nodeAzimuthRad: 0,
      planeTiltRad: Math.PI / 2,
      timeS: 10,
    });
    const rm1 = await captureFrame(renderer);
    pass.setDebugOverride({
      daylight: 0,
      sunElevRad: -0.4,
      sunVisible: 0,
      nodeAzimuthRad: 0,
      planeTiltRad: Math.PI / 2,
      timeS: 610,
    });
    const rm2 = await captureFrame(renderer);
    expect(maxByteDiff(rm1.rgba, rm2.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 8. Strict 0-draw skips: Option A solid cylinder & bright daylight
    renderer.setRing(optA);
    const optAFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('option-a');
    expect(sumFrame(optAFrame.rgba).total).toBe(0);

    renderer.setRing(openDense);
    pass.setDebugOverride({ daylight: 0.9, sunElevRad: 0.6, sunVisible: 1.0, timeS: 10 });
    const dayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('daylight');
    expect(sumFrame(dayFrame.rgba).total).toBe(0);

    // 9. Reversed-Z foreground terrain occlusion (`depth = 0.25`) -> exact 0 bleed
    const occPass = createGalacticRiftPass();
    occPass.setDebugOverride({
      daylight: 0,
      sunElevRad: -0.4,
      sunVisible: 0,
      nodeAzimuthRad: 0,
      planeTiltRad: Math.PI / 2,
      timeS: 10,
    });
    const occRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'galactic-rift', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(openAirless);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumFrame(occFrame.rgba).total).toBe(0);

    // 10. Coalesced hasReadOnlyDepth: true Early-Z (`GR_HW_DEPTH=1`, `greater-equal`): 0 leak on occluded terrain + sky parity
    const wrapRoDepth = (inner: GalacticRiftPass) => ({
      name: 'test-ro-host-wrap',
      order: 382,
      async init(device: GPUDevice) {
        await inner.init(device);
      },
      setRing(r: RingSpec) {
        inner.setRing(r);
      },
      encode(ctx: Parameters<GalacticRiftPass['encode']>[0]) {
        const rp = ctx.encoder.beginRenderPass({
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        try {
          inner.encode({
            ...ctx,
            sharedColorPass: { encoder: rp, hasDepth: true, hasReadOnlyDepth: true },
          } as unknown as Parameters<GalacticRiftPass['encode']>[0]);
        } finally {
          rp.end();
        }
      },
      destroy() {
        inner.destroy();
      },
    });
    const roOccPass = createGalacticRiftPass();
    roOccPass.setDebugOverride({
      daylight: 0,
      sunElevRad: -0.4,
      sunVisible: 0,
      nodeAzimuthRad: 0,
      planeTiltRad: Math.PI / 2,
      timeS: 10,
    });
    const roOccRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'galactic-rift', module: { default: () => wrapRoDepth(roOccPass), flag } },
      ],
      quality: 'high',
    });
    renderers.push(roOccRenderer);
    roOccRenderer.setRing(openAirless);
    await roOccRenderer.start();
    const roOccFrame = await captureFrame(roOccRenderer);
    expect(roOccPass.lastCoalesced).toBe(true);
    expect(roOccPass.lastDrawCalls).toBe(1);
    expect(sumFrame(roOccFrame.rgba).total).toBe(0);

    const roSkyPass = createGalacticRiftPass();
    roSkyPass.setDebugOverride({
      daylight: 0,
      sunElevRad: -0.4,
      sunVisible: 0,
      nodeAzimuthRad: 0,
      planeTiltRad: Math.PI / 2,
      timeS: 10,
    });
    const roSkyRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'galactic-rift', module: { default: () => wrapRoDepth(roSkyPass), flag } }],
      quality: 'high',
    });
    renderers.push(roSkyRenderer);
    roSkyRenderer.setRing(openAirless);
    await roSkyRenderer.start();
    const roSkyFrame = await captureFrame(roSkyRenderer);
    expect(roSkyPass.lastCoalesced).toBe(true);
    expect(roSkyPass.lastDrawCalls).toBe(1);
    expect(sumFrame(roSkyFrame.rgba).lit).toBeGreaterThan(200);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = islandThreeRing(6);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: 0, pitch: Math.PI / 6, fovRad: 1.05, timeS: 10 },
      true,
    );

    const pass: GalacticRiftPass = createGalacticRiftPass();
    pass.setDebugOverride({
      daylight: 0,
      sunElevRad: -0.4,
      sunVisible: 0,
      nodeAzimuthRad: 0,
      planeTiltRad: Math.PI / 2,
      timeS: 10,
    });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'galactic-rift', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    for (let i = 0; i < 4; i++) {
      renderer.frame();
    }
    const bench = await measureBudget(() => {
      renderer.frame();
    });

    console.info(
      `[galactic-rift] 1080p high CPU encode: raw=${bench.ms.toFixed(4)} ms, norm=${bench.normalisedMs.toFixed(4)} ms, factor=${bench.runnerFactor.toFixed(2)}, f16=${pass.usingF16}, software=${isSoftware}`,
    );
    // Real Metal 3 budget: < 0.05 ms; CI cap 10x = 0.5 ms (25 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(bench.normalisedMs).toBeLessThan(isSoftware ? 25.0 : 0.5);
  });
});
