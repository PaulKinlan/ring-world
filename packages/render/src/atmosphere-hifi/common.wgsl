// Shared Hillaire (2020) flat-slab / curved-ring constants, uniform layout, and helpers
// included by luts.wgsl, froxel.wgsl, skylight.wgsl, apply.wgsl, and hifi-sky.wgsl.
// Keep FrameUniforms at @group(0) @binding(0) when bound (tools/check/src/wgsl.ts).

const HIFI_PI: f32 = 3.141592653589793;
const HIFI_TWO_PI: f32 = 6.283185307179586;

// Fast minimax approximations replacing hardware transcendental atan2/asin in Sky-View LUT
// lookups (< 0.006 texel max error on 192x96 LUT with continuous [-pi, pi] wrap).
fn hifiFastAsin(x: f32) -> f32 {
  let ax = min(abs(x), 1.0);
  let r = sqrt(max(1.0 - ax, 0.0));
  let p = ((-0.0187293 * ax + 0.0742610) * ax - 0.2121144) * ax + 1.5707288;
  let v = HIFI_PI * 0.5 - r * p;
  return select(v, -v, x < 0.0);
}

fn hifiFastAtan2(y: f32, x: f32) -> f32 {
  let ax = abs(x);
  let ay = abs(y);
  let mx = max(ax, ay);
  let mn = min(ax, ay);
  let a = mn / max(mx, 1e-12);
  let s = a * a;
  var r = ((-0.0464964749 * s + 0.15931422) * s - 0.327622764) * s * a + a;
  if (ay > ax) {
    r = HIFI_PI * 0.5 - r;
  }
  if (x < 0.0) {
    r = HIFI_PI - r;
  }
  if (y < 0.0) {
    r = -r;
  }
  return r;
}
const HIFI_INV_TWO_PI: f32 = 0.15915494309189535;
const HIFI_INV_FOUR_PI: f32 = 0.07957747154594767;
const HIFI_TRANS_COS_MIN: f32 = -0.15;
const HIFI_INV_SOLAR: f32 = 1.0 / 14.0;

struct HifiAtmosUniforms {
  // x: airThicknessM, y: rayScaleHeightM, z: mieScaleHeightM, w: ozoneCenterM
  slab0: vec4<f32>,
  // x: ozoneHalfWidthM, y: mieG, z: archBrightness, w: froxelMaxDistM
  slab1: vec4<f32>,
  // xyz: rayleighBeta (m^-1), w: mieScattering (m^-1)
  ray: vec4<f32>,
  // xyz: ozoneExtinction (m^-1), w: mieExtinction (m^-1)
  ext: vec4<f32>,
  // xyz: starRadiance, w: sunHorizonVis (0..1)
  star: vec4<f32>,
  // xyz: sunDirLocal (unit), w: sunVisible (0..1)
  sun: vec4<f32>,
  // xyz: tintRGB, w: camHMetres
  cam0: vec4<f32>,
  // x: camSNorm, y: camUMetres, z: ringRadiusM, w: ringWidthM
  cam1: vec4<f32>,
  // xyz: groundAlbedo, w: froxelSlices (16 or 32)
  ground: vec4<f32>,
  // x: transSteps, y: msSteps, z: skyViewSteps, w: lightShafts (0 or 1)
  tier: vec4<f32>,
  // x: shaftSteps, y: isVacuum (0 or 1), z: camEh (h/R), w: camRc (1 - eh)
  flags: vec4<f32>,
  // x: airOverR, y: cAir, z: u0Norm, w: u0OverR
  geom: vec4<f32>,
  // Unpacked 16-float light block (lightSampleAtVec4x4 without array-by-value).
  light0: vec4<f32>,
  light1: vec4<f32>,
  light2: vec4<f32>,
  light3: vec4<f32>,
};

struct HifiMedium {
  rayScat: vec3<f32>,
  mieScat: f32,
  totalScat: vec3<f32>,
  totalExt: vec3<f32>,
};

