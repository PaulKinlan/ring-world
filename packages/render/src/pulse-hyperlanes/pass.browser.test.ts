import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  floorMod,
  PASS_ORDER,
  type RenderPass,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import {
  buildPulseHyperlanesShaderWgsl,
  flag,
  PULSE_HYPERLANES_PASS_ORDER,
  PulseHyperlanesPass,
} from './pass.ts';
import {
  createPulseHyperlanesPackScratch,
  PULSE_HYPERLANES_FLAG,
  packPulseHyperlanesInto,
} from './placement.ts';

async function waitForPassInit(cond: () => boolean, maxTicks = 500): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (cond()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for PulseHyperlanesPass init');
}

function backdropWithDepthPass(depthVal = 0.0, order: number = PASS_ORDER.water): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.03, g: 0.05, b: 0.12, a: 1 },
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
    label: 'pulse-hyperlanes-test-backdrop',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: depthAttachment,
  };

  return {
    name: 'backdrop-depth',
    order,
    setRing() {},
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            return vec4<f32>(p[i], ${depthVal}, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.03, 0.05, 0.12, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'pulse-hyperlanes-test-backdrop',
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
    encode(ctx) {
      if (!pipeline) return;
      colorAttachment.view = ctx.colorView;
      depthAttachment.view = ctx.depthView;
      const rp = ctx.encoder.beginRenderPass(passDesc);
      try {
        rp.setPipeline(pipeline);
        rp.draw(3);
      } finally {
        try {
          rp.end();
        } finally {
          colorAttachment.view = undefined as unknown as GPUTextureView;
          depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    },
    destroy() {
      pipeline = null;
    },
  };
}

function diffPixels(a: Uint8Array, b: Uint8Array, minDelta = 3): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    const dg = Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0));
    const db = Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (dr + dg + db > minDelta) changed++;
  }
  return changed;
}

function aimCameraAtNearestHyperlane(
  ring: RingSpec,
  camH: number,
): {
  ts0: number;
  s: number;
  u: number;
  h: number;
  yaw: number;
  pitch: number;
} {
  const scratch = createPulseHyperlanesPackScratch();
  const baseCam = { ts0: 0, s: 0, u: 0, h: camH };
  const n = packPulseHyperlanesInto(ring, baseCam, 0, Math.PI * 0.95, 9500, scratch);
  expect(n).toBeGreaterThanOrEqual(1);

  const startDs = scratch.instances[0] as number;
  const startDu = scratch.instances[1] as number;
  const baseAltM = scratch.instances[2] as number;
  const archLiftM = scratch.instances[3] as number;
  const spanS = scratch.instances[4] as number;
  const spanU = scratch.instances[5] as number;
  const bendS = scratch.instances[8] as number;
  const bendU = scratch.instances[9] as number;

  const midDs = startDs + spanS * 0.5 + bendS;
  const midDu = startDu + spanU * 0.5 + bendU;
  const midH = baseAltM + archLiftM;

  // Stand comfortably back along the orbital vector looking upward toward the arched convoy lane.
  const camSOffset = midDs - spanS * 0.55 - 420;
  const camU = midDu - spanU * 0.55 - 120;
  const dsLook = midDs - camSOffset;
  const duLook = midDu - camU;
  const dhLook = midH - camH;
  const horiz = Math.hypot(dsLook, duLook);
  const yaw = Math.atan2(duLook, dsLook);
  const pitch = Math.atan2(dhLook, Math.max(100, horiz));

  const absS = floorMod(camSOffset, ring.circumferenceM);
  const ts0 = Math.floor(absS / TILE_BASE_M);
  const s = absS - ts0 * TILE_BASE_M;
  return { ts0, s, u: camU, h: camH, yaw, pitch };
}

