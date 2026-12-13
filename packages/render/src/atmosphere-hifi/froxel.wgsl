// Order-20 aerial-perspective 3D froxel volume compute shader (32x16x16 laptop / 32x16x32 hero,
// or 64x36x32 temporally-reprojected volumetric cloud-shadow mode via `buildFroxelVolumetric`).
// Marches front-to-back in a single column invocation with zero redundant ray work.
// Prepended with FRAME_UNIFORMS_WGSL, SKY_LIGHT_WGSL, common.wgsl, and FROXEL_VOLUMETRIC_UNIFORMS_WGSL in pass.ts.

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: HifiAtmosUniforms;
@group(0) @binding(2) var lutSampler: sampler;
@group(0) @binding(3) var transTex: texture_2d<f32>;
@group(0) @binding(4) var msTex: texture_2d<f32>;
@group(0) @binding(5) var froxelOut: texture_storage_3d<rgba16float, write>;
@group(0) @binding(6) var<uniform> vcfg: FroxelVolumetricUniforms;
@group(0) @binding(7) var cloudShadowTex: texture_2d<f32>;
@group(0) @binding(8) var froxelHistoryTex: texture_3d<f32>;

struct FroxelSliceStepOut {
  accL: vec3<f32>,
  accT: vec3<f32>,
};

struct FroxelRaySetup {
  dir: vec3<f32>,
  maxDist: f32,
  sunDir: vec3<f32>,
  pr: f32,
  pm: f32,
  sunHorizonVis: f32,
  camH: f32,
  sunTransU: f32,
  sunMsU: f32,
  airM: f32,
  invAirM: f32,
  invRayHLog2: f32,
  invMieHLog2: f32,
  invOzW: f32,
  transVScale: f32,
  transVOff: f32,
  msVScale: f32,
  msVOff: f32,
  msScale: f32,
  activeShafts: bool,
  shaftBlend: f32,
  sBase: f32,
  sStep: f32,
  uBase: f32,
  uStep: f32,
  starSunF32: vec3<f32>,
  nightBase: vec3<f32>,
  sliceScale: f32,
};

fn hifiRaySlabDist(dir: vec3<f32>) -> f32 {
  let airThicknessM = u.slab0.x;
  let airOverR = u.geom.x;
  let eh = u.flags.z;
  let rc = u.flags.w;
  let cAir = u.geom.y;
  let u0Norm = u.geom.z;
  let halfW = 0.5 * u.cam1.w;

  let absDy = abs(dir.y);
  let wallDist = select(halfW + u.cam1.y, halfW - u.cam1.y, dir.y > 0.0);
  var dWall = u.slab1.w;
  if (wallDist >= 0.0 && absDy * dWall > wallDist) {
    dWall = wallDist / absDy;
  }

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let discAir = b * b - a * cAir;

  if (eh > -0.1 && eh < airOverR && abs(u0Norm) <= 1.0) {
    if (b <= 0.0 || discAir <= 0.0 || a <= 1e-12) {
      return dWall;
    }
    let sd = sqrt(discAir);
    let airMinusH = airThicknessM - u.cam0.w;
    let twoMinusSum = 2.0 - airOverR - eh;
    let dExit = (airMinusH * twoMinusSum) / max(b + sd, 1e-12);
    return min(dExit, dWall);
  }
  return 0.0;
}

fn hifiHeroShaftShadow(camRelP: vec3<f32>, sunDir: vec3<f32>, timeFrac: f32) -> f32 {
  let sunVis = clamp(u.sun.w, 0.0, 1.0);
  let sWorld = u.cam1.x * 1000.0 + (camRelP.x - camRelP.z * sunDir.x / max(sunDir.z, 0.06)) * 0.00018;
  let uWorld = (u.cam1.y + camRelP.y - camRelP.z * sunDir.y / max(sunDir.z, 0.06)) * 0.00022;
  let streak = 0.5 + 0.5 * sin(sWorld * 6.28318 + timeFrac * 12.0) * cos(uWorld * 4.5);
  let lowSunWeight = 1.0 - smoothstep(0.05, 0.55, abs(sunDir.z));
  return mix(1.0, 0.30 + 0.70 * streak, lowSunWeight * sunVis * 0.85);
}

