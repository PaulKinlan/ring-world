// Oblique Galactic Dust-Lane, Faint Nebula Wisps & Multi-Spectral Deep-Space Starfield (`?flags=galactic-band`).
// Prepended with FRAME_UNIFORMS_WGSL and conditional shader-f16 aliases (`gbh`, `gbh2`, `gbh3`) in pass.ts.
// Hardware early-Z sky-only (`depthCompare: 'equal'` at reversed-Z 0.0), zero textures,
// zero exponential power calls, zero fragment derivatives, pipeline-specialized arch/air paths, and WCAG-calm HDR cap.

override GB_IS_CAPPED: bool = false;
override GB_HAS_AIR: bool = true;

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

// 4-corner SIMD lattice value noise: evaluates all 4 cell corners in parallel integer vec4<u32> arithmetic.
fn gbVnoise2(p: vec2<f32>, salt: u32) -> gbh {
  let f = floor(p);
  let ix = bitcast<u32>(i32(f.x));
  let iy = bitcast<u32>(i32(f.y));
  let u = gbh2(fract(p));
  let s = u * u * (gbh2(gbh(3.0)) - gbh(2.0) * u);
  let uxs = vec4<u32>(ix, ix + 1u, ix, ix + 1u) * 374761393u;
  let uys = vec4<u32>(iy, iy, iy + 1u, iy + 1u) * 668265263u;
  var h = uxs ^ uys ^ vec4<u32>(salt * 2246822519u);
  h = (h ^ (h >> vec4<u32>(13u))) * 1274126177u;
  h = h ^ (h >> vec4<u32>(16u));
  let vals = vec4<f32>(h & vec4<u32>(0x00ffffffu)) * (1.0 / 16777216.0);
  let abcd = vec4<gbh>(vals);
  return mix(mix(abcd.x, abcd.y, s.x), mix(abcd.z, abcd.w, s.x), s.y);
}

fn gbFbm2(p: vec2<f32>, salt: u32) -> gbh {
  let n0 = gbVnoise2(p, salt);
  let p1 = vec2<f32>(p.x * 2.07 - p.y * 0.43, p.x * 0.43 + p.y * 2.07) + vec2<f32>(7.1, 13.4);
  let n1 = gbVnoise2(p1, salt ^ 0x517cc1b7u);
  return n0 * gbh(0.64) + n1 * gbh(0.36);
}

// Compute cube-face projection once and share across all deep-space star layers.
fn gbCubeFaceUv(dIn: vec3<f32>, faceOut: ptr<function, u32>) -> vec2<f32> {
  let ad = abs(dIn);
  if (ad.x >= ad.y && ad.x >= ad.z) {
    let invM = 1.0 / max(ad.x, 1e-6);
    *faceOut = select(1u, 0u, dIn.x >= 0.0);
    return vec2<f32>(dIn.y, dIn.z) * invM;
  } else if (ad.y >= ad.z) {
    let invM = 1.0 / max(ad.y, 1e-6);
    *faceOut = select(3u, 2u, dIn.y >= 0.0);
    return vec2<f32>(dIn.x, dIn.z) * invM;
  } else {
    let invM = 1.0 / max(ad.z, 1e-6);
    *faceOut = select(5u, 4u, dIn.z >= 0.0);
    return vec2<f32>(dIn.x, dIn.y) * invM;
  }
}

