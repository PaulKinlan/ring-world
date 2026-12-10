// Browser WebGPU tests for `#158 render-ambient`: pass discovery, WGSL compilation, GPU vs CPU
// horizon occlusion bake agreement, flat-plane AO = 1.0, trunk-base contact darkening without
// far-background haloing, laptop tier bypass, temporal history reset, and destroy/init recovery.
import { emptyViewState, FRAME_UNIFORMS_BYTES, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createGpu } from '../device/device.ts';
import { mat4, NEAR_M, viewProjection } from '../frame/camera.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { octEncode } from '../wgsl/index.ts';
import * as localPassModule from './pass.ts';

let cachedSoftware: boolean | undefined;
async function isSoftware(): Promise<boolean> {
  if (cachedSoftware === undefined) {
    const adapter = await navigator.gpu?.requestAdapter();
    cachedSoftware = isSoftwareWebGpuAdapter(adapter);
  }
  return cachedSoftware;
}

import {
  AMBIENT_AT_WGSL,
  AMBIENT_BLIT_WGSL,
  AMBIENT_PACK_R8_WGSL,
  AMBIENT_TARGET_FORMAT,
  AmbientPass,
  ambientSampleWgsl,
  bakeHorizonOcclusionCpu,
  flag,
  GTAO_SHADER_WGSL,
  HORIZON_OCCLUSION_WGSL,
  HorizonOcclusionBaker,
  PASS_ORDER_AMBIENT,
} from './pass.ts';

const TEST_RING: RingSpec = ringSpecFromSeed(1n, 'orbital-test', presets.orbital).spec;
const ALT_RING: RingSpec = ringSpecFromSeed(2n, 'great-test', presets.great).spec;

function align256(n: number): number {
  return (n + 255) & ~255;
}

async function assertShaderCompiles(device: GPUDevice, label: string, code: string): Promise<void> {
  const mod = device.createShaderModule({ label, code });
  const info = await mod.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  expect(errors, `${label}: ${errors.map((e) => e.message).join('; ')}`).toEqual([]);
}

interface SyntheticGbuffer {
  width: number;
  height: number;
  yaw: number;
  pitch: number;
  fovY: number;
  depthTex: GPUTexture;
  normalTex: GPUTexture;
  motionTex: GPUTexture;
  ambientTex: GPUTexture;
  uniformBuf: GPUBuffer;
  destroy(): void;
}

