// Precomputed 3D cloud noise volumes and rolling 2D weather map (docs/tasks/render-clouds.md).
//
// - Shape 3D texture (default 128^3): baked once in compute per device.
//     Uses compact `r8unorm` (`1 B/voxel`, `-75%` VRAM & 4x denser 3D trilinear cache lines) on
//     `texture-formats-tier1` GPUs (Apple Metal 3) since every cloud shader samples only `.x`,
//     falling back cleanly to `rgba8unorm` (`4 B/voxel`) on baseline WebGPU adapters.
//     r: pre-combined Perlin-Worley base billow shape in [0, 1] for single-fetch marching
// - Detail 3D texture (default 32^3): baked once in compute per device (`r8unorm` on tier-1,
//   `rgba8unorm` fallback).
//     r: 3-octave inverted Worley erosion noise in [0, 1]
// - Weather 2D map (default 128^2, rgba8unorm): centered on the camera snapped to whole
//   texels in float64 to stop swimming, updated in compute when origin, wind, coverage, or
//   seed moves past threshold.
import { supportsR8UnormStorage } from '../device/capabilities.ts';
import {
  WEATHER_EXTENT_M,
  WEATHER_FIELD_WGSL,
  WEATHER_PERIOD_M,
  wrapPeriod,
} from './wgsl-common.ts';

/** Storage format for baked 3D cloud shape & detail volumes (`r8unorm` on tier-1, `rgba8unorm` fallback). */
export type CloudNoiseVolumeFormat = 'r8unorm' | 'rgba8unorm';

/** Side resolution of the baked 3D Perlin-Worley shape noise texture. */
export const CLOUD_SHAPE_SIZE = 128;
/** Side resolution of the baked 3D Worley detail noise texture. */
export const CLOUD_DETAIL_SIZE = 32;
/** Side resolution of the rolling 2D weather map around the camera (1.25 km/texel over 160 km). */
export const CLOUD_WEATHER_SIZE = 128;

const WEATHER_UNIFORM_BYTES = 32; // 2 * vec4
// Weather texels span 1.25 km; 200 m (< 1/6 texel) skips redundant 128^2 FBM rebuilds on moving wind.
const WEATHER_WIND_EPS_M = 200;
const WEATHER_COV_EPS = 1e-4;

// Numeric WebGPU bitflag fallbacks so headless Node environments without DOM GPU globals work cleanly.
const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x04;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
const GPU_TEX_COPY_SRC = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;

