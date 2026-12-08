// M1.5 Sky Pass fragment/vertex body (`hifi-sky.wgsl`, order 240):
// Draws analytic ring arch + overview + arch's own thin air limb + `archBrightness` art dial,
// rim walls, star disc/plates/glare, and inertial starfield, composited with the Hillaire (2020)
// multi-scattering `SkyViewLUT` (seamlessly matching `apply.wgsl` at the horizon).
// Prepended with FRAME_UNIFORMS_WGSL, SKY_LIGHT_WGSL, SKY_ATMOS_WGSL, SKY_ARTIFICIAL_WGSL, and common.wgsl.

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
  // x: archBrightness, y: airThicknessM, z: isVacuum, w: unused
  hifi: vec4<f32>,
  fallback0: vec4<f32>,
  fallback1: vec4<f32>,
  fallback2: vec4<f32>,
  fallback3: vec4<f32>,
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
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.ray = nearP.xyz / nearP.w;
  return out;
}

fn hskyHash3u(p: vec3<u32>) -> u32 {
  var h = p.x * 374761393u + p.y * 668265263u + p.z * 2147483647u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return h ^ (h >> 16u);
}

fn hskyHash31(p: vec3<i32>, seed: u32) -> f32 {
  let ux = bitcast<u32>(p.x) + seed;
  let uy = bitcast<u32>(p.y) + seed * 1664525u;
  let uz = bitcast<u32>(p.z) + seed * 1013904223u;
  return f32(hskyHash3u(vec3<u32>(ux, uy, uz))) * 2.3283064365386963e-10;
}

