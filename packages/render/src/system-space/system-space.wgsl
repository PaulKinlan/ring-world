// Star-centered whole-ring & O'Neill exterior orbital reveal pass (?flags=system-space, order 335, #1394, M6).
// Coordinate unit: 1 ring radius R (camPosR, ring = unit cylinder r=1, z in [-halfW, +halfW]).
// Camera-invariant polynomials (roConsts), ring parameters (ringMisc, shadeMeta), and star color
// live in @interpolate(flat, either) varyings evaluated once per fullscreen triangle.

struct SystemSpaceUniforms {
  camPosAlpha: vec4<f32>,      // xyz = camPosR, w = blendAlpha
  camRightFov: vec4<f32>,      // xyz = camRight, w = tanHalfFov
  camUpAspect: vec4<f32>,      // xyz = camUp, w = aspect
  camFwdTime: vec4<f32>,       // xyz = camForward, w = timeS
  starColorRadius: vec4<f32>,  // rgb = starColorRGB, w = starR
  ringGeom: vec4<f32>,         // x = halfWidthR, y = rimHeightR, z = breachAmt, w = oceanFrac
  shadowRing: vec4<f32>,       // x = shadowOrbitR, y = shadowCount, z = shadowDuty, w = shadowPhase
  miscMeta: vec4<f32>,         // x = ringSeedNorm, y = launchArcProgress, z = luminositySun, w = motionScale
  gatePos: array<vec4<f32>, 4>,// xyz = worldPosR, w = enabled
  arcPts: array<vec4<f32>, 4>, // xyz = worldPosR, w = brightness
  habitatExt: vec4<f32>,       // x = habitatMode (0=open, 1=optA, 2=optB), y = bandPairs, z = mirrorDeploy, w = coronalStreamers
};

override SS_HAS_SHADOWS: bool = true;
override SS_HAS_BREACHES: bool = true;
override SS_HAS_GATES: bool = true;
override SS_HAS_ARC: bool = true;
override SS_OPAQUE_ALPHA: bool = false;
override SS_IS_ONEILL: bool = false;

@group(0) @binding(0) var<uniform> sys: SystemSpaceUniforms;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) rayVec: vec3<f32>,
  @location(1) @interpolate(flat, either) roConsts: vec4<f32>,    // cStar, cMainCyl, cShadowCyl, roDotRo
  @location(2) @interpolate(flat, either) ringMisc: vec4<f32>,    // effectiveHalfW, invHalfW, breachThresh, invCoronaSpan
  @location(3) @interpolate(flat, either) starColHash: vec4<f32>, // starCol.xyz, hashSeed
  @location(4) @interpolate(flat, either) shadeMeta: vec4<f32>,   // shadeMul, oceanFrac, shadowCount/TAU, rSh
  @location(5) @interpolate(flat, either) surfStarCol: vec3<f32>, // starColorRGB * shadeMul
};

const TAU: f32 = 6.28318530718;
const INV_TAU: f32 = 0.15915494309;
const PI: f32 = 3.14159265359;
const SS_MAX_HDR: f32 = 32.0;

// Metal-3-fast-math-safe ordered-comparison f32 hue-preserving HDR cap (maps NaN/neg -> 0, +Inf -> cap).
fn clampSystemSpaceHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(SS_MAX_HDR, maxHdr, maxHdr >= 0.0 && maxHdr <= 64.0);
  let r = select(0.0, select(cap, rgb.r, rgb.r <= 65504.0), rgb.r >= 0.0);
  let g = select(0.0, select(cap, rgb.g, rgb.g <= 65504.0), rgb.g >= 0.0);
  let b = select(0.0, select(cap, rgb.b, rgb.b <= 65504.0), rgb.b >= 0.0);
  let safe = vec3<f32>(r, g, b);
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return safe * scale;
}

// Ordered Metal-3-safe hue-preserving clamp before half-precision shading (maps NaN/neg -> 0, > maxVal -> scaled).
fn ssSafeF16Vec3(rgb: vec3<f32>, maxVal: f32) -> ssvec3 {
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let safe = select(
    select(vec3<f32>(0.0), vec3<f32>(maxVal), rgb > vec3<f32>(1e20)),
    rgb,
    ok,
  );
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, maxVal / max(peak, 1e-6), peak > maxVal);
  let scaled = safe * scale;
  return ssvec3(ssf16(scaled.r), ssf16(scaled.g), ssf16(scaled.b));
}

