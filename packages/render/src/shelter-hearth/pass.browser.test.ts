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
import {
  createShelterHearthPass,
  flag,
  SHELTER_HEARTH_FIRELIGHT_SHADER_WGSL,
  SHELTER_HEARTH_PASS_ORDER,
  SHELTER_HEARTH_SHADER_F16_WGSL,
  SHELTER_HEARTH_SHADER_WGSL,
} from './pass.ts';
import {
  SHELTER_HEARTH_MAX_AGL_M,
  type ShelterHearthHeightSampler,
  type ShelterHearthSource,
} from './types.ts';

const flatCampgroundSampler: ShelterHearthHeightSampler = () => 10;

function rgbTotals(
  rgba: Uint8Array,
  width: number,
  rowStart = 0,
  rowEnd?: number,
): { r: number; g: number; b: number; total: number; lit: number } {
  const height = Math.floor(rgba.length / (width * 4));
  const y0 = Math.max(0, rowStart);
  const y1 = Math.min(height, rowEnd ?? height);
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const cr = rgba[idx] ?? 0;
      const cg = rgba[idx + 1] ?? 0;
      const cb = rgba[idx + 2] ?? 0;
      r += cr;
      g += cg;
      b += cb;
      if (cr + cg + cb > 6) lit++;
    }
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
    name: 'test-shelter-hearth-depth-occluder',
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

