// Order-300 HDR aerial perspective apply shader (`apply.wgsl`, ?flags=atmo-hifi):
// Replaces M1 per-pixel haze lookup with a hardware-trilinear 3D froxel lookup + far-horizon
// Sky-View join (zero terrain/sky seam) and hero-tier radial volumetric light shafts.
// Prepended with FRAME_UNIFORMS_WGSL, SKY_LIGHT_WGSL, SKY_ATMOS_WGSL, and common.wgsl in apply-pass.ts.

// Pipeline-overridable constant lets `AtmosphereHifiApplyPass` dead-code-eliminate vacuum and
// exosphere solver branches on habitable-altitude frames to lower Metal 3 register pressure.
// Default `false` keeps raw `HIFI_APPLY_SHADER_WGSL` (`fs`) dynamic for every altitude.
override HIFI_APPLY_INSIDE_AIR: bool = false;
// Pipeline-overridable constant set to `true` on coalesced read-only-depth pipelines
// (`depthCompare: 'not-equal'`, `depthWriteEnabled: false`, `out.pos.z = 0.0`) so sky pixels
// (`depth == 0.0`) are rejected in hardware Early-Z before `// Fast far-shell scattering twin of skyFarAtmosphere using exp2 (`log2(e) = 1.44269504`) and
// zero in-scatter transcendentals when the far wall is unlit.
fn hifiApplyFastFarAtmos(tau2: f32, tintRGB: vec3<f32>, starCol: vec3<f32>, farLit: f32) -> SkyAtmosResult {
  let t = max(tau2, 0.0);
  let t2 = exp2(-t * 1.44269504);
  if (farLit <= 0.0) {
    return SkyAtmosResult(t2, vec3<f32>(0.0));
  }
  let limbMix = 1.0 - exp2(-t * 0.93775178);
  let baseLimb = tintRGB * vec3<f32>(0.72, 0.86, 1.0);
  let limbCol = mix(baseLimb, vec3<f32>(0.42, 0.62, 0.96), limbMix);
  let scatter = farLit * 0.22 * (1.0 - t2);
  return SkyAtmosResult(t2, limbCol * starCol * scatter);
}