@vertex
fn vs(@builtin(vertex_index) idx: u32) -> VsOut {
  let pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = pos[idx];
  let ro = sys.camPosAlpha.xyz;
  let roDotRo = dot(ro, ro);
  let roXyDot = dot(ro.xy, ro.xy);
  let starR = sys.starColorRadius.w;
  let rSh = max(sys.shadowRing.x, 1e-4);
  let effectiveHalfW = max(sys.ringGeom.x, 0.0045);

  var out: VsOut;
  out.clipPos = vec4<f32>(p, 0.0, 1.0);
  out.rayVec =
    sys.camFwdTime.xyz +
    sys.camRightFov.xyz * (p.x * sys.camRightFov.w * sys.camUpAspect.w) +
    sys.camUpAspect.xyz * (p.y * sys.camRightFov.w);
  out.roConsts = vec4<f32>(
    roDotRo - starR * starR,
    roXyDot - 1.0,
    roXyDot - rSh * rSh,
    roDotRo,
  );
  out.ringMisc = vec4<f32>(
    effectiveHalfW,
    1.0 / max(effectiveHalfW, 1e-5),
    sys.ringGeom.z * 0.62,
    1.0 / max(starR * 3.5, 0.08),
  );
  out.starColHash = vec4<f32>(
    sys.starColorRadius.rgb * sys.miscMeta.z,
    sys.miscMeta.x * 19.3,
  );
  let shadeMul = clamp(sys.miscMeta.z, 0.35, 3.0);
  out.shadeMeta = vec4<f32>(
    shadeMul,
    clamp(sys.ringGeom.w, 0.08, 0.92),
    sys.shadowRing.y / TAU,
    rSh,
  );
  out.surfStarCol = sys.starColorRadius.rgb * shadeMul;
  return out;
}

fn safeNormalize2(v: vec2<f32>, fallback: vec2<f32>) -> vec2<f32> {
  let l2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(l2, 1e-12)), l2 > 1e-10);
}

fn safeNormalize3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(l2, 1e-12)), l2 > 1e-10);
}

fn safeAtan2(y: f32, x: f32) -> f32 {
  let ok = x * x + y * y > 1e-12;
  return select(0.0, atan2(y, select(1.0, x, ok)), ok);
}

fn hash21(p: vec2<f32>, hashSeed: f32) -> f32 {
  var q = fract(p * vec2<f32>(127.1, 311.7) + hashSeed);
  q += dot(q, q + 34.23);
  return fract(q.x * q.y);
}

fn valueNoise2(p: vec2<f32>, hashSeed: f32) -> f32 {
  let i = floor(p);
  let fH = ssvec2(fract(p));
  let uH = fH * fH * (ssvec2(ssf16(3.0)) - ssvec2(ssf16(2.0)) * fH);
  let h00 = ssf16(hash21(i, hashSeed));
  let h10 = ssf16(hash21(i + vec2<f32>(1.0, 0.0), hashSeed));
  let h01 = ssf16(hash21(i + vec2<f32>(0.0, 1.0), hashSeed));
  let h11 = ssf16(hash21(i + vec2<f32>(1.0, 1.0), hashSeed));
  return f32(mix(mix(h00, h10, uH.x), mix(h01, h11, uH.x), uH.y));
}

fn starfieldColorH(rd: vec3<f32>, hashSeed: f32) -> ssvec3 {
  let ax = abs(rd.x);
  let ay = abs(rd.y);
  let az = abs(rd.z);
  var uv = rd.xy;
  var denom = max(az, 1e-4);
  var faceOffset = vec2<f32>(29.0, select(-23.0, 23.0, rd.z > 0.0));
  if (ax >= ay && ax >= az) {
    uv = rd.yz;
    denom = max(ax, 1e-4);
    faceOffset = vec2<f32>(select(-13.0, 13.0, rd.x > 0.0), 7.0);
  } else if (ay >= ax && ay >= az) {
    uv = rd.xz;
    denom = max(ay, 1e-4);
    faceOffset = vec2<f32>(5.0, select(-17.0, 17.0, rd.y > 0.0));
  }

  let g = uv * (28.0 / denom) + faceOffset * 28.0;
  let cell = floor(g);
  let rnd = hash21(cell, hashSeed);

  let ecliptic = max(
    ssf16(0.0),
    ssf16(1.0) - abs(ssf16(rd.z) * ssf16(0.85) + ssf16(rd.y) * ssf16(0.45)) * ssf16(4.5),
  );
  var col =
    ssvec3(ssf16(0.002), ssf16(0.003), ssf16(0.006)) +
    ssvec3(ssf16(0.011), ssf16(0.015), ssf16(0.026)) * (ecliptic * ecliptic);

  if (rnd > 0.968) {
    let subH = ssvec2(fract(g) - 0.5);
    let dSqH = dot(subH, subH);
    let coreH = max(ssf16(0.0), ssf16(1.0) - dSqH * ssf16(22.0));
    let tintH = mix(
      ssvec3(ssf16(0.75), ssf16(0.85), ssf16(1.0)),
      ssvec3(ssf16(1.0), ssf16(0.88), ssf16(0.68)),
      ssf16(fract(rnd * 37.0)),
    );
    col += tintH * (coreH * coreH) * ssf16(0.7 + 1.3 * fract(rnd * 91.0));
  }
  return col;
}

fn isBreached(theta: f32, zNorm: f32, breachThresh: f32, hashSeed: f32) -> bool {
  if (!SS_HAS_BREACHES || breachThresh <= 0.0062 || abs(zNorm) >= 0.88) {
    return false;
  }
  let sector = floor(theta * (14.0 / TAU));
  let h = hash21(vec2<f32>(sector, hashSeed * (13.0 / 19.3) + 2.0), hashSeed);
  return h <= breachThresh;
}

