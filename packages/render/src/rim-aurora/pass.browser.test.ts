import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import { AURORA_SEGMENTS_PER_CURTAIN } from './aurora.ts';
import * as localPassModule from './pass.ts';
import createRimAuroraPass, {
  buildRimAuroraShaderWgsl,
  flag,
  RIM_AURORA_PASS_ORDER,
  type RimAuroraPass,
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

async function captureFrameAt(
  r: Renderer,
  nowMs: number,
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  const device = r.device;
  if (!device) throw new Error('no device');
  let width = 0;
  let height = 0;
  let bytesPerRow = 0;
  let buffer: GPUBuffer | null = null;
  const remove = r.addPostToneMapHook((encoder, _view, texture) => {
    width = texture.width;
    height = texture.height;
    bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    buffer = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, { width, height });
  });
  try {
    r.frame(nowMs);
  } finally {
    remove();
  }
  const b = buffer as GPUBuffer | null;
  if (!b) throw new Error('frame did not run');
  await b.mapAsync(GPUMapMode.READ);
  const src = new Uint8Array(b.getMappedRange());
  const rgba = new Uint8Array(width * height * 4);
  const bgra = r.format.startsWith('bgra');
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * bytesPerRow + x * 4;
      const o = (y * width + x) * 4;
      rgba[o] = src[bgra ? i + 2 : i] ?? 0;
      rgba[o + 1] = src[i + 1] ?? 0;
      rgba[o + 2] = src[bgra ? i : i + 2] ?? 0;
      rgba[o + 3] = src[i + 3] ?? 0;
    }
  }
  b.unmap();
  b.destroy();
  return { width, height, rgba };
}