describe('ShelterHearthPass (WebGPU, ?flags=shelter-hearth)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders warm hearth embers, rising smoke & night beacon on Metal 3, freezes exact 0-byte under reducedMotion, enforces vacuum honesty, Option B exclusion, wrecked/high-alt skips & reversed-Z occlusion with 0 GPU errors', async () => {
    const all = [{ id: 'shelter-hearth', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'shelter-hearth')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'shelter-hearth')).toBe(true);
    expect(SHELTER_HEARTH_PASS_ORDER).toBe(PASS_ORDER.clouds + 1);

    const ring: RingSpec = { ...debugRing(), seed: 506311n };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0.0 },
    };
    const oneillRing6: RingSpec = {
      ...ring,
      radiusM: 3200,
      circumferenceM: 2 * Math.PI * 3200,
      widthM: 24000,
      ends: 'caps',
      bands: 6,
    };
    const oneillRing3: RingSpec = { ...oneillRing6, bands: 3 };
    const oneillRingDefaulted: RingSpec = {
      ...oneillRing6,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1000,
        u: 0,
        h: 18,
        yaw: 0,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const campHearths: ShelterHearthSource[] = [
      {
        s: 1034,
        u: 0,
        h: 10,
        warmth: 0.95,
        beaconLit: true,
        beaconIntensity: 0.95,
        smokeDensity: 0.9,
        radiusM: 6,
        plumeHeightM: 32,
      },
    ];

    const pass = createShelterHearthPass({
      heightSampler: flatCampgroundSampler,
      hearths: campHearths,
    });
    pass.setDebugOverride({ skyLight: 0.08, wind: [2.2, 0.4] });

    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'shelter-hearth', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Night atmospheric shelter hearth renders warm amber-orange flames, embers, beacon & smoke plume.
    const t0Frame = await captureFrame(r);
    const t0Stats = pass.getStats();
    const t0Rgb = rgbTotals(t0Frame.rgba, 256);
    expect(t0Stats.drawCalls).toBe(2);
    expect(t0Stats.firelightDrawCalls).toBe(1);
    expect(t0Stats.visibleCount).toBe(1);
    expect(t0Stats.vacuumMode).toBe(false);
    expect(t0Rgb.lit).toBeGreaterThan(250);
    // Warm hearth amber-orange palette: red clearly exceeds blue.
    expect(t0Rgb.r).toBeGreaterThan(t0Rgb.b * 1.6);
    // Rising smoke & embers reach the upper half of the frame.
    const atmoUpper = rgbTotals(t0Frame.rgba, 256, 0, 56);
    expect(atmoUpper.lit).toBeGreaterThan(20);

    // 2. Animated drift shifts pixels across time, while reducedMotion freezes to exact 0 bytes across +60 s.
    view.set({ timeS: 32.0 }, true);
    const t1Frame = await captureFrame(r);
    expect(diffRgbPixels(t0Frame.rgba, t1Frame.rgba)).toBeGreaterThan(40);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rm0 = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const rm1 = await captureFrame(r);
    expect(pass.getStats().lastUploadedBytes).toBe(0);
    expect(pass.usingF16).toBe(pass.lastUsedF16);
    expect(diffRgbPixels(rm0.rgba, rm1.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 3. Strict vacuum honesty: combustion flames, smoke & upper sparks drop to 0 while electric induction beacon glows.
    r.setRing(vacuumRing);
    view.set({ timeS: 10.0 }, true);
    const vacFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(2);
    expect(pass.getStats().vacuumMode).toBe(true);
    const vacUpper = rgbTotals(vacFrame.rgba, 256, 0, 48);
    const vacTotal = rgbTotals(vacFrame.rgba, 256);
    expect(vacUpper.lit).toBe(0);
    expect(vacTotal.lit).toBeGreaterThan(80);
    expect(vacTotal.r).toBeGreaterThan(vacTotal.b * 1.4);

    // 4. O'Neill Option B Window Strip (even 6, odd 3 & defaulted omitted bands on oneill-banded-v1) skips with 0 draws & 0 pixels; Land Strip renders cleanly.
    const circ = oneillRing6.circumferenceM;
    for (const oneill of [oneillRing6, oneillRing3, oneillRingDefaulted]) {
      r.setRing(oneill);
      const winS = circ * (3 / 12);
      view.set({ s: winS - 34, u: 0, h: 18, timeS: 10.0 }, true);
      pass.setHearths([{ s: winS, u: 0, h: 10, warmth: 0.9, beaconLit: true }]);
      const winFrame = await captureFrame(r);
      expect(pass.getStats().drawCalls).toBe(0);
      expect(pass.getStats().excludedOptionB).toBe(1);
      expect(rgbTotals(winFrame.rgba, 256).total).toBe(0);

      const landS = circ * (1 / 12);
      view.set({ s: landS - 34, u: 0, h: 18, timeS: 10.0 }, true);
      pass.setHearths([{ s: landS, u: 0, h: 10, warmth: 0.9, beaconLit: true }]);
      const landFrame = await captureFrame(r);
      expect(pass.getStats().drawCalls).toBe(2);
      expect(rgbTotals(landFrame.rgba, 256).lit).toBeGreaterThan(200);
    }

    // 5. Wrecked ring & high-altitude skips guarantee 0 draws & 0 pixels.
    pass.setHearths(campHearths);
    view.set({ s: 1000, u: 0, h: 18, timeS: 10.0 }, true);
    r.setRing(wreckedRing);
    const wrkFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('wrecked');
    expect(rgbTotals(wrkFrame.rgba, 256).total).toBe(0);

    r.setRing(ring);
    view.set({ h: SHELTER_HEARTH_MAX_AGL_M + 120 }, true);
    const highFrame = await captureFrame(r);
    expect(pass.getStats().drawCalls).toBe(0);
    expect(pass.getStats().lastSkipReason).toBe('high-altitude');
    expect(rgbTotals(highFrame.rgba, 256).total).toBe(0);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // Verify pure-f32, conditional shader-f16, and deferred firelight WGSL compile cleanly with 0 errors.
    const ad32 = await navigator.gpu.requestAdapter();
    expect(ad32).not.toBeNull();
    if (ad32) {
      const dev32 = await ad32.requestDevice();
      for (const code of [SHELTER_HEARTH_SHADER_WGSL, SHELTER_HEARTH_FIRELIGHT_SHADER_WGSL]) {
        const mod32 = dev32.createShaderModule({ code });
        const info32 = await mod32.getCompilationInfo();
        expect(info32.messages.filter((m) => m.type === 'error')).toEqual([]);
      }
      dev32.destroy();
    }
    if (ad32?.features.has('shader-f16')) {
      const ad16 = await navigator.gpu.requestAdapter();
      if (ad16?.features.has('shader-f16')) {
        const dev16 = await ad16.requestDevice({ requiredFeatures: ['shader-f16'] });
        const mod16 = dev16.createShaderModule({ code: SHELTER_HEARTH_SHADER_F16_WGSL });
        const info16 = await mod16.getCompilationInfo();
        expect(info16.messages.filter((m) => m.type === 'error')).toEqual([]);
        dev16.destroy();
      }
    }

    // 6. Reversed-Z foreground occlusion (depth = 0.5) guarantees exact 0-pixel bleed.
    view.set({ s: 1000, u: 0, h: 18, pitch: 0.05, timeS: 10.0 }, true);
    const occPass = createShelterHearthPass({
      heightSampler: flatCampgroundSampler,
      hearths: campHearths,
    });
    occPass.setDebugOverride({ skyLight: 0.08 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => depthOccluderPass(0.5) } },
        { id: 'shelter-hearth', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.getStats().drawCalls).toBe(2);
    expect(rgbTotals(occFrame.rgba, 128).total).toBe(0);
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const ring: RingSpec = { ...debugRing(), seed: 506311n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1000,
        u: 0,
        h: 18,
        yaw: 0,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const clusterHearths: ShelterHearthSource[] = Array.from({ length: 12 }, (_, i) => ({
      s: 1030 + i * 28,
      u: ((i % 3) - 1) * 16,
      h: 10,
      warmth: 0.9,
      beaconLit: true,
      smokeDensity: 0.85,
    }));

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createShelterHearthPass({
      heightSampler: flatCampgroundSampler,
      hearths: clusterHearths,
    });
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'shelter-hearth', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createShelterHearthPass({
      heightSampler: flatCampgroundSampler,
      hearths: clusterHearths,
    });
    benchPass.setDebugOverride({ skyLight: 0.08, wind: [2.0, 0.5] });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'shelter-hearth', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    for (let i = 0; i < 4; i++) {
      rBench.frame(500 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    const hist = obs.hist('gpu.shelter-hearth');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(1000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    const stats = benchPass.getStats();
    expect(stats.drawCalls).toBe(2);
    expect(stats.firelightDrawCalls).toBe(1);
    expect(stats.visibleCount).toBe(12);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      // Real budget: <= 0.12 ms on hardware GPU (10x CI cap = 1.20 ms; SwiftShader cap = 25.0 ms).
      console.info(
        `gpu.shelter-hearth ${isSoftware ? '320x180' : '1080p'} high (f16=${stats.usingF16}, sw=${isSoftware}, drawn=${stats.visibleCount}, calls=${stats.drawCalls}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.shelter-hearth',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 1.2,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }
  });
});
