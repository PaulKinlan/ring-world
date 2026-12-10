import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  LIGHT_BLOCK_FLOATS,
  writeFrameUniforms,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../device/device.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { skyPresetById } from '../sky/presets.ts';
import { BLOOM_WGSL, BloomPyramid, DEFAULT_FIREFLY_STRENGTH } from './bloom.ts';
import {
  adaptExposure,
  DEFAULT_EXPOSURE_CONFIG,
  EXPOSURE_HISTOGRAM_WGSL,
  EXPOSURE_REDUCE_WGSL,
  EXPOSURE_STATE_BYTES,
} from './exposure.ts';
import * as localPassModule from './pass.ts';
import { createPostPass, flag as postFlag } from './pass.ts';
import { DEMO_BLOOM_MIX, demoPostReference, POST_TONEMAP_WGSL } from './tonemap.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);

function f32ToF16(val: number): number {
  f32Scratch[0] = val;
  const bits = u32Scratch[0] as number;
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

function f16ToF32(h: number): number {
  const sign = (h & 0x8000) !== 0 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const frac = h & 0x03ff;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

function uploadHdrTexture(
  device: GPUDevice,
  width: number,
  height: number,
  fill: (x: number, y: number) => readonly [number, number, number],
): GPUTexture {
  const bytesPerRow = Math.ceil((width * 8) / 256) * 256;
  const data = new Uint16Array((bytesPerRow / 2) * height);
  const one = f32ToF16(1);
  for (let y = 0; y < height; y++) {
    const row = (y * bytesPerRow) / 2;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = fill(x, y);
      const o = row + x * 4;
      data[o] = f32ToF16(r);
      data[o + 1] = f32ToF16(g);
      data[o + 2] = f32ToF16(b);
      data[o + 3] = one;
    }
  }
  const tex = device.createTexture({
    size: { width, height },
    format: 'rgba16float',
    usage:
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_DST |
      GPUTextureUsage.COPY_SRC |
      GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.writeTexture({ texture: tex }, data, { bytesPerRow }, { width, height });
  return tex;
}

async function readF32Buffer(device: GPUDevice, src: GPUBuffer, byteLength: number) {
  const staging = device.createBuffer({
    size: byteLength,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(src, 0, staging, 0, byteLength);
  device.queue.submit([enc.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const out = new Float32Array(staging.getMappedRange().slice(0));
  staging.unmap();
  staging.destroy();
  return out;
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

async function readRgba16Center(
  device: GPUDevice,
  texture: GPUTexture,
  x: number,
  y: number,
): Promise<[number, number, number]> {
  const bytesPerRow = 256;
  const buf = device.createBuffer({
    size: bytesPerRow,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture, origin: { x, y } },
    { buffer: buf, bytesPerRow },
    { width: 1, height: 1 },
  );
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const u16 = new Uint16Array(buf.getMappedRange());
  const rgb: [number, number, number] = [
    f16ToF32(u16[0] ?? 0),
    f16ToF32(u16[1] ?? 0),
    f16ToF32(u16[2] ?? 0),
  ];
  buf.unmap();
  buf.destroy();
  return rgb;
}

function makeFrameUniformBuffer(
  device: GPUDevice,
  width: number,
  height: number,
  opts?: {
    yaw?: number;
    sunDir?: readonly [number, number, number];
    sunRadius?: number;
    sunVisible?: number;
  },
): GPUBuffer {
  const view = emptyViewState();
  view.yaw = opts?.yaw ?? 0;
  view.pitch = 0;
  view.fovRad = Math.PI / 3;
  const vp = mat4();
  const invVp = mat4();
  viewProjection(view.yaw, view.pitch, view.fovRad, width / height, vp);
  invert(vp, invVp);
  const sun = opts?.sunDir ?? [1, 0, 0];
  const data = new Float32Array(FRAME_UNIFORM_FLOATS);
  writeFrameUniforms(
    {
      viewProj: vp,
      invViewProj: invVp,
      originToCamera: [0, 0, 0, 2],
      ring: [1e8, 2e7, 3.5e5, 1],
      cameraRing: [0, 0, 2, 0],
      sunDir: [sun[0], sun[1], sun[2], opts?.sunVisible ?? 1],
      sunColor: [1, 0.882, 0.828, opts?.sunRadius ?? 0.08],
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

describe('render-post (WebGPU)', () => {
  it('is discovered behind ?flags=render-post at order 850', () => {
    const all = [{ id: 'post', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'post');
    expect(entry?.module.flag).toBe(postFlag);
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'post')).toBe(false);
    expect(enabledPasses(all, new Set([postFlag])).some((e) => e.id === 'post')).toBe(true);
    expect(entry?.module.default().order).toBe(850);
  });

  it('compiles all post WGSL modules with zero errors', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const modules = [
      ['exposure-hist', EXPOSURE_HISTOGRAM_WGSL],
      ['exposure-reduce', EXPOSURE_REDUCE_WGSL],
      ['bloom', BLOOM_WGSL],
      ['tonemap', POST_TONEMAP_WGSL],
    ] as const;
    for (const [label, code] of modules) {
      const mod = gpu.device.createShaderModule({ label, code });
      const info = await mod.getCompilationInfo();
      const errs = info.messages.filter((m) => m.type === 'error');
      expect(errs, `${label}: ${errs.map((e) => e.message).join('; ')}`).toEqual([]);
    }
  });

  it('meters exposure, adapts faster upward than downward, and excludes the star disc', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const { device } = gpu;
    const ring = {
      ...skyPresetById('tuned').spec,
      star: { ...skyPresetById('tuned').spec.star, angularRadiusRad: 0.08 },
    };
    const pass = createPostPass();
    await pass.init(device, ring);
    cleanups.push(() => pass.destroy());

    const w = 64;
    const h = 64;
    const darkTex = uploadHdrTexture(device, w, h, () => [0.25, 0.25, 0.25]);
    const brightTex = uploadHdrTexture(device, w, h, () => [4.0, 4.0, 4.0]);
    const starTex = uploadHdrTexture(device, w, h, (x, y) => {
      const dx = x - w / 2 + 0.5;
      const dy = y - h / 2 + 0.5;
      return dx * dx + dy * dy <= 100 ? [500, 500, 500] : [0.25, 0.25, 0.25];
    });
    const outTex = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    // Facing +s (`yaw = 0` looks along +x in Arcward local coordinates: [1, 0, 0]).
    const frameBuf = makeFrameUniformBuffer(device, w, h, {
      yaw: 0,
      sunDir: [1, 0, 0],
      sunRadius: 0.08,
      sunVisible: 1,
    });
    cleanups.push(() => {
      darkTex.destroy();
      brightTex.destroy();
      starTex.destroy();
      outTex.destroy();
      frameBuf.destroy();
    });

    const run = (src: GPUTexture, dtS: number, idx: number) => {
      const enc = device.createCommandEncoder();
      pass.encodePost({
        encoder: enc,
        frameUniforms: frameBuf,
        sourceView: src.createView(),
        sourceWidth: w,
        sourceHeight: h,
        outputView: outTex.createView(),
        outputTexture: outTex,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex: idx,
        dtS,
      });
      device.queue.submit([enc.finish()]);
    };

    const stateBuf = pass.exposureStateBuffer as GPUBuffer;
    // Frame 0 snaps to dark scene (lum = 0.25 -> exposure ≈ 0.18 / 0.25 = 0.72 within half a bin).
    run(darkTex, 0, 0);
    const sDark = await readF32Buffer(device, stateBuf, EXPOSURE_STATE_BYTES);
    const expDark = sDark[0] as number;
    expect(expDark).toBeGreaterThan(DEFAULT_EXPOSURE_CONFIG.keyValue / 0.28);
    expect(expDark).toBeLessThan(DEFAULT_EXPOSURE_CONFIG.keyValue / 0.22);

    // Same background with a blazing 500-radiance star disc right at screen centre must not shift target.
    run(starTex, 0, 1);
    const sStar = await readF32Buffer(device, stateBuf, EXPOSURE_STATE_BYTES);
    expect(sStar[2]).toBeCloseTo(expDark, 3);

    // Step 1 s into a 16x brighter scene (lum = 4.0) — verifies adaptUpTauS = 1.0 s.
    run(brightTex, 1.0, 2);
    const sUp = await readF32Buffer(device, stateBuf, EXPOSURE_STATE_BYTES);
    const targetBright = sUp[2] as number;
    const expectedUp = adaptExposure(expDark, targetBright, 1.0, 1.0, 3.0);
    expect(sUp[0]).toBeCloseTo(expectedUp, 4);

    // Reset at bright scene and step 1 s back into dark scene — verifies slower adaptDownTauS = 3.0 s.
    pass.resetExposure();
    run(brightTex, 0, 3);
    const sBright = await readF32Buffer(device, stateBuf, EXPOSURE_STATE_BYTES);
    const expBright = sBright[0] as number;
    run(darkTex, 1.0, 4);
    const sDown = await readF32Buffer(device, stateBuf, EXPOSURE_STATE_BYTES);
    const expectedDown = adaptExposure(expBright, expDark, 1.0, 1.0, 3.0);
    expect(sDown[0]).toBeCloseTo(expectedDown, 4);

    // Night sky radiance (~0.0061 linear) clamps cleanly at pass.exposureRange.maxExposure (#579)
    // instead of blowing exposure up to ~keyValue / 0.0061 (~79x).
    const nightTex = uploadHdrTexture(device, w, h, () => [0.0061, 0.0061, 0.0061]);
    cleanups.push(() => nightTex.destroy());
    pass.resetExposure();
    run(nightTex, 0, 5);
    const sNight = await readF32Buffer(device, stateBuf, EXPOSURE_STATE_BYTES);
    expect(sNight[0]).toBeCloseTo(pass.exposureRange.maxExposure, 4);
    expect(sNight[0]).toBeLessThan(3.2);
  });

  it('conserves energy on uniform bloom fields, suppresses fireflies, matches demo POST within 2%, and calls flash hook last', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const { device } = gpu;
    const w = 64;
    const h = 64;

    // 1. Uniform bloom energy conservation and tone map parity against demos/proof-of-look POST.
    const hdrColor = [1.2, 0.78, 0.42] as const;
    const uniformTex = uploadHdrTexture(device, w, h, () => hdrColor);
    const fireflyTex = uploadHdrTexture(device, w, h, (x, y) =>
      x === 32 && y === 32 ? [1000, 1000, 1000] : [1, 1, 1],
    );
    const outTex = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
    });
    const frameBuf = makeFrameUniformBuffer(device, w, h);
    const bloom = new BloomPyramid(device);
    const pass = createPostPass();
    await pass.init(device, skyPresetById('tuned').spec);
    cleanups.push(() => {
      uniformTex.destroy();
      fireflyTex.destroy();
      outTex.destroy();
      frameBuf.destroy();
      bloom.destroy();
      pass.destroy();
    });

    // Compare uniform bloom mip 0 directly via copy? Read through BloomPyramid output view via a copyable mip isn't set,
    // so run level-0 Karis check through PostToneMap with neutral grade vs manual unbloomed.
    pass.setDials({ autoExposure: false, manualExposure: 1.0, grain: 0, bloom: 1.0 });
    const hookOrder: string[] = [];
    pass.addPostToneMapHook((enc, _view, tex) => {
      hookOrder.push('flash-hook');
      expect(tex).toBe(outTex);
      // Paint corner pixel (0, 0) pure cyan inside the hook to prove it executes AFTER tone map.
      const marker = new Uint8Array(256);
      marker[0] = 0;
      marker[1] = 255;
      marker[2] = 255;
      marker[3] = 255;
      const staging = device.createBuffer({
        size: 256,
        usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
      });
      cleanups.push(() => staging.destroy());
      device.queue.writeBuffer(staging, 0, marker);
      enc.copyBufferToTexture(
        { buffer: staging, bytesPerRow: 256 },
        { texture: tex },
        { width: 1, height: 1 },
      );
    });

    const enc = device.createCommandEncoder();
    pass.encodePost({
      encoder: enc,
      frameUniforms: frameBuf,
      sourceView: uniformTex.createView(),
      sourceWidth: w,
      sourceHeight: h,
      outputView: outTex.createView(),
      outputTexture: outTex,
      outputFormat: 'rgba8unorm',
      quality: 'high',
      frameIndex: 0,
      dtS: 0,
    });
    device.queue.submit([enc.finish()]);
    const rgba = await readRgba8(device, outTex);
    expect(hookOrder).toEqual(['flash-hook']);
    // Corner (0, 0) holds the post-tone-map hook marker.
    expect([rgba[0], rgba[1], rgba[2]]).toEqual([0, 255, 255]);

    // Centre pixel matches demos/proof-of-look POST within 2% (also indirectly verifying bloom energy conservation).
    const cx = 32;
    const cy = 32;
    const expected = demoPostReference({
      hdr: hdrColor,
      bloom: hdrColor,
      exposure: 1.0,
      bloomMix: DEMO_BLOOM_MIX,
      uv: [(cx + 0.5) / w, (cy + 0.5) / h],
      includeGrain: false,
    });
    const idx = (cy * w + cx) * 4;
    for (let c = 0; c < 3; c++) {
      expect(Math.abs((rgba[idx + c] ?? 0) / 255 - (expected[c] ?? 0))).toBeLessThan(0.02);
    }

    // 2. Verify uniform bloom energy conservation and Karis firefly suppression directly on GPU output.
    const renderBloomSample = async (src: GPUTexture, firefly: number): Promise<number> => {
      const target = device.createTexture({
        size: { width: w, height: h },
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const e = device.createCommandEncoder();
      const bView = bloom.encode(e, src.createView(), w, h, firefly, 1.0);
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @group(0) @binding(0) var t: texture_2d<f32>;
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
            return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
          }
          @fragment fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
            return textureLoad(t, vec2<i32>(pos.xy) / 2, 0);
          }
        `,
      });
      const pipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
      });
      const bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: bView }],
      });
      const rp = e.beginRenderPass({
        colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      rp.setPipeline(pipe);
      rp.setBindGroup(0, bg);
      rp.draw(3);
      rp.end();
      device.queue.submit([e.finish()]);
      const sample = await readRgba16Center(device, target, 32, 32);
      target.destroy();
      return sample[0];
    };
    const uniformBloom = await renderBloomSample(uniformTex, DEFAULT_FIREFLY_STRENGTH);
    expect(uniformBloom).toBeCloseTo(hdrColor[0], 1);
    const peakRaw = await renderBloomSample(fireflyTex, 0);
    const peakKaris = await renderBloomSample(fireflyTex, DEFAULT_FIREFLY_STRENGTH);
    expect(peakRaw).toBeGreaterThan(peakKaris * 4);
    expect(peakKaris).toBeGreaterThan(0.95);
    expect(peakKaris).toBeLessThan(3.0);
  });

  it('shifts shadow/highlight colour temperature across shadow-square penumbra edges on GPU (#252)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const { device } = gpu;
    const w = 32;
    const h = 32;

    const tex = uploadHdrTexture(device, w, h, (x) =>
      x < w / 2 ? [0.02, 0.02, 0.02] : [0.65, 0.65, 0.65],
    );
    const outDay = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const outPen = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const bufDay = makeFrameUniformBuffer(device, w, h, { sunVisible: 1.0 });
    const bufPen = makeFrameUniformBuffer(device, w, h, { sunVisible: 0.5 });
    const pass = createPostPass();
    await pass.init(device, skyPresetById('tuned').spec);
    cleanups.push(() => {
      tex.destroy();
      outDay.destroy();
      outPen.destroy();
      bufDay.destroy();
      bufPen.destroy();
      pass.destroy();
    });
    pass.setDials({ autoExposure: false, manualExposure: 1.0, grain: 0, bloom: 0 });

    const run = (frameUniforms: GPUBuffer, outputTexture: GPUTexture) => {
      const enc = device.createCommandEncoder();
      pass.encodePost({
        encoder: enc,
        frameUniforms,
        sourceView: tex.createView(),
        sourceWidth: w,
        sourceHeight: h,
        outputView: outputTexture.createView(),
        outputTexture,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex: 0,
        dtS: 0,
      });
      device.queue.submit([enc.finish()]);
    };

    run(bufDay, outDay);
    run(bufPen, outPen);
    const [dayRgba, penRgba] = await Promise.all([
      readRgba8(device, outDay),
      readRgba8(device, outPen),
    ]);

    const sIdx = (16 * w + 8) * 4;
    const hIdx = (16 * w + 24) * 4;
    const dayShadowBR = (dayRgba[sIdx + 2] ?? 1) / Math.max(dayRgba[sIdx] ?? 1, 1);
    const penShadowBR = (penRgba[sIdx + 2] ?? 1) / Math.max(penRgba[sIdx] ?? 1, 1);
    expect(penShadowBR).toBeGreaterThan(dayShadowBR * 1.08);

    const dayHiRB = (dayRgba[hIdx] ?? 1) / Math.max(dayRgba[hIdx + 2] ?? 1, 1);
    const penHiRB = (penRgba[hIdx] ?? 1) / Math.max(penRgba[hIdx + 2] ?? 1, 1);
    expect(penHiRB).toBeGreaterThan(dayHiRB * 1.06);
  });

  it('produces clean tone-mapped output when toggling autoExposure false <-> true behind an upstream compute producer (#5060)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const { device } = gpu;
    const w = 128;
    const h = 128;

    const sceneTex = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba16float',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    const outTex = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const frameBuf = makeFrameUniformBuffer(device, w, h);

    const prodModule = device.createShaderModule({
      code: /* wgsl */ `
        @group(0) @binding(0) var dst: texture_storage_2d<rgba16float, write>;
        @compute @workgroup_size(8, 8, 1)
        fn cs(@builtin(global_invocation_id) gid: vec3<u32>) {
          let d = textureDimensions(dst);
          if (gid.x >= d.x || gid.y >= d.y) { return; }
          textureStore(dst, vec2<i32>(gid.xy), vec4<f32>(0.42, 0.36, 0.28, 1.0));
        }
      `,
    });
    const prodPipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: prodModule, entryPoint: 'cs' },
    });
    const prodBg = device.createBindGroup({
      layout: prodPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: sceneTex.createView() }],
    });

    const pass = createPostPass();
    await pass.init(device, skyPresetById('tuned').spec);
    cleanups.push(() => {
      sceneTex.destroy();
      outTex.destroy();
      frameBuf.destroy();
      pass.destroy();
    });

    const runFrame = (autoExposure: boolean, bloom: number, frameIndex: number) => {
      pass.setDials({ autoExposure, manualExposure: 1.0, grain: 0, bloom });
      const enc = device.createCommandEncoder();
      const cp = enc.beginComputePass();
      cp.setPipeline(prodPipe);
      cp.setBindGroup(0, prodBg);
      cp.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
      cp.end();
      pass.encodePost({
        encoder: enc,
        frameUniforms: frameBuf,
        sourceView: sceneTex.createView(),
        sourceWidth: w,
        sourceHeight: h,
        outputView: outTex.createView(),
        outputTexture: outTex,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex,
        dtS: 0.016,
      });
      device.queue.submit([enc.finish()]);
    };

    runFrame(false, 0, 0);
    const manualNoBloom = await readRgba8(device, outTex);
    runFrame(false, 1, 1);
    const manualWithBloom = await readRgba8(device, outTex);
    runFrame(true, 1, 2);
    const autoWithBloom = await readRgba8(device, outTex);

    const center = ((h / 2) * w + w / 2) * 4;
    expect(manualNoBloom[center] ?? 0).toBeGreaterThan(100);
    expect(manualWithBloom[center] ?? 0).toBeGreaterThan(100);
    expect(
      Math.abs((manualNoBloom[center] ?? 0) - (manualWithBloom[center] ?? 0)),
    ).toBeLessThanOrEqual(2);
    expect(autoWithBloom[center] ?? 0).toBeGreaterThan(80);
    expect(pass.usingF16).toBe(device.features.has('shader-f16'));
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    // Reduced motion locks temporal grainSeed at 0 (exact 0-px diff across advancing frameIndex).
    const runGrainFrame = async (reduced: boolean, frameIndex: number): Promise<Uint8Array> => {
      pass.setReducedMotion(reduced);
      pass.setDials({ autoExposure: false, manualExposure: 1.0, grain: 2.0, bloom: 0 });
      const enc = device.createCommandEncoder();
      const cp = enc.beginComputePass();
      cp.setPipeline(prodPipe);
      cp.setBindGroup(0, prodBg);
      cp.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
      cp.end();
      pass.encodePost({
        encoder: enc,
        frameUniforms: frameBuf,
        sourceView: sceneTex.createView(),
        sourceWidth: w,
        sourceHeight: h,
        outputView: outTex.createView(),
        outputTexture: outTex,
        outputFormat: 'rgba8unorm',
        quality: 'high',
        frameIndex,
        dtS: 0.016,
      });
      device.queue.submit([enc.finish()]);
      return readRgba8(device, outTex);
    };

    const rmA = await runGrainFrame(true, 10);
    expect(pass.lastUploadedBytes).toBe(128);
    const rmB = await runGrainFrame(true, 47);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(rmB).toEqual(rmA);

    const liveA = await runGrainFrame(false, 10);
    const liveB = await runGrainFrame(false, 47);
    let grainDiffs = 0;
    for (let i = 0; i < liveA.length; i += 4) {
      if (liveA[i] !== liveB[i] || liveA[i + 1] !== liveB[i + 1] || liveA[i + 2] !== liveB[i + 2]) {
        grainDiffs++;
      }
    }
    expect(grainDiffs).toBeGreaterThan(100);
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
  });

  it('strips poisoned NaN/+Inf HDR scene pixels and NaN sunDir.w/exposure.z across bloom + tonemap without black-tile spread', async () => {
    if (!(await hasWebGpu())) return;
    const gpu = await createGpu();
    const device = gpu.device;
    cleanups.push(() => device.destroy());
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));

    const w = 128;
    const h = 128;
    const sceneTex = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba16float',
      usage:
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST,
    });
    const outTex = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    // Pack rgba16float with normal 0.42 pixels + a 4x4 poisoned cluster of NaN (0x7e00), +Inf (0x7c00), -Inf (0xfc00).
    const half042 = 0x36b8;
    const rawHalf = new Uint16Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rawHalf[i * 4 + 0] = half042;
      rawHalf[i * 4 + 1] = half042;
      rawHalf[i * 4 + 2] = half042;
      rawHalf[i * 4 + 3] = 0x3c00;
    }
    for (let y = 60; y < 64; y++) {
      for (let x = 60; x < 64; x++) {
        const o = (y * w + x) * 4;
        rawHalf[o + 0] = 0x7e00; // NaN
        rawHalf[o + 1] = 0x7c00; // +Inf
        rawHalf[o + 2] = 0xfc00; // -Inf
      }
    }
    device.queue.writeTexture(
      { texture: sceneTex },
      rawHalf,
      { bytesPerRow: w * 8, rowsPerImage: h },
      { width: w, height: h },
    );

    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const vp = mat4();
    const ivp = mat4();
    const v = emptyViewState();
    viewProjection(v.yaw, v.pitch, v.fovRad, w / h, vp);
    invert(vp, ivp);
    const u = new Float32Array(FRAME_UNIFORM_FLOATS);
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: ivp,
        originToCamera: [0, 0, 0, 10],
        ring: [1_000_000, 50_000, 0, 1],
        cameraRing: [0, 0, 10, 0],
        sunDir: [0.3, 0.5, 0.8, Number.NaN],
        sunColor: [1, 1, 1, 0.005],
        light: new Float32Array(LIGHT_BLOCK_FLOATS),
        viewport: [w, h, 1 / w, 1 / h],
        time: [0, 0.5, 0, 1],
        exposure: [1, 0, Number.NaN, 0],
      },
      u,
    );
    device.queue.writeBuffer(frameBuf, 0, u);

    const pass = createPostPass({ reducedMotion: true });
    await pass.init(device, skyPresetById('tuned').spec);
    cleanups.push(() => {
      sceneTex.destroy();
      outTex.destroy();
      frameBuf.destroy();
      pass.destroy();
    });
    expect(pass.usingF16).toBe(device.features.has('shader-f16'));
    expect(pass.lastUsedF16).toBe(pass.usingF16);

    pass.setDials({ autoExposure: false, manualExposure: 1.0, bloom: 2.0, grain: 0 });
    const enc = device.createCommandEncoder();
    pass.encodePost({
      encoder: enc,
      frameUniforms: frameBuf,
      sourceView: sceneTex.createView(),
      sourceWidth: w,
      sourceHeight: h,
      outputView: outTex.createView(),
      outputTexture: outTex,
      outputFormat: 'rgba8unorm',
      quality: 'high',
      frameIndex: 0,
      dtS: 0.016,
    });
    device.queue.submit([enc.finish()]);
    const rgba = await readRgba8(device, outTex);

    // Every pixel outside the 4x4 poisoned cluster must have zero black bleed, and every pixel
    // outside its 1-texel bilinear sampling halo ([59..64, 59..64], where Vulkan/SwiftShader
    // linear textureSample evaluates 0.0 * NaN = NaN on adjacent texels) must stay brightly lit
    // (proving zero Dual-Kawase bloom NaN tile spread across the frame).
    let litHealthy = 0;
    let blackBleed = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x >= 60 && x < 64 && y >= 60 && y < 64) continue;
        const o = (y * w + x) * 4;
        const r = rgba[o] ?? 0;
        const g = rgba[o + 1] ?? 0;
        const b = rgba[o + 2] ?? 0;
        if (r === 0 && g === 0 && b === 0) blackBleed++;
        if (x >= 59 && x < 65 && y >= 59 && y < 65) continue;
        if (r > 90 && g > 90 && b > 90) litHealthy++;
      }
    }
    expect(blackBleed).toBe(0);
    expect(litHealthy).toBe(w * h - 36);
    await device.queue.onSubmittedWorkDone();
    expect(errors).toEqual([]);
  });
});
