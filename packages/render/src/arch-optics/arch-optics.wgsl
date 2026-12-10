// Additive overhead Ringworld Arch atmospheric & optical realism pass (`?flags=arch-optics`).
// Runs at order 262 right after SkyPass/HifiSkyPass (260) and before SkyDelightersPass (265),
// scene-copy (270), and atmosphere (300), using hardware early-Z (`depthCompare: 'equal'`,
// `depthWriteEnabled: false`, `depthReadOnly: true`) against cleared reversed-Z 0.0 so opaque
// terrain/trees/groundcover skip fragment shading completely.
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL + @arcward/light lightWgsl in pass.ts.

const ARCH_TWO_PI: f32 = 6.283185307179586;
const ARCH_INV_TWO_PI: f32 = 0.15915494309189535;

struct ArchOpticsUniforms {
  // x: camSNorm, y: eh, z: rc, w: cCyl
  cam: vec4<f32>,
  // x: halfWOverR, y: rOverHalfW, z: u0Norm, w: oceanFraction
  band: vec4<f32>,
  // x: atmoDensity, y: haze, z: seedPhaseRad, w: timeDriftS (0 when reducedMotion)
  atmo: vec4<f32>,
  // xyz: atmoTintRGB, w: reducedMotionFlag
  tint: vec4<f32>,
  // x: glintGain, y: terminatorGain, z: cloudGain, w: hdrCap
  gains: vec4<f32>,
  // Self-contained live @arcward/light 4x vec4 block (avoids Metal 3 array-by-value bug).
  light0: vec4<f32>,
  light1: vec4<f32>,
  light2: vec4<f32>,
  light3: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ao: ArchOpticsUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let ndc = positions[min(vid, 2u)];
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let validW = abs(nearP.w) > 1e-6;
  let safeW = select(1.0, nearP.w, validW);
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);
  return out;
}

fn aoIsFinite(v: f32) -> bool {
  return v >= -1e30 && v <= 1e30;
}

fn aoSafeNonNeg(v: f32) -> f32 {
  return select(0.0, max(v, 0.0), aoIsFinite(v));
}

fn aoSafeNormalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-12)), len2 > 1e-12 && len2 <= 1e24);
}

fn aoSafeAtan2(y: f32, x: f32) -> f32 {
  if (abs(x) < 1e-7 && abs(y) < 1e-7) {
    return 0.0;
  }
  return atan2(y, x);
}

// Smooth periodic 3D value noise evaluated on cylinder circle (cos(theta), sin(theta), u)
// so planetary oceans & cloud bands wrap seamlessly across sNorm = 0 / 1 with zero seam.
fn aoHash3(p: vec3<f32>) -> f32 {
  let h = dot(p, vec3<f32>(127.1, 311.7, 74.7));
  return fract(sin(h) * 43758.5453123);
}

fn aoNoise3(p: vec3<f32>) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let n000 = aoHash3(i + vec3<f32>(0.0, 0.0, 0.0));
  let n100 = aoHash3(i + vec3<f32>(1.0, 0.0, 0.0));
  let n010 = aoHash3(i + vec3<f32>(0.0, 1.0, 0.0));
  let n110 = aoHash3(i + vec3<f32>(1.0, 1.0, 0.0));
  let n001 = aoHash3(i + vec3<f32>(0.0, 0.0, 1.0));
  let n101 = aoHash3(i + vec3<f32>(1.0, 0.0, 1.0));
  let n011 = aoHash3(i + vec3<f32>(0.0, 1.0, 1.0));
  let n111 = aoHash3(i + vec3<f32>(1.0, 1.0, 1.0));
  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  let nxy0 = mix(nx00, nx10, u.y);
  let nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

fn aoFbm3(p: vec3<f32>) -> f32 {
  var v = aoNoise3(p) * 0.56;
  v += aoNoise3(p * 2.03 + vec3<f32>(13.7, -9.2, 5.1)) * 0.28;
  v += aoNoise3(p * 4.11 + vec3<f32>(-7.3, 17.4, -11.8)) * 0.16;
  return v;
}

