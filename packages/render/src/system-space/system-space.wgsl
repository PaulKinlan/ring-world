// High-efficiency star-centered whole-ring ray-casting pass (`?flags=system-space`, #1394).
// Uses precomputed gate & trajectory control points, early Z-bounds rejection before trig/noise,
// and cube-face starfield projection (zero atan2/asin or trig arc loops in fragment shader).

struct SystemSpaceUniforms {
  camPosAlpha: vec4<f32>,
  camRightFov: vec4<f32>,
  camUpAspect: vec4<f32>,
  camFwdTime: vec4<f32>,
  starColorRadius: vec4<f32>,
  ringGeom: vec4<f32>,
  shadowRing: vec4<f32>,
  miscMeta: vec4<f32>,
  gatePos: array<vec4<f32>, 4>,
  arcPts: array<vec4<f32>, 4>,
};

@group(0) @binding(0) var<uniform> sys: SystemSpaceUniforms;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) rayVec: vec3<f32>,
  @location(1) @interpolate(flat) roConsts: vec4<f32>,
  @location(2) @interpolate(flat) ringMisc: vec4<f32>,
  @location(3) @interpolate(flat) starColHash: vec4<f32>,
  @location(4) @interpolate(flat) shadeMeta: vec4<f32>,
};

const TAU: f32 = 6.28318530718;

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
  out.shadeMeta = vec4<f32>(
    clamp(sys.miscMeta.z, 0.35, 3.0),
    clamp(sys.ringGeom.w, 0.08, 0.92),
    sys.shadowRing.y / TAU,
    rSh,
  );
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

// Fast trig-free cube-projection starfield + galactic dust ribbon.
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
  let sub = fract(g) - 0.5;
  let rnd = hash21(cell, hashSeed);

  let ecliptic = max(0.0, 1.0 - abs(rd.z * 0.85 + rd.y * 0.45) * 4.5);
  var col = vec3<f32>(0.002, 0.003, 0.006) + vec3<f32>(0.011, 0.015, 0.026) * (ecliptic * ecliptic);

  if (rnd > 0.968) {
    let dSq = dot(sub, sub);
    let core = max(0.0, 1.0 - dSq * 22.0);
    let tint = mix(vec3<f32>(0.75, 0.85, 1.0), vec3<f32>(1.0, 0.88, 0.68), fract(rnd * 37.0));
    col += tint * (core * core) * (0.7 + 1.3 * fract(rnd * 91.0));
  }
  return col;
}

fn isBreached(theta: f32, zNorm: f32, breachThresh: f32, hashSeed: f32) -> bool {
  if (breachThresh <= 0.0062 || abs(zNorm) >= 0.88) {
    return false;
  }
  let sector = floor(theta * (14.0 / TAU));
  let h = hash21(vec2<f32>(sector, hashSeed * (13.0 / 19.3) + 2.0), hashSeed);
  return h <= breachThresh;
}

