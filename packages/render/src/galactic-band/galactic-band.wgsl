// Oblique Galactic Dust-Lane, Faint Nebula Wisps & Multi-Spectral Deep-Space Starfield (`?flags=galactic-band`).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.
// Hardware early-Z sky-only (`depthCompare: 'equal'` at reversed-Z 0.0), zero textures,
// zero exponential power calls, zero fragment derivatives, and WCAG-calm HDR emission cap.

struct GalacticBandUniforms {
  // xyz: galX unit vector, w: visibility [0,1]
  galX: vec4<f32>,
  // xyz: galY unit vector, w: maxHdr (0.35)
  galY: vec4<f32>,
  // xyz: galN unit vector (galactic north pole), w: hueMix [0,1]
  galN: vec4<f32>,
  // x: cosInertial, y: sinInertial, z: wrappedAnimTimeS, w: reducedMotion (0/1)
  rot0: vec4<f32>,
  // x: rc, y: u0Norm, z: halfWOverR, w: rOverHalfW
  arch0: vec4<f32>,
  // x: cCyl, y: isCapped (0/1), z: bandPairs, w: camSNorm
  arch1: vec4<f32>,
  // x: invWidth, y: invHeight, z: pixAngApprox, w: airFade [0,1]
  view0: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> gb: GalacticBandUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
};

const GB_INV_TWO_PI: f32 = 0.15915494309;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  // Reconstruct camera-relative world ray on infinite reversed-Z near plane (matches SkyPass).
  let nearP = frame.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let validW = abs(nearP.w) > 1e-6;
  let safeW = select(1.0, nearP.w, validW);
  var out: VOut;
  // Place fullscreen triangle at z = 0.0 (reversed-Z sky plane) so depthCompare: 'equal' skips all solid geometry.
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);
  return out;
}

fn gbHash21(cell: vec2<i32>, salt: u32) -> f32 {
  let ux = bitcast<u32>(cell.x);
  let uy = bitcast<u32>(cell.y);
  var h = (ux * 374761393u) ^ (uy * 668265263u) ^ (salt * 2246822519u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) / 16777216.0;
}

