// WGSL compute shaders and sizing constants for 3D cloud noise baking and 2D weather generation.
import { WEATHER_FIELD_WGSL } from './wgsl-common.ts';

/** Storage format for baked 3D cloud shape & detail volumes (`r8unorm` on tier-1, `rgba8unorm` fallback). */
export type CloudNoiseVolumeFormat = 'r8unorm' | 'rgba8unorm';

/** Side resolution of the baked 3D Perlin-Worley shape noise texture. */
export const CLOUD_SHAPE_SIZE = 128;
/** Side resolution of the baked 3D Worley detail noise texture. */
export const CLOUD_DETAIL_SIZE = 32;
/** Side resolution of the rolling 2D weather map around the camera (1.25 km/texel over 160 km). */
export const CLOUD_WEATHER_SIZE = 128;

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
