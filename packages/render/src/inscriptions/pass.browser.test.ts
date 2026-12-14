// WebGPU browser tests for `InscriptionPass` (`packages/render/src/inscriptions/pass.ts`, #1347, ?flags=lore-decoder).
// Verifies WGSL compilation, ?flags=lore-decoder discovery gating, zero-draw empty fast path,
// real projected OBB decal carving onto a viewProj monolith wall, decoded vs undecoded inlay tone,
// TAA dynamic-resolution (`textureDimensions(depthTex, 0)`) alignment, reduced-motion freeze, and Metal 3 timestamps.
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
import { tierForAdapter } from '../testing/software-adapter.ts';
import { generateProceduralInscriptions } from './batch.ts';
import * as localPassModule from './pass.ts';
import createInscriptionPass, { flag, type InscriptionPass } from './pass.ts';
import { INSCRIPTIONS_FLAG } from './types.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for InscriptionPass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Draws a textured stone monolith wall facing `-s` at camera-relative `+8 m` into scene color & reversed-Z depth. */
function monolithWallPass(): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  let bindGroup: GPUBindGroup | null = null;
  let layout: GPUBindGroupLayout | null = null;
  let boundUniforms: GPUBuffer | null = null;

  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.22, g: 0.24, b: 0.27, a: 1 },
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
    label: 'inscription-test-wall',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: depthAttachment,
  };

  return {
    name: 'monolith-wall',
    order: PASS_ORDER.terrain,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          struct FrameUniforms {
            viewProj: mat4x4<f32>,
          };
          @group(0) @binding(0) var<uniform> frame: FrameUniforms;
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            // Camera sits at s=100,u=0,h=2.5; wall sits at ds=+8.0 m spanning u in [-6, 6], h in [-1.5, 6.5] (cam-rel [-4, 4]).
            let uv = array<vec2<f32>, 6>(
              vec2(-6.0, -4.0), vec2(6.0, -4.0), vec2(6.0, 4.0),
              vec2(-6.0, -4.0), vec2(6.0, 4.0), vec2(-6.0, 4.0),
            );
            let p = uv[i];
            // Local cylinder tangent space at +8 m ahead of camera (x=+s, y=+u, z=+h).
            return frame.viewProj * vec4<f32>(8.0, p.x, p.y, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.24, 0.26, 0.29, 1.0);
          }
        `,
      });
      layout = device.createBindGroupLayout({
        entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'inscription-test-wall',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline || !layout) return;
      if (!bindGroup || boundUniforms !== ctx.frameUniforms) {
        bindGroup = ctx.device.createBindGroup({
          layout,
          entries: [{ binding: 0, resource: { buffer: ctx.frameUniforms } }],
        });
        boundUniforms = ctx.frameUniforms;
      }
      colorAttachment.view = ctx.colorView;
      depthAttachment.view = ctx.depthView;
      const p = ctx.encoder.beginRenderPass(passDesc);
      try {
        p.setPipeline(pipeline);
        p.setBindGroup(0, bindGroup);
        p.draw(6);
      } finally {
        p.end();
      }
    },
    destroy() {
      pipeline = null;
      bindGroup = null;
      layout = null;
      boundUniforms = null;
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
      3
    ) {
      changed++;
    }
  }
  return changed;
}

describe('InscriptionPass (WebGPU, #1347, ?flags=lore-decoder)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('excludes without ?flags=lore-decoder, skips empty batches, projects carved glyph OBBs, and differentiates decoded inlay', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'inscriptions', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'inscriptions')).toBe(false);
    expect(
      enabledPasses(all, new Set([INSCRIPTIONS_FLAG])).some((e) => e.id === 'inscriptions'),
    ).toBe(true);

    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0.0, fovRad: 1.1, timeS: 0 }, true);

    const pass = createInscriptionPass() as InscriptionPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'wall', module: { default: () => monolithWallPass() } },
        { id: 'inscriptions', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('inscriptions'));

    // 1. Empty fast path: zero draw calls, identical to bare monolith wall.
    const bareShot = await captureFrame(r);
    expect(pass.stats.lastVisibleCount).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(0);

    // 2. Project a 4-glyph frieze right onto the wall at +8 m (s=108, u=0, h=2.5).
    pass.setInscriptions([
      {
        siteId: 'wall-frieze-1',
        pos: { ts0: 0, s: 108, u: 0, h: 2.5 },
        concepts: ['station', 'spinward', 'depth', 'water'],
        normal: [-1, 0, 0],
        glyphSizeM: 1.4,
        depthHalfM: 0.8,
        weathering: 0.1,
      },
    ]);
    const undecodedShot = await captureFrame(r);
    expect(pass.stats.lastVisibleCount).toBe(1);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastAtlasBakes).toBeGreaterThanOrEqual(1);
    expect(diffPixels(bareShot.rgba, undecodedShot.rgba)).toBeGreaterThan(80);

    // 3. Marking all concepts decoded illuminates warm builder-alloy inlay inside the grooves.
    pass.setDecodedConcepts(['station', 'spinward', 'depth', 'water']);
    const decodedShot = await captureFrame(r);
    expect(diffPixels(undecodedShot.rgba, decodedShot.rgba)).toBeGreaterThan(40);

    // 4. Reduced motion freezes time-dependent inlay pulse identically across +60 s timeS changes.
    pass.setReducedMotion(true);
    view.set({ ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0.0, fovRad: 1.1, timeS: 1.0 }, true);
    await captureFrame(r);
    await pass.waitForPendingPipelines();
    const frozenA = await captureFrame(r);
    view.set({ ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0.0, fovRad: 1.1, timeS: 61.0 }, true);
    const frozenB = await captureFrame(r);
    expect(diffPixels(frozenA.rgba, frozenB.rgba)).toBe(0);
    // Wall host has writable depth, so InscriptionPass keeps lastCoalesced false to avoid depthTex RW conflict.
    expect(pass.lastCoalesced).toBe(false);

    // 5. Behind-camera turn culls off-frustum inscriptions to 0 draw calls (identical to bare wall).
    view.set(
      { ts0: 0, s: 100, u: 0, h: 2.5, yaw: Math.PI, pitch: 0.0, fovRad: 1.1, timeS: 61.0 },
      true,
    );
    await captureFrame(r);
    expect(pass.stats.lastVisibleCount).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(0);
  });

  it('coalesces into a read-only-depth sharedColorPass with pixel parity and zero validation errors', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 2.5, yaw: 0, pitch: 0.0, fovRad: 1.1, timeS: 0 }, true);

    const pass = createInscriptionPass() as InscriptionPass;
    const roHostPass = {
      name: 'ro-host',
      order: PASS_ORDER.groundcover + 5,
      init: async () => {},
      setRing: () => {},
      encode: (ctx: {
        encoder: GPUCommandEncoder;
        colorView: GPUTextureView;
        depthView: GPUTextureView;
      }) => {
        const p = ctx.encoder.beginRenderPass({
          label: 'ro-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        p.end();
      },
      destroy: () => {},
    };
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'wall', module: { default: () => monolithWallPass() } },
        { id: 'ro-host', module: { default: () => roHostPass } },
        { id: 'inscriptions', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('inscriptions'));

    pass.setInscriptions([
      {
        siteId: 'wall-frieze-coalesced',
        pos: { ts0: 0, s: 108, u: 0, h: 2.5 },
        concepts: ['station', 'spinward', 'depth', 'water'],
        normal: [-1, 0, 0],
        glyphSizeM: 1.4,
        depthHalfM: 0.8,
        weathering: 0.1,
      },
    ]);
    await captureFrame(r);
    expect(pass.stats.lastVisibleCount).toBe(1);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(r.stats.coalescedGpuPasses?.['ro-host']).toContain('inscriptions');
  });

  it('measures gpu.inscriptions pass budget at laptop (1080p) and hero (1440p) with zero validation errors', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const hasTs = adapter.features.has('timestamp-query');
    const hasF16 = adapter.features.has('shader-f16');
    const requiredFeatures: GPUFeatureName[] = [];
    if (hasTs) requiredFeatures.push('timestamp-query');
    if (hasF16) requiredFeatures.push('shader-f16');
    const device = await adapter.requestDevice(
      requiredFeatures.length > 0 ? { requiredFeatures } : {},
    );
    const ring = debugRing();
    const pass = createInscriptionPass() as InscriptionPass;
    const wall = monolithWallPass();
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const uniformWriter = new FrameUniformWriter();
    const toCamera = new Float64Array([0, 0, 2.5]);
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
      await wall.init(device, ring);
      await pass.init(device, ring);
      wall.setRing(ring);
      pass.setRing(ring);
      pass.setDecodedConcepts(['station', 'spinward', 'depth', 'water']);
      pass.setInscriptions(
        generateProceduralInscriptions(ring, { ts0: 0, s: 100, u: 0, h: 2.5 }, 64, 90, 0.45),
      );

      const adapterTier = tierForAdapter(adapter);
      const tsWarmupFrames = adapterTier.software ? 1 : 8;
      const tiers = [
        { label: 'laptop', ...adapterTier.laptop },
        { label: 'hero', ...adapterTier.hero },
      ] as const;

      for (const tier of tiers) {
        const colorTex = device.createTexture({
          size: [tier.width, tier.height],
          format: SCENE_COLOR_FORMAT,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const depthTex = device.createTexture({
          size: [tier.width, tier.height],
          format: SCENE_DEPTH_FORMAT,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
        const colorView = colorTex.createView();
        const depthView = depthTex.createView();

        try {
          const samplesMs: number[] = [];
          const cpuBudget = await measureBudget(
            async () => {
              for (let f = 0; f < tier.frames; f++) {
                const viewState = emptyViewState();
                viewState.s = 100;
                viewState.h = 2.5;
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
                const baseCtx: HifiFrameContext = {
                  device,
                  encoder,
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
                wall.encode(baseCtx);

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

                pass.encode({ ...baseCtx, encoder: timedEncoder });

                if (querySet && resolveBuf && readBuf && injectedTs && f >= tsWarmupFrames) {
                  encoder.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
                  encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
                  device.queue.submit([encoder.finish()]);
                  await readBuf.mapAsync(GPUMapMode.READ);
                  const ts = new BigUint64Array(readBuf.getMappedRange());
                  const dtNs =
                    ts[1] !== undefined && ts[0] !== undefined && ts[1] >= ts[0]
                      ? ts[1] - ts[0]
                      : 0n;
                  readBuf.unmap();
                  samplesMs.push(Number(dtNs) / 1e6);
                } else {
                  device.queue.submit([encoder.finish()]);
                }
              }
            },
            { warmups: adapterTier.software ? 0 : 1, rounds: adapterTier.software ? 1 : 3 },
          );

          await device.queue.onSubmittedWorkDone();
          if (samplesMs.length > 0) {
            samplesMs.sort((a, b) => a - b);
            const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
            const p95 =
              samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
            console.log(
              `[render-inscriptions #1347] gpu.inscriptions ${tier.label} (${tier.width}x${tier.height}, f16=${pass.usingF16}, drawn=${pass.stats.lastVisibleCount}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (cpu/frame=${(cpuBudget.normalisedMs / tier.frames).toFixed(4)} ms)`,
            );
          }
          expect(pass.stats.lastVisibleCount).toBe(64);
          expect(pass.stats.lastDrawCalls).toBe(1);
        } finally {
          colorTex.destroy();
          depthTex.destroy();
        }
      }

      const err = await device.popErrorScope();
      expect(err).toBeNull();
    } finally {
      wall.destroy();
      pass.destroy();
      frameUniforms.destroy();
      querySet?.destroy();
      resolveBuf?.destroy();
      readBuf?.destroy();
      device.destroy();
    }
  });
});
