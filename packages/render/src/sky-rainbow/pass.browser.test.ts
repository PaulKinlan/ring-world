import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { NEAR_M } from '../frame/camera.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import * as localPassModule from './pass.ts';
import createSkyRainbowPass, { flag, SKY_RAINBOW_PASS_ORDER, type SkyRainbowPass } from './pass.ts';

function isSoftwareAdapter(adapter: GPUAdapter | null): boolean {
  if (!adapter) return false;
  const info = adapter.info as
    | { isFallbackAdapter?: boolean; description?: string; device?: string; vendor?: string }
    | undefined;
  if (info?.isFallbackAdapter) return true;
  const desc = `${info?.vendor ?? ''} ${info?.device ?? ''} ${info?.description ?? ''}`;
  return /swiftshader|llvmpipe|lavapipe|mesa|software/i.test(desc);
}

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function sampleBandRgb(
  rgba: Uint8Array,
  width: number,
  height: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
): { r: number; g: number; b: number; total: number; mean: number } {
  const x0 = Math.max(0, Math.floor(u0 * width));
  const x1 = Math.min(width, Math.ceil(u1 * width));
  const y0 = Math.max(0, Math.floor(v0 * height));
  const y1 = Math.min(height, Math.ceil(v1 * height));
  let r = 0;
  let g = 0;
  let b = 0;
  let pixels = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      r += rgba[idx] ?? 0;
      g += rgba[idx + 1] ?? 0;
      b += rgba[idx + 2] ?? 0;
      pixels++;
    }
  }
  const total = r + g + b;
  return { r, g, b, total, mean: pixels > 0 ? total / pixels : 0 };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > diff) diff = d;
  }
  return diff;
}

