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
import { FrameUniformWriter } from '../frame/uniforms.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import {
  AXIAL_BEAMS_SHADER_F16_WGSL,
  AXIAL_BEAMS_SHADER_WGSL,
  type AxialBeamsPass,
  createAxialBeamsPass,
  flag,
} from './pass.ts';

function islandThreeRing(bands: 1 | 6, atmosDensity = 1.0): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands,
    atmosphere: { ...base.atmosphere, density: atmosDensity },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function sumFrame(rgba: Uint8Array): {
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
    const pr = rgba[i] ?? 0;
    const pg = rgba[i + 1] ?? 0;
    const pb = rgba[i + 2] ?? 0;
    r += pr;
    g += pg;
    b += pb;
    if (pr + pg + pb > 4) lit++;
  }
  return { r, g, b, total: r + g + b, lit };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/** Clears depth to reversed-Z 0.5 (immediate foreground surface ~0.3 m from eye). */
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

describe('AxialBeamsPass (WebGPU, ?flags=axial-beams)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders distinct Option B window light curtains vs Option A axial glow, fast-skips open/vacuum/night, and freezes under reducedMotion', async () => {
    const optB = islandThreeRing(6);
    const optA = islandThreeRing(1);
    const view = new FakeView();
    // Stand in Land Strip 0 looking upward & axially into the cylinder interior toward the spin axis & overhead windows.
    view.set(
      { ts0: 26, s: 42, u: 0, h: 40, yaw: Math.PI * 0.42, pitch: 0.72, fovRad: 1.15, timeS: 0 },
      true,
    );

    const pass = createAxialBeamsPass();
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'axial-beams', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(optB);
    await r.start();

    // 1. Option B Banded O'Neill Cylinder: diagonal window-strip light curtains + zero-G mist core.
    const frameB = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('option-b');
    expect(pass.lastUsedF16).toBe(pass.usingF16);
    const statsB = sumFrame(frameB.rgba);
    expect(statsB.total).toBeGreaterThan(200);
    expect(statsB.lit).toBeGreaterThan(100);

    // 1b. Defaulted Option B (`generator: 'oneill-banded-v1'` with omitted `bands`) renders identically to bands=6.
    const optBDefaulted: RingSpec = {
      ...optA,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    r.setRing(optBDefaulted);
    pass.setReducedMotion(true);
    pass.setDebugOverride({ timeS: 0 });
    const frameBDef = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('option-b');
    r.setRing(optB);
    const frameBRef = await captureFrame(r);
    expect(maxByteDiff(frameBDef.rgba, frameBRef.rgba)).toBe(0);
    pass.setReducedMotion(false);
    pass.setDebugOverride(null);

    // 2. Option A Continuous O'Neill Cylinder: warm central axial solar-tube filament (distinct from Option B).
    r.setRing(optA);
    const frameA = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('option-a');
    const statsA = sumFrame(frameA.rgba);
    expect(statsA.total).toBeGreaterThan(150);
    expect(maxByteDiff(frameA.rgba, frameB.rgba)).toBeGreaterThan(2);

    // 3. Reduced motion freezes frames to exact 0-byte diff across +60 s and skips writeBuffer.
    r.setRing(optB);
    pass.setReducedMotion(true);
    pass.setDebugOverride({ timeS: 0 });
    const frozen1 = await captureFrame(r);
    pass.setDebugOverride({ timeS: 60 });
    const frozen2 = await captureFrame(r);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(maxByteDiff(frozen1.rgba, frozen2.rgba)).toBe(0);

    // 4. Open Ringworld, airless cylinder, and night fast-skip with strict 0 draws and 0 pixels.
    pass.setReducedMotion(false);
    pass.setDebugOverride(null);
    r.setRing(debugRing());
    const openFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('open-ring');
    expect(sumFrame(openFrame.rgba).total).toBe(0);

    r.setRing(islandThreeRing(6, 0));
    await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');

    r.setRing(optB);
    pass.setDebugOverride({ daylight: 0 });
    await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
  });

  it('occludes behind foreground depth and meets 1080p high encode budget', async () => {
    const optB = islandThreeRing(6);
    const view = new FakeView();
    view.set(
      { ts0: 26, s: 42, u: 0, h: 40, yaw: Math.PI * 0.42, pitch: 0.72, fovRad: 1.15, timeS: 0 },
      true,
    );

    // Near foreground depth occluder (`depth = 0.5` -> `tScene ~ 0.0001`) yields exact 0 volumetric leak.
    const passOcc = createAxialBeamsPass();
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'axial-beams', module: { default: () => passOcc, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(optB);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(passOcc.lastDrawCalls).toBe(1);
    expect(sumFrame(occFrame.rgba).total).toBe(0);

    // 1080p high warm encode timing check (Rule 9: real budget <= 1.0 ms/frame, 10x CI cap = 10 ms; SwiftShader 50 ms).
    const passPerf: AxialBeamsPass = createAxialBeamsPass();
    const rPerf = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'axial-beams', module: { default: () => passPerf, flag } }],
      quality: 'high',
    });
    renderers.push(rPerf);
    rPerf.setRing(optB);
    await rPerf.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);
    const cpuBudget = await measureBudget(
      () => {
        rPerf.frame();
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    console.info(
      `[axial-beams] 1080p high frame encode normalisedMs=${cpuBudget.normalisedMs.toFixed(4)} ms (f16=${passPerf.usingF16}, sw=${isSoftware})`,
    );
    expect(passPerf.lastDrawCalls).toBe(1);
    expect(cpuBudget.normalisedMs).toBeLessThan(isSoftware ? 50.0 : 10.0);
  });

  it('compiles f32 & f16 WGSL cleanly and meets 1080p Apple Metal 3 GPU timestamp budget', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    expect(adapter).not.toBeNull();
    if (!adapter) return;

    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const hasTs = adapter.features.has('timestamp-query');
    const hasF16 = adapter.features.has('shader-f16');
    const requiredFeatures: GPUFeatureName[] = [];
    if (hasTs) requiredFeatures.push('timestamp-query');
    if (hasF16) requiredFeatures.push('shader-f16');

    const device = await adapter.requestDevice(
      requiredFeatures.length > 0 ? { requiredFeatures } : {},
    );
    const optB = islandThreeRing(6);
    const pass = createAxialBeamsPass();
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
      const f32Mod = device.createShaderModule({ code: AXIAL_BEAMS_SHADER_WGSL });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);

      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: AXIAL_BEAMS_SHADER_F16_WGSL });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, optB);
      expect(pass.usingF16).toBe(hasF16);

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
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();

      const writer = new FrameUniformWriter();
      const toCamera = new Float64Array([0, 0, 40]);
      const viewState = emptyViewState();
      viewState.ts0 = 26;
      viewState.s = 42;
      viewState.h = 40;
      viewState.yaw = Math.PI * 0.42;
      viewState.pitch = 0.72;
      viewState.fovRad = 1.15;

      const totalFrames = isSoftware ? 6 : 24;
      const warmupFrames = isSoftware ? 2 : 8;
      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < totalFrames; f++) {
          viewState.timeS = f * (1 / 60);
          const uniformData = writer.write({
            view: viewState,
            ring: optB,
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
                  clearValue: { r: 0.08, g: 0.14, b: 0.24, a: 1 },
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
            origin: { absS: 0, u: 0, h: 40 },
            ring: optB,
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
        expect(pass.lastDrawCalls).toBe(1);
        expect(pass.lastMode).toBe('option-b');
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          console.info(
            `[axial-beams metal3 ${width}x${height}] f16=${hasF16} sw=${isSoftware} p50=${p50.toFixed(4)}ms p95=${p95.toFixed(4)}ms (n=${samplesMs.length})`,
          );
          // Hardware Metal 3 real 1080p Option B budget <= 1.2 ms; Rule-9 10x CI cap = 12.0 ms (software 25.0 ms at 320x180).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.axial-beams',
            p50Ms: p50,
            p95Ms: p95,
            hardwareCapMs: 12.0,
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
});
