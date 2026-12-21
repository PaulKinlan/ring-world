// M1.5 Sky Pass fragment/vertex body (`hifi-sky.wgsl`, order `SKY_PASS_ORDER` = 260):
// Draws analytic ring arch + overview + arch's own thin air limb + `archBrightness` art dial,
// rim walls, star disc/plates/glare, and inertial starfield, composited with the Hillaire (2020)
// multi-scattering `SkyViewLUT` (seamlessly matching `apply.wgsl` at the horizon).
// Prepended with FRAME_UNIFORMS_WGSL, SKY_LIGHT_WGSL, SKY_ATMOS_WGSL, SKY_ARTIFICIAL_WGSL,
// SKY_ENDCAP_WGSL, CYLINDER_SOURCES_SKY_WGSL and common.wgsl.

// Pipeline-overridable constants let `HifiSkyPass` specialize away unused lighting schemes
// (notably the Scheme C artificial-source code path), exosphere/outer-hull cylinder branches,
// and masked starfield / galactic-dust layers to lower fragment register pressure on TBDR GPUs.
// Defaults keep raw `HIFI_SKY_SHADER_WGSL` (`fs`) dynamic and valid for every scheme and altitude.
override HSKY_LIGHT_KIND: u32 = 3u;
override HSKY_STAR_MODE: u32 = 2u;
override HSKY_INSIDE_AIR: bool = false;
override HSKY_IS_CAPPED: u32 = 2u;
// Closed-cylinder light sources (`?flags=cylinder-light-sources`, sky/cylinder-sources.ts): 0 = the
// ring's own light scheme, 1 = hero (window strip loop), 2 = laptop (nearest landing patch).
override HSKY_CYL_SOURCES: u32 = 0u;
// Closed-cylinder window-band and full-cylinder-air specializations (`HifiSkyPass`).
override HSKY_HAS_BANDS: bool = false;
override HSKY_FULL_CYL_AIR: bool = false;

const HSKY_PI: f32 = 3.141592653589793;
const HSKY_TWO_PI: f32 = 6.283185307179586;
const HSKY_INV_TWO_PI: f32 = 0.15915494309189535;
const HSKY_GAL_NORMAL: vec3<f32> = vec3<f32>(0.2806180, 0.8418541, 0.4610153);

struct HifiSkyUniforms {
  // x: camSNorm [0, 1), y: eh, z: rc, w: cCyl
  cam: vec4<f32>,
  // x: halfWOverR, y: rOverHalfW, z: u0Norm, w: u0OverR
  band: vec4<f32>,
  // x: wallOverR, y: airOverR, z: cAir, w: verticalTau
  shell: vec4<f32>,
  // xyz: tintRGB, w: inertialAngleRad
  atmos: vec4<f32>,
  // x: overviewWidth, y: overviewHeight, z: overviewMaxMip, w: ringCondition
  overview: vec4<f32>,
  // x: cos(inertialAngle), y: sin(inertialAngle), z: 1/overviewWidth, w: 1/overviewHeight
  rotInv: vec4<f32>,
  // xyz: local sunDirLocal, w: local sunVisible
  localSun: vec4<f32>,
  // x: local skyLight, y: warmth, z: lightKind, w: starAlpha
  localMeta: vec4<f32>,
  // xyz: starAxisDir, w: starDist / sunDist
  starAxis: vec4<f32>,
  // xyz: starCol, w: coneEdge
  starInfo: vec4<f32>,
  // x: effAlpha, y: eclipseAmt / sunUp, z: penumbra / glareBase, w: lowWarm / duskFrac
  starAux: vec4<f32>,
  // x: archBrightness, y: airThicknessM, z: isVacuum, w: conservative atmospheric star-cover [0, 1]
  hifi: vec4<f32>,
  fallback0: vec4<f32>,
  fallback1: vec4<f32>,
  fallback2: vec4<f32>,
  fallback3: vec4<f32>,
  // Packed cylinder light sources (packCylinderSourceUniforms); read only when HSKY_CYL_SOURCES != 0.
  cylWin: vec4<f32>,
  cylLamp: vec4<f32>,
  cylClock: vec4<f32>,
  // Precomputed frame-invariant cylinder source state (packCylinderSourcePrecomputed).
  cylPre0: vec4<f32>,
  cylPre1: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sky: HifiSkyUniforms;
@group(0) @binding(2) var overviewAlbedo: texture_2d<f32>;
@group(0) @binding(3) var overviewHeights: texture_2d<f32>;
@group(0) @binding(4) var overviewSampler: sampler;
@group(0) @binding(5) var skyViewTex: texture_2d<f32>;
@group(0) @binding(6) var lutSampler: sampler;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
  // x: ringR, y: 1/max(ringR, 1.0)
  @location(1) @interpolate(flat, either) ringScale: vec2<f32>,
  // xyz: rayDx, w: dot(rayDx, rayDx)
  @location(2) @interpolate(flat, either) rayDxLen: vec4<f32>,
  // xyz: rayDy, w: dot(rayDy, rayDy)
  @location(3) @interpolate(flat, either) rayDyLen: vec4<f32>,
};

struct HskyStarEval {
  col: fvec3,
  glare: fvec3,
};

fn hskySafeUnproj(p: vec4<f32>) -> vec3<f32> {
  if (abs(p.w) <= 1e-12) {
    return vec3<f32>(0.0, 0.0, 1.0);
  }
  return p.xyz / p.w;
}

fn hskySafeNormalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-12)), len2 > 1e-12);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let p0 = frame.invViewProj * vec4<f32>(0.0, 0.0, 1.0, 1.0);
  let r0 = hskySafeUnproj(p0);
  let px = frame.invViewProj * vec4<f32>(2.0 * frame.viewport.z, 0.0, 1.0, 1.0);
  let py = frame.invViewProj * vec4<f32>(0.0, -2.0 * frame.viewport.w, 1.0, 1.0);
  let rdx = hskySafeUnproj(px) - r0;
  let rdy = hskySafeUnproj(py) - r0;
  let R = frame.ring.x;
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.ray = hskySafeUnproj(nearP);
  out.ringScale = vec2<f32>(R, 1.0 / max(R, 1.0));
  out.rayDxLen = vec4<f32>(rdx, dot(rdx, rdx));
  out.rayDyLen = vec4<f32>(rdy, dot(rdy, rdy));
  return out;
}

fn hskyLightKind() -> u32 {
  if (HSKY_LIGHT_KIND < 3u) {
    return HSKY_LIGHT_KIND;
  }
  return select(select(2u, 1u, sky.localMeta.z < 1.5), 0u, sky.localMeta.z < 0.5);
}

