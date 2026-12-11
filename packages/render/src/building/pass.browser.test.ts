// WebGPU browser tests for `BuildingPass` (`packages/render/src/building/pass.ts`, #1366, ?flags=building).
// Verifies WGSL compilation, ?flags=building discovery gating, zero-draw empty fast path,
// coalesced sharedColorPass rendering across all 5 architectural part kinds, sheltered beacon glow,
// and standalone Apple Metal 3 `gpu.building` timestamp budget at 1080p & 1440p.
import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { ColorPassCoalescer } from '../frame/coalesce.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { isSoftwareWebGpuAdapter, tierForAdapter } from '../testing/software-adapter.ts';
import { buildBuildingBatchFromItems, generateProceduralSettlementBatch } from './batch.ts';
import * as localPassModule from './pass.ts';
import createBuildingPass, { BUILDING_SHADER_F16_WGSL, type BuildingPass, flag } from './pass.ts';
import {
  BUILDING_FLAG,
  BUILDING_PREVIEW_BLOCKED,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_PLACED,
  BUILDING_PREVIEW_VALID,
} from './types.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for BuildingPass init');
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
    label: 'building-test-backdrop',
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
        label: 'building-test-backdrop',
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
      try {
        p.setPipeline(pipeline);
        p.draw(3);
      } finally {
        p.end();
      }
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

