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
import { createLangmuirFoamPass, flag, LANGMUIR_FOAM_PASS_ORDER } from './pass.ts';
import { LANGMUIR_FOAM_MAX_ALT_M, type LangmuirFoamHeightSampler } from './placement.ts';

/** Open-ring ocean (-24 m depth everywhere). */
const openOceanSampler: LangmuirFoamHeightSampler = () => -24;
/** Dry upland terrain (+22 m everywhere, zero open water). */
const dryLandSampler: LangmuirFoamHeightSampler = () => 22;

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
    name: 'test-langmuir-foam-depth-occluder',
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

describe('LangmuirFoamPass (WebGPU, ?flags=langmuir-foam)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders wind-aligned open-ocean Langmuir foam lanes & whitecaps on Metal 3, hits warm 0-probe cache, freezes under reducedMotion, animates when unreduced, excludes arid/vacuum/wrecked/calm/high-alt/land/O’Neill windows, and honors reversed-Z occlusion with 0 GPU errors', async () => {
    const all = [{ id: 'langmuir-foam', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'langmuir-foam')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'langmuir-foam')).toBe(true);
    expect(LANGMUIR_FOAM_PASS_ORDER).toBe(PASS_ORDER.clouds + 81);

    const oceanRing: RingSpec = {
      ...debugRing(),
      seed: 506391n,
      generator: 'ring-v1',
    };
    const saltRing: RingSpec = { ...oceanRing, generator: 'salt-flats-v1' };
    const vacuumRing: RingSpec = {
      ...oceanRing,
      atmosphere: { ...oceanRing.atmosphere, density: 0 },
    };
    const wreckedRing: RingSpec = { ...oceanRing, condition: 'wrecked' };
    const oneillRing: RingSpec = {
      ...oceanRing,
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
        s: 1200,
        u: 0,
        h: 160,
        yaw: 0,
        pitch: -0.34,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const pass = createLangmuirFoamPass({
      heightSampler: openOceanSampler,
      packOptions: { spawnChance: 0.9 },
    });
    pass.setDebugOverride({
      sunDir: [0.8, 0.25, 0.55],
      sunVisible: 0.95,
      skyLight: 0.9,
      windSpeedMps: 11.0,
      windAngleRad: 0.15,
    });

    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'langmuir-foam', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(saltRing);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Strict 0-draw & 0-px skips: arid, vacuum, wrecked, calm-wind, high-altitude, dry land.
    const saltFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('arid-biome');
    expect(rgbTotals(saltFrame.rgba).total).toBe(0);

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

    r.setRing(oceanRing);
    pass.setDebugOverride({ windSpeedMps: 1.0 });
    const calmFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('calm-wind');
    expect(rgbTotals(calmFrame.rgba).total).toBe(0);
    pass.setDebugOverride({ windSpeedMps: 11.0 });

    view.set({ h: LANGMUIR_FOAM_MAX_ALT_M + 100 }, true);
    const highFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('high-altitude');
    expect(rgbTotals(highFrame.rgba).total).toBe(0);

    view.set({ h: 160 }, true);
    pass.setHeightSampler(dryLandSampler);
    const dryFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('no-open-water');
    expect(rgbTotals(dryFrame.rgba).total).toBe(0);

    // 2. O'Neill Option B Window Strip (recessed -8 m glass!) skips with 0 draws & 0 RGB;
    // Land Strip renders open-ocean Langmuir foam cleanly.
    pass.setHeightSampler(() => -8);
    r.setRing(oneillRing);
    const circ = oneillRing.circumferenceM;
    view.set({ s: circ * (3 / 12), u: 0, h: 160, timeS: 10.0 }, true);
    const winFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(rgbTotals(winFrame.rgba).total).toBe(0);

    // Defaulted capped `oneill-banded-v1` (omitted `bands`) also excludes recessed -8 m glass strips
    const { bands: _omittedBands, ...oneillNoBands } = oneillRing;
    r.setRing({ ...oneillNoBands, generator: 'oneill-banded-v1' });
    const defWinFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(rgbTotals(defWinFrame.rgba).total).toBe(0);
    r.setRing(oneillRing);

    view.set({ s: circ * (1 / 12), u: 0, h: 160, timeS: 10.0 }, true);
    const landFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(1);
    expect(pass.getStats().visibleCount).toBeGreaterThan(0);
    expect(rgbTotals(landFrame.rgba).lit).toBeGreaterThan(200);

    // 3. Open-ring ocean: wind-aligned foam lanes render, 2nd frame hits warm 0-probe cache,
    // animated downwind advection changes pixels across time, and reducedMotion freezes to 0 px.
    pass.setHeightSampler(openOceanSampler);
    r.setRing(oceanRing);
    view.set({ s: 1200, u: 0, h: 160, timeS: 10.0 }, true);
    const t0Frame = await captureFrame(r);
    const t0Stats = pass.getStats();
    const t0Rgb = rgbTotals(t0Frame.rgba);
    expect(t0Stats.drawCalls).toBe(1);
    expect(t0Stats.visibleCount).toBeGreaterThan(12);
    expect(t0Stats.cacheHit).toBe(false);
    expect(t0Rgb.lit).toBeGreaterThan(250);
    // Crisp aerated ocean-foam white/cyan tint: B & G >= 0.90 * R.
    expect(t0Rgb.b).toBeGreaterThanOrEqual(t0Rgb.r * 0.95);
    expect(t0Rgb.g).toBeGreaterThanOrEqual(t0Rgb.r * 0.92);

    view.set({ timeS: 22.0 }, true);
    const t1Frame = await captureFrame(r);
    expect(pass.getStats().cacheHit).toBe(true);
    expect(pass.getStats().probesThisFrame).toBe(0);
    expect(diffRgbPixels(t0Frame.rgba, t1Frame.rgba)).toBeGreaterThan(80);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rm0 = await captureFrame(r);
    view.set({ timeS: 45.0 }, true);
    const rm1 = await captureFrame(r);
    expect(diffRgbPixels(rm0.rgba, rm1.rgba)).toBe(0);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // 4. Reversed-Z foreground occlusion (depth = 0.5) guarantees exact 0-pixel bleed.
    const occPass = createLangmuirFoamPass({
      heightSampler: openOceanSampler,
      packOptions: { spawnChance: 0.9 },
    });
    occPass.setDebugOverride({
      sunDir: [0.8, 0.25, 0.55],
      sunVisible: 0.95,
      skyLight: 0.9,
      windSpeedMps: 11.0,
    });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => depthOccluderPass(0.5) } },
        { id: 'langmuir-foam', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(oceanRing);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.getStats().drawCalls).toBe(1);
    expect(rgbTotals(occFrame.rgba).total).toBe(0);
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const oceanRing: RingSpec = {
      ...debugRing(),
      seed: 506391n,
      generator: 'ring-v1',
    };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 160,
        yaw: 0,
        pitch: -0.34,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createLangmuirFoamPass({
      heightSampler: openOceanSampler,
      packOptions: { spawnChance: 0.9 },
    });
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'langmuir-foam', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(oceanRing);
    await probe.start();

    const benchPass = createLangmuirFoamPass({
      heightSampler: openOceanSampler,
      packOptions: { spawnChance: 0.9 },
    });
    benchPass.setDebugOverride({
      sunDir: [0.8, 0.25, 0.55],
      sunVisible: 0.95,
      skyLight: 0.9,
      windSpeedMps: 11.0,
    });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'langmuir-foam', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(oceanRing);
    await rBench.start();

    for (let i = 0; i < 4; i++) {
      rBench.frame(500 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    const hist = obs.hist('gpu.langmuir-foam');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(1000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    const stats = benchPass.getStats();
    expect(stats.drawCalls).toBe(1);
    expect(stats.visibleCount).toBeGreaterThan(0);
    expect(stats.cacheHit).toBe(true);
    expect(stats.probesThisFrame).toBe(0);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      // Real budget: <= 0.20 ms standalone 1080p (<= 0.08 ms coalesced; ~0.166 ms isolated) on hardware GPU; Rule-9 10x CI cap = 2.0 ms HW / 25.0 ms SwiftShader.
      console.info(
        `gpu.langmuir-foam ${isSoftware ? '320x180' : '1080p'} high (f16=${stats.usedF16}, sw=${isSoftware}, drawn=${stats.visibleCount}, calls=${stats.drawCalls}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.langmuir-foam',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 2.0,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }
  });
});
