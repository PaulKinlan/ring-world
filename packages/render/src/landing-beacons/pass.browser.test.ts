import { fromAbsS, PASS_ORDER, type RingSpec } from '@arcward/core';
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
import { MAX_LANDING_BEACONS } from './beacons.ts';
import * as localPassModule from './pass.ts';
import createLandingBeaconsPass, {
  flag,
  LANDING_BEACONS_PASS_ORDER,
  LANDING_BEACONS_SHADER_F16_WGSL,
  LANDING_BEACONS_SHADER_WGSL,
  type LandingBeaconsPass,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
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

describe('LandingBeaconsPass (WebGPU, ?flags=landing-beacons)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('registers behind ?flags=landing-beacons, renders landing pads and sky pillars, skips Option B skylights, freezes under reducedMotion with 0-byte uploads, and compiles f32/f16 cleanly', async () => {
    const all = [{ id: 'landing-beacons', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'landing-beacons');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(LANDING_BEACONS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(LANDING_BEACONS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'landing-beacons')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'landing-beacons')).toBe(true);

    const ring = { ...debugRing(), seed: 999n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 35,
        yaw: 0,
        pitch: -0.05,
        fovRad: 1.15,
        timeS: 12.0,
      },
      true,
    );

    const pass = createLandingBeaconsPass() as LandingBeaconsPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'landing-beacons', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    pass.setBeacons([]);
    r.frame(100);
    expect(pass.lastInstanceCount).toBe(0);

    pass.setBeacons([
      { pos: { ts0: 0, s: 120, u: 0, h: 15 }, radiusM: 14, slopeDeg: 2, state: 'locked' },
      { pos: { ts0: 0, s: 240, u: 30, h: 18 }, radiusM: 12, slopeDeg: 3, state: 'clear' },
    ]);
    r.frame(116);
    expect(pass.lastInstanceCount).toBe(2);

    const shot = await captureFrame(r);
    expect(shot.width).toBe(160);
    expect(shot.height).toBe(90);
    expect(sumRgb(shot.rgba)).toBeGreaterThan(0);

    // Reduced motion freezes shimmer with 0-pixel diff and 0-byte steady-state upload.
    pass.setReducedMotion(true);
    view.set({ timeS: 12.0 }, true);
    const reducedA = await captureFrame(r);
    view.set({ timeS: 72.0 }, true);
    const reducedB = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(sumRgb(reducedA.rgba)).toBeGreaterThan(0);
    expect(diffRgbPixels(reducedA.rgba, reducedB.rgba)).toBe(0);

    // Defaulted O'Neill Option B `oneill-banded-v1` excludes glass skylight beacons with 0 draws & 0 RGB.
    const defaultedOptionB: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 20_480,
      radiusM: 3260,
    };
    r.setRing(defaultedOptionB);
    const glassCam = fromAbsS(5000, defaultedOptionB.circumferenceM, 0, 35);
    view.set({ ts0: glassCam.ts0, s: glassCam.s, u: 0, h: 35, timeS: 12.0 }, true);
    pass.setBeacons([
      {
        pos: fromAbsS(5120, defaultedOptionB.circumferenceM, 0, 15),
        radiusM: 14,
        slopeDeg: 2,
        state: 'locked',
      },
    ]);
    const optionBShot = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('none-in-range');
    expect(sumRgb(optionBShot.rgba)).toBe(0);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // Both pure-f32 and conditional shader-f16 WGSL compile cleanly with 0 errors.
    const ad32 = await navigator.gpu.requestAdapter();
    expect(ad32).not.toBeNull();
    if (ad32) {
      const dev32 = await ad32.requestDevice();
      const mod32 = dev32.createShaderModule({ code: LANDING_BEACONS_SHADER_WGSL });
      const info32 = await mod32.getCompilationInfo();
      expect(info32.messages.filter((m) => m.type === 'error')).toEqual([]);
      dev32.destroy();
    }
    if (ad32?.features.has('shader-f16')) {
      const ad16 = await navigator.gpu.requestAdapter();
      if (ad16?.features.has('shader-f16')) {
        const dev16 = await ad16.requestDevice({ requiredFeatures: ['shader-f16'] });
        const mod16 = dev16.createShaderModule({ code: LANDING_BEACONS_SHADER_F16_WGSL });
        const info16 = await mod16.getCompilationInfo();
        expect(info16.messages.filter((m) => m.type === 'error')).toEqual([]);
        dev16.destroy();
      }
    }
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const ring = { ...debugRing(), seed: 999n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 45,
        yaw: 0,
        pitch: -0.05,
        fovRad: 1.15,
        timeS: 12.0,
      },
      true,
    );

    const fullBeacons = Array.from({ length: MAX_LANDING_BEACONS }, (_, i) => ({
      pos: { ts0: 0, s: 120 + i * 180, u: (i - 7.5) * 35, h: 15 },
      radiusM: 12 + (i % 4) * 3,
      slopeDeg: i % 3 === 0 ? 2 : 14,
      state: (i === 0 ? 'locked' : i % 3 === 0 ? 'clear' : 'steep') as 'clear' | 'steep' | 'locked',
    }));

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createLandingBeaconsPass() as LandingBeaconsPass;
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'landing-beacons', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createLandingBeaconsPass() as LandingBeaconsPass;
    benchPass.setBeacons(fullBeacons);

    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'landing-beacons', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    const hist = obs.hist('gpu.landing-beacons');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(1000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(benchPass.lastInstanceCount).toBe(MAX_LANDING_BEACONS);
    expect(benchPass.usingF16).toBe(benchPass.lastUsedF16);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      // Real budget: <= 0.15 ms 1080p high (16 beacons / 32 quads); Rule-9 10x CI cap = 1.50 ms HW / 25.0 ms SwiftShader.
      console.info(
        `gpu.landing-beacons ${isSoftware ? '320x180' : '1080p'} high (f16=${benchPass.usingF16}, sw=${isSoftware}, beacons=${benchPass.lastInstanceCount}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.landing-beacons',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 1.5,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }
  });
});
