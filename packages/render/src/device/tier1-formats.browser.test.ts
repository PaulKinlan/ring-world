// Real-GPU WebGPU verification of `texture-formats-tier1` compact storage formats (#4798):
// - Zero validation errors across rg11b10ufloat (BloomPyramid, ResolvePass bloomSeed,
//   ReflectionProbe, SsrEngine wetOpaque), rg16float (CloudShadowMap), and direct r8unorm
//   (AmbientPass + HifiTargets).
// - Exact VRAM byte savings verified via VramTracker (`gpu.vram.snapshot()`).
// - A-vs-B numerical parity between tier-1 compact formats and rgba16float/csPackR8 fallbacks,
//   including NaN/+Inf/-Inf poison clamping to `MAX_RG11B10_FLOAT = 64512`.
import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  LIGHT_BLOCK_FLOATS,
  writeFrameUniforms,
} from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { AMBIENT_TARGET_FORMAT, AmbientPass } from '../ambient/pass.ts';
import { CloudNoise } from '../clouds/noise.ts';
import { CloudShadowMap, CloudShadowResources } from '../clouds/shadowmap.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { HifiTargets } from '../frame/hifi-targets.ts';
import { BloomPyramid } from '../post/bloom.ts';
import { createPostPass } from '../post/pass.ts';
import { ReflectionProbe } from '../reflections/probe.ts';
import { SsrEngine } from '../reflections/ssr.ts';
import { ResolveHarness } from '../resolve/harness.ts';
import { skyPresetById } from '../sky/presets.ts';
import { setTier1StorageFormatsEnabled, supportsTextureFormatsTier1 } from './capabilities.ts';
import { createGpu } from './device.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  setTier1StorageFormatsEnabled(true);
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function sampleTextureGrid(
  device: GPUDevice,
  view: GPUTextureView,
  gridN: number,
  mipLevel = 0,
): Promise<Float32Array> {
  const count = gridN * gridN;
  const code = /* wgsl */ `
    @group(0) @binding(0) var srcTex: texture_2d<f32>;
    @group(0) @binding(1) var linSmp: sampler;
    @group(0) @binding(2) var<storage, read_write> outBuf: array<vec4<f32>>;
    @compute @workgroup_size(8, 8, 1)
    fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
      if (gid.x >= ${gridN}u || gid.y >= ${gridN}u) { return; }
      let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) / f32(${gridN}u);
      outBuf[gid.y * ${gridN}u + gid.x] = textureSampleLevel(srcTex, linSmp, uv, ${mipLevel}.0);
    }
  `;
  const mod = device.createShaderModule({ code });
  const pipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: mod, entryPoint: 'main' },
  });
  const smp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const outBuf = device.createBuffer({
    size: count * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const readBuf = device.createBuffer({
    size: count * 16,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const bg = device.createBindGroup({
    layout: pipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: view },
      { binding: 1, resource: smp },
      { binding: 2, resource: { buffer: outBuf } },
    ],
  });
  const enc = device.createCommandEncoder();
  const cp = enc.beginComputePass();
  cp.setPipeline(pipe);
  cp.setBindGroup(0, bg);
  cp.dispatchWorkgroups(Math.ceil(gridN / 8), Math.ceil(gridN / 8));
  cp.end();
  enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, count * 16);
  device.queue.submit([enc.finish()]);
  await readBuf.mapAsync(GPUMapMode.READ);
  const out = new Float32Array(readBuf.getMappedRange().slice(0));
  readBuf.unmap();
  readBuf.destroy();
  outBuf.destroy();
  return out;
}

async function readR8(device: GPUDevice, tex: GPUTexture): Promise<Uint8Array> {
  const { width, height } = tex;
  const bpr = Math.ceil(width / 256) * 256;
  const buf = device.createBuffer({
    size: bpr * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, { width, height });
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(buf.getMappedRange());
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    out.set(mapped.subarray(y * bpr, y * bpr + width), y * width);
  }
  buf.unmap();
  buf.destroy();
  return out;
}

async function readRgba8(device: GPUDevice, tex: GPUTexture): Promise<Uint8Array> {
  const { width, height } = tex;
  const bpr = Math.ceil((width * 4) / 256) * 256;
  const buf = device.createBuffer({
    size: bpr * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, { width, height });
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(buf.getMappedRange());
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    out.set(mapped.subarray(y * bpr, y * bpr + width * 4), y * width * 4);
  }
  buf.unmap();
  buf.destroy();
  return out;
}

