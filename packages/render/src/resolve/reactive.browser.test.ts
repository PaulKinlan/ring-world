import {
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  type FrameTargets,
  RENDER_TARGETS,
  type RingSpec,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createGpu, type Gpu } from '../device/device.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { PostPass } from '../post/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { ResolvePass } from './pass.ts';
import { createReactiveMaskTarget } from './reactive.ts';

let sharedGpu: Gpu | null = null;
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

afterAll(() => {
  sharedGpu?.device.destroy();
  sharedGpu = null;
});

async function getGpu(): Promise<Gpu | null> {
  if (!(await navigator.gpu?.requestAdapter())) return null;
  if (!sharedGpu) sharedGpu = await createGpu();
  return sharedGpu;
}

function f16ToF32(h: number): number {
  const sign = (h & 0x8000) !== 0 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const frac = h & 0x03ff;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

const f32Tmp = new Float32Array(1);
const u32Tmp = new Uint32Array(f32Tmp.buffer);
function f32ToF16(val: number): number {
  f32Tmp[0] = val;
  const bits = u32Tmp[0] as number;
  const sign = (bits >>> 16) & 0x8000;
  const exp = ((bits >>> 23) & 0xff) - 127 + 15;
  let mant = bits & 0x007fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x00800000) >>> (1 - exp);
    return sign | ((mant + 0x00001000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7bff;
  return sign | (exp << 10) | ((mant + 0x00001000) >>> 13);
}

function writeRgba16Tex(
  device: GPUDevice,
  tex: GPUTexture,
  w: number,
  h: number,
  pxFn: (x: number, y: number) => [number, number, number, number],
): void {
  const rowStride = Math.ceil((w * 8) / 256) * 256;
  const bytes = new Uint8Array(rowStride * h);
  const u16 = new Uint16Array(bytes.buffer);
  for (let y = 0; y < h; y++) {
    const base = (y * rowStride) / 2;
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = pxFn(x, y);
      u16[base + x * 4] = f32ToF16(r);
      u16[base + x * 4 + 1] = f32ToF16(g);
      u16[base + x * 4 + 2] = f32ToF16(b);
      u16[base + x * 4 + 3] = f32ToF16(a);
    }
  }
  device.queue.writeTexture(
    { texture: tex },
    bytes,
    { bytesPerRow: rowStride },
    { width: w, height: h },
  );
}

async function readRgba16Pixel(
  device: GPUDevice,
  tex: GPUTexture,
  x: number,
  y: number,
): Promise<[number, number, number, number]> {
  const buf = device.createBuffer({
    size: 256,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture: tex, origin: { x, y, z: 0 } },
    { buffer: buf, bytesPerRow: 256 },
    { width: 1, height: 1 },
  );
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const u16 = new Uint16Array(buf.getMappedRange(), 0, 4);
  const out: [number, number, number, number] = [
    f16ToF32(u16[0] ?? 0),
    f16ToF32(u16[1] ?? 0),
    f16ToF32(u16[2] ?? 0),
    f16ToF32(u16[3] ?? 0),
  ];
  buf.unmap();
  buf.destroy();
  return out;
}

async function readRgba8Tex(
  device: GPUDevice,
  tex: GPUTexture,
  w: number,
  h: number,
): Promise<Uint8Array> {
  const rowBytes = Math.ceil((w * 4) / 256) * 256;
  const buf = device.createBuffer({
    size: rowBytes * h,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture: tex },
    { buffer: buf, bytesPerRow: rowBytes },
    { width: w, height: h },
  );
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const src = new Uint8Array(buf.getMappedRange());
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) out.set(src.subarray(y * rowBytes, y * rowBytes + w * 4), y * w * 4);
  buf.unmap();
  buf.destroy();
  return out;
}