fn hifiPrepareFroxelRay(id: vec3<u32>, dim: vec3<u32>, slices: i32) -> FroxelRaySetup {
  let uv = vec2<f32>(
    (f32(id.x) + 0.5) / f32(dim.x),
    (f32(id.y) + 0.5) / f32(dim.y),
  );
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let clip1 = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  var rawDir = vec3<f32>(0.0, 0.0, 1.0);
  if (abs(clip1.w) > 1e-12) {
    rawDir = clip1.xyz / clip1.w;
  }
  let dirLen2 = dot(rawDir, rawDir);
  let dir = select(vec3<f32>(0.0, 0.0, 1.0), rawDir * inverseSqrt(max(dirLen2, 1e-12)), dirLen2 > 1e-12);

  let dSlab = hifiRaySlabDist(dir);
  let maxDist = min(u.slab1.w, dSlab);
  let sunDir = u.sun.xyz;
  let mu = clamp(dot(dir, sunDir), -1.0, 1.0);
  let sunHorizonVis = u.star.w;
  let useShafts = u.tier.w > 0.5 && sunHorizonVis > 0.01;
  let transDim = vec2<f32>(textureDimensions(transTex, 0));
  let msDim = vec2<f32>(textureDimensions(msTex, 0));
  let invSunZ = 1.0 / max(sunDir.z, 0.06);
  let lowSunWeight = 1.0 - smoothstep(0.05, 0.55, abs(sunDir.z));
  let shaftBlend = lowSunWeight * clamp(u.sun.w, 0.0, 1.0) * 0.85;
  let activeShafts = useShafts && shaftBlend > 0.0;
  let invDenom = 1.0 / f32(max(slices - 1, 1));
  let sliceScale = u.slab1.w * invDenom * invDenom;

  var r: FroxelRaySetup;
  r.dir = dir;
  r.maxDist = maxDist;
  r.sunDir = sunDir;
  r.pr = hifiPhaseR(mu);
  r.pm = hifiPhaseM(mu, u.slab1.y);
  r.sunHorizonVis = sunHorizonVis;
  r.camH = u.cam0.w;
  r.sunTransU = hifiTexelUv(hifiTransCosToU(sunDir.z), transDim.x);
  r.sunMsU = hifiTexelUv(clamp(sunDir.z * 0.5 + 0.5, 0.0, 1.0), msDim.x);
  r.airM = u.slab0.x;
  r.invAirM = 1.0 / max(u.slab0.x, 1e-12);
  r.invRayHLog2 = select(0.0, -1.44269504 / max(u.slab0.y, 1.0), u.slab0.y > 0.0);
  r.invMieHLog2 = select(0.0, -1.44269504 / max(u.slab0.z, 1.0), u.slab0.z > 0.0);
  r.invOzW = select(0.0, 1.0 / max(u.slab1.x, 1.0), u.slab1.x > 0.0);
  r.transVScale = (transDim.y - 1.0) / max(transDim.y, 1.0);
  r.transVOff = 0.5 / max(transDim.y, 1.0);
  r.msVScale = (msDim.y - 1.0) / max(msDim.y, 1.0);
  r.msVOff = 0.5 / max(msDim.y, 1.0);
  r.msScale = hifiMultiScatterScale(u);
  r.activeShafts = activeShafts;
  r.shaftBlend = shaftBlend;
  r.sBase = u.cam1.x * 1000.0 * 6.28318 + frame.time.y * 12.0;
  r.sStep = (dir.x - dir.z * sunDir.x * invSunZ) * (0.00018 * 6.28318);
  r.uBase = u.cam1.y * (0.00022 * 4.5);
  r.uStep = (dir.y - dir.z * sunDir.y * invSunZ) * (0.00022 * 4.5);
  r.starSunF32 = u.star.xyz * sunHorizonVis;
  r.nightBase = u.cam0.xyz * vec3<f32>(0.004, 0.0055, 0.008);
  r.sliceScale = sliceScale;
  return r;
}

