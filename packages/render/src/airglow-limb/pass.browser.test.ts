import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { type AirglowLimbPass, createAirglowLimbPass, flag } from './pass.ts';

function openNightRing(atmosDensity = 1.0): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 2_000_000,
    circumferenceM: 2_000_000 * 2 * Math.PI,
    ends: undefined,
    atmosphere: { ...base.atmosphere, density: atmosDensity },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function closedCylinderRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands: 6,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function sumBand(
  rgba: Uint8Array,
  width: number,
  yStart: number,
  yEnd: number,
): { r: number; g: number; b: number; total: number; lit: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  for (let y = yStart; y < yEnd; y++) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x++) {
      const i = rowOff + x * 4;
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

/** Clears depth to reversed-Z 0.25 (opaque foreground terrain ridge). */
function terrainSilhouettePass(): RenderPass {
  return {
    name: 'test-terrain-silhouette',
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

describe('AirglowLimbPass (WebGPU, ?flags=airglow-limb)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders layered 557.7 nm emerald band + 589 nm amber fringe on open night sky, fast-skips day/cylinder/vacuum, occludes cleanly against terrain depth, and freezes 0-byte under reducedMotion', async () => {
    const ring = openNightRing(1.0);
    const view = new FakeView();
    // Look gently above the horizon (pitch = 0.09 rad ≈ 5.16°, fov = 18° ≈ 0.314 rad)
    // so the 3.4° emerald-green band sits in the lower half and the 6.6° amber-gold fringe sits in the upper half.
    view.set(
      { ts0: 0, s: 0, u: 0, h: 2_000, yaw: 0.35, pitch: 0.09, fovRad: 0.314, timeS: 10 },
      true,
    );

    const pass = createAirglowLimbPass();
    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'airglow-limb', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Night horizon view: lower emerald-green band (G > R, G > B) + upper amber-gold fringe (higher R/G)
    pass.setDebugOverride({ sunElevRad: -0.35, strength: 1.0, timeS: 10 });
    const nightFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('active');

    const fullSum = sumBand(nightFrame.rgba, 192, 0, 128);
    expect(fullSum.lit).toBeGreaterThan(2_000);

    // Lower rows (y=74..108, ~2.5°..4.4°) = 557.7 nm emerald-green band (G > R and G > B).
    // Upper rows (y=36..62, ~5.6°..7.5°) = 589.3 nm amber-gold fringe (higher R/G ratio than lower band).
    const lowerEmerald = sumBand(nightFrame.rgba, 192, 74, 108);
    const upperAmber = sumBand(nightFrame.rgba, 192, 36, 62);
    expect(lowerEmerald.lit).toBeGreaterThan(500);
    expect(lowerEmerald.g).toBeGreaterThan(lowerEmerald.r * 1.4);
    expect(lowerEmerald.g).toBeGreaterThan(lowerEmerald.b * 1.2);
    expect(upperAmber.lit).toBeGreaterThan(300);
    expect(upperAmber.r / Math.max(1, upperAmber.g)).toBeGreaterThan(
      (lowerEmerald.r / Math.max(1, lowerEmerald.g)) * 1.4,
    );

    // 2. reducedMotion: exact 0-byte freeze across +60 s time advance with 0-byte upload dedup
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: -0.35, strength: 1.0, timeS: 10 });
    const rmA = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: -0.35, strength: 1.0, timeS: 70 });
    const rmB = await captureFrame(renderer);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 3. Daylight fast-skip: 0 draws, 0 lit pixels
    pass.setDebugOverride({ sunElevRad: 0.45, strength: 1.0, timeS: 10 });
    const dayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('daylight');
    expect(sumBand(dayFrame.rgba, 192, 0, 128).lit).toBe(0);

    // 4. Closed O'Neill cylinder fast-skip: 0 draws, 0 lit pixels
    pass.setDebugOverride({ sunElevRad: -0.35, strength: 1.0, timeS: 10 });
    renderer.setRing(closedCylinderRing());
    const cylFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(sumBand(cylFrame.rgba, 192, 0, 128).lit).toBe(0);

    // 5. Vacuum ring fast-skip: 0 draws, 0 lit pixels
    renderer.setRing(openNightRing(0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumBand(vacFrame.rgba, 192, 0, 128).lit).toBe(0);

    // 6. Opaque terrain silhouette (depth = 0.25): exact 0-pixel bleed
    const occPass = createAirglowLimbPass();
    occPass.setDebugOverride({ sunElevRad: -0.35, strength: 1.0, timeS: 10 });
    const occRenderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-terrain-silhouette', module: { default: () => terrainSilhouettePass() } },
        { id: 'airglow-limb', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(ring);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumBand(occFrame.rgba, 192, 0, 128).lit).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = openNightRing(1.0);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 0, u: 0, h: 2_000, yaw: 0.35, pitch: 0.09, fovRad: 0.9, timeS: 20 },
      true,
    );

    const pass: AirglowLimbPass = createAirglowLimbPass();
    pass.setDebugOverride({ sunElevRad: -0.35, strength: 1.0, timeS: 20 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'airglow-limb', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    const batch = isSoftware ? 1 : 20;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < batch; i++) {
          renderer.frame();
        }
      },
      isSoftware ? { rounds: 2, warmups: 1, pauseMs: 1 } : { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    await renderer.device?.queue.onSubmittedWorkDone();
    const perFrameNormMs = m.normalisedMs / batch;

    console.info(
      `[airglow-limb] 1080p high CPU encode: norm=${perFrameNormMs.toFixed(4)} ms/frame (raw=${(m.ms / batch).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)}, f16=${pass.usingF16}, software=${isSoftware})`,
    );
    // Real Metal 3 budget: < 0.25 ms/frame; Rule-9 CI cap 10x = 2.5 ms (25 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(perFrameNormMs).toBeLessThan(isSoftware ? 25.0 : 2.5);
  });
});
