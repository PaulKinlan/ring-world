// Full-screen analytic sky pass (order 100, writes no depth).
// Prepended with FRAME_UNIFORMS_WGSL, SKY_LIGHT_WGSL, and SKY_ATMOS_WGSL in pass.ts.
//
// Precision (docs/design/21 rule 5): all coordinates here are dimensionless angles and
// ratios relative to the ring radius R and camera position, precomputed in float64 on CPU.
// Local frame: +x = +s (spinward), +y = +u (across), +z = +h (up toward ring axis).

const SKY_PI: f32 = 3.141592653589793;
const SKY_TWO_PI: f32 = 6.283185307179586;
const SKY_INV_TWO_PI: f32 = 0.15915494309189535;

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
  // Fallback 16-float light block (identical to FrameUniforms.light) when frame.light[0].y <= 0.
  fallbackLight: array<vec4<f32>, 4>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sky: SkyUniforms;
@group(0) @binding(2) var overviewAlbedo: texture_2d<f32>;
@group(0) @binding(3) var overviewHeights: texture_2d<f32>;
@group(0) @binding(4) var overviewSampler: sampler;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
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

fn vnoise2(p: vec2<f32>) -> f32 {
  let i = vec2<i32>(floor(p));
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<i32>(1, 0));
  let c = hash21(i + vec2<i32>(0, 1));
  let d = hash21(i + vec2<i32>(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn starLayer(dInertial: vec3<f32>, scale: f32, threshold: f32, pixAng: f32, seed: u32) -> vec3<f32> {
  let p = dInertial * scale;
  let cell = vec3<i32>(floor(p));
  let f = fract(p);
  let h0 = hash31(cell, seed);
  if (h0 < threshold) {
    return vec3<f32>(0.0);
  }
  // Jitter star centre inside cell so no grid alignment is visible.
  let jx = hash31(cell, seed + 13u) * 0.6 + 0.2;
  let jy = hash31(cell, seed + 29u) * 0.6 + 0.2;
  let jz = hash31(cell, seed + 47u) * 0.6 + 0.2;
  let delta = f - vec3<f32>(jx, jy, jz);
  let dist = length(delta);
  let radius = max(0.08, min(0.32, pixAng * scale * 0.85));
  let core = 1.0 - smoothstep(0.0, radius, dist);
  let mag = (h0 - threshold) / (1.0 - threshold);
  let lum = core * core * (0.25 + 6.5 * mag * mag * mag);
  // Subtle blackbody temperature tint (cool blue-white O/B -> warm amber K/M).
  let temp = hash31(cell, seed + 71u);
  let tint = mix(
    mix(vec3<f32>(0.72, 0.84, 1.0), vec3<f32>(1.0, 0.98, 0.94), smoothstep(0.0, 0.55, temp)),
    vec3<f32>(1.0, 0.78, 0.56),
    smoothstep(0.55, 1.0, temp),
  );
  return tint * lum;
}

fn evalStarfield(dir: vec3<f32>, inertialAngle: f32, pixAng: f32) -> vec3<f32> {
  let ca = cos(inertialAngle);
  let sa = sin(inertialAngle);
  let dIn = vec3<f32>(ca * dir.x - sa * dir.z, dir.y, sa * dir.x + ca * dir.z);

  var col = starLayer(dIn, 130.0, 0.992, pixAng, 101u);
  col += starLayer(dIn, 270.0, 0.9955, pixAng, 313u) * 0.45;

  // Faint galactic plane band tilted in the inertial celestial frame.
  let galNormal = normalize(vec3<f32>(0.28, 0.84, 0.46));
  let galLat = abs(dot(dIn, galNormal));
  let band = exp(-galLat * galLat * 24.0);
  let dust = vnoise2(vec2<f32>(atan2(dIn.z, dIn.x) * 3.5, dIn.y * 5.0));
  col += vec3<f32>(0.012, 0.015, 0.024) * band * (0.55 + 0.9 * dust);
  return col;
}

// --- Star disc with quadratic Eddington limb darkening & eclipse corona ---

fn limbDarkening(rNorm: f32) -> f32 {
  let mu = sqrt(max(1.0 - rNorm * rNorm, 0.0));
  let om = 1.0 - mu;
  return max(0.18, 1.0 - 0.45 * om - 0.20 * om * om);
}

// --- Main fragment shader ---

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  // Compute NDC from framebuffer pixel centre (top-left = (-1, +1), bottom-right = (+1, -1)).
  let ndc = vec2<f32>(
    fragPos.x * frame.viewport.z * 2.0 - 1.0,
    1.0 - fragPos.y * frame.viewport.w * 2.0,
  );
  // Unproject ray from camera-relative inverse view-projection (reversed Z: depth 1 = near plane).
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let dir = normalize(nearP.xyz / nearP.w);
  // Pixel angular footprint in radians, evaluated in uniform control flow.
  let pixAng = max(max(length(dpdx(dir)), length(dpdy(dir))), 1e-5);

  // Select live @arcward/light block when populated, else fallback packed from RingSpec.
  let useFrameLight = frame.light[0].y > 0.0;
  let light0 = select(sky.fallbackLight[0], frame.light[0], useFrameLight);
  let light1 = select(sky.fallbackLight[1], frame.light[1], useFrameLight);
  let light2 = select(sky.fallbackLight[2], frame.light[2], useFrameLight);
  let lightKind = light0.x;
  let starAlpha = max(select(frame.sunColor.w, light0.y, light0.y > 0.0), 1e-5);
  let starCol = select(vec3<f32>(1.0, 0.92, 0.85), frame.sunColor.rgb, dot(frame.sunColor.rgb, frame.sunColor.rgb) > 1e-6);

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
  let tintRGB = sky.atmos.xyz;
  let inertialAngle = sky.atmos.w;

  // --- 1. Analytic ray-cylinder intersection (inner habitable surface + outer hull when outside) ---
  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;

  var tRing: f32 = 1e20;
  var hitOuter = false;
  var bandCov: f32 = 0.0;
  var ringUNorm: f32 = 0.0;

  if (cCyl > 0.0) {
    if (a > 1e-12) {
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

  // --- 2. Analytic rim walls at u = +/- W/2 up to rimWallHeightM (with sub-pixel top AA) ---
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
    }

    if (wallOverR > 0.0) {
      for (var si: i32 = 0; si < 2; si = si + 1) {
        let sideSign = select(1.0, -1.0, si == 0);
        let tw = ((sideSign - u0Norm) * halfWOverR) / dir.y;
        if (tw > 0.0 && tw < tWall && tw < tRing) {
          let wqx = tw * dir.x;
          let wqz = tw * dir.z - rc;
          let rq = sqrt(wqx * wqx + wqz * wqz);
          // Cancellation-free 1 - rq = (cCyl + tw * (2b - a*tw)) / (1 + rq)
          let wallH = (cCyl + tw * (2.0 * b - a * tw)) / (1.0 + rq);
          let wallAA = max(tw * pixAng * 0.75, wallOverR * 1e-4);
          if (wallH >= 0.0 && wallH <= wallOverR + wallAA) {
            let cov = 1.0 - smoothstep(wallOverR - wallAA, wallOverR + wallAA, wallH);
            if (cov > 0.0) {
              tWall = tw;
              hitWall = true;
              wallCov = cov;
              wallHOverR = wallH;
              wallHNorm = clamp(wallH / wallOverR, 0.0, 1.0);
              wallSideSign = sideSign;
              wallPhi = atan2(wqx, -wqz);
            }
          }
        }
      }
    }
  }

  let tEnd = select(select(1e20, tRing, hitRing), tWall, hitWall && wallCov > 0.5);
  let hitInnerOrWall = (hitWall && wallCov > 0.5) || (hitRing && !hitOuter);

  // --- 3. Air path airmasses through near slab (m1) and far arch air shell (m2) ---
  // Cancellation-free far-shell identity:
  //   (tHit - tAirBoundary) / airOverR = (1 - hHit/air) * (2 - air - hHit) / (sqHit + sqAir)
  // Avoids f32 catastrophic subtraction when airOverR ~ 1.96e-7 on a great ring.
  var m1: f32 = 0.0;
  var m2: f32 = 0.0;
  if (airOverR > 0.0) {
    let discAir = b * b - a * cAir;
    let hHit = select(0.0, wallHOverR, hitWall && wallCov > 0.5);
    let farRemFrac = max(0.0, 1.0 - hHit / airOverR);
    let sqHit = sqrt(max(b * b + a * (cCyl - hHit * (2.0 - hHit)), 0.0));
    if (eh >= 0.0 && eh < airOverR && abs(u0Norm) <= 1.0) {
      if (b <= 0.0 || discAir <= 0.0 || a <= 1e-12) {
        m1 = min(tEnd, tWallPlane) / airOverR;
      } else {
        let sd = sqrt(discAir);
        let tExit = cAir / max(b + sd, 1e-30);
        let tReenter = (b + sd) / a;
        m1 = min(tExit, min(tEnd, tWallPlane)) / airOverR;
        if (hitInnerOrWall && tEnd > tReenter) {
          m2 = (farRemFrac * (2.0 - airOverR - hHit)) / max(sqHit + sd, 1e-12);
        }
      }
    } else if (hitInnerOrWall && a > 1e-12 && discAir >= 0.0) {
      let sd = sqrt(discAir);
      if (cAir <= 0.0 || b > 0.0) {
        m2 = (farRemFrac * (2.0 - airOverR - hHit)) / max(sqHit + sd, 1e-12);
      }
    }
  }
  let tau1 = max(m1, 0.0) * verticalTau;
  let tau2 = max(m2, 0.0) * verticalTau;

  // --- 4. Local camera light & background starfield ---
  let localLight = lightSampleAtVec4(light0, light1, light2, camSNorm, clamp(u0Norm, -1.0, 1.0));
  let spaceCol = evalStarfield(dir, inertialAngle, pixAng);

  // --- 5. Shade surface hit (rim wall, inner ring arch, or outer ring hull) ---
  var surfaceCol = spaceCol;
  var surfaceLit: f32 = 0.0;
  var surfaceCov: f32 = 0.0;

  if (hitWall) {
    let wallSNorm = fract(camSNorm + wallPhi * SKY_INV_TWO_PI);
    let wallLight = lightSampleAtVec4(light0, light1, light2, wallSNorm, wallSideSign);
    surfaceLit = wallLight.sunVisible;
    // Stratified cliff & megastructure buttresses rising out of the air layer into vacuum.
    let sTex = wallSNorm * max(sky.overview.x * 0.25, 32.0);
    let strata = 0.5 + 0.5 * vnoise2(vec2<f32>(sTex, wallHNorm * 16.0));
    let buttress = 0.5 + 0.5 * vnoise2(vec2<f32>(sTex * 3.5, wallHNorm * 6.0));
    // Lower wall (inside air) is weathered mountain sediment; upper wall (in vacuum) is dark foundation alloy/basalt.
    let inAirFrac = 1.0 - smoothstep(airOverR * 0.65, airOverR * 1.45, wallHOverR);
    let baseRock = mix(vec3<f32>(0.15, 0.14, 0.14), vec3<f32>(0.27, 0.25, 0.23), strata);
    let vacuumWall = mix(vec3<f32>(0.08, 0.09, 0.115), vec3<f32>(0.16, 0.175, 0.21), strata * 0.55 + buttress * 0.45);
    var rock = mix(vacuumWall, baseRock, inAirFrac);
    // Thin glacial frost shelf near the top of the atmosphere layer.
    let frostD = (wallHOverR - airOverR * 0.72) / max(airOverR * 0.28, 1e-6);
    let frostBand = exp(-(frostD * frostD));
    rock = mix(rock, vec3<f32>(0.68, 0.74, 0.82), frostBand * 0.35);
    // Subtle sunlit metallic crest at the very rim lip.
    let lipGlint = smoothstep(0.985, 1.0, wallHNorm) * 0.18;
    // Inward wall normal points toward centre line (-wallSideSign along y).
    let wallNdotL = max(0.18, 0.45 + 0.55 * (-wallSideSign * wallLight.sunDirLocal.y + 0.35 * wallLight.sunDirLocal.z));
    let wallDiffuse = starCol * (wallLight.sunVisible * wallNdotL * 0.85 + wallLight.skyLight * 0.12 * inAirFrac);
    let ambient = tintRGB * vec3<f32>(0.012, 0.016, 0.026) * inAirFrac + vec3<f32>(0.004, 0.005, 0.008);
    surfaceCol = rock * (wallDiffuse + ambient) + starCol * (lipGlint * wallLight.sunVisible);
    surfaceCov = wallCov;
  } else if (hitRing) {
    let qx = tRing * dir.x;
    let qz = tRing * dir.z - rc;
    let phi = atan2(qx, -qz);
    let sNorm = fract(camSNorm + phi * SKY_INV_TWO_PI);
    let uSample = clamp(ringUNorm, -1.0, 1.0);
    let uv = vec2<f32>(sNorm, uSample * 0.5 + 0.5);

    if (hitOuter) {
      // Exterior foundation hull seen when flying past the ring (h > 2R).
      let outerN = normalize(vec3<f32>(qx, 0.0, qz));
      let sunDirCam = localLight.sunDirLocal;
      let ndl = max(dot(outerN, sunDirCam), 0.0);
      let panel = 0.82 + 0.18 * vnoise2(vec2<f32>(sNorm * 128.0, uSample * 8.0));
      let hull = vec3<f32>(0.11, 0.12, 0.14) * panel;
      surfaceCol = hull * (starCol * (0.04 + 0.55 * ndl) + vec3<f32>(0.008, 0.01, 0.015));
      surfaceLit = 0.0;
      surfaceCov = bandCov;
    } else {
      // Mip level matched to pixel footprint so hairline arches never shimmer.
      let duTex = tRing * pixAng * rOverHalfW * 0.5 * sky.overview.y;
      let dsTex = max(tRing * pixAng * SKY_INV_TWO_PI, 1e-6) * sky.overview.x;
      let lod = clamp(log2(max(max(dsTex, duTex), 1.0)), 0.0, sky.overview.z);
      let ov = textureSampleLevel(overviewAlbedo, overviewSampler, uv, lod);
      let albedo = ov.rgb;
      let waterMask = ov.a;

      // Subtle height-gradient relief from overview heightmap (visible on tuned/small arches).
      let invW = 1.0 / max(sky.overview.x, 1.0);
      let invH = 1.0 / max(sky.overview.y, 1.0);
      let hL = textureSampleLevel(overviewHeights, overviewSampler, uv - vec2<f32>(invW, 0.0), 0.0).r;
      let hR = textureSampleLevel(overviewHeights, overviewSampler, uv + vec2<f32>(invW, 0.0), 0.0).r;
      let hD = textureSampleLevel(overviewHeights, overviewSampler, uv - vec2<f32>(0.0, invH), 0.0).r;
      let hU = textureSampleLevel(overviewHeights, overviewSampler, uv + vec2<f32>(0.0, invH), 0.0).r;
      let reliefScale = clamp(1.0 - lod * 0.25, 0.0, 1.0) * (1.0 - waterMask);
      let slopeS = clamp((hL - hR) * 0.00018, -0.45, 0.45) * reliefScale;
      let slopeU = clamp((hD - hU) * 0.00018, -0.45, 0.45) * reliefScale;

      let hitLight = lightSampleAtVec4(light0, light1, light2, sNorm, uSample);
      let sL = hitLight.sunDirLocal;
      let hitNLocal = normalize(vec3<f32>(slopeS, slopeU, 1.0));
      let ndl = max(dot(hitNLocal, sL), 0.0);
      // Slight forward wrap near orbital terminator so the curving arch feels atmospheric.
      let diffuseTerm = hitLight.sunVisible * (0.18 + 0.82 * ndl);
      let skyBounce = hitLight.skyLight * 0.16 * mix(vec3<f32>(0.55, 0.72, 1.0), tintRGB, 0.5);
      let nightFill = vec3<f32>(0.008, 0.011, 0.018);

      // Physical specular ocean glint in camera-local frame.
      let cylN = normalize(vec3<f32>(-qx, 0.0, -qz));
      let sunCam = normalize(vec3<f32>(-qz * sL.x - qx * sL.z, sL.y, qx * sL.x - qz * sL.z));
      let viewCam = -dir;
      let halfVec = normalize(sunCam + viewCam);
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
      let spec = waterMask * hitLight.sunVisible * max(sL.z, 0.0) *
        (0.05 + 0.95 * fresnel) * (h64 * h8 * 1.8 + h8 * h2 * 0.14);

      surfaceCol = albedo * (starCol * diffuseTerm * 1.15 + starCol * skyBounce + nightFill) +
        starCol * spec;
      surfaceLit = hitLight.sunVisible * (0.35 + 0.65 * max(sL.z, 0.0));
      surfaceCov = bandCov;
    }
  }

  // Apply far-arch thin blue atmospheric limb to the ring/wall hit, then blend with space via bandCov.
  var col = spaceCol;
  if (surfaceCov > 0.0) {
    var shaded = surfaceCol;
    if (tau2 > 0.0 && !hitOuter) {
      let farAtmos = skyFarAtmosphere(tau2, tintRGB, starCol, surfaceLit);
      shaded = shaded * farAtmos.transmittance + farAtmos.inScatter;
    }
    col = mix(spaceCol, shaded, surfaceCov);
  }

  // --- 6. Star disc (limb darkening), eclipse corona, shadow plate ring, or artificial light ---
  var sunCos: f32 = 0.0;
  var glare = vec3<f32>(0.0);
  var warmth: f32 = 0.0;

  if (lightKind < 0.5) {
    // Scheme A: Central star at (0, -u0OverR, rc) + inner ring of orbiting shadow plates.
    // Includes camera across-ring offset u0OverR so the disc aligns with eclipse plates even at the rim.
    let toStar = vec3<f32>(0.0, -u0OverR, rc);
    let starDist = length(toStar);
    let starAxisDir = toStar / max(starDist, 1e-5);
    let cosStar = clamp(dot(dir, starAxisDir), -1.0, 1.0);
    sunCos = cosStar;
    let ang = acos(cosStar);
    // Angular radius as seen from current camera distance starDist * R.
    let effAlpha = clamp(starAlpha / max(starDist, 0.05), 1e-5, 0.45);

    let count = light1.x;
    let pOverR = light1.y;
    let halfLen = light1.z;
    let slotPhase0 = light1.w;
    let slotAngle = light2.x;

    var nearPlateCov: f32 = 0.0;
    var nearPlateEdge: f32 = 0.0;
    var farPlateCov: f32 = 0.0;
    var farPlateEdge: f32 = 0.0;

    if (count > 0.0 && pOverR > 0.0 && a > 1e-12) {
      let cPlate = rc * rc - pOverR * pOverR;
      let dp = b * b - a * cPlate;
      if (dp > 0.0) {
        let sd = sqrt(dp);
        let zp = halfWOverR * pOverR + 1.6 * starAlpha * max(0.0, 1.0 - pOverR);

        // Near shadow plate (between camera and star): dark opaque band with delicate sunlit edges.
        let tNear = (b - sd) / a;
        if (tNear > 0.0 && tNear < tEnd) {
          let pp = vec3<f32>(tNear * dir.x, u0OverR + tNear * dir.y, tNear * dir.z - rc);
          let th = atan2(pp.x, -pp.z);
          let sPlate = fract(camSNorm + th * SKY_INV_TWO_PI);
          let fSlot = fract(slotPhase0 - count * sPlate + 0.5) - 0.5;
          let deltaAng = abs(fSlot) * slotAngle;
          let angAA = max(pixAng * (tNear / max(pOverR, 0.05)) * 1.1, 1e-4);
          let uAA = max(pixAng * tNear * 1.1, 1e-5);
          let covAng = 1.0 - smoothstep(halfLen - angAA, halfLen + angAA, deltaAng);
          let covU = 1.0 - smoothstep(zp - uAA, zp + uAA, abs(pp.y));
          nearPlateCov = covAng * covU;
          // Razor-crisp 2 px lit rim edges along the shadow plate's silhouette.
          let angEdgeBand = smoothstep(halfLen - angAA * 2.2, halfLen, deltaAng) * covAng;
          let uEdgeBand = smoothstep(zp - uAA * 2.2, zp, abs(pp.y)) * covU;
          nearPlateEdge = clamp(max(angEdgeBand * covU, uEdgeBand * covAng), 0.0, 1.0);
        }

        // Far shadow plate (behind the star, in front of opposite arch): sunlit inner face.
        let tFar = (b + sd) / a;
        if (tFar > 0.0 && tFar < tEnd) {
          let pp = vec3<f32>(tFar * dir.x, u0OverR + tFar * dir.y, tFar * dir.z - rc);
          let th = atan2(pp.x, -pp.z);
          let sPlate = fract(camSNorm + th * SKY_INV_TWO_PI);
          let fSlot = fract(slotPhase0 - count * sPlate + 0.5) - 0.5;
          let deltaAng = abs(fSlot) * slotAngle;
          let angAA = max(pixAng * (tFar / max(pOverR, 0.05)) * 1.1, 1e-4);
          let uAA = max(pixAng * tFar * 1.1, 1e-5);
          let covAng = 1.0 - smoothstep(halfLen - angAA, halfLen + angAA, deltaAng);
          let covU = 1.0 - smoothstep(zp - uAA, zp + uAA, abs(pp.y));
          farPlateCov = covAng * covU;
          let uEdgeBand = smoothstep(zp - uAA * 2.2, zp, abs(pp.y)) * covU;
          farPlateEdge = clamp(uEdgeBand * covAng, 0.0, 1.0);
        }
      }
    }

    // Draw far plate (behind star, in front of opposite arch).
    if (farPlateCov > 0.0) {
      let farPlateCol = starCol * (0.06 + 0.14 * farPlateEdge) + vec3<f32>(0.008, 0.01, 0.014);
      col = mix(col, farPlateCol, farPlateCov);
    }

    // Draw central star disc with quadratic limb darkening (in front of far plate & arch, behind near plate).
    let starDiscCov = 1.0 - smoothstep(effAlpha - pixAng * 0.9, effAlpha + pixAng * 0.9, ang);
    if (starDiscCov > 0.0) {
      let rNorm = clamp(ang / effAlpha, 0.0, 1.0);
      let ld = limbDarkening(rNorm);
      // Warm rim tint from Eddington limb darkening, hot core.
      let discTint = mix(starCol * vec3<f32>(1.0, 0.84, 0.68), vec3<f32>(1.0), ld * 0.55);
      let discCol = discTint * (38.0 * ld);
      col = mix(col, discCol, starDiscCov);
    }

    // Draw near shadow plate over both arch and star: dark silhouette with sunlit rim edges.
    if (nearPlateCov > 0.0) {
      let forwardGlow = 0.06 + 1.35 * exp(-ang * 9.0);
      let plateBase = vec3<f32>(0.004, 0.005, 0.008);
      let edgeLight = starCol * (nearPlateEdge * forwardGlow);
      col = mix(col, plateBase + edgeLight, nearPlateCov);
    }

    // Solar glare + organic eclipse corona (streamers + diamond ring when a plate covers the star).
    let eclipseAmt = 1.0 - localLight.sunVisible;
    let penumbra = 4.0 * localLight.sunVisible * eclipseAmt; // peaks at 1.0 during partial eclipse
    let dayGlare = (exp(-(ang * ang) / (effAlpha * effAlpha * 24.0)) * 1.45 + 0.009 / (ang + 0.012)) *
      localLight.sunVisible;

    // Asymmetric solar corona halo & subtle equatorial streamers centred on starAxisDir.
    let cOff = dir - starAxisDir * cosStar;
    let az = atan2(cOff.y, cOff.x);
    let streamers = 0.82 + 0.16 * cos(az * 2.0 - 0.5) + 0.09 * sin(az * 5.0 + 1.1) + 0.05 * cos(az * 9.0 - 0.8);
    let radial = max(ang - effAlpha * 0.92, 0.0);
    let coronaRadial = exp(-radial / (effAlpha * 3.8)) * 0.85 + exp(-radial / (effAlpha * 14.0)) * 0.12;
    let corona = coronaRadial * streamers * (0.12 + 0.88 * eclipseAmt) * (1.0 - nearPlateCov * 0.86);
    let diamond = exp(-abs(ang - effAlpha) / (effAlpha * 1.2)) * penumbra * 0.9 * (1.0 - nearPlateCov * 0.72);

    glare = starCol * (dayGlare + diamond) + mix(starCol, vec3<f32>(0.80, 0.90, 1.0), 0.48) * corona * 0.45;
    warmth = penumbra * 0.75;
  } else if (lightKind < 1.5) {
    // Scheme B: Orbiting star — rises, crosses the sky, sets, occluded by the ring & rim walls.
    let sDir = normalize(localLight.sunDirLocal);
    let cosStar = clamp(dot(dir, sDir), -1.0, 1.0);
    sunCos = cosStar;
    let ang = acos(cosStar);

    let vis = select(1.0, 0.0, hitWall || (hitRing && bandCov > 0.5));
    let starDiscCov = (1.0 - smoothstep(starAlpha - pixAng * 0.9, starAlpha + pixAng * 0.9, ang)) * vis;
    if (starDiscCov > 0.0) {
      let rNorm = clamp(ang / starAlpha, 0.0, 1.0);
      let ld = limbDarkening(rNorm);
      // Horizon extinction reddens the low rising/setting star disc.
      let lowSun = 1.0 - smoothstep(0.0, 0.28, max(sDir.z, 0.0));
      let horizonTint = mix(starCol, vec3<f32>(1.0, 0.46, 0.18), lowSun * 0.72);
      let discCol = mix(horizonTint, vec3<f32>(1.0), ld * 0.45) * (36.0 * ld);
      col = mix(col, discCol, starDiscCov);
    }

    let sunUp = smoothstep(-0.04, 0.06, sDir.z);
    let glareVis = select(1.0, 0.25, hitWall || hitRing);
    let gAmt = (exp(-(ang * ang) / (starAlpha * starAlpha * 28.0)) * 1.8 + 0.011 / (ang + 0.011)) *
      max(localLight.sunVisible, 0.18 * sunUp) * glareVis;
    let lowWarm = 1.0 - smoothstep(0.0, 0.30, sDir.z);
    let gTint = mix(starCol, vec3<f32>(1.0, 0.58, 0.28), lowWarm * 0.55);
    glare = gTint * gAmt;
    warmth = lowWarm * smoothstep(-0.18, 0.04, sDir.z);
  } else {
    // Scheme C: Artificial light fallback (axis-line or track-sun until #35 light-artificial lands).
    let artKind = light1.x;
    let bright = localLight.sunVisible;
    sunCos = clamp(dir.z, 0.0, 1.0);
    if (artKind < 0.5) {
      // Luminous line along the ring axis (X = 0, Z = rc, any Y).
      if (b > 0.0 && a > 1e-9) {
        let distLine = abs(rc * dir.x) / sqrt(a);
        let dl = distLine / 0.0055;
        let core = exp(-(dl * dl));
        let lineCol = starCol * (3.5 + 28.0 * bright);
        col = mix(col, lineCol, core * (0.12 + 0.88 * bright) * (1.0 - surfaceCov * 0.35));
        glare = starCol * (exp(-distLine / 0.045) * 0.48 * bright);
      }
    } else {
      let ang = acos(clamp(dir.z, -1.0, 1.0));
      let rad = max(starAlpha * 1.4, 0.006);
      let disc = 1.0 - smoothstep(rad - pixAng, rad + pixAng, ang);
      col = mix(col, starCol * (3.0 + 30.0 * bright), disc * (0.15 + 0.85 * bright));
      glare = starCol * (0.012 / (ang + 0.012) * bright);
    }
  }

  // --- 7. Near flat-slab atmosphere (extinction + in-scatter matching render-atmosphere) ---
  let nearAtmos = skyNearAtmosphere(
    tau1,
    tintRGB,
    starCol,
    localLight.skyLight,
    warmth,
    sunCos,
  );
  // Attenuate faint deep-space stars behind bright sunlit daytime atmosphere.
  let starFade = select(1.0, 1.0 - clamp(localLight.skyLight * 1.25 * (1.0 - nearAtmos.transmittance * 0.5), 0.0, 0.96), surfaceCov <= 0.01);
  col = col * starFade * nearAtmos.transmittance + nearAtmos.inScatter;
  col += glare * (0.25 + 0.75 * nearAtmos.transmittance);

  return vec4<f32>(max(col, vec3<f32>(0.0)), 1.0);
}