export const CLOUD_NOISE_BAKE_WGSL = /* wgsl */ `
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

// Tileable inverted Worley cellular noise in [0, 1] (bright billowing lobe centers = 1).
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

fn worleyOffset(k: u32) -> vec3<i32> {
  let dz = i32(k / 9u) - 1;
  let rem = k % 9u;
  let dy = i32(rem / 3u) - 1;
  let dx = i32(rem % 3u) - 1;
  return vec3<i32>(dx, dy, dz);
}

fn boxMinD2(p: vec3<f32>, lo: vec3<f32>, hi: vec3<f32>) -> f32 {
  let d = clamp(p, lo, hi) - p;
  return dot(d, d);
}

fn boxMaxD2(p: vec3<f32>, lo: vec3<f32>, hi: vec3<f32>) -> f32 {
  let d = max(abs(p - lo), abs(p - hi));
  return dot(d, d);
}

fn gradFromCache(base: u32, u: vec3<f32>) -> f32 {
  let nx00 = mix(wgGrad[base + 0u], wgGrad[base + 1u], u.x);
  let nx10 = mix(wgGrad[base + 2u], wgGrad[base + 3u], u.x);
  let nx01 = mix(wgGrad[base + 4u], wgGrad[base + 5u], u.x);
  let nx11 = mix(wgGrad[base + 6u], wgGrad[base + 7u], u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

// Per-workgroup shared cache for power-of-two production volumes (128^3 shape, 32^3 detail).
// Every 4x4x4 workgroup sits inside a single lattice cell for periods dividing dim/4, letting
// the 64 threads evaluate all corner/feature hashes once and prune unreachable Worley neighbors
// with exact workgroup-uniform AABB distance bounds before the inner distance loop.
var<workgroup> wgGrad: array<f32, 32>;
var<workgroup> wgW4: array<vec4<f32>, 27>;
var<workgroup> wgW8: array<vec4<f32>, 27>;
var<workgroup> wgW16: array<vec4<f32>, 27>;
var<workgroup> wgMax4: array<f32, 27>;
var<workgroup> wgMax8: array<f32, 27>;
var<workgroup> wgMax16: array<f32, 27>;
var<workgroup> wgCount: vec3<u32>;
var<workgroup> wgW16Detail: array<vec3<f32>, 64>;

@group(0) @binding(0) var outTex: texture_storage_3d<rgba8unorm, write>;

@compute @workgroup_size(4, 4, 4)
fn bakeShape(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(workgroup_id) wgid: vec3<u32>,
  @builtin(local_invocation_index) lid: u32,
) {
  let dims = textureDimensions(outTex);
  let fast = dims.x == dims.y && dims.y == dims.z && dims.x >= 128u && ((dims.x & (dims.x - 1u)) == 0u);
  let wgPerSide = max(dims.x >> 2u, 1u);
  let invDim = 1.0 / f32(max(dims.x, 1u));
  let baseGid = vec3<f32>(wgid * 4u);

  if (lid < 27u) {
    let off = worleyOffset(lid);
    let offF = vec3<f32>(off);

    let wgPerCell4 = max(wgPerSide >> 2u, 1u);
    let c4 = vec3<i32>(wgid / wgPerCell4);
    let p4 = offF + hash3u(vec3<u32>((c4 + off + vec3<i32>(4)) & vec3<i32>(3)), 211u);
    let lo4 = fract((baseGid + vec3<f32>(0.5)) * (4.0 * invDim));
    let hi4 = lo4 + vec3<f32>(12.0 * invDim);
    wgW4[lid] = vec4<f32>(p4, boxMinD2(p4, lo4, hi4));
    wgMax4[lid] = boxMaxD2(p4, lo4, hi4);

    let wgPerCell16 = max(wgPerSide >> 4u, 1u);
    let c16 = vec3<i32>(wgid / wgPerCell16);
    let p16 = offF + hash3u(vec3<u32>((c16 + off + vec3<i32>(16)) & vec3<i32>(15)), 617u);
    let lo16 = fract((baseGid + vec3<f32>(0.5)) * (16.0 * invDim));
    let hi16 = lo16 + vec3<f32>(48.0 * invDim);
    wgW16[lid] = vec4<f32>(p16, boxMinD2(p16, lo16, hi16));
    wgMax16[lid] = boxMaxD2(p16, lo16, hi16);
  } else if (lid < 54u) {
    let k = lid - 27u;
    let off = worleyOffset(k);
    let wgPerCell8 = max(wgPerSide >> 3u, 1u);
    let c8 = vec3<i32>(wgid / wgPerCell8);
    let p8 = vec3<f32>(off) + hash3u(vec3<u32>((c8 + off + vec3<i32>(8)) & vec3<i32>(7)), 389u);
    let lo8 = fract((baseGid + vec3<f32>(0.5)) * (8.0 * invDim));
    let hi8 = lo8 + vec3<f32>(24.0 * invDim);
    wgW8[k] = vec4<f32>(p8, boxMinD2(p8, lo8, hi8));
    wgMax8[k] = boxMaxD2(p8, lo8, hi8);
  }
  if (lid >= 32u) {
    let gidx = lid - 32u;
    let oct = gidx >> 3u;
    let corner = gidx & 7u;
    let period = 4u << oct;
    let mask = period - 1u;
    let cell = (wgid * period) / wgPerSide;
    let cOff = vec3<u32>(corner & 1u, (corner >> 1u) & 1u, (corner >> 2u) & 1u);
    let pt = (cell + cOff) & vec3<u32>(mask);
    let seed = select(select(11u, 37u, oct == 1u), select(73u, 131u, oct == 3u), oct >= 2u);
    wgGrad[gidx] = hash1u3(pt, seed);
  }
  workgroupBarrier();

  if (lid == 0u) {
    var b: f32 = 16.0;
    for (var k: u32 = 0u; k < 27u; k = k + 1u) {
      b = min(b, wgMax4[k]);
    }
    var n: u32 = 0u;
    for (var k: u32 = 0u; k < 27u; k = k + 1u) {
      if (wgW4[k].w <= b + 1e-4) {
        wgW4[n] = wgW4[k];
        n = n + 1u;
      }
    }
    wgCount.x = n;
  } else if (lid == 1u) {
    var b: f32 = 16.0;
    for (var k: u32 = 0u; k < 27u; k = k + 1u) {
      b = min(b, wgMax8[k]);
    }
    var n: u32 = 0u;
    for (var k: u32 = 0u; k < 27u; k = k + 1u) {
      if (wgW8[k].w <= b + 1e-4) {
        wgW8[n] = wgW8[k];
        n = n + 1u;
      }
    }
    wgCount.y = n;
  } else if (lid == 2u) {
    var b: f32 = 16.0;
    for (var k: u32 = 0u; k < 27u; k = k + 1u) {
      b = min(b, wgMax16[k]);
    }
    var n: u32 = 0u;
    for (var k: u32 = 0u; k < 27u; k = k + 1u) {
      if (wgW16[k].w <= b + 1e-4) {
        wgW16[n] = wgW16[k];
        n = n + 1u;
      }
    }
    wgCount.z = n;
  }
  workgroupBarrier();

  if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) {
    return;
  }
  let uvw = (vec3<f32>(gid) + vec3<f32>(0.5)) / vec3<f32>(dims);
  var pFbm: f32;
  var w4: f32;
  var w8: f32;
  var w16: f32;
  if (fast) {
    let f4 = fract(uvw * 4.0);
    let f8 = fract(uvw * 8.0);
    let f16 = fract(uvw * 16.0);
    let f32v = fract(uvw * 32.0);
    let u4 = f4 * f4 * (3.0 - 2.0 * f4);
    let u8 = f8 * f8 * (3.0 - 2.0 * f8);
    let u16 = f16 * f16 * (3.0 - 2.0 * f16);
    let u32v = f32v * f32v * (3.0 - 2.0 * f32v);
    pFbm =
      gradFromCache(0u, u4) * 0.5333 +
      gradFromCache(8u, u8) * 0.2667 +
      gradFromCache(16u, u16) * 0.1333 +
      gradFromCache(24u, u32v) * 0.0667;
    var d4: f32 = 4.0;
    let n4 = wgCount.x;
    for (var k: u32 = 0u; k < n4; k = k + 1u) {
      let v = wgW4[k].xyz - f4;
      d4 = min(d4, dot(v, v));
    }
    var d8: f32 = 4.0;
    let n8 = wgCount.y;
    for (var k: u32 = 0u; k < n8; k = k + 1u) {
      let v = wgW8[k].xyz - f8;
      d8 = min(d8, dot(v, v));
    }
    var d16: f32 = 4.0;
    let n16 = wgCount.z;
    for (var k: u32 = 0u; k < n16; k = k + 1u) {
      let v = wgW16[k].xyz - f16;
      d16 = min(d16, dot(v, v));
    }
    w4 = clamp(1.0 - sqrt(d4), 0.0, 1.0);
    w8 = clamp(1.0 - sqrt(d8), 0.0, 1.0);
    w16 = clamp(1.0 - sqrt(d16), 0.0, 1.0);
  } else {
    pFbm =
      periodicGrad3(uvw, 4u, 11u) * 0.5333 +
      periodicGrad3(uvw, 8u, 37u) * 0.2667 +
      periodicGrad3(uvw, 16u, 73u) * 0.1333 +
      periodicGrad3(uvw, 32u, 131u) * 0.0667;
    w4 = periodicWorley3(uvw, 4u, 211u);
    w8 = periodicWorley3(uvw, 8u, 389u);
    w16 = periodicWorley3(uvw, 16u, 617u);
  }
  let wFbm = w4 * 0.5 + w8 * 0.32 + w16 * 0.18;
  // Classic Perlin-Worley dilation giving crisp rounded cauliflower lobes with clean sky gaps.
  let pw = remap01(pFbm, (1.0 - wFbm) * 0.5, 1.0 - (1.0 - wFbm) * 0.06);
  let combined = remap01(pw, (1.0 - wFbm) * 0.28, 0.92);
  textureStore(outTex, vec3<i32>(gid), vec4<f32>(combined, w4, w8, w16));
}

@compute @workgroup_size(4, 4, 4)
fn bakeDetail(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(workgroup_id) wgid: vec3<u32>,
  @builtin(local_invocation_id) loc: vec3<u32>,
  @builtin(local_invocation_index) lid: u32,
) {
  let dims = textureDimensions(outTex);
  let fast32 = dims.x == 32u && dims.y == 32u && dims.z == 32u;
  let baseGid = vec3<f32>(wgid * 4u);
  if (lid < 27u) {
    let off = worleyOffset(lid);
    let c4 = vec3<i32>(wgid >> vec3<u32>(1u));
    let p4 = vec3<f32>(off) + hash3u(vec3<u32>((c4 + off + vec3<i32>(4)) & vec3<i32>(3)), 907u);
    let lo4 = fract((baseGid + vec3<f32>(0.5)) * (4.0 / 32.0));
    let hi4 = lo4 + vec3<f32>(12.0 / 32.0);
    wgW4[lid] = vec4<f32>(p4, boxMinD2(p4, lo4, hi4));
    wgMax4[lid] = boxMaxD2(p4, lo4, hi4);
  } else if (lid < 54u) {
    let k = lid - 27u;
    let off = worleyOffset(k);
    let c8 = vec3<i32>(wgid);
    let p8 = vec3<f32>(off) + hash3u(vec3<u32>((c8 + off + vec3<i32>(8)) & vec3<i32>(7)), 1223u);
    let lo8 = vec3<f32>(0.5 / 4.0);
    let hi8 = vec3<f32>(3.5 / 4.0);
    wgW8[k] = vec4<f32>(p8, boxMinD2(p8, lo8, hi8));
    wgMax8[k] = boxMaxD2(p8, lo8, hi8);
  }
  // For period 16 on 32^3, a 4x4x4 workgroup spans 2x2x2 cells; its [-1, +1] neighborhood is 4x4x4 = 64 cells.
  let c16Base = vec3<i32>(wgid * 2u) - vec3<i32>(1);
  let off16 = vec3<i32>(i32(loc.x), i32(loc.y), i32(loc.z));
  let p16 = vec3<u32>((c16Base + off16 + vec3<i32>(16)) & vec3<i32>(15));
  wgW16Detail[loc.z * 16u + loc.y * 4u + loc.x] = hash3u(p16, 1601u);
  workgroupBarrier();

  if (lid == 0u) {
    var b: f32 = 16.0;
    for (var k: u32 = 0u; k < 27u; k = k + 1u) {
      b = min(b, wgMax4[k]);
    }
    var n: u32 = 0u;
    for (var k: u32 = 0u; k < 27u; k = k + 1u) {
      if (wgW4[k].w <= b + 1e-4) {
        wgW4[n] = wgW4[k];
        n = n + 1u;
      }
    }
    wgCount.x = n;
  } else if (lid == 1u) {
    var b: f32 = 16.0;
    for (var k: u32 = 0u; k < 27u; k = k + 1u) {
      b = min(b, wgMax8[k]);
    }
    var n: u32 = 0u;
    for (var k: u32 = 0u; k < 27u; k = k + 1u) {
      if (wgW8[k].w <= b + 1e-4) {
        wgW8[n] = wgW8[k];
        n = n + 1u;
      }
    }
    wgCount.y = n;
  }
  workgroupBarrier();

  if (gid.x >= dims.x || gid.y >= dims.y || gid.z >= dims.z) {
    return;
  }
  let uvw = (vec3<f32>(gid) + vec3<f32>(0.5)) / vec3<f32>(dims);
  var w4: f32;
  var w8: f32;
  var w16: f32;
  if (fast32) {
    let f4 = fract(uvw * 4.0);
    let f8 = fract(uvw * 8.0);
    let f16 = fract(uvw * 16.0);
    var d4: f32 = 4.0;
    let n4 = wgCount.x;
    for (var k: u32 = 0u; k < n4; k = k + 1u) {
      let v = wgW4[k].xyz - f4;
      d4 = min(d4, dot(v, v));
    }
    var d8: f32 = 4.0;
    let n8 = wgCount.y;
    for (var k: u32 = 0u; k < n8; k = k + 1u) {
      let v = wgW8[k].xyz - f8;
      d8 = min(d8, dot(v, v));
    }
    let sub = loc >> vec3<u32>(1u);
    var d16: f32 = 4.0;
    for (var dz: u32 = 0u; dz < 3u; dz = dz + 1u) {
      let iz = (sub.z + dz) * 16u;
      let fdz = f32(i32(dz) - 1);
      for (var dy: u32 = 0u; dy < 3u; dy = dy + 1u) {
        let izy = iz + (sub.y + dy) * 4u;
        let fdy = f32(i32(dy) - 1);
        for (var dx: u32 = 0u; dx < 3u; dx = dx + 1u) {
          let jit = wgW16Detail[izy + (sub.x + dx)];
          let v16 = vec3<f32>(f32(i32(dx) - 1), fdy, fdz) + jit - f16;
          d16 = min(d16, dot(v16, v16));
        }
      }
    }
    w4 = clamp(1.0 - sqrt(d4), 0.0, 1.0);
    w8 = clamp(1.0 - sqrt(d8), 0.0, 1.0);
    w16 = clamp(1.0 - sqrt(d16), 0.0, 1.0);
  } else {
    w4 = periodicWorley3(uvw, 4u, 907u);
    w8 = periodicWorley3(uvw, 8u, 1223u);
    w16 = periodicWorley3(uvw, 16u, 1601u);
  }
  let fbm = clamp(1.0 - (w4 * 0.625 + w8 * 0.25 + w16 * 0.125), 0.0, 1.0);
  textureStore(outTex, vec3<i32>(gid), vec4<f32>(fbm, w4, w8, w16));
}
`;

