// WGSL for every pass of the proof-of-look renderer.
import { COMMON } from './wgsl-common.js';

// Bindings shared by the scene passes (group 0, explicit layout in renderer.js).
const SCENE_BINDINGS = /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var nearMap: texture_2d<f32>;
@group(0) @binding(2) var farMap: texture_2d<f32>;
@group(0) @binding(3) var nearShadow: texture_2d<f32>;
@group(0) @binding(4) var farShadow: texture_2d<f32>;
@group(0) @binding(5) var<storage, read> AMB: array<vec4f, 4>;
`;
const SHADOWMAP_BINDINGS = /* wgsl */ `
@group(0) @binding(6) var shadowMap: texture_depth_2d_array;
@group(0) @binding(7) var shadowCmp: sampler_comparison;
`;

// Bilinear sampling by hand, because 32-bit float textures are not filterable everywhere.
const MAP_FUNCS = /* wgsl */ `
fn mapSample(t: texture_2d<f32>, uv: vec2f) -> vec4f {
  let size = vec2f(textureDimensions(t));
  let x = uv * size - 0.5;
  let fi = floor(x);
  let f = x - fi;
  let i = vec2i(fi);
  let mx = vec2i(size) - 1;
  let a = textureLoad(t, clamp(i, vec2i(0), mx), 0);
  let b = textureLoad(t, clamp(i + vec2i(1, 0), vec2i(0), mx), 0);
  let c = textureLoad(t, clamp(i + vec2i(0, 1), vec2i(0), mx), 0);
  let d = textureLoad(t, clamp(i + vec2i(1, 1), vec2i(0), mx), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

fn nearUV(p: vec2f) -> vec2f { return (p - F.maps.xy) / (2.0 * F.mapsExt.x) + 0.5; }
fn farUV(p: vec2f) -> vec2f { return (p - F.maps.zw) / (2.0 * F.mapsExt.y) + 0.5; }
fn edgeOf(uv: vec2f) -> f32 { return max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0; }

// height, dh/dx, dh/dz, ambient occlusion
fn terrainAt(p: vec2f) -> vec4f {
  let uf = farUV(p);
  var res = mapSample(farMap, uf);
  let un = nearUV(p);
  let en = edgeOf(un);
  if (en < 0.98) {
    let w = 1.0 - smoothstep(0.85, 0.98, en);
    res = mix(res, mapSample(nearMap, un), w);
  }
  return res;
}

// terrain, with the analytic function beyond the far map (vertex use only: it is costly)
fn terrainAtFar(p: vec2f) -> vec4f {
  let ef = edgeOf(farUV(p));
  var res = vec4f(0.0, 0.0, 0.0, 1.0);
  if (ef < 0.99) { res = terrainAt(p); }
  if (ef > 0.93) {
    let e = 30.0;
    let h0 = terrainFn(p, 7);
    let hx = terrainFn(p + vec2f(e, 0.0), 7);
    let hz = terrainFn(p + vec2f(0.0, e), 7);
    let a = vec4f(h0, (hx - h0) / e, (hz - h0) / e, 1.0);
    res = mix(res, a, smoothstep(0.93, 0.99, ef));
  }
  return res;
}

fn heightShadow(p: vec2f) -> f32 {
  let un = nearUV(p);
  let en = edgeOf(un);
  var s = 1.0;
  let ef = edgeOf(farUV(p));
  if (ef < 0.99) { s = mapSample(farShadow, farUV(p)).x; }
  if (en < 0.98) {
    let w = 1.0 - smoothstep(0.85, 0.98, en);
    s = mix(s, mapSample(nearShadow, un).x, w);
  }
  return s;
}

// The ground rises ahead and behind (spinward), because the floor is a cylinder.
fn curveY(p: vec3f) -> f32 {
  let dz = p.z - F.camPos.z;
  return dz * dz / (2.0 * F.ring.x);
}
`;

const LIGHTING = /* wgsl */ `
fn ambientIrr(n: vec3f) -> vec3f {
  let y = n.y;
  if (y >= 0.0) { return mix(AMB[1].rgb, AMB[0].rgb, y); }
  return mix(AMB[1].rgb, AMB[2].rgb, -y);
}

fn shadowVis(wp: vec3f, nrm: vec3f) -> f32 {
  let camD = length(wp - F.camPos.xyz);
  for (var c = 0; c < 2; c++) {
    var m = F.shadow0;
    if (c == 1) { m = F.shadow1; }
    let bias = select(0.25, 1.2, c == 1);
    let lp = m * vec4f(wp + nrm * bias, 1.0);
    let uv = lp.xy * vec2f(0.5, -0.5) + 0.5;
    if (all(uv > vec2f(0.03)) && all(uv < vec2f(0.97)) && lp.z < 1.0) {
      let texel = 1.0 / f32(textureDimensions(shadowMap).x);
      var acc = 0.0;
      for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
          acc += textureSampleCompareLevel(shadowMap, shadowCmp, uv + vec2f(f32(x), f32(y)) * texel * 1.5, c, lp.z - 0.0003);
        }
      }
      let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
      let fade = smoothstep(0.8, 0.94, edge);
      return mix(acc / 9.0, 1.0, select(0.0, fade, c == 1));
    }
  }
  return 1.0;
}

fn ggx(ndh: f32, a: f32) -> f32 {
  let a2 = a * a;
  let d = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d);
}

fn shadeSurface(alb: vec3f, n: vec3f, v: vec3f, rough: f32, sunVis: f32, ao: f32, y: f32) -> vec3f {
  let l = F.sunDir.xyz;
  let hv = normalize(l + v);
  let ndl = max(dot(n, l), 0.0);
  let ndv = max(dot(n, v), 1e-3);
  let ndh = max(dot(n, hv), 0.0);
  let vdh = max(dot(v, hv), 0.0);
  let a = rough * rough;
  let fr = 0.04 + 0.96 * pow(1.0 - vdh, 5.0);
  let k = a * 0.5;
  let g = (ndl / (ndl * (1.0 - k) + k)) * (ndv / (ndv * (1.0 - k) + k));
  let spec = ggx(ndh, a) * g * fr / max(4.0 * ndl * ndv, 1e-3);
  let sunL = sunRadianceAt(y);
  let direct = (alb / PI * (1.0 - fr) + vec3f(spec)) * sunL * ndl * sunVis;
  let amb = alb / PI * ambientIrr(n) * ao;
  let fAmb = 0.04 + 0.96 * pow(1.0 - ndv, 5.0) * (1.0 - rough);
  let specAmb = fAmb * ambientIrr(reflect(-v, n)) / PI * ao * 0.6;
  return direct + amb + specAmb;
}
`;

const GROUND = /* wgsl */ `
struct Mat { albedo: vec3f, rough: f32, grass: f32 };

