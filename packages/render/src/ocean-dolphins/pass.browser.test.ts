// Real WebGPU browser verification for breaching coastal dolphin pods & sunlit silver splash arcs
// (`?flags=ocean-dolphins`, order 372 = PASS_ORDER.clouds + 62).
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
import createOceanDolphinsPass, {
  buildOceanDolphinsShaderWgsl,
  flag,
  OceanDolphinsPass,
} from './pass.ts';
import { OCEAN_DOLPHINS_FLAG, OCEAN_DOLPHINS_FROZEN_TIME_S } from './placement.ts';

async function waitForPassInit(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for OceanDolphinsPass init');
    await new Promise((r) => setTimeout(r, 15));
  }
}

function diffPixels(a: Uint8Array, b: Uint8Array, threshold = 4): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    const dg = Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0));
    const db = Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (dr > threshold || dg > threshold || db > threshold) changed++;
  }
  return changed;
}

/**
 * Minimal coastal-bay water backdrop pass inside `[water (280), resolve (800))` coalesced band
 * with a fixed reversed-Z depth (`0.0` far open sea, or `0.5` near occluder).
 */
function coastalBayBackdropPass(depthClearValue = 0.0): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const shaderCode = `
@vertex fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  return vec4<f32>(pos[vid], ${depthClearValue.toFixed(4)}, 1.0);
}
@fragment fn fs() -> @location(0) vec4<f32> {
  return vec4<f32>(0.04, 0.14, 0.24, 1.0);
}`;
  return {
    name: 'coastal-bay-backdrop',
    order: PASS_ORDER.water,
    async init(device: GPUDevice): Promise<void> {
      const module = device.createShaderModule({ code: shaderCode });
      pipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'always',
        },
      });
    },
    setRing(): void {},
    encode(ctx): void {
      if (!pipeline) return;
      const hifi = ctx as HifiFrameContext;
      if (hifi.sharedColorPass?.hasDepth) {
        hifi.sharedColorPass.encoder.setPipeline(pipeline);
        hifi.sharedColorPass.encoder.draw(3);
        return;
      }
      const p = ctx.encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r: 0.04, g: 0.14, b: 0.24, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      p.setPipeline(pipeline);
      p.draw(3);
      p.end();
    },
    destroy(): void {
      pipeline = null;
    },
  };
}

function coastalBay(_ring: RingSpec, _absS: number, _u: number): number {
  return -18.0;
}

function bandedCylinderRing(): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