@fragment` runs.
override HIFI_APPLY_HW_DEPTH: bool = false;
// Closed-cylinder specializations (`AtmosphereHifiApplyPass`): skip unused light schemes and
// exosphere air-exit / re-entry ray solver when the air shell fills the entire cylinder.
override HIFI_APPLY_CYL_SOURCES: bool = false;
override HIFI_APPLY_FULL_CYL_AIR: bool = false;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: HifiAtmosUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var froxelTex: texture_3d<f32>;
@group(0) @binding(4) var skyViewTex: texture_2d<f32>;
@group(0) @binding(5) var lutSampler: sampler;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
  @location(1) uv: vec2<f32>,
  // x: minExit (> 0 conservative upward air-exit height cap), y: 1/maxDist, z: (slices-1)/slices, w: 0.5/slices
  @location(2) @interpolate(flat) nearParams: vec4<f32>,
  // x: dNearCap (min(maxDist, HIFI_HORIZON_CAP_M) inside air shell, -1 otherwise),
  // y: wallPos (halfW - camU), z: wallNeg (halfW + camU), w: 1/R
  @location(3) @interpolate(flat) fastCaps: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  let clip1 = frame.invViewProj * vec4<f32>(x, y, 1.0, 1.0);
  let maxDist = max(u.slab1.w, 1.0);
  let slices = max(u.ground.w, 1.0);
  let halfW = 0.5 * u.cam1.w;
  var minExit: f32 = -1.0;
  var dNearCap: f32 = -1.0;
  if (
    HIFI_APPLY_INSIDE_AIR ||
    (
      u.flags.y <= 0.5 &&
      u.slab0.x > 0.0 &&
      u.cam0.w >= 0.0 &&
      u.flags.z > -0.1 &&
      u.flags.z < u.geom.x &&
      abs(u.geom.z) <= 1.0 &&
      u.flags.w > 0.0
    )
  ) {
    // Exact conservative upward exit bound for all ring radii (including small rings where
    // airOverR is non-negligible): since sd < b = rc * dir.z, dExit > minExit / dir.z.
    let exitFactor = (2.0 - u.geom.x - u.flags.z) / max(2.0 * u.flags.w, 1e-6);
    minExit = max(0.0, (u.slab0.x - u.cam0.w) * min(exitFactor, 1.0) * 0.999);
    dNearCap = min(u.slab1.w, HIFI_HORIZON_CAP_M);
  }
  var out: VOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  var ray = vec3<f32>(0.0, 0.0, 1.0);
  if (abs(clip1.w) > 1e-12) {
    ray = clip1.xyz / clip1.w;
  }
  out.ray = ray;
  out.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
  out.nearParams = vec4<f32>(minExit, 1.0 / maxDist, (slices - 1.0) / slices, 0.5 / slices);
  out.fastCaps = vec4<f32>(
    dNearCap,
    halfW - u.cam1.y,
    halfW + u.cam1.y,
    1.0 / max(u.cam1.z, 1.0),
  );
  return out;
}

// Shared function matching M1 `skyNearAtmosphere` signature name convention so M1 passes can
// query the M1.5 froxel + sky-view atmosphere model cleanly by flag (`docs/tasks/render-atmosphere-hifi.md`).
fn hifiEvalNearAerial(screenUv: vec2<f32>, dir: vec3<f32>, dNearM: f32) -> SkyAtmosResult {
  if (u.flags.y > 0.5 || dNearM <= 0.0 || u.slab0.x <= 0.0) {
    return SkyAtmosResult(1.0, vec3<f32>(0.0));
  }
  let maxDist = max(u.slab1.w, 1.0);
  let slices = max(u.ground.w, 1.0);
  var scat = vec3<f32>(0.0);
  var tr = 1.0;
  if (dNearM < maxDist * 1.45) {
    let wNorm = sqrt(clamp(dNearM / maxDist, 0.0, 1.0));
    let zUv = (0.5 + wNorm * (slices - 1.0)) / slices;
    let froxel = textureSampleLevel(froxelTex, lutSampler, vec3<f32>(clamp(screenUv, vec2<f32>(0.0), vec2<f32>(1.0)), zUv), 0.0);
    scat = froxel.rgb;
    tr = froxel.a;
  }

  // Beyond froxelMaxDistM (grazing horizons on great rings), blend smoothly into SkyViewLUT so
  // distant terrain joins the sky pass with zero seam.
  if (dNearM > maxDist) {
    let tail = smoothstep(maxDist, maxDist * 1.45, dNearM);
    let sv = hifiSampleSkyView(skyViewTex, lutSampler, dir);
    let fullDist = hifiLutSlabDist(u.cam0.w, dir.z, u.slab0.x);
    var svScat = sv.rgb;
    var svTr = sv.a;
    if (fullDist > 1.0 && dNearM < fullDist * 0.995) {
      let frac = clamp(dNearM / fullDist, 0.0, 1.0);
      svTr = exp2(frac * log2(max(sv.a, 1e-4)));
      svScat = sv.rgb * select(frac, (1.0 - svTr) / max(1.0 - sv.a, 1e-5), sv.a < 0.99);
    }
    scat = mix(scat, svScat, tail);
    tr = mix(tr, svTr, tail);
  }
  return SkyAtmosResult(clamp(tr, 0.0, 1.0), max(scat, vec3<f32>(0.0)));
}

// Fast far-shell scattering twin of skyFarAtmosphere using exp2 (`log2(e) = 1.44269504`) and
// zero in-scatter transcendentals when the far wall is unlit.
fn hifiApplyFastFarAtmos(tau2: f32, tintRGB: vec3<f32>, starCol: vec3<f32>, farLit: f32) -> SkyAtmosResult {
  let t = max(tau2, 0.0);
  let t2 = exp2(-t * 1.44269504);
  if (farLit <= 0.0) {
    return SkyAtmosResult(t2, vec3<f32>(0.0));
  }
  let limbMix = 1.0 - exp2(-t * 0.93775178);
  let baseLimb = tintRGB * vec3<f32>(0.72, 0.86, 1.0);
  let limbCol = mix(baseLimb, vec3<f32>(0.42, 0.62, 0.96), limbMix);
  let scatter = farLit * 0.22 * (1.0 - t2);
  return SkyAtmosResult(t2, limbCol * starCol * scatter);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (!HIFI_APPLY_INSIDE_AIR && (u.flags.y > 0.5 || u.slab0.x <= 0.0)) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  let depthPx = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDims - vec2<i32>(1));
  let depth = textureLoad(depthTex, depthPx, 0);
  if (!HIFI_APPLY_HW_DEPTH && depth <= 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  let rayLen = length(in.ray);
  let safeDepth = max(depth, 1e-30);
  let distM = rayLen / safeDepth;
  let wallDist = select(in.fastCaps.z, in.fastCaps.y, in.ray.y > 0.0);

  // Exact unified near-field fast path when inside the air shell: covers ALL downward,
  // horizontal, and upward rays within `min(maxDist, HIFI_HORIZON_CAP_M)` that neither cross
  // the facing rim wall (`abs(dir.y) * distM <= wallDist`) nor exit the air top
  // (`distM * max(dir.z, 0) <= minExit`), guaranteeing `dNearM == distM <= maxDist` and `m2 == 0`.
  // Canceling positive `rayLen` out of both inequalities preserves exact algebra cleanly.
  if (
    distM <= in.fastCaps.x &&
    max(in.ray.z, 0.0) <= safeDepth * in.nearParams.x &&
    abs(in.ray.y) <= safeDepth * wallDist
  ) {
    let wNorm = sqrt(min(distM * in.nearParams.y, 1.0));
    let zUv = in.nearParams.w + wNorm * in.nearParams.z;
    let rawFroxel = textureSampleLevel(
      froxelTex,
      lutSampler,
      vec3<f32>(clamp(in.uv, vec2<f32>(0.0), vec2<f32>(1.0)), zUv),
      0.0,
    );
    let safeRgb = min(select(vec3<f32>(0.0), rawFroxel.rgb, rawFroxel.rgb >= vec3<f32>(0.0)), vec3<f32>(64.0));
    let safeTr = select(1.0, clamp(rawFroxel.a, 0.0, 1.0), rawFroxel.a >= 0.0);
    return vec4<f32>(vec3<f32>(fvec3(safeRgb)), f32(ff16(safeTr)));
  }

  let airThicknessM = u.slab0.x;
  let invAirM = 1.0 / max(airThicknessM, 1e-12);
  let airOverR = u.geom.x;
  let eh = u.flags.z;
  let rc = u.flags.w;
  let cAir = u.geom.y;
  let u0Norm = u.geom.z;

  let dir = in.ray / max(rayLen, 1e-6);
  let R = u.cam1.z;

  // Clip ray path to the rim wall planes (u = +/-W/2) without dividing non-clipping rays.
  let absDy = abs(dir.y);
  var dClip = distM;
  if (wallDist >= 0.0 && absDy * distM > wallDist) {
    dClip = wallDist / absDy;
  }

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;

  var dNearM: f32 = 0.0;
  var m2: f32 = 0.0;

  if (HIFI_APPLY_FULL_CYL_AIR) {
    dNearM = max(dClip, 0.0);
    let dHigh = select(0.0, (b / max(a, 1e-12)) * R, b > 0.0 && a > 1e-12);
    let dCovered = hifiNearCoveredDist(u.cam0.w, dir.z, airThicknessM);
    m2 = max(0.0, dClip - max(dHigh, dCovered)) * invAirM;
  } else {
    let discAir = b * b - a * cAir;
    if (HIFI_APPLY_INSIDE_AIR || (eh > -0.1 && eh < airOverR && abs(u0Norm) <= 1.0)) {
      if (b <= 0.0 || discAir <= 0.0 || a <= 1e-12) {
        dNearM = max(dClip, 0.0);
        // Same rule as hifi-sky.wgsl section 3, so terrain and the far arch agree: past the
        // ray's highest point and past what the near lookup covers, the rest is far haze.
        let dHigh = select(0.0, (b / max(a, 1e-12)) * R, b > 0.0 && a > 1e-12);
        let dCovered = hifiNearCoveredDist(u.cam0.w, dir.z, airThicknessM);
        m2 = max(0.0, dClip - max(dHigh, dCovered)) * invAirM;
      } else {
        let sd = sqrt(discAir);
        let airMinusH = airThicknessM - u.cam0.w;
        let twoMinusSum = 2.0 - airOverR - eh;
        let dExit = (airMinusH * twoMinusSum) / max(b + sd, 1e-12);
        dNearM = max(min(dExit, dClip), 0.0);
        let dReenter = ((b + sd) / a) * R;
        if (dClip > dReenter) {
          m2 = (dClip - dReenter) * invAirM;
        }
      }
    } else if (eh >= airOverR && a > 1e-12 && discAir >= 0.0) {
      let sd = sqrt(discAir);
      if (cAir <= 0.0 || b > 0.0) {
        let airMinusH = airThicknessM - u.cam0.w;
        let twoMinusSum = 2.0 - airOverR - eh;
        let dEnter = select(
          ((b + sd) / a) * R,
          ((-airMinusH) * twoMinusSum) / max(sd - b, 1e-12),
          b <= 0.0,
        );
        if (dClip > dEnter) {
          m2 = (dClip - dEnter) * invAirM;
        }
      }
    }
  }

  if (dNearM <= 0.0 && m2 <= 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  var T2: ff16 = ff16(1.0);
  var farScatter = fvec3(0.0);
  if (m2 > 0.0) {
    var surfaceLit: f32;
    if (HIFI_APPLY_CYL_SOURCES) {
      if (u.light1.x < 2.0) {
        // Lamp-only closed cylinder: uniform circumference lighting matches frame u.sun.
        surfaceLit = max(u.sun.w, 0.0) * (0.35 + 0.65 * max(u.sun.z, 0.0));
      } else {
        let tHit = distM * in.fastCaps.w;
        let phiHit = hifiFastAtan2(tHit * dir.x, -(tHit * dir.z - rc));
        let hitSNorm = fract(u.cam1.x + phiHit * HIFI_INV_TWO_PI);
        let cyl = cylSourcesLight(u.light1, u.light2, u.light3, hitSNorm, true);
        surfaceLit = cyl.sunVisible * (0.35 + 0.65 * max(cyl.sunDirLocal.z, 0.0));
      }
    } else {
      let tHit = distM * in.fastCaps.w;
      let phiHit = hifiFastAtan2(tHit * dir.x, -(tHit * dir.z - rc));
      let hitSNorm = fract(u.cam1.x + phiHit * HIFI_INV_TWO_PI);
      let hitUNorm = clamp(u0Norm + distM * dir.y * (2.0 / max(u.cam1.w, 1.0)), -1.0, 1.0);
      let hitLight = lightSampleAtVec4x4(u.light0, u.light1, u.light2, u.light3, hitSNorm, hitUNorm);
      surfaceLit = hitLight.sunVisible * (0.35 + 0.65 * max(hitLight.sunDirLocal.z, 0.0));
    }
    let farAtmos = hifiApplyFastFarAtmos(m2 * u.flags.x, u.cam0.xyz, u.star.xyz * HIFI_INV_SOLAR, surfaceLit);
    let safeFarTr = select(1.0, clamp(farAtmos.transmittance, 0.0, 1.0), farAtmos.transmittance >= 0.0);
    let safeFarRgb = min(select(vec3<f32>(0.0), farAtmos.inScatter, farAtmos.inScatter >= vec3<f32>(0.0)), vec3<f32>(64.0));
    T2 = ff16(safeFarTr);
    farScatter = fvec3(safeFarRgb);
  }

  var nearTr: ff16 = ff16(1.0);
  var nearScat = fvec3(0.0);
  if (dNearM > 0.0) {
    if (dNearM <= u.slab1.w) {
      let wNorm = sqrt(min(dNearM * in.nearParams.y, 1.0));
      let zUv = in.nearParams.w + wNorm * in.nearParams.z;
      let rawFroxel = textureSampleLevel(
        froxelTex,
        lutSampler,
        vec3<f32>(clamp(in.uv, vec2<f32>(0.0), vec2<f32>(1.0)), zUv),
        0.0,
      );
      let safeFroxTr = select(1.0, clamp(rawFroxel.a, 0.0, 1.0), rawFroxel.a >= 0.0);
      let safeFroxRgb = min(select(vec3<f32>(0.0), rawFroxel.rgb, rawFroxel.rgb >= vec3<f32>(0.0)), vec3<f32>(64.0));
      nearTr = ff16(safeFroxTr);
      nearScat = fvec3(safeFroxRgb);
    } else {
      let near = hifiEvalNearAerial(in.uv, dir, dNearM);
      let safeNearTr = select(1.0, clamp(near.transmittance, 0.0, 1.0), near.transmittance >= 0.0);
      let safeNearRgb = min(select(vec3<f32>(0.0), near.inScatter, near.inScatter >= vec3<f32>(0.0)), vec3<f32>(64.0));
      nearTr = ff16(safeNearTr);
      nearScat = fvec3(safeNearRgb);
    }
  }
  let totalT = select(1.0, clamp(f32(nearTr) * f32(T2), 0.0, 1.0), f32(nearTr) * f32(T2) >= 0.0);
  let rawTotalRgb = vec3<f32>(farScatter) * f32(nearTr) + vec3<f32>(nearScat);
  let totalInScatter = min(select(vec3<f32>(0.0), rawTotalRgb, rawTotalRgb >= vec3<f32>(0.0)), vec3<f32>(64.0));
  return vec4<f32>(totalInScatter, totalT);
}