fn shadowOcclusion(theta: f32, countOverTau: f32, duty: f32, phase: f32) -> f32 {
  if (countOverTau <= 0.0) {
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
  let starCol = sys.starColorRadius.rgb * shadeMeta.x;

  if (!isInner) {
    let hull = vec3<f32>(0.032, 0.036, 0.046);
    let rimEdge = smoothstep(0.84, 0.99, abs(zNorm));
    return vec4<f32>(hull + starCol * (0.045 + 0.16 * rimEdge), bandMask);
  }

  let occ = shadowOcclusion(theta, shadeMeta.z, shadowDuty, shadowPhase);
  let landVal = valueNoise2(vec2<f32>(theta * 18.0, zNorm * 6.0), hashSeed);
  let isOcean = landVal < shadeMeta.y;
  let oceanCol = vec3<f32>(0.045, 0.16, 0.34);
  let landCol = mix(vec3<f32>(0.11, 0.24, 0.10), vec3<f32>(0.34, 0.28, 0.16), landVal);
  let surf = select(landCol, oceanCol, isOcean);
  let rimAtmo = smoothstep(0.75, 0.98, abs(zNorm));
  let dayColor = surf * starCol * (1.35 * occ) + vec3<f32>(0.16, 0.28, 0.48) * (rimAtmo * 0.42 * occ);
  let nightColor = vec3<f32>(0.008, 0.012, 0.022) + vec3<f32>(0.16, 0.12, 0.08) * smoothstep(0.92, 0.99, abs(zNorm)) * 0.22;
  return vec4<f32>(dayColor + nightColor, bandMask);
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

// Fast trig-free ray-to-point perpendicular angular glow (tests perpSq < 1/sharp before dividing).
fn rayPointGlow(ro: vec3<f32>, rd: vec3<f32>, pt: vec3<f32>, sharp: f32) -> f32 {
  let toPt = pt - ro;
  let proj = dot(toPt, rd);
  if (proj <= 0.01) {
    return 0.0;
  }
  let diff = toPt - rd * proj;
  let projSq = proj * proj;
  let perpScaled = dot(diff, diff) * sharp;
  if (perpScaled >= projSq) {
    return 0.0;
  }
  let x = 1.0 - perpScaled / projSq;
  return x * x;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let blendAlpha = sys.camPosAlpha.w;
  if (blendAlpha <= 0.002) {
    discard;
  }

  let ro = sys.camPosAlpha.xyz;
  let rd = safeNormalize3(in.rayVec, vec3<f32>(1.0, 0.0, 0.0));

  let effectiveHalfW = in.ringMisc.x;
  let invHalfW = in.ringMisc.y;
  let breachThresh = in.ringMisc.z;
  let invCoronaSpan = in.ringMisc.w;
  let starCol = in.starColHash.xyz;
  let hashSeed = in.starColHash.w;
  let shadowCountOverTau = select(0.0, in.shadeMeta.z, sys.shadowRing.y >= 0.5);
  let shadowDuty = clamp(sys.shadowRing.z, 0.04, 0.96);
  let shadowPhase = sys.shadowRing.w;

  // 1. Star intersection + fast analytic corona.
  let starR = sys.starColorRadius.w;
  let bStar = dot(ro, rd);
  let cStar = in.roConsts.x;
  let dStar = bStar * bStar - cStar;

  var tStar = 1e30;
  var bgOpaque = false;
  var bgStarCol = vec3<f32>(0.0);

  if (dStar >= 0.0 && bStar < 0.0) {
    let t = -bStar - sqrt(dStar);
    if (t > 0.0) {
      tStar = t;
      let hitN = safeNormalize3(ro + rd * t, -rd);
      let mu = clamp(dot(hitN, -rd), 0.0, 1.0);
      let limb = select(0.0, pow(max(mu, 1e-6), 0.55), mu > 1e-6);
      bgStarCol = starCol * (2.6 + 1.8 * limb);
      bgOpaque = true;
    }
  }

  // 2. Cylinder intersections (up to 4 positive t hits in guaranteed front-to-back order: tM0 <= tS0 <= tS1 <= tM1).
  let aCylRaw = dot(rd.xy, rd.xy);
  var tM0 = -1.0;
  var tM1 = -1.0;
  var tS0 = -1.0;
  var tS1 = -1.0;

  if (aCylRaw > 1e-8) {
    let invACyl = 1.0 / aCylRaw;
    let bCyl = dot(ro.xy, rd.xy);
    let bCylSq = bCyl * bCyl;
    let discMain = bCylSq - aCylRaw * in.roConsts.y;
    if (discMain >= 0.0) {
      let sD = sqrt(discMain);
      let raw0 = (-bCyl - sD) * invACyl;
      let raw1 = (-bCyl + sD) * invACyl;
      if (raw0 > 0.0 && raw0 < tStar && abs(ro.z + rd.z * raw0) < effectiveHalfW + max(0.0005, raw0 * 0.0022)) { tM0 = raw0; }
      if (raw1 > 0.0 && raw1 < tStar && abs(ro.z + rd.z * raw1) < effectiveHalfW + max(0.0005, raw1 * 0.0022)) { tM1 = raw1; }
    }

    if (shadowCountOverTau > 0.0) {
      let discSh = bCylSq - aCylRaw * in.roConsts.z;
      if (discSh >= 0.0) {
        let sD = sqrt(discSh);
        let raw0 = (-bCyl - sD) * invACyl;
        let raw1 = (-bCyl + sD) * invACyl;
        let plateH = effectiveHalfW * 1.15;
        if (raw0 > 0.0 && raw0 < tStar && abs(ro.z + rd.z * raw0) < plateH + max(0.0005, raw0 * 0.0025)) { tS0 = raw0; }
        if (raw1 > 0.0 && raw1 < tStar && abs(ro.z + rd.z * raw1) < plateH + max(0.0005, raw1 * 0.0025)) { tS1 = raw1; }
      }
    }
  }

  // Front-to-back compositing along exact cylinder ordering (tM0 -> tS0 -> tS1 -> tM1)
  // early-outs when opaque ring/plate blocks background & starfield.
  var color = vec3<f32>(0.0);
  var trans = 1.0;
  let tHits = array<f32, 4>(tM0, tS0, tS1, tM1);
  for (var k = 0u; k < 4u; k++) {
    let tHit = tHits[k];
    if (tHit > 0.0) {
      var hit = vec4<f32>(0.0);
      if (k == 0u || k == 3u) {
        hit = shadeRingHit(
          ro,
          rd,
          tHit,
          effectiveHalfW,
          invHalfW,
          breachThresh,
          hashSeed,
          in.shadeMeta,
          shadowPhase,
          shadowDuty,
        );
      } else {
        hit = shadeShadowPlateHit(
          ro,
          rd,
          tHit,
          effectiveHalfW,
          shadowCountOverTau,
          shadowDuty,
          shadowPhase,
        );
      }
      if (hit.a > 0.0) {
        color += hit.rgb * (hit.a * trans);
        trans *= (1.0 - hit.a);
        if (trans <= 1e-4) {
          break;
        }
      }
    }
  }

  if (trans > 1e-4) {
    if (bgOpaque) {
      color += bgStarCol * trans;
    } else {
      var bg = starfieldColor(rd, hashSeed);
      if (bStar < 0.0) {
        let closest = sqrt(max(0.0, in.roConsts.w - bStar * bStar));
        let coronaNorm = max(0.0, 1.0 - (closest - starR) * invCoronaSpan);
        bg += starCol * (coronaNorm * coronaNorm * 0.72);
      }
      color += bg * trans;
    }
  }

  // 3. Precomputed trig-free Builders' Gate beacons & spinward trajectory arc points.
  for (var g = 0u; g < 4u; g++) {
    let gp = sys.gatePos[g];
    if (gp.w > 0.5) {
      color += vec3<f32>(1.0, 0.78, 0.34) * (rayPointGlow(ro, rd, gp.xyz, 1600.0) * 1.15);
    }
    let ap = sys.arcPts[g];
    if (ap.w > 0.01) {
      color += vec3<f32>(0.36, 0.78, 1.0) * (rayPointGlow(ro, rd, ap.xyz, 2200.0) * ap.w * 0.85);
    }
  }

  return vec4<f32>(max(color, vec3<f32>(0.0)), blendAlpha);
}
