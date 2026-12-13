// Hybrid terrain surface material shading (task `render-surface-materials`, #161).
// Samples colour-free detail texture arrays from `assets/surfaces` (`bc5-rg-unorm` KTX 2.0 or
// `rgba8unorm` RGB8 PNG fallback; OpenGL +Y tangent-space normal in `.rg`, linear height/roughness
// in `.rg`), tinted by the active province palette.
//
// Binding group convention (matches #152 / #630):
//   @group(0): terrain pass uniforms & height/slope/material tile arrays
//   @group(1): ShadowResources (#156)
//   @group(2): ambient GTAO (#158)
//   @group(3): terrain surface material library (#161; remappable via `terrainMaterialWgsl(group)`)
//
// Uniformity safety: `evaluateTerrainSurface` captures `dpdx` / `dpdy` in uniform control flow
// before delegating to `evaluateTerrainSurfaceGrad`, which uses `textureSampleGrad` exclusively so
// flat-distance early-outs, zero-weight layer skips, and cliff-only triplanar stay uniform-safe.

const SURFACE_TAU: f32 = 6.283185307179586;

// Precision aliases (`f32` default for pure-f32 & standalone targets; swapped to `f16` when `shader-f16` is active).
alias sm_f = f32;
alias sm_v2 = vec2<f32>;
alias sm_v3 = vec3<f32>;
alias sm_v4 = vec4<f32>;

override TER_HAS_STRATA: bool = true;
override TER_HAS_CANOPY: bool = true;
override TER_HAS_SNOW: bool = true;
override TER_HAS_WET: bool = true;
override TER_HAS_TRIPLANAR: bool = true;
override TER_HAS_GEOLOGY: bool = true;
override TER_HAS_FINE: bool = true;
override TER_MAX_2_LAYERS: bool = false;
override TER_HAS_NORMAL_ROUGHNESS: bool = true;
override TER_HAS_SEASON: bool = true;

struct SurfaceMaterialUniforms {
  // x: enabled mix (0 = off / M1 baseline, 1 = on), y: maxLayers (2 laptop, 4 hero),
  // z: triplanarCosStart (default 0.78), w: triplanarCosEnd (default 0.56)
  flags: vec4<f32>,
  // x: detailFadeStartM (28), y: detailFadeEndM (240),
  // z: macroFadeStartM (90), w: macroFadeEndM (900)
  distances: vec4<f32>,
  // x: strataStrength (0..1), y: invStrataStepM (1 / stepM),
  // z: heightContrast (0.16..0.24), w: snowLineM
  strata: vec4<f32>,
  // rgb: warm/light band tint, a: snowRoughness
  strataColorA: vec4<f32>,
  // rgb: cool/dark band tint, a: provinceTintMix
  strataColorB: vec4<f32>,
  // rgb: province-tinted snow/ice albedo, a: snowLayerIndex
  snowColor: vec4<f32>,
  // x: flatLayer, y: slopeLayer, z: cliffLayer, w: wetLayer
  layerIds: vec4<u32>,
  // rgb: linear province-tinted slot colour, a: target linear roughness
  layerTint0: vec4<f32>,
  layerTint1: vec4<f32>,
  layerTint2: vec4<f32>,
  layerTint3: vec4<f32>,
  // Per-surface colour-free stats (x: invTileSizeM, y: meanHeight, z: meanRoughness, w: resident)
  layerStats: array<vec4<f32>, 32>,
  // rgb: primary province canopy linear RGB, a: far-forest canopy strength [0, 1]
  canopyColorA: vec4<f32>,
  // rgb: secondary province grove/crown accent linear RGB, a: treeline ceiling (m)
  canopyColorB: vec4<f32>,
};

@group(3) @binding(0) var<uniform> surfaceMat: SurfaceMaterialUniforms;
@group(3) @binding(1) var surfaceNormalTex: texture_2d_array<f32>;
@group(3) @binding(2) var surfaceHrTex: texture_2d_array<f32>;
@group(3) @binding(3) var surfaceSampler: sampler;

struct SurfaceMaterialResult {
  albedo: vec3<f32>,
  // Perturbed unit normal in camera-relative world frame (+z local rotated by cylCosSin).
  normal: vec3<f32>,
  // Perturbed local tangent-frame unit normal (+z up).
  localNormal: vec3<f32>,
  roughness: f32,
  // Packed (octEncode(normal).xy, roughness, flagByte) ready for prepass `normalRoughness`.
  normalRoughness: vec4<f32>,
};

struct SurfaceTap {
  normal: sm_v3,
  height: sm_f,
  roughness: sm_f,
};

fn surfaceSafeNormalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(len2), len2 > 1e-10);
}

fn surfaceSafeNormalizeH(v: sm_v3, fallback: sm_v3) -> sm_v3 {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-4)), len2 > 1e-4);
}

fn surfaceOctSign(v: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(select(-1.0, 1.0, v.x >= 0.0), select(-1.0, 1.0, v.y >= 0.0));
}

fn surfaceOctEncode(n: vec3<f32>) -> vec2<f32> {
  let invL1 = 1.0 / max(abs(n.x) + abs(n.y) + abs(n.z), 1e-12);
  var p = n.xy * invL1;
  if (n.z < 0.0) {
    p = (vec2<f32>(1.0) - abs(p.yx)) * surfaceOctSign(p);
  }
  return p * 0.5 + 0.5;
}

fn surfaceOctSignH(v: sm_v2) -> sm_v2 {
  return sm_v2(
    select(sm_f(-1.0), sm_f(1.0), v.x >= sm_f(0.0)),
    select(sm_f(-1.0), sm_f(1.0), v.y >= sm_f(0.0)),
  );
}

fn surfaceOctEncodeH(n: sm_v3) -> sm_v2 {
  let invL1 = sm_f(1.0) / max(abs(n.x) + abs(n.y) + abs(n.z), sm_f(1e-4));
  var p = n.xy * invL1;
  if (n.z < sm_f(0.0)) {
    p = (sm_v2(sm_f(1.0)) - abs(p.yx)) * surfaceOctSignH(p);
  }
  return clamp(p * sm_f(0.5) + sm_f(0.5), sm_v2(sm_f(0.0)), sm_v2(sm_f(1.0)));
}

fn surfaceRotateToWorldH(localN: sm_v3, c: sm_f, s: sm_f) -> sm_v3 {
  return sm_v3(
    localN.x * c - localN.z * s,
    localN.y,
    localN.x * s + localN.z * c,
  );
}

fn surfaceRotateToWorld(localN: vec3<f32>, cylCosSin: vec2<f32>) -> vec3<f32> {
  return surfaceSafeNormalize(
    vec3<f32>(
      localN.x * cylCosSin.x - localN.z * cylCosSin.y,
      localN.y,
      localN.x * cylCosSin.y + localN.z * cylCosSin.x,
    ),
    vec3<f32>(0.0, 0.0, 1.0),
  );
}

