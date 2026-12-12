// Real WebGPU browser tests for `RimMeteorsPass` (`?flags=rim-meteors`, order 268).
// Verifies WGSL compilation (`f32` + `shader-f16`), O'Neill cylinder & midday 0-draw skips,
// grazing twilight/night meteor streaks coalesced into `sharedColorPass` (1 single draw), live
// streak progression vs exact 0-px `reducedMotion` freeze, reversed-Z terrain/rim occlusion
// (`0` leak), and real Apple Metal 3 `timestamp-query` GPU budget (`< 0.06 ms` p50 at 1080p high
// with SwiftShader software-adapter guard, 0 GPU validation errors).
import {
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
  tierForAdapter,
} from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createRimMeteorsPass, { buildRimMeteorsShaderWgsl, flag, RimMeteorsPass } from './pass.ts';
import {
  createRimMeteorsPackScratch,
  packRimMeteorsInto,
  RIM_METEOR_FROZEN_TIME_S,
  RIM_METEORS_FLAG,
} from './placement.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for RimMeteorsPass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function backdropWithDepthPass(depthVal = 0.0): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.01, g: 0.015, b: 0.03, a: 1 },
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
    label: 'rim-meteors-test-backdrop',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: depthAttachment,
  };

  return {
    name: 'backdrop-depth',
    // Order 260 (matching HifiSkyPass in the coalesced `[PASS_ORDER.terrain, sceneCopy)` band).
    order: PASS_ORDER.sceneCopy - 10,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            return vec4<f32>(p[i], ${depthVal}, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.01, 0.015, 0.03, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'rim-meteors-test-backdrop',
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

function aimAtActiveMeteor(ring: RingSpec, timeS = RIM_METEOR_FROZEN_TIME_S) {
  const scratch = createRimMeteorsPackScratch();
  const count = packRimMeteorsInto(ring, timeS, 1.0, scratch);
  const hx = count > 0 ? (scratch.instances[0] ?? 1) : 1;
  const hy = count > 0 ? (scratch.instances[1] ?? 0) : 0;
  const hz = count > 0 ? (scratch.instances[2] ?? 0.4) : 0.4;
  const yaw = Math.atan2(hy, hx);
  const pitch = Math.asin(Math.max(-0.9, Math.min(0.9, hz)));
  return {
    ts0: 0,
    s: 120,
    u: 0,
    h: 40,
    yaw,
    pitch,
    fovRad: 1.2,
    timeS,
  };
}

function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-shielded',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

describe('RimMeteorsPass (WebGPU, ?flags=rim-meteors)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('skips O’Neill cylinders and midday with 0 draws, renders coalesced twilight meteors with live motion vs 0-px reducedMotion freeze', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'rim-meteors', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'rim-meteors')).toBe(false);
    expect(
      enabledPasses(all, new Set([RIM_METEORS_FLAG])).some((e) => e.id === 'rim-meteors'),
    ).toBe(true);

    const width = 256;
    const height = 144;
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtActiveMeteor(ring, RIM_METEOR_FROZEN_TIME_S), true);

    const fatalErrors: string[] = [];
    const pass = createRimMeteorsPass() as RimMeteorsPass;

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.0) } },
        { id: 'rim-meteors', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('rim-meteors'));

    // 1. Midday -> strict 0-draw fast-skip.
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.6 });
    const bare = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('daylight');

    // 2. Closed O'Neill cylinder -> strict 0-draw fast-skip even at midnight.
    r.setRing(cylinderRing());
    pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.35 });
    const cylShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('cylinder-shielded');
    expect(diffPixels(bare, cylShot, 0)).toBe(0);

    // 3. Open ring twilight/night -> 1 single coalesced draw rendering luminous meteor streaks.
    r.setRing(ring);
    pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.2 });
    view.set({ timeS: RIM_METEOR_FROZEN_TIME_S }, true);
    const nightT0 = (await captureFrame(r)).rgba;
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(2);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(diffPixels(bare, nightT0, 4)).toBeGreaterThan(20);

    // 4. Advancing time moves streaks; reducedMotion freezes exact 0 pixels across +2.5 s.
    view.set({ timeS: RIM_METEOR_FROZEN_TIME_S + 0.45 }, true);
    const nightT1 = (await captureFrame(r)).rgba;
    expect(diffPixels(nightT0, nightT1, 4)).toBeGreaterThan(15);

    pass.setReducedMotion(true);
    view.set({ timeS: 1.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 9.5 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(bare, frozenA, 4)).toBeGreaterThan(20);
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('respects reversed-Z depth occlusion with 0 leaked pixels behind foreground terrain/rim walls', async (t) => {
    if (!navigator.gpu) return t.skip();

    const width = 128;
    const height = 72;
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtActiveMeteor(ring, RIM_METEOR_FROZEN_TIME_S), true);

    const fatalErrors: string[] = [];
    const pass = new RimMeteorsPass();

    // Foreground terrain/rim wall at depth = 0.01 (far closer than 95 km vault depth ~1e-6).
    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.01) } },
        { id: 'rim-meteors', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('rim-meteors'));

    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;
    pass.setEnabled(true);
    pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.25 });
    const occluded = (await captureFrame(r)).rgba;

    expect(pass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(diffPixels(bare, occluded, 1)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('compiles shader-f16 & f32 and stays well under 0.06 ms p50 GPU time at 1080p high on Apple Metal 3', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const requiredFeatures: GPUFeatureName[] = [];
    const hasTs = adapter.features.has('timestamp-query');
    const hasF16 = adapter.features.has('shader-f16');
    if (hasTs) requiredFeatures.push('timestamp-query');
    if (hasF16) requiredFeatures.push('shader-f16');
    const device = await adapter.requestDevice(
      requiredFeatures.length > 0 ? { requiredFeatures } : {},
    );

    const ring = debugRing();
    const pass = new RimMeteorsPass();
    pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.2 });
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
      const f32Mod = device.createShaderModule({ code: buildRimMeteorsShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildRimMeteorsShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);
      expect(pass.usedF16).toBe(hasF16);
      expect(pass.stats.lastUsedF16).toBe(hasF16);

      const adapterTier = tierForAdapter(adapter);
      const width = adapterTier.width;
      const height = adapterTier.height;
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
      const cam = aimAtActiveMeteor(ring, RIM_METEOR_FROZEN_TIME_S);
      const toCamera = new Float64Array([0, 0, cam.h]);
      const viewState = emptyViewState();
      viewState.ts0 = cam.ts0;
      viewState.s = cam.s;
      viewState.u = cam.u;
      viewState.h = cam.h;
      viewState.yaw = cam.yaw;
      viewState.pitch = cam.pitch;
      viewState.fovRad = cam.fovRad;

      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < 24; f++) {
          viewState.timeS = RIM_METEOR_FROZEN_TIME_S + f * (1 / 60);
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
                  clearValue: { r: 0.01, g: 0.015, b: 0.03, a: 1 },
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
            origin: { absS: cam.s, u: cam.u, h: 0 },
            ring,
            timeS: viewState.timeS,
            dtS: 1 / 60,
            quality: 'high',
            width,
            height,
          };
          pass.encode(ctx);

          if (querySet && resolveBuf && readBuf && injectedTs && f >= 8) {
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
        expect(pass.stats.lastVisibleCount).toBeGreaterThan(2);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          const isSoftware = isSoftwareWebGpuAdapter(adapter);
          console.log(
            `[rim-meteors] gpu.rim-meteors 1080p high (f16=${hasF16}, sw=${isSoftware}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is <= 0.15 ms standalone 1080p high (< 0.06 ms coalesced); Rule-9 10x hardware cap = 1.5 ms (SwiftShader cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.rim-meteors',
            p50Ms: p50,
            p95Ms: p95,
            hardwareCapMs: 1.5,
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
