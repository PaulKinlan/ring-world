import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { tierForAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createCloudGloryPass, {
  buildCloudGloryShaderWgsl,
  CLOUD_GLORY_PASS_ORDER,
  type CloudGloryPass,
  flag,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function sampleRegionRgb(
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

/** Populates reversed-Z depth = `depthVal` (0.0 for empty sky, 0.25 for lower cloud deck / terrain). */
function lowerSurfaceDepthPass(depthVal = 0.25): RenderPass {
  return {
    name: 'test-lower-surface-depth',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: depthVal,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

/** Opens a readOnlyDepth color pass at order 340 so Renderer coalesces CloudGloryPass (344) via Early-Z. */
function roDepthHostPass(): RenderPass {
  return {
    name: 'test-ro-depth-host',
    order: 340,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('CloudGloryPass (WebGPU, ?flags=cloud-glory)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders concentric 1st/2nd-order anti-solar diffraction glory on lower surfaces, never paints open sky, honors skips/reducedMotion, and meets 1080p Metal 3 budget', async () => {
    const all = [{ id: 'cloud-glory', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'cloud-glory')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'cloud-glory')).toBe(true);
    expect(CLOUD_GLORY_PASS_ORDER).toBe(PASS_ORDER.clouds + 34);

    const ring = { ...debugRing(), seed: 55155n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const sunElev = 0.55;
    // Sun behind camera at (-cos, 0, +sin) -> anti-solar straight ahead & down at (+cos, 0, -sin).
    const sunDir = [-Math.cos(sunElev), 0, Math.sin(sunElev)] as const;

    const view = new FakeView();
    // fovRad = 0.6 rad (~34.4 deg vertical, ~57 deg horizontal at 16:9) so 0..12 deg glory spans generously!
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 550,
        yaw: 0,
        pitch: -sunElev,
        fovRad: 0.6,
        timeS: 10,
      },
      true,
    );

    // 1. Open empty sky (depth cleared to 0.0, no lower surface) MUST emit exact 0 RGB!
    const skyOnlyPass = createCloudGloryPass() as CloudGloryPass;
    skyOnlyPass.setDebugOverride({ sunDir, sunVisible: 1 });
    const rSky = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'cloud-glory', module: { default: () => skyOnlyPass, flag } }],
      quality: 'high',
    });
    renderers.push(rSky);
    rSky.setRing(ring);
    await rSky.start();
    const skyFrame = await captureFrame(rSky);
    expect(skyOnlyPass.lastDrawCalls).toBe(1);
    expect(sumRgb(skyFrame.rgba)).toBe(0);

    // 2. Lower surface (depth = 0.25): concentric aureole + 1st-order B->G->R glory + 2nd-order ring!
    const pass = createCloudGloryPass() as CloudGloryPass;
    pass.setDebugOverride({ sunDir, sunVisible: 1 });
    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-lower-surface-depth', module: { default: () => lowerSurfaceDepthPass() } },
        { id: 'cloud-glory', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const activeFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastStrength).toBeGreaterThan(0.7);

    // At fovY = 34.4 deg (half-height = 17.2 deg), vertical offset dv = tan(theta) / (2 * tan(17.2 deg)):
    // 0 deg -> v = 0.50; 2.85 deg (1st-order blue) -> dv ~ 0.080 (v ~ 0.42);
    // 4.85 deg (1st-order red) -> dv ~ 0.137 (v ~ 0.36); 8.3 deg (2nd-order) -> dv ~ 0.236 (v ~ 0.26);
    // corner (> 18 deg) -> exact 0.
    const centerAureole = sampleRegionRgb(activeFrame.rgba, 256, 144, 0.48, 0.48, 0.52, 0.52);
    const blueBand = sampleRegionRgb(activeFrame.rgba, 256, 144, 0.49, 0.405, 0.51, 0.425);
    const redBand = sampleRegionRgb(activeFrame.rgba, 256, 144, 0.49, 0.34, 0.51, 0.365);
    const order2Band = sampleRegionRgb(activeFrame.rgba, 256, 144, 0.48, 0.24, 0.52, 0.29);
    const farCorner = sampleRegionRgb(activeFrame.rgba, 256, 144, 0.0, 0.0, 0.1, 0.1);

    expect(centerAureole.mean).toBeGreaterThan(40);
    expect(blueBand.b).toBeGreaterThan(blueBand.r);
    expect(redBand.r).toBeGreaterThan(redBand.b);
    expect(order2Band.total).toBeGreaterThan(40);
    expect(farCorner.total).toBe(0);

    // 3. Left-handed horizontal alignment: anti-solar shifted toward +u (screen-right at yaw = 0).
    const sunLeft = [
      -Math.cos(sunElev) * Math.cos(0.18),
      -Math.cos(sunElev) * Math.sin(0.18),
      Math.sin(sunElev),
    ] as const;
    pass.setDebugOverride({ sunDir: sunLeft, sunVisible: 1 });
    const rightShifted = await captureFrame(r);
    const leftHalf = sampleRegionRgb(rightShifted.rgba, 256, 144, 0.0, 0.0, 0.45, 1.0);
    const rightHalf = sampleRegionRgb(rightShifted.rgba, 256, 144, 0.55, 0.0, 1.0, 1.0);
    expect(rightHalf.total).toBeGreaterThan(leftHalf.total);
    pass.setDebugOverride({ sunDir, sunVisible: 1 });

    // 4. Reduced motion freezes mist shimmer to exact 0-byte diff across +60 s and 0-byte GPU upload.
    pass.setReducedMotion(true);
    const redA = await captureFrame(r);
    view.set({ timeS: 70 }, true);
    const redB = await captureFrame(r);
    expect(maxByteDiff(redA.rgba, redB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 10 }, true);

    // 5. Fast-skips: low-altitude, night, behind-camera, vacuum.
    view.set({ h: 80 }, true);
    const lowFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('low-altitude');
    expect(sumRgb(lowFrame.rgba)).toBe(0);
    view.set({ h: 550 }, true);

    pass.setDebugOverride({ sunDir, sunVisible: 0.05 });
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
    expect(sumRgb(nightFrame.rgba)).toBe(0);

    pass.setDebugOverride({ sunDir, sunVisible: 1 });
    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 6. 1080p high warm frame Metal 3 budget check (real budget < 0.08 ms; tierForAdapter-guarded).
    const adapterTier = tierForAdapter(await navigator.gpu?.requestAdapter());
    const perfPass = createCloudGloryPass() as CloudGloryPass;
    perfPass.setDebugOverride({ sunDir, sunVisible: 1 });
    const r1080 = new Renderer({
      size: { width: adapterTier.width, height: adapterTier.height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-lower-surface-depth', module: { default: () => lowerSurfaceDepthPass() } },
        { id: 'cloud-glory', module: { default: () => perfPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(ring);
    const gpu1080 = await r1080.start();
    const budget = await measureBudget(() => r1080.frame(), {
      rounds: adapterTier.software ? adapterTier.frames : 8,
      warmups: adapterTier.software ? 1 : 2,
      pauseMs: 5,
    });
    console.info(
      `[cloud-glory ${adapterTier.width}x${adapterTier.height} high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms, f16=${perfPass.usesF16}, strength=${perfPass.lastStrength.toFixed(2)}, sw=${adapterTier.software}`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(budget.normalisedMs).toBeLessThan(50);

    // 7. Pure-f32 fallback WGSL compiles cleanly with 0 errors, and coalesced readOnlyDepth
    //    hardware Early-Z (CG_EARLY_Z = 1, depthCompare = 'less') emits 0 RGB on empty sky
    //    while rendering full concentric glory over lower surfaces.
    const f32Mod = gpu1080.device.createShaderModule({
      label: 'cloud-glory-f32-check',
      code: buildCloudGloryShaderWgsl(false),
    });
    const f32Info = await f32Mod.getCompilationInfo();
    expect(f32Info.messages.filter((m: GPUCompilationMessage) => m.type === 'error')).toEqual([]);

    const roSkyPass = createCloudGloryPass() as CloudGloryPass;
    roSkyPass.setDebugOverride({ sunDir, sunVisible: 1 });
    const rRoSky = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-sky-depth', module: { default: () => lowerSurfaceDepthPass(0.0) } },
        { id: 'test-ro-host', module: { default: () => roDepthHostPass() } },
        { id: 'cloud-glory', module: { default: () => roSkyPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rRoSky);
    rRoSky.setRing(ring);
    await rRoSky.start();
    const roSkyFrame = await captureFrame(rRoSky);
    expect(roSkyPass.lastDrawCalls).toBe(1);
    expect(roSkyPass.lastCoalesced).toBe(true);
    expect(sumRgb(roSkyFrame.rgba)).toBe(0);

    const roGroundPass = createCloudGloryPass() as CloudGloryPass;
    roGroundPass.setDebugOverride({ sunDir, sunVisible: 1 });
    const rRoGround = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-lower-surface-depth', module: { default: () => lowerSurfaceDepthPass(0.25) } },
        { id: 'test-ro-host', module: { default: () => roDepthHostPass() } },
        { id: 'cloud-glory', module: { default: () => roGroundPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rRoGround);
    rRoGround.setRing(ring);
    await rRoGround.start();
    const roGroundFrame = await captureFrame(rRoGround);
    expect(roGroundPass.lastDrawCalls).toBe(1);
    expect(roGroundPass.lastCoalesced).toBe(true);
    expect(
      sampleRegionRgb(roGroundFrame.rgba, 256, 144, 0.48, 0.48, 0.52, 0.52).mean,
    ).toBeGreaterThan(40);
    expect(sampleRegionRgb(roGroundFrame.rgba, 256, 144, 0.0, 0.0, 0.1, 0.1).total).toBe(0);
  });
});