fn gbVnoise2(p: vec2<f32>, salt: u32) -> f32 {
  let f = floor(p);
  let i = vec2<i32>(i32(f.x), i32(f.y));
  let u = fract(p);
  let s = u * u * (vec2<f32>(3.0) - 2.0 * u);
  let a = gbHash21(i, salt);
  let b = gbHash21(i + vec2<i32>(1, 0), salt);
  let c = gbHash21(i + vec2<i32>(0, 1), salt);
  let d = gbHash21(i + vec2<i32>(1, 1), salt);
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

fn gbFbm2(p: vec2<f32>, salt: u32) -> f32 {
  let n0 = gbVnoise2(p, salt);
  let p1 = vec2<f32>(p.x * 2.07 - p.y * 0.43, p.x * 0.43 + p.y * 2.07) + vec2<f32>(7.1, 13.4);
  let n1 = gbVnoise2(p1, salt ^ 0x517cc1b7u);
  return n0 * 0.64 + n1 * 0.36;
}

// Cube-face projected pinpoint starfield layer (zero polar pinching, zero atan2).
fn gbCubeStarLayer(
  dIn: vec3<f32>,
  gridScale: f32,
  threshold: f32,
  pixAng: f32,
  salt: u32,
  animT: f32,
  twinkleAmp: f32,
) -> vec3<f32> {
  let ad = abs(dIn);
  var faceId: u32 = 0u;
  var uv = vec2<f32>(0.0);
  if (ad.x >= ad.y && ad.x >= ad.z) {
    let invM = 1.0 / max(ad.x, 1e-6);
    faceId = select(1u, 0u, dIn.x >= 0.0);
    uv = vec2<f32>(dIn.y, dIn.z) * invM;
  } else if (ad.y >= ad.z) {
    let invM = 1.0 / max(ad.y, 1e-6);
    faceId = select(3u, 2u, dIn.y >= 0.0);
    uv = vec2<f32>(dIn.x, dIn.z) * invM;
  } else {
    let invM = 1.0 / max(ad.z, 1e-6);
    faceId = select(5u, 4u, dIn.z >= 0.0);
    uv = vec2<f32>(dIn.x, dIn.y) * invM;
  }

  let scaled = uv * gridScale;
  let cell = vec2<i32>(floor(scaled));
  let f = fract(scaled);
  let faceSalt = salt ^ (faceId * 0x9e3779b9u);
  let h0 = gbHash21(cell, faceSalt);
  if (h0 < threshold) {
    return vec3<f32>(0.0);
  }
  let h1 = gbHash21(cell, faceSalt ^ 0x85ebca6bu);
  let h2 = gbHash21(cell, faceSalt ^ 0xc2b2ae35u);
  let center = vec2<f32>(0.18 + 0.64 * h1, 0.18 + 0.64 * h2);
  let d = f - center;
  let dist2 = dot(d, d);
  // Anti-aliased sub-cell star radius scaled to angular pixel footprint.
  let rad = clamp(pixAng * gridScale * 1.15, 0.045, 0.24);
  if (dist2 >= rad * rad) {
    return vec3<f32>(0.0);
  }
  let core = 1.0 - smoothstep(0.0, rad, sqrt(dist2));
  let mag = (h0 - threshold) / max(1.0 - threshold, 1e-4);
  let mag3 = mag * mag * mag;
  let twinkle = 1.0 - twinkleAmp * (0.5 + 0.5 * sin(animT * 1.55 + h1 * 6.2831853));
  let lum = core * core * (0.14 + 0.95 * mag3) * twinkle;

  // Multi-spectral star color: O/B blue-white -> A/F white -> G pale gold -> K/M warm amber.
  let temp = fract(h1 * 3.7 + h2 * 1.9);
  let colOB = vec3<f32>(0.68, 0.84, 1.0);
  let colAF = vec3<f32>(0.98, 0.98, 1.0);
  let colKM = vec3<f32>(1.0, 0.76, 0.52);
  let specCol = mix(
    mix(colOB, colAF, smoothstep(0.0, 0.52, temp)),
    colKM,
    smoothstep(0.52, 1.0, temp),
  );
  return specCol * lum;
}

// Returns open deep-space sky transmittance [0,1]: 0 on solid overhead Ringworld arch or O'Neill land/end-caps.
fn gbOpenSpaceMask(dir: vec3<f32>) -> f32 {
  let rc = gb.arch0.x;
  let u0Norm = gb.arch0.y;
  let halfWOverR = gb.arch0.z;
  let rOverHalfW = gb.arch0.w;
  let cCyl = gb.arch1.x;
  let isCapped = gb.arch1.y > 0.5;
  let bandPairs = gb.arch1.z;
  let camSNorm = gb.arch1.w;

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;
  if (a <= 1e-12) {
    // Inside a closed O'Neill cylinder, rays parallel to the axis strike the solid end-cap disc.
    if (isCapped && abs(u0Norm) <= 1.0 && cCyl >= 0.0) {
      return 0.0;
    }
    return 1.0;
  }
  if (disc < 0.0) {
    return 1.0;
  }

  let sq = sqrt(disc);
  var tRing: f32 = -1.0;
  if (cCyl >= 0.0) {
    tRing = select(cCyl / max(sq - b, 1e-30), (b + sq) / a, b >= 0.0);
  } else if (b > 0.0) {
    tRing = (-cCyl) / max(b + sq, 1e-30);
  }
  if (tRing <= 0.0) {
    return 1.0;
  }

  // On closed O'Neill cylinders, reject rays hitting either solid end-cap disc first.
  if (isCapped && abs(dir.y) > 1e-9 && abs(u0Norm) <= 1.0) {
    let outSign = select(-1.0, 1.0, dir.y > 0.0);
    let tCap = ((outSign - u0Norm) * halfWOverR) / dir.y;
    if (tCap >= 0.0 && tCap < tRing) {
      return 0.0;
    }
  }

  let uHit = u0Norm + tRing * dir.y * rOverHalfW;
  if (abs(uHit) > 1.0) {
    return 1.0;
  }
  if (isCapped && bandPairs >= 0.5) {
    let qx = tRing * dir.x;
    let qz = tRing * dir.z - rc;
    let phi = atan2(qx, -qz);
    let sNorm = fract(camSNorm + phi * GB_INV_TWO_PI);
    let phase = fract(sNorm * bandPairs);
    // Option B window strip: phase >= 0.5 opens to deep space; land strip (< 0.5) is opaque.
    return smoothstep(0.49, 0.52, phase) * (1.0 - smoothstep(0.97, 0.995, phase));
  }
  // Open Ringworld arch surface blocks deep space cleanly along the band.
  return smoothstep(0.96, 1.03, abs(uHit));
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let visibility = gb.galX.w;
  if (visibility <= 1e-4) {
    return vec4<f32>(0.0);
  }
  let rayLen2 = dot(in.ray, in.ray);
  if (rayLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = in.ray * inverseSqrt(rayLen2);

  let spaceMask = gbOpenSpaceMask(dir);
  if (spaceMask <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Atmospheric horizon extinction (airless rings stay bright down to the horizon).
  let airFade = gb.view0.w;
  let horizonVis = mix(1.0, smoothstep(-0.04, 0.22, dir.z), airFade);
  if (horizonVis <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Rotate camera ray into inertial deep-space frame so the galaxy stays fixed as the ring spins.
  let ca = gb.rot0.x;
  let sa = gb.rot0.y;
  let dIn = vec3<f32>(ca * dir.x - sa * dir.z, dir.y, sa * dir.x + ca * dir.z);

  let gx = dot(dIn, gb.galX.xyz);
  let gy = dot(dIn, gb.galY.xyz);
  let gn = dot(dIn, gb.galN.xyz);
  let gn2 = gn * gn;

  // 1. Oblique galactic dust-lane band, warm bulge core, absorbing dark dust rifts, and faint nebula wisps.
  let bandCore = exp(-gn2 * 16.0);
  let bandHalo = exp(-gn2 * 3.6);
  var bandCol = vec3<f32>(0.0);
  if (bandHalo > 0.008) {
    // Seamless 360-degree periodic band coordinates from unit-sphere (gx, gy, gn) — zero atan2 seam.
    let pCloud = vec2<f32>(gx * 3.1 + gy * 1.4, gy * 3.1 - gx * 1.4 + gn * 5.2);
    let pDust = vec2<f32>(gx * 5.4 - gy * 2.7 + 4.2, gn * 9.5 + gy * 3.8 - 1.8);
    let pNeb = vec2<f32>(gx * 4.4 + gy * 4.1 - 6.4, gn * 7.2 - gx * 2.3 + 2.9);
    let cloudFbm = gbFbm2(pCloud, 41u);
    let dustFbm = gbFbm2(pDust, 107u);
    let coreBias = 0.42 + 0.58 * clamp(gx * 0.5 + 0.5, 0.0, 1.0);
    // Dark absorbing dust rift carving along the galactic equator.
    let riftAbsorb = 1.0 - 0.76 * exp(-gn2 * 145.0) * smoothstep(0.30, 0.78, dustFbm);
    let baseCreamBlue = mix(vec3<f32>(0.10, 0.14, 0.24), vec3<f32>(0.24, 0.21, 0.18), coreBias * bandCore);
    let starCloud = baseCreamBlue * (bandCore * 0.75 + bandHalo * 0.25) * (0.45 + 0.85 * cloudFbm) * riftAbsorb;

    // Faint star-forming nebula wisps (ring-seeded rose-magenta <-> deep cyan-teal accent).
    let nebFbm = gbFbm2(pNeb, 211u);
    let nebMask = smoothstep(0.54, 0.88, nebFbm) * bandCore * (0.45 + 0.55 * coreBias);
    let hueMix = gb.galN.w;
    let nebColA = mix(vec3<f32>(0.26, 0.09, 0.18), vec3<f32>(0.07, 0.22, 0.26), hueMix);
    let nebColB = mix(vec3<f32>(0.08, 0.19, 0.25), vec3<f32>(0.24, 0.11, 0.20), hueMix);
    let nebTint = mix(nebColA, nebColB, smoothstep(0.35, 0.72, cloudFbm));
    bandCol = starCloud + nebTint * (nebMask * 0.42);
  }

  // 2. Multi-spectral pinpoint deep-space stars (concentrated subtly along the galactic plane).
  let pixAng = gb.view0.z;
  let animT = gb.rot0.z;
  let reducedMotion = gb.rot0.w > 0.5;
  let twinkleAmp = select(0.16 * airFade, 0.0, reducedMotion);
  let brightStars = gbCubeStarLayer(dIn, 84.0, 0.990, pixAng, 307u, animT, twinkleAmp);
  let denseThresh = mix(0.9945, 0.986, bandCore);
  let planeStars = gbCubeStarLayer(dIn, 168.0, denseThresh, pixAng, 613u, animT, twinkleAmp * 0.65) * 0.55;

  let totalWeight = visibility * spaceMask * horizonVis;
  let maxHdr = gb.galY.w;
  let rgb = min((bandCol + brightStars + planeStars) * totalWeight, vec3<f32>(maxHdr));
  return vec4<f32>(rgb, 0.0);
}