describe('BuildingPass (WebGPU, #1366, ?flags=building)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('excludes without ?flags=building, skips empty batches, and renders coalesced modular parts with sheltered beacon glow', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'building', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'building')).toBe(false);
    expect(enabledPasses(all, new Set([BUILDING_FLAG])).some((e) => e.id === 'building')).toBe(
      true,
    );

    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: -0.06, fovRad: 1.1, timeS: 0 }, true);

    const pass = createBuildingPass() as BuildingPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass() } },
        { id: 'building', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('building'));

    const emptyShot = await captureFrame(r);
    expect(pass.stats.lastVisibleCount).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(0);

    pass.setBuildingBatch(
      buildBuildingBatchFromItems('debug-ring', [
        { kind: 'timber-beam', ts0: 0, s: 112, u: -4.8, h: 1.4, yawRad: 0.3, scale: 1.1 },
        { kind: 'stone-wall', ts0: 0, s: 114, u: -2.4, h: 0.9, yawRad: 1.57, scale: 1.0 },
        { kind: 'roof-slate', ts0: 0, s: 113, u: 0.0, h: 2.6, yawRad: 0.2, scale: 1.0 },
        { kind: 'alloy-strut', ts0: 0, s: 112, u: 2.5, h: 1.2, yawRad: 0.8, scale: 1.1 },
        { kind: 'shelter-beacon', ts0: 0, s: 111, u: 4.5, h: 1.3, yawRad: 0.0, sheltered: true },
      ]),
    );

    const litShot = await captureFrame(r);
    expect(pass.stats.lastVisibleCount).toBe(5);
    expect(pass.stats.lastDrawCalls).toBe(5);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(diffPixels(emptyShot.rgba, litShot.rgba)).toBeGreaterThan(150);

    // World-locked object-space weathering patina visibly darkens weathered stone walls vs clean walls.
    pass.setBuildingBatch(
      buildBuildingBatchFromItems('debug-ring', [
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 109,
          u: 0,
          h: 1.2,
          yawRad: 0,
          scale: 1.4,
          weathering: 0.0,
          tintRgb: [0.55, 0.52, 0.48],
        },
      ]),
    );
    await captureFrame(r);
    await pass.waitForPendingPipelines();
    const cleanWall = await captureFrame(r);

    pass.setBuildingBatch(
      buildBuildingBatchFromItems('debug-ring', [
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 109,
          u: 0,
          h: 1.2,
          yawRad: 0,
          scale: 1.4,
          weathering: 0.95,
          tintRgb: [0.55, 0.52, 0.48],
        },
      ]),
    );
    await captureFrame(r);
    await pass.waitForPendingPipelines();
    const weatheredWall = await captureFrame(r);
    expect(diffPixels(cleanWall.rgba, weatheredWall.rgba)).toBeGreaterThan(20);

    // 512 modular parts CPU frame encode check via @arcward/perfkit measureBudget.
    pass.setBuildingBatch(
      generateProceduralSettlementBatch(
        ring,
        'debug-ring',
        { ts0: 0, s: 100, u: 0, h: 2.5 },
        512,
        240,
      ),
    );
    const budget = await measureBudget(() => {
      r.frame();
    });
    console.log(
      `[render-building #1366] 512 parts render.frame CPU: ${budget.ms.toFixed(4)} ms normalised=${budget.normalisedMs.toFixed(4)} ms (factor=${budget.runnerFactor.toFixed(2)}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls})`,
    );
    expect(pass.stats.lastVisibleCount).toBe(512);
    expect(budget.normalisedMs).toBeLessThan(8.0);
  });

  it('measures standalone gpu.building pass time at laptop (1080p) and hero (1440p) with zero validation errors', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const adapterTier = tierForAdapter(adapter);
    const warmupSkip = adapterTier.software ? 1 : 8;
    const hasTs = adapter.features.has('timestamp-query');
    const device = await adapter.requestDevice(
      hasTs ? { requiredFeatures: ['timestamp-query'] } : {},
    );
    const ring = debugRing();
    const pass = createBuildingPass() as BuildingPass;
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const uniformWriter = new FrameUniformWriter();
    const toCamera = new Float64Array([0, 0, 3.0]);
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
      await pass.init(device, ring);
      pass.setRing(ring);

      for (const tier of [
        {
          label: 'laptop',
          width: adapterTier.laptop.width,
          height: adapterTier.laptop.height,
          frames: adapterTier.laptop.frames,
          count: 512,
        },
        {
          label: 'hero',
          width: adapterTier.hero.width,
          height: adapterTier.hero.height,
          frames: adapterTier.hero.frames,
          count: 1024,
        },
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
          pass.setBuildingBatch(
            generateProceduralSettlementBatch(
              ring,
              'debug-ring',
              { ts0: 0, s: 100, u: 0, h: 2.5 },
              tier.count,
              320,
            ),
          );
          const samplesMs: number[] = [];

          for (let f = 0; f < tier.frames; f++) {
            const viewState = emptyViewState();
            viewState.s = 100;
            viewState.h = 3.0;
            viewState.pitch = -0.06;
            viewState.fovRad = 1.1;
            viewState.timeS = f * (1 / 60);
            const data = uniformWriter.write({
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
              data.buffer,
              data.byteOffset,
              FRAME_UNIFORMS_BYTES,
            );

            const encoder = device.createCommandEncoder();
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

            if (querySet && resolveBuf && readBuf && injectedTs && f >= warmupSkip) {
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
            console.log(
              `[render-building #1366] gpu.building ${tier.label} (${tier.width}x${tier.height}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
            );
          }
          expect(pass.stats.lastVisibleCount).toBe(tier.count);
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

  it('avoids depthReadOnly sharedColorPass under M1.5 prepassRan=true with zero WebGPU validation errors (#1463)', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return t.skip();
    const device = await adapter.requestDevice();
    const ring = debugRing();
    const pass = createBuildingPass() as BuildingPass;
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const colorTex = device.createTexture({
      size: [64, 64],
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTex = device.createTexture({
      size: [64, 64],
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const colorView = colorTex.createView();
    const depthView = depthTex.createView();
    const coalescer = new ColorPassCoalescer();

    try {
      device.pushErrorScope('validation');
      await pass.init(device, ring);
      pass.setRing(ring);
      pass.setBuildingBatch(
        buildBuildingBatchFromItems('debug-ring', [
          { kind: 'stone-wall', ts0: 0, s: 112, u: 0, h: 1.5, yawRad: 0.4, sheltered: true },
          { kind: 'shelter-beacon', ts0: 0, s: 111, u: 2.0, h: 1.5, yawRad: 0.0, sheltered: true },
        ]),
      );

      const viewState = emptyViewState();
      viewState.s = 100;
      viewState.h = 3.0;
      viewState.pitch = -0.05;
      viewState.fovRad = 1.1;
      const data = new FrameUniformWriter().write({
        view: viewState,
        ring,
        toCamera: new Float64Array([0, 0, 3.0]),
        width: 64,
        height: 64,
        frameIndex: 1,
        exposure: 1,
      });
      device.queue.writeBuffer(
        frameUniforms,
        0,
        data.buffer,
        data.byteOffset,
        FRAME_UNIFORMS_BYTES,
      );

      const rawEncoder = device.createCommandEncoder();
      // Clear depth to 0 (reversed-Z far).
      rawEncoder
        .beginRenderPass({
          colorAttachments: [
            {
              view: colorView,
              clearValue: { r: 0.05, g: 0.08, b: 0.12, a: 1 },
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

      // Simulate TerrainPass under prepassRan=true opening a depthReadOnly sharedColorPass.
      const wrappedEncoder = coalescer.begin(rawEncoder, colorView, depthView);
      coalescer.setEligible(true);
      const terrainReadOnlyPass = wrappedEncoder.beginRenderPass({
        label: 'terrain.equal',
        colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: { view: depthView, depthReadOnly: true },
      });
      terrainReadOnlyPass.end(); // Deferred open inside coalescer!
      const sharedColorPass = coalescer.currentSharedPass();
      expect(sharedColorPass?.hasDepth).toBe(true);

      const ctx: HifiFrameContext = {
        device,
        encoder: wrappedEncoder,
        colorView,
        depthView,
        frameUniforms,
        view: viewState,
        origin: { absS: 100, u: 0, h: 0 },
        ring,
        timeS: 0,
        dtS: 1 / 60,
        quality: 'high',
        width: 64,
        height: 64,
        prepassRan: true,
        sharedColorPass,
      };
      pass.encode(ctx);
      coalescer.flush();

      device.queue.submit([rawEncoder.finish()]);
      await device.queue.onSubmittedWorkDone();

      expect(pass.stats.lastCoalesced).toBe(false);
      expect(pass.stats.lastVisibleCount).toBe(2);
      expect(pass.stats.lastDrawCalls).toBe(2);

      const err = await device.popErrorScope();
      expect(err).toBeNull();
    } finally {
      coalescer.abandon();
      pass.destroy();
      colorTex.destroy();
      depthTex.destroy();
      frameUniforms.destroy();
      device.destroy();
    }
  });

  it('compiles shader-f16 power-free building WGSL, freezes beacon glow bit-exact under reducedMotion, excludes Option B window bays, and settles waitForPendingPipelines() with 0 GPU validation errors', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();
    const software = isSoftwareWebGpuAdapter(adapter);
    const supportsF16 = adapter.features.has('shader-f16');
    const device = await adapter.requestDevice({
      requiredFeatures: supportsF16 ? ['shader-f16'] : [],
    });

    const ring = debugRing();
    const width = software ? 64 : 128;
    const height = software ? 48 : 96;
    const pass = createBuildingPass() as BuildingPass;
    pass.setReducedMotion(true);
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const colorTex = device.createTexture({
      size: [width, height],
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depthTex = device.createTexture({
      size: [width, height],
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const bpr = Math.ceil((width * 8) / 256) * 256;
    const readBuf = device.createBuffer({
      size: bpr * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const colorView = colorTex.createView();
    const depthView = depthTex.createView();
    const uniformWriter = new FrameUniformWriter();
    const toCamera = new Float64Array([0, 0, 2.6]);

    const renderAndRead = async (timeS: number, frameIndex: number): Promise<Uint8Array> => {
      const viewState = emptyViewState();
      viewState.s = 100;
      viewState.h = 2.6;
      viewState.pitch = -0.05;
      viewState.fovRad = 1.1;
      viewState.timeS = timeS;
      const data = uniformWriter.write({
        view: viewState,
        ring,
        toCamera,
        width,
        height,
        frameIndex,
        exposure: 1,
      });
      device.queue.writeBuffer(
        frameUniforms,
        0,
        data.buffer,
        data.byteOffset,
        FRAME_UNIFORMS_BYTES,
      );

      const encoder = device.createCommandEncoder();
      encoder
        .beginRenderPass({
          colorAttachments: [
            {
              view: colorView,
              clearValue: { r: 0.04, g: 0.06, b: 0.1, a: 1 },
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

      pass.encode({
        device,
        encoder,
        colorView,
        depthView,
        frameUniforms,
        view: viewState,
        origin: { absS: 100, u: 0, h: 0 },
        ring,
        timeS,
        dtS: 1 / 60,
        quality: software ? 'low' : 'high',
        width,
        height,
      } as HifiFrameContext);
      encoder.copyTextureToBuffer({ texture: colorTex }, { buffer: readBuf, bytesPerRow: bpr }, [
        width,
        height,
      ]);
      device.queue.submit([encoder.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const copy = new Uint8Array(readBuf.getMappedRange().slice(0));
      readBuf.unmap();
      return copy;
    };

    try {
      if (supportsF16) {
        const mod = device.createShaderModule({
          label: 'building.f16.check',
          code: BUILDING_SHADER_F16_WGSL,
        });
        const info = await mod.getCompilationInfo();
        const errs = info.messages.filter((m) => m.type === 'error');
        expect(errs, errs.map((e) => e.message).join('; ')).toEqual([]);
      }

      device.pushErrorScope('validation');
      await pass.init(device, ring);
      expect(pass.usingF16).toBe(supportsF16);
      expect(pass.reducedMotion).toBe(true);
      pass.setBuildingBatch(
        buildBuildingBatchFromItems('debug-ring', [
          {
            kind: 'alloy-strut',
            ts0: 0,
            s: 110,
            u: -1.5,
            h: 1.5,
            yawRad: 0.3,
            weathering: 0.35,
            sheltered: true,
          },
          {
            kind: 'shelter-beacon',
            ts0: 0,
            s: 109,
            u: 0.5,
            h: 1.5,
            yawRad: 0.0,
            weathering: 0.25,
            sheltered: true,
          },
        ]),
      );

      // Prime async specialized pipeline before capturing reducedMotion frames.
      await renderAndRead(43_200, 1);
      await pass.waitForPendingPipelines();
      expect(pass.pendingSpecializedPipelineCount).toBe(0);

      const snapA = await renderAndRead(43_200, 2);
      const snapB = await renderAndRead(43_260, 3);
      let diffBytes = 0;
      for (let i = 0; i < snapA.length; i++) {
        if (snapA[i] !== snapB[i]) diffBytes++;
      }
      expect(diffBytes).toBe(0);
      expect(pass.stats.lastVisibleCount).toBe(2);
      expect(pass.stats.lastDrawCalls).toBe(2);

      // Option B glass window strip skips structures located inside the window bay cleanly.
      const optionBRing = { ...ring, ends: 'caps' as const, bands: 6, circumferenceM: 60_000 };
      pass.setRing(optionBRing);
      pass.setBuildingBatch(
        buildBuildingBatchFromItems('option-b', [
          { kind: 'stone-wall', ts0: 200, s: 10, u: 0, h: 1.5, yawRad: 0 },
        ]),
      );
      const viewWin = emptyViewState();
      viewWin.ts0 = 200;
      viewWin.s = 0;
      viewWin.h = 2.5;
      const encWin = device.createCommandEncoder();
      pass.encode({
        device,
        encoder: encWin,
        colorView,
        depthView,
        frameUniforms,
        view: viewWin,
        origin: { absS: 12_800, u: 0, h: 0 },
        ring: optionBRing,
        timeS: 43_200,
        dtS: 1 / 60,
        quality: software ? 'low' : 'high',
        width,
        height,
      } as HifiFrameContext);
      device.queue.submit([encWin.finish()]);
      await device.queue.onSubmittedWorkDone();
      expect(pass.stats.lastVisibleCount).toBe(0);
      expect(pass.stats.lastDrawCalls).toBe(0);

      console.log(
        `[render-building polish] f16=${pass.usingF16}, sw=${software}, frozenDiffBytes=${diffBytes}, optionBFiltered=true`,
      );
      const err = await device.popErrorScope();
      expect(err).toBeNull();
    } finally {
      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
      colorTex.destroy();
      depthTex.destroy();
      readBuf.destroy();
      frameUniforms.destroy();
      device.destroy();
    }
  });

  it('renders translucent green/red ghosts, draws blocked ghost over occupied wall via greater-equal, occludes behind closer walls, and pulses newly placed parts (#4839)', async (t) => {
    if (!navigator.gpu) return t.skip();

    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: -0.06, fovRad: 1.1, timeS: 0 }, true);

    const pass = createBuildingPass() as BuildingPass;
    pass.setReducedMotion(true);
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass() } },
        { id: 'building', module: { default: () => pass, flag } },
      ],
      quality: 'low',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('building'));

    const emptyShot = await captureFrame(r);

    // 1. Solid placed stone wall
    pass.setBuildingBatch(
      buildBuildingBatchFromItems('ghost-solid', [
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 108,
          u: 0,
          h: 1.2,
          yawRad: 0,
          scale: 1.4,
          preview: BUILDING_PREVIEW_NONE,
        },
      ]),
    );
    const solidShot = await captureFrame(r);

    // 2. Valid green translucent ghost at the same spot over blue backdrop
    pass.setBuildingBatch(
      buildBuildingBatchFromItems('ghost-valid', [
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 108,
          u: 0,
          h: 1.2,
          yawRad: 0,
          scale: 1.4,
          preview: BUILDING_PREVIEW_VALID,
        },
      ]),
    );
    const greenShot = await captureFrame(r);
    expect(diffPixels(emptyShot.rgba, greenShot.rgba)).toBeGreaterThan(100);
    expect(diffPixels(solidShot.rgba, greenShot.rgba)).toBeGreaterThan(100);

    let gSumR = 0;
    let gSumG = 0;
    let gSumB = 0;
    let gCount = 0;
    for (let i = 0; i < greenShot.rgba.length; i += 4) {
      const dr = Math.abs((greenShot.rgba[i] ?? 0) - (emptyShot.rgba[i] ?? 0));
      const dg = Math.abs((greenShot.rgba[i + 1] ?? 0) - (emptyShot.rgba[i + 1] ?? 0));
      const db = Math.abs((greenShot.rgba[i + 2] ?? 0) - (emptyShot.rgba[i + 2] ?? 0));
      if (dr + dg + db > 8) {
        gSumR += greenShot.rgba[i] ?? 0;
        gSumG += greenShot.rgba[i + 1] ?? 0;
        gSumB += greenShot.rgba[i + 2] ?? 0;
        gCount++;
      }
    }
    expect(gCount).toBeGreaterThan(100);
    expect(gSumG).toBeGreaterThan(gSumR);
    // Blue backdrop visibly shows through the translucent blend.
    expect(gSumB / gCount).toBeGreaterThan(20);

    // 3. Blocked red ghost directly overlapping identical occupied solid stone wall
    pass.setBuildingBatch(
      buildBuildingBatchFromItems('ghost-blocked-occupied', [
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 108,
          u: 0,
          h: 1.2,
          yawRad: 0,
          scale: 1.4,
          preview: BUILDING_PREVIEW_NONE,
        },
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 108,
          u: 0,
          h: 1.2,
          yawRad: 0,
          scale: 1.4,
          preview: BUILDING_PREVIEW_BLOCKED,
        },
      ]),
    );
    const blockedShot = await captureFrame(r);
    expect(diffPixels(solidShot.rgba, blockedShot.rgba)).toBeGreaterThan(100);
    let bSumR = 0;
    let bSumG = 0;
    for (let i = 0; i < blockedShot.rgba.length; i += 4) {
      const d =
        Math.abs((blockedShot.rgba[i] ?? 0) - (solidShot.rgba[i] ?? 0)) +
        Math.abs((blockedShot.rgba[i + 1] ?? 0) - (solidShot.rgba[i + 1] ?? 0)) +
        Math.abs((blockedShot.rgba[i + 2] ?? 0) - (solidShot.rgba[i + 2] ?? 0));
      if (d > 6) {
        bSumR += blockedShot.rgba[i] ?? 0;
        bSumG += blockedShot.rgba[i + 1] ?? 0;
      }
    }
    expect(bSumR).toBeGreaterThan(bSumG);

    // 4. Ghost behind a larger closer opaque stone wall is cleanly occluded by depth
    pass.setBuildingBatch(
      buildBuildingBatchFromItems('ghost-occluded-only-front', [
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 106,
          u: 0,
          h: 1.2,
          yawRad: 0,
          scale: 1.8,
          preview: BUILDING_PREVIEW_NONE,
        },
      ]),
    );
    const frontOnly = await captureFrame(r);
    pass.setBuildingBatch(
      buildBuildingBatchFromItems('ghost-occluded-with-back', [
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 106,
          u: 0,
          h: 1.2,
          yawRad: 0,
          scale: 1.8,
          preview: BUILDING_PREVIEW_NONE,
        },
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 112,
          u: 0,
          h: 1.2,
          yawRad: 0,
          scale: 0.7,
          preview: BUILDING_PREVIEW_VALID,
        },
      ]),
    );
    const frontPlusHiddenGhost = await captureFrame(r);
    expect(diffPixels(frontOnly.rgba, frontPlusHiddenGhost.rgba)).toBe(0);

    // 5. Newly placed confirmation pulse alters placed part shading cleanly
    pass.setBuildingBatch(
      buildBuildingBatchFromItems('placed-pulse', [
        {
          kind: 'stone-wall',
          ts0: 0,
          s: 108,
          u: 0,
          h: 1.2,
          yawRad: 0,
          scale: 1.4,
          preview: BUILDING_PREVIEW_PLACED,
        },
      ]),
    );
    const pulsedShot = await captureFrame(r);
    expect(diffPixels(solidShot.rgba, pulsedShot.rgba)).toBeGreaterThan(80);
  });
});