/** Clears depth to a constant reversed-Z value for deterministic foreground/valley tests. */
function constantDepthPass(depthValue: number): RenderPass {
  return {
    name: `test-depth-${depthValue}`,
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

describe('SkyRainbowPass (WebGPU, ?flags=sky-rainbow)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders 42-deg primary & 51-deg inverted secondary rainbow, occludes < 120 m foreground, skips high-sun > 42.4 deg, honors reducedMotion, and meets 1080p Metal 3 budget', async () => {
    const all = [{ id: 'sky-rainbow', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'sky-rainbow')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'sky-rainbow')).toBe(true);
    expect(SKY_RAINBOW_PASS_ORDER).toBe(PASS_ORDER.clouds + 41);

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareAdapter(adapter ?? null);

    const ring = { ...debugRing(), seed: 77427n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing = { ...ring, condition: 'wrecked' as const };
    const sunElevRad = (15 * Math.PI) / 180;
    const sunBehind: readonly [number, number, number] = [
      -Math.cos(sunElevRad),
      0,
      Math.sin(sunElevRad),
    ];
    const camPitchRad = (27 * Math.PI) / 180;
    const fovRad = (60 * Math.PI) / 180;
    const tanHalfFov = Math.tan(fovRad * 0.5);

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 4000,
        u: 0,
        h: 180,
        yaw: 0,
        pitch: camPitchRad,
        fovRad,
        timeS: 10.0,
      },
      true,
    );

    // Helper: screen vertical coordinate v in [0, 1] (top=0, bottom=1) along center column (ndcX=0)
    // for a given anti-solar angular distance thetaDeg when sunElev = 15 deg and camPitch = 27 deg.
    const vForTheta = (thetaDeg: number): number => {
      const deltaPitchRad = ((thetaDeg - 42) * Math.PI) / 180;
      const ndcY = Math.tan(deltaPitchRad) / tanHalfFov;
      return 0.5 * (1 - ndcY);
    };

    // 1. Open sky (reversed-Z depth = 0.0): primary 42-deg bow + supernumerary + Alexander's dark
    //    band + inverted 51-deg secondary bow.
    const pass = createSkyRainbowPass() as SkyRainbowPass;
    pass.setDebugOverride({
      sunDir: sunBehind,
      sunVisible: 1,
      sunColor: [1.0, 0.98, 0.95],
      strength: 1.0,
    });
    const r = new Renderer({
      size: { width: 512, height: 512 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-rainbow', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const skyFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(skyFrame.rgba)).toBeGreaterThan(20_000);

    // Primary 42-deg dispersion order: Violet/Blue inner -> Green middle -> Red outer.
    const sampleTheta = (thetaDeg: number) => {
      const v = vForTheta(thetaDeg);
      return sampleBandRgb(skyFrame.rgba, 512, 512, 0.48, v - 0.004, 0.52, v + 0.004);
    };

    const pRed = sampleTheta(42.2);
    const pGreen = sampleTheta(41.42);
    const pBlue = sampleTheta(40.68);
    const innerDisc = sampleTheta(39.2);
    const darkBand = sampleTheta(46.5);
    const sRed = sampleTheta(50.62);
    const sBlue = sampleTheta(52.52);

    expect(pRed.total).toBeGreaterThan(300);
    expect(pRed.r).toBeGreaterThan(pRed.g);
    expect(pRed.g).toBeGreaterThan(pRed.b);

    expect(pGreen.g).toBeGreaterThan(pGreen.b);
    expect(pGreen.g).toBeGreaterThan(pGreen.r * 0.9);

    expect(pBlue.total).toBeGreaterThan(300);
    expect(pBlue.b).toBeGreaterThan(pBlue.r);

    // Supernumerary/inner bright region inside 40.5 deg is brighter than Alexander's dark band (46.5 deg).
    expect(innerDisc.mean).toBeGreaterThan(darkBand.mean + 4);
    expect(darkBand.mean).toBeLessThan(2);

    // Secondary 51-deg inverted dispersion order: Red INNER (50.6 deg) -> Blue/Violet OUTER (52.5 deg).
    expect(sRed.total).toBeGreaterThan(120);
    expect(sRed.r).toBeGreaterThan(sRed.b);
    expect(sBlue.total).toBeGreaterThan(120);
    expect(sBlue.b).toBeGreaterThan(sBlue.r);

    // 1b. Left-handed horizontal orientation (`camRight = (-sin(yaw), cos(yaw), 0)` -> +u is right):
    //     Sun shifted +25 deg toward +u places anti-solar at (-25 deg az, -15 deg elev). Along
    //     the horizon (`pitch = 0`, `v in [0.46, 0.54]`), the 42-deg primary bow crosses screen-right
    //     at az ~ +14.7 deg (`u in [0.68, 0.82]`), while mirror screen-left (`u in [0.18, 0.32]`,
    //     theta ~ 15..20 deg) sits strictly inside the dark inner center (0 RGB).
    const shiftAz = (25 * Math.PI) / 180;
    view.set({ pitch: 0 }, true);
    pass.setDebugOverride({
      sunDir: [
        -Math.cos(sunElevRad) * Math.cos(shiftAz),
        Math.cos(sunElevRad) * Math.sin(shiftAz),
        Math.sin(sunElevRad),
      ],
      sunVisible: 1,
      sunColor: [1.0, 0.98, 0.95],
      strength: 1.0,
    });
    const limbFrame = await captureFrame(r);
    const leftMirror = sampleBandRgb(limbFrame.rgba, 512, 512, 0.18, 0.46, 0.32, 0.54);
    const rightLimb = sampleBandRgb(limbFrame.rgba, 512, 512, 0.68, 0.46, 0.82, 0.54);
    expect(rightLimb.total).toBeGreaterThan(5_000);
    expect(leftMirror.total).toBe(0);
    view.set({ pitch: camPitchRad }, true);

    // 2. High-noon sun (> 42.4 deg / > 0.74 rad) -> strict 0-draw fast-skip + 0 RGB.
    pass.setDebugOverride({
      sunDir: [-Math.cos(0.84), 0, Math.sin(0.84)],
      sunVisible: 1,
    });
    const highSunFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-sun');
    expect(sumRgb(highSunFrame.rgba)).toBe(0);

    // 3. Airless & wrecked rings -> strict 0-draw fast-skip.
    pass.setDebugOverride({ sunDir: sunBehind, sunVisible: 1, strength: 1.0 });
    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    r.setRing(wreckedRing);
    const wreckFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(sumRgb(wreckFrame.rgba)).toBe(0);
    r.setRing(ring);

    // 4. Exact 0-byte reducedMotion freeze across +60 s.
    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rmA = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const rmB = await captureFrame(r);
    expect(sumRgb(rmA.rgba)).toBeGreaterThan(20_000);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 10.0 }, true);

    // 5. Near foreground (< 120 m, e.g. 50 m -> depth = 0.05 / 50 = 0.001) strictly occludes rainbow
    //    to 0 RGB, while distant valley (600 m -> depth = 0.05 / 600) reveals the glowing curtain.
    const nearPass = createSkyRainbowPass() as SkyRainbowPass;
    nearPass.setDebugOverride({ sunDir: sunBehind, sunVisible: 1, strength: 1.0 });
    const rNear = new Renderer({
      size: { width: 256, height: 256 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depth-near', module: { default: () => constantDepthPass(NEAR_M / 50) } },
        { id: 'sky-rainbow', module: { default: () => nearPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rNear);
    rNear.setRing(ring);
    await rNear.start();
    const nearFrame = await captureFrame(rNear);
    expect(nearPass.lastDrawCalls).toBe(1);
    expect(sumRgb(nearFrame.rgba)).toBe(0);

    const farPass = createSkyRainbowPass() as SkyRainbowPass;
    farPass.setDebugOverride({ sunDir: sunBehind, sunVisible: 1, strength: 1.0 });
    const rFar = new Renderer({
      size: { width: 256, height: 256 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depth-far', module: { default: () => constantDepthPass(NEAR_M / 600) } },
        { id: 'sky-rainbow', module: { default: () => farPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rFar);
    rFar.setRing(ring);
    await rFar.start();
    const farFrame = await captureFrame(rFar);
    expect(farPass.lastDrawCalls).toBe(1);
    expect(sumRgb(farFrame.rgba)).toBeGreaterThan(5_000);

    // 6. 1080p high warm-frame CPU submission budget (real hardware budget < 0.05 ms; CI cap
    //    relaxed 10x+ and software-adapter guarded).
    const perfPass = createSkyRainbowPass() as SkyRainbowPass;
    perfPass.setDebugOverride({ sunDir: sunBehind, sunVisible: 1, strength: 1.0 });
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-rainbow', module: { default: () => perfPass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(ring);
    await r1080.start();

    const budget = await measureBudget(() => r1080.frame(), {
      rounds: 8,
      warmups: 2,
      pauseMs: 5,
    });
    const capMs = isSoftware ? 50.0 : 5.0;
    console.info(
      `[sky-rainbow 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms (f16=${perfPass.usedF16}, sw=${isSoftware}, cap=${capMs} ms)`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(budget.normalisedMs).toBeLessThan(capMs);
  });
});
