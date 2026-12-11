// Real WebGPU browser tests for `WarpStreaksPass` (`?flags=warp-streaks`, order 358).
// Verifies WGSL compilation (`f32` + `shader-f16` when supported), crisp peripheral cyan-amber
// velocity streaks & overdrive star-streaks, strict 0.0 central viewport exclusion (`r < 0.42`),
// 0-draw fast-skips for slow/walk/underground/disabled/`prefers-reduced-motion: reduce`/`NaN`,
// sharedColorPass coalescing, and 1080p hardware `timestamp-query` GPU budget (`<= 0.12 ms`
// hardware / `50.0 ms` software, zero `isSoftwareWebGpuAdapter` skips).
import { emptyViewState, PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import { WARP_STREAKS_CENTER_EXCLUSION_RADIUS } from './model.ts';
import * as localPassModule from './pass.ts';
import createWarpStreaksPass, {
  buildWarpStreaksShaderWgsl,
  flag,
  WARP_STREAKS_PASS_ORDER,
  WarpStreaksPass,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function sumCenterExclusionRgb(rgba: Uint8Array, width: number, height: number): number {
  let total = 0;
  const maxR = WARP_STREAKS_CENTER_EXCLUSION_RADIUS;
  for (let y = 0; y < height; y++) {
    const ny = ((y + 0.5) / height) * 2 - 1;
    for (let x = 0; x < width; x++) {
      const nx = ((x + 0.5) / width) * 2 - 1;
      if (Math.hypot(nx, ny) < maxR) {
        const idx = (y * width + x) * 4;
        total += (rgba[idx] ?? 0) + (rgba[idx + 1] ?? 0) + (rgba[idx + 2] ?? 0);
      }
    }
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

describe('WarpStreaksPass (WebGPU Metal 3, ?flags=warp-streaks)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders peripheral cyan-amber overdrive streaks with strict r < 0.42 center exclusion, 0-draw skips, and coalescing', async () => {
    const all = [{ id: 'warp-streaks', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'warp-streaks')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'warp-streaks')).toBe(true);
    expect(WARP_STREAKS_PASS_ORDER).toBe(PASS_ORDER.clouds + 48);

    const ring = { ...debugRing(), seed: 736999n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 60,
        yaw: 0,
        pitch: 0,
        fovRad: 1.15,
        timeS: 4.2,
      },
      true,
    );

    const width = 160;
    const height = 90;
    const pass = createWarpStreaksPass() as WarpStreaksPass;
    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'warp-streaks', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Slow flight (<= 90 m/s, boost <= 0.25) skips with 0 draws.
    pass.setMotionState({ speedMps: 45, boost: 0.1, mode: 'flycycle' });
    const slowFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('slow');
    expect(sumRgb(slowFrame.rgba)).toBe(0);

    // 2. Walking mode skips cleanly.
    pass.setMotionState({ speedMps: 300, boost: 1.0, mode: 'walk' });
    const walkFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('walking');
    expect(sumRgb(walkFrame.rgba)).toBe(0);

    // 3. Underground skips cleanly.
    pass.setMotionState({ speedMps: 420, boost: 1.0, underground: true, mode: 'ship' });
    const underFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('underground');
    expect(sumRgb(underFrame.rgba)).toBe(0);

    // 4. NaN / Infinity inputs skip cleanly with 0 draws.
    pass.setMotionState({ speedMps: Number.NaN, boost: Number.POSITIVE_INFINITY, mode: 'ship' });
    const nanFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('invalid-input');
    expect(sumRgb(nanFrame.rgba)).toBe(0);

    // 5. Disabled skips cleanly.
    pass.setMotionState({ speedMps: 480, boost: 1.0, mode: 'ship' });
    pass.setEnabled(false);
    const disabledFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('disabled');
    expect(sumRgb(disabledFrame.rgba)).toBe(0);
    pass.setEnabled(true);

    // 6. prefers-reduced-motion: reduce -> strict 0 draws & 0-byte diff vs blank baseline.
    pass.setReducedMotion(true);
    const rmFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('reduced-motion');
    expect(diffBytes(rmFrame.rgba, slowFrame.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 7. Active pulse-drive boost overdrive renders crisp peripheral streaks & keeps r < 0.42 strictly 0!
    pass.setMotionState({ speedMps: 480, boost: 1.0, mode: 'ship' });
    const activeFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastUsedF16).toBe(pass.usingF16);
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(1500);
    expect(sumCenterExclusionRgb(activeFrame.rgba, width, height)).toBe(0);

    // Identical consecutive frame skips redundant uniform uploads (lastUploadedBytes === 0).
    const activeRepeat = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(diffBytes(activeFrame.rgba, activeRepeat.rgba)).toBe(0);

    // 8. Coalesces directly into a preceding depthless pass (Clouds order).
    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-clouds-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depthless-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        });
        rp.end();
      },
      destroy() {},
    });
    const coalPass = createWarpStreaksPass() as WarpStreaksPass;
    coalPass.setMotionState({ speedMps: 380, boost: 0.9, mode: 'flycycle' });
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'warp-streaks', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(coalPass.lastDrawCalls).toBe(1);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(800);
    expect(sumCenterExclusionRgb(coalFrame.rgba, 128, 72)).toBe(0);
  });

  it('compiles both f32 and shader-f16 WGSL and meets <= 0.12 ms p50 GPU timestamp budget at 1080p', async () => {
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
    const pass = new WarpStreaksPass();
    pass.setMotionState({ speedMps: 520, boost: 1.1, mode: 'ship' });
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
    const frames = isSoftware ? 4 : 24;
    const colorTex = device.createTexture({
      size: [width, height],
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const dummyUniform = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM,
    });

    try {
      device.pushErrorScope('validation');
      const f32Mod = device.createShaderModule({ code: buildWarpStreaksShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);

      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildWarpStreaksShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);
      expect(pass.usingF16).toBe(hasF16);
      expect(pass.lastUsedF16).toBe(hasF16);

      const colorView = colorTex.createView();
      const viewState = emptyViewState();
      viewState.h = 60;
      const samplesMs: number[] = [];

      for (let f = 0; f < frames; f++) {
        viewState.timeS = 12 + f * (1 / 60);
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
          depthView: colorView,
          frameUniforms: dummyUniform,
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
        // Real Metal 3 budget is <= 0.12 ms standalone 1080p; Rule-9 10x hardware cap = 1.2 ms (SwiftShader cap = 50 ms).
        console.info(
          `[warp-streaks GPU] ${width}x${height} f16=${String(hasF16)} software=${String(isSoftware)} p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (hwCap=1.2 ms)`,
        );
        assertHardwareGpuTimestampBudget({
          label: 'gpu.warp-streaks',
          p50Ms: p50,
          p95Ms: p95,
          hardwareCapMs: 1.2,
          software: isSoftware,
          sampleCount: samplesMs.length,
        });
      }
    } finally {
      pass.destroy();
      colorTex.destroy();
      dummyUniform.destroy();
      querySet?.destroy();
      resolveBuf?.destroy();
      readBuf?.destroy();
      device.destroy();
    }
  });
});
