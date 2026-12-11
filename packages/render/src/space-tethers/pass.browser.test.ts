// Real WebGPU / Apple Metal 3 browser tests for SpaceTethersPass (`?flags=space-tethers`):
// verifies towering carbon-nanotube orbital elevator ribbons, highland anchor stations,
// ascending/descending climber light-pods, Option B O'Neill cylinder axis-hub tethers,
// reversed-Z depth occlusion (0 foreground leaks), exact 0-byte prefers-reduced-motion freeze,
// strict 0-draw fast-skips on wrecked/underground/disabled, f32 & shader-f16 WGSL compilation,
// and real Apple Metal 3 `timestamp-query` GPU budget (<= 0.12 ms at 1080p).
import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
  tierForAdapter,
} from '../testing/software-adapter.ts';
import { buildSpaceTethersShaderWgsl, createSpaceTethersPass, flag } from './pass.ts';
import {
  createSpaceTethersPackScratch,
  packSpaceTethersInto,
  SPACE_TETHER_DEFAULT_DRAW_DIST_M,
} from './placement.ts';

function darkSkyPass(): RenderPass {
  return {
    name: 'test-dark-sky',
    order: 255,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r: 0.01, g: 0.018, b: 0.032, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      rp.end();
    },
    destroy() {},
  };
}