// Specializes surface lighting on HSKY_LIGHT_KIND so orbital/squares pipelines dead-code-eliminate
// unused schemes (notably Scheme C artificial bitmasks) instead of compiling all three into every shader.
fn hskySampleSurfaceLight(sNorm: f32, uNorm: f32) -> LightSampleWgsl {
  if (HSKY_CYL_SOURCES != 0u) {
    let cyl = cylSkySurfaceLightPre(sky.cylWin.x, sky.cylPre0, sky.cylPre1, sNorm);
    return LightSampleWgsl(cyl.sunDirLocal, cyl.sunVisible, cyl.skyLight);
  }
  let useFrame = frame.light[0].y > 0.0;
  let l0 = select(sky.fallback0, frame.light[0], useFrame);
  let l1 = select(sky.fallback1, frame.light[1], useFrame);
  let l2 = select(sky.fallback2, frame.light[2], useFrame);
  if (HSKY_LIGHT_KIND == 1u) {
    let alpha = max(l0.y, 1e-6);
    let psi = HSKY_TWO_PI * sNorm + l1.z;
    let sz = l1.x * cos(psi);
    let sunVisible = smoothstep(-alpha, alpha, sz);
    let tw = smoothstep(l2.x, max(l2.y, l2.x + 1e-6), sz);
    return LightSampleWgsl(
      vec3<f32>(l1.x * sin(psi), l1.y, sz),
      sunVisible,
      l0.w + (1.0 - l0.w) * tw,
    );
  }
  if (HSKY_LIGHT_KIND == 0u) {
    let alpha = max(l0.y, 1e-6);
    let twilightHalf = max(l2.z, 1e-6);
    let f = fract(l1.w - l1.x * sNorm);
    let signedSlot = select(f, f - 1.0, f >= 0.5);
    let delta = signedSlot * l2.x;
    let betaMinus = lightPlateEdgeAngle(delta - l1.z, l1.y);
    let betaPlus = lightPlateEdgeAngle(delta + l1.z, l1.y);
    let sunVisible = clamp(
      1.0 - (smoothstep(-alpha, alpha, betaPlus) - smoothstep(-alpha, alpha, betaMinus)),
      0.0,
      1.0,
    );
    let twVisible = clamp(
      1.0 - (smoothstep(-twilightHalf, twilightHalf, betaPlus) - smoothstep(-twilightHalf, twilightHalf, betaMinus)),
      0.0,
      1.0,
    );
    let uOverR = uNorm * l0.z;
    return LightSampleWgsl(
      normalize(vec3<f32>(0.0, -uOverR, 1.0)),
      sunVisible,
      l0.w + (1.0 - l0.w) * (0.7 * sunVisible + 0.3 * twVisible),
    );
  }
  if (HSKY_LIGHT_KIND == 2u) {
    let l3 = select(sky.fallback3, frame.light[3], useFrame);
    return artificialLightSampleAtVec4(l0, l1, l2, l3, sNorm, uNorm);
  }
  let l3 = select(sky.fallback3, frame.light[3], useFrame);
  return lightSampleAtVec4x4(l0, l1, l2, l3, sNorm, uNorm);
}

fn hskyHash3u(p: vec3<u32>) -> u32 {
  var h = p.x * 374761393u + p.y * 668265263u + p.z * 2147483647u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return h ^ (h >> 16u);
}

// Vectorized 4-corner integer value noise (exact match to 4 scalar hashes).
fn hskyVnoise2(p: vec2<f32>) -> f32 {
  let pf = floor(p);
  let i = vec2<i32>(pf);
  let f = p - pf;
  let u = f * f * (3.0 - 2.0 * f);
  let hx = bitcast<u32>(i.x) * 374761393u;
  let hy = bitcast<u32>(i.y) * 668265263u;
  const VNOISE_Z: u32 =
    (17u + 9137u * 1013904223u) * 2147483647u +
    9137u * 374761393u +
    (9137u * 1664525u) * 668265263u;
  let b00 = hx + hy + VNOISE_Z;
  var h = vec4<u32>(b00, b00 + 374761393u, b00 + 668265263u, b00 + 374761393u + 668265263u);
  h = (h ^ (h >> vec4<u32>(13u))) * 1274126177u;
  h = h ^ (h >> vec4<u32>(16u));
  let vals = vec4<f32>(h) * 2.3283064365386963e-10;
  let rowMix = mix(vals.xz, vals.yw, vec2<f32>(u.x));
  return mix(rowMix.x, rowMix.y, u.y);
}

fn hskyStarLayer(
  dIn: vec3<f32>,
  scale: f32,
  threshold: f32,
  uThreshold: u32,
  pixAng: f32,
  seed: u32,
) -> fvec3 {
  let p = dIn * scale;
  let pf = floor(p);
  let cell = vec3<i32>(pf);
  let baseU =
    bitcast<u32>(cell.x) * 374761393u +
    bitcast<u32>(cell.y) * 668265263u +
    bitcast<u32>(cell.z) * 2147483647u;
  let seedBias = seed * (374761393u + 1664525u * 668265263u + 1013904223u * 2147483647u);
  var h0u = baseU + seedBias;
  h0u = (h0u ^ (h0u >> 13u)) * 1274126177u;
  h0u = h0u ^ (h0u >> 16u);
  // Integer comparison avoids u32->f32 conversion on the 99%+ non-star reject path.
  if (h0u < uThreshold) {
    return fvec3(0.0);
  }
  let h0 = f32(h0u) * 2.3283064365386963e-10;
  var h1 = baseU + seedBias + 13u * (374761393u + 1664525u * 668265263u + 1013904223u * 2147483647u);
  h1 = (h1 ^ (h1 >> 13u)) * 1274126177u;
  h1 = h1 ^ (h1 >> 16u);
  let inv255: f32 = 1.0 / 255.0;
  let j = vec3<f32>(
    f32(h1 & 255u),
    f32((h1 >> 8u) & 255u),
    f32((h1 >> 16u) & 255u),
  ) * (0.6 * inv255) + 0.2;
  let radius = clamp(pixAng * scale * 0.85, 0.08, 0.32);
  let d = (p - pf) - j;
  let d2 = dot(d, d);
  if (d2 >= radius * radius) {
    return fvec3(0.0);
  }
  let core = ff16(1.0 - smoothstep(0.0, radius, sqrt(d2)));
  let mag = ff16((h0 - threshold) / (1.0 - threshold));
  let lum = core * core * (ff16(0.25) + ff16(6.5) * mag * mag * mag);
  let temp = ff16(f32(h1 >> 24u) * inv255);
  let tint = mix(
    mix(fvec3(0.72, 0.84, 1.0), fvec3(1.0, 0.98, 0.94), smoothstep(ff16(0.0), ff16(0.55), temp)),
    fvec3(1.0, 0.78, 0.56),
    smoothstep(ff16(0.55), ff16(1.0), temp),
  );
  return tint * lum;
}

