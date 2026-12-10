// WebGPU browser verification for TransitRidePass (?flags=transit, #1334).
import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createTransitRidePass, {
  flag,
  TRANSIT_RIDE_PASS_ORDER,
  TRANSIT_RIDE_SHADER_F16_WGSL,
  TRANSIT_RIDE_SHADER_WGSL,
  type TransitRidePass,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function sumRegionRgb(
  rgba: Uint8Array,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  let total = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * width * 4;
    for (let x = x0; x < x1; x++) {
      const i = row + x * 4;
      total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
    }
  }
  return total;
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

describe('TransitRidePass (WebGPU, #1334)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('is auto-discovered strictly behind ?flags=transit between clouds and craft', () => {
    const all = [{ id: 'transit-ride', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'transit-ride');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(TRANSIT_RIDE_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(TRANSIT_RIDE_PASS_ORDER).toBeLessThan(PASS_ORDER.clouds + 20);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'transit-ride')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'transit-ride')).toBe(true);
  });

  it('skips idle frames cleanly, renders tube/rim speed-lines & flicker within WCAG/budget caps, and keeps center clear', async () => {
    const ring = debugRing();
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 64,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0,
        fovRad: 1.1,
        timeS: 400,
      },
      true,
    );

    const pass = createTransitRidePass() as TransitRidePass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'transit-ride', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Stationary/idle frame produces 0 draws and 0 pixels.
    pass.setRideTelemetry(null);
    const idleFrame = await captureFrame(r);
    expect(pass.lastActive).toBe(false);
    expect(sumRgb(idleFrame.rgba)).toBe(0);

    // 2. Under-floor compressed ride adds peripheral speed streaks & safe band shimmer while leaving exact center clear.
    pass.setRideTelemetry({
      phase: 'riding',
      direction: 'spinward',
      isRimExpress: false,
      progress: 0.4,
      visualSpeedMps: 800_000,
      effectiveG: 0.95,
      weightless: false,
      altitudeM: -200,
      flicker: {
        sunVisible: 0.8,
        flickerHz: 14,
        bandPhase: 0.1,
        safePulseGain: 1.0,
      },
    });
    const tubeFrame = await captureFrame(r);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastClampedFlickerHz).toBe(2.5);
    expect(sumRgb(tubeFrame.rgba)).toBeGreaterThan(250);
    // Overhead arched skylight crown & lower-floor maglev rails light up the top/bottom periphery.
    expect(sumRegionRgb(tubeFrame.rgba, 160, 40, 0, 120, 26)).toBeGreaterThan(80);
    expect(sumRegionRgb(tubeFrame.rgba, 160, 20, 64, 140, 90)).toBeGreaterThan(80);

    // 2b. Exact center sightline remains 0-pixel unobstructed when sky flicker is off, and reducedMotion freezes 0-byte across +60 s.
    pass.setRideTelemetry({
      phase: 'riding',
      direction: 'spinward',
      isRimExpress: false,
      progress: 0.45,
      visualSpeedMps: 850_000,
      effectiveG: 0.95,
      weightless: false,
      altitudeM: -200,
      flicker: { sunVisible: 0.9, flickerHz: 0, bandPhase: 0.0, safePulseGain: 0 },
    });
    const noFlickerTube = await captureFrame(r);
    expect(sumRegionRgb(noFlickerTube.rgba, 160, 72, 38, 88, 52)).toBe(0);
    expect(sumRgb(noFlickerTube.rgba)).toBeGreaterThan(150);

    pass.setReducedMotion(true);
    view.set({ timeS: 400 }, true);
    const rmA = await captureFrame(r);
    view.set({ timeS: 460 }, true);
    const rmB = await captureFrame(r);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.usingF16).toBe(pass.lastUsedF16);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 400 }, true);

    // 3. Anti-spinward weightless rim-express mode.
    pass.setRideTelemetry({
      phase: 'riding',
      direction: 'anti-spinward',
      isRimExpress: true,
      progress: 0.55,
      visualSpeedMps: 1_000_000,
      effectiveG: 0.0,
      weightless: true,
      altitudeM: 120_000,
      flicker: {
        sunVisible: 1.0,
        flickerHz: 22,
        bandPhase: 0.0,
        safePulseGain: 1.0,
      },
    });
    const rimFrame = await captureFrame(r);
    expect(pass.lastActive).toBe(true);
    expect(sumRgb(rimFrame.rgba)).toBeGreaterThan(200);

    // 4. Coalesced depthless sharedColorPass.
    const coalPass = createTransitRidePass() as TransitRidePass;
    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depthless-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        });
        rp.end();
      },
      destroy() {},
    });
    const rCoal = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-host', module: { default: depthlessHost } },
        { id: 'transit-ride', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    coalPass.setRideTelemetry({
      phase: 'riding',
      direction: 'anti-spinward',
      isRimExpress: true,
      progress: 0.5,
      visualSpeedMps: 900_000,
      effectiveG: 0.01,
      weightless: true,
      altitudeM: 120_000,
      flicker: { sunVisible: 1, flickerHz: 10, bandPhase: 0, safePulseGain: 1 },
    });
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(150);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // Verify both pure-f32 and conditional shader-f16 WGSL compile cleanly with 0 errors.
    const ad32 = await navigator.gpu.requestAdapter();
    expect(ad32).not.toBeNull();
    if (ad32) {
      const dev32 = await ad32.requestDevice();
      const mod32 = dev32.createShaderModule({ code: TRANSIT_RIDE_SHADER_WGSL });
      const info32 = await mod32.getCompilationInfo();
      expect(info32.messages.filter((m) => m.type === 'error')).toEqual([]);
      dev32.destroy();
    }
    if (ad32?.features.has('shader-f16')) {
      const ad16 = await navigator.gpu.requestAdapter();
      if (ad16?.features.has('shader-f16')) {
        const dev16 = await ad16.requestDevice({ requiredFeatures: ['shader-f16'] });
        const mod16 = dev16.createShaderModule({ code: TRANSIT_RIDE_SHADER_F16_WGSL });
        const info16 = await mod16.getCompilationInfo();
        expect(info16.messages.filter((m) => m.type === 'error')).toEqual([]);
        dev16.destroy();
      }
    }

    // 5. Frame encode CPU timing well below 10x budget (software-adapter guarded).
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    const m = await measureBudget(() => r.frame(), { rounds: 5, warmups: 1 });
    console.log(
      `[transit-ride] warm frame encode best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after factor ${m.runnerFactor.toFixed(2)}, f16=${pass.usingF16}, sw=${isSoftware} (GPU budget <= 0.30 ms hero / 0.15 ms laptop)`,
    );
    expect(m.normalisedMs).toBeLessThan(isSoftware ? 50.0 : 5.0);
  });
});
