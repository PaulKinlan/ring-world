// Translucent foliage shading, procedural leaf-clump detail, and far-forest terrain colour (#162).
// Replaces the neutral stub introduced by `render-hifi-integration` (#152), keeping `shadeFoliage`'s
// exact signature. Calibrated to linear HDR radiance and the ring's Z-up camera-relative frame
// (docs/design/33-visual-target.md pillar 5, demos/proof-of-look foliage look).
//
// Ambient occlusion discipline: `shadeFoliage` adds ONLY direct star-driven scatter (wrap lift,
// backlit subsurface transmission, and grazing cuticle sheen) gated by `shadow`. It never rescales
// the caller's ambient term in `baseLit`, so `ambientAt(...)` affects ambient fill exclusively.

const FOLIAGE_INV_PI: f32 = 0.3183098861837907;
const FOLIAGE_CLUMP_PERIOD: f32 = 64.0;
const FOLIAGE_INV_CLUMP_PERIOD: f32 = 1.0 / 64.0;

alias fl16 = f32;
alias fl16v3 = vec3<f32>;

struct FoliageClumpSample {
  albedo: vec3<f32>,
  normal: vec3<f32>,
  clump: f32,
  thickness: f32,
};

fn foliageSafeNormalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-10)), len2 > 1e-10 && len2 <= 1e20);
}

// Metal-3 fast-math-safe ordered finite sanitizers (avoid self-equality idioms).
fn foliageSafeNonNeg3(v: vec3<f32>) -> vec3<f32> {
  let ok = (v >= vec3<f32>(0.0)) & (v <= vec3<f32>(1e20));
  return select(select(vec3<f32>(0.0), vec3<f32>(1e20), v > vec3<f32>(1e20)), v, ok);
}

fn foliageSafeUnit(v: f32) -> f32 {
  let ok = v >= 0.0 && v <= 1e20;
  return select(select(0.0, 1.0, v > 1e20), min(v, 1.0), ok);
}

fn foliageHash3Mixed(mixed: u32) -> f32 {
  var h = mixed;
  h ^= h >> 15u;
  h *= 0x85ebca6bu;
  h ^= h >> 13u;
  h *= 0xc2b2ae35u;
  h ^= h >> 16u;
  return f32(h & 0x00ffffffu) * (1.0 / 16777216.0);
}

fn foliageHash3(ix: u32, iy: u32, iz: u32) -> f32 {
  return foliageHash3Mixed((ix * 0x27d4eb2du) ^ (iy * 0x165667b1u) ^ (iz * 0x9e3779b9u));
}

fn foliageWrapCoord(v: f32) -> f32 {
  let w = v - floor(v * FOLIAGE_INV_CLUMP_PERIOD) * FOLIAGE_CLUMP_PERIOD;
  return select(0.0, w, w >= 0.0 && w < FOLIAGE_CLUMP_PERIOD);
}

fn foliageWrapCoord3(v: vec3<f32>) -> vec3<f32> {
  let w = v - floor(v * FOLIAGE_INV_CLUMP_PERIOD) * FOLIAGE_CLUMP_PERIOD;
  return select(vec3<f32>(0.0), w, (w >= vec3<f32>(0.0)) & (w < vec3<f32>(FOLIAGE_CLUMP_PERIOD)));
}

