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
// ATMOS_LIGHT_KIND: 0 = squares, 1 = orbital, 2 = artificial, 3 = dynamic (`lightSampleAtVec4x4`).
override ATMOS_LIGHT_KIND: u32 = 3u;
alias hf = f32;
alias hvec3 = vec3<f32>;
alias hvec4 = vec4<f32>;

const ATMOS_INV_TWO_PI: f32 = 0.15915494309189535;
const ATMOS_HDR_CAP: f32 = 32.0;

// Metal-3 fast-math-safe hue-preserving finite HDR clamp: guards rgba16float HDR blending and
// Bloom against NaN/+Inf fireflies while leaving physical radiance in [0, ATMOS_HDR_CAP] bit-exact.
fn atmosClampHdr(rawCol: vec3<f32>) -> vec3<f32> {
  let inRange = (rawCol >= vec3<f32>(0.0)) & (rawCol <= vec3<f32>(1e20));
  let safe = select(
    select(vec3<f32>(0.0), vec3<f32>(ATMOS_HDR_CAP), rawCol > vec3<f32>(1e20)),
    rawCol,
    inRange,
  );
  let peak = max(safe.r, max(safe.g, safe.b));
  if (peak <= ATMOS_HDR_CAP) {
    return safe;
  }
  return safe * (ATMOS_HDR_CAP / peak);
}

fn atmosSafeF16Vec3(v: vec3<f32>) -> hvec3 {
  let ok = (v >= vec3<f32>(0.0)) & (v <= vec3<f32>(1024.0));
  let clamped = select(
    select(vec3<f32>(0.0), vec3<f32>(1024.0), v > vec3<f32>(1024.0)),
    v,
    ok,
  );
  return hvec3(clamped);
}

fn atmosFastAtanUnit(z: f32) -> f32 {
  let z2 = z * z;
  return z * (0.9998660 + z2 * (-0.3302995 + z2 * (0.1801410 + z2 * (-0.0851330 + z2 * 0.0208351))));
}

fn atmosFastAtan2(y: f32, x: f32) -> f32 {
  let ax = abs(x);
  let ay = abs(y);
  let swap = ay > ax;
  let num = select(ay, ax, swap);
  let den = max(select(ax, ay, swap), 1e-30);
  var a = atmosFastAtanUnit(num / den);
  a = select(a, 1.5707963268 - a, swap);
  a = select(a, 3.1415926536 - a, x < 0.0);
  return select(a, -a, y < 0.0);
}

fn atmosPlateEdgePoly(phi: f32, pOverR: f32) -> f32 {
  if (phi >= LIGHT_HALF_PI) {
    return LIGHT_HALF_PI;
  }
  if (phi <= -LIGHT_HALF_PI) {
    return -LIGHT_HALF_PI;
  }
  let p2 = phi * phi;
  let c = 1.0 + p2 * (-0.5 + p2 * (0.041666668 - p2 * 0.001388889));
  if (c <= pOverR) {
    return select(-LIGHT_HALF_PI, LIGHT_HALF_PI, phi >= 0.0);
  }
  let s = phi * (1.0 + p2 * (-0.16666667 + p2 * (0.008333334 - p2 * 0.0001984127)));
  return atmosFastAtan2(pOverR * s, 1.0 - pOverR * c);
}

fn atmosFarH(tau2: f32, tintRGB: hvec3, starCol: hvec3, farLit: hf) -> hvec4 {
  let t = max(tau2, 0.0);
  let T2 = exp2(hf(max(-t * 1.44269504, -15.0)));
  let limbMix = hf(1.0) - exp2(hf(max(-t * 0.93775178, -15.0)));
  let baseLimb = tintRGB * hvec3(hf(0.72), hf(0.86), hf(1.0));
  let limbCol = mix(baseLimb, hvec3(hf(0.42), hf(0.62), hf(0.96)), limbMix);
  let scatter = max(farLit, hf(0.0)) * hf(0.22) * (hf(1.0) - T2);
  return hvec4(limbCol * starCol * scatter, T2);
}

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
  let validW = abs(clip1.w) > 1e-12 && abs(clip1.w) <= 1e20;
  let safeW = select(1.0, clip1.w, validW);
  let ray = select(vec3<f32>(0.0, 0.0, 1.0), clip1.xyz / safeW, validW);
  let sunDir = vec3<f32>(atmos.localIllum.z, atmos.localIllum.w, atmos.localExtra.x);
  var out: VOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.raySun = vec4<f32>(ray, dot(ray, sunDir));
  return out;
}

