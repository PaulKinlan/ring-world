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
  BUILDERS_GATE_SHADER_F16_WGSL,
  BUILDERS_GATE_SHADER_WGSL,
  BuildersGatePass,
} from './pass.ts';
import type { BuildersGateState } from './types.ts';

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
  return { ...debugRing(), seed: 42n };
}

function makeOneillOptionB(): RingSpec {
  const base = debugRing();
  const radiusM = 3_200;
  return {
    ...base,
    seed: 108n,
    ends: 'caps',
    bands: 6,
    circumferenceM: Math.round(2 * Math.PI * radiusM),
    widthM: 32_000,
  };
}

async function renderFrameRgba16f(
  device: GPUDevice,
  pass: BuildersGatePass,
  ring: RingSpec,
  opts: {
    readonly h?: number;
    readonly yaw?: number;
    readonly pitch?: number;
    readonly s?: number;
    readonly timeS?: number;
    readonly clearDepth?: number;
    readonly state?: BuildersGateState | null;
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
    pass.setGateState(opts.state ?? null);

    const enc = device.createCommandEncoder();
    // Clear color to black and depth to `clearDepth` (0.0 = open sky in reversed-Z).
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

    const ctx = {
      device,
      encoder: enc,
      colorView: colorTex.createView(),
      depthView: depthTex.createView(),
      frameUniforms: frameBuf,
      view: {
        ...emptyViewState(),
        s: opts.s ?? 0,
        u: 0,
        h: opts.h ?? 120,
        yaw: opts.yaw ?? 0,
        pitch: opts.pitch ?? 0,
        fovRad: 1.1,
        timeS: opts.timeS ?? 12,
      },
      ring,
      timeS: opts.timeS ?? 12,
      width: W,
      height: H,
      quality: 'high',
    } as unknown as FrameContext;

    pass.encode(ctx);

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
        // Half-float `0x2400` ~= 0.0156; non-zero luminous portal pixel.
        if (r > 0x2400 || g > 0x2400 || b > 0x2400) {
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

describe('BuildersGatePass WebGPU hardware verification', () => {
  it('renders Builders’ Jump Gate portal, depth-occludes cleanly, responds to charge/jump, and freezes 0-byte under reducedMotion', async () => {
    const gpu = await requestGpuDevice();
    if (!gpu) return;
    const { adapter, device } = gpu;
    const isSoftware = isSoftwareWebGpuAdapter(adapter);

    device.pushErrorScope('validation');
    const pass = new BuildersGatePass();
    const ring = makeOpenRing();
    await pass.init(device, ring);

    try {
      const baseState: BuildersGateState = {
        gateDir: [1, 0, 0],
        charge: 0.85,
        jumpProgress: 0.0,
        angularRadiusRad: 0.14,
      };

      // 1. Open sky -> crisp visible portal & Einstein ring.
      const sky = await renderFrameRgba16f(device, pass, ring, {
        state: baseState,
        timeS: 10,
        clearDepth: 0.0,
      });
      expect(pass.lastDrawCalls).toBe(1);
      expect(sky.litPixels).toBeGreaterThan(250);

      // 2. Foreground terrain depth (0.5 in reversed-Z) -> cleanly occluded (`0` lit pixels).
      const occluded = await renderFrameRgba16f(device, pass, ring, {
        state: baseState,
        timeS: 10,
        clearDepth: 0.5,
      });
      expect(occluded.litPixels).toBe(0);

      // 3. Inter-ring jump dilation (`jumpProgress = 0.85`) expands portal brightly.
      const jumping = await renderFrameRgba16f(device, pass, ring, {
        state: { ...baseState, jumpProgress: 0.85, targetStarRgb: [1.0, 0.72, 0.36] },
        timeS: 10,
        clearDepth: 0.0,
      });
      expect(jumping.litPixels).toBeGreaterThan(sky.litPixels);
      expect(countDiffPixels(sky.data, jumping.data)).toBeGreaterThan(200);

      // 4. Accessibility: `reducedMotion: true` yields exact 0-byte pixel diff & 0-byte uniform upload across +700 s.
      const rmA = await renderFrameRgba16f(device, pass, ring, {
        state: baseState,
        timeS: 10,
        reducedMotion: true,
      });
      const rmB = await renderFrameRgba16f(device, pass, ring, {
        state: baseState,
        timeS: 777,
        reducedMotion: true,
      });
      expect(rmA.litPixels).toBeGreaterThan(250);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(pass.usingF16).toBe(pass.lastUsedF16);
      expect(countDiffPixels(rmA.data, rmB.data)).toBe(0);

      // 5. O'Neill Option B (including defaulted omitted `bands` on `oneill-banded-v1`) barrel mask vs orbital exterior space.
      const optB = makeOneillOptionB();
      const defaultedOptB: RingSpec = {
        ...optB,
        bands: undefined,
        generator: 'oneill-banded-v1',
      };
      const landBlocked = await renderFrameRgba16f(device, pass, defaultedOptB, {
        s: defaultedOptB.circumferenceM * 0.25,
        h: 10,
        yaw: 0,
        pitch: Math.PI * 0.45,
        state: { gateDir: [0, 0, 1], charge: 0.9, angularRadiusRad: 0.14 },
      });
      expect(pass.lastHabitatMode).toBe('oneill-option-b');
      expect(pass.lastBandPairs).toBe(3);
      const windowOpen = await renderFrameRgba16f(device, pass, defaultedOptB, {
        s: defaultedOptB.circumferenceM * 0.08,
        h: 10,
        yaw: 0,
        pitch: Math.PI * 0.45,
        state: { gateDir: [0, 0, 1], charge: 0.9, angularRadiusRad: 0.14 },
      });
      expect(windowOpen.litPixels).toBeGreaterThan(landBlocked.litPixels + 150);

      // Verify both f32 & conditional shader-f16 WGSL compile cleanly with 0 errors.
      const mod32 = device.createShaderModule({ code: BUILDERS_GATE_SHADER_WGSL });
      const info32 = await mod32.getCompilationInfo();
      expect(info32.messages.filter((m) => m.type === 'error')).toEqual([]);
      if (adapter.features.has('shader-f16')) {
        const mod16 = device.createShaderModule({ code: BUILDERS_GATE_SHADER_F16_WGSL });
        const info16 = await mod16.getCompilationInfo();
        expect(info16.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      // 6. Real GPU encode+submit budget via `@arcward/perfkit` `measureBudget`.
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
      pass.setGateState(baseState);
      const perfView = { ...emptyViewState(), h: 120, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 12 };

      try {
        // Real budget: < 0.5 ms warm GPU encode+submit; Rule-9 CI guard at 10x (5.0 ms).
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
            timeS: 12,
            width: W,
            height: H,
            quality: 'high',
          } as unknown as FrameContext);
          device.queue.submit([enc.finish()]);
          await device.queue.onSubmittedWorkDone();
        });
        console.info(
          `gpu.builders-gate.encode normalised = ${m.normalisedMs.toFixed(4)} ms/frame (sw=${isSoftware})`,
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
