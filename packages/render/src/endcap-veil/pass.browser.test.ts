// Real WebGPU Chromium tests for `?flags=endcap-veil`
// (O'Neill Cylinder Long-Axis End-Cap Atmospheric Depth Veil & Axial-Hub Sunlight Halo).
import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createEndcapVeilPass, type EndcapVeilPass, flag } from './pass.ts';

function islandThreeRing(bands: 1 | 3 | 6, atmosDensity = 1.0): RingSpec {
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
    atmosphere: { ...base.atmosphere, density: atmosDensity },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function sumFrame(
  rgba: Uint8Array,
  width: number,
  height: number,
): {
  r: number;
  g: number;
  b: number;
  total: number;
  lit: number;
  centerR: number;
  centerG: number;
  centerB: number;
  rimB: number;
} {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  const rimY = Math.floor(height * 0.78);
  let centerR = 0;
  let centerG = 0;
  let centerB = 0;
  let rimB = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const pr = rgba[i] ?? 0;
      const pg = rgba[i + 1] ?? 0;
      const pb = rgba[i + 2] ?? 0;
      r += pr;
      g += pg;
      b += pb;
      if (pr + pg + pb > 4) lit++;
      if (x === cx && y === cy) {
        centerR = pr;
        centerG = pg;
        centerB = pb;
      }
      if (x === cx && y === rimY) {
        rimB = pb;
      }
    }
  }
  return { r, g, b, total: r + g + b, lit, centerR, centerG, centerB, rimB };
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

