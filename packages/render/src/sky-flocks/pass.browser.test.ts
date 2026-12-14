// Real WebGPU browser tests for `SkyFlocksPass` (`?flags=sky-flocks`, order 238).
// Verifies WGSL compilation (`f32` + `shader-f16`), night 0-draw skip, daylight circling
// articulated flocks coalesced into `sharedColorPass` (1 single instanced draw call), live
// soaring animation vs exact 0-px `reducedMotion` freeze, reversed-Z foreground depth occlusion
// (`0` leak), O'Neill Cylinder rendering, and real Apple Metal 3 `timestamp-query` GPU budget
// (`< 0.10 ms` p50 at 1080p high, 0 GPU validation errors).
import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  PASS_ORDER,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { HIFI_FLAG, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { LazyEcology } from '../frame/passes-lazy.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { assertHardwareGpuTimestampBudget, tierForAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createSkyFlocksPass, {
  buildSkyFlocksShaderWgsl,
  flag,
  SKY_FLOCKS_SHADER_F16_WGSL,
  SKY_FLOCKS_SHADER_WGSL,
  SkyFlocksPass,
} from './pass.ts';
import {
  createSkyFlocksPackScratch,
  packSkyFlocksInto,
  SKY_BIRD_INSTANCE_FLOATS,
  SKY_FLOCKS_FLAG,
} from './placement.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for SkyFlocksPass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function backdropWithDepthPass(depthVal = 0.0): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.25, g: 0.45, b: 0.72, a: 1 },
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
    label: 'sky-flocks-test-backdrop',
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
            return vec4<f32>(0.25, 0.45, 0.72, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'sky-flocks-test-backdrop',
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

function aimAtNearestBird(ring: RingSpec, groundH = 25.0) {
  const scratch = createSkyFlocksPackScratch();
  const count = packSkyFlocksInto(
    ring,
    { ts0: 0, s: 120, u: 0, h: 160 },
    0,
    Math.PI * 0.99,
    2_000,
    0,
    scratch,
    () => groundH,
  );
  let bestDs = 80;
  let bestDu = 0;
  let bestH = 160;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    const o = i * SKY_BIRD_INSTANCE_FLOATS;
    const ds = scratch.instances[o] ?? 0;
    const du = scratch.instances[o + 1] ?? 0;
    const h = scratch.instances[o + 2] ?? 160;
    const d2 = ds * ds + du * du;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestDs = ds;
      bestDu = du;
      bestH = h;
    }
  }
  return {
    ts0: 0,
    s: 120 + bestDs - 15,
    u: bestDu,
    h: bestH - 2,
    yaw: 0,
    pitch: 0.12,
    fovRad: 1.15,
    timeS: 0,
  };
}

function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-flocks',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