export const CLOUD_WEATHER_WGSL = /* wgsl */ `
${WEATHER_FIELD_WGSL}

struct WeatherUniforms {
  // xy: wrapped world+wind uv at map south-west corner (in [0, 1)), z: extentOverPeriod, w: baseCoverage
  origin: vec4<f32>,
  // x: seed (bitcast to u32), y: invSize, zw: unused
  extra: vec4<f32>,
};

@group(0) @binding(0) var<uniform> weatherU: WeatherUniforms;
@group(0) @binding(1) var outWeather: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(outWeather);
  if (gid.x >= dims.x || gid.y >= dims.y) {
    return;
  }
  let fracUv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * weatherU.extra.y;
  let uv = weatherU.origin.xy + fracUv * weatherU.origin.z;
  let seed = bitcast<u32>(weatherU.extra.x);
  let w = evalWeatherField(uv, weatherU.origin.w, seed);
  textureStore(outWeather, vec2<i32>(gid.xy), vec4<f32>(w, 1.0));
}
`;

const CLOUD_NOISE_BAKE_STORAGE_DECL = 'var outTex: texture_storage_3d<rgba8unorm, write>;';

/**
 * Builds the 3D cloud shape/detail noise bake compute shader for `storageFormat`
 * (`r8unorm` cuts 128^3 shape + 32^3 detail VRAM & 3D trilinear cache footprint by 75% on
 * `texture-formats-tier1` GPUs with bit-exact `.x` values, matching every shader's `.x` fetch).
 */