fn grassColour(p: vec2f) -> vec3f {
  let n = fbm2(p / 55.0, 3);
  let m = fbm2(p / 9.0 + vec2f(3.0, 1.0), 2);
  var c = mix(vec3f(0.20, 0.25, 0.06), vec3f(0.42, 0.36, 0.10), smoothstep(-0.4, 0.4, n));
  c = mix(c, vec3f(0.34, 0.18, 0.06), smoothstep(0.25, 0.6, m) * 0.6);
  return c;
}

fn groundMaterial(p: vec3f, n: vec3f, dist: f32) -> Mat {
  let water = F.mapsExt.z;
  let slope = 1.0 - n.y;
  let h = p.y;
  let nz = fbm2(p.xz / 30.0, 3);
  let forest = forestMask(p.xz, h, slope, water);
  // rock with banded strata
  let band = sin(h * 0.045 + fbm2(p.xz / 400.0, 3) * 4.0 + noised(vec2f(h * 0.2, 0.5)).x * 0.6);
  var rock = mix(vec3f(0.23, 0.19, 0.22), vec3f(0.42, 0.22, 0.13), smoothstep(-0.2, 0.6, band));
  rock = mix(rock, vec3f(0.56, 0.48, 0.40), smoothstep(0.75, 0.95, band) * 0.8);
  rock *= 0.85 + 0.3 * fbm2(p.xz / 6.0 + vec2f(p.y / 6.0), 3);
  let rockW = smoothstep(0.26, 0.40, slope + nz * 0.08);
  // grass downs with drifts of flowers
  var grass = grassColour(p.xz);
  let bloom = smoothstep(0.15, 0.45, fbm2(p.xz / 140.0 + vec2f(9.0, 1.0), 3));
  let fl = fbm2(p.xz / 3.0, 2);
  let flowerC = mix(vec3f(0.65, 0.22, 0.45), vec3f(0.85, 0.72, 0.25), smoothstep(-0.2, 0.2, fbm2(p.xz / 60.0, 2)));
  grass = mix(grass, flowerC, bloom * smoothstep(0.1, 0.4, fl) * 0.55);
  // forest floor: dark soil and crimson litter; from far away, the canopy colour
  let floorC = mix(vec3f(0.07, 0.035, 0.025), vec3f(0.22, 0.05, 0.04), smoothstep(-0.3, 0.4, nz));
  let canopyC = vec3f(0.30, 0.035, 0.035) * (0.8 + 0.4 * fbm2(p.xz / 25.0, 2));
  let farCanopy = smoothstep(3000.0, 5000.0, dist);
  var soft = mix(grass, mix(floorC, canopyC, farCanopy), smoothstep(0.2, 0.7, forest));
  // shore sand and wet edge
  let sand = vec3f(0.58, 0.50, 0.40);
  let shore = 1.0 - smoothstep(water + 0.5, water + 3.5 + nz * 2.0, h);
  soft = mix(soft, sand, shore);
  let under = 1.0 - smoothstep(water - 0.2, water + 0.2, h);
  soft = mix(soft, vec3f(0.20, 0.17, 0.13), under);
  var alb = mix(soft, rock, rockW);
  // high, pale scree
  alb = mix(alb, vec3f(0.62, 0.58, 0.60), smoothstep(1500.0, 1900.0, h + nz * 200.0) * (1.0 - rockW * 0.4));
  let rough = mix(mix(0.9, 0.75, rockW), 0.35, under);
  let grassW = (1.0 - rockW) * (1.0 - shore) * (1.0 - smoothstep(0.3, 0.7, forest)) * (1.0 - under);
  return Mat(alb, rough, grassW);
}
`;

const SCENE_HEADER = COMMON + SCENE_BINDINGS + MAP_FUNCS;
const FORWARD_HEADER = SCENE_HEADER + SHADOWMAP_BINDINGS + LIGHTING + GROUND;

// ---------------- compute: bake the world function into maps ----------------
export const MAP_GEN = COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
struct MapParams { origin: vec2f, half: f32, octaves: f32 };
@group(0) @binding(1) var<uniform> MP: MapParams;
@group(0) @binding(2) var heightOut: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(heightOut);
  if (id.x >= size.x || id.y >= size.y) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let p = MP.origin + (uv - 0.5) * 2.0 * MP.half;
  textureStore(heightOut, id.xy, vec4f(terrainFn(p, i32(MP.octaves)), 0.0, 0.0, 0.0));
}
`;

export const MAP_DERIVE = /* wgsl */ `
struct MapParams { origin: vec2f, half: f32, octaves: f32 };
@group(0) @binding(1) var<uniform> MP: MapParams;
@group(0) @binding(2) var heightIn: texture_2d<f32>;
@group(0) @binding(3) var mapOut: texture_storage_2d<rgba32float, write>;

fn H(i: vec2i) -> f32 {
  let s = vec2i(textureDimensions(heightIn)) - 1;
  return textureLoad(heightIn, clamp(i, vec2i(0), s), 0).x;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(heightIn);
  if (id.x >= size.x || id.y >= size.y) { return; }
  let i = vec2i(id.xy);
  let texel = 2.0 * MP.half / f32(size.x);
  let h = H(i);
  let dx = (H(i + vec2i(1, 0)) - H(i - vec2i(1, 0))) / (2.0 * texel);
  let dz = (H(i + vec2i(0, 1)) - H(i - vec2i(0, 1))) / (2.0 * texel);
  // horizon-based ambient occlusion in 8 directions
  var occ = 0.0;
  for (var k = 0; k < 8; k++) {
    let a = f32(k) * 0.785398 + 0.3;
    let dir = vec2f(cos(a), sin(a));
    var maxS = 0.0;
    var r = 1.0;
    for (var s = 0; s < 7; s++) {
      let o = vec2i(round(dir * r));
      let dh = H(i + o) - h;
      maxS = max(maxS, dh / (r * texel));
      r *= 2.0;
    }
    occ += maxS / sqrt(1.0 + maxS * maxS);
  }
  let ao = clamp(1.0 - occ / 8.0 * 1.1, 0.0, 1.0);
  textureStore(mapOut, id.xy, vec4f(h, dx, dz, ao));
}
`;

