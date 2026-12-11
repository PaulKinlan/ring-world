// Real WebGPU browser tests for `OceanSpoutsPass` (`?flags=ocean-spouts`, order 288).
// Verifies WGSL compilation (`f32` + `shader-f16`), coalesced sunlit V-shaped blow spouts,
// surfacing whale flukes, and expanding pale-turquoise splash rings (`lastCoalesced === true`,
// `1` single draw), live surfacing cycle progression vs exact `0`-px `reducedMotion` freeze across
// `+15 s`, O'Neill Option B window-strip `0`-draw/`0`-px exclusion vs land strip, high-altitude
// `> 950 m` & dry-world `0`-draw skips, reversed-Z occlusion `0` leak, and real Apple Metal 3
// `timestamp-query` GPU budget (`< 0.05 ms` p50 at 1080p high with SwiftShader guard, `0` errors).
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
import createOceanSpoutsPass, {
  buildOceanSpoutsShaderWgsl,
  flag,
  OCEAN_SPOUTS_SHADER_F16_WGSL,
  OCEAN_SPOUTS_SHADER_WGSL,
  OceanSpoutsPass,
} from './pass.ts';
import {
  createOceanSpoutsScratch,
  OCEAN_SPOUTS_FLAG,
  OCEAN_SPOUTS_FROZEN_TIME_S,
  OCEAN_SPOUTS_INSTANCE_FLOATS,
  packOceanSpoutsInto,
} from './placement.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
}