// Smoothly fades procedural star layers and the galactic dust band to zero before either the
// per-pixel sky-luminance early exits or the `HSKY_STAR_MODE` specialization switches
// (`skyCover >= 0.22` for layer 2 + galactic band, `skyCover >= 0.85` for layer 1), ensuring
// continuous transitions with zero popping across twilight, rim boundaries, altitude, and thin air.
fn hskyStarfieldVisible(
  dir: vec3<f32>,
  pixAng: f32,
  starWeight: ff16,
  skyLuma: ff16,
  windowOpen: bool,
) -> fvec3 {
  if (HSKY_STAR_MODE == 0u) {
    return fvec3(0.0);
  }
  let rawCover = ff16(clamp(sky.hifi.w, 0.0, 1.0));
  let skyCover = select(rawCover, min(rawCover, ff16(0.12)), windowOpen);
  let lo1 = select(skyLuma * ff16(0.10), skyLuma * ff16(0.015), windowOpen);
  if (skyCover >= 0.85 || starWeight <= lo1) {
    return fvec3(0.0);
  }
  let dayFade1 = ff16(1.0) - smoothstep(ff16(0.68), ff16(0.85), skyCover);
  let hi1 = max(skyLuma * ff16(0.22), lo1 + ff16(0.001));
  let visFade1 = smoothstep(lo1, hi1, starWeight) * dayFade1;
  let ca = sky.rotInv.x;
  let sa = sky.rotInv.y;
  let dIn = vec3<f32>(ca * dir.x - sa * dir.z, dir.y, sa * dir.x + ca * dir.z);
  var col = hskyStarLayer(dIn, 130.0, 0.992, 0xfdf3b580u, pixAng, 101u) * visFade1;
  if (HSKY_STAR_MODE >= 2u) {
    let nightFade2 = ff16(1.0) - smoothstep(ff16(0.14), ff16(0.22), skyCover);
    if (nightFade2 > ff16(0.0)) {
      let lo2 = skyLuma * ff16(0.24);
      let hi2 = max(skyLuma * ff16(0.42), lo2 + ff16(0.001));
      let visFade2 = smoothstep(lo2, hi2, starWeight) * nightFade2;
      if (visFade2 > ff16(0.0)) {
        col += hskyStarLayer(dIn, 270.0, 0.9955, 0xfed91681u, pixAng, 313u) * (ff16(0.45) * visFade2);
      }
      let galFloor = max(ff16(0.001), skyLuma * ff16(0.015));
      let galFade = smoothstep(galFloor, galFloor * ff16(2.0), starWeight * ff16(0.035)) * nightFade2;
      if (galFade > ff16(0.0)) {
        let galLat = ff16(abs(dot(dIn, HSKY_GAL_NORMAL)));
        if (galLat < ff16(0.52)) {
          let band = exp(-galLat * galLat * ff16(24.0));
          let dust = ff16(hskyVnoise2(vec2<f32>(hifiFastAtan2(dIn.z, dIn.x) * 3.5, dIn.y * 5.0)));
          col += fvec3(0.012, 0.015, 0.024) * (band * (ff16(0.55) + ff16(0.9) * dust) * galFade);
        }
      }
    }
  }
  return col;
}

fn hskyLimbDarkening(rNorm: ff16) -> ff16 {
  let mu = sqrt(max(ff16(1.0) - rNorm * rNorm, ff16(0.0)));
  let om = ff16(1.0) - mu;
  return max(ff16(0.18), ff16(1.0) - ff16(0.45) * om - ff16(0.20) * om * om);
}

// Fast far-shell scattering using exp2 (`log2(e) = 1.44269504`) and f16 color math.
fn hskyFarAtmos(tau2: f32, farLit: f32) -> fvec4 {
  let t = max(tau2, 0.0);
  let t2 = exp2(-t * 1.44269504);
  if (farLit <= 0.0) {
    return fvec4(fvec3(0.0), hifiToF16Trans(t2));
  }
  let limbMix = 1.0 - exp2(-t * 0.93775178);
  let tint = hifiToF16Rgb(sky.atmos.xyz);
  let star = hifiToF16HueRgb(sky.starInfo.xyz, 16000.0);
  let baseLimb = tint * fvec3(0.72, 0.86, 1.0);
  let limbCol = mix(baseLimb, fvec3(0.42, 0.62, 0.96), ff16(limbMix));
  let scatter = ff16(farLit * 0.22 * (1.0 - t2));
  return fvec4(limbCol * star * scatter, hifiToF16Trans(t2));
}

// Arch's own thin air limb & far-shell scattering (docs/tasks/render-atmosphere-hifi.md).
fn hskyArchOwnAir(
  cosView: f32,
  surfaceLit: ff16,
  tau2: f32,
  shadedIn: fvec3,
) -> fvec3 {
  let tintRGB = hifiToF16Rgb(sky.atmos.xyz);
  let starCol = hifiToF16HueRgb(sky.starInfo.xyz, 16000.0);
  let archAirDepth = ff16(1.0 - exp2(-0.50494326 / max(cosView, 0.02)));
  let archLimbCol = mix(tintRGB * fvec3(0.45, 0.72, 1.0), fvec3(0.55, 0.78, 1.0), ff16(0.4));
  let limbAdd = archLimbCol * starCol * (archAirDepth * surfaceLit * ff16(0.22));
  var col = shadedIn * (ff16(1.0) - ff16(0.42) * archAirDepth) + limbAdd;
  if (tau2 > 0.0) {
    let farAtmos = hskyFarAtmos(tau2, f32(surfaceLit));
    col = col * farAtmos.a + farAtmos.rgb;
  }
  return hifiToF16Rgb(vec3<f32>(col) * max(sky.hifi.x, 0.0));
}

fn hskyShadeEndCap(
  dir: vec3<f32>,
  rc: f32,
  tCap: f32,
  capRq: f32,
  capSideSign: f32,
  capOuter: bool,
  pixAng: f32,
  isVacuum: bool,
  tau2: f32,
) -> fvec3 {
  let wqx = tCap * dir.x;
  let wqz = tCap * dir.z - rc;
  let r2 = wqx * wqx + wqz * wqz;
  let nearCenter = r2 <= 1e-12;
  let invR = inverseSqrt(max(r2, 1e-12));
  let cp = select(-wqz * invR, 1.0, nearCenter);
  let sp = select(wqx * invR, 0.0, nearCenter);
  var capLight: LightSampleWgsl;
  if (HSKY_CYL_SOURCES != 0u && (sky.cylWin.x < 2.0 || sky.cylPre0.y <= 0.0)) {
    let cyl = cylSkySurfaceLightPre(sky.cylWin.x, sky.cylPre0, sky.cylPre1, 0.0);
    capLight = LightSampleWgsl(cyl.sunDirLocal, cyl.sunVisible, cyl.skyLight);
  } else {
    let capPhi = hifiFastAtan2(wqx, -wqz);
    let capSNorm = fract(sky.cam.x + capPhi * HSKY_INV_TWO_PI);
    capLight = hskySampleSurfaceLight(capSNorm, capSideSign);
  }
  var shaded = hifiToF16Rgb(shadeOneillEndCapTrig(
    capRq,
    cp,
    sp,
    capSideSign,
    capOuter,
    tCap,
    pixAng,
    capLight.sunVisible,
    capLight.skyLight,
    capLight.sunDirLocal,
    sky.localSun.xyz,
    sky.starInfo.xyz,
    sky.atmos.xyz,
  ));
  if (!capOuter && !isVacuum && tau2 > 0.0) {
    let farAtmos = hskyFarAtmos(tau2, capLight.sunVisible);
    shaded = shaded * farAtmos.a + farAtmos.rgb;
  }
  return shaded;
}