fn shadowOcclusionH(theta: f32, countOverTau: f32, duty: f32, phase: f32) -> ssf16 {
  if (!SS_HAS_SHADOWS || countOverTau <= 0.0) {
    return ssf16(1.0);
  }
  let fH = ssf16(fract((theta - phase) * countOverTau));
  let clampedDutyH = clamp(ssf16(duty), ssf16(0.04), ssf16(0.96));
  let edgeH = ssf16(0.035);
  let inShadowH =
    smoothstep(ssf16(0.0), edgeH, fH) *
    (ssf16(1.0) - smoothstep(clampedDutyH - edgeH, clampedDutyH, fH));
  return mix(ssf16(1.0), ssf16(0.075), inShadowH);
}

fn shadeRingHit(
  ro: vec3<f32>,
  rd: vec3<f32>,
  tHit: f32,
  halfW: f32,
  invHalfW: f32,
  breachThresh: f32,
  hashSeed: f32,
  shadeMeta: vec4<f32>,
  starCol: vec3<f32>,
  shadowPhase: f32,
  shadowDuty: f32,
) -> ssvec4 {
  let p = ro + rd * tHit;
  let feather = max(0.0005, tHit * 0.0022);
  let bandMask = 1.0 - smoothstep(halfW - feather, halfW + feather, abs(p.z));
  if (bandMask <= 0.005) {
    return ssvec4(ssf16(0.0));
  }

  let theta = safeAtan2(p.y, p.x);
  let zNorm = p.z * invHalfW;
  if (isBreached(theta, zNorm, breachThresh, hashSeed)) {
    return ssvec4(ssf16(0.0));
  }

  let bandMaskH = ssf16(bandMask);
  let safeStarCol = ssSafeF16Vec3(starCol, 64.0);
  let azn = ssf16(min(abs(zNorm), 2.0));
  let isInner = dot(rd.xy, p.xy) > 0.0;
  if (!isInner) {
    if (SS_IS_ONEILL) {
      let bandPairs = sys.habitatExt.y;
      let hullRibsH = ssf16(0.84 + 0.16 * (0.5 + 0.5 * cos(zNorm * 36.0)));
      let rimEdgeH = smoothstep(ssf16(0.86), ssf16(0.99), azn);
      let sunSideH = ssf16(max(0.0, dot(safeNormalize2(p.xy, vec2<f32>(1.0, 0.0)), vec2<f32>(0.82, 0.57))));
      if (bandPairs >= 0.5) {
        let sNorm = fract(theta * INV_TAU);
        let bandPhase = fract(sNorm * bandPairs);
        let isWindow = bandPhase >= 0.5;
        if (isWindow) {
          // O'Neill Option B translucent exterior glass Window Strip glowing softly with sunlit interior terrain & atmosphere.
          let landVal = valueNoise2(vec2<f32>(theta * 14.0, zNorm * 9.0), hashSeed);
          let isOcean = landVal < shadeMeta.y;
          let oceanGlow = ssvec3(ssf16(0.09), ssf16(0.34), ssf16(0.58));
          let landGlow = mix(
            ssvec3(ssf16(0.18), ssf16(0.40), ssf16(0.19)),
            ssvec3(ssf16(0.42), ssf16(0.36), ssf16(0.22)),
            ssf16(landVal),
          );
          let interior = select(landGlow, oceanGlow, isOcean);
          let mullionH = ssf16(0.78 + 0.22 * smoothstep(-0.2, 0.85, cos(zNorm * 52.0)));
          let bpH = ssf16(bandPhase);
          let winEdgeH =
            smoothstep(ssf16(0.5), ssf16(0.54), bpH) *
            (ssf16(1.0) - smoothstep(ssf16(0.96), ssf16(1.0), bpH));
          let glassSpec = safeStarCol * (ssf16(0.12) + ssf16(0.34) * sunSideH * sunSideH);
          let winCol =
            (interior * safeStarCol * ssf16(0.72) +
              ssvec3(ssf16(0.14), ssf16(0.24), ssf16(0.42)) * ssf16(0.35) +
              glassSpec) *
            mullionH;
          let frameCol =
            ssvec3(ssf16(0.07), ssf16(0.08), ssf16(0.10)) + safeStarCol * ssf16(0.12);
          return ssvec4(mix(frameCol, winCol, winEdgeH), bandMaskH);
        }
      }
      // Solid O'Neill structural Land-Strip / Option A exterior titanium hull with thermal ribs.
      let hull = ssvec3(ssf16(0.042), ssf16(0.048), ssf16(0.062)) * hullRibsH;
      return ssvec4(
        hull + safeStarCol * (ssf16(0.055) + ssf16(0.18) * sunSideH + ssf16(0.14) * rimEdgeH),
        bandMaskH,
      );
    }
    let hull = ssvec3(ssf16(0.032), ssf16(0.036), ssf16(0.046));
    let rimEdgeH = smoothstep(ssf16(0.84), ssf16(0.99), azn);
    return ssvec4(hull + safeStarCol * (ssf16(0.045) + ssf16(0.16) * rimEdgeH), bandMaskH);
  }

  let occH = shadowOcclusionH(theta, shadeMeta.z, shadowDuty, shadowPhase);
  let landVal = valueNoise2(vec2<f32>(theta * 18.0, zNorm * 6.0), hashSeed);
  let isOcean = landVal < shadeMeta.y;
  let oceanCol = ssvec3(ssf16(0.045), ssf16(0.16), ssf16(0.34));
  let landCol = mix(
    ssvec3(ssf16(0.11), ssf16(0.24), ssf16(0.10)),
    ssvec3(ssf16(0.34), ssf16(0.28), ssf16(0.16)),
    ssf16(landVal),
  );
  let surf = select(landCol, oceanCol, isOcean);
  let rimAtmo = smoothstep(ssf16(0.75), ssf16(0.98), azn);
  let dayColor =
    surf * safeStarCol * (ssf16(1.35) * occH) +
    ssvec3(ssf16(0.16), ssf16(0.28), ssf16(0.48)) * (rimAtmo * ssf16(0.42) * occH);
  let nightColor =
    ssvec3(ssf16(0.008), ssf16(0.012), ssf16(0.022)) +
    ssvec3(ssf16(0.16), ssf16(0.12), ssf16(0.08)) *
      (smoothstep(ssf16(0.92), ssf16(0.99), azn) * ssf16(0.22));
  return ssvec4(dayColor + nightColor, bandMaskH);
}

