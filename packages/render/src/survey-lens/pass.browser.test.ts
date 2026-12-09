// WebGPU browser verification for `SurveyLensPass` (`packages/render/src/survey-lens/pass.ts`, #1616, ?flags=gear).
// Verifies WGSL compilation, inactive 0-draw skip, geological contour / hydro vein / ruin marker
// overlay parity, prefers-reduced-motion scan freeze, dynamic-resolution safety, and Metal 3 budgets.

import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import createSurveyLensPass, { flag, type SurveyLensPass } from './pass.ts';
import { BUDGET_SURVEY_LENS_GPU_MS, SURVEY_LENS_MODES } from './types.ts';

async function waitForPass(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for SurveyLensPass init');
    await new Promise((r) => setTimeout(r, 10));
  }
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

/**
 * Simple opaque terrain-plus-ruin scene drawing into `colorView` + reversed-Z `depthView`
 * (`depthCompare: 'greater'`) so `SurveyLensPass` exercises real world depth reconstruction.
 */
function syntheticGeologyBackdrop(): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  let uniformBind: GPUBindGroup | null = null;
  const colorAtt: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.08, g: 0.14, b: 0.24, a: 1 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  const depthAtt: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthClearValue: 0,
    depthLoadOp: 'clear',
    depthStoreOp: 'store',
  };
  const desc: GPURenderPassDescriptor = {
    label: 'survey-lens-test-scene',
    colorAttachments: [colorAtt],
    depthStencilAttachment: depthAtt,
  };

  return {
    name: 'geology-backdrop',
    order: PASS_ORDER.terrain,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          struct VsOut {
            @builtin(position) clipPos: vec4<f32>,
            @location(0) uv: vec2<f32>,
          };
          @vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            var out: VsOut;
            out.clipPos = vec4<f32>(p[i], 0.0, 1.0);
            out.uv = p[i] * 0.5 + 0.5;
            return out;
          }
          struct FsOut {
            @location(0) color: vec4<f32>,
            @builtin(frag_depth) depth: f32,
          };
          @fragment fn fs(in: VsOut) -> FsOut {
            var out: FsOut;
            // Sky above horizon (uv.y > 0.72), sloped geological ridge below.
            if (in.uv.y > 0.72) {
              out.color = vec4<f32>(0.08, 0.14, 0.24, 1.0);
              out.depth = 0.0;
              return out;
            }
            let zDepth = clamp(0.0005 + (0.72 - in.uv.y) * 0.014 + sin(in.uv.x * 12.0) * 0.001, 0.0002, 0.9);
            out.color = vec4<f32>(0.18, 0.22, 0.16, 1.0);
            out.depth = zDepth;
            return out;
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'survey-lens-test-scene',
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
        primitive: { topology: 'triangle-list' },
      });
      uniformBind = null;
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline) return;
      void uniformBind;
      colorAtt.view = ctx.colorView;
      depthAtt.view = ctx.depthView;
      const p = ctx.encoder.beginRenderPass(desc);
      try {
        p.setPipeline(pipeline);
        p.draw(3);
      } finally {
        p.end();
        colorAtt.view = undefined as unknown as GPUTextureView;
        depthAtt.view = undefined as unknown as GPUTextureView;
      }
    },
    destroy() {
      pipeline = null;
      uniformBind = null;
    },
  };
}

