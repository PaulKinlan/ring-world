// WebGPU regression test for #455: DebugGridPass must execute before PASS_ORDER.resolve (800)
// and PASS_ORDER.post (850) so its HDR output in ctx.colorView is captured by TAA resolve
// and presented by post-processing instead of disappearing when M1.5 resolve/post are active.
import { type FrameContext, PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import debugGridFactory, { flag as debugGridFlag } from './pass.ts';
import { debugRing } from './ring.ts';

const W = 64;
const H = 64;

const made: Renderer[] = [];
afterEach(() => {
  for (const r of made.splice(0)) r.destroy();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = performance.now() + ms;
  while (!cond()) {
    if (performance.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((res) => setTimeout(res, 10));
  }
}

describe('DebugGridPass with M1.5 resolve/post passes (#455)', () => {
  it('draws HDR pixels into ctx.colorView before PASS_ORDER.resolve (800) snapshots it', async (t) => {
    if (!(await hasWebGpu())) return t.skip();

    const executed: string[] = [];
    let resolvePassRef:
      | (RenderPass & {
          readPixel(x: number, y: number): Promise<[number, number, number, number]>;
        })
      | null = null;

    // Stand-in for M1.5 ResolvePass (order 800): copies ctx.colorView into an rgba8unorm
    // staging texture (via a simple blit shader) at order 800 to simulate TAA snapshotting
    // the scene HDR colour before post (order 850) presents it.
    const resolveEntry: PassEntry = {
      id: 'mock-resolve',
      module: {
        default: () => {
          let dev: GPUDevice | null = null;
          let pipeline: GPURenderPipeline | null = null;
          let layout: GPUBindGroupLayout | null = null;
          let snapshotTex: GPUTexture | null = null;
          let snapshotView: GPUTextureView | null = null;
          const pass: RenderPass & {
            readPixel(x: number, y: number): Promise<[number, number, number, number]>;
          } = {
            name: 'mock-resolve',
            order: PASS_ORDER.resolve,
            async init(device) {
              dev = device;
              layout = device.createBindGroupLayout({
                entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} }],
              });
              const module = device.createShaderModule({
                code: /* wgsl */ `
                  @group(0) @binding(0) var src: texture_2d<f32>;
                  @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
                    let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
                    return vec4<f32>(p, 0.0, 1.0);
                  }
                  @fragment fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
                    return textureLoad(src, vec2<i32>(pos.xy), 0);
                  }
                `,
              });
              pipeline = await device.createRenderPipelineAsync({
                layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
                vertex: { module, entryPoint: 'vs' },
                fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
              });
              snapshotTex = device.createTexture({
                size: [W, H],
                format: 'rgba8unorm',
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
              });
              snapshotView = snapshotTex.createView();
            },
            setRing() {},
            encode(ctx: FrameContext) {
              executed.push('resolve');
              if (!dev || !pipeline || !layout || !snapshotView) return;
              const bg = dev.createBindGroup({
                layout,
                entries: [{ binding: 0, resource: ctx.colorView }],
              });
              const rp = ctx.encoder.beginRenderPass({
                colorAttachments: [
                  {
                    view: snapshotView,
                    clearValue: { r: 0, g: 0, b: 0, a: 1 },
                    loadOp: 'clear',
                    storeOp: 'store',
                  },
                ],
              });
              rp.setPipeline(pipeline);
              rp.setBindGroup(0, bg);
              rp.draw(3);
              rp.end();
            },
            async readPixel(x: number, y: number) {
              if (!dev || !snapshotTex) throw new Error('uninitialized');
              const bpr = 256; // aligned to 256 bytes for 64 * 4 = 256
              const buf = dev.createBuffer({
                size: bpr * H,
                usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
              });
              const enc = dev.createCommandEncoder();
              enc.copyTextureToBuffer({ texture: snapshotTex }, { buffer: buf, bytesPerRow: bpr }, [
                W,
                H,
              ]);
              dev.queue.submit([enc.finish()]);
              await buf.mapAsync(GPUMapMode.READ);
              const bytes = new Uint8Array(buf.getMappedRange());
              const off = y * bpr + x * 4;
              const rgba: [number, number, number, number] = [
                bytes[off] ?? 0,
                bytes[off + 1] ?? 0,
                bytes[off + 2] ?? 0,
                bytes[off + 3] ?? 0,
              ];
              buf.unmap();
              buf.destroy();
              return rgba;
            },
            destroy() {
              snapshotTex?.destroy();
              snapshotTex = null;
              snapshotView = null;
            },
          };
          resolvePassRef = pass;
          return pass;
        },
      },
    };

    const postEntry: PassEntry = {
      id: 'mock-post',
      module: {
        default: () => ({
          name: 'mock-post',
          order: PASS_ORDER.post,
          async init() {},
          setRing() {},
          encode() {
            executed.push('post');
          },
          destroy() {},
        }),
      },
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 3, u: 2, h: 10, yaw: 0.3, pitch: -0.35, fovRad: 1.2 }, true);
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([debugGridFlag]),
      quality: 'low',
      passes: [
        { id: 'debug', module: { default: debugGridFactory, flag: debugGridFlag } },
        resolveEntry,
        postEntry,
      ],
      view,
      input: null,
    });
    made.push(r);
    await r.start();
    r.setRing(debugRing());
    await waitFor(
      () =>
        r.stats.passes.includes('debug') &&
        r.stats.passes.includes('mock-resolve') &&
        r.stats.passes.includes('mock-post'),
    );

    // 1. Renderer sorts DebugGridPass strictly before resolve (800) and post (850).
    expect(r.stats.passes).toEqual(['debug', 'mock-resolve', 'mock-post']);

    // 2. When resolve snapshots ctx.colorView at order 800, sky above the horizon is black
    //    while debug-grid ground pixels are already drawn (non-black); previously at order
    //    900 the ground pixels were still [0, 0, 0] at resolve time.
    r.frame();
    expect(executed).toEqual(['resolve', 'post']);
    const ref = resolvePassRef as unknown as {
      readPixel(x: number, y: number): Promise<[number, number, number, number]>;
    };
    const [sr, sg, sb] = await ref.readPixel(W / 2, 2);
    expect([sr, sg, sb]).toEqual([0, 0, 0]);
    const [cr, cg, cb] = await ref.readPixel(W / 2, H - 3);
    expect(cr + cg + cb).toBeGreaterThan(0);
  });
});