function renderSyntheticGbuffer(
  device: GPUDevice,
  width: number,
  height: number,
  yaw: number,
  pitch: number,
  fovY: number,
  evalPixel: (
    rayX: number,
    rayY: number,
    rayZ: number,
    fwdX: number,
    fwdY: number,
    fwdZ: number,
  ) => { linZ: number; nx: number; ny: number; nz: number } | null,
): SyntheticGbuffer {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const rx = -sy;
  const ry = cy;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const tanHalf = Math.tan(fovY * 0.5);
  const aspect = width / height;

  const depthData = new Float32Array(width * height);
  const normalData = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const ndcY = 1 - ((y + 0.5) / height) * 2;
    for (let x = 0; x < width; x++) {
      const ndcX = ((x + 0.5) / width) * 2 - 1;
      const vx = ndcX * tanHalf * aspect;
      const vy = ndcY * tanHalf;
      const dx = rx * vx + ux * vy + fx;
      const dy = ry * vx + uy * vy + fy;
      const dz = uz * vy + fz;
      const hit = evalPixel(dx, dy, dz, fx, fy, fz);
      const idx = y * width + x;
      if (hit && hit.linZ >= NEAR_M) {
        depthData[idx] = Math.min(1, NEAR_M / hit.linZ);
        const [ex, ey] = octEncode(hit.nx, hit.ny, hit.nz);
        normalData[idx * 4] = Math.round(ex * 255);
        normalData[idx * 4 + 1] = Math.round(ey * 255);
        normalData[idx * 4 + 2] = 200;
        normalData[idx * 4 + 3] = 255;
      }
    }
  }

  // Upload reversed-Z depths via a float32 storage-free r32float copy shader into depth32float.
  const depthSrc = device.createTexture({
    size: { width, height },
    format: 'r32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: depthSrc },
    depthData,
    { bytesPerRow: width * 4 },
    { width, height },
  );

  const depthTex = device.createTexture({
    size: { width, height },
    format: 'depth32float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const normalTex = device.createTexture({
    size: { width, height },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: normalTex },
    normalData,
    { bytesPerRow: width * 4 },
    { width, height },
  );
  const motionTex = device.createTexture({
    size: { width, height },
    format: 'rg16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: motionTex },
    new Uint16Array(width * height * 2),
    { bytesPerRow: width * 4 },
    { width, height },
  );
  const halfW = Math.ceil(width * 0.5);
  const halfH = Math.ceil(height * 0.5);
  const ambientTex = device.createTexture({
    size: { width: halfW, height: halfH },
    format: AMBIENT_TARGET_FORMAT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  const copyMod = device.createShaderModule({
    code: /* wgsl */ `
      @group(0) @binding(0) var srcDepth: texture_2d<f32>;
      @vertex fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
        return vec4<f32>(f32((vid << 1u) & 2u) * 2.0 - 1.0, 1.0 - f32(vid & 2u) * 2.0, 0.0, 1.0);
      }
      @fragment fn fs(@builtin(position) p: vec4<f32>) -> @builtin(frag_depth) f32 {
        return textureLoad(srcDepth, vec2<i32>(p.xy), 0).r;
      }
    `,
  });
  const copyPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: copyMod, entryPoint: 'vs' },
    fragment: { module: copyMod, entryPoint: 'fs', targets: [] },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  });
  const copyBg = device.createBindGroup({
    layout: copyPipe.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: depthSrc.createView() }],
  });
  const enc = device.createCommandEncoder();
  const rp = enc.beginRenderPass({
    colorAttachments: [],
    depthStencilAttachment: {
      view: depthTex.createView(),
      depthClearValue: 0,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    },
  });
  rp.setPipeline(copyPipe);
  rp.setBindGroup(0, copyBg);
  rp.draw(3);
  rp.end();
  device.queue.submit([enc.finish()]);
  depthSrc.destroy();

  const view = emptyViewState();
  view.yaw = yaw;
  view.pitch = pitch;
  view.fovRad = fovY;
  viewProjection(yaw, pitch, fovY, aspect, mat4());
  const writer = new FrameUniformWriter();
  const data = writer.write({
    view,
    ring: TEST_RING,
    toCamera: new Float64Array(3),
    width,
    height,
    frameIndex: 0,
    exposure: 1,
  });
  const uniformBuf = device.createBuffer({
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(uniformBuf, 0, data.buffer, data.byteOffset, FRAME_UNIFORMS_BYTES);

  return {
    width,
    height,
    yaw,
    pitch,
    fovY,
    depthTex,
    normalTex,
    motionTex,
    ambientTex,
    uniformBuf,
    destroy() {
      depthTex.destroy();
      normalTex.destroy();
      motionTex.destroy();
      ambientTex.destroy();
      uniformBuf.destroy();
    },
  };
}

async function readR8Texture(
  device: GPUDevice,
  tex: GPUTexture,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const bpr = align256(width);
  const readback = device.createBuffer({
    size: bpr * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture: tex },
    { buffer: readback, bytesPerRow: bpr },
    { width, height },
  );
  device.queue.submit([enc.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const src = new Uint8Array(readback.getMappedRange());
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    out.set(src.subarray(y * bpr, y * bpr + width), y * width);
  }
  readback.unmap();
  readback.destroy();
  return out;
}

async function runFrames(
  device: GPUDevice,
  pass: AmbientPass,
  gb: SyntheticGbuffer,
  quality: 'low' | 'high',
  count: number,
): Promise<number> {
  const colorTex = device.createTexture({
    size: { width: 4, height: 4 },
    format: 'rgba16float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const colorView = colorTex.createView();
  const depthView = gb.depthTex.createView();
  const normalView = gb.normalTex.createView();
  const motionView = gb.motionTex.createView();
  const ambientView = gb.ambientTex.createView();
  const view = emptyViewState();
  view.yaw = gb.yaw;
  view.pitch = gb.pitch;
  view.fovRad = gb.fovY;

  let maxWarmCpuMs = 0;
  for (let i = 0; i < count; i++) {
    const encoder = device.createCommandEncoder();
    pass.encode({
      device,
      encoder,
      colorView,
      depthView,
      frameUniforms: gb.uniformBuf,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring: TEST_RING,
      timeS: i / 60,
      quality,
      width: gb.width,
      height: gb.height,
      targets: {
        views: {
          normalRoughness: normalView,
          motion: motionView,
          ambient: ambientView,
        },
        internalWidth: gb.width,
        internalHeight: gb.height,
        outputWidth: gb.width,
        outputHeight: gb.height,
      },
    });
    device.queue.submit([encoder.finish()]);
    if (i > 0) maxWarmCpuMs = Math.max(maxWarmCpuMs, pass.stats.lastEncodeCpuMs);
  }
  await device.queue.onSubmittedWorkDone();
  colorTex.destroy();
  return maxWarmCpuMs;
}

describe('AmbientPass (WebGPU)', () => {
  it('discovers behind the render-ambient flag at order 160', () => {
    const all = [{ id: 'ambient', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'ambient');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'ambient')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((e) => e.id === 'ambient')).toBe(true);
    const instance = entry?.module.default();
    expect(instance?.name).toBe('ambient');
    expect(instance?.order).toBe(PASS_ORDER_AMBIENT);
  });

  it('compiles all ambient WGSL shaders cleanly with zero errors', async () => {
    const gpu = await createGpu(navigator.gpu);
    try {
      await assertShaderCompiles(gpu.device, 'horizon.wgsl', HORIZON_OCCLUSION_WGSL);
      await assertShaderCompiles(gpu.device, 'gtao.wgsl', GTAO_SHADER_WGSL);
      await assertShaderCompiles(gpu.device, 'ambient-pack-r8', AMBIENT_PACK_R8_WGSL);
      await assertShaderCompiles(gpu.device, 'ambient-blit', AMBIENT_BLIT_WGSL);
      await assertShaderCompiles(
        gpu.device,
        'ambient-at.wgsl',
        `${AMBIENT_AT_WGSL}
        @group(0) @binding(0) var packedTex: texture_2d<u32>;
        @fragment fn fsTest(@builtin(position) p: vec4<f32>) -> @location(0) vec4<f32> {
          let ao = ambientAtExplicit(p.xy * 0.01, 0.85, 12.0, 1.0, packedTex);
          let stubAo = ambientAt(p.xy * 0.01, 1.0, 12.0);
          let lit = applyAmbientOcclusion(vec3<f32>(1.0, 0.9, 0.8), vec3<f32>(0.2, 0.3, 0.5), ao * stubAo);
          return vec4<f32>(lit, 1.0);
        }`,
      );
      await assertShaderCompiles(
        gpu.device,
        'ambientSampleWgsl(2)',
        `${ambientSampleWgsl(2)}
        @fragment fn fsBound(@builtin(position) p: vec4<f32>) -> @location(0) vec4<f32> {
          let ao = ambientAt(p.xy * 0.01, 0.85, 12.0);
          return vec4<f32>(ao, ao, ao, 1.0);
        }`,
      );
    } finally {
      gpu.device.destroy();
    }
  });

  it('GPU HorizonOcclusionBaker matches CPU reference on an analytic conical bowl', async () => {
    const gpu = await createGpu(navigator.gpu);
    try {
      const size = 67;
      const outSize = 65;
      const texelSizeM = 4;
      const heights = new Float32Array(size * size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          heights[y * size + x] = Math.hypot(x - 33, y - 33) * texelSizeM * 0.75;
        }
      }
      const cpu = bakeHorizonOcclusionCpu(heights, size, size, texelSizeM, undefined, {
        border: 1,
      });

      const hTex = gpu.device.createTexture({
        size: { width: size, height: size },
        format: 'r32float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      gpu.device.queue.writeTexture(
        { texture: hTex },
        heights,
        { bytesPerRow: size * 4 },
        { width: size, height: size },
      );
      const outTex = gpu.device.createTexture({
        size: { width: outSize, height: outSize },
        format: 'r32float',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
      });
      const baker = await HorizonOcclusionBaker.create(gpu.device);
      const enc = gpu.device.createCommandEncoder();
      baker.encode(enc, hTex.createView(), outTex.createView(), outSize, outSize, texelSizeM, {
        border: 1,
      });
      const bpr = align256(outSize * 4);
      const rb = gpu.device.createBuffer({
        size: bpr * outSize,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      enc.copyTextureToBuffer(
        { texture: outTex },
        { buffer: rb, bytesPerRow: bpr },
        { width: outSize, height: outSize },
      );
      gpu.device.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ);
      const raw = new Uint8Array(rb.getMappedRange());
      let maxDiff = 0;
      for (let y = 0; y < outSize; y++) {
        const row = new Float32Array(raw.buffer, raw.byteOffset + y * bpr, outSize);
        for (let x = 0; x < outSize; x++) {
          maxDiff = Math.max(maxDiff, Math.abs((row[x] ?? 0) - (cpu[y * outSize + x] ?? 0)));
        }
      }
      rb.unmap();
      rb.destroy();
      hTex.destroy();
      outTex.destroy();
      baker.destroy();
      expect(maxDiff).toBeLessThan(1e-3);
    } finally {
      gpu.device.destroy();
    }
  });

  it('returns 1.0 on a flat tilted ground plane and skips dispatch on laptop tier', async () => {
    const gpu = await createGpu(navigator.gpu);
    const width = 160;
    const height = 100;
    const gb = renderSyntheticGbuffer(
      gpu.device,
      width,
      height,
      0.2,
      -0.35,
      1.0,
      (_rx, _ry, rz) => {
        if (rz >= -1e-4) return null;
        const t = -3.0 / rz; // camera 3 m above z = 0 plane
        return { linZ: t, nx: 0, ny: 0, nz: 1 };
      },
    );
    const pass = new AmbientPass();
    try {
      await pass.init(gpu.device, TEST_RING);
      await runFrames(gpu.device, pass, gb, 'low', 2);
      expect(pass.stats.enabled).toBe(false);
      expect(pass.stats.tier).toBe('laptop');

      await runFrames(gpu.device, pass, gb, 'high', 2);
      const colorTex = gpu.device.createTexture({
        size: [gb.width, gb.height],
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      try {
        const view = emptyViewState();
        view.yaw = gb.yaw;
        view.pitch = gb.pitch;
        view.fovRad = gb.fovY;
        const targets = {
          views: {
            normalRoughness: gb.normalTex.createView(),
            motion: gb.motionTex.createView(),
            ambient: gb.ambientTex.createView(),
          },
          textures: { ambient: gb.ambientTex },
          internalWidth: gb.width,
          internalHeight: gb.height,
          outputWidth: gb.width,
          outputHeight: gb.height,
        };
        const colorView = colorTex.createView();
        const depthView = gb.depthTex.createView();
        const n = 10;
        const m = await measureBudget(() => {
          for (let i = 0; i < n; i++) {
            const encoder = gpu.device.createCommandEncoder();
            pass.encode({
              device: gpu.device,
              encoder,
              colorView,
              depthView,
              frameUniforms: gb.uniformBuf,
              view,
              origin: { absS: 0, u: 0, h: 0 },
              ring: TEST_RING,
              timeS: 0,
              quality: 'high',
              width: gb.width,
              height: gb.height,
              targets,
            });
            encoder.finish();
          }
        });
        const encodeMs = m.normalisedMs / n;
        // Real encode CPU budget is well under 0.5 ms; CI allows 10x (AGENTS.md rule 9).
        console.info(
          `[ambient.browser] flat-plane warm encode CPU = ${encodeMs.toFixed(3)} ms (raw=${(m.ms / n).toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)}x)`,
        );
        expect(encodeMs).toBeLessThan(5);
      } finally {
        colorTex.destroy();
      }
      expect(pass.stats.enabled).toBe(true);
      expect(pass.stats.historyValid).toBe(true);

      const halfW = width / 2;
      const halfH = height / 2;
      const bytes = await readR8Texture(gpu.device, gb.ambientTex, halfW, halfH);
      let minAo = 1;
      for (let y = Math.floor(halfH * 0.6); y < halfH - 4; y++) {
        for (let x = 8; x < halfW - 8; x++) {
          minAo = Math.min(minAo, (bytes[y * halfW + x] ?? 0) / 255);
        }
      }
      expect(minAo).toBeGreaterThanOrEqual(0.97);
    } finally {
      pass.destroy();
      gb.destroy();
      gpu.device.destroy();
    }
  });

  it('darkens a ground-trunk crease without haloing the distant ground behind the trunk', async () => {
    const sw = await isSoftware();
    const gpu = await createGpu(navigator.gpu);
    const width = sw ? 160 : 256;
    const height = sw ? 100 : 160;
    const camH = 2.0;
    const trunkCx = 7.0;
    const trunkCy = 0.0;
    const trunkR = 0.65;
    const gb = renderSyntheticGbuffer(gpu.device, width, height, 0, -0.22, 0.95, (rx, ry, rz) => {
      let bestT = Infinity;
      let nx = 0;
      let ny = 0;
      let nz = 1;
      if (rz < -1e-4) {
        bestT = -camH / rz;
      }
      const a = rx * rx + ry * ry;
      const b = -2 * (rx * trunkCx + ry * trunkCy);
      const c = trunkCx * trunkCx + trunkCy * trunkCy - trunkR * trunkR;
      const disc = b * b - 4 * a * c;
      if (disc > 0 && a > 1e-6) {
        const tCyl = (-b - Math.sqrt(disc)) / (2 * a);
        const hitZ = camH + rz * tCyl;
        if (tCyl > NEAR_M && tCyl < bestT && hitZ >= 0 && hitZ <= 12) {
          bestT = tCyl;
          const hx = rx * tCyl - trunkCx;
          const hy = ry * tCyl - trunkCy;
          const inv = 1 / Math.hypot(hx, hy);
          nx = hx * inv;
          ny = hy * inv;
          nz = 0;
        }
      }
      if (!Number.isFinite(bestT)) return null;
      return { linZ: bestT, nx, ny, nz };
    });

    const pass = new AmbientPass();
    try {
      await pass.init(gpu.device, TEST_RING);
      // 24 frames lets single-slice golden-ratio temporal EMA (alpha = 0.14) settle (~97%).
      await runFrames(gpu.device, pass, gb, 'high', 24);
      const halfW = width / 2;
      const halfH = height / 2;
      const bytes = await readR8Texture(gpu.device, gb.ambientTex, halfW, halfH);
      const sampleAo = (u: number, v: number) =>
        (bytes[Math.floor(v * halfH) * halfW + Math.floor(u * halfW)] ?? 255) / 255;

      // Ground right in front of the trunk base (~6.1 m ahead, center horizontally): strong contact AO.
      const cy = Math.cos(0);
      const cp = Math.cos(-0.22);
      const sp = Math.sin(-0.22);
      const f = 1 / Math.tan(0.95 * 0.5);
      const fa = f / (width / height);
      const project = (wx: number, wy: number, wz: number): [number, number] => {
        const dz = wz - camH;
        const zView = cp * cy * wx + sp * dz;
        const xView = wy;
        const yView = -sp * cy * wx + cp * dz;
        return [((xView * fa) / zView) * 0.5 + 0.5, 0.5 - ((yView * f) / zView) * 0.5];
      };
      const [footU, footV] = project(trunkCx - trunkR - 0.3, 0, 0);
      const [openU, openV] = project(trunkCx - trunkR - 0.3, 4.5, 0);
      // Distant ground sitting immediately beside the upper silhouette of the trunk (~18 m away vs 7 m trunk).
      const [edgeU, edgeV] = project(trunkCx, trunkR + 0.14, 1.05);

      const footAo = sampleAo(footU, footV);
      const openAo = sampleAo(openU, openV);
      const behindEdgeAo = sampleAo(edgeU, edgeV);
      console.info(
        `[ambient.browser] footAo=${footAo.toFixed(3)} openAo=${openAo.toFixed(3)} behindEdgeAo=${behindEdgeAo.toFixed(3)}`,
      );
      expect(footAo).toBeLessThan(0.8);
      expect(openAo).toBeGreaterThanOrEqual(0.96);
      expect(behindEdgeAo).toBeGreaterThanOrEqual(0.96);

      // Ring change resets temporal history flag cleanly.
      pass.setRing(ALT_RING);
      expect(pass.stats.historyValid).toBe(false);
    } finally {
      pass.destroy();
      gb.destroy();
      gpu.device.destroy();
    }
  });

  it('recovers cleanly after destroy() and re-init() on a fresh device', async () => {
    const pass = new AmbientPass();
    const gpu1 = await createGpu(navigator.gpu);
    await pass.init(gpu1.device, TEST_RING);
    pass.destroy();
    gpu1.device.destroy();

    const gpu2 = await createGpu(navigator.gpu);
    const gb = renderSyntheticGbuffer(gpu2.device, 64, 64, 0, -0.4, 1.0, (_rx, _ry, rz) =>
      rz < -1e-4 ? { linZ: -2 / rz, nx: 0, ny: 0, nz: 1 } : null,
    );
    try {
      await pass.init(gpu2.device, TEST_RING);
      await runFrames(gpu2.device, pass, gb, 'high', 3);
      expect(pass.stats.enabled).toBe(true);
      expect(pass.stats.frameIndex).toBe(3);
    } finally {
      pass.destroy();
      gb.destroy();
      gpu2.device.destroy();
    }
  });

  it('packs r8unorm via csPackR8 + copyBufferToTexture with zero render passes and matches fallback blit', async () => {
    const sw = await isSoftware();
    const gpu = await createGpu(navigator.gpu);
    const { device } = gpu;
    // Non-multiple-of-4 halfW (81 / 49) exercises trailing-lane packing and 256-byte row alignment.
    const width = sw ? 98 : 162;
    const height = sw ? 60 : 100;
    const halfW = Math.ceil(width * 0.5);
    const halfH = Math.ceil(height * 0.5);
    const gb = renderSyntheticGbuffer(device, width, height, 0, -0.22, 0.95, (rx, ry, rz) => {
      let bestT = Infinity;
      let nx = 0;
      let ny = 0;
      let nz = 1;
      if (rz < -1e-4) bestT = -2.0 / rz;
      const a = rx * rx + ry * ry;
      const b = -2 * (rx * 7.0);
      const c = 7.0 * 7.0 - 0.65 * 0.65;
      const disc = b * b - 4 * a * c;
      if (disc > 0 && a > 1e-6) {
        const tCyl = (-b - Math.sqrt(disc)) / (2 * a);
        const hitZ = 2.0 + rz * tCyl;
        if (tCyl > NEAR_M && tCyl < bestT && hitZ >= 0 && hitZ <= 12) {
          bestT = tCyl;
          const hx = rx * tCyl - 7.0;
          const hy = ry * tCyl;
          const inv = 1 / Math.hypot(hx, hy);
          nx = hx * inv;
          ny = hy * inv;
          nz = 0;
        }
      }
      return Number.isFinite(bestT) ? { linZ: bestT, nx, ny, nz } : null;
    });
    const copyDstTex = device.createTexture({
      size: { width: halfW, height: halfH },
      format: AMBIENT_TARGET_FORMAT,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
    });
    const copyDstView = copyDstTex.createView();
    const colorTex = device.createTexture({
      size: { width: 4, height: 4 },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const colorView = colorTex.createView();
    const depthView = gb.depthTex.createView();
    const normalView = gb.normalTex.createView();
    const motionView = gb.motionTex.createView();
    const passFast = new AmbientPass();
    const passBlit = new AmbientPass();
    try {
      await Promise.all([passFast.init(device, TEST_RING), passBlit.init(device, TEST_RING)]);
      const view = emptyViewState();
      view.yaw = gb.yaw;
      view.pitch = gb.pitch;
      view.fovRad = gb.fovY;

      let fastRenderPasses = 0;
      let fastCopies = 0;
      for (let i = 0; i < 6; i++) {
        const enc = device.createCommandEncoder();
        const countedEnc = new Proxy(enc, {
          get(target, prop) {
            if (prop === 'beginRenderPass') {
              return (desc: GPURenderPassDescriptor) => {
                fastRenderPasses++;
                return target.beginRenderPass(desc);
              };
            }
            if (prop === 'copyBufferToTexture') {
              return (
                src: GPUTexelCopyBufferInfo,
                dst: GPUTexelCopyTextureInfo,
                size: GPUExtent3DStrict,
              ) => {
                fastCopies++;
                return target.copyBufferToTexture(src, dst, size);
              };
            }
            const val: unknown = Reflect.get(target, prop, target);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        });
        passFast.encode({
          device,
          encoder: countedEnc,
          colorView,
          depthView,
          frameUniforms: gb.uniformBuf,
          view,
          origin: { absS: 0, u: 0, h: 0 },
          ring: TEST_RING,
          timeS: i / 60,
          quality: 'high',
          width,
          height,
          targets: {
            views: { normalRoughness: normalView, motion: motionView, ambient: copyDstView },
            textures: { ambient: copyDstTex },
            internalWidth: width,
            internalHeight: height,
            outputWidth: width,
            outputHeight: height,
          } as NonNullable<Parameters<AmbientPass['encode']>[0]['targets']>,
        });
        device.queue.submit([enc.finish()]);
      }
      await device.queue.onSubmittedWorkDone();
      expect(fastRenderPasses).toBe(0);
      expect(fastCopies).toBe(6);

      await runFrames(device, passBlit, gb, 'high', 6);
      const fastBytes = await readR8Texture(device, copyDstTex, halfW, halfH);
      const blitBytes = await readR8Texture(device, gb.ambientTex, halfW, halfH);
      let maxByteDiff = 0;
      for (let i = 0; i < fastBytes.length; i++) {
        maxByteDiff = Math.max(maxByteDiff, Math.abs((fastBytes[i] ?? 0) - (blitBytes[i] ?? 0)));
      }
      expect(maxByteDiff).toBeLessThanOrEqual(1);
      await passFast.waitForPendingPipelines();
      expect(passFast.pendingSpecializedPipelineCount).toBe(0);
      expect(passFast.usingF16).toBe(device.features.has('shader-f16'));
      expect(passFast.lastUsedF16).toBe(passFast.usingF16);

      // reducedMotion freezes temporal R2 sampling rotation cleanly with zero GPU errors,
      // skips redundant uniform uploads on steady-state static frames, and produces bit-identical output.
      passBlit.setReducedMotion(true);
      expect(passBlit.reducedMotion).toBe(true);
      await runFrames(device, passBlit, gb, 'high', 2);
      const rmA = await readR8Texture(device, gb.ambientTex, halfW, halfH);
      await runFrames(device, passBlit, gb, 'high', 2);
      expect(passBlit.lastUploadedBytes).toBe(0);
      const rmB = await readR8Texture(device, gb.ambientTex, halfW, halfH);
      let rmDiff = 0;
      for (let i = 0; i < rmA.length; i++) {
        if (rmA[i] !== rmB[i]) rmDiff++;
      }
      expect(rmDiff).toBe(0);
    } finally {
      passFast.destroy();
      passBlit.destroy();
      copyDstTex.destroy();
      colorTex.destroy();
      gb.destroy();
      device.destroy();
    }
  });
});
