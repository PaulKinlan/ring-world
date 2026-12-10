// Archlight & Nocturnal Moonbow (`?flags=lunar-moonbow`, order 388 = PASS_ORDER.clouds + 78).
// Prepended by `pass.ts` with f16/f32 aliases (`lmf16`, `lmvec3`).
//
// Design invariants:
// - Silvery-pearlescent primary 42-deg nocturnal moonbow with whisper-soft pastel dispersion rims
//   (pale rose outer, pearlescent ivory-mint core, opalescent ice-violet inner) plus a ghostly
//   51.5-deg inverted secondary arc and subtle Alexander's dark band contrast.
// - Fast angular & horizon early-outs execute BEFORE `textureLoad(depthTex)`.
// - Reversed-Z depth-aware sky/mist fade: crisp nearby foreground terrain (<= 110 m) receives
//   exact 0 RGB, distant misty valleys/cascades (110..380 m) fade in smoothly, and open sky
//   (sceneDepth <= 1e-6) receives full nocturnal archlight visibility.
// - Supports both open rings (`bandPairs == 0`) and closed O'Neill Option B cylinders
//   (`bandPairs >= 1`, analytic barrel vs end-cap intersection so opaque end-caps never emit
//   false open-sky moonbow glow while glass window bays & distant interior mist glow naturally).
// - Left-handed Arcward camera basis matching `frame/camera.ts`, zero exponential power calls,
//   zero screen-space derivatives, all `smoothstep(lo < hi)`, WCAG-calm HDR cap (<= 0.22),
//   and exact 0-byte `reducedMotion` freeze.

const LM_RAD_TO_DEG: f32 = 57.29577951308232;
const LM_INV_TWO_PI: f32 = 0.15915494309;

struct LunarMoonbowUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camFwd: vec4<f32>,
  // xyz: left-handed camera right unit vector (-sin(yaw), cos(yaw), 0), w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: nearM (0.05)
  camUp: vec4<f32>,
  // xyz: unit anti-archlight direction (-lightDir), w: strength [0, 1]
  antiLight: vec4<f32>,
  // rgb: silvery-pearlescent archlight tint, a: maxHdr (<= 0.22)
  archTint: vec4<f32>,
  // x: animTimeS (0 when reducedMotion), y: seedPhase, z: minDistM (110), w: humidity [0, 1]
  params0: vec4<f32>,
  // x: rc (1 - h/R), y: cCyl (eh*(2-eh)), z: u0Norm, w: halfWOverR
  cyl0: vec4<f32>,
  // x: rOverHalfW, y: camSNorm, z: bandPairs (0 open-ring, >=1 Option B), w: motionScale (0 or 1)
  cyl1: vec4<f32>,
  // x: primaryDeg (41.55), y: secondaryDeg (51.45), z: outerCosMin, w: innerCosMax
  archDeg: vec4<f32>,
};

@group(0) @binding(0) var<uniform> lm: LunarMoonbowUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  let depthDims = textureDimensions(depthTex, 0);
  let depthTexMissing = (depthDims.x | depthDims.y) == 0u;
  let minCosView = max(
    0.15,
    inverseSqrt(1.0 + lm.camRight.w * lm.camRight.w + lm.camFwd.w * lm.camFwd.w),
  );
  let zCutoff = select(
    1.0,
    clamp((lm.camUp.w * 1.002) / (lm.params0.z * minCosView), 0.0, 1.0),
    lm.params0.z > 0.0,
  );
  var out: VOut;
  out.pos = vec4<f32>(ndc, select(zCutoff, 2.0, depthTexMissing), 1.0);
  out.ndc = ndc;
  return out;
}

fn lmGauss(thetaDeg: f32, centerDeg: f32, sigmaDeg: f32) -> f32 {
  let d = (thetaDeg - centerDeg) / sigmaDeg;
  return exp(-0.5 * d * d);
}

