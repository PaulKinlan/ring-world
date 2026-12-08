// Full-screen aerial perspective pass (order 300; docs/tasks/render-atmosphere.md).
// Prepended with FRAME_UNIFORMS_WGSL, lightWgsl, and ATMOS_LUT_WGSL.
//
// Reads reversed-Z scene depth (depth == 0 is sky -> discarded untouched), reconstructs
// camera-relative terrain distance and direction, evaluates cancellation-free near-slab
// airmass matching sky.wgsl, samples precomputed Hillaire transmittance & in-scatter LUTs,
// applies 3-point Simpson shadow-plate light dimming, and outputs vec4(inScatter, transmittance)
// for single-pass hardware HDR blending: dstColor = dstColor * transmittance + inScatter.

const ATMOS_INV_TWO_PI: f32 = 0.15915494309189535;

struct AtmosUniforms {
  // x: camSNorm, y: eh (h/R), z: rc (1 - eh), w: cAir = (airOverR - eh)*(2 - airOverR - eh)
  cam0: vec4<f32>,
  // x: u0Norm, y: u0OverR, z: airOverR, w: verticalTau
  cam1: vec4<f32>,
  // x: airThicknessM, y: airMinusH (H_air - h0, float64 diff), z: twoMinusSum (2 - airOverR - eh), w: invHalfW
  slab0: vec4<f32>,
  // x: distToPosWallM (halfW - u), y: distToNegWallM (halfW + u), z: radiusM, w: invRadiusM
  slab1: vec4<f32>,
  // xyz: tintRGB, w: unused
  tint: vec4<f32>,
  // Fallback packed light block when FrameUniforms.light is zeroed (standalone tests/workbenches).
  fallbackLight: array<vec4<f32>, 4>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> atmos: AtmosUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var transmittanceLut: texture_2d<f32>;
@group(0) @binding(4) var dayScatterLut: texture_2d<f32>;
@group(0) @binding(5) var warmDeltaLut: texture_2d<f32>;
@group(0) @binding(6) var lutSampler: sampler;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  var out: VOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.ndc = vec2<f32>(x, y);
  return out;
}

