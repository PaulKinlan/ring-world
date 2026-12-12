// Full-screen analytic sky pass (order 240, after terrain 200, before atmosphere 300;
// depthCompare: 'equal', depthWriteEnabled: false, depthReadOnly: true).
// Prepended with FRAME_UNIFORMS_WGSL, SKY_LIGHT_WGSL, SKY_ATMOS_WGSL, SKY_ARTIFICIAL_WGSL,
// SKY_ENDCAP_WGSL and CYLINDER_SOURCES_SKY_WGSL in pass.ts.
//
// Precision (docs/design/21 rule 5): all coordinates here are dimensionless angles and
// ratios relative to the ring radius R and camera position, precomputed in float64 on CPU.
// Local frame: +x = +s (spinward), +y = +u (across), +z = +h (up toward ring axis).

alias hf = f32;

const SKY_PI: f32 = 3.141592653589793;
const SKY_TWO_PI: f32 = 6.283185307179586;
const SKY_INV_TWO_PI: f32 = 0.15915494309189535;
const SKY_GAL_NORMAL: vec3<f32> = vec3<f32>(0.2806180, 0.8418541, 0.4610153);

// Pipeline-overridable specialization constants so each ring's pipeline dead-code eliminates
// unused light schemes, out-of-band hull/wall geometry loops, vacuum atmosphere, and plate checks.
override SKY_LIGHT_KIND: u32 = 0u;
override SKY_CAM_INSIDE: bool = true;
override SKY_HAS_WALL: bool = true;
override SKY_HAS_ATMOS: bool = true;
override SKY_HAS_PLATES: bool = true;
override SKY_IS_CAPPED: bool = false;
// Closed-cylinder light sources (`?flags=cylinder-light-sources`, cylinder-sources.ts): 0 = the
// ring's own light scheme, 1 = hero (window strip loop), 2 = laptop (nearest landing patch).
override SKY_CYL_SOURCES: u32 = 0u;

struct SkyUniforms {
  // x: camSNorm [0, 1), y: eh (h/R), z: rc (1 - eh), w: cCyl = eh*(2 - eh)
  cam: vec4<f32>,
  // x: halfWOverR, y: rOverHalfW, z: u0Norm, w: u0OverR
  band: vec4<f32>,
  // x: wallOverR, y: airOverR, z: cAir, w: verticalTau
  shell: vec4<f32>,
  // xyz: atmosphere.tintRGB (linear), w: inertialAngleRad [0, 2pi)
  atmos: vec4<f32>,
  // x: overviewWidth, y: overviewHeight, z: overviewMaxMip, w: ringCondition (0..1)
  overview: vec4<f32>,
  // x: cos(inertialAngle), y: sin(inertialAngle), z: 1/overviewWidth, w: 1/overviewHeight
  rotInv: vec4<f32>,
  // xyz: local sunDirLocal, w: local sunVisible
  localSun: vec4<f32>,
  // x: local skyLight, y: warmth, z: lightKind, w: starAlpha
  localMeta: vec4<f32>,
  // xyz: precomputed starAxisDir / sunDir / trackSunDir, w: starDist / sunDist
  starAxis: vec4<f32>,
  // xyz: starCol (fallback-resolved), w: glare/corona cone cutoff angle (rad)
  starInfo: vec4<f32>,
  // x: effAlpha, y: eclipseAmt / sunUp / sunPower, z: penumbra / glareBase / masterBright, w: lowWarm / rawRailHealth / duskFrac
  starAux: vec4<f32>,
  // Fallback 16-float light block when frame.light is zeroed.
  fallbackLight: array<vec4<f32>, 4>,
  // Precomputed per-frame atmosphere & glare constants hoisted onto CPU:
  // xyz: zen = tintRGB * (0.78, 0.86, 0.94), w: tauPerR = airOverR > 0 ? verticalTau / airOverR : 0
  atmosPre0: vec4<f32>,
  // xyz: horDelta = hor - zen, w: warmthScaled = clamp(warmth, 0, 1) * 0.82
  atmosPre1: vec4<f32>,
  // xyz: starLightScale = starCol * (max(localSkyLight, 0) * 1.45), w: cos(min(PI, coneEdge + 0.06))
  atmosPre2: vec4<f32>,
  // xyz: nightGlow = tintRGB * (0.008, 0.011, 0.016), w: invStarCoreDenom
  atmosPre3: vec4<f32>,
  // Packed cylinder light sources (packCylinderSourceUniforms); read only when SKY_CYL_SOURCES != 0.
  cylWin: vec4<f32>,
  cylLamp: vec4<f32>,
  cylClock: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sky: SkyUniforms;
@group(0) @binding(2) var overviewAlbedo: texture_2d<f32>;
@group(0) @binding(3) var overviewHeights: texture_2d<f32>;
@group(0) @binding(4) var overviewSampler: sampler;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  let ndc = p * 2.0 - 1.0;
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  let validW = abs(nearP.w) > 1e-6;
  let safeW = select(1.0, nearP.w, validW);
  out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);
  return out;
}

// --- Integer hashes for crisp, GPU-consistent inertial starfield & rim-wall strata ---

fn hash3u(p: vec3<u32>) -> u32 {
  var h = p.x * 374761393u + p.y * 668265263u + p.z * 2147483647u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return h ^ (h >> 16u);
}

fn hash31(p: vec3<i32>, seed: u32) -> f32 {
  let ux = bitcast<u32>(p.x) + seed;
  let uy = bitcast<u32>(p.y) + seed * 1664525u;
  let uz = bitcast<u32>(p.z) + seed * 1013904223u;
  return f32(hash3u(vec3<u32>(ux, uy, uz))) * 2.3283064365386963e-10;
}

fn hash21(p: vec2<i32>) -> f32 {
  return hash31(vec3<i32>(p.x, p.y, 17), 9137u);
}

