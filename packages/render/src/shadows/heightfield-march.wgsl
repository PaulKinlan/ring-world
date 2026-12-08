// Marches one level of the height stack towards the star and writes how much of the
// star each texel sees (heightfield.ts runs it; heightfield-math.ts `hfMarch` is the same
// march in TypeScript, line for line, and is what the tests check).
//
// Positions here are metres along s (x) and u (y) from the centre of the level being
// marched.

const HF_TEXELS: f32 = 256.0;
const HF_HALF_TEXELS: f32 = 128.0;
const HF_STEPS: i32 = 96;
const HF_REACH_TEXELS: f32 = 96.0;
const HF_NO_DATA: f32 = -1e30;
const HF_MIN_SOFT_RAD: f32 = 0.01;
const MAX_LEVELS: i32 = 8;

struct MarchParams {
  sun: vec4<f32>,                 // xyz: unit direction to the star (x +s, y +u, z up); w: its angular radius (rad)
  job: vec4<f32>,                 // x: level being marched, y: first row, z: rows, w: level count
  levels: array<vec4<f32>, 8>,    // per live level: xy: its centre minus this level's centre (m), z: texel size (m), w: 1 when it holds data
};

@group(0) @binding(0) var<uniform> P: MarchParams;
@group(0) @binding(1) var liveHeights: texture_2d_array<f32>;
@group(0) @binding(2) var newHeights: texture_2d<f32>;
@group(0) @binding(3) var liveShadows: texture_2d_array<f32>;
@group(0) @binding(4) var linearSampler: sampler;
@group(0) @binding(5) var outShadow: texture_storage_2d<rgba8unorm, write>;

// Texel coordinates (fractional) of a point in a level whose centre is `centre`.
fn texelOf(pos: vec2<f32>, centre: vec2<f32>, texelM: f32) -> vec2<f32> {
  return (pos - centre) / texelM + HF_HALF_TEXELS;
}

fn inside(at: vec2<f32>) -> bool {
  return all(at >= vec2<f32>(0.0)) && all(at <= vec2<f32>(HF_TEXELS - 1.0));
}

fn loadNew(i: vec2<i32>) -> f32 {
  return textureLoad(newHeights, clamp(i, vec2<i32>(0), vec2<i32>(255)), 0).r;
}

fn loadLive(i: vec2<i32>, layer: i32) -> f32 {
  return textureLoad(liveHeights, clamp(i, vec2<i32>(0), vec2<i32>(255)), layer, 0).r;
}

// Bilinear height. A corner with no data makes the whole sample no data.
fn blend(h00: f32, h10: f32, h01: f32, h11: f32, f: vec2<f32>) -> f32 {
  if (min(min(h00, h10), min(h01, h11)) <= HF_NO_DATA * 0.5) {
    return HF_NO_DATA;
  }
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

// Ground height at a point: from the level being marched where it covers the point,
// else from the finest live level above it that does.
fn heightAt(pos: vec2<f32>, level: i32, count: i32) -> f32 {
  let own = texelOf(pos, vec2<f32>(0.0), P.levels[level].z);
  if (inside(own)) {
    let b = floor(own);
    let i = vec2<i32>(b);
    let h = blend(
      loadNew(i), loadNew(i + vec2<i32>(1, 0)), loadNew(i + vec2<i32>(0, 1)), loadNew(i + vec2<i32>(1, 1)),
      own - b,
    );
    if (h > HF_NO_DATA * 0.5) {
      return h;
    }
  }
  for (var j = level + 1; j < count; j++) {
    let lv = P.levels[j];
    if (lv.w < 0.5) {
      continue;
    }
    let at = texelOf(pos, lv.xy, lv.z);
    if (!inside(at)) {
      continue;
    }
    let b = floor(at);
    let i = vec2<i32>(b);
    let h = blend(
      loadLive(i, j), loadLive(i + vec2<i32>(1, 0), j), loadLive(i + vec2<i32>(0, 1), j),
      loadLive(i + vec2<i32>(1, 1), j),
      at - b,
    );
    if (h > HF_NO_DATA * 0.5) {
      return h;
    }
  }
  return HF_NO_DATA;
}

// x: visibility counting every occluder within reach; y: counting only the far half.
fn marchVisibility(pos: vec2<f32>, h: f32, level: i32, count: i32) -> vec2<f32> {
  if (h <= HF_NO_DATA * 0.5) {
    return vec2<f32>(1.0);
  }
  let sun = P.sun.xyz;
  if (sun.z <= 0.0) {
    return vec2<f32>(0.0);
  }
  let horiz = length(sun.xy);
  if (horiz < 1e-5) {
    return vec2<f32>(1.0);
  }
  let dir = sun.xy / horiz;
  let tanE = sun.z / horiz;
  let texel = P.levels[level].z;
  let soft = max(P.sun.w, HF_MIN_SOFT_RAD);
  let h0 = h + 0.02 + 0.02 * texel;
  let minSoft = 0.5 * texel * tanE;
  let farFrom = HF_REACH_TEXELS * texel * 0.5;
  var t = texel * 0.75;
  var full = 1.0;
  var far = 1.0;
  for (var k = 0; k < HF_STEPS; k++) {
    let ground = heightAt(pos + dir * t, level, count);
    if (ground > HF_NO_DATA * 0.5) {
      let rayH = h0 + t * tanE;
      let pen = (rayH - ground) / (t * soft + minSoft);
      let v = clamp(pen * 0.5 + 0.5, 0.0, 1.0);
      full = min(full, v);
      if (t >= farFrom) {
        far = min(far, v);
      }
    }
    if (far <= 0.0) {
      break;
    }
    t += texel;
  }
  return vec2<f32>(full * full * (3.0 - 2.0 * full), far * far * (3.0 - 2.0 * far));
}

@compute @workgroup_size(8, 8)
fn march(@builtin(global_invocation_id) id: vec3<u32>) {
  let level = i32(P.job.x);
  let count = i32(P.job.w);
  let row = id.y + u32(P.job.y);
  if (id.x >= 256u || id.y >= u32(P.job.z) || row >= 256u) {
    return;
  }
  let cell = vec2<i32>(i32(id.x), i32(row));
  let texel = P.levels[level].z;
  let pos = (vec2<f32>(cell) - HF_HALF_TEXELS) * texel;
  let h = textureLoad(newHeights, cell, 0).r;
  var vis = marchVisibility(pos, h, level, count);

  // What lies beyond this level's reach is in the far part of the level above.
  if (level + 1 < count) {
    let up = P.levels[level + 1];
    let at = texelOf(pos, up.xy, up.z);
    if (up.w > 0.5 && inside(at)) {
      let uv = (at + 0.5) / HF_TEXELS;
      let beyond = textureSampleLevel(liveShadows, linearSampler, uv, level + 1, 0.0).g;
      vis = vis * beyond;
    }
  }
  textureStore(outShadow, cell, vec4<f32>(vis.x, vis.y, 0.0, 1.0));
}
