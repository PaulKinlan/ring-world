import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import {
  buildGalacticBandShaderWgsl,
  createGalacticBandPass,
  flag,
  type GalacticBandPass,
} from './pass.ts';

function orbitalTestRing(atmosDensity: number): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 135792468n,
    atmosphere: { ...base.atmosphere, density: atmosDensity },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function sumRegion(
  rgba: Uint8Array,
  width: number,
  yStart: number,
  yEnd: number,
): { r: number; g: number; b: number; total: number; litPixels: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let litPixels = 0;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const pr = rgba[idx] ?? 0;
      const pg = rgba[idx + 1] ?? 0;
      const pb = rgba[idx + 2] ?? 0;
      r += pr;
      g += pg;
      b += pb;
      if (pr + pg + pb > 4) litPixels++;
    }
  }
  return { r, g, b, total: r + g + b, litPixels };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/**
 * Clears the entire depth buffer to reversed-Z 0.5 (opaque foreground geometry) before sky passes,
 * verifying that `GalacticBandPass` hardware-occludes 100% of solid pixels via `depthCompare: 'equal'`.
 */
function opaqueDepthOccluderPass(): RenderPass {
  return {
    name: 'test-depth-occluder',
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

describe('GalacticBandPass (WebGPU, ?flags=galactic-band)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders oblique galactic dust-lane & deep-space stars on night/airless skies, fast-skips daylight, and freezes cleanly under reducedMotion', async () => {
    const ring = orbitalTestRing(1.0);
    const halfCirc = ring.circumferenceM * 0.5;
    const view = new FakeView();
    // Look across-ring (+u) into open deep space away from the overhead arch band.
    view.set(
      { ts0: 0, s: halfCirc, u: 0, h: 40, yaw: Math.PI * 0.5, pitch: 0.55, fovRad: 1.2, timeS: 0 },
      true,
    );

    const pass = createGalacticBandPass();
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'galactic-band', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Night open sky: draws galactic band + multi-spectral starfield cleanly with 0 GPU errors.
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    const nightStats = sumRegion(nightFrame.rgba, 160, 0, 90);
    expect(nightStats.total).toBeGreaterThan(250);
    expect(nightStats.litPixels).toBeGreaterThan(80);

    // 2. Reduced-motion freezes animation cleanly to exact 0-byte diff across +60 s and 0-byte steady-state uploads.
    pass.setReducedMotion(true);
    pass.setAnimationTime(0);
    const frozenA = await captureFrame(r);
    pass.setAnimationTime(60);
    const frozenB = await captureFrame(r);
    expect(maxByteDiff(frozenA.rgba, frozenB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);

    // 3. Bright atmospheric noon (s = 0) => strict 0-draw fast-skip and 0-pixel output.
    pass.setReducedMotion(false);
    pass.setAnimationTime(null);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 40, yaw: Math.PI * 0.5, pitch: 0.55, fovRad: 1.2, timeS: 0 },
      true,
    );
    const dayFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);
    expect(sumRegion(dayFrame.rgba, 160, 0, 90).total).toBe(0);

    // 4. Airless ring at noon (density = 0) => still renders deep-space galaxy & stars!
    const airless = orbitalTestRing(0);
    r.setRing(airless);
    const airlessNoonFrame = await captureFrame(r);
    expect(pass.lastDrawn).toBe(true);
    const airlessStats = sumRegion(airlessNoonFrame.rgba, 160, 0, 90);
    expect(airlessStats.total).toBeGreaterThan(250);

    // 5. Option A continuous-land O'Neill cylinder => strict 0-draw skip even at night.
    r.setRing({ ...ring, ends: 'caps', bands: 1 });
    view.set(
      { ts0: 0, s: halfCirc, u: 0, h: 40, yaw: Math.PI * 0.5, pitch: 0.55, fovRad: 1.2, timeS: 0 },
      true,
    );
    await captureFrame(r);
    expect(pass.lastDrawn).toBe(false);

    // 6. Regression #2681: Option B capped O'Neill cylinder on an odd-dimension canvas (161x91) so
    // center pixel (80, 45) has exact ndc = (0, 0) -> dir = (0, +1, 0) -> a === 0. Looking from the
    // cylinder axis directly into the solid end-cap disc must emit 0 leaked deep-space pixels.
    const capRing: RingSpec = {
      ...ring,
      radiusM: 3_200,
      widthM: 3_200,
      ends: 'caps',
      bands: 3,
      atmosphere: { ...ring.atmosphere, density: 0 },
    };
    const capView = new FakeView();
    capView.set(
      { ts0: 0, s: halfCirc, u: 0, h: 3_200, yaw: Math.PI * 0.5, pitch: 0, fovRad: 1.0, timeS: 0 },
      true,
    );
    const passCap = createGalacticBandPass();
    const rCap = new Renderer({
      size: { width: 161, height: 91 },
      view: capView,
      flags: new Set([flag]),
      passes: [{ id: 'galactic-band', module: { default: () => passCap, flag } }],
      quality: 'high',
    });
    renderers.push(rCap);
    rCap.setRing(capRing);
    await rCap.start();
    const capFrame = await captureFrame(rCap);
    expect(passCap.lastDrawn).toBe(true);
    expect(sumRegion(capFrame.rgba, 161, 0, 91).total).toBe(0);
  });

  it('hardware-occludes 100% of solid foreground geometry via reversed-Z early-Z and meets 1080p high encode budget', async () => {
    const ring = orbitalTestRing(1.0);
    const halfCirc = ring.circumferenceM * 0.5;
    const view = new FakeView();
    view.set(
      { ts0: 0, s: halfCirc, u: 0, h: 40, yaw: Math.PI * 0.5, pitch: 0.55, fovRad: 1.2, timeS: 0 },
      true,
    );

    // Foreground depth occluder sets depth = 0.5 across all pixels -> GalacticBandPass must leak 0 pixels!
    const passOccluded = createGalacticBandPass();
    const rOccluded = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => opaqueDepthOccluderPass() } },
        { id: 'galactic-band', module: { default: () => passOccluded, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOccluded);
    rOccluded.setRing(ring);
    await rOccluded.start();
    const occludedFrame = await captureFrame(rOccluded);
    expect(passOccluded.lastDrawn).toBe(true);
    expect(sumRegion(occludedFrame.rgba, 128, 0, 72).total).toBe(0);

    // 1080p high warm encode timing check (Rule 9: real CPU frame budget < 0.5 ms/frame,
    // 10x CI headroom cap < 5.0 ms normalised via @arcward/perfkit measureBudget).
    const passPerf: GalacticBandPass = createGalacticBandPass();
    const rPerf = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'galactic-band', module: { default: () => passPerf, flag } }],
      quality: 'high',
    });
    renderers.push(rPerf);
    rPerf.setRing(ring);
    await rPerf.start();

    const framesPerRound = 10;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < framesPerRound; i++) {
          rPerf.frame();
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const perFrameNormMs = stats.normalisedMs / framesPerRound;
    const perFrameRawMs = stats.ms / framesPerRound;
    console.info(
      `[galactic-band] 1080p high warm frame CPU: normalised=${perFrameNormMs.toFixed(4)} ms/frame, raw=${perFrameRawMs.toFixed(4)} ms/frame (runner=${stats.runnerFactor.toFixed(2)}, passEncode=${passPerf.lastEncodeCpuMs.toFixed(4)} ms)`,
    );
    expect(passPerf.lastDrawn).toBe(true);
    expect(perFrameNormMs).toBeLessThan(5.0);
  });

  it('compiles f32 & shader-f16 WGSL variants cleanly and meets Metal 3 GPU timestamp budget', async () => {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    expect(adapter).not.toBeNull();
    if (!adapter) return;

    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const hasF16 = adapter.features.has('shader-f16');
    const hasTs = adapter.features.has('timestamp-query');
    const requiredFeatures: GPUFeatureName[] = [];
    if (hasF16) requiredFeatures.push('shader-f16');
    if (hasTs) requiredFeatures.push('timestamp-query');

    const device = await adapter.requestDevice(
      requiredFeatures.length > 0 ? { requiredFeatures } : {},
    );
    const ring = orbitalTestRing(1.0);
    const pass = createGalacticBandPass();
    const resources: Array<{ destroy(): void }> = [pass];

    try {
      device.pushErrorScope('validation');
      const f32Mod = device.createShaderModule({ code: buildGalacticBandShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);

      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildGalacticBandShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);
      // Lazy boot: init() compiles 0 GPU resources until warmupGpu() or first active encode().
      expect(pass.usedF16).toBe(false);
      await pass.warmupGpu();
      expect(pass.usedF16).toBe(hasF16);

      const width = isSoftware ? 320 : 1920;
      const height = isSoftware ? 180 : 1080;
      const totalFrames = isSoftware ? 6 : 24;
      const warmupFrames = isSoftware ? 2 : 8;

      const colorTex = device.createTexture({
        size: [width, height],
        format: SCENE_COLOR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      resources.push(colorTex);
      const depthTex = device.createTexture({
        size: [width, height],
        format: SCENE_DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      resources.push(depthTex);

      const uniformBuf = device.createBuffer({
        size: FRAME_UNIFORMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      resources.push(uniformBuf);

      const tanHalf = Math.tan(1.15 * 0.5);
      const aspect = width / height;
      const u8 = new Uint8Array(FRAME_UNIFORMS_BYTES);
      const f32 = new Float32Array(u8.buffer);
      f32.set(
        [aspect * tanHalf, 0, 0, 0, 0, 0, tanHalf, 0, 0, 0, 0, 0, 0.6, 0.5, 0.62, 1],
        16, // invViewProj
      );
      device.queue.writeBuffer(uniformBuf, 0, u8);

      const querySet = hasTs ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
      if (querySet) resources.push(querySet);
      const resolveBuf = hasTs
        ? device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
          })
        : null;
      if (resolveBuf) resources.push(resolveBuf);
      const readBuf = hasTs
        ? device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
          })
        : null;
      if (readBuf) resources.push(readBuf);

      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      const view = {
        ...emptyViewState(),
        s: ring.circumferenceM * 0.5,
        u: 0,
        h: 40,
        yaw: Math.PI * 0.5,
        pitch: 0.55,
        fovRad: 1.15,
      };
      const gpuSamplesMs: number[] = [];

      for (let f = 0; f < totalFrames; f++) {
        const encoder = device.createCommandEncoder();
        encoder
          .beginRenderPass({
            colorAttachments: [
              {
                view: colorView,
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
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
          frameUniforms: uniformBuf,
          view,
          origin: { absS: view.s, u: 0, h: 40 },
          ring,
          timeS: f * 0.016,
          dtS: 0.016,
          quality: 'high',
          width,
          height,
        };
        pass.encode(ctx);
        expect(pass.lastDrawn).toBe(true);

        if (querySet && resolveBuf && readBuf && injectedTs && f >= warmupFrames) {
          encoder.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
          encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
          device.queue.submit([encoder.finish()]);
          await readBuf.mapAsync(GPUMapMode.READ);
          const ts = new BigUint64Array(readBuf.getMappedRange());
          const t0 = ts[0] ?? 0n;
          const t1 = ts[1] ?? 0n;
          const dtNs = t1 >= t0 ? t1 - t0 : 0n;
          readBuf.unmap();
          gpuSamplesMs.push(Number(dtNs) / 1e6);
        } else {
          device.queue.submit([encoder.finish()]);
        }
      }

      await device.queue.onSubmittedWorkDone();
      const err = await device.popErrorScope();
      expect(err).toBeNull();

      if (gpuSamplesMs.length > 0) {
        const sorted = [...gpuSamplesMs].sort((a, b) => a - b);
        const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
        const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
        console.info(
          `[galactic-band ${width}x${height} gpu] f16=${hasF16} sw=${isSoftware} p50=${p50.toFixed(4)}ms p95=${p95.toFixed(4)}ms (hwCap=3.0ms)`,
        );
        assertHardwareGpuTimestampBudget({
          label: 'gpu.galactic-band',
          p50Ms: p50,
          p95Ms: p95,
          hardwareCapMs: 3.0,
          software: isSoftware,
          sampleCount: gpuSamplesMs.length,
        });
      }
    } finally {
      for (const res of resources.reverse()) {
        res.destroy();
      }
      device.destroy();
    }
  });
});
