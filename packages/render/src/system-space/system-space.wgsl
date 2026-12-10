// Star-centered whole-ring & O'Neill exterior orbital reveal pass (?flags=system-space, order 335, #1394, M6).
// Coordinate unit: 1 ring radius R (camPosR, ring = unit cylinder r=1, z in [-halfW, +halfW]).
// Camera-invariant polynomials (roConsts), ring parameters (ringMisc, shadeMeta), and star color
// live in @interpolate(flat) varyings evaluated once per fullscreen triangle.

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
  @location(1) @interpolate(flat) roConsts: vec4<f32>,    // cStar, cMainCyl, cShadowCyl, roDotRo
  @location(2) @interpolate(flat) ringMisc: vec4<f32>,    // effectiveHalfW, invHalfW, breachThresh, invCoronaSpan
  @location(3) @interpolate(flat) starColHash: vec4<f32>, // starCol.xyz, hashSeed
  @location(4) @interpolate(flat) shadeMeta: vec4<f32>,   // shadeMul, oceanFrac, shadowCount/TAU, rSh
  @location(5) @interpolate(flat) surfStarCol: vec3<f32>, // starColorRGB * shadeMul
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
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i, hashSeed), hash21(i + vec2<f32>(1.0, 0.0), hashSeed), u.x),
    mix(hash21(i + vec2<f32>(0.0, 1.0), hashSeed), hash21(i + vec2<f32>(1.0, 1.0), hashSeed), u.x),
    u.y,
  );
}

