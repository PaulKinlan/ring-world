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
import {
  ORBITAL_RELAYS_SHADER_F16_WGSL,
  ORBITAL_RELAYS_SHADER_WGSL,
  OrbitalRelaysPass,
} from './pass.ts';
import type { OrbitalRelaysOverride } from './types.ts';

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

function makeOpenRing(): RingSpec {
  return { ...debugRing(), seed: 20261210n };
}

function makeOneillOptionB(): RingSpec {
  const base = debugRing();
  const radiusM = 3_200;
  return {
    ...base,
    seed: 20261210n,
    ends: 'caps',
    bands: 6,
    circumferenceM: Math.round(2 * Math.PI * radiusM),
    widthM: 32_000,
  };
}

async function renderFrameRgba16f(
  device: GPUDevice,
  pass: OrbitalRelaysPass,
  ring: RingSpec,
  opts: {
    readonly s?: number;
    readonly h?: number;
    readonly yaw?: number;
    readonly pitch?: number;
    readonly timeS?: number;
    readonly clearDepth?: number;
    readonly override?: OrbitalRelaysOverride | null;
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
        s: opts.s ?? 0,
        h: opts.h ?? 80,
        yaw: opts.yaw ?? 0,
        pitch: opts.pitch ?? 0.45,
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

describe('OrbitalRelaysPass WebGPU hardware verification', () => {
  it('renders orbital relay constellations & solar glints, masks Option B windows, occludes depth, and freezes 0-byte under reducedMotion', async () => {
    const gpu = await requestGpuDevice();
    if (!gpu) return;
    const { adapter, device } = gpu;
    const isSoftware = isSoftwareWebGpuAdapter(adapter);

    device.pushErrorScope('validation');
    const pass = new OrbitalRelaysPass();
    const ring = makeOpenRing();
    await pass.init(device, ring);

    try {
      const baseOverride: OrbitalRelaysOverride = { laneAzimuthRad: 0, intensity: 1.0 };

      // 1. Open sky -> crisp visible relay glints & traffic lanes.
      const sky = await renderFrameRgba16f(device, pass, ring, {
        override: baseOverride,
        timeS: 10,
        clearDepth: 0.0,
      });
      expect(pass.lastDrawCalls).toBe(1);
      expect(sky.litPixels).toBeGreaterThan(80);

      // 2. Motion across time moves satellites cleanly.
      const later = await renderFrameRgba16f(device, pass, ring, {
        override: baseOverride,
        timeS: 45,
        clearDepth: 0.0,
      });
      expect(countDiffPixels(sky.data, later.data)).toBeGreaterThan(40);

      // 3. Foreground reversed-Z depth (`0.5`) cleanly occludes orbital relays (`0` lit pixels).
      const occluded = await renderFrameRgba16f(device, pass, ring, {
        override: baseOverride,
        timeS: 10,
        clearDepth: 0.5,
      });
      expect(occluded.litPixels).toBe(0);

      // 4. Accessibility: `reducedMotion: true` yields exact 0-byte diff & 0 B GPU upload across +600 s.
      const rmA = await renderFrameRgba16f(device, pass, ring, {
        override: baseOverride,
        timeS: 10,
        reducedMotion: true,
      });
      const rmB = await renderFrameRgba16f(device, pass, ring, {
        override: baseOverride,
        timeS: 610,
        reducedMotion: true,
      });
      expect(rmA.litPixels).toBeGreaterThan(80);
      expect(countDiffPixels(rmA.data, rmB.data)).toBe(0);
      expect(pass.lastUploadedBytes).toBe(0);
      for (let i = 0; i < rmA.data.length; i++) {
        expect((rmA.data[i] ?? 0) & 0x7c00).not.toBe(0x7c00);
      }

      // 5. O'Neill Option B (both explicit bands=6 AND defaulted oneill-banded-v1) Window Strip vs Land Strip masking.
      const optB = makeOneillOptionB();
      const defaultedOptB = {
        ...optB,
        ends: 'caps' as const,
        generator: 'oneill-banded-v1',
        bands: undefined,
      } as unknown as RingSpec;
      const landBlocked = await renderFrameRgba16f(device, pass, optB, {
        s: optB.circumferenceM * 0.08,
        h: 10,
        yaw: 0,
        pitch: Math.PI * 0.47,
        override: { laneAzimuthRad: 0, intensity: 1.0 },
      });
      const windowOpen = await renderFrameRgba16f(device, pass, optB, {
        s: optB.circumferenceM * 0.25,
        h: 10,
        yaw: 0,
        pitch: Math.PI * 0.47,
        override: { laneAzimuthRad: 0, intensity: 1.0 },
      });
      expect(landBlocked.litPixels).toBe(0);
      expect(windowOpen.litPixels).toBeGreaterThan(200);

      const defLandBlocked = await renderFrameRgba16f(device, pass, defaultedOptB, {
        s: defaultedOptB.circumferenceM * 0.08,
        h: 10,
        yaw: 0,
        pitch: Math.PI * 0.47,
        override: { laneAzimuthRad: 0, intensity: 1.0 },
      });
      const defWindowOpen = await renderFrameRgba16f(device, pass, defaultedOptB, {
        s: defaultedOptB.circumferenceM * 0.25,
        h: 10,
        yaw: 0,
        pitch: Math.PI * 0.47,
        override: { laneAzimuthRad: 0, intensity: 1.0 },
      });
      expect(defLandBlocked.litPixels).toBe(0);
      expect(defWindowOpen.litPixels).toBeGreaterThan(200);
      expect(pass.lastBandPairs).toBe(3);

      // 5b. Both prebuilt f32 & f16 WGSL modules compile cleanly on Apple Metal 3.
      const f32Info = await device
        .createShaderModule({ code: ORBITAL_RELAYS_SHADER_WGSL })
        .getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toHaveLength(0);
      if (adapter.features.has('shader-f16')) {
        const f16Info = await device
          .createShaderModule({ code: ORBITAL_RELAYS_SHADER_F16_WGSL })
          .getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toHaveLength(0);
      }

      // 6. Real GPU encode+submit budget via `@arcward/perfkit` `measureBudget` (SwiftShader-safe).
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
      pass.setRing(ring);
      pass.setReducedMotion(false);
      pass.setOverride(baseOverride);
      const perfView = { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.45, fovRad: 1.0, timeS: 10 };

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
            ring,
            timeS: 10,
            width: W,
            height: H,
            quality: 'high',
          } as unknown as FrameContext);
          device.queue.submit([enc.finish()]);
          await device.queue.onSubmittedWorkDone();
        });
        console.info(
          `gpu.orbital-relays.encode normalised = ${m.normalisedMs.toFixed(4)} ms/frame (sw=${isSoftware})`,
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
