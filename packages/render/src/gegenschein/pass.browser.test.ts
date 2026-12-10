// Real WebGPU Chromium tests for `?flags=gegenschein`
// (Nocturnal Deep-Sky Gegenschein Antisolar Counterglow, order 323 = PASS_ORDER.clouds + 13).
import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createGegenscheinPass, flag } from './pass.ts';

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
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  let centerSum = 0;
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
      if (x === cx && y === cy) centerSum = pr + pg + pb;
    }
  }
  return { r, g, b, total: r + g + b, lit, centerSum };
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

describe('GegenscheinPass (WebGPU, ?flags=gegenschein)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders subtle elliptical antisolar counterglow on open-ring and Option B Window Strips, brighter in airless space than dense air, exact 0 on end-caps & foreground terrain, fast-skips daylight/away/option-a, and freezes 0-byte under reducedMotion', async () => {
    const ring = openRingSpec();
    const view = new FakeView();
    const pitch = 0.35;
    const antiAim: readonly [number, number, number] = [Math.cos(pitch), 0, Math.sin(pitch)];
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch, fovRad: 0.65, timeS: 100 }, true);

    const pass = createGegenscheinPass({ reducedMotion: true });
    pass.setDebugOverride({ sunElevRad: -0.35, antiSunDir: antiAim, timeS: 100 });

    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'gegenschein', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Open-ring nocturnal Gegenschein at antisolar center
    const denseFrame = await captureFrame(renderer);
    const denseStats = analyzeFrame(denseFrame.rgba, 192, 128);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastHabitatMode).toBe('open-ring');
    expect(denseStats.lit).toBeGreaterThan(200);
    expect(denseStats.centerSum).toBeGreaterThan(30);

    // 2. Airless clarity strictly brighter than dense sea-level atmosphere
    renderer.setRing(openRingSpec({ atmosphere: { ...ring.atmosphere, density: 0 } }));
    const airlessFrame = await captureFrame(renderer);
    const airlessStats = analyzeFrame(airlessFrame.rgba, 192, 128);
    expect(airlessStats.total).toBeGreaterThan(denseStats.total);

    // 3. Exact 0-byte reducedMotion freeze across +420 s & 0-byte uniform upload dedup
    pass.setDebugOverride({
      sunElevRad: -0.35,
      antiSunDir: antiAim,
      timeS: 520,
      reducedMotion: true,
    });
    const rm2 = await captureFrame(renderer);
    expect(maxByteDiff(airlessFrame.rgba, rm2.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.lastUsedF16).toBe(pass.usingF16);

    // 4. Daylight skip -> strict 0-draw & exact 0 px
    renderer.setRing(ring);
    pass.setDebugOverride({ sunElevRad: 0.25, sunVisible: 0.9, skyLight: 0.85 });
    const dayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('daylight');
    expect(analyzeFrame(dayFrame.rgba, 192, 128).total).toBe(0);

    // 5. Looking away from antisolar point -> strict 0-draw `'away'`
    view.set(
      { ts0: 0, s: 0, u: 0, h: 60, yaw: Math.PI, pitch: 0.35, fovRad: 0.65, timeS: 100 },
      true,
    );
    pass.setDebugOverride({ sunElevRad: -0.35, antiSunDir: antiAim, timeS: 100 });
    const awayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away');
    expect(analyzeFrame(awayFrame.rgba, 192, 128).total).toBe(0);

    // 6. Option A closed cylinder -> strict 0-draw `'option-a'`
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0.35, fovRad: 0.65, timeS: 100 }, true);
    renderer.setRing(optionBRingSpec(1));
    const optA = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('option-a');
    expect(analyzeFrame(optA.rgba, 192, 128).total).toBe(0);

    // 7. O'Neill Option B (`bands = 6`, 3L+3W): Window Strip renders Gegenschein, End-Cap renders exact 0 px!
    const optB = optionBRingSpec(6);
    renderer.setRing(optB);
    const winPitch = 0.45;
    const optBAnti: readonly [number, number, number] = [Math.cos(winPitch), 0, Math.sin(winPitch)];
    view.set(
      {
        ts0: 0,
        s: optB.circumferenceM / 12,
        u: 0,
        h: 60,
        yaw: 0,
        pitch: winPitch,
        fovRad: 0.55,
        timeS: 100,
      },
      true,
    );
    pass.setDebugOverride({ sunElevRad: -0.35, antiSunDir: optBAnti, timeS: 100 });
    const optBWin = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastHabitatMode).toBe('oneill-option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(analyzeFrame(optBWin.rgba, 192, 128).lit).toBeGreaterThan(80);

    // Aim tightly at the far opaque End-Cap disc (`u = 8_000`, `yaw = pi/2`, `fovRad = 0.22`) -> exact 0 px!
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
      sunElevRad: -0.35,
      antiSunDir: [0, Math.cos(0.05), Math.sin(0.05)],
      timeS: 100,
    });
    const optBCap = await captureFrame(renderer);
    expect(analyzeFrame(optBCap.rgba, 192, 128).total).toBe(0);

    // 8. Reversed-Z foreground occluder (`depth = 0.25`) -> exact 0 px bleed!
    const occludedPass = createGegenscheinPass({ reducedMotion: true });
    occludedPass.setDebugOverride({ sunElevRad: -0.35, antiSunDir: antiAim, timeS: 100 });
    const occludedView = new FakeView();
    occludedView.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch, fovRad: 0.65, timeS: 100 }, true);
    const occludedRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view: occludedView,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'gegenschein', module: { default: () => occludedPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occludedRenderer);
    occludedRenderer.setRing(ring);
    await occludedRenderer.start();
    const occludedFrame = await captureFrame(occludedRenderer);
    expect(occludedPass.lastDrawCalls).toBe(1);
    expect(analyzeFrame(occludedFrame.rgba, 128, 96).total).toBe(0);
  });

  it('meets the 1080p high warm encode budget on real hardware WebGPU (guarded for software adapters)', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    const software = isSoftwareWebGpuAdapter(adapter);
    const ring = openRingSpec();
    const view = new FakeView();
    const pitch = 0.35;
    const antiAim: readonly [number, number, number] = [Math.cos(pitch), 0, Math.sin(pitch)];
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch, fovRad: 0.65, timeS: 100 }, true);

    const pass = createGegenscheinPass();
    pass.setDebugOverride({ sunElevRad: -0.35, antiSunDir: antiAim, timeS: 100 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'gegenschein', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    for (let i = 0; i < 4; i++) {
      await captureFrame(renderer);
    }

    let step = 0;
    const m = await measureBudget(async () => {
      pass.setDebugOverride({ sunElevRad: -0.35, antiSunDir: antiAim, timeS: 100 + step++ * 0.5 });
      await captureFrame(renderer);
    });
    console.info(
      `gegenschein 1080p high frame: ms=${m.ms.toFixed(4)} norm=${m.normalisedMs.toFixed(4)} f16=${pass.usingF16} software=${software}`,
    );
    expect(pass.lastDrawCalls).toBe(1);

    if (!software) {
      // Real hardware budget: <= 16.6 ms full readback frame; CI 10x cap: 166 ms.
      expect(m.normalisedMs).toBeLessThan(166);
    }
  });
});
