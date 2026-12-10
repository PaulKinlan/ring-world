// High-Altitude Pearlescent Cloudbow / White Fogbow (`?flags=fog-bow`, 34..41 deg diffraction arch).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Projects a tight 48-quad 3D anti-solar annular ring mesh (`draw(288, 1)`, theta in 24.0..47.8 deg)
// with hardware read-only reversed-Z depth test (`FB_HW_DEPTH`, `less` at `z = 1e-6 * vFwd` rejecting
// empty open sky before FS execution) onto distant valleys & cloud-deck depth
// (sceneDepth > 1e-6 AND linear distance > 80 m; exact 0 RGB on empty open sky AND near foreground <= 80 m).
// Left-handed Arcward camera basis, zero-atan2 Chebyshev azimuth modulation, zero exponential power
// calls, zero fragment derivatives, WCAG-calm 0.24 HDR additive cap, and exact 0-byte reducedMotion freeze.

override FB_HW_DEPTH: bool = false;

struct FogBowUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: nearM
  camUp: vec4<f32>,
  // xyz: unit anti-solar direction (-sunDir), w: strength [0, 1]
  antiSun: vec4<f32>,
  // x: animTimeS (0 when reducedMotion), y: seedPhase, z: minDistM (80), w: maxHdr (0.24)
  params0: vec4<f32>,
  // x: primaryDeg (37.6), y: outerGoldDeg (40.4), z: innerCyanDeg (33.2), w: reducedMotionFlag
  archDeg: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> fb: FogBowUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawDir: vec3<f32>,
  // xy: (sin(pAz), cos(pAz)), z: wrapped -animT * 0.07
  @location(1) @interpolate(flat) mistTrig: vec4<f32>,
};

const FB_RING_SEGS: u32 = 48u;
const FB_TAU: f32 = 6.283185307179586;

