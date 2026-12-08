// Full-screen aerial perspective pass (order 300; docs/tasks/render-atmosphere.md).
// Prepended with FRAME_UNIFORMS_WGSL, lightWgsl, SKY_ATMOS_WGSL, and ATMOS_LUT_WGSL.
//
// Uses hardware early-Z (`depthCompare: 'less'` at z = 0.0 with `depthReadOnly: true`) to
// reject 100% of open-sky pixels (depth == 0.0) before fragment execution, hoists camera-local
// light, warmth, and solar phase direction onto CPU uniforms, reconstructs ray direction in the
// vertex shader, computes analytic T1 in registers, skips warmDeltaLut when warmth == 0, and
// composites far-shell (m2) and near-slab (m1) scattering identically to sky.wgsl.

const ATMOS_INV_TWO_PI: f32 = 0.15915494309189535;

struct AtmosUniforms {
  // x: camSNorm, y: eh (h/R), z: rc (1 - eh), w: cAir = (airOverR - eh)*(2 - airOverR - eh)
  cam0: vec4<f32>,
  // x: u0Norm, y: u0OverR, z: airOverR, w: verticalTau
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
@group(0) @binding(3) var dayScatterLut: texture_2d<f32>;
@group(0) @binding(4) var warmDeltaLut: texture_2d<f32>;
@group(0) @binding(5) var lutSampler: sampler;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  // Camera invViewProj column 2 is (0, 0, 0, 1/NEAR_M), so clip1.xyz / clip1.w scales
  // linearly across NDC and equals p / depth at any reversed-Z pixel depth.
  let clip1 = frame.invViewProj * vec4<f32>(x, y, 1.0, 1.0);
  var out: VOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.ray = clip1.xyz / clip1.w;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let verticalTau = atmos.cam1.w;
  let airThicknessM = atmos.slab0.x;
  if (verticalTau <= 0.0 || airThicknessM <= 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  let depth = textureLoad(depthTex, vec2<i32>(in.pos.xy), 0);
  if (depth <= 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  // Reconstruct camera-relative ray and distance from reversed-Z infinite perspective depth.
  let rayLen = length(in.ray);
  let dir = in.ray / max(rayLen, 1e-6);
  let distM = rayLen / max(depth, 1e-30);

  let camSNorm = atmos.cam0.x;
  let eh = atmos.cam0.y;
  let rc = atmos.cam0.z;
  let cAir = atmos.cam0.w;
  let u0Norm = atmos.cam1.x;
  let airOverR = atmos.cam1.z;
  let airMinusH = atmos.slab0.y;
  let twoMinusSum = atmos.slab0.z;
  let invHalfW = atmos.slab0.w;
  let distToPosWall = atmos.slab1.x;
  let distToNegWall = atmos.slab1.y;
  let radiusM = atmos.slab1.z;
  let invRadiusM = atmos.slab1.w;

  // Clip ray path to the rim wall planes (u = +/-W/2) in metres.
  var dWallPlane: f32 = 1e20;
  if (abs(dir.y) > 1e-9) {
    let d = select(distToNegWall / (-dir.y), distToPosWall / dir.y, dir.y > 0.0);
    if (d >= 0.0) {
      dWallPlane = d;
    }
  }

  let dClip = min(distM, dWallPlane);
  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let discAir = b * b - a * cAir;

  // Separate near-slab (m1) and far-shell (m2) airmasses matching sky.wgsl identically.
  var m1: f32 = 0.0;
  var m2: f32 = 0.0;

  if (atmos.tint.w > 0.5) {
    // Camera strictly inside the near air slab.
    if (b <= 0.0 || discAir <= 0.0 || a <= 1e-12) {
      m1 = max(dClip, 0.0) / airThicknessM;
    } else {
      let sd = sqrt(discAir);
      let dExit = (airMinusH * twoMinusSum) / max(b + sd, 1e-12);
      m1 = max(min(dExit, dClip), 0.0) / airThicknessM;
      // Small-ring far re-entry preserved in m2 for skyFarAtmosphere.
      let dReenter = ((b + sd) / a) * radiusM;
      if (dClip > dReenter) {
        m2 = (dClip - dReenter) / airThicknessM;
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
        m2 = (dClip - dEnter) / airThicknessM;
      }
    }
  }

  if (m1 <= 0.0 && m2 <= 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  let tintRGB = atmos.tint.xyz;
  let starCol = atmos.star.xyz;

  // 1. Far air shell (m2 > 0): only evaluated above atmosphere (h > H_air) or small-ring re-entry.
  var T2: f32 = 1.0;
  var farScatter = vec3<f32>(0.0);
  if (m2 > 0.0) {
    let fl0 = frame.light[0];
    let useFrameLight = (abs(fl0.x) + abs(fl0.y) + abs(fl0.z) + abs(fl0.w)) > 0.0;
    let light0 = select(atmos.fallbackLight[0], frame.light[0], useFrameLight);
    let light1 = select(atmos.fallbackLight[1], frame.light[1], useFrameLight);
    let light2 = select(atmos.fallbackLight[2], frame.light[2], useFrameLight);
    let light3 = select(atmos.fallbackLight[3], frame.light[3], useFrameLight);

    let tHit = distM * invRadiusM;
    let phiHit = atan2(tHit * dir.x, -(tHit * dir.z - rc));
    let hitSNorm = fract(camSNorm + phiHit * ATMOS_INV_TWO_PI);
    let hitUNorm = clamp(u0Norm + distM * dir.y * invHalfW, -1.0, 1.0);
    let hitLight = lightSampleAtVec4x4(light0, light1, light2, light3, hitSNorm, hitUNorm);
    let surfaceLit = hitLight.sunVisible * (0.35 + 0.65 * max(hitLight.sunDirLocal.z, 0.0));
    let farAtmos = skyFarAtmosphere(m2 * verticalTau, tintRGB, starCol, surfaceLit);
    T2 = farAtmos.transmittance;
    farScatter = farAtmos.inScatter;
  }

  // 2. Near air slab (m1 > 0): use analytic skyNearAtmosphere beyond the 80-airmass LUT ceiling
  //    so transmittance and in-scatter share the exact optical depth in thin atmospheres, and fast
  //    analytic T1 + hoisted LUT lookups inside [0, ATMOS_LUT_MAX_M].
  var T1: f32 = 1.0;
  var nearScatter = vec3<f32>(0.0);
  if (m1 > 0.0) {
    let skyLight = atmos.localIllum.x;
    let warmth = atmos.localIllum.y;
    if (m1 > ATMOS_LUT_MAX_M) {
      let sunDir = vec3<f32>(atmos.localIllum.z, atmos.localIllum.w, atmos.localExtra.x);
      let sunCos = clamp(dot(dir, sunDir), atmos.star.w, 1.0);
      let near = skyNearAtmosphere(m1 * verticalTau, tintRGB, starCol, skyLight, warmth, sunCos);
      T1 = near.transmittance;
      nearScatter = max(near.inScatter, vec3<f32>(0.0));
    } else {
      T1 = exp(-m1 * verticalTau);
      let nightGlow = atmos.localExtra.yzw * (1.0 - T1);

      if (skyLight > 1e-5) {
        let sunDir = vec3<f32>(atmos.localIllum.z, atmos.localIllum.w, atmos.localExtra.x);
        let sunCos = clamp(dot(dir, sunDir), atmos.star.w, 1.0);
        let lutU = atmosTexelCenterUv(atmosAirmassToLutU(m1), ATMOS_LUT_W);
        let lutV = atmosTexelCenterUv(atmosSunCosToLutV(sunCos), ATMOS_LUT_H);
        let uv = vec2<f32>(lutU, lutV);

        var scatterRgb = textureSampleLevel(dayScatterLut, lutSampler, uv, 0.0).rgb;
        if (warmth > 1e-4) {
          let warmRgb = textureSampleLevel(warmDeltaLut, lutSampler, uv, 0.0).rgb;
          scatterRgb += warmth * warmRgb;
        }
        nearScatter = max(scatterRgb * skyLight + nightGlow, vec3<f32>(0.0));
      } else {
        nearScatter = max(nightGlow, vec3<f32>(0.0));
      }
    }
  }

  // Exact compositing matching sky.wgsl: (terrain * T2 + farScatter) * T1 + nearScatter.
  let totalT = clamp(T1 * T2, 0.0, 1.0);
  let totalInScatter = max(farScatter * T1 + nearScatter, vec3<f32>(0.0));
  return vec4<f32>(totalInScatter, totalT);
}