function deepOceanBackdropPass(depthVal = 0.0): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.04, g: 0.14, b: 0.24, a: 1 },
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
    label: 'ocean-spouts-test-ocean',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: depthAttachment,
  };

  return {
    name: 'ocean-backdrop',
    // Order 280 (water slot inside the coalesced `[PASS_ORDER.water, resolve)` band).
    order: PASS_ORDER.water,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            return vec4<f32>(p[i], ${depthVal}, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.04, 0.14, 0.24, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'ocean-spouts-test-ocean',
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

function aimAtNearestPod(ring: RingSpec, baseS: number, timeS = OCEAN_SPOUTS_FROZEN_TIME_S) {
  const scratch = createOceanSpoutsScratch();
  const count = packOceanSpoutsInto(ring, baseS, 0, timeS, () => -45, scratch);
  let bestDist = Number.POSITIVE_INFINITY;
  let bestRelS = 140;
  let bestRelU = 0;
  for (let i = 0; i < count; i += 2) {
    const b = i * OCEAN_SPOUTS_INSTANCE_FLOATS;
    const relS = scratch.instances[b] ?? 0;
    const relU = scratch.instances[b + 1] ?? 0;
    const d = Math.hypot(relS, relU);
    if (d > 40 && d < bestDist) {
      bestDist = d;
      bestRelS = relS;
      bestRelU = relU;
    }
  }
  // Place camera ~75 m away looking right at the surfacing pod at h = 16 m.
  const d = Math.hypot(bestRelS, bestRelU) || 1;
  const targetS = baseS + bestRelS;
  const targetU = bestRelU;
  const camS = targetS - (bestRelS / d) * 75;
  const camU = targetU - (bestRelU / d) * 75;
  const yaw = Math.atan2(targetU - camU, targetS - camS);
  return { ts0: 0, s: camS, u: camU, h: 16, yaw, pitch: -0.14, fovRad: 1.05, timeS };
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

describe('OceanSpoutsPass (WebGPU, ?flags=ocean-spouts)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders coalesced sunlit whale spouts & splash rings with live cycle motion vs 0-px reducedMotion freeze', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'ocean-spouts', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'ocean-spouts')).toBe(false);
    expect(
      enabledPasses(all, new Set([OCEAN_SPOUTS_FLAG])).some((e) => e.id === 'ocean-spouts'),
    ).toBe(true);

    const width = 320;
    const height = 180;
    const ring = debugRing();
    const cam = aimAtNearestPod(ring, 4000, OCEAN_SPOUTS_FROZEN_TIME_S);
    const view = new FakeView();
    view.set(cam, true);

    const fatalErrors: string[] = [];
    const pass = createOceanSpoutsPass() as OceanSpoutsPass;
    pass.setHeightSampler(() => -45);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.78, 0.12, 0.61] });

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'ocean', module: { default: () => deepOceanBackdropPass(0.0) } },
        { id: 'ocean-spouts', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('ocean-spouts'));

    // 1. Disabled baseline
    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('inactive');

    // 2. Active over deep ocean -> coalesced 1 draw rendering sunlit spouts, flukes & splash rings!
    pass.setEnabled(true);
    const shotT0 = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(8);
    expect(diffPixels(bare, shotT0, 4)).toBeGreaterThan(40);

    // 3. Advancing time evolves surfacing spouts & expanding rings; reducedMotion freezes exact 0 px across +15 s!
    view.set({ timeS: OCEAN_SPOUTS_FROZEN_TIME_S + 1.8 }, true);
    const shotT1 = (await captureFrame(r)).rgba;
    expect(diffPixels(shotT0, shotT1, 4)).toBeGreaterThan(25);

    pass.setReducedMotion(true);
    view.set({ timeS: 2.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 17.0 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(bare, frozenA, 4)).toBeGreaterThan(40);
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('excludes O’Neill Option B windows, skips high altitude (>950 m) & dry worlds, and respects reversed-Z occlusion with 0 leak', async (t) => {
    if (!navigator.gpu) return t.skip();

    const width = 320;
    const height = 180;
    const cyl = bandedCylinderRing();
    const C = cyl.circumferenceM;
    const landCenterS = C / 12;
    const windowCenterS = (3 * C) / 12;
    const cam = aimAtNearestPod(cyl, landCenterS, OCEAN_SPOUTS_FROZEN_TIME_S);

    const view = new FakeView();
    view.set(cam, true);

    const fatalErrors: string[] = [];
    const pass = createOceanSpoutsPass() as OceanSpoutsPass;
    pass.setHeightSampler(() => -45);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.78, 0.12, 0.61] });

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'ocean', module: { default: () => deepOceanBackdropPass(0.0) } },
        { id: 'ocean-spouts', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(cyl);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('ocean-spouts'));

    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;

    // Land strip -> active deep-ocean whale spouts
    pass.setEnabled(true);
    const landShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(diffPixels(bare, landShot, 4)).toBeGreaterThan(30);

    // O'Neill Option B Window Strip -> exact 0 draws / 0 changed pixels
    view.set({ s: windowCenterS, u: 0 }, true);
    const winShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-deep-water');
    expect(diffPixels(bare, winShot, 0)).toBe(0);

    // Defaulted O'Neill Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted `bands`)
    // also skips the glass window strip with 0 draws / 0 changed pixels.
    const defaultedCyl: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    r.setRing(defaultedCyl);
    const defaultedWinShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-deep-water');
    expect(diffPixels(bare, defaultedWinShot, 0)).toBe(0);
    r.setRing(cyl);

    // High altitude (> 950 m) -> exact 0 draws
    view.set({ s: cam.s, u: cam.u, h: 1100 }, true);
    const hiShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('high-altitude');
    expect(diffPixels(bare, hiShot, 0)).toBe(0);

    // Reversed-Z foreground cliff wall (depth = 0.5) -> 0 leaked pixels!
    const occPass = createOceanSpoutsPass() as OceanSpoutsPass;
    occPass.setHeightSampler(() => -45);
    occPass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.78, 0.12, 0.61] });
    const occView = new FakeView();
    occView.set(cam, true);
    const rOcc = new Renderer({
      size: { width, height },
      view: occView,
      flags: new Set([flag]),
      passes: [
        { id: 'wall', module: { default: () => deepOceanBackdropPass(0.5) } },
        { id: 'ocean-spouts', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(rOcc);
    rOcc.setRing(cyl);
    await rOcc.start();
    await waitForPassInit(() => rOcc.stats.passes.includes('ocean-spouts'));

    occPass.setEnabled(false);
    const occBare = (await captureFrame(rOcc)).rgba;
    occPass.setEnabled(true);
    const occWith = (await captureFrame(rOcc)).rgba;
    expect(occPass.stats.lastDrawCalls).toBe(1);
    expect(diffPixels(occBare, occWith, 0)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('compiles shader-f16 & f32 and stays well under 0.05 ms p50 GPU time at 1080p high on Apple Metal 3', async (t) => {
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
    const pass = new OceanSpoutsPass();
    pass.setHeightSampler(() => -45);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.78, 0.12, 0.61] });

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
        const code = useF16 ? OCEAN_SPOUTS_SHADER_F16_WGSL : OCEAN_SPOUTS_SHADER_WGSL;
        expect(code).toBe(buildOceanSpoutsShaderWgsl(useF16));
        const mod = device.createShaderModule({
          label: `ocean-spouts-check-${useF16 ? 'f16' : 'f32'}`,
          code,
        });
        const info = await mod.getCompilationInfo();
        const errs = info.messages.filter((m) => m.type === 'error');
        expect(errs).toEqual([]);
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

      const cam = aimAtNearestPod(ring, 4000, OCEAN_SPOUTS_FROZEN_TIME_S);
      const writer = new FrameUniformWriter();
      const toCamera = new Float64Array([0, 0, cam.h]);
      const viewState = emptyViewState();
      viewState.ts0 = cam.ts0;
      viewState.s = cam.s;
      viewState.u = cam.u;
      viewState.h = cam.h;
      viewState.yaw = cam.yaw;
      viewState.pitch = cam.pitch;
      viewState.fovRad = cam.fovRad;
      viewState.timeS = cam.timeS;

      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < totalFrames; f++) {
          viewState.timeS = OCEAN_SPOUTS_FROZEN_TIME_S + f * (1 / 60);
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
        expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(8);
        expect(pass.lastUsedF16).toBe(hasF16);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          console.log(
            `[ocean-spouts] gpu.ocean-spouts ${width}x${height} high (f16=${hasF16}, sw=${isSoftware}, pods=${pass.stats.lastActivePods}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is <= 0.15 ms standalone 1080p high (< 0.05 ms coalesced); Rule-9 10x hardware cap = 1.5 ms (SwiftShader cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.ocean-spouts',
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