fn evalNearSlabLut(m1: f32, sunDot: f32, invRayLen: f32, verticalTau: f32) -> hvec4 {
  let T1 = hf(exp(-min(max(m1 * verticalTau, 0.0), 80.0)));
  let nightGlow = atmosSafeF16Vec3(atmos.localExtra.yzw) * (hf(1.0) - T1);
  let skyLightF = select(0.0, min(atmos.localIllum.x, 1024.0), atmos.localIllum.x >= 0.0 && atmos.localIllum.x <= 1e20);
  let skyLight = hf(skyLightF);
  let hasSky = ATMOS_SKY_MODE == 1u || (ATMOS_SKY_MODE == 0u && skyLightF > 1e-5);
  if (hasSky) {
    let sunCos = clamp(sunDot * invRayLen, atmos.star.w, 1.0);
    let lutUv = atmosFastLutUv(m1, sunCos);
    let scatterRgb = atmosSafeF16Vec3(textureSampleLevel(scatterLut, lutSampler, lutUv, 0.0).rgb);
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
  if (ATMOS_SLAB_MODE == 0u && !(depth > 0.0 && depth <= 1e20)) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  // Reconstruct camera-relative ray and distance from reversed-Z infinite perspective depth
  // using single inverseSqrt + CPU-precomputed invAirThicknessM (fallback div on raw mode 0).
  let ray = in.raySun.xyz;
  let sunDot = in.raySun.w;
  let rayLenSq = dot(ray, ray);
  if (!(rayLenSq > 1e-12 && rayLenSq <= 1e20)) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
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
        let t1 = f32(near.a);
        let safeT1 = select(1.0, clamp(t1, 0.0, 1.0), t1 >= 0.0 && t1 <= 1.0);
        return vec4<f32>(atmosClampHdr(vec3<f32>(near.rgb)), safeT1);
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

    let tHit = distM * invRadiusM;
    let phiY = tHit * dir.x;
    let phiX = -(tHit * dir.z - rc);
    let phiValid = phiX * phiX + phiY * phiY > 1e-24;
    let phiHit = select(0.0, atmosFastAtan2(phiY, select(1.0, phiX, phiValid)), phiValid);
    let hitSNorm = fract(camSNorm + phiHit * ATMOS_INV_TWO_PI);
    let hitUNorm = clamp(u0Norm + distM * dir.y * invHalfW, -1.0, 1.0);
    var surfaceLit: f32 = 0.0;
    // The specialised branches read the block as their own scheme's rows; a block of another kind
    // (a closed cylinder's sources, kind 3, in the frame light) goes to lightSampleAtVec4x4.
    if (ATMOS_LIGHT_KIND == 0u && light0.x < 0.5) {
      let alpha = max(light0.y, 1e-6);
      let halfWidthOverR = light0.z;
      let f = fract(light1.w - light1.x * hitSNorm);
      let delta = select(f, f - 1.0, f >= 0.5) * light2.x;
      let pOverR = light1.y;
      let halfLen = light1.z;
      let phiMinus = delta - halfLen;
      let phiPlus = delta + halfLen;
      let phiBound = min(LIGHT_HALF_PI, (LIGHT_HALF_PI * alpha) / max(pOverR, 1e-4));
      var sunVis: f32 = 1.0;
      if (phiMinus >= phiBound || phiPlus <= -phiBound) {
        sunVis = 1.0;
      } else if (phiMinus <= -phiBound && phiPlus >= phiBound) {
        sunVis = 0.0;
      } else {
        let betaMinus = atmosPlateEdgePoly(phiMinus, pOverR);
        let betaPlus = atmosPlateEdgePoly(phiPlus, pOverR);
        sunVis = clamp(1.0 - (smoothstep(-alpha, alpha, betaPlus) - smoothstep(-alpha, alpha, betaMinus)), 0.0, 1.0);
      }
      let uOverR = hitUNorm * halfWidthOverR;
      let sz = inverseSqrt(uOverR * uOverR + 1.0);
      surfaceLit = sunVis * (0.35 + 0.65 * sz);
    } else if (ATMOS_LIGHT_KIND == 1u && light0.x > 0.5 && light0.x < 1.5) {
      let alpha = max(light0.y, 1e-6);
      let psi = LIGHT_TWO_PI * hitSNorm + light1.z;
      let sz = light1.x * cos(psi);
      surfaceLit = smoothstep(-alpha, alpha, sz) * (0.35 + 0.65 * max(sz, 0.0));
    } else {
      let light3 = select(atmos.fallbackLight[3], frame.light[3], useFrameLight);
      let hitLight = lightSampleAtVec4x4(light0, light1, light2, light3, hitSNorm, hitUNorm);
      surfaceLit = hitLight.sunVisible * (0.35 + 0.65 * max(hitLight.sunDirLocal.z, 0.0));
    }
    let farLitF = select(0.0, min(surfaceLit, 1024.0), surfaceLit >= 0.0 && surfaceLit <= 1e20);
    let farAtmos = atmosFarH(
      m2 * verticalTau,
      atmosSafeF16Vec3(tintRGB),
      atmosSafeF16Vec3(starCol),
      hf(farLitF),
    );
    T2 = farAtmos.a;
    farScatter = farAtmos.rgb;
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
      let nearT = select(1.0, clamp(near.transmittance, 0.0, 1.0), near.transmittance >= 0.0 && near.transmittance <= 1.0);
      T1 = hf(nearT);
      nearScatter = atmosSafeF16Vec3(near.inScatter);
    } else {
      let near = evalNearSlabLut(m1, sunDot, invRayLen, verticalTau);
      T1 = near.a;
      nearScatter = near.rgb;
    }
  }

  // Exact compositing matching sky.wgsl: (terrain * T2 + farScatter) * T1 + nearScatter.
  let totalT = clamp(T1 * T2, hf(0.0), hf(1.0));
  let totalInScatter = max(farScatter * T1 + nearScatter, hvec3(0.0));
  let tOut = f32(totalT);
  let safeT = select(1.0, clamp(tOut, 0.0, 1.0), tOut >= 0.0 && tOut <= 1.0);
  return vec4<f32>(atmosClampHdr(vec3<f32>(totalInScatter)), safeT);
}
