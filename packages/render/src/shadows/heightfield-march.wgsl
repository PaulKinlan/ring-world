// Marches one level of the height stack towards the star and writes how much of the
// star each texel sees (heightfield.ts runs it; heightfield-math.ts `hfMarch` is the same
// march in TypeScript, line for line, and is what the tests check).
//
// Positions here are metres along s (x) and u (y) from the centre of the level being
// marched.

alias hf = f32;

const HF_TEXELS: f32 = 256.0;
const HF_HALF_TEXELS: f32 = 128.0;
const HF_STEPS: i32 = 96;
const HF_NEAR_STEPS: i32 = 48;
const HF_REACH_TEXELS: f32 = 96.0;
const HF_NO_DATA: f32 = -1e30;
const HF_MIN_SOFT_RAD: f32 = 0.01;
const HF_NIGHT_CEIL_M: f32 = 30000.0;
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
@group(0) @binding(5) var outShadow: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var liveFar: texture_2d_array<f32>;
@group(0) @binding(7) var outFar: texture_storage_2d<rgba16float, write>;
// Slots 0..7 hold the maximum valid height of each live level; slot 8 holds `newHeights`.
@group(0) @binding(8) var<storage, read> levelMaxH: array<f32, 16>;

// Texel coordinates (fractional) of a point in a level whose centre is `centre`.
fn texelOf(pos: vec2<f32>, centre: vec2<f32>, texelM: f32) -> vec2<f32> {
  return (pos - centre) / max(texelM, 1e-4) + HF_HALF_TEXELS;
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

// Fallback height lookup in coarser live levels when `own` is out of bounds or no-data.
fn heightAtCoarse(pos: vec2<f32>, level: i32, count: i32) -> f32 {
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

struct MarchOut {
  fullVis: f32,
  farVis: f32,
  darkFull: f32,
  clearFull: f32,
  darkFar: f32,
  clearFar: f32,
  hasFull: bool,
  hasFar: bool,
};

// Accumulates a single occluded step (`ground > rayH - w`) into `r` and `full` (and `far` when `isFar`).
fn applyOccludedStep(
  ground: f32,
  t: f32,
  w: f32,
  rayH: f32,
  tanE: f32,
  penBias: f32,
  isFar: bool,
  full: ptr<function, hf>,
  far: ptr<function, hf>,
  r: ptr<function, MarchOut>,
) {
  let v = hf(clamp((rayH - ground) / w * 0.5 + 0.5, 0.0, 1.0));
  *full = min(*full, v);
  let baseH = ground - t * tanE - penBias;
  let stepDark = baseH - w;
  let stepClear = baseH + w;
  (*r).darkFull = select(stepDark, max((*r).darkFull, stepDark), (*r).hasFull);
  (*r).clearFull = select(stepClear, max((*r).clearFull, stepClear), (*r).hasFull);
  (*r).hasFull = true;
  if (isFar) {
    *far = min(*far, v);
    (*r).darkFar = select(stepDark, max((*r).darkFar, stepDark), (*r).hasFar);
    (*r).clearFar = select(stepClear, max((*r).clearFar, stepClear), (*r).hasFar);
    (*r).hasFar = true;
  }
}

// Local visibility + height ceilings counting occluders within this level's reach.
fn marchVisibility(cellF: vec2<f32>, pos: vec2<f32>, h: f32, level: i32, count: i32) -> MarchOut {
  var r: MarchOut;
  let fallbackH = select(0.0, h, h > HF_NO_DATA * 0.5);
  r.fullVis = 1.0;
  r.farVis = 1.0;
  r.darkFull = fallbackH;
  r.clearFull = fallbackH;
  r.darkFar = fallbackH;
  r.clearFar = fallbackH;
  r.hasFull = false;
  r.hasFar = false;
  if (h <= HF_NO_DATA * 0.5) {
    return r;
  }
  let sun = P.sun.xyz;
  if (sun.z <= 0.0) {
    r.fullVis = 0.0;
    r.farVis = 0.0;
    r.darkFull = HF_NIGHT_CEIL_M;
    r.clearFull = HF_NIGHT_CEIL_M + 1.0;
    r.darkFar = HF_NIGHT_CEIL_M;
    r.clearFar = HF_NIGHT_CEIL_M + 1.0;
    r.hasFull = true;
    r.hasFar = true;
    return r;
  }
  let horiz = length(sun.xy);
  if (horiz < 1e-5) {
    return r;
  }
  let dir = sun.xy / horiz;
  let tanE = sun.z / horiz;
  let texel = max(P.levels[level].z, 1e-4);
  let soft = max(P.sun.w, HF_MIN_SOFT_RAD);
  let penBias = 0.02 + 0.02 * texel;
  let h0 = h + penBias;
  let minSoft = 0.5 * texel * tanE;
  let farFrom = HF_REACH_TEXELS * texel * 0.5;
  var t = texel * 0.75;
  var ownAt = cellF + dir * 0.75;
  let ownEnd = ownAt + dir * f32(HF_STEPS - 1);
  let newValid = levelMaxH[9] > 0.5;
  let staysInNew = newValid && inside(ownAt) && inside(ownEnd);

  // Exact upper bound on any height reachable by this ray: when the entire march stays
  // inside hole-free `newHeights`, coarser levels cannot contribute and `levelMaxH[8]` is exact.
  var maxOccH = levelMaxH[8];
  if (!staysInNew) {
    for (var j = level + 1; j < count; j++) {
      if (P.levels[j].w > 0.5) {
        maxOccH = max(maxOccH, levelMaxH[j]);
      }
    }
  }
  let maxOccLimit = maxOccH + 1e-3;
  let canEarlyOut = tanE > soft;

  var full = hf(1.0);
  var far = hf(1.0);
  if (staysInNew) {
    // Fast hole-free path: convex `[0, 255]^2` endpoints guarantee every step stays in bounds,
    // splitting near (`k < 48`, `t < farFrom`) and far (`k >= 48`, `t >= farFrom`) halves and
    // issuing 4 bilinear steps back-to-back to hide `textureLoad` latency on Metal 3 while
    // skipping `/ w` on unoccluded steps (`ground <= rayH - w`).
    var k = 0;
    for (; k < HF_NEAR_STEPS; k += 4) {
      let wCheck = max(t * soft + minSoft, 1e-5);
      if (canEarlyOut && (h0 + t * tanE - wCheck) >= maxOccLimit) {
        break;
      }
      let at0 = ownAt;
      let at1 = at0 + dir;
      let at2 = at1 + dir;
      let at3 = at2 + dir;
      let b0 = floor(at0); let i0 = vec2<i32>(b0); let f0 = at0 - b0;
      let x01 = min(i0.x + 1, 255); let y01 = min(i0.y + 1, 255);
      let b1 = floor(at1); let i1 = vec2<i32>(b1); let f1 = at1 - b1;
      let x11 = min(i1.x + 1, 255); let y11 = min(i1.y + 1, 255);
      let b2 = floor(at2); let i2 = vec2<i32>(b2); let f2 = at2 - b2;
      let x21 = min(i2.x + 1, 255); let y21 = min(i2.y + 1, 255);
      let b3 = floor(at3); let i3 = vec2<i32>(b3); let f3 = at3 - b3;
      let x31 = min(i3.x + 1, 255); let y31 = min(i3.y + 1, 255);

      let h0_00 = textureLoad(newHeights, i0, 0).r;
      let h0_10 = textureLoad(newHeights, vec2<i32>(x01, i0.y), 0).r;
      let h0_01 = textureLoad(newHeights, vec2<i32>(i0.x, y01), 0).r;
      let h0_11 = textureLoad(newHeights, vec2<i32>(x01, y01), 0).r;
      let h1_00 = textureLoad(newHeights, i1, 0).r;
      let h1_10 = textureLoad(newHeights, vec2<i32>(x11, i1.y), 0).r;
      let h1_01 = textureLoad(newHeights, vec2<i32>(i1.x, y11), 0).r;
      let h1_11 = textureLoad(newHeights, vec2<i32>(x11, y11), 0).r;
      let h2_00 = textureLoad(newHeights, i2, 0).r;
      let h2_10 = textureLoad(newHeights, vec2<i32>(x21, i2.y), 0).r;
      let h2_01 = textureLoad(newHeights, vec2<i32>(i2.x, y21), 0).r;
      let h2_11 = textureLoad(newHeights, vec2<i32>(x21, y21), 0).r;
      let h3_00 = textureLoad(newHeights, i3, 0).r;
      let h3_10 = textureLoad(newHeights, vec2<i32>(x31, i3.y), 0).r;
      let h3_01 = textureLoad(newHeights, vec2<i32>(i3.x, y31), 0).r;
      let h3_11 = textureLoad(newHeights, vec2<i32>(x31, y31), 0).r;

      let g0 = mix(mix(h0_00, h0_10, f0.x), mix(h0_01, h0_11, f0.x), f0.y);
      let rayH0 = h0 + t * tanE;
      if (g0 > rayH0 - wCheck) {
        applyOccludedStep(g0, t, wCheck, rayH0, tanE, penBias, false, &full, &far, &r);
      }
      let t1 = t + texel;
      let g1 = mix(mix(h1_00, h1_10, f1.x), mix(h1_01, h1_11, f1.x), f1.y);
      let w1 = max(t1 * soft + minSoft, 1e-5);
      let rayH1 = h0 + t1 * tanE;
      if (g1 > rayH1 - w1) {
        applyOccludedStep(g1, t1, w1, rayH1, tanE, penBias, false, &full, &far, &r);
      }
      let t2 = t1 + texel;
      let g2 = mix(mix(h2_00, h2_10, f2.x), mix(h2_01, h2_11, f2.x), f2.y);
      let w2 = max(t2 * soft + minSoft, 1e-5);
      let rayH2 = h0 + t2 * tanE;
      if (g2 > rayH2 - w2) {
        applyOccludedStep(g2, t2, w2, rayH2, tanE, penBias, false, &full, &far, &r);
      }
      let t3 = t2 + texel;
      let g3 = mix(mix(h3_00, h3_10, f3.x), mix(h3_01, h3_11, f3.x), f3.y);
      let w3 = max(t3 * soft + minSoft, 1e-5);
      let rayH3 = h0 + t3 * tanE;
      if (g3 > rayH3 - w3) {
        applyOccludedStep(g3, t3, w3, rayH3, tanE, penBias, false, &full, &far, &r);
      }
      t = t3 + texel;
      ownAt = at3 + dir;
    }
    if (k == HF_NEAR_STEPS) {
      for (; k < HF_STEPS; k += 4) {
        let wCheck = max(t * soft + minSoft, 1e-5);
        if (canEarlyOut && (h0 + t * tanE - wCheck) >= maxOccLimit) {
          break;
        }
        let at0 = ownAt;
        let at1 = at0 + dir;
        let at2 = at1 + dir;
        let at3 = at2 + dir;
        let b0 = floor(at0); let i0 = vec2<i32>(b0); let f0 = at0 - b0;
        let x01 = min(i0.x + 1, 255); let y01 = min(i0.y + 1, 255);
        let b1 = floor(at1); let i1 = vec2<i32>(b1); let f1 = at1 - b1;
        let x11 = min(i1.x + 1, 255); let y11 = min(i1.y + 1, 255);
        let b2 = floor(at2); let i2 = vec2<i32>(b2); let f2 = at2 - b2;
        let x21 = min(i2.x + 1, 255); let y21 = min(i2.y + 1, 255);
        let b3 = floor(at3); let i3 = vec2<i32>(b3); let f3 = at3 - b3;
        let x31 = min(i3.x + 1, 255); let y31 = min(i3.y + 1, 255);

        let h0_00 = textureLoad(newHeights, i0, 0).r;
        let h0_10 = textureLoad(newHeights, vec2<i32>(x01, i0.y), 0).r;
        let h0_01 = textureLoad(newHeights, vec2<i32>(i0.x, y01), 0).r;
        let h0_11 = textureLoad(newHeights, vec2<i32>(x01, y01), 0).r;
        let h1_00 = textureLoad(newHeights, i1, 0).r;
        let h1_10 = textureLoad(newHeights, vec2<i32>(x11, i1.y), 0).r;
        let h1_01 = textureLoad(newHeights, vec2<i32>(i1.x, y11), 0).r;
        let h1_11 = textureLoad(newHeights, vec2<i32>(x11, y11), 0).r;
        let h2_00 = textureLoad(newHeights, i2, 0).r;
        let h2_10 = textureLoad(newHeights, vec2<i32>(x21, i2.y), 0).r;
        let h2_01 = textureLoad(newHeights, vec2<i32>(i2.x, y21), 0).r;
        let h2_11 = textureLoad(newHeights, vec2<i32>(x21, y21), 0).r;
        let h3_00 = textureLoad(newHeights, i3, 0).r;
        let h3_10 = textureLoad(newHeights, vec2<i32>(x31, i3.y), 0).r;
        let h3_01 = textureLoad(newHeights, vec2<i32>(i3.x, y31), 0).r;
        let h3_11 = textureLoad(newHeights, vec2<i32>(x31, y31), 0).r;

        let g0 = mix(mix(h0_00, h0_10, f0.x), mix(h0_01, h0_11, f0.x), f0.y);
        let rayH0 = h0 + t * tanE;
        if (g0 > rayH0 - wCheck) {
          applyOccludedStep(g0, t, wCheck, rayH0, tanE, penBias, true, &full, &far, &r);
        }
        let t1 = t + texel;
        let g1 = mix(mix(h1_00, h1_10, f1.x), mix(h1_01, h1_11, f1.x), f1.y);
        let w1 = max(t1 * soft + minSoft, 1e-5);
        let rayH1 = h0 + t1 * tanE;
        if (g1 > rayH1 - w1) {
          applyOccludedStep(g1, t1, w1, rayH1, tanE, penBias, true, &full, &far, &r);
        }
        let t2 = t1 + texel;
        let g2 = mix(mix(h2_00, h2_10, f2.x), mix(h2_01, h2_11, f2.x), f2.y);
        let w2 = max(t2 * soft + minSoft, 1e-5);
        let rayH2 = h0 + t2 * tanE;
        if (g2 > rayH2 - w2) {
          applyOccludedStep(g2, t2, w2, rayH2, tanE, penBias, true, &full, &far, &r);
        }
        let t3 = t2 + texel;
        let g3 = mix(mix(h3_00, h3_10, f3.x), mix(h3_01, h3_11, f3.x), f3.y);
        let w3 = max(t3 * soft + minSoft, 1e-5);
        let rayH3 = h0 + t3 * tanE;
        if (g3 > rayH3 - w3) {
          applyOccludedStep(g3, t3, w3, rayH3, tanE, penBias, true, &full, &far, &r);
        }
        t = t3 + texel;
        ownAt = at3 + dir;
      }
    }
  } else {
    var posAt = pos + dir * t;
    let posStep = dir * texel;
    var inOwn = inside(ownAt);
    for (var k = 0; k < HF_STEPS; k++) {
      let w = max(t * soft + minSoft, 1e-5);
      let rayH = h0 + t * tanE;
      let rayLo = rayH - w;
      if (canEarlyOut && rayLo >= maxOccLimit) {
        break;
      }
      var ground = HF_NO_DATA;
      if (inOwn) {
        if (inside(ownAt)) {
          let b = floor(ownAt);
          let i = vec2<i32>(b);
          ground = blend(
            loadNew(i),
            loadNew(i + vec2<i32>(1, 0)),
            loadNew(i + vec2<i32>(0, 1)),
            loadNew(i + vec2<i32>(1, 1)),
            ownAt - b,
          );
        } else {
          // Convex [0, 255]^2 exit: a straight march never re-enters `newHeights`.
          inOwn = false;
        }
      }
      if (ground <= HF_NO_DATA * 0.5) {
        ground = heightAtCoarse(posAt, level, count);
      }
      if (ground > rayLo && ground > HF_NO_DATA * 0.5) {
        applyOccludedStep(ground, t, w, rayH, tanE, penBias, t >= farFrom, &full, &far, &r);
      }
      t += texel;
      ownAt += dir;
      posAt += posStep;
    }
  }
  r.fullVis = f32(full * full * (hf(3.0) - hf(2.0) * full));
  r.farVis = f32(far * far * (hf(3.0) - hf(2.0) * far));
  return r;
}

@compute @workgroup_size(8, 8)
fn march(@builtin(global_invocation_id) id: vec3<u32>) {
  let level = i32(P.job.x);
  let count = min(i32(P.job.w), MAX_LEVELS);
  let row = id.y + u32(P.job.y);
  if (level < 0 || level >= MAX_LEVELS || id.x >= 256u || id.y >= u32(P.job.z) || row >= 256u) {
    return;
  }
  let cell = vec2<i32>(i32(id.x), i32(row));
  let cellF = vec2<f32>(cell);
  let texel = max(P.levels[level].z, 1e-4);
  let pos = (cellF - HF_HALF_TEXELS) * texel;
  let h = textureLoad(newHeights, cell, 0).r;
  var r = marchVisibility(cellF, pos, h, level, count);

  // What lies beyond this level's reach is in the far part of the level above.
  if (level + 1 < count) {
    let up = P.levels[level + 1];
    let at = texelOf(pos, up.xy, up.z);
    if (up.w > 0.5 && inside(at)) {
      let uv = (at + 0.5) / HF_TEXELS;
      let beyond = textureSampleLevel(liveFar, linearSampler, uv, level + 1, 0.0);
      let beyondVis = hf(select(1.0, clamp(beyond.r, 0.0, 1.0), beyond.r >= 0.0));
      r.fullVis = f32(hf(r.fullVis) * beyondVis);
      r.farVis = f32(hf(r.farVis) * beyondVis);
      if (beyond.a > 0.01) {
        r.darkFull = select(beyond.g, max(r.darkFull, beyond.g), r.hasFull);
        r.clearFull = select(beyond.b, max(r.clearFull, beyond.b), r.hasFull);
        r.hasFull = true;
        r.darkFar = select(beyond.g, max(r.darkFar, beyond.g), r.hasFar);
        r.clearFar = select(beyond.b, max(r.clearFar, beyond.b), r.hasFar);
        r.hasFar = true;
      }
    }
  }
  let fullVis = select(1.0, clamp(r.fullVis, 0.0, 1.0), r.fullVis >= 0.0);
  let farVis = select(1.0, clamp(r.farVis, 0.0, 1.0), r.farVis >= 0.0);
  textureStore(outShadow, cell, vec4<f32>(fullVis, r.darkFull, r.clearFull, farVis));
  textureStore(
    outFar,
    cell,
    vec4<f32>(farVis, r.darkFar, r.clearFar, select(0.0, 1.0, r.hasFar)),
  );
}