fn hifiIntegrateFroxelSlice(
  r: FroxelRaySetup,
  tSample: f32,
  dt: f32,
  mieExtra: f32,
  shaftVisOverride: f32,
  accLIn: vec3<f32>,
  accTIn: vec3<f32>,
) -> FroxelSliceStepOut {
  var res: FroxelSliceStepOut;
  res.accL = accLIn;
  res.accT = accTIn;
  if (dt <= 0.0) {
    return res;
  }
  let y = clamp(r.camH + r.dir.z * tSample, 0.0, r.airM);
  let hNorm = y * r.invAirM;
  let rayD = select(0.0, exp2(y * r.invRayHLog2), r.invRayHLog2 < 0.0);
  let mieD = select(0.0, exp2(y * r.invMieHLog2), r.invMieHLog2 < 0.0) + mieExtra;
  let ozD = select(0.0, max(0.0, 1.0 - abs(y - u.slab0.w) * r.invOzW), r.invOzW > 0.0);
  let rs = u.ray.xyz * rayD;
  let msScat = u.ray.w * mieD;
  let me = u.ext.w * mieD;
  let medTotalScat = rs + vec3<f32>(msScat);
  let medTotalExt = rs + vec3<f32>(me) + u.ext.xyz * ozD;
  let ms = textureSampleLevel(msTex, lutSampler, vec2<f32>(r.sunMsU, r.msVOff + hNorm * r.msVScale), 0.0).rgb * r.msScale;

  let stepT = exp2(medTotalExt * (-1.44269504 * dt));
  let safeExt = max(medTotalExt, vec3<f32>(1e-12));
  let integ = select(vec3<f32>(dt), (vec3<f32>(1.0) - stepT) / safeExt, medTotalExt > vec3<f32>(1e-12));

  var sunLit = vec3<f32>(0.0);
  if (r.sunHorizonVis > 0.0) {
    let sunT = select(
      textureSampleLevel(transTex, lutSampler, vec2<f32>(r.sunTransU, r.transVOff + hNorm * r.transVScale), 0.0).rgb,
      vec3<f32>(1.0),
      y >= r.airM && r.sunDir.z >= 0.0,
    );
    var shaftVis = shaftVisOverride;
    if (shaftVis < 0.0 && r.activeShafts) {
      let streak = 0.5 + 0.5 * sin(r.sBase + tSample * r.sStep) * cos(r.uBase + tSample * r.uStep);
      shaftVis = mix(1.0, 0.30 + 0.70 * streak, r.shaftBlend);
    } else if (shaftVis < 0.0) {
      shaftVis = 1.0;
    }
    sunLit = r.starSunF32 * sunT * shaftVis;
  }

  let scat = (rs * r.pr + vec3<f32>(msScat * r.pm)) * sunLit + medTotalScat * ms + r.nightBase * medTotalExt;
  res.accL = accLIn + accTIn * scat * integ;
  res.accT = accTIn * stepT;
  return res;
}

@compute @workgroup_size(4, 4, 1)
fn buildFroxel(@builtin(global_invocation_id) id: vec3<u32>) {
  let dim = textureDimensions(froxelOut);
  if (id.x >= dim.x || id.y >= dim.y) {
    return;
  }

  let slices = max(i32(dim.z), 1);
  if (u.flags.y > 0.5 || u.slab0.x <= 0.0) {
    for (var s = 0; s < slices; s++) {
      textureStore(froxelOut, vec3<i32>(i32(id.x), i32(id.y), s), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    }
    return;
  }

  let r = hifiPrepareFroxelRay(id, dim, slices);
  var accT = vec3<f32>(1.0);
  var accL = vec3<f32>(0.0);
  var tPrev: f32 = 0.0;

  textureStore(froxelOut, vec3<i32>(i32(id.x), i32(id.y), 0), vec4<f32>(0.0, 0.0, 0.0, 1.0));
  for (var s = 1; s < slices; s++) {
    let fs = f32(s);
    let tSliceEnd = min(r.sliceScale * (fs * fs), r.maxDist);
    let tSliceMid = 0.5 * (tPrev + tSliceEnd);
    let dt = max(0.0, tSliceEnd - tPrev);
    tPrev = tSliceEnd;

    let step = hifiIntegrateFroxelSlice(r, tSliceMid, dt, 0.0, -1.0, accL, accT);
    accL = step.accL;
    accT = step.accT;

    let safeL = vec3<f32>(hifiToF16Rgb(accL));
    let meanT = f32(hifiToF16Trans((accT.r + accT.g + accT.b) / 3.0));
    textureStore(froxelOut, vec3<i32>(i32(id.x), i32(id.y), s), vec4<f32>(safeL, meanT));
  }
}

fn froxelSampleCloudShadow(camRelPos: vec3<f32>, shaftStrength: f32) -> f32 {
  var cloudMat = frame.cloudShadow;
  if (vcfg.params0.x < 1.5) {
    cloudMat = vcfg.cloudMatrix;
  }
  let p = cloudMat * vec4<f32>(camRelPos, 1.0);
  let uv = p.xy;
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    return 1.0;
  }
  let fadeW = max(vcfg.params0.y, 1e-4);
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let fade = smoothstep(0.0, fadeW, edge);
  let tr = clamp(textureSampleLevel(cloudShadowTex, lutSampler, uv, 0.0).x, 0.0, 1.0);
  return mix(1.0, mix(1.0, tr, fade), shaftStrength);
}

