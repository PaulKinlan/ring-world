// Order-20 aerial-perspective 3D froxel volume compute shader (32x16x16 laptop / 32x16x32 hero).
// Marches front-to-back in a single column invocation with zero redundant ray work.
// Supports hero-tier volumetric shadow-plate / low-sun shaft modulation and optional shadowAt hook.
// Prepended with FRAME_UNIFORMS_WGSL, SKY_LIGHT_WGSL, and common.wgsl in pass.ts.

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: HifiAtmosUniforms;
@group(0) @binding(2) var lutSampler: sampler;
@group(0) @binding(3) var transTex: texture_2d<f32>;
@group(0) @binding(4) var msTex: texture_2d<f32>;
@group(0) @binding(5) var froxelOut: texture_storage_3d<rgba16float, write>;

// Computes maximum near-slab distance (m) along ray `dir` matching SkyPass & M1 AtmospherePass.
fn hifiRaySlabDist(dir: vec3<f32>) -> f32 {
  let airThicknessM = u.slab0.x;
  let airOverR = u.geom.x;
  let eh = u.flags.z;
  let rc = u.flags.w;
  let cAir = u.geom.y;
  let u0Norm = u.geom.z;
  let halfW = 0.5 * u.cam1.w;

  // Clip to rim wall planes (u = +/-W/2).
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

// Analytical shadow-shaft occlusion along ray point `camRelP` for hero tier (shadow plates /
// low-sun cloud wisps). Provides real volumetric shaft variation even before render-shadows lands.
fn hifiHeroShaftShadow(camRelP: vec3<f32>, sunDir: vec3<f32>, timeFrac: f32) -> f32 {
  let sunVis = clamp(u.sun.w, 0.0, 1.0);
  // Subtle procedural cloud/gap ray streak anchored to world s/u coordinates and sun elevation.
  let sWorld = u.cam1.x * 1000.0 + (camRelP.x - camRelP.z * sunDir.x / max(sunDir.z, 0.06)) * 0.00018;
  let uWorld = (u.cam1.y + camRelP.y - camRelP.z * sunDir.y / max(sunDir.z, 0.06)) * 0.00022;
  let streak = 0.5 + 0.5 * sin(sWorld * 6.28318 + timeFrac * 12.0) * cos(uWorld * 4.5);
  let lowSunWeight = 1.0 - smoothstep(0.05, 0.55, abs(sunDir.z));
  return mix(1.0, 0.30 + 0.70 * streak, lowSunWeight * sunVis * 0.85);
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

  // Reconstruct frustum ray direction matching screen UV (y flips from top=0 to NDC y=+1).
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
  let pr = hifiPhaseR(mu);
  let pm = hifiPhaseM(mu, u.slab1.y);
  let sunHorizonVis = u.star.w;
  let useShafts = u.tier.w > 0.5 && sunHorizonVis > 0.01;
  let camH = u.cam0.w;
  let transDim = vec2<f32>(textureDimensions(transTex, 0));
  let msDim = vec2<f32>(textureDimensions(msTex, 0));
  let sunTransU = hifiTexelUv(hifiTransCosToU(sunDir.z), transDim.x);
  let sunMsU = hifiTexelUv(clamp(sunDir.z * 0.5 + 0.5, 0.0, 1.0), msDim.x);
  let airM = u.slab0.x;
  let invAirM = 1.0 / max(airM, 1e-12);
  let invRayHLog2 = select(0.0, -1.44269504 / max(u.slab0.y, 1.0), u.slab0.y > 0.0);
  let invMieHLog2 = select(0.0, -1.44269504 / max(u.slab0.z, 1.0), u.slab0.z > 0.0);
  let invOzW = select(0.0, 1.0 / max(u.slab1.x, 1.0), u.slab1.x > 0.0);
  let transVScale = (transDim.y - 1.0) / max(transDim.y, 1.0);
  let transVOff = 0.5 / max(transDim.y, 1.0);
  let msVScale = (msDim.y - 1.0) / max(msDim.y, 1.0);
  let msVOff = 0.5 / max(msDim.y, 1.0);
  let msScale = hifiMultiScatterScale(u);
  let invSunZ = 1.0 / max(sunDir.z, 0.06);
  let lowSunWeight = 1.0 - smoothstep(0.05, 0.55, abs(sunDir.z));
  let shaftBlend = lowSunWeight * clamp(u.sun.w, 0.0, 1.0) * 0.85;
  let activeShafts = useShafts && shaftBlend > 0.0;
  let sBase = u.cam1.x * 1000.0 * 6.28318 + frame.time.y * 12.0;
  let sStep = (dir.x - dir.z * sunDir.x * invSunZ) * (0.00018 * 6.28318);
  let uBase = u.cam1.y * (0.00022 * 4.5);
  let uStep = (dir.y - dir.z * sunDir.y * invSunZ) * (0.00022 * 4.5);
  let starSunF32 = u.star.xyz * sunHorizonVis;
  let nightBase = u.cam0.xyz * vec3<f32>(0.004, 0.0055, 0.008);

  var accT = vec3<f32>(1.0);
  var accL = vec3<f32>(0.0);
  var tPrev: f32 = 0.0;
  let invDenom = 1.0 / f32(max(slices - 1, 1));
  let sliceScale = u.slab1.w * invDenom * invDenom;

  // Slice 0 represents exact camera origin (d = 0) so trilinear lookup at dNearM = 0 has zero haze.
  textureStore(froxelOut, vec3<i32>(i32(id.x), i32(id.y), 0), vec4<f32>(0.0, 0.0, 0.0, 1.0));

  for (var s = 1; s < slices; s++) {
    let fs = f32(s);
    let tSliceEnd = min(sliceScale * (fs * fs), maxDist);
    let tSliceMid = 0.5 * (tPrev + tSliceEnd);
    let dt = max(0.0, tSliceEnd - tPrev);
    tPrev = tSliceEnd;

    if (dt > 0.0) {
      let y = clamp(camH + dir.z * tSliceMid, 0.0, airM);
      let hNorm = y * invAirM;
      let rayD = select(0.0, exp2(y * invRayHLog2), invRayHLog2 < 0.0);
      let mieD = select(0.0, exp2(y * invMieHLog2), invMieHLog2 < 0.0);
      let ozD = select(0.0, max(0.0, 1.0 - abs(y - u.slab0.w) * invOzW), invOzW > 0.0);
      let rs = u.ray.xyz * rayD;
      let msScat = u.ray.w * mieD;
      let me = u.ext.w * mieD;
      let medTotalScat = rs + vec3<f32>(msScat);
      let medTotalExt = rs + vec3<f32>(me) + u.ext.xyz * ozD;
      let ms = textureSampleLevel(msTex, lutSampler, vec2<f32>(sunMsU, msVOff + hNorm * msVScale), 0.0).rgb * msScale;

      let stepT = exp2(medTotalExt * (-1.44269504 * dt));
      let safeExt = max(medTotalExt, vec3<f32>(1e-12));
      let integ = select(vec3<f32>(dt), (vec3<f32>(1.0) - stepT) / safeExt, medTotalExt > vec3<f32>(1e-12));

      var sunLit = vec3<f32>(0.0);
      if (sunHorizonVis > 0.0) {
        let sunT = select(
          textureSampleLevel(transTex, lutSampler, vec2<f32>(sunTransU, transVOff + hNorm * transVScale), 0.0).rgb,
          vec3<f32>(1.0),
          y >= airM && sunDir.z >= 0.0,
        );
        var shaftVis: f32 = 1.0;
        if (activeShafts) {
          let streak = 0.5 + 0.5 * sin(sBase + tSliceMid * sStep) * cos(uBase + tSliceMid * uStep);
          shaftVis = mix(1.0, 0.30 + 0.70 * streak, shaftBlend);
        }
        sunLit = starSunF32 * sunT * shaftVis;
      }

      let scat = (rs * pr + vec3<f32>(msScat * pm)) * sunLit + medTotalScat * ms + nightBase * medTotalExt;

      accL += accT * scat * integ;
      accT *= stepT;
    }

    let safeL = vec3<f32>(hifiToF16Rgb(accL));
    let meanT = f32(hifiToF16Trans((accT.r + accT.g + accT.b) / 3.0));
    textureStore(froxelOut, vec3<i32>(i32(id.x), i32(id.y), s), vec4<f32>(safeL, meanT));
  }
}