// Analytic closed O'Neill cylinder end-cap disc (`z = sideSign * halfW`, `r <= 1.0`).
fn shadeOneillEndcap(
  ro: vec3<f32>,
  rd: vec3<f32>,
  sideSign: f32,
  halfW: f32,
  starCol: vec3<f32>,
  tMax: f32,
) -> vec4<f32> {
  if (abs(rd.z) <= 1e-6) {
    return vec4<f32>(0.0, 0.0, 0.0, -1.0);
  }
  let capZ = sideSign * halfW;
  let t = (capZ - ro.z) / rd.z;
  if (t <= 0.0 || t >= tMax) {
    return vec4<f32>(0.0, 0.0, 0.0, -1.0);
  }
  let p = ro + rd * t;
  let r2 = dot(p.xy, p.xy);
  if (r2 > 1.0) {
    return vec4<f32>(0.0, 0.0, 0.0, -1.0);
  }
  let r = sqrt(max(r2, 0.0));
  let theta = safeAtan2(p.y, p.x);
  let rH = ssf16(r);
  let ringsH = ssf16(0.82 + 0.18 * (0.5 + 0.5 * cos(r * 26.0)));
  let spokesH = ssf16(0.88 + 0.12 * (0.5 + 0.5 * cos(theta * 12.0)));
  let rimGlintH = smoothstep(ssf16(0.86), ssf16(0.995), rH);
  let hubBeaconH = ssf16(1.0) - smoothstep(ssf16(0.025), ssf16(0.11), rH);
  let sunFaceH = select(ssf16(0.55), ssf16(1.0), sideSign > 0.0);
  let safeStarCol = ssSafeF16Vec3(starCol, 64.0);
  let metalH = ssvec3(ssf16(0.058), ssf16(0.068), ssf16(0.088)) * (ringsH * spokesH);
  let colH =
    metalH +
    safeStarCol * (ssf16(0.11) * sunFaceH + ssf16(0.22) * rimGlintH) +
    ssvec3(ssf16(0.42), ssf16(0.84), ssf16(1.0)) * (hubBeaconH * hubBeaconH * ssf16(0.85));
  return vec4<f32>(vec3<f32>(colH), t);
}

// Analytic O'Neill Option B deployed 45-degree exterior solar mirror panels hinged at `z = +halfW`.
fn traceOneillMirrors(
  ro: vec3<f32>,
  rd: vec3<f32>,
  halfW: f32,
  bandPairs: f32,
  mirrorDeploy: f32,
  starCol: vec3<f32>,
  tMax: f32,
) -> vec4<f32> {
  if (bandPairs < 0.5 || mirrorDeploy <= 0.01) {
    return vec4<f32>(0.0, 0.0, 0.0, -1.0);
  }
  let count = min(u32(bandPairs + 0.5), 6u);
  let mirrorLen = halfW * 1.15 * mirrorDeploy;
  let halfMirrorW = min(0.52, sin(PI / max(bandPairs * 2.0, 2.0)) * 0.92);
  let invSqrt2: f32 = 0.70710678118;
  let safeStarCol = ssSafeF16Vec3(starCol, 64.0);

  var bestT = tMax;
  var bestColH = ssvec3(ssf16(0.0));
  var hitAny = false;

  for (var k: u32 = 0u; k < 6u; k++) {
    if (k >= count) {
      break;
    }
    let thetaM = ((f32(k) + 0.75) / bandPairs) * TAU;
    let cM = cos(thetaM);
    let sM = sin(thetaM);
    let anchor = vec3<f32>(cM, sM, halfW);
    let wingDir = vec3<f32>(cM * invSqrt2, sM * invSqrt2, invSqrt2);
    let tanDir = vec3<f32>(-sM, cM, 0.0);
    let nM = vec3<f32>(-cM * invSqrt2, -sM * invSqrt2, invSqrt2);

    let denom = dot(rd, nM);
    if (abs(denom) <= 1e-6) {
      continue;
    }
    let t = dot(anchor - ro, nM) / denom;
    if (t <= 0.0 || t >= bestT) {
      continue;
    }
    let rel = ro + rd * t - anchor;
    let uLen = dot(rel, wingDir);
    if (uLen < 0.0 || uLen > mirrorLen) {
      continue;
    }
    let vWid = abs(dot(rel, tanDir));
    if (vWid > halfMirrorW) {
      continue;
    }

    bestT = t;
    hitAny = true;
    let uFrac = uLen / max(mirrorLen, 1e-4);
    let vFrac = vWid / max(halfMirrorW, 1e-4);
    let uFracH = ssf16(uFrac);
    let vFracH = ssf16(vFrac);
    let edgeBorderH = max(
      smoothstep(ssf16(0.91), ssf16(0.995), vFracH),
      smoothstep(ssf16(0.93), ssf16(0.995), uFracH),
    );
    let isReflectiveFace = denom < 0.0;
    if (isReflectiveFace) {
      let ribH = ssf16(0.88 + 0.12 * (0.5 + 0.5 * cos(vFrac * 24.0)));
      let glintH = ssf16(0.65) + ssf16(0.55) * (ssf16(1.0) - smoothstep(ssf16(0.0), ssf16(0.85), uFracH));
      let foilH = ssvec3(ssf16(0.76), ssf16(0.82), ssf16(0.92)) * safeStarCol * (ssf16(0.68) * ribH * glintH);
      let frameH = ssvec3(ssf16(0.12), ssf16(0.14), ssf16(0.18)) + safeStarCol * ssf16(0.22);
      bestColH = mix(foilH, frameH, edgeBorderH);
    } else {
      let trussH = ssf16(0.78 + 0.22 * (0.5 + 0.5 * cos(uFrac * 30.0)));
      bestColH =
        ssvec3(ssf16(0.052), ssf16(0.058), ssf16(0.072)) * trussH +
        safeStarCol * (ssf16(0.04) + ssf16(0.12) * edgeBorderH);
    }
  }

  return select(vec4<f32>(0.0, 0.0, 0.0, -1.0), vec4<f32>(vec3<f32>(bestColH), bestT), hitAny);
}