export function buildCloudNoiseBakeWgsl(
  storageFormat: CloudNoiseVolumeFormat = 'rgba8unorm',
): string {
  if (storageFormat !== 'r8unorm') return CLOUD_NOISE_BAKE_WGSL;
  if (!CLOUD_NOISE_BAKE_WGSL.includes(CLOUD_NOISE_BAKE_STORAGE_DECL)) {
    throw new Error('noise.ts storage format anchor not found');
  }
  return CLOUD_NOISE_BAKE_WGSL.replace(
    CLOUD_NOISE_BAKE_STORAGE_DECL,
    'var outTex: texture_storage_3d<r8unorm, write>;',
  );
}

export interface CloudNoiseOptions {
  shapeSize?: number;
  detailSize?: number;
  weatherSize?: number;
  weatherExtentM?: number;
}

export interface WeatherUpdateInput {
  /** Camera absolute s coordinate (metres, float64). */
  camAbsSM: number;
  /** Camera across-ring u coordinate (metres, float64). */
  camUM: number;
  /** Accumulated wind drift along +s and +u (metres, float64). */
  windOffsetSM: number;
  /** Accumulated wind drift across-ring u (metres, float64). */
  windOffsetUM: number;
  /** Layer coverage dial in [0, 1]. */
  coverage: number;
  /** 32-bit unsigned ring weather seed. */
  seed: number;
  /** Optional expanded world span (metres) for high-altitude flying cloud horizon reach. */
  weatherExtentM?: number;
}