fn hskyShadeWall(
  dir: vec3<f32>,
  rc: f32,
  tWall: f32,
  wallHOverR: f32,
  wallSideSign: f32,
  isVacuum: bool,
  tau2: f32,
) -> fvec3 {
  let wqx = tWall * dir.x;
  let wqz = tWall * dir.z - rc;
  let wallPhi = hifiFastAtan2(wqx, -wqz);
  let airOverR = sky.shell.y;
  let wallHNorm = clamp(wallHOverR / max(sky.shell.x, 1e-12), 0.0, 1.0);
  let tintRGB = hifiToF16Rgb(sky.atmos.xyz);
  let starCol = hifiToF16HueRgb(sky.starInfo.xyz, 16000.0);
  let wallSNorm = fract(sky.cam.x + wallPhi * HSKY_INV_TWO_PI);
  let wallLight = hskySampleSurfaceLight(wallSNorm, wallSideSign);
  let surfaceLit = wallLight.sunVisible;
  let sTex = wallSNorm * max(sky.overview.x * 0.25, 32.0);
  let strata = ff16(0.5 + 0.5 * hskyVnoise2(vec2<f32>(sTex, wallHNorm * 16.0)));
  var inAirFrac: ff16 = ff16(0.0);
  if (airOverR > 1e-12) {
    inAirFrac = ff16(1.0 - smoothstep(airOverR * 0.65, airOverR * 1.45, wallHOverR));
  }
  let baseRock = mix(fvec3(0.06, 0.065, 0.075), fvec3(0.11, 0.115, 0.125), strata);
  let vacuumWall = mix(fvec3(0.025, 0.03, 0.045), fvec3(0.05, 0.058, 0.078), strata);
  let rock = mix(vacuumWall, baseRock, inAirFrac);
  let wallNdotL = ff16(max(0.15, 0.35 + 0.65 * (-wallSideSign * wallLight.sunDirLocal.y + 0.35 * wallLight.sunDirLocal.z)));
  let wallDiffuse = starCol * (ff16(wallLight.sunVisible) * wallNdotL * ff16(0.32) + ff16(wallLight.skyLight) * ff16(0.12) * inAirFrac);
  let ambient = tintRGB * fvec3(0.014, 0.02, 0.034) * inAirFrac + fvec3(0.004, 0.006, 0.01);
  var shaded = rock * (wallDiffuse + ambient);
  if (!isVacuum && tau2 > 0.0) {
    let farAtmos = skyFarAtmosphere(tau2, sky.atmos.xyz, sky.starInfo.xyz, surfaceLit);
    shaded = shaded * hifiToF16Trans(farAtmos.transmittance) + hifiToF16Rgb(farAtmos.inScatter);
  }
  return shaded;
}

fn hskyShadeInnerArch(
  dir: vec3<f32>,
  pixAng: f32,
  tRing: f32,
  ringUNorm: f32,
  isVacuum: bool,
  tau2: f32,
  qx: f32,
  qz: f32,
  sNorm: f32,
) -> fvec3 {
  let uSample = clamp(ringUNorm, -1.0, 1.0);
  let uv = vec2<f32>(sNorm, uSample * 0.5 + 0.5);
  let duTex = tRing * pixAng * sky.band.y * 0.5 * sky.overview.y;
  let dsTex = max(tRing * pixAng * HSKY_INV_TWO_PI, 1e-6) * sky.overview.x;
  let lod = clamp(log2(max(max(dsTex, duTex), 1.0)), 0.0, max(sky.overview.z, 0.0));
  let ov = fvec4(textureSampleLevel(overviewAlbedo, overviewSampler, uv, lod));
  let albedo = ov.rgb;
  let waterMask = ov.a;
  let farArchMix = ff16(smoothstep(0.05, 0.25, tRing));

  let cylN = hskySafeNormalize(vec3<f32>(-qx, 0.0, -qz), vec3<f32>(0.0, 0.0, 1.0));
  let ndvRaw = dot(cylN, -dir);
  let archViewCos = max(0.02, ndvRaw);

  let hitLight = hskySampleSurfaceLight(sNorm, uSample);
  let sL = hitLight.sunDirLocal;
  let ndl = ff16(max(sL.z, 0.0));
  let sunVis = ff16(hitLight.sunVisible);
  let ambFloor = mix(ff16(0.18), ff16(0.06), farArchMix);
  let diffuseTerm = sunVis * (ambFloor + (ff16(1.0) - ambFloor) * ndl);
  let sunScale = mix(ff16(1.15), ff16(2.55), farArchMix);
  let starCol = hifiToF16HueRgb(sky.starInfo.xyz, 16000.0);
  let tintRGB = hifiToF16Rgb(sky.atmos.xyz);
  let skyBounce = ff16(hitLight.skyLight) * mix(ff16(0.16), ff16(0.07), farArchMix) * mix(fvec3(0.55, 0.72, 1.0), tintRGB, ff16(0.5));
  let nightFill = fvec3(0.008, 0.011, 0.018);

  // Keep 72nd-power water sun glint in f32 so steep specular highlights have 0 gt1e3 diffs.
  var spec: f32 = 0.0;
  if (waterMask > ff16(0.001) && sunVis > ff16(0.001) && sL.z > 0.0) {
    let sunCam = hskySafeNormalize(
      vec3<f32>(-qz * sL.x - qx * sL.z, sL.y, qx * sL.x - qz * sL.z),
      vec3<f32>(0.0, 0.0, 1.0),
    );
    let halfVec = hskySafeNormalize(sunCam - dir, vec3<f32>(0.0));
    let ndv = max(ndvRaw, 0.0);
    let ndh = max(dot(cylN, halfVec), 0.0);
    let omv = 1.0 - ndv;
    let omv2 = omv * omv;
    let fresnel = 0.02 + 0.98 * (omv2 * omv2 * omv);
    let h2 = ndh * ndh;
    let h4 = h2 * h2;
    let h8 = h4 * h4;
    let h16 = h8 * h8;
    let h32 = h16 * h16;
    let h64 = h32 * h32;
    spec = f32(waterMask) * hitLight.sunVisible * sL.z * (0.05 + 0.95 * fresnel) * (h64 * h8 * 1.8 + h8 * h2 * 0.14);
  }

  let diffCol = albedo * (starCol * (fvec3(diffuseTerm * sunScale) + skyBounce) + nightFill);
  let surfaceCol = select(diffCol, hifiToF16Rgb(vec3<f32>(diffCol) + sky.starInfo.xyz * spec), spec > 0.0);
  if (isVacuum) {
    return hifiToF16Rgb(vec3<f32>(surfaceCol) * max(sky.hifi.x, 0.0));
  }
  let surfaceLit = sunVis * (ff16(0.35) + ff16(0.65) * ndl);
  return hskyArchOwnAir(archViewCos, surfaceLit, tau2, surfaceCol);
}

fn hskyFastAcos(x: f32) -> f32 {
  let ax = abs(x);
  var r = (((-0.0187293 * ax + 0.0742610) * ax - 0.2121144) * ax + 1.5707288) * sqrt(max(1.0 - ax, 0.0));
  if (x < 0.0) {
    r = HSKY_PI - r;
  }
  return r;
}

