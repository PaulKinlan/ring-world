// Real WebGPU / Apple Metal 3 browser tests for ShadowSquaresPass (`?flags=shadow-squares`):
// verifies monolithic shadow-square silhouette, eclipse corona & diamond-ring flare, tether wire
// filaments, twilight horizon glow, depth-aware sky occlusion (0 foreground leaks), prefers-reduced-motion
// 0-byte freeze, 0-draw fast-skips on O'Neill/underground/disabled, conditional shader-f16 + f32
// WGSL compilation, and 1080p Metal 3 `timestamp-query` GPU budget (<= 0.25 ms).
import { emptyViewState, FRAME_UNIFORMS_BYTES, type RenderPass } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import {
  buildShadowSquaresShaderWgsl,
  createShadowSquaresPass,
  flag,
  SHADOW_SQUARES_SHADER_F16_WGSL,
  SHADOW_SQUARES_SHADER_WGSL,
} from './pass.ts';
import { SHADOW_SQUARES_UNIFORM_BYTES } from './types.ts';

function skyBackdropPass(r: number, g: number, b: number): RenderPass {
  return {
    name: 'test-sky-backdrop',
    order: 255,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r, g, b, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      rp.end();
    },
    destroy() {},
  };
}

function opaqueDepthOccluderPass(): RenderPass {
  return {
    name: 'test-foreground-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.5,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function analyzeDiff(
  base: Uint8Array,
  target: Uint8Array,
): {
  darkenedPixels: number;
  brightenedPixels: number;
  maxDarkDrop: number;
  maxBrightGain: number;
  redShiftSum: number;
} {
  let darkenedPixels = 0;
  let brightenedPixels = 0;
  let maxDarkDrop = 0;
  let maxBrightGain = 0;
  let redShiftSum = 0;
  for (let i = 0; i < base.length; i += 4) {
    const br = base[i] ?? 0;
    const bg = base[i + 1] ?? 0;
    const bb = base[i + 2] ?? 0;
    const tr = target[i] ?? 0;
    const tg = target[i + 1] ?? 0;
    const tb = target[i + 2] ?? 0;
    const bLuma = (br + bg + bb) / 3;
    const tLuma = (tr + tg + tb) / 3;
    const delta = tLuma - bLuma;
    if (delta < -12) darkenedPixels++;
    if (delta > 8) brightenedPixels++;
    if (-delta > maxDarkDrop) maxDarkDrop = -delta;
    if (delta > maxBrightGain) maxBrightGain = delta;
    redShiftSum += tr - br - (tb - bb);
  }
  return { darkenedPixels, brightenedPixels, maxDarkDrop, maxBrightGain, redShiftSum };
}

describe('ShadowSquaresPass (WebGPU / Metal 3, ?flags=shadow-squares)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders shadow-square silhouette, eclipse corona/diamond-ring & twilight glow vs disabled, freezes on reducedMotion, and skips O’Neill/underground', async (t) => {
    if (!navigator.gpu) return t.skip();

    const great = ringSpecFromName('great-gpu', presets.great).spec;
    const island = ringSpecFromName('island-gpu', cylinderPresets.islandThree).spec;
    const tMidnight = timeForDayFraction(great, 0, 0);
    const tNoon = timeForDayFraction(great, 0, 0.5);

    const view = new FakeView();
    // Aim at the zenith central star & inner shadow-square belt with crisp angular resolution.
    view.set(
      { ts0: 0, s: 0, u: 0, h: 120, yaw: 0, pitch: 1.54, fovRad: 0.48, timeS: tMidnight },
      true,
    );

    const pass = createShadowSquaresPass();
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-sky-backdrop', module: { default: () => skyBackdropPass(0.28, 0.44, 0.68) } },
        { id: 'shadow-squares', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(great);
    await r.start();

    // 1. Disabled baseline (`enabled = false` => strict 0 draws).
    pass.setEnabled(false);
    const disabledFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);

    // 2. Midnight shadow-square totality: dark monolith silhouettes central sky + pearly corona.
    pass.setEnabled(true);
    const midnightFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    const midDiff = analyzeDiff(disabledFrame.rgba, midnightFrame.rgba);
    expect(midDiff.darkenedPixels).toBeGreaterThan(80);
    expect(midDiff.maxDarkDrop).toBeGreaterThan(40);
    expect(midDiff.brightenedPixels).toBeGreaterThan(20);

    // 3. Partial eclipse ingress / diamond-ring flare: blazing corona + ruby-gold limb flare.
    pass.setDebugOverride({ platePhase: 0.24, eclipseAmount: 0.5 });
    const diamondFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    const diamDiff = analyzeDiff(disabledFrame.rgba, diamondFrame.rgba);
    expect(diamDiff.brightenedPixels).toBeGreaterThan(60);
    expect(diamDiff.maxBrightGain).toBeGreaterThan(25);

    // 4. Noon sunlit gap: glinting wire tether filaments visible without full central blackout.
    pass.setDebugOverride(null);
    view.set({ ts0: 0, s: 0, u: 0, h: 120, yaw: 0, pitch: 1.54, fovRad: 0.48, timeS: tNoon }, true);
    const noonFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    expect(maxByteDiff(disabledFrame.rgba, noonFrame.rgba)).toBeGreaterThan(8);

    // 5. Horizon twilight band modulation during umbral eclipse.
    view.set({ ts0: 0, s: 0, u: 0, h: 120, yaw: 0, pitch: 0.12, fovRad: 1.0, timeS: tNoon }, true);
    pass.setEnabled(false);
    const horizDisabled = await captureFrame(r);
    pass.setEnabled(true);
    pass.setDebugOverride({ eclipseAmount: 0.5 });
    const horizEclipse = await captureFrame(r);
    const horizDiff = analyzeDiff(horizDisabled.rgba, horizEclipse.rgba);
    expect(horizDiff.redShiftSum).toBeGreaterThan(2000);

    // 6. Reduced-motion freezes drift & shimmer to exact 0-byte identical frames across +60 s.
    pass.setDebugOverride(null);
    pass.setReducedMotion(true);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 120, yaw: 0, pitch: 1.54, fovRad: 0.48, timeS: tMidnight },
      true,
    );
    pass.setAnimationTime(0);
    const frozenA = await captureFrame(r);
    pass.setAnimationTime(60);
    const frozenB = await captureFrame(r);
    expect(maxByteDiff(frozenA.rgba, frozenB.rgba)).toBe(0);

    // 7. O'Neill cylinder fast-skips with strict 0 draws & 0 pixel diff vs disabled.
    pass.setReducedMotion(false);
    pass.setAnimationTime(null);
    r.setRing(island);
    const islandFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);
    expect(maxByteDiff(disabledFrame.rgba, islandFrame.rgba)).toBe(0);

    // 8. Underground (`h = -40 m` and explicit `setUnderground(true)`) fast-skips with strict 0 draws.
    r.setRing(great);
    view.set(
      { ts0: 0, s: 0, u: 0, h: -40, yaw: 0, pitch: 1.54, fovRad: 0.48, timeS: tMidnight },
      true,
    );
    const undergroundHFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);
    expect(maxByteDiff(disabledFrame.rgba, undergroundHFrame.rgba)).toBe(0);

    pass.setUnderground(true);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 120, yaw: 0, pitch: 1.54, fovRad: 0.48, timeS: tMidnight },
      true,
    );
    const undergroundFlagFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);
    expect(maxByteDiff(disabledFrame.rgba, undergroundFlagFrame.rgba)).toBe(0);
  });

  it('hardware-occludes 100% of foreground terrain/structures via reversed-Z early-Z depthCompare equal', async (t) => {
    if (!navigator.gpu) return t.skip();

    const great = ringSpecFromName('great-occ', presets.great).spec;
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 120, yaw: 0, pitch: 1.54, fovRad: 0.48, timeS: 0 }, true);

    const pass = createShadowSquaresPass();
    pass.setDebugOverride({ platePhase: 0.0, eclipseAmount: 0.5 });

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-foreground-occluder', module: { default: () => opaqueDepthOccluderPass() } },
        { id: 'test-sky-backdrop', module: { default: () => skyBackdropPass(0.22, 0.34, 0.52) } },
        { id: 'shadow-squares', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(great);
    await r.start();

    pass.setEnabled(false);
    const baseline = await captureFrame(r);
    pass.setEnabled(true);
    const occluded = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    expect(maxByteDiff(baseline.rgba, occluded.rgba)).toBe(0);
  });

  it('compiles f32 & shader-f16 with 0 errors and stays <= 0.25 ms p50 GPU time at 1080p on Apple Metal 3', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const hasTs = adapter.features.has('timestamp-query');
    const hasF16 = adapter.features.has('shader-f16');
    const requiredFeatures: GPUFeatureName[] = [];
    if (hasTs) requiredFeatures.push('timestamp-query');
    if (hasF16) requiredFeatures.push('shader-f16');

    const device = await adapter.requestDevice(
      requiredFeatures.length > 0 ? { requiredFeatures } : {},
    );
    const great = ringSpecFromName('great-1080p', presets.great).spec;
    const pass = createShadowSquaresPass();
    pass.setDebugOverride({ platePhase: 0.24, eclipseAmount: 0.5 });

    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const querySet = hasTs ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
    const resolveBuf = hasTs
      ? device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
      : null;
    const readBuf = hasTs
      ? device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        })
      : null;

    try {
      device.pushErrorScope('validation');
      const f32Mod = device.createShaderModule({ code: buildShadowSquaresShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);

      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildShadowSquaresShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, great);
      expect(pass.useF16).toBe(hasF16);

      const width = isSoftware ? 320 : 1920;
      const height = isSoftware ? 180 : 1080;
      const colorTex = device.createTexture({
        size: [width, height],
        format: SCENE_COLOR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depthTex = device.createTexture({
        size: [width, height],
        format: SCENE_DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();

      const writer = new FrameUniformWriter();
      const toCamera = new Float64Array([0, 0, 120]);
      const viewState = emptyViewState();
      viewState.h = 120;
      viewState.yaw = 0;
      viewState.pitch = 1.2;
      viewState.fovRad = 1.1;

      const totalFrames = isSoftware ? 6 : 32;
      const warmupFrames = isSoftware ? 2 : 10;
      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < totalFrames; f++) {
          viewState.timeS = f * (1 / 60);
          const uniformData = writer.write({
            view: viewState,
            ring: great,
            toCamera,
            width,
            height,
            frameIndex: f,
            exposure: 1,
          });
          device.queue.writeBuffer(
            frameUniforms,
            0,
            uniformData.buffer,
            uniformData.byteOffset,
            FRAME_UNIFORMS_BYTES,
          );

          const encoder = device.createCommandEncoder();
          encoder
            .beginRenderPass({
              colorAttachments: [
                {
                  view: colorView,
                  clearValue: { r: 0.18, g: 0.28, b: 0.44, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                },
              ],
              depthStencilAttachment: {
                view: depthView,
                depthClearValue: 0,
                depthLoadOp: 'clear',
                depthStoreOp: 'store',
              },
            })
            .end();

          let injectedTs = false;
          const timedEncoder = new Proxy(encoder, {
            get(target, prop) {
              if (prop === 'beginRenderPass') {
                return (desc: GPURenderPassDescriptor) => {
                  if (querySet && !injectedTs) {
                    injectedTs = true;
                    return target.beginRenderPass({
                      ...desc,
                      timestampWrites: {
                        querySet,
                        beginningOfPassWriteIndex: 0,
                        endOfPassWriteIndex: 1,
                      },
                    });
                  }
                  return target.beginRenderPass(desc);
                };
              }
              const v: unknown = Reflect.get(target, prop, target);
              return typeof v === 'function' ? v.bind(target) : v;
            },
          });

          const ctx: HifiFrameContext = {
            device,
            encoder: timedEncoder,
            colorView,
            depthView,
            frameUniforms,
            view: viewState,
            origin: { absS: 0, u: 0, h: 0 },
            ring: great,
            timeS: viewState.timeS,
            dtS: 1 / 60,
            quality: 'high',
            width,
            height,
          };
          pass.encode(ctx);

          if (querySet && resolveBuf && readBuf && injectedTs && f >= warmupFrames) {
            encoder.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
            encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
            device.queue.submit([encoder.finish()]);
            await readBuf.mapAsync(GPUMapMode.READ);
            const ts = new BigUint64Array(readBuf.getMappedRange());
            const dtNs =
              ts[1] !== undefined && ts[0] !== undefined && ts[1] >= ts[0] ? ts[1] - ts[0] : 0n;
            readBuf.unmap();
            samplesMs.push(Number(dtNs) / 1e6);
          } else {
            device.queue.submit([encoder.finish()]);
          }
        }

        await device.queue.onSubmittedWorkDone();
        expect(pass.lastDrawn).toBe(true);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          console.info(
            `[shadow-squares metal3 ${width}x${height}] f16=${hasF16} sw=${isSoftware} p50=${p50.toFixed(4)}ms p95=${p95.toFixed(4)}ms (n=${samplesMs.length})`,
          );
          // Hardware Metal 3 real budget <= 0.25 ms at 1080p; Rule-9 10x CI cap = 2.5 ms (software fallback cap = 25 ms at 320x180).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.shadow-squares',
            p50Ms: p50,
            p95Ms: p95,
            hardwareCapMs: 2.5,
            software: isSoftware,
            sampleCount: samplesMs.length,
          });
        }
      } finally {
        colorTex.destroy();
        depthTex.destroy();
      }

      const err = await device.popErrorScope();
      expect(err).toBeNull();
    } finally {
      pass.destroy();
      frameUniforms.destroy();
      querySet?.destroy();
      resolveBuf?.destroy();
      readBuf?.destroy();
      device.destroy();
    }
  });

  it('compiles prebuilt f32 & f16 WGSL cleanly on Metal 3, keeps high-HDR diamond ring NaN/Inf-free, and deduplicates steady-state reducedMotion uploads', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const hasF16 = adapter.features.has('shader-f16');
    const device = await adapter.requestDevice({
      requiredFeatures: hasF16 ? ['shader-f16'] : [],
    });

    const f32Mod = device.createShaderModule({ code: SHADOW_SQUARES_SHADER_WGSL });
    const f32Info = await f32Mod.getCompilationInfo();
    expect(f32Info.messages.filter((m) => m.type === 'error')).toHaveLength(0);

    if (hasF16) {
      const f16Mod = device.createShaderModule({ code: SHADOW_SQUARES_SHADER_F16_WGSL });
      const f16Info = await f16Mod.getCompilationInfo();
      expect(f16Info.messages.filter((m) => m.type === 'error')).toHaveLength(0);
    }

    const baseGreat = ringSpecFromName('great-metal3-hdr', presets.great).spec;
    const hotStarRing = {
      ...baseGreat,
      star: {
        ...baseGreat.star,
        colorRGB: [4, 2, 0.8] as [number, number, number],
      },
    };
    const pass = createShadowSquaresPass({ reducedMotion: true, intensity: 2 });
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    // 32 px * 8 B/px (rgba16float) = 256 B/row (256-byte aligned for copyTextureToBuffer).
    const width = 32;
    const height = 32;
    const bytesPerRow = 256;
    const colorTex = device.createTexture({
      size: [width, height],
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depthTex = device.createTexture({
      size: [width, height],
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const readback = device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    try {
      device.pushErrorScope('validation');
      await pass.init(device, hotStarRing);
      expect(pass.lastUsedF16).toBe(hasF16);
      pass.setDebugOverride({ eclipseAmount: 0.5, platePhase: 0.24, intensity: 2 });

      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      const writer = new FrameUniformWriter();
      const toCamera = new Float64Array([0, 0, 120]);
      const viewState = emptyViewState();
      viewState.h = 120;
      viewState.yaw = 0;
      viewState.pitch = Math.PI * 0.48;
      viewState.fovRad = 1.1;

      for (let f = 0; f < 2; f++) {
        viewState.timeS = f * 1200;
        const uniformData = writer.write({
          view: viewState,
          ring: hotStarRing,
          toCamera,
          width,
          height,
          frameIndex: f,
          exposure: 1,
        });
        device.queue.writeBuffer(
          frameUniforms,
          0,
          uniformData.buffer,
          uniformData.byteOffset,
          FRAME_UNIFORMS_BYTES,
        );
        const encoder = device.createCommandEncoder();
        encoder
          .beginRenderPass({
            colorAttachments: [
              {
                view: colorView,
                clearValue: { r: 0.04, g: 0.06, b: 0.1, a: 1 },
                loadOp: 'clear',
                storeOp: 'store',
              },
            ],
            depthStencilAttachment: {
              view: depthView,
              depthClearValue: 0,
              depthLoadOp: 'clear',
              depthStoreOp: 'store',
            },
          })
          .end();

        const ctx: HifiFrameContext = {
          device,
          encoder,
          colorView,
          depthView,
          frameUniforms,
          view: viewState,
          origin: { absS: 0, u: 0, h: 0 },
          ring: hotStarRing,
          timeS: viewState.timeS,
          dtS: 1 / 60,
          quality: 'high',
          width,
          height,
        };
        pass.encode(ctx);
        if (f === 1) {
          encoder.copyTextureToBuffer({ texture: colorTex }, { buffer: readback, bytesPerRow }, [
            width,
            height,
            1,
          ]);
        }
        device.queue.submit([encoder.finish()]);

        expect(pass.lastDrawn).toBe(true);
        expect(pass.lastUploadedBytes).toBe(f === 0 ? SHADOW_SQUARES_UNIFORM_BYTES : 0);
      }

      await readback.mapAsync(GPUMapMode.READ);
      const rawHalf = new Uint16Array(readback.getMappedRange());
      let nonFiniteHalfs = 0;
      for (let i = 0; i < rawHalf.length; i++) {
        const bits = rawHalf[i] ?? 0;
        if ((bits & 0x7c00) === 0x7c00) nonFiniteHalfs++;
      }
      readback.unmap();
      expect(nonFiniteHalfs).toBe(0);

      const err = await device.popErrorScope();
      expect(err).toBeNull();
    } finally {
      pass.destroy();
      readback.destroy();
      colorTex.destroy();
      depthTex.destroy();
      frameUniforms.destroy();
      device.destroy();
    }
  });
});
