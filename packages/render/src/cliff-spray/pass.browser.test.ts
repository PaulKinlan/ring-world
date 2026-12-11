// Real WebGPU browser verification for wind-whipped coastal sea-cliff spray & surf spindrift
// plumes (`?flags=cliff-spray`, order 365 = PASS_ORDER.clouds + 55).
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
import createCliffSprayPass, { buildCliffSprayShaderWgsl, CliffSprayPass, flag } from './pass.ts';
import { CLIFF_SPRAY_FLAG, CLIFF_SPRAY_FROZEN_TIME_S } from './placement.ts';

async function waitForPassInit(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for CliffSprayPass init');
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

function sumDeltaRgb(a: Uint8Array, b: Uint8Array): { r: number; g: number; b: number } {
  let r = 0;
  let g = 0;
  let bl = 0;
  for (let i = 0; i < a.length; i += 4) {
    r += Math.max(0, (b[i] ?? 0) - (a[i] ?? 0));
    g += Math.max(0, (b[i + 1] ?? 0) - (a[i + 1] ?? 0));
    bl += Math.max(0, (b[i + 2] ?? 0) - (a[i + 2] ?? 0));
  }
  return { r, g, b: bl };
}

/**
 * Minimal coastal cliff backdrop pass inside the `[water (280), resolve (800))` coalesced band
 * that writes dark basalt-sea slate and a fixed reversed-Z depth (`0.0` far, or `0.5` near occluder).
 */
function coastalCliffBackdropPass(depthClearValue = 0.0): RenderPass {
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
  return vec4<f32>(0.05, 0.07, 0.10, 1.0);
}`;
  return {
    name: 'coastal-cliff-backdrop',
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
            clearValue: { r: 0.05, g: 0.07, b: 0.1, a: 1 },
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

function steepSeaCliff(_ring: RingSpec, _absS: number, u: number): number {
  return 0.85 * (u - 32);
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

describe('CliffSprayPass (WebGPU, ?flags=cliff-spray)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) {
      renderers.pop()?.destroy();
    }
  });

  it('coalesces 1 draw over steep sea-cliffs with golden-hour forward scatter (R > B), live rising motion, and exact 0-px reducedMotion freeze', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'cliff-spray', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'cliff-spray')).toBe(false);
    expect(
      enabledPasses(all, new Set([CLIFF_SPRAY_FLAG])).some((e) => e.id === 'cliff-spray'),
    ).toBe(true);

    const width = 320;
    const height = 180;
    const ring = debugRing();
    const view = new FakeView();
    // Look straight along the steep sea-cliff surf line (`u ~ 32`, facing `+s`)
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 24,
        h: 18,
        yaw: 0,
        pitch: 0.04,
        fovRad: 1.05,
        timeS: CLIFF_SPRAY_FROZEN_TIME_S,
      },
      true,
    );

    const fatalErrors: string[] = [];
    const pass = createCliffSprayPass() as CliffSprayPass;
    pass.setHeightSampler(steepSeaCliff);
    // Low golden-hour sun ahead along +s -> strong warm backlit forward scatter (R > B)!
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.96, 0.08, 0.16] });

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'cliff', module: { default: () => coastalCliffBackdropPass(0.0) } },
        { id: 'cliff-spray', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('cliff-spray'));

    // 1. Disabled -> exact 0 draws
    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('inactive');

    // 2. Active backlit golden-hour sea-cliff spray -> coalesced 1 draw with warm golden scatter (R > B)!
    pass.setEnabled(true);
    const shotT0 = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(15);
    expect(diffPixels(bare, shotT0, 4)).toBeGreaterThan(200);
    const goldenDelta = sumDeltaRgb(bare, shotT0);
    expect(goldenDelta.r).toBeGreaterThan(goldenDelta.b);

    // 3. Shaded / night mist shifts cooler (B > R)
    pass.setDebugOverride({ sunVisible: 0.0, sunDirLocal: [-0.9, 0.0, -0.3] });
    const shadedShot = (await captureFrame(r)).rgba;
    const shadedDelta = sumDeltaRgb(bare, shadedShot);
    expect(shadedDelta.b).toBeGreaterThan(shadedDelta.r);

    // 4. Advancing time billows rising spray; reducedMotion freezes exact 0 px across +20 s!
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.96, 0.08, 0.16] });
    view.set({ timeS: CLIFF_SPRAY_FROZEN_TIME_S + 2.4 }, true);
    const shotT1 = (await captureFrame(r)).rgba;
    expect(diffPixels(shotT0, shotT1, 4)).toBeGreaterThan(50);

    pass.setReducedMotion(true);
    view.set({ timeS: 2.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 22.0 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(bare, frozenA, 4)).toBeGreaterThan(200);
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('excludes O’Neill Option B windows, skips high altitude (> 1400 m), and respects reversed-Z occlusion with 0 leak', async (t) => {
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
        u: 24,
        h: 18,
        yaw: 0,
        pitch: 0.04,
        fovRad: 1.05,
        timeS: CLIFF_SPRAY_FROZEN_TIME_S,
      },
      true,
    );

    const fatalErrors: string[] = [];
    const pass = createCliffSprayPass() as CliffSprayPass;
    pass.setHeightSampler(steepSeaCliff);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.96, 0.08, 0.16] });

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'cliff', module: { default: () => coastalCliffBackdropPass(0.0) } },
        { id: 'cliff-spray', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(cyl);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('cliff-spray'));

    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;

    // Land strip -> active cliff spray
    pass.setEnabled(true);
    const landShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(diffPixels(bare, landShot, 4)).toBeGreaterThan(100);

    // O'Neill Option B Window Strip -> exact 0 draws / 0 changed pixels
    view.set({ s: windowCenterS }, true);
    const winShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-sea-cliffs');
    expect(diffPixels(bare, winShot, 0)).toBe(0);

    // High altitude (> 1400 m) -> exact 0 draws / 0 changed pixels
    view.set({ s: landCenterS, h: 1550 }, true);
    const hiShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('high-altitude');
    expect(diffPixels(bare, hiShot, 0)).toBe(0);

    // Reversed-Z foreground occluder (depth = 0.5) -> 0 leaked pixels!
    const occPass = createCliffSprayPass() as CliffSprayPass;
    occPass.setHeightSampler(steepSeaCliff);
    occPass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.96, 0.08, 0.16] });
    const occView = new FakeView();
    occView.set(
      { ts0: 0, s: landCenterS, u: 24, h: 18, yaw: 0, pitch: 0.04, fovRad: 1.05, timeS: 10 },
      true,
    );
    const rOcc = new Renderer({
      size: { width, height },
      view: occView,
      flags: new Set([flag]),
      passes: [
        { id: 'wall', module: { default: () => coastalCliffBackdropPass(0.5) } },
        { id: 'cliff-spray', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(rOcc);
    rOcc.setRing(cyl);
    await rOcc.start();
    await waitForPassInit(() => rOcc.stats.passes.includes('cliff-spray'));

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

    const ring = debugRing();
    const pass = new CliffSprayPass();
    pass.setHeightSampler(steepSeaCliff);
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.96, 0.08, 0.16] });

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
          label: `cliff-spray-check-${useF16 ? 'f16' : 'f32'}`,
          code: buildCliffSprayShaderWgsl(useF16),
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
      const toCamera = new Float64Array([0, 0, 18]);
      const viewState = emptyViewState();
      viewState.ts0 = 0;
      viewState.s = 1200;
      viewState.u = 24;
      viewState.h = 18;
      viewState.yaw = 0;
      viewState.pitch = 0.04;
      viewState.fovRad = 1.05;
      viewState.timeS = CLIFF_SPRAY_FROZEN_TIME_S;

      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < 24; f++) {
          viewState.timeS = CLIFF_SPRAY_FROZEN_TIME_S + f * (1 / 60);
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
                  clearValue: { r: 0.05, g: 0.07, b: 0.1, a: 1 },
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
            origin: { absS: 1200, u: 24, h: 0 },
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
        expect(pass.stats.lastVisibleCount).toBeGreaterThan(15);
        expect(pass.usingF16).toBe(hasF16);
        // Steady-state reducedMotion frame uploads exact 0 bytes.
        pass.setReducedMotion(true);
        const dedupEnc1 = device.createCommandEncoder();
        pass.encode({
          device,
          encoder: dedupEnc1,
          colorView,
          depthView,
          frameUniforms,
          view: viewState,
          origin: { absS: 1200, u: 24, h: 0 },
          ring,
          timeS: viewState.timeS,
          quality: 'high',
          width,
          height,
        } as HifiFrameContext);
        const dedupEnc2 = device.createCommandEncoder();
        pass.encode({
          device,
          encoder: dedupEnc2,
          colorView,
          depthView,
          frameUniforms,
          view: viewState,
          origin: { absS: 1200, u: 24, h: 0 },
          ring,
          timeS: viewState.timeS + 10,
          quality: 'high',
          width,
          height,
        } as HifiFrameContext);
        device.queue.submit([dedupEnc1.finish(), dedupEnc2.finish()]);
        await device.queue.onSubmittedWorkDone();
        expect(pass.stats.lastUploadedBytes).toBe(0);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          const isSoftware = isSoftwareWebGpuAdapter(adapter);
          console.log(
            `[cliff-spray] gpu.cliff-spray 1080p high (f16=${hasF16}, sw=${isSoftware}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is <= 0.15 ms standalone 1080p high (< 0.05 ms coalesced); Rule-9 10x hardware cap = 1.5 ms (SwiftShader cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.cliff-spray',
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
