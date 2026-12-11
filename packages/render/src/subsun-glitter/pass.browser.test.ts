import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import { createSubsunGlitterPass, flag, SUBSUN_GLITTER_PASS_ORDER } from './pass.ts';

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

/** Clears scene depth to `depthValue` (`0.0` = empty open sky; `0.02` = distant sunlit ice-cloud deck). */
function sceneDepthStubPass(depthClearValue: number): RenderPass {
  return {
    name: 'test-subsun-glitter-depth-stub',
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

describe('SubsunGlitterPass (WebGPU, ?flags=subsun-glitter)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders stretched Subsun & plate-crystal mirror pillar over ice-cloud depth on Metal 3, stays 0-px over empty open sky, freezes exact 0-byte under reducedMotion, honors Option B Land vs Glass & skips night/vacuum/wrecked/looking-away with 0 GPU errors', async () => {
    const all = [{ id: 'subsun-glitter', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'subsun-glitter')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'subsun-glitter')).toBe(true);
    expect(SUBSUN_GLITTER_PASS_ORDER).toBe(PASS_ORDER.clouds + 5);

    const ring: RingSpec = { ...debugRing(), seed: 506315n };
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0.02 },
    };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    const oneillRing6: RingSpec = {
      ...ring,
      radiusM: 3200,
      circumferenceM: 2 * Math.PI * 3200,
      widthM: 24_000,
      ends: 'caps',
      bands: 6,
    };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 1200,
        yaw: 0,
        pitch: -0.7, // looking down at specular subsun (+x, -z)
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    // 1. Empty open sky (depth == 0.0): Subsun MUST render exact 0 pixels!
    const skyPass = createSubsunGlitterPass();
    skyPass.setDebugOverride({ sunDir: [0.76, 0.0, 0.65], sunVisible: 1.0, skyLight: 1.0 });
    const rSky = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-empty-sky', module: { default: () => sceneDepthStubPass(0.0) } },
        { id: 'subsun-glitter', module: { default: () => skyPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rSky);
    rSky.setRing(ring);
    await rSky.start();
    const skyFrame = await captureFrame(rSky);
    expect(skyPass.getStats().drawCalls).toBe(1);
    expect(rgbTotals(skyFrame.rgba).total).toBe(0);

    // 2. Sunlit ice-cloud / terrain depth (`depth = 0.02`): renders Subsun + Mirror Pillar + Crystal Glitter!
    const pass = createSubsunGlitterPass();
    pass.setDebugOverride({ sunDir: [0.76, 0.0, 0.65], sunVisible: 1.0, skyLight: 1.0 });
    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-cloud-deck', module: { default: () => sceneDepthStubPass(0.02) } },
        { id: 'subsun-glitter', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    const t0Frame = await captureFrame(r);
    const t0Stats = pass.getStats();
    const t0Rgb = rgbTotals(t0Frame.rgba);
    expect(t0Stats.drawCalls).toBe(1);
    expect(t0Rgb.lit).toBeGreaterThan(400);

    // 3. Plate-crystal glitter shimmers over time; reducedMotion freezes exact 0 bytes across +60 s.
    view.set({ timeS: 26.0 }, true);
    const t1Frame = await captureFrame(r);
    expect(diffRgbPixels(t0Frame.rgba, t1Frame.rgba)).toBeGreaterThan(20);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rm0 = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const rm1 = await captureFrame(r);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
    expect(diffRgbPixels(rm0.rgba, rm1.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 4. O'Neill Option B: Land Strip renders humid ice-cloud subsun; Glass Window Strip suppresses it cleanly!
    r.setRing(oneillRing6);
    const circ = oneillRing6.circumferenceM;
    pass.setDebugOverride({ sunDir: [0.0, 0.0, 1.0], sunVisible: 1.0, skyLight: 1.0 });
    view.set({ s: circ * (1 / 12), u: 0, h: 600, yaw: 0, pitch: -1.45, timeS: 10.0 }, true);
    const landFrame = await captureFrame(r);
    expect(rgbTotals(landFrame.rgba).lit).toBeGreaterThan(300);

    view.set({ s: circ * (3 / 12), u: 0, h: 600, yaw: 0, pitch: -1.45, timeS: 10.0 }, true);
    const glassFrame = await captureFrame(r);
    expect(rgbTotals(glassFrame.rgba).lit).toBeLessThan(rgbTotals(landFrame.rgba).lit * 0.15);

    // 5. Strict 0-draw & 0-px skips: night, vacuum, wrecked, looking away.
    pass.setDebugOverride({ sunDir: [0.76, 0.0, 0.65], sunVisible: 1.0, skyLight: 1.0 });
    view.set({ s: 1200, u: 0, h: 1200, yaw: 0, pitch: -0.7, timeS: 10.0 }, true);
    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('vacuum');
    expect(rgbTotals(vacFrame.rgba).total).toBe(0);

    r.setRing(wreckedRing);
    const wrkFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('wrecked');
    expect(rgbTotals(wrkFrame.rgba).total).toBe(0);

    r.setRing(ring);
    pass.setDebugOverride({ sunDir: [0.76, 0.0, -0.35], sunVisible: 0.0, skyLight: 0.1 });
    const nightFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('night');
    expect(rgbTotals(nightFrame.rgba).total).toBe(0);

    pass.setDebugOverride({ sunDir: [0.76, 0.0, 0.65], sunVisible: 1.0, skyLight: 1.0 });
    view.set({ yaw: Math.PI, pitch: 0.65 }, true);
    const awayFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('looking-away');
    expect(rgbTotals(awayFrame.rgba).total).toBe(0);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const ring: RingSpec = { ...debugRing(), seed: 506315n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 1200,
        yaw: 0,
        pitch: -0.7,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createSubsunGlitterPass();
    probePass.setDebugOverride({ sunDir: [0.76, 0.0, 0.65], sunVisible: 1.0, skyLight: 1.0 });
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-cloud-deck', module: { default: () => sceneDepthStubPass(0.02) } },
        { id: 'subsun-glitter', module: { default: () => probePass, flag } },
      ],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createSubsunGlitterPass();
    benchPass.setDebugOverride({ sunDir: [0.76, 0.0, 0.65], sunVisible: 1.0, skyLight: 1.0 });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-cloud-deck', module: { default: () => sceneDepthStubPass(0.02) } },
        { id: 'subsun-glitter', module: { default: () => benchPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    for (let i = 0; i < 4; i++) {
      rBench.frame(500 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    const hist = obs.hist('gpu.subsun-glitter');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(1000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    const stats = benchPass.getStats();
    expect(stats.drawCalls).toBe(1);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      // Real budget: <= 0.15 ms on hardware GPU (10x CI cap = 1.50 ms; SwiftShader cap = 25.0 ms).
      console.info(
        `gpu.subsun-glitter ${isSoftware ? '320x180' : '1080p'} high (f16=${stats.usingF16}, sw=${isSoftware}, calls=${stats.drawCalls}, coalesced=${stats.lastCoalesced}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.subsun-glitter',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 1.5,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }
  });
});
