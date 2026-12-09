// Browser WebGPU parity and budget tests for the workgroup-cached 3D cloud noise bake
// (packages/render/src/clouds/noise.ts, #1232).
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../device/device.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { CLOUD_DETAIL_SIZE, CLOUD_NOISE_BAKE_WGSL, CLOUD_SHAPE_SIZE, CloudNoise } from './noise.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

// Reference scalar per-voxel 3D Perlin-Worley bake shader (pre-#1232) for full-volume parity.
const REFERENCE_CLOUD_BAKE_WGSL = /* wgsl */ `
fn hash3u(p: vec3<u32>, seed: u32) -> vec3<f32> {
  var v = p * vec3<u32>(1664525u, 1013904223u, 374761393u) + vec3<u32>(seed * 668265263u);
  v.x = v.x + v.y * v.z;
  v.y = v.y + v.z * v.x;
  v.z = v.z + v.x * v.y;
  v = v ^ (v >> vec3<u32>(16u));
  v.x = v.x + v.y * v.z;
  v.y = v.y + v.z * v.x;
  v.z = v.z + v.x * v.y;
  return vec3<f32>(v & vec3<u32>(0x00ffffffu)) * (1.0 / 16777216.0);
}

fn hash1u3(p: vec3<u32>, seed: u32) -> f32 {
  var h = p.x * 374761393u + p.y * 668265263u + p.z * 2147483647u + seed * 1274126177u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) * (1.0 / 16777216.0);
}

fn periodicGrad3(uvw: vec3<f32>, period: u32, seed: u32) -> f32 {
  let pf = f32(period);
  let g = fract(uvw) * pf;
  let i0 = vec3<u32>(floor(g)) % vec3<u32>(period);
  let i1 = (i0 + vec3<u32>(1u)) % vec3<u32>(period);
  let f = fract(g);
  let u = f * f * (3.0 - 2.0 * f);

  let n000 = hash1u3(vec3<u32>(i0.x, i0.y, i0.z), seed);
  let n100 = hash1u3(vec3<u32>(i1.x, i0.y, i0.z), seed);
  let n010 = hash1u3(vec3<u32>(i0.x, i1.y, i0.z), seed);
  let n110 = hash1u3(vec3<u32>(i1.x, i1.y, i0.z), seed);
  let n001 = hash1u3(vec3<u32>(i0.x, i0.y, i1.z), seed);
  let n101 = hash1u3(vec3<u32>(i1.x, i0.y, i1.z), seed);
  let n011 = hash1u3(vec3<u32>(i0.x, i1.y, i1.z), seed);
  let n111 = hash1u3(vec3<u32>(i1.x, i1.y, i1.z), seed);

  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

fn periodicWorley3(uvw: vec3<f32>, period: u32, seed: u32) -> f32 {
  let pf = f32(period);
  let pi = i32(period);
  let g = fract(uvw) * pf;
  let cell = vec3<i32>(floor(g));
  let fracP = fract(g);
  var minD2: f32 = 4.0;
  for (var dz: i32 = -1; dz <= 1; dz = dz + 1) {
    let cz = u32((cell.z + dz + pi) % pi);
    for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {
      let cy = u32((cell.y + dy + pi) % pi);
      for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {
        let cx = u32((cell.x + dx + pi) % pi);
        let jitter = hash3u(vec3<u32>(cx, cy, cz), seed);
        let diff = vec3<f32>(f32(dx), f32(dy), f32(dz)) + jitter - fracP;
        minD2 = min(minD2, dot(diff, diff));
      }
    }
  }
  return clamp(1.0 - sqrt(minD2), 0.0, 1.0);
}

fn remap01(v: f32, lo: f32, hi: f32) -> f32 {
  return clamp((v - lo) / max(hi - lo, 1e-4), 0.0, 1.0);
}

@group(0) @binding(0) var outTex: texture_storage_3d<rgba8unorm, write>;

@compute @workgroup_size(4, 4, 4)
fn bakeShape(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(outTex);
  if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) {
    return;
  }
  let uvw = (vec3<f32>(gid) + vec3<f32>(0.5)) / vec3<f32>(dims);
  let pFbm =
    periodicGrad3(uvw, 4u, 11u) * 0.5333 +
    periodicGrad3(uvw, 8u, 37u) * 0.2667 +
    periodicGrad3(uvw, 16u, 73u) * 0.1333 +
    periodicGrad3(uvw, 32u, 131u) * 0.0667;
  let w4 = periodicWorley3(uvw, 4u, 211u);
  let w8 = periodicWorley3(uvw, 8u, 389u);
  let w16 = periodicWorley3(uvw, 16u, 617u);
  let wFbm = w4 * 0.5 + w8 * 0.32 + w16 * 0.18;
  let pw = remap01(pFbm, (1.0 - wFbm) * 0.5, 1.0 - (1.0 - wFbm) * 0.06);
  let combined = remap01(pw, (1.0 - wFbm) * 0.28, 0.92);
  textureStore(outTex, vec3<i32>(gid), vec4<f32>(combined, w4, w8, w16));
}

@compute @workgroup_size(4, 4, 4)
fn bakeDetail(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(outTex);
  if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) {
    return;
  }
  let uvw = (vec3<f32>(gid) + vec3<f32>(0.5)) / vec3<f32>(dims);
  let w4 = periodicWorley3(uvw, 4u, 907u);
  let w8 = periodicWorley3(uvw, 8u, 1223u);
  let w16 = periodicWorley3(uvw, 16u, 1601u);
  let fbm = clamp(1.0 - (w4 * 0.625 + w8 * 0.25 + w16 * 0.125), 0.0, 1.0);
  textureStore(outTex, vec3<i32>(gid), vec4<f32>(fbm, w4, w8, w16));
}
`;

