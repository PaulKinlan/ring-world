// Split compute shaders for Hillaire (2020) LUT stages so each stage's bind group binds
// only its own read textures and write-only storage target (zero WebGPU read/write conflicts).
import commonWgsl from './common.wgsl?raw';

export const HIFI_TRANS_SHADER_WGSL = /* wgsl */ `
${commonWgsl}
@group(0) @binding(0) var<uniform> u: HifiAtmosUniforms;
@group(0) @binding(1) var transOut: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn buildTransmittance(@builtin(global_invocation_id) id: vec3<u32>) {
  let dim = textureDimensions(transOut);
  if (id.x >= dim.x || id.y >= dim.y) {
    return;
  }
  if (u.flags.y > 0.5 || u.slab0.x <= 0.0) {
    textureStore(transOut, vec2<i32>(id.xy), vec4<f32>(1.0));
    return;
  }
  let uCoord = f32(id.x) / f32(max(dim.x - 1u, 1u));
  let vCoord = f32(id.y) / f32(max(dim.y - 1u, 1u));
  let hMetres = vCoord * u.slab0.x;
  let cosZ = hifiUToTransCos(uCoord);
  let distM = hifiTransSlabDist(hMetres, cosZ, u.slab0.x);
  let steps = max(i32(u.tier.x), 8);
  let dt = distM / f32(steps);
  let effCos = select(cosZ * 0.25, cosZ, cosZ >= 0.0);

  var tau = vec3<f32>(0.0);
  for (var i = 0; i < steps; i++) {
    let t = (f32(i) + 0.5) * dt;
    let y = clamp(hMetres + effCos * t, 0.0, u.slab0.x);
    let med = hifiSampleMedium(u, y);
    tau += med.totalExt * dt;
  }
  textureStore(transOut, vec2<i32>(id.xy), vec4<f32>(exp(-tau), 1.0));
}
`;

export const HIFI_MS_SHADER_WGSL = /* wgsl */ `
${commonWgsl}
@group(0) @binding(0) var<uniform> u: HifiAtmosUniforms;
@group(0) @binding(1) var lutSampler: sampler;
@group(0) @binding(2) var transTexIn: texture_2d<f32>;
@group(0) @binding(3) var msOut: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn buildMultiScatter(@builtin(global_invocation_id) id: vec3<u32>) {
  let dim = textureDimensions(msOut);
  if (id.x >= dim.x || id.y >= dim.y) {
    return;
  }
  if (u.flags.y > 0.5 || u.slab0.x <= 0.0) {
    textureStore(msOut, vec2<i32>(id.xy), vec4<f32>(0.0));
    return;
  }

  let uCoord = f32(id.x) / f32(max(dim.x - 1u, 1u));
  let vCoord = f32(id.y) / f32(max(dim.y - 1u, 1u));
  let hMetres = vCoord * u.slab0.x;
  let sunCosZ = uCoord * 2.0 - 1.0;

  let sunHorizonVis = smoothstep(-0.12, 0.06, sunCosZ);
  let sunGroundT = hifiSampleTrans(transTexIn, lutSampler, u, 0.0, sunCosZ);
  let groundNdl = max(0.0, sunCosZ);

  let steps = max(i32(u.tier.y), 8);
  let dirCount = 64;
  let transDim = vec2<f32>(textureDimensions(transTexIn, 0));
  let sunTransU = hifiTexelUv(hifiTransCosToU(sunCosZ), transDim.x);
  var l2 = vec3<f32>(0.0);
  var fMs = vec3<f32>(0.0);

  for (var d = 0; d < dirCount; d++) {
    let z = 1.0 - (2.0 * (f32(d) + 0.5)) / f32(dirCount);
    let dist = hifiLutSlabDist(hMetres, z, u.slab0.x);
    let dt = dist / f32(steps);

    var accT = vec3<f32>(1.0);
    var rayL = vec3<f32>(0.0);
    var rayF = vec3<f32>(0.0);

    for (var s = 0; s < steps; s++) {
      let tMid = (f32(s) + 0.5) * dt;
      let y = clamp(hMetres + z * tMid, 0.0, u.slab0.x);
      let med = hifiSampleMedium(u, y);
      let sunT = hifiSampleTransPreU(transTexIn, lutSampler, u, y, sunCosZ, sunTransU, transDim.y);

      let stepT = exp(-med.totalExt * dt);
      let safeExt = max(med.totalExt, vec3<f32>(1e-12));
      let integ = select(vec3<f32>(dt), (vec3<f32>(1.0) - stepT) / safeExt, med.totalExt > vec3<f32>(1e-12));

      rayL += accT * med.totalScat * (HIFI_INV_FOUR_PI * sunHorizonVis) * u.star.xyz * sunT * integ;
      rayF += accT * med.totalScat * integ;
      accT *= stepT;
    }

    if (z < 0.0 && (-z) * 450000.0 > hMetres) {
      rayL += accT * (u.ground.xyz / HIFI_PI) * (groundNdl * sunHorizonVis) * u.star.xyz * sunGroundT;
      rayF += accT * u.ground.xyz;
    }

    l2 += rayL;
    fMs += rayF;
  }

  let invN = 1.0 / f32(dirCount);
  let avgL2 = l2 * invN;
  let avgF = clamp(fMs * invN, vec3<f32>(0.0), vec3<f32>(0.9999));
  let psiMs = avgL2 / max(vec3<f32>(1.0) - avgF, vec3<f32>(1e-4));
  let fAvg = (avgF.r + avgF.g + avgF.b) / 3.0;
  textureStore(msOut, vec2<i32>(id.xy), vec4<f32>(psiMs, fAvg));
}
`;

