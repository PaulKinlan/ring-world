// Deferred screen-space firelight illuminating ground, rocks, shelters and surroundings around
// active hearths & near signal fires (`ShelterHearthPass` + `SignalFiresPass`, #4991, design 33/52).
// Prepended with f16/f32 aliases (`shf16`, `shvec3`, `shvec4`) + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL.
// Runs inside the exact same `depthReadOnly: true` render pass as the flame billboards (0 extra
// TBDR load/store passes), projecting each fire's 3D light sphere to a tight screen-space quad,
// unprojecting reversed-Z `depthTex`, reconstructing edge-preserving surface normals, and adding
// physically-based warm flickering Lambertian + grazing rim firelight scaled by the shared light
// model (`@arcward/light` skyLight & sunVisible) and `frame.exposure.x`.
// Power-free, derivative-free, strictly ordered smoothstep(lo < hi), strict vacuum honesty, and
// exact 0-byte / 0-pixel reducedMotion freeze when animTimeS == 0.

const SH_FL_TAU: f32 = 6.283185307179586;

struct ShelterHearthUniforms {
  // (animTimeS, altFade, hdrCap, skyLight)
  motion: vec4<f32>,
  // (camRightX, camRightY, camRightZ, sinPitch)
  camRight: vec4<f32>,
  // (camUpX, camUpY, camUpZ, reducedMotion)
  camUp: vec4<f32>,
  // (windS, windU, starR, starG)
  windStar: vec4<f32>,
  // (starB, camH, ringRadiusM, airDensity)
  env: vec4<f32>,
  // (qualityTier, firelightGain, firelightHdrCap, sunVisible)
  tuning: vec4<f32>,
}

struct ShelterHearthInstance {
  // (deltaS, deltaU, baseH, radiusM)
  posRadius: vec4<f32>,
  // (plumeHeightM, combustionWarmth, beaconIntensity, smokeDensity)
  thermal: vec4<f32>,
  // (phase01, vacuumMode, seed01, distFade)
  state: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: ShelterHearthUniforms;
@group(0) @binding(2) var<storage, read> instances: array<ShelterHearthInstance>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct FirelightVsOut {
  @builtin(position) pos: vec4<f32>,
  // Pre-unprojected z=0 clip-space ray so fragments avoid per-pixel mat4 multiplies.
  @location(0) clip0: vec4<f32>,
  // (lightPosRel.xyz, lightRadiusM)
  @location(1) @interpolate(flat, either) lightPosRad: vec4<f32>,
  // (combustionGain, beaconGain, phaseTau, seed01)
  @location(2) @interpolate(flat, either) lightMeta: vec4<f32>,
}

fn safeFlNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (!(l2 > 1e-10 && l2 <= 1e24)) {
    return fallback;
  }
  return v * inverseSqrt(l2);
}

fn clampFirelightHdr(rgb: vec3<f32>, hdrCap: f32) -> vec3<f32> {
  let inRange = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let clean = select(
    select(vec3<f32>(0.0), vec3<f32>(hdrCap), rgb > vec3<f32>(1e20)),
    rgb,
    inRange,
  );
  let safeCap = clamp(select(0.72, hdrCap, hdrCap >= 0.05 && hdrCap <= 64.0), 0.05, 64.0);
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > safeCap) {
    return clean * (safeCap / peak);
  }
  return clean;
}

fn flHash21(p: vec2<f32>) -> f32 {
  let q = fract(p * vec2<f32>(123.34, 456.21));
  let r = q + dot(q, q + vec2<f32>(45.32));
  return fract(r.x * r.y);
}

fn flNoise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let w = f * f * (vec2<f32>(3.0) - 2.0 * f);
  let a = flHash21(i);
  let b = flHash21(i + vec2<f32>(1.0, 0.0));
  let c = flHash21(i + vec2<f32>(0.0, 1.0));
  let d = flHash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

