import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createNoctilucentCloudsPass, flag, NOCTILUCENT_CLOUDS_PASS_ORDER } from './pass.ts';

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
    name: 'test-noctilucent-depth-occluder',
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

describe('NoctilucentCloudsPass (WebGPU, ?flags=noctilucent-clouds)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders electric-blue mesospheric wave bands on Metal 3, varies per seed, freezes under reducedMotion, skips closed cylinders/daylight/deep-night, and honors reversed-Z occlusion with 0 GPU errors', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'noctilucent-clouds')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'noctilucent-clouds')).toBe(
      true,
    );
    expect(NOCTILUCENT_CLOUDS_PASS_ORDER).toBe(PASS_ORDER.clouds + 56);

    const ring = { ...debugRing(), seed: 506366n };
    const ringAlt = { ...ring, seed: 888999777n };
    const vacuumRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    const cylinderRing: RingSpec = { ...ring, ends: 'caps', bands: 6 };

    const twilightSun: [number, number, number] = [Math.cos(-0.175), 0, Math.sin(-0.175)];
    const daylightSun: [number, number, number] = [Math.cos(0.15), 0, Math.sin(0.15)];
    const deepNightSun: [number, number, number] = [Math.cos(-0.42), 0, Math.sin(-0.42)];

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 350,
        yaw: 0,
        pitch: 0.14,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const pass = createNoctilucentCloudsPass();
    pass.setDebugOverride({ sunDir: twilightSun });

    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'noctilucent-clouds', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Airless, wrecked, closed O'Neill cylinder, daylight, deep-night & away-from-solar-horizon fast-skip with 0 draws & 0 RGB.
    const vacFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('vacuum');
    expect(rgbTotals(vacFrame.rgba).total).toBe(0);

    r.setRing(wreckedRing);
    const wrkFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('wrecked');
    expect(rgbTotals(wrkFrame.rgba).total).toBe(0);

    r.setRing(cylinderRing);
    const cylFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('cylinder');
    expect(rgbTotals(cylFrame.rgba).total).toBe(0);

    r.setRing(ring);
    pass.setDebugOverride({ sunDir: daylightSun });
    const dayFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('daylight');
    expect(rgbTotals(dayFrame.rgba).total).toBe(0);

    pass.setDebugOverride({ sunDir: deepNightSun });
    const nightFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('deep-night');
    expect(rgbTotals(nightFrame.rgba).total).toBe(0);

    pass.setDebugOverride({ sunDir: twilightSun });
    view.set({ yaw: Math.PI, pitch: 0.14 }, true);
    const awayFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('away-from-solar-horizon');
    expect(rgbTotals(awayFrame.rgba).total).toBe(0);

    // 2. Deep-twilight electric-blue noctilucent wave bands render cleanly (B > G > R).
    view.set({ yaw: 0, pitch: 0.14, timeS: 10.0 }, true);
    const t0Frame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastSkipReason).toBe('ok');
    expect(pass.stats.lastStrength).toBeGreaterThan(0.8);
    const t0Stats = rgbTotals(t0Frame.rgba);
    expect(t0Stats.lit).toBeGreaterThan(1500);
    expect(t0Stats.b).toBeGreaterThan(t0Stats.g * 1.1);
    expect(t0Stats.g).toBeGreaterThan(t0Stats.r * 1.25);

    // 3. Distinct per-seed wave pattern.
    r.setRing(ringAlt);
    const altFrame = await captureFrame(r);
    expect(diffRgbPixels(t0Frame.rgba, altFrame.rgba)).toBeGreaterThan(500);
    r.setRing(ring);

    // 4. Live mesospheric wave drift changes RGB across +90 s; reducedMotion freezes to exact 0 changed pixels.
    view.set({ timeS: 100.0 }, true);
    const t1Frame = await captureFrame(r);
    expect(diffRgbPixels(t0Frame.rgba, t1Frame.rgba)).toBeGreaterThan(200);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rm0 = await captureFrame(r);
    view.set({ timeS: 100.0 }, true);
    const rm1 = await captureFrame(r);
    expect(diffRgbPixels(rm0.rgba, rm1.rgba)).toBe(0);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // 5. Reversed-Z foreground occlusion (depth = 0.25) guarantees exact 0-pixel bleed.
    const occPass = createNoctilucentCloudsPass();
    occPass.setDebugOverride({ sunDir: twilightSun });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => depthOccluderPass(0.25) } },
        { id: 'noctilucent-clouds', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.stats.drawCalls).toBe(1);
    expect(rgbTotals(occFrame.rgba).total).toBe(0);

    // 6. Standalone beginRenderPass fallback (without sharedColorPass) renders cleanly under HiFi-TAA internal size.
    const soloPass = createNoctilucentCloudsPass();
    soloPass.setDebugOverride({ sunDir: twilightSun });
    const soloTex = device?.createTexture({
      size: [128, 72],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const soloDepth = device?.createTexture({
      size: [128, 72],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    if (device && soloTex && soloDepth) {
      try {
        await soloPass.init(device, ring);
        device.pushErrorScope('validation');
        const enc = device.createCommandEncoder();
        const depthClr = enc.beginRenderPass({
          colorAttachments: [
            {
              view: soloTex.createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
            },
          ],
          depthStencilAttachment: {
            view: soloDepth.createView(),
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
        depthClr.end();
        soloPass.encode({
          encoder: enc,
          colorView: soloTex.createView(),
          depthView: soloDepth.createView(),
          width: 128,
          height: 72,
          timeS: 10.0,
          ring,
          view: {
            ts0: 0,
            s: 0,
            u: 0,
            h: 350,
            yaw: 0,
            pitch: 0.14,
            fovRad: 1.15,
            timeS: 10.0,
            pitchDeg: 8,
            yawDeg: 0,
            roll: 0,
            maxSlope: 0,
            vS: 0,
            vU: 0,
            vH: 0,
          } as never,
          targets: { internalWidth: 96, internalHeight: 54 },
        } as never);
        device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();
        expect(await device.popErrorScope()).toBeNull();
        expect(soloPass.stats.drawCalls).toBe(1);
        expect(soloPass.stats.lastCoalesced).toBe(false);
      } finally {
        soloPass.destroy();
        soloTex.destroy();
        soloDepth.destroy();
      }
    }
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const ring = { ...debugRing(), seed: 506366n };
    const twilightSun: [number, number, number] = [Math.cos(-0.175), 0, Math.sin(-0.175)];
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 350,
        yaw: 0,
        pitch: 0.14,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createNoctilucentCloudsPass();
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'noctilucent-clouds', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createNoctilucentCloudsPass();
    benchPass.setDebugOverride({ sunDir: twilightSun });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'noctilucent-clouds', module: { default: () => benchPass, flag } }],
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
    const hist = obs.hist('gpu.noctilucent-clouds');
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
      // Real budget: < 0.08 ms standalone 1080p (< 0.04 ms coalesced) on hardware GPU (10x CI cap = 0.80 ms; SwiftShader cap = 25.0 ms).
      console.info(
        `gpu.noctilucent-clouds ${isSoftware ? '320x180' : '1080p'} high (f16=${benchPass.stats.usedF16}, sw=${isSoftware}, calls=${benchPass.stats.drawCalls}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      expect(p50).toBeLessThan(isSoftware ? 25.0 : 0.8);
    }
  });
});
