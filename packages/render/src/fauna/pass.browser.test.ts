// WebGPU browser tests for `FaunaPass` (`packages/render/src/fauna/pass.ts`, #1304, ?flags=fauna).
// Verifies WGSL compilation, ?flags=fauna discovery gating, zero-draw empty fast path,
// coalesced sharedColorPass rendering across all 5 procedural body plans, vertex-animated
// locomotion vs prefers-reduced-motion gating, and @arcward/perfkit CPU encode budget.
import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { buildFaunaBatchFromItems, generateProceduralFaunaBatch } from './batch.ts';
import createFaunaPass, { type FaunaPass, flag } from './pass.ts';
import { FAUNA_FLAG } from './types.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for FaunaPass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function backdropWithDepthPass(): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.08, g: 0.11, b: 0.15, a: 1 },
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
    label: 'fauna-test-backdrop',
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
            return vec4<f32>(p[i], 0.0001, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.08, 0.11, 0.15, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'fauna-test-backdrop',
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

function diffPixels(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
        Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
        Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)) >
      4
    ) {
      changed++;
    }
  }
  return changed;
}

describe('FaunaPass (WebGPU, #1304, ?flags=fauna)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('excludes FaunaPass without ?flags=fauna, skips empty batches, and renders animated coalesced archetypes with zero errors', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'fauna')).toBe(false);
    expect(enabledPasses(all, new Set([FAUNA_FLAG])).some((e) => e.id === 'fauna')).toBe(true);

    const width = 160;
    const height = 90;
    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: -0.06, fovRad: 1.1, timeS: 0 }, true);

    const pass = createFaunaPass() as FaunaPass;
    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass() } },
        { id: 'fauna', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('fauna'));

    // 1. Empty batch fast-path: 0 draw calls, exact backdrop image.
    const emptyShot = await captureFrame(r);
    expect(pass.stats.lastVisibleCount).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(0);

    // 2. Render all 5 body plans cleanly in front of the camera coalesced into sharedColorPass.
    const batchAllFive = buildFaunaBatchFromItems('debug-ring', [
      {
        ts0: 0,
        s: 112,
        u: -5.0,
        h: 1.5,
        yawRad: 1.3,
        speedMps: 5,
        bodyPlan: 'grazer',
        bodyLengthM: 2.8,
      },
      {
        ts0: 0,
        s: 114,
        u: -2.4,
        h: 4.5,
        yawRad: 1.1,
        speedMps: 11,
        bodyPlan: 'glider',
        bodyLengthM: 2.8,
      },
      {
        ts0: 0,
        s: 113,
        u: 0.0,
        h: 2.4,
        yawRad: 1.4,
        speedMps: 6,
        bodyPlan: 'shoaler',
        bodyLengthM: 2.6,
      },
      {
        ts0: 0,
        s: 112,
        u: 2.6,
        h: 1.5,
        yawRad: 1.2,
        speedMps: 4,
        bodyPlan: 'burrower',
        bodyLengthM: 2.5,
      },
      {
        ts0: 0,
        s: 112,
        u: 5.0,
        h: 1.8,
        yawRad: 1.6,
        speedMps: 3,
        bodyPlan: 'construct',
        bodyLengthM: 2.4,
      },
    ]);
    pass.setFaunaBatch(batchAllFive);

    view.set({ ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: -0.06, fovRad: 1.1, timeS: 0 }, true);
    const frameT0 = await captureFrame(r);
    expect(pass.stats.lastVisibleCount).toBe(5);
    expect(pass.stats.lastDrawCalls).toBe(5);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(diffPixels(emptyShot.rgba, frameT0.rgba)).toBeGreaterThan(150);

    // 3. Advancing time drives procedural WGSL vertex locomotion; reducedMotion freezes it identically.
    view.set(
      { ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: -0.06, fovRad: 1.1, timeS: 0.45 },
      true,
    );
    const frameT1 = await captureFrame(r);
    expect(diffPixels(frameT0.rgba, frameT1.rgba)).toBeGreaterThan(20);

    pass.setReducedMotion(true);
    view.set({ ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: -0.06, fovRad: 1.1, timeS: 1.0 }, true);
    const frozenA = await captureFrame(r);
    view.set({ ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: -0.06, fovRad: 1.1, timeS: 2.5 }, true);
    const frozenB = await captureFrame(r);
    expect(diffPixels(frozenA.rgba, frozenB.rgba)).toBe(0);

    // 4. Crowd CPU encode budget check via @arcward/perfkit measureBudget (512 mixed fauna).
    pass.setReducedMotion(false);
    pass.setFaunaBatch(
      generateProceduralFaunaBatch(ring, 'debug-ring', { ts0: 0, s: 100, u: 0, h: 2.5 }, 512, 240),
    );
    const budget = await measureBudget(() => {
      r.frame();
    });
    console.log(
      `[render-fauna #1304] 512 fauna render.frame CPU: ${budget.ms.toFixed(4)} ms normalised=${budget.normalisedMs.toFixed(4)} ms (factor=${budget.runnerFactor.toFixed(2)}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls})`,
    );
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(150);
    expect(budget.normalisedMs).toBeLessThan(8.0);
  });

  it('measures standalone gpu.fauna pass time at laptop (1080p) and hero (1440p) with zero validation errors', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const hasTimestamps = adapter.features.has('timestamp-query');
    const device = await adapter.requestDevice(
      hasTimestamps ? { requiredFeatures: ['timestamp-query'] } : {},
    );
    const ring = debugRing();
    const pass = createFaunaPass() as FaunaPass;
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const uniformWriter = new FrameUniformWriter();
    const toCamera = new Float64Array([0, 0, 3.0]);
    const querySet = hasTimestamps ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
    const resolveBuf = hasTimestamps
      ? device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
      : null;
    const readBuf = hasTimestamps
      ? device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        })
      : null;

    try {
      device.pushErrorScope('validation');
      await pass.init(device, ring);
      pass.setRing(ring);

      for (const tier of [
        { label: 'laptop', width: 1920, height: 1080, count: 512 },
        { label: 'hero', width: 2560, height: 1440, count: 1024 },
      ] as const) {
        const colorTex = device.createTexture({
          size: [tier.width, tier.height],
          format: SCENE_COLOR_FORMAT,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const depthTex = device.createTexture({
          size: [tier.width, tier.height],
          format: SCENE_DEPTH_FORMAT,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const colorView = colorTex.createView();
        const depthView = depthTex.createView();

        try {
          pass.setFaunaBatch(
            generateProceduralFaunaBatch(
              ring,
              'debug-ring',
              { ts0: 0, s: 100, u: 0, h: 2.5 },
              tier.count,
              320,
            ),
          );
          const samplesMs: number[] = [];
          const totalFrames = 24;

          for (let f = 0; f < totalFrames; f++) {
            const viewState = emptyViewState();
            viewState.s = 100;
            viewState.h = 3.0;
            viewState.pitch = -0.06;
            viewState.fovRad = 1.1;
            viewState.timeS = f * (1 / 60);
            const uniformData = uniformWriter.write({
              view: viewState,
              ring,
              toCamera,
              width: tier.width,
              height: tier.height,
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
            // Clear color & reversed-Z depth cleanly before timing standalone FaunaPass.
            encoder
              .beginRenderPass({
                colorAttachments: [
                  {
                    view: colorView,
                    clearValue: { r: 0.08, g: 0.11, b: 0.15, a: 1 },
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
              origin: { absS: 100, u: 0, h: 0 },
              ring,
              timeS: viewState.timeS,
              dtS: 1 / 60,
              quality: tier.label === 'laptop' ? 'low' : 'high',
              width: tier.width,
              height: tier.height,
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
          if (samplesMs.length > 0) {
            samplesMs.sort((a, b) => a - b);
            const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
            const p95 =
              samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
            const max = samplesMs[samplesMs.length - 1] ?? 0;
            console.log(
              `[render-fauna #1304] gpu.fauna ${tier.label} (${tier.width}x${tier.height}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms max=${max.toFixed(4)} ms (n=${samplesMs.length})`,
            );
          } else {
            console.log(
              `[render-fauna #1304] gpu.fauna ${tier.label} (${tier.width}x${tier.height}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): timestamps unsupported on adapter`,
            );
          }
          expect(pass.stats.lastVisibleCount).toBeGreaterThan(150);
          expect(pass.stats.lastCoalesced).toBe(false);
        } finally {
          colorTex.destroy();
          depthTex.destroy();
        }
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

  it('draws cleanly with zero WebGPU validation errors when M1.5 prepassRan is true alongside a depthReadOnly sharedColorPass (#1459)', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return t.skip();
    const device = await adapter.requestDevice();

    const ring = debugRing(2 * Math.PI * 1e6);
    const pass = createFaunaPass() as FaunaPass;
    const frameUniforms = device.createBuffer({
      label: 'fauna-hifi-frame',
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const colorTex = device.createTexture({
      label: 'fauna-hifi-color',
      size: { width: 128, height: 72 },
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTex = device.createTexture({
      label: 'fauna-hifi-depth',
      size: { width: 128, height: 72 },
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });

    try {
      device.pushErrorScope('validation');
      await pass.init(device, ring);

      const viewState = {
        ...emptyViewState(),
        ts0: 2,
        s: 10,
        u: 0,
        h: 10,
        yaw: 0,
        pitch: -0.05,
        fovRad: 1.1,
      };
      const writer = new FrameUniformWriter();
      writer.write({
        ring,
        view: viewState,
        toCamera: new Float64Array([0, 0, 0]),
        width: 128,
        height: 72,
        frameIndex: 1,
        exposure: 1,
      });
      device.queue.writeBuffer(frameUniforms, 0, writer.data);
      pass.setFaunaBatch(generateProceduralFaunaBatch(ring, 'hifi-prepass', viewState, 40, 120));

      const encoder = device.createCommandEncoder();
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      // Clear depth to 0 (reversed-Z far) as PrepassPass does.
      encoder
        .beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: {
            view: depthView,
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        })
        .end();
      // Open a read-only-depth sharedColorPass as TerrainPass does under M1.5 prepass, then close
      // when FaunaPass opens its writable depth pass (ColorPassCoalescer flushes before beginRenderPass).
      const roPass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: colorView,
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: { view: depthView, depthReadOnly: true },
      });
      let roEnded = false;
      const flushingEncoder = new Proxy(encoder, {
        get(target, prop, receiver) {
          if (prop === 'beginRenderPass') {
            return (desc: GPURenderPassDescriptor) => {
              if (!roEnded) {
                roPass.end();
                roEnded = true;
              }
              return target.beginRenderPass(desc);
            };
          }
          const v = Reflect.get(target, prop, receiver);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });

      const ctx: HifiFrameContext = {
        device,
        encoder: flushingEncoder,
        colorView,
        depthView,
        frameUniforms,
        view: viewState,
        origin: { absS: 138, u: 0, h: 10 },
        ring,
        timeS: 1,
        dtS: 1 / 60,
        quality: 'high',
        width: 128,
        height: 72,
        prepassRan: true,
        sharedColorPass: { encoder: roPass, hasDepth: true },
      };
      pass.encode(ctx);
      if (!roEnded) {
        roPass.end();
        roEnded = true;
      }
      device.queue.submit([encoder.finish()]);
      await device.queue.onSubmittedWorkDone();

      expect(pass.stats.lastCoalesced).toBe(false);
      expect(pass.stats.lastDrawCalls).toBeGreaterThan(0);
      const err = await device.popErrorScope();
      expect(err).toBeNull();
    } finally {
      pass.destroy();
      colorTex.destroy();
      depthTex.destroy();
      frameUniforms.destroy();
      device.destroy();
    }
  });
});