describe('EndcapVeilPass (WebGPU, ?flags=endcap-veil)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders cerulean-gold veil & axial-hub halo strictly on end-cap sky for Option A & B, emits exact 0 on barrel wall and opaque terrain, fast-skips open/vacuum/night, and freezes 0-byte under reducedMotion', async () => {
    const optA = islandThreeRing(1);
    const optB = islandThreeRing(6);
    const optB3 = islandThreeRing(3);
    const view = new FakeView();
    // Aim camera directly at the central axial hub of the +W/2 end-cap:
    // From `(u = 0, h = 50)`, cap center sits at `(0, +16000, +3150)`.
    const hubPitch = Math.atan2(optA.radiusM - 50, optA.widthM * 0.5);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50,
        yaw: Math.PI / 2,
        pitch: hubPitch,
        fovRad: 0.55,
        timeS: 43_200,
      },
      true,
    );

    const pass = createEndcapVeilPass();
    pass.setDebugOverride({ daylight: 0.9, strength: 1.0, timeS: 43_200 });
    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'endcap-veil', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(optA);
    await renderer.start();

    // 1. Option A cylinder looking at +W/2 end-cap hub -> luminous warm axial hub + cerulean rim veil
    const capA = await captureFrame(renderer);
    const statsA = sumFrame(capA.rgba, 192, 128);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('option-a');
    expect(statsA.lit).toBeGreaterThan(2_000);
    // Warm ivory-gold axial hub at screen center (R >= G > B)
    expect(statsA.centerR).toBeGreaterThan(40);
    expect(statsA.centerR).toBeGreaterThanOrEqual(statsA.centerG);
    expect(statsA.centerG).toBeGreaterThan(statsA.centerB);
    // Outer end-cap rim carries cool cerulean atmospheric depth veil
    expect(statsA.rimB).toBeGreaterThan(20);

    // 2. Option B banded cylinder (even 6 & odd 3 bands) renders cleanly and byte-identically
    renderer.setRing(optB);
    const capB6 = await captureFrame(renderer);
    const statsB6 = sumFrame(capB6.rgba, 192, 128);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(statsB6.lit).toBeGreaterThan(2_000);

    renderer.setRing(optB3);
    const capB3 = await captureFrame(renderer);
    expect(pass.lastBandPairs).toBe(3);
    expect(maxByteDiff(capB6.rgba, capB3.rgba)).toBe(0);

    // 3. Looking straight spinward along the cylinder barrel wall (`yaw = 0, pitch = 45°`) -> away-from-endcap 0-draw & exact 0 px
    renderer.setRing(optA);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50,
        yaw: 0,
        pitch: Math.PI / 4,
        fovRad: 0.55,
        timeS: 43_200,
      },
      true,
    );
    const barrelFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away-from-endcap');
    expect(sumFrame(barrelFrame.rgba, 192, 128).total).toBe(0);

    // 4. Partial diagonal edge view: barrel pixels stay exact 0 while end-cap pixels light up
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50,
        yaw: Math.PI / 2 - 0.28,
        pitch: hubPitch,
        fovRad: 0.85,
        timeS: 43_200,
      },
      true,
    );
    const edgeFrame = await captureFrame(renderer);
    const edgeStats = sumFrame(edgeFrame.rgba, 192, 128);
    expect(pass.lastDrawCalls).toBe(1);
    expect(edgeStats.lit).toBeGreaterThan(100);
    expect(edgeStats.lit).toBeLessThan(192 * 128);

    // 5. reducedMotion exact 0-byte freeze across +420 s
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50,
        yaw: Math.PI / 2,
        pitch: hubPitch,
        fovRad: 0.55,
        timeS: 10,
      },
      true,
    );
    pass.setReducedMotion(true);
    pass.setDebugOverride({ daylight: 0.9, strength: 1.0, timeS: 10 });
    const rm1 = await captureFrame(renderer);
    pass.setDebugOverride({ daylight: 0.9, strength: 1.0, timeS: 430 });
    const rm2 = await captureFrame(renderer);
    expect(maxByteDiff(rm1.rgba, rm2.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 6. Strict 0-draw skips: open ring, vacuum cylinder, deep night
    renderer.setRing(debugRing());
    const openFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('open-ring');
    expect(sumFrame(openFrame.rgba, 192, 128).total).toBe(0);

    renderer.setRing(islandThreeRing(1, 0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumFrame(vacFrame.rgba, 192, 128).total).toBe(0);

    renderer.setRing(optA);
    pass.setDebugOverride({ daylight: 0, strength: 1.0, timeS: 0 });
    const nightFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
    expect(sumFrame(nightFrame.rgba, 192, 128).total).toBe(0);

    // 7. Reversed-Z foreground terrain occlusion (`depth = 0.25`) -> exact 0 bleed
    const occPass = createEndcapVeilPass();
    occPass.setDebugOverride({ daylight: 0.9, strength: 1.0, timeS: 43_200 });
    const occRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'endcap-veil', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(optA);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumFrame(occFrame.rgba, 128, 96).total).toBe(0);

    // 8. Coalesced hasReadOnlyDepth: true Early-Z (`EV_HW_DEPTH=1`, `greater-equal`): 0 leak on occluded terrain + sky parity
    const wrapRoDepth = (inner: EndcapVeilPass): RenderPass => ({
      name: 'test-ro-host-wrap',
      order: 375,
      async init(gpu) {
        await inner.init(gpu);
      },
      setRing(rSpec) {
        inner.setRing(rSpec);
      },
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        try {
          inner.encode({
            ...ctx,
            sharedColorPass: { encoder: rp, hasDepth: true, hasReadOnlyDepth: true },
          } as unknown as typeof ctx);
        } finally {
          rp.end();
        }
      },
      destroy() {
        inner.destroy();
      },
    });
    const roOccPass = createEndcapVeilPass();
    roOccPass.setDebugOverride({ daylight: 0.9, strength: 1.0, timeS: 43_200 });
    const roOccRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'endcap-veil', module: { default: () => wrapRoDepth(roOccPass), flag } },
      ],
      quality: 'high',
    });
    renderers.push(roOccRenderer);
    roOccRenderer.setRing(optA);
    await roOccRenderer.start();
    const roOccFrame = await captureFrame(roOccRenderer);
    expect(roOccPass.lastCoalesced).toBe(true);
    expect(roOccPass.lastDrawCalls).toBe(1);
    expect(sumFrame(roOccFrame.rgba, 128, 96).total).toBe(0);

    const roSkyPass = createEndcapVeilPass();
    roSkyPass.setDebugOverride({ daylight: 0.9, strength: 1.0, timeS: 43_200 });
    const roSkyRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'endcap-veil', module: { default: () => wrapRoDepth(roSkyPass), flag } }],
      quality: 'high',
    });
    renderers.push(roSkyRenderer);
    roSkyRenderer.setRing(optA);
    await roSkyRenderer.start();
    const roSkyFrame = await captureFrame(roSkyRenderer);
    expect(roSkyPass.lastCoalesced).toBe(true);
    expect(roSkyPass.lastDrawCalls).toBe(1);
    expect(sumFrame(roSkyFrame.rgba, 128, 96).lit).toBeGreaterThan(80);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = islandThreeRing(6);
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50,
        yaw: Math.PI / 2,
        pitch: Math.atan2(ring.radiusM - 50, ring.widthM * 0.5),
        fovRad: 1.05,
        timeS: 43_200,
      },
      true,
    );

    const pass: EndcapVeilPass = createEndcapVeilPass();
    pass.setDebugOverride({ daylight: 0.9, strength: 1.0, timeS: 43_200 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'endcap-veil', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    renderer.frame();
    const budget = await measureBudget(
      () => {
        renderer.frame();
      },
      { rounds: 10, warmups: 4, pauseMs: 5 },
    );

    console.info(
      `[endcap-veil] 1080p high CPU encode: normalised=${budget.normalisedMs.toFixed(4)} ms, f16=${pass.usingF16}, software=${isSoftware}`,
    );
    // Real Metal 3 budget: < 0.05 ms; CI cap 10x = 0.5 ms (25 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(budget.normalisedMs).toBeLessThan(isSoftware ? 25.0 : 0.5);
  });
});
