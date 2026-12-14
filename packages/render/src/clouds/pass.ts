// Volumetric clouds render pass (PASS_ORDER.clouds = 310; docs/tasks/render-clouds.md).
//
// Pipeline executed per frame (all compute/render passes wrapped automatically by Renderer's
// GpuTimer into `gpu.clouds`):
//   1. Rolling 256x256 2D weather map update around the texel-snapped camera (dirty-tracked).
//   2. Top-down cloud transmittance shadow map (16 slant samples matching `shadowOpticalDepth`),
//      published into `CloudShadowResources.for(device)` for `shadowAt` and haze shafts.
//   3. Quarter-resolution (`QUALITY_TIERS[level].cloudScale = 0.25`) ray march through the
//      curved cylindrical ring cloud shell with spatio-temporal interleaved gradient noise
//      offset, Wrenninge 3-octave multiple scattering, two-lobe Henyey-Greenstein phase,
//      powder term, sky/ground ambient fill, and near-air aerial perspective from
//      `render-atmosphere-hifi` transmittance/SkyLight/froxel tables when attached (with a
//      standalone `SKY_ATMOS_WGSL` fallback when running without `AtmosphereHifiPass`).
//   4. Quarter-resolution ping-pong temporal reprojection rejecting disocclusions via
//      `cloudHistoryValid` (`CLOUD_HISTORY_DEPTH_TOLERANCE = 0.1`, slack `50 m`) plus a
//      depth-aware 3x3 variance clamp to suppress moving-weather ghosting.
//   5. Full-resolution bilateral depth-aware upsample and premultiplied HDR composite into
//      `ctx.colorView` (`src = one`, `dst = src-alpha`). Pixels whose opaque surface lies in
//      front of the cloud shell discard cleanly with zero halo bleed.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  QUALITY_LEVEL_OF,
  QUALITY_TIERS,
  type Quality,
  type QualityLevel,
  type QualityPreset,
  type RenderPassFactory,
  type RingSpec,
  renderTargetExtent,
  type ViewState,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import hifiAtmosCommonWgsl from '../atmosphere-hifi/common.wgsl?raw';