interface SharedVolumeCache {
  shape: GPUTexture;
  detail: GPUTexture;
  shapeView: GPUTextureView;
  detailView: GPUTextureView;
  volumeFormat: CloudNoiseVolumeFormat;
  refs: number;
}

// Immutable baked noise tiles cached per GPUDevice + dimensions + format so multiple passes or
// tests sharing one device pay the one-time 3D compute bake only once.
const deviceCache = new WeakMap<GPUDevice, Map<string, SharedVolumeCache>>();

function createVolumeResources(
  device: GPUDevice,
  shapeSize: number,
  detailSize: number,
  format: CloudNoiseVolumeFormat,
): {
  shape: GPUTexture;
  detail: GPUTexture;
  shapeView: GPUTextureView;
  detailView: GPUTextureView;
  shapePipe: GPUComputePipeline;
  detailPipe: GPUComputePipeline;
  shapeBg: GPUBindGroup;
  detailBg: GPUBindGroup;
} {
  let shape: GPUTexture | null = null;
  let detail: GPUTexture | null = null;
  try {
    shape = device.createTexture({
      label: 'clouds shape 3d',
      size: { width: shapeSize, height: shapeSize, depthOrArrayLayers: shapeSize },
      dimension: '3d',
      format,
      usage: GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC,
    });
    detail = device.createTexture({
      label: 'clouds detail 3d',
      size: { width: detailSize, height: detailSize, depthOrArrayLayers: detailSize },
      dimension: '3d',
      format,
      usage: GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC,
    });
    const shapeView = shape.createView({ dimension: '3d' });
    const detailView = detail.createView({ dimension: '3d' });

    const module = device.createShaderModule({
      label: format === 'r8unorm' ? 'clouds noise bake (r8unorm)' : 'clouds noise bake',
      code: buildCloudNoiseBakeWgsl(format),
    });
    const layout = device.createBindGroupLayout({
      label: 'clouds noise bake layout',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format, viewDimension: '3d' },
        },
      ],
    });
    const pipeLayout = device.createPipelineLayout({
      label: 'clouds noise bake pipe layout',
      bindGroupLayouts: [layout],
    });
    const shapePipe = device.createComputePipeline({
      label: 'clouds bake shape',
      layout: pipeLayout,
      compute: { module, entryPoint: 'bakeShape' },
    });
    const detailPipe = device.createComputePipeline({
      label: 'clouds bake detail',
      layout: pipeLayout,
      compute: { module, entryPoint: 'bakeDetail' },
    });
    const shapeBg = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: shapeView }],
    });
    const detailBg = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: detailView }],
    });
    return { shape, detail, shapeView, detailView, shapePipe, detailPipe, shapeBg, detailBg };
  } catch (err) {
    detail?.destroy();
    shape?.destroy();
    throw err;
  }
}

