// Split compute shaders for Hillaire (2020) LUT stages so each stage's bind group binds
// only its own read textures and write-only storage target (zero WebGPU read/write conflicts).
import { LIGHT_KIND_CYLINDER_SOURCES } from '@arcward/light';
import { SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import commonWgsl from './common.wgsl?raw';
import { hifiPrecisionHeaderWgsl } from './wgsl-precision.ts';

/**
 * WGSL, after `SKY_LIGHT_WGSL` and `common.wgsl`: `hifiMultiScatterScale(u)` scales the multiple-scattered light of the sky-view table and the froxels. Under the ring's own scheme it is exactly 1, so `ms * hifiMultiScatterScale(u)` equals `ms` bit for bit: the multiple-scattering table already carries the sun's elevation. Under a closed cylinder's own sources (`u.light0.x` is `LIGHT_KIND_CYLINDER_SOURCES`, packed by `packHifiAtmosUniforms` with the flag) it is the camera's `skyLight` from the block (the flux the sources admit, down to the habitat's night floor), because that table, built from the overhead lamp's or beam's elevation alone, would otherwise light the air whether the sources are on or off. Uniform per dispatch: call it once, outside the march.
 */
export const HIFI_MULTI_SCATTER_SCALE_WGSL: string = /* wgsl */ `
fn hifiMultiScatterScale(u: HifiAtmosUniforms) -> f32 {
  if (u.light0.x < ${LIGHT_KIND_CYLINDER_SOURCES - 0.5}) {
    return 1.0;
  }
  let camLight = lightSampleAtVec4x4(u.light0, u.light1, u.light2, u.light3, u.cam1.x, u.geom.z);
  return clamp(camLight.skyLight, 0.0, 1.0);
}
`;

/** Builds the transmittance LUT compute shader (optical-depth integration stays in `f32`). */
export function buildHifiTransShaderWgsl(useF16 = false): string {
  return /* wgsl */ `
${hifiPrecisionHeaderWgsl(useF16)}
${commonWgsl}
@group(0) @binding(0) var<uniform> u: HifiAtmosUniforms;
@group(0) @binding(1) var transOut: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn buildTransmittance(@builtin(global_invocation_id) id: vec3<u32>) {
  let dim = textureDimensions(transOut);
  if (id.x >= dim.x || id.y >= dim.y) {
    return;
  }
  let airM = u.slab0.x;
  if (u.flags.y > 0.5 || airM <= 0.0) {
    textureStore(transOut, vec2<i32>(id.xy), vec4<f32>(1.0));
    return;
  }
  let uCoord = f32(id.x) / f32(max(dim.x - 1u, 1u));
  let vCoord = f32(id.y) / f32(max(dim.y - 1u, 1u));
  let hMetres = vCoord * airM;
  let cosZ = hifiUToTransCos(uCoord);
  let distM = hifiTransSlabDist(hMetres, cosZ, airM);
  let steps = max(i32(u.tier.x), 8);
  let dt = distM / f32(steps);
  let effCos = select(cosZ * 0.25, cosZ, cosZ >= 0.0);
  let yStep = effCos * dt;
  let invRayHLog2 = select(0.0, -1.44269504 / max(u.slab0.y, 1.0), u.slab0.y > 0.0);
  let invMieHLog2 = select(0.0, -1.44269504 / max(u.slab0.z, 1.0), u.slab0.z > 0.0);
  let invOzW = select(0.0, 1.0 / max(u.slab1.x, 1.0), u.slab1.x > 0.0);
  let ozPeak = u.slab0.w;

  var tauSum = vec3<f32>(0.0);
  var yCur = hMetres + yStep * 0.5;
  for (var i = 0; i < steps; i++) {
    let y = clamp(yCur, 0.0, airM);
    yCur += yStep;
    let rayD = select(0.0, exp2(y * invRayHLog2), invRayHLog2 < 0.0);
    let mieD = select(0.0, exp2(y * invMieHLog2), invMieHLog2 < 0.0);
    let ozD = select(0.0, max(0.0, 1.0 - abs(y - ozPeak) * invOzW), invOzW > 0.0);
    tauSum += u.ray.xyz * rayD + vec3<f32>(u.ext.w * mieD) + u.ext.xyz * ozD;
  }
  textureStore(transOut, vec2<i32>(id.xy), vec4<f32>(exp2(tauSum * (-1.44269504 * dt)), 1.0));
}
`;
}

/**
 * Builds the multiple-scattering LUT compute shader. Keeps optical-depth integration in `f32`
 * while halving workgroup reduction storage (`msSharedL2`, `msSharedF`) with `shader-f16`.
 */
export function buildHifiMsShaderWgsl(useF16 = false): string {
  return /* wgsl */ `
${hifiPrecisionHeaderWgsl(useF16)}
${commonWgsl}
@group(0) @binding(0) var<uniform> u: HifiAtmosUniforms;
@group(0) @binding(1) var lutSampler: sampler;
@group(0) @binding(2) var transTexIn: texture_2d<f32>;
@group(0) @binding(3) var msOut: texture_storage_2d<rgba16float, write>;

var<workgroup> msSharedL2: array<fvec3, 64>;
var<workgroup> msSharedF: array<fvec3, 64>;

@compute @workgroup_size(64, 1, 1)
fn buildMultiScatter(
  @builtin(workgroup_id) wg: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let dim = textureDimensions(msOut);
  // No early return on wg vs dim: WebKit's uniformity analysis (Safari, and Chrome on iOS)
  // rejects the workgroupBarrier() below after it, although WGSL calls both values uniform.
  // The dispatch is exactly dim, and an out-of-bounds textureStore is discarded anyway.
  let airM = u.slab0.x;
  if (u.flags.y > 0.5 || airM <= 0.0) {
    if (lid.x == 0u) {
      textureStore(msOut, vec2<i32>(wg.xy), vec4<f32>(0.0));
    }
    return;
  }

  let uCoord = f32(wg.x) / f32(max(dim.x - 1u, 1u));
  let vCoord = f32(wg.y) / f32(max(dim.y - 1u, 1u));
  let hMetres = vCoord * airM;
  let sunCosZ = uCoord * 2.0 - 1.0;

  let sunHorizonVis = smoothstep(-0.12, 0.06, sunCosZ);
  let starIso = u.star.xyz * (HIFI_INV_FOUR_PI * sunHorizonVis);

  let steps = max(i32(u.tier.y), 8);
  let invSteps = 1.0 / f32(steps);
  let transDim = vec2<f32>(textureDimensions(transTexIn, 0));
  let sunTransU = hifiTexelUv(hifiTransCosToU(sunCosZ), transDim.x);
  let invRayHLog2 = select(0.0, -1.44269504 / max(u.slab0.y, 1.0), u.slab0.y > 0.0);
  let invMieHLog2 = select(0.0, -1.44269504 / max(u.slab0.z, 1.0), u.slab0.z > 0.0);
  let invOzW = select(0.0, 1.0 / max(u.slab1.x, 1.0), u.slab1.x > 0.0);
  let ozPeak = u.slab0.w;

  let z = 1.0 - (2.0 * (f32(lid.x) + 0.5)) * (1.0 / 64.0);
  let dist = hifiLutSlabDist(hMetres, z, airM);
  let dt = dist * invSteps;
  let negDtLog2 = -1.44269504 * dt;
  let zDt = z * dt;

  var accT = vec3<f32>(1.0);
  var rayL = vec3<f32>(0.0);
  var rayF = vec3<f32>(0.0);
  var yCur = hMetres + zDt * 0.5;

  for (var s = 0; s < steps; s++) {
    let y = clamp(yCur, 0.0, airM);
    yCur += zDt;
    let rayD = select(0.0, exp2(y * invRayHLog2), invRayHLog2 < 0.0);
    let mieD = select(0.0, exp2(y * invMieHLog2), invMieHLog2 < 0.0);
    let ozD = select(0.0, max(0.0, 1.0 - abs(y - ozPeak) * invOzW), invOzW > 0.0);
    let rs = u.ray.xyz * rayD;
    let msScat = u.ray.w * mieD;
    let me = u.ext.w * mieD;
    let med = HifiMedium(rs, msScat, rs + vec3<f32>(msScat), rs + vec3<f32>(me) + u.ext.xyz * ozD);
    let sunT = hifiSampleTransPreU(transTexIn, lutSampler, u, y, sunCosZ, sunTransU, transDim.y);

    let stepT = exp2(med.totalExt * negDtLog2);
    let safeExt = max(med.totalExt, vec3<f32>(1e-12));
    let integ = select(vec3<f32>(dt), (vec3<f32>(1.0) - stepT) / safeExt, med.totalExt > vec3<f32>(1e-12));
    let wScat = accT * med.totalScat * integ;
    rayL += wScat * starIso * sunT;
    rayF += wScat;
    accT *= stepT;
  }

  if (z < 0.0 && (-z) * 450000.0 > hMetres) {
    let sunGroundT = hifiSampleTransPreU(transTexIn, lutSampler, u, 0.0, sunCosZ, sunTransU, transDim.y);
    let groundNdl = max(0.0, sunCosZ);
    rayL += accT * (u.ground.xyz / HIFI_PI) * (groundNdl * sunHorizonVis) * u.star.xyz * sunGroundT;
    rayF += accT * u.ground.xyz;
  }

  // Cap per-thread reduction inputs so 64-lane sums stay strictly finite in f16 (<= 64000 < 65504).
  msSharedL2[lid.x] = hifiToF16CappedRgb(rayL, 1000.0);
  msSharedF[lid.x] = hifiToF16CappedRgb(rayF, 64.0);
  workgroupBarrier();

  for (var stride = 32u; stride > 0u; stride = stride >> 1u) {
    if (lid.x < stride) {
      msSharedL2[lid.x] += msSharedL2[lid.x + stride];
      msSharedF[lid.x] += msSharedF[lid.x + stride];
    }
    workgroupBarrier();
  }

  if (lid.x == 0u) {
    let invN = 1.0 / 64.0;
    let avgL2 = vec3<f32>(msSharedL2[0]) * invN;
    let avgF = clamp(vec3<f32>(msSharedF[0]) * invN, vec3<f32>(0.0), vec3<f32>(0.9999));
    let psiMs = avgL2 / max(vec3<f32>(1.0) - avgF, vec3<f32>(1e-4));
    let fAvg = (avgF.r + avgF.g + avgF.b) / 3.0;
    textureStore(msOut, vec2<i32>(wg.xy), vec4<f32>(psiMs, fAvg));
  }
}
`;
}

/** Builds the Sky-View LUT compute shader with `f16`/`f32` precision header. */
export function buildHifiSkyViewShaderWgsl(useF16 = false): string {
  return /* wgsl */ `
${hifiPrecisionHeaderWgsl(useF16)}
${SKY_LIGHT_WGSL}
${commonWgsl}
${HIFI_MULTI_SCATTER_SCALE_WGSL}
@group(0) @binding(0) var<uniform> u: HifiAtmosUniforms;
@group(0) @binding(1) var lutSampler: sampler;
@group(0) @binding(2) var transTexIn: texture_2d<f32>;
@group(0) @binding(3) var msTexIn: texture_2d<f32>;
@group(0) @binding(4) var skyViewOut: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn buildSkyView(@builtin(global_invocation_id) id: vec3<u32>) {
  let dim = textureDimensions(skyViewOut);
  if (id.x >= dim.x || id.y >= dim.y) {
    return;
  }
  let airM = u.slab0.x;
  if (u.flags.y > 0.5 || airM <= 0.0) {
    textureStore(skyViewOut, vec2<i32>(id.xy), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    return;
  }

  let uCoord = f32(id.x) / f32(max(dim.x - 1u, 1u));
  let vCoord = f32(id.y) / f32(max(dim.y - 1u, 1u));
  let az = uCoord * HIFI_TWO_PI;
  let el = hifiVToSkyViewEl(vCoord);
  let cosEl = cos(el);
  let dir = vec3<f32>(cos(az) * cosEl, sin(az) * cosEl, sin(el));

  let camH = u.cam0.w;
  let maxDist = hifiLutSlabDist(camH, dir.z, airM);
  if (maxDist <= 0.0) {
    textureStore(skyViewOut, vec2<i32>(id.xy), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    return;
  }

  let sunDir = u.sun.xyz;
  let mu = clamp(dot(dir, sunDir), -1.0, 1.0);
  let pr = hifiPhaseR(mu);
  let pm = hifiPhaseM(mu, u.slab1.y);
  let starSun = u.star.xyz * u.star.w;
  let rayPrSun = u.ray.xyz * (pr * starSun);
  let miePmSun = starSun * (u.ray.w * pm);
  let nightBase = u.cam0.xyz * vec3<f32>(0.004, 0.0055, 0.008);

  let steps = max(i32(u.tier.z), 8);
  let invSteps = 1.0 / f32(steps);
  let stepScale = maxDist * invSteps * invSteps;
  let twoStepScale = 2.0 * stepScale;
  let transDim = vec2<f32>(textureDimensions(transTexIn, 0));
  let msDim = vec2<f32>(textureDimensions(msTexIn, 0));
  let sunTransU = hifiTexelUv(hifiTransCosToU(sunDir.z), transDim.x);
  let sunMsU = hifiTexelUv(clamp(sunDir.z * 0.5 + 0.5, 0.0, 1.0), msDim.x);
  let msScale = hifiMultiScatterScale(u);
  let invRayHLog2 = select(0.0, -1.44269504 / max(u.slab0.y, 1.0), u.slab0.y > 0.0);
  let invMieHLog2 = select(0.0, -1.44269504 / max(u.slab0.z, 1.0), u.slab0.z > 0.0);
  let invOzW = select(0.0, 1.0 / max(u.slab1.x, 1.0), u.slab1.x > 0.0);
  let ozPeak = u.slab0.w;

  var accT = vec3<f32>(1.0);
  var accL = vec3<f32>(0.0);
  var dt = stepScale;
  var tMid = 0.25 * stepScale;

  for (var i = 0; i < steps; i++) {
    let y = clamp(camH + dir.z * tMid, 0.0, airM);
    let rayD = select(0.0, exp2(y * invRayHLog2), invRayHLog2 < 0.0);
    let mieD = select(0.0, exp2(y * invMieHLog2), invMieHLog2 < 0.0);
    let ozD = select(0.0, max(0.0, 1.0 - abs(y - ozPeak) * invOzW), invOzW > 0.0);
    let rs = u.ray.xyz * rayD;
    let msScat = u.ray.w * mieD;
    let me = u.ext.w * mieD;
    let med = HifiMedium(rs, msScat, rs + vec3<f32>(msScat), rs + vec3<f32>(me) + u.ext.xyz * ozD);

    let sunT = hifiSampleTransPreU(transTexIn, lutSampler, u, y, sunDir.z, sunTransU, transDim.y);
    let ms = hifiSampleMsPreU(msTexIn, lutSampler, u, y, sunMsU, msDim.y) * msScale;

    let stepT = exp2(med.totalExt * (-1.44269504 * dt));
    let safeExt = max(med.totalExt, vec3<f32>(1e-12));
    let integ = select(vec3<f32>(dt), (vec3<f32>(1.0) - stepT) / safeExt, med.totalExt > vec3<f32>(1e-12));

    let scat = (rayPrSun * rayD + miePmSun * mieD) * sunT + med.totalScat * ms + nightBase * med.totalExt;

    accL += accT * scat * integ;
    accT *= stepT;
    tMid += dt + stepScale;
    dt += twoStepScale;
  }

  let safeL = vec3<f32>(hifiToF16Rgb(accL));
  let meanT = f32(hifiToF16Trans((accT.r + accT.g + accT.b) / 3.0));
  textureStore(skyViewOut, vec2<i32>(id.xy), vec4<f32>(safeL, meanT));
}
`;
}

export const HIFI_TRANS_SHADER_WGSL = buildHifiTransShaderWgsl(false);
export const HIFI_MS_SHADER_WGSL = buildHifiMsShaderWgsl(false);
export const HIFI_SKYVIEW_SHADER_WGSL = buildHifiSkyViewShaderWgsl(false);
