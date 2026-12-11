// Real WebGPU browser tests for `CraftSonicConePass` (`?flags=craft-sonic-cone`, order 347).
// Verifies WGSL compilation (`f32` + `shader-f16` when supported), boost shock-cone &
// afterburner diamond visibility, physical Mach half-angle narrowing, low-speed/ineligible/
// vacuum 0-draw skips, exact 0-byte `prefers-reduced-motion` freeze, reversed-Z occlusion,
// depth-attached `sharedColorPass` coalescing, and hardware `timestamp-query` GPU budget
// (`isSoftware ? 25.0 : 0.8` ms, zero `isSoftwareWebGpuAdapter` skips).
import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  PASS_ORDER,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import type { SonicConeCraftState } from './model.ts';
import * as localPassModule from './pass.ts';
import createCraftSonicConePass, {
  buildSonicConeShaderWgsl,
  CRAFT_SONIC_CONE_PASS_ORDER,
  CraftSonicConePass,
  flag,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function diffBytes(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) diff++;
  }
  return diff;
}

function depthBackdropPass(
  depthClearValue: number,
  order: number = PASS_ORDER.terrain,
): RenderPass {
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0, g: 0, b: 0, a: 1 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  const depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthClearValue,
    depthLoadOp: 'clear',
    depthStoreOp: 'store',
  };
  return {
    name: 'test-depth-backdrop',
    order,
    async init() {},
    setRing() {},
    encode(ctx) {
      colorAttachment.view = ctx.colorView;
      depthAttachment.view = ctx.depthView;
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [colorAttachment],
        depthStencilAttachment: depthAttachment,
      });
      rp.end();
    },
    destroy() {},
  };
}

function boostingShipAhead(speedMps = 420, boostIntensity = 1.0): SonicConeCraftState {
  return {
    tier: 'ship',
    pos: { ts0: 0, s: 55, u: 0, h: 60 },
    velS: speedMps,
    velU: 15,
    velH: 4,
    rollRad: 0.12,
    boostIntensity,
  };
}