fn hifiSampleMedium(u: HifiAtmosUniforms, hMetres: f32) -> HifiMedium {
  if (u.flags.y > 0.5) {
    return HifiMedium(vec3<f32>(0.0), 0.0, vec3<f32>(0.0), vec3<f32>(0.0));
  }
  let y = max(0.0, hMetres);
  let rayD = select(0.0, exp(-y / max(u.slab0.y, 1.0)), u.slab0.y > 0.0);
  let mieD = select(0.0, exp(-y / max(u.slab0.z, 1.0)), u.slab0.z > 0.0);
  let ozD = select(0.0, max(0.0, 1.0 - abs(y - u.slab0.w) / max(u.slab1.x, 1.0)), u.slab1.x > 0.0);

  let rs = u.ray.xyz * rayD;
  let ms = u.ray.w * mieD;
  let me = u.ext.w * mieD;
  return HifiMedium(
    rs,
    ms,
    rs + vec3<f32>(ms),
    rs + vec3<f32>(me) + u.ext.xyz * ozD,
  );
}

fn hifiPhaseR(mu: f32) -> f32 {
  return (3.0 / (16.0 * HIFI_PI)) * (1.0 + mu * mu);
}

fn hifiPhaseM(mu: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denom = max(1.0 + g2 - 2.0 * g * mu, 1e-4);
  return (3.0 / (8.0 * HIFI_PI)) * (((1.0 - g2) * (1.0 + mu * mu)) / ((2.0 + g2) * denom * sqrt(denom)));
}

fn hifiTransCosToU(cosZ: f32) -> f32 {
  let c = clamp(cosZ, HIFI_TRANS_COS_MIN, 1.0);
  if (c >= 0.0) {
    return 0.5 + 0.5 * sqrt(c);
  }
  return 0.5 - 0.5 * sqrt(-c / (-HIFI_TRANS_COS_MIN));
}

fn hifiUToTransCos(uCoord: f32) -> f32 {
  let uc = clamp(uCoord, 0.0, 1.0);
  if (uc >= 0.5) {
    let t = 2.0 * uc - 1.0;
    return t * t;
  }
  let t = 1.0 - 2.0 * uc;
  return HIFI_TRANS_COS_MIN * t * t;
}

fn hifiSkyViewElToV(elRad: f32) -> f32 {
  let halfPi = HIFI_PI * 0.5;
  let e = clamp(elRad, -halfPi, halfPi);
  let s = select(1.0, -1.0, e < 0.0);
  return 0.5 + 0.5 * s * sqrt(abs(e) / halfPi);
}

fn hifiVToSkyViewEl(vCoord: f32) -> f32 {
  let vc = clamp(vCoord, 0.0, 1.0);
  let d = vc - 0.5;
  let s = select(1.0, -1.0, d < 0.0);
  let t = 2.0 * abs(d);
  return s * (HIFI_PI * 0.5) * t * t;
}

fn hifiTexelUv(p: f32, texSize: f32) -> f32 {
  let safeSize = max(texSize, 1.0);
  return (0.5 + clamp(p, 0.0, 1.0) * (safeSize - 1.0)) / safeSize;
}

// Longest path the SkyView and transmittance lookups integrate along a near-horizontal ray.
const HIFI_HORIZON_CAP_M: f32 = 450000.0;

fn hifiLutSlabDist(hMetres: f32, cosZ: f32, airThicknessM: f32) -> f32 {
  let safeAir = max(airThicknessM, 0.0);
  let h = clamp(hMetres, 0.0, safeAir);
  let horizonCap = HIFI_HORIZON_CAP_M;
  if (cosZ >= 0.0) {
    let dh = max(0.0, safeAir - h);
    if (cosZ * horizonCap > dh) {
      return dh / cosZ;
    }
    return horizonCap;
  }
  let negCos = -cosZ;
  if (negCos * horizonCap > h) {
    return h / negCos;
  }
  return horizonCap;
}

// Path length the near lookups (SkyView LUT, froxels) account for along a view ray that never
// leaves the air. A downward ray whose flat-slab path reaches the ground inside the horizon
// cap is covered whole; any other ray only as far as hifiLutSlabDist (the top of the slab, or
// the cap). The far haze in hifi-sky.wgsl and apply.wgsl starts past this distance.
fn hifiNearCoveredDist(hMetres: f32, cosZ: f32, airThicknessM: f32) -> f32 {
  let safeAir = max(airThicknessM, 0.0);
  let h = clamp(hMetres, 0.0, safeAir);
  if (cosZ < 0.0 && (-cosZ) * HIFI_HORIZON_CAP_M > h) {
    return 1e30;
  }
  return hifiLutSlabDist(hMetres, cosZ, safeAir);
}