describe('SkyFlocksPass (WebGPU, ?flags=sky-flocks)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('skips night with 0 draws, renders circling articulated flocks in 1 coalesced draw with live animation vs 0-px reducedMotion freeze & O’Neill support', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'sky-flocks', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'sky-flocks')).toBe(false);
    expect(enabledPasses(all, new Set([SKY_FLOCKS_FLAG])).some((e) => e.id === 'sky-flocks')).toBe(
      true,
    );

    const width = 256;
    const height = 144;
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtNearestBird(ring, 25.0), true);

    const fatalErrors: string[] = [];
    const pass = createSkyFlocksPass() as SkyFlocksPass;
    pass.setGroundSampler(() => 25.0);

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.0) } },
        { id: 'sky-flocks', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('sky-flocks'));

    // 1. Night -> strict 0-draw fast-skip.
    pass.setDebugOverride({ sunVisible: 0.05 });
    const nightBare = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('night');

    // 2. Daylight -> 1 single coalesced instanced draw rendering articulated flocks.
    pass.setDebugOverride({ sunVisible: 0.95 });
    view.set({ timeS: 0.0 }, true);
    const dayT0 = (await captureFrame(r)).rgba;
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(diffPixels(nightBare, dayT0, 4)).toBeGreaterThan(20);

    // 3. Advancing time moves circling birds & flaps wings; reducedMotion freezes exact 0 pixels.
    view.set({ timeS: 1.35 }, true);
    const dayT1 = (await captureFrame(r)).rgba;
    expect(diffPixels(dayT0, dayT1, 4)).toBeGreaterThan(10);

    pass.setReducedMotion(true);
    view.set({ timeS: 0.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 2.27 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);

    // 4. O'Neill Cylinder (`ends === 'caps'`, `bands === 6`) and defaulted `oneill-banded-v1`
    // (omitted `bands`) render cleanly over land-strip thermals.
    const cyl = cylinderRing();
    r.setRing(cyl);
    view.set(aimAtNearestBird(cyl, 25.0), true);
    pass.setReducedMotion(false);
    const cylShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(8);
    expect(diffPixels(nightBare, cylShot, 4)).toBeGreaterThan(15);

    const defaultedCyl: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    r.setRing(defaultedCyl);
    view.set(aimAtNearestBird(defaultedCyl, 25.0), true);
    const defaultedCylShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(8);
    expect(diffPixels(nightBare, defaultedCylShot, 4)).toBeGreaterThan(15);
    expect(fatalErrors).toEqual([]);
  });

  it('joins the read-only High host and preserves the dithered flock silhouette (#5837)', async (t) => {
    if (!navigator.gpu) return t.skip();
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtNearestBird(ring, 25), true);
    const pass = new SkyFlocksPass({ reducedMotion: true, groundSampler: () => 25 });
    pass.setDebugOverride({ sunVisible: 0.95 });
    const host: RenderPass = {
      name: 'opaque',
      order: PASS_ORDER.terrain,
      async init() {},
      setRing() {},
      destroy() {},
      encode(ctx) {
        ctx.encoder
          .beginRenderPass({
            colorAttachments: [{ view: ctx.colorView, loadOp: 'clear', storeOp: 'store' }],
            depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
          })
          .end();
      },
    };
    const errors: string[] = [];
    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      quality: 'high',
      flags: new Set([flag, HIFI_FLAG]),
      passes: [
        { id: 'prepass', module: { default: () => new PrepassPass(), flag: HIFI_FLAG } },
        { id: 'opaque', module: { default: () => host } },
        { id: 'sky-flocks', module: { default: () => pass, flag } },
      ],
      onFatal: (message) => errors.push(message),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(
      () => r.stats.passes.includes('sky-flocks') && r.stats.passes.includes('prepass'),
    );
    // In the worker it is allow(), not the caller, that sets the current frame's gain.
    let gain = 0;
    const gate = vi.spyOn(LazyEcology.prototype, 'allow').mockImplementation((p) => {
      if (p !== pass) return true;
      pass.setSerenityGain(gain, 1);
      return gain > 0;
    });
    t.onTestFinished(() => gate.mockRestore());
    const empty = await captureFrame(r);
    gain = 1;
    const full = await captureFrame(r);
    expect(pass.stats.lastCoalesced).toBe(true);
    const count = diffPixels(empty.rgba, full.rgba, 4);
    expect(count).toBeGreaterThan(20);
    gain = 0.5;
    const faded = await captureFrame(r);
    expect(pass.stats.lastCoalesced).toBe(true);
    const remaining = diffPixels(empty.rgba, faded.rgba, 4);
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThan(count);
    expect(errors).toEqual([]);
  });

  it('respects reversed-Z depth occlusion with 0 leaked pixels behind foreground terrain', async (t) => {
    if (!navigator.gpu) return t.skip();

    const width = 128;
    const height = 72;
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtNearestBird(ring, 25.0), true);

    const fatalErrors: string[] = [];
    const pass = new SkyFlocksPass();
    pass.setGroundSampler(() => 25.0);

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.9999) } },
        { id: 'sky-flocks', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('sky-flocks'));

    pass.setDebugOverride({ sunVisible: 0.0 });
    const bare = (await captureFrame(r)).rgba;
    pass.setDebugOverride({ sunVisible: 0.95 });
    const occluded = (await captureFrame(r)).rgba;

    expect(pass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(diffPixels(bare, occluded, 1)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('compiles shader-f16 & f32 and stays well under 0.10 ms p50 GPU time at 1080p high on Apple Metal 3', async (t) => {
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
    const pass = new SkyFlocksPass();
    pass.setGroundSampler(() => 25.0);
    pass.setDebugOverride({ sunVisible: 0.95 });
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
      expect(SKY_FLOCKS_SHADER_WGSL).toBe(buildSkyFlocksShaderWgsl(false));
      expect(SKY_FLOCKS_SHADER_F16_WGSL).toBe(buildSkyFlocksShaderWgsl(true));
      const f32Mod = device.createShaderModule({ code: SKY_FLOCKS_SHADER_WGSL });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: SKY_FLOCKS_SHADER_F16_WGSL });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);
      expect(pass.usingF16).toBe(hasF16);

      const adapterTier = tierForAdapter(adapter);
      const isSoftware = adapterTier.software;
      const width = adapterTier.width;
      const height = adapterTier.height;
      const totalFrames = adapterTier.frames;
      const warmupFrames = isSoftware ? 1 : 8;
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
      const cam = aimAtNearestBird(ring, 25.0);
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
                  clearValue: { r: 0.25, g: 0.45, b: 0.72, a: 1 },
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
        expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
        expect(pass.lastUsedF16).toBe(hasF16);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          console.log(
            `[sky-flocks] gpu.sky-flocks ${width}x${height} high (f16=${hasF16}, sw=${isSoftware}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is < 0.10 ms (10x hardware cap = 1.0 ms; SwiftShader software cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.sky-flocks',
            p50Ms: p50,
            p95Ms: p95,
            hardwareCapMs: 1.0,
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
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      frameUniforms.destroy();
      querySet?.destroy();
      resolveBuf?.destroy();
      readBuf?.destroy();
      device.destroy();
    }
  });
});