export const HIFI_SKYVIEW_SHADER_WGSL = /* wgsl */ `
${commonWgsl}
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
  if (u.flags.y > 0.5 || u.slab0.x <= 0.0) {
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
  let maxDist = hifiLutSlabDist(camH, dir.z, u.slab0.x);
  if (maxDist <= 0.0) {
    textureStore(skyViewOut, vec2<i32>(id.xy), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    return;
  }

  let sunDir = u.sun.xyz;
  let mu = clamp(dot(dir, sunDir), -1.0, 1.0);
  let pr = hifiPhaseR(mu);
  let pm = hifiPhaseM(mu, u.slab1.y);
  let sunHorizonVis = u.star.w;

  let steps = max(i32(u.tier.z), 8);
  let transDim = vec2<f32>(textureDimensions(transTexIn, 0));
  let msDim = vec2<f32>(textureDimensions(msTexIn, 0));
  let sunTransU = hifiTexelUv(hifiTransCosToU(sunDir.z), transDim.x);
  let sunMsU = hifiTexelUv(clamp(sunDir.z * 0.5 + 0.5, 0.0, 1.0), msDim.x);
  var accT = vec3<f32>(1.0);
  var accL = vec3<f32>(0.0);
  var tPrev: f32 = 0.0;

  for (var i = 0; i < steps; i++) {
    let fMid = (f32(i) + 0.5) / f32(steps);
    let fNext = (f32(i) + 1.0) / f32(steps);
    let tMid = maxDist * fMid * fMid;
    let tNext = maxDist * fNext * fNext;
    let dt = tNext - tPrev;
    tPrev = tNext;

    let y = clamp(camH + dir.z * tMid, 0.0, u.slab0.x);
    let med = hifiSampleMedium(u, y);
    let sunT = hifiSampleTransPreU(transTexIn, lutSampler, u, y, sunDir.z, sunTransU, transDim.y);
    let ms = hifiSampleMsPreU(msTexIn, lutSampler, u, y, sunMsU, msDim.y);

    let stepT = exp(-med.totalExt * dt);
    let safeExt = max(med.totalExt, vec3<f32>(1e-12));
    let integ = select(vec3<f32>(dt), (vec3<f32>(1.0) - stepT) / safeExt, med.totalExt > vec3<f32>(1e-12));

    let sunLit = u.star.xyz * sunT * sunHorizonVis;
    let nightFill = u.cam0.xyz * vec3<f32>(0.004, 0.0055, 0.008) * med.totalExt;
    let scat = (med.rayScat * pr + vec3<f32>(med.mieScat * pm)) * sunLit + med.totalScat * ms + nightFill;

    accL += accT * scat * integ;
    accT *= stepT;
  }

  let meanT = clamp((accT.r + accT.g + accT.b) / 3.0, 0.0, 1.0);
  textureStore(skyViewOut, vec2<i32>(id.xy), vec4<f32>(max(accL, vec3<f32>(0.0)), meanT));
}
`;
