// Real WebGPU browser verification for Sunlit Turquoise Reef & Atoll Gliding Sea Turtles
// (`?flags=lagoon-turtles`, order 326 = PASS_ORDER.clouds + 16).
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
import createLagoonTurtlesPass, {
  buildLagoonTurtlesShaderWgsl,
  flag,
  type LagoonTurtlesPass,
} from './pass.ts';
import { LAGOON_TURTLES_FLAG, LAGOON_TURTLES_FROZEN_TIME_S } from './placement.ts';

async function waitForPassInit(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for LagoonTurtlesPass init');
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
 * Minimal shallow turquoise lagoon backdrop inside `[water (280), resolve (800))` writing deep
 * reef-lagoon teal and a fixed reversed-Z depth (`0.0` far seabed, or `0.5` near occluder).
 */
function lagoonBackdropPass(depthClearValue = 0.0): RenderPass {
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
  return vec4<f32>(0.02, 0.08, 0.11, 1.0);
}`;
  return {
    name: 'lagoon-backdrop',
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
            clearValue: { r: 0.02, g: 0.08, b: 0.11, a: 1 },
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

/** Shallow coral-atoll reef floor (`h = -6.0 m`, strictly inside `-12.0..-1.2 m`). */
function shallowReefFloor(): number {
  return -6.0;
}

function bandedCylinderRing(): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    seed: 0x545552544c45n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
    generator: 'oneill-banded-v1',
  };
}

describe('LagoonTurtlesPass (WebGPU, ?flags=lagoon-turtles)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) {
      const r = renderers.pop();
      r?.destroy();
    }
  });

  it('coalesces 1 draw of sunlit gliding sea turtles with live motion, exact 0-px reducedMotion freeze & 0-draw night skip', async (t) => {
    if (!navigator.gpu) return t.skip();

    const discovered = [{ id: 'lagoon-turtles', module: localPassModule }] satisfies PassEntry[];
    expect(
      enabledPasses(discovered, new Set([LAGOON_TURTLES_FLAG])).some(
        (p) => p.id === 'lagoon-turtles',
      ),
    ).toBe(true);

    const width = 640;
    const height = 360;
    const ring: RingSpec = {
      ...debugRing(),
      generator: 'coral-atoll-v1',
    };

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 22,
        yaw: 0,
        pitch: -0.36,
        fovRad: 1.05,
        timeS: LAGOON_TURTLES_FROZEN_TIME_S,
      },
      true,
    );

    const pass: LagoonTurtlesPass = createLagoonTurtlesPass({
      heightSampler: shallowReefFloor,
    });
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.32, 0.2, 0.92] });

    const fatalErrors: string[] = [];

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'lagoon-bg', module: { default: () => lagoonBackdropPass(0.0) } },
        { id: 'lagoon-turtles', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('lagoon-turtles'));

    // 1. Disabled -> exact 0 draws
    pass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('inactive');

    // 2. Active sunlit gliding sea turtles -> coalesced 1 draw, warm amber-olive over teal water
    pass.setEnabled(true);
    const dayShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);
    expect(diffPixels(bare, dayShot, 4)).toBeGreaterThan(50);
    const dayRgb = sumDeltaRgb(bare, dayShot);
    expect(dayRgb.g).toBeGreaterThan(0);
    expect(dayRgb.r).toBeGreaterThan(0);

    // 3. Advancing time glides turtles & sweeps flippers visibly; reducedMotion freezes exact 0 px!
    view.set({ timeS: LAGOON_TURTLES_FROZEN_TIME_S + 3.0 }, true);
    const dayShotT1 = (await captureFrame(r)).rgba;
    expect(diffPixels(dayShot, dayShotT1, 4)).toBeGreaterThan(30);

    pass.setReducedMotion(true);
    view.set({ timeS: 4.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 24.0 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(bare, frozenA, 4)).toBeGreaterThan(50);
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);

    // 4. Night (sunElevRad < 0.08) -> exact 0 draws and 0 pixel difference from bare lagoon
    pass.setReducedMotion(false);
    pass.setDebugOverride({ sunVisible: 0.0, sunDirLocal: [0.0, 0.0, -0.5] });
    const nightShot = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('night');
    expect(diffPixels(bare, nightShot, 0)).toBe(0);

    expect(fatalErrors).toEqual([]);
  });

  it('excludes O’Neill Option B -8 m glass strips, skips AGL > 160 m, and respects reversed-Z occlusion with 0 leak', async (t) => {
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
        s: windowCenterS,
        u: 0,
        h: 22,
        yaw: 0,
        pitch: -0.36,
        fovRad: 1.05,
        timeS: 10.0,
      },
      true,
    );

    const pass = createLagoonTurtlesPass({
      heightSampler: () => -8.0, // recessed -8 m Option B glass floor would fool naive depth check
    });
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.3, 0.2, 0.92] });

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'lagoon-bg', module: { default: () => lagoonBackdropPass(0.0) } },
        { id: 'lagoon-turtles', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(cyl);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('lagoon-turtles'));

    // 1. Over O'Neill Option B Window Strip -> exact 0 draws
    await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('no-shallows');

    // 2. Over Land Strip shallow lagoon -> draws turtles cleanly
    view.set({ s: landCenterS, h: 22 }, true);
    await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(15);

    // 3. Above AGL > 160 m -> exact 0 draws ('high-altitude')
    view.set({ s: landCenterS, h: 185 }, true);
    await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('high-altitude');

    // 4. Reversed-Z near occluder (depth = 0.5) blocks distant sea turtles with exact 0 pixel leak
    const occView = new FakeView();
    occView.set(
      {
        ts0: 0,
        s: 1200,
        u: 0,
        h: 22,
        yaw: 0,
        pitch: -0.36,
        fovRad: 1.05,
        timeS: 10.0,
      },
      true,
    );
    const occPass = createLagoonTurtlesPass({ heightSampler: shallowReefFloor });
    occPass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.3, 0.2, 0.92] });
    const rOcc = new Renderer({
      size: { width, height },
      view: occView,
      flags: new Set([flag]),
      passes: [
        { id: 'lagoon-bg-near', module: { default: () => lagoonBackdropPass(0.5) } },
        { id: 'lagoon-turtles', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing({ ...debugRing(), generator: 'coral-atoll-v1' });
    await rOcc.start();
    await waitForPassInit(() => rOcc.stats.passes.includes('lagoon-turtles'));

    occPass.setEnabled(false);
    const occBare = (await captureFrame(rOcc)).rgba;
    occPass.setEnabled(true);
    const occActive = (await captureFrame(rOcc)).rgba;
    expect(occPass.stats.lastDrawCalls).toBe(1);
    expect(diffPixels(occBare, occActive, 0)).toBe(0);
  });

  it('compiles f32 & shader-f16 with 0 GPU errors and meets 1080p high hardware GPU budget', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return t.skip();

    const softwareAdapter = await isSoftwareWebGpuAdapter(adapter);
    const hasF16 = adapter.features.has('shader-f16');
    const hasTimestamp = adapter.features.has('timestamp-query');

    const requiredFeatures: GPUFeatureName[] = [];
    if (hasF16) requiredFeatures.push('shader-f16');
    if (hasTimestamp) requiredFeatures.push('timestamp-query');
    const device = await adapter.requestDevice({ requiredFeatures });

    const validationErrors: string[] = [];
    device.pushErrorScope('validation');

    // Explicitly compile both f32 and shader-f16 variants if adapter supports shader-f16.
    const f32Mod = device.createShaderModule({ code: buildLagoonTurtlesShaderWgsl(false) });
    const f32Info = await f32Mod.getCompilationInfo();
    expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);

    if (hasF16) {
      const f16Mod = device.createShaderModule({ code: buildLagoonTurtlesShaderWgsl(true) });
      const f16Info = await f16Mod.getCompilationInfo();
      expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
    }

    const adapterTier = tierForAdapter(adapter);
    const width = adapterTier.width;
    const height = adapterTier.height;
    const colorTex = device.createTexture({
      size: [width, height],
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTex = device.createTexture({
      size: [width, height],
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const colorView = colorTex.createView();
    const depthView = depthTex.createView();

    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const ring: RingSpec = {
      ...debugRing(),
      generator: 'coral-atoll-v1',
    };
    const view = {
      ...emptyViewState(),
      ts0: 0,
      s: 1200,
      u: 0,
      h: 22,
      yaw: 0,
      pitch: -0.36,
      fovRad: 1.05,
      timeS: 14.0,
    };
    const writer = new FrameUniformWriter();
    const toCamera = new Float64Array([0, 0, 22]);
    const uniformData = writer.write({
      view,
      ring,
      toCamera,
      width,
      height,
      frameIndex: 0,
      exposure: 1,
    });
    device.queue.writeBuffer(
      frameUniforms,
      0,
      uniformData.buffer,
      uniformData.byteOffset,
      FRAME_UNIFORMS_BYTES,
    );

    const pass = createLagoonTurtlesPass({ heightSampler: shallowReefFloor });
    pass.setDebugOverride({ sunVisible: 1.0, sunDirLocal: [0.32, 0.2, 0.92] });
    await pass.init(device);
    pass.setRing(ring);

    let querySet: GPUQuerySet | null = null;
    let resolveBuf: GPUBuffer | null = null;
    let readBuf: GPUBuffer | null = null;
    const samples = 16;

    if (hasTimestamp) {
      querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
      resolveBuf = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      readBuf = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
    }

    const gpuTimesMs: number[] = [];

    for (let i = 0; i < samples + 4; i++) {
      const encoder = device.createCommandEncoder();
      const passDesc: GPURenderPassDescriptor = {
        colorAttachments: [
          {
            view: colorView,
            clearValue: { r: 0.02, g: 0.08, b: 0.11, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: depthView,
          depthClearValue: 0.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      };
      if (querySet) {
        passDesc.timestampWrites = {
          querySet,
          beginningOfPassWriteIndex: 0,
          endOfPassWriteIndex: 1,
        };
      }
      const rp = encoder.beginRenderPass(passDesc);
      const ctx: HifiFrameContext = {
        device,
        encoder,
        colorView,
        depthView,
        frameUniforms,
        ring,
        view: { ...view, timeS: 14.0 + i * 0.016 },
        origin: { absS: 1200, u: 0, h: 22 },
        timeS: 14.0 + i * 0.016,
        dtS: 1 / 60,
        width,
        height,
        quality: 'high',
        sharedColorPass: { encoder: rp, hasDepth: true },
      };
      pass.encode(ctx);
      rp.end();

      if (querySet && resolveBuf && readBuf) {
        encoder.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
        encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
      }
      device.queue.submit([encoder.finish()]);
      await device.queue.onSubmittedWorkDone();

      if (readBuf && i >= 4) {
        await readBuf.mapAsync(GPUMapMode.READ);
        const ts = new BigUint64Array(readBuf.getMappedRange().slice(0));
        readBuf.unmap();
        const dtNs = Number((ts[1] ?? 0n) - (ts[0] ?? 0n));
        if (dtNs >= 0 && dtNs < 1e9) {
          gpuTimesMs.push(dtNs / 1e6);
        }
      }
    }

    const valErr = await device.popErrorScope();
    if (valErr) validationErrors.push(valErr.message);

    expect(validationErrors).toEqual([]);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(20);

    if (gpuTimesMs.length > 0) {
      gpuTimesMs.sort((a, b) => a - b);
      const p50 = gpuTimesMs[Math.floor(gpuTimesMs.length * 0.5)] ?? 0;
      const p95 =
        gpuTimesMs[Math.min(gpuTimesMs.length - 1, Math.floor(gpuTimesMs.length * 0.95))] ?? 0;
      console.log(
        `[lagoon-turtles] gpu.lagoon-turtles 1080p high (f16=${pass.useF16}, sw=${softwareAdapter}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${gpuTimesMs.length})`,
      );
      // Real hardware GPU budget <= 0.15 ms standalone 1080p (<= 0.08 ms coalesced); Rule-9 10x CI cap = 1.5 ms HW / 25.0 ms SwiftShader.
      assertHardwareGpuTimestampBudget({
        label: 'gpu.lagoon-turtles',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 1.5,
        software: softwareAdapter,
        sampleCount: gpuTimesMs.length,
      });
    }

    pass.destroy();
    querySet?.destroy();
    resolveBuf?.destroy();
    readBuf?.destroy();
    frameUniforms.destroy();
    colorTex.destroy();
    depthTex.destroy();
    device.destroy();
  });
});