// Analytic O'Neill Option B interior visibility on open-sky rays:
// Returns 0 on opaque end-caps (`tCap < tHull`), full 1 across transparent 60-deg glass window
// bays, and soft distant interior-mist transmission across the far cylinder air column.
fn lmOptionBSkyMask(dir: vec3<f32>) -> f32 {
  let bandPairs = lm.cyl1.z;
  if (bandPairs < 0.5) {
    return 1.0;
  }

  let rc = lm.cyl0.x;
  let cCyl = lm.cyl0.y;
  let u0Norm = lm.cyl0.z;
  let halfWOverR = lm.cyl0.w;

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  var tHull: f32 = 1e6;
  if (a > 1e-8) {
    let disc = max(b * b + a * cCyl, 0.0);
    let sq = sqrt(disc);
    if (cCyl >= 0.0) {
      let t = select(cCyl / max(sq - b, 1e-12), (b + sq) / a, b >= 0.0);
      if (t > 0.0) {
        tHull = t;
      }
    } else if (b > 0.0) {
      let t = (-cCyl) / max(b + sq, 1e-12);
      if (t > 0.0) {
        tHull = t;
      }
    }
  }

  var tCap: f32 = 1e6;
  if (abs(dir.y) > 1e-6 && abs(u0Norm) <= 1.0) {
    let outSign = select(-1.0, 1.0, dir.y > 0.0);
    let t = ((outSign - u0Norm) * halfWOverR) / dir.y;
    if (t > 0.0) {
      tCap = t;
    }
  }

  // Opaque end-cap discs block external sky archlight cleanly.
  if (tCap < tHull || tHull >= 1e5) {
    return 0.0;
  }

  // Compute cylinder circumference fraction at the barrel intersection point.
  let hitX = dir.x * tHull;
  let hitZ = dir.z * tHull - rc;
  let phiRad = atan2(hitX, -hitZ);
  let hitSNorm = fract(lm.cyl1.y + phiRad * LM_INV_TWO_PI);
  let ph = fract(hitSNorm * bandPairs);
  let windowMask = smoothstep(0.51, 0.55, ph) * (1.0 - smoothstep(0.95, 0.99, ph));

  // Long atmospheric mist path inside the cylinder interior softly carries archlight even in
  // front of distant opposite strips, peaking cleanly through the transparent window bays.
  let interiorAirPath = smoothstep(0.18, 0.85, tHull) * 0.42;
  return clamp(max(windowMask, interiorAirPath), 0.0, 1.0);
}

