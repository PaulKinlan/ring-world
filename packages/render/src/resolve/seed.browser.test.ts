// Real-GPU WebGPU verification of zero-barrier subgroup resolve -> bloom seed
// and odd-Retina fusedQuarter bloom downsample (#4722, #4798).
import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  LIGHT_BLOCK_FLOATS,
  writeFrameUniforms,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../device/device.ts';
import { setResolveBloomSeedEnabled, supportsSubgroup32BloomSeed } from '../frame/bloom-seed.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { createPostPass } from '../post/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { ResolveHarness } from './harness.ts';
import { buildResolveSeedWgsl } from './pass.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  setResolveBloomSeedEnabled(true);
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

function makeFrameUniformBuffer(device: GPUDevice, width: number, height: number): GPUBuffer {
  const view = emptyViewState();
  view.yaw = 0;
  view.pitch = 0;
  view.fovRad = Math.PI / 3;
  const vp = mat4();
  const invVp = mat4();
  viewProjection(view.yaw, view.pitch, view.fovRad, width / height, vp);
  invert(vp, invVp);
  const data = new Float32Array(FRAME_UNIFORM_FLOATS);
  writeFrameUniforms(
    {
      viewProj: vp,
      invViewProj: invVp,
      originToCamera: [0, 0, 0, 2],
      ring: [1e8, 2e7, 3.5e5, 1],
      cameraRing: [0, 0, 2, 0],
      sunDir: [1, 0, 0, 1],
      sunColor: [1, 0.882, 0.828, 0.08],
      light: new Float32Array(LIGHT_BLOCK_FLOATS),
      viewport: [width, height, 1 / width, 1 / height],
      time: [0, 0.25, 0, 1],
    },
    data,
  );
  const buf = device.createBuffer({
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(buf, 0, data);
  return buf;
}

async function readRgba8(device: GPUDevice, texture: GPUTexture): Promise<Uint8Array> {
  const { width, height } = texture;
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const buf = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: buf, bytesPerRow }, { width, height });
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(buf.getMappedRange());
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
  }
  buf.unmap();
  buf.destroy();
  return out;
}

describe('subgroup resolve -> post bloom seed & odd-Retina fusedQuarter (WebGPU)', () => {
  it('runs csResolveSeed on SIMD32 subgroups with 0 validation errors and matches unseeded PostPass output', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const { device } = gpu;
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => {
      errors.push((e as GPUUncapturedErrorEvent).error.message);
    });
    cleanups.push(() => expect(errors, 'WebGPU validation errors').toEqual([]));

    const hasSubgroup32 = supportsSubgroup32BloomSeed(device);
    // Even smaller subgroups can validate the shader without dispatching it.
    if (device.features.has('subgroups')) {
      const code = buildResolveSeedWgsl(device.features.has('shader-f16'));
      const info = await device.createShaderModule({ code }).getCompilationInfo();
      expect(info.messages.filter((m) => m.type === 'error').map((m) => m.message)).toEqual([]);
    }

    const cases = [
      // 4-aligned viewport (exact 1:1 quarter-res sample grid with unseeded csDownFused).
      { w: 640, h: 512, scale: 1, maxMean: 0.05, maxPeak: 2 },
      // Upscaling pairs can cover either one or two distinct source texels.
      { w: 640, h: 512, scale: 0.75, maxMean: 0.05, maxPeak: 2 },
      // Odd-Retina-like viewport (both seeded csResolveSeed and unseeded odd fusedQuarter).
      { w: 607, h: 515, scale: 1, maxMean: 1.0, maxPeak: 32 },
    ] as const;

    for (const c of cases) {
      const renderPassOutput = async (seeded: boolean) => {
        setResolveBloomSeedEnabled(seeded);
        const harn = await ResolveHarness.create(device, {
          outputWidth: c.w,
          outputHeight: c.h,
          scale: c.scale,
        });
        const post = createPostPass();
        await post.init(device, skyPresetById('tuned').spec);
        post.setDials({ autoExposure: false, manualExposure: 1.0, grain: 0, bloom: 0.35 });
        const outTex = device.createTexture({
          size: { width: c.w, height: c.h },
          format: 'rgba8unorm',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });
        const frameUniforms = makeFrameUniformBuffer(device, c.w, c.h);
        try {
          for (let f = 0; f < 8; f++) {
            const enc = device.createCommandEncoder();
            const view = harn.frame(enc, f * (1 / 60));
            post.encodePost({
              encoder: enc,
              frameUniforms,
              sourceView: view,
              sourceWidth: c.w,
              sourceHeight: c.h,
              outputView: outTex.createView(),
              outputTexture: outTex,
              outputFormat: 'rgba8unorm',
              quality: 'high',
              frameIndex: f,
              dtS: 1 / 60,
            });
            device.queue.submit([enc.finish()]);
            if (f === 1) {
              await harn.pass.waitForPendingPipelines();
              await device.queue.onSubmittedWorkDone();
            }
          }
          await device.queue.onSubmittedWorkDone();
          const rgba = await readRgba8(device, outTex);
          return {
            rgba,
            usingSubgroups: harn.pass.usingSubgroups,
            seededFrames: harn.pass.seededFrames,
            bloomSeedFrames: post.bloomSeedFrames,
          };
        } finally {
          frameUniforms.destroy();
          outTex.destroy();
          post.destroy();
          harn.destroy();
        }
      };

      const seededRun = await renderPassOutput(true);
      const unseededRun = await renderPassOutput(false);

      expect(unseededRun.seededFrames).toBe(0);
      expect(unseededRun.bloomSeedFrames).toBe(0);

      if (hasSubgroup32) {
        expect(seededRun.usingSubgroups).toBe(true);
        expect(seededRun.seededFrames).toBeGreaterThan(0);
        expect(seededRun.bloomSeedFrames).toBe(seededRun.seededFrames);
      }

      let maxDiff = 0;
      let sumDiff = 0;
      const n = c.w * c.h * 3;
      for (let i = 0; i < c.w * c.h; i++) {
        for (let ch = 0; ch < 3; ch++) {
          const d = Math.abs(
            (seededRun.rgba[i * 4 + ch] ?? 0) - (unseededRun.rgba[i * 4 + ch] ?? 0),
          );
          if (d > maxDiff) maxDiff = d;
          sumDiff += d;
        }
      }
      const meanDiff = sumDiff / n;
      console.log(
        `[seed.browser] ${c.w}x${c.h} scale=${c.scale}: subgroups=${hasSubgroup32} seeded=${seededRun.seededFrames} consumed=${seededRun.bloomSeedFrames} meanDiff=${meanDiff.toFixed(4)}/255 maxDiff=${maxDiff}/255`,
      );
      expect(meanDiff).toBeLessThan(c.maxMean);
      expect(maxDiff).toBeLessThanOrEqual(c.maxPeak);
    }
  });
});