import { HIFI_SKYLIGHT_WGSL } from '../atmosphere-hifi/skylight.ts';
import type { HifiAtmosphereResources } from '../atmosphere-hifi/tiers.ts';
import { HIFI_ATMOS_UNIFORM_BYTES } from '../atmosphere-hifi/uniforms.ts';
import { deviceHasSubgroups } from '../device/subgroups.ts';
import { mat4, viewProjection } from '../frame/camera.ts';
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
  READ_ONLY_DEPTH_STENCIL,
  resolveSharedColorPipeline,
  type SharedColorPass,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import type { UniformInputs } from '../frame/uniforms.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { SKY_ATMOS_WGSL, skyVerticalTau } from '../sky/atmosphere.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { ringAirThicknessM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import {
  CLOUD_SHADOW_MIN_SUN_Z,
  type CloudLayer,
  cloudHorizonRange,
  cloudShadowMatrix,
  fitCloudLayerToRadius,
  STAND_IN_LAYER,
  shellConstantM,
} from './model.ts';
import { CloudNoise, type CloudNoiseOptions, type WeatherUpdateInput } from './noise.ts';
import { type CloudShadowEncodeInput, CloudShadowMap, CloudShadowResources } from './shadowmap.ts';
import {
  CLOUD_MATH_WGSL,
  DEFAULT_WIND_MPS,
  DETAIL_PERIOD_M,
  SHAPE_PERIOD_M,
  weatherSeedFromRing,
  wrapPeriod,
} from './wgsl-common.ts';

/** Feature flag enabling volumetric clouds via `?flags=render-clouds`. */
export const flag = 'render-clouds';

const PASS_UNIFORM_FLOATS = 64; // mat4x4 (16) + 12 * vec4 (48)
const PASS_UNIFORM_BYTES = PASS_UNIFORM_FLOATS * 4; // 256
const HIFI_SKYLIGHT_BYTES = 64; // 4 * vec4<f32>
const TELEPORT_RESET_M = 5_000;
const TIME_JUMP_RESET_S = 10;

/** Hue-preserving linear HDR radiance ceiling for sunlit cloud forward-scatter & silver lining. */
export const CLOUD_HDR_CAP = 6.0;

// Numeric WebGPU bitflag fallbacks so headless Node environments without DOM GPU globals work cleanly.
const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x01;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x02;
const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x04;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
const GPU_BUF_VERTEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x20;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x80;
const GPU_BUF_INDIRECT = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDIRECT : 0x100;
const GPU_TEX_COPY_SRC = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;

const CLOUD_PASS_UNIFORMS_WGSL = /* wgsl */ `
struct CloudPassUniforms {
  fallbackPrevViewProj: mat4x4<f32>,
  // x: baseM, y: topM, z: coverage, w: density
  layer: vec4<f32>,
  // x: h0 (m), y: R (m), z: rc (1 - h0 / R), w: cBaseOverR
  shell0: vec4<f32>,
  // x: cTopOverR, y: verticalTau, z: invAirThicknessM, w: airThicknessM
  shell1: vec4<f32>,
  // xy: weatherCentreRel (cam-rel m), z: invWeatherExtentM, w: typeModStrength
  weather: vec4<f32>,
  // xy: wrapped shapeOffset uv (s, u), zw: wrapped detailOffset uv (s, u)
  noiseOffset: vec4<f32>,
  // x: fullW, y: fullH, z: qW, w: qH
  sizes: vec4<f32>,
  // x: invFullW, y: invFullH, z: invQW, w: invQH
  invSizes: vec4<f32>,
  // xyz: tintRGB, w: invTwoR = 1 / (2 * (R - h0)) for fast parabolic height inside 70 km
  atmosTint: vec4<f32>,
  // x: historyFrames, y: historyReset (1/0), z: useFallbackPrevVp (1/0), w: jitterFrame (0..63)
  temporal: vec4<f32>,
  // x: shadowOverlay (1/0), y: detailStrength (1/0), z: jitterEnabled (1/0), w: minDistBaseM
  controls: vec4<f32>,
  // x: useHifiAtmos (1/0), y: compositeBottomClipY (-1 full screen .. +1 clipped), z: scissorH, w: sparseEnabled
  hifi: vec4<f32>,
  // x: maxDistM (70 km eye-level .. 150 km flying), y: fadeStartM, z: fadeEndM, w: horizonDissolve
  range: vec4<f32>,
};
`;

function buildCloudMarchWgsl(useF16: boolean): string {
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

@compute @workgroup_size(16, 2, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let qW = u32(cu.sizes.z);
  let qH = u32(cu.sizes.w);
  if (gid.x >= qW || gid.y >= qH) {
    return;
  }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) * cu.invSizes.zw;
  let nearRay = unjitteredNearRay(uv);
  let nearLen = length(nearRay);
  let dir = nearRay / max(nearLen, 1e-12);
  let h0 = cu.shell0.x;
  let R = cu.shell0.y;
  let invTwoR = cu.atmosTint.w;
  let maxDistM = max(cu.range.x, 1000.0);
  let fadeStartM = max(cu.range.y, 0.0);
  let fadeEndM = max(cu.range.z, fadeStartM + 1.0);
  let farKm = maxDistM * 0.001;

  // Test the shell intersection before loading full-res depthTex so below-horizon and shell-miss
  // rays skip all 4 depth32float loads cleanly (~35% fewer depth fetches).
  let segFull = cloudShellSegment(
    dir.x,
    dir.z,
    h0,
    cu.layer.x,
    cu.layer.y,
    cu.shell0.w,
    cu.shell1.x,
    cu.shell0.z,
    R,
    maxDistM,
  );
  if (segFull.y <= segFull.x || cu.layer.z <= 0.0 || cu.layer.w <= 0.0) {
    textureStore(outColor, vec2<i32>(gid.xy), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    textureStore(outDepth, vec2<i32>(gid.xy), vec4<f32>(farKm, farKm, 0.0, farKm));
    return;
  }

  let fullW = i32(cu.sizes.x);
  let fullH = i32(cu.sizes.y);
  let depthMax = max(vec2<i32>(textureDimensions(depthTex)) - vec2<i32>(1), vec2<i32>(0));
  let x0 = clamp((i32(gid.x) * fullW) / i32(qW), 0, depthMax.x);
  let x1 = clamp(((i32(gid.x) + 1) * fullW - 1) / i32(qW), 0, depthMax.x);
  let y0 = clamp((i32(gid.y) * fullH) / i32(qH), 0, depthMax.y);
  let y1 = clamp(((i32(gid.y) + 1) * fullH - 1) / i32(qH), 0, depthMax.y);

  // Reversed Z: smallest depth across the quarter-res block is the farthest surface, so sky
  // gaps beside near foreground silhouettes still receive valid marched clouds.
  let d00 = textureLoad(depthTex, vec2<i32>(x0, y0), 0);
  let d10 = textureLoad(depthTex, vec2<i32>(x1, y0), 0);
  let d01 = textureLoad(depthTex, vec2<i32>(x0, y1), 0);
  let d11 = textureLoad(depthTex, vec2<i32>(x1, y1), 0);
  let minDepth = min(min(d00, d10), min(d01, d11));

  let tLimit = select(
    maxDistM,
    min(nearLen / max(minDepth, 1e-30), maxDistM),
    minDepth > 0.0,
  );
  let limKm = tLimit * 0.001;
  let seg = vec2<f32>(segFull.x, min(segFull.y, tLimit));
  if (seg.y <= seg.x) {
    textureStore(outColor, vec2<i32>(gid.xy), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    textureStore(outDepth, vec2<i32>(gid.xy), vec4<f32>(limKm, limKm, 0.0, limKm));
    return;
  }

  let baseM = cu.layer.x;
  let topM = cu.layer.y;
  let thickness = topM - baseM;
  let t0 = seg.x;
  let t1 = seg.y;
  let segLen = t1 - t0;
  // Scale base step conservatively with distance so grazing mid-range clouds (15..40 km) use
  // the hero step budget smoothly instead of slicing into horizontal pancakes (#1207).
  let baseStepM = max(150.0, t0 * 0.016);
  let minSteps = min(CLOUD_STEPS, 20);
  let effectiveSteps = clamp(i32(ceil(segLen / baseStepM)), minSteps, CLOUD_STEPS);
  let dt = segLen / f32(effectiveSteps);
  let jit = select(0.5, cloudStepJitter(gid.xy, cu.temporal.w), cu.controls.z > 0.5);
  let tJit0 = t0 + jit * dt;
  let detailAllowed = CLOUD_USE_DETAIL && cu.controls.y > 0.5;
  // Cap empty-space jump stride physically in metres so distant grazing rays never leap across
  // an isolated cumulus tower (~1.2-2.2 km) in an un-jittered blind gap (#1207).
  let maxCloudEmptyStride = clamp(i32(420.0 / max(dt, 1.0)), 1, min(CLOUD_MAX_EMPTY_STRIDE, 2));
  let maxFastSkipStride = clamp(i32(900.0 / max(dt, 1.0)), 1, CLOUD_MAX_EMPTY_STRIDE);

  let sunLen = length(frame.sunDir.xyz);
  let sunDir = select(vec3<f32>(0.0, 0.0, 1.0), frame.sunDir.xyz / sunLen, sunLen > 1e-6);
  let sunVis = select(0.0, min(frame.sunDir.w, 1.0), frame.sunDir.w >= 0.0);
  let sunColor = min(
    select(vec3<f32>(0.0), frame.sunColor.rgb, frame.sunColor.rgb >= vec3<f32>(0.0)),
    vec3<f32>(1e6),
  );
  let sunElev = sunDir.z;
  let sunDay = smoothstep(-0.04, 0.08, sunElev) * sunVis;
  let useHifi = cu.hifi.x > 0.5;
  let activeSunDay = select(0.0, select(sunDay, smoothstep(-0.05, 0.08, sunElev) * sunVis, useHifi), CLOUD_USE_SUN);
  let skyLight = clamp(smoothstep(-0.12, 0.28, sunElev) * (0.25 + 0.75 * sunVis), 0.0, 1.0);
  let warmth = clamp(1.0 - smoothstep(0.0, 0.34, max(sunElev, 0.0)), 0.0, 1.0) * sunVis;
  let tauV = cu.shell1.y * select(0.0, min(frame.artDials.x, 100.0), frame.artDials.x >= 0.0);
  let mu = dot(dir, sunDir);
  let powderTermBase = smoothstep(0.15, 0.85, mu);
  let tintRGB = cu.atmosTint.xyz;

  // Hoist loop-invariant ambient hemisphere fill; compute direct solar transmittance and 3-octave HG phases only when sun is active.
  var sunRadBase = vec3<f32>(0.0);
  var sunRadTop = vec3<f32>(0.0);
  var skyTop: vec3<f32>;
  var groundBounce: vec3<f32>;
  var ph0: f32 = 0.0;
  var ph1: f32 = 0.0;
  var ph2: f32 = 0.0;
  if (useHifi) {
    let rawSkyTop = mix(hifiSkyLight.up.xyz, hifiSkyLight.side.xyz, 0.62) * 1.15;
    let rawGroundBounce = hifiSkyLight.down.xyz * 0.95;
    skyTop = min(select(vec3<f32>(0.0), rawSkyTop, rawSkyTop >= vec3<f32>(0.0)), vec3<f32>(1e6));
    groundBounce = min(
      select(vec3<f32>(0.0), rawGroundBounce, rawGroundBounce >= vec3<f32>(0.0)),
      vec3<f32>(1e6),
    );
  } else {
    let zenithTint = tintRGB * vec3<f32>(0.78, 0.86, 0.94);
    let horizTint = mix(vec3<f32>(0.72, 0.82, 0.96), tintRGB, 0.25);
    let warmAmb = mix(vec3<f32>(1.0), vec3<f32>(1.18, 0.72, 0.48), warmth * 0.65);
    skyTop = mix(zenithTint, horizTint, 0.48) * sunColor * warmAmb * (skyLight * 1.02);
    groundBounce = mix(vec3<f32>(0.15, 0.19, 0.27), horizTint * 0.30, 0.45) * sunColor * warmAmb * (skyLight * 0.72);
  }
  if (activeSunDay > 1e-4) {
    if (useHifi) {
      let rawStar = hifiU.star.xyz * HIFI_INV_SOLAR;
      let starNorm = min(select(vec3<f32>(0.0), rawStar, rawStar >= vec3<f32>(0.0)), vec3<f32>(1e6));
      let tBase = hifiSampleTrans(hifiTransTex, hifiLutSampler, hifiU, baseM, sunElev);
      let tTop = hifiSampleTrans(hifiTransTex, hifiLutSampler, hifiU, topM, sunElev);
      sunRadBase = starNorm * tBase * (activeSunDay * 16.0);
      sunRadTop = starNorm * tTop * (activeSunDay * 16.0);
    } else {
      let invSunElev = 1.0 / max(sunElev, 0.045);
      let sunExt = vec3<f32>(0.16, 0.40, 0.82) * tauV;
      let airBase = clamp(1.0 - baseM * cu.shell1.z, 0.05, 1.0);
      let airTop = clamp(1.0 - topM * cu.shell1.z, 0.05, 1.0);
      sunRadBase = sunColor * exp2(-min(airBase * invSunElev, 14.0) * sunExt * 1.44269504) * (activeSunDay * 16.0);
      sunRadTop = sunColor * exp2(-min(airTop * invSunElev, 14.0) * sunExt * 1.44269504) * (activeSunDay * 16.0);
    }
    ph0 = mix(
      cloudHenyeyGreenstein(mu, CLOUD_PHASE_FORWARD_G),
      cloudHenyeyGreenstein(mu, CLOUD_PHASE_BACK_G),
      CLOUD_PHASE_BACK_SHARE,
    );
    let mu1 = mu * CLOUD_MS_ECCENTRICITY;
    ph1 = CLOUD_MS_ENERGY * mix(
      cloudHenyeyGreenstein(mu1, CLOUD_PHASE_FORWARD_G),
      cloudHenyeyGreenstein(mu1, CLOUD_PHASE_BACK_G),
      CLOUD_PHASE_BACK_SHARE,
    );
    let mu2 = mu1 * CLOUD_MS_ECCENTRICITY;
    ph2 = (CLOUD_MS_ENERGY * CLOUD_MS_ENERGY) * mix(
      cloudHenyeyGreenstein(mu2, CLOUD_PHASE_FORWARD_G),
      cloudHenyeyGreenstein(mu2, CLOUD_PHASE_BACK_G),
      CLOUD_PHASE_BACK_SHARE,
    );
  }
  let nightFill = tintRGB * vec3<f32>(0.012, 0.016, 0.024);
  // Pre-clamp loop-invariant radiances <= 2048 so inner-loop cf16/cvec3 scattering never overflows 65504 even on 1e6 star tests.
  let sunRadBaseH = cvec3(min(max(sunRadBase, vec3<f32>(0.0)), vec3<f32>(2048.0)));
  let sunRadTopH = cvec3(min(max(sunRadTop, vec3<f32>(0.0)), vec3<f32>(2048.0)));
  let dSunRadH = sunRadTopH - sunRadBaseH;
  let skyTopH = cvec3(min(max(skyTop, vec3<f32>(0.0)), vec3<f32>(2048.0)));
  let groundBounceH = cvec3(min(max(groundBounce, vec3<f32>(0.0)), vec3<f32>(2048.0)));
  let dAmbH = skyTopH - groundBounceH;
  let nightFillH = cvec3(min(max(nightFill, vec3<f32>(0.0)), vec3<f32>(64.0)));
  let ph0H = cf16(ph0);
  let ph1H = cf16(ph1);
  let ph2H = cf16(ph2);
  let msExt1H = cf16(CLOUD_MS_EXTINCTION);
  let msExt2H = cf16(CLOUD_MS_EXTINCTION * CLOUD_MS_EXTINCTION);
  let powderTermBaseH = cf16(powderTermBase);
  // Hoist loop-invariant forward-scatter silver-lining angular lobe; skips 3 smoothsteps/step for ~80% of sky rays.
  let silverFwd0 = smoothstep(0.62, 0.985, mu);
  let silverFwd2 = silverFwd0 * silverFwd0;
  let silverFwdH = cf16(silverFwd2 * silverFwd2 * 0.42);
  let sunSUv = sunDir.xy * CLOUD_SHAPE_INV_PERIOD;
  // Hoist loop-invariant ray height curvature & noise UV slopes out of the 20..96-step march loop.
  let quadHeightCoeff = dir.x * dir.x * invTwoR;
  let dirSUv = dir.xy * CLOUD_SHAPE_INV_PERIOD;
  let dirDUv = dir.xy * CLOUD_DETAIL_INV_PERIOD;

  var TH: cf16 = cf16(1.0);
  var LH = cvec3(cf16(0.0));
  var dAcc: f32 = 0.0;
  var wAcc: f32 = 0.0;
  var i: i32 = 0;
  var emptyRun: i32 = 0;
  var prevStride: i32 = 1;
  var skipPhased = false;
  var lastWeatherT: f32 = -1e9;
  var cachedCov: f32 = 0.0;
  var cachedEffThick: f32 = 1.0;
  var cachedInvEffThick: f32 = 0.0;
  var cachedThreshold: f32 = 1.0;
  var cachedInvCovRange: f32 = 0.0;
  var cachedCovScale: f32 = 0.6;
  var cachedThresholdH: cf16 = cf16(1.0);
  var cachedInvCovRangeH: cf16 = cf16(0.0);
  var cachedCovScaleH: cf16 = cf16(0.6);
  var cachedDensityScale: f32 = 1.0;

  loop {
    if (i >= effectiveSteps) {
      break;
    }
    let t = tJit0 + f32(i) * dt;
    let heightM = h0 + t * (dir.z - t * quadHeightCoeff);
    var hitCoarse = false;
    var cov: f32 = 0.0;
    var invEffThick: f32 = 0.0;
    var hf: f32 = 0.0;
    var densityScale: f32 = 1.0;
    var coarseD: f32 = 0.0;
    var fastSkip = false;

    if (heightM > baseM && heightM < topM) {
      // Weather map texels span 1.25 km; reuse the bilinear sample across consecutive steps within 300 m.
      if (abs(t - lastWeatherT) >= 300.0) {
        let pXy = dir.xy * t;
        let wUv = clamp(
          vec2<f32>(0.5) + (pXy - cu.weather.xy) * cu.weather.z,
          vec2<f32>(0.0),
          vec2<f32>(1.0),
        );
        let weather = textureSampleLevel(weatherTex, clampSampler, wUv, 0.0);
        cachedCov = weather.x;
        if (cachedCov >= 0.01) {
          let covC = clamp(cachedCov, 0.0, 1.0);
          let covReach = covC * CLOUD_COVERAGE_REACH;
          cachedThreshold = 1.0 - covReach;
          cachedInvCovRange = 1.0 / covReach;
          cachedCovScale = 0.6 + 0.4 * covC;
          cachedThresholdH = cf16(cachedThreshold);
          cachedInvCovRangeH = cf16(cachedInvCovRange);
          cachedCovScaleH = cf16(cachedCovScale);
          let typeScale = mix(1.0, mix(0.74, 1.0, weather.y), cu.weather.w);
          cachedEffThick = max(thickness * typeScale, 1.0);
          cachedInvEffThick = 1.0 / cachedEffThick;
          cachedDensityScale = weather.z;
        }
        lastWeatherT = t;
      }
      cov = cachedCov;
      if (cov < 0.01) {
        fastSkip = true;
      } else {
        invEffThick = cachedInvEffThick;
        hf = (heightM - baseM) * invEffThick;
        if (hf > 0.0 && hf < 1.0) {
          let hfH0 = cf16(hf);
          let hp = cloudRiseH(hfH0) * (cf16(1.0) - smoothstep(cf16(0.35), cf16(1.0), hfH0 * cachedCovScaleH));
          if (hp > cachedThresholdH) {
            let sUv = vec3<f32>(
              cu.noiseOffset.x + dirSUv.x * t,
              cu.noiseOffset.y + dirSUv.y * t,
              heightM * CLOUD_SHAPE_INV_PERIOD,
            );
            let shapeVal = cf16(textureSampleLevel(shapeTex, repeatSampler, sUv, 0.0).x);
            coarseD = f32(clamp((shapeVal * hp - cachedThresholdH) * cachedInvCovRangeH, cf16(0.0), cf16(1.0)));
            densityScale = cachedDensityScale;
            hitCoarse = coarseD > 0.002;
          } else {
            fastSkip = true;
          }
        } else {
          fastSkip = true;
        }
      }
    } else {
      fastSkip = true;
    }

    if (hitCoarse) {
      if (prevStride > 1) {
        // Rewind to the first skipped step; emptyRun resets to 0, guaranteeing progress.
        i = max(0, i - (prevStride - 1));
        prevStride = 1;
        emptyRun = 0;
        skipPhased = false;
        continue;
      }
      emptyRun = 0;
      prevStride = 1;
      skipPhased = false;
      let distFade = 1.0 - smoothstep(fadeStartM, fadeEndM, t);
      var d = coarseD;
      // Skip 32^3 detail erosion once voxels shrink below quarter-res pixel footprint or deep in opaque cloud.
      if (detailAllowed && t < 18000.0 && TH > cf16(0.08)) {
        let dUv = vec3<f32>(
          cu.noiseOffset.z + dirDUv.x * t,
          cu.noiseOffset.w + dirDUv.y * t,
          heightM * CLOUD_DETAIL_INV_PERIOD,
        );
        let dn = textureSampleLevel(detailTex, repeatSampler, dUv, 0.0).x;
        d = cloudErode(d, dn, hf);
      }
      let lightScale = cu.layer.w * densityScale;
      let dens = d * lightScale * distFade;
      if (dens > 0.002) {
        var od: f32 = 0.0;
        if (activeSunDay > 1e-4) {
          let p = dir * t;
          let farOrDeep = t > 9000.0 || TH < cf16(0.35);
          let midRange = t > 3500.0 || TH < cf16(0.65);
          var lightSteps = CLOUD_LIGHT_STEPS;
          var growth = CLOUD_LIGHT_STEP_GROWTH;
          if (farOrDeep && CLOUD_LIGHT_STEPS > 3) {
            lightSteps = 3;
            growth = 2.35;
          } else if (midRange && CLOUD_LIGHT_STEPS > 4) {
            lightSteps = 4;
            growth = 2.15;
          }
          // Peel k = 0 (optional detail erosion) out of k = 1..lightSteps-1 so the remaining steps stay detailTex-free,
          // and factor loop-invariant lightScale = cu.layer.w * densityScale out of all light steps.
          var ls: f32 = CLOUD_LIGHT_STEP_M;
          var lt: f32 = ls;
          let effTopM = baseM + cachedEffThick;
          let detailInLight = detailAllowed && t < 10000.0 && TH > cf16(0.2);
          let lThresholdH = cachedThresholdH;
          let lInvCovRangeH = cachedInvCovRangeH;
          let lCovScaleH = cachedCovScaleH;
          let odMaxRaw = 360.0 / max(lightScale, 1e-6);
          let lp0 = p + sunDir * lt;
          let lh0 = fastHeightAboveFloor(lp0.x, lp0.z, h0, invTwoR);
          var odRaw: f32 = 0.0;
          var exitLight = lh0 >= effTopM && sunElev >= 0.0;
          if (!exitLight) {
            if (lh0 > baseM) {
              odRaw = f32(sampleDensityWithWeather(
                lp0,
                lh0,
                lThresholdH,
                lInvCovRangeH,
                lCovScaleH,
                invEffThick,
                detailInLight && CLOUD_DETAIL_LIGHT_STEPS > 0,
              )) * ls;
              exitLight = odRaw > odMaxRaw;
            }
            if (!exitLight) {
              let baseSUv = vec2<f32>(
                cu.noiseOffset.x + dirSUv.x * t,
                cu.noiseOffset.y + dirSUv.y * t,
              );
              for (var k: i32 = 1; k < lightSteps; k = k + 1) {
                ls = ls * growth;
                lt = lt + ls;
                let lpX = p.x + sunDir.x * lt;
                let lpZ = p.z + sunDir.z * lt;
                let lh = fastHeightAboveFloor(lpX, lpZ, h0, invTwoR);
                if (lh >= effTopM && sunElev >= 0.0) {
                  break;
                }
                odRaw = odRaw + f32(sampleCoarseLightDensityUv(
                  baseSUv.x + sunSUv.x * lt,
                  baseSUv.y + sunSUv.y * lt,
                  lh,
                  baseM,
                  lThresholdH,
                  lInvCovRangeH,
                  lCovScaleH,
                  invEffThick,
                )) * ls;
                if (odRaw > odMaxRaw) {
                  break;
                }
              }
            }
          }
          od = odRaw * lightScale;
        }
        let hfH = cf16(hf);
        let heightAoH = cf16(0.48) + cf16(0.52) * hfH;
        let ambH = (groundBounceH + dAmbH * (cf16(0.25) + cf16(0.75) * hfH)) * heightAoH + nightFillH;
        var LsH = ambH;
        if (activeSunDay > 1e-4) {
          let sOdL2H = max(cf16(-(CLOUD_SIGMA_PER_M * 1.44269504) * od), cf16(-20.0));
          var powderTermH = cf16(1.0);
          if (powderTermBaseH < cf16(0.999)) {
            let pH = cf16(1.0) - exp2(max(cf16(-dens * (CLOUD_SIGMA_PER_M * CLOUD_POWDER_M * 1.44269504)), cf16(-20.0)));
            powderTermH = mix(mix(cf16(1.0), pH, cf16(0.55)), cf16(1.0), powderTermBaseH);
          }
          // Apply powder edge contrast only to 1st-order direct scattering and preserve isotropic
          // deep water-droplet multiple scattering so sunlit cloud tops gleam bright white from
          // above and away from the star instead of crushing into dark purple-grey.
          let lightTrH = exp2(sOdL2H);
          let directMsH = ph0H * lightTrH * powderTermH;
          var silverH: cf16 = cf16(0.0);
          if (silverFwdH > cf16(0.0)) {
            let crestH = cf16(0.35) + cf16(0.65) * cf16(smoothstep(0.22, 0.92, hf));
            let rimH = cf16(smoothstep(0.02, 0.28, d)) * (cf16(1.0) - cf16(smoothstep(0.32, 0.92, d)));
            silverH = silverFwdH * crestH * rimH * lightTrH;
          }
          let isoMsH = (cf16(0.145) * (cf16(0.35) + cf16(0.65) * hfH)) * exp2(sOdL2H * cf16(0.065));
          let msH =
            directMsH +
            ph1H * exp2(sOdL2H * msExt1H) +
            ph2H * exp2(sOdL2H * msExt2H) +
            isoMsH +
            silverH;
          let sunRadH = sunRadBaseH + dSunRadH * hfH;
          LsH = LsH + sunRadH * msH;
        }

        let segTH = exp2(max(cf16(-dens * (CLOUD_SIGMA_PER_M * 1.44269504) * dt), cf16(-20.0)));
        let wH = TH * (cf16(1.0) - segTH);
        LH = LH + LsH * wH;
        let wF = f32(wH);
        dAcc = dAcc + t * wF;
        wAcc = wAcc + wF;
        TH = TH * segTH;
        if (TH < cf16(0.02)) {
          TH = cf16(0.0);
          break;
        }
      }
      i = i + 1;
    } else {
      emptyRun = emptyRun + 1;
      var targetStride: i32 = 1;
      if (fastSkip) {
        targetStride = maxFastSkipStride;
      } else if (emptyRun >= 1) {
        targetStride = maxCloudEmptyStride;
      }
      var stride = targetStride;
      // Offset the first multi-step skip by per-pixel/frame jitter so every residue class mod
      // targetStride is covered spatially and temporally with zero blind zones (#1207).
      if (!skipPhased && targetStride > 1 && cu.controls.z > 0.5) {
        stride = clamp(1 + i32(jit * f32(targetStride)), 1, targetStride);
        skipPhased = true;
      }
      prevStride = stride;
      i = i + stride;
    }
  }

  let reprojDistM = select(0.5 * (t0 + t1), dAcc / max(wAcc, 1e-4), wAcc > 1e-4);
  var T = f32(TH);
  let L = vec3<f32>(LH);
  var outL = L;
  if (T < 0.9999) {
    // Exact insertion of (L, T) at reprojDistM into an already-hazed background colour buffer:
    // L_1 + T_1 * (L + T * (L_2 + T_2 * bg)) = (1 - T) * L_1 + T_1 * L + T * bg_hazed.
    if (useHifi) {
      let inSlab = hifiU.flags.z > -0.1 && hifiU.flags.z < hifiU.geom.x && abs(hifiU.geom.z) <= 1.0;
      if (inSlab) {
        let atm = hifiCloudNearAerial(uv, dir, reprojDistM);
        let atmTr = select(1.0, clamp(atm.transmittance, 0.0, 1.0), atm.transmittance >= 0.0);
        let atmScat = min(
          select(vec3<f32>(0.0), atm.inScatter, atm.inScatter >= vec3<f32>(0.0)),
          vec3<f32>(1e6),
        );
        outL = atmTr * L + (1.0 - T) * atmScat;
      }
    } else if (tauV > 0.0 && cu.shell1.z > 0.0) {
      let tauCloud = tauV * (reprojDistM * cu.shell1.z);
      let atm = skyNearAtmosphere(tauCloud, tintRGB, sunColor, skyLight, warmth, mu);
      outL = atm.transmittance * L + (1.0 - T) * atm.inScatter;
    }
    if (CLOUD_USE_FAR_DISSOLVE && cu.range.w > 0.0) {
      let farBlend = smoothstep(fadeStartM, fadeEndM, reprojDistM) * clamp(cu.range.w, 0.0, 0.95);
      let keep = clamp(1.0 - farBlend, 0.0, 1.0);
      outL = outL * keep;
      T = mix(1.0, T, keep);
    }
  }

  let cappedL = vec3<f32>(cvec3(clampCloudHdr(outL)));
  let safeT = select(1.0, clamp(T, 0.0, 1.0), T >= 0.0);
  textureStore(outColor, vec2<i32>(gid.xy), vec4<f32>(cappedL, safeT));
  // x: marchEndKm (for disocclusion), y: reprojDistKm, z: hasSegment, w: opaque tLimitKm
  textureStore(outDepth, vec2<i32>(gid.xy), vec4<f32>(t1 * 0.001, reprojDistM * 0.001, 1.0, limKm));
}
`;
}

export const CLOUD_MARCH_WGSL = buildCloudMarchWgsl(false);
export const CLOUD_MARCH_F16_WGSL = buildCloudMarchWgsl(true);

/**
 * Builds the quarter-res cloud temporal reprojection & sparse 32x32 tile classifier WGSL.
 * When `useSubgroups` is true (Refs #4798), packs the 4x4 local tile footprint (16 tiles x 2 bits)
 * into a single `u32` register and reduces via `subgroupOr()`, eliminating `var<workgroup> wgTiles`,
 * workgroup atomics, and both `workgroupBarrier()` stalls for any `subgroup_size`.
 * When `useF16` is true (Refs #4722), runs bounded `[0, 6]` color sanitization, 5-tap cross
 * variance clamping, and temporal blending in native `f16` (`cvec4`), halving register pressure
 * on Apple Metal 3 while keeping ray/depth/projection math in `f32`.
 */
export function buildCloudReprojectWgsl(useSubgroups = false, useF16 = false): string {
  const directives: string[] = [];
  if (useSubgroups) directives.push('enable subgroups;');
  if (useF16) directives.push('enable f16;');
  const enableHeader = directives.length > 0 ? `${directives.join('\n')}\n` : '';
  const f16Aliases = useF16
    ? 'alias cf16 = f16;\nalias cvec3 = vec3<f16>;\nalias cvec4 = vec4<f16>;\n'
    : 'alias cf16 = f32;\nalias cvec3 = vec3<f32>;\nalias cvec4 = vec4<f32>;\n';
  const wgTilesDecl = useSubgroups ? '' : 'var<workgroup> wgTiles: array<atomic<u32>, 16>;\n';
  const entryFn = useSubgroups
    ? /* wgsl */ `
@compute @workgroup_size(8, 8, 1)
fn main(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(workgroup_id) wgid: vec3<u32>,
  @builtin(subgroup_invocation_id) sgId: u32,
  @builtin(subgroup_size) sgSize: u32,
) {
  let fullW = i32(cu.sizes.x);
  let fullH = i32(cu.sizes.y);
  let qW = i32(cu.sizes.z);
  let qH = i32(cu.sizes.w);
  let coord = vec2<i32>(gid.xy);
  let scaleX = f32(fullW) / f32(max(qW, 1));
  let scaleY = f32(fullH) / f32(max(qH, 1));
  let wgPx0 = max(0, i32(floor((f32(i32(wgid.x) * 8) - 0.5) * scaleX)));
  let wgPy0 = max(0, i32(floor((f32(i32(wgid.y) * 8) - 0.5) * scaleY)));
  let wgTx0 = wgPx0 >> 5;
  let wgTy0 = wgPy0 >> 5;

  let sparseEnabled = cu.hifi.w > 0.5;
  let scissorH = max(0.0, cu.hifi.z);
  let scissorTilesY = (i32(ceil(scissorH)) + 31) >> 5;
  let activeQRows = select(
    0,
    min(qH, i32(ceil(scissorH * cu.sizes.w * cu.invSizes.y)) + 2),
    scissorH > 0.0,
  );
  let tilesX = (fullW + 31) >> 5;
  let tilesY = (fullH + 31) >> 5;
  let maxTileY = min(tilesY, scissorTilesY) - 1;

  var myTileBits: u32 = 0u;
  if (coord.x < qW && coord.y < qH) {
    let res = reprojPixel(coord, qW, qH, activeQRows);
    let outC = res.col;
    let isCloudy = outC.a < cf16(0.9995) || (outC.r + outC.g + outC.b) > cf16(0.0005);
    let tileMask = select(0u, 1u, isCloudy) | select(0u, 2u, !res.pureSky);
    if (sparseEnabled && tileMask != 0u) {
      let px0 = max(0, i32(floor((f32(coord.x) - 0.55) * scaleX)));
      let px1 = min(fullW - 1, i32(floor((f32(coord.x) + 1.55) * scaleX)));
      let py0 = max(0, i32(floor((f32(coord.y) - 0.55) * scaleY)));
      let py1 = min(fullH - 1, i32(floor((f32(coord.y) + 1.55) * scaleY)));
      let tx0 = px0 >> 5;
      let tx1 = px1 >> 5;
      let ty0 = py0 >> 5;
      let ty1 = py1 >> 5;
      for (var ty = ty0; ty <= ty1; ty = ty + 1) {
        let dy = ty - wgTy0;
        if (ty >= 0 && ty <= maxTileY && dy >= 0 && dy < 4) {
          for (var tx = tx0; tx <= tx1; tx = tx + 1) {
            let dx = tx - wgTx0;
            if (tx >= 0 && tx < tilesX && dx >= 0 && dx < 4) {
              myTileBits = myTileBits | (tileMask << u32((dy * 4 + dx) * 2));
            }
          }
        }
      }
    }
  }

  let sgTileBits = subgroupOr(myTileBits);
  if (sparseEnabled && sgTileBits != 0u) {
    for (var i = sgId; i < 16u; i = i + sgSize) {
      let mask = (sgTileBits >> (i * 2u)) & 3u;
      if (mask != 0u) {
        let dx = i32(i & 3u);
        let dy = i32(i >> 2u);
        let tx = wgTx0 + dx;
        let ty = wgTy0 + dy;
        if (tx >= 0 && tx < tilesX && ty >= 0 && ty <= maxTileY) {
          let tIdx = u32(ty * tilesX + tx);
          let prev = atomicOr(&tileFlags[tIdx], mask);
          if ((mask & 1u) != 0u && (prev & 1u) == 0u) {
            let slot = atomicAdd(&drawArgs[1], 1u);
            tileCoords[slot] = (u32(tx) & 0xFFFFu) | ((u32(ty) & 0xFFFFu) << 16u);
          }
        }
      }
    }
  }
}`
    : /* wgsl */ `
@compute @workgroup_size(8, 8, 1)
fn main(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_index) lidx: u32,
  @builtin(workgroup_id) wgid: vec3<u32>,
) {
  if (lidx < 16u) {
    atomicStore(&wgTiles[lidx], 0u);
  }
  workgroupBarrier();

  let fullW = i32(cu.sizes.x);
  let fullH = i32(cu.sizes.y);
  let qW = i32(cu.sizes.z);
  let qH = i32(cu.sizes.w);
  let coord = vec2<i32>(gid.xy);
  let scaleX = f32(fullW) / f32(max(qW, 1));
  let scaleY = f32(fullH) / f32(max(qH, 1));
  let wgPx0 = max(0, i32(floor((f32(i32(wgid.x) * 8) - 0.5) * scaleX)));
  let wgPy0 = max(0, i32(floor((f32(i32(wgid.y) * 8) - 0.5) * scaleY)));
  let wgTx0 = wgPx0 >> 5;
  let wgTy0 = wgPy0 >> 5;

  let sparseEnabled = cu.hifi.w > 0.5;
  let scissorH = max(0.0, cu.hifi.z);
  let scissorTilesY = (i32(ceil(scissorH)) + 31) >> 5;
  let activeQRows = select(
    0,
    min(qH, i32(ceil(scissorH * cu.sizes.w * cu.invSizes.y)) + 2),
    scissorH > 0.0,
  );
  let tilesX = (fullW + 31) >> 5;
  let tilesY = (fullH + 31) >> 5;
  let maxTileY = min(tilesY, scissorTilesY) - 1;

  if (coord.x < qW && coord.y < qH) {
    let res = reprojPixel(coord, qW, qH, activeQRows);
    let outC = res.col;
    let isCloudy = outC.a < cf16(0.9995) || (outC.r + outC.g + outC.b) > cf16(0.0005);
    let tileMask = select(0u, 1u, isCloudy) | select(0u, 2u, !res.pureSky);
    if (sparseEnabled && tileMask != 0u) {
      let px0 = max(0, i32(floor((f32(coord.x) - 0.55) * scaleX)));
      let px1 = min(fullW - 1, i32(floor((f32(coord.x) + 1.55) * scaleX)));
      let py0 = max(0, i32(floor((f32(coord.y) - 0.55) * scaleY)));
      let py1 = min(fullH - 1, i32(floor((f32(coord.y) + 1.55) * scaleY)));
      let tx0 = px0 >> 5;
      let tx1 = px1 >> 5;
      let ty0 = py0 >> 5;
      let ty1 = py1 >> 5;
      for (var ty = ty0; ty <= ty1; ty = ty + 1) {
        let dy = ty - wgTy0;
        if (ty >= 0 && ty <= maxTileY && dy >= 0 && dy < 4) {
          for (var tx = tx0; tx <= tx1; tx = tx + 1) {
            let dx = tx - wgTx0;
            if (tx >= 0 && tx < tilesX && dx >= 0 && dx < 4) {
              atomicOr(&wgTiles[dy * 4 + dx], tileMask);
            }
          }
        }
      }
    }
  }

  workgroupBarrier();
  if (sparseEnabled && lidx < 16u) {
    let mask = atomicLoad(&wgTiles[lidx]);
    if (mask != 0u) {
      let dx = i32(lidx & 3u);
      let dy = i32(lidx >> 2u);
      let tx = wgTx0 + dx;
      let ty = wgTy0 + dy;
      if (tx >= 0 && tx < tilesX && ty >= 0 && ty <= maxTileY) {
        let tIdx = u32(ty * tilesX + tx);
        let prev = atomicOr(&tileFlags[tIdx], mask);
        if ((mask & 1u) != 0u && (prev & 1u) == 0u) {
          let slot = atomicAdd(&drawArgs[1], 1u);
          tileCoords[slot] = (u32(tx) & 0xFFFFu) | ((u32(ty) & 0xFFFFu) << 16u);
        }
      }
    }
  }
}`;

  return /* wgsl */ `${enableHeader}${f16Aliases}
${FRAME_UNIFORMS_WGSL}
${CLOUD_MATH_WGSL}
${CLOUD_PASS_UNIFORMS_WGSL}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cu: CloudPassUniforms;
@group(0) @binding(2) var rawColorTex: texture_2d<f32>;
@group(0) @binding(3) var rawDepthTex: texture_2d<f32>;
@group(0) @binding(4) var histColorTex: texture_2d<f32>;
@group(0) @binding(5) var histDepthTex: texture_2d<f32>;
@group(0) @binding(6) var clampSampler: sampler;
@group(0) @binding(7) var outColor: texture_storage_2d<rgba16float, write>;
@group(0) @binding(8) var outDepth: texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var<storage, read_write> drawArgs: array<atomic<u32>>;
@group(0) @binding(10) var<storage, read_write> tileFlags: array<atomic<u32>>;
@group(0) @binding(11) var<storage, read_write> tileCoords: array<u32>;

${wgTilesDecl}struct ReprojOut {
  col: cvec4,
  pureSky: bool,
};

fn sanitizeCloudRgba(c: vec4<f32>) -> vec4<f32> {
  // Ordered comparisons strip NaN/negative/Inf radiance and default poisoned transmittance to clear sky (1.0).
  let rgb = min(select(vec3<f32>(0.0), c.rgb, c.rgb >= vec3<f32>(0.0)), vec3<f32>(100.0));
  let a = select(1.0, clamp(c.a, 0.0, 1.0), c.a >= 0.0);
  return vec4<f32>(rgb, a);
}

fn sanitizeCloudRgbaH(c: vec4<f32>) -> cvec4 {
  return cvec4(sanitizeCloudRgba(c));
}

fn reprojPixel(coord: vec2<i32>, qW: i32, qH: i32, activeQRows: i32) -> ReprojOut {
  if (coord.y >= activeQRows) {
    let c = cvec4(cf16(0.0), cf16(0.0), cf16(0.0), cf16(1.0));
    textureStore(outColor, coord, vec4<f32>(0.0, 0.0, 0.0, 1.0));
    textureStore(outDepth, coord, vec4<f32>(0.0, 0.0, 0.0, 0.0));
    return ReprojOut(c, false);
  }
  // Check rawDepthTex BEFORE loading rawColorTex so occluded/shell-miss pixels skip the rgba16float color load.
  // Clear shell-miss pixels write (farKm, farKm, 0, farKm); mark them pureSky so clear edges keep 1-tap composite.
  let farKm = max(cu.range.x, 1000.0) * 0.001 - 0.05;
  let rawD = textureLoad(rawDepthTex, coord, 0);
  if (rawD.z < 0.5) {
    let c = cvec4(cf16(0.0), cf16(0.0), cf16(0.0), cf16(1.0));
    textureStore(outColor, coord, vec4<f32>(0.0, 0.0, 0.0, 1.0));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 0.0, 0.0));
    return ReprojOut(c, rawD.w >= farKm);
  }
  let rawC = sanitizeCloudRgbaH(textureLoad(rawColorTex, coord, 0));
  let pureSky = rawD.w >= farKm;

  let maxFrames = max(cu.temporal.x, 1.0);
  if (cu.temporal.y > 0.5 || maxFrames <= 1.0) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }

  let uv = (vec2<f32>(coord) + vec2<f32>(0.5)) * cu.invSizes.zw;
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) + frame.jitter.xy;
  let clip1 = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  if (abs(clip1.w) <= 1e-6) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }
  let rawDir = clip1.xyz / clip1.w;
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }
  let dir = rawDir * inverseSqrt(max(dirLen2, 1e-12));
  let reprojM = rawD.y * 1000.0;
  let marchEndNowM = rawD.x * 1000.0;

  let reprojPos = vec4<f32>(dir * reprojM, 1.0);
  var prevClip = frame.prevViewProj * reprojPos;
  if (cu.temporal.z > 0.5) {
    prevClip = cu.fallbackPrevViewProj * reprojPos;
  }
  if (prevClip.w <= 0.0) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }
  let prevUv = vec2<f32>(
    (prevClip.x / prevClip.w) * 0.5 + 0.5,
    0.5 - (prevClip.y / prevClip.w) * 0.5,
  );
  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }

  // Depth-validated 2x2 fetch from history prevents occluded pixels bleeding across edges.
  let fCoord = prevUv * cu.sizes.zw - vec2<f32>(0.5);
  let base = vec2<i32>(floor(fCoord));
  let frac = fract(fCoord);
  let maxIdx = max(vec2<i32>(qW - 1, qH - 1), vec2<i32>(0));

  let c00 = clamp(base, vec2<i32>(0), maxIdx);
  let c10 = clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maxIdx);
  let c01 = clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maxIdx);
  let c11 = clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maxIdx);

  let d00 = textureLoad(histDepthTex, c00, 0);
  let d10 = textureLoad(histDepthTex, c10, 0);
  let d01 = textureLoad(histDepthTex, c01, 0);
  let d11 = textureLoad(histDepthTex, c11, 0);

  let rawEndKm = rawD.x;
  let histTolKm =
    max(CLOUD_HISTORY_DEPTH_TOLERANCE * marchEndNowM, CLOUD_HISTORY_DEPTH_SLACK_M) * 0.001;
  let v00 = d00.z > 0.5 && abs(rawEndKm - d00.x) <= histTolKm;
  let v10 = d10.z > 0.5 && abs(rawEndKm - d10.x) <= histTolKm;
  let v01 = d01.z > 0.5 && abs(rawEndKm - d01.x) <= histTolKm;
  let v11 = d11.z > 0.5 && abs(rawEndKm - d11.x) <= histTolKm;

  var histC = cvec4(cf16(0.0));
  var prevAccum: f32 = 0.0;
  var hasHist = false;

  if (v00 && v10 && v01 && v11) {
    histC = sanitizeCloudRgbaH(textureSampleLevel(histColorTex, clampSampler, prevUv, 0.0));
    prevAccum = min(min(d00.w, d10.w), min(d01.w, d11.w));
    hasHist = true;
  } else {
    let w00 = select(0.0, (1.0 - frac.x) * (1.0 - frac.y), v00);
    let w10 = select(0.0, frac.x * (1.0 - frac.y), v10);
    let w01 = select(0.0, (1.0 - frac.x) * frac.y, v01);
    let w11 = select(0.0, frac.x * frac.y, v11);
    let wSum = w00 + w10 + w01 + w11;
    if (wSum > 1e-4) {
      let invW = 1.0 / wSum;
      var hSum = cvec4(cf16(0.0));
      if (v00) {
        hSum = hSum + sanitizeCloudRgbaH(textureLoad(histColorTex, c00, 0)) * cf16(w00);
      }
      if (v10) {
        hSum = hSum + sanitizeCloudRgbaH(textureLoad(histColorTex, c10, 0)) * cf16(w10);
      }
      if (v01) {
        hSum = hSum + sanitizeCloudRgbaH(textureLoad(histColorTex, c01, 0)) * cf16(w01);
      }
      if (v11) {
        hSum = hSum + sanitizeCloudRgbaH(textureLoad(histColorTex, c11, 0)) * cf16(w11);
      }
      histC = sanitizeCloudRgbaH(vec4<f32>(hSum) * invW);
      prevAccum = (d00.w * w00 + d10.w * w10 + d01.w * w01 + d11.w * w11) * invW;
      hasHist = true;
    }
  }

  if (!hasHist) {
    textureStore(outColor, coord, vec4<f32>(rawC));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, 1.0));
    return ReprojOut(rawC, pureSky);
  }

  let accum = min(prevAccum + 1.0, maxFrames);
  // Skip the neighborhood clamp on completely empty sky pixels.
  if (rawC.a >= cf16(0.9995) && histC.a >= cf16(0.9995)) {
    let c = cvec4(cf16(0.0), cf16(0.0), cf16(0.0), cf16(1.0));
    textureStore(outColor, coord, vec4<f32>(0.0, 0.0, 0.0, 1.0));
    textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, accum));
    return ReprojOut(c, pureSky);
  }

  // Depth-aware 5-tap cross variance clamp (reusing rawC at center) removes drifting-weather trails
  // at 2.25x fewer texture loads than a 3x3 box while preserving temporal jitter smoothing.
  // Bounded [0, 100] color guarantees 5 * s^2 <= 50000 < 65504 so cvec4 accumulation never overflows f16.
  var m1 = rawC;
  var m2 = rawC * rawC;
  var count: cf16 = cf16(1.0);
  let xm = max(coord.x - 1, 0); let xp = min(coord.x + 1, maxIdx.x);
  let ym = max(coord.y - 1, 0); let yp = min(coord.y + 1, maxIdx.y);
  for (var k: i32 = 0; k < 4; k = k + 1) {
    let nc = vec2<i32>(select(coord.x, select(xm, xp, k == 1), k < 2), select(select(ym, yp, k == 3), coord.y, k < 2));
    let nd = textureLoad(rawDepthTex, nc, 0);
    if (nd.z > 0.5 && abs(rawEndKm - nd.x) <= histTolKm) {
      let s = sanitizeCloudRgbaH(textureLoad(rawColorTex, nc, 0)); m1 += s; m2 += s * s; count += cf16(1.0);
    }
  }
  if (count >= cf16(2.0)) {
    let invCount = cf16(1.0) / count;
    let mean = m1 * invCount;
    let variance = max(m2 * invCount - mean * mean, cvec4(cf16(0.0)));
    let sigma = sqrt(variance) * cf16(1.75);
    histC = clamp(histC, mean - sigma, mean + sigma);
  }

  let alpha = cf16(1.0 / accum);
  let blended = mix(histC, rawC, alpha);
  let outC = sanitizeCloudRgbaH(vec4<f32>(blended));
  textureStore(outColor, coord, vec4<f32>(outC));
  textureStore(outDepth, coord, vec4<f32>(rawD.x, rawD.w, 1.0, accum));
  return ReprojOut(outC, pureSky);
}
${entryFn}
`;
}

export const CLOUD_REPROJECT_WGSL = buildCloudReprojectWgsl(false, false);
export const CLOUD_REPROJECT_SUBGROUP_WGSL = buildCloudReprojectWgsl(true, false);
export const CLOUD_REPROJECT_F16_WGSL = buildCloudReprojectWgsl(false, true);
export const CLOUD_REPROJECT_SUBGROUP_F16_WGSL = buildCloudReprojectWgsl(true, true);

function buildCloudCompositeWgsl(useF16: boolean): string {
  const f16Header = useF16
    ? `enable f16;\nalias cf16 = f16;\nalias cvec3 = vec3<f16>;`
    : `alias cf16 = f32;\nalias cvec3 = vec3<f32>;`;
  return /* wgsl */ `