fn hifiTransSlabDist(hMetres: f32, cosZ: f32, airThicknessM: f32) -> f32 {
  let safeAir = max(airThicknessM, 0.0);
  let h = clamp(hMetres, 0.0, safeAir);
  let horizonCap = HIFI_HORIZON_CAP_M;
  if (cosZ >= 0.0) {
    let dh = max(0.0, safeAir - h);
    if (cosZ * horizonCap > dh) {
      return dh / cosZ;
    }
    return horizonCap;
  }
  return horizonCap + (-cosZ) * 1500000.0;
}

fn hifiSampleTrans(
  transTex: texture_2d<f32>,
  lutSampler: sampler,
  u: HifiAtmosUniforms,
  hMetres: f32,
  cosZ: f32,
) -> vec3<f32> {
  if (u.flags.y > 0.5 || u.slab0.x <= 0.0) {
    return vec3<f32>(1.0);
  }
  if (hMetres >= u.slab0.x && cosZ >= 0.0) {
    return vec3<f32>(1.0);
  }
  let dim = vec2<f32>(textureDimensions(transTex, 0));
  let uv = vec2<f32>(
    hifiTexelUv(hifiTransCosToU(cosZ), dim.x),
    hifiTexelUv(clamp(hMetres / u.slab0.x, 0.0, 1.0), dim.y),
  );
  return textureSampleLevel(transTex, lutSampler, uv, 0.0).rgb;
}

// Loop-invariant precomputed-U variant used inside buildMultiScatter / buildSkyView / buildFroxel.
fn hifiSampleTransPreU(
  transTex: texture_2d<f32>,
  lutSampler: sampler,
  u: HifiAtmosUniforms,
  hMetres: f32,
  sunCosZ: f32,
  uTexel: f32,
  dimY: f32,
) -> vec3<f32> {
  if (u.flags.y > 0.5 || u.slab0.x <= 0.0) {
    return vec3<f32>(1.0);
  }
  if (hMetres >= u.slab0.x && sunCosZ >= 0.0) {
    return vec3<f32>(1.0);
  }
  let vTexel = hifiTexelUv(clamp(hMetres / u.slab0.x, 0.0, 1.0), dimY);
  return textureSampleLevel(transTex, lutSampler, vec2<f32>(uTexel, vTexel), 0.0).rgb;
}

fn hifiSampleMs(
  msTex: texture_2d<f32>,
  lutSampler: sampler,
  u: HifiAtmosUniforms,
  hMetres: f32,
  sunCosZ: f32,
) -> vec3<f32> {
  if (u.flags.y > 0.5 || u.slab0.x <= 0.0) {
    return vec3<f32>(0.0);
  }
  let dim = vec2<f32>(textureDimensions(msTex, 0));
  let uv = vec2<f32>(
    hifiTexelUv(clamp(sunCosZ * 0.5 + 0.5, 0.0, 1.0), dim.x),
    hifiTexelUv(clamp(hMetres / u.slab0.x, 0.0, 1.0), dim.y),
  );
  return textureSampleLevel(msTex, lutSampler, uv, 0.0).rgb;
}

fn hifiSampleMsPreU(
  msTex: texture_2d<f32>,
  lutSampler: sampler,
  u: HifiAtmosUniforms,
  hMetres: f32,
  uTexel: f32,
  dimY: f32,
) -> vec3<f32> {
  if (u.flags.y > 0.5 || u.slab0.x <= 0.0) {
    return vec3<f32>(0.0);
  }
  let vTexel = hifiTexelUv(clamp(hMetres / u.slab0.x, 0.0, 1.0), dimY);
  return textureSampleLevel(msTex, lutSampler, vec2<f32>(uTexel, vTexel), 0.0).rgb;
}

fn hifiSampleSkyView(
  skyViewTex: texture_2d<f32>,
  lutSampler: sampler,
  dir: vec3<f32>,
) -> vec4<f32> {
  let safeDim = max(vec2<f32>(textureDimensions(skyViewTex, 0)), vec2<f32>(1.0));
  let invDim = 1.0 / safeDim;
  var az = hifiFastAtan2(dir.y, dir.x);
  if (az < 0.0) {
    az += HIFI_TWO_PI;
  }
  let el = hifiFastAsin(dir.z);
  let p = clamp(vec2<f32>(az * HIFI_INV_TWO_PI, hifiSkyViewElToV(el)), vec2<f32>(0.0), vec2<f32>(1.0));
  let uv = (0.5 + p * (safeDim - 1.0)) * invDim;
  return textureSampleLevel(skyViewTex, lutSampler, uv, 0.0);
}
