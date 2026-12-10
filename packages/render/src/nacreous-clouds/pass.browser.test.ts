import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createNacreousCloudsPass, flag, type NacreousCloudsPass } from './pass.ts';

function openTwilightRing(atmosDensity = 1.0): RingSpec {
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

function analyzeIridescence(rgba: Uint8Array): {
  lit: number;
  pearlGoldPx: number;
  roseMagentaPx: number;
  mintCyanPx: number;
} {
  let lit = 0;
  let pearlGoldPx = 0;
  let roseMagentaPx = 0;
  let mintCyanPx = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] ?? 0;
    const g = rgba[i + 1] ?? 0;
    const b = rgba[i + 2] ?? 0;
    if (r + g + b <= 6) continue;
    lit++;
    // Pearl-gold core: warm R >= G > B
    if (r >= g && g > b + 4) pearlGoldPx++;
    // Rose-magenta mid-ring: R > G and B > G
    if (r > g + 3 && b > g + 1) roseMagentaPx++;
    // Mint-cyan outer rim: G > R and B > R
    if (g > r + 2 && b > r + 1) mintCyanPx++;
  }
  return { lit, pearlGoldPx, roseMagentaPx, mintCyanPx };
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

describe('NacreousCloudsPass (WebGPU, ?flags=nacreous-clouds)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders concentric pearl-gold -> rose-magenta -> mint-cyan iridescence, fast-skips deep-night/high-sun/cylinder/vacuum/away-from-sun, occludes behind terrain depth, and freezes 0-byte under reducedMotion', async () => {
    const ring = openTwilightRing(1.0);
    const view = new FakeView();
    // Aim directly at the primary twilight lenticular flank (az ≈ +24° = 0.42 rad, elev ≈ 16° = 0.28 rad)
    view.set({ ts0: 0, s: 0, u: 0, h: 250, yaw: 0.42, pitch: 0.28, fovRad: 0.45, timeS: 10 }, true);

    const pass = createNacreousCloudsPass();
    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'nacreous-clouds', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Twilight solar flank: all 3 concentric pastel iridescent bands present (pearl-gold, rose-magenta, mint-cyan)
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const twFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('active');
    const stats = analyzeIridescence(twFrame.rgba);
    expect(stats.lit).toBeGreaterThan(2_500);
    expect(stats.pearlGoldPx).toBeGreaterThan(200);
    expect(stats.roseMagentaPx).toBeGreaterThan(200);
    expect(stats.mintCyanPx).toBeGreaterThan(200);

    // 2. reducedMotion: exact 0-byte freeze across +60 s with 0-byte steady-state upload dedup
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const rmA = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 70 });
    const rmB = await captureFrame(renderer);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 3. Deep-night fast-skip (< -0.10 rad)
    pass.setDebugOverride({ sunElevRad: -0.18, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const nightFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('deep-night');
    expect(analyzeIridescence(nightFrame.rgba).lit).toBe(0);

    // 4. High-sun fast-skip (> 0.24 rad)
    pass.setDebugOverride({ sunElevRad: 0.4, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const dayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-sun');
    expect(analyzeIridescence(dayFrame.rgba).lit).toBe(0);

    // 5. Looking away from solar flank -> away-from-sun 0-draw skip
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 10 });
    view.set({ yaw: Math.PI }, true);
    const awayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away-from-sun');
    expect(analyzeIridescence(awayFrame.rgba).lit).toBe(0);
    view.set({ yaw: 0.42 }, true);

    // 6. Closed O'Neill cylinder fast-skip
    renderer.setRing(closedCylinderRing());
    const cylFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder');
    expect(analyzeIridescence(cylFrame.rgba).lit).toBe(0);

    // 7. Vacuum ring fast-skip
    renderer.setRing(openTwilightRing(0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(analyzeIridescence(vacFrame.rgba).lit).toBe(0);

    // 8. Opaque terrain silhouette (depth = 0.25): exact 0-pixel bleed
    const occPass = createNacreousCloudsPass();
    occPass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 10 });
    const occRenderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-terrain-silhouette', module: { default: () => terrainSilhouettePass() } },
        { id: 'nacreous-clouds', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(ring);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(analyzeIridescence(occFrame.rgba).lit).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = openTwilightRing(1.0);
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 250, yaw: 0.42, pitch: 0.28, fovRad: 0.9, timeS: 20 }, true);

    const pass: NacreousCloudsPass = createNacreousCloudsPass();
    pass.setDebugOverride({ sunElevRad: 0.03, sunAzRad: 0, strength: 1.0, timeS: 20 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'nacreous-clouds', module: { default: () => pass, flag } }],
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
      `[nacreous-clouds] 1080p high CPU encode: norm=${perFrameNormMs.toFixed(4)} ms/frame (raw=${(m.ms / batch).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)}, f16=${pass.usingF16}, software=${isSoftware})`,
    );
    // Real Metal 3 budget: < 0.25 ms/frame; Rule-9 CI cap 10x = 2.5 ms (25 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(perFrameNormMs).toBeLessThan(isSoftware ? 25.0 : 2.5);
  });
});