fn aoClampHdr(rgb: vec3<f32>, hdrCap: f32) -> vec3<f32> {
  let cap = select(2.4, clamp(hdrCap, 0.25, 8.0), aoIsFinite(hdrCap));
  let clean = vec3<f32>(aoSafeNonNeg(rgb.r), aoSafeNonNeg(rgb.g), aoSafeNonNeg(rgb.b));
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > cap) {
    return clean * (cap / max(peak, 1e-6));
  }
  return clean;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let dir = aoSafeNormalize(in.ray, vec3<f32>(0.0, 0.0, 1.0));
  // Compute angular pixel footprint strictly in uniform control flow.
  let ddx = dpdx(dir);
  let ddy = dpdy(dir);
  let pixAng = max(sqrt(max(dot(ddx, ddx), dot(ddy, ddy))), 1e-5);

  let camSNorm = ao.cam.x;
  let rc = ao.cam.z;
  let cCyl = ao.cam.w;
  let rOverHalfW = ao.band.y;
  let u0Norm = ao.band.z;

  // Ray-cylinder intersection with the local ring's inner surface (`r = R`), mirroring sky.wgsl:
  // - Inside cylinder (`cCyl >= 0`): stable cancellation-free positive root `tRing`.
  // - Outside cylinder (`cCyl < 0`): reject dark exterior hull hits (`tNear` inside band) and
  //   fall through to the far habitable inner arch root `tFar = (b + sDisc) / a` when looking
  //   past the open rim.
  let a = dir.x * dir.x + dir.z * dir.z;
  if (a <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;
  if (disc < 0.0) {
    return vec4<f32>(0.0);
  }
  let sDisc = sqrt(disc);
  var tRing: f32 = 0.0;
  if (cCyl < 0.0) {
    if (b <= 0.0) {
      return vec4<f32>(0.0);
    }
    let tNear = (-cCyl) / max(b + sDisc, 1e-30);
    if (tNear > 1e-6) {
      let uNear = u0Norm + (tNear * dir.y) * rOverHalfW;
      let aaNear = max(pixAng * max(tNear, 0.05) * rOverHalfW * 1.5, 0.004);
      if (abs(uNear) <= 1.0 + aaNear) {
        // Occluded by the dark exterior underside hull — never paint inner arch optics on it.
        return vec4<f32>(0.0);
      }
    }
    tRing = (b + sDisc) / a;
  } else {
    tRing = select(cCyl / max(sDisc - b, 1e-30), (b + sDisc) / a, b >= 0.0);
  }
  // Only enhance the distant overhead arch (`tRing > 0.06`, i.e., far beyond local ground/terrain).
  if (!(tRing > 0.06 && tRing <= 1e6)) {
    return vec4<f32>(0.0);
  }

  let ringUNorm = u0Norm + (tRing * dir.y) * rOverHalfW;
  let edgeDist = 1.0 - abs(ringUNorm);
  let aa = max(pixAng * max(tRing, 0.05) * rOverHalfW * 1.5, 0.004);
  let bandCov = smoothstep(-aa, aa, edgeDist);
  if (bandCov <= 0.002) {
    return vec4<f32>(0.0);
  }

  let farArchMix = smoothstep(0.06, 0.28, tRing) * bandCov;
  let qx = tRing * dir.x;
  let qz = tRing * dir.z - rc;
  let phi = aoSafeAtan2(qx, -qz);
  let sNorm = fract(camSNorm + phi * ARCH_INV_TWO_PI);
  let uSample = clamp(ringUNorm, -1.0, 1.0);

  // Exact live ring lighting (shadow-square eclipses, orbital day/night, artificial bays) at arch hit.
  let hitLight = lightSampleAtVec4x4(
    ao.light0,
    ao.light1,
    ao.light2,
    ao.light3,
    sNorm,
    uSample,
  );
  let sL = hitLight.sunDirLocal;
  let starCol32 = vec3<f32>(
    clamp(aoSafeNonNeg(frame.sunColor.r), 0.0, 16.0),
    clamp(aoSafeNonNeg(frame.sunColor.g), 0.0, 16.0),
    clamp(aoSafeNonNeg(frame.sunColor.b), 0.0, 16.0),
  );
  let starCol = aovec3(aof16(starCol32.r), aof16(starCol32.g), aof16(starCol32.b));
  let oceanFrac = clamp(ao.band.w, 0.0, 1.0);
  let atmoDensity = clamp(aoSafeNonNeg(ao.atmo.x), 0.0, 4.0);
  let atmoFactor = smoothstep(0.05, 0.65, atmoDensity);
  let seedPhase = ao.atmo.z;
  let driftS = ao.atmo.w;
  let atmoTint = aovec3(
    aof16(clamp(aoSafeNonNeg(ao.tint.x), 0.0, 4.0)),
    aof16(clamp(aoSafeNonNeg(ao.tint.y), 0.0, 4.0)),
    aof16(clamp(aoSafeNonNeg(ao.tint.z), 0.0, 4.0)),
  );

  // Seamless circular cylinder coordinates for planetary basins & weather bands (zero s = 0 seam).
  let theta = sNorm * ARCH_TWO_PI + seedPhase;
  let cs = cos(theta);
  let sn = sin(theta);

  // Near-slab atmospheric attenuation softens near-horizon arch contrast while preserving zenith clarity.
  let sinElev = max(dir.z, 0.04);
  let nearAir = clamp(atmoDensity * (0.14 + 0.12 * clamp(aoSafeNonNeg(ao.atmo.y), 0.0, 4.0)) / sinElev, 0.0, 2.2);
  let nearTrans = exp(clamp(-nearAir * 0.45, -40.0, 0.0));

  var addCol = aovec3(aof16(0.0));

  // 1. Sub-solar ocean specular glint band sweeping across distant arch oceans.
  let glintGain = ao.gains.x;
  if (glintGain > 0.001 && oceanFrac > 0.005 && hitLight.sunVisible > 0.005 && sL.z > 0.01) {
    let basinP = vec3<f32>(cs * 3.8, sn * 3.8, uSample * 2.4 + 0.35);
    let basinNoise = aoFbm3(basinP);
    let thresh = mix(0.84, 0.16, oceanFrac);
    let waterMask = smoothstep(thresh - 0.10, thresh + 0.10, basinNoise);
    if (waterMask > 0.01) {
      let cylN = aoSafeNormalize(vec3<f32>(-qx, 0.0, -qz), vec3<f32>(0.0, 0.0, 1.0));
      let sunCam = aoSafeNormalize(
        vec3<f32>(-qz * sL.x - qx * sL.z, sL.y, qx * sL.x - qz * sL.z),
        cylN,
      );
      let viewCam = -dir;
      let halfVec = aoSafeNormalize(sunCam + viewCam, cylN);
      let ndv = max(dot(cylN, viewCam), 0.0);
      let ndh = max(dot(cylN, halfVec), 0.0);
      let omv = 1.0 - ndv;
      let omv2 = omv * omv;
      let fresnel = 0.02 + 0.98 * (omv2 * omv2 * omv);
      let h2 = ndh * ndh;
      let h4 = h2 * h2;
      let h8 = h4 * h4;
      let h16 = h8 * h8;
      let h64 = h16 * h16 * h16 * h16;
      // Subtle animated swell shimmer (frozen when reducedMotion sets driftS == 0).
      let swellTheta = theta + driftS * 0.0008;
      let swellShimm = 0.78 + 0.22 * aoNoise3(vec3<f32>(cos(swellTheta) * 26.0, sin(swellTheta) * 26.0, uSample * 14.0));
      let glint = waterMask * hitLight.sunVisible * sL.z * (0.08 + 0.92 * fresnel) *
        (h64 * h8 * 1.45 + h8 * h2 * 0.22) * swellShimm * glintGain;
      let glintTint = mix(starCol, aovec3(aof16(1.0), aof16(0.94), aof16(0.82)) * starCol, aof16(0.35));
      addCol += glintTint * aof16(glint);
    }
  }

  // 2. Twilight terminator & shadow-square edge warmth along day/night transitions on the arch.
  // Combines the sharp geometric disc penumbra (`sunVisible`) with the wider atmospheric twilight
  // scattering belt (`skyLight`) so shadow-square edges stay anti-aliased and legible across the arch.
  let termGain = ao.gains.y;
  let termSun = smoothstep(0.015, 0.22, hitLight.sunVisible) * (1.0 - smoothstep(0.32, 0.88, hitLight.sunVisible));
  let termSky = smoothstep(0.035, 0.24, hitLight.skyLight) * (1.0 - smoothstep(0.38, 0.94, hitLight.skyLight));
  let termBand = max(termSun, termSky * 0.85);
  if (termGain > 0.001 && atmoFactor > 0.005 && termBand > 0.002) {
    // Gentle atmospheric scattering gradient: richer copper-amber at mid-width, softly framing rim edges.
    let rimEdgeBoost = 0.72 + 0.28 * smoothstep(0.55, 0.98, abs(uSample));
    let termWarmCol = starCol * aovec3(aof16(1.38), aof16(0.52), aof16(0.16));
    let termGlow = termBand * atmoFactor * rimEdgeBoost * 0.34 * termGain;
    addCol += termWarmCol * aof16(termGlow);
  }

  // 3. Planetary-scale weather & cloud swirl bands drifting across the arch continents,
  // plus subtle atmospheric limb scatter sheen along the flanking rim walls.
  let cloudGain = ao.gains.z;
  if (cloudGain > 0.001 && atmoFactor > 0.005 && hitLight.skyLight > 0.015) {
    // Slow zonal jet drift spinward (strictly 0 when reducedMotion is active).
    let cloudTheta = theta - driftS * 0.00035;
    let cc = cos(cloudTheta);
    let ss = sin(cloudTheta);
    // Planetary Rossby wave & cyclonic vortex domain warp stretching along circumference `s`.
    let rossby = sin(cloudTheta * 7.0 + uSample * 3.2) * 0.18 + cos(cloudTheta * 13.0 - uSample * 2.1) * 0.09;
    let uWarped = uSample + rossby;
    let warpSample = aoNoise3(vec3<f32>(cc * 5.2, ss * 5.2, uWarped * 3.6 + 2.1));
    let swirlAngle = cloudTheta + (warpSample - 0.5) * 0.24;
    let sc = cos(swirlAngle);
    let ssn = sin(swirlAngle);
    // Elongated zonal trade-wind cloud bands + finer cyclonic filaments.
    let bandNoise = aoFbm3(vec3<f32>(sc * 4.5, ssn * 4.5, uWarped * 6.8));
    let fineSwirl = aoNoise3(vec3<f32>(sc * 11.0 + warpSample * 1.4, ssn * 11.0 - warpSample * 1.4, uWarped * 10.5));
    let zonalEnv = 0.68 + 0.32 * cos(uWarped * 4.8);
    let cloudField = (bandNoise * 0.68 + fineSwirl * 0.32) * zonalEnv;
    let cloudCov = smoothstep(0.42, 0.74, cloudField) * atmoFactor;
    if (cloudCov > 0.002) {
      let dayCloudCol = mix(aovec3(aof16(0.92), aof16(0.95), aof16(1.0)), starCol, aof16(0.55)) * aof16(hitLight.sunVisible * 0.42);
      let termCloudCol = starCol * aovec3(aof16(1.45), aof16(0.62), aof16(0.24)) * aof16(termBand * 0.38);
      let ambientCloudCol = mix(aovec3(aof16(0.45), aof16(0.62), aof16(0.90)), atmoTint, aof16(0.45)) * aof16(hitLight.skyLight * 0.06);
      addCol += (dayCloudCol + termCloudCol + ambientCloudCol) * aof16(cloudCov * cloudGain);
    }

    // Power-free atmospheric rim-wall scatter sheen framing the overhead arch edges.
    let rimLimb = smoothstep(0.74, 0.99, abs(uSample)) * atmoFactor * hitLight.skyLight;
    if (rimLimb > 0.002) {
      let limbTint = mix(atmoTint, starCol, aof16(0.32));
      addCol += limbTint * aof16(rimLimb * 0.055 * cloudGain);
    }
  }

  let outRgb = aoClampHdr(vec3<f32>(addCol) * (farArchMix * nearTrans), ao.gains.w);
  return vec4<f32>(outRgb, 0.0);
}