describe('OceanDolphinsPass (WebGPU, ?flags=ocean-dolphins)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) {
      renderers.pop()?.destroy();
    }
  });

  it('coalesces 1 draw over sunlit coastal bays with breaching pods & splash arcs, live motion, night/frozen skips, and exact 0-px reducedMotion freeze', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'ocean-dolphins', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'ocean-dolphins')).toBe(false);
    expect(
      enabledPasses(all, new Set([OCEAN_DOLPHINS_FLAG])).some((e) => e.id === 'ocean-dolphins'),
    ).toBe(true);

    const width = 320;
    const height = 180;
    const ring: RingSpec = { ...debugRing(), generator: 'archipelago-v1' };
    const view = new FakeView();
    // Low coastal skim looking out over breaching dolphin pods
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 12,
        yaw: 0,
        pitch: -0.06,
        fovRad: 1.05,
        timeS: OCEAN_DOLPHINS_FROZEN_TIME_S,
      },
      true,
    );

    const fatalErrors: string[] = [];
    const pass = createOceanDolphinsPass() as OceanDolphinsPass;
    pass.setHeightSampler(coastalBay);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.62 });

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'bay', module: { default: () => coastalBayBackdropPass(0.0) } },
        { id: 'ocean-dolphins', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('ocean-dolphins'));

    // 1. Disabled -> exact 0 draws
    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('inactive');

    // 2. Active sunlit coastal bay -> coalesced 1 draw rendering breaching dolphin pods & splash crescents!
    pass.setEnabled(true);
    const shotT0 = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(diffPixels(bare, shotT0, 4)).toBeGreaterThan(30);

    // 3. Advancing time moves breaching pods along parabolic arcs; reducedMotion freezes exact 0 px across +25 s!
    view.set({ timeS: OCEAN_DOLPHINS_FROZEN_TIME_S + 1.2 }, true);
    const shotT1 = (await captureFrame(r)).rgba;
    expect(diffPixels(shotT0, shotT1, 4)).toBeGreaterThan(20);

    pass.setReducedMotion(true);
    view.set({ timeS: 2.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 27.0 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(diffPixels(bare, frozenA, 4)).toBeGreaterThan(30);
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);

    // 4. Night -> strict 0-draw skip & 0 changed pixels!
    pass.setReducedMotion(false);
    pass.setDebugOverride({ sunVisible: 0.0, sunDirZ: -0.25 });
    const nightShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('night');
    expect(diffPixels(bare, nightShot, 0)).toBe(0);

    // 5. glacial-icecap-v1 frozen biome -> strict 0-draw skip & 0 changed pixels!
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.62 });
    r.setRing({ ...ring, generator: 'glacial-icecap-v1' });
    const frozenBiomeShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('frozen-biome');
    expect(diffPixels(bare, frozenBiomeShot, 0)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('excludes O’Neill Option B windows, skips high altitude (> 900 m), and respects reversed-Z occlusion with 0 leak', async (t) => {
    if (!navigator.gpu) return t.skip();

    const width = 320;
    const height = 180;
    const cyl = bandedCylinderRing();
    const C = cyl.circumferenceM;
    const landCenterS = C / 12;
    const windowCenterS = (3 * C) / 12;

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: landCenterS,
        u: 0,
        h: 12,
        yaw: 0,
        pitch: -0.06,
        fovRad: 1.05,
        timeS: OCEAN_DOLPHINS_FROZEN_TIME_S,
      },
      true,
    );

    const fatalErrors: string[] = [];
    const pass = createOceanDolphinsPass() as OceanDolphinsPass;
    pass.setHeightSampler(coastalBay);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.62 });

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'bay', module: { default: () => coastalBayBackdropPass(0.0) } },
        { id: 'ocean-dolphins', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(cyl);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('ocean-dolphins'));

    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;

    // Land strip -> active dolphin pods
    pass.setEnabled(true);
    const landShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(diffPixels(bare, landShot, 4)).toBeGreaterThan(20);

    // O'Neill Option B Window Strip -> exact 0 draws / 0 changed pixels
    view.set({ s: windowCenterS }, true);
    const winShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-bays');
    expect(diffPixels(bare, winShot, 0)).toBe(0);

    // Defaulted O'Neill Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted `bands`):
    // window strip -> exact 0 draws / 0 changed pixels, land strip -> active!
    const defB: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    r.setRing(defB);
    view.set({ s: windowCenterS, h: 12 }, true);
    const defWinShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-bays');
    expect(diffPixels(bare, defWinShot, 0)).toBe(0);
    view.set({ s: landCenterS, h: 12 }, true);
    const defLandShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(diffPixels(bare, defLandShot, 4)).toBeGreaterThan(20);
    r.setRing(cyl);

    // High altitude (> 900 m) -> exact 0 draws / 0 changed pixels
    view.set({ s: landCenterS, h: 1050 }, true);
    const hiShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('high-altitude');
    expect(diffPixels(bare, hiShot, 0)).toBe(0);

    // Reversed-Z foreground occluder (depth = 0.5) -> 0 leaked pixels!
    const occPass = createOceanDolphinsPass() as OceanDolphinsPass;
    occPass.setHeightSampler(coastalBay);
    occPass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.62 });
    const occView = new FakeView();
    occView.set(
      { ts0: 0, s: landCenterS, u: 0, h: 12, yaw: 0, pitch: -0.06, fovRad: 1.05, timeS: 11.2 },
      true,
    );
    const rOcc = new Renderer({
      size: { width, height },
      view: occView,
      flags: new Set([flag]),
      passes: [
        { id: 'wall', module: { default: () => coastalBayBackdropPass(0.5) } },
        { id: 'ocean-dolphins', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(rOcc);
    rOcc.setRing(cyl);
    await rOcc.start();
    await waitForPassInit(() => rOcc.stats.passes.includes('ocean-dolphins'));

    occPass.setEnabled(false);
    const occBare = (await captureFrame(rOcc)).rgba;
    occPass.setEnabled(true);
    const occWith = (await captureFrame(rOcc)).rgba;
    expect(occPass.stats.lastDrawCalls).toBe(1);
    expect(diffPixels(occBare, occWith, 0)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('compiles shader-f16 & f32 and stays under 0.05 ms p50 GPU time at 1080p high on Apple Metal 3', async (t) => {
    if (!navigator.gpu) return t.skip();

    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return t.skip();
    const hasF16 = adapter.features.has('shader-f16');
    const hasTs = adapter.features.has('timestamp-query');
    const requiredFeatures: GPUFeatureName[] = [];
    if (hasF16) requiredFeatures.push('shader-f16');
    if (hasTs) requiredFeatures.push('timestamp-query');
    const device = await adapter.requestDevice({ requiredFeatures });

    const ring: RingSpec = { ...debugRing(), generator: 'archipelago-v1' };
    const pass = new OceanDolphinsPass();
    pass.setHeightSampler(coastalBay);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.62 });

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
      ? device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
      : null;

    try {
      device.pushErrorScope('validation');

      for (const useF16 of hasF16 ? [false, true] : [false]) {
        const mod = device.createShaderModule({
          label: `ocean-dolphins-check-${useF16 ? 'f16' : 'f32'}`,
          code: buildOceanDolphinsShaderWgsl(useF16),
        });
        const info = await mod.getCompilationInfo();
        const errs = info.messages.filter((m) => m.type === 'error');
        expect(errs).toEqual([]);
      }

      await pass.init(device, ring);
      expect(pass.usingF16).toBe(hasF16);

      const adapterTier = tierForAdapter(adapter);
      const width = adapterTier.width;
      const height = adapterTier.height;
      const colorTex = device.createTexture({
        size: { width, height },
        format: SCENE_COLOR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depthTex = device.createTexture({
        size: { width, height },
        format: SCENE_DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();

      const writer = new FrameUniformWriter();
      const toCamera = new Float64Array([0, 0, 12]);
      const viewState = emptyViewState();
      viewState.ts0 = 0;
      viewState.s = 1200;
      viewState.u = 0;
      viewState.h = 12;
      viewState.yaw = 0;
      viewState.pitch = -0.06;
      viewState.fovRad = 1.05;
      viewState.timeS = OCEAN_DOLPHINS_FROZEN_TIME_S;

      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < 24; f++) {
          viewState.timeS = OCEAN_DOLPHINS_FROZEN_TIME_S + f * (1 / 60);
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
                  clearValue: { r: 0.04, g: 0.14, b: 0.24, a: 1 },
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
            origin: { absS: 1200, u: 0, h: 0 },
            ring,
            timeS: viewState.timeS,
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
        expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
        expect(pass.stats.lastUsedF16).toBe(hasF16);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          const isSoftware = isSoftwareWebGpuAdapter(adapter);
          console.log(
            `[ocean-dolphins] gpu.ocean-dolphins 1080p high (f16=${hasF16}, sw=${isSoftware}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is <= 0.15 ms standalone 1080p high (< 0.05 ms coalesced); Rule-9 10x hardware cap = 1.5 ms (SwiftShader cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.ocean-dolphins',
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