fn starfieldColor(rd: vec3<f32>, hashSeed: f32) -> vec3<f32> {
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
  var col = vec3<f32>(
    ssvec3(ssf16(0.002), ssf16(0.003), ssf16(0.006)) +
    ssvec3(ssf16(0.011), ssf16(0.015), ssf16(0.026)) * (ecliptic * ecliptic),
  );

  if (rnd > 0.968) {
    let sub = fract(g) - 0.5;
    let dSq = dot(sub, sub);
    let core = max(0.0, 1.0 - dSq * 22.0);
    let tint = mix(vec3<f32>(0.75, 0.85, 1.0), vec3<f32>(1.0, 0.88, 0.68), fract(rnd * 37.0));
    col += tint * (core * core) * (0.7 + 1.3 * fract(rnd * 91.0));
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

fn shadowOcclusion(theta: f32, countOverTau: f32, duty: f32, phase: f32) -> f32 {
  if (!SS_HAS_SHADOWS || countOverTau <= 0.0) {
    return 1.0;
  }
  let f = fract((theta - phase) * countOverTau);
  let clampedDuty = clamp(duty, 0.04, 0.96);
  let edge = 0.035;
  let inShadow = smoothstep(0.0, edge, f) * (1.0 - smoothstep(clampedDuty - edge, clampedDuty, f));
  return mix(1.0, 0.075, inShadow);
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
) -> vec4<f32> {
  let p = ro + rd * tHit;
  let feather = max(0.0005, tHit * 0.0022);
  let bandMask = 1.0 - smoothstep(halfW - feather, halfW + feather, abs(p.z));
  if (bandMask <= 0.005) {
    return vec4<f32>(0.0);
  }

  let theta = safeAtan2(p.y, p.x);
  let zNorm = p.z * invHalfW;
  if (isBreached(theta, zNorm, breachThresh, hashSeed)) {
    return vec4<f32>(0.0);
  }

  let isInner = dot(rd.xy, p.xy) > 0.0;
  if (!isInner) {
    if (SS_IS_ONEILL) {
      let bandPairs = sys.habitatExt.y;
      let hullRibs = 0.84 + 0.16 * (0.5 + 0.5 * cos(zNorm * 36.0));
      let rimEdge = smoothstep(0.86, 0.99, abs(zNorm));
      let sunSide = max(0.0, dot(safeNormalize2(p.xy, vec2<f32>(1.0, 0.0)), vec2<f32>(0.82, 0.57)));
      if (bandPairs >= 0.5) {
        let sNorm = fract(theta * INV_TAU);
        let bandPhase = fract(sNorm * bandPairs);
        let isWindow = bandPhase >= 0.5;
        if (isWindow) {
          // O'Neill Option B translucent exterior glass Window Strip glowing softly with sunlit interior terrain & atmosphere.
          let landVal = valueNoise2(vec2<f32>(theta * 14.0, zNorm * 9.0), hashSeed);
          let isOcean = landVal < shadeMeta.y;
          let oceanGlow = vec3<f32>(0.09, 0.34, 0.58);
          let landGlow = mix(vec3<f32>(0.18, 0.40, 0.19), vec3<f32>(0.42, 0.36, 0.22), landVal);
          let interior = select(landGlow, oceanGlow, isOcean);
          let mullion = 0.78 + 0.22 * smoothstep(-0.2, 0.85, cos(zNorm * 52.0));
          let winEdge = smoothstep(0.5, 0.54, bandPhase) * (1.0 - smoothstep(0.96, 1.0, bandPhase));
          let glassSpec = starCol * (0.12 + 0.34 * sunSide * sunSide);
          let winCol = (interior * starCol * 0.72 + vec3<f32>(0.14, 0.24, 0.42) * 0.35 + glassSpec) * mullion;
          let frameCol = vec3<f32>(0.07, 0.08, 0.10) + starCol * 0.12;
          return vec4<f32>(mix(frameCol, winCol, winEdge), bandMask);
        }
      }
      // Solid O'Neill structural Land-Strip / Option A exterior titanium hull with thermal ribs.
      let hull = vec3<f32>(0.042, 0.048, 0.062) * hullRibs;
      return vec4<f32>(hull + starCol * (0.055 + 0.18 * sunSide + 0.14 * rimEdge), bandMask);
    }
    let hull = vec3<f32>(0.032, 0.036, 0.046);
    let rimEdge = smoothstep(0.84, 0.99, abs(zNorm));
    return vec4<f32>(hull + starCol * (0.045 + 0.16 * rimEdge), bandMask);
  }

  let occ = shadowOcclusion(theta, shadeMeta.z, shadowDuty, shadowPhase);
  let landVal = valueNoise2(vec2<f32>(theta * 18.0, zNorm * 6.0), hashSeed);
  let isOcean = landVal < shadeMeta.y;
  let oceanCol = ssvec3(ssf16(0.045), ssf16(0.16), ssf16(0.34));
  let landCol = mix(
    ssvec3(ssf16(0.11), ssf16(0.24), ssf16(0.10)),
    ssvec3(ssf16(0.34), ssf16(0.28), ssf16(0.16)),
    ssf16(landVal),
  );
  let surf = select(landCol, oceanCol, isOcean);
  let azn = ssf16(abs(zNorm));
  let rimAtmo = smoothstep(ssf16(0.75), ssf16(0.98), azn);
  let occH = ssf16(occ);
  let starR = select(1.0, min(starCol.r, 64.0), starCol.r >= 0.0);
  let starG = select(1.0, min(starCol.g, 64.0), starCol.g >= 0.0);
  let starB = select(1.0, min(starCol.b, 64.0), starCol.b >= 0.0);
  let safeStarCol = ssvec3(ssf16(starR), ssf16(starG), ssf16(starB));
  let dayColor =
    surf * safeStarCol * (ssf16(1.35) * occH) +
    ssvec3(ssf16(0.16), ssf16(0.28), ssf16(0.48)) * (rimAtmo * ssf16(0.42) * occH);
  let nightColor =
    ssvec3(ssf16(0.008), ssf16(0.012), ssf16(0.022)) +
    ssvec3(ssf16(0.16), ssf16(0.12), ssf16(0.08)) *
      (smoothstep(ssf16(0.92), ssf16(0.99), azn) * ssf16(0.22));
  return vec4<f32>(vec3<f32>(dayColor + nightColor), bandMask);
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
  let rings = 0.82 + 0.18 * (0.5 + 0.5 * cos(r * 26.0));
  let spokes = 0.88 + 0.12 * (0.5 + 0.5 * cos(theta * 12.0));
  let rimGlint = smoothstep(0.86, 0.995, r);
  let hubBeacon = 1.0 - smoothstep(0.025, 0.11, r);
  let sunFace = select(0.55, 1.0, sideSign > 0.0);
  let metal = vec3<f32>(0.058, 0.068, 0.088) * rings * spokes;
  let col =
    metal +
    starCol * (0.11 * sunFace + 0.22 * rimGlint) +
    vec3<f32>(0.42, 0.84, 1.0) * (hubBeacon * hubBeacon * 0.85);
  return vec4<f32>(col, t);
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

  var bestT = tMax;
  var bestCol = vec3<f32>(0.0);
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
    let edgeBorder = max(smoothstep(0.91, 0.995, vFrac), smoothstep(0.93, 0.995, uFrac));
    let isReflectiveFace = denom < 0.0;
    if (isReflectiveFace) {
      let rib = 0.88 + 0.12 * (0.5 + 0.5 * cos(vFrac * 24.0));
      let glint = 0.65 + 0.55 * (1.0 - smoothstep(0.0, 0.85, uFrac));
      let foil = vec3<f32>(0.76, 0.82, 0.92) * starCol * (0.68 * rib * glint);
      let frame = vec3<f32>(0.12, 0.14, 0.18) + starCol * 0.22;
      bestCol = mix(foil, frame, edgeBorder);
    } else {
      let truss = 0.78 + 0.22 * (0.5 + 0.5 * cos(uFrac * 30.0));
      let back = vec3<f32>(0.052, 0.058, 0.072) * truss + starCol * (0.04 + 0.12 * edgeBorder);
      bestCol = back;
    }
  }

  return select(vec4<f32>(0.0, 0.0, 0.0, -1.0), vec4<f32>(bestCol, bestT), hitAny);
}

fn shadeShadowPlateHit(
  ro: vec3<f32>,
  rd: vec3<f32>,
  tHit: f32,
  halfW: f32,
  countOverTau: f32,
  duty: f32,
  phase: f32,
) -> vec4<f32> {
  let p = ro + rd * tHit;
  let plateH = halfW * 1.15;
  let feather = max(0.0005, tHit * 0.0025);
  let hMask = 1.0 - smoothstep(plateH - feather, plateH + feather, abs(p.z));
  if (hMask <= 0.01) {
    return vec4<f32>(0.0);
  }
  let theta = safeAtan2(p.y, p.x);
  let f = fract((theta - phase) * countOverTau);
  let clampedDuty = clamp(duty, 0.04, 0.96);
  let plateMask = smoothstep(0.0, 0.015, f) * (1.0 - smoothstep(clampedDuty - 0.015, clampedDuty, f));
  if (plateMask <= 0.01) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(vec3<f32>(0.014, 0.016, 0.022), hMask * plateMask);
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
  var bgStarCol = vec3<f32>(0.0);

  if (dStar >= 0.0 && bStar < 0.0) {
    let sqrtD = sqrt(dStar);
    let t = -bStar - sqrtD;
    if (t > 0.0) {
      tStar = t;
      let mu = clamp(sqrtD / max(starR, 1e-6), 0.0, 1.0);
      let limb = select(0.0, exp2(log2(max(mu, 1e-6)) * 0.55), mu > 1e-6);
      bgStarCol = starCol * (2.6 + 1.8 * limb);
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
  var color = vec3<f32>(0.0);
  var trans = 1.0;

  if (SS_IS_ONEILL) {
    // Find nearest opaque exterior surface among barrel (tM0/tM1), closed end-caps (±halfW), and Option B 45° mirrors.
    var bestT = tStar;
    var bestRgb = vec3<f32>(0.0);
    var bestAlpha = 0.0;

    if (tM0 > 0.0 && tM0 < bestT) {
      let hit = shadeRingHit(
        ro, rd, tM0, effectiveHalfW, invHalfW, breachThresh, hashSeed, in.shadeMeta, in.surfStarCol, shadowPhase, shadowDuty,
      );
      if (hit.a > 0.01) {
        bestT = tM0;
        bestRgb = hit.rgb;
        bestAlpha = hit.a;
      }
    }
    let capPos = shadeOneillEndcap(ro, rd, 1.0, effectiveHalfW, in.surfStarCol, bestT);
    if (capPos.w > 0.0 && capPos.w < bestT) {
      bestT = capPos.w;
      bestRgb = capPos.rgb;
      bestAlpha = 1.0;
    }
    let capNeg = shadeOneillEndcap(ro, rd, -1.0, effectiveHalfW, in.surfStarCol, bestT);
    if (capNeg.w > 0.0 && capNeg.w < bestT) {
      bestT = capNeg.w;
      bestRgb = capNeg.rgb;
      bestAlpha = 1.0;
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
      bestRgb = mir.rgb;
      bestAlpha = 1.0;
    }
    if (bestAlpha <= 0.01 && tM1 > 0.0 && tM1 < bestT) {
      let hit = shadeRingHit(
        ro, rd, tM1, effectiveHalfW, invHalfW, breachThresh, hashSeed, in.shadeMeta, in.surfStarCol, shadowPhase, shadowDuty,
      );
      if (hit.a > 0.01) {
        bestT = tM1;
        bestRgb = hit.rgb;
        bestAlpha = hit.a;
      }
    }
    if (bestAlpha > 0.0) {
      color += bestRgb * bestAlpha;
      trans = 1.0 - bestAlpha;
    }
  } else {
    if (tM0 > 0.0) {
      let hit = shadeRingHit(
        ro, rd, tM0, effectiveHalfW, invHalfW, breachThresh, hashSeed, in.shadeMeta, in.surfStarCol, shadowPhase, shadowDuty,
      );
      if (hit.a > 0.0) {
        color += hit.rgb * hit.a;
        trans = 1.0 - hit.a;
      }
    }
    if (SS_HAS_SHADOWS && trans > 1e-4 && tS0 > 0.0) {
      let hit = shadeShadowPlateHit(ro, rd, tS0, effectiveHalfW, shadowCountOverTau, shadowDuty, shadowPhase);
      if (hit.a > 0.0) {
        color += hit.rgb * (hit.a * trans);
        trans *= (1.0 - hit.a);
      }
    }
    if (SS_HAS_SHADOWS && trans > 1e-4 && tS1 > 0.0) {
      let hit = shadeShadowPlateHit(ro, rd, tS1, effectiveHalfW, shadowCountOverTau, shadowDuty, shadowPhase);
      if (hit.a > 0.0) {
        color += hit.rgb * (hit.a * trans);
        trans *= (1.0 - hit.a);
      }
    }
    if (trans > 1e-4 && tM1 > 0.0) {
      let hit = shadeRingHit(
        ro, rd, tM1, effectiveHalfW, invHalfW, breachThresh, hashSeed, in.shadeMeta, in.surfStarCol, shadowPhase, shadowDuty,
      );
      if (hit.a > 0.0) {
        color += hit.rgb * (hit.a * trans);
        trans *= (1.0 - hit.a);
      }
    }
  }

  if (trans > 1e-4) {
    if (bgOpaque) {
      color += bgStarCol * trans;
    } else {
      var bg = starfieldColor(rd, hashSeed);
      if (bStar < 0.0) {
        let closestSq = max(0.0, in.roConsts.w - bStar * bStar);
        let maxCoronaR = starR + max(starR * 3.5, 0.08);
        if (closestSq < maxCoronaR * maxCoronaR) {
          let closest = sqrt(closestSq);
          let coronaNorm = max(0.0, 1.0 - (closest - starR) * invCoronaSpan);
          let streamerScale = sys.habitatExt.w;
          var streamerMul = 1.0;
          if (streamerScale > 0.01) {
            let pClose = ro + rd * (-bStar);
            let phi = safeAtan2(pClose.z, pClose.x * -rd.y + pClose.y * rd.x);
            let anim = sys.camFwdTime.w * sys.miscMeta.w * 0.04;
            let lobe6 = 0.5 + 0.5 * cos(phi * 6.0 + hashSeed + anim);
            let lobe11 = 0.5 + 0.5 * cos(phi * 11.0 - hashSeed * 1.3 - anim * 0.7);
            let eqBoost = 0.8 + 0.35 * (0.5 + 0.5 * cos(phi * 2.0));
            streamerMul = mix(1.0, (0.72 + 0.55 * (lobe6 * 0.62 + lobe11 * 0.38)) * eqBoost, streamerScale);
          }
          bg += starCol * (coronaNorm * coronaNorm * 0.72 * streamerMul);
        }
      }
      color += bg * trans;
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
      color += vec3<f32>(1.15, 0.897, 0.391) * gateSum;
    }
  }
  if (SS_HAS_ARC) {
    var arcSum = 0.0;
    if (sys.arcPts[0].w > 0.01) { arcSum += rayPointGlow(ro, rd, sys.arcPts[0].xyz, 2200.0) * sys.arcPts[0].w; }
    if (sys.arcPts[1].w > 0.01) { arcSum += rayPointGlow(ro, rd, sys.arcPts[1].xyz, 2200.0) * sys.arcPts[1].w; }
    if (sys.arcPts[2].w > 0.01) { arcSum += rayPointGlow(ro, rd, sys.arcPts[2].xyz, 2200.0) * sys.arcPts[2].w; }
    if (sys.arcPts[3].w > 0.01) { arcSum += rayPointGlow(ro, rd, sys.arcPts[3].xyz, 2200.0) * sys.arcPts[3].w; }
    if (arcSum > 0.0) {
      color += vec3<f32>(0.306, 0.663, 0.85) * arcSum;
    }
  }

  return vec4<f32>(clampSystemSpaceHdr(color, SS_MAX_HDR), blendAlpha);
}

// Instanced additive beacon quad pass (`draw(6, 8)` in the same render pass): projects each active
// Builders' Gate beacon (0..3) and launch-arc point (4..7) to a tight NDC bounding quad so the
// fullscreen raytrace skips all 8 per-pixel `rayPointGlow` evaluations (-34%..-41% on Metal 3).
struct BeaconVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) rayVec: vec3<f32>,
  @location(1) @interpolate(flat) ptSharp: vec4<f32>,
  @location(2) @interpolate(flat) colAlpha: vec4<f32>,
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
  return vec4<f32>(clampSystemSpaceHdr(in.colAlpha.xyz * g, SS_MAX_HDR), 0.0);
}
