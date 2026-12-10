// Additive overhead ring arch atmospheric & optical realism pass (`?flags=arch-optics`).
// Runs at order 262 right after SkyPass/HifiSkyPass (260) and before SkyDelightersPass (265),
// scene-copy (270), and atmosphere (300), using hardware early-Z (`depthCompare: 'equal'`,
// `depthWriteEnabled: false`, `depthReadOnly: true`) against cleared reversed-Z 0.0 so opaque
// terrain/trees/groundcover skip fragment shading completely.
// Prepended with shader-f16 / pure-f32 aliases (`ao_f`, `ao_v3`), FRAME_UNIFORMS_WGSL, and @arcward/light lightWgsl in pass.ts.

const ARCH_TWO_PI: f32 = 6.283185307179586;
const ARCH_INV_TWO_PI: f32 = 0.15915494309189535;
const ARCH_NEAR_EXP2_K: f32 = 0.6492127684; // 0.45 / ln(2)

struct ArchOpticsUniforms {
  // x: camSNorm, y: eh, z: rc, w: cCyl
  cam: vec4<f32>,
  // x: halfWOverR, y: rOverHalfW, z: u0Norm, w: oceanFraction
  band: vec4<f32>,
  // x: atmoDensity, y: haze, z: seedPhaseRad, w: timeDriftS (0 when reducedMotion)
  atmo: vec4<f32>,
  // xyz: atmoTintRGB, w: reducedMotionFlag
  tint: vec4<f32>,
  // x: glintGain, y: terminatorGain, z: cloudGain, w: reserved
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

fn aoSafeNormalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-12)), len2 > 1e-12);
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
  // Reduce each z-slice before hashing the next to keep Metal 3 live hash registers low.
  let nxy0 = mix(
    mix(aoHash3(i), aoHash3(i + vec3<f32>(1.0, 0.0, 0.0)), u.x),
    mix(aoHash3(i + vec3<f32>(0.0, 1.0, 0.0)), aoHash3(i + vec3<f32>(1.0, 1.0, 0.0)), u.x),
    u.y,
  );
  let nxy1 = mix(
    mix(aoHash3(i + vec3<f32>(0.0, 0.0, 1.0)), aoHash3(i + vec3<f32>(1.0, 0.0, 1.0)), u.x),
    mix(aoHash3(i + vec3<f32>(0.0, 1.0, 1.0)), aoHash3(i + vec3<f32>(1.0, 1.0, 1.0)), u.x),
    u.y,
  );
  return mix(nxy0, nxy1, u.z);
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
  if (tRing <= 0.06) {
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
  let atmoDensity = max(ao.atmo.x, 0.0);
  // Near-slab atmospheric attenuation softens near-horizon arch contrast while preserving zenith clarity.
  let sinElev = max(dir.z, 0.04);
  let nearAir = min(atmoDensity * (0.14 + 0.12 * ao.atmo.y) / sinElev, 2.2);
  let nearTrans = exp2(-nearAir * ARCH_NEAR_EXP2_K);
  let outAtten = farArchMix * nearTrans;
  if (outAtten <= 1e-4) {
    return vec4<f32>(0.0);
  }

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
  let starCol = max(frame.sunColor.rgb, vec3<f32>(0.0));
  let oceanFrac = clamp(ao.band.w, 0.0, 1.0);
  let atmoFactor = smoothstep(0.05, 0.65, atmoDensity);
  let seedPhase = ao.atmo.z;
  let driftS = ao.atmo.w;
  let atmoTint = ao.tint.xyz;

  // Seamless circular cylinder coordinates for planetary basins & weather bands (zero s = 0 seam).
  let theta = sNorm * ARCH_TWO_PI + seedPhase;

  var addCol = ao_v3(ao_f(0.0));

  // 1. Sub-solar ocean specular glint band sweeping across distant arch oceans.
  // Evaluate geometric Fresnel + specular lobe first to skip 32 sin()-based basin/swell hashes outside glint lobes.
  let glintGain = ao.gains.x;
  if (glintGain > 0.001 && oceanFrac > 0.005 && hitLight.sunVisible > 0.005 && sL.z > 0.01) {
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
    let glintSpec = hitLight.sunVisible * sL.z * (0.08 + 0.92 * fresnel) * (h64 * h8 * 1.45 + h8 * h2 * 0.22) * glintGain;
    let glintTint = ao_v3(mix(starCol, vec3<f32>(1.0, 0.94, 0.82) * starCol, 0.35));
    let maxCol = max(f32(glintTint.x), max(f32(glintTint.y), f32(glintTint.z)));
    if (glintSpec * outAtten * maxCol > 5e-5) {
      let cs = cos(theta);
      let sn = sin(theta);
      let basinP = vec3<f32>(cs * 3.8, sn * 3.8, uSample * 2.4 + 0.35);
      let thresh = mix(0.84, 0.16, oceanFrac);
      let tLo = thresh - 0.10;
      let tHi = thresh + 0.10;
      let bn0 = aoNoise3(basinP);
      let bMin0 = bn0 * 0.56;
      var waterMask = 0.0;
      if (bMin0 + 0.44 > tLo) {
        if (bMin0 >= tHi) {
          waterMask = 1.0;
        } else {
          let bn1 = aoNoise3(basinP * 2.03 + vec3<f32>(13.7, -9.2, 5.1));
          let bMin1 = bMin0 + bn1 * 0.28;
          if (bMin1 + 0.16 > tLo) {
            if (bMin1 >= tHi) {
              waterMask = 1.0;
            } else {
              let basinNoise = bMin1 + aoNoise3(basinP * 4.11 + vec3<f32>(-7.3, 17.4, -11.8)) * 0.16;
              waterMask = smoothstep(tLo, tHi, basinNoise);
            }
          }
        }
      }
      if (waterMask > 0.01) {
        // Subtle animated swell shimmer (frozen when reducedMotion sets driftS == 0).
        let swellTheta = theta + driftS * 0.0008;
        let swellShimm = 0.78 + 0.22 * aoNoise3(vec3<f32>(cos(swellTheta) * 26.0, sin(swellTheta) * 26.0, uSample * 14.0));
        addCol += glintTint * ao_f(waterMask * glintSpec * swellShimm);
      }
    }
  }

  // 2. Twilight terminator warmth + 3. Planetary weather cloud swirls.
  let termGain = ao.gains.y;
  let cloudGain = ao.gains.z;
  if (atmoFactor > 0.005 && (termGain > 0.001 || cloudGain > 0.001)) {
    let termSun = smoothstep(0.015, 0.22, hitLight.sunVisible) * (1.0 - smoothstep(0.32, 0.88, hitLight.sunVisible));
    let termSky = smoothstep(0.035, 0.24, hitLight.skyLight) * (1.0 - smoothstep(0.38, 0.94, hitLight.skyLight));
    let termBand = max(termSun, termSky * 0.85);
    if (termGain > 0.001 && termBand > 0.002) {
      let rimEdgeBoost = 0.72 + 0.28 * smoothstep(0.55, 0.98, abs(uSample));
      let termWarmCol = ao_v3(starCol * vec3<f32>(1.38, 0.52, 0.16));
      addCol += termWarmCol * ao_f(termBand * atmoFactor * rimEdgeBoost * 0.34 * termGain);
    }

    if (cloudGain > 0.001 && hitLight.skyLight > 0.015) {
      let dayCloudRaw = mix(vec3<f32>(0.92, 0.95, 1.0), starCol, 0.55) * (hitLight.sunVisible * 0.42);
      let termCloudRaw = starCol * vec3<f32>(1.45, 0.62, 0.24) * (termBand * 0.38);
      let ambCloudRaw = mix(vec3<f32>(0.45, 0.62, 0.90), atmoTint, 0.45) * (hitLight.skyLight * 0.06);
      let sumCloudCol = dayCloudRaw + termCloudRaw + ambCloudRaw;
      let peakC = max(sumCloudCol.x, max(sumCloudCol.y, sumCloudCol.z)) * (atmoFactor * cloudGain * outAtten);
      if (peakC > 5e-5) {
        // Slow zonal jet drift spinward (strictly 0 when reducedMotion is active).
        let cloudTheta = theta - driftS * 0.00035;
        let rossby = sin(cloudTheta * 7.0 + uSample * 3.2) * 0.18 + cos(cloudTheta * 13.0 - uSample * 2.1) * 0.09;
        let uWarped = uSample + rossby;
        let zonalEnv = 0.68 + 0.32 * cos(uWarped * 4.8);
        // When zonalEnv <= 0.42, (bandNoise * 0.68 + fineSwirl * 0.32) * zonalEnv <= 0.42 so cloudCov == 0 exactly.
        if (zonalEnv > 0.42) {
          let cc = cos(cloudTheta);
          let ss = sin(cloudTheta);
          let warpSample = aoNoise3(vec3<f32>(cc * 5.2, ss * 5.2, uWarped * 3.6 + 2.1));
          let swirlAngle = cloudTheta + (warpSample - 0.5) * 0.24;
          let sc = cos(swirlAngle);
          let ssn = sin(swirlAngle);
          let bandP = vec3<f32>(sc * 4.5, ssn * 4.5, uWarped * 6.8);
          let loBand = (0.42 / zonalEnv - 0.32) / 0.68;

          let cn0 = aoNoise3(bandP);
          let cMin0 = cn0 * 0.56;
          var cloudCov = 0.0;
          if (cMin0 + 0.44 > loBand) {
            let cn1 = aoNoise3(bandP * 2.03 + vec3<f32>(13.7, -9.2, 5.1));
            let cMin1 = cMin0 + cn1 * 0.28;
            if (cMin1 + 0.16 > loBand) {
              let bandNoise = cMin1 + aoNoise3(bandP * 4.11 + vec3<f32>(-7.3, 17.4, -11.8)) * 0.16;
              if (bandNoise > loBand) {
                let fineSwirl = aoNoise3(vec3<f32>(sc * 11.0 + warpSample * 1.4, ssn * 11.0 - warpSample * 1.4, uWarped * 10.5));
                let cloudField = (bandNoise * 0.68 + fineSwirl * 0.32) * zonalEnv;
                cloudCov = smoothstep(0.42, 0.74, cloudField) * atmoFactor;
              }
            }
          }
          if (cloudCov > 0.002) {
            addCol += ao_v3(sumCloudCol) * ao_f(cloudCov * cloudGain);
          }
        }
      }
    }
  }

  return vec4<f32>(vec3<f32>(addCol) * outAtten, 0.0);
}