// Metal-3 fast-math safe ordered-comparison f32 hue-preserving HDR clamp (zero self-equality).
fn clampFogBowHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.24, maxHdr, maxHdr > 0.0 && maxHdr <= 1e20);
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb > vec3<f32>(0.0));
  let bounded = select(vec3<f32>(safeCap), nonNeg, nonNeg <= vec3<f32>(1e20));
  let clean = select(bounded, rgb, ok);
  let peak = max(clean.x, max(clean.y, clean.z));
  let scale = min(1.0, safeCap / max(peak, 1e-5));
  return clean * scale;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let quad = vid / 6u;
  let corner = vid % 6u;
  var dPhi: u32 = 0u;
  var dRad: u32 = 0u;
  if (corner == 1u) {
    dPhi = 1u;
  } else if (corner == 2u || corner == 4u) {
    dPhi = 1u;
    dRad = 1u;
  } else if (corner == 5u) {
    dRad = 1u;
  }

  let phi = f32(quad + dPhi) * (FB_TAU / f32(FB_RING_SEGS));
  // Padded inner/outer angles (24.0..47.8 deg) safely enclose cosAnti in [0.69, 0.90] (25.84..46.37 deg)
  // across all 48-gon chord sag.
  let cosT = select(0.9135455, 0.6717206, dRad == 1u);
  let sinT = select(0.4067366, 0.7408046, dRad == 1u);

  let a = fb.antiSun.xyz;
  let refV = select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 0.0, 0.0), abs(a.z) > 0.9);
  let rawT1 = cross(refV, a);
  let t1Len2 = dot(rawT1, rawT1);
  let t1 = select(vec3<f32>(1.0, 0.0, 0.0), rawT1 * inverseSqrt(max(t1Len2, 1e-10)), t1Len2 > 1e-10);
  let t2 = cross(a, t1);
  let skyDir = a * cosT + (t1 * cos(phi) + t2 * sin(phi)) * sinT;

  let vFwd = dot(skyDir, fb.camFwd.xyz);
  let vRight = dot(skyDir, fb.camRight.xyz);
  let vUp = dot(skyDir, fb.camUp.xyz);

  // Non-DCE depthTex retention in VS unlocks Metal 3 HW Early-Z (depthCompare: less at 1e-6).
  let dDims = textureDimensions(depthTex, 0);
  let hasDepthTex = dDims.x > 0u && dDims.y > 0u;
  let hwZ = select(2.0 * max(vFwd, 1.0), 1e-6 * vFwd, hasDepthTex);
  let zClip = select(0.0, hwZ, FB_HW_DEPTH);

  let animT = fb.params0.x;
  let pAz = fb.params0.y + animT * 0.14;
  let pTh = -animT * 0.07;
  let pThWrap = pTh - floor(pTh * (1.0 / FB_TAU) + 0.5) * FB_TAU;

  var out: VOut;
  out.pos = vec4<f32>(
    vRight / max(fb.camRight.w, 1e-4),
    vUp / max(fb.camFwd.w, 1e-4),
    zClip,
    vFwd,
  );
  out.rawDir = skyDir;
  out.mistTrig = vec4<f32>(sin(pAz), cos(pAz), pThWrap, 0.0);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = fb.antiSun.w;
  if (!(strength > 1e-4) || !(strength <= 1e20)) {
    return vec4<f32>(0.0);
  }

  let dirLen2 = dot(in.rawDir, in.rawDir);
  if (!(dirLen2 > 1e-12) || !(dirLen2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let dir = in.rawDir * inverseSqrt(dirLen2);

  // Fast anti-solar angular early-out BEFORE reading depthTex:
  // 28..45 deg cone around antiSun => cos(theta) in [0.707, 0.883].
  let cosAnti = dot(dir, fb.antiSun.xyz);
  if (cosAnti < 0.69 || cosAnti > 0.90) {
    return vec4<f32>(0.0);
  }

  // Strictly project onto distant valleys & cloud decks (sceneDepth > 1e-6 AND distM > 80 m).
  // Empty open sky (sceneDepth <= 1e-6) and near foreground (distM <= 80 m) get exact 0 RGB.
  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDimsI.x <= 0 || depthDimsI.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (sceneDepth <= 1e-6) {
    return vec4<f32>(0.0);
  }

  let cosView = max(dot(dir, fb.camFwd.xyz), 0.15);
  let distM = fb.camUp.w / (sceneDepth * cosView);
  let minDistM = fb.params0.z;
  if (distM <= minDistM) {
    return vec4<f32>(0.0);
  }
  let distMask = fb_f(smoothstep(minDistM, minDistM + 140.0, distM));

  let thetaDeg = acos(clamp(cosAnti, -1.0, 1.0)) * 57.2957795;

  // Gentle seamless misty-veil modulation around the arch via zero-atan2 Chebyshev sin(4*az + pAz)
  // (exact 0-byte frozen under reducedMotion).
  let rxy2 = dir.x * dir.x + dir.y * dir.y;
  let invRxy = inverseSqrt(max(rxy2, 1e-12));
  let c1 = fb_f(select(1.0, dir.x * invRxy, rxy2 > 1e-12));
  let s1 = fb_f(select(0.0, dir.y * invRxy, rxy2 > 1e-12));
  let s2 = fb_f(2.0) * s1 * c1;
  let c2 = c1 * c1 - s1 * s1;
  let s4 = fb_f(2.0) * s2 * c2;
  let c4 = c2 * c2 - s2 * s2;
  let sin4Az = s4 * fb_f(in.mistTrig.y) + c4 * fb_f(in.mistTrig.x);
  let mistMod = fb_f(0.86) + fb_f(0.14) * sin4Az * fb_f(cos(thetaDeg * 0.55 + in.mistTrig.z));

  // 1. Broad ghostly pearlescent-white primary fogbow band (~34..41 deg, centered 37.6 deg).
  let dPrimary = fb_f(thetaDeg - fb.archDeg.x);
  let primaryBand = exp2(dPrimary * dPrimary * fb_f(-0.1370560));

  // 2. Whisper-warm pale-gold outer diffraction rim (~39..42.5 deg, centered 40.4 deg).
  let dOuter = fb_f(thetaDeg - fb.archDeg.y);
  let outerGold = exp2(dOuter * dOuter * fb_f(-0.5193702)) * fb_f(smoothstep(37.2, 39.2, thetaDeg));

  // 3. Subtle pale-cyan inner supernumerary fringe (~31.5..35 deg, centered 33.2 deg).
  let dInner = fb_f(thetaDeg - fb.archDeg.z);
  let innerCyan =
    exp2(dInner * dInner * fb_f(-0.6924936)) * fb_f(1.0 - smoothstep(34.8, 36.8, thetaDeg));

  let whiteCol = fb_vec3(fb_f(0.96), fb_f(0.97), fb_f(0.99));
  let goldCol = fb_vec3(fb_f(1.00), fb_f(0.86), fb_f(0.62));
  let cyanCol = fb_vec3(fb_f(0.58), fb_f(0.92), fb_f(1.00));

  let rgb =
    whiteCol * (primaryBand * fb_f(0.78)) +
    goldCol * (outerGold * fb_f(0.44)) +
    cyanCol * (innerCyan * fb_f(0.40));

  let maxHdr = fb.params0.w;
  let scaled = vec3<f32>(rgb) * f32(fb_f(strength * 0.28) * distMask * mistMod);
  let finalRgb = clampFogBowHdr(scaled, maxHdr);
  return vec4<f32>(finalRgb, 0.0);
}