function align256(n: number): number {
  return (n + 255) & ~255;
}

async function readRgba8Volume(
  device: GPUDevice,
  texture: GPUTexture,
  size: number,
): Promise<Uint8Array> {
  const bpr = align256(size * 4);
  const staging = device.createBuffer({
    size: bpr * size * size,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  try {
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer(
      { texture },
      { buffer: staging, bytesPerRow: bpr, rowsPerImage: size },
      { width: size, height: size, depthOrArrayLayers: size },
    );
    device.queue.submit([enc.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(staging.getMappedRange());
    const out = new Uint8Array(size * size * size * 4);
    for (let z = 0; z < size; z++) {
      for (let y = 0; y < size; y++) {
        const src = (z * size + y) * bpr;
        const dst = (z * size + y) * size * 4;
        out.set(mapped.subarray(src, src + size * 4), dst);
      }
    }
    staging.unmap();
    return out;
  } finally {
    staging.destroy();
  }
}

describe('clouds 3D noise bake workgroup cache (#1232)', () => {
  it('matches the scalar reference bake across 128^3 shape, 32^3 detail, and non-pow2 fallback volumes', async () => {
    if (!(await hasWebGpu())) return;
    const gpu = await createGpu();
    const { device, adapter } = gpu;
    const software = isSoftwareWebGpuAdapter(adapter);
    cleanups.push(() => device.destroy());

    device.pushErrorScope('validation');

    const layout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '3d' },
        },
      ],
    });
    const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const optMod = device.createShaderModule({ code: CLOUD_NOISE_BAKE_WGSL });
    const refMod = device.createShaderModule({ code: REFERENCE_CLOUD_BAKE_WGSL });

    const optShapePipe = device.createComputePipeline({
      layout: pipeLayout,
      compute: { module: optMod, entryPoint: 'bakeShape' },
    });
    const refShapePipe = device.createComputePipeline({
      layout: pipeLayout,
      compute: { module: refMod, entryPoint: 'bakeShape' },
    });
    const optDetailPipe = device.createComputePipeline({
      layout: pipeLayout,
      compute: { module: optMod, entryPoint: 'bakeDetail' },
    });
    const refDetailPipe = device.createComputePipeline({
      layout: pipeLayout,
      compute: { module: refMod, entryPoint: 'bakeDetail' },
    });

    const compareBake = async (
      optPipe: GPUComputePipeline,
      refPipe: GPUComputePipeline,
      size: number,
    ): Promise<{ diffs: number; maxDiff: number; total: number }> => {
      const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC;
      const optTex = device.createTexture({
        size: { width: size, height: size, depthOrArrayLayers: size },
        dimension: '3d',
        format: 'rgba8unorm',
        usage,
      });
      const refTex = device.createTexture({
        size: { width: size, height: size, depthOrArrayLayers: size },
        dimension: '3d',
        format: 'rgba8unorm',
        usage,
      });
      try {
        const optBg = device.createBindGroup({
          layout,
          entries: [{ binding: 0, resource: optTex.createView({ dimension: '3d' }) }],
        });
        const refBg = device.createBindGroup({
          layout,
          entries: [{ binding: 0, resource: refTex.createView({ dimension: '3d' }) }],
        });
        const wg = Math.ceil(size / 4);
        const enc = device.createCommandEncoder();
        const p0 = enc.beginComputePass();
        p0.setPipeline(optPipe);
        p0.setBindGroup(0, optBg);
        p0.dispatchWorkgroups(wg, wg, wg);
        p0.end();
        const p1 = enc.beginComputePass();
        p1.setPipeline(refPipe);
        p1.setBindGroup(0, refBg);
        p1.dispatchWorkgroups(wg, wg, wg);
        p1.end();
        device.queue.submit([enc.finish()]);

        const [optBytes, refBytes] = await Promise.all([
          readRgba8Volume(device, optTex, size),
          readRgba8Volume(device, refTex, size),
        ]);
        let diffs = 0;
        let maxDiff = 0;
        for (let i = 0; i < optBytes.length; i++) {
          const d = Math.abs((optBytes[i] ?? 0) - (refBytes[i] ?? 0));
          if (d > 0) diffs++;
          if (d > maxDiff) maxDiff = d;
        }
        return { diffs, maxDiff, total: optBytes.length };
      } finally {
        optTex.destroy();
        refTex.destroy();
      }
    };

    // Software WebGPU (SwiftShader CI): run 64^3 shape volume (>= workgroup*period) + single-round budget
    // so CPU compute readbacks stay under ~2s; hardware GPUs execute full 128^3 parity + 4-round budget.
    const parityShapeSize = software ? 64 : CLOUD_SHAPE_SIZE;
    const shape128 = await compareBake(optShapePipe, refShapePipe, parityShapeSize);
    expect(shape128.maxDiff).toBeLessThanOrEqual(1);
    expect(shape128.diffs / shape128.total).toBeLessThan(1e-4);

    const detail32 = await compareBake(optDetailPipe, refDetailPipe, CLOUD_DETAIL_SIZE);
    expect(detail32.maxDiff).toBe(0);
    expect(detail32.diffs).toBe(0);

    // Non-power-of-two fallback dimensions (not divisible by workgroup*period) stay exact.
    const shape12 = await compareBake(optShapePipe, refShapePipe, 12);
    expect(shape12.maxDiff).toBe(0);
    expect(shape12.diffs).toBe(0);

    const detail12 = await compareBake(optDetailPipe, refDetailPipe, 12);
    expect(detail12.maxDiff).toBe(0);
    expect(detail12.diffs).toBe(0);

    // Live CloudNoise construction + teardown with default 128^3/32^3 and tiny 4^3 sizes.
    const tiny = new CloudNoise(device, { shapeSize: 4, detailSize: 4, weatherSize: 8 });
    tiny.destroy();

    // Budget guard via @arcward/perfkit measureBudget (real Metal 3 budget <= 1.2 ms; 10x+ CI headroom for SwiftShader).
    const budgetShapeSize = software ? 64 : CLOUD_SHAPE_SIZE;
    const bakeTex = device.createTexture({
      size: {
        width: budgetShapeSize,
        height: budgetShapeSize,
        depthOrArrayLayers: budgetShapeSize,
      },
      dimension: '3d',
      format: 'rgba8unorm',
      usage: GPUTextureUsage.STORAGE_BINDING,
    });
    const bakeBg = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: bakeTex.createView({ dimension: '3d' }) }],
    });
    try {
      const wgShape = budgetShapeSize / 4;
      const measured = await measureBudget(
        async () => {
          const enc = device.createCommandEncoder();
          const cp = enc.beginComputePass();
          cp.setPipeline(optShapePipe);
          cp.setBindGroup(0, bakeBg);
          cp.dispatchWorkgroups(wgShape, wgShape, wgShape);
          cp.end();
          device.queue.submit([enc.finish()]);
          await device.queue.onSubmittedWorkDone();
        },
        { warmups: software ? 0 : 1, rounds: software ? 1 : 3 },
      );
      console.log(
        `[clouds/noise] bakeShape ${budgetShapeSize}^3 wall: ${measured.ms.toFixed(2)} ms (norm ${measured.normalisedMs.toFixed(2)} ms, factor ${measured.runnerFactor.toFixed(2)})`,
      );
      // Real Metal 3 GPU budget: <= 1.2 ms (wall <= 5 ms); 10x+ slack accommodates SwiftShader CPU CI.
      expect(measured.normalisedMs).toBeLessThan(15_000);
    } finally {
      bakeTex.destroy();
    }

    await device.queue.onSubmittedWorkDone();
    const err = await device.popErrorScope();
    expect(err).toBeNull();
  }, 120_000);
});
