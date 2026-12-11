import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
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
import type { StarwellBeamRenderInput } from './beams.ts';
import * as localPassModule from './pass.ts';
import createStarwellBeamsPass, {
  flag,
  STARWELL_BEAMS_PASS_ORDER,
  STARWELL_BEAMS_SHADER_F16_WGSL,
  STARWELL_BEAMS_SHADER_WGSL,
  type StarwellBeamsPass,
} from './pass.ts';

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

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
          depthClearValue: 0.99,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('StarwellBeamsPass GPU (WebGPU Metal 3)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    for (const r of renderers.splice(0)) {
      r.destroy();
    }
  });

  it('gates on bare /, skips vacuum/empty/inactive, renders azure Starwell shafts, occludes in reversed-Z, and coalesces cleanly', async () => {
    const ring = debugRing();
    const discovered = [{ id: 'starwell-beams', module: localPassModule }] satisfies PassEntry[];

    // 1. Flag gating on bare / vs ?flags=starwell-beams.
    expect(enabledPasses(discovered, new Set()).some((p) => p.id === 'starwell-beams')).toBe(false);
    const flagged = enabledPasses(discovered, new Set([flag])).find(
      (p) => p.id === 'starwell-beams',
    );
    expect(flagged).toBeDefined();
    expect(STARWELL_BEAMS_PASS_ORDER).toBe(PASS_ORDER.clouds + 46);

    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 60, yaw: 0, pitch: 0.08, fovRad: 1.15, timeS: 7.4 }, true);
    const pass = createStarwellBeamsPass() as StarwellBeamsPass;

    const sampleBeams: StarwellBeamRenderInput[] = [
      {
        pos: { ts0: 0, s: 120, u: 0, h: 0 },
        radiusM: 48,
        heightM: 520,
        intensity: 1.2,
        kind: 'skylight',
        phaseOffset: 0.1,
      },
      {
        pos: { ts0: 0, s: 240, u: 25, h: -20 },
        radiusM: 44,
        heightM: 640,
        intensity: 1.1,
        kind: 'biovent',
        phaseOffset: 0.55,
      },
    ];

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'starwell-beams', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 2. Empty beams -> zero draw.
    const emptyFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('empty');
    expect(sumRgb(emptyFrame.rgba)).toBe(0);

    // 3. Inactive pass -> zero draw.
    pass.setBeams(sampleBeams);
    pass.setActive(false);
    const mutedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(mutedFrame.rgba)).toBe(0);

    // 4. Vacuum -> zero draw.
    pass.setActive(true);
    r.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } });
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 5. Active azure Starwell beams emit luminous azure-cyan shafts.
    r.setRing(ring);
    pass.setSkyLight(0.9);
    const activeFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(80);

    // 6. Reduced motion keeps visible steady optical shafts cleanly.
    pass.setReducedMotion(true);
    const reducedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(sumRgb(reducedFrame.rgba)).toBeGreaterThan(80);

    // 7. Reversed-Z near occluder (depth = 0.99) occludes every Starwell shaft cleanly.
    const occPass = createStarwellBeamsPass() as StarwellBeamsPass;
    occPass.setBeams(sampleBeams);
    occPass.setSkyLight(0.9);
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'starwell-beams', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastInstanceCount).toBe(2);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 8. Coalescing into preceding depthless pass (Clouds order) succeeds cleanly.
    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-clouds-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depthless-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        });
        rp.end();
      },
      destroy() {},
    });
    const coalPass = createStarwellBeamsPass() as StarwellBeamsPass;
    coalPass.setBeams(sampleBeams);
    coalPass.setSkyLight(0.9);
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'starwell-beams', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(60);

    // 9. Coalescing into a depthReadOnly: true host behind nearDepthOccluderPass uses
    //    READ_ONLY_DEPTH_STENCIL with depthTex occlusion and yields 0 foreground leaks.
    const readOnlyDepthHost = (): RenderPass => ({
      name: 'test-readonly-depth-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'readonly-depth-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        rp.end();
      },
      destroy() {},
    });
    const occCoalPass = createStarwellBeamsPass() as StarwellBeamsPass;
    occCoalPass.setBeams(sampleBeams);
    occCoalPass.setSkyLight(0.9);
    const rOccCoal = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'test-readonly-depth-host', module: { default: readOnlyDepthHost } },
        { id: 'starwell-beams', module: { default: () => occCoalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOccCoal);
    rOccCoal.setRing(ring);
    await rOccCoal.start();
    const occCoalFrame = await captureFrame(rOccCoal);
    expect(occCoalPass.lastCoalesced).toBe(true);
    expect(occCoalPass.lastSkipReason).toBe('ok');
    expect(sumRgb(occCoalFrame.rgba)).toBe(0);

    // 9b. reducedMotion freezes drifting cavern dust motes & beam sway to exact 0-byte diff across +60 s.
    pass.setReducedMotion(true);
    view.set({ ts0: 0, s: 0, u: 0, h: 45, yaw: 0, pitch: 0.08, fovRad: 1.1, timeS: 10 }, true);
    const rmA = await captureFrame(r);
    view.set({ ts0: 0, s: 0, u: 0, h: 45, yaw: 0, pitch: 0.08, fovRad: 1.1, timeS: 70 }, true);
    const rmB = await captureFrame(r);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    pass.setReducedMotion(false);

    const frameBudget = await measureBudget(
      async () => {
        await captureFrame(r);
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    // real budget: <= 5.0 ms frame-capture render target cost; 10x shared-CI ceiling = 50 ms.
    console.info(
      `[starwell-beams] measureBudget normalisedMs=${frameBudget.normalisedMs.toFixed(3)} ms`,
    );
    expect(frameBudget.normalisedMs).toBeLessThan(50);
  });

  it('compiles WGSL cleanly and meets 1080p Apple Metal 3 GPU timestamp budget', async () => {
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
    const ring = debugRing();
    const pass = createStarwellBeamsPass() as StarwellBeamsPass;
    pass.setBeams([
      {
        pos: { ts0: 0, s: 180, u: -20, h: -40 },
        radiusM: 28,
        heightM: 760,
        intensity: 1.0,
        kind: 'skylight',
        phaseOffset: 0.15,
      },
      {
        pos: { ts0: 0, s: 260, u: 30, h: -60 },
        radiusM: 34,
        heightM: 920,
        intensity: 0.9,
        kind: 'biovent',
        phaseOffset: 0.42,
      },
    ]);
    pass.setSkyLight(0.9);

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
      const f32Mod = device.createShaderModule({ code: STARWELL_BEAMS_SHADER_WGSL });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: STARWELL_BEAMS_SHADER_F16_WGSL });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);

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
      const toCamera = new Float64Array([0, 0, 45]);
      const viewState = emptyViewState();
      viewState.h = 45;
      viewState.fovRad = 1.1;

      const totalFrames = isSoftware ? 6 : 24;
      const warmupFrames = isSoftware ? 2 : 8;
      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < totalFrames; f++) {
          viewState.timeS = f * (1 / 60);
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
            origin: { absS: 0, u: 0, h: 45 },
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
        expect(pass.lastInstanceCount).toBe(2);
        expect(pass.lastSkipReason).toBe('ok');
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          console.info(
            `[starwell-beams metal3 ${width}x${height}] f16=${pass.usingF16} sw=${isSoftware} p50=${p50.toFixed(4)}ms p95=${p95.toFixed(4)}ms (n=${samplesMs.length})`,
          );
          // Hardware Metal 3 real 1080p budget <= 0.15 ms; Rule-9 10x CI cap = 1.5 ms (software 25.0 ms at 320x180).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.starwell-beams',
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
