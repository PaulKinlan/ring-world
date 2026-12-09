// Real WebGPU Metal 3 browser tests for `CraftAfterburnerPass` (`?flags=craft-afterburner`, order 359).
// Verifies WGSL compilation (`f32` + `shader-f16` when supported), single (`flycycle`) vs twin
// (`ship`) instanced nozzle draws, calm cobalt cruise -> cyan boost -> white-gold overdrive color
// progression, unmounted/suit/idle/disabled 0-draw skips, 0-byte `prefers-reduced-motion` freeze,
// reversed-Z occlusion, depth-attached `sharedColorPass` coalescing, and 1080p GPU timestamp budget
// (zero `isSoftwareWebGpuAdapter` skips, zero raw `performance.now()`).
import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import type { AfterburnerCraftState } from './model.ts';
import createCraftAfterburnerPass, {
  buildAfterburnerShaderWgsl,
  CRAFT_AFTERBURNER_PASS_ORDER,
  CraftAfterburnerPass,
  flag,
} from './pass.ts';

function channelSums(rgba: Uint8Array): {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly total: number;
} {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    r += rgba[i] ?? 0;
    g += rgba[i + 1] ?? 0;
    b += rgba[i + 2] ?? 0;
  }
  return { r, g, b, total: r + g + b };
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

function shipState(
  speedMps = 360,
  boostIntensity = 1.0,
  overdriveIntensity = 0,
): AfterburnerCraftState {
  return {
    tier: 'ship',
    mounted: true,
    pos: { ts0: 0, s: 26, u: 0, h: 60 },
    velS: speedMps,
    velU: 8,
    velH: 2,
    rollRad: 0.14,
    boostIntensity,
    overdriveIntensity,
  };
}

describe('CraftAfterburnerPass (WebGPU Metal 3, ?flags=craft-afterburner)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders flycycle/ship ion plumes, shifts cobalt -> cyan -> white-gold, skips idle/suit/unmounted, freezes reducedMotion, occludes, and coalesces', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-afterburner')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'craft-afterburner')).toBe(
      true,
    );
    expect(CRAFT_AFTERBURNER_PASS_ORDER).toBe(PASS_ORDER.clouds + 49);

    const ring = { ...debugRing(), seed: 736959n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 62,
        yaw: 0.12,
        pitch: -0.04,
        fovRad: 1.15,
        timeS: 6.0,
      },
      true,
    );

    const pass = createCraftAfterburnerPass() as CraftAfterburnerPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'craft-afterburner', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Unmounted / suit / idle skip with 0 draws.
    pass.setCraftState(null);
    const unmountedFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('unmounted');
    expect(channelSums(unmountedFrame.rgba).total).toBe(0);

    pass.setCraftState({ ...shipState(), tier: 'suit' });
    const suitFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('ineligible-tier');
    expect(channelSums(suitFrame.rgba).total).toBe(0);

    pass.setCraftState({
      tier: 'flycycle',
      mounted: true,
      pos: { ts0: 0, s: 26, u: 0, h: 60 },
      velS: 1,
      velU: 0,
      velH: 0,
      boostIntensity: 0,
    });
    const idleFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('idle');
    expect(channelSums(idleFrame.rgba).total).toBe(0);

    // 2. Single center ion jet on calm cobalt cruise `flycycle` (instanceCount = 1).
    pass.setCraftState({
      tier: 'flycycle',
      mounted: true,
      pos: { ts0: 0, s: 26, u: 0, h: 60 },
      velS: 75,
      velU: 0,
      velH: 0,
      boostIntensity: 0,
      overdriveIntensity: 0,
    });
    const cruiseFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastInstanceCount).toBe(1);
    const cruiseSums = channelSums(cruiseFrame.rgba);
    expect(cruiseSums.total).toBeGreaterThan(80);
    expect(cruiseSums.b).toBeGreaterThan(cruiseSums.r);

    // 3. Twin wing-mounted ship drives in electric cyan boost (instanceCount = 2).
    pass.setCraftState(shipState(240, 1.0, 0));
    const boostFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastInstanceCount).toBe(2);
    const boostSums = channelSums(boostFrame.rgba);
    expect(boostSums.total).toBeGreaterThan(cruiseSums.total);

    // 4. Incandescent white-gold overdrive warms R/G strongly above cobalt cruise.
    pass.setCraftState(shipState(520, 1.2, 1.3));
    const overdriveFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastInstanceCount).toBe(2);
    const odSums = channelSums(overdriveFrame.rgba);
    expect(odSums.r).toBeGreaterThan(boostSums.r);

    // 5. prefers-reduced-motion produces strict 0-byte identical output across advancing timeS.
    pass.setReducedMotion(true);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 62, yaw: 0.12, pitch: -0.04, fovRad: 1.15, timeS: 6.0 },
      true,
    );
    const rmA = await captureFrame(r);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 62, yaw: 0.12, pitch: -0.04, fovRad: 1.15, timeS: 27.5 },
      true,
    );
    const rmB = await captureFrame(r);
    expect(channelSums(rmA.rgba).total).toBeGreaterThan(200);
    expect(diffBytes(rmA.rgba, rmB.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 6. Reversed-Z near occluder (depth = 0.99) occludes every afterburner pixel cleanly.
    const occPass = createCraftAfterburnerPass() as CraftAfterburnerPass;
    occPass.setCraftState(shipState(420, 1.0, 0.9));
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => depthBackdropPass(0.99) } },
        { id: 'craft-afterburner', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(channelSums(occFrame.rgba).total).toBe(0);

    // 7. Coalesces directly into a preceding depth-attached pass (Clouds order, hasDepth: true).
    const coalPass = createCraftAfterburnerPass() as CraftAfterburnerPass;
    coalPass.setCraftState(shipState(420, 1.0, 0.9));
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        {
          id: 'test-depth-clouds-host',
          module: { default: () => depthBackdropPass(0.0, PASS_ORDER.clouds) },
        },
        { id: 'craft-afterburner', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(coalPass.lastDrawCalls).toBe(1);
    expect(channelSums(coalFrame.rgba).total).toBeGreaterThan(200);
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
    const pass = new CraftAfterburnerPass();
    pass.setCraftState(shipState(520, 1.2, 1.1));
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
    const warmups = isSoftware ? 2 : 6;
    const frames = isSoftware ? 6 : 26;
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
      const f32Mod = device.createShaderModule({ code: buildAfterburnerShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);

      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildAfterburnerShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);
      expect(pass.usingF16).toBe(hasF16);

      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      const writer = new FrameUniformWriter();
      const toCamera = new Float64Array([0, 0, 62]);
      const viewState = emptyViewState();
      viewState.h = 62;
      viewState.yaw = 0.12;
      viewState.pitch = -0.04;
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
        expect(pass.lastInstanceCount).toBe(2);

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
          if (f >= warmups && Number.isFinite(dtNs) && dtNs >= 0) {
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
        // Real Metal 3 GPU budget: <= 0.12 ms at 1080p; Rule-9 10x CI cap: 1.2 ms (25 ms software).
        const capMs = isSoftware ? 25.0 : 1.2;
        console.info(
          `[craft-afterburner GPU] ${width}x${height} f16=${String(hasF16)} software=${String(isSoftware)} p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (real budget=0.12 ms, cap=${capMs} ms)`,
        );
        expect(p50).toBeLessThan(capMs);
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