// Soft terrain self-shadowing, marched over the maps towards the star.
export const MAP_SHADOW = COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var nearMap: texture_2d<f32>;
@group(0) @binding(2) var farMap: texture_2d<f32>;
struct MapParams { origin: vec2f, half: f32, octaves: f32 };
@group(0) @binding(3) var<uniform> MP: MapParams;
@group(0) @binding(4) var shadowOut: texture_storage_2d<r32float, write>;
` + MAP_FUNCS.replace(/fn heightShadow[\s\S]*?\n}\n/, '') + /* wgsl */ `
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(shadowOut);
  if (id.x >= size.x || id.y >= size.y) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let p = MP.origin + (uv - 0.5) * 2.0 * MP.half;
  let s = F.sunDir.xyz;
  let horiz = length(s.xz);
  if (s.y <= 0.0) { textureStore(shadowOut, id.xy, vec4f(0.0)); return; }
  let dir = s.xz / max(horiz, 1e-5);
  let tanE = s.y / max(horiz, 1e-5);
  let h0 = terrainAt(p).x + 0.5;
  var vis = 1.0;
  let texel = 2.0 * MP.half / f32(size.x);
  var t = texel * 0.75;
  for (var k = 0; k < 72; k++) {
    let q = p + dir * t;
    let rayH = h0 + t * tanE;
    let th = terrainAt(q).x;
    let pen = (rayH - th) / (t * 0.035 + 1.0);
    vis = min(vis, clamp(pen * 0.5 + 0.5, 0.0, 1.0));
    if (vis <= 0.0 || rayH > 2600.0) { break; }
    t *= 1.075;
    t += texel * 0.25;
  }
  textureStore(shadowOut, id.xy, vec4f(vis * vis * (3.0 - 2.0 * vis)));
}
`;

// Sky irradiance on up, sideways and down facing surfaces, from the same sky model.
export const AMBIENT = COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<storage, read_write> OUT: array<vec4f, 4>;
var<workgroup> acc: array<vec3f, 128>;
var<workgroup> accS: array<vec3f, 128>;

@compute @workgroup_size(128)
fn main(@builtin(local_invocation_index) li: u32) {
  let i = f32(li);
  let n = 128.0;
  let y = 1.0 - (i + 0.5) / n;               // upper hemisphere, uniform in solid angle
  let r = sqrt(max(1.0 - y * y, 0.0));
  let phi = i * 2.39996323;
  let d = vec3f(cos(phi) * r, y, sin(phi) * r);
  let o = vec3f(0.0, 2.0, 0.0);
  let a = atmosphere(o, d, 1e7, 16, 0.5);
  let hit = ringHit(o, d);
  var Lb = vec3f(0.0);
  if (hit.kind != 0) { Lb = beyondRadiance(o, d, hit); }
  // leave the star disc out: direct light is handled separately
  let L = a.L + a.T * select(Lb, vec3f(0.0), dot(d, F.sunDir.xyz) > cos(F.sunTint.w * 1.5));
  let dw = 2.0 * PI / n;
  acc[li] = L * y * dw;                       // irradiance on an up-facing surface
  accS[li] = L * max(d.x, 0.0) * dw;          // on a sideways-facing surface (sky half)
  workgroupBarrier();
  if (li == 0u) {
    var up = vec3f(0.0); var side = vec3f(0.0);
    for (var k = 0; k < 128; k++) { up += acc[k]; side += accS[k]; }
    let sunGround = sunRadianceAt(0.0) * max(F.sunDir.y, 0.0);
    let groundAlb = vec3f(0.16, 0.12, 0.08);
    let down = groundAlb * (sunGround * 0.8 + up);  // light bounced off the ground
    // a sideways surface sees half sky, half ground
    let sideAll = side + down * 0.5;
    OUT[0] = vec4f(up, 1.0);
    OUT[1] = vec4f(sideAll, 1.0);
    OUT[2] = vec4f(down, 1.0);
    OUT[3] = vec4f(sunRadianceAt(2.0), 1.0);
  }
}
`;

// GPU-driven scattering of trees and rocks: one thread per cell, appended to draw lists.
export const SCATTER = COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var nearMap: texture_2d<f32>;
@group(0) @binding(2) var farMap: texture_2d<f32>;
struct Inst { a: vec4f, b: vec4f };
struct ScatterParams { centre: vec2f, cell: f32, cells: f32, radius: f32, hiDist: f32, shadowDist: f32, kind: f32 };
@group(0) @binding(3) var<uniform> SP: ScatterParams;
@group(0) @binding(4) var<storage, read_write> args: array<atomic<u32>, 20>;
@group(0) @binding(5) var<storage, read_write> listHi: array<Inst>;
@group(0) @binding(6) var<storage, read_write> listLo: array<Inst>;
@group(0) @binding(7) var<storage, read_write> listShadow: array<Inst>;
` + MAP_FUNCS.replace(/fn heightShadow[\s\S]*?\n}\n/, '') + /* wgsl */ `
fn visible(c: vec3f, r: f32) -> bool {
  let v = c - F.camPos.xyz;
  let z = dot(v, F.camFwd.xyz);
  if (z < -r) { return false; }
  let x = dot(v, F.camRight.xyz);
  let y = dot(v, F.camUp.xyz);
  let zx = max(z, 0.0) * F.camRight.w;
  let zy = max(z, 0.0) * F.camUp.w;
  return abs(x) < zx + r * 1.5 && abs(y) < zy + r * 1.5;
}

fn push(list: u32, inst: Inst) {
  // args layout: 5 u32 per list (indexCount, instanceCount, firstIndex, baseVertex, firstInstance)
  let cap = arrayLength(&listLo);
  if (list == 0u) { let i = atomicAdd(&args[1], 1u); if (i < arrayLength(&listHi)) { listHi[i] = inst; } }
  if (list == 1u) { let i = atomicAdd(&args[6], 1u); if (i < cap) { listLo[i] = inst; } }
  if (list == 2u) { let i = atomicAdd(&args[11], 1u); if (i < arrayLength(&listShadow)) { listShadow[i] = inst; } }
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let n = u32(SP.cells);
  if (id.x >= n * n) { return; }
  let cx = i32(id.x % n) - i32(n / 2u);
  let cz = i32(id.x / n) - i32(n / 2u);
  let base = floor(SP.centre / SP.cell);
  let cell = base + vec2f(f32(cx), f32(cz));
  let ci = vec2i(cell) + vec2i(i32(SP.kind) * 9173, 0);
  let r0 = h2(ci); let r1 = h2(ci + vec2i(31, 17)); let r2 = h2(ci + vec2i(57, 91)); let r3 = h2(ci + vec2i(13, 71));
  let p = (cell + vec2f(r0, r1) * 0.9 + 0.05) * SP.cell;
  let dist2 = length(p - F.camPos.xz);
  if (dist2 > SP.radius) { return; }
  let t = terrainAt(p);
  let slope = 1.0 - 1.0 / sqrt(1.0 + dot(t.yz, t.yz));
  let water = F.mapsExt.z;
  var keep = false;
  var scale = 1.0;
  if (SP.kind < 0.5) {
    let f = forestMask(p, t.x, slope, water);
    let edge = smoothstep(0.0, 0.5, f);
    keep = r2 < f * 0.95 && (r3 > 0.15 || f > 0.6);
    scale = mix(0.55, 1.25, r3) * mix(0.75, 1.0, edge);
  } else {
    let rocky = smoothstep(0.12, 0.35, slope) + 0.25;
    keep = r2 < rocky * 0.35 && t.x > water - 1.0;
    scale = mix(0.4, 3.2, r3 * r3);
  }
  if (!keep) { return; }
  let y = t.x - select(0.4, 0.35 * scale, SP.kind > 0.5);
  var pos = vec3f(p.x, y, p.y);
  pos.y += (pos.z - F.camPos.z) * (pos.z - F.camPos.z) / (2.0 * F.ring.x);
  let inst = Inst(vec4f(pos, scale), vec4f(r0 * 6.2831, r1, SP.kind, slope));
  let radius = select(14.0, 3.0, SP.kind > 0.5) * scale;
  let centre = pos + vec3f(0.0, select(16.0, 0.0, SP.kind > 0.5) * scale, 0.0);
  if (dist2 < SP.shadowDist) { push(2u, inst); }
  if (visible(centre, radius * 1.6)) {
    if (dist2 < SP.hiDist) { push(0u, inst); } else { push(1u, inst); }
  }
}
`;

// ---------------- forward pass (MSAA, HDR colour + distance) ----------------
export const TERRAIN = FORWARD_HEADER + /* wgsl */ `
override GRID_A: u32 = 1024u;
override GRID_R0: f32 = 0.4;
override GRID_K: f32 = 0.03;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) wp: vec3f,
  @location(1) h: f32,
  @location(2) nrm: vec3f,
  @location(3) ao: f32,
};

