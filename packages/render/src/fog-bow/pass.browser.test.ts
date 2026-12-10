import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createFogBowPass, type FogBowPass, flag } from './pass.ts';

function openDayRing(atmosDensity = 1.0): RingSpec {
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

/** Clears depth to a fixed reversed-Z value (e.g., 0.0004 => ~625 m distant cloud deck, 0.5 => ~0.5 m foreground). */
function fixedDepthPass(depthValue: number): RenderPass {
  return {
    name: 'test-fixed-depth',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: depthValue,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

function sumFrame(rgba: Uint8Array): { r: number; g: number; b: number; lit: number } {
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
  return { r, g, b, lit };
}

function analyzeFogBowRings(
  rgba: Uint8Array,
  width: number,
  height: number,
  fovRad: number,
): {
  innerCyan: { r: number; g: number; b: number; n: number };
  primaryWhite: { r: number; g: number; b: number; n: number };
  outerGold: { r: number; g: number; b: number; n: number };
} {
  const tanHalfY = Math.tan(fovRad * 0.5);
  const tanHalfX = tanHalfY * (width / height);
  const innerCyan = { r: 0, g: 0, b: 0, n: 0 };
  const primaryWhite = { r: 0, g: 0, b: 0, n: 0 };
  const outerGold = { r: 0, g: 0, b: 0, n: 0 };

  for (let y = 0; y < height; y++) {
    const ndcY = 1 - ((y + 0.5) / height) * 2;
    const dy = ndcY * tanHalfY;
    for (let x = 0; x < width; x++) {
      const ndcX = ((x + 0.5) / width) * 2 - 1;
      const dx = ndcX * tanHalfX;
      // Camera looks directly at anti-solar point (ndc = 0,0 => theta = 0)
      const thetaDeg = (Math.atan(Math.hypot(dx, dy)) * 180) / Math.PI;
      const i = (y * width + x) * 4;
      const r = rgba[i] ?? 0;
      const g = rgba[i + 1] ?? 0;
      const b = rgba[i + 2] ?? 0;
      if (thetaDeg >= 31.5 && thetaDeg <= 34.5) {
        innerCyan.r += r;
        innerCyan.g += g;
        innerCyan.b += b;
        innerCyan.n++;
      } else if (thetaDeg >= 36.2 && thetaDeg <= 38.8) {
        primaryWhite.r += r;
        primaryWhite.g += g;
        primaryWhite.b += b;
        primaryWhite.n++;
      } else if (thetaDeg >= 39.8 && thetaDeg <= 42.2) {
        outerGold.r += r;
        outerGold.g += g;
        outerGold.b += b;
        outerGold.n++;
      }
    }
  }
  return { innerCyan, primaryWhite, outerGold };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

describe('FogBowPass (WebGPU, ?flags=fog-bow)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('projects pearlescent-white 38° cloudbow with pale-gold outer rim & pale-cyan inner ring strictly onto distant depth (>80 m), emits 0 on empty sky & near foreground, fast-skips low-altitude/night/away/vacuum, and freezes 0-byte under reducedMotion', async () => {
    const ring = openDayRing(1.0);
    const view = new FakeView();
    const fovRad = 1.55;
    // Camera at h = 500 m looking directly toward the anti-solar point (sunElev = +0.55, sunAz = 0 => antiSun at yaw = pi, pitch = -0.55)
    view.set({ ts0: 0, s: 0, u: 0, h: 500, yaw: Math.PI, pitch: -0.55, fovRad, timeS: 10 }, true);

    // 1. Distant cloud-deck / valley depth (`depth = 0.0004` => ~625 m > 80 m)
    const pass = createFogBowPass();
    pass.setDebugOverride({ sunElevRad: 0.55, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-distant-deck', module: { default: () => fixedDepthPass(0.0004) } },
        { id: 'fog-bow', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const bowFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('active');
    const totalStats = sumFrame(bowFrame.rgba);
    expect(totalStats.lit).toBeGreaterThan(2_000);

    const rings = analyzeFogBowRings(bowFrame.rgba, 192, 128, fovRad);
    // Primary arch is bright and near-neutral pearlescent white
    expect(rings.primaryWhite.r / Math.max(1, rings.primaryWhite.n)).toBeGreaterThan(45);
    expect(rings.primaryWhite.g / Math.max(1, rings.primaryWhite.n)).toBeGreaterThan(45);
    expect(rings.primaryWhite.b / Math.max(1, rings.primaryWhite.n)).toBeGreaterThan(45);
    // Outer diffraction rim leans warmer pale-gold than inner supernumerary cyan ring
    const outerRB = rings.outerGold.r / Math.max(1, rings.outerGold.b);
    const innerRB = rings.innerCyan.r / Math.max(1, rings.innerCyan.b);
    expect(outerRB).toBeGreaterThan(innerRB * 1.18);

    // 2. reducedMotion: exact 0-byte freeze across +60 s
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: 0.55, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const rmA = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: 0.55, sunAzRad: 0, strength: 1.0, timeS: 70 });
    const rmB = await captureFrame(renderer);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 3. Low-altitude (< 120 m) -> 0-draw skip
    view.set({ h: 40 }, true);
    const lowFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('low-altitude');
    expect(sumFrame(lowFrame.rgba).lit).toBe(0);
    view.set({ h: 500 }, true);

    // 4. Night -> 0-draw skip
    pass.setDebugOverride({ sunElevRad: -0.1, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const nightFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
    expect(sumFrame(nightFrame.rgba).lit).toBe(0);

    // 5. Looking away from anti-solar point (toward sun) -> 0-draw skip
    pass.setDebugOverride({ sunElevRad: 0.55, sunAzRad: 0, strength: 1.0, timeS: 10 });
    view.set({ yaw: 0, pitch: 0.55, fovRad: 1.0 }, true);
    const awayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away-from-antisolar');
    expect(sumFrame(awayFrame.rgba).lit).toBe(0);
    view.set({ yaw: Math.PI, pitch: -0.55, fovRad }, true);

    // 6. Vacuum ring -> 0-draw skip
    renderer.setRing(openDayRing(0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumFrame(vacFrame.rgba).lit).toBe(0);

    // 7. Empty open sky (no depth writer => sceneDepth == 0): EXACT 0 lit pixels!
    const skyPass = createFogBowPass();
    skyPass.setDebugOverride({ sunElevRad: 0.55, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const skyRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'fog-bow', module: { default: () => skyPass, flag } }],
      quality: 'high',
    });
    renderers.push(skyRenderer);
    skyRenderer.setRing(ring);
    await skyRenderer.start();
    const skyFrame = await captureFrame(skyRenderer);
    expect(skyPass.lastDrawCalls).toBe(1);
    expect(sumFrame(skyFrame.rgba).lit).toBe(0);

    // 8. Near foreground (`depth = 0.5` => ~0.5 m <= 80 m): EXACT 0 lit pixels!
    const nearPass = createFogBowPass();
    nearPass.setDebugOverride({ sunElevRad: 0.55, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const nearRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-depth', module: { default: () => fixedDepthPass(0.5) } },
        { id: 'fog-bow', module: { default: () => nearPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(nearRenderer);
    nearRenderer.setRing(ring);
    await nearRenderer.start();
    const nearFrame = await captureFrame(nearRenderer);
    expect(nearPass.lastDrawCalls).toBe(1);
    expect(sumFrame(nearFrame.rgba).lit).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = openDayRing(1.0);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 0, u: 0, h: 500, yaw: Math.PI, pitch: -0.55, fovRad: 1.2, timeS: 20 },
      true,
    );

    const pass: FogBowPass = createFogBowPass();
    pass.setDebugOverride({ sunElevRad: 0.55, sunAzRad: 0, strength: 1.0, timeS: 20 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-distant-deck', module: { default: () => fixedDepthPass(0.0004) } },
        { id: 'fog-bow', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    // 1080p high warm CPU frame budget via @arcward/perfkit measureBudget (real hardware budget < 0.05 ms;
    // Rule-9 10x hardware cap relaxed to 5.0 ms for full Renderer.frame() CI noise, 50.0 ms SwiftShader).
    const budget = await measureBudget(() => renderer.frame(), {
      rounds: 8,
      warmups: 2,
      pauseMs: 5,
    });
    const capMs = isSoftware ? 50.0 : 5.0;
    console.info(
      `[fog-bow 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms (f16=${pass.usingF16}, sw=${isSoftware}, cap=${capMs} ms)`,
    );
    expect(pass.lastDrawCalls).toBe(1);
    expect(budget.normalisedMs).toBeLessThan(capMs);
  });
});