// Edge-preserving reversed-Z normal reconstruction from depthTex (zero derivatives).
fn reconstructFirelightNormal(
  px: vec2<i32>,
  dimsM1: vec2<i32>,
  invDims: vec2<f32>,
  depthC: f32,
  clipW: f32,
  pC: vec3<f32>,
) -> vec3<f32> {
  let dR = textureLoad(depthTex, min(px + vec2<i32>(1, 0), dimsM1), 0);
  let dL = textureLoad(depthTex, max(px - vec2<i32>(1, 0), vec2<i32>(0)), 0);
  let dD = textureLoad(depthTex, min(px + vec2<i32>(0, 1), dimsM1), 0);
  let dU = textureLoad(depthTex, max(px - vec2<i32>(0, 1), vec2<i32>(0)), 0);

  let useR = dR > 0.0 && (dL <= 0.0 || abs(dR - depthC) <= abs(dL - depthC));
  let useU = dU > 0.0 && (dD <= 0.0 || abs(dU - depthC) <= abs(dD - depthC));
  let dX = select(dL, dR, useR);
  let dY = select(dD, dU, useU);
  if (!(dX > 1e-6 && dY > 1e-6)) {
    return safeFlNorm3(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }

  let col0x = frame.invViewProj[0] * (2.0 * invDims.x);
  let col1y = frame.invViewProj[1] * (2.0 * invDims.y);
  let col2 = frame.invViewProj[2];
  let ddX = dX - depthC;
  let ddY = dY - depthC;
  let clipXw = clipW + select(-col0x.w, col0x.w, useR) + col2.w * ddX;
  let clipYw = clipW + select(-col1y.w, col1y.w, useU) + col2.w * ddY;
  if (!(abs(clipXw) > 1e-6 && abs(clipYw) > 1e-6)) {
    return safeFlNorm3(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }

  let deltaX = col0x + col2 * select(-ddX, ddX, useR);
  let deltaY = col1y + col2 * select(-ddY, ddY, useU);
  let vX = deltaX.xyz - pC * deltaX.w;
  let vY = deltaY.xyz - pC * deltaY.w;
  let nRaw = cross(vX, vY);
  let nLen2 = dot(nRaw, nRaw);
  let scaleW = clipXw * clipYw;
  if (!(nLen2 > 1e-22 * scaleW * scaleW && nLen2 <= 1e28)) {
    return safeFlNorm3(-pC, vec3<f32>(0.0, 0.0, 1.0));
  }
  var n = nRaw * inverseSqrt(nLen2);
  if (dot(n, -pC) < 0.0) {
    n = -n;
  }
  return n;
}

@vertex
fn vsFirelight(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> FirelightVsOut {
  var out: FirelightVsOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.clip0 = vec4<f32>(0.0);
  out.lightPosRad = vec4<f32>(0.0);
  out.lightMeta = vec4<f32>(0.0);

  let inst = instances[iid];
  let vacuumMode = inst.state.y;
  let distFade = clamp(inst.state.w * u.motion.y, 0.0, 1.0);
  let firelightScale = clamp(u.tuning.y, 0.0, 2.0);
  let combustionWarmth = inst.thermal.y * (1.0 - step(0.5, vacuumMode));
  let beaconIntensity = inst.thermal.z;

  let t = u.motion.x;
  let phaseTau = inst.state.x * SH_FL_TAU;
  let seed = inst.state.z;
  let dance = select(0.0, 1.0, combustionWarmth > 0.01 && t > 0.0);

  // Calm multi-harmonic firelight flicker (<= 1.13 Hz, frozen at 1.0 when reducedMotion sets t == 0).
  let flicker = 1.0 + dance * (
    0.08 * sin(t * 4.3 + phaseTau) +
    0.05 * cos(t * 7.1 + seed * SH_FL_TAU)
  );
  let beaconPulse = 1.0 + select(0.0, 0.04 * sin(t * 0.85 + phaseTau * 0.5), t > 0.0);

  let combustionGain = combustionWarmth * flicker * distFade * firelightScale;
  let beaconGain = beaconIntensity * beaconPulse * distFade * firelightScale;
  if (max(combustionGain, beaconGain) <= 0.002) {
    return out;
  }

  let radiusM = max(1.0, inst.posRadius.w);
  let lightRadiusM = clamp(radiusM * 8.5, 13.0, 28.0);
  let lightHeightM = clamp(radiusM * 0.68, 0.95, 2.4);

  // Subtle organic flame-center sway so shadows on surrounding rocks breathe with the fire.
  let swayS = dance * 0.14 * sin(t * 3.1 + phaseTau);
  let swayU = dance * 0.14 * cos(t * 3.7 + seed * SH_FL_TAU);
  let swayH = dance * 0.08 * sin(t * 5.2 + phaseTau * 1.4);

  let lightPos = cylinderCamRelPos(
    inst.posRadius.x + swayS,
    inst.posRadius.y + swayU,
    inst.posRadius.z + lightHeightM + swayH,
    u.env.y,
    u.env.z,
  );

  // Project a tight conservative NDC quad around the firelight volume (trimmed vertically around
  // the ground plane to minimize sky overdraw while never clipping when the camera is inside).
  var minNdc = vec2<f32>(2.0, 2.0);
  var maxNdc = vec2<f32>(-2.0, -2.0);
  let camDistSq = dot(lightPos, lightPos);
  let nearSphereR = lightRadiusM * 1.18;
  if (camDistSq <= nearSphereR * nearSphereR) {
    minNdc = vec2<f32>(-1.0, -1.0);
    maxNdc = vec2<f32>(1.0, 1.0);
  } else {
    let zDown = lightRadiusM * 0.55;
    let zUp = lightRadiusM * 0.72;
    var crossesNear = false;
    for (var ci: u32 = 0u; ci < 8u; ci = ci + 1u) {
      let sx = select(-lightRadiusM, lightRadiusM, (ci & 1u) != 0u);
      let sy = select(-lightRadiusM, lightRadiusM, (ci & 2u) != 0u);
      let sz = select(-zDown, zUp, (ci & 4u) != 0u);
      let c = frame.viewProj * vec4<f32>(lightPos + vec3<f32>(sx, sy, sz), 1.0);
      if (!(c.w > 0.05)) {
        crossesNear = true;
      } else {
        let p = c.xy / c.w;
        minNdc = min(minNdc, p);
        maxNdc = max(maxNdc, p);
      }
    }
    if (crossesNear) {
      minNdc = vec2<f32>(-1.0, -1.0);
      maxNdc = vec2<f32>(1.0, 1.0);
    } else {
      minNdc = clamp(minNdc, vec2<f32>(-1.0), vec2<f32>(1.0));
      maxNdc = clamp(maxNdc, vec2<f32>(-1.0), vec2<f32>(1.0));
    }
  }
  if (maxNdc.x <= minNdc.x + 1e-4 || maxNdc.y <= minNdc.y + 1e-4) {
    return out;
  }

  var ndc = vec2<f32>(minNdc.x, minNdc.y);
  switch vid {
    case 0u: { ndc = vec2<f32>(minNdc.x, minNdc.y); }
    case 1u: { ndc = vec2<f32>(maxNdc.x, minNdc.y); }
    case 2u: { ndc = vec2<f32>(maxNdc.x, maxNdc.y); }
    case 3u: { ndc = vec2<f32>(minNdc.x, minNdc.y); }
    case 4u: { ndc = vec2<f32>(maxNdc.x, maxNdc.y); }
    default: { ndc = vec2<f32>(minNdc.x, maxNdc.y); }
  }

  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.clip0 = frame.invViewProj * vec4<f32>(ndc, 0.0, 1.0);
  out.lightPosRad = vec4<f32>(lightPos, lightRadiusM);
  out.lightMeta = vec4<f32>(combustionGain, beaconGain, phaseTau, seed);
  return out;
}

@fragment
fn fsFirelight(in: FirelightVsOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let dimsM1 = dims - vec2<i32>(1);
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dimsM1);
  let sceneDepth = textureLoad(depthTex, px, 0);
  // Sky / infinity has depth 0 in reversed-Z: never tint empty sky.
  if (!(sceneDepth > 1e-6 && sceneDepth <= 1e20)) {
    return vec4<f32>(0.0);
  }

  let clipC = in.clip0 + frame.invViewProj[2] * sceneDepth;
  if (!(abs(clipC.w) > 1e-6 && abs(clipC.w) <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let pC = clipC.xyz / clipC.w;

  let lightPos = in.lightPosRad.xyz;
  let lightR = max(in.lightPosRad.w, 1.0);
  let L = lightPos - pC;
  let d2 = dot(L, L);
  let r2 = lightR * lightR;
  if (!(d2 >= 0.0 && d2 < r2)) {
    return vec4<f32>(0.0);
  }

  let invDims = 1.0 / vec2<f32>(dims);
  let nC = reconstructFirelightNormal(px, dimsM1, invDims, sceneDepth, clipC.w, pC);

  let invD = inverseSqrt(max(d2, 0.04));
  let dist = d2 * invD;
  let lDir = L * invD;
  let radialT = clamp(dist / lightR, 0.0, 1.0);

  // Smooth windowed inverse-square falloff (C1-smooth to 0 at lightR).
  let win = 1.0 - radialT * radialT;
  let atten = (win * win) / (1.0 + d2 * 0.19);

  // Physically honest Lambertian illumination: facing terrain slopes & rock facets glow brightly,
  // while back faces of occluding boulders/ridges drop cleanly into shadow.
  let rawNdl = dot(nC, lDir);
  let ndotl = max(0.0, rawNdl) * 0.92 + smoothstep(-0.14, 0.28, rawNdl) * 0.08;
  if (ndotl <= 0.001) {
    return vec4<f32>(0.0);
  }

  // Subtle grazing warm sheen on fire-facing stone & damp soil (algebraic ^8, zero pow).
  let viewDir = safeFlNorm3(-pC, vec3<f32>(0.0, 0.0, 1.0));
  let halfV = safeFlNorm3(lDir + viewDir, lDir);
  let ndh = max(0.0, dot(nC, halfV));
  let spec2 = ndh * ndh;
  let spec4 = spec2 * spec2;
  let rockRim = spec4 * spec4 * max(0.0, rawNdl) * 0.22;

  let combustionGain = in.lightMeta.x;
  let beaconGain = in.lightMeta.y;
  let seed = in.lightMeta.w;
  let t = u.motion.x;
  let highQuality = u.tuning.x >= 0.5;

  // Hero-tier dancing ground firelight ripples (frozen at 1.0 on laptop or reducedMotion t == 0).
  var danceMod: f32 = 1.0;
  if (highQuality && combustionGain > 0.01 && t > 0.0) {
    let rippleUv = L.xy * 0.42 + vec2<f32>(t * 0.95 + seed * 17.0, -t * 1.18 + seed * 23.0);
    let rNoise = flNoise2(rippleUv);
    danceMod = 0.88 + 0.24 * rNoise;
  }

  // Shared light model coupling (`@arcward/light` skyLight & sunVisible): full rich warmth at night
  // and dusk, naturally moderated when direct starlight dominates at noon.
  let skyLight = clamp(u.motion.w, 0.02, 1.5);
  let sunVis = clamp(u.tuning.w, 0.0, 1.0);
  let dayFactor = clamp(skyLight * 0.65 + sunVis * 0.35, 0.0, 1.0);
  let dayAtten = mix(1.0, 0.30, smoothstep(0.18, 0.92, dayFactor));

  // Auto-exposure guard keeps firelight rich amber-orange under high night exposure without washing out.
  let rawExp = frame.exposure.x;
  let expVal = select(1.0, rawExp, rawExp > 1e-4 && rawExp <= 64.0);
  let expGuard = 1.0 / clamp(sqrt(max(expVal, 1.0)), 1.0, 2.8);

  // Rich campfire blackbody ground light: vibrant warm orange-amber near coals to deep ember outward.
  let fireCol = mix(
    vec3<f32>(1.00, 0.43, 0.08),
    vec3<f32>(0.95, 0.21, 0.025),
    smoothstep(0.06, 0.82, radialT),
  );
  let beaconCol = vec3<f32>(1.00, 0.72, 0.30);

  let lightRgb =
    fireCol * (combustionGain * danceMod) +
    beaconCol * (beaconGain * 0.48);
  let shaded = lightRgb * (atten * (ndotl + rockRim) * dayAtten * expGuard * 1.95);
  let outRgb = clampFirelightHdr(shaded, u.tuning.z);
  let peak = max(outRgb.r, max(outRgb.g, outRgb.b));
  if (peak <= 0.0005) {
    return vec4<f32>(0.0);
  }
  // Alpha 0 with premultiplied blend (one / one-minus-src-alpha): pure additive physical light.
  return vec4<f32>(outRgb, 0.0);
}