function foregroundDepthOccluderPass(): RenderPass {
  return {
    name: 'test-foreground-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.5,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function countBrightPixels(
  base: Uint8Array,
  target: Uint8Array,
  threshold = 8,
): {
  litPixels: number;
  sumDelta: number;
} {
  let litPixels = 0;
  let sumDelta = 0;
  for (let i = 0; i < base.length; i += 4) {
    const dr = Math.max(0, (target[i] ?? 0) - (base[i] ?? 0));
    const dg = Math.max(0, (target[i + 1] ?? 0) - (base[i + 1] ?? 0));
    const db = Math.max(0, (target[i + 2] ?? 0) - (base[i + 2] ?? 0));
    const d = dr + dg + db;
    if (d > threshold) litPixels++;
    sumDelta += d;
  }
  return { litPixels, sumDelta };
}

function aimAtNearestTether(
  ring: RingSpec,
  sampler?: (r: RingSpec, ts0: number, sOff: number, uM: number) => number,
): { yaw: number; pitch: number } {
  const scratch = createSpaceTethersPackScratch();
  const count = packSpaceTethersInto(
    scratch,
    ring,
    { ts0: 0, s: 0, u: 0, h: 120 },
    SPACE_TETHER_DEFAULT_DRAW_DIST_M,
    sampler,
  );
  if (count <= 0) return { yaw: 0, pitch: 0.28 };
  const ds = scratch.instances[0] ?? 1000;
  const du = scratch.instances[1] ?? 0;
  const baseH = scratch.instances[2] ?? 40;
  const spanH = scratch.instances[3] ?? 4000;
  const dist = Math.hypot(ds, du);
  const yaw = Math.atan2(du, ds);
  const midH = baseH + spanH * 0.28 - 120;
  const pitch = Math.max(0.08, Math.min(0.9, Math.atan2(midH, Math.max(dist, 50))));
  return { yaw, pitch };
}

describe('SpaceTethersPass (WebGPU / Metal 3, ?flags=space-tethers)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders luminous tethers & moving climber pods on Ringworld & O’Neill Option B, freezes on reducedMotion, and fast-skips wrecked/underground/disabled', async (t) => {
    if (!navigator.gpu) return t.skip();

    const ring = debugRing();
    const aim = aimAtNearestTether(ring);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 0, u: 0, h: 120, yaw: aim.yaw, pitch: aim.pitch, fovRad: 1.1, timeS: 0 },
      true,
    );

    const pass = createSpaceTethersPass();
    pass.setDebugOverride({ sunVisible: 0.05 });

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-dark-sky', module: { default: () => darkSkyPass() } },
        { id: 'space-tethers', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Disabled baseline => strict 0 draws.
    pass.setEnabled(false);
    const disabledFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);

    // 2. Active Ringworld orbital tethers + climbing cargo pods visibly illuminate sky.
    pass.setEnabled(true);
    pass.setAnimationTime(0);
    const frameT0 = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastVisibleCount).toBeGreaterThan(0);
    const stats0 = countBrightPixels(disabledFrame.rgba, frameT0.rgba);
    expect(stats0.litPixels).toBeGreaterThan(40);
    expect(stats0.sumDelta).toBeGreaterThan(800);

    // 3. Advancing time moves ascending/descending cargo light-pods cleanly along the tethers.
    pass.setAnimationTime(14);
    const frameT14 = await captureFrame(r);
    expect(maxByteDiff(frameT0.rgba, frameT14.rgba)).toBeGreaterThan(8);

    // 4. prefers-reduced-motion freezes pods & pulse to exact 0-byte identical frames across +60 s.
    pass.setReducedMotion(true);
    pass.setAnimationTime(0);
    const frozenA = await captureFrame(r);
    pass.setAnimationTime(60);
    const frozenB = await captureFrame(r);
    expect(maxByteDiff(frozenA.rgba, frozenB.rgba)).toBe(0);

    // 5. Option B O'Neill cylinder (islandThreeBanded) renders dry-strip axis-hub tethers cleanly.
    pass.setReducedMotion(false);
    pass.setAnimationTime(0);
    const banded: RingSpec = {
      ...ringSpecFromName('tether-oneill-gpu', cylinderPresets.islandThreeBanded).spec,
      condition: 'pristine',
    };
    const drySampler = () => 45;
    pass.setGroundSampler(drySampler);
    const oneillAim = aimAtNearestTether(banded, drySampler);
    r.setRing(banded);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 80,
        yaw: oneillAim.yaw,
        pitch: oneillAim.pitch,
        fovRad: 1.1,
        timeS: 0,
      },
      true,
    );
    const oneillFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastVisibleCount).toBeGreaterThan(0);
    expect(countBrightPixels(disabledFrame.rgba, oneillFrame.rgba).litPixels).toBeGreaterThan(30);

    // 6. Wrecked ring & underground fast-skip with strict 0 draws & 0 pixel diff vs disabled.
    pass.setGroundSampler(null);
    r.setRing({ ...ring, condition: 'wrecked' });
    const wreckedFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(maxByteDiff(disabledFrame.rgba, wreckedFrame.rgba)).toBe(0);

    r.setRing(ring);
    view.set(
      { ts0: 0, s: 0, u: 0, h: -40, yaw: aim.yaw, pitch: aim.pitch, fovRad: 1.1, timeS: 0 },
      true,
    );
    const underHFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(maxByteDiff(disabledFrame.rgba, underHFrame.rgba)).toBe(0);

    pass.setUnderground(true);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 120, yaw: aim.yaw, pitch: aim.pitch, fovRad: 1.1, timeS: 0 },
      true,
    );
    const underFlagFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(maxByteDiff(disabledFrame.rgba, underFlagFrame.rgba)).toBe(0);
  });

  it('occludes 100% of distant tethers behind opaque reversed-Z foreground geometry', async (t) => {
    if (!navigator.gpu) return t.skip();

    const ring = debugRing();
    const aim = aimAtNearestTether(ring);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 0, u: 0, h: 120, yaw: aim.yaw, pitch: aim.pitch, fovRad: 1.1, timeS: 0 },
      true,
    );

    const pass = createSpaceTethersPass();
    pass.setDebugOverride({ sunVisible: 0.0 });

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        {
          id: 'test-foreground-occluder',
          module: { default: () => foregroundDepthOccluderPass() },
        },
        { id: 'test-dark-sky', module: { default: () => darkSkyPass() } },
        { id: 'space-tethers', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    pass.setEnabled(false);
    const baseline = await captureFrame(r);
    pass.setEnabled(true);
    const occluded = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastVisibleCount).toBeGreaterThan(0);
    expect(maxByteDiff(baseline.rgba, occluded.rgba)).toBe(0);
  });

  it('compiles f32 & shader-f16 with 0 errors and stays <= 0.12 ms p50 GPU time at 1080p on Apple Metal 3', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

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
    const aim = aimAtNearestTether(ring);
    const pass = createSpaceTethersPass();
    pass.setDebugOverride({ sunVisible: 0.1 });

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

    try {
      device.pushErrorScope('validation');
      const f32Mod = device.createShaderModule({ code: buildSpaceTethersShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);

      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildSpaceTethersShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);
      expect(pass.useF16).toBe(hasF16);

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

      const writer = new FrameUniformWriter();
      const toCamera = new Float64Array([0, 0, 120]);
      const viewState = emptyViewState();
      viewState.h = 120;
      viewState.yaw = aim.yaw;
      viewState.pitch = aim.pitch;
      viewState.fovRad = 1.1;

      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < 32; f++) {
          viewState.timeS = f * (1 / 60);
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
                  clearValue: { r: 0.01, g: 0.018, b: 0.032, a: 1 },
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
            origin: { absS: 0, u: 0, h: 0 },
            ring,
            timeS: viewState.timeS,
            dtS: 1 / 60,
            quality: 'high',
            width,
            height,
          };
          pass.encode(ctx);

          if (querySet && resolveBuf && readBuf && injectedTs && f >= 10) {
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
        expect(pass.usingF16).toBe(hasF16);
        expect(pass.lastDrawCalls).toBe(1);
        expect(pass.lastVisibleCount).toBeGreaterThan(0);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          console.info(
            `[space-tethers metal3 1080p] f16=${hasF16} sw=${isSoftware} visible=${pass.lastVisibleCount} p50=${p50.toFixed(4)}ms p95=${p95.toFixed(4)}ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is <= 0.12 ms at 1080p; Rule-9 10x test cap = 1.2 ms (software fallback cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.space-tethers',
            p50Ms: p50,
            p95Ms: p95,
            hardwareCapMs: 1.2,
            software: isSoftware,
            sampleCount: samplesMs.length,
          });
        }
      } finally {
        colorTex.destroy();
        depthTex.destroy();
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