fn clampLunarMoonbowHdr(raw: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  if (!(maxHdr > 0.0) || !(maxHdr <= 1e20)) {
    return vec3<f32>(0.0);
  }
  let safeR = select(0.0, raw.r, raw.r > 0.0 && raw.r <= 1e20);
  let safeG = select(0.0, raw.g, raw.g > 0.0 && raw.g <= 1e20);
  let safeB = select(0.0, raw.b, raw.b > 0.0 && raw.b <= 1e20);
  let safe = vec3<f32>(safeR, safeG, safeB);
  let peak = max(safe.r, max(safe.g, safe.b));
  return select(safe, safe * (maxHdr / peak), peak > maxHdr);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = lm.antiLight.w;
  if (!(strength > 1e-4) || !(strength <= 1e20)) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts.
  let rawDir =
    lm.camFwd.xyz +
    lm.camRight.xyz * (in.ndc.x * lm.camRight.w) +
    lm.camUp.xyz * (in.ndc.y * lm.camFwd.w);
  let len2 = dot(rawDir, rawDir);
  if (!(len2 > 1e-12) || !(len2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let rd = rawDir * inverseSqrt(len2);

  // Fast horizon & anti-archlight angular cone early-out BEFORE reading depthTex.
  let horizonVis = smoothstep(-0.32, -0.02, rd.z);
  if (horizonVis <= 0.002) {
    return vec4<f32>(0.0);
  }

  let cosAnti = clamp(dot(rd, lm.antiLight.xyz), -1.0, 1.0);
  if (cosAnti < lm.archDeg.z || cosAnti > lm.archDeg.w) {
    return vec4<f32>(0.0);
  }

  // Reversed-Z depth-aware sky/mist fade: crisp nearby foreground terrain (<= 110 m) receives
  // exact 0 RGB; distant misty valleys (110..380 m) transition smoothly; open sky gets full path.
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);

  var depthVis: f32 = 1.0;
  if (sceneDepth > 1e-6) {
    let cosView = max(dot(rd, lm.camFwd.xyz), 0.15);
    let linearDist = lm.camUp.w / (sceneDepth * cosView);
    let minDist = lm.params0.z;
    if (linearDist <= minDist) {
      return vec4<f32>(0.0);
    }
    depthVis = smoothstep(minDist, minDist + 270.0, linearDist);
  } else {
    depthVis = lmOptionBSkyMask(rd);
    if (depthVis <= 0.002) {
      return vec4<f32>(0.0);
    }
  }

  let thetaDeg = acos(cosAnti) * LM_RAD_TO_DEG;

  // Drift is strictly 0 when reducedMotion is active (exact 0-byte freeze across time).
  let drift = lm.params0.x * lm.cyl1.w;
  let seedPhase = lm.params0.y;
  let az = atan2(rd.y, rd.x);

  // 1. Primary 42-deg silvery-pearlescent nocturnal moonbow:
  //    Dominant luminous moonlit-silver core (~72%) with whisper-soft pastel dispersion rims
  //    (pale rose-amber outer ~42.3 deg, pearl-mint center ~41.4 deg, ice-violet inner ~40.4 deg).
  let pCore = lmGauss(thetaDeg, lm.archDeg.x, 1.05);
  let pOuterRose = lmGauss(thetaDeg, lm.archDeg.x + 0.72, 0.56);
  let pMidMint = lmGauss(thetaDeg, lm.archDeg.x - 0.12, 0.52);
  let pInnerViolet = lmGauss(thetaDeg, lm.archDeg.x - 1.02, 0.52);

  let silverCol = lmvec3(0.92, 0.95, 1.00);
  let pastelRim = lmvec3(
    lmf16(pOuterRose * 1.12 + pInnerViolet * 0.42),
    lmf16(pMidMint * 0.98 + pOuterRose * 0.48),
    lmf16(pInnerViolet * 1.16 + pMidMint * 0.62),
  );
  let primaryRgb =
    silverCol * lmf16(pCore * 0.215) +
    pastelRim * lmf16(0.068);

  // 2. Subtle scotopic inner-disc veil (< 40.3 deg) contrasting against Alexander's dark band
  //    (43.2..49.6 deg stays cleanly dark).
  let innerVeil =
    (1.0 - smoothstep(39.4, 42.0, thetaDeg)) *
    smoothstep(26.2, 38.2, thetaDeg) *
    0.026;
  let veilRgb = silverCol * lmf16(innerVeil);

  // 3. Ghostly 51.5-deg inverted secondary moonbow (very faint silver-blue arc with pale inner rose).
  let sCore = lmGauss(thetaDeg, lm.archDeg.y, 1.18);
  let sInnerRose = lmGauss(thetaDeg, lm.archDeg.y - 0.78, 0.68);
  let sOuterBlue = lmGauss(thetaDeg, lm.archDeg.y + 0.85, 0.72);
  let secondaryRgb = (
    silverCol * lmf16(sCore * 0.068) +
    lmvec3(
      lmf16(sInnerRose * 1.05),
      lmf16(sCore * 0.82),
      lmf16(sOuterBlue * 1.12),
    ) * lmf16(0.022)
  );

  // Gentle misty nocturnal drift across the arch (frozen bit-for-bit when drift == 0).
  let mistVeil =
    0.88 +
    0.07 * sin(az * 5.0 + seedPhase + drift * 0.18) +
    0.05 * cos(rd.z * 11.0 - az * 3.0 - drift * 0.11);

  let scale = lmf16(clamp(strength * depthVis * horizonVis * mistVeil, 0.0, 2.0));
  let safeTintR = select(0.88, clamp(lm.archTint.r, 0.0, 2.0), lm.archTint.r >= 0.0 && lm.archTint.r <= 1e6);
  let safeTintG = select(0.92, clamp(lm.archTint.g, 0.0, 2.0), lm.archTint.g >= 0.0 && lm.archTint.g <= 1e6);
  let safeTintB = select(1.0, clamp(lm.archTint.b, 0.0, 2.0), lm.archTint.b >= 0.0 && lm.archTint.b <= 1e6);
  let tint = lmvec3(lmf16(safeTintR), lmf16(safeTintG), lmf16(safeTintB));
  let rawRgb = (primaryRgb + veilRgb + secondaryRgb) * tint * scale;
  let capped = clampLunarMoonbowHdr(vec3<f32>(rawRgb), lm.archTint.w);

  return vec4<f32>(capped, 0.0);
}