fn gridXZ(vi: u32) -> vec2f {
  let j = vi / GRID_A;
  let k = vi % GRID_A;
  let ang = f32(k) / f32(GRID_A) * 6.2831853;
  var r = 0.0;
  if (j > 0u) { r = GRID_R0 * exp(GRID_K * f32(j - 1u)); }
  return F.grid.xy + vec2f(cos(ang), sin(ang)) * r;
}

@vertex fn vsTerrain(@builtin(vertex_index) vi: u32) -> VOut {
  let xz = gridXZ(vi);
  let t = terrainAtFar(xz);
  var h = t.x;
  let camD = length(xz - F.camPos.xz);
  if (camD < 300.0) { h += detailH(xz).x * (1.0 - smoothstep(150.0, 300.0, camD)); }
  var wp = vec3f(xz.x, h, xz.y);
  let y = h + curveY(wp);
  var o: VOut;
  o.pos = F.viewProj * vec4f(xz.x, y, xz.y, 1.0);
  o.wp = vec3f(xz.x, y, xz.y);
  o.h = h;
  o.nrm = normalize(vec3f(-t.y, 1.0, -t.z));
  o.ao = t.w;
  return o;
}

struct FOut { @location(0) colour: vec4f, @location(1) dist: f32 };

@fragment fn fsTerrain(in: VOut) -> FOut {
  let cam = F.camPos.xyz;
  let dist = length(in.wp - cam);
  let p2 = in.wp.xz;
  var grad = vec2f(0.0);
  var ao = in.ao;
  var n = in.nrm;
  if (edgeOf(farUV(p2)) < 0.93) {
    let t = terrainAt(p2);
    grad = t.yz;
    ao = t.w;
    if (dist < 400.0) { grad += detailH(p2).yz * (1.0 - smoothstep(200.0, 400.0, dist)); }
    n = normalize(vec3f(-grad.x, 1.0, -grad.y));
  }
  let p = vec3f(p2.x, in.h, p2.y);
  let m = groundMaterial(p, n, dist);
  var nn = n;
  // micro relief for rock and soil close up
  if (dist < 60.0) {
    let e = 0.15;
    let b0 = fbm3(p * 2.0, 3);
    let bx = fbm3((p + vec3f(e, 0.0, 0.0)) * 2.0, 3);
    let bz = fbm3((p + vec3f(0.0, 0.0, e)) * 2.0, 3);
    let k = 0.35 * (1.0 - smoothstep(30.0, 60.0, dist));
    nn = normalize(nn - vec3f(bx - b0, 0.0, bz - b0) / e * k);
  }
  let v = normalize(cam - in.wp);
  let sv = heightShadow(p2) * cloudShadow(in.wp) * shadowVis(in.wp, nn);
  // grass blades fill in the near ground: darken the soil under them a little
  let col = shadeSurface(m.albedo, nn, v, m.rough, sv, ao, in.h);
  var o: FOut;
  o.colour = vec4f(col, 0.0);
  o.dist = dist * 0.001;   // km: half floats stop at 65,504
  return o;
}

// ---- water: the same grid, flat at the water level ----
fn waveNormal(p: vec2f, dist: f32) -> vec3f {
  let t = F.camPos.w;
  var g = vec2f(0.0);
  // octaves fade out before they get smaller than a pixel, so far water turns to a calm mirror
  g += noised(p / 23.0 + vec2f(t * 0.05, t * 0.03)).yz / 23.0 * 0.35 * (1.0 - smoothstep(1500.0, 5000.0, dist));
  g += noised(p / 7.0 + vec2f(t * 0.11, t * 0.07)).yz / 7.0 * 0.30 * (1.0 - smoothstep(300.0, 1500.0, dist));
  g += noised(M2 * p / 2.3 + vec2f(-t * 0.19, t * 0.13)).yz / 2.3 * 0.12 * (1.0 - smoothstep(80.0, 400.0, dist));
  g += noised(p / 0.7 + vec2f(t * 0.5, -t * 0.3)).yz / 0.7 * 0.03 * (1.0 - smoothstep(20.0, 80.0, dist));
  return normalize(vec3f(-g.x, 1.0, -g.y));
}

@vertex fn vsWater(@builtin(vertex_index) vi: u32) -> VOut {
  let xz = gridXZ(vi);
  let h = F.mapsExt.z;
  var o: VOut;
  let y = h + curveY(vec3f(xz.x, h, xz.y));
  o.pos = F.viewProj * vec4f(xz.x, y, xz.y, 1.0);
  o.wp = vec3f(xz.x, y, xz.y);
  o.h = h;
  o.nrm = vec3f(0.0, 1.0, 0.0);
  o.ao = 1.0;
  return o;
}

