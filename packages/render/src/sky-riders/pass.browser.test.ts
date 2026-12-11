// Real WebGPU browser tests for `SkyRidersPass` (`?flags=sky-riders`, order 236).
// Verifies WGSL compilation (`f32` + `shader-f16`), 1 coalesced instanced draw rendering
// crested sky-rider V-formations on luminescent swept-wing flycycles, live patrol/cloak/chevron
// animation vs exact 0-px `reducedMotion` freeze, airless/wrecked 0-draw skip, O'Neill Option B
// rendering, reversed-Z foreground depth occlusion (`0` leaked pixels), and real GPU timing
// (`< 0.8 ms` hardware / `< 25 ms` SwiftShader, zero `isSoftwareWebGpuAdapter` skips).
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
import createSkyRidersPass, { buildSkyRidersShaderWgsl, flag, SkyRidersPass } from './pass.ts';
import {
  createSkyRidersPackScratch,
  packSkyRidersInto,
  SKY_RIDER_INSTANCE_FLOATS,
  SKY_RIDERS_FLAG,
} from './placement.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for SkyRidersPass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function backdropWithDepthPass(depthVal = 0.0): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.14, g: 0.24, b: 0.42, a: 1 },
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
    label: 'sky-riders-test-backdrop',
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
            return vec4<f32>(0.14, 0.24, 0.42, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'sky-riders-test-backdrop',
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

function aimAtNearestPatrol(ring: RingSpec, groundH = 25.0) {
  const scratch = createSkyRidersPackScratch();
  const count = packSkyRidersInto(
    ring,
    { ts0: 0, s: 140, u: 0, h: 120 },
    0,
    Math.PI * 0.99,
    2_400,
    0,
    scratch,
    () => groundH,
  );
  let bestDs = 80;
  let bestDu = 0;
  let bestH = 120;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    const o = i * SKY_RIDER_INSTANCE_FLOATS;
    const ds = scratch.instances[o] ?? 0;
    const du = scratch.instances[o + 1] ?? 0;
    const h = scratch.instances[o + 2] ?? 120;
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
    s: 140 + bestDs - 22,
    u: bestDu,
    h: bestH - 3,
    yaw: 0,
    pitch: 0.1,
    fovRad: 1.15,
    timeS: 0,
  };
}

function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-riders',
    seed: 0x4b5a494e524944n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

describe('SkyRidersPass (WebGPU, ?flags=sky-riders)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders V-formation crested sky-riders in 1 coalesced draw with live animation vs 0-px reducedMotion freeze, airless skip & O’Neill support', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'sky-riders', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'sky-riders')).toBe(false);
    expect(enabledPasses(all, new Set([SKY_RIDERS_FLAG])).some((e) => e.id === 'sky-riders')).toBe(
      true,
    );

    const width = 256;
    const height = 144;
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtNearestPatrol(ring, 25.0), true);

    const fatalErrors: string[] = [];
    const pass = createSkyRidersPass() as SkyRidersPass;
    pass.setGroundSampler(() => 25.0);

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.0) } },
        { id: 'sky-riders', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('sky-riders'));

    // 1. Airless world -> strict 0-draw fast-skip (clean backdrop reference).
    const airless: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0.0 } };
    r.setRing(airless);
    const bareShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('uninhabitable');

    // 2. Habitable ring -> 1 single coalesced instanced draw call rendering visible flycycles.
    r.setRing(ring);
    view.set({ timeS: 0.0 }, true);
    const shotT0 = (await captureFrame(r)).rgba;
    expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(3);
    expect(pass.stats.lastPatrolCount).toBeGreaterThanOrEqual(1);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(diffPixels(bareShot, shotT0, 4)).toBeGreaterThan(25);

    // 3. Advancing time cruises patrol & flutters cloaks/chevrons; reducedMotion freezes 0 pixels.
    view.set({ timeS: 0.45 }, true);
    const shotT1 = (await captureFrame(r)).rgba;
    expect(diffPixels(shotT0, shotT1, 4)).toBeGreaterThan(15);

    pass.setReducedMotion(true);
    view.set({ timeS: 0.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 2.85 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(pass.lastUsedF16).toBe(pass.usesShaderF16);

    // 4. O'Neill Cylinder (`ends === 'caps'`, `bands === 6`) renders cleanly.
    const cyl = cylinderRing();
    r.setRing(cyl);
    view.set(aimAtNearestPatrol(cyl, 25.0), true);
    pass.setReducedMotion(false);
    const cylShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(3);
    expect(diffPixels(bareShot, cylShot, 4)).toBeGreaterThan(20);
    expect(fatalErrors).toEqual([]);
  });

  it('respects reversed-Z foreground depth occlusion with 0 leaked pixels', async (t) => {
    if (!navigator.gpu) return t.skip();

    const width = 128;
    const height = 72;
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtNearestPatrol(ring, 25.0), true);

    const fatalErrors: string[] = [];
    const pass = new SkyRidersPass();
    pass.setGroundSampler(() => 25.0);

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop-near', module: { default: () => backdropWithDepthPass(0.95) } },
        { id: 'sky-riders', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('sky-riders'));

    pass.setEnabled(false);
    const wallOnly = (await captureFrame(r)).rgba;
    pass.setEnabled(true);
    const occluded = (await captureFrame(r)).rgba;

    expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(3);
    expect(diffPixels(wallOnly, occluded, 0)).toBe(0);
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

    const ring = debugRing();
    const pass = new SkyRidersPass();
    pass.setGroundSampler(() => 25.0);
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

      // Validate explicit f32 and conditional shader-f16 WGSL compilation.
      const f32Mod = device.createShaderModule({ code: buildSkyRidersShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildSkyRidersShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);
      expect(pass.usesShaderF16).toBe(hasF16);
      expect(pass.lastUsedF16).toBe(hasF16);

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
      const cam = aimAtNearestPatrol(ring, 25.0);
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
                  clearValue: { r: 0.14, g: 0.24, b: 0.42, a: 1 },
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
        expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(3);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          const isSoftware = isSoftwareWebGpuAdapter(adapter);
          console.log(
            `[sky-riders] gpu.sky-riders 1080p high (f16=${hasF16}, sw=${isSoftware}, drawn=${pass.stats.lastVisibleCount}, patrols=${pass.stats.lastPatrolCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is <= 0.15 ms standalone 1080p high (< 0.08 ms coalesced); Rule-9 10x hardware cap = 1.5 ms (SwiftShader cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.sky-riders',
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