fn atmosWarmthFor(lightKind: f32, sunVisible: f32, sunDirZ: f32) -> f32 {
  if (lightKind < 0.5) {
    let v = clamp(sunVisible, 0.0, 1.0);
    return 4.0 * v * (1.0 - v) * 0.75;
  }
  if (lightKind < 1.5) {
    let lowWarm = 1.0 - smoothstep(0.0, 0.30, sunDirZ);
    return lowWarm * smoothstep(-0.18, 0.04, sunDirZ);
  }
  return 0.0;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Sky pixels sit at reversed-Z depth 0: leave sky colour untouched.
  let depth = textureLoad(depthTex, vec2<i32>(in.pos.xy), 0);
  if (depth <= 0.0) {
    discard;
  }

  let verticalTau = atmos.cam1.w;
  let airThicknessM = atmos.slab0.x;
  if (verticalTau <= 0.0 || airThicknessM <= 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  // Reconstruct camera-relative ray and distance from reversed-Z infinite perspective depth.
  let clipH = frame.invViewProj * vec4<f32>(in.ndc, depth, 1.0);
  let rayLen = length(clipH.xyz);
  let dir = clipH.xyz / max(rayLen, 1e-6);
  let distM = rayLen / max(clipH.w, 1e-30);

  let camSNorm = atmos.cam0.x;
  let eh = atmos.cam0.y;
  let rc = atmos.cam0.z;
  let cAir = atmos.cam0.w;
  let u0Norm = atmos.cam1.x;
  let u0OverR = atmos.cam1.y;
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

  var m1: f32 = 0.0;
  var segStartM: f32 = 0.0;
  var segEndM: f32 = 0.0;

  if (eh > -0.1 && eh < airOverR && abs(u0Norm) <= 1.0) {
    // Camera strictly inside the air slab.
    if (b <= 0.0 || discAir <= 0.0 || a <= 1e-12) {
      segStartM = 0.0;
      segEndM = dClip;
      m1 = dClip / airThicknessM;
    } else {
      let sd = sqrt(discAir);
      let dExit = (airMinusH * twoMinusSum) / max(b + sd, 1e-12);
      let dEnd = min(dExit, dClip);
      segStartM = 0.0;
      segEndM = max(dEnd, 0.0);
      m1 = segEndM / airThicknessM;
      // Small-ring curved re-entry into far air shell if terrain exceeds vacuum gap.
      let dReenter = ((b + sd) / a) * radiusM;
      if (dClip > dReenter) {
        m1 += (dClip - dReenter) / airThicknessM;
      }
    }
  } else if (eh >= airOverR && a > 1e-12 && discAir >= 0.0) {
    // Camera in vacuum above the air slab looking down at terrain.
    let sd = sqrt(discAir);
    if (cAir <= 0.0 || b > 0.0) {
      let dEnter = select(
        ((b + sd) / a) * radiusM,
        ((-airMinusH) * twoMinusSum) / max(sd - b, 1e-12),
        b <= 0.0,
      );
      if (dClip > dEnter) {
        segStartM = dEnter;
        segEndM = dClip;
        m1 = (dClip - dEnter) / airThicknessM;
      }
    }
  }

  if (m1 <= 0.0) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  // Select live frame.light when populated; otherwise use fallbackLight packed by @arcward/light.
  let fl0 = frame.light[0];
  let useFrameLight = (abs(fl0.x) + abs(fl0.y) + abs(fl0.z) + abs(fl0.w)) > 0.0;
  let light0 = select(atmos.fallbackLight[0], frame.light[0], useFrameLight);
  let light1 = select(atmos.fallbackLight[1], frame.light[1], useFrameLight);
  let light2 = select(atmos.fallbackLight[2], frame.light[2], useFrameLight);
  let lightKind = light0.x;

  // 3-point Simpson light integration along the air-containing segment [segStartM, segEndM]
  // for smooth shadow-plate dimming and eclipse penumbra warmth across distant ground.
  let d0 = segStartM;
  let dMid = 0.5 * (segStartM + segEndM);
  let d1 = segEndM;

  let t0 = d0 * invRadiusM;
  let phi0 = atan2(t0 * dir.x, -(t0 * dir.z - rc));
  let s0 = fract(camSNorm + phi0 * ATMOS_INV_TWO_PI);
  let u0 = clamp(u0Norm + d0 * dir.y * invHalfW, -1.0, 1.0);
  let lSample0 = lightSampleAtVec4(light0, light1, light2, s0, u0);

  let tMid = dMid * invRadiusM;
  let phiMid = atan2(tMid * dir.x, -(tMid * dir.z - rc));
  let sMid = fract(camSNorm + phiMid * ATMOS_INV_TWO_PI);
  let uMid = clamp(u0Norm + dMid * dir.y * invHalfW, -1.0, 1.0);
  let lSampleMid = lightSampleAtVec4(light0, light1, light2, sMid, uMid);

  let t1 = d1 * invRadiusM;
  let phi1 = atan2(t1 * dir.x, -(t1 * dir.z - rc));
  let s1 = fract(camSNorm + phi1 * ATMOS_INV_TWO_PI);
  let u1 = clamp(u0Norm + d1 * dir.y * invHalfW, -1.0, 1.0);
  let lSample1 = lightSampleAtVec4(light0, light1, light2, s1, u1);

  let raySkyLight = 0.25 * lSample0.skyLight + 0.5 * lSampleMid.skyLight + 0.25 * lSample1.skyLight;
  let w0 = atmosWarmthFor(lightKind, lSample0.sunVisible, lSample0.sunDirLocal.z);
  let wMid = atmosWarmthFor(lightKind, lSampleMid.sunVisible, lSampleMid.sunDirLocal.z);
  let w1 = atmosWarmthFor(lightKind, lSample1.sunVisible, lSample1.sunDirLocal.z);
  let rayWarmth = clamp(0.25 * w0 + 0.5 * wMid + 0.25 * w1, 0.0, 1.0);

  // Match sky.wgsl's sunCos across all three light schemes.
  var sunCos: f32 = 0.0;
  if (lightKind < 0.5) {
    let toStar = vec3<f32>(0.0, -u0OverR, rc);
    let starAxisDir = toStar / max(length(toStar), 1e-5);
    sunCos = clamp(dot(dir, starAxisDir), -1.0, 1.0);
  } else if (lightKind < 1.5) {
    let sDir = normalize(lSample0.sunDirLocal);
    sunCos = clamp(dot(dir, sDir), -1.0, 1.0);
  } else {
    sunCos = clamp(dir.z, 0.0, 1.0);
  }

  // Sample precomputed Hillaire LUTs at exact texel-center UVs.
  let lutU = atmosTexelCenterUv(atmosAirmassToLutU(m1), ATMOS_LUT_W);
  let lutV = atmosTexelCenterUv(atmosSunCosToLutV(sunCos), ATMOS_LUT_H);
  let uv = vec2<f32>(lutU, lutV);

  let T = textureSampleLevel(transmittanceLut, lutSampler, uv, 0.0).r;
  let daySample = textureSampleLevel(dayScatterLut, lutSampler, uv, 0.0);
  let warmSample = textureSampleLevel(warmDeltaLut, lutSampler, uv, 0.0);

  let tintRGB = atmos.tint.xyz;
  let nightGlow = tintRGB * vec3<f32>(0.008, 0.011, 0.016) * daySample.a;
  let litScatter = (daySample.rgb + rayWarmth * warmSample.rgb) * max(raySkyLight, 0.0);
  let inScatter = max(litScatter + nightGlow, vec3<f32>(0.0));

  // Hardware blend: dstColor = 1.0 * inScatter + T * dstColor.
  return vec4<f32>(inScatter, clamp(T, 0.0, 1.0));
}
