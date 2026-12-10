// Real WebGPU Chromium tests for `?flags=eclipse-corona`
// (Ringworld Shadow-Square Eclipse Diamond-Ring & Chromospheric Rim, order 331 = PASS_ORDER.clouds + 21).
import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createEclipseCoronaPass, flag } from './pass.ts';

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
  let chromoPx = 0;
  let streamerPx = 0;
  let peakLum = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const pr = rgba[i] ?? 0;
      const pg = rgba[i + 1] ?? 0;
      const pb = rgba[i + 2] ?? 0;
      r += pr;
      g += pg;
      b += pb;
      const sum = pr + pg + pb;
      if (sum > peakLum) peakLum = sum;
      if (sum > 4) {
        lit++;
        if (pr > pg + 10 && pr > pb) chromoPx++;
        if (pb > pr + 4 && pb > pg) streamerPx++;
      }
    }
  }
  return { r, g, b, total: r + g + b, lit, chromoPx, streamerPx, peakLum };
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

describe('EclipseCoronaPass (WebGPU, ?flags=eclipse-corona)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders ruby-rose chromospheric rim, Diamond-Ring bead & silver-blue coronal streamers on atmospheric & airless open-ring and Option B Window Strips, emits exact 0 on end-caps & foreground terrain, fast-skips full-sun/total-night/away/option-a, and freezes 0-byte under reducedMotion', async () => {
    const ring = openRingSpec();
    const view = new FakeView();
    const pitch = 0.35;
    const sunAim: readonly [number, number, number] = [Math.cos(pitch), 0, Math.sin(pitch)];
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch, fovRad: 0.55, timeS: 100 }, true);

    const pass = createEclipseCoronaPass({ reducedMotion: true });
    pass.setDebugOverride({
      sunElevRad: pitch,
      sunVisible: 0.08,
      sunDir: sunAim,
      beadAngleRad: 0.6,
      timeS: 100,
    });

    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'eclipse-corona', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Atmospheric open-ring shadow-square eclipse (chromosphere + Diamond-Ring bead + coronal streamers)
    const eclipseFrame = await captureFrame(renderer);
    const stats = analyzeFrame(eclipseFrame.rgba, 192, 128);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastHabitatMode).toBe('open-ring');
    expect(stats.lit).toBeGreaterThan(250);
    expect(stats.chromoPx).toBeGreaterThan(10);
    expect(stats.streamerPx).toBeGreaterThan(100);
    expect(stats.peakLum).toBeGreaterThan(180);

    // 2. Airless ring (`density = 0`) also renders crisply
    renderer.setRing(openRingSpec({ atmosphere: { ...ring.atmosphere, density: 0 } }));
    const airlessFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(analyzeFrame(airlessFrame.rgba, 192, 128).lit).toBeGreaterThan(250);

    // 3. Exact 0-byte reducedMotion freeze across +420 s
    pass.setDebugOverride({
      sunElevRad: pitch,
      sunVisible: 0.08,
      sunDir: sunAim,
      beadAngleRad: 0.6,
      timeS: 520,
      reducedMotion: true,
    });
    const rm2 = await captureFrame(renderer);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(maxByteDiff(airlessFrame.rgba, rm2.rgba)).toBe(0);

    // 4. Full-sun (`sunVisible = 0.90`) -> strict 0-draw `'full-sun'` & exact 0 px
    renderer.setRing(ring);
    pass.setDebugOverride({ sunElevRad: pitch, sunVisible: 0.9, sunDir: sunAim });
    const fullSun = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('full-sun');
    expect(analyzeFrame(fullSun.rgba, 192, 128).total).toBe(0);

    // 5. Total-night (`sunElevRad = -0.10`) -> strict 0-draw `'total-night'`
    pass.setDebugOverride({ sunElevRad: -0.1, sunVisible: 0.08, sunDir: sunAim });
    const night = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('total-night');
    expect(analyzeFrame(night.rgba, 192, 128).total).toBe(0);

    // 6. Looking away from eclipsed sun -> strict 0-draw `'away'`
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: Math.PI, pitch, fovRad: 0.55, timeS: 100 }, true);
    pass.setDebugOverride({ sunElevRad: pitch, sunVisible: 0.08, sunDir: sunAim });
    const away = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('away');
    expect(analyzeFrame(away.rgba, 192, 128).total).toBe(0);

    // 7. Option A closed cylinder -> strict 0-draw `'option-a'`
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch, fovRad: 0.55, timeS: 100 }, true);
    renderer.setRing(optionBRingSpec(1));
    const optA = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('option-a');
    expect(analyzeFrame(optA.rgba, 192, 128).total).toBe(0);

    // 8. O'Neill Option B (`bands = 6`, 3L+3W): Window Strip renders corona, End-Cap renders exact 0 px!
    const optB = optionBRingSpec(6);
    renderer.setRing(optB);
    const winPitch = 0.45;
    const optBSun: readonly [number, number, number] = [Math.cos(winPitch), 0, Math.sin(winPitch)];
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
    pass.setDebugOverride({
      sunElevRad: winPitch,
      sunVisible: 0.08,
      sunDir: optBSun,
      beadAngleRad: 0.6,
      timeS: 100,
    });
    const optBWin = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastHabitatMode).toBe('oneill-option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(pass.lastUsedF16).toBe(pass.usingF16);
    expect(analyzeFrame(optBWin.rgba, 192, 128).lit).toBeGreaterThan(80);

    // 8b. Defaulted Option B (`generator: 'oneill-banded-v1'` with omitted `bands`) matches bands=6 byte-identically!
    const optBDefaulted: RingSpec = {
      ...optionBRingSpec(1),
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    renderer.setRing(optBDefaulted);
    const optBDef = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastHabitatMode).toBe('oneill-option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(maxByteDiff(optBWin.rgba, optBDef.rgba)).toBe(0);
    renderer.setRing(optB);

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
      sunElevRad: 0.05,
      sunVisible: 0.08,
      sunDir: [0, Math.cos(0.05), Math.sin(0.05)],
      timeS: 100,
    });
    const optBCap = await captureFrame(renderer);
    expect(analyzeFrame(optBCap.rgba, 192, 128).total).toBe(0);

    // 9. Reversed-Z foreground occluder (`depth = 0.25`) -> exact 0 px bleed!
    const occludedPass = createEclipseCoronaPass({ reducedMotion: true });
    occludedPass.setDebugOverride({
      sunElevRad: pitch,
      sunVisible: 0.08,
      sunDir: sunAim,
      beadAngleRad: 0.6,
      timeS: 100,
    });
    const occludedView = new FakeView();
    occludedView.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch, fovRad: 0.55, timeS: 100 }, true);
    const occludedRenderer = new Renderer({
      size: { width: 128, height: 96 },
      view: occludedView,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'eclipse-corona', module: { default: () => occludedPass, flag } },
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
    const sunAim: readonly [number, number, number] = [Math.cos(pitch), 0, Math.sin(pitch)];
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch, fovRad: 0.55, timeS: 100 }, true);

    const pass = createEclipseCoronaPass();
    pass.setDebugOverride({
      sunElevRad: pitch,
      sunVisible: 0.08,
      sunDir: sunAim,
      beadAngleRad: 0.6,
      timeS: 100,
    });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'eclipse-corona', module: { default: () => pass, flag } }],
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
      pass.setDebugOverride({
        sunElevRad: pitch,
        sunVisible: 0.08,
        sunDir: sunAim,
        beadAngleRad: 0.6,
        timeS: 100 + step++ * 0.5,
      });
      await captureFrame(renderer);
    });
    console.info(
      `eclipse-corona 1080p high frame: ms=${m.ms.toFixed(4)} norm=${m.normalisedMs.toFixed(4)} f16=${pass.usingF16} software=${software}`,
    );
    expect(pass.lastDrawCalls).toBe(1);

    if (!software) {
      // Real hardware budget: <= 16.6 ms full readback frame; CI 10x cap: 166 ms.
      expect(m.normalisedMs).toBeLessThan(166);
    }
  });
});
