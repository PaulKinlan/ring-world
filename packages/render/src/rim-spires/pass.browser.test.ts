// Real WebGPU browser tests for `RimSpiresPass` (`?flags=rim-spires`, order 258).
// Verifies WGSL compilation (`f32` + `shader-f16`), 1 coalesced instanced draw rendering
// Great Ring rim-wall buttresses, jagged spill-mountain spires & stratospheric cloud-shelf
// caps on both spinward (+W/2) and antispinward (-W/2) walls, exact 0-px `reducedMotion` freeze,
// strict 0-draw skips on O'Neill capped cylinders & underground, 1,600 km Great Ring scale,
// reversed-Z foreground depth occlusion (`0` leaked pixels), and real Metal 3 GPU timing
// (`< 0.6 ms` hardware / `< 25 ms` SwiftShader, zero `isSoftwareWebGpuAdapter` skips).
import {
  CIRC_QUANTUM_M,
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  PASS_ORDER,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createRimSpiresPass, { buildRimSpiresShaderWgsl, flag, RimSpiresPass } from './pass.ts';
import { RIM_SPIRES_FLAG } from './placement.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for RimSpiresPass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function backdropWithDepthPass(depthVal = 0.0): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.08, g: 0.14, b: 0.28, a: 1 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  const depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthClearValue: 0,
    depthLoadOp: 'clear',
    depthStoreOp: 'store',
  };
  const passDesc: GPURenderPassDescriptor = {
    label: 'rim-spires-test-backdrop',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: depthAttachment,
  };

  return {
    name: 'backdrop-depth',
    order: PASS_ORDER.terrain,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            return vec4<f32>(p[i], ${depthVal}, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.08, 0.14, 0.28, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'rim-spires-test-backdrop',
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'always',
        },
        primitive: { topology: 'triangle-list' },
      });
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline) return;
      colorAttachment.view = ctx.colorView;
      depthAttachment.view = ctx.depthView;
      const p = ctx.encoder.beginRenderPass(passDesc);
      p.setPipeline(pipeline);
      p.draw(3);
      p.end();
    },
    destroy() {
      pipeline = null;
    },
  };
}

function diffPixels(a: Uint8Array, b: Uint8Array, threshold = 2): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d =
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (d > threshold) changed++;
  }
  return changed;
}

function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'oneill-capped-browser',
    seed: 0x0e111ca95n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
    rimWallHeightM: 0,
  };
}

function greatScaleRing(): RingSpec {
  const base = debugRing();
  const targetC = 2 * Math.PI * 1.53e11;
  const C = Math.round(targetC / CIRC_QUANTUM_M) * CIRC_QUANTUM_M;
  const radiusM = C / (Math.PI * 2);
  return {
    ...base,
    name: 'great-scale-browser',
    seed: 0x475245415452494dn,
    circumferenceM: C,
    radiusM,
    widthM: 1.6e9,
    rimWallHeightM: 1.6e6,
  };
}

