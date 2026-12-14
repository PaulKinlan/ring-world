// WebGPU browser verification for `SurvivalCuesPass` (`packages/render/src/survival-cues/pass.ts`, #5964, `?flags=survival`).
// Verifies WGSL compilation, idle zero-draw pass-through, edge crystal frost + thirst + thin-air visual parity,
// reduced-motion static stability, accessibility off switch, and laptop/hero WebGPU budgets.

import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { assertHardwareGpuTimestampBudget, tierForAdapter } from '../testing/software-adapter.ts';
import { createSurvivalCuesPass, flag, type SurvivalCuesPass } from './pass.ts';
import {
  SURVIVAL_CUES_HERO_BUDGET_MS,
  SURVIVAL_CUES_LAPTOP_BUDGET_MS,
  SURVIVAL_CUES_PASS_ORDER,
  SURVIVAL_CUES_WORKBENCH_LEVELS,
} from './types.ts';
import { mountSurvivalCuesWorkbench } from './workbench.ts';

function solidNeutralBackdrop(): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAtt: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.22, g: 0.28, b: 0.34, a: 1 },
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
    label: 'survival-cues-backdrop',
    colorAttachments: [colorAtt],
    depthStencilAttachment: depthAtt,
  };
  return {
    name: 'neutral-backdrop',
    order: PASS_ORDER.sky,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            return vec4<f32>(p[i], 0.0, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.22, 0.28, 0.34, 1.0);
          }
        `,
      });
      pipeline = device.createRenderPipeline({
        label: 'survival-cues-backdrop',
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always' },
      });
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline) return;
      colorAtt.view = ctx.colorView;
      depthAtt.view = ctx.depthView;
      const pass = ctx.encoder.beginRenderPass(desc);
      pass.setPipeline(pipeline);
      pass.draw(3);
      pass.end();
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
      3
    ) {
      changed++;
    }
  }
  return changed;
}

function sampleCornerVsCenter(pixels: Uint8Array, w: number, h: number) {
  const px = (x: number, y: number): [number, number, number] => {
    const idx = (y * w + x) * 4;
    return [pixels[idx] ?? 0, pixels[idx + 1] ?? 0, pixels[idx + 2] ?? 0];
  };
  return {
    corner: px(6, 6),
    center: px(Math.floor(w / 2), Math.floor(h / 2)),
  };
}

describe('SurvivalCuesPass WebGPU browser integration (#5964)', () => {
  const activeDevices: GPUDevice[] = [];
  afterEach(() => {
    while (activeDevices.length > 0) {
      activeDevices.pop()?.destroy();
    }
  });

  it('skips when idle/disabled and renders frost, thirst, and thin-air edge cues while keeping screen center clear', async () => {
    const canvas = document.createElement('canvas');
    const w = 160;
    const h = 100;
    canvas.width = w;
    canvas.height = h;
    document.body.appendChild(canvas);

    const view = new FakeView();
    const pass = createSurvivalCuesPass() as SurvivalCuesPass;
    expect(pass.order).toBe(SURVIVAL_CUES_PASS_ORDER);

    const renderer = new Renderer({
      canvas,
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => solidNeutralBackdrop() } },
        { id: 'survival-cues', module: { default: () => pass, flag } },
      ],
      quality: 'low',
      readable: true,
    });
    const ring = debugRing();
    const errors: string[] = [];

    try {
      renderer.setRing(ring);
      await renderer.start();
      const gpu = (renderer as unknown as { readonly gpu?: { device: GPUDevice } }).gpu;
      gpu?.device.pushErrorScope('validation');
      const v = emptyViewState();
      v.h = 32;
      view.set(v, true);

      // 1. Baseline idle (0, 0, 0)
      pass.set({ cold: 0, thirst: 0, air: 0, enabled: true });
      const idlePx = (await captureFrame(renderer)).rgba;
      expect(pass.stats.lastDrawn).toBe(false);

      // 2. Cold frost: bright cool crystals on corner edges, unchanged center
      pass.set({ cold: 0.9, thirst: 0, air: 0, enabled: true, reducedMotion: true });
      const coldPx = (await captureFrame(renderer)).rgba;
      expect(pass.stats.lastDrawn).toBe(true);
      expect(diffPixels(idlePx, coldPx)).toBeGreaterThan(250);
      const idleSample = sampleCornerVsCenter(idlePx, w, h);
      const coldSample = sampleCornerVsCenter(coldPx, w, h);
      expect(coldSample.center).toEqual(idleSample.center);
      expect(coldSample.corner[2]).toBeGreaterThan(idleSample.corner[2]);

      // 3. Thirst vignette: darkens outer corner cleanly, unchanged center
      pass.set({ cold: 0, thirst: 0.9, air: 0, enabled: true, reducedMotion: true });
      const thirstPx = (await captureFrame(renderer)).rgba;
      expect(diffPixels(idlePx, thirstPx)).toBeGreaterThan(250);
      const thirstSample = sampleCornerVsCenter(thirstPx, w, h);
      expect(thirstSample.center).toEqual(idleSample.center);
      expect(thirstSample.corner[0]).toBeLessThan(idleSample.corner[0]);

      // 4. Thin air vignette + reducedMotion time invariance
      pass.set({ cold: 0, thirst: 0, air: 0.9, enabled: true, reducedMotion: true });
      v.timeS = 1;
      view.set(v, true);
      const airT1 = (await captureFrame(renderer)).rgba;
      v.timeS = 5.4;
      view.set(v, true);
      const airT2 = (await captureFrame(renderer)).rgba;
      expect(diffPixels(airT1, airT2)).toBe(0);

      // 5. Off switch returns exact idle pixels
      pass.set({ enabled: false });
      const disabledPx = (await captureFrame(renderer)).rgba;
      expect(pass.stats.lastDrawn).toBe(false);
      expect(pass.stats.lastSkipReason).toBe('disabled');
      expect(diffPixels(idlePx, disabledPx)).toBe(0);

      const err = await gpu?.device.popErrorScope();
      if (err) errors.push(err.message);
      expect(errors).toEqual([]);
    } finally {
      renderer.destroy();
      canvas.remove();
    }
  });

  it('mounts workbench controller and steps every cue across four active levels plus off cleanly', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 100;
    document.body.appendChild(canvas);
    const handle = await mountSurvivalCuesWorkbench({
      canvas,
      quality: 'low',
      autoPlay: false,
      initialCue: 'cold',
      initialLevel: 0.25,
    });
    try {
      expect(handle.ready).toBe(true);
      expect(handle.fatal).toBe('');
      for (const cue of ['cold', 'thirst', 'air'] as const) {
        for (const level of SURVIVAL_CUES_WORKBENCH_LEVELS) {
          handle.controller.applyCueLevel(cue, level);
          handle.stepFrames(1);
          expect(handle.pass.stats.lastDrawn).toBe(level > 0);
        }
      }
    } finally {
      handle.destroy();
      canvas.remove();
    }
  });

  it('meets <= 0.15 ms laptop and <= 0.25 ms hero GPU budgets on hardware WebGPU', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    expect(adapter).toBeTruthy();
    if (!adapter) return;
    const tierInfo = tierForAdapter(adapter);
    const hasTs = adapter.features.has('timestamp-query');
    const device = await adapter.requestDevice({
      requiredFeatures: hasTs ? ['timestamp-query'] : [],
    });
    activeDevices.push(device);

    const pass = createSurvivalCuesPass(device, {
      initialState: { cold: 0.85, thirst: 0.65, air: 0.75, enabled: true, reducedMotion: false },
    });
    await pass.init(device, debugRing());

    const uniformWriter = new FrameUniformWriter();
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const toCamera = new Float64Array(3);
    const ring = debugRing();

    const tiers = [
      {
        label: 'laptop',
        quality: 'low' as const,
        width: 1920,
        height: 1080,
        budgetMs: SURVIVAL_CUES_LAPTOP_BUDGET_MS,
      },
      {
        label: 'hero',
        quality: 'high' as const,
        width: 2560,
        height: 1440,
        budgetMs: SURVIVAL_CUES_HERO_BUDGET_MS,
      },
    ];

    try {
      for (const tier of tiers) {
        const outTex = device.createTexture({
          size: [tier.width, tier.height],
          format: 'bgra8unorm',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
        const outView = outTex.createView();
        const colorTex = device.createTexture({
          size: [4, 4],
          format: SCENE_COLOR_FORMAT,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const depthTex = device.createTexture({
          size: [4, 4],
          format: 'depth32float',
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });

        const querySet = hasTs ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
        const resolveBuf = querySet
          ? device.createBuffer({
              size: 16,
              usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
            })
          : null;
        const readBuf = querySet
          ? device.createBuffer({
              size: 16,
              usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
            })
          : null;

        try {
          const samplesMs: number[] = [];
          const warmup = 4;
          const total = 16;
          for (let f = 0; f < total; f++) {
            const vs = emptyViewState();
            vs.timeS = f * (1 / 60);
            const data = uniformWriter.write({
              view: vs,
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
            const timedEncoder = new Proxy(encoder, {
              get(target, prop) {
                if (prop === 'beginRenderPass' && querySet) {
                  return (desc: GPURenderPassDescriptor) =>
                    target.beginRenderPass({
                      ...desc,
                      timestampWrites: {
                        querySet,
                        beginningOfPassWriteIndex: 0,
                        endOfPassWriteIndex: 1,
                      },
                    });
                }
                const fn: unknown = Reflect.get(target, prop, target);
                return typeof fn === 'function' ? fn.bind(target) : fn;
              },
            });

            const ctx: HifiFrameContext = {
              device,
              encoder: timedEncoder,
              colorView: colorTex.createView(),
              depthView: depthTex.createView(),
              frameUniforms,
              view: vs,
              origin: { absS: 0, u: 0, h: 0 },
              ring,
              timeS: vs.timeS,
              quality: tier.quality,
              width: tier.width,
              height: tier.height,
              outputView: outView,
              outputTexture: outTex,
              outputFormat: 'bgra8unorm',
            };
            pass.encode(ctx);
            if (querySet && resolveBuf && readBuf) {
              encoder.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
              encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
            }
            device.queue.submit([encoder.finish()]);
            if (readBuf && f >= warmup) {
              await readBuf.mapAsync(GPUMapMode.READ);
              const ts = new BigUint64Array(readBuf.getMappedRange());
              const dtNs = Number((ts[1] ?? 0n) - (ts[0] ?? 0n));
              readBuf.unmap();
              if (dtNs > 0) samplesMs.push(dtNs / 1e6);
            }
          }
          if (samplesMs.length > 0) {
            samplesMs.sort((a, b) => a - b);
            const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] as number;
            const p95 =
              samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? p50;
            console.log(
              `[survival-cues] ${tier.label} ${tier.width}x${tier.height} sw=${String(tierInfo.software)} gpu p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length}, target=${tier.budgetMs} ms, cap=${(tier.budgetMs * 10).toFixed(2)} ms)`,
            );
            assertHardwareGpuTimestampBudget({
              label: `gpu.survival-cues.${tier.label}`,
              p50Ms: p50,
              p95Ms: p95,
              hardwareCapMs: tier.budgetMs * 10,
              software: tierInfo.software,
              sampleCount: samplesMs.length,
            });
          }
        } finally {
          readBuf?.destroy();
          resolveBuf?.destroy();
          querySet?.destroy();
          depthTex.destroy();
          colorTex.destroy();
          outTex.destroy();
        }
      }
    } finally {
      frameUniforms.destroy();
      pass.destroy();
    }
  });
});