@fragment fn fsWater(in: VOut) -> FOut {
  let cam = F.camPos.xyz;
  let dist = length(in.wp - cam);
  let t = terrainAt(in.wp.xz);
  let depth = F.mapsExt.z - t.x;
  if (depth < -2.0) { discard; }
  let v = normalize(cam - in.wp);
  let n = waveNormal(in.wp.xz, dist);
  let ndv = max(dot(n, v), 0.0);
  let fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  let sunL = sunRadianceAt(in.h);
  let sv = heightShadow(in.wp.xz) * cloudShadow(in.wp);
  // what is under the water: the bed, absorbed with depth, plus light scattered in the water
  let path = max(depth, 0.0) * (1.0 + 1.0 / max(ndv, 0.1));
  let absorb = exp(-path * vec3f(0.42, 0.11, 0.07));
  let bed = vec3f(0.20, 0.16, 0.11) * (sunL * max(F.sunDir.y, 0.0) * sv + AMB[0].rgb) / PI;
  let scatterC = vec3f(0.01, 0.075, 0.07) * (sunL * sv * 0.5 + AMB[0].rgb) / PI;
  var under = bed * absorb + scatterC * (1.0 - exp(-path * 0.25));
  // foam where it laps the shore
  let foam = (1.0 - smoothstep(0.0, 0.5, depth)) * smoothstep(0.1, 0.5, fbm2(in.wp.xz * 1.3 + vec2f(F.camPos.w * 0.2), 2) + 0.3);
  under = mix(under, vec3f(0.8) * (sunL * sv * max(F.sunDir.y, 0.0) + AMB[0].rgb) / PI, foam * 0.7);
  // sun glitter
  let hv = normalize(F.sunDir.xyz + v);
  let spec = ggx(max(dot(n, hv), 0.0), 0.06) * fres * 0.25;
  let col = under * (1.0 - fres) + sunL * spec * sv;
  var o: FOut;
  o.colour = vec4f(col, fres * (1.0 - foam));   // alpha carries reflectivity to the composite pass
  o.dist = dist * 0.001;   // km: half floats stop at 65,504
  return o;
}
`;

// Trees and rocks: instanced meshes from the scatter lists.
export const PROPS = FORWARD_HEADER + /* wgsl */ `
struct Inst { a: vec4f, b: vec4f };
@group(1) @binding(0) var<storage, read> INST: array<Inst>;

struct VIn { @location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) attr: vec2f };
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) wp: vec3f,
  @location(1) nrm: vec3f,
  @location(2) @interpolate(flat) mat: u32,
  @location(3) ao: f32,
  @location(4) seed: f32,
  @location(5) lp: vec3f,
};

fn placeVertex(v: VIn, ii: u32) -> VOut {
  let inst = INST[ii];
  let s = inst.a.w;
  let c = cos(inst.b.x); let sn = sin(inst.b.x);
  var lp = v.pos;
  // wind sway, stronger higher up the tree
  if (inst.b.z < 0.5) {
    let sway = sin(F.camPos.w * 0.8 + inst.b.y * 20.0) * 0.012 * max(lp.y - 4.0, 0.0) / 20.0;
    lp.x += sway * lp.y * 0.08;
  }
  let rp = vec3f(c * lp.x - sn * lp.z, lp.y, sn * lp.x + c * lp.z) * s;
  let rn = vec3f(c * v.nrm.x - sn * v.nrm.z, v.nrm.y, sn * v.nrm.x + c * v.nrm.z);
  var o: VOut;
  let wp = inst.a.xyz + rp;
  o.pos = F.viewProj * vec4f(wp, 1.0);
  o.wp = wp;
  o.nrm = rn;
  o.mat = u32(v.attr.x + 0.5);
  o.ao = v.attr.y;
  o.seed = inst.b.y;
  o.lp = v.pos;
  return o;
}

@vertex fn vsProp(v: VIn, @builtin(instance_index) ii: u32) -> VOut { return placeVertex(v, ii); }

struct FOut { @location(0) colour: vec4f, @location(1) dist: f32 };

@fragment fn fsProp(in: VOut, @builtin(front_facing) ff: bool) -> FOut {
  let cam = F.camPos.xyz;
  let dist = length(in.wp - cam);
  let v = normalize(cam - in.wp);
  var n = normalize(in.nrm);
  if (!ff) { n = -n; }
  var alb = vec3f(0.5);
  var rough = 0.8;
  var trans = 0.0;
  if (in.mat == 0u) {
    // bark: deep grooves running up the trunk
    let ang = atan2(in.lp.z, in.lp.x);
    let g = fbm2(vec2f(ang * 5.0, in.lp.y * 0.25), 3);
    alb = mix(vec3f(0.07, 0.045, 0.04), vec3f(0.19, 0.12, 0.10), smoothstep(-0.3, 0.4, g));
    n = normalize(n + vec3f(cos(ang + 1.57), 0.0, sin(ang + 1.57)) * g * 0.25);
  } else if (in.mat == 1u) {
    // foliage: clumped leaves, crimson to rose, light passing through
    let q = in.wp * 0.9;
    let l1 = fbm3(q, 3);
    let l2 = noise3(in.wp * 4.0);
    let base = mix(vec3f(0.34, 0.025, 0.035), vec3f(0.62, 0.11, 0.05), in.seed);
    alb = base * (0.55 + 0.9 * l1) * (0.8 + 0.4 * l2);
    alb = mix(alb, vec3f(0.75, 0.32, 0.12), smoothstep(0.62, 0.8, l1) * 0.5);
    let e = 0.25;
    let gx = fbm3(q + vec3f(e, 0.0, 0.0), 3) - l1;
    let gy = fbm3(q + vec3f(0.0, e, 0.0), 3) - l1;
    let gz = fbm3(q + vec3f(0.0, 0.0, e), 3) - l1;
    n = normalize(n - vec3f(gx, gy, gz) / e * 0.6);
    rough = 0.65;
    trans = 1.0;
  } else {
    // rock, mossy on top
    let st = fbm3(in.wp * 0.8, 4);
    alb = mix(vec3f(0.22, 0.19, 0.21), vec3f(0.40, 0.30, 0.25), st);
    let moss = smoothstep(0.45, 0.8, n.y + st * 0.3);
    alb = mix(alb, vec3f(0.18, 0.20, 0.05), moss * 0.8);
    rough = 0.75;
  }
  let sv = heightShadow(in.wp.xz) * cloudShadow(in.wp) * shadowVis(in.wp, n);
  var ao = in.ao;
  var col = shadeSurface(alb, n, v, rough, sv, ao, in.wp.y);
  if (trans > 0.0) {
    // light through thin leaves, seen against the star
    let back = pow(max(dot(-v, F.sunDir.xyz), 0.0), 3.0);
    let wrap = max(dot(-n, F.sunDir.xyz) + 0.4, 0.0) / 1.4;
    col += alb * vec3f(1.0, 0.55, 0.35) * sunRadianceAt(in.wp.y) * (back * 0.8 + wrap * 0.25) * sv * ao / PI;
  }
  var o: FOut;
  o.colour = vec4f(col, 0.0);
  o.dist = dist * 0.001;   // km: half floats stop at 65,504
  return o;
}
`;

// Depth-only shadow pass for the props.
export const PROPS_SHADOW = COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
struct Inst { a: vec4f, b: vec4f };
@group(1) @binding(0) var<storage, read> INST: array<Inst>;
@group(1) @binding(1) var<uniform> CASCADE: vec4f;
struct VIn { @location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) attr: vec2f };
@vertex fn vsShadow(v: VIn, @builtin(instance_index) ii: u32) -> @builtin(position) vec4f {
  let inst = INST[ii];
  let s = inst.a.w;
  let c = cos(inst.b.x); let sn = sin(inst.b.x);
  let lp = v.pos;
  let rp = vec3f(c * lp.x - sn * lp.z, lp.y, sn * lp.x + c * lp.z) * s;
  let wp = inst.a.xyz + rp;
  var m = F.shadow0;
  if (CASCADE.x > 0.5) { m = F.shadow1; }
  return m * vec4f(wp, 1.0);
}
`;