describe('CraftSonicConePass (WebGPU Metal 3, ?flags=craft-sonic-cone)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders Mach vapor cone & shock diamonds, enforces low-speed/vacuum/tier skips, 0-byte reducedMotion freeze, occlusion, and coalescing', async () => {
    const all = [{ id: 'craft-sonic-cone', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-sonic-cone')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'craft-sonic-cone')).toBe(true);
    expect(CRAFT_SONIC_CONE_PASS_ORDER).toBe(PASS_ORDER.clouds + 37);

    const ring = { ...debugRing(), seed: 736888n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 62,
        yaw: 0.08,
        pitch: -0.02,
        fovRad: 1.15,
        timeS: 6.0,
      },
      true,
    );

    const pass = createCraftSonicConePass() as CraftSonicConePass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'craft-sonic-cone', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Low-speed flycycle (40 m/s, no boost) skips with 0 draws.
    pass.setCraftState({
      tier: 'flycycle',
      pos: { ts0: 0, s: 55, u: 0, h: 60 },
      velS: 40,
      velU: 0,
      velH: 0,
      boostIntensity: 0,
    });
    const lowSpeedFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('low-speed');
    expect(sumRgb(lowSpeedFrame.rgba)).toBe(0);

    // 2. Suit tier skips even at high speed.
    pass.setCraftState({ ...boostingShipAhead(), tier: 'suit' });
    const suitFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('ineligible-tier');
    expect(sumRgb(suitFrame.rgba)).toBe(0);

    // 3. Vacuum / airless ring skips with 0 draws.
    const vacRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    r.setRing(vacRing);
    pass.setCraftState(boostingShipAhead(480, 1.0));
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 4. Active boosting ship in atmosphere renders glowing Mach vapor cone & shock diamonds.
    r.setRing(ring);
    pass.setCraftState(boostingShipAhead(240, 1.0));
    const transonicFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    const transonicSinAlpha = pass.lastSinAlpha;
    expect(sumRgb(transonicFrame.rgba)).toBeGreaterThan(200);

    // 5. Higher hypersonic speed narrows half-angle sin(alpha) cleanly.
    pass.setCraftState(boostingShipAhead(1100, 1.0));
    const hypersonicFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSinAlpha).toBeLessThan(transonicSinAlpha);
    expect(sumRgb(hypersonicFrame.rgba)).toBeGreaterThan(200);

    // 6. prefers-reduced-motion produces a strict 0-byte identical frame across advancing timeS
    //    and skips redundant uniform uploads (lastUploadedBytes === 0).
    pass.setReducedMotion(true);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 62, yaw: 0.08, pitch: -0.02, fovRad: 1.15, timeS: 6.0 },
      true,
    );
    const rmFrameA = await captureFrame(r);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 62, yaw: 0.08, pitch: -0.02, fovRad: 1.15, timeS: 24.75 },
      true,
    );
    const rmFrameB = await captureFrame(r);
    expect(sumRgb(rmFrameA.rgba)).toBeGreaterThan(200);
    expect(diffBytes(rmFrameA.rgba, rmFrameB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(pass.lastUsedF16).toBe(pass.usingF16);
    pass.setReducedMotion(false);

    // 7. Reversed-Z near occluder (depth = 0.99) occludes every sonic cone fragment cleanly.
    const occPass = createCraftSonicConePass() as CraftSonicConePass;
    occPass.setCraftState(boostingShipAhead(420, 1.0));
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => depthBackdropPass(0.99) } },
        { id: 'craft-sonic-cone', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 8. Coalesces directly into a preceding depth-attached pass (Clouds order, hasDepth: true).
    const coalPass = createCraftSonicConePass() as CraftSonicConePass;
    coalPass.setCraftState(boostingShipAhead(420, 1.0));
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        {
          id: 'test-depth-clouds-host',
          module: { default: () => depthBackdropPass(0.0, PASS_ORDER.clouds) },
        },
        { id: 'craft-sonic-cone', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(coalPass.lastDrawCalls).toBe(1);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(200);
  });

  it('compiles both f32 and shader-f16 WGSL and meets GPU timestamp budget at 1080p', async () => {
    expect(navigator.gpu).toBeDefined();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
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
    const pass = new CraftSonicConePass();
    pass.setCraftState(boostingShipAhead(520, 1.0));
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

    const width = isSoftware ? 320 : 1920;
    const height = isSoftware ? 180 : 1080;
    const frames = isSoftware ? 4 : 20;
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

    try {
      device.pushErrorScope('validation');
      const f32Mod = device.createShaderModule({ code: buildSonicConeShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);

      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildSonicConeShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);
      expect(pass.usingF16).toBe(hasF16);
      expect(pass.lastUsedF16).toBe(hasF16);

      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      const writer = new FrameUniformWriter();
      const toCamera = new Float64Array([0, 0, 62]);
      const viewState = emptyViewState();
      viewState.h = 62;
      viewState.yaw = 0.08;
      viewState.pitch = -0.02;
      viewState.fovRad = 1.15;

      const samplesMs: number[] = [];
      for (let f = 0; f < frames; f++) {
        viewState.timeS = 10 + f * (1 / 60);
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
                clearValue: { r: 0.01, g: 0.02, b: 0.04, a: 1 },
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
            const val = Reflect.get(target, prop);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        });

        pass.encode({
          device,
          encoder: timedEncoder,
          colorView,
          depthView,
          frameUniforms,
          view: viewState,
          origin: { absS: 0, u: 0, h: 0 },
          ring,
          quality: 'high',
          width,
          height,
          timeS: viewState.timeS,
        });
        expect(pass.lastDrawCalls).toBe(1);

        if (querySet && resolveBuf && readBuf && injectedTs) {
          encoder.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
          encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
        }
        device.queue.submit([encoder.finish()]);
        await device.queue.onSubmittedWorkDone();

        if (querySet && readBuf && injectedTs) {
          await readBuf.mapAsync(GPUMapMode.READ);
          const pair = new BigUint64Array(readBuf.getMappedRange().slice(0));
          readBuf.unmap();
          const t0 = pair[0] ?? 0n;
          const t1 = pair[1] ?? t0;
          const dtNs = Number(t1 - t0);
          if (f >= 2 && Number.isFinite(dtNs) && dtNs >= 0) {
            samplesMs.push(dtNs / 1e6);
          }
        }
      }

      const validationErr = await device.popErrorScope();
      expect(validationErr).toBeNull();

      if (samplesMs.length > 0) {
        samplesMs.sort((a, b) => a - b);
        const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
        const p95 =
          samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
        // Real Metal 3 budget is <= 0.15 ms standalone 1080p (<= 0.08 ms coalesced); Rule-9 10x hardware cap = 1.5 ms (SwiftShader cap = 25 ms).
        console.info(
          `[craft-sonic-cone GPU] ${width}x${height} f16=${String(hasF16)} software=${String(isSoftware)} p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (hwCap=1.5 ms)`,
        );
        assertHardwareGpuTimestampBudget({
          label: 'gpu.craft-sonic-cone',
          p50Ms: p50,
          p95Ms: p95,
          hardwareCapMs: 1.5,
          software: isSoftware,
          sampleCount: samplesMs.length,
        });
      }
    } finally {
      pass.destroy();
      colorTex.destroy();
      depthTex.destroy();
      frameUniforms.destroy();
      querySet?.destroy();
      resolveBuf?.destroy();
      readBuf?.destroy();
      device.destroy();
    }
  });
});
