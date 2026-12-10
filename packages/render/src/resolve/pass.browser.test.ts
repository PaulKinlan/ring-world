// WebGPU tests for the temporal resolve (docs/tasks/render-taa.md): the pass over the
// high-contrast test scene, measured against a supersampled reference.
//
// These run on whatever adapter the test browser has (software in CI), at a low
// resolution. They check what the image looks like, never how long it takes.
import type { FrameContext } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import debugGridFactory, { flag as debugGridFlag } from '../debug/pass.ts';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import prepassFactory, {
  flag as hifiFlag,
  MOTION_CLEAR_VALUE as PREPASS_MOTION_CLEAR,
} from '../prepass/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { type HarnessImage, type HarnessOptions, halfToFloat, ResolveHarness } from './harness.ts';
import * as localPassModule from './pass.ts';
import factory, {
  flag,
  MOTION_CLEAR_VALUE,
  RESOLVE_COMPUTE_F16_WGSL,
  RESOLVE_F16_WGSL,
  RESOLVE_WGSL,
  ResolvePass,
} from './pass.ts';

const W = 256;
const H = 144;
const SW_W = 128;
const SW_H = 72;

let cachedSoftware: boolean | undefined;
async function isSoftware(): Promise<boolean> {
  if (cachedSoftware === undefined) {
    const adapter = await navigator.gpu?.requestAdapter();
    cachedSoftware = isSoftwareWebGpuAdapter(adapter);
  }
  return cachedSoftware;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function device(): Promise<GPUDevice> {
  const gpu = await createGpu();
  cleanups.push(() => gpu.device.destroy());
  const errors: string[] = [];
  gpu.device.addEventListener('uncapturederror', (e) => {
    errors.push((e as GPUUncapturedErrorEvent).error.message);
  });
  cleanups.push(() => expect(errors, 'WebGPU validation errors').toEqual([]));
  return gpu.device;
}

async function harness(d: GPUDevice, o: Partial<HarnessOptions> = {}): Promise<ResolveHarness> {
  const h = await ResolveHarness.create(d, { outputWidth: W, outputHeight: H, ...o });
  cleanups.push(() => h.destroy());
  return h;
}

/** One frame, submitted. */
function step(h: ResolveHarness, timeS: number, reference = false, refSamples = 12): void {
  const encoder = h.device.createCommandEncoder();
  h.frame(encoder, timeS);
  if (reference) h.reference(encoder, timeS, refSamples);
  h.device.queue.submit([encoder.finish()]);
}

/** Display luma of each pixel: Rec. 709 luma after a simple tone map, 0..1. */
function luma(img: HarnessImage): Float32Array {
  const out = new Float32Array(img.width * img.height);
  for (let i = 0; i < out.length; i++) {
    const r = img.data[i * 4] as number;
    const g = img.data[i * 4 + 1] as number;
    const b = img.data[i * 4 + 2] as number;
    out[i] = 0.2126 * (r / (1 + r)) + 0.7152 * (g / (1 + g)) + 0.0722 * (b / (1 + b));
  }
  return out;
}

function meanAbsDiff(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs((a[i] as number) - (b[i] as number));
  return s / a.length;
}

function meanAlpha(img: HarnessImage): number {
  let s = 0;
  const n = img.width * img.height;
  for (let i = 0; i < n; i++) s += img.data[i * 4 + 3] as number;
  return s / n;
}

function allFinite(img: HarnessImage): boolean {
  for (let i = 0; i < img.data.length; i++) {
    if (!Number.isFinite(img.data[i] as number)) return false;
  }
  return true;
}

interface Walk {
  /** Mean error against the reference over the measured frames. */
  error: number;
  /**
   * How much the image changes from frame to frame, relative to how much the reference
   * does. The reference changes exactly as much as the motion calls for, so 1 is ideal;
   * above 1 the image has change of its own (shimmer, crawling edges); well below 1 it
   * is smeared.
   */
  change: number;
}

/** Walks the camera forward while it turns, and measures frames `from`..`to`. */
async function walk(h: ResolveHarness, from: number, to: number, refSamples = 12): Promise<Walk> {
  let error = 0;
  let changeOut = 0;
  let changeRef = 0;
  let prevOut: Float32Array | null = null;
  let prevRef: Float32Array | null = null;
  let n = 0;
  for (let f = 0; f < to; f++) {
    h.camera.yaw = 0.05 + f * 0.0019;
    h.camera.x = f * 0.021;
    h.camera.y = f * 0.004;
    const measured = f >= from;
    step(h, f / 60, measured, refSamples);
    if (!measured) continue;
    const out = luma(await h.read('resolved'));
    const ref = luma(await h.read('reference'));
    error += meanAbsDiff(out, ref);
    if (prevOut && prevRef) {
      changeOut += meanAbsDiff(out, prevOut);
      changeRef += meanAbsDiff(ref, prevRef);
    }
    prevOut = out;
    prevRef = ref;
    n++;
  }
  return { error: error / n, change: changeOut / changeRef };
}

describe('resolve pass', () => {
  it('is discovered as a pass behind ?flags=taa, at order 800', () => {
    const entries = [{ id: 'resolve', module: localPassModule }] satisfies PassEntry[];
    const mine = entries.find((e) => e.id === 'resolve');
    expect(mine?.module.flag).toBe('taa');
    expect(flag).toBe('taa');
    expect(enabledPasses(entries, new Set()).some((e) => e.id === 'resolve')).toBe(false);
    expect(enabledPasses(entries, new Set(['taa'])).some((e) => e.id === 'resolve')).toBe(true);
    const p = factory();
    expect(p.name).toBe('resolve');
    expect(p.order).toBe(800);
    expect(MOTION_CLEAR_VALUE).toMatchObject({ r: 2, g: 2 });
  });

  it('compiles with no errors', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const d = await device();
    const module = d.createShaderModule({ code: RESOLVE_WGSL });
    const info = await module.getCompilationInfo();
    expect(info.messages.filter((m) => m.type === 'error').map((m) => m.message)).toEqual([]);
  });

  it('does nothing until the frame loop provides targets', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const d = await device();
    const pass = new ResolvePass();
    cleanups.push(() => pass.destroy());
    await pass.init(d, {} as never);
    const encoder = d.createCommandEncoder();
    // An M1 frame context: no `targets`.
    pass.encode({ device: d, encoder, quality: 'high' } as unknown as FrameContext);
    d.queue.submit([encoder.finish()]);
    await d.queue.onSubmittedWorkDone();
    expect(pass.stats).toMatchObject({ skipped: 1, resolved: 0, upscaled: 0, bindGroups: 0 });
  });

  it('a still camera converges on the supersampled reference, and stops flickering', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const d = await device();
    const sw = await isSoftware();
    const scales = sw ? [1, 0.6] : [1, 0.75, 0.6];
    const warmupFrames = sw ? 48 : 63;
    const refSamples = sw ? 6 : 12;
    for (const scale of scales) {
      const taa = await harness(d, { scale });
      const plain = await harness(d, { scale, jitter: false, resolve: { taa: false } });
      for (let f = 0; f < warmupFrames; f++) step(taa, 0);
      const before = luma(await taa.read('resolved'));
      step(taa, 0, true, refSamples);
      const after = await taa.read('resolved');
      const ref = luma(await taa.read('reference'));
      step(plain, 0);
      const up = await plain.read('resolved');
      expect(allFinite(after)).toBe(true);

      const errTaa = meanAbsDiff(luma(after), ref);
      const errPlain = meanAbsDiff(luma(up), ref);
      const flicker = meanAbsDiff(luma(after), before);
      console.log(
        `still camera, scale ${scale}: error vs reference taa ${errTaa.toFixed(4)}, plain upscale ${errPlain.toFixed(4)}; frame-to-frame change ${flicker.toFixed(5)}`,
      );
      // Much closer to the reference than one sample per pixel.
      expect(errTaa).toBeLessThan(errPlain * 0.6);
      // Jitter is still moving every sample, but the image no longer shows it.
      expect(flicker).toBeLessThan(0.004);
      // The history is full.
      expect(meanAlpha(after)).toBeGreaterThan(0.9);
      expect(taa.pass.stats.resolved).toBe(warmupFrames + 1);
      expect(plain.pass.stats.upscaled).toBe(1);
    }
  });

  it('a moving camera does not shimmer, where a plain upscale does, and is not smeared', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const d = await device();
    const sw = await isSoftware();
    const dims = sw ? { outputWidth: SW_W, outputHeight: SW_H } : {};
    const from = sw ? 18 : 28;
    const to = sw ? 24 : 44;
    const refSamples = sw ? 4 : 12;
    for (const scale of [1, 0.6]) {
      const taa = await walk(await harness(d, { scale, ...dims }), from, to, refSamples);
      const plain = await walk(
        await harness(d, { scale, jitter: false, resolve: { taa: false }, ...dims }),
        from,
        to,
        refSamples,
      );
      console.log(
        `moving camera, scale ${scale}: frame-to-frame change relative to the reference taa ${taa.change.toFixed(2)}x vs plain ${plain.change.toFixed(2)}x; error taa ${taa.error.toFixed(4)} vs plain ${plain.error.toFixed(4)}`,
      );
      // The plain image changes more than the motion accounts for: that is shimmer.
      expect(plain.change).toBeGreaterThan(1.1);
      // The resolved one does not...
      expect(taa.change).toBeLessThan(1.05);
      // ...and has not bought that by smearing: it still changes with the scene, and
      // reprojection holds the history on it, so it is closer to the reference too.
      expect(taa.change).toBeGreaterThan(0.7);
      expect(taa.error).toBeLessThan(plain.error * 0.85);
    }
  }, 120_000);

  it('follows a moving object by its motion vectors', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const d = await device();
    const sw = await isSoftware();
    const dims = sw ? { outputWidth: SW_W, outputHeight: SW_H } : {};
    const from = sw ? 16 : 20;
    const to = sw ? 22 : 36;
    const refSamples = sw ? 4 : 12;
    const run = async (motion: 'mover' | 'none' | 'all'): Promise<number> => {
      const h = await harness(d, { scale: 1, motion, ...dims });
      // Up close to the ball, so it covers a good part of the picture.
      h.camera.x = 4.6;
      h.camera.z = 0.9;
      h.camera.yaw = 0;
      h.camera.pitch = -0.05;
      let err = 0;
      let n = 0;
      for (let f = 0; f < to; f++) {
        const measured = f >= from;
        step(h, 0.2 + f / 60, measured, refSamples);
        if (!measured) continue;
        err += meanAbsDiff(luma(await h.read('resolved')), luma(await h.read('reference')));
        n++;
      }
      return err / n;
    };
    const withVectors = await run('mover');
    const all = await run('all');
    const without = await run('none');
    console.log(
      `moving ball: error with its motion vectors ${withVectors.toFixed(4)}, vectors everywhere ${all.toFixed(4)}, none ${without.toFixed(4)}`,
    );
    // Without vectors the ball's history comes from where the camera says it was, which
    // is wrong; with them the stripes on it stay put in the history.
    expect(withVectors).toBeLessThan(without);
    // Static things reproject the same from depth as from their own motion vectors.
    expect(Math.abs(all - withVectors)).toBeLessThan(withVectors * 0.1);
  }, 120_000);

  it('taa: false is a plain bilinear upscale with no history', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const d = await device();
    const h = await harness(d, { scale: 0.5, jitter: false, resolve: { taa: false } });
    step(h, 0);
    const a = await h.read('resolved');
    const scene = await h.read('scene');
    expect(scene.width).toBe(W / 2);
    // Alpha 0: nothing accumulated.
    expect(meanAlpha(a)).toBe(0);
    // At half resolution, an output pixel whose centre sits on an input texel corner
    // is the mean of the four texels around it. Check a few away from the star disc.
    let checked = 0;
    for (const [ox, oy] of [
      [41, 91],
      [101, 121],
      [201, 131],
      [151, 101],
    ] as const) {
      // Output pixel centre (ox + 0.5) / 2 in input px: for odd ox that is a texel corner + 0.25.
      const ix = (ox + 0.5) / 2 - 0.5;
      const iy = (oy + 0.5) / 2 - 0.5;
      const x0 = Math.floor(ix);
      const y0 = Math.floor(iy);
      const fx = ix - x0;
      const fy = iy - y0;
      for (let c = 0; c < 3; c++) {
        const s = (x: number, y: number): number =>
          scene.data[(y * scene.width + x) * 4 + c] as number;
        const want =
          s(x0, y0) * (1 - fx) * (1 - fy) +
          s(x0 + 1, y0) * fx * (1 - fy) +
          s(x0, y0 + 1) * (1 - fx) * fy +
          s(x0 + 1, y0 + 1) * fx * fy;
        const got = a.data[(oy * a.width + ox) * 4 + c] as number;
        expect(Math.abs(got - want)).toBeLessThan(0.02 * Math.max(1, want));
        checked++;
      }
    }
    expect(checked).toBe(12);
    // Many frames: still no history, the same image.
    for (let f = 0; f < 5; f++) step(h, 0);
    const b = await h.read('resolved');
    expect(meanAbsDiff(luma(a), luma(b))).toBeLessThan(1e-6);
    expect(h.pass.stats.resolved).toBe(0);

    // Switching anti-aliasing on starts from an empty history, then accumulates.
    const sw = await isSoftware();
    h.pass.setTaa(true);
    h.jitter = true;
    step(h, 0);
    const first = meanAlpha(await h.read('resolved'));
    for (let f = 0; f < (sw ? 16 : 30); f++) step(h, 0);
    const later = meanAlpha(await h.read('resolved'));
    expect(first).toBeLessThan(0.1);
    expect(later).toBeGreaterThan(first * 3);
  });

  it('the quality tier decides when nothing overrides it', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const d = await device();
    // Both tiers have taa: true in core's table.
    const h = await harness(d, { scale: 0.75 });
    step(h, 0);
    expect(h.pass.stats).toMatchObject({ resolved: 1, upscaled: 0 });
  });

  it('a camera cut drops the history', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const d = await device();
    const sw = await isSoftware();
    const dims = sw ? { outputWidth: SW_W, outputHeight: SW_H } : {};
    const refSamples = sw ? 4 : 12;
    const h = await harness(d, { scale: 1, ...dims });
    for (let f = 0; f < 24; f++) step(h, 0);
    expect(meanAlpha(await h.read('resolved'))).toBeGreaterThan(0.8);
    // Teleport: look the other way.
    h.camera.yaw = 2.5;
    h.cut();
    step(h, 0, true, refSamples);
    const cut = await h.read('resolved');
    expect(meanAlpha(cut)).toBeLessThan(0.1);
    // Nothing of the old view is left: the frame is this frame's image, as close to the
    // reference as one sample per pixel gets.
    const fresh = await harness(d, { scale: 1, ...dims });
    fresh.camera.yaw = 2.5;
    step(fresh, 0, true, refSamples);
    const errCut = meanAbsDiff(luma(cut), luma(await h.read('reference')));
    const errFresh = meanAbsDiff(
      luma(await fresh.read('resolved')),
      luma(await fresh.read('reference')),
    );
    expect(errCut).toBeLessThan(errFresh * 1.5 + 0.002);
    step(h, 0);
    expect(meanAlpha(await h.read('resolved'))).toBeGreaterThan(meanAlpha(cut));
  });

  it('keeps its history when the internal resolution changes, and makes no bind groups in steady state', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const d = await device();
    const sw = await isSoftware();
    const outW = sw ? SW_W : W;
    const outH = sw ? SW_H : H;
    const frames = sw ? 14 : 20;
    const h = await harness(d, { scale: 1, outputWidth: outW, outputHeight: outH });
    for (let f = 0; f < frames; f++) step(h, 0);
    // Two history textures swap: two bind groups, however many frames.
    expect(h.pass.stats.bindGroups).toBe(2);
    const full = meanAlpha(await h.read('resolved'));
    // Dynamic resolution steps down: new scene targets, same history.
    h.setScale(0.75);
    step(h, 0);
    expect(h.internalWidth).toBe(outW * 0.75);
    expect(meanAlpha(await h.read('resolved'))).toBeGreaterThan(full * 0.9);
    for (let f = 0; f < frames; f++) step(h, 0);
    expect(h.pass.stats.bindGroups).toBe(4);
    // A new output size: new history, which starts empty.
    h.resize(outW / 2, outH / 2);
    step(h, 0);
    const small = await h.read('resolved');
    expect(small.width).toBe(outW / 2);
    expect(meanAlpha(small)).toBeLessThan(0.1);
    expect(allFinite(small)).toBe(true);
  });

  it('survives extreme values: the star disc and the lamp do not spread or go bad', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const d = await device();
    const sw = await isSoftware();
    const h = await harness(d, { scale: 0.6 });
    // Look up at the star.
    h.camera.yaw = Math.atan2(0.3841, 0.5121);
    h.camera.pitch = Math.asin(0.7682);
    const frames = sw ? 24 : 40;
    for (let f = 0; f < frames; f++) {
      h.camera.yaw += 0.001;
      step(h, f / 60);
    }
    const img = await h.read('resolved');
    expect(allFinite(img)).toBe(true);
    let max = 0;
    let min = Number.POSITIVE_INFINITY;
    let bright = 0;
    for (let i = 0; i < img.width * img.height; i++) {
      const r = img.data[i * 4] as number;
      max = Math.max(max, r);
      min = Math.min(min, r, img.data[i * 4 + 1] as number, img.data[i * 4 + 2] as number);
      if (r > 50) bright++;
    }
    console.log(
      `star disc after 40 frames at 60%: brightest ${max.toFixed(1)}, pixels over 50: ${bright}`,
    );
    expect(min).toBeGreaterThanOrEqual(0);
    // The disc is still there and still far brighter than the sky around it (1.4). It
    // is a pixel or two across here, so no pixel is all disc and its true 3000 is not
    // kept: see decision 2026-12-08-temporal-resolve-choices, consequences.
    expect(max).toBeGreaterThan(14);
    // ...and has not bled over the sky: it is about 2 degrees across, a few dozen pixels.
    expect(bright).toBeLessThan(img.width * img.height * 0.02);
  });

  it('integrates cleanly with Renderer, HifiTargets, PrepassPass, and standalone ?flags=taa', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    expect(MOTION_CLEAR_VALUE).toEqual({
      r: PREPASS_MOTION_CLEAR,
      g: PREPASS_MOTION_CLEAR,
      b: 0,
      a: 0,
    });

    const runScenario = async (withPrepass: boolean) => {
      const resolvePass = new ResolvePass();
      const view = new FakeView();
      const flags = withPrepass
        ? new Set([debugGridFlag, hifiFlag, flag])
        : new Set([debugGridFlag, flag]);
      const passes = [
        ...(withPrepass
          ? [{ id: 'prepass', module: { default: prepassFactory, flag: hifiFlag } }]
          : []),
        { id: 'debug', module: { default: debugGridFactory, flag: debugGridFlag } },
        { id: 'resolve', module: { default: () => resolvePass, flag } },
      ];
      const errors: string[] = [];
      const r = new Renderer({
        size: { width: 160, height: 90 },
        flags,
        quality: 'low',
        passes,
        view,
        input: null,
        onDevice: (gpu) => {
          gpu.device.addEventListener('uncapturederror', (e) => {
            errors.push((e as GPUUncapturedErrorEvent).error.message);
          });
        },
      });
      cleanups.push(() => r.destroy());
      await r.start();
      r.setRing(debugRing());
      const deadline = Date.now() + 20_000;
      while (!r.stats.passes.includes('resolve')) {
        if (Date.now() > deadline) throw new Error('timed out waiting for ResolvePass');
        await new Promise((res) => setTimeout(res, 10));
      }

      expect(r.stats.passes).toEqual(
        withPrepass ? ['prepass', 'debug', 'resolve'] : ['debug', 'resolve'],
      );
      for (let f = 0; f < 6; f++) {
        view.set({ ts0: 0, s: f * 0.25, u: 0, h: 5, yaw: 0, pitch: -0.35, fovRad: 1.2 }, f === 0);
        r.frame(f * (1000 / 60));
      }
      const img = await captureFrame(r);
      expect(r.stats.outputWidth).toBe(160);
      expect(r.stats.outputHeight).toBe(90);
      expect(r.stats.internalWidth).toBeLessThan(160);
      expect(r.stats.internalHeight).toBeLessThan(90);
      expect(resolvePass.stats.resolved).toBe(7);
      expect(resolvePass.stats.skipped).toBe(0);
      expect(resolvePass.stats.bindGroups).toBe(2);
      expect(r.hifiTargets.frame.views.history).toBeDefined();

      // Ground region (beyond internal 75% right/bottom extent too) must hold real tonemapped pixels.
      const groundRightCorner = ((82 * img.width + 150) * 4) | 0;
      expect(
        (img.rgba[groundRightCorner] ?? 0) +
          (img.rgba[groundRightCorner + 1] ?? 0) +
          (img.rgba[groundRightCorner + 2] ?? 0),
      ).toBeGreaterThan(0);

      // Teleport > 100 m must reset history cleanly without WebGPU errors.
      view.set({ ts0: 0, s: 500, u: 0, h: 5, yaw: 0, pitch: -0.35, fovRad: 1.2 }, true);
      await captureFrame(r);
      expect(resolvePass.stats.resolved).toBe(8);
      expect(errors).toEqual([]);
    };

    await runScenario(true);
    await runScenario(false);
  }, 30_000);

  it('reports usingF16 parity, settles waitForPendingPipelines, and runs reducedMotion cleanly with zero GPU errors', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const expectedF16 = adapter.features.has('shader-f16');
    const d = await device();

    // Verify shader-f16 render & compute WGSL modules compile cleanly when supported.
    if (expectedF16) {
      for (const code of [RESOLVE_F16_WGSL, RESOLVE_COMPUTE_F16_WGSL]) {
        const mod = d.createShaderModule({ code });
        const info = await mod.getCompilationInfo();
        expect(info.messages.filter((m) => m.type === 'error').map((m) => m.message)).toEqual([]);
      }
    }

    d.pushErrorScope('validation');
    const h = await harness(d, {
      scale: 1,
      jitter: false,
      resolve: { reducedMotion: true, sharpness: 0.8 },
    });
    expect(h.pass.usingF16).toBe(expectedF16);
    expect(h.pass.reducedMotion).toBe(true);

    const j = [1, 1];
    h.pass.frameHooks.jitter(5, W, H, 'hero', j);
    expect(j).toEqual([0, 0]);

    for (let f = 0; f < 4; f++) step(h, 0);
    await h.pass.waitForPendingPipelines();
    expect(h.pass.pendingSpecializedPipelineCount).toBe(0);
    const out = await h.read('resolved');
    expect(allFinite(out)).toBe(true);
    expect(meanAlpha(out)).toBeGreaterThan(0);

    const gpuErr = await d.popErrorScope();
    expect(gpuErr).toBeNull();

    h.pass.destroy();
    expect(h.pass.usingF16).toBe(false);
    expect(h.pass.pendingSpecializedPipelineCount).toBe(0);
  });
});

describe('halfToFloat', () => {
  it('decodes rgba16float texels', () => {
    expect(halfToFloat(0x0000)).toBe(0);
    expect(halfToFloat(0x3c00)).toBe(1);
    expect(halfToFloat(0x4000)).toBe(2);
    expect(halfToFloat(0xc000)).toBe(-2);
    expect(halfToFloat(0x3800)).toBe(0.5);
    expect(halfToFloat(0x7bff)).toBe(65504);
    expect(halfToFloat(0x7c00)).toBe(Number.POSITIVE_INFINITY);
    expect(Number.isNaN(halfToFloat(0x7e00))).toBe(true);
    expect(halfToFloat(0x0001)).toBeCloseTo(5.96e-8, 9);
  });
});