fn shadeShadowPlateHit(
  ro: vec3<f32>,
  rd: vec3<f32>,
  tHit: f32,
  halfW: f32,
  countOverTau: f32,
  duty: f32,
  phase: f32,
) -> ssvec4 {
  let p = ro + rd * tHit;
  let plateH = halfW * 1.15;
  let feather = max(0.0005, tHit * 0.0025);
  let hMask = 1.0 - smoothstep(plateH - feather, plateH + feather, abs(p.z));
  if (hMask <= 0.01) {
    return ssvec4(ssf16(0.0));
  }
  let theta = safeAtan2(p.y, p.x);
  let fH = ssf16(fract((theta - phase) * countOverTau));
  let clampedDutyH = clamp(ssf16(duty), ssf16(0.04), ssf16(0.96));
  let plateMaskH =
    smoothstep(ssf16(0.0), ssf16(0.015), fH) *
    (ssf16(1.0) - smoothstep(clampedDutyH - ssf16(0.015), clampedDutyH, fH));
  if (plateMaskH <= ssf16(0.01)) {
    return ssvec4(ssf16(0.0));
  }
  return ssvec4(ssvec3(ssf16(0.014), ssf16(0.016), ssf16(0.022)), ssf16(hMask) * plateMaskH);
}

fn rayPointGlow(ro: vec3<f32>, rd: vec3<f32>, pt: vec3<f32>, sharp: f32) -> f32 {
  let toPt = pt - ro;
  let proj = dot(toPt, rd);
  if (proj <= 0.01) {
    return 0.0;
  }
  let diff = toPt - rd * proj;
  let projSq = proj * proj;
  let x = max(0.0, 1.0 - (dot(diff, diff) * sharp) / projSq);
  return x * x;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let blendAlpha = select(sys.camPosAlpha.w, 1.0, SS_OPAQUE_ALPHA);
  if (!SS_OPAQUE_ALPHA && blendAlpha <= 0.002) {
    return vec4<f32>(0.0);
  }

  let ro = sys.camPosAlpha.xyz;
  let rd = safeNormalize3(in.rayVec, vec3<f32>(1.0, 0.0, 0.0));

  let effectiveHalfW = in.ringMisc.x;
  let invHalfW = in.ringMisc.y;
  let breachThresh = in.ringMisc.z;
  let invCoronaSpan = in.ringMisc.w;
  let starCol = in.starColHash.xyz;
  let hashSeed = in.starColHash.w;
  let shadowCountOverTau = select(0.0, in.shadeMeta.z, SS_HAS_SHADOWS && sys.shadowRing.y >= 0.5);
  let shadowDuty = clamp(sys.shadowRing.z, 0.04, 0.96);
  let shadowPhase = sys.shadowRing.w;

  // 1. Star intersection + fast analytic corona using exact sqrt(dStar)/starR limb identity.
  let starR = sys.starColorRadius.w;
  let bStar = dot(ro, rd);
  let cStar = in.roConsts.x;
  let dStar = bStar * bStar - cStar;

  var tStar = 1e30;
  var bgOpaque = false;
  var bgStarColH = ssvec3(ssf16(0.0));
  let safeStarColFs = ssSafeF16Vec3(starCol, 64.0);

  if (dStar >= 0.0 && bStar < 0.0) {
    let sqrtD = sqrt(dStar);
    let t = -bStar - sqrtD;
    if (t > 0.0) {
      tStar = t;
      let mu = clamp(sqrtD / max(starR, 1e-6), 0.0, 1.0);
      let limb = select(0.0, exp2(log2(max(mu, 1e-6)) * 0.55), mu > 1e-6);
      bgStarColH = safeStarColFs * (ssf16(2.6) + ssf16(1.8) * ssf16(limb));
      bgOpaque = true;
    }
  }

  // 2. Unrolled cylinder intersections in exact front-to-back order (tM0 <= tS0 <= tS1 <= tM1).
  let aCylRaw = dot(rd.xy, rd.xy);
  var tM0 = -1.0;
  var tM1 = -1.0;
  var tS0 = -1.0;
  var tS1 = -1.0;

  if (aCylRaw > 1e-8) {
    let bCyl = dot(ro.xy, rd.xy);
    let bCylSq = bCyl * bCyl;
    let discMain = bCylSq - aCylRaw * in.roConsts.y;
    let discSh = select(
      -1.0,
      bCylSq - aCylRaw * in.roConsts.z,
      SS_HAS_SHADOWS && shadowCountOverTau > 0.0,
    );
    if (discMain >= 0.0 || discSh >= 0.0) {
      let invACyl = 1.0 / aCylRaw;
      if (discMain >= 0.0) {
        let sD = sqrt(discMain);
        let raw0 = (-bCyl - sD) * invACyl;
        let raw1 = (-bCyl + sD) * invACyl;
        if (raw0 > 0.0 && raw0 < tStar && abs(ro.z + rd.z * raw0) < effectiveHalfW + max(0.0005, raw0 * 0.0022)) { tM0 = raw0; }
        if (raw1 > 0.0 && raw1 < tStar && abs(ro.z + rd.z * raw1) < effectiveHalfW + max(0.0005, raw1 * 0.0022)) { tM1 = raw1; }
      }
      if (SS_HAS_SHADOWS && discSh >= 0.0) {
        let sD = sqrt(discSh);
        let raw0 = (-bCyl - sD) * invACyl;
        let raw1 = (-bCyl + sD) * invACyl;
        let plateH = effectiveHalfW * 1.15;
        if (raw0 > 0.0 && raw0 < tStar && abs(ro.z + rd.z * raw0) < plateH + max(0.0005, raw0 * 0.0025)) { tS0 = raw0; }
        if (raw1 > 0.0 && raw1 < tStar && abs(ro.z + rd.z * raw1) < plateH + max(0.0005, raw1 * 0.0025)) { tS1 = raw1; }
      }
    }
  }

  // Front-to-back compositing along tM0 -> tS0 -> tS1 -> tM1, with O'Neill end-caps & 45° solar mirrors when SS_IS_ONEILL.
  var colorH = ssvec3(ssf16(0.0));
  var transH = ssf16(1.0);

  if (SS_IS_ONEILL) {
    // Find nearest opaque exterior surface among barrel (tM0/tM1), closed end-caps (±halfW), and Option B 45° mirrors.
    var bestT = tStar;
    var bestRgbH = ssvec3(ssf16(0.0));
    var bestAlphaH = ssf16(0.0);

    if (tM0 > 0.0 && tM0 < bestT) {
      let hit = shadeRingHit(
        ro, rd, tM0, effectiveHalfW, invHalfW, breachThresh, hashSeed, in.shadeMeta, in.surfStarCol, shadowPhase, shadowDuty,
      );
      if (hit.a > ssf16(0.01)) {
        bestT = tM0;
        bestRgbH = hit.rgb;
        bestAlphaH = hit.a;
      }
    }
    let capPos = shadeOneillEndcap(ro, rd, 1.0, effectiveHalfW, in.surfStarCol, bestT);
    if (capPos.w > 0.0 && capPos.w < bestT) {
      bestT = capPos.w;
      bestRgbH = ssvec3(capPos.rgb);
      bestAlphaH = ssf16(1.0);
    }
    let capNeg = shadeOneillEndcap(ro, rd, -1.0, effectiveHalfW, in.surfStarCol, bestT);
    if (capNeg.w > 0.0 && capNeg.w < bestT) {
      bestT = capNeg.w;
      bestRgbH = ssvec3(capNeg.rgb);
      bestAlphaH = ssf16(1.0);
    }
    let mir = traceOneillMirrors(
      ro,
      rd,
      effectiveHalfW,
      sys.habitatExt.y,
      sys.habitatExt.z,
      in.surfStarCol,
      bestT,
    );
    if (mir.w > 0.0 && mir.w < bestT) {
      bestT = mir.w;
      bestRgbH = ssvec3(mir.rgb);
      bestAlphaH = ssf16(1.0);
    }
    if (bestAlphaH <= ssf16(0.01) && tM1 > 0.0 && tM1 < bestT) {
      let hit = shadeRingHit(
        ro, rd, tM1, effectiveHalfW, invHalfW, breachThresh, hashSeed, in.shadeMeta, in.surfStarCol, shadowPhase, shadowDuty,
      );
      if (hit.a > ssf16(0.01)) {
        bestT = tM1;
        bestRgbH = hit.rgb;
        bestAlphaH = hit.a;
      }
    }
    if (bestAlphaH > ssf16(0.0)) {
      colorH += bestRgbH * bestAlphaH;
      transH = ssf16(1.0) - bestAlphaH;
    }
  } else {
    if (tM0 > 0.0) {
      let hit = shadeRingHit(
        ro, rd, tM0, effectiveHalfW, invHalfW, breachThresh, hashSeed, in.shadeMeta, in.surfStarCol, shadowPhase, shadowDuty,
      );
      if (hit.a > ssf16(0.0)) {
        colorH += hit.rgb * hit.a;
        transH = ssf16(1.0) - hit.a;
      }
    }
    if (SS_HAS_SHADOWS && transH > ssf16(1e-3) && tS0 > 0.0) {
      let hit = shadeShadowPlateHit(ro, rd, tS0, effectiveHalfW, shadowCountOverTau, shadowDuty, shadowPhase);
      if (hit.a > ssf16(0.0)) {
        colorH += hit.rgb * (hit.a * transH);
        transH *= (ssf16(1.0) - hit.a);
      }
    }
    if (SS_HAS_SHADOWS && transH > ssf16(1e-3) && tS1 > 0.0) {
      let hit = shadeShadowPlateHit(ro, rd, tS1, effectiveHalfW, shadowCountOverTau, shadowDuty, shadowPhase);
      if (hit.a > ssf16(0.0)) {
        colorH += hit.rgb * (hit.a * transH);
        transH *= (ssf16(1.0) - hit.a);
      }
    }
    if (transH > ssf16(1e-3) && tM1 > 0.0) {
      let hit = shadeRingHit(
        ro, rd, tM1, effectiveHalfW, invHalfW, breachThresh, hashSeed, in.shadeMeta, in.surfStarCol, shadowPhase, shadowDuty,
      );
      if (hit.a > ssf16(0.0)) {
        colorH += hit.rgb * (hit.a * transH);
        transH *= (ssf16(1.0) - hit.a);
      }
    }
  }

  if (transH > ssf16(1e-3)) {
    if (bgOpaque) {
      colorH += bgStarColH * transH;
    } else {
      var bgH = starfieldColorH(rd, hashSeed);
      if (bStar < 0.0) {
        let closestSq = max(0.0, in.roConsts.w - bStar * bStar);
        let maxCoronaR = starR + max(starR * 3.5, 0.08);
        if (closestSq < maxCoronaR * maxCoronaR) {
          let closest = sqrt(closestSq);
          let coronaNormH = ssf16(max(0.0, 1.0 - (closest - starR) * invCoronaSpan));
          let streamerScale = clamp(sys.habitatExt.w, 0.0, 2.0);
          var streamerMulH = ssf16(1.0);
          if (streamerScale > 0.01) {
            let pClose = ro + rd * (-bStar);
            let phi = safeAtan2(pClose.z, pClose.x * -rd.y + pClose.y * rd.x);
            let anim = sys.camFwdTime.w * sys.miscMeta.w * 0.04;
            let lobe6H = ssf16(0.5 + 0.5 * cos(phi * 6.0 + hashSeed + anim));
            let lobe11H = ssf16(0.5 + 0.5 * cos(phi * 11.0 - hashSeed * 1.3 - anim * 0.7));
            let eqBoostH = ssf16(0.8 + 0.35 * (0.5 + 0.5 * cos(phi * 2.0)));
            streamerMulH = mix(
              ssf16(1.0),
              (ssf16(0.72) + ssf16(0.55) * (lobe6H * ssf16(0.62) + lobe11H * ssf16(0.38))) * eqBoostH,
              ssf16(streamerScale),
            );
          }
          bgH += safeStarColFs * (coronaNormH * coronaNormH * ssf16(0.72) * streamerMulH);
        }
      }
      colorH += bgH * transH;
    }
  }

  // 3. Unrolled Builders' Gate beacons & spinward trajectory arc points (dead-code-stripped via override).
  if (SS_HAS_GATES) {
    var gateSum = 0.0;
    if (sys.gatePos[0].w > 0.5) { gateSum += rayPointGlow(ro, rd, sys.gatePos[0].xyz, 1600.0); }
    if (sys.gatePos[1].w > 0.5) { gateSum += rayPointGlow(ro, rd, sys.gatePos[1].xyz, 1600.0); }
    if (sys.gatePos[2].w > 0.5) { gateSum += rayPointGlow(ro, rd, sys.gatePos[2].xyz, 1600.0); }
    if (sys.gatePos[3].w > 0.5) { gateSum += rayPointGlow(ro, rd, sys.gatePos[3].xyz, 1600.0); }
    if (gateSum > 0.0) {
      colorH += ssvec3(ssf16(1.15), ssf16(0.897), ssf16(0.391)) * ssf16(min(gateSum, 64.0));
    }
  }
  if (SS_HAS_ARC) {
    var arcSum = 0.0;
    if (sys.arcPts[0].w > 0.01) { arcSum += rayPointGlow(ro, rd, sys.arcPts[0].xyz, 2200.0) * sys.arcPts[0].w; }
    if (sys.arcPts[1].w > 0.01) { arcSum += rayPointGlow(ro, rd, sys.arcPts[1].xyz, 2200.0) * sys.arcPts[1].w; }
    if (sys.arcPts[2].w > 0.01) { arcSum += rayPointGlow(ro, rd, sys.arcPts[2].xyz, 2200.0) * sys.arcPts[2].w; }
    if (sys.arcPts[3].w > 0.01) { arcSum += rayPointGlow(ro, rd, sys.arcPts[3].xyz, 2200.0) * sys.arcPts[3].w; }
    if (arcSum > 0.0) {
      colorH += ssvec3(ssf16(0.306), ssf16(0.663), ssf16(0.85)) * ssf16(min(arcSum, 64.0));
    }
  }

  return vec4<f32>(clampSystemSpaceHdr(vec3<f32>(colorH), SS_MAX_HDR), blendAlpha);
}