// Grass: one blade per instance, generated entirely in the vertex shader.
export const GRASS = FORWARD_HEADER + /* wgsl */ `
override GRASS_N: u32 = 600u;
override GRASS_SPACING: f32 = 0.12;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) wp: vec3f,
  @location(1) nrm: vec3f,
  @location(2) col: vec3f,
  @location(3) hgt: f32,
};

@vertex fn vsGrass(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  var o: VOut;
  o.pos = vec4f(0.0, 0.0, -2.0, 1.0);   // culled unless the blade survives
  o.wp = vec3f(0.0); o.nrm = vec3f(0.0, 1.0, 0.0); o.col = vec3f(0.0); o.hgt = 0.0;
  let n = GRASS_N;
  let cx = i32(ii % n) - i32(n / 2u);
  let cz = i32(ii / n) - i32(n / 2u);
  let base = floor(F.grid.zw / GRASS_SPACING);
  let cell = base + vec2f(f32(cx), f32(cz));
  let ci = vec2i(cell);
  let r = vec4f(h2(ci), h2(ci + vec2i(5, 3)), h2(ci + vec2i(11, 29)), h2(ci + vec2i(41, 7)));
  let p = (cell + r.xy) * GRASS_SPACING;
  let range = f32(n) * GRASS_SPACING * 0.5;
  let d = length(p - F.camPos.xz);
  if (d > range) { return o; }
  // cull blades behind the camera
  let toP = vec3f(p.x, F.camPos.y, p.y) - F.camPos.xyz;
  if (dot(toP, F.camFwd.xyz) < -2.0) { return o; }
  let t = terrainAt(p);
  let nrmG = normalize(vec3f(-t.y, 1.0, -t.z));
  var h = t.x + detailH(p).x * (1.0 - smoothstep(150.0, 300.0, d));
  let m = groundMaterial(vec3f(p.x, h, p.y), nrmG, d);
  let clump = smoothstep(-0.3, 0.4, fbm2(p / 2.5, 2));
  if (r.z > m.grass * (0.55 + 0.45 * clump)) { return o; }
  let fade = 1.0 - smoothstep(range * 0.65, range, d);
  let height = mix(0.25, 0.85, r.w * r.w) * (0.6 + 0.6 * clump) * fade;
  if (height < 0.02) { return o; }
  let width = 0.035 + 0.02 * r.y;
  // blade: 7 vertices, a strip of 3 quads and a tip
  let level = f32(vi / 2u) / 3.0;
  var side = f32(vi % 2u) * 2.0 - 1.0;
  var lv = level;
  if (vi == 6u) { side = 0.0; lv = 1.0; }
  let ang = r.x * 6.2831;
  let facing = vec2f(cos(ang), sin(ang));
  let across = vec2f(-facing.y, facing.x);
  let wind = sin(F.camPos.w * 1.7 + p.x * 0.35 + p.y * 0.2 + fbm2(p / 8.0 + vec2f(F.camPos.w * 0.15, 0.0), 2) * 3.0);
  let bend = (0.25 + 0.25 * r.z + wind * 0.18) * lv * lv * height;
  let w = width * (1.0 - lv * 0.85);
  var wp = vec3f(p.x, h, p.y);
  wp += vec3f(across.x, 0.0, across.y) * side * w;
  wp += vec3f(facing.x, 0.0, facing.y) * bend;
  wp.y += lv * height * (1.0 - 0.25 * lv * lv * (0.5 + r.z));
  wp.y += curveY(wp);
  o.pos = F.viewProj * vec4f(wp, 1.0);
  o.wp = wp;
  let bn = normalize(vec3f(facing.x, 0.0, facing.y) * -1.0 + vec3f(across.x, 0.0, across.y) * side * 0.4);
  o.nrm = normalize(mix(bn, nrmG, 0.55));
  var c = grassColour(p) * mix(0.85, 1.15, r.y);
  // a few flowering stems
  let bloom = smoothstep(0.15, 0.45, fbm2(p / 140.0 + vec2f(9.0, 1.0), 3));
  if (r.w > 0.86 && r.y < bloom) {
    c = mix(vec3f(0.80, 0.25, 0.55), vec3f(0.95, 0.80, 0.30), step(0.5, h2(ci + vec2i(3, 3))));
  }
  o.col = c;
  o.hgt = lv;
  return o;
}

struct FOut { @location(0) colour: vec4f, @location(1) dist: f32 };

@fragment fn fsGrass(in: VOut, @builtin(front_facing) ff: bool) -> FOut {
  let cam = F.camPos.xyz;
  let dist = length(in.wp - cam);
  let v = normalize(cam - in.wp);
  var n = normalize(in.nrm);
  if (dot(n, v) < 0.0) { n = normalize(n - 1.4 * dot(n, v) * v); }
  let alb = in.col * mix(0.35, 1.15, in.hgt);
  let sv = heightShadow(in.wp.xz) * cloudShadow(in.wp) * shadowVis(in.wp, vec3f(0.0, 1.0, 0.0));
  let ao = mix(0.35, 1.0, in.hgt);
  var col = shadeSurface(alb, n, v, 0.6, sv, ao, in.wp.y);
  let back = pow(max(dot(-v, F.sunDir.xyz), 0.0), 2.0);
  col += alb * vec3f(0.9, 1.0, 0.5) * sunRadianceAt(in.wp.y) * back * 0.35 * sv * in.hgt / PI;
  var o: FOut;
  o.colour = vec4f(col, 0.0);
  o.dist = dist * 0.001;   // km: half floats stop at 65,504
  return o;
}
`;