fn hskyEvalStar(
  dir: vec3<f32>,
  tEnd: f32,
  surfaceCov: f32,
  hitWall: bool,
  wallCov: f32,
  hitRing: bool,
  bandCov: f32,
  pixAng: f32,
  colIn: fvec3,
) -> HskyStarEval {
  var col = colIn;
  var glare = fvec3(0.0);
  let starColF32 = sky.starInfo.xyz;
  let starCol = hifiToF16HueRgb(starColF32, 16000.0);
  let kind = hskyLightKind();

  if (kind == 0u) {
    let localSunVisible = sky.localSun.w;
    let eclipseAmt = sky.starAux.y;
    let cosStar = clamp(dot(dir, sky.starAxis.xyz), -1.0, 1.0);
    let effAlpha = max(sky.starAux.x, 1e-5);
    // Conservative cosine bound (1 - 0.5 * theta^2 <= cos(theta) for theta in [0, pi]):
    // any ray with cosStar <= farCos is guaranteed to satisfy ang >= min(48 * effAlpha, pi),
    // fixing effAlpha <= 0.004 miss on default `great` (0.0047 rad) and avoiding eager acos().
    let farTheta = min(effAlpha * 48.0, HSKY_PI);
    let farCos = 1.0 - 0.5 * farTheta * farTheta;
    if (localSunVisible <= 0.0 && eclipseAmt <= 0.0 && cosStar <= farCos) {
      return HskyStarEval(col, fvec3(0.0));
    }
    var gCore: f32 = 0.0;
    var corona: f32 = 0.0;
    var ang: f32;
    if (cosStar <= min(0.985, farCos)) {
      ang = hskyFastAcos(cosStar);
    } else {
      if (cosStar > 0.99) {
        ang = acos(cosStar);
      } else {
        ang = hskyFastAcos(cosStar);
      }
      if (ang < effAlpha * 18.0) {
        gCore = exp(-(ang * ang) / (effAlpha * effAlpha * 24.0)) * 1.45;
      }
      if (ang < effAlpha * 1.4 && !(hitWall && wallCov > 0.5) && !(hitRing && bandCov > 0.5)) {
        let discCov = 1.0 - smoothstep(effAlpha - pixAng * 0.9, effAlpha + pixAng * 0.9, ang);
        if (discCov > 0.0) {
          let ld = hskyLimbDarkening(ff16(clamp(ang / effAlpha, 0.0, 1.0)));
          let discCol = hifiToF16HueRgb(starColF32 * (38.0 * f32(ld) * localSunVisible), HIFI_F16_MAX);
          col = mix(col, discCol, ff16(discCov));
        }
      }
      if (ang < effAlpha * 48.0) {
        corona = exp(-max(ang - effAlpha, 0.0) / (effAlpha * 4.0));
      }
    }
    let dayGlare = (gCore + 0.009 / (ang + 0.012)) * localSunVisible;
    glare = starCol * ff16(min(dayGlare + corona * (0.12 + 0.88 * eclipseAmt) * 0.35, 4.0));
  } else if (kind == 1u) {
    let sDir = sky.starAxis.xyz;
    let cosStar = clamp(dot(dir, sDir), -1.0, 1.0);
    let starAlpha = max(sky.localMeta.w, 1e-5);
    let glareBase = sky.starAux.z;
    if (glareBase <= 0.0 && cosStar <= cos(min(starAlpha + 0.02, HSKY_PI))) {
      return HskyStarEval(col, fvec3(0.0));
    }
    let lowWarm = sky.starAux.w;
    var gAmt: f32;
    if (cosStar <= 0.985 && starAlpha <= 0.008) {
      let angFar = hskyFastAcos(cosStar);
      gAmt = (0.011 / (angFar + 0.011)) * glareBase * select(1.0, 0.25, hitWall || hitRing);
    } else {
      var ang: f32;
      if (cosStar > 0.99) {
        ang = acos(cosStar);
      } else {
        ang = hskyFastAcos(cosStar);
      }
      let vis = select(1.0, 0.0, hitWall || (hitRing && bandCov > 0.5));
      if (ang < starAlpha + pixAng * 0.9 && vis > 0.0) {
        let discCov = (1.0 - smoothstep(starAlpha - pixAng * 0.9, starAlpha + pixAng * 0.9, ang)) * vis;
        if (discCov > 0.0) {
          let ld = hskyLimbDarkening(ff16(clamp(ang / starAlpha, 0.0, 1.0)));
          let lowSun = 1.0 - smoothstep(0.0, 0.28, max(sDir.z, 0.0));
          let horizonTint = mix(starColF32, vec3<f32>(1.0, 0.46, 0.18), lowSun * 0.72);
          let discCol = hifiToF16HueRgb(mix(horizonTint, vec3<f32>(1.0), f32(ld) * 0.45) * (36.0 * f32(ld)), HIFI_F16_MAX);
          col = mix(col, discCol, ff16(discCov));
        }
      }
      var gCore: f32 = 0.0;
      if (ang < starAlpha * 18.0) {
        gCore = exp(-(ang * ang) / (starAlpha * starAlpha * 28.0)) * 1.8;
      }
      gAmt = (gCore + 0.011 / (ang + 0.011)) * glareBase * select(1.0, 0.25, hitWall || hitRing);
    }
    glare = mix(starCol, fvec3(1.0, 0.58, 0.28), ff16(lowWarm * 0.55)) * ff16(min(gAmt, 4.0));
  } else if (HSKY_CYL_SOURCES == 0u || (sky.cylLamp.x <= 0.0 && sky.cylWin.x < 2.0)) {
    // Scheme C's own source (hoop or track sun). Skipped for a closed cylinder lit by its own
    // sources (an axial lamp, whose line is drawn after this, or a window source), where it would be
    // a light that is not there; col and glare keep their values.
    let useFrameLight = frame.light[0].y > 0.0;
    let l1 = select(sky.fallback1, frame.light[1], useFrameLight);
    let l2 = select(sky.fallback2, frame.light[2], useFrameLight);
    let l3 = select(sky.fallback3, frame.light[3], useFrameLight);
    let artRes = evalArtificialSourcePrecomputed(
      dir, sky.cam.z, sky.band.w, sky.cam.x, tEnd, surfaceCov, pixAng, starColF32,
      sky.starAxis.xyz, sky.starAxis.w, sky.starAux.x, sky.starInfo.w,
      sky.localMeta.y, sky.starAux.z, sky.starAux.w, l1, l2, l3, vec3<f32>(col),
    );
    col = hifiToF16Rgb(artRes.col);
    glare = hifiToF16Rgb(artRes.glare);
  }

  return HskyStarEval(col, glare);
}