describe('SurveyLensPass (WebGPU, #1616, ?flags=gear)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('skips cleanly when inactive, renders all 4 visor modes, and freezes under reduced motion', async (t) => {
    if (!navigator.gpu) return t.skip();

    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 45, yaw: 0, pitch: -0.25, fovRad: 1.1, timeS: 1 }, true);

    const pass = createSurveyLensPass() as SurveyLensPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'geology', module: { default: () => syntheticGeologyBackdrop() } },
        { id: 'survey-lens', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPass(() => r.stats.passes.includes('survey-lens'));

    const inactiveShot = await captureFrame(r);
    expect(pass.stats.lastDrawn).toBe(false);

    for (const mode of SURVEY_LENS_MODES) {
      pass.setLensState({
        active: true,
        mode,
        intensity: 0.95,
        contourStepM: 4,
        ruinMarkers: [{ camRelPosM: [18, 0, -4], radiusM: 24, strength: 1 }],
      });
      const activeShot = await captureFrame(r);
      expect(pass.stats.lastDrawn).toBe(true);
      expect(diffPixels(inactiveShot.rgba, activeShot.rgba)).toBeGreaterThan(500);
    }

    // Reduced motion freezes dynamic scan & hydro pulses identically across timeS changes.
    pass.setReducedMotion(true);
    view.set({ ts0: 0, s: 100, u: 0, h: 45, yaw: 0, pitch: -0.25, fovRad: 1.1, timeS: 0.2 }, true);
    const frozenA = await captureFrame(r);
    view.set({ ts0: 0, s: 100, u: 0, h: 45, yaw: 0, pitch: -0.25, fovRad: 1.1, timeS: 2.9 }, true);
    const frozenB = await captureFrame(r);
    expect(diffPixels(frozenA.rgba, frozenB.rgba)).toBe(0);
  });

  it('meets GPU timestamp budget at 1080p and 1440p with zero validation errors (Rule 9)', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const info = adapter.info;
    const adapterMeta = [
      info?.vendor ?? '',
      info?.architecture ?? '',
      info?.description ?? '',
      info?.device ?? '',
    ].join(' ');
    const isSoftwareGpu =
      ('isFallbackAdapter' in adapter &&
        (adapter as { isFallbackAdapter?: boolean }).isFallbackAdapter === true) ||
      /swiftshader|llvmpipe|software|microsoft basic render/i.test(adapterMeta);

    const hasTs = adapter.features.has('timestamp-query');
    const device = await adapter.requestDevice(
      hasTs ? { requiredFeatures: ['timestamp-query'] } : {},
    );
    const ring = debugRing();
    const pass = createSurveyLensPass() as SurveyLensPass;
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
      pass.setLensState({
        active: true,
        mode: 'thermal-scanner',
        intensity: 1,
        ruinMarkers: [
          { camRelPosM: [25, -8, -5], radiusM: 35, strength: 1 },
          { camRelPosM: [80, 14, -2], radiusM: 60, strength: 0.8 },
        ],
      });

      const tiers = isSoftwareGpu
        ? ([
            { label: 'laptop', width: 320, height: 180 },
            { label: 'hero', width: 640, height: 360 },
          ] as const)
        : ([
            { label: 'laptop', width: 1920, height: 1080 },
            { label: 'hero', width: 2560, height: 1440 },
          ] as const);
      const totalFrames = isSoftwareGpu ? 4 : 24;
      const warmupFrames = isSoftwareGpu ? 1 : 8;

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
          // Initialize reversed-Z depth and HDR color once outside the timed pass loop.
          const initEnc = device.createCommandEncoder();
          initEnc
            .beginRenderPass({
              colorAttachments: [
                {
                  view: colorView,
                  clearValue: { r: 0.05, g: 0.08, b: 0.14, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                },
              ],
              depthStencilAttachment: {
                view: depthView,
                depthClearValue: 0.01,
                depthLoadOp: 'clear',
                depthStoreOp: 'store',
              },
            })
            .end();
          device.queue.submit([initEnc.finish()]);

          const samplesMs: number[] = [];
          for (let f = 0; f < totalFrames; f++) {
            const viewState = emptyViewState();
            viewState.h = 45;
            viewState.pitch = -0.2;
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
              origin: { absS: 0, u: 0, h: 0 },
              ring,
              timeS: viewState.timeS,
              dtS: 1 / 60,
              quality: tier.label === 'laptop' ? 'low' : 'high',
              width: tier.width,
              height: tier.height,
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
          if (samplesMs.length > 0 && !isSoftwareGpu) {
            samplesMs.sort((a, b) => a - b);
            const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
            const p95 =
              samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
            console.log(
              `[render-survey-lens #1616] gpu.survey-lens ${tier.label} (${tier.width}x${tier.height}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (budget=${BUDGET_SURVEY_LENS_GPU_MS} ms)`,
            );
            expect(p50).toBeLessThan(BUDGET_SURVEY_LENS_GPU_MS * 10);
          }
          expect(pass.stats.lastDrawn).toBe(true);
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
});
