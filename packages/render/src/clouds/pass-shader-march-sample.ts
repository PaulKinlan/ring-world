// Raymarch WGSL prelude: bindings, atmosphere tables, jitter/projection, and shape/weather density samplers.
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import hifiAtmosCommonWgsl from '../atmosphere-hifi/common.wgsl?raw';
import { HIFI_SKYLIGHT_WGSL } from '../atmosphere-hifi/skylight.ts';
import { SKY_ATMOS_WGSL } from '../sky/atmosphere.ts';
import { CLOUD_HDR_CAP, CLOUD_PASS_UNIFORMS_WGSL } from './pass-shared.ts';
import { CLOUD_MATH_WGSL } from './wgsl-common.ts';

/** Composes the pre-loop WGSL header, bindings, atmosphere helpers, and cloud density samplers. */
export function buildCloudMarchPreludeWgsl(useF16: boolean): string {
  const f16Header = useF16
    ? `enable f16;\nalias cf16 = f16;\nalias cvec3 = vec3<f16>;`
    : `alias cf16 = f32;\nalias cvec3 = vec3<f32>;`;
  return /* wgsl */ `
${f16Header}
${FRAME_UNIFORMS_WGSL}
${SKY_ATMOS_WGSL}
${hifiAtmosCommonWgsl}
${HIFI_SKYLIGHT_WGSL}
${CLOUD_MATH_WGSL}
${CLOUD_PASS_UNIFORMS_WGSL}

const CLOUD_HDR_CAP: f32 = ${CLOUD_HDR_CAP};

override CLOUD_STEPS: i32 = 32;
override CLOUD_LIGHT_STEPS: i32 = 3;
override CLOUD_DETAIL_LIGHT_STEPS: i32 = 1;
override CLOUD_MAX_EMPTY_STRIDE: i32 = 2;
override CLOUD_USE_SUN: bool = true;
override CLOUD_USE_DETAIL: bool = true;
override CLOUD_USE_FAR_DISSOLVE: bool = true;

fn clampCloudHdr(rgb: vec3<f32>) -> vec3<f32> {
  // Ordered comparison strips NaN and negative radiance even under Apple Metal 3 fast-math,
  // and keeping the division in f32 avoids f16 +Inf * 0 = NaN black squares.
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let clean = min(nonNeg, vec3<f32>(1e20));
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(
    1.0,
    CLOUD_HDR_CAP / max(peak, 1e-4),
    peak > CLOUD_HDR_CAP,
  );
  return clean * scale;
}

fn cloudRiseH(hfH: cf16) -> cf16 {
  let r = min(hfH * cf16(1.0 / 0.12), cf16(1.0));
  return r * r * (cf16(3.0) - cf16(2.0) * r);
}

// Power-free forward-scatter silver-lining crest highlight along thin, sunlit upper cloud rims.
// Peaks toward the star (mu -> 1) where light transmittance is high and drops smoothly to 0 away
// from the star, deep inside shadowed cloud cores, or at night.
fn cloudSilverLining(mu: f32, hf: f32, edgeDensity: f32, lightTr: f32) -> cf16 {
  let fwd = cf16(smoothstep(0.62, 0.985, mu));
  let fwd2 = fwd * fwd;
  let fwdLobe = fwd2 * fwd2;
  let crest = cf16(0.35) + cf16(0.65) * cf16(smoothstep(0.22, 0.92, hf));
  let rim = cf16(smoothstep(0.02, 0.28, edgeDensity)) * (cf16(1.0) - cf16(smoothstep(0.32, 0.92, edgeDensity)));
  return fwdLobe * crest * rim * cf16(lightTr) * cf16(0.42);
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cu: CloudPassUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var shapeTex: texture_3d<f32>;
@group(0) @binding(4) var detailTex: texture_3d<f32>;
@group(0) @binding(5) var weatherTex: texture_2d<f32>;
@group(0) @binding(6) var repeatSampler: sampler;
@group(0) @binding(7) var clampSampler: sampler;
@group(0) @binding(8) var outColor: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var outDepth: texture_storage_2d<rgba16float, write>;

@group(1) @binding(0) var<uniform> hifiU: HifiAtmosUniforms;
@group(1) @binding(1) var<uniform> hifiSkyLight: SkyLightUniforms;
@group(1) @binding(2) var hifiTransTex: texture_2d<f32>;
@group(1) @binding(3) var hifiSkyViewTex: texture_2d<f32>;
@group(1) @binding(4) var hifiFroxelTex: texture_3d<f32>;
@group(1) @binding(5) var hifiLutSampler: sampler;

// Matches hifiEvalNearAerial in atmosphere-hifi/apply.wgsl so clouds insert cleanly into
// HifiSkyPass / AtmosphereHifiApplyPass radiance without double-hazing.
fn hifiCloudNearAerial(screenUv: vec2<f32>, dir: vec3<f32>, dNearM: f32) -> SkyAtmosResult {
  if (hifiU.flags.y > 0.5 || dNearM <= 0.0 || hifiU.slab0.x <= 0.0) {
    return SkyAtmosResult(1.0, vec3<f32>(0.0));
  }
  let maxDist = max(hifiU.slab1.w, 1.0);
  let slices = max(hifiU.ground.w, 1.0);
  let wNorm = sqrt(clamp(dNearM / maxDist, 0.0, 1.0));
  let zUv = (0.5 + wNorm * (slices - 1.0)) / slices;
  let froxel = textureSampleLevel(
    hifiFroxelTex,
    hifiLutSampler,
    vec3<f32>(clamp(screenUv, vec2<f32>(0.0), vec2<f32>(1.0)), zUv),
    0.0,
  );
  var scat = froxel.rgb;
  var tr = froxel.a;
  if (dNearM > maxDist) {
    let tail = smoothstep(maxDist, maxDist * 1.45, dNearM);
    let sv = hifiSampleSkyView(hifiSkyViewTex, hifiLutSampler, dir);
    let fullDist = hifiLutSlabDist(hifiU.cam0.w, dir.z, hifiU.slab0.x);
    var svScat = sv.rgb;
    var svTr = sv.a;
    if (fullDist > 1.0 && dNearM < fullDist * 0.995) {
      let frac = clamp(dNearM / fullDist, 0.0, 1.0);
      svTr = exp2(log2(max(sv.a, 1e-4)) * frac);
      svScat = sv.rgb * select(frac, (1.0 - svTr) / (1.0 - sv.a), sv.a < 0.99);
    }
    scat = mix(scat, svScat, tail);
    tr = mix(tr, svTr, tail);
  }
  return SkyAtmosResult(clamp(tr, 0.0, 1.0), max(scat, vec3<f32>(0.0)));
}

// Interleaved gradient noise + golden-ratio frame sequence (low-discrepancy blue-like offset).
fn cloudStepJitter(px: vec2<u32>, frameSlot: f32) -> f32 {
  let p = vec2<f32>(px) + vec2<f32>(frameSlot * 5.588238, frameSlot * 5.588238);
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

fn unjitteredNearRay(uv: vec2<f32>) -> vec3<f32> {
  // frame.viewProj embeds clip.xy += frame.jitter.xy * clip.w, so sampling frame.invViewProj
  // at ndc + frame.jitter.xy recovers the exact unjittered camera-relative ray for uv.
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) + frame.jitter.xy;
  let clip1 = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  if (abs(clip1.w) <= 1e-6) {
    return vec3<f32>(0.0, 0.0, 1.0);
  }
  return clip1.xyz / clip1.w;
}

// Fast parabolic ring height inside CLOUD_MAX_DISTANCE_M (<= 3 m error even at R = 1e6 m).
fn fastHeightAboveFloor(px: f32, pz: f32, h0: f32, invTwoR: f32) -> f32 {
  return h0 + pz - (px * px) * invTwoR;
}

fn sampleDensityWithWeather(
  p: vec3<f32>,
  heightM: f32,
  thresholdH: cf16,
  invCovRangeH: cf16,
  covScaleH: cf16,
  invEffThick: f32,
  useDetail: bool,
) -> cf16 {
  let hf = (heightM - cu.layer.x) * invEffThick;
  if (hf <= 0.0 || hf >= 1.0) {
    return cf16(0.0);
  }
  let hfH = cf16(hf);
  let hp = cloudRiseH(hfH) * (cf16(1.0) - smoothstep(cf16(0.35), cf16(1.0), hfH * covScaleH));
  if (hp <= thresholdH) {
    return cf16(0.0);
  }
  let sUv = vec3<f32>(
    p.x * CLOUD_SHAPE_INV_PERIOD + cu.noiseOffset.x,
    p.y * CLOUD_SHAPE_INV_PERIOD + cu.noiseOffset.y,
    heightM * CLOUD_SHAPE_INV_PERIOD,
  );
  let shapeVal = cf16(textureSampleLevel(shapeTex, repeatSampler, sUv, 0.0).x);
  var d = clamp((shapeVal * hp - thresholdH) * invCovRangeH, cf16(0.0), cf16(1.0));
  if (d <= cf16(0.0)) {
    return cf16(0.0);
  }
  if (useDetail) {
    let dUv = vec3<f32>(
      p.x * CLOUD_DETAIL_INV_PERIOD + cu.noiseOffset.z,
      p.y * CLOUD_DETAIL_INV_PERIOD + cu.noiseOffset.w,
      heightM * CLOUD_DETAIL_INV_PERIOD,
    );
    let dn = textureSampleLevel(detailTex, repeatSampler, dUv, 0.0).x;
    d = cf16(cloudErode(f32(d), dn, hf));
  }
  return d;
}

// Coarse-only light-march density sampler (pre-scaled weather UV, cf16 height profile, zero detailTex branching).
fn sampleCoarseLightDensityUv(
  sUvX: f32,
  sUvY: f32,
  lh: f32,
  baseM: f32,
  thresholdH: cf16,
  invCovRangeH: cf16,
  covScaleH: cf16,
  invEffThick: f32,
) -> cf16 {
  let hf = (lh - baseM) * invEffThick;
  if (hf <= 0.0 || hf >= 1.0) {
    return cf16(0.0);
  }
  let hfH = cf16(hf);
  let hp = cloudRiseH(hfH) * (cf16(1.0) - smoothstep(cf16(0.35), cf16(1.0), hfH * covScaleH));
  if (hp <= thresholdH) {
    return cf16(0.0);
  }
  let sUv = vec3<f32>(sUvX, sUvY, lh * CLOUD_SHAPE_INV_PERIOD);
  let shapeVal = cf16(textureSampleLevel(shapeTex, repeatSampler, sUv, 0.0).x);
  return clamp((shapeVal * hp - thresholdH) * invCovRangeH, cf16(0.0), cf16(1.0));
}
`;
}