// Instanced additive beacon quad pass (`draw(6, 8)` in the same render pass): projects each active
// Builders' Gate beacon (0..3) and launch-arc point (4..7) to a tight NDC bounding quad so the
// fullscreen raytrace skips all 8 per-pixel `rayPointGlow` evaluations (-34%..-41% on Metal 3).
struct BeaconVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) rayVec: vec3<f32>,
  @location(1) @interpolate(flat, either) ptSharp: vec4<f32>,
  @location(2) @interpolate(flat, either) colAlpha: vec4<f32>,
};

@vertex
fn vsBeacon(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> BeaconVsOut {
  var out: BeaconVsOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  out.rayVec = vec3<f32>(1.0, 0.0, 0.0);
  out.ptSharp = vec4<f32>(0.0);
  out.colAlpha = vec4<f32>(0.0);

  let blendAlpha = select(sys.camPosAlpha.w, 1.0, SS_OPAQUE_ALPHA);
  if (blendAlpha <= 0.002) {
    return out;
  }

  let isGate = iid < 4u;
  var pt = vec3<f32>(0.0);
  var sharp = 1600.0;
  var col = vec3<f32>(0.0);
  if (isGate) {
    let g = sys.gatePos[iid];
    if (g.w <= 0.5) {
      return out;
    }
    pt = g.xyz;
    sharp = 1600.0;
    col = vec3<f32>(1.15, 0.897, 0.391) * blendAlpha;
  } else {
    let a = sys.arcPts[min(iid - 4u, 3u)];
    if (a.w <= 0.01) {
      return out;
    }
    pt = a.xyz;
    sharp = 2200.0;
    col = vec3<f32>(0.306, 0.663, 0.85) * (a.w * blendAlpha);
  }

  let ro = sys.camPosAlpha.xyz;
  let toPt = pt - ro;
  let fwd = sys.camFwdTime.xyz;
  let right = sys.camRightFov.xyz;
  let up = sys.camUpAspect.xyz;
  let tanFov = max(sys.camRightFov.w, 1e-4);
  let aspect = max(sys.camUpAspect.w, 1e-4);

  let z = dot(toPt, fwd);
  let x = dot(toPt, right);
  let y = dot(toPt, up);
  let dist = sqrt(max(dot(toPt, toPt), 1e-12));
  let coneTan = inverseSqrt(sharp);
  let zMin = z - dist * coneTan * 1.35;
  if (z <= 0.01 && zMin <= 0.01) {
    return out;
  }

  var minX = -1.0;
  var maxX = 1.0;
  var minY = -1.0;
  var maxY = 1.0;
  if (zMin > 0.02) {
    let cx = x / (z * tanFov * aspect);
    let cy = y / (z * tanFov);
    let rWorld = dist * coneTan * 1.15;
    let invZMin = 1.0 / zMin;
    let rx = (rWorld * (1.0 + abs(x) * invZMin)) / (z * tanFov * aspect) + 0.008;
    let ry = (rWorld * (1.0 + abs(y) * invZMin)) / (z * tanFov) + 0.008;
    minX = clamp(cx - rx, -1.0, 1.0);
    maxX = clamp(cx + rx, -1.0, 1.0);
    minY = clamp(cy - ry, -1.0, 1.0);
    maxY = clamp(cy + ry, -1.0, 1.0);
    if (minX >= maxX || minY >= maxY) {
      return out;
    }
  }

  let corner = vec2<f32>(
    select(0.0, 1.0, vid == 1u || vid == 4u || vid == 5u),
    select(0.0, 1.0, vid == 2u || vid == 3u || vid == 5u),
  );
  let p = vec2<f32>(mix(minX, maxX, corner.x), mix(minY, maxY, corner.y));
  out.clipPos = vec4<f32>(p, 0.0, 1.0);
  out.rayVec = fwd + right * (p.x * tanFov * aspect) + up * (p.y * tanFov);
  out.ptSharp = vec4<f32>(pt, sharp);
  out.colAlpha = vec4<f32>(col, 0.0);
  return out;
}

@fragment
fn fsBeacon(in: BeaconVsOut) -> @location(0) vec4<f32> {
  let rd = safeNormalize3(in.rayVec, vec3<f32>(1.0, 0.0, 0.0));
  let g = rayPointGlow(sys.camPosAlpha.xyz, rd, in.ptSharp.xyz, in.ptSharp.w);
  if (g <= 0.0) {
    return vec4<f32>(0.0);
  }
  let gH = ssf16(min(g, 64.0));
  let colH = ssSafeF16Vec3(in.colAlpha.xyz, 64.0) * gH;
  return vec4<f32>(clampSystemSpaceHdr(vec3<f32>(colH), SS_MAX_HDR), 0.0);
}