function acquireBakedVolumes(
  device: GPUDevice,
  shapeSize: number,
  detailSize: number,
): SharedVolumeCache {
  let byKey = deviceCache.get(device);
  if (!byKey) {
    byKey = new Map();
    deviceCache.set(device, byKey);
  }
  const preferred: CloudNoiseVolumeFormat = supportsR8UnormStorage(device)
    ? 'r8unorm'
    : 'rgba8unorm';
  const prefKey = `${shapeSize}:${detailSize}:${preferred}`;
  const existing = byKey.get(prefKey);
  if (existing) {
    existing.refs++;
    return existing;
  }

  let volumeFormat: CloudNoiseVolumeFormat = preferred;
  let res: ReturnType<typeof createVolumeResources>;
  try {
    res = createVolumeResources(device, shapeSize, detailSize, preferred);
  } catch (err) {
    if (preferred !== 'r8unorm') throw err;
    volumeFormat = 'rgba8unorm';
    const fallbackKey = `${shapeSize}:${detailSize}:rgba8unorm`;
    const fallbackExisting = byKey.get(fallbackKey);
    if (fallbackExisting) {
      fallbackExisting.refs++;
      return fallbackExisting;
    }
    res = createVolumeResources(device, shapeSize, detailSize, 'rgba8unorm');
  }

  try {
    const enc = device.createCommandEncoder({ label: 'clouds noise bake encoder' });
    const wgShape = Math.ceil(shapeSize / 4);
    const sp = enc.beginComputePass({ label: 'clouds bake shape pass' });
    try {
      sp.setPipeline(res.shapePipe);
      sp.setBindGroup(0, res.shapeBg);
      sp.dispatchWorkgroups(wgShape, wgShape, wgShape);
    } finally {
      sp.end();
    }

    const wgDetail = Math.ceil(detailSize / 4);
    const dp = enc.beginComputePass({ label: 'clouds bake detail pass' });
    try {
      dp.setPipeline(res.detailPipe);
      dp.setBindGroup(0, res.detailBg);
      dp.dispatchWorkgroups(wgDetail, wgDetail, wgDetail);
    } finally {
      dp.end();
    }

    device.queue.submit([enc.finish()]);

    const key = `${shapeSize}:${detailSize}:${volumeFormat}`;
    const entry: SharedVolumeCache = {
      shape: res.shape,
      detail: res.detail,
      shapeView: res.shapeView,
      detailView: res.detailView,
      volumeFormat,
      refs: 1,
    };
    byKey.set(key, entry);
    return entry;
  } catch (err) {
    res.detail.destroy();
    res.shape.destroy();
    throw err;
  }
}

function releaseBakedVolumes(
  device: GPUDevice,
  shapeSize: number,
  detailSize: number,
  volumeFormat: CloudNoiseVolumeFormat,
): void {
  const byKey = deviceCache.get(device);
  const key = `${shapeSize}:${detailSize}:${volumeFormat}`;
  const entry = byKey?.get(key);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    entry.shape.destroy();
    entry.detail.destroy();
    byKey?.delete(key);
  }
}

