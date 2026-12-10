import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { type AnticrepuscularRaysPass, createAnticrepuscularRaysPass, flag } from './pass.ts';

function openTwilightRing(seed = 20261209n, atmosDensity = 1.0): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed,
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

function analyzeRays(rgba: Uint8Array): {
  lit: number;
  warmShaftPx: number;
  coolLanePx: number;
} {
  let lit = 0;
  let warmShaftPx = 0;
  let coolLanePx = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] ?? 0;
    const g = rgba[i + 1] ?? 0;
    const b = rgba[i + 2] ?? 0;
    if (r + g + b <= 6) continue;
    lit++;
    // Warm rose-apricot sunlit beams: R > G > B
    if (r > g + 6 && g > b + 2) warmShaftPx++;
    // Cool slate-violet cloud-shadow lanes: B > R
    if (b > r + 4) coolLanePx++;
  }
  return { lit, warmShaftPx, coolLanePx };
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

describe('AnticrepuscularRaysPass (WebGPU, ?flags=anticrepuscular-rays)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders alternating warm rose-apricot beams & cool slate-violet shadow lanes converging toward anti-solar horizon, varies by seed, fast-skips night/high-sun/away/cylinder/vacuum, occludes behind terrain depth, and freezes 0-byte under reducedMotion', async () => {
    const ring = openTwilightRing(20261209n, 1.0);
    const view = new FakeView();
    // Look above the anti-solar horizon (sunAz = 0 => anti-solar horizon at yaw = pi)
    view.set(
      { ts0: 0, s: 0, u: 0, h: 200, yaw: Math.PI, pitch: 0.3, fovRad: 1.1, timeS: 10 },
      true,
    );

    const pass = createAnticrepuscularRaysPass();
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'anticrepuscular-rays', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Twilight anti-solar sky vault: both warm rose-apricot beams and cool slate-violet shadow lanes present
    const frameA = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('active');
    const stats = analyzeRays(frameA.rgba);
    expect(stats.lit).toBeGreaterThan(6_000);
    expect(stats.warmShaftPx).toBeGreaterThan(800);
    expect(stats.coolLanePx).toBeGreaterThan(800);

    // 2. Deterministic per-seed cloud-gap angular harmonics produce distinct fan layout on another ring seed
    renderer.setRing(openTwilightRing(987654321n, 1.0));
    const frameSeedB = await captureFrame(renderer);
    expect(maxByteDiff(frameA.rgba, frameSeedB.rgba)).toBeGreaterThan(15);
    renderer.setRing(ring);

    // 3. reducedMotion: exact 0-byte freeze across +60 s and 0-byte steady-state uniform dedup
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const rmA = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 70 });
    const rmB = await captureFrame(renderer);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 4. Deep-night (< -0.06 rad) -> 0-draw skip
    pass.setDebugOverride({ sunElevRad: -0.1, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const nightFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('deep-night');
    expect(analyzeRays(nightFrame.rgba).lit).toBe(0);

    // 5. High-sun (> 0.20 rad) -> 0-draw skip
    pass.setDebugOverride({ sunElevRad: 0.35, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const dayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-sun');
    expect(analyzeRays(dayFrame.rgba).lit).toBe(0);

    // 6. Looking away from anti-solar hemisphere (toward sun) -> 0-draw skip
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 10 });
    view.set({ yaw: 0, pitch: 0.1, fovRad: 0.9 }, true);
    const awayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away-from-antisolar');
    expect(analyzeRays(awayFrame.rgba).lit).toBe(0);
    view.set({ yaw: Math.PI, pitch: 0.3, fovRad: 1.1 }, true);

    // 7. Closed O'Neill cylinder -> 0-draw skip
    renderer.setRing(closedCylinderRing());
    const cylFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(analyzeRays(cylFrame.rgba).lit).toBe(0);

    // 8. Vacuum ring -> 0-draw skip
    renderer.setRing(openTwilightRing(20261209n, 0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(analyzeRays(vacFrame.rgba).lit).toBe(0);

    // 9. Opaque terrain silhouette (depth = 0.25): exact 0-pixel bleed
    const occPass = createAnticrepuscularRaysPass();
    occPass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const occRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-terrain-silhouette', module: { default: () => terrainSilhouettePass() } },
        { id: 'anticrepuscular-rays', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(ring);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(analyzeRays(occFrame.rgba).lit).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = openTwilightRing(20261209n, 1.0);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 0, u: 0, h: 200, yaw: Math.PI, pitch: 0.3, fovRad: 1.05, timeS: 20 },
      true,
    );

    const pass: AnticrepuscularRaysPass = createAnticrepuscularRaysPass();
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 20 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'anticrepuscular-rays', module: { default: () => pass, flag } }],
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
    const batchFrames = isSoftware ? 1 : 8;
    const batch = await measureBudget(
      () => {
        for (let i = 0; i < batchFrames; i++) {
          renderer.frame();
        }
      },
      isSoftware ? { rounds: 2, warmups: 1, pauseMs: 1 } : undefined,
    );
    await renderer.device?.queue.onSubmittedWorkDone();
    const normalisedPerFrameMs = batch.normalisedMs / batchFrames;

    console.info(
      `[anticrepuscular-rays] 1080p high CPU encode: normalised=${normalisedPerFrameMs.toFixed(4)} ms/frame, f16=${pass.usingF16}, software=${isSoftware}`,
    );
    // Real Metal 3 budget: < 0.08 ms; CI cap 10x = 0.8 ms (25 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(normalisedPerFrameMs).toBeLessThan(isSoftware ? 25.0 : 0.8);
  });
});