${f16Header}
${FRAME_UNIFORMS_WGSL}
${CLOUD_MATH_WGSL}
${CLOUD_PASS_UNIFORMS_WGSL}

const CLOUD_HDR_CAP: f32 = ${CLOUD_HDR_CAP};

override CLOUD_SHADOW_OVERLAY: bool = false;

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

fn sanitizeCloudAlpha(a: f32) -> f32 {
  return select(1.0, clamp(a, 0.0, 1.0), a >= 0.0);
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cu: CloudPassUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var cloudColorTex: texture_2d<f32>;
@group(0) @binding(4) var cloudDepthTex: texture_2d<f32>;
@group(0) @binding(5) var shadowMapTex: texture_2d<f32>;
@group(0) @binding(6) var clampSampler: sampler;
@group(0) @binding(7) var<storage, read> tileFlags: array<u32>;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) clip1: vec4<f32>,
  @location(1) @interpolate(flat) isMixed: u32,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32, @location(0) tilePacked: u32) -> VOut {
  // Either draw a single 32x32 non-empty cloud tile (tilePacked != 0xFFFFFFFF) or the
  // horizon-clipped strip fallback when shadowOverlay or custom cloudScale disables tile culling.
  var x: f32;
  var y: f32;
  var isMixed: u32 = 1u;
  if (tilePacked == 0xFFFFFFFFu) {
    x = select(-1.0, 1.0, (vid & 1u) != 0u);
    y = select(1.0, cu.hifi.y, (vid & 2u) != 0u);
  } else {
    let txU = tilePacked & 0xFFFFu;
    let tyU = tilePacked >> 16u;
    let tilesX = (u32(cu.sizes.x) + 31u) >> 5u;
    let tIdx = tyU * tilesX + txU;
    isMixed = select(1u, (tileFlags[tIdx] >> 1u) & 1u, tIdx < arrayLength(&tileFlags));
    let tx = f32(txU);
    let ty = f32(tyU);
    let px0 = tx * 32.0;
    let px1 = min((tx + 1.0) * 32.0, cu.sizes.x);
    let py0 = ty * 32.0;
    let py1 = min((ty + 1.0) * 32.0, cu.sizes.y);
    let px = select(px0, px1, (vid & 1u) != 0u);
    let py = select(py0, py1, (vid & 2u) != 0u);
    x = px * cu.invSizes.x * 2.0 - 1.0;
    y = 1.0 - py * cu.invSizes.y * 2.0;
  }
  var out: VOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.clip1 = frame.invViewProj * vec4<f32>(x + frame.jitter.x, y + frame.jitter.y, 1.0, 1.0);
  out.isMixed = isMixed;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Optional workbench diagnostic inset showing top-down cloud transmittance.
  if (CLOUD_SHADOW_OVERLAY && cu.controls.x > 0.5) {
    let insetSize: f32 = 220.0;
    let margin: f32 = 16.0;
    let localX = in.pos.x - margin;
    let localY = (cu.sizes.y - margin) - in.pos.y;
    if (localX >= 0.0 && localX <= insetSize && localY >= 0.0 && localY <= insetSize) {
      if (localX < 2.0 || localX > insetSize - 2.0 || localY < 2.0 || localY > insetSize - 2.0) {
        return vec4<f32>(0.7, 0.82, 1.0, 0.0);
      }
      let sUv = vec2<f32>(localX, localY) / insetSize;
      let tr = textureSampleLevel(shadowMapTex, clampSampler, sUv, 0.0).x;
      let shade = mix(0.06, 1.15, tr);
      let centerDist = abs(sUv - vec2<f32>(0.5)) * insetSize;
      if ((centerDist.x < 1.0 && centerDist.y < 6.0) || (centerDist.y < 1.0 && centerDist.x < 6.0)) {
        return vec4<f32>(1.4, 0.45, 0.25, 0.0);
      }
      return vec4<f32>(shade, shade, shade * 1.03, 0.0);
    }
  }

  // Sample the L2-resident quarter-res cloud color FIRST: if all 4 bilinear neighbors are clear
  // (a >= 0.9995 and zero radiance), return identity blend without touching full-res depthTex.
  // Returning vec4(0,0,0,1) instead of discard preserves Apple Metal 3 AFBC compression and FPK
  // under (one, src-alpha) blending.
  let uv = in.pos.xy * cu.invSizes.xy;
  let lin = textureSampleLevel(cloudColorTex, clampSampler, uv, 0.0);
  if (lin.a >= 0.9995 && lin.r + lin.g + lin.b <= 0.0005) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  let maxDistM = max(cu.range.x, 1000.0);
  let depthMax = max(vec2<i32>(textureDimensions(depthTex)) - vec2<i32>(1), vec2<i32>(0));
  let depthPx = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthMax);
  let depth = textureLoad(depthTex, depthPx, 0);
  if (depth <= 0.0) {
    if (in.isMixed == 0u) {
      let linCapped = vec3<f32>(cvec3(clampCloudHdr(lin.rgb)));
      return vec4<f32>(linCapped, sanitizeCloudAlpha(lin.a));
    }
    // Single hardware bilinear depth check reuses lin already in register on boundary/mixed tiles.
    let bd = textureSampleLevel(cloudDepthTex, clampSampler, uv, 0.0);
    if (bd.z <= 0.001) {
      return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    if (bd.z >= 0.999 && bd.y >= maxDistM * 0.001 - 0.1) {
      let linCapped = vec3<f32>(cvec3(clampCloudHdr(lin.rgb)));
      return vec4<f32>(linCapped, sanitizeCloudAlpha(lin.a));
    }
  }

  var tLimit = maxDistM;
  if (depth > 0.0) {
    if (abs(in.clip1.w) <= 1e-6) {
      return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let ray = in.clip1.xyz / in.clip1.w;
    if (cu.controls.w > 0.0 && ray.z <= 0.0) {
      return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let nearLen = length(ray);
    if (cu.controls.w > 0.0 && nearLen < cu.controls.w * depth) {
      return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let rawLimit = nearLen / max(depth, 1e-30);
    // Distant Ring Arch / far horizon (>= maxDistM) on interior sky tiles sits behind all clouds;
    // reuse hardware bilinear cloudColorTex directly, matching depth <= 0.0 sky pixels.
    if (in.isMixed == 0u && rawLimit >= maxDistM - 0.05) {
      return vec4<f32>(vec3<f32>(cvec3(clampCloudHdr(lin.rgb))), sanitizeCloudAlpha(lin.a));
    } else if (rawLimit >= maxDistM - 0.05) {
      let bd = textureSampleLevel(cloudDepthTex, clampSampler, uv, 0.0);
      if (bd.z <= 0.001) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
      if (bd.z >= 0.999 && bd.y >= maxDistM * 0.001 - 0.1) { return vec4<f32>(vec3<f32>(cvec3(clampCloudHdr(lin.rgb))), sanitizeCloudAlpha(lin.a)); }
    }
    tLimit = min(rawLimit, maxDistM);
    let invNear = 1.0 / max(nearLen, 1e-12);
    let dx = ray.x * invNear;
    let dz = ray.z * invNear;
    let h0 = cu.shell0.x;
    let invTwoR = cu.atmosTint.w;
    if (h0 < cu.layer.x) {
      let denom = 2.0 * dx * dx * invTwoR;
      let tPeak = select(tLimit, min(tLimit, dz / max(denom, 1e-12)), denom > 1e-12);
      let hMax = h0 + dz * tPeak - (dx * tPeak) * (dx * tPeak) * invTwoR;
      if (hMax <= cu.layer.x) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
      }
    } else if (h0 > cu.layer.y) {
      let hEnd = h0 + dz * tLimit - (dx * tLimit) * (dx * tLimit) * invTwoR;
      if (hEnd >= cu.layer.y) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
      }
    }
  }

  // Compact 4-tap depth-aware bilateral upsample for silhouette edges and far terrain behind clouds.
  let qCoord = uv * cu.sizes.zw - vec2<f32>(0.5);
  let qBase = vec2<i32>(floor(qCoord));
  let maxIdx = max(vec2<i32>(i32(cu.sizes.z) - 1, i32(cu.sizes.w) - 1), vec2<i32>(0));
  let frac = fract(qCoord);
  let tLimitKm = tLimit * 0.001;
  let invTolKm = 1000.0 / max(0.08 * tLimit, 40.0);
  // Keep 4-tap bilateral weight accumulation in f32 so steep depth edges (wSum in (1e-5, 1.53e-5))
  // never underflow f16 normals or overflow 1.0 / wSum (> 65504) to +Inf/NaN before HDR clamping.
  var acc = vec4<f32>(0.0);
  var wSum: f32 = 0.0;
  var bestCol = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  var bestErr: f32 = 1e30;

  let cx = vec2<i32>(clamp(qBase.x, 0, maxIdx.x), min(qBase.x + 1, maxIdx.x));
  let cy = vec2<i32>(clamp(qBase.y, 0, maxIdx.y), min(qBase.y + 1, maxIdx.y));
  for (var k: i32 = 0; k < 4; k = k + 1) {
    let ox = k & 1; let oy = k >> 1;
    let c = vec2<i32>(select(cx.x, cx.y, ox != 0), select(cy.x, cy.y, oy != 0));
    let qd = textureLoad(cloudDepthTex, c, 0);
    if (qd.z > 0.5) {
      let rawQc = textureLoad(cloudColorTex, c, 0);
      let qc = vec4<f32>(clampCloudHdr(rawQc.rgb), sanitizeCloudAlpha(rawQc.a));
      let err = abs(tLimitKm - qd.y);
      if (err < bestErr) { bestErr = err; bestCol = qc; }
      let wx = select(1.0 - frac.x, frac.x, ox != 0); let wy = select(1.0 - frac.y, frac.y, oy != 0);
      let rel = err * invTolKm;
      let w = (wx * wy) / (1.0 + rel * rel * 6.0);
      acc = acc + qc * w; wSum = wSum + w;
    }
  }

  var result = bestCol;
  if (wSum > 1e-5) {
    result = acc / wSum;
  } else if (bestErr >= 1e29) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  let finalRgb = vec3<f32>(cvec3(clampCloudHdr(result.rgb)));
  return vec4<f32>(finalRgb, sanitizeCloudAlpha(result.a));
}
`;
}

export const CLOUD_COMPOSITE_WGSL = buildCloudCompositeWgsl(false);
export const CLOUD_COMPOSITE_F16_WGSL = buildCloudCompositeWgsl(true);

export interface HifiAtmosphereSource {
  readonly resources: HifiAtmosphereResources | null;
}

export interface CloudsPassStats {
  quarterWidth: number;
  quarterHeight: number;
  shadowMapSize: number;
  weatherUpdates: number;
  historyResets: number;
  lastEncodeCpuMs: number;
  active: boolean;
  usingHifiAtmosphere: boolean;
}

export interface CloudsPassOptions {
  noise?: CloudNoiseOptions;
  shadowExtentM?: number;
  shadowSize?: number;
  layer?: Partial<CloudLayer>;
  /** Freezes wind drift and temporal step jitter for motion-sensitive viewers. */
  reducedMotion?: boolean;
}

/**
 * Volumetric cloud pass running at `PASS_ORDER.clouds` (310).
 * Steady-state `encode(ctx)` performs zero heap allocations once quarter-res targets match.
 */
export class CloudsPass implements FrameHookPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'clouds';
  readonly order = PASS_ORDER.clouds;
  readonly layer: CloudLayer;
  readonly stats: CloudsPassStats = {
    quarterWidth: 0,
    quarterHeight: 0,
    shadowMapSize: 0,
    weatherUpdates: 0,
    historyResets: 0,
    lastEncodeCpuMs: 0,
    active: false,
    usingHifiAtmosphere: false,
  };

  /** Runtime toggle for workbenches and A/B comparisons. */
  enabled = true;
  /** Enables 32^3 Worley detail edge erosion. */
  detailEnabled = true;
  /** Enables temporal reprojection across frames. */
  reprojectEnabled = true;
  /** Enables spatio-temporal step offset jitter. */
  jitterEnabled = true;
  /** Draws a diagnostic bottom-left cloud shadow map inset when true. */
  shadowOverlay = false;
  /** Wind velocity along (+s, +u) in m/s used when overriding or advancing wind time. */
  windMps: [number, number] = [DEFAULT_WIND_MPS[0], DEFAULT_WIND_MPS[1]];
  /** Explicit wind clock override (seconds). When null, falls back to `ctx.timeS`. */
  windTimeOverrideS: number | null = null;
  /** Optional unit star-direction override for isolated synthetic tests. */
  sunDirOverride: [number, number, number] | null = null;
  /** Scales weather cloud-top height modulation (`1` default, `0` flat topM). */
  typeModStrength = 1;

  readonly #opts: CloudsPassOptions;
  readonly #lightSample = createLightSample();
  readonly #sunDirScratch: [number, number, number] = [0, 0, 1];
  readonly #uniformData = new Float32Array(PASS_UNIFORM_FLOATS);
  readonly #cloudShadowMatrix = new Float32Array(16);
  readonly #prevVpF64 = mat4();
  readonly #layerScratch: CloudLayer = {
    baseM: STAND_IN_LAYER.baseM,
    topM: STAND_IN_LAYER.topM,
    coverage: STAND_IN_LAYER.coverage,
    density: STAND_IN_LAYER.density,
  };
  readonly #fallbackVpOut = { useFallback: false, jumped: false };
  readonly #weatherInputScratch: WeatherUpdateInput = {
    camAbsSM: 0,
    camUM: 0,
    windOffsetSM: 0,
    windOffsetUM: 0,
    coverage: 0,
    seed: 0,
  };
  readonly #shadowInputScratch: CloudShadowEncodeInput = {
    noise: undefined as unknown as CloudNoise,
    layer: this.#layerScratch,
    level: 'laptop',
    sunDir: this.#sunDirScratch,
    enabled: false,
    camAbsSM: 0,
    camUM: 0,
    camHM: 0,
    shapeOffsetU: 0,
    shapeOffsetV: 0,
    typeModStrength: 1,
  };
  readonly #computePassDesc: GPUComputePassDescriptor = { label: 'clouds compute' };
  #lastPriorShadowCpuMs = 0;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #noise: CloudNoise | null = null;
  #shadow: CloudShadowMap | null = null;
  #shadows: ShadowResources | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #marchLayout: GPUBindGroupLayout | null = null;
  #atmoLayout: GPUBindGroupLayout | null = null;
  #reprojLayout: GPUBindGroupLayout | null = null;
  #compLayout: GPUBindGroupLayout | null = null;
  #marchPipeLayout: GPUPipelineLayout | null = null;
  #compPipeLayout: GPUPipelineLayout | null = null;
  #marchMod: GPUShaderModule | null = null;
  #compMod: GPUShaderModule | null = null;
  #marchPipes: Record<QualityLevel, GPUComputePipeline> | null = null;
  readonly #marchSpecPipes: (GPUComputePipeline | null)[] = Array(32).fill(null);
  readonly #marchSpecPendingMask = new Uint16Array(4);
  readonly #marchSpecFailedMask = new Uint16Array(4);
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  #usingF16 = false;
  #usingF16Reproj = false;
  #usingSubgroupReproj = false;
  #lastUploadedBytes = 0;
  readonly #lastUploadedUniforms = new Float32Array(PASS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  #reducedMotion: boolean;
  #frozenWindTimeS: number | null = null;
  #frozenSunTimeS: number | null = null;
  #reprojPipe: GPUComputePipeline | null = null;
  #compPipe: GPURenderPipeline | null = null;
  #compPipeReadOnly: GPURenderPipeline | null = null;
  #compPipeOverlay: GPURenderPipeline | null = null;
  #compPipeReadOnlyOverlay: GPURenderPipeline | null = null;
  #compOverlayPendingMask = 0;
  #compOverlayFailedMask = 0;
  #hasPreparedFrameInputs = false;
  #fallbackAtmoParams: GPUBuffer | null = null;
  #fallbackSkyLight: GPUBuffer | null = null;
  #fallbackTex2d: GPUTexture | null = null;
  #fallbackTex3d: GPUTexture | null = null;
  #atmoFallbackBg: GPUBindGroup | null = null;
  #atmoLiveBg: GPUBindGroup | null = null;
  #atmoResources: HifiAtmosphereResources | null = null;
  #atmoSource: HifiAtmosphereSource | null = null;
  #atmoManual = false;
  #boundAtmoParams: GPUBuffer | null = null;
  #boundAtmoSkyLight: GPUBuffer | null = null;
  #boundAtmoTrans: GPUTextureView | null = null;
  #boundAtmoSkyView: GPUTextureView | null = null;
  #boundAtmoFroxel: GPUTextureView | null = null;
  #boundAtmoSampler: GPUSampler | null = null;
  #prevUsingHifi = false;
  #rawColor: GPUTexture | null = null;
  #rawDepth: GPUTexture | null = null;
  #rawColorView: GPUTextureView | null = null;
  #rawDepthView: GPUTextureView | null = null;
  #histColor: [GPUTexture, GPUTexture] | null = null;
  #histDepth: [GPUTexture, GPUTexture] | null = null;
  #histColorViews: [GPUTextureView, GPUTextureView] | null = null;
  #histDepthViews: [GPUTextureView, GPUTextureView] | null = null;
  #tileFlagsBuf: GPUBuffer | null = null;
  #tileCoordsBuf: GPUBuffer | null = null;
  #tileFlagsBytes = 0;
  #indirectArgsBuf: GPUBuffer | null = null;
  #fullQuadInstanceBuf: GPUBuffer | null = null;
  #marchBg: GPUBindGroup | null = null;
  #reprojBgs: [GPUBindGroup, GPUBindGroup] | null = null;
  #compBgs: [GPUBindGroup, GPUBindGroup] | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundShadowView: GPUTextureView | null = null;
  #fullW = 0;
  #fullH = 0;
  #qW = 0;
  #qH = 0;
  #histRead = 0;
  readonly #histWrittenMaxQY: [number, number] = [0, 0];
  #frameSlot = 0;
  #resetNext = true;
  #hasPrevCam = false;
  #prevTs0 = 0;
  #prevS = 0;
  #prevU = 0;
  #prevH = 0;
  #prevYaw = 0;
  #prevPitch = 0;
  #prevFov = 0;
  #prevAspect = 1;
  #prevTimeS = 0;
  #lastShadowCleared = false;
  #initGen = 0;
  #preparedShadowSeq = -1;
  #preparedShadowCpuMs = 0;
  #preparedCompSeq = -1;
  #preparedCompCpuMs = 0;
  #preparedCompActive = false;
  #preparedCompScissorH = 0;
  #preparedCompUseSparse = 0;
  #preparedCompWriteIdx: 0 | 1 = 0;
  #preparedActive = false;
  #preparedShapeOffsetU = 0;
  #preparedShapeOffsetV = 0;
  #preparedDetailOffsetU = 0;
  #preparedDetailOffsetV = 0;
  readonly #colorAttachment: GPURenderPassColorAttachment;
  readonly #compPassDesc: GPURenderPassDescriptor;
  readonly #retireTexPrev: GPUTexture[] = [];
  readonly #retireTexNow: GPUTexture[] = [];
  readonly #retireBufPrev: GPUBuffer[] = [];
  readonly #retireBufNow: GPUBuffer[] = [];

  constructor(opts: CloudsPassOptions = {}) {
    this.#opts = opts;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.layer = { ...STAND_IN_LAYER, ...opts.layer };
    this.#colorAttachment = {
      view: undefined as unknown as GPUTextureView,
      loadOp: 'load',
      storeOp: 'store',
    };
    this.#compPassDesc = {
      label: 'clouds composite',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get noise(): CloudNoise | null {
    return this.#noise;
  }

  get shadowMap(): CloudShadowMap | null {
    return this.#shadow;
  }

  /** True when the active GPU device compiled the `shader-f16` cloud march & composite shaders. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Alias of `usingF16` matching the shared render-pass f16 diagnostic contract. */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** True when the quarter-res reprojection pass compiled with hardware `shader-f16` (#5293). */
  get usingF16Reproj(): boolean {
    return this.#usingF16Reproj;
  }

  /** True when the quarter-res reprojection pass uses the zero-barrier subgroup tile classifier (#4798). */
  get usingSubgroupReproj(): boolean {
    return this.#usingSubgroupReproj;
  }

  /** Bytes uploaded to the pass uniform buffer on the most recent `encode()` (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** True when wind drift and temporal step jitter are frozen for reduced-motion accessibility. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Toggles reduced-motion mode, freezing cloud drift/jitter and resetting temporal history. */
  setReducedMotion(reduced: boolean): void {
    const next = Boolean(reduced);
    if (next === this.#reducedMotion) return;
    this.#reducedMotion = next;
    this.#frozenWindTimeS = null;
    this.#frozenSunTimeS = null;
    this.resetHistory();
  }

  /** Number of in-flight asynchronous specialized march/composite pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /** Awaits all currently queued asynchronous specialized pipeline compilations. */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pendingSpecPromises.size > 0) {
      await Promise.all([...this.#pendingSpecPromises]);
    }
  }

  /**
   * Attaches snapshot atmosphere tables from `AtmosphereHifiPass` (pass `null` to pin the
   * standalone `SKY_ATMOS_WGSL` lighting and near-air fallback, bypassing `ctx.passes` discovery).
   */
  setAtmosphereResources(resources: HifiAtmosphereResources | null): void {
    this.#atmoManual = true;
    this.#atmoSource = null;
    this.#atmoResources = resources;
  }

  /**
   * Attaches a live `AtmosphereHifiPass` (or compatible getter) queried at `encode()` time so
   * quality-tier froxel texture reallocations are picked up automatically without stale views.
   * When neither setter is called, `encode()` discovers an active `atmosphere-hifi` pass from
   * `HifiFrameContext.passes` with zero allocations.
   */
  setAtmosphereSource(source: HifiAtmosphereSource | null): void {
    this.#atmoManual = true;
    this.#atmoSource = source;
    this.#atmoResources = null;
  }

  #findAtmosphereResources(ctx: FrameContext): HifiAtmosphereResources | null {
    if (this.#atmoManual) {
      return this.#atmoSource ? this.#atmoSource.resources : this.#atmoResources;
    }
    const passes = (ctx as HifiFrameContext).passes;
    if (!passes) return null;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (p && p.name === 'atmosphere-hifi' && 'resources' in p) {
        const res = (p as HifiAtmosphereSource).resources;
        return res ?? null;
      }
    }
    return null;
  }

  /** Drops temporal history so the next frame initializes straight from the raw march. */
  resetHistory(): void {
    this.#resetNext = true;
    this.#hasPrevCam = false;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;

    const marchLayout = device.createBindGroupLayout({
      label: 'clouds march layout',
      entries: [
        { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '3d' } },
        { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '3d' } },
        { binding: 5, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
        { binding: 6, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
        { binding: 7, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
        {
          binding: 8,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' },
        },
        {
          binding: 9,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' },
        },
      ],
    });
    const reprojLayout = device.createBindGroupLayout({
      label: 'clouds reproject layout',
      entries: [
        { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
        { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
        { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
        { binding: 5, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
        { binding: 6, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
        {
          binding: 7,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' },
        },
        {
          binding: 8,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' },
        },
        { binding: 9, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
        { binding: 10, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
        { binding: 11, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const compLayout = device.createBindGroupLayout({
      label: 'clouds composite layout',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPU_STAGE_FRAGMENT, texture: { viewDimension: '2d' } },
        { binding: 4, visibility: GPU_STAGE_FRAGMENT, texture: { viewDimension: '2d' } },
        { binding: 5, visibility: GPU_STAGE_FRAGMENT, texture: { viewDimension: '2d' } },
        { binding: 6, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 7, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    const atmoLayout = device.createBindGroupLayout({
      label: 'clouds hifi atmosphere layout',
      entries: [
        { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
        { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
        { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '3d' } },
        { binding: 5, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
      ],
    });

    const marchPipeLayout = device.createPipelineLayout({
      bindGroupLayouts: [marchLayout, atmoLayout],
    });
    const compPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [compLayout] });
    const reprojPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [reprojLayout] });

    const laptopTier = QUALITY_TIERS.laptop;
    const heroTier = QUALITY_TIERS.hero;
    const compileVariantPipelines = async (
      f16: boolean,
    ): Promise<{
      marchMod: GPUShaderModule;
      compMod: GPUShaderModule;
      laptopPipe: GPUComputePipeline;
      heroPipe: GPUComputePipeline;
      compPipe: GPURenderPipeline;
      compPipeReadOnly: GPURenderPipeline;
    }> => {
      const marchMod = device.createShaderModule({
        label: f16 ? 'clouds march (f16)' : 'clouds march',
        code: f16 ? CLOUD_MARCH_F16_WGSL : CLOUD_MARCH_WGSL,
      });
      const compMod = device.createShaderModule({
        label: f16 ? 'clouds composite (f16)' : 'clouds composite',
        code: f16 ? CLOUD_COMPOSITE_F16_WGSL : CLOUD_COMPOSITE_WGSL,
      });
      const compPipeDesc: GPURenderPipelineDescriptor = {
        label: 'clouds composite',
        layout: compPipeLayout,
        vertex: {
          module: compMod,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: 4,
              stepMode: 'instance',
              attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32' }],
            },
          ],
        },
        fragment: {
          module: compMod,
          entryPoint: 'fs',
          constants: { CLOUD_SHADOW_OVERLAY: 0 },
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
                alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-strip' },
      };
      const [laptopPipe, heroPipe, compPipe, compPipeReadOnly] = await Promise.all([
        device.createComputePipelineAsync({
          label: 'clouds march laptop',
          layout: marchPipeLayout,
          compute: {
            module: marchMod,
            entryPoint: 'main',
            constants: {
              CLOUD_STEPS: laptopTier.cloudSteps,
              CLOUD_LIGHT_STEPS: laptopTier.cloudLightSteps,
              CLOUD_DETAIL_LIGHT_STEPS: 1,
              CLOUD_MAX_EMPTY_STRIDE: 2,
              CLOUD_USE_SUN: 1,
              CLOUD_USE_DETAIL: 1,
              CLOUD_USE_FAR_DISSOLVE: 1,
            },
          },
        }),
        device.createComputePipelineAsync({
          label: 'clouds march hero',
          layout: marchPipeLayout,
          compute: {
            module: marchMod,
            entryPoint: 'main',
            constants: {
              CLOUD_STEPS: heroTier.cloudSteps,
              CLOUD_LIGHT_STEPS: heroTier.cloudLightSteps,
              CLOUD_DETAIL_LIGHT_STEPS: 2,
              CLOUD_MAX_EMPTY_STRIDE: 4,
              CLOUD_USE_SUN: 1,
              CLOUD_USE_DETAIL: 1,
              CLOUD_USE_FAR_DISSOLVE: 1,
            },
          },
        }),
        device.createRenderPipelineAsync(compPipeDesc),
        device.createRenderPipelineAsync({
          ...compPipeDesc,
          label: 'clouds composite (ro-depth)',
          depthStencil: READ_ONLY_DEPTH_STENCIL,
        }),
      ]);
      return { marchMod, compMod, laptopPipe, heroPipe, compPipe, compPipeReadOnly };
    };

    const wantsF16 = device.features?.has('shader-f16') === true;
    const wantsSubgroupReproj = deviceHasSubgroups(device);
    const compileReprojPipeline = async (
      f16: boolean,
    ): Promise<{
      usedSubgroups: boolean;
      usedF16: boolean;
      pipeline: GPUComputePipeline;
    }> => {
      const build = (useSubgroups: boolean, useHalf: boolean) => {
        const labelBase = useSubgroups ? 'clouds reproject.subgroups' : 'clouds reproject';
        const label = useHalf ? `${labelBase} (f16)` : labelBase;
        const code = useSubgroups
          ? useHalf
            ? CLOUD_REPROJECT_SUBGROUP_F16_WGSL
            : CLOUD_REPROJECT_SUBGROUP_WGSL
          : useHalf
            ? CLOUD_REPROJECT_F16_WGSL
            : CLOUD_REPROJECT_WGSL;
        const mod = device.createShaderModule({ label, code });
        return device.createComputePipelineAsync({
          label,
          layout: reprojPipeLayout,
          compute: { module: mod, entryPoint: 'main' },
        });
      };
      if (wantsSubgroupReproj) {
        if (f16) {
          try {
            return { usedSubgroups: true, usedF16: true, pipeline: await build(true, true) };
          } catch (err) {
            if (gen !== this.#initGen) throw err;
          }
        }
        try {
          return { usedSubgroups: true, usedF16: false, pipeline: await build(true, false) };
        } catch (err) {
          if (gen !== this.#initGen) throw err;
        }
      }
      if (f16) {
        try {
          return { usedSubgroups: false, usedF16: true, pipeline: await build(false, true) };
        } catch (err) {
          if (gen !== this.#initGen) throw err;
        }
      }
      return { usedSubgroups: false, usedF16: false, pipeline: await build(false, false) };
    };
    const reprojPipePromise = compileReprojPipeline(wantsF16);
    let useF16 = wantsF16;
    let compiled: Awaited<ReturnType<typeof compileVariantPipelines>>;
    try {
      compiled = await compileVariantPipelines(useF16);
    } catch (err) {
      if (!useF16) {
        void reprojPipePromise.catch(() => {});
        throw err;
      }
      useF16 = false;
      compiled = await compileVariantPipelines(false);
    }
    const reprojRes = await reprojPipePromise;
    const reprojPipe = reprojRes.pipeline;
    const { marchMod, compMod, laptopPipe, heroPipe, compPipe, compPipeReadOnly } = compiled;
    if (gen !== this.#initGen) return;

    const noise = new CloudNoise(device, this.#opts.noise);
    let shadows: ShadowResources | null = null;
    let shadow: CloudShadowMap | null = null;
    let uniformBuffer: GPUBuffer | null = null;
    let indirectArgsBuf: GPUBuffer | null = null;
    let fullQuadInstanceBuf: GPUBuffer | null = null;
    let fallbackAtmoParams: GPUBuffer | null = null;
    let fallbackSkyLight: GPUBuffer | null = null;
    let fallbackTex2d: GPUTexture | null = null;
    let fallbackTex3d: GPUTexture | null = null;
    let atmoFallbackBg: GPUBindGroup;
    try {
      shadows = ShadowResources.acquire(device);
      shadow = new CloudShadowMap(device, {
        extentM: this.#opts.shadowExtentM,
        size: this.#opts.shadowSize,
      });
      uniformBuffer = device.createBuffer({
        label: 'clouds pass uniforms',
        size: PASS_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      indirectArgsBuf = device.createBuffer({
        label: 'clouds composite indirect args',
        size: 16,
        usage: GPU_BUF_STORAGE | GPU_BUF_INDIRECT | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(indirectArgsBuf, 0, new Uint32Array([4, 0, 0, 0]));
      fullQuadInstanceBuf = device.createBuffer({
        label: 'clouds full quad instance',
        size: 4,
        usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(fullQuadInstanceBuf, 0, new Uint32Array([0xffff_ffff]));
      fallbackAtmoParams = device.createBuffer({
        label: 'clouds hifi atmos fallback params',
        size: HIFI_ATMOS_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM,
      });
      fallbackSkyLight = device.createBuffer({
        label: 'clouds hifi skylight fallback',
        size: HIFI_SKYLIGHT_BYTES,
        usage: GPU_BUF_UNIFORM,
      });
      fallbackTex2d = device.createTexture({
        label: 'clouds hifi fallback 2d',
        size: { width: 1, height: 1 },
        format: 'rgba16float',
        usage: GPU_TEX_BINDING,
      });
      fallbackTex3d = device.createTexture({
        label: 'clouds hifi fallback 3d',
        dimension: '3d',
        size: { width: 1, height: 1, depthOrArrayLayers: 1 },
        format: 'rgba16float',
        usage: GPU_TEX_BINDING,
      });
      const fallback2dView = fallbackTex2d.createView();
      atmoFallbackBg = device.createBindGroup({
        label: 'clouds hifi atmosphere fallback bg',
        layout: atmoLayout,
        entries: [
          { binding: 0, resource: { buffer: fallbackAtmoParams } },
          { binding: 1, resource: { buffer: fallbackSkyLight } },
          { binding: 2, resource: fallback2dView },
          { binding: 3, resource: fallback2dView },
          { binding: 4, resource: fallbackTex3d.createView({ dimension: '3d' }) },
          { binding: 5, resource: noise.clampSampler },
        ],
      });
    } catch (err) {
      fallbackTex3d?.destroy();
      fallbackTex2d?.destroy();
      fallbackSkyLight?.destroy();
      fallbackAtmoParams?.destroy();
      fullQuadInstanceBuf?.destroy();
      indirectArgsBuf?.destroy();
      uniformBuffer?.destroy();
      shadow?.destroy();
      shadows?.release();
      noise.destroy();
      throw err;
    }

    this.#device = device;
    this.#ring = ring;
    this.#shadows = shadows;
    this.#noise = noise;
    this.#shadow = shadow;
    this.#uniformBuffer = uniformBuffer;
    this.#indirectArgsBuf = indirectArgsBuf;
    this.#fullQuadInstanceBuf = fullQuadInstanceBuf;
    this.#marchLayout = marchLayout;
    this.#reprojLayout = reprojLayout;
    this.#compLayout = compLayout;
    this.#atmoLayout = atmoLayout;
    this.#marchPipeLayout = marchPipeLayout;
    this.#compPipeLayout = compPipeLayout;
    this.#marchMod = marchMod;
    this.#compMod = compMod;
    this.#usingF16 = useF16;
    this.#usingF16Reproj = reprojRes.usedF16;
    this.#usingSubgroupReproj = reprojRes.usedSubgroups;
    this.#lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
    this.#fallbackAtmoParams = fallbackAtmoParams;
    this.#fallbackSkyLight = fallbackSkyLight;
    this.#fallbackTex2d = fallbackTex2d;
    this.#fallbackTex3d = fallbackTex3d;
    this.#atmoFallbackBg = atmoFallbackBg;
    this.#marchPipes = { laptop: laptopPipe, hero: heroPipe };
    this.#marchSpecPipes[7] = laptopPipe;
    this.#marchSpecPipes[23] = heroPipe;
    this.#marchSpecPendingMask.fill(0);
    this.#marchSpecFailedMask.fill(0);
    this.#reprojPipe = reprojPipe;
    this.#compPipe = compPipe;
    this.#compPipeReadOnly = compPipeReadOnly;
    this.#compPipeOverlay = null;
    this.#compPipeReadOnlyOverlay = null;
    this.#compOverlayPendingMask = 0;
    this.#compOverlayFailedMask = 0;
    this.#hasPreparedFrameInputs = false;
    this.#lastShadowCleared = false;
    this.#preparedShadowSeq = -1;
    this.#preparedShadowCpuMs = 0;
    this.#preparedCompSeq = -1;
    this.#preparedCompCpuMs = 0;
    this.#preparedCompActive = false;
    this.#preparedActive = false;
    this.resetHistory();
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#noise?.invalidateWeather();
    this.#preparedShadowSeq = -1;
    this.#preparedShadowCpuMs = 0;
    this.#preparedCompSeq = -1;
    this.#preparedCompCpuMs = 0;
    this.#preparedCompActive = false;
    this.resetHistory();
  }

  #flushRetired(): void {
    for (let i = 0; i < this.#retireTexPrev.length; i++) {
      this.#retireTexPrev[i]?.destroy();
    }
    this.#retireTexPrev.length = 0;
    for (let i = 0; i < this.#retireTexNow.length; i++) {
      const tex = this.#retireTexNow[i];
      if (tex) this.#retireTexPrev.push(tex);
    }
    this.#retireTexNow.length = 0;

    for (let i = 0; i < this.#retireBufPrev.length; i++) {
      this.#retireBufPrev[i]?.destroy();
    }
    this.#retireBufPrev.length = 0;
    for (let i = 0; i < this.#retireBufNow.length; i++) {
      const buf = this.#retireBufNow[i];
      if (buf) this.#retireBufPrev.push(buf);
    }
    this.#retireBufNow.length = 0;
  }

  #drainRetired(): void {
    for (let i = 0; i < this.#retireTexPrev.length; i++) this.#retireTexPrev[i]?.destroy();
    this.#retireTexPrev.length = 0;
    for (let i = 0; i < this.#retireTexNow.length; i++) this.#retireTexNow[i]?.destroy();
    this.#retireTexNow.length = 0;
    for (let i = 0; i < this.#retireBufPrev.length; i++) this.#retireBufPrev[i]?.destroy();
    this.#retireBufPrev.length = 0;
    for (let i = 0; i < this.#retireBufNow.length; i++) this.#retireBufNow[i]?.destroy();
    this.#retireBufNow.length = 0;
  }

  #destroyTargets(defer = false): void {
    if (defer) {
      if (this.#rawColor) this.#retireTexNow.push(this.#rawColor);
      if (this.#rawDepth) this.#retireTexNow.push(this.#rawDepth);
      if (this.#histColor) {
        this.#retireTexNow.push(this.#histColor[0], this.#histColor[1]);
      }
      if (this.#histDepth) {
        this.#retireTexNow.push(this.#histDepth[0], this.#histDepth[1]);
      }
      if (this.#tileFlagsBuf) this.#retireBufNow.push(this.#tileFlagsBuf);
      if (this.#tileCoordsBuf) this.#retireBufNow.push(this.#tileCoordsBuf);
    } else {
      this.#rawColor?.destroy();
      this.#rawDepth?.destroy();
      this.#histColor?.[0].destroy();
      this.#histColor?.[1].destroy();
      this.#histDepth?.[0].destroy();
      this.#histDepth?.[1].destroy();
      this.#tileFlagsBuf?.destroy();
      this.#tileCoordsBuf?.destroy();
    }
    this.#rawColor = null;
    this.#rawDepth = null;
    this.#rawColorView = null;
    this.#rawDepthView = null;
    this.#histColor = null;
    this.#histDepth = null;
    this.#histColorViews = null;
    this.#histDepthViews = null;
    this.#tileFlagsBuf = null;
    this.#tileCoordsBuf = null;
    this.#tileFlagsBytes = 0;
    this.#marchBg = null;
    this.#reprojBgs = null;
    this.#compBgs = null;
    this.#qW = 0;
    this.#qH = 0;
    this.#histWrittenMaxQY[0] = 0;
    this.#histWrittenMaxQY[1] = 0;
  }

  #ensureTargets(device: GPUDevice, width: number, height: number, scale: number): void {
    const qW = renderTargetExtent(width, scale);
    const qH = renderTargetExtent(height, scale);
    if (
      this.#rawColor &&
      qW === this.#qW &&
      qH === this.#qH &&
      width === this.#fullW &&
      height === this.#fullH
    ) {
      return;
    }
    const usage = GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC;
    const makeTex = (label: string) =>
      device.createTexture({
        label,
        size: { width: qW, height: qH },
        format: 'rgba16float',
        usage,
      });
    const tilesX = Math.max(1, Math.ceil(width / 32));
    const tilesY = Math.max(1, Math.ceil(height / 32));
    const tileBufBytes = tilesX * tilesY * 4;

    let rawColor: GPUTexture | null = null;
    let rawDepth: GPUTexture | null = null;
    let hc0: GPUTexture | null = null;
    let hc1: GPUTexture | null = null;
    let hd0: GPUTexture | null = null;
    let hd1: GPUTexture | null = null;
    let tileFlagsBuf: GPUBuffer | null = null;
    let tileCoordsBuf: GPUBuffer | null = null;
    let rawColorView: GPUTextureView;
    let rawDepthView: GPUTextureView;
    let histColorViews: [GPUTextureView, GPUTextureView];
    let histDepthViews: [GPUTextureView, GPUTextureView];
    try {
      rawColor = makeTex('clouds raw color');
      rawDepth = makeTex('clouds raw depth');
      rawColorView = rawColor.createView();
      rawDepthView = rawDepth.createView();
      hc0 = makeTex('clouds history color 0');
      hc1 = makeTex('clouds history color 1');
      hd0 = makeTex('clouds history depth 0');
      hd1 = makeTex('clouds history depth 1');
      histColorViews = [hc0.createView(), hc1.createView()];
      histDepthViews = [hd0.createView(), hd1.createView()];
      tileFlagsBuf = device.createBuffer({
        label: 'clouds tile flags',
        size: tileBufBytes,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
      });
      tileCoordsBuf = device.createBuffer({
        label: 'clouds tile coords',
        size: tileBufBytes,
        usage: GPU_BUF_STORAGE | GPU_BUF_VERTEX,
      });
    } catch (err) {
      tileCoordsBuf?.destroy();
      tileFlagsBuf?.destroy();
      hd1?.destroy();
      hd0?.destroy();
      hc1?.destroy();
      hc0?.destroy();
      rawDepth?.destroy();
      rawColor?.destroy();
      throw err;
    }

    this.#destroyTargets(true);
    this.#fullW = width;
    this.#fullH = height;
    this.#qW = qW;
    this.#qH = qH;
    this.#rawColor = rawColor;
    this.#rawDepth = rawDepth;
    this.#rawColorView = rawColorView;
    this.#rawDepthView = rawDepthView;
    this.#histColor = [hc0, hc1];
    this.#histDepth = [hd0, hd1];
    this.#histColorViews = histColorViews;
    this.#histDepthViews = histDepthViews;
    this.#tileFlagsBytes = tileBufBytes;
    this.#tileFlagsBuf = tileFlagsBuf;
    this.#tileCoordsBuf = tileCoordsBuf;
    this.#histRead = 0;
    this.#resetNext = true;
    this.#boundDepthView = null;
    this.#boundFrameUniforms = null;
    this.#boundShadowView = null;
  }

  #ensureBindGroups(
    device: GPUDevice,
    frameUniforms: GPUBuffer,
    depthView: GPUTextureView,
    shadowView: GPUTextureView,
  ): void {
    if (
      this.#marchBg &&
      this.#reprojBgs &&
      this.#compBgs &&
      this.#boundFrameUniforms === frameUniforms &&
      this.#boundDepthView === depthView &&
      this.#boundShadowView === shadowView
    ) {
      return;
    }
    const noise = this.#noise as CloudNoise;
    const uBuf = this.#uniformBuffer as GPUBuffer;
    const rawC = this.#rawColorView as GPUTextureView;
    const rawD = this.#rawDepthView as GPUTextureView;
    const hc = this.#histColorViews as [GPUTextureView, GPUTextureView];
    const hd = this.#histDepthViews as [GPUTextureView, GPUTextureView];
    const indirectArgsBuf = this.#indirectArgsBuf as GPUBuffer;
    const tileFlagsBuf = this.#tileFlagsBuf as GPUBuffer;
    const tileCoordsBuf = this.#tileCoordsBuf as GPUBuffer;

    this.#marchBg = device.createBindGroup({
      label: 'clouds march bg',
      layout: this.#marchLayout as GPUBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: uBuf } },
        { binding: 2, resource: depthView },
        { binding: 3, resource: noise.shapeView },
        { binding: 4, resource: noise.detailView },
        { binding: 5, resource: noise.weatherView },
        { binding: 6, resource: noise.repeatSampler },
        { binding: 7, resource: noise.clampSampler },
        { binding: 8, resource: rawC },
        { binding: 9, resource: rawD },
      ],
    });
    const makeReprojBg = (readIdx: 0 | 1) => {
      const writeIdx: 0 | 1 = readIdx === 0 ? 1 : 0;
      return device.createBindGroup({
        label: `clouds reproject bg ${readIdx}->${writeIdx}`,
        layout: this.#reprojLayout as GPUBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: uBuf } },
          { binding: 2, resource: rawC },
          { binding: 3, resource: rawD },
          { binding: 4, resource: hc[readIdx] },
          { binding: 5, resource: hd[readIdx] },
          { binding: 6, resource: noise.clampSampler },
          { binding: 7, resource: hc[writeIdx] },
          { binding: 8, resource: hd[writeIdx] },
          { binding: 9, resource: { buffer: indirectArgsBuf } },
          { binding: 10, resource: { buffer: tileFlagsBuf } },
          { binding: 11, resource: { buffer: tileCoordsBuf } },
        ],
      });
    };
    this.#reprojBgs = [makeReprojBg(0), makeReprojBg(1)];

    const makeCompBg = (readIdx: 0 | 1) =>
      device.createBindGroup({
        label: `clouds composite bg ${readIdx}`,
        layout: this.#compLayout as GPUBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: uBuf } },
          { binding: 2, resource: depthView },
          { binding: 3, resource: hc[readIdx] },
          { binding: 4, resource: hd[readIdx] },
          { binding: 5, resource: shadowView },
          { binding: 6, resource: noise.clampSampler },
          { binding: 7, resource: { buffer: tileFlagsBuf } },
        ],
      });
    this.#compBgs = [makeCompBg(0), makeCompBg(1)];

    this.#boundFrameUniforms = frameUniforms;
    this.#boundDepthView = depthView;
    this.#boundShadowView = shadowView;
  }

  #resolveAtmoBindGroup(device: GPUDevice, res: HifiAtmosphereResources | null): GPUBindGroup {
    if (!res) {
      if (this.#atmoLiveBg) {
        this.#atmoLiveBg = null;
        this.#boundAtmoParams = null;
        this.#boundAtmoSkyLight = null;
        this.#boundAtmoTrans = null;
        this.#boundAtmoSkyView = null;
        this.#boundAtmoFroxel = null;
        this.#boundAtmoSampler = null;
      }
      return this.#atmoFallbackBg as GPUBindGroup;
    }
    if (
      !this.#atmoLiveBg ||
      this.#boundAtmoParams !== res.paramsBuffer ||
      this.#boundAtmoSkyLight !== res.skyLightBuffer ||
      this.#boundAtmoTrans !== res.transmittanceView ||
      this.#boundAtmoSkyView !== res.skyView ||
      this.#boundAtmoFroxel !== res.froxelView ||
      this.#boundAtmoSampler !== res.lutSampler
    ) {
      this.#atmoLiveBg = device.createBindGroup({
        label: 'clouds hifi atmosphere bg',
        layout: this.#atmoLayout as GPUBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: res.paramsBuffer } },
          { binding: 1, resource: { buffer: res.skyLightBuffer } },
          { binding: 2, resource: res.transmittanceView },
          { binding: 3, resource: res.skyView },
          { binding: 4, resource: res.froxelView },
          { binding: 5, resource: res.lutSampler },
        ],
      });
      this.#boundAtmoParams = res.paramsBuffer;
      this.#boundAtmoSkyLight = res.skyLightBuffer;
      this.#boundAtmoTrans = res.transmittanceView;
      this.#boundAtmoSkyView = res.skyView;
      this.#boundAtmoFroxel = res.froxelView;
      this.#boundAtmoSampler = res.lutSampler;
    }
    return this.#atmoLiveBg;
  }

  #buildFallbackPrevVp(
    ctx: FrameContext,
    ring: RingSpec,
  ): { useFallback: boolean; jumped: boolean } {
    const out = this.#fallbackVpOut;
    const v = ctx.view;
    const safeW = Number.isFinite(ctx.width) && ctx.width >= 1 ? ctx.width : 1;
    const safeH = Number.isFinite(ctx.height) && ctx.height >= 1 ? ctx.height : 1;
    const aspect = safeW / safeH;
    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const viewFinite =
      Number.isFinite(v.ts0) &&
      Number.isFinite(v.s) &&
      Number.isFinite(v.u) &&
      Number.isFinite(v.h) &&
      Number.isFinite(v.yaw) &&
      Number.isFinite(v.pitch) &&
      Number.isFinite(v.fovRad);
    if (!viewFinite) {
      this.#hasPrevCam = false;
      out.useFallback = false;
      out.jumped = true;
      return out;
    }
    if (!this.#hasPrevCam) {
      this.#prevTs0 = v.ts0;
      this.#prevS = v.s;
      this.#prevU = v.u;
      this.#prevH = v.h;
      this.#prevYaw = v.yaw;
      this.#prevPitch = v.pitch;
      this.#prevFov = v.fovRad;
      this.#prevAspect = aspect;
      this.#prevTimeS = timeS;
      this.#hasPrevCam = true;
      out.useFallback = false;
      out.jumped = true;
      return out;
    }

    let dS = (v.ts0 - this.#prevTs0) * 64 + (v.s - this.#prevS);
    const halfC = Number.isFinite(ring.circumferenceM) ? ring.circumferenceM * 0.5 : 0;
    if (halfC > 0) {
      if (dS > halfC) dS -= ring.circumferenceM;
      else if (dS < -halfC) dS += ring.circumferenceM;
    }
    const dU = v.u - this.#prevU;
    const dH = v.h - this.#prevH;
    const dT = Math.abs(timeS - this.#prevTimeS);
    const movedSq = dS * dS + dU * dU + dH * dH;
    const jumped =
      !Number.isFinite(movedSq) ||
      movedSq > TELEPORT_RESET_M * TELEPORT_RESET_M ||
      dT > TIME_JUMP_RESET_S;
    const camChanged =
      movedSq > 0 ||
      v.yaw !== this.#prevYaw ||
      v.pitch !== this.#prevPitch ||
      v.fovRad !== this.#prevFov ||
      aspect !== this.#prevAspect;

    // Renderer populates ctx.targets and frame.prevViewProj whenever PASS_ORDER.clouds is active
    // (render-hifi-integration, #152). Keep the synthetic unjittered previous matrix strictly for
    // isolated headless callers that invoke CloudsPass.encode() without FrameTargets.
    const useFallback = !ctx.targets && camChanged && !jumped && this.#prevFov > 0;
    if (useFallback) {
      const m = viewProjection(
        this.#prevYaw,
        this.#prevPitch,
        this.#prevFov,
        this.#prevAspect,
        this.#prevVpF64,
      );
      m[12] = (m[12] ?? 0) + (m[0] ?? 0) * dS + (m[4] ?? 0) * dU + (m[8] ?? 0) * dH;
      m[13] = (m[13] ?? 0) + (m[1] ?? 0) * dS + (m[5] ?? 0) * dU + (m[9] ?? 0) * dH;
      m[14] = (m[14] ?? 0) + (m[2] ?? 0) * dS + (m[6] ?? 0) * dU + (m[10] ?? 0) * dH;
      m[15] = (m[15] ?? 0) + (m[3] ?? 0) * dS + (m[7] ?? 0) * dU + (m[11] ?? 0) * dH;
      for (let i = 0; i < 16; i++) this.#uniformData[i] = m[i] ?? 0;
    }

    this.#prevTs0 = v.ts0;
    this.#prevS = v.s;
    this.#prevU = v.u;
    this.#prevH = v.h;
    this.#prevYaw = v.yaw;
    this.#prevPitch = v.pitch;
    this.#prevFov = v.fovRad;
    this.#prevAspect = aspect;
    this.#prevTimeS = timeS;
    out.useFallback = useFallback;
    out.jumped = jumped;
    return out;
  }

  #sanitizedLayer(ring: RingSpec): CloudLayer {
    const out = this.#layerScratch;
    const rawBaseM = Number.isFinite(this.layer.baseM) ? this.layer.baseM : STAND_IN_LAYER.baseM;
    const rawTopM = Number.isFinite(this.layer.topM) ? this.layer.topM : STAND_IN_LAYER.topM;
    fitCloudLayerToRadius(rawBaseM, rawTopM, ring.radiusM, out);
    out.coverage = Number.isFinite(this.layer.coverage)
      ? Math.min(Math.max(this.layer.coverage, 0), 1)
      : 0;
    out.density = Number.isFinite(this.layer.density) ? Math.max(0, this.layer.density) : 0;
    return out;
  }

  #isCloudActive(ring: RingSpec): boolean {
    const layer = this.#sanitizedLayer(ring);
    return (
      this.enabled &&
      Number.isFinite(ring.radiusM) &&
      ring.radiusM > 0 &&
      Number.isFinite(ring.atmosphere.density) &&
      ring.atmosphere.density > 0 &&
      layer.coverage > 0 &&
      layer.density > 0 &&
      layer.topM > layer.baseM
    );
  }

  #resolveSunDir(
    ring: RingSpec,
    camAbsSM: number,
    camUM: number,
    timeS: number,
  ): [number, number, number] {
    const sunDir = this.#sunDirScratch;
    if (this.sunDirOverride) {
      const ox = this.sunDirOverride[0];
      const oy = this.sunDirOverride[1];
      const oz = this.sunDirOverride[2];
      const len =
        Number.isFinite(ox) && Number.isFinite(oy) && Number.isFinite(oz)
          ? Math.hypot(ox, oy, oz)
          : 0;
      if (len > 1e-9) {
        const inv = 1 / len;
        sunDir[0] = ox * inv;
        sunDir[1] = oy * inv;
        sunDir[2] = oz * inv;
      } else {
        sunDir[0] = 0;
        sunDir[1] = 0;
        sunDir[2] = 1;
      }
    } else {
      frameLightAtInto(
        ring,
        camAbsSM,
        camUM,
        Number.isFinite(timeS) ? timeS : 0,
        this.#lightSample,
        this.#cylinderSources,
      );
      sunDir[0] = this.#lightSample.sunDirLocal[0];
      sunDir[1] = this.#lightSample.sunDirLocal[1];
      sunDir[2] = this.#lightSample.sunDirLocal[2];
    }
    return sunDir;
  }

  #resolveCpuSunActive(): boolean {
    if (this.sunDirOverride !== null) {
      return Number.isFinite(this.#sunDirScratch[2]) && this.#sunDirScratch[2] > -0.055;
    }
    if (this.#hasPreparedFrameInputs) {
      return (
        Number.isFinite(this.#sunDirScratch[2]) &&
        this.#sunDirScratch[2] > -0.055 &&
        this.#lightSample.sunVisible > 1e-4
      );
    }
    return true;
  }

  #resolveMarchPipe(
    device: GPUDevice,
    marchPipes: Record<QualityLevel, GPUComputePipeline>,
    level: QualityLevel,
    preset: QualityPreset,
    tier: typeof QUALITY_TIERS.laptop,
    useSun: boolean,
    useDetail: boolean,
    useDissolve: boolean,
  ): GPUComputePipeline {
    const isHero = level === 'hero' ? 1 : 0;
    const presetSlot = preset === 'low' ? 0 : preset === 'medium' ? 1 : preset === 'high' ? 2 : 3;
    const subKey = (useSun ? 4 : 0) | (useDetail ? 2 : 0) | (useDissolve ? 1 : 0);
    const key = (presetSlot << 3) | subKey;
    const cached = this.#marchSpecPipes[key];
    if (cached) return cached;
    const bit = 1 << subKey;
    if (
      ((this.#marchSpecPendingMask[presetSlot] ?? 0) & bit) === 0 &&
      ((this.#marchSpecFailedMask[presetSlot] ?? 0) & bit) === 0 &&
      this.#marchPipeLayout &&
      this.#marchMod &&
      typeof device.createComputePipelineAsync === 'function'
    ) {
      const gen = this.#initGen;
      const layout = this.#marchPipeLayout;
      const module = this.#marchMod;
      this.#marchSpecPendingMask[presetSlot] = (this.#marchSpecPendingMask[presetSlot] ?? 0) | bit;
      try {
        let pending!: Promise<void>;
        pending = device
          .createComputePipelineAsync({
            label: `clouds march ${preset}`,
            layout,
            compute: {
              module,
              entryPoint: 'main',
              constants: {
                CLOUD_STEPS: tier.cloudSteps,
                CLOUD_LIGHT_STEPS: tier.cloudLightSteps,
                CLOUD_DETAIL_LIGHT_STEPS: isHero ? 2 : 1,
                CLOUD_MAX_EMPTY_STRIDE: isHero ? 4 : 2,
                CLOUD_USE_SUN: useSun ? 1 : 0,
                CLOUD_USE_DETAIL: useDetail ? 1 : 0,
                CLOUD_USE_FAR_DISSOLVE: useDissolve ? 1 : 0,
              },
            },
          })
          .then(
            (pipe) => {
              this.#marchSpecPendingMask[presetSlot] =
                (this.#marchSpecPendingMask[presetSlot] ?? 0) & ~bit;
              if (this.#initGen !== gen || this.#device !== device) return;
              this.#marchSpecPipes[key] = pipe;
            },
            () => {
              this.#marchSpecPendingMask[presetSlot] =
                (this.#marchSpecPendingMask[presetSlot] ?? 0) & ~bit;
              if (this.#initGen === gen && this.#device === device) {
                this.#marchSpecFailedMask[presetSlot] =
                  (this.#marchSpecFailedMask[presetSlot] ?? 0) | bit;
              }
            },
          )
          .finally(() => {
            this.#pendingSpecPromises.delete(pending);
          });
        this.#pendingSpecPromises.add(pending);
      } catch {
        this.#marchSpecPendingMask[presetSlot] =
          (this.#marchSpecPendingMask[presetSlot] ?? 0) & ~bit;
        this.#marchSpecFailedMask[presetSlot] = (this.#marchSpecFailedMask[presetSlot] ?? 0) | bit;
      }
    }
    return marchPipes[level];
  }

  #resolveCompOverlayPipe(
    device: GPUDevice,
    readOnlyDepth: boolean,
    fallback: GPURenderPipeline,
  ): GPURenderPipeline {
    const existing = readOnlyDepth ? this.#compPipeReadOnlyOverlay : this.#compPipeOverlay;
    if (existing) return existing;
    const bit = readOnlyDepth ? 2 : 1;
    if (
      (this.#compOverlayPendingMask & bit) === 0 &&
      (this.#compOverlayFailedMask & bit) === 0 &&
      this.#compPipeLayout &&
      this.#compMod &&
      typeof device.createRenderPipelineAsync === 'function'
    ) {
      const gen = this.#initGen;
      const layout = this.#compPipeLayout;
      const module = this.#compMod;
      this.#compOverlayPendingMask |= bit;
      try {
        let pending!: Promise<void>;
        pending = device
          .createRenderPipelineAsync({
            label: readOnlyDepth
              ? 'clouds composite (ro-depth, overlay)'
              : 'clouds composite (overlay)',
            layout,
            vertex: {
              module,
              entryPoint: 'vs',
              buffers: [
                {
                  arrayStride: 4,
                  stepMode: 'instance',
                  attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32' }],
                },
              ],
            },
            fragment: {
              module,
              entryPoint: 'fs',
              constants: { CLOUD_SHADOW_OVERLAY: 1 },
              targets: [
                {
                  format: SCENE_COLOR_FORMAT,
                  blend: {
                    color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
                    alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
                  },
                },
              ],
            },
            primitive: { topology: 'triangle-strip' },
            ...(readOnlyDepth ? { depthStencil: READ_ONLY_DEPTH_STENCIL } : {}),
          })
          .then(
            (pipe) => {
              this.#compOverlayPendingMask &= ~bit;
              if (this.#initGen !== gen || this.#device !== device) return;
              if (readOnlyDepth) this.#compPipeReadOnlyOverlay = pipe;
              else this.#compPipeOverlay = pipe;
            },
            () => {
              this.#compOverlayPendingMask &= ~bit;
              if (this.#initGen === gen && this.#device === device) {
                this.#compOverlayFailedMask |= bit;
              }
            },
          )
          .finally(() => {
            this.#pendingSpecPromises.delete(pending);
          });
        this.#pendingSpecPromises.add(pending);
      } catch {
        this.#compOverlayPendingMask &= ~bit;
        this.#compOverlayFailedMask |= bit;
      }
    }
    return fallback;
  }

  /**
   * Computes `frame.cloudShadow` before `Renderer` uploads `FrameUniforms`, so lit passes
   * sampling `ShadowResources` see current-frame cloud shadow coordinates with zero 1-frame lag.
   */
  prepareFrameUniforms(
    ring: RingSpec,
    view: Readonly<ViewState>,
    timeS: number,
    quality: Quality,
    inputs: UniformInputs,
  ): void {
    const shadow = this.#shadow;
    if (!shadow || !this.#device || !this.#isCloudActive(ring)) {
      inputs.cloudShadow = undefined;
      return;
    }
    const rawAbsS = absS(view);
    const camAbsSM = Number.isFinite(rawAbsS) ? rawAbsS : 0;
    const camUM = Number.isFinite(view.u) ? view.u : 0;
    const camHM = Number.isFinite(view.h) ? view.h : 0;
    const sunDir = this.#resolveSunDir(ring, camAbsSM, camUM, timeS);
    this.#hasPreparedFrameInputs = true;
    if (!Number.isFinite(sunDir[2]) || sunDir[2] < CLOUD_SHADOW_MIN_SUN_Z) {
      inputs.cloudShadow = undefined;
      return;
    }
    const level = QUALITY_LEVEL_OF[quality];
    const size = shadow.targetSize(level);
    const texelM = shadow.extentM / size;
    const centreX = Math.round(camAbsSM / texelM) * texelM - camAbsSM;
    const centreY = Math.round(camUM / texelM) * texelM - camUM;
    cloudShadowMatrix(sunDir, -camHM, centreX, centreY, shadow.extentM, this.#cloudShadowMatrix);
    inputs.cloudShadow = this.#cloudShadowMatrix;
  }

  /**
   * Runs weather + cloud transmittance compute ahead of opaque passes (`terrain`, `trees`,
   * `groundcover`, `water`) so `ShadowResources` holds this frame's cloud shadow texture before
   * any surface shader invokes `shadowAt(...)`.
   */
  prepareShadows(ctx: FrameContext): void {
    const device = this.#device;
    const noise = this.#noise;
    const shadow = this.#shadow;
    if (!device || !noise || !shadow) return;
    const ring = ctx.ring ?? this.#ring;
    if (!ring) return;
    const tStart = performance.now();
    this.#prepareShadowStep(ctx, device, noise, shadow, ring);
    this.#preparedShadowCpuMs = performance.now() - tStart;
    this.#preparedShadowSeq = (ctx as HifiFrameContext).frameSeq ?? -1;
  }

  /**
   * Dispatches quarter-res march and temporal reprojection compute passes before
   * `[PASS_ORDER.water .. PASS_ORDER.resolve)` opens its shared `ctx.colorView` pass,
   * allowing water (order 280), aerial-perspective apply (order 300), and cloud composite
   * (order 310) to share one render pass on Apple TBDR GPUs when depthless.
   */
  preparePreComposite(ctx: FrameContext): void {
    const device = this.#device;
    const noise = this.#noise;
    const shadow = this.#shadow;
    const marchPipes = this.#marchPipes;
    const reprojPipe = this.#reprojPipe;
    const compPipe = this.#compPipe;
    const uBuf = this.#uniformBuffer;
    if (!device || !noise || !shadow || !marchPipes || !reprojPipe || !compPipe || !uBuf) return;
    const ring = ctx.ring ?? this.#ring;
    if (!ring) return;
    const tStart = performance.now();
    this.#prepareComputeStep(ctx, device, noise, shadow, marchPipes, reprojPipe, uBuf, ring);
    this.#preparedCompCpuMs = this.#lastPriorShadowCpuMs + (performance.now() - tStart);
    this.#preparedCompSeq = (ctx as HifiFrameContext).frameSeq ?? -1;
  }

  #prepareShadowStep(
    ctx: FrameContext,
    device: GPUDevice,
    noise: CloudNoise,
    shadow: CloudShadowMap,
    ring: RingSpec,
  ): boolean {
    const level = QUALITY_LEVEL_OF[ctx.quality];
    const layer = this.#sanitizedLayer(ring);
    const active =
      this.enabled &&
      Number.isFinite(ring.radiusM) &&
      ring.radiusM > 0 &&
      Number.isFinite(ring.atmosphere.density) &&
      ring.atmosphere.density > 0 &&
      layer.coverage > 0 &&
      layer.density > 0 &&
      layer.topM > layer.baseM;
    this.#preparedActive = active;
    if (!active) {
      this.#shadows?.setCloudShadow(null);
      if (!this.#lastShadowCleared) {
        if (shadow.view) CloudShadowResources.for(device).reset(shadow.view);
        const si = this.#shadowInputScratch;
        si.noise = noise;
        si.layer = layer;
        si.level = level;
        si.sunDir = this.#sunDirScratch;
        si.enabled = false;
        si.camAbsSM = 0;
        si.camUM = 0;
        si.camHM = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
        si.shapeOffsetU = 0;
        si.shapeOffsetV = 0;
        si.typeModStrength = Number.isFinite(this.typeModStrength) ? this.typeModStrength : 1;
        shadow.encode(ctx.encoder, si);
        this.#lastShadowCleared = true;
      }
      return false;
    }

    this.#lastShadowCleared = false;
    const rawAbsS = absS(ctx.view);
    const camAbsSM = Number.isFinite(rawAbsS) ? rawAbsS : 0;
    const camUM = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camHM = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const rawTimeS = this.windTimeOverrideS ?? ctx.timeS;
    const finiteWindTimeS = Number.isFinite(rawTimeS) ? rawTimeS : 0;
    let windTimeS = finiteWindTimeS;
    let sunTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    if (this.#reducedMotion) {
      if (this.#frozenWindTimeS === null) this.#frozenWindTimeS = finiteWindTimeS;
      if (this.#frozenSunTimeS === null) this.#frozenSunTimeS = sunTimeS;
      windTimeS = this.#frozenWindTimeS;
      sunTimeS = this.#frozenSunTimeS;
    }
    const windMpsS = Number.isFinite(this.windMps[0]) ? this.windMps[0] : 0;
    const windMpsU = Number.isFinite(this.windMps[1]) ? this.windMps[1] : 0;
    const windWeatherS = windTimeS * (windMpsS * 0.6);
    const windWeatherU = windTimeS * (windMpsU * 0.6);
    const windShapeS = windTimeS * windMpsS;
    const windShapeU = windTimeS * windMpsU;
    const typeModStrength = Number.isFinite(this.typeModStrength)
      ? Math.min(Math.max(this.typeModStrength, 0), 1)
      : 1;
    const seed = weatherSeedFromRing(ring.seed);

    const horizon = cloudHorizonRange(camHM, ring.radiusM, noise.weatherExtentM);
    const wi = this.#weatherInputScratch;
    wi.camAbsSM = camAbsSM;
    wi.camUM = camUM;
    wi.windOffsetSM = windWeatherS;
    wi.windOffsetUM = windWeatherU;
    wi.coverage = layer.coverage;
    wi.seed = seed;
    wi.weatherExtentM = horizon.weatherExtentM;
    noise.updateWeather(ctx.encoder, wi);

    const shapeOffsetU =
      wrapPeriod(wrapPeriod(camAbsSM, SHAPE_PERIOD_M) + windShapeS, SHAPE_PERIOD_M) /
      SHAPE_PERIOD_M;
    const shapeOffsetV =
      wrapPeriod(wrapPeriod(camUM, SHAPE_PERIOD_M) + windShapeU, SHAPE_PERIOD_M) / SHAPE_PERIOD_M;
    const detailOffsetU =
      wrapPeriod(wrapPeriod(camAbsSM, DETAIL_PERIOD_M) + windShapeS * 1.5, DETAIL_PERIOD_M) /
      DETAIL_PERIOD_M;
    const detailOffsetV =
      wrapPeriod(wrapPeriod(camUM, DETAIL_PERIOD_M) + windShapeU * 1.5, DETAIL_PERIOD_M) /
      DETAIL_PERIOD_M;

    const sunDir = this.#resolveSunDir(ring, camAbsSM, camUM, sunTimeS);
    const si = this.#shadowInputScratch;
    si.noise = noise;
    si.layer = layer;
    si.level = level;
    si.sunDir = sunDir;
    si.enabled = true;
    si.camAbsSM = camAbsSM;
    si.camUM = camUM;
    si.camHM = camHM;
    si.shapeOffsetU = shapeOffsetU;
    si.shapeOffsetV = shapeOffsetV;
    si.typeModStrength = typeModStrength;
    shadow.encode(ctx.encoder, si);

    const shadowActive = sunDir[2] >= CLOUD_SHADOW_MIN_SUN_Z;
    this.#shadows?.setCloudShadow(shadowActive ? (shadow.view ?? null) : null);

    this.#preparedShapeOffsetU = shapeOffsetU;
    this.#preparedShapeOffsetV = shapeOffsetV;
    this.#preparedDetailOffsetU = detailOffsetU;
    this.#preparedDetailOffsetV = detailOffsetV;
    return true;
  }

  #prepareComputeStep(
    ctx: FrameContext,
    device: GPUDevice,
    noise: CloudNoise,
    shadow: CloudShadowMap,
    marchPipes: Record<QualityLevel, GPUComputePipeline>,
    reprojPipe: GPUComputePipeline,
    uBuf: GPUBuffer,
    ring: RingSpec,
  ): boolean {
    const frameSeq = (ctx as HifiFrameContext).frameSeq;
    const preRun = frameSeq !== undefined && this.#preparedShadowSeq === frameSeq;
    const priorCpuMs = preRun ? this.#preparedShadowCpuMs : 0;
    this.#lastPriorShadowCpuMs = priorCpuMs;
    this.#preparedShadowSeq = -1;
    this.#preparedShadowCpuMs = 0;
    this.#flushRetired();

    const active = preRun
      ? this.#preparedActive
      : this.#prepareShadowStep(ctx, device, noise, shadow, ring);
    if (!active) {
      this.#lastUploadedBytes = 0;
      this.stats.active = false;
      this.stats.usingHifiAtmosphere = false;
      if (this.#rawColor) {
        this.#destroyTargets(false);
        this.stats.quarterWidth = 0;
        this.stats.quarterHeight = 0;
      }
      this.resetHistory();
      this.#preparedCompActive = false;
      this.#preparedCompScissorH = 0;
      this.#preparedCompUseSparse = 0;
      return false;
    }
    this.stats.active = true;

    const hifiCtx = ctx as HifiFrameContext;
    const level = QUALITY_LEVEL_OF[ctx.quality];
    const preset: QualityPreset = hifiCtx.preset ?? (level === 'hero' ? 'high' : 'low');
    const tier = hifiCtx.tierSettings ?? QUALITY_TIERS[level];
    const layer = this.#sanitizedLayer(ring);
    const baseM = layer.baseM;
    const topM = layer.topM;
    const coverage = layer.coverage;
    const density = layer.density;
    const camHM = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const typeModStrength = Number.isFinite(this.typeModStrength)
      ? Math.min(Math.max(this.typeModStrength, 0), 1)
      : 1;
    const shapeOffsetU = this.#preparedShapeOffsetU;
    const shapeOffsetV = this.#preparedShapeOffsetV;
    const detailOffsetU = this.#preparedDetailOffsetU;
    const detailOffsetV = this.#preparedDetailOffsetV;

    // 3. Allocate quarter-res march & ping-pong history targets on resize / TAA dynres change.
    const rawW = ctx.targets?.internalWidth ?? ctx.width;
    const rawH = ctx.targets?.internalHeight ?? ctx.height;
    const safeWidth = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 1;
    const safeHeight = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 1;
    this.#ensureTargets(device, safeWidth, safeHeight, tier.cloudScale);
    this.#ensureBindGroups(device, ctx.frameUniforms, ctx.depthView, shadow.view as GPUTextureView);

    const hifiRes = this.#findAtmosphereResources(ctx);
    const usingHifi = hifiRes !== null;
    const atmoBg = this.#resolveAtmoBindGroup(device, hifiRes);
    const hifiToggled = usingHifi !== this.#prevUsingHifi;
    this.#prevUsingHifi = usingHifi;
    this.stats.usingHifiAtmosphere = usingHifi;

    const vpRes = this.#buildFallbackPrevVp(ctx, ring);
    const useFallback = vpRes.useFallback;
    const jumped = vpRes.jumped;
    const reset = this.#resetNext || jumped || hifiToggled || !this.reprojectEnabled;
    if (reset) this.stats.historyResets++;
    this.#resetNext = false;

    const R = ring.radiusM;
    const rc = 1 - camHM / R;
    const cBaseOverR = shellConstantM(baseM, camHM, R) / R;
    const cTopOverR = shellConstantM(topM, camHM, R) / R;
    const airThicknessM = ringAirThicknessM(ring);
    const verticalTau = skyVerticalTau(ring);

    const u = this.#uniformData;
    // Indices 0..15 hold fallbackPrevViewProj (already written above when useFallback is true).
    u[16] = baseM;
    u[17] = topM;
    u[18] = coverage;
    u[19] = density;
    u[20] = camHM;
    u[21] = R;
    u[22] = rc;
    u[23] = cBaseOverR;
    u[24] = cTopOverR;
    u[25] = verticalTau;
    u[26] = airThicknessM > 0 ? 1 / airThicknessM : 0;
    u[27] = airThicknessM;
    const horizon = cloudHorizonRange(camHM, ring.radiusM, noise.weatherExtentM);
    const activeWeatherExtentM =
      Number.isFinite(noise.activeWeatherExtentM) && noise.activeWeatherExtentM > 0
        ? noise.activeWeatherExtentM
        : noise.weatherExtentM;
    u[28] = noise.centreRelS;
    u[29] = noise.centreRelU;
    u[30] = 1 / activeWeatherExtentM;
    u[31] = typeModStrength;
    u[32] = shapeOffsetU;
    u[33] = shapeOffsetV;
    u[34] = detailOffsetU;
    u[35] = detailOffsetV;
    u[36] = this.#fullW;
    u[37] = this.#fullH;
    u[38] = this.#qW;
    u[39] = this.#qH;
    u[40] = 1 / this.#fullW;
    u[41] = 1 / this.#fullH;
    u[42] = 1 / this.#qW;
    u[43] = 1 / this.#qH;
    const t0 = ring.atmosphere.tintRGB[0];
    const t1 = ring.atmosphere.tintRGB[1];
    const t2 = ring.atmosphere.tintRGB[2];
    u[44] = Number.isFinite(t0) ? Math.min(Math.max(t0, 0), 4) : 1;
    u[45] = Number.isFinite(t1) ? Math.min(Math.max(t1, 0), 4) : 1;
    u[46] = Number.isFinite(t2) ? Math.min(Math.max(t2, 0), 4) : 1;
    u[47] = 1 / (2 * Math.max(1, R - camHM));
    u[48] = this.#reducedMotion ? 1 : this.reprojectEnabled ? tier.cloudHistoryFrames : 1;
    u[49] = reset ? 1 : 0;
    u[50] = useFallback ? 1 : 0;
    u[51] = this.#reducedMotion ? 0 : this.#frameSlot;
    u[52] = this.shadowOverlay ? 1 : 0;
    u[53] = this.detailEnabled ? 1 : 0;
    u[54] = this.#reducedMotion ? 0 : this.jitterEnabled ? 1 : 0;
    u[55] = Math.max(0, baseM - camHM);
    // Compute horizon clip row when camera is below the cloud base and shadowOverlay is off,
    // so below-horizon tiles (dir.z <= 0, guaranteed cloud-free on a concave ring) are never rasterized.
    let scissorH = this.#fullH;
    if (!this.shadowOverlay && camHM < baseM) {
      const fov = ctx.view.fovRad;
      const pitch = ctx.view.pitch;
      if (Number.isFinite(fov) && fov > 0.01 && fov < Math.PI - 0.01 && Number.isFinite(pitch)) {
        const halfFov = fov * 0.5;
        if (pitch < Math.PI * 0.5 - halfFov) {
          const yHorizon = (0.5 + (0.5 * Math.tan(pitch)) / Math.tan(halfFov)) * this.#fullH;
          scissorH = Math.min(this.#fullH, Math.max(0, Math.ceil(yHorizon) + 8));
        }
      }
    }
    const bottomClipY = Math.max(-1, Math.min(1, 1 - (2 * scissorH) / Math.max(1, this.#fullH)));
    const useSparse =
      !this.shadowOverlay &&
      this.#fullW <= this.#qW * 6 &&
      this.#fullH <= this.#qH * 6 &&
      this.#fullW <= 65535 * 32 &&
      this.#fullH <= 65535 * 32
        ? 1
        : 0;
    u[56] = usingHifi ? 1 : 0;
    u[57] = bottomClipY;
    u[58] = scissorH;
    u[59] = useSparse;
    u[60] = horizon.maxDistM;
    u[61] = horizon.fadeStartM;
    u[62] = horizon.fadeEndM;
    u[63] = horizon.horizonDissolve;
    if (!this.#reducedMotion) {
      this.#frameSlot = (this.#frameSlot + 1) & 63;
    }

    const prevU = this.#lastUploadedUniforms;
    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < PASS_UNIFORM_FLOATS; i++) {
        if (u[i] !== prevU[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      prevU.set(u);
      this.#hasUploadedUniforms = true;
      device.queue.writeBuffer(uBuf, 0, u.buffer, u.byteOffset, PASS_UNIFORM_BYTES);
      this.#lastUploadedBytes = PASS_UNIFORM_BYTES;
    } else {
      this.#lastUploadedBytes = 0;
    }

    const wgX = Math.ceil(this.#qW / 8);
    const wgY = Math.ceil(this.#qH / 8);
    const marchWgX = Math.ceil(this.#qW / 16);
    const activeQRows =
      scissorH <= 0
        ? 0
        : scissorH >= this.#fullH
          ? this.#qH
          : Math.min(this.#qH, Math.ceil((scissorH * this.#qH) / this.#fullH) + 2);
    // Keep march one extra row deeper than WGSL activeQRows so f32 vs f64 ceil() rounding never exposes an unmarched row.
    const marchRows = activeQRows === 0 ? 0 : Math.min(this.#qH, activeQRows + 1);
    const marchWgY = marchRows === 0 ? 0 : Math.ceil(marchRows / 2);

    // 4-5. Quarter-resolution volumetric march + temporal reprojection and sparse 32x32 tile
    // classification fused into one shared GPUComputePassEncoder (eliminates a Metal compute
    // command-encoder boundary + flush every frame; clearBuffer runs beforehand since march does
    // not bind tileFlagsBuf or indirectArgsBuf).
    const readIdx = this.#histRead as 0 | 1;
    const writeIdx: 0 | 1 = readIdx === 0 ? 1 : 0;
    const reprojRows = Math.min(this.#qH, Math.max(activeQRows, this.#histWrittenMaxQY[writeIdx]));
    const reprojWgY = reprojRows === 0 ? 0 : Math.min(wgY, Math.ceil(reprojRows / 8));
    if (useSparse === 1 && reprojWgY > 0) {
      ctx.encoder.clearBuffer(this.#tileFlagsBuf as GPUBuffer, 0, this.#tileFlagsBytes);
      ctx.encoder.clearBuffer(this.#indirectArgsBuf as GPUBuffer, 4, 4);
    }
    if (marchWgY > 0 || reprojWgY > 0) {
      const marchPipe =
        marchWgY > 0
          ? this.#resolveMarchPipe(
              device,
              marchPipes,
              level,
              preset,
              tier,
              this.#resolveCpuSunActive(),
              this.detailEnabled,
              horizon.horizonDissolve > 0,
            )
          : null;
      const computePass = ctx.encoder.beginComputePass(this.#computePassDesc);
      try {
        if (marchPipe) {
          computePass.setPipeline(marchPipe);
          computePass.setBindGroup(0, this.#marchBg as GPUBindGroup);
          computePass.setBindGroup(1, atmoBg);
          computePass.dispatchWorkgroups(marchWgX, marchWgY, 1);
        }
        if (reprojWgY > 0) {
          computePass.setPipeline(reprojPipe);
          computePass.setBindGroup(0, (this.#reprojBgs as [GPUBindGroup, GPUBindGroup])[readIdx]);
          computePass.dispatchWorkgroups(wgX, reprojWgY, 1);
        }
      } finally {
        computePass.end();
      }
    }
    this.#histWrittenMaxQY[writeIdx] = activeQRows;
    this.#histRead = writeIdx;
    this.stats.quarterWidth = this.#qW;
    this.stats.quarterHeight = this.#qH;
    this.stats.shadowMapSize = shadow.size;
    this.stats.weatherUpdates = noise.weatherUpdates;
    this.#preparedCompActive = true;
    this.#preparedCompScissorH = scissorH;
    this.#preparedCompUseSparse = useSparse;
    this.#preparedCompWriteIdx = writeIdx;
    return true;
  }

  encode(ctx: FrameContext): void {
    const device = this.#device;
    const noise = this.#noise;
    const shadow = this.#shadow;
    const marchPipes = this.#marchPipes;
    const reprojPipe = this.#reprojPipe;
    const compPipe = this.#compPipe;
    const uBuf = this.#uniformBuffer;
    if (!device || !noise || !shadow || !marchPipes || !reprojPipe || !compPipe || !uBuf) return;
    const tStart = performance.now();
    const ring = ctx.ring ?? this.#ring;
    if (!ring) return;

    const frameSeq = (ctx as HifiFrameContext).frameSeq;
    const compPreRun = frameSeq !== undefined && this.#preparedCompSeq === frameSeq;
    let priorCpuMs: number;
    let active: boolean;
    if (compPreRun) {
      priorCpuMs = this.#preparedCompCpuMs;
      this.#preparedCompSeq = -1;
      this.#preparedCompCpuMs = 0;
      active = this.#preparedCompActive;
    } else {
      active = this.#prepareComputeStep(
        ctx,
        device,
        noise,
        shadow,
        marchPipes,
        reprojPipe,
        uBuf,
        ring,
      );
      priorCpuMs = this.#lastPriorShadowCpuMs;
    }
    if (!active) {
      this.stats.lastEncodeCpuMs = priorCpuMs + (performance.now() - tStart);
      return;
    }

    const scissorH = this.#preparedCompScissorH;
    const useSparse = this.#preparedCompUseSparse;
    const writeIdx = this.#preparedCompWriteIdx;

    // 6. Full-resolution bilateral depth-aware upsample and composite into ctx.colorView.
    if (scissorH > 0) {
      const shared = (ctx as HifiFrameContext).sharedColorPass;
      const baseCompPipe = this.shadowOverlay
        ? this.#resolveCompOverlayPipe(device, false, compPipe)
        : compPipe;
      const baseRoCompPipe = this.shadowOverlay
        ? this.#resolveCompOverlayPipe(device, true, this.#compPipeReadOnly as GPURenderPipeline)
        : this.#compPipeReadOnly;
      const sharedPipe = resolveSharedColorPipeline(shared, baseCompPipe, baseRoCompPipe);
      const useShared = sharedPipe !== null;
      if (!useShared) {
        this.#colorAttachment.view = ctx.colorView;
      }
      let compPass: GPURenderPassEncoder | null = null;
      try {
        if (useShared) {
          compPass = (shared as SharedColorPass).encoder;
          applySharedColorViewport(
            compPass,
            ctx.targets?.internalWidth,
            ctx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
        } else {
          compPass = ctx.encoder.beginRenderPass(this.#compPassDesc);
          applySharedColorViewport(
            compPass,
            ctx.targets?.internalWidth,
            ctx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
        }
        if (scissorH < this.#fullH && typeof compPass.setScissorRect === 'function') {
          compPass.setScissorRect(0, 0, this.#fullW, scissorH);
        }
        compPass.setPipeline(sharedPipe ?? baseCompPipe);
        compPass.setBindGroup(0, (this.#compBgs as [GPUBindGroup, GPUBindGroup])[writeIdx]);
        if (useSparse === 1) {
          compPass.setVertexBuffer(0, this.#tileCoordsBuf as GPUBuffer);
          compPass.drawIndirect(this.#indirectArgsBuf as GPUBuffer, 0);
        } else {
          compPass.setVertexBuffer(0, this.#fullQuadInstanceBuf as GPUBuffer);
          compPass.draw(4, 1);
        }
      } finally {
        if (useShared) {
          if (compPass && scissorH < this.#fullH && typeof compPass.setScissorRect === 'function') {
            compPass.setScissorRect(0, 0, this.#fullW, this.#fullH);
          }
        } else {
          try {
            compPass?.end();
          } finally {
            this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          }
        }
      }
    }

    this.stats.lastEncodeCpuMs = priorCpuMs + (performance.now() - tStart);
  }

  destroy(): void {
    this.#initGen++;
    this.#destroyTargets(false);
    this.#drainRetired();
    if (this.#shadows) {
      this.#shadows.setCloudShadow(null);
      this.#shadows.release();
      this.#shadows = null;
    }
    this.#shadow?.destroy();
    this.#noise?.destroy();
    this.#uniformBuffer?.destroy();
    this.#indirectArgsBuf?.destroy();
    this.#fullQuadInstanceBuf?.destroy();
    this.#fallbackAtmoParams?.destroy();
    this.#fallbackSkyLight?.destroy();
    this.#fallbackTex2d?.destroy();
    this.#fallbackTex3d?.destroy();
    this.#shadow = null;
    this.#noise = null;
    this.#shadowInputScratch.noise = undefined as unknown as CloudNoise;
    this.#uniformBuffer = null;
    this.#indirectArgsBuf = null;
    this.#fullQuadInstanceBuf = null;
    this.#fallbackAtmoParams = null;
    this.#fallbackSkyLight = null;
    this.#fallbackTex2d = null;
    this.#fallbackTex3d = null;
    this.#atmoLayout = null;
    this.#atmoFallbackBg = null;
    this.#atmoLiveBg = null;
    this.#boundAtmoParams = null;
    this.#boundAtmoSkyLight = null;
    this.#boundAtmoTrans = null;
    this.#boundAtmoSkyView = null;
    this.#boundAtmoFroxel = null;
    this.#boundAtmoSampler = null;
    this.#prevUsingHifi = false;
    this.#marchPipes = null;
    for (let i = 0; i < this.#marchSpecPipes.length; i++) {
      this.#marchSpecPipes[i] = null;
    }
    this.#marchSpecPendingMask.fill(0);
    this.#marchSpecFailedMask.fill(0);
    this.#pendingSpecPromises.clear();
    this.#usingF16 = false;
    this.#usingF16Reproj = false;
    this.#usingSubgroupReproj = false;
    this.#lastUploadedBytes = 0;
    this.#hasUploadedUniforms = false;
    this.#frozenWindTimeS = null;
    this.#frozenSunTimeS = null;
    this.#marchPipeLayout = null;
    this.#compPipeLayout = null;
    this.#marchMod = null;
    this.#compMod = null;
    this.#reprojPipe = null;
    this.#compPipe = null;
    this.#compPipeReadOnly = null;
    this.#compPipeOverlay = null;
    this.#compPipeReadOnlyOverlay = null;
    this.#compOverlayPendingMask = 0;
    this.#compOverlayFailedMask = 0;
    this.#hasPreparedFrameInputs = false;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#ring = null;
    this.#lastShadowCleared = false;
    this.#preparedShadowSeq = -1;
    this.#preparedShadowCpuMs = 0;
    this.#preparedCompSeq = -1;
    this.#preparedCompCpuMs = 0;
    this.#preparedCompActive = false;
    this.#preparedActive = false;
  }
}

/** Factory matching RenderPassFactory for explicit wiring in workbenches and tests. */
export function createCloudsPass(opts?: CloudsPassOptions): CloudsPass {
  return new CloudsPass(opts);
}

const factory: RenderPassFactory = () => new CloudsPass();
export default factory;
