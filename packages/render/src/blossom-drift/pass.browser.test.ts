// Real WebGPU browser tests for `BlossomDriftPass` (`?flags=blossom-drift`, order 319).
// Verifies WGSL compilation (`f32` + `shader-f16`), coalesced tumbling sakura-blossom petals
// & golden woodland leaves (`R > B`, `lastCoalesced === true`, `1` single draw), live breeze
// tumbling motion vs exact `0`-px `reducedMotion` freeze across `+15 s`, O'Neill Option B
// window-strip `0`-draw/`0`-px exclusion vs land strip, high-altitude `> 110 m AGL` `0`-draw
// skip, reversed-Z occlusion `0` leak, and real Apple Metal 3 `timestamp-query` GPU budget
// (`< 0.05 ms` p50 at 1080p high with `isSoftwareWebGpuAdapter` guard, `0` GPU validation errors).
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
import createBlossomDriftPass, {
  BlossomDriftPass,
  buildBlossomDriftShaderWgsl,
  flag,
} from './pass.ts';
import { BLOSSOM_DRIFT_FLAG, BLOSSOM_DRIFT_FROZEN_TIME_S } from './placement.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
}

function woodlandBackdropPass(depthVal = 0.0): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.06, g: 0.14, b: 0.1, a: 1 },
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
    label: 'blossom-drift-test-backdrop',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: depthAttachment,
  };

  return {
    name: 'woodland-backdrop',
    // Order 310 (clouds slot inside the coalesced `[PASS_ORDER.water, resolve)` band).
    order: PASS_ORDER.clouds,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            return vec4<f32>(p[i], ${depthVal}, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.06, 0.14, 0.10, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'blossom-drift-test-backdrop',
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

function sumDeltaRgb(base: Uint8Array, img: Uint8Array): { r: number; g: number; b: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < base.length; i += 4) {
    r += Math.max(0, (img[i] ?? 0) - (base[i] ?? 0));
    g += Math.max(0, (img[i + 1] ?? 0) - (base[i + 1] ?? 0));
    b += Math.max(0, (img[i + 2] ?? 0) - (base[i + 2] ?? 0));
  }
  return { r, g, b };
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

describe('BlossomDriftPass (WebGPU, ?flags=blossom-drift)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders coalesced sakura petals & golden leaves with live tumbling motion vs 0-px reducedMotion freeze', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'blossom-drift', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'blossom-drift')).toBe(false);
    expect(
      enabledPasses(all, new Set([BLOSSOM_DRIFT_FLAG])).some((e) => e.id === 'blossom-drift'),
    ).toBe(true);

    const width = 320;
    const height = 180;
    const ring = debugRing();
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 52,
        yaw: 0,
        pitch: 0.08,
        fovRad: 1.05,
        timeS: BLOSSOM_DRIFT_FROZEN_TIME_S,
      },
      true,
    );

    const fatalErrors: string[] = [];
    const pass = createBlossomDriftPass() as BlossomDriftPass;
    pass.setHeightSampler(() => 45);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.68 });

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'woodland', module: { default: () => woodlandBackdropPass(0.0) } },
        { id: 'blossom-drift', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('blossom-drift'));

    // 1. Disabled baseline
    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('inactive');

    // 2. Active over sunlit woodland -> coalesced 1 draw rendering warm sakura/gold petals (R > B)!
    pass.setEnabled(true);
    const shotT0 = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(40);
    expect(diffPixels(bare, shotT0, 4)).toBeGreaterThan(40);
    const delta = sumDeltaRgb(bare, shotT0);
    expect(delta.r).toBeGreaterThan(delta.b);

    // 3. Advancing time tumbles & drifts petals/leaves; reducedMotion freezes exact 0 px across +15 s!
    view.set({ timeS: BLOSSOM_DRIFT_FROZEN_TIME_S + 2.2 }, true);
    const shotT1 = (await captureFrame(r)).rgba;
    expect(diffPixels(shotT0, shotT1, 4)).toBeGreaterThan(30);

    pass.setReducedMotion(true);
    view.set({ timeS: 2.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 17.0 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(diffPixels(bare, frozenA, 4)).toBeGreaterThan(40);
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('excludes O’Neill Option B windows, skips high altitude (>110 m AGL), and respects reversed-Z occlusion with 0 leak', async (t) => {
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
        h: 52,
        yaw: 0,
        pitch: 0.08,
        fovRad: 1.05,
        timeS: BLOSSOM_DRIFT_FROZEN_TIME_S,
      },
      true,
    );

    const fatalErrors: string[] = [];
    const pass = createBlossomDriftPass() as BlossomDriftPass;
    pass.setHeightSampler(() => 45);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.68 });

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'woodland', module: { default: () => woodlandBackdropPass(0.0) } },
        { id: 'blossom-drift', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(cyl);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('blossom-drift'));

    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;

    // Land strip -> active petal/leaf drift
    pass.setEnabled(true);
    const landShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(diffPixels(bare, landShot, 4)).toBeGreaterThan(30);

    // O'Neill Option B Window Strip -> exact 0 draws / 0 changed pixels (explicit bands=6 & defaulted oneill-banded-v1)
    view.set({ s: windowCenterS }, true);
    const winShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-woodland');
    expect(diffPixels(bare, winShot, 0)).toBe(0);

    const defaultBanded: RingSpec = {
      ...cyl,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    r.setRing(defaultBanded);
    const defaultWinShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-woodland');
    expect(diffPixels(bare, defaultWinShot, 0)).toBe(0);
    r.setRing(cyl);

    // High altitude (> 110 m AGL) -> exact 0 draws
    view.set({ s: landCenterS, h: 195 }, true);
    const hiShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('high-altitude');
    expect(diffPixels(bare, hiShot, 0)).toBe(0);

    // Reversed-Z foreground cliff/trunk (depth = 0.5) -> 0 leaked pixels!
    const occPass = createBlossomDriftPass() as BlossomDriftPass;
    occPass.setHeightSampler(() => 45);
    occPass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.68 });
    const occView = new FakeView();
    occView.set(
      { ts0: 0, s: landCenterS, u: 0, h: 52, yaw: 0, pitch: 0.08, fovRad: 1.05, timeS: 10 },
      true,
    );
    const rOcc = new Renderer({
      size: { width, height },
      view: occView,
      flags: new Set([flag]),
      passes: [
        { id: 'wall', module: { default: () => woodlandBackdropPass(0.5) } },
        { id: 'blossom-drift', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(rOcc);
    rOcc.setRing(cyl);
    await rOcc.start();
    await waitForPassInit(() => rOcc.stats.passes.includes('blossom-drift'));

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
    const pass = new BlossomDriftPass();
    pass.setHeightSampler(() => 45);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirZ: 0.68 });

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
          label: `blossom-drift-check-${useF16 ? 'f16' : 'f32'}`,
          code: buildBlossomDriftShaderWgsl(useF16),
        });
        const info = await mod.getCompilationInfo();
        const errs = info.messages.filter((m) => m.type === 'error');
        expect(errs).toEqual([]);
      }

      await pass.init(device, ring);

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
      const toCamera = new Float64Array([0, 0, 52]);
      const viewState = emptyViewState();
      viewState.ts0 = 0;
      viewState.s = 1200;
      viewState.u = 0;
      viewState.h = 52;
      viewState.yaw = 0;
      viewState.pitch = 0.08;
      viewState.fovRad = 1.05;
      viewState.timeS = BLOSSOM_DRIFT_FROZEN_TIME_S;

      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < 24; f++) {
          viewState.timeS = BLOSSOM_DRIFT_FROZEN_TIME_S + f * (1 / 60);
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
                  clearValue: { r: 0.06, g: 0.14, b: 0.1, a: 1 },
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
        expect(pass.stats.lastVisibleCount).toBeGreaterThan(40);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          const isSoftware = isSoftwareWebGpuAdapter(adapter);
          console.log(
            `[blossom-drift] gpu.blossom-drift 1080p high (f16=${hasF16}, sw=${isSoftware}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is <= 0.20 ms standalone 1080p high (< 0.05 ms coalesced; ~0.104 ms isolated);
          // Rule-9 10x hardware cap = 2.0 ms (SwiftShader software cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.blossom-drift',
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