fn froxelReprojectHistory(camRelEnd: vec3<f32>, prevMaxDist: f32, prevSlices: f32) -> vec4<f32> {
  let prevClip = frame.prevViewProj * vec4<f32>(camRelEnd, 1.0);
  if (prevClip.w <= 1e-5) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let prevNdc = prevClip.xy / prevClip.w;
  let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
  if (prevUv.x <= 0.0 || prevUv.x >= 1.0 || prevUv.y <= 0.0 || prevUv.y >= 1.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let safeMax = max(prevMaxDist, 1.0);
  let prevDist = length(camRelEnd + vcfg.camDelta.xyz);
  if (prevDist > safeMax * 1.02) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let edge = min(min(prevUv.x, 1.0 - prevUv.x), min(prevUv.y, 1.0 - prevUv.y));
  let edgeWeight = smoothstep(0.0, 0.06, edge);
  let wNorm = sqrt(clamp(prevDist / safeMax, 0.0, 1.0));
  let zUv = (0.5 + wNorm * max(prevSlices - 1.0, 0.0)) / max(prevSlices, 1.0);
  return vec4<f32>(prevUv, zUv, edgeWeight);
}

@compute @workgroup_size(4, 4, 1)
fn buildFroxelVolumetric(@builtin(global_invocation_id) id: vec3<u32>) {
  let dim = textureDimensions(froxelOut);
  if (id.x >= dim.x || id.y >= dim.y) {
    return;
  }

  let slices = max(i32(dim.z), 1);
  if (u.flags.y > 0.5 || u.slab0.x <= 0.0) {
    for (var s = 0; s < slices; s++) {
      textureStore(froxelOut, vec3<i32>(i32(id.x), i32(id.y), s), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    }
    return;
  }

  let r = hifiPrepareFroxelRay(id, dim, slices);
  let useCloudShadow = vcfg.params0.x > 0.5;
  let cloudShaftStrength = clamp(vcfg.params1.x, 0.0, 1.0);
  let baseTemporalBlend = clamp(vcfg.params0.z, 0.0, 0.95);
  let useTemporal = baseTemporalBlend > 0.0 && vcfg.params1.w < 0.5;
  let sliceJitter = select(0.5, clamp(vcfg.params0.w, 0.1, 0.9), useTemporal);
  let valleyMist = max(vcfg.params1.y, 0.0);
  let useValleyMist = valleyMist > 0.0;
  let invValleyLog2 = 1.44269504 / max(vcfg.params1.z, 25.0);
  let prevMaxDist = vcfg.camDelta.w;
  let prevSlices = vcfg.prevDims.z;

  var accT = vec3<f32>(1.0);
  var accL = vec3<f32>(0.0);
  var tPrev: f32 = 0.0;

  textureStore(froxelOut, vec3<i32>(i32(id.x), i32(id.y), 0), vec4<f32>(0.0, 0.0, 0.0, 1.0));
  for (var s = 1; s < slices; s++) {
    let fs = f32(s);
    let tSliceEnd = min(r.sliceScale * (fs * fs), r.maxDist);
    let tSample = mix(tPrev, tSliceEnd, sliceJitter);
    let dt = max(0.0, tSliceEnd - tPrev);
    tPrev = tSliceEnd;

    if (dt > 0.0) {
      let ySample = clamp(r.camH + r.dir.z * tSample, 0.0, r.airM);
      let mieExtra = select(0.0, valleyMist * exp2(-ySample * invValleyLog2), useValleyMist);
      var shaftOverride: f32 = -1.0;
      if (useCloudShadow && r.sunHorizonVis > 0.0) {
        shaftOverride = froxelSampleCloudShadow(r.dir * tSample, cloudShaftStrength);
      }
      let step = hifiIntegrateFroxelSlice(r, tSample, dt, mieExtra, shaftOverride, accL, accT);
      accL = step.accL;
      accT = step.accT;
    }

    var outRgb = accL;
    var outT = (accT.r + accT.g + accT.b) / 3.0;
    if (useTemporal) {
      let reproj = froxelReprojectHistory(r.dir * tSliceEnd, prevMaxDist, prevSlices);
      let w = reproj.w * baseTemporalBlend;
      if (w > 0.0) {
        let hist = textureSampleLevel(froxelHistoryTex, lutSampler, reproj.xyz, 0.0);
        let histRgb = clamp(hist.rgb, vec3<f32>(0.0), vec3<f32>(HIFI_F16_MAX));
        let histT = clamp(hist.a, 0.0, 1.0);
        outRgb = mix(outRgb, histRgb, w);
        outT = mix(outT, histT, w);
      }
    }

    let safeL = vec3<f32>(hifiToF16Rgb(outRgb));
    let meanT = f32(hifiToF16Trans(outT));
    textureStore(froxelOut, vec3<i32>(i32(id.x), i32(id.y), s), vec4<f32>(safeL, meanT));
  }
}