// ---------------- composite: sky, clouds, aerial perspective, water reflections ----------------
export const COMPOSITE = SCENE_HEADER + /* wgsl */ `
@group(1) @binding(0) var sceneTex: texture_2d<f32>;
@group(1) @binding(1) var distTex: texture_2d<f32>;
override CLOUD_STEPS: i32 = 64;
override LIGHT_STEPS: i32 = 6;
override SSR_STEPS: i32 = 40;

fn rayDir(px: vec2f) -> vec3f {
  var ndc = (px * F.res.zw) * 2.0 - 1.0;
  ndc.y = -ndc.y;
  ndc -= F.jitter.xy;
  return normalize(F.camFwd.xyz + ndc.x * F.camRight.w * F.camRight.xyz + ndc.y * F.camUp.w * F.camUp.xyz);
}

struct Cloud { L: vec3f, T: f32, depth: f32 };

fn marchClouds(o: vec3f, d: vec3f, tLimit: f32, steps: i32, jit: f32) -> Cloud {
  var res = Cloud(vec3f(0.0), 1.0, 0.0);
  let base = F.clouds.z; let top = F.clouds.w;
  var t0 = 0.0; var t1 = 0.0;
  if (abs(d.y) < 1e-5) {
    if (o.y < base || o.y > top) { return res; }
    t1 = 1e9;
  } else {
    let ta = (base - o.y) / d.y; let tb = (top - o.y) / d.y;
    t0 = max(min(ta, tb), 0.0); t1 = max(ta, tb);
  }
  let maxD = 70000.0;
  t1 = min(t1, min(tLimit, maxD));
  if (t1 <= t0) { return res; }
  let dt = (t1 - t0) / f32(steps);
  let mu = dot(d, F.sunDir.xyz);
  let sunDir = F.sunDir.xyz;
  var T = 1.0; var L = vec3f(0.0); var dAcc = 0.0; var wAcc = 0.0;
  for (var i = 0; i < steps; i++) {
    let t = t0 + (f32(i) + jit) * dt;
    let p = o + d * t;
    var dens = cloudDensity(p, true);
    dens *= 1.0 - smoothstep(maxD * 0.6, maxD, t);
    if (dens > 0.002) {
      // light reaching this point through the cloud towards the star
      var od = 0.0;
      var ls = 40.0;
      var lt = 0.0;
      for (var k = 0; k < LIGHT_STEPS; k++) {
        lt += ls;
        od += cloudDensity(p + sunDir * lt, k < 2) * ls;
        ls *= 1.9;
      }
      let sigma = 0.045;
      var ms = 0.0;
      var a = 1.0; var b = 1.0; var c = 1.0;
      for (var o2 = 0; o2 < 3; o2++) {
        let ph = mix(hg(mu * c, 0.75), hg(mu * c, -0.2), 0.35);
        ms += a * ph * exp(-sigma * od * b);
        a *= 0.55; b *= 0.4; c *= 0.6;
      }
      let powder = 1.0 - exp(-dens * sigma * 220.0);
      let hf = (p.y - base) / (top - base);
      let sunC = sunRadianceAt(p.y);
      let amb = mix(AMB[2].rgb * 0.6, AMB[0].rgb, hf * 0.7 + 0.3) / PI;
      let Ls = sunC * ms * mix(1.0, powder, 0.5) * 4.0 + amb * (0.6 + 0.4 * hf);
      let ext = dens * sigma;
      let segT = exp(-ext * dt);
      let w = T * (1.0 - segT);
      L += Ls * w;
      dAcc += t * w; wAcc += w;
      T *= segT;
      if (T < 0.01) { break; }
    }
  }
  res.L = L;
  res.T = T;
  res.depth = select(t0, dAcc / wAcc, wAcc > 0.0);
  return res;
}

// Everything seen along a ray from o: clouds, air, and what lies beyond (arch, rim walls, star)
// or an opaque surface at distance tEnd with radiance bg.
fn traceAir(o: vec3f, d: vec3f, tEnd: f32, bg: vec3f, cloudSteps: i32, atmSteps: i32, jit: f32) -> vec3f {
  let c = marchClouds(o, d, tEnd, cloudSteps, jit);
  if (c.T < 0.999) {
    let a1 = atmosphere(o, d, c.depth, max(atmSteps / 2, 6), jit);
    let a2 = atmosphere(o + d * c.depth, d, tEnd - c.depth, atmSteps, jit);
    return a1.L + a1.T * (c.L + c.T * (a2.L + a2.T * bg));
  }
  let a = atmosphere(o, d, tEnd, atmSteps, jit);
  return a.L + a.T * bg;
}

fn skyBackground(o: vec3f, d: vec3f) -> vec4f {   // rgb radiance, w distance to use for the air
  let lo = vec3f(0.0, o.y, 0.0);
  let hit = ringHit(lo, d);
  if (hit.kind == 1 && hit.t < 3.0e6) {
    // far floor beyond the terrain: plain ground, hidden by haze
    let n = vec3f(0.0, 1.0, 0.0);
    let alb = vec3f(0.13, 0.10, 0.07);
    let c = alb / PI * (sunRadianceAt(0.0) * max(F.sunDir.y, 0.0) + AMB[0].rgb);
    return vec4f(c, hit.t);
  }
  return vec4f(beyondRadiance(lo, d, hit), 1e9);
}

fn project(p: vec3f) -> vec3f {
  let c = F.viewProj * vec4f(p, 1.0);
  let ndc = c.xy / c.w;
  return vec3f((ndc * vec2f(0.5, -0.5) + 0.5) * F.res.xy, c.w);
}

fn waveNormal(p: vec2f, dist: f32) -> vec3f {
  let t = F.camPos.w;
  var g = vec2f(0.0);
  // octaves fade out before they get smaller than a pixel, so far water turns to a calm mirror
  g += noised(p / 23.0 + vec2f(t * 0.05, t * 0.03)).yz / 23.0 * 0.35 * (1.0 - smoothstep(1500.0, 5000.0, dist));
  g += noised(p / 7.0 + vec2f(t * 0.11, t * 0.07)).yz / 7.0 * 0.30 * (1.0 - smoothstep(300.0, 1500.0, dist));
  g += noised(M2 * p / 2.3 + vec2f(-t * 0.19, t * 0.13)).yz / 2.3 * 0.12 * (1.0 - smoothstep(80.0, 400.0, dist));
  g += noised(p / 0.7 + vec2f(t * 0.5, -t * 0.3)).yz / 0.7 * 0.03 * (1.0 - smoothstep(20.0, 80.0, dist));
  return normalize(vec3f(-g.x, 1.0, -g.y));
}

fn reflection(P: vec3f, r: vec3f, jit: f32) -> vec3f {
  // screen-space march first: mirror the forest and hills
  let o = F.camPos.xyz;
  var t = 2.0;
  let grow = pow(25000.0 / 2.0, 1.0 / f32(SSR_STEPS));
  for (var i = 0; i < SSR_STEPS; i++) {
    let q = P + r * t;
    let s = project(q);
    if (s.z <= 0.0 || any(s.xy < vec2f(0.0)) || any(s.xy >= F.res.xy)) { break; }
    let sd = textureLoad(distTex, vec2i(s.xy), 0).x * 1000.0;
    let qd = length(q - o);
    if (sd > 0.0 && qd > sd && qd - sd < t * (grow - 1.0) * 1.5 + 2.0) {
      let sc = textureLoad(sceneTex, vec2i(s.xy), 0);
      if (sc.a < 0.01) {
        let edge = max(abs(s.x * F.res.z - 0.5), abs(s.y * F.res.w - 0.5)) * 2.0;
        let sky = skyBackground(P, r);
        let skyC = traceAir(P, r, sky.w, sky.rgb, 16, 12, 0.5);
        // the reflected surface is unhazed in the scene buffer: add the air between it and the water
        let hitC = traceAir(P, r, length(q - P), sc.rgb, 8, 10, 0.5);
        return mix(hitC, skyC, smoothstep(0.85, 1.0, edge));
      }
    }
    t *= grow;
  }
  let sky = skyBackground(P, r);
  return traceAir(P, r, sky.w, sky.rgb, 24, 12, 0.5);
}

@vertex fn vsFull(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment fn fsComposite(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let px = vec2i(fc.xy);
  let scene = textureLoad(sceneTex, px, 0);
  let dist = textureLoad(distTex, px, 0).x * 1000.0;
  let o = F.camPos.xyz;
  let d = rayDir(fc.xy);
  let jit = ign(fc.xy, F.camFwd.w);
  var bg: vec3f;
  var tEnd: f32;
  if (dist > 0.0) {
    bg = scene.rgb;
    tEnd = dist;
    if (scene.a > 0.001) {
      // exact point on the water plane (the stored distance is only half precision)
      var tw = dist;
      if (d.y < -1e-4) { tw = (F.mapsExt.z - o.y) / d.y; }
      let P = o + d * tw;
      let n = waveNormal(P.xz, tw);
      var r = reflect(d, n);
      r.y = max(r.y, 0.01);
      r = normalize(r);
      bg += reflection(P, r, jit) * clamp(scene.a, 0.0, 1.0);
    }
  } else {
    let sky = skyBackground(o, d);
    bg = sky.rgb;
    tEnd = sky.w;
  }
  let col = traceAir(o, d, tEnd, bg, CLOUD_STEPS, 24, jit);
  return vec4f(col, 1.0);
}
`;