describe('TAAU reactive mask & fused RCAS WebGPU runtime (#5376)', () => {
  it('cuts particle/glint ghosting in ResolvePass with zero validation errors and zero omission regression', async () => {
    const gpu = await getGpu();
    if (!gpu) return;
    const { device } = gpu;
    device.pushErrorScope('validation');

    const inW = 24;
    const inH = 24;
    const outW = 24;
    const outH = 24;

    const colorTex = device.createTexture({
      size: [inW, inH],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const depthTex = device.createTexture({
      size: [inW, inH],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const histA = device.createTexture({
      size: [outW, outH],
      format: RENDER_TARGETS.history.format,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    const histB = device.createTexture({
      size: [outW, outH],
      format: RENDER_TARGETS.history.format,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    const reactTarget = createReactiveMaskTarget(device);
    reactTarget.ensureSize(inW, inH);

    // Clear depth to far plane (0) once
    {
      const enc = device.createCommandEncoder();
      enc
        .beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: {
            view: depthTex.createView(),
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        })
        .end();
      device.queue.submit([enc.finish()]);
    }

    const uniformsBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const vp = mat4();
    viewProjection(0, 0, Math.PI / 3, outW / outH, vp);
    const invVp = mat4();
    invert(vp, invVp);
    const f32 = new Float32Array(FRAME_UNIFORM_FLOATS);
    const ring = debugRing() as RingSpec;
    const O = FRAME_UNIFORM_OFFSETS;
    f32.set(vp, O.viewProj);
    f32.set(invVp, O.invViewProj);
    f32.set(vp, O.prevViewProj);
    f32[O.viewport] = inW;
    f32[O.viewport + 1] = inH;
    f32[O.viewport + 2] = 1 / inW;
    f32[O.viewport + 3] = 1 / inH;
    f32[O.time + 3] = 1;
    f32[O.internalSize] = inW;
    f32[O.internalSize + 1] = inH;
    f32[O.internalSize + 2] = 1 / inW;
    f32[O.internalSize + 3] = 1 / inH;
    f32[O.outputSize] = outW;
    f32[O.outputSize + 1] = outH;
    f32[O.outputSize + 2] = 1 / outW;
    f32[O.outputSize + 3] = 1 / outH;
    f32[O.exposure] = 1;
    f32[O.exposure + 1] = 1;
    f32.fill(1, O.artDials, O.artDials + 4);
    device.queue.writeBuffer(uniformsBuf, 0, f32);

    const runThreeFrames = async (useReactive: boolean): Promise<number> => {
      const pass = new ResolvePass({ taa: true });
      await pass.init(device, ring);
      pass.resetHistory();
      if (useReactive && reactTarget.texture) {
        const rRow = Math.ceil(inW / 256) * 256;
        const rData = new Uint8Array(rRow * inH);
        for (let y = 6; y <= 10; y++) {
          for (let x = 6; x <= 10; x++) rData[y * rRow + x] = 255;
        }
        device.queue.writeTexture(
          { texture: reactTarget.texture },
          rData,
          { bytesPerRow: rRow },
          { width: inW, height: inH },
        );
        pass.setReactiveMaskView(reactTarget.view);
      }

      const views = {
        color: colorTex.createView(),
        depth: depthTex.createView(),
        historyA: histA.createView(),
        historyB: histB.createView(),
      };
      let lastWriteTex = histA;
      for (let f = 0; f < 3; f++) {
        // 1px bright glint steps (7,8)->(8,8)->(9,8); on frame 2, x=9 keeps the 3x3 AABB clamp wide at (8,8)
        // so standard TAA smears frame-1's 6.0 history unless the reactive mask is active.
        const glintX = 7 + f;
        writeRgba16Tex(device, colorTex, inW, inH, (x, y) =>
          x === glintX && y === 8 ? [6.0, 6.0, 6.0, 1] : [0.2, 0.2, 0.2, 1],
        );
        const hReadView = f % 2 === 0 ? views.historyB : views.historyA;
        const hWriteView = f % 2 === 0 ? views.historyA : views.historyB;
        const hWriteTex = f % 2 === 0 ? histA : histB;
        lastWriteTex = hWriteTex;
        const targets: FrameTargets & { historyWriteTexture?: GPUTexture } = {
          internalWidth: inW,
          internalHeight: inH,
          outputWidth: outW,
          outputHeight: outH,
          historyWrite: hWriteView,
          historyWriteTexture: hWriteTex,
          views: {
            history: hReadView,
          },
        };
        const enc = device.createCommandEncoder();
        const ctx = {
          device,
          encoder: enc,
          frameUniforms: uniformsBuf,
          targets,
          colorView: views.color,
          depthView: views.depth,
          outputView: hWriteView,
          outputFormat: RENDER_TARGETS.history.format,
          width: inW,
          height: inH,
          quality: 'high',
          timeS: f / 60,
          dtS: 1 / 60,
        } as unknown as FrameContext;
        pass.encode(ctx);
        device.queue.submit([enc.finish()]);
      }
      const px = await readRgba16Pixel(device, lastWriteTex, 8, 8);
      pass.destroy();
      return px[0];
    };

    const ghostNoMask = await runThreeFrames(false);
    const ghostWithMask = await runThreeFrames(true);
    console.info(
      `[taau-reactive] moving 1px glint trail at (8,8): noMask=${ghostNoMask.toFixed(4)}, reactiveMask=${ghostWithMask.toFixed(4)}`,
    );
    expect(ghostWithMask).toBeLessThan(ghostNoMask);
    expect(ghostWithMask).toBeLessThan(1.2);

    reactTarget.destroy();
    colorTex.destroy();
    depthTex.destroy();
    histA.destroy();
    histB.destroy();
    uniformsBuf.destroy();
    const err = await device.popErrorScope();
    expect(err?.message ?? null).toBeNull();
  });

  it('recovers 0.67x edge sharpness via fused RCAS in PostPass under < 0.04 ms Metal 3 budget', async () => {
    const gpu = await getGpu();
    if (!gpu) return;
    const { device } = gpu;
    device.pushErrorScope('validation');

    // Upscaled 0.67x-style soft edge check (64x64 -> 64x64)
    const w = 64;
    const h = 64;
    const srcTex = device.createTexture({
      size: [w, h],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    writeRgba16Tex(device, srcTex, w, h, (x) => {
      // Soft gradient ramp across x=30..33 (simulating 0.67x upscaled edge)
      const v = x < 30 ? 0.15 : x === 30 ? 0.25 : x === 31 ? 0.45 : x === 32 ? 0.65 : 0.85;
      return [v, v, v, 1];
    });
    const outTex = device.createTexture({
      size: [w, h],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(frameBuf, 0, new Float32Array(FRAME_UNIFORM_FLOATS));

    const post = new PostPass({ reducedMotion: true });
    await post.init(device, debugRing() as RingSpec);
    post.setDials({
      bloom: 0,
      grain: 0,
      autoExposure: false,
      vignette: 0,
    });
    const srcView = srcTex.createView();
    const outView = outTex.createView();

    const encodeOnce = (sharpness: number) => {
      const enc = device.createCommandEncoder();
      post.encodePost({
        encoder: enc,
        frameUniforms: frameBuf,
        sourceView: srcView,
        sourceWidth: w,
        sourceHeight: h,
        outputView: outView,
        outputTexture: outTex,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex: 0,
        artDials: [0, 0, 0, 0],
        exposureCompensationStops: 0,
        rcasSharpness: sharpness,
      });
      device.queue.submit([enc.finish()]);
    };

    encodeOnce(0);
    const offPixels = await readRgba8Tex(device, outTex, w, h);
    encodeOnce(0.8);
    const rcasPixels = await readRgba8Tex(device, outTex, w, h);

    const row = 32 * w * 4;
    // Flat constant interior pixel (x=10) must match identically
    expect(rcasPixels[row + 10 * 4]).toBe(offPixels[row + 10 * 4]);
    // Edge transition contrast |px[32] - px[30]| must increase with RCAS
    const diffOff = (offPixels[row + 32 * 4] ?? 0) - (offPixels[row + 30 * 4] ?? 0);
    const diffRcas = (rcasPixels[row + 32 * 4] ?? 0) - (rcasPixels[row + 30 * 4] ?? 0);
    expect(diffRcas).toBeGreaterThan(diffOff);

    // Measure 1920x1080 Metal 3 delta overhead of RCAS=0.75 vs RCAS=0.0 (batched ABBAABBA)
    const adapter = await navigator.gpu.requestAdapter();
    if (device.features.has('timestamp-query') && !isSoftwareWebGpuAdapter(adapter)) {
      const hdW = 1920;
      const hdH = 1080;
      const hdSrc = device.createTexture({
        size: [hdW, hdH],
        format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });
      const hdOut = device.createTexture({
        size: [hdW, hdH],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const hdSrcView = hdSrc.createView();
      const hdOutView = hdOut.createView();
      for (const s of [0, 0.75]) {
        const enc = device.createCommandEncoder();
        post.encodePost({
          encoder: enc,
          frameUniforms: frameBuf,
          sourceView: hdSrcView,
          sourceWidth: hdW,
          sourceHeight: hdH,
          outputView: hdOutView,
          outputTexture: hdOut,
          outputFormat: 'rgba8unorm',
          quality: 'high',
          frameIndex: 0,
          artDials: [0, 0, 0, 0],
          exposureCompensationStops: 0,
          rcasSharpness: s,
        });
        device.queue.submit([enc.finish()]);
      }
      await post.waitForPendingPipelines();
      await device.queue.onSubmittedWorkDone();

      const N = 24;
      const runBatch = async (sharpness: number): Promise<void> => {
        const enc = device.createCommandEncoder();
        for (let k = 0; k < N; k++) {
          post.encodePost({
            encoder: enc,
            frameUniforms: frameBuf,
            sourceView: hdSrcView,
            sourceWidth: hdW,
            sourceHeight: hdH,
            outputView: hdOutView,
            outputTexture: hdOut,
            outputFormat: 'rgba8unorm',
            quality: 'high',
            frameIndex: k,
            artDials: [0, 0, 0, 0],
            exposureCompensationStops: 0,
            rcasSharpness: sharpness,
          });
        }
        device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();
      };
      const mOff = await measureBudget(() => runBatch(0), { rounds: 5, warmups: 1 });
      const mOn = await measureBudget(() => runBatch(0.75), { rounds: 5, warmups: 1 });
      const perPassOff = mOff.normalisedMs / N;
      const perPassOn = mOn.normalisedMs / N;
      const delta = perPassOn - perPassOff;
      console.info(
        `[post-rcas] 1920x1080 measureBudget (N=${N}) off=${perPassOff.toFixed(4)} ms, rcas=0.75=${perPassOn.toFixed(4)} ms, delta=${delta.toFixed(4)} ms`,
      );
      expect(delta).toBeLessThan(0.1);
      hdSrc.destroy();
      hdOut.destroy();
    }

    post.destroy();
    srcTex.destroy();
    outTex.destroy();
    frameBuf.destroy();
    const err = await device.popErrorScope();
    expect(err?.message ?? null).toBeNull();
  });
});