fn hskySampleNearAtmos(dir: vec3<f32>, tSlabNear: f32, camHM: f32, ringR: f32) -> fvec4 {
  let rawSv = hifiSampleSkyView(skyViewTex, lutSampler, dir);
  let svRgb = hifiToF16Rgb(rawSv.rgb);
  let svA = hifiToF16Trans(rawSv.a);
  let fullDist = hifiLutSlabDist(camHM, dir.z, sky.hifi.y);
  let actualDist = tSlabNear * ringR;
  if (fullDist > 1.0 && actualDist < fullDist * 0.995) {
    let frac = clamp(actualDist / fullDist, 0.0, 1.0);
    let svAF32 = f32(svA);
    let svT = exp2(frac * log2(max(svAF32, 1e-4)));
    let svLScale = clamp(select(frac, (1.0 - svT) / max(1.0 - svAF32, 1e-5), svAF32 < 0.99), 0.0, 1.0);
    return fvec4(svRgb * ff16(svLScale), ff16(clamp(svT, 0.0, 1.0)));
  }
  return fvec4(svRgb, svA);
}

fn hskyFsGeneral(dir: vec3<f32>, pixAng: f32, ringScale: vec2<f32>) -> vec4<f32> {
  let eh = sky.cam.y;
  let rc = sky.cam.z;
  let cCyl = sky.cam.w;
  let halfWOverR = sky.band.x;
  let rOverHalfW = sky.band.y;
  let u0Norm = sky.band.z;
  let wallOverR = sky.shell.x;
  let airOverR = sky.shell.y;
  let cAir = sky.shell.z;
  let verticalTau = sky.shell.w;
  let isVacuum = select(sky.hifi.z > 0.5, false, HSKY_INSIDE_AIR);

  let isCapped = select(wallOverR < -0.5, HSKY_IS_CAPPED == 1u, HSKY_IS_CAPPED < 2u);
  let bandPairs = select(0.0, floor(max(-wallOverR - 1.0 + 0.5, 0.0)), isCapped);

  // --- 1. Analytic ray-cylinder intersection (with early interior end-cap accept) ---
  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;

  var tRing: f32 = 1e20;
  var hitOuter = false;
  var bandCov: f32 = 0.0;
  var ringUNorm: f32 = 0.0;

  var tWall: f32 = 1e20;
  var hitWall = false;
  var wallCov: f32 = 0.0;
  var wallHOverR: f32 = 0.0;
  var wallSideSign: f32 = 1.0;
  var capOuter = false;
  var capRq: f32 = 1.0;
  var tWallPlane: f32 = 1e20;
  var wallOutSign: f32 = 1.0;
  var hasWallPlane = false;
  var interiorCapDone = false;

  if (abs(dir.y) > 1e-9) {
    wallOutSign = select(-1.0, 1.0, dir.y > 0.0);
    let tp = ((wallOutSign - u0Norm) * halfWOverR) / dir.y;
    if (tp > 0.0) {
      tWallPlane = tp;
      hasWallPlane = true;
      if (HSKY_INSIDE_AIR && isCapped && abs(u0Norm) <= 1.0) {
        let capAA = max(tp * pixAng * 0.75, 1e-4);
        let wallNum = cCyl + tp * (2.0 * b - a * tp);
        if (wallNum >= 2.0 * capAA) {
          let wqx = tp * dir.x;
          let wqz = tp * dir.z - rc;
          let rq = sqrt(max(wqx * wqx + wqz * wqz, 0.0));
          tWall = tp;
          hitWall = true;
          wallCov = 1.0;
          wallHOverR = clamp(1.0 - rq, 0.0, 1.0);
          wallSideSign = wallOutSign;
          capOuter = false;
          capRq = clamp(rq, 0.0, 1.0);
          interiorCapDone = true;
        }
      }
    }
  }

  if (!interiorCapDone) {
    let disc = b * b + a * cCyl;
    if (HSKY_INSIDE_AIR) {
      if (a > 1e-12) {
        let sq = sqrt(max(disc, 0.0));
        let t = select(cCyl / max(sq - b, 1e-30), (b + sq) / max(a, 1e-12), b >= 0.0);
        let uN = u0Norm + t * dir.y * rOverHalfW;
        let duFoot = max(t * pixAng * rOverHalfW, 1e-6);
        let cov = clamp((min(1.0, uN + 0.5 * duFoot) - max(-1.0, uN - 0.5 * duFoot)) / duFoot, 0.0, 1.0);
        if (cov > 0.0) {
          tRing = t;
          bandCov = cov;
          ringUNorm = uN;
        }
      }
    } else if (cCyl > 0.0 && a > 1e-12) {
      let sq = sqrt(max(disc, 0.0));
      let t = select(cCyl / max(sq - b, 1e-30), (b + sq) / max(a, 1e-12), b >= 0.0);
      let uN = u0Norm + t * dir.y * rOverHalfW;
      let duFoot = max(t * pixAng * rOverHalfW, 1e-6);
      let cov = clamp((min(1.0, uN + 0.5 * duFoot) - max(-1.0, uN - 0.5 * duFoot)) / duFoot, 0.0, 1.0);
      if (cov > 0.0) {
        tRing = t;
        bandCov = cov;
        ringUNorm = uN;
      }
    } else if (cCyl == 0.0) {
      if (b > 0.0 && a > 1e-12) {
        let t = (2.0 * b) / a;
        let uN = u0Norm + t * dir.y * rOverHalfW;
        let duFoot = max(t * pixAng * rOverHalfW, 1e-6);
        let cov = clamp((min(1.0, uN + 0.5 * duFoot) - max(-1.0, uN - 0.5 * duFoot)) / duFoot, 0.0, 1.0);
        if (cov > 0.0) {
          tRing = t;
          bandCov = cov;
          ringUNorm = uN;
        }
      } else if (eh == 0.0 && dir.z < 0.0 && abs(u0Norm) <= 1.0) {
        tRing = 0.0;
        bandCov = 1.0;
        ringUNorm = u0Norm;
      }
    } else if (a > 1e-12 && b > 0.0 && disc >= 0.0) {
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
        let tFar = (b + sq) / a;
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

    // --- 2. Analytic rim walls (ends === 'rim') or closed end-cap rim AA (ends === 'caps', #2219) ---
    if (hasWallPlane) {
      let tp = tWallPlane;
      if (isCapped) {
        if (abs(u0Norm) <= 1.0 && tp < tRing) {
          let capAA = max(tp * pixAng * 0.75, 1e-4);
          let wallNum = cCyl + tp * (2.0 * b - a * tp);
          if (wallNum >= -2.0 * capAA) {
            let wqx = tp * dir.x;
            let wqz = tp * dir.z - rc;
            let rq = sqrt(max(wqx * wqx + wqz * wqz, 0.0));
            if (rq <= 1.0 + capAA) {
              let cov = 1.0 - smoothstep(1.0 - capAA, 1.0 + capAA, rq);
              if (cov > 0.0) {
                tWall = tp;
                hitWall = true;
                wallCov = cov;
                wallHOverR = clamp(1.0 - rq, 0.0, 1.0);
                wallSideSign = wallOutSign;
                capOuter = false;
                capRq = clamp(rq, 0.0, 1.0);
              }
            }
          }
        }
      } else if (wallOverR > 0.0 && abs(u0Norm) <= 1.0 && tp < tRing) {
        // Exact algebraic pre-reject before sqrt: since wallH = wallNum / (1 + rq) and
        // wallH >= 0 implies rq <= 1 (so 1 <= 1 + rq <= 2), any ray with wallNum < 0 or
        // wallNum > 2 * (wallOverR + wallAA) cannot intersect the rim wall.
        let wallAA = max(tp * pixAng * 0.75, wallOverR * 1e-4);
        let wallNum = cCyl + tp * (2.0 * b - a * tp);
        if (wallNum >= 0.0 && wallNum <= 2.0 * (wallOverR + wallAA)) {
          let wqx = tp * dir.x;
          let wqz = tp * dir.z - rc;
          let rq = sqrt(wqx * wqx + wqz * wqz);
          let wallH = wallNum / (1.0 + rq);
          if (wallH <= wallOverR + wallAA) {
            let cov = 1.0 - smoothstep(wallOverR - wallAA, wallOverR + wallAA, wallH);
            if (cov > 0.0) {
              tWall = tp;
              hitWall = true;
              wallCov = cov;
              wallHOverR = wallH;
              wallSideSign = wallOutSign;
            }
          }
        }
      }
    }
    if (isCapped && !HSKY_INSIDE_AIR && abs(u0Norm) > 1.0 && abs(dir.y) > 1e-9) {
      for (var si: i32 = 0; si < 2; si = si + 1) {
        let sideSign = select(1.0, -1.0, si == 0);
        let tw = ((sideSign - u0Norm) * halfWOverR) / dir.y;
        if (tw > 0.0 && tw < tWall && tw < tRing) {
          let capAA = max(tw * pixAng * 0.75, 1e-4);
          let wallNum = cCyl + tw * (2.0 * b - a * tw);
          if (wallNum >= -2.0 * capAA) {
            let wqx = tw * dir.x;
            let wqz = tw * dir.z - rc;
            let rq = sqrt(max(wqx * wqx + wqz * wqz, 0.0));
            if (rq <= 1.0 + capAA) {
              let cov = 1.0 - smoothstep(1.0 - capAA, 1.0 + capAA, rq);
              if (cov > 0.0) {
                tWall = tw;
                hitWall = true;
                wallCov = cov;
                wallHOverR = clamp(1.0 - rq, 0.0, 1.0);
                wallSideSign = sideSign;
                capOuter = true;
                capRq = clamp(rq, 0.0, 1.0);
              }
            }
          }
        }
      }
    }
  }
  let hitRing = bandCov > 0.0;

  let tEnd = select(select(1e20, tRing, hitRing), tWall, hitWall && wallCov > 0.5);
  let hitInnerOrWall = (hitWall && wallCov > 0.5 && !capOuter) || (hitRing && !hitOuter);

  let safeRingR = max(ringScale.x, 1.0);
  let invSafeRingR = ringScale.y;
  let camHM = eh * safeRingR;
  let invSafeAirOverR = 1.0 / max(airOverR, 1e-12);

  // --- 3. Near/far slab airmasses ---
  var m1: f32 = 0.0;
  var m2: f32 = 0.0;
  var tSlabNear: f32 = 0.0;
  var nearFullExit = false;
  if (HSKY_FULL_CYL_AIR) {
    tSlabNear = min(tEnd, tWallPlane);
    if (hitInnerOrWall) {
      let tHigh = select(0.0, b / max(a, 1e-12), b > 0.0 && a > 1e-12);
      let tNear = hifiNearCoveredDist(camHM, dir.z, sky.hifi.y) * invSafeRingR;
      m2 = max(0.0, tEnd - max(tHigh, tNear)) * invSafeAirOverR;
    }
    m1 = max(tSlabNear, 0.0) * invSafeAirOverR;
  } else if (HSKY_INSIDE_AIR || airOverR > 0.0) {
    let discAir = b * b - a * cAir;
    if (HSKY_INSIDE_AIR || (eh >= 0.0 && eh < airOverR && abs(u0Norm) <= 1.0)) {
      if (b <= 0.0 || discAir <= 0.0 || a <= 1e-12) {
        tSlabNear = min(tEnd, tWallPlane);
        if (hitInnerOrWall) {
          let tHigh = select(0.0, b / max(a, 1e-12), b > 0.0 && a > 1e-12);
          let tNear = hifiNearCoveredDist(camHM, dir.z, sky.hifi.y) * invSafeRingR;
          m2 = max(0.0, tEnd - max(tHigh, tNear)) * invSafeAirOverR;
        }
      } else {
        let sd = sqrt(discAir);
        let tExit = cAir / max(b + sd, 1e-30);
        let tLim = min(tEnd, tWallPlane);
        tSlabNear = min(tExit, tLim);
        nearFullExit =
          tLim >= tExit &&
          airOverR < 1e-4 &&
          dir.z * HIFI_HORIZON_CAP_M > (sky.hifi.y - camHM);
        if (hitInnerOrWall && tEnd > (b + sd) / a) {
          let hHit = select(0.0, wallHOverR, hitWall && wallCov > 0.5);
          let farRemFrac = max(0.0, 1.0 - hHit * invSafeAirOverR);
          let sqHit = sqrt(max(b * b + a * (cCyl - hHit * (2.0 - hHit)), 0.0));
          m2 = (farRemFrac * (2.0 - airOverR - hHit)) / max(sqHit + sd, 1e-12);
        }
      }
      m1 = max(tSlabNear, 0.0) * invSafeAirOverR;
    } else if (hitInnerOrWall && a > 1e-12 && discAir >= 0.0) {
      let sd = sqrt(discAir);
      if (cAir <= 0.0 || b > 0.0) {
        let hHit = select(0.0, wallHOverR, hitWall && wallCov > 0.5);
        let farRemFrac = max(0.0, 1.0 - hHit * invSafeAirOverR);
        let sqHit = sqrt(max(b * b + a * (cCyl - hHit * (2.0 - hHit)), 0.0));
        m2 = (farRemFrac * (2.0 - airOverR - hHit)) / max(sqHit + sd, 1e-12);
      }
    }
  }
  let tau1 = max(m1, 0.0) * verticalTau;
  let tau2 = max(m2, 0.0) * verticalTau;
  let hasNear = select(!isVacuum && tau1 > 0.0 && eh < airOverR && abs(u0Norm) <= 1.0, tSlabNear > 0.0, HSKY_INSIDE_AIR);

  var sv = fvec4(ff16(0.0), ff16(0.0), ff16(0.0), ff16(1.0));
  if (hasNear) {
    if (nearFullExit) {
      let rawSv = hifiSampleSkyView(skyViewTex, lutSampler, dir);
      sv = fvec4(hifiToF16Rgb(rawSv.rgb), hifiToF16Trans(rawSv.a));
    } else {
      sv = hskySampleNearAtmos(dir, tSlabNear, camHM, safeRingR);
    }
  }

  var surfaceCov = select(select(0.0, bandCov, hitRing), wallCov, hitWall);
  // Shade surfaces before starfield so surface VGPRs expire cleanly before stars execute,
  // matching mix(stars, shaded, surfaceCov) = shaded * surfaceCov + stars * (1 - surfaceCov).
  var colH = fvec3(0.0);
  if (surfaceCov > 0.0) {
    var shaded: fvec3;
    if (hitWall) {
      if (isCapped) {
        shaded = hskyShadeEndCap(dir, rc, tWall, capRq, wallSideSign, capOuter, pixAng, isVacuum, tau2);
      } else {
        shaded = hskyShadeWall(dir, rc, tWall, wallHOverR, wallSideSign, isVacuum, tau2);
      }
    } else if (!HSKY_INSIDE_AIR && hitOuter) {
      let qx = tRing * dir.x;
      let qz = tRing * dir.z - rc;
      let outerN = hskySafeNormalize(vec3<f32>(qx, 0.0, qz), vec3<f32>(0.0, 0.0, -1.0));
      let ndl = ff16(max(dot(outerN, sky.localSun.xyz), 0.0));
      let outerStar = hifiToF16HueRgb(sky.starInfo.xyz, 16000.0);
      shaded = fvec3(0.11, 0.12, 0.14) * (outerStar * (ff16(0.04) + ff16(0.55) * ndl) + fvec3(0.008, 0.01, 0.015));
    } else {
      let qx = tRing * dir.x;
      let qz = tRing * dir.z - rc;
      let phi = hifiFastAtan2(qx, -qz);
      let sNorm = fract(sky.cam.x + phi * HSKY_INV_TWO_PI);
      if ((HSKY_IS_CAPPED == 2u || HSKY_HAS_BANDS) && isCapped && bandPairs >= 0.5) {
        let scaled = fract(sNorm) * bandPairs;
        let phase = fract(scaled);
        if (fract(fract(sNorm) * bandPairs) < 0.5) {
          let landCol = hskyShadeInnerArch(dir, pixAng, tRing, ringUNorm, isVacuum, tau2, qx, qz, sNorm);
          shaded = hifiToF16Rgb(evalOneillLandBand(
            tRing,
            phase,
            bandPairs,
            pixAng,
            sky.localMeta.x,
            sky.starInfo.xyz,
            vec3<f32>(landCol),
            HSKY_CYL_SOURCES != 0u && sky.cylWin.x >= 2.0,
          ));
          surfaceCov = bandCov;
        } else {
          let winSourcesLit = HSKY_CYL_SOURCES != 0u && sky.cylWin.x >= 2.0;
          let winEval = evalOneillWindowStrip(
            dir,
            rc,
            sky.band.w,
            sky.band.x,
            sky.cam.x,
            tRing,
            ringUNorm,
            scaled,
            phase,
            bandPairs,
            pixAng,
            sky.localMeta.x,
            sky.starInfo.xyz,
            sky.atmos.xyz,
            winSourcesLit,
            sky.cylPre0.y,
            sky.cylPre0.w,
            sky.cylPre1.w,
          );
          shaded = hifiToF16Rgb(winEval.col);
          surfaceCov = bandCov * winEval.cov;
        }
      } else {
        shaded = hskyShadeInnerArch(dir, pixAng, tRing, ringUNorm, isVacuum, tau2, qx, qz, sNorm);
      }
    }
    colH = shaded * ff16(surfaceCov);
  }
  let starFade = select(
    ff16(1.0),
    ff16(1.0) - clamp(ff16(sky.localMeta.x) * ff16(1.25) * (ff16(1.0) - sv.a * ff16(0.5)), ff16(0.0), ff16(0.96)),
    hasNear && surfaceCov <= 0.01,
  );
  if (HSKY_STAR_MODE != 0u && surfaceCov < 0.999) {
    let skyLuma = select(ff16(0.0), dot(sv.rgb, fvec3(0.2126, 0.7152, 0.0722)), hasNear);
    let windowOpen = (HSKY_IS_CAPPED == 2u || HSKY_HAS_BANDS) && isCapped && bandPairs >= 0.5 && hitRing && !hitWall;
    colH += hskyStarfieldVisible(dir, pixAng, starFade * sv.a, skyLuma, windowOpen) * ff16(1.0 - surfaceCov);
  }

  let skipClosedStar =
    HSKY_CYL_SOURCES != 0u &&
    HSKY_INSIDE_AIR &&
    HSKY_IS_CAPPED == 1u &&
    (sky.cylLamp.x > 0.0 || sky.cylWin.x >= 2.0) &&
    surfaceCov >= 0.999 &&
    (hitWall || !HSKY_HAS_BANDS);
  var starRes = HskyStarEval(colH, fvec3(0.0));
  if (!skipClosedStar) {
    starRes = hskyEvalStar(dir, tEnd, surfaceCov, hitWall, wallCov, hitRing, bandCov, pixAng, colH);
  }
  var col: vec3<f32>;
  if (hasNear) {
    col = vec3<f32>(starRes.col) * f32(starFade * sv.a) + vec3<f32>(sv.rgb) + vec3<f32>(starRes.glare) * f32(ff16(0.25) + ff16(0.75) * sv.a);
  } else {
    col = vec3<f32>(starRes.col) + vec3<f32>(starRes.glare);
  }
  // Axial lamp of a closed cylinder: a dark housing at night, a glowing line when lit.
  if (HSKY_CYL_SOURCES != 0u && sky.cylLamp.x > 0.0) {
    let tube = cylLampTube(dir, rc, sky.band.w, halfWOverR, tEnd, pixAng);
    if (tube.x > 0.001 || tube.y > 1e-4) {
      let level = sky.cylPre1.x;
      let emitTint = mix(CYL_LAMP_RGB, vec3<f32>(1.0, 0.52, 0.18), sky.localMeta.y * 0.5);
      let housing = vec3<f32>(0.014, 0.017, 0.022);
      let lit = emitTint * (35.0 * level);
      col = mix(col, mix(housing, lit, smoothstep(0.01, 0.12, level)), tube.x * (1.0 - surfaceCov * 0.18));
      col += emitTint * (tube.y * level);
    }
  }
  // Metal-3-fast-math-safe ordered-comparison NaN strip + hue-preserving 42.0 HDR cap (matching SKY_HDR_CAP).
  let nonNeg = select(vec3<f32>(0.0), col, col >= vec3<f32>(0.0));
  let clean = min(nonNeg, vec3<f32>(1e20));
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, 42.0 / max(peak, 1e-4), peak > 42.0);
  return vec4<f32>(clean * scale, 1.0);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let invLen = inverseSqrt(max(dot(in.ray, in.ray), 1e-24));
  let invLenSq = invLen * invLen;
  let dir = in.ray * invLen;
  let projX = dot(dir, in.rayDxLen.xyz);
  let projY = dot(dir, in.rayDyLen.xyz);
  let perpXSq = max(in.rayDxLen.w - projX * projX, 0.0);
  let perpYSq = max(in.rayDyLen.w - projY * projY, 0.0);
  let pixAng = sqrt(max(max(perpXSq, perpYSq) * invLenSq, 1e-10));
  return hskyFsGeneral(dir, pixAng, in.ringScale);
}