// Cube-face projected pinpoint starfield layer (zero polar pinching, zero atan2).
fn gbCubeStarLayer(
  faceId: u32,
  uv: vec2<f32>,
  gridScale: f32,
  threshold: f32,
  pixAng: f32,
  salt: u32,
  animT: f32,
  twinkleAmp: gbh,
) -> gbh3 {
  let scaled = uv * gridScale;
  let cell = vec2<i32>(floor(scaled));
  let faceSalt = salt ^ (faceId * 0x9e3779b9u);
  let ux = bitcast<u32>(cell.x);
  let uy = bitcast<u32>(cell.y);
  var hh = (ux * 374761393u) ^ (uy * 668265263u) ^ (faceSalt * 2246822519u);
  hh = (hh ^ (hh >> 13u)) * 1274126177u;
  hh = (hh ^ (hh >> 16u)) & 0x00ffffffu;
  if (hh < u32(threshold * 16777216.0)) {
    return gbh3(gbh(0.0));
  }
  let h0 = f32(hh) * (1.0 / 16777216.0);
  let f = fract(scaled);

  // Evaluate both star offset hashes (h1, h2) in one vec2<u32> SIMD pass.
  let h12U = vec2<u32>(
    (ux * 374761393u) ^ (uy * 668265263u) ^ ((faceSalt ^ 0x85ebca6bu) * 2246822519u),
    (ux * 374761393u) ^ (uy * 668265263u) ^ ((faceSalt ^ 0xc2b2ae35u) * 2246822519u),
  );
  var h12m = (h12U ^ (h12U >> vec2<u32>(13u))) * 1274126177u;
  h12m = (h12m ^ (h12m >> vec2<u32>(16u))) & vec2<u32>(0x00ffffffu);
  let h12 = vec2<f32>(h12m) * (1.0 / 16777216.0);
  let h1 = h12.x;
  let h2 = h12.y;

  let center = vec2<f32>(0.18 + 0.64 * h1, 0.18 + 0.64 * h2);
  let d = f - center;
  let dist2 = dot(d, d);
  // Anti-aliased sub-cell star radius scaled to angular pixel footprint.
  let rad = clamp(pixAng * gridScale * 1.15, 0.045, 0.24);
  if (dist2 >= rad * rad) {
    return gbh3(gbh(0.0));
  }
  let core = 1.0 - smoothstep(0.0, rad, sqrt(dist2));
  let mag = (h0 - threshold) / max(1.0 - threshold, 1e-4);
  let mag3 = mag * mag * mag;
  var twinkle = gbh(1.0);
  if (GB_HAS_AIR && twinkleAmp > gbh(0.0)) {
    twinkle = gbh(1.0) - twinkleAmp * gbh(0.5 + 0.5 * sin(animT * 1.55 + h1 * 6.2831853));
  }
  let lum = gbh(core * core * (0.14 + 0.95 * mag3)) * twinkle;

  // Multi-spectral star color: O/B blue-white -> A/F white -> G pale gold -> K/M warm amber.
  let temp = gbh(fract(h1 * 3.7 + h2 * 1.9));
  let colOB = gbh3(gbh(0.68), gbh(0.84), gbh(1.0));
  let colAF = gbh3(gbh(0.98), gbh(0.98), gbh(1.0));
  let colKM = gbh3(gbh(1.0), gbh(0.76), gbh(0.52));
  let specCol = mix(
    mix(colOB, colAF, smoothstep(gbh(0.0), gbh(0.52), temp)),
    colKM,
    smoothstep(gbh(0.52), gbh(1.0), temp),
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
  let isCapped = GB_IS_CAPPED;
  let bandPairs = gb.arch1.z;
  let camSNorm = gb.arch1.w;

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;
  if (!(a > 1e-12)) {
    // Inside a closed O'Neill cylinder, rays parallel to the axis strike the solid end-cap disc.
    if (isCapped && abs(u0Norm) <= 1.0 && cCyl >= 0.0) {
      return 0.0;
    }
    return 1.0;
  }
  if (!(disc >= 0.0)) {
    return 1.0;
  }

  let sq = sqrt(disc);
  var tRing: f32 = -1.0;
  if (cCyl >= 0.0) {
    tRing = select(cCyl / max(sq - b, 1e-30), (b + sq) / a, b >= 0.0);
  } else if (b > 0.0) {
    tRing = (-cCyl) / max(b + sq, 1e-30);
  }
  if (!(tRing > 0.0)) {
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

// Metal-3 fast-math-safe ordered-comparison f32 hue-preserving HDR cap (no self-equality).
fn clampGalacticBandHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.35, min(maxHdr, 4.0), maxHdr > 0.0 && maxHdr <= 1e20);
  let r = select(select(0.0, safeCap, rgb.r > 1e20), rgb.r, rgb.r >= 0.0 && rgb.r <= 1e20);
  let g = select(select(0.0, safeCap, rgb.g > 1e20), rgb.g, rgb.g >= 0.0 && rgb.g <= 1e20);
  let b = select(select(0.0, safeCap, rgb.b > 1e20), rgb.b, rgb.b >= 0.0 && rgb.b <= 1e20);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, safeCap / max(peak, 1e-6), peak > safeCap);
  return clean * scale;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let visibility = select(0.0, clamp(gb.galX.w, 0.0, 1.0), gb.galX.w > 1e-4 && gb.galX.w <= 1e20);
  if (!(visibility > 1e-4)) {
    return vec4<f32>(0.0);
  }
  let rayLen2 = dot(in.ray, in.ray);
  if (!(rayLen2 > 1e-12) || !(rayLen2 <= 1e30)) {
    return vec4<f32>(0.0);
  }
  let dir = in.ray * inverseSqrt(rayLen2);

  // Atmospheric horizon extinction evaluated before cylinder/arch raycast to reject below-horizon sky early.
  var airFade: f32 = 0.0;
  var horizonVis: f32 = 1.0;
  if (GB_HAS_AIR) {
    airFade = select(0.0, clamp(gb.view0.w, 0.0, 1.0), gb.view0.w >= 0.0 && gb.view0.w <= 1e20);
    horizonVis = mix(1.0, smoothstep(-0.04, 0.22, dir.z), airFade);
    if (!(horizonVis > 1e-4)) {
      return vec4<f32>(0.0);
    }
  }

  let spaceMask = gbOpenSpaceMask(dir);
  if (!(spaceMask > 1e-4)) {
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
  // Analytical gn2 bounds replace 3 exp() calls with native exp2() and skip sub-1e-4 dust/nebula FBM octaves.
  var bandCol = gbh3(gbh(0.0));
  var denseThresh: f32 = 0.9945;
  if (gn2 < 1.34120) {
    let bandCore = select(0.0, exp2(-gn2 * 23.083121), gn2 < 0.65);
    denseThresh = mix(0.9945, 0.986, bandCore);
    let bandHalo = gbh(exp2(-gn2 * 5.193702));
    let bc = gbh(bandCore);
    // Seamless 360-degree periodic band coordinates from unit-sphere (gx, gy, gn) — zero atan2 seam.
    let pCloud = vec2<f32>(gx * 3.1 + gy * 1.4, gy * 3.1 - gx * 1.4 + gn * 5.2);
    let cloudFbm = gbFbm2(pCloud, 41u);
    let coreBias = gbh(0.42 + 0.58 * clamp(gx * 0.5 + 0.5, 0.0, 1.0));
    // Dark absorbing dust rift carving along the galactic equator (negligible for gn2 >= 0.075).
    var riftAbsorb = gbh(1.0);
    if (gn2 < 0.075) {
      let pDust = vec2<f32>(gx * 5.4 - gy * 2.7 + 4.2, gn * 9.5 + gy * 3.8 - 1.8);
      let dustFbm = gbFbm2(pDust, 107u);
      let rExp = gbh(exp2(-gn2 * 209.19078));
      riftAbsorb = gbh(1.0) - gbh(0.76) * rExp * smoothstep(gbh(0.30), gbh(0.78), dustFbm);
    }
    let baseCreamBlue = mix(
      gbh3(gbh(0.10), gbh(0.14), gbh(0.24)),
      gbh3(gbh(0.24), gbh(0.21), gbh(0.18)),
      coreBias * bc,
    );
    bandCol = baseCreamBlue * (bc * gbh(0.75) + bandHalo * gbh(0.25)) * (gbh(0.45) + gbh(0.85) * cloudFbm) * riftAbsorb;

    // Faint star-forming nebula wisps (ring-seeded rose-magenta <-> deep cyan-teal accent; negligible for gn2 >= 0.42).
    if (gn2 < 0.42) {
      let pNeb = vec2<f32>(gx * 4.4 + gy * 4.1 - 6.4, gn * 7.2 - gx * 2.3 + 2.9);
      let nebFbm = gbFbm2(pNeb, 211u);
      let nebMask = smoothstep(gbh(0.54), gbh(0.88), nebFbm) * bc * (gbh(0.45) + gbh(0.55) * coreBias);
      let hueMix = gbh(select(0.5, clamp(gb.galN.w, 0.0, 1.0), gb.galN.w >= 0.0 && gb.galN.w <= 1e20));
      let nebColA = mix(gbh3(gbh(0.26), gbh(0.09), gbh(0.18)), gbh3(gbh(0.07), gbh(0.22), gbh(0.26)), hueMix);
      let nebColB = mix(gbh3(gbh(0.08), gbh(0.19), gbh(0.25)), gbh3(gbh(0.24), gbh(0.11), gbh(0.20)), hueMix);
      let nebTint = mix(nebColA, nebColB, smoothstep(gbh(0.35), gbh(0.72), cloudFbm));
      bandCol += nebTint * (nebMask * gbh(0.42));
    }
  }

  // 2. Multi-spectral pinpoint deep-space stars (shared cube-face projection across both scales).
  let pixAng = select(0.001, clamp(gb.view0.z, 1e-5, 0.25), gb.view0.z > 0.0 && gb.view0.z <= 1e20);
  let animT = select(0.0, gb.rot0.z, gb.rot0.z >= -1e6 && gb.rot0.z <= 1e6);
  let reducedMotion = gb.rot0.w > 0.5;
  let twinkleAmp = select(gbh(0.0), gbh(0.16 * airFade), GB_HAS_AIR && !reducedMotion);
  var faceId: u32 = 0u;
  let starUv = gbCubeFaceUv(dIn, &faceId);
  let brightStars = gbCubeStarLayer(faceId, starUv, 84.0, 0.990, pixAng, 307u, animT, twinkleAmp);
  let planeStars =
    gbCubeStarLayer(faceId, starUv, 168.0, denseThresh, pixAng, 613u, animT, twinkleAmp * gbh(0.65)) *
    gbh(0.55);

  let totalWeight = clamp(visibility * spaceMask * horizonVis, 0.0, 1.0);
  let rawRgb = (vec3<f32>(bandCol) + vec3<f32>(brightStars) + vec3<f32>(planeStars)) * totalWeight;
  let rgb = clampGalacticBandHdr(rawRgb, gb.galY.w);
  return vec4<f32>(rgb, 0.0);
}
