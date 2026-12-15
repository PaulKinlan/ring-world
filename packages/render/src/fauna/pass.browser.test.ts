// WebGPU browser tests for `FaunaPass` (`packages/render/src/fauna/pass.ts`, #1304, ?flags=fauna).
// Verifies WGSL compilation, ?flags=fauna discovery gating, zero-draw empty fast path,
// coalesced sharedColorPass rendering across all 5 procedural body plans, vertex-animated
// locomotion vs prefers-reduced-motion gating, and @arcward/perfkit CPU encode budget.
import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { HIFI_FLAG, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { isSoftwareWebGpuAdapter, tierForAdapter } from '../testing/software-adapter.ts';
import { buildFaunaBatchFromItems, generateProceduralFaunaBatch } from './batch.ts';
import { createSampleMorphologyGenome } from './modular/sample-genomes.ts';
import * as localPassModule from './pass.ts';
import createFaunaPass, { type FaunaPass, flag } from './pass.ts';
import { FAUNA_FLAG } from './types.ts';

async function waitForPassInit(cond: () => boolean, ms = 20_000): Promise<void> {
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

    const all = [{ id: 'fauna', module: localPassModule }] satisfies PassEntry[];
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
    // 5 body draws (1 per plan) + 3 grounded contact-shadow draws (grazer, burrower, construct) = 8.
    expect(pass.stats.lastDrawCalls).toBe(8);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(diffPixels(emptyShot.rgba, frameT0.rgba)).toBeGreaterThan(150);

    // Contact shadows toggle cleanly and visibly darken the ground under grounded/hovering fauna.
    pass.setContactShadowsEnabled(false);
    const noShadowFrame = await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(5);
    expect(diffPixels(frameT0.rgba, noShadowFrame.rgba)).toBeGreaterThan(10);
    pass.setContactShadowsEnabled(true);

    // 3. Advancing time drives procedural WGSL vertex locomotion; reducedMotion freezes it identically.
    view.set(
      { ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: -0.06, fovRad: 1.1, timeS: 0.45 },
      true,
    );
    const frameT1 = await captureFrame(r);
    expect(diffPixels(frameT0.rgba, frameT1.rgba)).toBeGreaterThan(20);

    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    view.set({ ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: -0.06, fovRad: 1.1, timeS: 1.0 }, true);
    const frozenA = await captureFrame(r);
    view.set(
      { ts0: 0, s: 100, u: 0, h: 3.0, yaw: 0, pitch: -0.06, fovRad: 1.1, timeS: 31.0 },
      true,
    );
    const frozenB = await captureFrame(r);
    expect(diffPixels(frozenA.rgba, frozenB.rgba)).toBe(0);

    // 4. Crowd CPU encode budget check via @arcward/perfkit measureBudget (512 mixed fauna).
    const gpuAdapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    const softwareGpu = isSoftwareWebGpuAdapter(gpuAdapter);
    pass.setReducedMotion(false);
    pass.setFaunaBatch(
      generateProceduralFaunaBatch(ring, 'debug-ring', { ts0: 0, s: 100, u: 0, h: 2.5 }, 512, 240),
    );
    const budget = await measureBudget(() => {
      r.frame();
    });
    console.log(
      `[render-fauna #1304] 512 fauna render.frame CPU: ${budget.ms.toFixed(4)} ms normalised=${budget.normalisedMs.toFixed(4)} ms (factor=${budget.runnerFactor.toFixed(2)}, f16=${pass.usingF16}, software=${softwareGpu}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls})`,
    );
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(150);
    if (!softwareGpu) {
      expect(budget.normalisedMs).toBeLessThan(8.0);
    }
  });

  it('shares read-only opaque depth after prepass without losing animated or far bodies (#5715)', async (t) => {
    if (!navigator.gpu) return t.skip();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 3, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 0 }, true);
    const pass = createFaunaPass() as FaunaPass;
    const host: RenderPass = {
      name: 'opaque',
      order: PASS_ORDER.terrain,
      async init() {},
      setRing() {},
      destroy() {},
      encode(ctx) {
        ctx.encoder
          .beginRenderPass({
            colorAttachments: [{ view: ctx.colorView, loadOp: 'clear', storeOp: 'store' }],
            depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
          })
          .end();
      },
    };
    const errors: string[] = [];
    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      quality: 'high',
      flags: new Set([flag, HIFI_FLAG]),
      passes: [
        { id: 'prepass', module: { default: () => new PrepassPass(), flag: HIFI_FLAG } },
        { id: 'opaque', module: { default: () => host } },
        { id: 'fauna', module: { default: () => pass, flag } },
      ],
      onFatal: (message) => errors.push(message),
    });
    renderers.push(r);
    r.setRing(debugRing());
    await r.start();
    await waitForPassInit(
      () => r.stats.passes.includes('fauna') && r.stats.passes.includes('prepass'),
    );
    const empty = await captureFrame(r);
    pass.setFaunaBatch(
      buildFaunaBatchFromItems('debug-ring', [
        { bodyPlan: 'grazer', s: 110, u: -2, h: 2, yawRad: 1, speedMps: 3, bodyLengthM: 3 },
        { bodyPlan: 'glider', s: 210, u: 25, h: 3, yawRad: 1, speedMps: 3, bodyLengthM: 18 },
      ]),
    );
    pass.setReducedMotion(true);
    const shared = await captureFrame(r);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(3);
    expect(diffPixels(empty.rgba, shared.rgba)).toBeGreaterThan(100);
    pass.setIsolatedTiming(true);
    const standalone = await captureFrame(r);
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(diffPixels(shared.rgba, standalone.rgba)).toBeLessThan(10);
    expect(errors).toEqual([]);
  });

  it('measures standalone gpu.fauna pass time at laptop (1080p) and hero (1440p) with zero validation errors', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const hasTimestamps = adapter.features.has('timestamp-query');
    const requiredFeatures: GPUFeatureName[] = [];
    if (hasTimestamps) requiredFeatures.push('timestamp-query');
    if (adapter.features.has('shader-f16')) requiredFeatures.push('shader-f16');
    const device = await adapter.requestDevice(
      requiredFeatures.length > 0 ? { requiredFeatures } : {},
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
      expect(pass.usingF16).toBe(adapter.features.has('shader-f16'));
      pass.setRing(ring);

      const adapterTier = tierForAdapter(adapter);
      for (const tier of [
        {
          label: 'laptop',
          width: adapterTier.laptop.width,
          height: adapterTier.laptop.height,
          frames: adapterTier.software ? 6 : 24,
          count: 512,
        },
        {
          label: 'hero',
          width: adapterTier.hero.width,
          height: adapterTier.hero.height,
          frames: adapterTier.software ? 6 : 24,
          count: 1024,
        },
        {
          // Live sim capacity, all in front and within the two expensive LODs.
          label: 'laptop-dense',
          width: adapterTier.laptop.width,
          height: adapterTier.laptop.height,
          frames: adapterTier.software ? 1 : 24,
          count: 192,
        },
        {
          label: 'hero-dense',
          width: adapterTier.hero.width,
          height: adapterTier.hero.height,
          frames: adapterTier.software ? 1 : 24,
          count: 192,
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
          const dense = tier.label.endsWith('-dense');
          const batch = generateProceduralFaunaBatch(
            ring,
            'debug-ring',
            { ts0: 0, s: dense ? 130 : 100, u: 0, h: 2.5 },
            tier.count,
            dense ? 14 : 320,
          );
          if (dense) {
            // Exercise the same distance clock as a live herd on both tiers.
            const { phaseOffset, ...live } = batch;
            pass.setFaunaBatch({ ...live, gaitPhase: phaseOffset ?? new Float32Array(tier.count) });
          } else {
            pass.setFaunaBatch(batch);
          }
          const samplesMs: number[] = [];
          const totalFrames = tier.frames;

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
              quality: tier.label.startsWith('laptop') ? 'low' : 'high',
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
              `[render-fauna #1304] gpu.fauna ${tier.label} (${tier.width}x${tier.height}, f16=${pass.usingF16}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms max=${max.toFixed(4)} ms (n=${samplesMs.length})`,
            );
          } else {
            console.log(
              `[render-fauna #1304] gpu.fauna ${tier.label} (${tier.width}x${tier.height}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): timestamps unsupported on adapter`,
            );
          }
          if (dense) expect(pass.stats.lastVisibleCount).toBe(192);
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

  it('activates province-tinted organic bioluminescent markings at dusk/night while freezing pulse under reducedMotion', async (t) => {
    if (!navigator.gpu) return t.skip();
    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.05, fovRad: 1.0, timeS: 2.0 }, true);

    const faunaPass = createFaunaPass() as FaunaPass;
    let sunVis = 0;
    const r = new Renderer({
      size: { width: 128, height: 72 },
      flags: new Set([FAUNA_FLAG]),
      quality: 'high',
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass() } },
        { id: 'fauna', module: { default: () => faunaPass, flag } },
      ],
      view,
      input: null,
    });
    renderers.push(r);
    r.uniforms.lightFill = (_ring, _view, sunDir, sunColor, light) => {
      sunDir[0] = 0.99;
      sunDir[1] = 0;
      sunDir[2] = sunVis > 0.5 ? 0.85 : -0.1;
      sunDir[3] = sunVis;
      sunColor[0] = 1;
      sunColor[1] = 0.95;
      sunColor[2] = 0.88;
      sunColor[3] = 0.01;
      light.fill(0);
    };
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('fauna'));

    const nightBatch = buildFaunaBatchFromItems('night-bio', [
      {
        ts0: 0,
        s: 6,
        u: 0,
        h: 10.2,
        yawRad: Math.PI * 0.5,
        speedMps: 2,
        bodyPlan: 'grazer',
        bodyLengthM: 3.2,
        baseRgb: [0.05, 0.06, 0.08],
        accentRgb: [0.15, 0.6, 0.65],
      },
    ]);
    faunaPass.setFaunaBatch(nightBatch);

    // Night (sunVis = 0): province-tinted bioluminescent crests glow noticeably above the dark backdrop.
    sunVis = 0;
    const nightLit = (await captureFrame(r)).rgba;
    // Compare against an unaccented dark creature at night.
    faunaPass.setFaunaBatch(
      buildFaunaBatchFromItems('night-dim', [
        {
          ts0: 0,
          s: 6,
          u: 0,
          h: 10.2,
          yawRad: Math.PI * 0.5,
          speedMps: 2,
          bodyPlan: 'grazer',
          bodyLengthM: 3.2,
          baseRgb: [0.05, 0.06, 0.08],
          accentRgb: [0.02, 0.02, 0.02],
        },
      ]),
    );
    const nightDim = (await captureFrame(r)).rgba;
    expect(diffPixels(nightLit, nightDim)).toBeGreaterThan(20);

    // Under reducedMotion, bioluminescence & animation freeze identically across timestamps.
    faunaPass.setFaunaBatch(nightBatch);
    faunaPass.setReducedMotion(true);
    const rm1 = (await captureFrame(r)).rgba.slice();
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.05, fovRad: 1.0, timeS: 3.2 }, true);
    const rm2 = (await captureFrame(r)).rgba.slice();
    expect(diffPixels(rm1, rm2)).toBe(0);
  });

  it('renders distinct modular MorphologyGenome silhouettes on WebGPU and toggles cleanly via no-modular-fauna (#5675)', async (t) => {
    if (!navigator.gpu) return t.skip();
    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.06, fovRad: 1.0, timeS: 1.0 }, true);

    const fatalErrors: string[] = [];
    const faunaPass = createFaunaPass() as FaunaPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      flags: new Set([FAUNA_FLAG]),
      quality: 'high',
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass() } },
        { id: 'fauna', module: { default: () => faunaPass, flag } },
      ],
      view,
      input: null,
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('fauna'));

    const modBatch = {
      ringKey: 'modular-webgpu-test' as const,
      count: 2,
      ts0: new Float64Array([0, 0]),
      s: new Float64Array([7.5, 7.5]),
      u: new Float64Array([-1.6, 1.6]),
      h: new Float32Array([10.0, 10.0]),
      yawRad: new Float32Array([Math.PI * 0.45, Math.PI * 0.55]),
      speedMps: new Float32Array([2.0, 1.5]),
      speciesId: new Uint16Array([0, 1]),
      species: [
        {
          id: 0,
          bodyPlan: 'grazer' as const,
          morphology: createSampleMorphologyGenome('grazer', 101, { gravityG: 0.35 }),
          bodyLengthM: 3.2,
          shoulderHeightM: 2.3,
          cruiseSpeedMps: 4,
          baseRgb: [0.36, 0.3, 0.24] as const,
          accentRgb: [0.2, 0.52, 0.48] as const,
        },
        {
          id: 1,
          bodyPlan: 'grazer' as const,
          morphology: createSampleMorphologyGenome('grazer', 202, { gravityG: 1.8 }),
          bodyLengthM: 3.2,
          shoulderHeightM: 1.6,
          cruiseSpeedMps: 3,
          baseRgb: [0.28, 0.24, 0.3] as const,
          accentRgb: [0.55, 0.28, 0.16] as const,
        },
      ],
    };

    faunaPass.setFaunaBatch(modBatch);
    const modularFrame = (await captureFrame(r)).rgba.slice();
    expect(faunaPass.modularAtlasStats?.activeSlots).toBe(2);
    expect(faunaPass.stats.lastVisibleCount).toBe(2);
    expect(faunaPass.stats.lastDrawCalls).toBeGreaterThanOrEqual(2);

    // Replay a pair from live buffers. A pause holds the exact pose and a
    // turn changes the silhouette without swapping the mesh or adding draws.
    const gaitPhase = new Float32Array([0, 0]);
    const speedMps = new Float32Array(2);
    faunaPass.setFaunaBatch({ ...modBatch, gaitPhase, speedMps });
    const idle = (await captureFrame(r)).rgba.slice();
    const draws = faunaPass.stats.lastDrawCalls;
    gaitPhase.fill(0.2);
    expect(diffPixels(idle, (await captureFrame(r)).rgba)).toBe(0);
    speedMps.fill(1.5);
    const walking = (await captureFrame(r)).rgba.slice();
    expect(diffPixels(idle, walking)).toBeGreaterThan(5);
    expect(diffPixels(walking, (await captureFrame(r)).rgba)).toBe(0);
    modBatch.yawRad.fill(0);
    expect(diffPixels(walking, (await captureFrame(r)).rgba)).toBeGreaterThan(25);
    expect(faunaPass.stats.lastDrawCalls).toBe(draws);
    faunaPass.setReducedMotion(true);
    const frozen = (await captureFrame(r)).rgba.slice();
    gaitPhase.fill(0.4);
    expect(diffPixels(frozen, (await captureFrame(r)).rgba)).toBe(0);
    faunaPass.setReducedMotion(false);
    modBatch.yawRad.set([Math.PI * 0.45, Math.PI * 0.55]);
    faunaPass.setFaunaBatch(modBatch);

    // Toggling ?flags=no-modular-fauna restores the 5 legacy plans with visibly different silhouette.
    faunaPass.setModularFaunaEnabled(false);
    const legacyFrame = (await captureFrame(r)).rgba.slice();
    expect(faunaPass.modularAtlasStats?.activeSlots).toBe(0);
    expect(diffPixels(modularFrame, legacyFrame)).toBeGreaterThan(25);
    expect(fatalErrors).toEqual([]);
  });
});