function nearDepthOccluderPass(): RenderPass {
  return {
    name: 'test-near-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.99,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('RimAuroraPass (WebGPU, ?flags=rim-aurora)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders high-altitude rimworld aurora curtains on Metal 3, skips O’Neill/wrecked/vacuum/noon, freezes under reducedMotion, occludes crisply, and coalesces with 0 GPU errors', async () => {
    const all = [{ id: 'rim-aurora', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'rim-aurora')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'rim-aurora')).toBe(true);
    expect(RIM_AURORA_PASS_ORDER).toBe(PASS_ORDER.clouds + 30);

    const ring = { ...debugRing(), seed: 736888n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const oneillRing = {
      ...ring,
      ends: 'caps' as const,
      bands: 3,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };
    const wreckedRing = { ...ring, condition: 'wrecked' as const };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50,
        yaw: 0,
        pitch: 0.14,
        fovRad: 1.15,
        timeS: 9.2,
      },
      true,
    );

    const sampleCurtains = [
      {
        pos: { ts0: 0, s: 2400, u: 0, h: 0 },
        spanS: 2600,
        ribbonHeightM: 1200,
        baseAltitudeM: 120,
        intensity: 1.1,
        palette: 'violet-magenta' as const,
      },
      {
        pos: { ts0: 0, s: 3200, u: 160, h: 0 },
        spanS: 3000,
        ribbonHeightM: 1400,
        baseAltitudeM: 180,
        intensity: 0.95,
        palette: 'emerald-teal' as const,
      },
    ];

    const pass = createRimAuroraPass() as RimAuroraPass;
    pass.setCurtains(sampleCurtains);
    pass.setActivity({ skyLight: 0.18, eclipseBoost: 0.5, activityLevel: 1.0 });

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'rim-aurora', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Vacuum ring skips cleanly.
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 2. Closed O'Neill cylinder (`ends === 'caps'`) skips with 0 draws & 0 RGB (hull shields interior).
    r.setRing(oneillRing);
    const oneillFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder-shielded');
    expect(sumRgb(oneillFrame.rgba)).toBe(0);

    // 3. Wrecked ring skips with 0 draws & 0 RGB.
    r.setRing(wreckedRing);
    const wreckedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(sumRgb(wreckedFrame.rgba)).toBe(0);

    // 4. Dormant setActive(false) emits zero draws on atmospheric ring.
    r.setRing(ring);
    pass.setActive(false);
    const mutedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(mutedFrame.rgba)).toBe(0);

    // 5. Bright midday skips with zero GPU draws.
    pass.setActive(true);
    pass.setActivity({ skyLight: 0.99, eclipseBoost: 0, activityLevel: 0.6 });
    const noonFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('bright-noon');
    expect(sumRgb(noonFrame.rgba)).toBe(0);

    // 6. Twilight / eclipse aurora draws glowing curtains cleanly and animates across time.
    pass.setActivity({ skyLight: 0.18, eclipseBoost: 0.65, activityLevel: 1.1 });
    view.set({ timeS: 9.2 }, true);
    const activeFrameA = await captureFrameAt(r, 1000);
    expect(pass.lastInstanceCount).toBe(2 * AURORA_SEGMENTS_PER_CURTAIN);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(activeFrameA.rgba)).toBeGreaterThan(80);
    if (device?.features.has('shader-f16')) {
      expect(pass.lastUsedF16).toBe(true);
    }

    view.set({ timeS: 10.7 }, true);
    const activeFrameB = await captureFrameAt(r, 2500);
    expect(diffRgbPixels(activeFrameA.rgba, activeFrameB.rgba)).toBeGreaterThan(0);

    // 7. Reduced motion freezes shimmer with exact 0-pixel diff across +60 s while preserving curtains.
    pass.setReducedMotion(true);
    view.set({ timeS: 9.2 }, true);
    const reducedA = await captureFrameAt(r, 1000);
    view.set({ timeS: 69.2 }, true);
    const reducedB = await captureFrameAt(r, 61_000);
    expect(pass.lastInstanceCount).toBe(2 * AURORA_SEGMENTS_PER_CURTAIN);
    expect(sumRgb(reducedA.rgba)).toBeGreaterThan(80);
    expect(diffRgbPixels(reducedA.rgba, reducedB.rgba)).toBe(0);
    view.set({ timeS: 9.2 }, true);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // 8. Reversed-Z near occluder (depth = 0.99) occludes aurora cleanly.
    const occPass = createRimAuroraPass() as RimAuroraPass;
    occPass.setCurtains(sampleCurtains);
    occPass.setActivity({ skyLight: 0.18, eclipseBoost: 0.65, activityLevel: 1.1 });
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'rim-aurora', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 9. Coalescing into preceding depthless pass (Clouds order) succeeds without extra render pass.
    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-clouds-host',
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
    const coalPass = createRimAuroraPass() as RimAuroraPass;
    coalPass.setCurtains(sampleCurtains);
    coalPass.setActivity({ skyLight: 0.18, eclipseBoost: 0.65, activityLevel: 1.1 });
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'rim-aurora', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(60);

    // 10. Both pure-f32 and conditional shader-f16 WGSL compile cleanly with 0 errors.
    const ad32 = await navigator.gpu.requestAdapter();
    expect(ad32).not.toBeNull();
    const isSw = ad32 ? isSoftwareWebGpuAdapter(ad32) : true;
    const hasF16 = Boolean(ad32?.features.has('shader-f16'));
    if (ad32) {
      const dev32 = await ad32.requestDevice();
      const mod32 = dev32.createShaderModule({ code: buildRimAuroraShaderWgsl(false) });
      const info32 = await mod32.getCompilationInfo();
      expect(info32.messages.filter((m) => m.type === 'error')).toEqual([]);
      dev32.destroy();
    }
    if (hasF16) {
      const ad16 = await navigator.gpu.requestAdapter();
      if (ad16?.features.has('shader-f16')) {
        const dev16 = await ad16.requestDevice({ requiredFeatures: ['shader-f16'] });
        const mod16 = dev16.createShaderModule({ code: buildRimAuroraShaderWgsl(true) });
        const info16 = await mod16.getCompilationInfo();
        expect(info16.messages.filter((m) => m.type === 'error')).toEqual([]);
        dev16.destroy();
      }
    }

    const m = await measureBudget(() => rCoal.frame(), { rounds: 5, warmups: 1, pauseMs: 10 });
    // Real budget < 0.25 ms; Rule-9 10x cap = 5.0 ms HW / 50.0 ms SwiftShader
    expect(m.normalisedMs).toBeLessThan(isSw ? 50.0 : 5.0);
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const ring = { ...debugRing(), seed: 736888n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50,
        yaw: 0,
        pitch: 0.14,
        fovRad: 1.15,
        timeS: 9.2,
      },
      true,
    );

    const curtains = Array.from({ length: 8 }, (_, i) => ({
      pos: { ts0: 0, s: 1800 + i * 450, u: (i - 3.5) * 400, h: 0 },
      spanS: 3200,
      ribbonHeightM: 1400,
      baseAltitudeM: 150 + i * 40,
      intensity: 0.95,
      palette: (i % 2 === 0 ? 'emerald-teal' : 'violet-magenta') as
        | 'emerald-teal'
        | 'violet-magenta',
      phaseOffset: (i * 0.17) % 1,
    }));

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createRimAuroraPass() as RimAuroraPass;
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'rim-aurora', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createRimAuroraPass() as RimAuroraPass;
    benchPass.setCurtains(curtains);
    benchPass.setActivity({ skyLight: 0.15, eclipseBoost: 0.6, activityLevel: 1.05 });

    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'rim-aurora', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    const hist = obs.hist('gpu.rim-aurora');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(1000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(benchPass.lastInstanceCount).toBe(8 * AURORA_SEGMENTS_PER_CURTAIN);
    expect(benchPass.usingF16).toBe(benchPass.lastUsedF16);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      // Real budget: <= 0.50 ms standalone 8-curtain 1080p stress (< 0.15 ms coalesced; ~0.404 ms isolated);
      // Rule-9 10x CI cap = 5.0 ms HW / 25.0 ms SwiftShader.
      console.info(
        `gpu.rim-aurora ${isSoftware ? '320x180' : '1080p'} high (f16=${benchPass.lastUsedF16}, sw=${isSoftware}, instances=${benchPass.lastInstanceCount}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.rim-aurora',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 5.0,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }
  });
});