fn foliageQuintic(t: f32) -> f32 {
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

fn foliageQuintic3(t: vec3<f32>) -> vec3<f32> {
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

// Smooth C2 periodic 3D value noise (period 64) with zero derivatives so calls stay uniform-safe.
fn foliageNoise3(p: vec3<f32>) -> f32 {
  let w = foliageWrapCoord3(p);
  let f = floor(w);
  let t = w - f;
  let u = foliageQuintic3(t);
  let i0 = vec3<u32>(f) & vec3<u32>(63u);
  let i1 = (i0 + vec3<u32>(1u)) & vec3<u32>(63u);
  let xm0 = i0.x * 0x27d4eb2du;
  let xm1 = i1.x * 0x27d4eb2du;
  let ym0 = i0.y * 0x165667b1u;
  let ym1 = i1.y * 0x165667b1u;
  let zm0 = i0.z * 0x9e3779b9u;
  let zm1 = i1.z * 0x9e3779b9u;
  let xy00 = xm0 ^ ym0;
  let xy10 = xm1 ^ ym0;
  let xy01 = xm0 ^ ym1;
  let xy11 = xm1 ^ ym1;

  let c000 = foliageHash3Mixed(xy00 ^ zm0);
  let c100 = foliageHash3Mixed(xy10 ^ zm0);
  let c010 = foliageHash3Mixed(xy01 ^ zm0);
  let c110 = foliageHash3Mixed(xy11 ^ zm0);
  let c001 = foliageHash3Mixed(xy00 ^ zm1);
  let c101 = foliageHash3Mixed(xy10 ^ zm1);
  let c011 = foliageHash3Mixed(xy01 ^ zm1);
  let c111 = foliageHash3Mixed(xy11 ^ zm1);

  let x00 = c000 + u.x * (c100 - c000);
  let x10 = c010 + u.x * (c110 - c010);
  let x01 = c001 + u.x * (c101 - c001);
  let x11 = c011 + u.x * (c111 - c011);
  let y0v = x00 + u.y * (x10 - x00);
  let y1v = x01 + u.y * (x11 - x01);
  return y0v + u.z * (y1v - y0v);
}

// Exact value + forward finite differences for 0 < eps < 1, reusing the 8 base lattice corners
// (0 extra hashes when t + eps < 1; only 4 face-adjacent hashes when stepping into the next cell).
fn foliageNoise3FiniteDiff(p: vec3<f32>, eps: f32) -> vec4<f32> {
  let w = foliageWrapCoord3(p);
  let f = floor(w);
  let t = w - f;
  let u = foliageQuintic3(t);
  let i0 = vec3<u32>(f) & vec3<u32>(63u);
  let i1 = (i0 + vec3<u32>(1u)) & vec3<u32>(63u);
  let xm0 = i0.x * 0x27d4eb2du;
  let xm1 = i1.x * 0x27d4eb2du;
  let ym0 = i0.y * 0x165667b1u;
  let ym1 = i1.y * 0x165667b1u;
  let zm0 = i0.z * 0x9e3779b9u;
  let zm1 = i1.z * 0x9e3779b9u;
  let xy00 = xm0 ^ ym0;
  let xy10 = xm1 ^ ym0;
  let xy01 = xm0 ^ ym1;
  let xy11 = xm1 ^ ym1;

  let c000 = foliageHash3Mixed(xy00 ^ zm0);
  let c100 = foliageHash3Mixed(xy10 ^ zm0);
  let c010 = foliageHash3Mixed(xy01 ^ zm0);
  let c110 = foliageHash3Mixed(xy11 ^ zm0);
  let c001 = foliageHash3Mixed(xy00 ^ zm1);
  let c101 = foliageHash3Mixed(xy10 ^ zm1);
  let c011 = foliageHash3Mixed(xy01 ^ zm1);
  let c111 = foliageHash3Mixed(xy11 ^ zm1);

  let x00 = c000 + u.x * (c100 - c000);
  let x10 = c010 + u.x * (c110 - c010);
  let x01 = c001 + u.x * (c101 - c001);
  let x11 = c011 + u.x * (c111 - c011);
  let y0v = x00 + u.y * (x10 - x00);
  let y1v = x01 + u.y * (x11 - x01);
  let baseVal = y0v + u.z * (y1v - y0v);

  let txE = t.x + eps;
  var dx: f32;
  if (txE < 1.0) {
    let uxE = foliageQuintic(txE);
    let dy0 = (c100 - c000) + u.y * ((c110 - c010) - (c100 - c000));
    let dy1 = (c101 - c001) + u.y * ((c111 - c011) - (c101 - c001));
    dx = (uxE - u.x) * (dy0 + u.z * (dy1 - dy0));
  } else {
    let uxE = foliageQuintic(txE - 1.0);
    let xm2 = ((i1.x + 1u) & 63u) * 0x27d4eb2du;
    let c200 = foliageHash3Mixed(xm2 ^ ym0 ^ zm0);
    let c210 = foliageHash3Mixed(xm2 ^ ym1 ^ zm0);
    let c201 = foliageHash3Mixed(xm2 ^ ym0 ^ zm1);
    let c211 = foliageHash3Mixed(xm2 ^ ym1 ^ zm1);
    let nx00 = c100 + uxE * (c200 - c100);
    let nx10 = c110 + uxE * (c210 - c110);
    let nx01 = c101 + uxE * (c201 - c101);
    let nx11 = c111 + uxE * (c211 - c111);
    let ny0 = nx00 + u.y * (nx10 - nx00);
    let ny1 = nx01 + u.y * (nx11 - nx01);
    dx = (ny0 + u.z * (ny1 - ny0)) - baseVal;
  }

  let tyE = t.y + eps;
  var dy: f32;
  if (tyE < 1.0) {
    let uyE = foliageQuintic(tyE);
    dy = (uyE - u.y) * ((x10 - x00) + u.z * ((x11 - x01) - (x10 - x00)));
  } else {
    let uyE = foliageQuintic(tyE - 1.0);
    let ym2 = ((i1.y + 1u) & 63u) * 0x165667b1u;
    let c020 = foliageHash3Mixed(xm0 ^ ym2 ^ zm0);
    let c120 = foliageHash3Mixed(xm1 ^ ym2 ^ zm0);
    let c021 = foliageHash3Mixed(xm0 ^ ym2 ^ zm1);
    let c121 = foliageHash3Mixed(xm1 ^ ym2 ^ zm1);
    let nx20 = c020 + u.x * (c120 - c020);
    let nx21 = c021 + u.x * (c121 - c021);
    let ny0 = x10 + uyE * (nx20 - x10);
    let ny1 = x11 + uyE * (nx21 - x11);
    dy = (ny0 + u.z * (ny1 - ny0)) - baseVal;
  }

  let tzE = t.z + eps;
  var dz: f32;
  if (tzE < 1.0) {
    let uzE = foliageQuintic(tzE);
    dz = (uzE - u.z) * (y1v - y0v);
  } else {
    let uzE = foliageQuintic(tzE - 1.0);
    let zm2 = ((i1.z + 1u) & 63u) * 0x9e3779b9u;
    let c002 = foliageHash3Mixed(xy00 ^ zm2);
    let c102 = foliageHash3Mixed(xy10 ^ zm2);
    let c012 = foliageHash3Mixed(xy01 ^ zm2);
    let c112 = foliageHash3Mixed(xy11 ^ zm2);
    let nx02 = c002 + u.x * (c102 - c002);
    let nx12 = c012 + u.x * (c112 - c012);
    let ny2 = nx02 + u.y * (nx12 - nx02);
    dz = (y1v + uzE * (ny2 - y1v)) - baseVal;
  }

  return vec4<f32>(baseVal, dx, dy, dz);
}

fn foliageClumpField(q: vec3<f32>) -> f32 {
  let n0 = foliageNoise3(q);
  let n1 = foliageNoise3(q * 2.0 + vec3<f32>(13.7, 29.1, 7.3));
  return n0 * 0.67 + n1 * 0.33;
}

// Two-scale procedural leaf-clump breakup faded out over 45..220 m to avoid distant shimmer.
// - `detailPos`: stable local-space or wrapped world-space metre coordinates inside the canopy.
// - `tint`: per-instance variation in [0, 1].
// - `baseThickness`: authored mesh thickness in [0, 1] (0 = thin rim leaf, 1 = dense core/bark).
fn foliageClumpDetail(
  baseAlbedo: vec3<f32>,
  worldNormal: vec3<f32>,
  detailPos: vec3<f32>,
  tint: f32,
  baseThickness: f32,
  distM: f32,
) -> FoliageClumpSample {
  let nBase = foliageSafeNormalize(worldNormal, vec3<f32>(0.0, 0.0, 1.0));
  let safeAlb = foliageSafeNonNeg3(baseAlbedo);
  let clampedThick = foliageSafeUnit(baseThickness);
  let distOk = distM >= 0.0 && distM <= 1e20;
  let safeDist = select(1e6, distM, distOk);
  let detailFade = select(0.0, 1.0 - smoothstep(45.0, 220.0, safeDist), distOk);
  let microFade = select(0.0, 1.0 - smoothstep(14.0, 75.0, safeDist), distOk);

  if (detailFade <= 0.001) {
    var farOut: FoliageClumpSample;
    farOut.albedo = safeAlb;
    farOut.normal = nBase;
    farOut.clump = 0.5;
    farOut.thickness = clampedThick;
    return farOut;
  }

  let q = detailPos * 0.85;
  let eps = 0.25;
  let o0 = foliageNoise3FiniteDiff(q, eps);
  let o1 = foliageNoise3FiniteDiff(q * 2.0 + vec3<f32>(13.7, 29.1, 7.3), eps * 2.0);
  let clump = o0.x * 0.67 + o1.x * 0.33;
  let grad = o0.yzw * 0.67 + o1.yzw * 0.33;
  let perturbedN = foliageSafeNormalize(nBase - grad * (0.48 * detailFade / eps), nBase);

  let detailFadeH = fl16(detailFade);
  let clumpH = fl16(clump);
  let macroGain = mix(fl16(1.0), fl16(0.64) + fl16(0.72) * clumpH, detailFadeH);
  var microGain = fl16(1.0);
  if (microFade > 0.0) {
    let micro = fl16(foliageNoise3(detailPos * 3.4 + vec3<f32>(3.1, 17.9, 23.3)));
    microGain = mix(fl16(1.0), fl16(0.86) + fl16(0.28) * micro, fl16(microFade));
  }
  // Brighten protruding outer lobe tips slightly with a saturated warm-lifted hue shift.
  let safeAlbH = fl16v3(min(safeAlb, vec3<f32>(16384.0)));
  let tipMask = fl16(smoothstep(0.60, 0.84, clump)) * detailFadeH * (fl16(0.24) + fl16(0.14) * fl16(foliageSafeUnit(tint)));
  let tipTint = max(safeAlbH * fl16v3(fl16(1.32), fl16(1.24), fl16(1.08)) + fl16v3(fl16(0.03), fl16(0.02), fl16(0.005)), safeAlbH);
  let outAlbedo = vec3<f32>(mix(safeAlbH * (macroGain * microGain), tipTint, tipMask));

  // Recessed clump crevices read thicker; exposed tips thin out to catch back-light.
  let thickDelta = (fl16(0.5) - clumpH) * fl16(0.42) * detailFadeH;
  var out: FoliageClumpSample;
  out.albedo = outAlbedo;
  out.normal = perturbedN;
  out.clump = clump;
  out.thickness = f32(clamp(fl16(clampedThick) + thickDelta, fl16(0.0), fl16(1.0)));
  return out;
}

// Computes a rich, hue-preserving transmission colour for backlit scattering so both warm terrestrial
// canopies (crimson -> amber-rose, green -> sunlit chartreuse) and alien palettes (turquoise, violet)
// glow naturally without crushing any dominant channel.
fn foliageTransmissionTint(albedo: vec3<f32>) -> vec3<f32> {
  let safeAlb = foliageSafeNonNeg3(albedo);
  let invLuma = 1.0 / max(dot(safeAlb, vec3<f32>(0.2126, 0.7152, 0.0722)), 1e-4);
  let invSum = 1.0 / max(safeAlb.r + safeAlb.g + safeAlb.b, 1e-4);
  let ratioH = fl16v3(min(safeAlb * invLuma, vec3<f32>(2.1)));
  let warmthH = fl16(clamp((safeAlb.r + safeAlb.g * 0.8 - safeAlb.b * 1.4) * invSum, 0.0, 1.0));
  let safeAlbH = fl16v3(min(safeAlb, vec3<f32>(16384.0)));
  // Mild chroma enrichment mimics Beer-Lambert double-pass filtering inside thin leaves.
  let filtered = safeAlbH * (fl16(0.58) + fl16(0.42) * ratioH);
  let shift = mix(fl16v3(fl16(0.96), fl16(1.06), fl16(1.02)), fl16v3(fl16(1.14), fl16(0.92), fl16(0.56)), warmthH);
  return vec3<f32>(filtered * shift);
}

// Primary hook contract shared with `render-hifi-integration` (#152).
// - `baseLit`: caller's lit linear HDR radiance (direct diffuse + AO-modulated sky/ground fill).
// - `albedo`: linear foliage reflectance (optionally modulated by `foliageClumpDetail`).
// - `normal`: unit surface normal in camera-relative local frame (+z up).
// - `viewDir`: unit vector from surface point toward camera.
// - `sunDir`: unit vector from surface point toward the star.
// - `sunColor`: effective linear direct star radiance (already includes star visibility `sunDir.w`).
// - `thickness`: optical leaf thickness in [0, 1] (`0` = thin sunlit fringe, `1` = opaque core/bark).
// - `shadow`: direct shadow visibility in [0, 1] (`shadowAt * cloudShadow`).
fn shadeFoliage(
  baseLit: vec3<f32>,
  albedo: vec3<f32>,
  normal: vec3<f32>,
  viewDir: vec3<f32>,
  sunDir: vec3<f32>,
  sunColor: vec3<f32>,
  thickness: f32,
  shadow: f32,
) -> vec3<f32> {
  let safeBase = foliageSafeNonNeg3(baseLit);
  let thickOk = thickness >= -1e20 && thickness <= 1e20;
  let trans = select(0.0, 1.0 - clamp(thickness, 0.0, 1.0), thickOk);
  let vis = foliageSafeUnit(shadow);
  let safeSun = foliageSafeNonNeg3(sunColor);
  let sunLen2 = dot(safeSun, safeSun);
  if (trans <= 0.0 || vis <= 0.0 || !(sunLen2 > 1e-12)) {
    return safeBase;
  }

  let V = foliageSafeNormalize(viewDir, vec3<f32>(1.0, 0.0, 0.0));
  let L = foliageSafeNormalize(sunDir, vec3<f32>(0.0, 0.0, 1.0));
  var N = foliageSafeNormalize(normal, vec3<f32>(0.0, 0.0, 1.0));
  var curNdotv = dot(N, V);
  if (curNdotv < 0.0) {
    N = foliageSafeNormalize(N - 1.4 * curNdotv * V, -N);
    curNdotv = dot(N, V);
  }

  // @shade-foliage-begin
  let safeAlb = foliageSafeNonNeg3(albedo);
  let ndotl = dot(N, L);
  let clampNdotl = max(ndotl, 0.0);

  // Soft wrap diffuse contribution around the foliage terminator beyond clamped Lambertian.
  let wrapDiffuse = max(ndotl + 0.48, 0.0) * (1.0 / 1.48);
  let wrapLift = max(wrapDiffuse - clampNdotl, 0.0) * (0.58 * trans);

  // Normal-distorted forward subsurface peak (into-the-star glow) without forming L + N*0.35 in 3D:
  // since |L|=1 and |N|=1, |L + 0.35*N|^2 == 1.1225 + 0.7 * dot(N, L) >= 0.4225.
  let vDotL = dot(V, L);
  let vNegDotB = -(vDotL + 0.35 * curNdotv);
  var backTerm = 0.0;
  if (vNegDotB > 0.0) {
    let vDotBack = min(vNegDotB * inverseSqrt(max(1.1225 + 0.7 * ndotl, 1e-10)), 1.0);
    backTerm = vDotBack * (vDotBack * vDotBack * 1.45 + sqrt(vDotBack) * 0.22);
  }
  let revWrap = max(0.40 - ndotl, 0.0) * (1.0 / 1.40);
  let transColor = foliageTransmissionTint(safeAlb);
  // Thin backlit fringes pick up the brightest glow; dense canopies keep grounded shadow masses.
  let transAmount = trans * (0.45 + 0.55 * trans);
  let scatter = transColor * ((backTerm + revWrap * 0.34) * transAmount);

  // Subtle grazing waxy cuticle highlight on lit foliage faces using |L + V|^2 == 2 + 2 * dot(V, L).
  var sheen = 0.0;
  if (ndotl > -0.08) {
    let hLen2 = 2.0 + 2.0 * vDotL;
    let nDotHVec = ndotl + curNdotv;
    if (hLen2 <= 1e-10 || nDotHVec > 0.0) {
      let ndoth = select(1.0, min(nDotHVec * inverseSqrt(max(hLen2, 1e-10)), 1.0), hLen2 > 1e-10);
      let h2 = ndoth * ndoth;
      let h4 = h2 * h2;
      let h16 = h4 * h4 * h4 * h4;
      let omv = 1.0 - clamp(curNdotv, 0.0, 1.0);
      let fresnel = omv * omv * omv;
      let sheenMask = smoothstep(-0.08, 0.28, ndotl) * (0.35 + 0.65 * fresnel);
      sheen = h16 * 0.08 * trans * sheenMask;
    }
  }

  let added = foliageSafeNonNeg3(
    (safeAlb * wrapLift + scatter + vec3<f32>(sheen)) * (safeSun * (vis * (2.2 * FOLIAGE_INV_PI))),
  );
  // @shade-foliage-end
  return safeBase + added;
}

// Blends distant terrain albedo into the forest canopy's ambient-trapped, chroma-calmed colour
// beyond the impostor band `[impostorFadeStartM, impostorFadeEndM]` so forest mass continues cleanly
// across distant hills and ridges (docs/design/33-visual-target.md pillar 5).
fn farForestTerrainColor(
  terrainAlbedo: vec3<f32>,
  canopyAlbedo: vec3<f32>,
  canopyCover: f32,
  distM: f32,
  impostorFadeStartM: f32,
  impostorFadeEndM: f32,
  worldNormal: vec3<f32>,
  viewDir: vec3<f32>,
) -> vec3<f32> {
  let safeTerrain = foliageSafeNonNeg3(terrainAlbedo);
  let cover = foliageSafeUnit(canopyCover);
  let distOk = distM >= 0.0 && distM <= 1e20;
  let startOk = impostorFadeStartM >= -1e20 && impostorFadeStartM <= 1e20;
  let endOk = impostorFadeEndM >= -1e20 && impostorFadeEndM <= 1e20;
  if (cover <= 0.0 || !distOk || !startOk || !endOk) {
    return safeTerrain;
  }
  let span = max(impostorFadeEndM - impostorFadeStartM, 1e-3);
  let fade = smoothstep(impostorFadeStartM, impostorFadeStartM + span, distM);
  if (fade <= 0.0) {
    return safeTerrain;
  }

  let N = fl16v3(foliageSafeNormalize(worldNormal, vec3<f32>(0.0, 0.0, 1.0)));
  let V = fl16v3(foliageSafeNormalize(viewDir, vec3<f32>(0.0, 0.0, 1.0)));
  // Looking across a forested slope exposes side silhouettes of crowns, closing vertical ground gaps.
  let grazing = fl16(1.0) - clamp(dot(N, V), fl16(0.0), fl16(1.0));
  let apparentCover = clamp(fl16(cover) * (fl16(0.86) + fl16(0.28) * grazing), fl16(0.0), fl16(0.94));

  let safeCanopyH = fl16v3(min(foliageSafeNonNeg3(canopyAlbedo), vec3<f32>(16384.0)));
  let safeTerrainH = fl16v3(min(safeTerrain, vec3<f32>(16384.0)));
  let luma = dot(safeCanopyH, fl16v3(fl16(0.2126), fl16(0.7152), fl16(0.0722)));
  // Match trees/lighting.ts chroma calming (> 500 m) and darken gently for trapped inter-crown cavities.
  let distCalm = fl16(clamp((distM - 500.0) / 3500.0, 0.0, 0.28));
  let calmed = mix(safeCanopyH, fl16v3(luma), distCalm);
  let cavityTrap = mix(fl16(0.92), fl16(0.76), apparentCover);
  let macroCanopy = calmed * cavityTrap;
  return vec3<f32>(mix(safeTerrainH, macroCanopy, apparentCover * fl16(fade)));
}
