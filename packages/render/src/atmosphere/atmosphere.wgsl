// Full-screen aerial perspective pass (order 300; docs/tasks/render-atmosphere.md).
// Prepended with FRAME_UNIFORMS_WGSL, lightWgsl, SKY_ATMOS_WGSL, and ATMOS_LUT_WGSL.
//
// Uses hardware early-Z (`depthCompare: 'less'` at z = 0.0 with `depthReadOnly: true`) to
// reject 100% of open-sky pixels (depth == 0.0) before fragment execution, hoists camera-local
// light, warmth, and solar phase direction onto CPU uniforms, reconstructs ray direction in the
// vertex shader, computes analytic T1 in registers, reads the CPU-pre-blended scatter LUT with
// pipeline-specialized overrides (`ATMOS_SLAB_MODE`, `ATMOS_CLAMP_LUT`, `ATMOS_SKY_MODE`) and an
// exact inside-slab near/downward fast path, and composites far-shell (m2) and near-slab (m1)
// scattering identically to sky.wgsl.

// Specialization overrides default to dynamic paths so raw exported ATMOS_SHADER_WGSL stays general.
// ATMOS_SLAB_MODE: 0 = dynamic, 1 = strictly inside near slab (airOverR < 0.99, non-empty air, early-Z),
//                  2 = outside near slab (non-empty air, early-Z; m1 == 0).
override ATMOS_SLAB_MODE: u32 = 0u;
// True when verticalTau * ATMOS_LUT_MAX_M >= 20.0 (slowest skyNearAtmosphere exp(-0.75 * tau) <= 3.1e-7),
// so clamping to the LUT edge matches the analytic horizon asymptote while dropping inline skyNearAtmosphere.
override ATMOS_CLAMP_LUT: bool = false;
// ATMOS_SKY_MODE: 0 = dynamic (`skyLight > 1e-5`), 1 = lit (`skyLight > 1e-5`), 2 = night (`skyLight <= 1e-5`).
override ATMOS_SKY_MODE: u32 = 0u;
alias hf = f32;
alias hvec3 = vec3<f32>;
alias hvec4 = vec4<f32>;

const ATMOS_INV_TWO_PI: f32 = 0.15915494309189535;

struct AtmosUniforms {
  // x: camSNorm, y: eh (h/R), z: rc (1 - eh), w: cAir = (airOverR - eh)*(2 - airOverR - eh)
  cam0: vec4<f32>,
  // x: u0Norm, y: invAirThicknessM (1 / H_air), z: airOverR, w: verticalTau
  cam1: vec4<f32>,
  // x: airThicknessM, y: airMinusH (H_air - h0), z: twoMinusSum (2 - airOverR - eh), w: invHalfW
  slab0: vec4<f32>,
  // x: distToPosWallM (halfW - u), y: distToNegWallM (halfW + u), z: radiusM, w: invRadiusM
  slab1: vec4<f32>,
  // xyz: tintRGB, w: insideNearSlab (1.0 when inside local air layer, else 0.0)
  tint: vec4<f32>,
  // xyz: starColor, w: sunCosFloor (0.0 for artificial, -1.0 for squares/orbital)
  star: vec4<f32>,
  // x: localSkyLight, y: warmth, zw: sunDir.xy
  localIllum: vec4<f32>,
  // x: sunDir.z, yzw: nightGlow (tintRGB * (0.008, 0.011, 0.016))
  localExtra: vec4<f32>,
  // Fallback packed light block for m2 hit-point light evaluation.
  fallbackLight: array<vec4<f32>, 4>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> atmos: AtmosUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var scatterLut: texture_2d<f32>;
@group(0) @binding(4) var lutSampler: sampler;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) raySun: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  // Camera invViewProj column 2 is (0, 0, 0, 1/NEAR_M), so clip1.xyz / clip1.w scales
  // linearly across NDC and equals p / depth at any reversed-Z pixel depth.
  let clip1 = frame.invViewProj * vec4<f32>(x, y, 1.0, 1.0);
  let validW = abs(clip1.w) > 1e-12;
  let safeW = select(1.0, clip1.w, validW);
  let ray = select(vec3<f32>(0.0, 0.0, 1.0), clip1.xyz / safeW, validW);
  let sunDir = vec3<f32>(atmos.localIllum.z, atmos.localIllum.w, atmos.localExtra.x);
  var out: VOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.raySun = vec4<f32>(ray, dot(ray, sunDir));
  return out;
}