/**
 * Owns references to the baked 3D Perlin-Worley shape and detail textures plus the rolling
 * camera-centered 2D weather map. Steady-state `updateWeather()` allocates nothing.
 */
export class CloudNoise {
  readonly shapeSize: number;
  readonly detailSize: number;
  readonly weatherSize: number;
  readonly weatherExtentM: number;
  readonly volumeFormat: CloudNoiseVolumeFormat;
  readonly shapeTexture: GPUTexture;
  readonly detailTexture: GPUTexture;
  readonly shapeView: GPUTextureView;
  readonly detailView: GPUTextureView;
  readonly weatherTexture: GPUTexture;
  readonly weatherView: GPUTextureView;
  readonly repeatSampler: GPUSampler;
  readonly clampSampler: GPUSampler;

  /** Last weather map centre relative to the current frame's camera, metres (s, u). */
  centreRelS = 0;
  centreRelU = 0;
  /** Active weather map world span used by the last `updateWeather()` dispatch, metres. */
  activeWeatherExtentM: number;
  /** Number of weather map compute dispatches issued since construction. */
  weatherUpdates = 0;

  readonly #device: GPUDevice;
  readonly #weatherUniform: GPUBuffer;
  readonly #weatherF32 = new Float32Array(WEATHER_UNIFORM_BYTES / 4);
  readonly #weatherU32: Uint32Array;
  readonly #weatherPipe: GPUComputePipeline;
  readonly #weatherBg: GPUBindGroup;
  readonly #weatherPassDesc: GPUComputePassDescriptor = { label: 'clouds weather update' };
  #lastSnapS = Number.NaN;
  #lastSnapU = Number.NaN;
  #lastWindS = Number.NaN;
  #lastWindU = Number.NaN;
  #lastCov = Number.NaN;
  #lastExtentM = Number.NaN;
  #lastSeed = -1;
  #destroyed = false;