fn vnoise2(p: vec2<f32>) -> hf {
  let i = vec2<i32>(floor(p));
  let f = vec2<hf>(fract(p));
  let u = f * f * (vec2<hf>(3.0) - 2.0 * f);
  let a = hf(hash21(i));
  let b = hf(hash21(i + vec2<i32>(1, 0)));
  let c = hf(hash21(i + vec2<i32>(0, 1)));
  let d = hf(hash21(i + vec2<i32>(1, 1)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn starLayer(
  dInertial: vec3<f32>,
  scale: f32,
  thresholdU32: u32,
  threshold: f32,
  invRange: f32,
  pixAng: f32,
  seed: u32,
) -> vec3<hf> {
  let p = dInertial * scale;
  let cellF = floor(p);
  let cell = vec3<i32>(cellF);
  let ux = bitcast<u32>(cell.x) + seed;
  let uy = bitcast<u32>(cell.y) + seed * 1664525u;
  let uz = bitcast<u32>(cell.z) + seed * 1013904223u;
  let hu = hash3u(vec3<u32>(ux, uy, uz));
  if (hu < thresholdU32) {
    return vec3<hf>(0.0);
  }
  let f = p - cellF;
  let h0 = f32(hu) * 2.3283064365386963e-10;
  // Jitter star centre inside cell so no grid alignment is visible.
  let jx = hash31(cell, seed + 13u) * 0.6 + 0.2;
  let jy = hash31(cell, seed + 29u) * 0.6 + 0.2;
  let jz = hash31(cell, seed + 47u) * 0.6 + 0.2;
  let delta = f - vec3<f32>(jx, jy, jz);
  let radius = max(0.08, min(0.32, pixAng * scale * 0.85));
  let dist2 = dot(delta, delta);
  if (dist2 >= radius * radius) {
    return vec3<hf>(0.0);
  }
  let dist = sqrt(dist2);
  let core = hf(1.0 - smoothstep(0.0, radius, dist));
  let mag = hf((h0 - threshold) * invRange);
  let lum = core * core * (0.25 + 6.5 * mag * mag * mag);
  // Subtle blackbody temperature tint (cool blue-white O/B -> warm amber K/M).
  let temp = hf(hash31(cell, seed + 71u));
  let tint = mix(
    mix(vec3<hf>(0.72, 0.84, 1.0), vec3<hf>(1.0, 0.98, 0.94), smoothstep(hf(0.0), hf(0.55), temp)),
    vec3<hf>(1.0, 0.78, 0.56),
    smoothstep(hf(0.55), hf(1.0), temp),
  );
  return tint * lum;
}

fn skySafeAtan2(y: f32, x: f32) -> f32 {
  let ok = x * x + y * y > 1e-12;
  return select(0.0, atan2(y, select(1.0, x, ok)), ok);
}

fn evalStarfield(dir: vec3<f32>, ca: f32, sa: f32, pixAng: f32, starVis: f32) -> vec3<hf> {
  let dIn = vec3<f32>(ca * dir.x - sa * dir.z, dir.y, sa * dir.x + ca * dir.z);

  var col = starLayer(dIn, 130.0, 4260607558u, 0.992, 125.0, pixAng, 101u) *
    hf(smoothstep(1.5e-4, 4.0e-4, starVis));
  if (starVis > 5.0e-4) {
    let faintFade = hf(smoothstep(5.0e-4, 2.0e-3, starVis));
    col += starLayer(dIn, 270.0, 4275639944u, 0.9955, 222.22223, pixAng, 313u) * (hf(0.45) * faintFade);
  }

  // Faint galactic plane band tilted in the inertial celestial frame (fades smoothly to zero
  // before skipping atan2/exp/vnoise2 when extinction/daylight washes out the 0.035 max band).
  if (starVis > 0.02) {
    let galLat = abs(dot(dIn, SKY_GAL_NORMAL));
    if (galLat < 0.42) {
      let galFade = hf(smoothstep(0.02, 0.06, starVis));
      let band = hf(exp(-galLat * galLat * 24.0));
      let dustAz = skySafeAtan2(dIn.z, dIn.x);
      let dust = vnoise2(vec2<f32>(dustAz * 3.5, dIn.y * 5.0));
      col += vec3<hf>(0.012, 0.015, 0.024) * (band * galFade) * (0.55 + 0.9 * dust);
    }
  }
  return col;
}

// Fast degree-3 minimax acos(x) for x in [-1, 1] (max err < 6.8e-5 rad).
// Used strictly outside the star disc/corona cone for the smooth wide-angle glare tail.
fn fastAcos(x: f32) -> f32 {
  let ax = abs(x);
  let r = sqrt(max(1.0 - ax, 0.0)) * (1.5707288 + ax * (-0.2121144 + ax * (0.0742610 - ax * 0.0187293)));
  return select(r, SKY_PI - r, x < 0.0);
}

// Light-scheme-specialized surface light evaluation matching @arcward/light's lightSampleAtVec4x4.
fn evalSkySurfaceLight(sNorm: f32, uNorm: f32) -> LightSampleWgsl {
  if (SKY_CYL_SOURCES != 0u) {
    let cyl = cylSkySurfaceLight(sky.cylWin, sky.cylLamp, sky.cylClock, sNorm, SKY_CYL_SOURCES == 2u);
    return LightSampleWgsl(cyl.sunDirLocal, cyl.sunVisible, cyl.skyLight);
  }
  let useFrameLight = (sky.localMeta.z >= 0.0) && (frame.light[0].y > 0.0);
  let l0 = select(sky.fallbackLight[0], frame.light[0], useFrameLight);
  let l1 = select(sky.fallbackLight[1], frame.light[1], useFrameLight);
  let l2 = select(sky.fallbackLight[2], frame.light[2], useFrameLight);
  if (SKY_LIGHT_KIND == 0u) {
    let alpha = l0.y;
    let halfWidthOverR = l0.z;
    let nightFloor = l0.w;
    let count = l1.x;
    let pOverR = l1.y;
    let halfLen = l1.z;
    let slotPhase0 = l1.w;
    let slotAngle = l2.x;
    let twilightHalf = l2.z;

    let f = fract(slotPhase0 - count * sNorm);
    let signedSlot = select(f, f - 1.0, f >= 0.5);
    let delta = signedSlot * slotAngle;

    let betaMinus = lightPlateEdgeAngle(delta - halfLen, pOverR);
    let betaPlus = lightPlateEdgeAngle(delta + halfLen, pOverR);

    let safeAlpha = max(alpha, 1e-5);
    let safeTwHalf = max(twilightHalf, 1e-5);
    let covered = smoothstep(-safeAlpha, safeAlpha, betaPlus) - smoothstep(-safeAlpha, safeAlpha, betaMinus);
    let sunVisible = clamp(1.0 - covered, 0.0, 1.0);

    let twCovered =
      smoothstep(-safeTwHalf, safeTwHalf, betaPlus) -
      smoothstep(-safeTwHalf, safeTwHalf, betaMinus);
    let twVisible = clamp(1.0 - twCovered, 0.0, 1.0);
    let skyLight = nightFloor + (1.0 - nightFloor) * (0.7 * sunVisible + 0.3 * twVisible);

    let uOverR = uNorm * halfWidthOverR;
    let sunDirLocal = normalize(vec3<f32>(0.0, -uOverR, 1.0));
    return LightSampleWgsl(sunDirLocal, sunVisible, skyLight);
  } else if (SKY_LIGHT_KIND == 1u) {
    let alpha = l0.y;
    let nightFloor = l0.w;
    let cosTilt = l1.x;
    let sinTilt = l1.y;
    let spinPhaseRad = l1.z;
    let twilightLo = l2.x;
    let twilightHi = l2.y;

    let psi = LIGHT_TWO_PI * sNorm + spinPhaseRad;
    let sx = cosTilt * sin(psi);
    let sy = sinTilt;
    let sz = cosTilt * cos(psi);

    let safeAlpha = max(alpha, 1e-5);
    let safeTwHi = max(twilightHi, twilightLo + 1e-5);
    let sunVisible = smoothstep(-safeAlpha, safeAlpha, sz);
    let tw = smoothstep(twilightLo, safeTwHi, sz);
    let skyLight = nightFloor + (1.0 - nightFloor) * tw;
    return LightSampleWgsl(vec3<f32>(sx, sy, sz), sunVisible, skyLight);
  } else {
    let l3 = select(sky.fallbackLight[3], frame.light[3], useFrameLight);
    return artificialLightSampleAtVec4(l0, l1, l2, l3, sNorm, uNorm);
  }
}

// --- Star disc with quadratic Eddington limb darkening & eclipse corona ---

fn limbDarkening(rNorm: hf) -> hf {
  let mu = sqrt(max(hf(1.0) - rNorm * rNorm, hf(0.0)));
  let om = hf(1.0) - mu;
  return max(hf(0.18), hf(1.0) - hf(0.45) * om - hf(0.20) * om * om);
}

struct SkyFarAtmosH {
  transmittance: hf,
  inScatter: vec3<hf>,
};

// Matches skyFarAtmosphere in sky/atmosphere.ts while executing limb tint & scatter in hf/vec3<hf> (#736).
fn skyFarAtmosphereH(
  tau2: f32,
  tintH: vec3<hf>,
  starColH: vec3<hf>,
  farLit: hf,
) -> SkyFarAtmosH {
  let t = max(tau2, 0.0);
  let T2 = hf(exp(-t));
  let hMix = hf(1.0 - exp(-t * 0.65));
  let baseLimb = tintH * vec3<hf>(hf(0.72), hf(0.86), hf(1.0));
  let limbCol = mix(baseLimb, vec3<hf>(hf(0.42), hf(0.62), hf(0.96)), hMix);
  let scatter = max(farLit, hf(0.0)) * hf(0.22) * (hf(1.0) - T2);
  return SkyFarAtmosH(T2, limbCol * starColH * scatter);
}

fn safeNormalizeSky(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len = length(v);
  return select(fallback, v / max(len, 1e-6), len > 1e-6);
}

// Hue-preserving HDR headroom clamp (SKY_HDR_CAP = 42.0) preserving solar disc luminance without hue clipping.
fn skyHdrClamp(rgb: vec3<f32>) -> vec3<f32> {
  // Ordered comparison strips NaN and negative radiance even under Apple Metal 3 fast-math,
  // and clamping before peak division eliminates +Inf * 0 = NaN and eager 42 / 0 infinities.
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let clean = min(nonNeg, vec3<f32>(1e20));
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, 42.0 / max(peak, 1e-4), peak > 42.0);
  return clean * scale;
}

fn sanitizeSkyF16Rgb(rgb: vec3<f32>, maxVal: f32) -> vec3<f32> {
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  return min(nonNeg, vec3<f32>(maxVal));
}

// --- Main fragment shader ---

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let dir = safeNormalizeSky(in.ray, vec3<f32>(0.0, 0.0, 1.0));
  // Pixel angular footprint in radians, evaluated in uniform control flow (1 sqrt instead of 2).
  let ddx = dpdx(dir);
  let ddy = dpdy(dir);
  let pixAng = max(sqrt(max(dot(ddx, ddx), dot(ddy, ddy))), 1e-5);

  let starAlpha = max(sky.localMeta.w, 1e-5);
  let starCol = sanitizeSkyF16Rgb(sky.starInfo.xyz, 64.0);
  let localSunDir = sky.localSun.xyz;
  let localSunVisible = select(0.0, min(sky.localSun.w, 1.0), sky.localSun.w >= 0.0);
  let localSkyLight = select(0.0, min(sky.localMeta.x, 16.0), sky.localMeta.x >= 0.0);
  let warmth = select(0.0, min(sky.localMeta.y, 1.0), sky.localMeta.y >= 0.0);

  // Camera dimensionless parameters (computed in f64 on CPU).
  let camSNorm = sky.cam.x;
  let eh = sky.cam.y;
  let rc = sky.cam.z;
  let cCyl = sky.cam.w;
  let halfWOverR = sky.band.x;
  let rOverHalfW = sky.band.y;
  let u0Norm = sky.band.z;
  let u0OverR = sky.band.w;
  let wallOverR = sky.shell.x;
  let airOverR = sky.shell.y;
  let cAir = sky.shell.z;
  let verticalTau = sky.shell.w;
  let tintRGB = sanitizeSkyF16Rgb(sky.atmos.xyz, 16.0);
  let tauPerR = sky.atmosPre0.w;

  // --- 1. Analytic ray-cylinder intersection (inner habitable surface + outer hull when outside) ---
  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;
  let hasA = a > 1e-12;
  let invA = select(0.0, 1.0 / max(a, 1e-12), hasA);

  var tRing: f32 = 1e20;
  var hitOuter = false;
  var bandCov: f32 = 0.0;
  var ringUNorm: f32 = 0.0;

  if (SKY_CAM_INSIDE || cCyl > 0.0) {
    if (hasA) {
      let sq = sqrt(max(disc, 0.0));
      let t = select(cCyl / max(sq - b, 1e-30), (b + sq) * invA, b >= 0.0);
      let uN = u0Norm + t * dir.y * rOverHalfW;
      let duFoot = max(t * pixAng * rOverHalfW, 1e-6);
      let halfFoot = 0.5 * duFoot;
      if (abs(uN) < 1.0 + halfFoot) {
        let cov = clamp((min(1.0, uN + halfFoot) - max(-1.0, uN - halfFoot)) / duFoot, 0.0, 1.0);
        if (cov > 0.0) {
          tRing = t;
          bandCov = cov;
          ringUNorm = uN;
        }
      }
    }
  } else if (cCyl == 0.0) {
    if (b > 0.0 && hasA) {
      let t = (2.0 * b) * invA;
      let uN = u0Norm + t * dir.y * rOverHalfW;
      let duFoot = max(t * pixAng * rOverHalfW, 1e-6);
      let halfFoot = 0.5 * duFoot;
      if (abs(uN) < 1.0 + halfFoot) {
        let cov = clamp((min(1.0, uN + halfFoot) - max(-1.0, uN - halfFoot)) / duFoot, 0.0, 1.0);
        if (cov > 0.0) {
          tRing = t;
          bandCov = cov;
          ringUNorm = uN;
        }
      }
    } else if (eh == 0.0 && dir.z < 0.0 && abs(u0Norm) <= 1.0) {
      tRing = 0.0;
      bandCov = 1.0;
      ringUNorm = u0Norm;
    }
  } else if (hasA && b > 0.0 && disc >= 0.0) {
    // Camera outside cylinder (e.g. flying at 100,000 km on a small ring).
    let sq = sqrt(disc);
    let tNear = (-cCyl) / max(b + sq, 1e-30);
    let uNear = u0Norm + tNear * dir.y * rOverHalfW;
    let duNear = max(tNear * pixAng * rOverHalfW, 1e-6);
    let covNear = clamp((min(1.0, uNear + 0.5 * duNear) - max(-1.0, uNear - 0.5 * duNear)) / duNear, 0.0, 1.0);
    if (covNear > 0.0) {
      tRing = tNear;
      bandCov = covNear;
      ringUNorm = uNear;
      hitOuter = true;
    } else {
      let tFar = (b + sq) * invA;
      let uFar = u0Norm + tFar * dir.y * rOverHalfW;
      let duFar = max(tFar * pixAng * rOverHalfW, 1e-6);
      let covFar = clamp((min(1.0, uFar + 0.5 * duFar) - max(-1.0, uFar - 0.5 * duFar)) / duFar, 0.0, 1.0);
      if (covFar > 0.0) {
        tRing = tFar;
        bandCov = covFar;
        ringUNorm = uFar;
      }
    }
  }

  let hitRing = bandCov > 0.0;

  // --- 2. Analytic rim walls (ends === 'rim') or closed end-cap discs (ends === 'caps', #2219) ---
  let isCapped = SKY_IS_CAPPED && wallOverR < -0.5;
  let bandPairs = select(0.0, floor(max(-wallOverR - 1.0 + 0.5, 0.0)), isCapped);
  var tWall: f32 = 1e20;
  var hitWall = false;
  var wallCov: f32 = 0.0;
  var wallHOverR: f32 = 0.0;
  var wallHNorm: f32 = 0.0;
  var wallSideSign: f32 = 1.0;
  var capOuter = false;
  var capRq: f32 = 1.0;
  var tWallPlane: f32 = 1e20;

  if (abs(dir.y) > 1e-9) {
    let outSign = select(-1.0, 1.0, dir.y > 0.0);
    let tp = ((outSign - u0Norm) * halfWOverR) / dir.y;
    if (tp > 0.0) {
      tWallPlane = tp;
    }

    if (SKY_HAS_WALL) {
      if (isCapped) {
        if (SKY_CAM_INSIDE || abs(u0Norm) <= 1.0) {
          if (tp > 0.0 && tp < tRing) {
            let capAA = max(tp * pixAng * 0.75, 1e-4);
            let oneMinusRq2 = cCyl + tp * (2.0 * b - a * tp);
            if (oneMinusRq2 >= -2.0 * capAA) {
              let wqx = tp * dir.x;
              let wqz = tp * dir.z - rc;
              let rq = sqrt(max(wqx * wqx + wqz * wqz, 0.0));
              if (rq <= 1.0 + capAA) {
                let cov = 1.0 - smoothstep(1.0 - capAA, 1.0 + capAA, rq);
                if (cov > 0.0) {
                  let tCap = tp;
                  tWall = tCap;
                  hitWall = true;
                  wallCov = cov;
                  wallHOverR = clamp(1.0 - rq, 0.0, 1.0);
                  wallHNorm = wallHOverR;
                  wallSideSign = outSign;
                  capOuter = false;
                  capRq = clamp(rq, 0.0, 1.0);
                }
              }
            }
          }
        } else {
          for (var si: i32 = 0; si < 2; si = si + 1) {
            let sideSign = select(1.0, -1.0, si == 0);
            let tw = ((sideSign - u0Norm) * halfWOverR) / dir.y;
            if (tw > 0.0 && tw < tWall && tw < tRing) {
              let capAA = max(tw * pixAng * 0.75, 1e-4);
              let oneMinusRq2 = cCyl + tw * (2.0 * b - a * tw);
              if (oneMinusRq2 >= -2.0 * capAA) {
                let wqx = tw * dir.x;
                let wqz = tw * dir.z - rc;
                let rq = sqrt(max(wqx * wqx + wqz * wqz, 0.0));
                if (rq <= 1.0 + capAA) {
                  let cov = 1.0 - smoothstep(1.0 - capAA, 1.0 + capAA, rq);
                  if (cov > 0.0) {
                    let tCap = tw;
                    tWall = tCap;
                    hitWall = true;
                    wallCov = cov;
                    wallHOverR = clamp(1.0 - rq, 0.0, 1.0);
                    wallHNorm = wallHOverR;
                    wallSideSign = sideSign;
                    capOuter = true;
                    capRq = clamp(rq, 0.0, 1.0);
                  }
                }
              }
            }
          }
        }
      } else if (wallOverR > 0.0) {
        if (SKY_CAM_INSIDE || abs(u0Norm) <= 1.0) {
        // Inside rim walls: only the wall toward sign(dir.y) has tw > 0 (equal to tp).
        // Exact pre-check: wallH = oneMinusRq2 / (1 + rq) with 1 <= 1 + rq <= 2 when oneMinusRq2 >= 0,
        // so pixels outside [0, 2*(wallOverR + wallAA)] skip sqrt + division completely.
        if (tp > 0.0 && tp < tRing) {
          let wallAA = max(tp * pixAng * 0.75, wallOverR * 1e-4);
          let oneMinusRq2 = cCyl + tp * (2.0 * b - a * tp);
          if (oneMinusRq2 >= 0.0 && oneMinusRq2 <= 2.0 * (wallOverR + wallAA)) {
            let wqx = tp * dir.x;
            let wqz = tp * dir.z - rc;
            let rq = sqrt(wqx * wqx + wqz * wqz);
            let wallH = oneMinusRq2 / (1.0 + rq);
            if (wallH <= wallOverR + wallAA) {
              let cov = 1.0 - smoothstep(wallOverR - wallAA, wallOverR + wallAA, wallH);
              if (cov > 0.0) {
                tWall = tp;
                hitWall = true;
                wallCov = cov;
                wallHOverR = wallH;
                wallHNorm = clamp(wallH / wallOverR, 0.0, 1.0);
                wallSideSign = outSign;
              }
            }
          }
        }
      } else {
        for (var si: i32 = 0; si < 2; si = si + 1) {
          let sideSign = select(1.0, -1.0, si == 0);
          let tw = ((sideSign - u0Norm) * halfWOverR) / dir.y;
          if (tw > 0.0 && tw < tWall && tw < tRing) {
            let wallAA = max(tw * pixAng * 0.75, wallOverR * 1e-4);
            let oneMinusRq2 = cCyl + tw * (2.0 * b - a * tw);
            if (oneMinusRq2 >= 0.0 && oneMinusRq2 <= 2.0 * (wallOverR + wallAA)) {
              let wqx = tw * dir.x;
              let wqz = tw * dir.z - rc;
              let rq = sqrt(wqx * wqx + wqz * wqz);
              let wallH = oneMinusRq2 / (1.0 + rq);
              if (wallH <= wallOverR + wallAA) {
                let cov = 1.0 - smoothstep(wallOverR - wallAA, wallOverR + wallAA, wallH);
                if (cov > 0.0) {
                  tWall = tw;
                  hitWall = true;
                  wallCov = cov;
                  wallHOverR = wallH;
                  wallHNorm = clamp(wallH / wallOverR, 0.0, 1.0);
                  wallSideSign = sideSign;
                }
              }
            }
          }
        }
        }
      }
    }
  }

  let tEnd = select(select(1e20, tRing, hitRing), tWall, hitWall && wallCov > 0.5);
  let hitInnerOrWall =
    (SKY_HAS_WALL && hitWall && wallCov > 0.5 && !capOuter) || (hitRing && (SKY_CAM_INSIDE || !hitOuter));

  // --- 3. Air path optical depths through near slab (tau1) and far arch air shell (tau2) ---
  var tau1: f32 = 0.0;
  var tau2: f32 = 0.0;
  if (SKY_HAS_ATMOS && tauPerR > 0.0) {
    let discAir = b * b - a * cAir;
    let tLimit = max(min(tEnd, tWallPlane), 0.0);
    if (SKY_CAM_INSIDE || (eh >= 0.0 && eh < airOverR && abs(u0Norm) <= 1.0)) {
      if (b <= 0.0 || discAir <= 0.0 || !hasA) {
        tau1 = tLimit * tauPerR;
      } else {
        let sd = sqrt(discAir);
        let tExit = cAir / max(b + sd, 1e-30);
        tau1 = min(tExit, tLimit) * tauPerR;
        let tGap = (2.0 * sd) * invA;
        let gapSpan = max(min(airOverR * 12.0, 0.5), 1e-12);
        if (hitInnerOrWall || tGap < gapSpan) {
          let tReenter = (b + sd) * invA;
          // Smoothly fold the contiguous grazing segment back into tau1 as the vacuum chord
          // shrinks to 0 at discAir = 0, eliminating the boxcar air-shell tangent seam on compact
          // rings (e.g. bishop) while leaving elevated rays (tGap >= 12 * airOverR) untouched.
          let nearFold = 1.0 - smoothstep(0.0, gapSpan, tGap);
          var rawFarTau: f32 = 0.0;
          if (hitInnerOrWall && tEnd > tReenter) {
            let hHit = select(0.0, wallHOverR, hitWall && wallCov > 0.5);
            let farRemFrac = max(0.0, 1.0 - hHit / max(airOverR, 1e-12));
            let sqHit = sqrt(max(b * b + a * (cCyl - hHit * (2.0 - hHit)), 0.0));
            rawFarTau = max((farRemFrac * (2.0 - airOverR - hHit)) / max(sqHit + sd, 1e-12), 0.0) * verticalTau;
            if (nearFold > 0.0 && tWallPlane < tEnd && tWallPlane < 1e19) {
              rawFarTau = min(rawFarTau, max(tWallPlane - tReenter, 0.0) * tauPerR);
            }
          } else if (nearFold > 0.0 && tLimit > tReenter && tWallPlane < 1e19) {
            rawFarTau = max(tWallPlane - tReenter, 0.0) * tauPerR;
          }
          if (nearFold > 0.0 && tLimit > tExit) {
            let gapTau = min(max(tLimit - tExit, 0.0), tGap) * tauPerR;
            tau1 += (rawFarTau + gapTau) * nearFold;
          }
          if (hitInnerOrWall) {
            tau2 = rawFarTau * (1.0 - nearFold);
          }
        }
      }
    } else if (hitInnerOrWall && hasA && discAir >= 0.0) {
      let sd = sqrt(discAir);
      if (cAir <= 0.0 || b > 0.0) {
        let hHit = select(0.0, wallHOverR, hitWall && wallCov > 0.5);
        let farRemFrac = max(0.0, 1.0 - hHit / max(airOverR, 1e-12));
        let sqHit = sqrt(max(b * b + a * (cCyl - hHit * (2.0 - hHit)), 0.0));
        tau2 = max((farRemFrac * (2.0 - airOverR - hHit)) / max(sqHit + sd, 1e-12), 0.0) * verticalTau;
      }
    }
  }

  // --- 4. Shade surface hit (rim wall, inner ring arch, or outer ring hull) ---
  var surfaceCol = vec3<hf>(0.0);
  var surfaceLit: f32 = 0.0;
  var surfaceCov: f32 = 0.0;
  let starColH = vec3<hf>(starCol);
  let tintH = vec3<hf>(tintRGB);

  if (hitWall) {
    // Wall azimuth is evaluated only for wall-hit pixels, from tWall (same operands as the hit test),
    // so the hit loops carry no atan2 result in registers (#4929, exact).
    let wallQz = tWall * dir.z - rc;
    let wallPhi = skySafeAtan2(tWall * dir.x, -wallQz);
    let wallSNorm = fract(camSNorm + wallPhi * SKY_INV_TWO_PI);
    let wallLight = evalSkySurfaceLight(wallSNorm, wallSideSign);
    if (isCapped) {
      surfaceLit = select(wallLight.sunVisible, 0.0, capOuter);
      surfaceCol = vec3<hf>(sanitizeSkyF16Rgb(shadeOneillEndCap(
        capRq,
        wallPhi,
        wallSideSign,
        capOuter,
        tWall,
        pixAng,
        wallLight.sunVisible,
        wallLight.skyLight,
        wallLight.sunDirLocal,
        localSunDir,
        starCol,
        tintRGB,
      ), 1024.0));
      surfaceCov = wallCov;
    } else {
      surfaceLit = wallLight.sunVisible;
      let sTex = wallSNorm * max(sky.overview.x * 0.25, 32.0);
      let strata = 0.5 + 0.5 * vnoise2(vec2<f32>(sTex, wallHNorm * 16.0));
      let buttress = 0.5 + 0.5 * vnoise2(vec2<f32>(sTex * 3.5, wallHNorm * 6.0));
      var inAirFrac: hf = 0.0;
      if (airOverR > 1e-12) {
        inAirFrac = hf(1.0 - smoothstep(airOverR * 0.65, airOverR * 1.45, wallHOverR));
      }
      let baseRock = mix(vec3<hf>(0.15, 0.14, 0.14), vec3<hf>(0.27, 0.25, 0.23), strata);
      let vacuumWall = mix(vec3<hf>(0.08, 0.09, 0.115), vec3<hf>(0.16, 0.175, 0.21), strata * 0.55 + buttress * 0.45);
      var rock = mix(vacuumWall, baseRock, inAirFrac);
      let frostD = (wallHOverR - airOverR * 0.72) / max(airOverR * 0.28, 1e-6);
      let frostBand = hf(exp(-(frostD * frostD)));
      rock = mix(rock, vec3<hf>(0.68, 0.74, 0.82), frostBand * hf(0.35));
      let lipGlint = hf(smoothstep(0.985, 1.0, wallHNorm) * 0.18);
      let wallNdotL = hf(max(0.18, 0.45 + 0.55 * (-wallSideSign * wallLight.sunDirLocal.y + 0.35 * wallLight.sunDirLocal.z)));
      let wallDiffuse = starColH * (hf(wallLight.sunVisible) * wallNdotL * 0.85 + hf(wallLight.skyLight) * 0.12 * inAirFrac);
      let ambient = tintH * vec3<hf>(0.012, 0.016, 0.026) * inAirFrac + vec3<hf>(0.004, 0.005, 0.008);
      surfaceCol = rock * (wallDiffuse + ambient) + starColH * (lipGlint * hf(wallLight.sunVisible));
      surfaceCov = wallCov;
    }
  } else if (hitRing) {
    let qx = tRing * dir.x;
    let qz = tRing * dir.z - rc;
    let phi = skySafeAtan2(qx, -qz);
    let sNorm = fract(camSNorm + phi * SKY_INV_TWO_PI);
    let uSample = clamp(ringUNorm, -1.0, 1.0);
    let uv = vec2<f32>(sNorm, uSample * 0.5 + 0.5);

    if (!SKY_CAM_INSIDE && hitOuter) {
      let outerN = safeNormalizeSky(vec3<f32>(qx, 0.0, qz), vec3<f32>(0.0, 0.0, 1.0));
      let ndl = hf(max(dot(outerN, localSunDir), 0.0));
      let panel = 0.82 + 0.18 * vnoise2(vec2<f32>(sNorm * 128.0, uSample * 8.0));
      let hull = vec3<hf>(0.11, 0.12, 0.14) * panel;
      surfaceCol = hull * (starColH * (0.04 + 0.55 * ndl) + vec3<hf>(0.008, 0.01, 0.015));
      surfaceLit = 0.0;
      surfaceCov = bandCov;
    } else {
      let duTex = tRing * pixAng * rOverHalfW * 0.5 * sky.overview.y;
      let dsTex = max(tRing * pixAng * SKY_INV_TWO_PI, 1e-6) * sky.overview.x;
      let lod = clamp(log2(max(max(dsTex, duTex), 1.0)), 0.0, max(sky.overview.z, 0.0));
      let ov = vec4<hf>(textureSampleLevel(overviewAlbedo, overviewSampler, uv, lod));
      let albedo = ov.rgb;
      let waterMask = f32(ov.a);

      // Smoothly transition from near-ground lighting/relief (tRing <= 0.05) to sunlit far arch (>= 0.25).
      let farArchMix = smoothstep(0.05, 0.25, tRing);

      // Skip 4-tap finite-difference relief texture reads once continuous LOD/water fade zeroes out.
      var slopeS: f32 = 0.0;
      var slopeU: f32 = 0.0;
      let reliefScale = clamp(1.0 - lod * 0.25, 0.0, 1.0) * (1.0 - waterMask);
      if (reliefScale > 0.01) {
        let invW = sky.rotInv.z;
        let invH = sky.rotInv.w;
        let hL = textureSampleLevel(overviewHeights, overviewSampler, uv - vec2<f32>(invW, 0.0), 0.0).r;
        let hR = textureSampleLevel(overviewHeights, overviewSampler, uv + vec2<f32>(invW, 0.0), 0.0).r;
        let hD = textureSampleLevel(overviewHeights, overviewSampler, uv - vec2<f32>(0.0, invH), 0.0).r;
        let hU = textureSampleLevel(overviewHeights, overviewSampler, uv + vec2<f32>(0.0, invH), 0.0).r;
        let reliefGain = mix(0.00018, 0.00045, farArchMix);
        let reliefClamp = mix(0.45, 0.55, farArchMix);
        slopeS = clamp((hL - hR) * reliefGain, -reliefClamp, reliefClamp) * reliefScale;
        slopeU = clamp((hD - hU) * reliefGain, -reliefClamp, reliefClamp) * reliefScale;
      }

      let hitLight = evalSkySurfaceLight(sNorm, uSample);
      let sL = hitLight.sunDirLocal;
      let hitNRaw = vec3<hf>(hf(slopeS), hf(slopeU), hf(1.0));
      let hitNLocal = hitNRaw * inverseSqrt(dot(hitNRaw, hitNRaw));
      let ndl = max(dot(hitNLocal, vec3<hf>(sL)), hf(0.0));
      let farArchMixH = hf(farArchMix);
      let ambFloor = mix(hf(0.18), hf(0.06), farArchMixH);
      let diffuseTerm = hf(hitLight.sunVisible) * (ambFloor + (hf(1.0) - ambFloor) * ndl);
      let sunScale = mix(hf(1.15), hf(2.55), farArchMixH);
      let skyBounceScale = mix(hf(0.16), hf(0.07), farArchMixH);
      let skyBounce = hf(hitLight.skyLight) * skyBounceScale * mix(vec3<hf>(0.55, 0.72, 1.0), tintH, hf(0.5));
      let nightFill = vec3<hf>(0.008, 0.011, 0.018);

      var spec: hf = 0.0;
      if (waterMask > 0.001 && hitLight.sunVisible > 0.001 && sL.z > 0.0) {
        let cylN = vec3<hf>(safeNormalizeSky(vec3<f32>(-qx, 0.0, -qz), vec3<f32>(0.0, 0.0, 1.0)));
        let sunCamVec = safeNormalizeSky(vec3<f32>(-qz * sL.x - qx * sL.z, sL.y, qx * sL.x - qz * sL.z), vec3<f32>(cylN));
        let viewCam = vec3<hf>(-dir);
        let halfVec = vec3<hf>(safeNormalizeSky(sunCamVec - dir, vec3<f32>(0.0)));
        let ndv = max(dot(cylN, viewCam), hf(0.0));
        let ndh = max(dot(cylN, halfVec), hf(0.0));
        let omv = hf(1.0) - ndv;
        let omv2 = omv * omv;
        let fresnel = 0.02 + 0.98 * (omv2 * omv2 * omv);
        let h2 = ndh * ndh;
        let h4 = h2 * h2;
        let h8 = h4 * h4;
        let h16 = h8 * h8;
        let h64 = h16 * h16 * h16 * h16;
        spec = ov.a * hf(hitLight.sunVisible * sL.z) *
          (0.05 + 0.95 * fresnel) * (h64 * h8 * 1.8 + h8 * h2 * 0.14);
      }

      surfaceCol = albedo * (starColH * diffuseTerm * sunScale + starColH * skyBounce + nightFill) +
        starColH * spec;
      surfaceLit = hitLight.sunVisible * (0.35 + 0.65 * max(sL.z, 0.0));
      surfaceCov = bandCov;
      if (isCapped && bandPairs >= 0.5) {
        // Under the cylinder sources with a window source packed, the window strips follow its
        // mirrors (open fraction and tilt), not the ring scheme's clock.
        let winSourcesLit = SKY_CYL_SOURCES != 0u && sky.cylWin.x >= 2.0;
        var winMirror = vec2<f32>(0.0);
        if (winSourcesLit) {
          winMirror = windowMirrorStateWgsl(sky.cylWin.y, sky.cylWin.z, sky.cylWin.w, sky.cylClock.x);
        }
        var winEval = evalOneillWindowBand(
          dir,
          rc,
          u0OverR,
          halfWOverR,
          camSNorm,
          tRing,
          ringUNorm,
          sNorm,
          bandPairs,
          pixAng,
          localSkyLight,
          starCol,
          tintRGB,
          vec3<f32>(surfaceCol),
          winSourcesLit,
          winMirror,
        );
        winEval.col = sanitizeSkyF16Rgb(winEval.col, 1024.0);
        surfaceCol = vec3<hf>(winEval.col);
        surfaceCov = bandCov * winEval.cov;
        if (winEval.isWindow) {
          surfaceLit = localSkyLight;
        }
      }
    }
  }

  // Evaluate near-slab transmittance T1 once so starfield culling and near atmosphere share it.
  let T1 = select(1.0, exp(-tau1), SKY_HAS_ATMOS && tau1 > 0.0);
  let starFade = select(1.0, 1.0 - clamp(localSkyLight * 1.25 * (1.0 - T1 * 0.5), 0.0, 0.96), surfaceCov <= 0.01);
  let starVis = starFade * T1;

  // Only evaluate procedural inertial starfield when pixel is not opaque arch/rim-wall and stars are visible.
  var spaceCol = vec3<hf>(0.0);
  if (surfaceCov < 0.999 && starVis > 1.5e-4) {
    spaceCol = evalStarfield(dir, sky.rotInv.x, sky.rotInv.y, pixAng, starVis);
  }

  var col = spaceCol;
  if (surfaceCov > 0.0) {
    var shaded = surfaceCol;
    if (SKY_HAS_ATMOS && tau2 > 0.0 && (SKY_CAM_INSIDE || (!hitOuter && !capOuter))) {
      let farAtmos = skyFarAtmosphereH(tau2, tintH, starColH, hf(surfaceLit));
      shaded = shaded * farAtmos.transmittance + farAtmos.inScatter;
    }
    col = mix(spaceCol, shaded, hf(surfaceCov));
  }

  // --- 5. Star disc (limb darkening), eclipse corona, shadow plate ring, or artificial light ---
  var sunCos: f32 = 0.0;
  var glare = vec3<hf>(0.0);

  if (SKY_LIGHT_KIND == 0u) {
    // Scheme A: Central star + inner ring of orbiting shadow plates (frame constants hoisted to uniforms).
    let useFrameLight = (sky.localMeta.z >= 0.0) && (frame.light[0].y > 0.0);
    let light1 = select(sky.fallbackLight[1], frame.light[1], useFrameLight);
    let light2 = select(sky.fallbackLight[2], frame.light[2], useFrameLight);
    let starAxisDir = sky.starAxis.xyz;
    let cosStar = clamp(dot(dir, starAxisDir), -1.0, 1.0);
    sunCos = cosStar;
    let effAlpha = max(sky.starAux.x, 1e-5);
    let eclipseAmt = sky.starAux.y;
    let penumbra = sky.starAux.z;
    let coneEdge = sky.starInfo.w;
    let inCone = cosStar > sky.atmosPre2.w;

    let count = light1.x;
    let pOverR = light1.y;
    let halfLen = light1.z;
    let slotPhase0 = light1.w;
    let slotAngle = light2.x;

    var nearPlateCov: f32 = 0.0;
    var nearPlateEdge: f32 = 0.0;
    var farPlateCov: f32 = 0.0;
    var farPlateEdge: f32 = 0.0;

    if (SKY_HAS_PLATES && count > 0.0 && pOverR > 0.0 && hasA && (b > 0.0 || rc <= pOverR)) {
      let cPlate = rc * rc - pOverR * pOverR;
      let dp = b * b - a * cPlate;
      let zp = halfWOverR * pOverR + 1.6 * starAlpha * max(0.0, 1.0 - pOverR);
      // Conservative u-band pre-reject before sqrt(dp) (#4929, exact): every point on the plate
      // cylinder is at least tMin = max(rc - pOverR, 0) along the unit ray, |ppY| >= t*|dir.y| - |u0OverR|,
      // and the band half-width is zp + max(1.1*pixAng*t, 1e-5) <= zp + 1e-5 + 1.1*pixAng*t. So when
      // (|dir.y| - 1.1*pixAng) * tMin > zp + 1e-5 + |u0OverR|, neither the near nor the far plate can cover.
      let plateBandReject = (abs(dir.y) - 1.1 * pixAng) * max(rc - pOverR, 0.0) > zp + 1e-5 + abs(u0OverR);
      if (dp > 0.0 && !plateBandReject) {
        let sd = sqrt(dp);

        // Near shadow plate: check u-band before atan2/fract (skips >99% of sky pixels).
        let tNear = (b - sd) * invA;
        if (tNear > 0.0 && tNear < tEnd) {
          let ppY = u0OverR + tNear * dir.y;
          let uAA = max(pixAng * tNear * 1.1, 1e-5);
          if (abs(ppY) < zp + uAA) {
            let ppx = tNear * dir.x;
            let ppz = tNear * dir.z - rc;
            let th = skySafeAtan2(ppx, -ppz);
            let sPlate = fract(camSNorm + th * SKY_INV_TWO_PI);
            let fSlot = fract(slotPhase0 - count * sPlate + 0.5) - 0.5;
            let deltaAng = abs(fSlot) * slotAngle;
            let angAA = max(pixAng * (tNear / max(pOverR, 0.05)) * 1.1, 1e-4);
            let covAng = 1.0 - smoothstep(halfLen - angAA, halfLen + angAA, deltaAng);
            let covU = 1.0 - smoothstep(zp - uAA, zp + uAA, abs(ppY));
            nearPlateCov = covAng * covU;
            let angEdgeBand = smoothstep(halfLen - angAA * 2.2, halfLen, deltaAng) * covAng;
            let uEdgeBand = smoothstep(zp - uAA * 2.2, zp, abs(ppY)) * covU;
            nearPlateEdge = clamp(max(angEdgeBand * covU, uEdgeBand * covAng), 0.0, 1.0);
          }
        }

        // Far shadow plate: check u-band before atan2/fract.
        let tFar = (b + sd) * invA;
        if (tFar > 0.0 && tFar < tEnd) {
          let ppY = u0OverR + tFar * dir.y;
          let uAA = max(pixAng * tFar * 1.1, 1e-5);
          if (abs(ppY) < zp + uAA) {
            let ppx = tFar * dir.x;
            let ppz = tFar * dir.z - rc;
            let th = skySafeAtan2(ppx, -ppz);
            let sPlate = fract(camSNorm + th * SKY_INV_TWO_PI);
            let fSlot = fract(slotPhase0 - count * sPlate + 0.5) - 0.5;
            let deltaAng = abs(fSlot) * slotAngle;
            let angAA = max(pixAng * (tFar / max(pOverR, 0.05)) * 1.1, 1e-4);
            let covAng = 1.0 - smoothstep(halfLen - angAA, halfLen + angAA, deltaAng);
            let covU = 1.0 - smoothstep(zp - uAA, zp + uAA, abs(ppY));
            farPlateCov = covAng * covU;
            let uEdgeBand = smoothstep(zp - uAA * 2.2, zp, abs(ppY)) * covU;
            farPlateEdge = clamp(uEdgeBand * covAng, 0.0, 1.0);
          }
        }
      }
    }

    if (farPlateCov > 0.0) {
      let farPlateCol = starColH * hf(0.06 + 0.14 * farPlateEdge) + vec3<hf>(0.008, 0.01, 0.014);
      col = mix(col, farPlateCol, hf(farPlateCov));
    }

    var gCore: f32 = 0.0;
    var corona: f32 = 0.0;
    var diamond: f32 = 0.0;
    var ang: f32 = 0.0;
    let needAng = inCone || nearPlateCov > 0.0 || localSunVisible > 1e-5;
    if (needAng) {
      if (inCone) {
        ang = acos(cosStar);
      } else {
        ang = fastAcos(cosStar);
      }
    }
    if (inCone && ang < coneEdge + pixAng * 2.0) {
      if (ang < effAlpha + pixAng * 0.9) {
        let starDiscCov = 1.0 - smoothstep(effAlpha - pixAng * 0.9, effAlpha + pixAng * 0.9, ang);
        if (starDiscCov > 0.0) {
          let rNorm = hf(clamp(ang / effAlpha, 0.0, 1.0));
          let ld = limbDarkening(rNorm);
          let discTint = mix(starColH * vec3<hf>(hf(1.0), hf(0.84), hf(0.68)), vec3<hf>(hf(1.0)), ld * hf(0.55));
          col = mix(col, discTint * (hf(38.0) * ld), hf(starDiscCov));
        }
      }
      gCore = exp(-(ang * ang) * sky.atmosPre3.w) * 1.45;
      let cOff = dir - starAxisDir * cosStar;
      let az = skySafeAtan2(cOff.y, cOff.x);
      let streamers = 0.82 + 0.16 * cos(az * 2.0 - 0.5) + 0.09 * sin(az * 5.0 + 1.1) + 0.05 * cos(az * 9.0 - 0.8);
      let radial = max(ang - effAlpha * 0.92, 0.0);
      let coronaRadial = exp(-radial / (effAlpha * 3.8)) * 0.85 + exp(-radial / (effAlpha * 14.0)) * 0.12;
      corona = coronaRadial * streamers * (0.12 + 0.88 * eclipseAmt) * (1.0 - nearPlateCov * 0.86);
      if (penumbra > 1e-5) {
        diamond = exp(-abs(ang - effAlpha) / (effAlpha * 1.2)) * penumbra * 0.9 * (1.0 - nearPlateCov * 0.72);
      }
    }

    if (nearPlateCov > 0.0) {
      let forwardGlow = hf(0.06) + hf(1.35) * hf(exp(-ang * 9.0));
      let plateBase = vec3<hf>(hf(0.004), hf(0.005), hf(0.008));
      let edgeLight = starColH * (hf(nearPlateEdge) * forwardGlow);
      col = mix(col, plateBase + edgeLight, hf(nearPlateCov));
    }

    if (localSunVisible > 1e-5 || diamond > 0.0 || corona > 0.0) {
      let dayGlare = (gCore + 0.009 / (ang + 0.012)) * localSunVisible;
      glare = starColH * hf(min(dayGlare + diamond, 512.0));
      if (corona > 0.0) {
        glare += mix(starColH, vec3<hf>(hf(0.80), hf(0.90), hf(1.0)), hf(0.48)) * hf(min(corona * 0.45, 512.0));
      }
    }
  } else if (SKY_LIGHT_KIND == 1u) {
    // Scheme B: Orbiting star (frame constants hoisted to uniforms).
    let sDir = sky.starAxis.xyz;
    let cosStar = clamp(dot(dir, sDir), -1.0, 1.0);
    sunCos = cosStar;
    let coneEdge = sky.starInfo.w;
    let glareBase = sky.starAux.z;
    let lowWarm = sky.starAux.w;
    let inCone = cosStar > sky.atmosPre2.w;

    if (inCone || glareBase > 1e-5) {
      var ang: f32;
      if (inCone) {
        ang = acos(cosStar);
      } else {
        ang = fastAcos(cosStar);
      }
      var gCore: f32 = 0.0;
      if (inCone && ang < coneEdge + pixAng * 2.0) {
        let vis = select(1.0, 0.0, hitWall || (hitRing && bandCov > 0.5));
        if (ang < starAlpha + pixAng * 0.9 && vis > 0.0) {
          let starDiscCov = (1.0 - smoothstep(starAlpha - pixAng * 0.9, starAlpha + pixAng * 0.9, ang)) * vis;
          if (starDiscCov > 0.0) {
            let rNorm = hf(clamp(ang / starAlpha, 0.0, 1.0));
            let ld = limbDarkening(rNorm);
            let lowSun = hf(1.0) - smoothstep(hf(0.0), hf(0.28), max(hf(sDir.z), hf(0.0)));
            let horizonTint = mix(starColH, vec3<hf>(hf(1.0), hf(0.46), hf(0.18)), lowSun * hf(0.72));
            let discCol = mix(horizonTint, vec3<hf>(hf(1.0)), ld * hf(0.45)) * (hf(36.0) * ld);
            col = mix(col, discCol, hf(starDiscCov));
          }
        }
        gCore = exp(-(ang * ang) * sky.atmosPre3.w) * 1.8;
      }

      if (glareBase > 1e-5) {
        let glareVis = select(1.0, 0.25, hitWall || hitRing);
        let gAmt = hf(min((gCore + 0.011 / (ang + 0.011)) * glareBase * glareVis, 512.0));
        let gTint = mix(starColH, vec3<hf>(hf(1.0), hf(0.58), hf(0.28)), hf(lowWarm * 0.55));
        glare = gTint * gAmt;
      }
    }
  } else if (SKY_CYL_SOURCES == 0u || (sky.cylLamp.x <= 0.0 && sky.cylWin.x < 2.0)) {
    // Scheme C: Artificial light (frame constants hoisted to uniforms). Skipped for a closed
    // cylinder lit by its own sources (an axial lamp, whose line section 5b draws, or a window
    // source): the scheme's hoop or track sun would be a light that is not there; sunCos and glare
    // keep their zero start.
    let useFrameLight = (sky.localMeta.z >= 0.0) && (frame.light[0].y > 0.0);
    let light1 = select(sky.fallbackLight[1], frame.light[1], useFrameLight);
    let light2 = select(sky.fallbackLight[2], frame.light[2], useFrameLight);
    let light3 = select(sky.fallbackLight[3], frame.light[3], useFrameLight);
    let artRes = evalArtificialSourcePrecomputed(
      dir,
      rc,
      u0OverR,
      camSNorm,
      tEnd,
      surfaceCov,
      pixAng,
      starCol,
      sky.starAxis.xyz,
      sky.starAxis.w,
      sky.starAux.x,
      sky.starInfo.w,
      warmth,
      sky.starAux.z,
      sky.starAux.w,
      light1,
      light2,
      light3,
      vec3<f32>(col),
    );
    col = vec3<hf>(sanitizeSkyF16Rgb(artRes.col, 1024.0));
    glare = vec3<hf>(sanitizeSkyF16Rgb(artRes.glare, 1024.0));
    sunCos = artRes.sunCos;
  }

  // --- 5b. Axial lamp of a closed cylinder: a dark housing at night, a glowing line when lit ---
  if (SKY_CYL_SOURCES != 0u && sky.cylLamp.x > 0.0) {
    let tube = cylLampTube(dir, rc, u0OverR, halfWOverR, tEnd, pixAng);
    if (tube.x > 0.001 || tube.y > 1e-4) {
      let level = cylLampLevel(sky.cylLamp, sky.cylClock);
      let emitTint = mix(CYL_LAMP_RGB, vec3<f32>(1.0, 0.52, 0.18), warmth * 0.5);
      let housing = vec3<f32>(0.014, 0.017, 0.022);
      let lit = emitTint * (35.0 * level);
      let tubeCol = mix(housing, lit, smoothstep(0.01, 0.12, level));
      col = mix(col, vec3<hf>(sanitizeSkyF16Rgb(tubeCol, 1024.0)), hf(tube.x * (1.0 - surfaceCov * 0.18)));
      glare += vec3<hf>(sanitizeSkyF16Rgb(emitTint * (tube.y * level), 1024.0));
    }
  }

  // --- 6. Near flat-slab atmosphere (reuses T1 + CPU-hoisted constants, matches skyNearAtmosphere) ---
  let T1H = hf(T1);
  var finalColH = min(col, vec3<hf>(hf(2048.0)));
  if (SKY_HAS_ATMOS && tau1 > 0.0) {
    let hMix = hf(1.0 - exp(-tau1 * 1.15));
    let pre0Safe = sanitizeSkyF16Rgb(sky.atmosPre0.xyz, 64.0);
    let pre1Safe = select(
      vec3<f32>(0.0),
      clamp(sky.atmosPre1.xyz, vec3<f32>(-64.0), vec3<f32>(64.0)),
      (sky.atmosPre1.xyz >= vec3<f32>(-1e20)) & (sky.atmosPre1.xyz <= vec3<f32>(1e20)),
    );
    let pre0H = vec3<hf>(pre0Safe);
    var skyCol = pre0H + vec3<hf>(pre1Safe) * hMix;

    let sunCosH = hf(sunCos);
    let wScaled = sky.atmosPre1.w;
    if (wScaled > 1e-5) {
      let sqrtT1 = sqrt(T1H);
      let t075 = sqrtT1 * sqrt(sqrtT1); // exact exp(-tau1 * 0.75) in hf (FTZ-safe on [0, 1])
      let sunForward = hf(0.55) + hf(0.45) * max(sunCosH, hf(0.0));
      let wAmt = hf(min(wScaled, 1.0)) * (hf(1.0) - t075) * sunForward;
      skyCol = mix(skyCol, vec3<hf>(hf(1.05), hf(0.46), hf(0.20)), wAmt);
    }

    let rayleigh = hf(0.78) + hf(0.22) * sunCosH * sunCosH;
    var mie: hf = hf(0.0);
    if (sunCos > 0.35) {
      let sc2 = sunCosH * sunCosH;
      mie = hf(0.16) * (sc2 * sc2 * sc2) * hf(1.0 - exp(-tau1 * 1.4));
    }
    let phase = rayleigh + mie;

    let pre2H = vec3<hf>(sanitizeSkyF16Rgb(sky.atmosPre2.xyz, 256.0));
    let pre3H = vec3<hf>(sanitizeSkyF16Rgb(sky.atmosPre3.xyz, 64.0));
    var nearAir = skyCol * (pre2H * phase) + pre3H;
    // High-altitude stratospheric horizon limb clarity (strictly 0 near ground and at night).
    if (airOverR > 1e-6 && eh > airOverR * 0.15 && localSkyLight > 1e-4) {
      let stratFrac = smoothstep(0.15, 0.85, eh / airOverR);
      let dirZH = hf(dir.z);
      let limbBand = smoothstep(hf(-0.04), hf(0.10), dirZH) * (hf(1.0) - smoothstep(hf(0.10), hf(0.36), dirZH));
      let stratLimb =
        mix(pre0H, vec3<hf>(hf(0.52), hf(0.82), hf(1.0)), hf(0.55)) *
        starColH *
        (hf(stratFrac * localSkyLight * 0.34) * limbBand);
      nearAir += stratLimb;
    }
    let nearAirSafe = min(nearAir, vec3<hf>(hf(2048.0)));
    finalColH = finalColH * hf(starVis) + nearAirSafe * (hf(1.0) - T1H);
  } else {
    finalColH = finalColH * hf(starFade);
  }
  finalColH += min(glare, vec3<hf>(hf(2048.0))) * (hf(0.25) + hf(0.75) * T1H);

  return vec4<f32>(skyHdrClamp(vec3<f32>(finalColH)), 1.0);
}