fn evalNearSlabLut(m1: f32, sunDot: f32, invRayLen: f32, verticalTau: f32) -> hvec4 {
  let T1 = hf(exp(-m1 * verticalTau));
  let nightGlow = hvec3(atmos.localExtra.yzw) * (hf(1.0) - T1);
  let skyLight = hf(atmos.localIllum.x);
  let hasSky = ATMOS_SKY_MODE == 1u || (ATMOS_SKY_MODE == 0u && atmos.localIllum.x > 1e-5);
  if (hasSky) {
    let sunCos = clamp(sunDot * invRayLen, atmos.star.w, 1.0);
    let lutUv = atmosFastLutUv(m1, sunCos);
    let scatterRgb = hvec3(textureSampleLevel(scatterLut, lutSampler, lutUv, 0.0).rgb);
    return hvec4(max(scatterRgb * skyLight + nightGlow, hvec3(0.0)), T1);
  }
  return hvec4(max(nightGlow, hvec3(0.0)), T1);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let verticalTau = atmos.cam1.w;
  let airThicknessM = atmos.slab0.x;
  if (ATMOS_SLAB_MODE == 0u && (verticalTau <= 0.0 || airThicknessM <= 0.0)) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  var depthPx = vec2<i32>(in.pos.xy);
  if (ATMOS_SLAB_MODE == 0u) {
    let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDims.x <= 0 || depthDims.y <= 0) {
      return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    depthPx = clamp(depthPx, vec2<i32>(0), depthDims - vec2<i32>(1));
  }
  let depth = textureLoad(depthTex, depthPx, 0);
  if (ATMOS_SLAB_MODE == 0u && depth <= 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  // Reconstruct camera-relative ray and distance from reversed-Z infinite perspective depth
  // using single inverseSqrt + CPU-precomputed invAirThicknessM (fallback div on raw mode 0).
  let ray = in.raySun.xyz;
  let sunDot = in.raySun.w;
  let rayLenSq = dot(ray, ray);
  let invRayLen = inverseSqrt(max(rayLenSq, 1e-12));
  let invDepth = 1.0 / max(depth, 1e-30);
  let distM = (rayLenSq * invRayLen) * invDepth;
  let invAirThicknessM = select(
    atmos.cam1.y,
    1.0 / max(airThicknessM, 1e-6),
    ATMOS_SLAB_MODE == 0u && atmos.cam1.y <= 0.0,
  );

  let distToPosWall = atmos.slab1.x;
  let distToNegWall = atmos.slab1.y;
  let wallDist = select(distToNegWall, distToPosWall, ray.y > 0.0);
  let absDyDist = abs(ray.y) * invDepth;

  // Exact inside-slab fast path: level/downward rays (rc > 0, dir.z <= 0) and rays terminating
  // strictly beneath the upper air lid (distM <= airMinusH * 0.999) before either rim wall never
  // exit the local slab, so m1 = distM / airThicknessM and m2 = 0 identically.
  if (ATMOS_SLAB_MODE == 1u) {
    let insideLid = ray.z <= 0.0 || distM <= atmos.slab0.y * 0.999;
    if (distM > 0.0 && insideLid && absDyDist <= wallDist * 0.999) {
      let m1 = distM * invAirThicknessM;
      if (ATMOS_CLAMP_LUT || m1 <= ATMOS_LUT_MAX_M) {
        let near = evalNearSlabLut(m1, sunDot, invRayLen, verticalTau);
        return vec4<f32>(vec3<f32>(near.rgb), clamp(f32(near.a), 0.0, 1.0));
      }
    }
  }
  let dir = ray * invRayLen;
  let absDy = abs(dir.y);

  let camSNorm = atmos.cam0.x;
  let eh = atmos.cam0.y;
  let rc = atmos.cam0.z;
  let cAir = atmos.cam0.w;
  let u0Norm = atmos.cam1.x;
  let airOverR = atmos.cam1.z;
  let airMinusH = atmos.slab0.y;
  let twoMinusSum = atmos.slab0.z;
  let invHalfW = atmos.slab0.w;
  let radiusM = atmos.slab1.z;
  let invRadiusM = atmos.slab1.w;

  // Clip ray path to the rim wall planes (u = +/-W/2) in metres without dividing non-clipping rays.
  var dClip = distM;
  if (wallDist >= 0.0 && absDy * distM > wallDist) {
    dClip = wallDist / max(absDy, 1e-12);
  }
  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let discAir = b * b - a * cAir;

  // Separate near-slab (m1) and far-shell (m2) airmasses matching sky.wgsl identically.
  var m1: f32 = 0.0;
  var m2: f32 = 0.0;

  if (ATMOS_SLAB_MODE == 1u || (ATMOS_SLAB_MODE == 0u && atmos.tint.w > 0.5)) {
    // Camera strictly inside the near air slab.
    if (b <= 0.0 || discAir <= 0.0 || a <= 1e-12) {
      m1 = max(dClip, 0.0) * invAirThicknessM;
    } else {
      let sd = sqrt(discAir);
      let dExit = (airMinusH * twoMinusSum) / max(b + sd, 1e-12);
      m1 = max(min(dExit, dClip), 0.0) * invAirThicknessM;
      // Small-ring far re-entry preserved in m2 for skyFarAtmosphere.
      let dReenter = ((b + sd) / a) * radiusM;
      if (dClip > dReenter) {
        m2 = (dClip - dReenter) * invAirThicknessM;
      }
    }
  } else if (eh >= airOverR && a > 1e-12 && discAir >= 0.0) {
    // Camera in vacuum above the air slab looking down at terrain: shaded via skyFarAtmosphere (m2).
    let sd = sqrt(discAir);
    if (cAir <= 0.0 || b > 0.0) {
      let dEnter = select(
        ((b + sd) / a) * radiusM,
        ((-airMinusH) * twoMinusSum) / max(sd - b, 1e-12),
        b <= 0.0,
      );
      if (dClip > dEnter) {
        m2 = (dClip - dEnter) * invAirThicknessM;
      }
    }
  }

  if (m1 <= 0.0 && m2 <= 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  let tintRGB = atmos.tint.xyz;
  let starCol = atmos.star.xyz;

  // 1. Far air shell (m2 > 0): only evaluated above atmosphere (h > H_air) or small-ring re-entry.
  var T2: hf = hf(1.0);
  var farScatter = hvec3(0.0);
  if (m2 > 0.0) {
    let fl0 = frame.light[0];
    let useFrameLight = (abs(fl0.x) + abs(fl0.y) + abs(fl0.z) + abs(fl0.w)) > 0.0;
    let light0 = select(atmos.fallbackLight[0], frame.light[0], useFrameLight);
    let light1 = select(atmos.fallbackLight[1], frame.light[1], useFrameLight);
    let light2 = select(atmos.fallbackLight[2], frame.light[2], useFrameLight);
    let light3 = select(atmos.fallbackLight[3], frame.light[3], useFrameLight);

    let tHit = distM * invRadiusM;
    let phiY = tHit * dir.x;
    let phiX = -(tHit * dir.z - rc);
    let phiValid = phiX * phiX + phiY * phiY > 1e-24;
    let phiHit = select(0.0, atan2(phiY, select(1.0, phiX, phiValid)), phiValid);
    let hitSNorm = fract(camSNorm + phiHit * ATMOS_INV_TWO_PI);
    let hitUNorm = clamp(u0Norm + distM * dir.y * invHalfW, -1.0, 1.0);
    let hitLight = lightSampleAtVec4x4(light0, light1, light2, light3, hitSNorm, hitUNorm);
    let surfaceLit = hitLight.sunVisible * (0.35 + 0.65 * max(hitLight.sunDirLocal.z, 0.0));
    let farAtmos = skyFarAtmosphere(m2 * verticalTau, tintRGB, starCol, surfaceLit);
    T2 = hf(farAtmos.transmittance);
    farScatter = hvec3(farAtmos.inScatter);
  }

  // 2. Near air slab (m1 > 0): analytic skyNearAtmosphere beyond the 250-airmass LUT ceiling
  //    when !ATMOS_CLAMP_LUT (ultra-thin atmospheres), otherwise analytic T1 + single-sample
  //    pre-blended scatter LUT.
  var T1: hf = hf(1.0);
  var nearScatter = hvec3(0.0);
  if (ATMOS_SLAB_MODE != 2u && m1 > 0.0) {
    if (!ATMOS_CLAMP_LUT && m1 > ATMOS_LUT_MAX_M) {
      let skyLight = atmos.localIllum.x;
      let sunCos = clamp(sunDot * invRayLen, atmos.star.w, 1.0);
      let near = skyNearAtmosphere(m1 * verticalTau, tintRGB, starCol, skyLight, atmos.localIllum.y, sunCos);
      T1 = hf(near.transmittance);
      nearScatter = max(hvec3(near.inScatter), hvec3(0.0));
    } else {
      let near = evalNearSlabLut(m1, sunDot, invRayLen, verticalTau);
      T1 = near.a;
      nearScatter = near.rgb;
    }
  }

  // Exact compositing matching sky.wgsl: (terrain * T2 + farScatter) * T1 + nearScatter.
  let totalT = clamp(T1 * T2, hf(0.0), hf(1.0));
  let totalInScatter = max(farScatter * T1 + nearScatter, hvec3(0.0));
  return vec4<f32>(vec3<f32>(totalInScatter), f32(totalT));
}