  constructor(device: GPUDevice, opts: CloudNoiseOptions = {}) {
    this.#device = device;
    const positiveInt = (v: number | undefined, fallback: number): number =>
      v !== undefined && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
    this.shapeSize = positiveInt(opts.shapeSize, CLOUD_SHAPE_SIZE);
    this.detailSize = positiveInt(opts.detailSize, CLOUD_DETAIL_SIZE);
    this.weatherSize = positiveInt(opts.weatherSize, CLOUD_WEATHER_SIZE);
    this.weatherExtentM =
      opts.weatherExtentM !== undefined &&
      Number.isFinite(opts.weatherExtentM) &&
      opts.weatherExtentM > 0
        ? opts.weatherExtentM
        : WEATHER_EXTENT_M;
    this.activeWeatherExtentM = this.weatherExtentM;

    const volumes = acquireBakedVolumes(device, this.shapeSize, this.detailSize);
    let weatherTexture: GPUTexture | null = null;
    let weatherUniform: GPUBuffer | null = null;
    try {
      this.volumeFormat = volumes.volumeFormat;
      this.shapeTexture = volumes.shape;
      this.detailTexture = volumes.detail;
      this.shapeView = volumes.shapeView;
      this.detailView = volumes.detailView;

      weatherTexture = device.createTexture({
        label: 'clouds weather 2d',
        size: { width: this.weatherSize, height: this.weatherSize },
        format: 'rgba8unorm',
        usage: GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC,
      });
      this.weatherTexture = weatherTexture;
      this.weatherView = weatherTexture.createView();

      this.repeatSampler = device.createSampler({
        label: 'clouds linear repeat',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'nearest',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        addressModeW: 'repeat',
      });
      this.clampSampler = device.createSampler({
        label: 'clouds linear clamp',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'nearest',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });

      this.#weatherU32 = new Uint32Array(this.#weatherF32.buffer);
      weatherUniform = device.createBuffer({
        label: 'clouds weather uniforms',
        size: WEATHER_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      this.#weatherUniform = weatherUniform;
      const module = device.createShaderModule({
        label: 'clouds weather compute',
        code: CLOUD_WEATHER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'clouds weather layout',
        entries: [
          { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: GPU_STAGE_COMPUTE,
            storageTexture: { access: 'write-only', format: 'rgba8unorm', viewDimension: '2d' },
          },
        ],
      });
      this.#weatherPipe = device.createComputePipeline({
        label: 'clouds weather pipe',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { module, entryPoint: 'main' },
      });
      this.#weatherBg = device.createBindGroup({
        label: 'clouds weather bind group',
        layout,
        entries: [
          { binding: 0, resource: { buffer: weatherUniform } },
          { binding: 1, resource: this.weatherView },
        ],
      });
    } catch (err) {
      weatherUniform?.destroy();
      weatherTexture?.destroy();
      releaseBakedVolumes(device, this.shapeSize, this.detailSize, volumes.volumeFormat);
      throw err;
    }
  }

  /** Forces the weather map to recompute on the next `updateWeather()` call. */
  invalidateWeather(): void {
    this.#lastSeed = -1;
  }

  /**
   * Snaps the weather window to whole texels around the camera and dispatches the 2D weather
   * compute pass if inputs moved past threshold. Returns true when a dispatch was encoded.
   */
  updateWeather(encoder: GPUCommandEncoder, input: WeatherUpdateInput): boolean {
    if (this.#destroyed) return false;
    const camAbsSM = Number.isFinite(input.camAbsSM) ? input.camAbsSM : 0;
    const camUM = Number.isFinite(input.camUM) ? input.camUM : 0;
    const rawWindS = Number.isFinite(input.windOffsetSM) ? input.windOffsetSM : 0;
    const rawWindU = Number.isFinite(input.windOffsetUM) ? input.windOffsetUM : 0;
    const coverage = Number.isFinite(input.coverage) ? Math.min(Math.max(input.coverage, 0), 1) : 0;

    const extentM =
      input.weatherExtentM !== undefined &&
      Number.isFinite(input.weatherExtentM) &&
      input.weatherExtentM > 0
        ? input.weatherExtentM
        : this.weatherExtentM;
    const texelM = extentM / this.weatherSize;
    const snapS = Math.round(camAbsSM / texelM);
    const snapU = Math.round(camUM / texelM);
    const centreAbsS = snapS * texelM;
    const centreAbsU = snapU * texelM;
    this.centreRelS = centreAbsS - camAbsSM;
    this.centreRelU = centreAbsU - camUM;
    this.activeWeatherExtentM = extentM;

    const windS = wrapPeriod(rawWindS, WEATHER_PERIOD_M);
    const windU = wrapPeriod(rawWindU, WEATHER_PERIOD_M);
    const seed = input.seed >>> 0;

    const dirty =
      seed !== this.#lastSeed ||
      snapS !== this.#lastSnapS ||
      snapU !== this.#lastSnapU ||
      Math.abs(extentM - this.#lastExtentM) > 1 ||
      Math.abs(coverage - this.#lastCov) > WEATHER_COV_EPS ||
      Math.abs(windS - this.#lastWindS) >= WEATHER_WIND_EPS_M ||
      Math.abs(windU - this.#lastWindU) >= WEATHER_WIND_EPS_M;
    if (!dirty) return false;

    this.#lastSnapS = snapS;
    this.#lastSnapU = snapU;
    this.#lastWindS = windS;
    this.#lastWindU = windU;
    this.#lastCov = coverage;
    this.#lastExtentM = extentM;
    this.#lastSeed = seed;

    const half = extentM * 0.5;
    const cornerModS = wrapPeriod(
      wrapPeriod(centreAbsS - half, WEATHER_PERIOD_M) + windS,
      WEATHER_PERIOD_M,
    );
    const cornerModU = wrapPeriod(
      wrapPeriod(centreAbsU - half, WEATHER_PERIOD_M) + windU,
      WEATHER_PERIOD_M,
    );

    const f32 = this.#weatherF32;
    f32[0] = cornerModS / WEATHER_PERIOD_M;
    f32[1] = cornerModU / WEATHER_PERIOD_M;
    f32[2] = extentM / WEATHER_PERIOD_M;
    f32[3] = coverage;
    this.#weatherU32[4] = seed;
    f32[5] = 1 / this.weatherSize;
    f32[6] = 0;
    f32[7] = 0;
    this.#device.queue.writeBuffer(
      this.#weatherUniform,
      0,
      f32.buffer,
      f32.byteOffset,
      WEATHER_UNIFORM_BYTES,
    );

    const wg = Math.ceil(this.weatherSize / 8);
    const passEnc = encoder.beginComputePass(this.#weatherPassDesc);
    try {
      passEnc.setPipeline(this.#weatherPipe);
      passEnc.setBindGroup(0, this.#weatherBg);
      passEnc.dispatchWorkgroups(wg, wg, 1);
    } finally {
      passEnc.end();
    }
    this.weatherUpdates++;
    return true;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.weatherTexture.destroy();
    this.#weatherUniform.destroy();
    releaseBakedVolumes(this.#device, this.shapeSize, this.detailSize, this.volumeFormat);
  }
}