fn hskyVnoise2(p: vec2<f32>) -> f32 {
  let i = vec2<i32>(floor(p));
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hskyHash31(vec3<i32>(i.x, i.y, 17), 9137u);
  let b = hskyHash31(vec3<i32>(i.x + 1, i.y, 17), 9137u);
  let c = hskyHash31(vec3<i32>(i.x, i.y + 1, 17), 9137u);
  let d = hskyHash31(vec3<i32>(i.x + 1, i.y + 1, 17), 9137u);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn hskyStarLayer(dIn: vec3<f32>, scale: f32, threshold: f32, pixAng: f32, seed: u32) -> vec3<f32> {
  let p = dIn * scale;
  let cell = vec3<i32>(floor(p));
  let f = fract(p);
  let h0 = hskyHash31(cell, seed);
  if (h0 < threshold) {
    return vec3<f32>(0.0);
  }
  let j = vec3<f32>(
    hskyHash31(cell, seed + 13u),
    hskyHash31(cell, seed + 29u),
    hskyHash31(cell, seed + 47u),
  ) * 0.6 + 0.2;
  let radius = max(0.08, min(0.32, pixAng * scale * 0.85));
  let core = 1.0 - smoothstep(0.0, radius, length(f - j));
  let mag = (h0 - threshold) / (1.0 - threshold);
  let lum = core * core * (0.25 + 6.5 * mag * mag * mag);
  let temp = hskyHash31(cell, seed + 71u);
  let tint = mix(
    mix(vec3<f32>(0.72, 0.84, 1.0), vec3<f32>(1.0, 0.98, 0.94), smoothstep(0.0, 0.55, temp)),
    vec3<f32>(1.0, 0.78, 0.56),
    smoothstep(0.55, 1.0, temp),
  );
  return tint * lum;
}

fn hskyStarfield(dir: vec3<f32>, ca: f32, sa: f32, pixAng: f32) -> vec3<f32> {
  let dIn = vec3<f32>(ca * dir.x - sa * dir.z, dir.y, sa * dir.x + ca * dir.z);
  var col = hskyStarLayer(dIn, 130.0, 0.992, pixAng, 101u);
  col += hskyStarLayer(dIn, 270.0, 0.9955, pixAng, 313u) * 0.45;
  let galLat = abs(dot(dIn, HSKY_GAL_NORMAL));
  if (galLat < 0.52) {
    let band = exp(-galLat * galLat * 24.0);
    let dust = hskyVnoise2(vec2<f32>(atan2(dIn.z, dIn.x) * 3.5, dIn.y * 5.0));
    col += vec3<f32>(0.012, 0.015, 0.024) * band * (0.55 + 0.9 * dust);
  }
  return col;
}

fn hskyLimbDarkening(rNorm: f32) -> f32 {
  let mu = sqrt(max(1.0 - rNorm * rNorm, 0.0));
  let om = 1.0 - mu;
  return max(0.18, 1.0 - 0.45 * om - 0.20 * om * om);
}

// Arch's own thin air limb & far-shell scattering (docs/tasks/render-atmosphere-hifi.md).
fn hskyArchOwnAir(
  cosView: f32,
  surfaceLit: f32,
  tintRGB: vec3<f32>,
  starCol: vec3<f32>,
  tau2: f32,
  archBrightness: f32,
  shadedIn: vec3<f32>,
) -> vec3<f32> {
  let archAirDepth = 1.0 - exp(-0.35 / max(cosView, 0.02));
  let archLimbCol = mix(tintRGB * vec3<f32>(0.45, 0.72, 1.0), vec3<f32>(0.55, 0.78, 1.0), 0.4);
  var col = shadedIn * (1.0 - 0.42 * archAirDepth) + archLimbCol * starCol * (archAirDepth * surfaceLit * 0.22);
  if (tau2 > 0.0) {
    let farAtmos = skyFarAtmosphere(tau2, tintRGB, starCol, surfaceLit);
    col = col * farAtmos.transmittance + farAtmos.inScatter;
  }
  return col * archBrightness;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let dir = normalize(in.ray);
  let pixAng = max(max(length(dpdx(dir)), length(dpdy(dir))), 1e-5);

  let useFrameLight = frame.light[0].y > 0.0;
  let light0 = select(sky.fallback0, frame.light[0], useFrameLight);
  let light1 = select(sky.fallback1, frame.light[1], useFrameLight);
  let light2 = select(sky.fallback2, frame.light[2], useFrameLight);
  let light3 = select(sky.fallback3, frame.light[3], useFrameLight);

  let lightKind = sky.localMeta.z;
  let starAlpha = sky.localMeta.w;
  let starCol = sky.starInfo.xyz;
  let localSunDir = sky.localSun.xyz;
  let localSunVisible = sky.localSun.w;
  let localSkyLight = sky.localMeta.x;
  let warmth = sky.localMeta.y;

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
  let tintRGB = sky.atmos.xyz;
  let archBrightness = sky.hifi.x;
  let isVacuum = sky.hifi.z > 0.5;

  // --- 1. Analytic ray-cylinder intersection ---
  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;

  var tRing: f32 = 1e20;
  var hitOuter = false;
  var bandCov: f32 = 0.0;
  var ringUNorm: f32 = 0.0;

  if (cCyl > 0.0 && a > 1e-12) {
    let sq = sqrt(max(disc, 0.0));
    let t = select(cCyl / max(sq - b, 1e-30), (b + sq) / a, b >= 0.0);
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
  let hitRing = bandCov > 0.0;

  // --- 2. Analytic rim walls ---
  var tWall: f32 = 1e20;
  var hitWall = false;
  var wallCov: f32 = 0.0;
  var wallHOverR: f32 = 0.0;
  var wallHNorm: f32 = 0.0;
  var wallSideSign: f32 = 1.0;
  var wallPhi: f32 = 0.0;
  var tWallPlane: f32 = 1e20;

  if (abs(dir.y) > 1e-9) {
    let outSign = select(-1.0, 1.0, dir.y > 0.0);
    let tp = ((outSign - u0Norm) * halfWOverR) / dir.y;
    if (tp > 0.0) {
      tWallPlane = tp;
      if (wallOverR > 0.0 && abs(u0Norm) <= 1.0 && tp < tRing) {
        let wqx = tp * dir.x;
        let wqz = tp * dir.z - rc;
        let rq = sqrt(wqx * wqx + wqz * wqz);
        let wallH = (cCyl + tp * (2.0 * b - a * tp)) / (1.0 + rq);
        let wallAA = max(tp * pixAng * 0.75, wallOverR * 1e-4);
        if (wallH >= 0.0 && wallH <= wallOverR + wallAA) {
          let cov = 1.0 - smoothstep(wallOverR - wallAA, wallOverR + wallAA, wallH);
          if (cov > 0.0) {
            tWall = tp;
            hitWall = true;
            wallCov = cov;
            wallHOverR = wallH;
            wallHNorm = clamp(wallH / wallOverR, 0.0, 1.0);
            wallSideSign = outSign;
            wallPhi = atan2(wqx, -wqz);
          }
        }
      }
    }
  }

  let tEnd = select(select(1e20, tRing, hitRing), tWall, hitWall && wallCov > 0.5);
  let hitInnerOrWall = (hitWall && wallCov > 0.5) || (hitRing && !hitOuter);

  // --- 3. Near/far slab airmasses ---
  var m1: f32 = 0.0;
  var m2: f32 = 0.0;
  var tSlabNear: f32 = 0.0;
  if (airOverR > 0.0) {
    let discAir = b * b - a * cAir;
    if (eh >= 0.0 && eh < airOverR && abs(u0Norm) <= 1.0) {
      if (b <= 0.0 || discAir <= 0.0 || a <= 1e-12) {
        tSlabNear = min(tEnd, tWallPlane);
        if (hitInnerOrWall) {
          // The ray never leaves the air. The SkyView lookup (section 6) covers the first
          // tNear of it; what lies past both that and the ray's highest point is far haze.
          // At the ray that grazes the top of the air, tHigh equals tReenter below, so m2
          // is continuous there. It used to step from 0, which drew a straight seam
          // across the base of the arch on small rings.
          let tHigh = select(0.0, b / a, b > 0.0 && a > 1e-12);
          let tNear = hifiNearCoveredDist(eh * frame.ring.x, dir.z, sky.hifi.y) / frame.ring.x;
          m2 = max(0.0, tEnd - max(tHigh, tNear)) / airOverR;
        }
      } else {
        let sd = sqrt(discAir);
        let tExit = cAir / max(b + sd, 1e-30);
        let tReenter = (b + sd) / a;
        tSlabNear = min(tExit, min(tEnd, tWallPlane));
        if (hitInnerOrWall && tEnd > tReenter) {
          let hHit = select(0.0, wallHOverR, hitWall && wallCov > 0.5);
          let farRemFrac = max(0.0, 1.0 - hHit / airOverR);
          let sqHit = sqrt(max(b * b + a * (cCyl - hHit * (2.0 - hHit)), 0.0));
          m2 = (farRemFrac * (2.0 - airOverR - hHit)) / max(sqHit + sd, 1e-12);
        }
      }
      m1 = max(tSlabNear, 0.0) / airOverR;
    } else if (hitInnerOrWall && a > 1e-12 && discAir >= 0.0) {
      let sd = sqrt(discAir);
      if (cAir <= 0.0 || b > 0.0) {
        let hHit = select(0.0, wallHOverR, hitWall && wallCov > 0.5);
        let farRemFrac = max(0.0, 1.0 - hHit / airOverR);
        let sqHit = sqrt(max(b * b + a * (cCyl - hHit * (2.0 - hHit)), 0.0));
        m2 = (farRemFrac * (2.0 - airOverR - hHit)) / max(sqHit + sd, 1e-12);
      }
    }
  }
  let tau1 = max(m1, 0.0) * verticalTau;
  let tau2 = max(m2, 0.0) * verticalTau;

  // --- 4. Shade arch / rim wall / outer hull ---
  var surfaceCol = vec3<f32>(0.0);
  var surfaceLit: f32 = 0.0;
  var surfaceCov: f32 = 0.0;
  var archViewCos: f32 = 1.0;

  if (hitWall) {
    let wallSNorm = fract(camSNorm + wallPhi * HSKY_INV_TWO_PI);
    let wallLight = lightSampleAtVec4x4(light0, light1, light2, light3, wallSNorm, wallSideSign);
    surfaceLit = wallLight.sunVisible;
    let sTex = wallSNorm * max(sky.overview.x * 0.25, 32.0);
    let strata = 0.5 + 0.5 * hskyVnoise2(vec2<f32>(sTex, wallHNorm * 16.0));
    let inAirFrac = 1.0 - smoothstep(airOverR * 0.65, airOverR * 1.45, wallHOverR);
    let baseRock = mix(vec3<f32>(0.06, 0.065, 0.075), vec3<f32>(0.11, 0.115, 0.125), strata);
    let vacuumWall = mix(vec3<f32>(0.025, 0.03, 0.045), vec3<f32>(0.05, 0.058, 0.078), strata);
    let rock = mix(vacuumWall, baseRock, inAirFrac);
    let wallNdotL = max(0.15, 0.35 + 0.65 * (-wallSideSign * wallLight.sunDirLocal.y + 0.35 * wallLight.sunDirLocal.z));
    let wallDiffuse = starCol * (wallLight.sunVisible * wallNdotL * 0.32 + wallLight.skyLight * 0.12 * inAirFrac);
    let ambient = tintRGB * vec3<f32>(0.014, 0.02, 0.034) * inAirFrac + vec3<f32>(0.004, 0.006, 0.01);
    surfaceCol = rock * (wallDiffuse + ambient);
    surfaceCov = wallCov;
  } else if (hitRing) {
    let qx = tRing * dir.x;
    let qz = tRing * dir.z - rc;
    let phi = atan2(qx, -qz);
    let sNorm = fract(camSNorm + phi * HSKY_INV_TWO_PI);
    let uSample = clamp(ringUNorm, -1.0, 1.0);
    let uv = vec2<f32>(sNorm, uSample * 0.5 + 0.5);

    if (hitOuter) {
      let outerN = normalize(vec3<f32>(qx, 0.0, qz));
      let ndl = max(dot(outerN, localSunDir), 0.0);
      surfaceCol = vec3<f32>(0.11, 0.12, 0.14) * (starCol * (0.04 + 0.55 * ndl) + vec3<f32>(0.008, 0.01, 0.015));
      surfaceCov = bandCov;
    } else {
      let duTex = tRing * pixAng * rOverHalfW * 0.5 * sky.overview.y;
      let dsTex = max(tRing * pixAng * HSKY_INV_TWO_PI, 1e-6) * sky.overview.x;
      let lod = clamp(log2(max(max(dsTex, duTex), 1.0)), 0.0, sky.overview.z);
      let ov = textureSampleLevel(overviewAlbedo, overviewSampler, uv, lod);
      let albedo = ov.rgb;
      let waterMask = ov.a;
      let farArchMix = smoothstep(0.05, 0.25, tRing);

      let cylN = normalize(vec3<f32>(-qx, 0.0, -qz));
      archViewCos = max(0.02, dot(cylN, -dir));

      let hitLight = lightSampleAtVec4x4(light0, light1, light2, light3, sNorm, uSample);
      let sL = hitLight.sunDirLocal;
      let ndl = max(sL.z, 0.0);
      let ambFloor = mix(0.18, 0.06, farArchMix);
      let diffuseTerm = hitLight.sunVisible * (ambFloor + (1.0 - ambFloor) * ndl);
      let sunScale = mix(1.15, 2.55, farArchMix);
      let skyBounce = hitLight.skyLight * mix(0.16, 0.07, farArchMix) * mix(vec3<f32>(0.55, 0.72, 1.0), tintRGB, 0.5);
      let nightFill = vec3<f32>(0.008, 0.011, 0.018);

      var spec: f32 = 0.0;
      if (waterMask > 0.001 && hitLight.sunVisible > 0.001 && sL.z > 0.0) {
        let sunCam = normalize(vec3<f32>(-qz * sL.x - qx * sL.z, sL.y, qx * sL.x - qz * sL.z));
        let halfVec = normalize(sunCam - dir);
        let ndv = max(dot(cylN, -dir), 0.0);
        let ndh = max(dot(cylN, halfVec), 0.0);
        let omv = 1.0 - ndv;
        let omv2 = omv * omv;
        let fresnel = 0.02 + 0.98 * (omv2 * omv2 * omv);
        let h2 = ndh * ndh;
        let h4 = h2 * h2;
        let h8 = h4 * h4;
        let h64 = h8 * h8 * h8 * h8 * h8 * h8 * h8 * h8;
        spec = waterMask * hitLight.sunVisible * sL.z * (0.05 + 0.95 * fresnel) * (h64 * h8 * 1.8 + h8 * h2 * 0.14);
      }

      surfaceCol = albedo * (starCol * diffuseTerm * sunScale + starCol * skyBounce + nightFill) + starCol * spec;
      surfaceLit = hitLight.sunVisible * (0.35 + 0.65 * max(sL.z, 0.0));
      surfaceCov = bandCov;
    }
  }

  var spaceCol = vec3<f32>(0.0);
  if (surfaceCov < 0.999) {
    spaceCol = hskyStarfield(dir, sky.rotInv.x, sky.rotInv.y, pixAng);
  }

  var col = spaceCol;
  if (surfaceCov > 0.0) {
    var shaded = surfaceCol;
    if (hitWall) {
      if (!isVacuum && tau2 > 0.0) {
        let farAtmos = skyFarAtmosphere(tau2, tintRGB, starCol, surfaceLit);
        shaded = shaded * farAtmos.transmittance + farAtmos.inScatter;
      }
    } else if (!hitOuter) {
      if (!isVacuum) {
        shaded = hskyArchOwnAir(archViewCos, surfaceLit, tintRGB, starCol, tau2, archBrightness, shaded);
      } else {
        shaded *= archBrightness;
      }
    }
    col = mix(spaceCol, shaded, surfaceCov);
  }

  // --- 5. Star disc / shadow plates / orbital / artificial ---
  var sunCos: f32 = 0.0;
  var glare = vec3<f32>(0.0);

  if (lightKind < 0.5) {
    let starAxisDir = sky.starAxis.xyz;
    let cosStar = clamp(dot(dir, starAxisDir), -1.0, 1.0);
    sunCos = cosStar;
    let ang = acos(cosStar);
    let effAlpha = sky.starAux.x;
    let eclipseAmt = sky.starAux.y;
    let gCore = exp(-(ang * ang) / (effAlpha * effAlpha * 24.0)) * 1.45;
    if (ang < effAlpha * 1.4 && !(hitWall && wallCov > 0.5) && !(hitRing && bandCov > 0.5)) {
      let discCov = 1.0 - smoothstep(effAlpha - pixAng * 0.9, effAlpha + pixAng * 0.9, ang);
      if (discCov > 0.0) {
        let ld = hskyLimbDarkening(clamp(ang / max(effAlpha, 1e-5), 0.0, 1.0));
        col = mix(col, starCol * (38.0 * ld * localSunVisible), discCov);
      }
    }
    let dayGlare = (gCore + 0.009 / (ang + 0.012)) * localSunVisible;
    glare = starCol * (dayGlare + exp(-max(ang - effAlpha, 0.0) / (effAlpha * 4.0)) * (0.12 + 0.88 * eclipseAmt) * 0.35);
  } else if (lightKind < 1.5) {
    let sDir = sky.starAxis.xyz;
    let cosStar = clamp(dot(dir, sDir), -1.0, 1.0);
    sunCos = cosStar;
    let ang = acos(cosStar);
    let glareBase = sky.starAux.z;
    let lowWarm = sky.starAux.w;
    let vis = select(1.0, 0.0, hitWall || (hitRing && bandCov > 0.5));
    if (ang < starAlpha + pixAng * 0.9 && vis > 0.0) {
      let discCov = (1.0 - smoothstep(starAlpha - pixAng * 0.9, starAlpha + pixAng * 0.9, ang)) * vis;
      if (discCov > 0.0) {
        let ld = hskyLimbDarkening(clamp(ang / max(starAlpha, 1e-5), 0.0, 1.0));
        let lowSun = 1.0 - smoothstep(0.0, 0.28, max(sDir.z, 0.0));
        let horizonTint = mix(starCol, vec3<f32>(1.0, 0.46, 0.18), lowSun * 0.72);
        col = mix(col, mix(horizonTint, vec3<f32>(1.0), ld * 0.45) * (36.0 * ld), discCov);
      }
    }
    let gCore = exp(-(ang * ang) / (starAlpha * starAlpha * 28.0)) * 1.8;
    let gAmt = (gCore + 0.011 / (ang + 0.011)) * glareBase * select(1.0, 0.25, hitWall || hitRing);
    glare = mix(starCol, vec3<f32>(1.0, 0.58, 0.28), lowWarm * 0.55) * gAmt;
  } else {
    let artRes = evalArtificialSourcePrecomputed(
      dir, rc, u0OverR, camSNorm, tEnd, surfaceCov, pixAng, starCol,
      sky.starAxis.xyz, sky.starAxis.w, sky.starAux.x, sky.starInfo.w,
      warmth, sky.starAux.z, sky.starAux.w, light1, light2, light3, col,
    );
    col = artRes.col;
    glare = artRes.glare;
    sunCos = artRes.sunCos;
  }

  // --- 6. Near flat-slab atmosphere from Hillaire multi-scattering SkyViewLUT ---
  if (!isVacuum && tau1 > 0.0 && eh < airOverR && abs(u0Norm) <= 1.0) {
    let sv = hifiSampleSkyView(skyViewTex, lutSampler, dir);
    let fullDist = hifiLutSlabDist(eh * frame.ring.x, dir.z, sky.hifi.y);
    let actualDist = tSlabNear * frame.ring.x;
    var svT = sv.a;
    var svL = sv.rgb;
    if (fullDist > 1.0 && actualDist < fullDist * 0.995) {
      let frac = clamp(actualDist / fullDist, 0.0, 1.0);
      svT = pow(max(sv.a, 1e-4), frac);
      svL = sv.rgb * select(frac, (1.0 - svT) / (1.0 - sv.a), sv.a < 0.99);
    }
    let starFade = select(1.0, 1.0 - clamp(localSkyLight * 1.25 * (1.0 - svT * 0.5), 0.0, 0.96), surfaceCov <= 0.01);
    col = col * starFade * svT + svL + glare * (0.25 + 0.75 * svT);
  } else {
    col += glare;
  }

  return vec4<f32>(max(col, vec3<f32>(0.0)), 1.0);
}