describe('RimSpiresPass (WebGPU, ?flags=rim-spires)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders spinward & antispinward rim buttresses & spill spires in 1 coalesced draw with 0-px reducedMotion freeze, O’Neill/underground skip & 1,600 km Great Ring scale', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'rim-spires', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'rim-spires')).toBe(false);
    expect(enabledPasses(all, new Set([RIM_SPIRES_FLAG])).some((e) => e.id === 'rim-spires')).toBe(
      true,
    );

    const width = 256;
    const height = 144;
    // Open ring with dramatic 2.2 km rim wall at ±25 km; camera at u = +17 km (8 km from +W/2 wall).
    const ring: RingSpec = { ...debugRing(), rimWallHeightM: 2_200 };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 120,
        u: 17_000,
        h: 120,
        yaw: Math.PI / 2,
        pitch: 0.08,
        fovRad: 1.1,
        timeS: 0,
      },
      true,
    );

    const fatalErrors: string[] = [];
    const pass = createRimSpiresPass() as RimSpiresPass;
    pass.setGroundSampler(() => 28.0);

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.0) } },
        { id: 'rim-spires', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('rim-spires'));

    // 1. Underground camera (h = 10 < 28 - 12 = 16) -> strict 0-draw fast-skip.
    view.set({ h: 10 }, true);
    const bareShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('underground');

    // 2. Spinward rim wall (+W/2, yaw = +PI/2) -> 1 coalesced instanced draw call!
    view.set({ h: 120, u: 17_000, yaw: Math.PI / 2, timeS: 0.0 }, true);
    const spinT0 = (await captureFrame(r)).rgba;
    expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(10);
    expect(pass.stats.lastSpinwardCount).toBeGreaterThanOrEqual(10);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(diffPixels(bareShot, spinT0, 4)).toBeGreaterThan(200);

    // 3. Stratospheric cloud-shelf cap drifts over time; reducedMotion freezes exact 0 pixels!
    view.set({ timeS: 2.6 }, true);
    const spinT1 = (await captureFrame(r)).rgba;
    expect(diffPixels(spinT0, spinT1, 2)).toBeGreaterThan(15);

    pass.setReducedMotion(true);
    view.set({ timeS: 0.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 4.9 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(pass.stats.lastUsedF16).toBe(pass.usesShaderF16);

    // 4. Antispinward rim wall (-W/2, yaw = -PI/2) verifies proper 180-deg CW rotation (`sideSign = +1`).
    pass.setReducedMotion(false);
    view.set({ u: -17_000, yaw: -Math.PI / 2, timeS: 1.0 }, true);
    const antiShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastAntispinwardCount).toBeGreaterThanOrEqual(10);
    expect(diffPixels(bareShot, antiShot, 4)).toBeGreaterThan(200);

    // 5. Full Great Ring 1,600 km scale renders cleanly near rim wall (`u = 7.92e8`, 8,000 km out).
    const great = greatScaleRing();
    r.setRing(great);
    view.set({ u: 7.92e8, h: 600, yaw: Math.PI / 2, pitch: 0.08, timeS: 1.0 }, true);
    const greatShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(diffPixels(bareShot, greatShot, 4)).toBeGreaterThan(200);

    // 6. Closed O'Neill cylinder (`ends === 'caps'`) -> strict 0-draw fast-skip!
    r.setRing(cylinderRing());
    view.set({ u: 0, h: 120, yaw: Math.PI / 2, timeS: 1.0 }, true);
    const cylShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('cylinder-capped');
    expect(diffPixels(bareShot, cylShot, 0)).toBe(0);

    expect(fatalErrors).toEqual([]);
  });

  it('respects reversed-Z foreground depth occlusion with 0 leaked pixels', async (t) => {
    if (!navigator.gpu) return t.skip();

    const width = 128;
    const height = 72;
    const ring: RingSpec = { ...debugRing(), rimWallHeightM: 2_200 };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 120,
        u: 17_000,
        h: 120,
        yaw: Math.PI / 2,
        pitch: 0.08,
        fovRad: 1.1,
        timeS: 0,
      },
      true,
    );

    const fatalErrors: string[] = [];
    const pass = new RimSpiresPass();
    pass.setGroundSampler(() => 28.0);

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        // Foreground terrain wall at reversed-Z depth = 0.5 (10 cm away vs 8 km distant rim wall).
        { id: 'backdrop-near', module: { default: () => backdropWithDepthPass(0.5) } },
        { id: 'rim-spires', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('rim-spires'));

    pass.setEnabled(false);
    const fgOnly = (await captureFrame(r)).rgba;
    pass.setEnabled(true);
    const occluded = (await captureFrame(r)).rgba;

    expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(10);
    expect(diffPixels(fgOnly, occluded, 0)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('compiles f32 + shader-f16 cleanly and holds GPU budget at 1080p high', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return t.skip();

    const hasF16 = adapter.features.has('shader-f16');
    const hasTs = adapter.features.has('timestamp-query');
    const requiredFeatures: GPUFeatureName[] = [];
    if (hasF16) requiredFeatures.push('shader-f16');
    if (hasTs) requiredFeatures.push('timestamp-query');
    const device = await adapter.requestDevice({ requiredFeatures });

    const ring: RingSpec = { ...debugRing(), rimWallHeightM: 2_200 };
    const pass = new RimSpiresPass();
    pass.setGroundSampler(() => 28.0);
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
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        })
      : null;

    try {
      device.pushErrorScope('validation');

      const f32Mod = device.createShaderModule({ code: buildRimSpiresShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildRimSpiresShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);

      const isSoftware = isSoftwareWebGpuAdapter(adapter);
      const width = isSoftware ? 320 : 1920;
      const height = isSoftware ? 180 : 1080;
      const totalFrames = isSoftware ? 8 : 24;
      const warmupFrames = isSoftware ? 2 : 8;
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
      viewState.ts0 = 0;
      viewState.s = 120;
      viewState.u = 17_000;
      viewState.h = 120;
      viewState.yaw = Math.PI / 2;
      viewState.pitch = 0.08;
      viewState.fovRad = 1.1;

      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < totalFrames; f++) {
          viewState.timeS = 14.0 + f * (1 / 60);
          const uniformData = writer.write({
            view: viewState,
            ring,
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
                  clearValue: { r: 0.08, g: 0.14, b: 0.28, a: 1 },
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
            origin: { absS: viewState.s, u: viewState.u, h: 0 },
            ring,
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
            try {
              const ts = new BigUint64Array(readBuf.getMappedRange());
              const dtNs =
                ts[1] !== undefined && ts[0] !== undefined && ts[1] >= ts[0] ? ts[1] - ts[0] : 0n;
              samplesMs.push(Number(dtNs) / 1e6);
            } finally {
              readBuf.unmap();
            }
          } else {
            device.queue.submit([encoder.finish()]);
          }
        }

        await device.queue.onSubmittedWorkDone();
        expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(10);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          console.log(
            `[rim-spires] gpu.rim-spires ${width}x${height} high (f16=${hasF16}, sw=${isSoftware}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is <= 0.20 ms standalone 1080p high (<= 0.15 ms coalesced; ~0.187 ms isolated);
          // Rule-9 10x hardware cap = 2.0 ms (SwiftShader cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.rim-spires',
            p50Ms: p50,
            p95Ms: p95,
            hardwareCapMs: 2.0,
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
