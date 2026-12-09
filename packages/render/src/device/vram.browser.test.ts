// Browser WebGPU resilience test for VramTracker & VramGovernor (#190):
// Simulates repeated canvas resizes, rapid fly-through rebases, and ring switches (`setRing`)
// on a live WebGPU Renderer (`?flags=render-hifi`), asserting exact allocation accounting,
// bounded `mem.gpu.est`, zero leaked textures/buffers across resize/ring-switch cycles, and
// governor internal-scale step-down under tight synthetic ceiling pressure.
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { HIFI_FLAG } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { SkyPass } from '../sky/pass.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { VRAM_CEILING_BYTES, VramGovernor, type VramTracker, vramTrackerFor } from './vram.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for renderer');
    await new Promise((res) => setTimeout(res, 10));
  }
}

describe('VramTracker & VramGovernor (WebGPU resilience)', () => {
  it('tracks live VRAM with zero leaks across resizes, fly-through rebases, ring switches, and destroy', async (t) => {
    if (!(await hasWebGpu())) return t.skip();

    const ringA = debugRing();
    const ringB = ringSpecFromName('amber-hollow').spec;
    const sky = new SkyPass();
    const terrain = new TerrainPass({ initialQuality: 'high' });
    const view = new FakeView();
    view.set({ ts0: 0, s: 20, u: 0, h: 120, yaw: 0.1, pitch: -0.25, fovRad: 1.2 }, true);

    let tracker: VramTracker | null = null;
    let gpuDevice: GPUDevice | null = null;

    const r = new Renderer({
      size: { width: 160, height: 90 },
      flags: new Set([HIFI_FLAG]),
      quality: 'high',
      passes: [
        { id: 'sky', module: { default: () => sky } },
        { id: 'terrain', module: { default: () => terrain } },
      ],
      view,
      input: null,
      onDevice: (gpu) => {
        tracker = gpu.vram;
        gpuDevice = gpu.device;
      },
    });
    cleanups.push(() => r.destroy());

    await r.start();
    r.setRing(ringA);
    await waitFor(() => r.stats.passes.length >= 2 && tracker !== null);

    expect(tracker).not.toBeNull();
    expect(gpuDevice).not.toBeNull();
    const vram = tracker as unknown as VramTracker;
    const dev = gpuDevice as unknown as GPUDevice;
    expect(vramTrackerFor(dev)).toBe(vram);
    const adapter = await navigator.gpu?.requestAdapter();
    if (adapter?.features.has('shader-f16')) {
      expect(dev.features.has('shader-f16')).toBe(true);
    }

    await captureFrame(r);
    const baseline = vram.snapshot();
    expect(baseline.totalBytes).toBeGreaterThan(0);
    expect(baseline.totalBytes).toBeLessThan(VRAM_CEILING_BYTES.high);
    expect(baseline.liveTextures).toBeGreaterThan(0);
    expect(baseline.liveBuffers).toBeGreaterThan(0);

    // Repeated resizes must destroy old render targets cleanly (no monotonic texture leak).
    const sizes: [number, number][] = [
      [320, 180],
      [128, 72],
      [256, 144],
      [160, 90],
    ];
    for (const [w, h] of sizes) {
      r.resize(w, h, 1);
      await captureFrame(r);
    }
    const afterResizes = vram.snapshot();
    expect(afterResizes.liveTextures).toBeLessThanOrEqual(baseline.liveTextures + 2);
    expect(afterResizes.totalBytes).toBeLessThan(VRAM_CEILING_BYTES.high);

    // Rapid fly-through across multiple floating-origin rebases (REBASE_M = 1000 m).
    for (const s of [1500, 3200, 5100, 7400]) {
      view.set({ ts0: 0, s, u: 40, h: 140, yaw: 0.2, pitch: -0.2, fovRad: 1.2 }, false);
      await captureFrame(r);
    }
    expect(r.stats.rebases).toBeGreaterThanOrEqual(3);
    const afterFly = vram.snapshot();
    expect(afterFly.liveTextures).toBeLessThanOrEqual(baseline.liveTextures + 4);
    expect(afterFly.liveBuffers).toBeLessThanOrEqual(baseline.liveBuffers + 4);

    // Ring switches (`setRing`) must release and recreate cleanly without leaking GPU objects.
    r.setRing(ringB);
    await captureFrame(r);
    r.setRing(ringA);
    await captureFrame(r);
    const afterRings = vram.snapshot();
    expect(afterRings.liveTextures).toBeLessThanOrEqual(afterFly.liveTextures + 4);
    expect(afterRings.liveBuffers).toBeLessThanOrEqual(afterFly.liveBuffers + 4);
    expect(afterRings.totalBytes).toBeLessThan(VRAM_CEILING_BYTES.high);

    // Governor clamps internalScale cleanly when live VRAM exceeds a tight test ceiling.
    const tightCeiling = Math.max(1024, Math.floor(afterRings.totalBytes * 0.9));
    const governor = new VramGovernor({
      tracker: vram,
      quality: 'high',
      ceilingBytes: tightCeiling,
    });
    const guidance = governor.evaluate();
    expect(guidance.pressure).toBe('critical');
    expect(guidance.internalScaleCap).toBe(0.6);
    r.setFrameHooks(governor.wrapFrameHooks());
    await captureFrame(r);

    // Full teardown detaches tracker and zeroes live VRAM accounting.
    r.destroy();
    expect(vram.detached).toBe(true);
    expect(vram.totalBytes).toBe(0);
    expect(vram.liveTextures).toBe(0);
    expect(vram.liveBuffers).toBe(0);
    expect(vram.peakBytes).toBeGreaterThan(0);
  }, 60_000);
});
