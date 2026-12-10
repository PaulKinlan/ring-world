import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  type RingSpec,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { RimLaunchPlumesPass } from './pass.ts';
import type { RimLaunchOverride } from './types.ts';

const W = 256;
const H = 192;

async function requestGpuDevice(): Promise<{
  readonly adapter: GPUAdapter;
  readonly device: GPUDevice;
} | null> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  const requiredFeatures: GPUFeatureName[] = [];
  if (adapter.features.has('shader-f16')) requiredFeatures.push('shader-f16');
  const device = await adapter.requestDevice({ requiredFeatures });
  return { adapter, device };
}

function makeOpenRing(density = 1.0): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261210n,
    atmosphere: { ...base.atmosphere, density },
  };
}

async function renderFrameRgba16f(
  device: GPUDevice,
  pass: RimLaunchPlumesPass,
  ring: RingSpec,
  opts: {
    readonly h?: number;
    readonly yaw?: number;
    readonly pitch?: number;
    readonly timeS?: number;
    readonly clearDepth?: number;
    readonly override?: RimLaunchOverride | null;
    readonly reducedMotion?: boolean;
  },
): Promise<{ readonly data: Uint16Array; readonly litPixels: number }> {
  const colorTex = device.createTexture({
    size: [W, H],
    format: SCENE_COLOR_FORMAT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const depthTex = device.createTexture({
    size: [W, H],
    format: 'depth32float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const frameBuf = device.createBuffer({
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const bytesPerRow = Math.ceil((W * 8) / 256) * 256;
  const readback = device.createBuffer({
    size: bytesPerRow * H,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

  try {
    pass.setRing(ring);
    pass.setReducedMotion(opts.reducedMotion === true);
    pass.setOverride(opts.override ?? null);

    const enc = device.createCommandEncoder();
    const clearPass = enc.beginRenderPass({
      colorAttachments: [
        {
          view: colorTex.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
      depthStencilAttachment: {
        view: depthTex.createView(),
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: opts.clearDepth ?? 0.0,
      },
    });
    clearPass.end();

    pass.encode({
      device,
      encoder: enc,
      colorView: colorTex.createView(),
      depthView: depthTex.createView(),
      frameUniforms: frameBuf,
      view: {
        ...emptyViewState(),
        h: opts.h ?? 80,
        yaw: opts.yaw ?? 0,
        pitch: opts.pitch ?? 0.24,
        fovRad: 1.0,
        timeS: opts.timeS ?? 12,
      },
      ring,
      timeS: opts.timeS ?? 12,
      width: W,
      height: H,
      quality: 'high',
    } as unknown as FrameContext);

    enc.copyTextureToBuffer({ texture: colorTex }, { buffer: readback, bytesPerRow }, [W, H, 1]);
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();

    await readback.mapAsync(GPUMapMode.READ);
    const mapped = new Uint16Array(readback.getMappedRange());
    const out = new Uint16Array(W * H * 4);
    const strideU16 = bytesPerRow / 2;
    let litPixels = 0;
    for (let y = 0; y < H; y++) {
      const rowOff = y * strideU16;
      const dstOff = y * W * 4;
      for (let x = 0; x < W; x++) {
        const r = mapped[rowOff + x * 4] ?? 0;
        const g = mapped[rowOff + x * 4 + 1] ?? 0;
        const b = mapped[rowOff + x * 4 + 2] ?? 0;
        const a = mapped[rowOff + x * 4 + 3] ?? 0;
        out[dstOff + x * 4] = r;
        out[dstOff + x * 4 + 1] = g;
        out[dstOff + x * 4 + 2] = b;
        out[dstOff + x * 4 + 3] = a;
        if (r > 0x2000 || g > 0x2000 || b > 0x2000) {
          litPixels++;
        }
      }
    }
    readback.unmap();
    return { data: out, litPixels };
  } finally {
    colorTex.destroy();
    depthTex.destroy();
    frameBuf.destroy();
    readback.destroy();
  }
}

function countDiffPixels(a: Uint16Array, b: Uint16Array): number {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
      diff++;
    }
  }
  return diff;
}

describe('RimLaunchPlumesPass WebGPU hardware verification', () => {
  it('renders spinward launch contrails & ion ribbons, depth-occludes cleanly, and freezes 0-byte under reducedMotion', async () => {
    const gpu = await requestGpuDevice();
    if (!gpu) return;
    const { adapter, device } = gpu;
    const isSoftware = isSoftwareWebGpuAdapter(adapter);

    device.pushErrorScope('validation');
    const pass = new RimLaunchPlumesPass();
    const atmoRing = makeOpenRing(1.0);
    await pass.init(device, atmoRing);

    try {
      const baseOverride: RimLaunchOverride = {
        corridorAzimuthRad: 0,
        intensity: 1.0,
      };

      // 1. Open sky atmospheric launch arc -> crisp visible plume + ship engine glint.
      const atmo = await renderFrameRgba16f(device, pass, atmoRing, {
        override: baseOverride,
        timeS: 10,
        clearDepth: 0.0,
      });
      expect(pass.lastDrawCalls).toBe(1);
      expect(atmo.litPixels).toBeGreaterThan(80);

      // 2. Vacuum ring (`density = 0`) renders tighter ion-exhaust ribbon differing from atmospheric spread.
      const vac = await renderFrameRgba16f(device, pass, makeOpenRing(0.0), {
        override: baseOverride,
        timeS: 10,
        clearDepth: 0.0,
      });
      expect(vac.litPixels).toBeGreaterThan(20);
      expect(countDiffPixels(atmo.data, vac.data)).toBeGreaterThan(50);

      // 3. Foreground reversed-Z depth (`0.5`) cleanly occludes launch trails (`0` lit pixels).
      const occluded = await renderFrameRgba16f(device, pass, atmoRing, {
        override: baseOverride,
        timeS: 10,
        clearDepth: 0.5,
      });
      expect(occluded.litPixels).toBe(0);

      // 4. Accessibility: `reducedMotion: true` yields exact 0-byte pixel diff & 0-byte upload across +600 s.
      const rmA = await renderFrameRgba16f(device, pass, atmoRing, {
        override: baseOverride,
        timeS: 10,
        reducedMotion: true,
      });
      const rmB = await renderFrameRgba16f(device, pass, atmoRing, {
        override: baseOverride,
        timeS: 610,
        reducedMotion: true,
      });
      expect(rmA.litPixels).toBeGreaterThan(80);
      expect(countDiffPixels(rmA.data, rmB.data)).toBe(0);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(pass.lastUsedF16).toBe(pass.usingF16);

      // 5. Real GPU encode+submit budget via `@arcward/perfkit` `measureBudget`.
      const colorTex = device.createTexture({
        size: [W, H],
        format: SCENE_COLOR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depthTex = device.createTexture({
        size: [W, H],
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      const frameBuf = device.createBuffer({
        size: FRAME_UNIFORMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      pass.setRing(atmoRing);
      pass.setReducedMotion(false);
      pass.setOverride(baseOverride);
      const perfView = { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.24, fovRad: 1.0, timeS: 10 };

      try {
        const m = await measureBudget(async () => {
          const enc = device.createCommandEncoder();
          pass.encode({
            device,
            encoder: enc,
            colorView,
            depthView,
            frameUniforms: frameBuf,
            view: perfView,
            ring: atmoRing,
            timeS: 10,
            width: W,
            height: H,
            quality: 'high',
          } as unknown as FrameContext);
          device.queue.submit([enc.finish()]);
          await device.queue.onSubmittedWorkDone();
        });
        console.info(
          `gpu.rim-launch-plumes.encode normalised = ${m.normalisedMs.toFixed(4)} ms/frame (sw=${isSoftware})`,
        );
        expect(m.normalisedMs).toBeLessThan(isSoftware ? 50.0 : 5.0);
      } finally {
        colorTex.destroy();
        depthTex.destroy();
        frameBuf.destroy();
      }
    } finally {
      pass.destroy();
    }

    const err = await device.popErrorScope();
    expect(err).toBeNull();
  });
});