// Smoothstep safe against equal or reversed edges (matches TS helper).
fn surfaceSmooth(edge0: f32, edge1: f32, x: f32) -> f32 {
  if (edge0 == edge1) {
    return select(1.0, 0.0, x < edge0);
  }
  let t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// C1-continuous normalized triplanar axis blend weights (sum == 1.0).
fn surfaceTriplanarWeights(n: vec3<f32>, sharpness: f32) -> vec3<f32> {
  let u = abs(surfaceSafeNormalize(n, vec3<f32>(0.0, 0.0, 1.0)));
  let p = max(sharpness, 1.0);
  let b =
    select(vec3<f32>(0.0), exp2(log2(max(u, vec3<f32>(1e-7))) * p), u > vec3<f32>(0.0)) +
    vec3<f32>(1e-5);
  return b / (b.x + b.y + b.z);
}

// Smooth cliff gate: 0 on flat ground (top-down planar tap), 1 on steep cliff faces (triplanar).
fn surfaceTriplanarFactor(nz: f32, cosStart: f32, cosEnd: f32) -> f32 {
  return surfaceSmooth(cosStart, cosEnd, abs(nz));
}

// Normalized layer base weights [flat, slope, cliff, wet] summing to 1.0.
// When `maxLayers <= 2.0` (laptop tier), retains the two largest slots and renormalizes them.
fn surfaceLayerWeights(
  slope: f32,
  heightM: f32,
  moisture: f32,
  materialId: u32,
  maxLayers: f32,
) -> vec4<f32> {
  let s = clamp(slope, 0.0, 1.0);
  let wetRaw = clamp(moisture, 0.0, 1.0);
  var highRock: f32 = 0.0;
  if (heightM > 550.0) {
    highRock = smoothstep(550.0, 1400.0, heightM) * 0.22 * smoothstep(0.08, 0.26, s);
  }

  var cliff = smoothstep(0.22, 0.48, s) + highRock;
  var slopeW = smoothstep(0.06, 0.26, s) * (1.0 - clamp(cliff, 0.0, 1.0) * 0.68);
  var wet: f32 = 0.0;
  if (TER_HAS_WET && wetRaw > 0.001) {
    wet = wetRaw * (1.0 - smoothstep(0.10, 0.30, s));
  }
  var flatW = max(0.04, 1.0 - min(1.0, cliff * 0.92 + slopeW * 0.72 + wet * 0.85));

  if (materialId == 1u) {
    flatW += 0.35 * (1.0 - smoothstep(0.25, 0.50, s));
    wet *= 1.15;
  } else if (materialId == 2u) {
    flatW += 0.50 * (1.0 - smoothstep(0.22, 0.48, s));
  } else if (materialId == 3u) {
    cliff += 0.55;
    slopeW += 0.25;
    wet *= 0.35;
  } else if (materialId == 4u) {
    flatW += 0.55 * (1.0 - smoothstep(0.28, 0.55, s));
    wet *= 0.10;
  } else if (materialId == 5u) {
    cliff += 0.45;
    flatW += 0.45;
    slopeW *= 0.25;
    wet *= 0.10;
  }

  let dryAtten = select(1.0, 1.0 - clamp(wet, 0.0, 1.0) * 0.65, TER_HAS_WET && wet > 0.0);
  let w0 = max(0.0, flatW * dryAtten);
  let w1 = max(0.0, slopeW * dryAtten);
  let w2 = max(0.0, cliff * dryAtten);
  let w3 = select(0.0, max(0.0, wet), TER_HAS_WET);

  if (TER_MAX_2_LAYERS || maxLayers <= 2.0) {
    var i0 = 0u;
    var i1 = 1u;
    var v0 = w0;
    var v1 = w1;
    if (w1 > w0) {
      i0 = 1u;
      i1 = 0u;
      v0 = w1;
      v1 = w0;
    }
    if (w2 > v0) {
      i1 = i0;
      v1 = v0;
      i0 = 2u;
      v0 = w2;
    } else if (w2 > v1) {
      i1 = 2u;
      v1 = w2;
    }
    if (w3 > v0) {
      i1 = i0;
      v1 = v0;
      i0 = 3u;
      v0 = w3;
    } else if (w3 > v1) {
      i1 = 3u;
      v1 = w3;
    }
    let sum2 = v0 + v1;
    if (sum2 <= 1e-6) {
      return vec4<f32>(1.0, 0.0, 0.0, 0.0);
    }
    let inv2 = 1.0 / sum2;
    let r0 = select(0.0, v0 * inv2, i0 == 0u) + select(0.0, v1 * inv2, i1 == 0u);
    let r1 = select(0.0, v0 * inv2, i0 == 1u) + select(0.0, v1 * inv2, i1 == 1u);
    let r2 = select(0.0, v0 * inv2, i0 == 2u) + select(0.0, v1 * inv2, i1 == 2u);
    let r3 = select(0.0, v0 * inv2, i0 == 3u) + select(0.0, v1 * inv2, i1 == 3u);
    return vec4<f32>(r0, r1, r2, r3);
  }

  let sum = w0 + w1 + w2 + w3;
  if (sum <= 1e-6) {
    return vec4<f32>(1.0, 0.0, 0.0, 0.0);
  }
  return vec4<f32>(w0, w1, w2, w3) / sum;
}

// Continuous height-based blend weighting (zero base weights stay strictly zero; sum == 1.0).
fn surfaceHeightBlend(baseW: vec4<f32>, heights: vec4<f32>, contrast: f32) -> vec4<f32> {
  let c = max(contrast, 0.02);
  let b = max(baseW, vec4<f32>(0.0));
  let bSum = b.x + b.y + b.z + b.w;
  if (bSum <= 1e-6) {
    return vec4<f32>(1.0, 0.0, 0.0, 0.0);
  }
  let sc = b * (vec4<f32>(1.0) + clamp(heights, vec4<f32>(0.0), vec4<f32>(1.0)));
  let top = max(
    max(select(-1.0, sc.x, b.x > 0.0), select(-1.0, sc.y, b.y > 0.0)),
    max(select(-1.0, sc.z, b.z > 0.0), select(-1.0, sc.w, b.w > 0.0)),
  );
  let floorVal = top - c;
  let r = vec4<f32>(
    select(0.0, max(sc.x - floorVal, 0.0), b.x > 0.0),
    select(0.0, max(sc.y - floorVal, 0.0), b.y > 0.0),
    select(0.0, max(sc.z - floorVal, 0.0), b.z > 0.0),
    select(0.0, max(sc.w - floorVal, 0.0), b.w > 0.0),
  );
  let sum = r.x + r.y + r.z + r.w;
  if (sum <= 1e-6) {
    return b / bSum;
  }
  return r / sum;
}

fn surfaceSnowFactor(heightM: f32, slope: f32, materialId: u32, snowLineM: f32) -> f32 {
  let effSnowLineM = select(snowLineM, seasonSnowLineM(snowLineM), TER_HAS_SEASON);
  let s = clamp(slope, 0.0, 1.0);
  let lyingSnow = select(0.0, seasonSnowOnFlat(1.0 - s, s), TER_HAS_SEASON && materialId != 0u && frame.season.z > 0.0);
  if (materialId != 4u && heightM <= effSnowLineM - 90.0 && lyingSnow <= 0.0) {
    return 0.0;
  }
  let flatBias = 1.0 - smoothstep(0.28, 0.52, s);
  let altSnow = surfaceSmooth(effSnowLineM - 90.0, effSnowLineM + 140.0, heightM) * flatBias;
  let baseSnow = select(altSnow, max(altSnow, 0.85 * flatBias + 0.15), materialId == 4u);
  return max(baseSnow, lyingSnow);
}

// Tints flat/rolling grass (`materialId == 2u`) toward luma-matched straw by `frame.season.w`
// (`dry`, #5210). At neutral (`dry <= 0`), returns `albedo` untouched with zero tint math.
fn surfaceApplyDryGrass(albedo: sm_v3, slope: f32, materialId: u32) -> sm_v3 {
  if (!TER_HAS_SEASON || materialId != 2u || frame.season.w <= 0.0) {
    return albedo;
  }
  let grassMask = 1.0 - smoothstep(0.20, 0.42, clamp(slope, 0.0, 1.0));
  if (grassMask <= 0.001) {
    return albedo;
  }
  let dryAlb = seasonDryTint(vec3<f32>(albedo));
  return mix(albedo, sm_v3(dryAlb), sm_f(grassMask));
}

// Dual-scale gently warped horizontal sedimentary strata modulation for banded provinces.
fn surfaceStrataTint(
  detailSU: vec2<f32>,
  heightM: f32,
  strength: f32,
  invStepM: f32,
  colorA: vec3<f32>,
  colorB: vec3<f32>,
) -> sm_v3 {
  let st = clamp(sm_f(strength), sm_f(0.0), sm_f(1.0));
  if (st <= sm_f(0.0) || invStepM <= 0.0) {
    return sm_v3(1.0);
  }
  let warp =
    sin(detailSU.x * 0.0065 + detailSU.y * 0.0042) * 0.24 +
    sin(detailSU.x * 0.019 - detailSU.y * 0.014) * 0.09;
  let phase = sm_f((fract(heightM * invStepM + warp + 0.5) - 0.5) * SURFACE_TAU);
  let s1 = sin(phase);
  let c1 = cos(phase);
  let s2 = sm_f(2.0) * s1 * c1;
  let c2 = c1 * c1 - s1 * s1;
  let s4 = sm_f(2.0) * s2 * c2;
  let c4 = c2 * c2 - s2 * s2;
  let s8 = sm_f(2.0) * s4 * c4;
  let c8 = c4 * c4 - s4 * s4;
  let s9 = s8 * c1 + c8 * s1;
  let c9 = c8 * c1 - s8 * s1;
  let macroB = sm_f(0.5) + sm_f(0.5) * s1;
  // cos(1.15), sin(1.15) and cos(2.3), sin(2.3) via Chebyshev angle-addition from sin(phase), cos(phase).
  let fineB = sm_f(0.5) + sm_f(0.5) * (s4 * sm_f(0.40848744) + c4 * sm_f(0.91276394));
  let ledgeB = sm_f(0.5) + sm_f(0.5) * (s9 * sm_f(-0.66627602) + c9 * sm_f(0.74570521));
  let bandT = clamp(macroB * sm_f(0.58) + fineB * sm_f(0.28) + ledgeB * sm_f(0.14), sm_f(0.0), sm_f(1.0));
  let col = mix(sm_v3(colorB), sm_v3(colorA), bandT);
  let mean = max(dot(col, sm_v3(0.2126, 0.7152, 0.0722)), sm_f(0.12));
  let lumMod = sm_f(0.68) + sm_f(0.58) * bandT;
  return mix(sm_v3(1.0), (col / mean) * lumMod, st);
}

fn surfaceDecodeNormal(rg: vec2<f32>, strength: f32) -> vec3<f32> {
  let xy = (rg * 2.0 - 1.0) * strength;
  let z2 = max(0.0, 1.0 - dot(xy, xy));
  return vec3<f32>(xy.x, xy.y, sqrt(z2));
}

fn surfaceRotateUv(uv: vec2<f32>) -> vec2<f32> {
  // Orthonormal (0.8, 0.6) rotation scaled by 0.23x breaks periodic tiling across mid distances.
  return vec2<f32>(uv.x * 0.184 - uv.y * 0.138, uv.x * 0.138 + uv.y * 0.184);
}

fn surfaceUnrotateNormalRg(rg: vec2<f32>) -> vec2<f32> {
  // Transpose (inverse) of the (0.8, 0.6) rotation in `surfaceRotateUv`.
  let xy = rg * 2.0 - 1.0;
  let unrot = vec2<f32>(xy.x * 0.8 + xy.y * 0.6, -xy.x * 0.6 + xy.y * 0.8);
  return clamp(unrot * 0.5 + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
}

fn surfaceSamplePlanar(
  layerIdx: i32,
  uv: vec2<f32>,
  duvDx: vec2<f32>,
  duvDy: vec2<f32>,
  fineFade: f32,
  macroFade: f32,
  macroBlend: f32,
  meanH: f32,
  meanR: f32,
  sampleMacroHr: bool,
) -> SurfaceTap {
  var nXy = sm_v2(0.0, 0.0);
  var hDelta = sm_f(0.0);
  var rDelta = sm_f(0.0);
  let ff = sm_f(fineFade);
  let mh = sm_f(meanH);
  let mr = sm_f(meanR);
  let useFine = TER_HAS_FINE && fineFade > 0.005;
  let useMacro = macroFade > 0.005 && macroBlend > 0.01;

  if (useFine) {
    let fN = sm_v2(textureSampleGrad(surfaceNormalTex, surfaceSampler, uv, layerIdx, duvDx, duvDy).rg);
    nXy += (fN * sm_f(2.0) - sm_f(1.0)) * (sm_f(1.35) * ff);
    if (sampleMacroHr) {
      let fHr = sm_v2(textureSampleGrad(surfaceHrTex, surfaceSampler, uv, layerIdx, duvDx, duvDy).rg);
      hDelta += (fHr.r - mh) * ff;
      rDelta += (fHr.g - mr) * ff;
    }
  }
  if (useMacro && (sampleMacroHr || !useFine)) {
    let fineWeight = select(sm_f(0.0), smoothstep(sm_f(0.005), sm_f(0.25), ff), TER_HAS_FINE);
    let macroW = sm_f(macroFade * macroBlend);
    let mUv = surfaceRotateUv(uv) + vec2<f32>(0.37, 0.71);
    let mDx = surfaceRotateUv(duvDx);
    let mDy = surfaceRotateUv(duvDy);
    let mRawN = sm_v2(textureSampleGrad(surfaceNormalTex, surfaceSampler, mUv, layerIdx, mDx, mDy).rg);
    let mXyRaw = mRawN * sm_f(2.0) - sm_f(1.0);
    let mSigned = clamp(
      sm_v2(mXyRaw.x * sm_f(0.8) + mXyRaw.y * sm_f(0.6), -mXyRaw.x * sm_f(0.6) + mXyRaw.y * sm_f(0.8)),
      sm_v2(-1.0),
      sm_v2(1.0),
    );
    // Combine rotated macro slopes additively with fine detail (C1-continuous at fineFade == 0.005)
    // so close-up rock cracks stay crisp instead of being washed out by linear normal averaging.
    let macroNormW = sm_f(1.15) * macroW * mix(sm_f(0.88), sm_f(0.62), fineWeight);
    nXy += mSigned * macroNormW;
  }
  let nLen2 = dot(nXy, nXy);
  if (nLen2 > sm_f(0.88)) {
    nXy *= sqrt(sm_f(0.88) / nLen2);
  }
  var tap: SurfaceTap;
  tap.normal = sm_v3(nXy.x, nXy.y, sqrt(max(sm_f(0.04), sm_f(1.0) - dot(nXy, nXy))));
  tap.height = clamp(mh + hDelta, sm_f(0.0), sm_f(1.0));
  tap.roughness = clamp(mr + rDelta, sm_f(0.04), sm_f(1.0));
  return tap;
}

fn surfaceHash4(i0: vec2<i32>, i1: vec2<i32>) -> vec4<f32> {
  let hx = vec2<u32>(u32(i0.x), u32(i1.x)) * 374761393u;
  let hy = vec2<u32>(u32(i0.y), u32(i1.y)) * 668265263u;
  var n = hx.xyxy + hy.xxyy;
  n = (n ^ (n >> vec4<u32>(13u))) * 1274126177u;
  n = n ^ (n >> vec4<u32>(16u));
  return vec4<f32>(n & vec4<u32>(0x00ffffffu)) * (1.0 / 16777216.0);
}

// Direct precision-aliased hash matching `sm_v4(surfaceHash4)` to 14 bits (< 0.0001) without f32 mul/narrowing.
fn surfaceHash4H(i0: vec2<i32>, i1: vec2<i32>) -> sm_v4 {
  let hx = vec2<u32>(u32(i0.x), u32(i1.x)) * 374761393u;
  let hy = vec2<u32>(u32(i0.y), u32(i1.y)) * 668265263u;
  var n = hx.xyxy + hy.xxyy;
  n = (n ^ (n >> vec4<u32>(13u))) * 1274126177u;
  n = n ^ (n >> vec4<u32>(16u));
  return sm_v4((n >> vec4<u32>(10u)) & vec4<u32>(0x3fffu)) * sm_f(1.0 / 16384.0);
}

// Periodic C2 value noise returning (value in [0, 1], dVal/dx, dVal/dy) wrapped cleanly on periodMask.
fn surfaceNoiseGrad(p: vec2<f32>, periodMask: i32) -> vec3<f32> {
  let fl = floor(p);
  let f = p - fl;
  let i0 = vec2<i32>(i32(fl.x) & periodMask, i32(fl.y) & periodMask);
  let i1 = vec2<i32>((i0.x + 1) & periodMask, (i0.y + 1) & periodMask);
  let h = surfaceHash4(i0, i1);
  let f2 = f * f;
  let fm1 = f - 1.0;
  let u = f2 * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f2 * fm1 * fm1;
  let k1 = h.y - h.x;
  let k2 = h.z - h.x;
  let k3 = h.x - h.y - h.z + h.w;
  return vec3<f32>(
    h.x + k1 * u.x + k2 * u.y + k3 * u.x * u.y,
    (k1 + k3 * u.y) * du.x,
    (k2 + k3 * u.x) * du.y,
  );
}

// Precision-aliased periodic C1 Hermite value noise + gradient (`floor(p)` and `p - fl` strictly `f32`).
fn surfaceNoiseGradH(p: vec2<f32>, periodMask: i32) -> sm_v3 {
  let fl = floor(p);
  let f = sm_v2(p - fl);
  let i0 = vec2<i32>(i32(fl.x) & periodMask, i32(fl.y) & periodMask);
  let i1 = vec2<i32>((i0.x + 1) & periodMask, (i0.y + 1) & periodMask);
  let h = surfaceHash4H(i0, i1);
  let u = f * f * (sm_f(3.0) - sm_f(2.0) * f);
  let du = sm_f(6.0) * f * (sm_f(1.0) - f);
  let k1 = h.y - h.x;
  let k2 = h.z - h.x;
  let k3 = h.x - h.y - h.z + h.w;
  return sm_v3(
    h.x + k1 * u.x + k2 * u.y + k3 * u.x * u.y,
    (k1 + k3 * u.y) * du.x,
    (k2 + k3 * u.x) * du.y,
  );
}

// Scalar periodic C1 Hermite value noise for sites that discard derivatives.
fn surfaceNoiseValH(p: vec2<f32>, periodMask: i32) -> sm_f {
  let fl = floor(p);
  let f = sm_v2(p - fl);
  let i0 = vec2<i32>(i32(fl.x) & periodMask, i32(fl.y) & periodMask);
  let i1 = vec2<i32>((i0.x + 1) & periodMask, (i0.y + 1) & periodMask);
  let h = surfaceHash4H(i0, i1);
  let u = f * f * (sm_f(3.0) - sm_f(2.0) * f);
  let k1 = h.y - h.x;
  let k2 = h.z - h.x;
  let k3 = h.x - h.y - h.z + h.w;
  return h.x + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
}

// Province-matched far-forest canopy blanket & soft crown-bump shading (> 260 m, zero texture taps).
// Bridges seamlessly from 3D/impostor forests out to 24 km so flying over wooded provinces keeps
// lush crimson/violet/emerald canopy continuity instead of dropping to flat dark ground.
struct FarCanopyResult {
  albedo: sm_v3,
  localNormal: sm_v3,
  roughness: sm_f,
};

fn applyFarForestCanopyCore(
  detailPosM: vec3<f32>,
  macroN: vec3<f32>,
  albedo: sm_v3,
  roughness: sm_f,
  localN: sm_v3,
  slope: f32,
  materialId: u32,
  snowMask: f32,
  d: f32,
  hasStandX: bool,
  cachedStandX: sm_f,
) -> FarCanopyResult {
  var res: FarCanopyResult;
  res.albedo = albedo;
  res.localNormal = localN;
  res.roughness = roughness;

  if (!TER_HAS_CANOPY) {
    return res;
  }

  let strength = clamp(surfaceMat.canopyColorA.a, 0.0, 1.0);
  if (
    strength <= 0.001 ||
    materialId != 2u ||
    d <= 260.0 ||
    d >= 26000.0 ||
    slope >= 0.38 ||
    snowMask >= 0.95
  ) {
    return res;
  }

  let treelineM = max(surfaceMat.canopyColorB.a, 180.0);
  let heightM = detailPosM.z;
  let altMask =
    smoothstep(2.0, 14.0, heightM) *
    (1.0 - smoothstep(treelineM * 0.72, treelineM, heightM));
  if (altMask <= 0.001) {
    return res;
  }

  let distIn = sm_f(smoothstep(260.0, 1050.0, d));
  let distOut = sm_f(1.0 - smoothstep(16000.0, 26000.0, d));
  let slopeMask = sm_f(1.0 - smoothstep(0.14, 0.36, slope));
  let baseMask = sm_f(strength * altMask) * distIn * distOut * slopeMask * sm_f(1.0 - snowMask);
  if (baseMask <= sm_f(0.002)) {
    return res;
  }

  // Exact power-of-two divisors of 4096 m periodic detailCoord (zero wrap seam at ts0 = 0):
  // 16 m crown clusters (256), 64 m grove stands (64), 256 m forest-vs-clearing macro belts (16).
  // Skip analytical derivatives beyond 18 km where crown bump fade is strictly 0.
  let bumpFade = sm_f(1.0 - smoothstep(3800.0, 18000.0, d));
  var cCrownX = sm_f(0.0);
  var cCrownGrad = sm_v2(0.0, 0.0);
  var cGroveX = sm_f(0.0);
  var cGroveGrad = sm_v2(0.0, 0.0);
  if (bumpFade > sm_f(0.005)) {
    let cCrown = surfaceNoiseGradH(detailPosM.xy * 0.0625, 255);
    let cGrove = surfaceNoiseGradH(detailPosM.xy * 0.015625, 63);
    cCrownX = cCrown.x;
    cCrownGrad = cCrown.yz;
    cGroveX = cGrove.x;
    cGroveGrad = cGrove.yz;
  } else {
    cCrownX = surfaceNoiseValH(detailPosM.xy * 0.0625, 255);
    cGroveX = surfaceNoiseValH(detailPosM.xy * 0.015625, 63);
  }
  var cStandX = cachedStandX;
  if (!hasStandX) {
    cStandX = surfaceNoiseValH(detailPosM.xy * 0.00390625, 15);
  }

  // Organic forest density: dense canopy mats with subtle natural glades/clearings.
  let standCoverage = smoothstep(sm_f(0.18), sm_f(0.68), cStandX * sm_f(0.62) + cGroveX * sm_f(0.38));
  let canopyWeight = clamp(baseMask * (sm_f(0.42) + sm_f(0.58) * standCoverage), sm_f(0.0), sm_f(0.90));

  // Mottled multi-species crown colour (dominant crimson/plum + secondary sunlit green/violet).
  let speciesMix = smoothstep(sm_f(0.24), sm_f(0.78), cGroveX * sm_f(0.55) + cCrownX * sm_f(0.45));
  var canopyAlb = mix(sm_v3(surfaceMat.canopyColorA.rgb), sm_v3(surfaceMat.canopyColorB.rgb), speciesMix);
  let crownTone = sm_f(0.78) + sm_f(0.44) * (cCrownX * sm_f(0.65) + cGroveX * sm_f(0.35));
  canopyAlb = clamp(canopyAlb * crownTone, sm_v3(0.0), sm_v3(1.5));

  res.albedo = mix(albedo, canopyAlb, canopyWeight);
  res.roughness = mix(roughness, sm_f(0.87), canopyWeight);

  // Soft volumetric crown-top bump shading catching raking sunlight out to 18 km.
  if (bumpFade > sm_f(0.005)) {
    let crownSlope = (cCrownGrad * sm_f(0.14) + cGroveGrad * sm_f(0.11)) * (canopyWeight * bumpFade);
    res.localNormal = surfaceSafeNormalizeH(
      sm_v3(localN.x - crownSlope.x, localN.y - crownSlope.y, localN.z),
      sm_v3(macroN),
    );
  }
  return res;
}

fn applyFarForestCanopy(
  detailPosM: vec3<f32>,
  macroN: vec3<f32>,
  albedo: sm_v3,
  roughness: sm_f,
  localN: sm_v3,
  slope: f32,
  materialId: u32,
  snowMask: f32,
  d: f32,
) -> FarCanopyResult {
  return applyFarForestCanopyCore(
    detailPosM,
    macroN,
    albedo,
    roughness,
    localN,
    slope,
    materialId,
    snowMask,
    d,
    false,
    sm_f(0.0),
  );
}

struct SurfaceGeoResult {
  albedo: sm_v3,
  roughness: sm_f,
  localNormal: sm_v3,
};

// Pure procedural sedimentary cliff strata & sharp vertical fracture crevices on steep rock
// slopes (slope > 0.42). Zero extra texture fetches; exact 4096 m periodic wrap.
fn applyCliffGeology(
  detailPosM: vec3<f32>,
  macroN: vec3<f32>,
  albedo: sm_v3,
  roughness: sm_f,
  localN: sm_v3,
  slope: f32,
  materialId: u32,
  snowMask: f32,
  d: f32,
) -> SurfaceGeoResult {
  var res: SurfaceGeoResult;
  res.albedo = albedo;
  res.roughness = roughness;
  res.localNormal = localN;

  if (materialId == 0u || slope <= 0.42 || snowMask >= 0.95 || d >= 4800.0) {
    return res;
  }
  let steepMask = sm_f(smoothstep(0.42, 0.62, slope));
  let distFade = sm_f(1.0 - smoothstep(1400.0, 4800.0, d));
  let weightH = steepMask * distFade * sm_f(1.0 - snowMask);
  if (weightH <= sm_f(0.002)) {
    return res;
  }

  let macroH = sm_v3(macroN);

  // Gently warped horizontal sedimentary bedding bands (4096 m exact periodic warp).
  // Keep large elevation wrap in f32 before reducing radA/radB to [-pi, pi] in sm_f (f16 SFU).
  let bedWarpX = surfaceNoiseValH(detailPosM.xy * 0.015625, 63); // 64 m geological fold
  let zBed = detailPosM.z + (f32(bedWarpX) - 0.5) * 9.5;
  let phaseA = zBed * 0.38;
  let phaseB = zBed * 1.15 + f32(bedWarpX) * 2.1;
  let radA = sm_f((fract(phaseA + 0.5) - 0.5) * SURFACE_TAU);
  let radB = sm_f((fract(phaseB + 0.5) - 0.5) * SURFACE_TAU);
  let sinA = sin(radA);
  let cosA = cos(radA);
  let sinB = sin(radB);
  let cosB = cos(radB);
  let strataVal = clamp(sm_f(0.5) + sm_f(0.32) * sinA + sm_f(0.18) * sinB, sm_f(0.0), sm_f(1.0));
  // Subtle mineral bedding tint (warm iron-ochre ledge vs cool slate bedding seam).
  let bedTint = mix(sm_v3(0.82, 0.84, 0.88), sm_v3(1.14, 1.09, 1.01), strataVal);
  let bedGradZ = (cosA * sm_f(0.64) + cosB * sm_f(0.36)) * sm_f(0.18);

  // Sharp vertical joint/fracture crevices via algebraic ridged noise (zero pow(), 4096 m exact wrap).
  let fCoarse = surfaceNoiseGradH(detailPosM.xy * 0.0625, 255); // 16 m joint spacing
  let rC = sm_f(1.0) - abs(fCoarse.x * sm_f(2.0) - sm_f(1.0));
  let rC2 = rC * rC;
  let nearCrev = sm_f(1.0 - smoothstep(320.0, 1400.0, d));
  var fFine = sm_v3(0.0, 0.0, 0.0);
  var rF4 = sm_f(0.0);
  if (d < 1400.0 && nearCrev * weightH > sm_f(0.001)) {
    fFine = surfaceNoiseGradH(detailPosM.xy * 0.25, 1023); // 4 m crack network
    let rF = sm_f(1.0) - abs(fFine.x * sm_f(2.0) - sm_f(1.0));
    let rF2 = rF * rF;
    rF4 = rF2 * rF2;
  }
  let crevice = clamp(rC2 * rC2 * sm_f(0.72) + rF4 * (sm_f(0.58) * nearCrev), sm_f(0.0), sm_f(1.0));
  let crevMask = smoothstep(sm_f(0.32), sm_f(0.82), crevice) * weightH;

  let strataAlb = clamp(albedo * mix(sm_v3(1.0), bedTint, weightH * sm_f(0.78)), sm_v3(0.0), sm_v3(1.5));
  res.albedo = strataAlb * (sm_f(1.0) - sm_f(0.38) * crevMask);
  res.roughness = clamp(
    roughness + (sm_f(0.06) * (sm_f(1.0) - strataVal) * weightH + sm_f(0.14) * crevMask),
    sm_f(0.06),
    sm_f(0.98),
  );

  let jointGrad = (fCoarse.yz * sm_f(0.16) + fFine.yz * (sm_f(0.14) * nearCrev)) * weightH;
  let nPerturb = sm_v3(
    localN.x - jointGrad.x,
    localN.y - jointGrad.y,
    localN.z + bedGradZ * weightH,
  );
  res.localNormal = surfaceSafeNormalizeH(nPerturb, macroH);
  return res;
}

// Pure procedural talus/scree foothill gravel transition across slope in [0.30, 0.50].
// Strict no-op on flat plains (<= 0.30) and sheer cliffs (>= 0.50); exact 4096 m periodic wrap.
fn applyTalusScreeTransitionCore(
  detailPosM: vec3<f32>,
  macroN: vec3<f32>,
  albedo: sm_v3,
  roughness: sm_f,
  localN: sm_v3,
  slope: f32,
  materialId: u32,
  snowMask: f32,
  d: f32,
  hasApron: bool,
  cachedApron: sm_v3,
) -> SurfaceGeoResult {
  var res: SurfaceGeoResult;
  res.albedo = albedo;
  res.roughness = roughness;
  res.localNormal = localN;

  if (materialId == 0u || slope <= 0.30 || slope >= 0.50 || snowMask >= 0.95 || d >= 1200.0) {
    return res;
  }
  let bandBell = sm_f(smoothstep(0.30, 0.39, slope) * (1.0 - smoothstep(0.41, 0.50, slope)));
  let distFade = sm_f(1.0 - smoothstep(320.0, 1200.0, d));
  let baseW = bandBell * distFade * sm_f(1.0 - snowMask);
  if (baseW <= sm_f(0.002)) {
    return res;
  }

  let gCobble = surfaceNoiseGradH(detailPosM.xy * 0.5, 2047); // 2 m talus cobble grain
  var gApron = cachedApron;
  if (!hasApron) {
    gApron = surfaceNoiseGradH(detailPosM.xy * 0.125, 511); // 8 m scree fan aprons
  }
  let fanMask = smoothstep(sm_f(0.24), sm_f(0.78), gApron.x * sm_f(0.65) + gCobble.x * sm_f(0.35));
  let screeW = clamp(baseW * (sm_f(0.34) + sm_f(0.44) * fanMask), sm_f(0.0), sm_f(0.68));

  let rockRef = mix(sm_v3(surfaceMat.layerTint1.rgb), sm_v3(surfaceMat.layerTint2.rgb), sm_f(0.52));
  let mottle = sm_f(0.78) + sm_f(0.44) * gCobble.x;
  let screeAlb = clamp(rockRef * mottle, sm_v3(0.0), sm_v3(1.5));

  res.albedo = mix(albedo, screeAlb, screeW);
  res.roughness = clamp(
    mix(roughness, sm_f(0.88) + (gCobble.x - sm_f(0.5)) * sm_f(0.12), screeW),
    sm_f(0.06),
    sm_f(0.98),
  );
  let cobbleTilt = (gCobble.yz * sm_f(0.12) + gApron.yz * sm_f(0.07)) * screeW;
  res.localNormal = surfaceSafeNormalizeH(
    sm_v3(localN.x - cobbleTilt.x, localN.y - cobbleTilt.y, localN.z),
    sm_v3(macroN),
  );
  return res;
}

fn applyTalusScreeTransition(
  detailPosM: vec3<f32>,
  macroN: vec3<f32>,
  albedo: sm_v3,
  roughness: sm_f,
  localN: sm_v3,
  slope: f32,
  materialId: u32,
  snowMask: f32,
  d: f32,
) -> SurfaceGeoResult {
  return applyTalusScreeTransitionCore(
    detailPosM,
    macroN,
    albedo,
    roughness,
    localN,
    slope,
    materialId,
    snowMask,
    d,
    false,
    sm_v3(0.0),
  );
}

// Pure procedural alpine wind-sculpted snow sastrugi & cool glacial shadow-blue micro-relief.
// Uses exact 45-degree 4:1 integer lattice divisors of 4096 m (zero wrap seam at ts0 = 0).
fn applyAlpineSnowSastrugi(
  detailPosM: vec3<f32>,
  macroN: vec3<f32>,
  snowAlb: sm_v3,
  snowR: sm_f,
  snowN: sm_v3,
  slope: f32,
  d: f32,
) -> SurfaceGeoResult {
  var res: SurfaceGeoResult;
  res.albedo = snowAlb;
  res.roughness = snowR;
  res.localNormal = snowN;

  if (d >= 5500.0) {
    return res;
  }
  let distFade = 1.0 - smoothstep(1200.0, 5500.0, d);
  let windExp = (1.0 - smoothstep(0.32, 0.62, slope)) * distFade;
  if (windExp <= 0.002) {
    return res;
  }

  let windExpH = sm_f(windExp);
  // Exact 4096 m-periodic 4:1 anisotropic wind-aligned coordinates (128 & 512 cycles per 4096 m).
  let wAlong = (detailPosM.x + detailPosM.y) * 0.03125;
  let wAcross = (-detailPosM.x + detailPosM.y) * 0.125;
  let sMacro = surfaceNoiseGradH(vec2<f32>(wAlong, wAcross), 127);
  let nearFade = sm_f(1.0 - smoothstep(260.0, 1400.0, d));
  var sFine = sm_v3(0.0, 0.0, 0.0);
  if (nearFade > sm_f(0.001)) {
    sFine = surfaceNoiseGradH(vec2<f32>(wAlong * 2.0, wAcross * 2.0), 255);
  }

  // Asymmetric wind-scoured sastrugi crest vs concave leeward trough.
  let ridge = clamp(
    sMacro.x * sm_f(0.68) + sFine.x * (sm_f(0.32) * nearFade) + (sm_f(1.0) - nearFade) * sm_f(0.16),
    sm_f(0.0),
    sm_f(1.0),
  );
  let troughMask = sm_f(1.0) - smoothstep(sm_f(0.16), sm_f(0.54), ridge);
  let crestMask = smoothstep(sm_f(0.56), sm_f(0.88), ridge);

  // Cool glacial sky-blue tint in sculpted snow hollows + subtle crisp sunlit ridge crests.
  let coolTint = mix(sm_v3(1.0), sm_v3(0.76, 0.87, 1.06), troughMask * windExpH * sm_f(0.82));
  let crestLift = mix(sm_v3(1.0), sm_v3(1.05, 1.05, 1.03), crestMask * windExpH * sm_f(0.62));
  res.albedo = clamp(snowAlb * coolTint * crestLift, sm_v3(0.0), sm_v3(1.5));
  res.roughness = clamp(
    snowR + (troughMask * sm_f(0.08) - crestMask * sm_f(0.11)) * windExpH,
    sm_f(0.08),
    sm_f(0.96),
  );

  // Map anisotropic wind-frame derivatives back to world (s, u) tangent slopes.
  let dAlong = (sMacro.y * sm_f(0.08) + sFine.y * (sm_f(0.06) * nearFade)) * windExpH;
  let dAcross = (sMacro.z * sm_f(0.24) + sFine.z * (sm_f(0.18) * nearFade)) * windExpH;
  let gradS = dAlong - dAcross;
  let gradU = dAlong + dAcross;
  res.localNormal = surfaceSafeNormalizeH(
    sm_v3(snowN.x - gradS, snowN.y - gradU, snowN.z),
    sm_v3(macroN),
  );
  return res;
}

// Samples one colour-free surface layer using top-down planar on flats and Whiteout triplanar on cliffs.
fn surfaceSampleLayer(
  layerId: u32,
  detailPosM: vec3<f32>,
  posDx: vec3<f32>,
  posDy: vec3<f32>,
  macroN: vec3<f32>,
  triWeights: vec3<f32>,
  triFactor: f32,
  fineFade: f32,
  macroFade: f32,
  macroBlend: f32,
  activeWeight: f32,
) -> SurfaceTap {
  let clampedId = min(layerId, 31u);
  let st = surfaceMat.layerStats[clampedId];
  let invTile = st.x;
  let meanH = st.y;
  let meanR = st.z;
  let resident = st.w;

  let macroH = sm_v3(macroN);
  let effTri = select(triFactor, 0.0, activeWeight < 0.18);
  // Every caller dispatches planar fragments to `surfaceSamplePlanarTap`; guarding `effTri <= 0.004`
  // here eliminates a dead 4th inlined `surfaceSamplePlanar` copy inside triplanar shaders (#4722).
  if (activeWeight <= 0.025 || resident < 0.5 || effTri <= 0.004 || (fineFade <= 0.005 && macroFade <= 0.005)) {
    var flatTap: SurfaceTap;
    flatTap.normal = macroH;
    flatTap.height = sm_f(meanH);
    flatTap.roughness = sm_f(meanR);
    return flatTap;
  }

  let lIdx = i32(clampedId);
  let p = detailPosM * invTile;
  let dx = posDx * invTile;
  let dy = posDy * invTile;

  // Prune minor triplanar axes (< 0.06 weight) and omit redundant macro HR taps on minor axes (#1579).
  let axMaskZ = select(0.0, triWeights.z, effTri < 0.996 || triWeights.z > 0.06);
  let axMaskX = select(0.0, triWeights.x, triWeights.x > 0.06);
  let axMaskY = select(0.0, triWeights.y, triWeights.y > 0.06);
  let axSum = axMaskX + axMaskY + axMaskZ;
  let wTri = sm_v3(select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(axMaskX, axMaskY, axMaskZ) / max(axSum, 1e-6), axSum > 1e-6));

  var nZ = macroH;
  var hZ = sm_f(meanH);
  var rZ = sm_f(meanR);
  if (wTri.z > sm_f(0.0)) {
    let tZ = surfaceSamplePlanar(
      lIdx,
      p.xy,
      dx.xy,
      dy.xy,
      fineFade,
      macroFade,
      macroBlend,
      meanH,
      meanR,
      wTri.z >= sm_f(0.35),
    );
    nZ = sm_v3(tZ.normal.x + macroH.x, tZ.normal.y + macroH.y, abs(tZ.normal.z) * macroH.z);
    hZ = tZ.height;
    rZ = tZ.roughness;
  }
  var nX = macroH;
  var hX = sm_f(meanH);
  var rX = sm_f(meanR);
  if (wTri.x > sm_f(0.0)) {
    let tX = surfaceSamplePlanar(
      lIdx,
      p.yz,
      dx.yz,
      dy.yz,
      fineFade,
      macroFade,
      macroBlend,
      meanH,
      meanR,
      wTri.x >= sm_f(0.35),
    );
    nX = sm_v3(abs(tX.normal.z) * macroH.x, tX.normal.x + macroH.y, tX.normal.y + macroH.z);
    hX = tX.height;
    rX = tX.roughness;
  }
  var nY = macroH;
  var hY = sm_f(meanH);
  var rY = sm_f(meanR);
  if (wTri.y > sm_f(0.0)) {
    let tY = surfaceSamplePlanar(
      lIdx,
      p.xz,
      dx.xz,
      dy.xz,
      fineFade,
      macroFade,
      macroBlend,
      meanH,
      meanR,
      wTri.y >= sm_f(0.35),
    );
    nY = sm_v3(tY.normal.x + macroH.x, abs(tY.normal.z) * macroH.y, tY.normal.y + macroH.z);
    hY = tY.height;
    rY = tY.roughness;
  }

  let triN = surfaceSafeNormalizeH(nX * wTri.x + nY * wTri.y + nZ * wTri.z, macroH);
  let triH = hX * wTri.x + hY * wTri.y + hZ * wTri.z;
  let triR = rX * wTri.x + rY * wTri.y + rZ * wTri.z;

  var out: SurfaceTap;
  if (effTri >= 0.996) {
    out.normal = triN;
    out.height = triH;
    out.roughness = triR;
    return out;
  }
  let effH = sm_f(effTri);
  out.normal = surfaceSafeNormalizeH(mix(surfaceSafeNormalizeH(nZ, macroH), triN, effH), macroH);
  out.height = mix(hZ, triH, effH);
  out.roughness = mix(rZ, triR, effH);
  return out;
}

// Planar Z-only layer tap (keeps register footprint lean across non-dominant / flat layers).
fn surfaceSamplePlanarTap(
  layerId: u32,
  detailPosM: vec3<f32>,
  posDx: vec3<f32>,
  posDy: vec3<f32>,
  macroN: vec3<f32>,
  fineFade: f32,
  macroFade: f32,
  macroBlend: f32,
  activeWeight: f32,
) -> SurfaceTap {
  let clampedId = min(layerId, 31u);
  let stats = surfaceMat.layerStats[clampedId];
  let invTile = stats.x;
  let meanH = stats.y;
  let meanR = stats.z;
  let resident = stats.w;
  let minorLayer = activeWeight < 0.18;
  let effMacro = select(macroFade, 0.0, minorLayer);
  let macroOn = effMacro > 0.005 && macroBlend > 0.01;
  let macroH = sm_v3(macroN);
  if (
    activeWeight <= 0.025 ||
    resident < 0.5 ||
    (!TER_HAS_FINE && minorLayer) ||
    (fineFade <= 0.005 && !macroOn)
  ) {
    var emptyTap: SurfaceTap;
    emptyTap.normal = macroH;
    emptyTap.height = sm_f(meanH);
    emptyTap.roughness = sm_f(meanR);
    return emptyTap;
  }
  let tZ = surfaceSamplePlanar(
    i32(clampedId),
    detailPosM.xy * invTile,
    posDx.xy * invTile,
    posDy.xy * invTile,
    fineFade,
    select(macroFade, 0.0, minorLayer),
    macroBlend,
    meanH,
    meanR,
    !minorLayer,
  );
  let nZ = sm_v3(tZ.normal.x + macroH.x, tZ.normal.y + macroH.y, abs(tZ.normal.z) * macroH.z);
  var planarOut: SurfaceTap;
  planarOut.normal = surfaceSafeNormalizeH(nZ, macroH);
  planarOut.height = tZ.height;
  planarOut.roughness = tZ.roughness;
  return planarOut;
}

// Explicit-gradient entry point safe in both non-uniform fragments and ray-marched previews.
fn evaluateTerrainSurfaceGrad(
  detailPosM: vec3<f32>,
  posDx: vec3<f32>,
  posDy: vec3<f32>,
  macroNormal: vec3<f32>,
  baseAlbedo: vec3<f32>,
  baseRoughness: f32,
  moisture: f32,
  materialId: u32,
  distM: f32,
  cylCosSin: vec2<f32>,
) -> SurfaceMaterialResult {
  let macroN = surfaceSafeNormalize(macroNormal, vec3<f32>(0.0, 0.0, 1.0));
  let isWater = materialId == 0u;
  let flagByte = select(1.0 / 255.0, 2.0 / 255.0, isWater);
  let enabledMix = clamp(surfaceMat.flags.x, 0.0, 1.0);
  if (enabledMix <= 0.0 || isWater) {
    let worldN = surfaceRotateToWorld(macroN, cylCosSin);
    let rClamp = clamp(baseRoughness, 0.04, 1.0);
    var passOut: SurfaceMaterialResult;
    passOut.albedo = max(baseAlbedo, vec3<f32>(0.0));
    passOut.normal = worldN;
    passOut.localNormal = macroN;
    passOut.roughness = rClamp;
    passOut.normalRoughness = select(
      vec4<f32>(0.0),
      vec4<f32>(surfaceOctEncode(worldN), rClamp, flagByte),
      TER_HAS_NORMAL_ROUGHNESS,
    );
    return passOut;
  }

  let slope = clamp(1.0 - clamp(macroN.z, 0.0, 1.0), 0.0, 1.0);
  let maxLayers = surfaceMat.flags.y;
  let d = max(distM, 0.0);
  // Beyond ~160 m fine 3 m tiling falls into mip 6+ and macro/geological detail takes over (#4722).
  let fineFade = select(
    0.0,
    1.0 - surfaceSmooth(surfaceMat.distances.x, min(surfaceMat.distances.y, 160.0), d),
    TER_HAS_FINE,
  );
  // Macro rock grain beyond ~220 m transitions seamlessly to analytical `gMid`/`gFar` geological noise (#4722, #5834).
  let macroFade = 1.0 - surfaceSmooth(min(surfaceMat.distances.z, 60.0), min(surfaceMat.distances.w, 220.0), d);
  let macroBlend = select(1.0, smoothstep(18.0, 54.0, d), TER_HAS_FINE);
  // Beyond the detail fade band settle strictly to base area weights and manifest means (no tiling).
  let detailVis = max(fineFade, macroFade * macroBlend * 0.85);
  let triDistFade = select(0.0, 1.0 - smoothstep(60.0, 160.0, d), TER_HAS_FINE && TER_HAS_TRIPLANAR);
  let triFactor = select(
    0.0,
    surfaceTriplanarFactor(macroN.z, surfaceMat.flags.z, surfaceMat.flags.w) * triDistFade,
    TER_HAS_FINE && TER_HAS_TRIPLANAR,
  );
  var triWeights = vec3<f32>(0.0, 0.0, 1.0);
  if (triFactor > 0.004 && detailVis > 0.001) {
    let u = abs(macroN);
    let u2 = u * u;
    let b = u2 * u2 + vec3<f32>(1e-5);
    triWeights = b / (b.x + b.y + b.z);
  }
  let tintBlend = clamp(surfaceMat.strataColorB.a, 0.0, 1.0);
  let safeBase = max(baseAlbedo, vec3<f32>(0.0));
  // Preserve warm sandy beaches & coastal sand textures when the active province's flat layer is
  // moss/soil/ice rather than sand (layer 4) or salt-crust (layer 11), and route Builder foundation
  // exposures (`materialId == 5u`) to `builder-alloy-plate` (layer 13) when resident (Design 71 §3.1).
  let sandOverride = materialId == 1u && surfaceMat.layerIds.x != 4u && surfaceMat.layerIds.x != 11u;
  let foundationOverride = materialId == 5u && surfaceMat.layerStats[13].w > 0.5;
  let flatLayerId = select(select(surfaceMat.layerIds.x, 4u, sandOverride), 13u, foundationOverride);
  let cliffLayerId = select(surfaceMat.layerIds.z, 13u, foundationOverride);
  let flatTintBlend = select(tintBlend, tintBlend * 0.12, sandOverride || foundationOverride);
  let cliffTintBlend = select(tintBlend, tintBlend * 0.12, foundationOverride);

  // Include snow coverage in the per-pixel layer cap (<= 2 laptop, <= 4 hero) before sampling,
  // and skip all base layer fetches when snow completely covers the pixel.
  let snowMask = select(0.0, surfaceSnowFactor(detailPosM.z, slope, materialId, surfaceMat.strata.w), TER_HAS_SNOW);
  let snowFull = TER_HAS_SNOW && snowMask >= 0.995;
  var snowSampleW = select(0.0, 1.0, snowFull);
  var albedo = sm_v3(safeBase);
  var roughness = sm_f(clamp(baseRoughness, 0.04, 1.0));
  var localN = sm_v3(macroN);
  let macroH = sm_v3(macroN);

  if (!snowFull) {
    let baseW = surfaceLayerWeights(slope, detailPosM.z, moisture, materialId, maxLayers);
    var sampleW = baseW * (1.0 - snowMask);
    if (TER_HAS_SNOW && snowMask > 0.005) {
      let cap = select(4u, 2u, TER_MAX_2_LAYERS || maxLayers <= 2.5);
      let activeCount =
        select(0u, 1u, sampleW.x > 0.002) +
        select(0u, 1u, sampleW.y > 0.002) +
        select(0u, 1u, sampleW.z > 0.002) +
        select(0u, 1u, TER_HAS_WET && sampleW.w > 0.002);
      if (activeCount < cap) {
        snowSampleW = snowMask;
      } else {
        var minIdx = 4u;
        var minVal = snowMask;
        if (sampleW.x > 0.002 && sampleW.x < minVal) {
          minVal = sampleW.x;
          minIdx = 0u;
        }
        if (sampleW.y > 0.002 && sampleW.y < minVal) {
          minVal = sampleW.y;
          minIdx = 1u;
        }
        if (sampleW.z > 0.002 && sampleW.z < minVal) {
          minVal = sampleW.z;
          minIdx = 2u;
        }
        if (TER_HAS_WET && sampleW.w > 0.002 && sampleW.w < minVal) {
          minIdx = 3u;
        }
        if (minIdx < 4u) {
          sampleW = vec4<f32>(
            select(sampleW.x, 0.0, minIdx == 0u),
            select(sampleW.y, 0.0, minIdx == 1u),
            select(sampleW.z, 0.0, minIdx == 2u),
            select(sampleW.w, 0.0, minIdx == 3u),
          );
          snowSampleW = snowMask;
        }
      }
    }

    var hasApronNoise = false;
    var nearPatchA = sm_v3(0.5, 0.0, 0.0);
    var hasMidNoise = false;
    var nearPatchB = sm_v3(0.5, 0.0, 0.0);
    var hasMassifVal = false;
    var cachedMassifVal = sm_f(0.5);

    if (detailVis <= 0.001) {
      let safeBaseH = sm_v3(safeBase);
      let col0 = mix(safeBaseH, sm_v3(surfaceMat.layerTint0.rgb), sm_f(flatTintBlend));
      let col1 = mix(safeBaseH, sm_v3(surfaceMat.layerTint1.rgb), sm_f(tintBlend));
      let col2 = mix(safeBaseH, sm_v3(surfaceMat.layerTint2.rgb), sm_f(cliffTintBlend));
      let col3 = mix(safeBaseH, sm_v3(surfaceMat.layerTint3.rgb), sm_f(tintBlend));
      let bw = sm_v4(baseW);
      albedo = col0 * bw.x + col1 * bw.y + col2 * bw.z + col3 * bw.w;
      let r0 = clamp(sm_f(select(select(surfaceMat.layerTint0.a, 0.90, sandOverride), 0.35, foundationOverride)), sm_f(0.06), sm_f(0.98));
      let r1 = clamp(sm_f(surfaceMat.layerTint1.a), sm_f(0.06), sm_f(0.98));
      let r2 = clamp(sm_f(select(surfaceMat.layerTint2.a, 0.35, foundationOverride)), sm_f(0.06), sm_f(0.98));
      let r3 = clamp(sm_f(surfaceMat.layerTint3.a), sm_f(0.06), sm_f(0.98));
      roughness = r0 * bw.x + r1 * bw.y + r2 * bw.z + r3 * bw.w;
      localN = macroH;

      if (TER_HAS_STRATA && surfaceMat.strata.x > 0.0 && surfaceMat.strata.y > 0.0) {
        let rockExposure = clamp(baseW.z + baseW.y * 0.45 + 0.15 * smoothstep(0.05, 0.25, slope), 0.0, 1.0);
        if (rockExposure > 0.001) {
          let strataFade = 1.0 - smoothstep(1800.0, 6000.0, d) * 0.45;
          let strataMod = surfaceStrataTint(
            detailPosM.xy,
            detailPosM.z,
            surfaceMat.strata.x * rockExposure * strataFade,
            surfaceMat.strata.y,
            surfaceMat.strataColorA.rgb,
            surfaceMat.strataColorB.rgb,
          );
          albedo = clamp(albedo * strataMod, sm_v3(0.0), sm_v3(1.5));
        }
      }
    } else {
      // Prune minor 3rd/4th layers to top-2 past 75..135 m and restrict triplanar to the dominant layer (#1579).
      let maxTop = max(max(sampleW.x, sampleW.y), max(sampleW.z, sampleW.w));
      if (!TER_MAX_2_LAYERS && maxLayers > 2.5 && (!TER_HAS_FINE || d > 75.0)) {
        let midFade = select(0.0, 1.0 - smoothstep(75.0, 135.0, d), TER_HAS_FINE);
        let secondTop = max(
          max(select(sampleW.x, -1.0, sampleW.x == maxTop), select(sampleW.y, -1.0, sampleW.y == maxTop)),
          max(select(sampleW.z, -1.0, sampleW.z == maxTop), select(sampleW.w, -1.0, sampleW.w == maxTop)),
        );
        let cutoff = secondTop - 1e-6;
        sampleW = vec4<f32>(
          select(sampleW.x * midFade, sampleW.x, sampleW.x >= cutoff),
          select(sampleW.y * midFade, sampleW.y, sampleW.y >= cutoff),
          select(sampleW.z * midFade, sampleW.z, sampleW.z >= cutoff),
          select(sampleW.w * midFade, sampleW.w, sampleW.w >= cutoff),
        );
      }

      // Close/mid-range analytical patch variation + gentle organic domain warp on flat cover
      // (zero extra texture fetches, 4096 m exact periodic wrap) breaks up repeating 1.5 m
      // cushion-moss / soil stipple tiling in the 2..50 m walking field while keeping cliff strata crisp.
      let isOrganicMeadow = materialId == 2u && !sandOverride;
      let flatCoverMask = (1.0 - triFactor) * (1.0 - smoothstep(0.18, 0.42, slope));
      let nearPatchVis = select(0.0, (1.0 - smoothstep(55.0, 145.0, d)) * flatCoverMask, TER_HAS_FINE);
      var flatDetailPos = detailPosM;
      if (nearPatchVis > 0.005) {
        nearPatchA = surfaceNoiseGradH(detailPosM.xy * 0.125, 511); // ~8 m turf/soil patches (4096 m exact wrap)
        nearPatchB = surfaceNoiseGradH(detailPosM.xy * 0.03125, 127); // ~32 m meadow swells (4096 m exact wrap)
        hasApronNoise = true;
        hasMidNoise = true;
        let warpAmp = sm_f(select(0.16, 0.30, isOrganicMeadow) * nearPatchVis);
        let warpM = (nearPatchA.yz * sm_f(0.65) + nearPatchB.yz * sm_f(0.95)) * warpAmp;
        flatDetailPos = vec3<f32>(detailPosM.xy + vec2<f32>(warpM), detailPosM.z);
      }

      if (TER_MAX_2_LAYERS) {
        // Lean 2-slot path (#4722): picks the <= 2 active slots (`iA`, `iB`) so Apple Metal 3 compiles
        // only 2 surface sample sites instead of 5 unrolled `s0..s3` + `domTap` blocks (halving
        // VGPR pressure & maximizing SIMDG occupancy across Retina terrain fragments).
        var iA = 0u;
        var vA = sampleW.x;
        var iB = 1u;
        var vB = sampleW.y;
        if (vB > vA) {
          iA = 1u;
          iB = 0u;
          vA = sampleW.y;
          vB = sampleW.x;
        }
        if (sampleW.z > vA) {
          iB = iA;
          vB = vA;
          iA = 2u;
          vA = sampleW.z;
        } else if (sampleW.z > vB) {
          iB = 2u;
          vB = sampleW.z;
        }
        if (TER_HAS_WET) {
          if (sampleW.w > vA) {
            iB = iA;
            vB = vA;
            iA = 3u;
            vA = sampleW.w;
          } else if (sampleW.w > vB) {
            iB = 3u;
            vB = sampleW.w;
          }
        }
        let idA = select(
          select(select(flatLayerId, surfaceMat.layerIds.y, iA == 1u), cliffLayerId, iA == 2u),
          surfaceMat.layerIds.w,
          iA == 3u,
        );
        let idB = select(
          select(select(flatLayerId, surfaceMat.layerIds.y, iB == 1u), cliffLayerId, iB == 2u),
          surfaceMat.layerIds.w,
          iB == 3u,
        );
        let posA = select(detailPosM, flatDetailPos, iA == 0u);
        let posB = select(detailPosM, flatDetailPos, iB == 0u);
        let doTri = TER_HAS_FINE && TER_HAS_TRIPLANAR && triFactor > 0.004 && vA >= 0.18;
        var tapA: SurfaceTap;
        if (doTri) {
          tapA = surfaceSampleLayer(idA, posA, posDx, posDy, macroN, triWeights, triFactor, fineFade, macroFade, macroBlend, vA);
        } else {
          tapA = surfaceSamplePlanarTap(idA, posA, posDx, posDy, macroN, fineFade, macroFade, macroBlend, vA);
        }
        // Height-blend early-skip (#5834): since `tapB.height <= 1.0`, `scB <= bB * 2.0`, so whenever
        // `bB * 2.0 <= scA - c` the height blend forces `rawWB == 0.0` for every possible `tapB`
        // sample and `tapB` only survives through the residual `wB = bB / bSum * (1 - detailVis)`.
        // When that residual is <= 0.03 as well, substitute the layer means (the tap's expected
        // value, identical to the `vB <= 0.025` empty tap) and skip `tapB`'s texture fetches.
        let bA = select(select(select(baseW.x, baseW.y, iA == 1u), baseW.z, iA == 2u), baseW.w, iA == 3u);
        let bB = select(select(select(baseW.x, baseW.y, iB == 1u), baseW.z, iB == 2u), baseW.w, iB == 3u);
        let stA = surfaceMat.layerStats[min(idA, 31u)];
        let stB = surfaceMat.layerStats[min(idB, 31u)];
        let c = max(surfaceMat.strata.z, 0.02);
        let scA = select(-1.0, bA * (1.0 + clamp(f32(tapA.height), 0.0, 1.0)), bA > 0.0);
        var tapB: SurfaceTap;
        let needTapB =
          vB > 0.025 &&
          (bB * 2.0 > scA - c || bB * (1.0 - detailVis) > 0.03);
        if (needTapB) {
          // Dominant layer carries full rotated macro anti-tiling; secondary blend layer retains
          // fine normal/HR detail without a redundant 3rd anisotropic macro normal fetch (#5834).
          tapB = surfaceSamplePlanarTap(idB, posB, posDx, posDy, macroN, fineFade, 0.0, 0.0, vB);
        } else {
          tapB.normal = macroH;
          tapB.height = sm_f(stB.y);
          tapB.roughness = sm_f(stB.z);
        }

        let scB = select(-1.0, bB * (1.0 + clamp(f32(tapB.height), 0.0, 1.0)), bB > 0.0);
        let topSc = max(scA, scB);
        let floorVal = topSc - c;
        let rA = select(0.0, max(scA - floorVal, 0.0), bA > 0.0);
        let rB = select(0.0, max(scB - floorVal, 0.0), bB > 0.0);
        let rSum = rA + rB;
        let bSum = max(bA + bB, 1e-6);
        let rawWA = select(bA / bSum, rA / max(rSum, 1e-6), rSum > 1e-6);
        let rawWB = select(bB / bSum, rB / max(rSum, 1e-6), rSum > 1e-6);
        let wA = mix(bA / bSum, rawWA, detailVis);
        let wB = mix(bB / bSum, rawWB, detailVis);
        let wAH = sm_f(wA);
        let wBH = sm_f(wB);

        let cavFlat = select(2.0, 0.92, isOrganicMeadow) * detailVis;
        let cavRock = 2.75 * detailVis;
        let isRockA = iA == 1u || iA == 2u;
        let isRockB = iB == 1u || iB == 2u;
        let cMinA = select(select(0.56, 0.84, isOrganicMeadow && iA == 0u), select(0.46, 0.44, iA == 2u), isRockA);
        let cMaxA = select(select(1.30, select(1.32, 1.15, isOrganicMeadow), iA == 0u), select(1.36, 1.38, iA == 2u), isRockA);
        let cMinB = select(select(0.56, 0.84, isOrganicMeadow && iB == 0u), select(0.46, 0.44, iB == 2u), isRockB);
        let cMaxB = select(select(1.30, select(1.32, 1.15, isOrganicMeadow), iB == 0u), select(1.36, 1.38, iB == 2u), isRockB);
        let cA = clamp(sm_f(1.0) + (tapA.height - sm_f(stA.y)) * sm_f(select(cavFlat, cavRock, isRockA)), sm_f(cMinA), sm_f(cMaxA));
        let cB = clamp(sm_f(1.0) + (tapB.height - sm_f(stB.y)) * sm_f(select(cavFlat, cavRock, isRockB)), sm_f(cMinB), sm_f(cMaxB));

        let safeBaseH = sm_v3(safeBase);
        let tintA = select(
          select(select(surfaceMat.layerTint0, surfaceMat.layerTint1, iA == 1u), surfaceMat.layerTint2, iA == 2u),
          surfaceMat.layerTint3,
          iA == 3u,
        );
        let tintB = select(
          select(select(surfaceMat.layerTint0, surfaceMat.layerTint1, iB == 1u), surfaceMat.layerTint2, iB == 2u),
          surfaceMat.layerTint3,
          iB == 3u,
        );
        let blendA = select(select(tintBlend, cliffTintBlend, iA == 2u), flatTintBlend, iA == 0u);
        let blendB = select(select(tintBlend, cliffTintBlend, iB == 2u), flatTintBlend, iB == 0u);
        let colA = mix(safeBaseH, sm_v3(tintA.rgb), sm_f(blendA)) * cA;
        let colB = mix(safeBaseH, sm_v3(tintB.rgb), sm_f(blendB)) * cB;
        albedo = colA * wAH + colB * wBH;
        let roughBoostH = sm_f(2.2 * detailVis);
        let baseRA = select(select(tintA.a, 0.90, sandOverride && iA == 0u), 0.35, foundationOverride && (iA == 0u || iA == 2u));
        let baseRB = select(select(tintB.a, 0.90, sandOverride && iB == 0u), 0.35, foundationOverride && (iB == 0u || iB == 2u));
        let rAVal = clamp(sm_f(baseRA) + (tapA.roughness - sm_f(stA.z)) * roughBoostH, sm_f(0.06), sm_f(0.98));
        let rBVal = clamp(sm_f(baseRB) + (tapB.roughness - sm_f(stB.z)) * roughBoostH, sm_f(0.06), sm_f(0.98));
        roughness = rAVal * wAH + rBVal * wBH;
        localN = surfaceSafeNormalizeH(tapA.normal * wAH + tapB.normal * wBH, macroH);

        if (nearPatchVis > 0.005) {
          let wFlat = select(0.0, wA, iA == 0u) + select(0.0, wB, iB == 0u);
          let patchTone = (nearPatchA.x - sm_f(0.5)) * sm_f(0.16) + (nearPatchB.x - sm_f(0.5)) * sm_f(0.22);
          let patchWeight = sm_f(nearPatchVis * (0.45 + 0.55 * wFlat));
          let meadowHueShift = sm_v3(0.022, 0.012, -0.014) * ((nearPatchB.x - sm_f(0.5)) * sm_f(select(0.25, 1.0, isOrganicMeadow)) * patchWeight);
          albedo = clamp(albedo * (sm_f(1.0) + patchTone * patchWeight) + meadowHueShift, sm_v3(0.0), sm_v3(1.5));
          roughness = clamp(roughness + (nearPatchA.x - sm_f(0.5)) * (sm_f(0.10) * patchWeight), sm_f(0.06), sm_f(0.98));
          let rollSlope = (nearPatchA.yz * sm_f(0.042) + nearPatchB.yz * sm_f(0.032)) * patchWeight;
          localN = surfaceSafeNormalizeH(
            sm_v3(localN.x - rollSlope.x, localN.y - rollSlope.y, localN.z),
            macroH,
          );
        }

        if (TER_HAS_STRATA && surfaceMat.strata.x > 0.0 && surfaceMat.strata.y > 0.0) {
          let wCliff = select(0.0, wA, iA == 2u) + select(0.0, wB, iB == 2u);
          let wSlope = select(0.0, wA, iA == 1u) + select(0.0, wB, iB == 1u);
          let rockExposure = clamp(wCliff + wSlope * 0.45 + 0.15 * smoothstep(0.05, 0.25, slope), 0.0, 1.0);
          if (rockExposure > 0.001) {
            let strataFade = 1.0 - smoothstep(1800.0, 6000.0, d) * 0.45;
            let strataMod = surfaceStrataTint(
              detailPosM.xy,
              detailPosM.z,
              surfaceMat.strata.x * rockExposure * strataFade,
              surfaceMat.strata.y,
              surfaceMat.strataColorA.rgb,
              surfaceMat.strataColorB.rgb,
            );
            albedo = clamp(albedo * strataMod, sm_v3(0.0), sm_v3(1.5));
          }
        }
      } else {
      // Single unified dominant triplanar dispatch avoids 4x duplicated call-site VGPR bloat and Z-double-sampling.
      let domCutoff = maxTop - 1e-6;
      let doTri = TER_HAS_FINE && TER_HAS_TRIPLANAR && triFactor > 0.004 && maxTop >= 0.18;
      var domSlot: u32 = 4u;
      var domId: u32 = flatLayerId;
      var domW: f32 = 0.0;
      if (doTri) {
        if (sampleW.x >= domCutoff) {
          domSlot = 0u;
          domId = flatLayerId;
          domW = sampleW.x;
        } else if (sampleW.y >= domCutoff) {
          domSlot = 1u;
          domId = surfaceMat.layerIds.y;
          domW = sampleW.y;
        } else if (sampleW.z >= domCutoff) {
          domSlot = 2u;
          domId = cliffLayerId;
          domW = sampleW.z;
        } else if (TER_HAS_WET && sampleW.w >= domCutoff) {
          domSlot = 3u;
          domId = surfaceMat.layerIds.w;
          domW = sampleW.w;
        }
      }
      var s0: SurfaceTap;
      var s1: SurfaceTap;
      var s2: SurfaceTap;
      var s3: SurfaceTap;
      if (domSlot != 0u) {
        s0 = surfaceSamplePlanarTap(flatLayerId, flatDetailPos, posDx, posDy, macroN, fineFade, macroFade, macroBlend, sampleW.x);
      }
      if (domSlot != 1u) {
        s1 = surfaceSamplePlanarTap(surfaceMat.layerIds.y, detailPosM, posDx, posDy, macroN, fineFade, macroFade, macroBlend, sampleW.y);
      }
      if (domSlot != 2u) {
        s2 = surfaceSamplePlanarTap(cliffLayerId, detailPosM, posDx, posDy, macroN, fineFade, macroFade, macroBlend, sampleW.z);
      }
      if (TER_HAS_WET && domSlot != 3u) {
        s3 = surfaceSamplePlanarTap(surfaceMat.layerIds.w, detailPosM, posDx, posDy, macroN, fineFade, macroFade, macroBlend, sampleW.w);
      } else if (!TER_HAS_WET) {
        s3.normal = macroH;
        s3.height = sm_f(0.5);
        s3.roughness = sm_f(0.5);
      }
      if (domSlot < 4u) {
        let domTap = surfaceSampleLayer(domId, detailPosM, posDx, posDy, macroN, triWeights, triFactor, fineFade, macroFade, macroBlend, domW);
        if (domSlot == 0u) {
          s0 = domTap;
        } else if (domSlot == 1u) {
          s1 = domTap;
        } else if (domSlot == 2u) {
          s2 = domTap;
        } else {
          s3 = domTap;
        }
      }

      let rawW = surfaceHeightBlend(
        baseW,
        vec4<f32>(f32(s0.height), f32(s1.height), f32(s2.height), f32(s3.height)),
        surfaceMat.strata.z,
      );
      let w = mix(baseW, rawW, detailVis);
      let wH = sm_v4(w);

      let st0 = surfaceMat.layerStats[min(flatLayerId, 31u)];
      let st1 = surfaceMat.layerStats[min(surfaceMat.layerIds.y, 31u)];
      let st2 = surfaceMat.layerStats[min(cliffLayerId, 31u)];
      let st3 = surfaceMat.layerStats[min(surfaceMat.layerIds.w, 31u)];

      // Tactile ambient-cavity shading driven by each layer's zero-mean micro-height relief.
      // Soft meadow/grass cover uses gentle organic micro-relief so 1.5 m cushion-moss scans do
      // not read as repeating leopard-spot stipple, while sand, scree, and rock retain crisp 2.0-2.75x contrast.
      let cavFlat = select(2.0, 0.92, isOrganicMeadow) * detailVis;
      let cavFlatH = sm_f(cavFlat);
      let cavRockH = sm_f(2.75 * detailVis);
      let c0 = clamp(
        sm_f(1.0) + (s0.height - sm_f(st0.y)) * cavFlatH,
        sm_f(select(0.56, 0.84, isOrganicMeadow)),
        sm_f(select(1.32, 1.15, isOrganicMeadow)),
      );
      let c1 = clamp(sm_f(1.0) + (s1.height - sm_f(st1.y)) * cavRockH, sm_f(0.46), sm_f(1.36));
      let c2 = clamp(sm_f(1.0) + (s2.height - sm_f(st2.y)) * cavRockH, sm_f(0.44), sm_f(1.38));
      let c3 = clamp(sm_f(1.0) + (s3.height - sm_f(st3.y)) * cavFlatH, sm_f(0.56), sm_f(1.30));

      let safeBaseH = sm_v3(safeBase);
      let col0 = mix(safeBaseH, sm_v3(surfaceMat.layerTint0.rgb), sm_f(flatTintBlend)) * c0;
      let col1 = mix(safeBaseH, sm_v3(surfaceMat.layerTint1.rgb), sm_f(tintBlend)) * c1;
      let col2 = mix(safeBaseH, sm_v3(surfaceMat.layerTint2.rgb), sm_f(cliffTintBlend)) * c2;
      let col3 = mix(safeBaseH, sm_v3(surfaceMat.layerTint3.rgb), sm_f(tintBlend)) * c3;

      albedo = col0 * wH.x + col1 * wH.y + col2 * wH.z + col3 * wH.w;
      // Calibrate each colour-free scanned roughness map around the province slot's target roughness.
      let roughBoostH = sm_f(2.2 * detailVis);
      let baseR0 = select(select(surfaceMat.layerTint0.a, 0.90, sandOverride), 0.35, foundationOverride);
      let baseR2 = select(surfaceMat.layerTint2.a, 0.35, foundationOverride);
      let r0 = clamp(sm_f(baseR0) + (s0.roughness - sm_f(st0.z)) * roughBoostH, sm_f(0.06), sm_f(0.98));
      let r1 = clamp(sm_f(surfaceMat.layerTint1.a) + (s1.roughness - sm_f(st1.z)) * roughBoostH, sm_f(0.06), sm_f(0.98));
      let r2 = clamp(sm_f(baseR2) + (s2.roughness - sm_f(st2.z)) * roughBoostH, sm_f(0.06), sm_f(0.98));
      let r3 = clamp(sm_f(surfaceMat.layerTint3.a) + (s3.roughness - sm_f(st3.z)) * roughBoostH, sm_f(0.06), sm_f(0.98));
      roughness = r0 * wH.x + r1 * wH.y + r2 * wH.z + r3 * wH.w;
      localN = surfaceSafeNormalizeH(
        s0.normal * wH.x + s1.normal * wH.y + s2.normal * wH.z + s3.normal * wH.w,
        macroH,
      );

      // Multi-scale organic meadow/ground patch variation across 0..145 m (zero extra texture taps):
      // breaks flat expanses into natural warm-sunlit vs cool-damp botanical patches and subtle rolls.
      if (nearPatchVis > 0.005) {
        let patchTone = (nearPatchA.x - sm_f(0.5)) * sm_f(0.16) + (nearPatchB.x - sm_f(0.5)) * sm_f(0.22);
        let patchWeight = sm_f(nearPatchVis * (0.45 + 0.55 * w.x));
        let meadowHueShift = sm_v3(0.022, 0.012, -0.014) * ((nearPatchB.x - sm_f(0.5)) * sm_f(select(0.25, 1.0, isOrganicMeadow)) * patchWeight);
        albedo = clamp(albedo * (sm_f(1.0) + patchTone * patchWeight) + meadowHueShift, sm_v3(0.0), sm_v3(1.5));
        roughness = clamp(roughness + (nearPatchA.x - sm_f(0.5)) * (sm_f(0.10) * patchWeight), sm_f(0.06), sm_f(0.98));
        let rollSlope = (nearPatchA.yz * sm_f(0.042) + nearPatchB.yz * sm_f(0.032)) * patchWeight;
        localN = surfaceSafeNormalizeH(
          sm_v3(localN.x - rollSlope.x, localN.y - rollSlope.y, localN.z),
          macroH,
        );
      }

      // Sedimentary strata bands read strongest on exposed layered cliffs and gently across slopes.
      if (TER_HAS_STRATA && surfaceMat.strata.x > 0.0 && surfaceMat.strata.y > 0.0) {
        let rockExposure = clamp(w.z + w.y * 0.45 + 0.15 * smoothstep(0.05, 0.25, slope), 0.0, 1.0);
        if (rockExposure > 0.001) {
          let strataFade = 1.0 - smoothstep(1800.0, 6000.0, d) * 0.45;
          let strataMod = surfaceStrataTint(
            detailPosM.xy,
            detailPosM.z,
            surfaceMat.strata.x * rockExposure * strataFade,
            surfaceMat.strata.y,
            surfaceMat.strataColorA.rgb,
            surfaceMat.strataColorB.rgb,
          );
          albedo = clamp(albedo * strataMod, sm_v3(0.0), sm_v3(1.5));
        }
      }
      }
    }

    // Zero-extra-tap analytical macro geological weathering & crag breakup across mid/far ranges
    // (100 m - 24 km) so mountain massifs and headlands retain crisp relief when flying high.
    if (d > 70.0 && d < 24000.0) {
      let geoIn = smoothstep(70.0, 260.0, d);
      let geoOut = 1.0 - smoothstep(10000.0, 24000.0, d);
      let geoVis = geoIn * geoOut;
      if (geoVis > 0.005) {
        let rockness = clamp(baseW.z + baseW.y * 0.55 + smoothstep(0.06, 0.24, slope) * 0.45, 0.0, 1.0);
        let tonalAmp = sm_f(mix(0.48, 1.0, rockness) * geoVis);
        let gFarPos = vec2<f32>(detailPosM.x * 0.0078125 + detailPosM.z * 0.015625, detailPosM.y * 0.0078125 - detailPosM.z * 0.011);
        if (d < 16000.0) {
          let midGradFade = 1.0 - smoothstep(1600.0, 6000.0, d);
          var gMidX = sm_f(0.0);
          var gMidGrad = sm_v2(0.0, 0.0);
          if (hasMidNoise) {
            gMidX = nearPatchB.x;
            gMidGrad = nearPatchB.yz;
          } else if (midGradFade > 0.001) {
            let gMid = surfaceNoiseGradH(detailPosM.xy * 0.03125, 127); // ~32 m rock buttresses (4096 m exact wrap)
            gMidX = gMid.x;
            gMidGrad = gMid.yz;
          } else {
            gMidX = surfaceNoiseValH(detailPosM.xy * 0.03125, 127);
          }
          let gFar = surfaceNoiseGradH(gFarPos, 31); // ~128 m massif weathering & elevation-coupled fracture bands
          let gMassif = surfaceNoiseGradH(detailPosM.xy * 0.00390625, 15); // ~256 m valley/ridge relief
          cachedMassifVal = gMassif.x;
          hasMassifVal = true;
          let tonalDelta = (gMidX - sm_f(0.5)) * sm_f(0.28) + (gFar.x - sm_f(0.5)) * sm_f(0.36) + (gMassif.x - sm_f(0.5)) * sm_f(0.26);
          albedo = clamp(albedo * (sm_f(1.0) + tonalDelta * tonalAmp), sm_v3(0.0), sm_v3(1.5));
          let cragSlope =
            (gMidGrad * sm_f(0.14 * midGradFade) +
              gFar.yz * sm_f(0.13) +
              gMassif.yz * sm_f(0.09)) *
            sm_f(mix(0.38, 1.0, rockness) * geoVis * (1.0 - smoothstep(3500.0, 16000.0, d)));
          localN = surfaceSafeNormalizeH(
            sm_v3(localN.x - cragSlope.x, localN.y - cragSlope.y, localN.z),
            macroH,
          );
        } else {
          let gMidX = surfaceNoiseValH(detailPosM.xy * 0.03125, 127);
          let gFarX = surfaceNoiseValH(gFarPos, 31);
          let gMassifX = surfaceNoiseValH(detailPosM.xy * 0.00390625, 15);
          cachedMassifVal = gMassifX;
          hasMassifVal = true;
          let tonalDelta = (gMidX - sm_f(0.5)) * sm_f(0.28) + (gFarX - sm_f(0.5)) * sm_f(0.36) + (gMassifX - sm_f(0.5)) * sm_f(0.26);
          albedo = clamp(albedo * (sm_f(1.0) + tonalDelta * tonalAmp), sm_v3(0.0), sm_v3(1.5));
        }
      }
    }

    // Talus/scree foothill gravel transition (slope in [0.30, 0.50]) & steep cliff strata/crevices (slope > 0.42).
    if (TER_HAS_GEOLOGY && slope > 0.30 && d < 4800.0 && materialId != 0u && snowMask < 0.95) {
      if (slope < 0.50 && d < 1200.0) {
        let talusRes = applyTalusScreeTransitionCore(
          detailPosM,
          macroN,
          albedo,
          roughness,
          localN,
          slope,
          materialId,
          snowMask,
          d,
          hasApronNoise,
          nearPatchA,
        );
        albedo = talusRes.albedo;
        roughness = talusRes.roughness;
        localN = talusRes.localNormal;
      }
      if (slope > 0.42) {
        let cliffRes = applyCliffGeology(
          detailPosM,
          macroN,
          albedo,
          roughness,
          localN,
          slope,
          materialId,
          snowMask,
          d,
        );
        albedo = cliffRes.albedo;
        roughness = cliffRes.roughness;
        localN = cliffRes.localNormal;
      }
    }

    // Seasonal dry-grass straw tint (#5210): tints flat/rolling grassland (`materialId == 2u`)
    // toward luma-matched straw by `frame.season.w`; skipped at neutral (`dry == 0`).
    albedo = surfaceApplyDryGrass(albedo, slope, materialId);

    // Province-canopy-matched macro forest continuity (> 260 m) for flying & vista draw distance.
    if (TER_HAS_CANOPY && materialId == 2u && d > 260.0 && d < 26000.0 && slope < 0.38 && snowMask < 0.95) {
      let canopyRes = applyFarForestCanopyCore(
        detailPosM,
        macroN,
        albedo,
        roughness,
        localN,
        slope,
        materialId,
        snowMask,
        d,
        hasMassifVal,
        cachedMassifVal,
      );
      albedo = canopyRes.albedo;
      roughness = canopyRes.roughness;
      localN = canopyRes.localNormal;
    }
  }

  // Optional frost / snow cap blend on `materialId == 4u` or high elevations above `snowLineM`.
  // Snow `flatBias` tapers to zero on steep cliffs where triplanar activates, so a planar tap
  // preserves visual fidelity while eliminating a duplicate 3-axis triplanar expansion (~9 texture taps) from VGPR budget (#5834).
  if (TER_HAS_SNOW && snowMask > 0.005) {
    let snowId = u32(clamp(surfaceMat.snowColor.a, 0.0, 31.0));
    let snowSt = surfaceMat.layerStats[snowId];
    let sSnow = surfaceSamplePlanarTap(
      snowId,
      detailPosM,
      posDx,
      posDy,
      macroN,
      fineFade,
      macroFade,
      macroBlend,
      snowSampleW,
    );
    let snowCav = clamp(sm_f(1.0) + (sSnow.height - sm_f(snowSt.y)) * sm_f(0.35 * detailVis), sm_f(0.85), sm_f(1.15));
    let rawSnowAlb = mix(sm_v3(safeBase), sm_v3(surfaceMat.snowColor.rgb), sm_f(tintBlend)) * snowCav;
    let rawSnowR = clamp(sm_f(surfaceMat.strataColorA.a) + (sSnow.roughness - sm_f(snowSt.z)) * sm_f(detailVis), sm_f(0.08), sm_f(0.96));
    var snowAlb = rawSnowAlb;
    var snowR = rawSnowR;
    var snowN = sSnow.normal;
    if (d < 5500.0 && slope < 0.62) {
      let sastrugi = applyAlpineSnowSastrugi(
        detailPosM,
        macroN,
        rawSnowAlb,
        rawSnowR,
        sSnow.normal,
        slope,
        d,
      );
      snowAlb = sastrugi.albedo;
      snowR = sastrugi.roughness;
      snowN = sastrugi.localNormal;
    }
    let snowMaskH = sm_f(snowMask);
    if (snowFull) {
      albedo = snowAlb;
      roughness = snowR;
      localN = snowN;
    } else {
      albedo = mix(albedo, snowAlb, snowMaskH);
      roughness = mix(roughness, snowR, snowMaskH);
      localN = surfaceSafeNormalizeH(mix(localN, snowN, snowMaskH), macroH);
    }
  }

  var finalAlbedo = vec3<f32>(albedo);
  var finalRough = clamp(f32(roughness), 0.04, 1.0);
  var finalLocalN = vec3<f32>(localN);
  if (enabledMix < 0.999) {
    let enabledMixH = sm_f(enabledMix);
    finalAlbedo = vec3<f32>(mix(sm_v3(safeBase), albedo, enabledMixH));
    finalRough = clamp(mix(baseRoughness, f32(roughness), enabledMix), 0.04, 1.0);
    finalLocalN = vec3<f32>(surfaceSafeNormalizeH(mix(macroH, localN, enabledMixH), macroH));
  }
  // finalLocalN is already normalized above; inline cylinder rotation avoids a redundant normalize.
  let worldN = vec3<f32>(
    finalLocalN.x * cylCosSin.x - finalLocalN.z * cylCosSin.y,
    finalLocalN.y,
    finalLocalN.x * cylCosSin.y + finalLocalN.z * cylCosSin.x,
  );

  var out: SurfaceMaterialResult;
  out.albedo = finalAlbedo;
  out.normal = worldN;
  out.localNormal = finalLocalN;
  out.roughness = finalRough;
  out.normalRoughness = select(
    vec4<f32>(0.0),
    vec4<f32>(surfaceOctEncode(worldN), finalRough, flagByte),
    TER_HAS_NORMAL_ROUGHNESS,
  );
  return out;
}

// Single-scale planar fine tap for the lightweight prepass normalRoughness path.
fn surfaceSampleFineNormalPlanar(
  layerId: u32,
  detailXY: vec2<f32>,
  dxXY: vec2<f32>,
  dyXY: vec2<f32>,
  macroN: vec3<f32>,
  fineFade: f32,
  activeWeight: f32,
) -> sm_v3 {
  let clampedId = min(layerId, 31u);
  let st = surfaceMat.layerStats[clampedId];
  let invTile = st.x;
  let resident = st.w;
  let macroH = sm_v3(macroN);

  if (activeWeight <= 0.03 || resident < 0.5 || fineFade <= 0.005) {
    return macroH;
  }

  let lIdx = i32(clampedId);
  let uv = detailXY * invTile;
  let duvDx = dxXY * invTile;
  let duvDy = dyXY * invTile;
  // Prepass omits height/roughness texture fetches: GTAO/contact only consume .rg/.a,
  // and SSR skips terrain (flagByte <= 2/255 <= 0.01) (#736).
  let nRg = textureSampleGrad(surfaceNormalTex, surfaceSampler, uv, lIdx, duvDx, duvDy).rg;
  let tN = sm_v3(surfaceDecodeNormal(nRg, 1.35 * fineFade));
  let nZ = sm_v3(tN.x + macroH.x, tN.y + macroH.y, abs(tN.z) * macroH.z);
  return surfaceSafeNormalizeH(nZ, macroH);
}

// Lightweight prepass normalRoughness evaluator (#794): omits discarded albedo/cavity/strata,
// returns analytical macro normal + slot roughness with zero texture fetches beyond fine detail
// range (`surfaceMat.distances.y`, past GTAO 220 m and contact-shadow 40 m ranges), and uses
// at most 2 fine planar layers inside close range.
fn evaluateTerrainSurfacePrepassGrad(
  detailPosM: vec3<f32>,
  posDx: vec3<f32>,
  posDy: vec3<f32>,
  macroNormal: vec3<f32>,
  baseRoughness: f32,
  moisture: f32,
  materialId: u32,
  distM: f32,
  cylCosSin: vec2<f32>,
) -> vec4<f32> {
  let macroN = surfaceSafeNormalize(macroNormal, vec3<f32>(0.0, 0.0, 1.0));
  let macroH = sm_v3(macroN);
  let cylC = sm_f(cylCosSin.x);
  let cylS = sm_f(cylCosSin.y);
  let isWater = materialId == 0u;
  let flagByte = select(1.0 / 255.0, 2.0 / 255.0, isWater);
  let enabledMix = clamp(surfaceMat.flags.x, 0.0, 1.0);
  if (enabledMix <= 0.0 || isWater) {
    let worldNH = surfaceRotateToWorldH(macroH, cylC, cylS);
    let rClamp = clamp(baseRoughness, 0.04, 1.0);
    return vec4<f32>(vec2<f32>(surfaceOctEncodeH(worldNH)), rClamp, flagByte);
  }

  let slope = clamp(1.0 - clamp(macroN.z, 0.0, 1.0), 0.0, 1.0);
  let d = max(distM, 0.0);
  // Prepass fine normal/roughness serves GTAO (< 220 m) and contact shadows (< 40 m) (#794, #1579).
  let fineFade = 1.0 - surfaceSmooth(surfaceMat.distances.x, min(surfaceMat.distances.y, 220.0), d);
  let snowMask = select(0.0, surfaceSnowFactor(detailPosM.z, slope, materialId, surfaceMat.strata.w), TER_HAS_SNOW);
  let snowFull = TER_HAS_SNOW && snowMask >= 0.995;

  // Beyond fine detail fade (240 m): zero texture fetches, analytical roughness + macro normal.
  if (fineFade <= 0.005) {
    var roughness: sm_f;
    if (snowFull) {
      roughness = clamp(sm_f(surfaceMat.strataColorA.a), sm_f(0.08), sm_f(0.96));
    } else {
      let bw = sm_v4(surfaceLayerWeights(slope, detailPosM.z, moisture, materialId, surfaceMat.flags.y));
      roughness =
        clamp(sm_f(surfaceMat.layerTint0.a), sm_f(0.06), sm_f(0.98)) * bw.x +
        clamp(sm_f(surfaceMat.layerTint1.a), sm_f(0.06), sm_f(0.98)) * bw.y +
        clamp(sm_f(surfaceMat.layerTint2.a), sm_f(0.06), sm_f(0.98)) * bw.z +
        clamp(sm_f(surfaceMat.layerTint3.a), sm_f(0.06), sm_f(0.98)) * bw.w;
      if (TER_HAS_SNOW && snowMask > 0.005) {
        roughness = mix(roughness, clamp(sm_f(surfaceMat.strataColorA.a), sm_f(0.08), sm_f(0.96)), sm_f(snowMask));
      }
    }
    let finalRough = clamp(mix(baseRoughness, f32(roughness), enabledMix), 0.04, 1.0);
    let worldNH = surfaceRotateToWorldH(macroH, cylC, cylS);
    return vec4<f32>(vec2<f32>(surfaceOctEncodeH(worldNH)), finalRough, flagByte);
  }

  let prepassMaxLayers = min(surfaceMat.flags.y, 2.0);
  var roughness = sm_f(clamp(baseRoughness, 0.04, 1.0));
  var localN = macroH;

  if (!snowFull) {
    let baseW = surfaceLayerWeights(slope, detailPosM.z, moisture, materialId, prepassMaxLayers);
    let sampleW = baseW * (1.0 - snowMask);
    // prepassMaxLayers <= 2 guarantees at most two base slots are active; pick top-2 unrolled.
    var iA = 0u;
    var vA = sampleW.x;
    var iB = 1u;
    var vB = sampleW.y;
    if (vB > vA) {
      iA = 1u;
      iB = 0u;
      vA = sampleW.y;
      vB = sampleW.x;
    }
    if (sampleW.z > vA) {
      iB = iA;
      vB = vA;
      iA = 2u;
      vA = sampleW.z;
    } else if (sampleW.z > vB) {
      iB = 2u;
      vB = sampleW.z;
    }
    if (TER_HAS_WET) {
      if (sampleW.w > vA) {
        iB = iA;
        vB = vA;
        iA = 3u;
        vA = sampleW.w;
      } else if (sampleW.w > vB) {
        iB = 3u;
        vB = sampleW.w;
      }
    }
    let preFoundation = materialId == 5u && surfaceMat.layerStats[13].w > 0.5;
    let preFlatId = select(surfaceMat.layerIds.x, 13u, preFoundation);
    let preCliffId = select(surfaceMat.layerIds.z, 13u, preFoundation);
    let idA = select(
      select(select(preFlatId, surfaceMat.layerIds.y, iA == 1u), preCliffId, iA == 2u),
      surfaceMat.layerIds.w,
      iA == 3u,
    );
    let idB = select(
      select(select(preFlatId, surfaceMat.layerIds.y, iB == 1u), preCliffId, iB == 2u),
      surfaceMat.layerIds.w,
      iB == 3u,
    );
    let tapNA = surfaceSampleFineNormalPlanar(idA, detailPosM.xy, posDx.xy, posDy.xy, macroN, fineFade, vA);
    let tapNB = surfaceSampleFineNormalPlanar(idB, detailPosM.xy, posDx.xy, posDy.xy, macroN, fineFade, vB);

    let bA = select(select(select(baseW.x, baseW.y, iA == 1u), baseW.z, iA == 2u), baseW.w, iA == 3u);
    let bB = select(select(select(baseW.x, baseW.y, iB == 1u), baseW.z, iB == 2u), baseW.w, iB == 3u);
    let wSum = max(bA + bB, 1e-4);
    let wA = sm_f(bA / wSum);
    let wB = sm_f(bB / wSum);
    let tA = select(
      select(select(surfaceMat.layerTint0.a, surfaceMat.layerTint1.a, iA == 1u), surfaceMat.layerTint2.a, iA == 2u),
      surfaceMat.layerTint3.a,
      iA == 3u,
    );
    let tB = select(
      select(select(surfaceMat.layerTint0.a, surfaceMat.layerTint1.a, iB == 1u), surfaceMat.layerTint2.a, iB == 2u),
      surfaceMat.layerTint3.a,
      iB == 3u,
    );
    roughness = clamp(sm_f(tA), sm_f(0.06), sm_f(0.98)) * wA + clamp(sm_f(tB), sm_f(0.06), sm_f(0.98)) * wB;
    localN = surfaceSafeNormalizeH(tapNA * wA + tapNB * wB, macroH);
  }

  if (TER_HAS_SNOW && snowMask > 0.005) {
    let snowId = u32(clamp(surfaceMat.snowColor.a, 0.0, 31.0));
    let snowN = surfaceSampleFineNormalPlanar(
      snowId,
      detailPosM.xy,
      posDx.xy,
      posDy.xy,
      macroN,
      fineFade,
      snowMask,
    );
    let snowR = clamp(sm_f(surfaceMat.strataColorA.a), sm_f(0.08), sm_f(0.96));
    let smH = sm_f(snowMask);
    if (snowFull) {
      roughness = snowR;
      localN = snowN;
    } else {
      roughness = mix(roughness, snowR, smH);
      localN = surfaceSafeNormalizeH(mix(localN, snowN, smH), macroH);
    }
  }

  let finalRough = clamp(mix(baseRoughness, f32(roughness), enabledMix), 0.04, 1.0);
  let finalLocalN = surfaceSafeNormalizeH(mix(macroH, localN, sm_f(enabledMix)), macroH);
  // finalLocalN is already normalized above; rotate and octEncode in sm_v3/sm_f (f16 on Metal 3).
  let worldNH = surfaceRotateToWorldH(finalLocalN, cylC, cylS);
  return vec4<f32>(vec2<f32>(surfaceOctEncodeH(worldNH)), finalRough, flagByte);
}

// Convenience single-call fragment entry point for `terrain.wgsl`.
// MUST be called from uniform fragment control flow (captures `dpdx`/`dpdy` on `detailPosM`).
fn evaluateTerrainSurface(
  detailPosM: vec3<f32>,
  macroNormal: vec3<f32>,
  baseAlbedo: vec3<f32>,
  baseRoughness: f32,
  moisture: f32,
  materialId: u32,
  distM: f32,
  cylCosSin: vec2<f32>,
) -> SurfaceMaterialResult {
  let posDx = dpdx(detailPosM);
  let posDy = dpdy(detailPosM);
  return evaluateTerrainSurfaceGrad(
    detailPosM,
    posDx,
    posDy,
    macroNormal,
    baseAlbedo,
    baseRoughness,
    moisture,
    materialId,
    distM,
    cylCosSin,
  );
}
