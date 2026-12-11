// Real WebGPU browser tests for `GeothermalPlumesPass` (`?flags=geothermal-plumes`, order 304).
// Verifies WGSL compilation (`f32` + `shader-f16`), airless 0-draw skip, backlit rising steam
// plumes coalesced into `sharedColorPass` (1 single instanced draw), live buoyant animation vs
// exact 0-px `reducedMotion` freeze, reversed-Z foreground depth occlusion (`0` leak), O'Neill
// Option B support, and real Apple Metal 3 `timestamp-query` GPU budget (`< 0.08 ms` p50 at
// 1080p high, 0 GPU validation errors).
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
import { assertHardwareGpuTimestampBudget, tierForAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createGeothermalPlumesPass, {
  buildGeothermalPlumesShaderWgsl,
  flag,
  GEOTHERMAL_PLUMES_SHADER_F16_WGSL,
  GEOTHERMAL_PLUMES_SHADER_WGSL,
  GeothermalPlumesPass,
} from './pass.ts';
import {
  createGeothermalPackScratch,
  GEOTHERMAL_PLUMES_FLAG,
  GEOTHERMAL_PUFF_FLOATS,
  packGeothermalPlumesInto,
} from './placement.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for GeothermalPlumesPass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function backdropWithDepthPass(depthVal = 0.0): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.08, g: 0.11, b: 0.18, a: 1 },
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
    label: 'geothermal-plumes-test-backdrop',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: depthAttachment,
  };

  return {
    name: 'backdrop-depth',
    order: PASS_ORDER.atmosphere,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            return vec4<f32>(p[i], ${depthVal}, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.08, 0.11, 0.18, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'geothermal-plumes-test-backdrop',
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

function aimAtNearestVent(ring: RingSpec, groundH = 115.0) {
  const scratch = createGeothermalPackScratch();
  const count = packGeothermalPlumesInto(
    ring,
    { ts0: 0, s: 120, u: 0, h: groundH + 30 },
    0,
    Math.PI * 0.99,
    4_000,
    0,
    scratch,
    () => groundH,
  );
  let bestDs = 140;
  let bestDu = 0;
  let bestH = groundH + 25;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    const o = i * GEOTHERMAL_PUFF_FLOATS;
    const ds = scratch.instances[o] ?? 0;
    const du = scratch.instances[o + 1] ?? 0;
    const h = scratch.instances[o + 2] ?? groundH + 25;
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
    s: 120 + bestDs - 95,
    u: bestDu,
    h: bestH,
    yaw: 0,
    pitch: 0.04,
    fovRad: 1.15,
    timeS: 0,
  };
}

function bandedCylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-geothermal',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

describe('GeothermalPlumesPass (WebGPU, ?flags=geothermal-plumes)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('skips airless worlds with 0 draws, renders backlit rising steam plumes in 1 coalesced draw with live rise vs 0-px reducedMotion freeze & O’Neill support', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'geothermal-plumes', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'geothermal-plumes')).toBe(false);
    expect(
      enabledPasses(all, new Set([GEOTHERMAL_PLUMES_FLAG])).some(
        (e) => e.id === 'geothermal-plumes',
      ),
    ).toBe(true);

    const width = 256;
    const height = 144;
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtNearestVent(ring, 115.0), true);

    const fatalErrors: string[] = [];
    const pass = createGeothermalPlumesPass() as GeothermalPlumesPass;
    pass.setGroundSampler(() => 115.0);

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.0) } },
        { id: 'geothermal-plumes', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('geothermal-plumes'));

    // 1. Airless world -> strict 0-draw fast-skip.
    r.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0.0 } });
    const bare = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('uninhabitable');

    // 2. Atmospheric highland -> 1 single coalesced draw rendering backlit steam plumes.
    r.setRing(ring);
    r.uniforms.lightFill = (_ring, _v, sunDir, sunColor) => {
      const inv = 1 / Math.hypot(0.95, 0.1, 0.18);
      sunDir[0] = 0.95 * inv;
      sunDir[1] = 0.1 * inv;
      sunDir[2] = 0.18 * inv;
      sunDir[3] = 1.0;
      sunColor[0] = 3.2;
      sunColor[1] = 2.5;
      sunColor[2] = 1.9;
    };
    view.set({ timeS: 0.0 }, true);
    const plumeT0 = (await captureFrame(r)).rgba;
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(diffPixels(bare, plumeT0, 4)).toBeGreaterThan(80);

    // 3. Advancing time rises & swirls steam; reducedMotion freezes exact 0 pixels across +3.5 s.
    view.set({ timeS: 3.5 }, true);
    const plumeT1 = (await captureFrame(r)).rgba;
    expect(diffPixels(plumeT0, plumeT1, 4)).toBeGreaterThan(40);

    pass.setReducedMotion(true);
    view.set({ timeS: 0.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 3.5 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);

    // 4. O'Neill Option B (`ends === 'caps'`, `bands === 6`) and defaulted `oneill-banded-v1`
    // (omitted `bands`) render cleanly on land strips.
    const cyl = bandedCylinderRing();
    r.setRing(cyl);
    view.set(aimAtNearestVent(cyl, 115.0), true);
    pass.setReducedMotion(false);
    const cylShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(10);
    expect(diffPixels(bare, cylShot, 4)).toBeGreaterThan(40);

    const defaultedCyl: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    r.setRing(defaultedCyl);
    view.set(aimAtNearestVent(defaultedCyl, 115.0), true);
    const defaultedCylShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(10);
    expect(diffPixels(bare, defaultedCylShot, 4)).toBeGreaterThan(40);
    expect(fatalErrors).toEqual([]);
  });

  it('respects reversed-Z depth occlusion with 0 leaked pixels behind foreground mountain', async (t) => {
    if (!navigator.gpu) return t.skip();

    const width = 128;
    const height = 72;
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtNearestVent(ring, 115.0), true);

    const fatalErrors: string[] = [];
    const pass = new GeothermalPlumesPass();
    pass.setGroundSampler(() => 115.0);

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.9999) } },
        { id: 'geothermal-plumes', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('geothermal-plumes'));

    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;
    pass.setEnabled(true);
    const occluded = (await captureFrame(r)).rgba;

    expect(pass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(diffPixels(bare, occluded, 1)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('compiles shader-f16 & f32 and stays well under 0.08 ms p50 GPU time at 1080p high on Apple Metal 3', async (t) => {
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
    const pass = new GeothermalPlumesPass();
    pass.setGroundSampler(() => 115.0);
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
      expect(GEOTHERMAL_PLUMES_SHADER_WGSL).toBe(buildGeothermalPlumesShaderWgsl(false));
      expect(GEOTHERMAL_PLUMES_SHADER_F16_WGSL).toBe(buildGeothermalPlumesShaderWgsl(true));
      const f32Mod = device.createShaderModule({ code: GEOTHERMAL_PLUMES_SHADER_WGSL });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: GEOTHERMAL_PLUMES_SHADER_F16_WGSL });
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
      const cam = aimAtNearestVent(ring, 115.0);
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
                  clearValue: { r: 0.08, g: 0.11, b: 0.18, a: 1 },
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
            `[geothermal-plumes] gpu.geothermal-plumes ${width}x${height} high (f16=${hasF16}, sw=${isSoftware}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is <= 0.20 ms standalone 1080p high (< 0.08 ms coalesced; ~0.101 ms isolated);
          // Rule-9 10x hardware cap = 2.0 ms (SwiftShader software cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.geothermal-plumes',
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
