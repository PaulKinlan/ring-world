import type { RenderPass, RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { type AxialBeamsPass, createAxialBeamsPass, flag } from './pass.ts';

function islandThreeRing(bands: 1 | 6, atmosDensity = 1.0): RingSpec {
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

/** Clears depth to reversed-Z 0.5 (immediate foreground surface ~0.3 m from eye). */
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
          depthClearValue: 0.5,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('AxialBeamsPass (WebGPU, ?flags=axial-beams)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders distinct Option B window light curtains vs Option A axial glow, fast-skips open/vacuum/night, and freezes under reducedMotion', async () => {
    const optB = islandThreeRing(6);
    const optA = islandThreeRing(1);
    const view = new FakeView();
    // Stand in Land Strip 0 looking upward & axially into the cylinder interior toward the spin axis & overhead windows.
    view.set(
      { ts0: 26, s: 42, u: 0, h: 40, yaw: Math.PI * 0.42, pitch: 0.72, fovRad: 1.15, timeS: 0 },
      true,
    );

    const pass = createAxialBeamsPass();
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'axial-beams', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(optB);
    await r.start();

    // 1. Option B Banded O'Neill Cylinder: diagonal window-strip light curtains + zero-G mist core.
    const frameB = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('option-b');
    const statsB = sumFrame(frameB.rgba);
    expect(statsB.total).toBeGreaterThan(200);
    expect(statsB.lit).toBeGreaterThan(100);

    // 2. Option A Continuous O'Neill Cylinder: warm central axial solar-tube filament (distinct from Option B).
    r.setRing(optA);
    const frameA = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('option-a');
    const statsA = sumFrame(frameA.rgba);
    expect(statsA.total).toBeGreaterThan(150);
    expect(maxByteDiff(frameA.rgba, frameB.rgba)).toBeGreaterThan(2);

    // 3. Reduced motion freezes frames to exact 0-byte diff across +60 s.
    r.setRing(optB);
    pass.setReducedMotion(true);
    pass.setDebugOverride({ timeS: 0 });
    const frozen1 = await captureFrame(r);
    pass.setDebugOverride({ timeS: 60 });
    const frozen2 = await captureFrame(r);
    expect(maxByteDiff(frozen1.rgba, frozen2.rgba)).toBe(0);

    // 4. Open Ringworld, airless cylinder, and night fast-skip with strict 0 draws and 0 pixels.
    pass.setReducedMotion(false);
    pass.setDebugOverride(null);
    r.setRing(debugRing());
    const openFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('open-ring');
    expect(sumFrame(openFrame.rgba).total).toBe(0);

    r.setRing(islandThreeRing(6, 0));
    await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');

    r.setRing(optB);
    pass.setDebugOverride({ daylight: 0 });
    await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
  });

  it('occludes behind foreground depth and meets 1080p high encode budget', async () => {
    const optB = islandThreeRing(6);
    const view = new FakeView();
    view.set(
      { ts0: 26, s: 42, u: 0, h: 40, yaw: Math.PI * 0.42, pitch: 0.72, fovRad: 1.15, timeS: 0 },
      true,
    );

    // Near foreground depth occluder (`depth = 0.5` -> `tScene ~ 0.0001`) yields exact 0 volumetric leak.
    const passOcc = createAxialBeamsPass();
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'axial-beams', module: { default: () => passOcc, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(optB);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(passOcc.lastDrawCalls).toBe(1);
    expect(sumFrame(occFrame.rgba).total).toBe(0);

    // 1080p high warm encode timing check (Rule 9: real Metal 3 budget < 0.08 ms, 10x cap = 0.8 ms; SwiftShader 25 ms).
    const passPerf: AxialBeamsPass = createAxialBeamsPass();
    const rPerf = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'axial-beams', module: { default: () => passPerf, flag } }],
      quality: 'high',
    });
    renderers.push(rPerf);
    rPerf.setRing(optB);
    await rPerf.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);
    const samples: number[] = [];
    for (let i = 0; i < 12; i++) {
      rPerf.frame();
      if (i >= 2) samples.push(passPerf.lastEncodeCpuMs);
    }
    samples.sort((a, b) => a - b);
    const p50 = samples[Math.floor(samples.length / 2)] ?? 0;
    console.info(
      `[axial-beams] 1080p high warm encode CPU p50 = ${p50.toFixed(4)} ms (f16=${passPerf.usingF16}, sw=${isSoftware})`,
    );
    expect(passPerf.lastDrawCalls).toBe(1);
    expect(p50).toBeLessThan(isSoftware ? 25.0 : 0.8);
  });
});
