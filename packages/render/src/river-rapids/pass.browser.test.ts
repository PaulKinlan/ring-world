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
import { createRiverRapidsPass, flag, RIVER_RAPIDS_PASS_ORDER } from './pass.ts';
import type { RiverRapidsHeightSampler } from './placement.ts';

/** Straight narrow braided river channel running along +s (`|u| < 24 m` water, `+5 m` banks). */
const riverChannelSampler: RiverRapidsHeightSampler = (_ring, _s, u) =>
  Math.abs(u) < 24 ? -1.8 : 5.0;

/** Wide open ocean (`-3.0 m` everywhere, no banks). */
const openOceanSampler: RiverRapidsHeightSampler = () => -3.0;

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
    name: 'test-river-rapids-depth-occluder',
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

describe('RiverRapidsPass (WebGPU, ?flags=river-rapids)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders flowing sunlit whitewater chevrons on Metal 3, hits warm 0-probe cache, freezes under reducedMotion, excludes open ocean & O’Neill Option B windows, and honors reversed-Z occlusion with 0 GPU errors', async () => {
    const all = [{ id: 'river-rapids', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'river-rapids')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'river-rapids')).toBe(true);
    expect(RIVER_RAPIDS_PASS_ORDER).toBe(PASS_ORDER.clouds + 59);

    const ring = { ...debugRing(), seed: 506369n };
    const vacuumRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    const oneillRing: RingSpec = {
      ...ring,
      radiusM: 3200,
      circumferenceM: 2 * Math.PI * 3200,
      widthM: 24000,
      ends: 'caps',
      bands: 6,
    };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 45,
        yaw: 0,
        pitch: -0.28,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const pass = createRiverRapidsPass({
      heightSampler: riverChannelSampler,
      packOptions: { spawnChance: 1 },
    });
    pass.setDebugOverride({ sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 });

    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'river-rapids', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Airless, wrecked, high-altitude, and wide open ocean fast-skip with 0 draws & 0 RGB.
    const vacFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('vacuum');
    expect(rgbTotals(vacFrame.rgba).total).toBe(0);

    r.setRing(wreckedRing);
    const wrkFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('wrecked');
    expect(rgbTotals(wrkFrame.rgba).total).toBe(0);

    r.setRing(ring);
    view.set({ h: 1800 }, true);
    const highFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('high-altitude');
    expect(rgbTotals(highFrame.rgba).total).toBe(0);

    view.set({ h: 45 }, true);
    pass.setHeightSampler(openOceanSampler);
    const oceanFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('no-channels');
    expect(rgbTotals(oceanFrame.rgba).total).toBe(0);

    // 2. O'Neill Option B Window Strip skips with 0 draws & 0 RGB; Land Strip renders cleanly.
    pass.setHeightSampler(riverChannelSampler);
    r.setRing(oneillRing);
    const circ = oneillRing.circumferenceM;
    view.set({ s: circ * (3 / 12), u: 0, h: 45, timeS: 10.0 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(rgbTotals(winFrame.rgba).total).toBe(0);

    view.set({ s: circ * (1 / 12), u: 0, h: 45, timeS: 10.0 }, true);
    const landFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.visibleCount).toBeGreaterThan(0);
    expect(rgbTotals(landFrame.rgba).lit).toBeGreaterThan(250);

    // 2b. Defaulted O'Neill Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted `bands`):
    // window strip -> exact 0 draws / 0 RGB, land strip -> active!
    const defB: RingSpec = {
      ...oneillRing,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    r.setRing(defB);
    view.set({ s: circ * (3 / 12), u: 0, h: 45, timeS: 10.0 }, true);
    const defWinFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(rgbTotals(defWinFrame.rgba).total).toBe(0);
    view.set({ s: circ * (1 / 12), u: 0, h: 45, timeS: 10.0 }, true);
    const defLandFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(1);
    expect(rgbTotals(defLandFrame.rgba).lit).toBeGreaterThan(250);

    // 3. Daylight ring river channel: sunlit silver-white foam renders, 2nd frame hits warm 0-probe cache,
    // live current scrolls RGB pixels across +8 s, and reducedMotion freezes to exact 0 changed pixels.
    r.setRing(ring);
    view.set({ s: 0, u: 0, h: 45, timeS: 10.0 }, true);
    const t0Frame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.visibleCount).toBeGreaterThan(8);
    expect(pass.stats.cacheHit).toBe(false);
    expect(rgbTotals(t0Frame.rgba).lit).toBeGreaterThan(400);

    view.set({ timeS: 18.0 }, true);
    const t1Frame = await captureFrame(r);
    expect(pass.stats.cacheHit).toBe(true);
    expect(pass.stats.probesThisFrame).toBe(0);
    expect(diffRgbPixels(t0Frame.rgba, t1Frame.rgba)).toBeGreaterThan(150);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rm0 = await captureFrame(r);
    view.set({ timeS: 18.0 }, true);
    const rm1 = await captureFrame(r);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(diffRgbPixels(rm0.rgba, rm1.rgba)).toBe(0);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // 4. Reversed-Z foreground occlusion (depth = 0.5) guarantees exact 0-pixel bleed.
    const occPass = createRiverRapidsPass({
      heightSampler: riverChannelSampler,
      packOptions: { spawnChance: 1 },
    });
    occPass.setDebugOverride({ sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => depthOccluderPass(0.5) } },
        { id: 'river-rapids', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.stats.drawCalls).toBe(1);
    expect(rgbTotals(occFrame.rgba).total).toBe(0);
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const ring = { ...debugRing(), seed: 506369n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 45,
        yaw: 0,
        pitch: -0.28,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createRiverRapidsPass({
      heightSampler: riverChannelSampler,
      packOptions: { spawnChance: 1 },
    });
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'river-rapids', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createRiverRapidsPass({
      heightSampler: riverChannelSampler,
      packOptions: { spawnChance: 1 },
    });
    benchPass.setDebugOverride({ sunDir: [0.85, 0.2, 0.48], sunVisible: 1.0, skyLight: 0.9 });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'river-rapids', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    for (let i = 0; i < 4; i++) {
      rBench.frame(500 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    const hist = obs.hist('gpu.river-rapids');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(1000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(benchPass.stats.drawCalls).toBe(1);
    expect(benchPass.stats.visibleCount).toBeGreaterThan(0);
    expect(benchPass.stats.cacheHit).toBe(true);
    expect(benchPass.stats.probesThisFrame).toBe(0);
    expect(benchPass.stats.lastUsedF16).toBe(benchPass.usingF16);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      // Real budget: <= 0.20 ms standalone 1080p (< 0.05 ms coalesced; ~0.111 ms isolated) on hardware GPU; Rule-9 10x CI cap = 2.0 ms HW / 25.0 ms SwiftShader.
      console.info(
        `gpu.river-rapids ${isSoftware ? '320x180' : '1080p'} high (f16=${benchPass.stats.usedF16}, sw=${isSoftware}, drawn=${benchPass.stats.visibleCount}, calls=${benchPass.stats.drawCalls}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.river-rapids',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 2.0,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }
  });
});