describe('PulseHyperlanesPass GPU render & performance (WebGPU)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('compiles pure-f32 and conditional shader-f16 WGSL cleanly via getCompilationInfo()', async () => {
    expect(navigator.gpu).toBeTruthy();
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('expected WebGPU adapter');
    const hasF16 = adapter.features.has('shader-f16');
    const device = await adapter.requestDevice({
      requiredFeatures: hasF16 ? ['shader-f16'] : [],
    });

    try {
      for (const useF16 of hasF16 ? [false, true] : [false]) {
        const mod = device.createShaderModule({
          label: `pulse-hyperlanes-compile-test-${useF16 ? 'f16' : 'f32'}`,
          code: buildPulseHyperlanesShaderWgsl(useF16),
        });
        const info = await mod.getCompilationInfo();
        const errors = info.messages.filter((m) => m.type === 'error');
        expect(errors).toEqual([]);
      }
    } finally {
      device.destroy();
    }
  });

  it('renders arched trade hyperlanes & convoys at 1080p, freezes on reducedMotion, skips underground/wrecked, honors Option B, and meets GPU/CPU budgets', async () => {
    expect(navigator.gpu).toBeTruthy();
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'pulse-hyperlanes')).toBe(false);
    expect(
      enabledPasses(all, new Set([PULSE_HYPERLANES_FLAG])).some((p) => p.id === 'pulse-hyperlanes'),
    ).toBe(true);
    expect(PULSE_HYPERLANES_PASS_ORDER).toBe(PASS_ORDER.clouds + 111);

    const ring = { ...debugRing(), seed: 917352n };
    const camAim = aimCameraAtNearestHyperlane(ring, 120);
    const view = new FakeView();
    view.set({ ...camAim, timeS: 43_200.0 }, true);

    const fatalErrors: string[] = [];
    const pass = new PulseHyperlanesPass();
    pass.setGroundSampler(() => 24);

    const r = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.0, PASS_ORDER.water) } },
        { id: 'pulse-hyperlanes', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('pulse-hyperlanes'));

    // 1. Underground camera -> strict 0-draw fast-skip (`h = 6 < 24 - 12 = 12`).
    view.set({ h: 6 }, true);
    const bareShot = (await captureFrame(r)).rgba;
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('underground');

    // 2. Wrecked ring -> strict 0-draw fast-skip.
    view.set({ h: camAim.h }, true);
    r.setRing({ ...ring, condition: 'wrecked' });
    await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('wrecked');

    // 3. Habitable sky corridors at midday (t = 43_200 s) -> 1 coalesced instanced draw + live motion.
    r.setRing(ring);
    view.set({ ...camAim, timeS: 43_200.0 }, true);
    const shotT0 = (await captureFrame(r)).rgba;
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.visibleCount).toBeGreaterThanOrEqual(2);
    expect(diffPixels(bareShot, shotT0, 3)).toBeGreaterThan(200);

    // Warm stationary repeat frame reuses instance buffer while advancing convoy blips cleanly.
    const hitsBefore = pass.stats.cacheHits;
    view.set({ timeS: 43_201.8 }, true);
    const shotT1 = (await captureFrame(r)).rgba;
    expect(pass.stats.cacheHits).toBeGreaterThan(hitsBefore);
    expect(diffPixels(shotT0, shotT1, 3)).toBeGreaterThan(40);

    // 4. Reduced motion -> exact 0-px freeze across time delta.
    pass.setReducedMotion(true);
    view.set({ timeS: 43_200.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 43_212.0 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);
    pass.setReducedMotion(false);

    // 5. O'Neill Option B cylinder renders cleanly over land strips.
    const cyl: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 4_000,
      circumferenceM: Math.round(2 * Math.PI * 4_000),
      widthM: 8_000,
    };
    r.setRing(cyl);
    const cylAim = aimCameraAtNearestHyperlane(cyl, 110);
    view.set({ ...cylAim, timeS: 120.0 }, true);
    const cylShot = (await captureFrame(r)).rgba;
    expect(pass.stats.visibleCount).toBeGreaterThanOrEqual(1);
    expect(diffPixels(bareShot, cylShot, 3)).toBeGreaterThan(100);

    // 6. Measure GPU pass telemetry (`1920x1080`) + direct Rule-9 CPU `encode()` budget.
    r.setRing(ring);
    view.set({ ...camAim, timeS: 43_200.0 }, true);
    obs.hist('gpu.pulse-hyperlanes').reset();
    for (let i = 0; i < 6; i++) {
      view.set({ timeS: 43_200.0 + i * 0.25 }, true);
      await captureFrame(r);
    }
    const gpuStat = obs.hist('gpu.pulse-hyperlanes').summary();

    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('expected WebGPU adapter');
    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const hasF16 = adapter.features.has('shader-f16');
    const benchDevice = await adapter.requestDevice({
      requiredFeatures: hasF16 ? ['shader-f16'] : [],
    });
    const benchPass = new PulseHyperlanesPass();
    benchPass.setGroundSampler(() => 24);
    const colorTex = benchDevice.createTexture({
      size: [1920, 1080],
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTex = benchDevice.createTexture({
      size: [1920, 1080],
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const colorView = colorTex.createView();
    const depthView = depthTex.createView();
    const benchUniforms = benchDevice.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const writer = new FrameUniformWriter();
    const benchView = { ...emptyViewState(), ...camAim, timeS: 43_200 };
    const uniformFloats = writer.write({
      view: benchView,
      ring,
      toCamera: new Float64Array([0, 0, camAim.h]),
      width: 1920,
      height: 1080,
      frameIndex: 0,
      exposure: 1,
    });
    benchDevice.queue.writeBuffer(benchUniforms, 0, uniformFloats as Float32Array<ArrayBuffer>);

    const clearEnc = benchDevice.createCommandEncoder();
    clearEnc
      .beginRenderPass({
        colorAttachments: [{ view: colorView, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: {
          view: depthView,
          depthClearValue: 0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      })
      .end();
    benchDevice.queue.submit([clearEnc.finish()]);

    let cpuNormMs = 0;
    try {
      await benchPass.init(benchDevice, ring);
      let stepIdx = 0;
      const cpuTiming = await measureBudget(
        () => {
          stepIdx++;
          const timeS = 43_200 + stepIdx * 0.016;
          benchView.timeS = timeS;
          const encoder = benchDevice.createCommandEncoder();
          const bCtx: HifiFrameContext = {
            device: benchDevice,
            encoder,
            colorView,
            depthView,
            frameUniforms: benchUniforms,
            view: benchView,
            origin: { absS: camAim.s, u: camAim.u, h: 0 },
            ring,
            timeS,
            dtS: 1 / 60,
            quality: 'high',
            width: 1920,
            height: 1080,
          };
          benchPass.encode(bCtx);
          benchDevice.queue.submit([encoder.finish()]);
        },
        { rounds: 12, warmups: 3, pauseMs: 1 },
      );
      cpuNormMs = cpuTiming.normalisedMs;
      expect(benchPass.stats.lastCoalesced).toBe(false);
      await benchDevice.queue.onSubmittedWorkDone();
    } finally {
      benchPass.destroy();
      benchUniforms.destroy();
      colorTex.destroy();
      depthTex.destroy();
      benchDevice.destroy();
    }

    const tierLabel = isSoftware ? 'software' : 'hardware';
    const realCpuBudgetMs = 0.5;
    const realGpuP50BudgetMs = 0.25;
    const realGpuP95BudgetMs = 0.6;

    console.log(
      `[pulse-hyperlanes] f16=${pass.shaderF16} sw=${isSoftware} count=${pass.stats.visibleCount} gpu p50=${gpuStat.p50.toFixed(4)}ms p95=${gpuStat.p95.toFixed(4)}ms n=${gpuStat.count} CPU norm=${cpuNormMs.toFixed(4)}ms (tier=${tierLabel} 1920x1080)`,
    );

    expect(gpuStat.count).toBeGreaterThan(0);
    // Hardware Rule-9 10x cap on GPU p50 / p95 (real targets: 0.25ms / 0.60ms; SwiftShader 25ms)
    expect(gpuStat.p50).toBeLessThan(isSoftware ? 25.0 : realGpuP50BudgetMs * 10);
    expect(gpuStat.p95).toBeLessThan(isSoftware ? 35.0 : realGpuP95BudgetMs * 10);
    // Real CPU encode budget: 0.50 ms; Rule-9 CI guard: 10x (5.0 ms).
    expect(cpuNormMs).toBeLessThan(realCpuBudgetMs * 10);
    expect(fatalErrors).toEqual([]);
  });

  it('occludes behind foreground geometry in reversed-Z (depth = 0.95) via standalone path', async () => {
    expect(navigator.gpu).toBeTruthy();
    const ring = { ...debugRing(), seed: 917352n };
    const camAim = aimCameraAtNearestHyperlane(ring, 120);
    const view = new FakeView();
    view.set({ ...camAim, timeS: 10.0 }, true);

    const fatalErrors: string[] = [];
    const pass = new PulseHyperlanesPass();
    pass.setGroundSampler(() => 24);

    const occ = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        // Order PASS_ORDER.terrain (200) exercises standalone fallback (`lastCoalesced === false`).
        {
          id: 'near-wall',
          module: { default: () => backdropWithDepthPass(0.95, PASS_ORDER.terrain) },
        },
        { id: 'pulse-hyperlanes', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(occ);
    occ.setRing(ring);
    await occ.start();
    await waitForPassInit(() => occ.stats.passes.includes('pulse-hyperlanes'));

    const occludedShot = (await captureFrame(occ)).rgba;
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(false);
    pass.setEnabled(false);
    const clearWallShot = (await captureFrame(occ)).rgba;
    expect(diffPixels(occludedShot, clearWallShot, 0)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });
});