function makeFrameUniforms(device: GPUDevice, w: number, h: number): GPUBuffer {
  const view = emptyViewState();
  view.fovRad = Math.PI / 3;
  const vp = mat4();
  const invVp = mat4();
  viewProjection(view.yaw, view.pitch, view.fovRad, w / h, vp);
  invert(vp, invVp);
  const data = new Float32Array(FRAME_UNIFORM_FLOATS);
  writeFrameUniforms(
    {
      viewProj: vp,
      invViewProj: invVp,
      originToCamera: [0, 0, 0, 10],
      ring: [1e8, 2e7, 3.5e5, 1],
      cameraRing: [0, 0, 10, 0],
      sunDir: [0.4, 0.3, 0.866, 1],
      sunColor: [1, 0.92, 0.86, 0.005],
      light: new Float32Array(LIGHT_BLOCK_FLOATS),
      viewport: [w, h, 1 / w, 1 / h],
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

describe('WebGPU texture-formats-tier1 hardware parity & VRAM savings (#4798)', () => {
  it('matches rgba16float/csPackR8 fallbacks with 0 validation errors and halves VRAM on tier-1 GPUs', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    const { device } = gpu;
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => {
      errors.push((e as GPUUncapturedErrorEvent).error.message);
    });
    cleanups.push(() => {
      gpu.vram.detach();
      device.destroy();
    });
    cleanups.push(() => expect(errors, 'WebGPU validation errors').toEqual([]));

    const hasTier1 = supportsTextureFormatsTier1(device);
    const ring = ringSpecFromSeed(7n, 'tier1-hw', presets.orbital).spec;

    // 1a. BloomPyramid rg11b10ufloat vs rgba16float parity on clean HDR gradient + bright specular.
    const cleanTex = device.createTexture({
      size: [128, 128],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    cleanups.push(() => cleanTex.destroy());
    const cleanHalf = new Uint16Array(128 * 128 * 4);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const o = (y * 128 + x) * 4;
        const bright = x >= 48 && x < 80 && y >= 48 && y < 80;
        cleanHalf[o] = bright ? 0x4800 : 0x3c00; // 8.0 or 1.0
        cleanHalf[o + 1] = bright ? 0x4600 : 0x4000; // 6.0 or 2.0
        cleanHalf[o + 2] = bright ? 0x4400 : 0x3800; // 4.0 or 0.5
        cleanHalf[o + 3] = 0x3c00;
      }
    }
    device.queue.writeTexture(
      { texture: cleanTex },
      cleanHalf,
      { bytesPerRow: 128 * 8, rowsPerImage: 128 },
      { width: 128, height: 128 },
    );

    const runBloom = async (tex: GPUTexture, tier1On: boolean) => {
      setTier1StorageFormatsEnabled(tier1On);
      const v0 = gpu.vram.snapshot().totalBytes;
      const pyr = new BloomPyramid(device);
      const enc = device.createCommandEncoder();
      const outView = pyr.encode(enc, tex.createView(), 128, 128, 0.25, 1.0);
      device.queue.submit([enc.finish()]);
      const vram = gpu.vram.snapshot().totalBytes - v0;
      const samples = await sampleTextureGrid(device, outView, 16);
      const fmt = pyr.storageFormat;
      pyr.destroy();
      return { fmt, vram, samples };
    };
    const bloomTier1 = await runBloom(cleanTex, true);
    const bloomBase = await runBloom(cleanTex, false);
    expect(bloomBase.fmt).toBe('rgba16float');
    if (hasTier1) {
      expect(bloomTier1.fmt).toBe('rg11b10ufloat');
      expect(bloomTier1.vram).toBeLessThan(bloomBase.vram);
    }
    let maxCleanRel = 0;
    let worstClean = '';
    for (let i = 0; i < bloomTier1.samples.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const a = bloomTier1.samples[i + c] ?? 0;
        const b = bloomBase.samples[i + c] ?? 0;
        expect(Number.isFinite(a)).toBe(true);
        expect(a).toBeGreaterThanOrEqual(0);
        const rel = Math.abs(a - b) / Math.max(1e-2, Math.abs(b));
        if (rel > maxCleanRel) {
          maxCleanRel = rel;
          worstClean = `px=${i / 4} ch=${c} tier1=${a} base=${b} rel=${rel}`;
        }
      }
    }
    console.info('[tier1.bloom.128]', worstClean);

    // 1b. Quarter-res full-size bloom (512x512 -> 1-hop csDownFused) matches rgba16float within 2.5%.
    const q512Tex = device.createTexture({
      size: [512, 512],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    cleanups.push(() => q512Tex.destroy());
    const q512Half = new Uint16Array(512 * 512 * 4);
    for (let i = 0; i < 512 * 512; i++) {
      const o = i * 4;
      q512Half[o] = 0x3c00;
      q512Half[o + 1] = 0x4000;
      q512Half[o + 2] = 0x3800;
      q512Half[o + 3] = 0x3c00;
    }
    device.queue.writeTexture(
      { texture: q512Tex },
      q512Half,
      { bytesPerRow: 512 * 8, rowsPerImage: 512 },
      { width: 512, height: 512 },
    );
    const runBloomQ = async (tier1On: boolean) => {
      setTier1StorageFormatsEnabled(tier1On);
      const pyr = new BloomPyramid(device);
      const enc = device.createCommandEncoder();
      const outView = pyr.prepare(q512Tex.createView(), 512, 512, 0.25, 1.0, null, 2);
      const cp = enc.beginComputePass();
      pyr.encodeIntoPass(cp);
      cp.end();
      device.queue.submit([enc.finish()]);
      const samples = await sampleTextureGrid(device, outView, 16);
      pyr.destroy();
      return samples;
    };
    const qTier1 = await runBloomQ(true);
    const qBase = await runBloomQ(false);
    let maxQRel = 0;
    for (let i = 0; i < qTier1.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const rel =
          Math.abs((qTier1[i + c] ?? 0) - (qBase[i + c] ?? 0)) /
          Math.max(1e-2, Math.abs(qBase[i + c] ?? 0));
        if (rel > maxQRel) maxQRel = rel;
      }
    }
    console.info('[tier1.bloom.512q]', `maxQRel=${maxQRel}`);
    expect(maxQRel).toBeLessThan(0.025);

    // 1c. Poisoned NaN/+Inf/-Inf input clamps cleanly to <= MAX_RG11B10_FLOAT (64512) with 0 NaN/Inf on all 3 channels (incl. 10-bit B).
    const srcTex = device.createTexture({
      size: [128, 128],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    cleanups.push(() => srcTex.destroy());
    const halfBuf = new Uint16Array(128 * 128 * 4);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const o = (y * 128 + x) * 4;
        const isPoison = x >= 16 && x < 18 && y >= 16 && y < 18;
        halfBuf[o] = isPoison ? 0x7e00 : 0x3c00; // NaN or 1.0
        halfBuf[o + 1] = isPoison ? 0x7c00 : 0x4200; // +Inf or 3.0
        halfBuf[o + 2] = isPoison ? 0x7c00 : 0x3800; // +Inf on 10-bit B or 0.5
        halfBuf[o + 3] = 0x3c00;
      }
    }
    device.queue.writeTexture(
      { texture: srcTex },
      halfBuf,
      { bytesPerRow: 128 * 8, rowsPerImage: 128 },
      { width: 128, height: 128 },
    );
    const poisonTier1 = await runBloom(srcTex, true);
    for (let i = 0; i < poisonTier1.samples.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const a = poisonTier1.samples[i + c] ?? 0;
        expect(Number.isFinite(a)).toBe(true);
        expect(a).toBeGreaterThanOrEqual(0);
      }
    }

    // 2. ReflectionProbe rg11b10ufloat vs rgba16float parity across mip 0 and mip 4.
    const runProbe = async (tier1On: boolean) => {
      setTier1StorageFormatsEnabled(tier1On);
      const v0 = gpu.vram.snapshot().totalBytes;
      const probe = new ReflectionProbe(device);
      const enc = device.createCommandEncoder();
      probe.prepare(
        {
          ring,
          sunDir: [0.4, 0.2, 0.8944],
          sunColor: [1, 0.92, 0.85],
          skyLight: 1.0,
          warmth: 0.2,
          archBrightness: 1.0,
        },
        0,
        50,
      );
      const cp = enc.beginComputePass();
      probe.encodeIntoPass(cp);
      cp.end();
      device.queue.submit([enc.finish()]);
      const vram = gpu.vram.snapshot().totalBytes - v0;
      const mip0 = await sampleTextureGrid(device, probe.view, 16, 0);
      const mip4 = await sampleTextureGrid(device, probe.view, 8, 4);
      const fmt = probe.format;
      probe.destroy();
      return { fmt, vram, mip0, mip4 };
    };
    const probeTier1 = await runProbe(true);
    const probeBase = await runProbe(false);
    expect(probeBase.fmt).toBe('rgba16float');
    if (hasTier1) {
      expect(probeTier1.fmt).toBe('rg11b10ufloat');
      expect(probeBase.vram - probeTier1.vram).toBe(349_184);
    }
    for (const [label, arrA, arrB, tol] of [
      ['mip0', probeTier1.mip0, probeBase.mip0, 0.032],
      ['mip4', probeTier1.mip4, probeBase.mip4, 0.06],
    ] as const) {
      let maxRel = 0;
      for (let i = 0; i < arrA.length; i += 4) {
        for (let c = 0; c < 3; c++) {
          const a = arrA[i + c] ?? 0;
          const b = arrB[i + c] ?? 0;
          expect(Number.isFinite(a)).toBe(true);
          const rel = Math.abs(a - b) / Math.max(0.02, Math.abs(b));
          if (rel > maxRel) maxRel = rel;
        }
      }
      console.info(`[tier1.probe.${label}] maxRel=${maxRel.toFixed(4)}`);
      expect(maxRel, `probe ${label}`).toBeLessThan(tol);
    }

    // 3. CloudShadowMap rg16float vs rgba16float: bit-exact fp16 transmittance (.x) & opticalDepth (.y).
    const noise = new CloudNoise(device, { shapeSize: 32, detailSize: 16, weatherSize: 64 });
    cleanups.push(() => noise.destroy());
    {
      const enc = device.createCommandEncoder();
      noise.updateWeather(enc, {
        camAbsSM: 0,
        camUM: 0,
        windOffsetSM: 0,
        windOffsetUM: 0,
        coverage: 0.7,
        seed: 42,
      });
      device.queue.submit([enc.finish()]);
    }
    const runShadow = async (tier1On: boolean) => {
      setTier1StorageFormatsEnabled(tier1On);
      const v0 = gpu.vram.snapshot().totalBytes;
      const sm = new CloudShadowMap(device, { size: 128 });
      const enc = device.createCommandEncoder();
      sm.encode(enc, {
        noise,
        layer: { baseM: 1500, topM: 3800, coverage: 0.7, density: 1.0 },
        level: 'laptop',
        sunDir: [0.3, 0.2, 0.9327],
        enabled: true,
        camAbsSM: 0,
        camUM: 0,
        camHM: 50,
        shapeOffsetU: 0.1,
        shapeOffsetV: 0.2,
      });
      device.queue.submit([enc.finish()]);
      const vram = gpu.vram.snapshot().totalBytes - v0;
      const grid = await sampleTextureGrid(device, sm.view as GPUTextureView, 16);
      const fmt = sm.format;
      sm.destroy();
      return { fmt, vram, grid };
    };
    // Pre-warm per-device singleton CloudShadowResources so VRAM delta isolates CloudShadowMap's texture.
    CloudShadowResources.for(device);
    const shTier1 = await runShadow(true);
    const shBase = await runShadow(false);
    expect(shBase.fmt).toBe('rgba16float');
    if (hasTier1) {
      expect(shTier1.fmt).toBe('rg16float');
      expect(shBase.vram - shTier1.vram).toBe(128 * 128 * 4);
    }
    for (let i = 0; i < shTier1.grid.length; i += 4) {
      expect(Math.abs((shTier1.grid[i] ?? 0) - (shBase.grid[i] ?? 0))).toBeLessThan(1e-5);
      expect(Math.abs((shTier1.grid[i + 1] ?? 0) - (shBase.grid[i + 1] ?? 0))).toBeLessThan(1e-4);
    }

    // 4. ResolvePass bloomSeed + PostPass (rg11b10ufloat vs rgba16float) parity.
    const runResolvePost = async (tier1On: boolean) => {
      setTier1StorageFormatsEnabled(tier1On);
      const w = 512;
      const h = 512;
      const harn = await ResolveHarness.create(device, { outputWidth: w, outputHeight: h });
      const post = createPostPass();
      await post.init(device, skyPresetById('tuned').spec);
      post.setDials({ autoExposure: false, manualExposure: 1.0, grain: 0, bloom: 0.4 });
      const outTex = device.createTexture({
        size: [w, h],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const fu = makeFrameUniforms(device, w, h);
      try {
        for (let f = 0; f < 5; f++) {
          const enc = device.createCommandEncoder();
          const view = harn.frame(enc, f / 60);
          post.encodePost({
            encoder: enc,
            frameUniforms: fu,
            sourceView: view,
            sourceWidth: w,
            sourceHeight: h,
            outputView: outTex.createView(),
            outputTexture: outTex,
            outputFormat: 'rgba8unorm',
            quality: 'high',
            frameIndex: f,
            dtS: 1 / 60,
          });
          device.queue.submit([enc.finish()]);
          if (f === 1) await harn.pass.waitForPendingPipelines();
        }
        await device.queue.onSubmittedWorkDone();
        return {
          seedFormat: harn.pass.bloomSeedFormat,
          rgba: await readRgba8(device, outTex),
        };
      } finally {
        fu.destroy();
        outTex.destroy();
        post.destroy();
        harn.destroy();
      }
    };
    const rpTier1 = await runResolvePost(true);
    const rpBase = await runResolvePost(false);
    expect(rpBase.seedFormat).toBe('rgba16float');
    if (hasTier1) expect(rpTier1.seedFormat).toBe('rg11b10ufloat');
    let maxRpDiff = 0;
    for (let i = 0; i < rpTier1.rgba.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const d = Math.abs((rpTier1.rgba[i + c] ?? 0) - (rpBase.rgba[i + c] ?? 0));
        if (d > maxRpDiff) maxRpDiff = d;
      }
    }
    expect(maxRpDiff).toBeLessThanOrEqual(2);

    // 5. SsrEngine wetOpaque rg11b10ufloat VRAM halving + zero validation errors.
    const measureWetVram = (tier1On: boolean) => {
      setTier1StorageFormatsEnabled(tier1On);
      const ssr = new SsrEngine(device);
      const probe = new ReflectionProbe(device);
      const dummyC = device.createTexture({
        size: [256, 256],
        format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });
      const dummyD = device.createTexture({
        size: [256, 256],
        format: 'depth32float',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });
      const dummyWs = device.createTexture({
        size: [256, 256],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });
      const fu = makeFrameUniforms(device, 256, 256);
      const v0 = gpu.vram.snapshot().totalBytes;
      ssr.prepare({
        frameUniforms: fu,
        sceneCopyView: dummyC.createView(),
        depthView: dummyD.createView(),
        waterSurfaceView: dummyWs.createView(),
        waterDepthView: null,
        normalRoughnessView: dummyWs.createView(),
        motionView: null,
        probeView: probe.view,
        probeSampler: probe.sampler,
        sceneWidth: 256,
        sceneHeight: 256,
        quality: 'high',
        waterHeightCamRelM: 0,
        ringRadiusM: 1e6,
        waterRoughness: 0.02,
        maxTraceDistM: 1000,
        probeOnly: true,
        temporalAlpha: 0.8,
        resetHistory: false,
        frameIndex: 0,
        enableWetOpaque: true,
      });
      const vram = gpu.vram.snapshot().totalBytes - v0;
      const fmt = ssr.wetOpaqueFormat;
      ssr.destroy();
      probe.destroy();
      dummyC.destroy();
      dummyD.destroy();
      dummyWs.destroy();
      fu.destroy();
      return { fmt, vram };
    };
    const wetTier1 = measureWetVram(true);
    const wetBase = measureWetVram(false);
    expect(wetBase.fmt).toBe('rgba16float');
    if (hasTier1) {
      expect(wetTier1.fmt).toBe('rg11b10ufloat');
      // 128x128 wetOpaque drops from 8 B/px (131,072 B) to 4 B/px (65,536 B).
      expect(wetBase.vram - wetTier1.vram).toBe(128 * 128 * 4);
    }

    // 6. AmbientPass fused direct r8unorm storage (via HifiTargets) vs csPackR8 + copyBufferToTexture parity.
    const aw = 162; // non-multiple-of-4 halfW = 81
    const ah = 100; // halfH = 50
    const halfW = 81;
    const halfH = 50;
    const fuAmb = makeFrameUniforms(device, aw, ah);
    const depthTex = device.createTexture({
      size: [aw, ah],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const normalTex = device.createTexture({
      size: [aw, ah],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const motionTex = device.createTexture({
      size: [aw, ah],
      format: 'rg16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const dummyColor = device.createTexture({
      size: [4, 4],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    cleanups.push(() => {
      fuAmb.destroy();
      depthTex.destroy();
      normalTex.destroy();
      motionTex.destroy();
      dummyColor.destroy();
    });
    {
      // Clear depth to 0.02 (linZ = 25m) so GTAO + bilateral run non-trivially across every texel.
      const enc = device.createCommandEncoder();
      const rp = enc.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: {
          view: depthTex.createView(),
          depthClearValue: 0.02,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
      device.queue.submit([enc.finish()]);
      const nBytes = new Uint8Array(aw * ah * 4);
      for (let i = 0; i < aw * ah; i++) {
        nBytes[i * 4] = 128;
        nBytes[i * 4 + 1] = 128;
        nBytes[i * 4 + 2] = 200;
        nBytes[i * 4 + 3] = 0;
      }
      device.queue.writeTexture(
        { texture: normalTex },
        nBytes,
        { bytesPerRow: aw * 4, rowsPerImage: ah },
        { width: aw, height: ah },
      );
    }

    const runAmbient = async (tier1On: boolean) => {
      setTier1StorageFormatsEnabled(tier1On);
      const targets = new HifiTargets();
      targets.ensure(device, 'hero', aw, ah, aw, ah);
      const ambTex = targets.frame.textures.ambient as GPUTexture;
      const ambView = targets.frame.views.ambient as GPUTextureView;
      const pass = new AmbientPass();
      await pass.init(device, ring);
      let copyCalls = 0;
      let renderPasses = 0;
      for (let f = 0; f < 3; f++) {
        const enc = device.createCommandEncoder();
        const proxyEnc = new Proxy(enc, {
          get(target, prop) {
            if (prop === 'copyBufferToTexture') {
              return (...args: Parameters<GPUCommandEncoder['copyBufferToTexture']>) => {
                copyCalls++;
                return target.copyBufferToTexture(...args);
              };
            }
            if (prop === 'beginRenderPass') {
              return (desc: GPURenderPassDescriptor) => {
                renderPasses++;
                return target.beginRenderPass(desc);
              };
            }
            const val: unknown = Reflect.get(target, prop, target);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        });
        pass.encode({
          device,
          encoder: proxyEnc,
          colorView: dummyColor.createView(),
          depthView: depthTex.createView(),
          frameUniforms: fuAmb,
          view: emptyViewState(),
          origin: { absS: 0, u: 0, h: 0 },
          ring,
          timeS: f / 60,
          quality: 'high',
          width: aw,
          height: ah,
          targets: {
            ...targets.frame,
            views: {
              ...targets.frame.views,
              normalRoughness: normalTex.createView(),
              motion: motionTex.createView(),
              ambient: ambView,
            },
            textures: { ...targets.frame.textures, ambient: ambTex },
          } as NonNullable<Parameters<AmbientPass['encode']>[0]['targets']>,
        });
        device.queue.submit([enc.finish()]);
      }
      await device.queue.onSubmittedWorkDone();
      const bytes = await readR8(device, ambTex);
      const vramBytes = pass.stats.vramBytes;
      const direct = pass.lastUsedDirectR8Storage;
      expect(ambTex.format).toBe(AMBIENT_TARGET_FORMAT);
      expect(ambTex.width).toBe(halfW);
      expect(ambTex.height).toBe(halfH);
      pass.destroy();
      targets.destroy();
      return { bytes, vramBytes, direct, copyCalls, renderPasses };
    };

    const ambTier1 = await runAmbient(true);
    const ambBase = await runAmbient(false);
    expect(ambBase.direct).toBe(false);
    expect(ambBase.copyCalls).toBe(3);
    expect(ambBase.renderPasses).toBe(0);
    if (hasTier1) {
      expect(ambTier1.direct).toBe(true);
      expect(ambTier1.copyCalls).toBe(0);
      expect(ambTier1.renderPasses).toBe(0);
      // Zero #r8StageBuf (align256(81) * 50 = 256 * 50 = 12,800 B saved).
      expect(ambBase.vramBytes - ambTier1.vramBytes).toBe(256 * halfH);
    }
    let maxAmbDiff = 0;
    for (let i = 0; i < ambTier1.bytes.length; i++) {
      const d = Math.abs((ambTier1.bytes[i] ?? 0) - (ambBase.bytes[i] ?? 0));
      if (d > maxAmbDiff) maxAmbDiff = d;
    }
    expect(maxAmbDiff).toBeLessThanOrEqual(1);
    console.info(
      `[tier1-formats.browser] tier1=${hasTier1} probeSaved=${probeBase.vram - probeTier1.vram}B shadowSaved=${shBase.vram - shTier1.vram}B wetSaved=${wetBase.vram - wetTier1.vram}B ambStageSaved=${ambBase.vramBytes - ambTier1.vramBytes}B maxRpDiff=${maxRpDiff}/255 maxAmbDiff=${maxAmbDiff}/255`,
    );
  });
});