// ---------------- post: accumulate, bloom, tone map ----------------
export const POST = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var src2: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var<uniform> P: vec4f;   // accumulate: x weight; bloom: xy texel; final: x exposure, y bloom, z time

struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vsFull(@builtin(vertex_index) vi: u32) -> V {
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  var o: V;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}

@fragment fn fsAccumulate(in: V) -> @location(0) vec4f {
  let px = vec2i(in.pos.xy);
  let cur = textureLoad(src, px, 0);
  let prev = textureLoad(src2, px, 0);
  return mix(prev, cur, P.x);
}

@fragment fn fsDown(in: V) -> @location(0) vec4f {
  let t = P.xy;
  var c = textureSampleLevel(src, samp, in.uv, 0.0) * 4.0;
  c += textureSampleLevel(src, samp, in.uv + vec2f(-t.x, -t.y), 0.0);
  c += textureSampleLevel(src, samp, in.uv + vec2f(t.x, -t.y), 0.0);
  c += textureSampleLevel(src, samp, in.uv + vec2f(-t.x, t.y), 0.0);
  c += textureSampleLevel(src, samp, in.uv + vec2f(t.x, t.y), 0.0);
  // soften fireflies from the star disc
  let res = c / 8.0;
  let l = dot(res.rgb, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(res.rgb / (1.0 + l * 0.02 * P.z), 1.0);
}

@fragment fn fsUp(in: V) -> @location(0) vec4f {
  let t = P.xy;
  var c = vec4f(0.0);
  c += textureSampleLevel(src, samp, in.uv + vec2f(-t.x * 2.0, 0.0), 0.0);
  c += textureSampleLevel(src, samp, in.uv + vec2f(-t.x, t.y), 0.0) * 2.0;
  c += textureSampleLevel(src, samp, in.uv + vec2f(0.0, t.y * 2.0), 0.0);
  c += textureSampleLevel(src, samp, in.uv + vec2f(t.x, t.y), 0.0) * 2.0;
  c += textureSampleLevel(src, samp, in.uv + vec2f(t.x * 2.0, 0.0), 0.0);
  c += textureSampleLevel(src, samp, in.uv + vec2f(t.x, -t.y), 0.0) * 2.0;
  c += textureSampleLevel(src, samp, in.uv + vec2f(0.0, -t.y * 2.0), 0.0);
  c += textureSampleLevel(src, samp, in.uv + vec2f(-t.x, -t.y), 0.0) * 2.0;
  return vec4f(c.rgb / 12.0 + textureSampleLevel(src2, samp, in.uv, 0.0).rgb, 1.0);
}

fn aces(x: vec3f) -> vec3f {
  let m1 = mat3x3f(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  let m2 = mat3x3f(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  let v = m1 * x;
  let a = v * (v + 0.0245786) - 0.000090537;
  let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(m2 * (a / b), vec3f(0.0), vec3f(1.0));
}

fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453); }

@fragment fn fsFinal(in: V) -> @location(0) vec4f {
  var c = textureSampleLevel(src, samp, in.uv, 0.0).rgb;
  let b = textureSampleLevel(src2, samp, in.uv, 0.0).rgb;
  c = mix(c, b, P.y);
  c *= P.x;
  // gentle grade: warm highlights, cool shadows
  let l = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  c = mix(c * vec3f(0.96, 0.99, 1.06), c * vec3f(1.04, 1.0, 0.95), smoothstep(0.05, 0.6, l));
  c = aces(c * 1.1);
  c = mix(vec3f(dot(c, vec3f(0.2126, 0.7152, 0.0722))), c, 1.08);
  // vignette and a little grain
  let q = in.uv - 0.5;
  c *= 1.0 - dot(q, q) * 0.45;
  c = pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.2));
  c += (hash(in.pos.xy + P.z) - 0.5) / 255.0 * 1.5;
  return vec4f(c, 1.0);
}
`;

// Reads the terrain height under the camera, for walking.
export const PROBE = COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var nearMap: texture_2d<f32>;
@group(0) @binding(2) var farMap: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> OUT: array<vec4f, 1>;
` + MAP_FUNCS.replace(/fn heightShadow[\s\S]*?\n}\n/, '') + /* wgsl */ `
@compute @workgroup_size(1)
fn main() {
  let t = terrainAtFar(F.camPos.xz);
  OUT[0] = vec4f(t.x + detailH(F.camPos.xz).x, t.yz, 0.0);
}
`;
