import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createHaloSundogsPass, flag, HALO_SUNDOGS_PASS_ORDER } from './pass.ts';

function rgbRegion(
  rgba: Uint8Array,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { r: number; g: number; b: number; total: number; lit: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      const cr = rgba[i] ?? 0;
      const cg = rgba[i + 1] ?? 0;
      const cb = rgba[i + 2] ?? 0;
      r += cr;
      g += cg;
      b += cb;
      if (cr + cg + cb > 6) lit++;
    }
  }
  return { r, g, b, total: r + g + b, lit };
}

function rgbTotals(rgba: Uint8Array): {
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
    const cr = rgba[i] ?? 0;
    const cg = rgba[i + 1] ?? 0;
    const cb = rgba[i + 2] ?? 0;
    r += cr;
    g += cg;
    b += cb;
    if (cr + cg + cb > 6) lit++;
  }
  return { r, g, b, total: r + g + b, lit };
}

function diffRgbPixels(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
      changed++;
    }
  }
  return changed;
}

function depthOccluderPass(depthClearValue: number): RenderPass {
  return {
    name: 'test-halo-sundogs-depth-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('HaloSundogsPass (WebGPU, ?flags=halo-sundogs)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders prismatic 22-deg halo, twin sun dogs & upper tangent arc on Metal 3, freezes under reducedMotion, honors O’Neill A/B & reversed-Z occlusion with 0 GPU errors', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'halo-sundogs')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'halo-sundogs')).toBe(true);
    expect(HALO_SUNDOGS_PASS_ORDER).toBe(PASS_ORDER.clouds + 50);

    const ring = { ...debugRing(), seed: 506360n };
    const vacuumRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    const optionARing: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 1,
    };
    const optionBRing: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
    };

    const sunElev = 0.28; // ~16.0 deg
    const sunDir: [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];
    const width = 256;
    const height = 144;

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 650,
        yaw: 0,
        pitch: sunElev,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const pass = createHaloSundogsPass();
    pass.setDebugOverride({ sunDir, sunVisible: 1.0, overcast: 0.0 });

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'halo-sundogs', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Airless, wrecked, O'Neill Option A, overcast, night, and away-from-sun fast-skip with 0 draws & 0 RGB.
    const vacFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('vacuum');
    expect(rgbTotals(vacFrame.rgba).total).toBe(0);

    r.setRing(wreckedRing);
    const wrkFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('wrecked');
    expect(rgbTotals(wrkFrame.rgba).total).toBe(0);

    r.setRing(optionARing);
    const optAFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('cylinder-enclosed');
    expect(rgbTotals(optAFrame.rgba).total).toBe(0);

    r.setRing(ring);
    pass.setDebugOverride({ overcast: 0.95 });
    const ocFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('overcast');
    expect(rgbTotals(ocFrame.rgba).total).toBe(0);

    pass.setDebugOverride({ overcast: 0.0, sunVisible: 0.0 });
    const nightFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('night');
    expect(rgbTotals(nightFrame.rgba).total).toBe(0);

    pass.setDebugOverride({ sunVisible: 1.0 });
    view.set({ yaw: Math.PI, pitch: 0 }, true);
    const awayFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('away-from-sun');
    expect(rgbTotals(awayFrame.rgba).total).toBe(0);

    // 2. O'Neill Option B (open glass strips) renders cleanly.
    view.set({ yaw: 0, pitch: sunElev, timeS: 10.0 }, true);
    r.setRing(optionBRing);
    const optBFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastSkipReason).toBe('ok');
    expect(rgbTotals(optBFrame.rgba).lit).toBeGreaterThan(80);

    // 3. Daylight ring: verify inner dark sky gap, twin prismatic parhelia sun dogs & 12-o'clock upper tangent arc.
    r.setRing(ring);
    const t0Frame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastSkipReason).toBe('ok');
    expect(pass.stats.lastStrength).toBeGreaterThan(0.5);

    const centerGap = rgbRegion(t0Frame.rgba, width, 120, 64, 136, 80);
    const leftDog = rgbRegion(t0Frame.rgba, width, 72, 64, 92, 80);
    const rightDog = rgbRegion(t0Frame.rgba, width, 164, 64, 184, 80);
    const topArc = rgbRegion(t0Frame.rgba, width, 118, 19, 138, 35);
    const bottomHalo = rgbRegion(t0Frame.rgba, width, 118, 109, 138, 125);

    expect(centerGap.total).toBe(0);
    expect(leftDog.lit).toBeGreaterThan(20);
    expect(rightDog.lit).toBeGreaterThan(20);
    expect(leftDog.total).toBeGreaterThan(bottomHalo.total * 1.4);
    expect(rightDog.total).toBeGreaterThan(bottomHalo.total * 1.4);
    // Upper tangent arc crown at 12 o'clock must be strictly brighter than the 6-o'clock bottom halo.
    expect(topArc.lit).toBeGreaterThan(10);
    expect(topArc.total).toBeGreaterThan(bottomHalo.total * 1.25);

    // Prismatic dispersion across the right sun dog: warm red inner edge -> cool blue-white outer tail.
    const dogInner = rgbRegion(t0Frame.rgba, width, 171, 69, 174, 75);
    const dogOuter = rgbRegion(t0Frame.rgba, width, 177, 69, 183, 75);
    expect(dogInner.r).toBeGreaterThan(dogInner.b);
    expect(dogOuter.b / Math.max(1, dogOuter.r)).toBeGreaterThan(
      dogInner.b / Math.max(1, dogInner.r),
    );

    // 4. Live cirrus shimmer changes RGB across +60 s; reducedMotion freezes to exact 0 changed pixels.
    view.set({ timeS: 70.0 }, true);
    const t1Frame = await captureFrame(r);
    expect(diffRgbPixels(t0Frame.rgba, t1Frame.rgba)).toBeGreaterThan(0);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rm0 = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const rm1 = await captureFrame(r);
    expect(diffRgbPixels(rm0.rgba, rm1.rgba)).toBe(0);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // 5. Reversed-Z foreground occlusion (depth = 0.25) guarantees exact 0-pixel bleed.
    const occPass = createHaloSundogsPass();
    occPass.setDebugOverride({ sunDir, sunVisible: 1.0, overcast: 0.0 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => depthOccluderPass(0.25) } },
        { id: 'halo-sundogs', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.stats.drawCalls).toBe(1);
    expect(rgbTotals(occFrame.rgba).total).toBe(0);

    // 6. Coalesced hasReadOnlyDepth: true Early-Z (`HS_HW_DEPTH=1`, `greater-equal`): 0 leak on occluded terrain + sky parity
    const wrapRoDepth = (inner: ReturnType<typeof createHaloSundogsPass>): RenderPass => ({
      name: 'test-ro-host-wrap',
      order: HALO_SUNDOGS_PASS_ORDER,
      async init(gpu, rSpec) {
        await inner.init(gpu, rSpec);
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
    const roOccPass = createHaloSundogsPass();
    roOccPass.setDebugOverride({ sunDir, sunVisible: 1.0, overcast: 0.0 });
    view.set({ yaw: 0, pitch: sunElev, fovRad: 1.15, timeS: 10.0 }, true);
    const rRoOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => depthOccluderPass(0.25) } },
        { id: 'halo-sundogs', module: { default: () => wrapRoDepth(roOccPass), flag } },
      ],
      quality: 'high',
    });
    renderers.push(rRoOcc);
    rRoOcc.setRing(ring);
    await rRoOcc.start();
    const roOccFrame = await captureFrame(rRoOcc);
    expect(roOccPass.stats.lastCoalesced).toBe(true);
    expect(roOccPass.stats.drawCalls).toBe(1);
    expect(rgbTotals(roOccFrame.rgba).total).toBe(0);

    const roSkyPass = createHaloSundogsPass();
    roSkyPass.setDebugOverride({ sunDir, sunVisible: 1.0, overcast: 0.0 });
    const rRoSky = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'halo-sundogs', module: { default: () => wrapRoDepth(roSkyPass), flag } }],
      quality: 'high',
    });
    renderers.push(rRoSky);
    rRoSky.setRing(ring);
    await rRoSky.start();
    const roSkyFrame = await captureFrame(rRoSky);
    expect(roSkyPass.stats.lastCoalesced).toBe(true);
    expect(roSkyPass.stats.drawCalls).toBe(1);
    expect(rgbTotals(roSkyFrame.rgba).lit).toBeGreaterThan(80);
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const ring = { ...debugRing(), seed: 506360n };
    const sunElev = 0.28;
    const sunDir: [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 650,
        yaw: 0,
        pitch: sunElev,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createHaloSundogsPass();
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'halo-sundogs', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createHaloSundogsPass();
    benchPass.setDebugOverride({ sunDir, sunVisible: 1.0, overcast: 0.0 });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'halo-sundogs', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    // Warm up 4 frames so pipeline-cache jitter does not skew steady-state GPU timestamps.
    for (let i = 0; i < 4; i++) {
      rBench.frame(500 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    const hist = obs.hist('gpu.halo-sundogs');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(1000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(benchPass.stats.drawCalls).toBe(1);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      // Real budget: < 0.07 ms standalone 1080p (< 0.04 ms coalesced) on hardware GPU (10x CI cap = 0.50 ms; SwiftShader cap = 25.0 ms).
      console.info(
        `gpu.halo-sundogs ${isSoftware ? '320x180' : '1080p'} high (f16=${benchPass.stats.usedF16}, sw=${isSoftware}, calls=${benchPass.stats.drawCalls}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      expect(p50).toBeLessThan(isSoftware ? 25.0 : 0.5);
    }
  });
});
