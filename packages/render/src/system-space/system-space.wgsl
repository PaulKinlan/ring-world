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
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) idx: u32) -> VsOut {
  let pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = pos[idx];
  var out: VsOut;
  out.clipPos = vec4<f32>(p, 0.0, 1.0);
  out.ndc = p;
  return out;
}

const TAU: f32 = 6.28318530718;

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

fn hash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(127.1, 311.7) + sys.miscMeta.x * 19.3);
  q += dot(q, q + 34.23);
  return fract(q.x * q.y);
}

fn valueNoise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2<f32>(1.0, 0.0)), u.x),
    mix(hash21(i + vec2<f32>(0.0, 1.0)), hash21(i + vec2<f32>(1.0, 1.0)), u.x),
    u.y,
  );
}

// Fast trig-free cube-projection starfield + galactic dust ribbon.
fn starfieldColor(rd: vec3<f32>) -> vec3<f32> {
  let ax = abs(rd.x);
  let ay = abs(rd.y);
  let az = abs(rd.z);
  var uv = rd.xy / max(az, 1e-4);
  var faceOffset = vec2<f32>(0.0, 0.0);
  if (ax >= ay && ax >= az) {
    uv = rd.yz / max(ax, 1e-4);
    faceOffset = vec2<f32>(select(-13.0, 13.0, rd.x > 0.0), 7.0);
  } else if (ay >= ax && ay >= az) {
    uv = rd.xz / max(ay, 1e-4);
    faceOffset = vec2<f32>(5.0, select(-17.0, 17.0, rd.y > 0.0));
  } else {
    faceOffset = vec2<f32>(29.0, select(-23.0, 23.0, rd.z > 0.0));
  }

  let g = (uv + faceOffset) * 28.0;
  let cell = floor(g);
  let sub = fract(g) - 0.5;
  let rnd = hash21(cell);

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

fn isBreached(theta: f32, zNorm: f32) -> bool {
  let breachAmt = sys.ringGeom.z;
  if (breachAmt <= 0.01) {
    return false;
  }
  let sector = floor(theta * (14.0 / TAU));
  let h = hash21(vec2<f32>(sector, sys.miscMeta.x * 13.0 + 2.0));
  if (h > breachAmt * 0.62) {
    return false;
  }
  return abs(zNorm) < 0.88;
}

fn shadowOcclusion(theta: f32) -> f32 {
  let count = sys.shadowRing.y;
  if (count < 0.5) {
    return 1.0;
  }
  let f = fract((theta - sys.shadowRing.w) * (count / TAU));
  let duty = clamp(sys.shadowRing.z, 0.04, 0.96);
  let edge = 0.035;
  let inShadow = smoothstep(0.0, edge, f) * (1.0 - smoothstep(duty - edge, duty, f));
  return mix(1.0, 0.075, inShadow);
}

fn shadeRingHit(ro: vec3<f32>, rd: vec3<f32>, tHit: f32, halfW: f32) -> vec4<f32> {
  let p = ro + rd * tHit;
  let feather = max(0.0005, tHit * 0.0022);
  let bandMask = 1.0 - smoothstep(halfW - feather, halfW + feather, abs(p.z));
  if (bandMask <= 0.005) {
    return vec4<f32>(0.0);
  }

  let theta = safeAtan2(p.y, p.x);
  let zNorm = p.z / max(halfW, 1e-5);
  if (isBreached(theta, zNorm)) {
    return vec4<f32>(0.0);
  }

  let isInner = dot(rd.xy, safeNormalize2(p.xy, vec2<f32>(1.0, 0.0))) > 0.0;
  let starCol = sys.starColorRadius.rgb * clamp(sys.miscMeta.z, 0.35, 3.0);

  if (!isInner) {
    let hull = vec3<f32>(0.032, 0.036, 0.046);
    let rimEdge = smoothstep(0.84, 0.99, abs(zNorm));
    return vec4<f32>(hull + starCol * (0.045 + 0.16 * rimEdge), bandMask);
  }

  let occ = shadowOcclusion(theta);
  let landVal = valueNoise2(vec2<f32>(theta * 18.0, zNorm * 6.0));
  let isOcean = landVal < clamp(sys.ringGeom.w, 0.08, 0.92);
  let oceanCol = vec3<f32>(0.045, 0.16, 0.34);
  let landCol = mix(vec3<f32>(0.11, 0.24, 0.10), vec3<f32>(0.34, 0.28, 0.16), landVal);
  let surf = select(landCol, oceanCol, isOcean);
  let rimAtmo = smoothstep(0.75, 0.98, abs(zNorm));
  let dayColor = surf * starCol * (1.35 * occ) + vec3<f32>(0.16, 0.28, 0.48) * (rimAtmo * 0.42 * occ);
  let nightColor = vec3<f32>(0.008, 0.012, 0.022) + vec3<f32>(0.16, 0.12, 0.08) * smoothstep(0.92, 0.99, abs(zNorm)) * 0.22;
  return vec4<f32>(dayColor + nightColor, bandMask);
}

fn shadeShadowPlateHit(ro: vec3<f32>, rd: vec3<f32>, tHit: f32, halfW: f32) -> vec4<f32> {
  let p = ro + rd * tHit;
  let plateH = halfW * 1.15;
  let feather = max(0.0005, tHit * 0.0025);
  let hMask = 1.0 - smoothstep(plateH - feather, plateH + feather, abs(p.z));
  if (hMask <= 0.01) {
    return vec4<f32>(0.0);
  }
  let theta = safeAtan2(p.y, p.x);
  let f = fract((theta - sys.shadowRing.w) * (sys.shadowRing.y / TAU));
  let duty = clamp(sys.shadowRing.z, 0.04, 0.96);
  let plateMask = smoothstep(0.0, 0.015, f) * (1.0 - smoothstep(duty - 0.015, duty, f));
  if (plateMask <= 0.01) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(vec3<f32>(0.014, 0.016, 0.022), hMask * plateMask);
}

// Fast trig-free ray-to-point perpendicular angular glow.
fn rayPointGlow(ro: vec3<f32>, rd: vec3<f32>, pt: vec3<f32>, sharp: f32) -> f32 {
  let toPt = pt - ro;
  let proj = dot(toPt, rd);
  if (proj <= 0.01) {
    return 0.0;
  }
  let diff = toPt - rd * proj;
  let perpSq = dot(diff, diff) / (proj * proj);
  let x = max(0.0, 1.0 - perpSq * sharp);
  return x * x;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let blendAlpha = sys.camPosAlpha.w;
  if (blendAlpha <= 0.002) {
    discard;
  }

  let ro = sys.camPosAlpha.xyz;
  let rd = safeNormalize3(
    sys.camFwdTime.xyz +
    sys.camRightFov.xyz * (in.ndc.x * sys.camRightFov.w * sys.camUpAspect.w) +
    sys.camUpAspect.xyz * (in.ndc.y * sys.camRightFov.w),
    vec3<f32>(1.0, 0.0, 0.0),
  );

  let effectiveHalfW = max(sys.ringGeom.x, 0.0045);
  let maxZMain = effectiveHalfW + 0.025;
  let maxZSh = effectiveHalfW * 1.15 + 0.025;

  // 1. Star intersection + fast analytic corona.
  let starR = sys.starColorRadius.w;
  let bStar = dot(ro, rd);
  let cStar = dot(ro, ro) - starR * starR;
  let dStar = bStar * bStar - cStar;
  let starCol = sys.starColorRadius.rgb * sys.miscMeta.z;

  var tStar = 1e30;
  var bgOpaque = false;
  var color = vec3<f32>(0.0);

  if (dStar >= 0.0 && bStar < 0.0) {
    let t = -bStar - sqrt(dStar);
    if (t > 0.0) {
      tStar = t;
      let hitN = safeNormalize3(ro + rd * t, -rd);
      let mu = clamp(dot(hitN, -rd), 0.0, 1.0);
      let limb = select(0.0, pow(max(mu, 1e-6), 0.55), mu > 1e-6);
      color = starCol * (2.6 + 1.8 * limb);
      bgOpaque = true;
    }
  }

  // 2. Cylinder intersections (up to 4 positive t hits). Early Z gate avoids trig/noise on ~90% of pixels!
  let aCylRaw = dot(rd.xy, rd.xy);
  var tM0 = -1.0;
  var tM1 = -1.0;
  var tS0 = -1.0;
  var tS1 = -1.0;

  if (aCylRaw > 1e-8) {
    let aCyl = aCylRaw;
    let bCyl = dot(ro.xy, rd.xy);
    let discMain = bCyl * bCyl - aCyl * (dot(ro.xy, ro.xy) - 1.0);
    if (discMain >= 0.0) {
      let sD = sqrt(discMain);
      let raw0 = (-bCyl - sD) / aCyl;
      let raw1 = (-bCyl + sD) / aCyl;
      if (raw0 > 0.0 && raw0 < tStar && abs(ro.z + rd.z * raw0) <= maxZMain) { tM0 = raw0; }
      if (raw1 > 0.0 && raw1 < tStar && abs(ro.z + rd.z * raw1) <= maxZMain) { tM1 = raw1; }
    }

    let rSh = max(sys.shadowRing.x, 1e-4);
    if (sys.shadowRing.y >= 0.5) {
      let discSh = bCyl * bCyl - aCyl * (dot(ro.xy, ro.xy) - rSh * rSh);
      if (discSh >= 0.0) {
        let sD = sqrt(discSh);
        let raw0 = (-bCyl - sD) / aCyl;
        let raw1 = (-bCyl + sD) / aCyl;
        if (raw0 > 0.0 && raw0 < tStar && abs(ro.z + rd.z * raw0) <= maxZSh) { tS0 = raw0; }
        if (raw1 > 0.0 && raw1 < tStar && abs(ro.z + rd.z * raw1) <= maxZSh) { tS1 = raw1; }
      }
    }
  }

  // Evaluate background only if ray isn't already occluded by opaque star disc.
  if (!bgOpaque) {
    color = starfieldColor(rd);
    if (bStar < 0.0) {
      let closest = sqrt(max(0.0, dot(ro, ro) - bStar * bStar));
      let coronaNorm = max(0.0, 1.0 - (closest - starR) / max(starR * 3.5, 0.08));
      color += starCol * (coronaNorm * coronaNorm * 0.72);
    }
  }

  // Composite cylinder intersections strictly far-to-near (tM1, tS1, tS0, tM0 handles outer/inner clean sorting).
  if (tM1 > 0.0) {
    let s = shadeRingHit(ro, rd, tM1, effectiveHalfW);
    color = mix(color, s.rgb, s.a);
  }
  if (tS1 > 0.0) {
    let s = shadeShadowPlateHit(ro, rd, tS1, effectiveHalfW);
    color = mix(color, s.rgb, s.a);
  }
  if (tS0 > 0.0) {
    let s = shadeShadowPlateHit(ro, rd, tS0, effectiveHalfW);
    color = mix(color, s.rgb, s.a);
  }
  if (tM0 > 0.0) {
    let s = shadeRingHit(ro, rd, tM0, effectiveHalfW);
    color = mix(color, s.rgb, s.a);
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
