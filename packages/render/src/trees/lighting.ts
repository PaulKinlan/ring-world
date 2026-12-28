// Shared WGSL shading and complementary screen-space dither snippets for instanced tree meshes
// and far impostor billboards. Lighting matches terrain.wgsl (same sunDir/sunVis plate shadow
// dimming, sunColor radiance, hemisphere sky/ground fill, and > 500 m chroma calming).

/** Hue-preserving HDR radiance cap enforced on tree foliage, crowns, and bark. */
export const TREE_HDR_CAP = 3.2;

export const TREE_F32_ALIASES_WGSL = ['alias tf16 = f32;', 'alias tvec3 = vec3<f32>;'].join('\n');

export const TREE_F16_ALIASES_WGSL = [
  'enable f16;',
  'alias tf16 = f16;',
  'alias tvec3 = vec3<f16>;',
].join('\n');

export const TREE_SURFACE_VARIATION_WGSL = /* wgsl */ `
// Deterministic per-vertex organic canopy self-AO, sunlit crown-tip gradient, lobe foliage
// variation, root-collar darkening, and vertical bark furrow modulation in model Y-up space.
fn shadeTreeVertexAlbedo(
  modelPos: vec3<f32>,
  modelNormalY: f32,
  heightM: f32,
  radiusM: f32,
  isLeaf: f32,
  instTint: f32,
  bark: vec3<f32>,
  leafA: vec3<f32>,
  leafB: vec3<f32>,
) -> vec3<f32> {
  let safeH = max(heightM, 0.1);
  let safeR = max(radiusM, 0.1);
  let hNorm = clamp(modelPos.y / safeH, 0.0, 1.0);
  let rSq = modelPos.x * modelPos.x + modelPos.z * modelPos.z;
  let rNorm = clamp(sqrt(rSq) / safeR, 0.0, 1.0);
  let upN = clamp(modelNormalY, -1.0, 1.0);

  if (isLeaf >= 1.0) {
    // Subtle deterministic per-lobe leafA/leafB variation (+/- 0.16) around the tree's instance tint.
    let lobeWave = sin(modelPos.x * 1.35 + modelPos.y * 0.95 - modelPos.z * 1.15) *
      cos(modelPos.z * 1.25 - modelPos.x * 0.85 + modelPos.y * 0.65);
    let leafCol = mix(leafA, leafB, clamp(instTint + lobeWave * 0.16, 0.0, 1.0));
    // Canopy internal self-AO & sunlit outer crown-tip gradient (~0.64x interior -> ~1.12x tips).
    let crownExposure = clamp(
      0.36 * hNorm + 0.34 * rNorm + 0.30 * (0.5 + 0.5 * upN),
      0.0,
      1.0,
    );
    return clamp(leafCol * mix(0.64, 1.12, crownExposure), vec3<f32>(0.0), vec3<f32>(1.0));
  }
  if (isLeaf <= 0.0) {
    // Trunk & limb depth: smooth soil-contact AO near ground entry (y <= 0.26 m), root-collar
    // occlusion (< 0.14 hNorm), subtle earthy/mossy root-collar ground blend (y <= 1.4 m,
    // stronger on upward-facing buttress flares), under-canopy shade, and bark furrow contrast.
    let soilContact = mix(0.48, 1.0, smoothstep(-0.18, 0.26, modelPos.y));
    let rootCollar = soilContact * mix(0.76, 1.0, smoothstep(0.0, 0.14, hNorm));
    let underCanopy = 1.0 - 0.18 * smoothstep(0.45, 0.85, hNorm) * (1.0 - 0.5 * rNorm);
    let hasAngle = rSq > 1e-8;
    let angle = select(0.0, atan2(modelPos.z, select(1.0, modelPos.x, hasAngle)), hasAngle);
    let furrow = sin(angle * 7.0 + modelPos.y * 0.45) * 0.65 +
      cos(angle * 13.0 - modelPos.y * 0.9) * 0.35;
    let soilBand = 1.0 - smoothstep(-0.08, 0.52, modelPos.y);
    let mossFade = 1.0 - smoothstep(0.0, 1.4, max(modelPos.y, 0.0));
    let upFlare = clamp(upN, 0.0, 1.0);
    let mossWeight = mossFade * (0.18 + 0.52 * upFlare) * (0.78 + 0.22 * clamp(furrow, -1.0, 1.0));
    let soilTone = vec3<f32>(0.088, 0.074, 0.054);
    let mossTone = mix(vec3<f32>(0.082, 0.108, 0.052), leafA * 0.42, 0.32);
    let collarBark = mix(
      mix(bark, mossTone, clamp(mossWeight * 0.55, 0.0, 0.55)),
      soilTone,
      soilBand * 0.45,
    );
    let barkShade = rootCollar * underCanopy * (0.98 + 0.10 * furrow);
    return clamp(collarBark * barkShade, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  let lobeWave = sin(modelPos.x * 1.35 + modelPos.y * 0.95 - modelPos.z * 1.15) *
    cos(modelPos.z * 1.25 - modelPos.x * 0.85 + modelPos.y * 0.65);
  let leafCol = mix(leafA, leafB, clamp(instTint + lobeWave * 0.16, 0.0, 1.0));
  let crownExposure = clamp(
    0.36 * hNorm + 0.34 * rNorm + 0.30 * (0.5 + 0.5 * upN),
    0.0,
    1.0,
  );
  let leafShade = mix(0.64, 1.12, crownExposure);

  let soilContact = mix(0.48, 1.0, smoothstep(-0.18, 0.26, modelPos.y));
  let rootCollar = soilContact * mix(0.76, 1.0, smoothstep(0.0, 0.14, hNorm));
  let underCanopy = 1.0 - 0.18 * smoothstep(0.45, 0.85, hNorm) * (1.0 - 0.5 * rNorm);
  let hasAngle = rSq > 1e-8;
  let angle = select(0.0, atan2(modelPos.z, select(1.0, modelPos.x, hasAngle)), hasAngle);
  let furrow = sin(angle * 7.0 + modelPos.y * 0.45) * 0.65 +
    cos(angle * 13.0 - modelPos.y * 0.9) * 0.35;
  let soilBand = 1.0 - smoothstep(-0.08, 0.52, modelPos.y);
  let mossFade = 1.0 - smoothstep(0.0, 1.4, max(modelPos.y, 0.0));
  let upFlare = clamp(upN, 0.0, 1.0);
  let mossWeight = mossFade * (0.18 + 0.52 * upFlare) * (0.78 + 0.22 * clamp(furrow, -1.0, 1.0));
  let soilTone = vec3<f32>(0.088, 0.074, 0.054);
  let mossTone = mix(vec3<f32>(0.082, 0.108, 0.052), leafA * 0.42, 0.32);
  let collarBark = mix(
    mix(bark, mossTone, clamp(mossWeight * 0.55, 0.0, 0.55)),
    soilTone,
    soilBand * 0.45,
  );
  let barkShade = rootCollar * underCanopy * (0.98 + 0.10 * furrow);

  let baseCol = mix(collarBark, leafCol, isLeaf);
  let shadeFactor = mix(barkShade, leafShade, isLeaf);
  return clamp(baseCol * shadeFactor, vec3<f32>(0.0), vec3<f32>(1.0));
}
`;

export const TREE_LIGHTING_WGSL = /* wgsl */ `${TREE_SURFACE_VARIATION_WGSL}
// Extended-range 4th-order Taylor sinc (< 5.2e-11 error for |x| < 0.08) avoids hardware sin()
// across orbital and great rings while matching CYLINDER_MATH_WGSL bit-identically.
fn treeSincSafe(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 0.08) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 / 120.0);
  }
  return sin(x) / x;
}

fn treeCylinderCamRelPos(ds: f32, du: f32, h: f32, camH: f32, radiusM: f32) -> vec3<f32> {
  let R = max(1000.0, radiusM);
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let s1 = treeSincSafe(theta);
  let s2 = treeSincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let twoSinHalfSq = 2.0 * sinHalf * sinHalf;
  return vec3<f32>(
    ds * s1 - h * sinTheta,
    du,
    (h - camH) + ds * (s2 * sinHalf) - h * twoSinHalfSq,
  );
}

// Interleaved Gradient Noise (Jimenez 2014) in [0, 1).
fn treeDitherNoise(fragXY: vec2<f32>) -> f32 {
  // Fold component access before Naga specializes pipeline overrides.
  const magic = vec3<f32>(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(floor(fragXY), magic.xy)));
}

// Signed fadeCode:
//   +weight in (0, 1] -> outgoing fade (keeps noise < weight)
//   -weight in [-1, 0) -> incoming fade complementary to outgoing (keeps noise >= 1.0 - weight)
fn treeDitherKeep(fragXY: vec2<f32>, fadeCode: f32) -> bool {
  if (fadeCode >= 0.999 || fadeCode <= -0.999) {
    return true;
  }
  let n = treeDitherNoise(fragXY);
  if (fadeCode > 0.0) {
    return n < fadeCode;
  }
  return n >= (1.0 + fadeCode);
}

// Deterministic integer-mixed object-space cell hashes in [0, 1) for seasonal leaf thinning (#5208).
// Locked to tree model / billboard UV space (never screen clipPos.xy) so TAA never flickers.
fn treeLeafHash3(cellPos: vec3<f32>) -> f32 {
  let c = vec3<i32>(floor(cellPos));
  var h = bitcast<u32>(c.x) * 0x9e3779b1u;
  h = (h ^ (bitcast<u32>(c.y) * 0x85ebca77u)) * 0xc2b2ae3du;
  h = (h ^ (bitcast<u32>(c.z) * 0x27d4eb2fu)) * 0x165667b1u;
  h = h ^ (h >> 15u);
  h = h * 0x2c1b3c6du;
  h = h ^ (h >> 12u);
  return f32(h >> 8u) * (1.0 / 16777216.0);
}

fn treeLeafHash2(cellPos: vec2<f32>) -> f32 {
  let c = vec2<i32>(floor(cellPos));
  var h = bitcast<u32>(c.x) * 0x9e3779b1u;
  h = (h ^ (bitcast<u32>(c.y) * 0x85ebca77u)) * 0xc2b2ae3du;
  h = h ^ (h >> 15u);
  h = h * 0x2c1b3c6du;
  h = h ^ (h >> 12u);
  return f32(h >> 8u) * (1.0 / 16777216.0);
}

fn treeLeafThinKeep(cellPos: vec3<f32>, keepThresh: f32) -> bool {
  if (keepThresh >= 0.999) {
    return true;
  }
  if (keepThresh <= 0.01) {
    return false;
  }
  return treeLeafHash3(cellPos) < keepThresh;
}

fn safeNormalizeTree(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-8)), len2 > 1e-8);
}

// NaN- and +Inf-safe hue-preserving HDR headroom clamp (TREE_HDR_CAP = 3.2) keeping sunlit crowns crisp without clipping hue.
// Uses ordered comparisons (>= 0.0 and <= 1e20) rather than self-equality so Apple Metal 3 -ffast-math cannot fold NaN checks away.
fn treeHdrClamp(rgb: vec3<f32>) -> vec3<f32> {
  let clean = select(
    select(vec3<f32>(0.0), vec3<f32>(1e20), rgb > vec3<f32>(1e20)),
    rgb,
    (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)),
  );
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, 3.2 / max(peak, 3.2), peak > 3.2);
  return clean * scale;
}

// Matches terrain.wgsl direct + hemisphere fill and plate shadow dimming (frame.sunDir.w).
fn shadeTreeLit(
  shadedAlbedo: vec3<f32>,
  worldN: vec3<f32>,
  isLeaf: f32,
  backScatter: f32,
) -> vec3<f32> {
  let N = safeNormalizeTree(worldN, vec3<f32>(0.0, 0.0, 1.0));
  let L = safeNormalizeTree(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let rawSunVis = frame.sunDir.w;
  let sunVis = select(
    select(0.0, 1.0, rawSunVis > 1.0),
    rawSunVis,
    rawSunVis >= 0.0 && rawSunVis <= 1.0,
  );
  let rawSun = frame.sunColor.rgb;
  let sunCol = select(
    select(vec3<f32>(0.0), vec3<f32>(1e12), rawSun > vec3<f32>(1e12)),
    rawSun,
    (rawSun >= vec3<f32>(0.0)) & (rawSun <= vec3<f32>(1e12)),
  );
  let sunVisH = tf16(sunVis);
  // Clamp f16 sun copy to <= 16.0 so sunColH * sunColH (<= 256) never overflows f16 (65504 -> +Inf -> NaN).
  let sunColH = tvec3(min(sunCol, vec3<f32>(16.0)));
  let safeAlb = select(
    select(vec3<f32>(0.0), vec3<f32>(4.0), shadedAlbedo > vec3<f32>(4.0)),
    shadedAlbedo,
    (shadedAlbedo >= vec3<f32>(0.0)) & (shadedAlbedo <= vec3<f32>(4.0)),
  );
  let albH = tvec3(safeAlb);

  let rawNdotL = dot(N, L);
  // Subtle wrap diffuse and warm backlit transmission for foliage clusters.
  let ndotl = max(rawNdotL, 0.0);
  let wrapLeaf = clamp((rawNdotL + 0.35) * (1.0 / 1.35), 0.0, 1.0);
  let litTerm = mix(ndotl, wrapLeaf, isLeaf * 0.55);

  let skyOcc = tf16(0.52 + 0.48 * litTerm);
  let skyFill = tvec3(tf16(0.15), tf16(0.22), tf16(0.34)) * (tf16(0.12) + tf16(0.88) * sunVisH) * skyOcc;
  let sunWarmth = clamp(sunColH, tvec3(tf16(0.45)), tvec3(tf16(1.6)));
  let groundFill =
    tvec3(tf16(0.04), tf16(0.036), tf16(0.030)) *
    mix(tvec3(tf16(1.0)), sunWarmth, tf16(0.45)) *
    (tf16(0.15) + tf16(0.85) * sunVisH);
  let hemi = vec3<f32>(mix(groundFill, skyFill, tf16(0.5 + 0.5 * N.z)));

  // Star-tinted sunlit upper-crown rim highlight on foliage crowns (strictly 0 at night and on bark).
  let crownUp = clamp(tf16(N.z), tf16(0.0), tf16(1.0));
  let crownRim = crownUp * smoothstep(tf16(0.02), tf16(0.75), tf16(litTerm)) * tf16(isLeaf) * sunVisH;
  let rimAdd = vec3<f32>(mix(albH, sunColH, tf16(0.42)) * sunColH * (crownRim * tf16(0.28)));

  return treeHdrClamp(shadedAlbedo * (hemi + sunCol * ((litTerm + backScatter) * (sunVis * 2.2))) + rimAdd);
}

fn shadeTreeSurface(
  albedo: vec3<f32>,
  worldN: vec3<f32>,
  viewDir: vec3<f32>,
  distM: f32,
  isLeaf: f32,
) -> vec3<f32> {
  let L = safeNormalizeTree(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let bs = clamp(dot(viewDir, -L), 0.0, 1.0);
  let backScatter = (bs * bs * bs) * isLeaf * 0.28;

  let rawLuma = dot(albedo, vec3<f32>(0.2126, 0.7152, 0.0722));
  let distCalm = clamp((distM - 500.0) / 3500.0, 0.0, 0.22);
  let calmedAlbedo = mix(albedo, vec3<f32>(rawLuma), distCalm);
  let brightTrim = mix(1.0, 0.72, smoothstep(0.28, 0.52, rawLuma));
  return shadeTreeLit(calmedAlbedo * brightTrim, worldN, isLeaf, backScatter);
}

fn treeSafeSunVis() -> f32 {
  let rawSunVis = frame.sunDir.w;
  return select(
    select(0.0, 1.0, rawSunVis > 1.0),
    rawSunVis,
    rawSunVis >= 0.0 && rawSunVis <= 1.0,
  );
}

fn treeSafeSunCol() -> vec3<f32> {
  let rawSun = frame.sunColor.rgb;
  return select(
    select(vec3<f32>(0.0), vec3<f32>(1e12), rawSun > vec3<f32>(1e12)),
    rawSun,
    (rawSun >= vec3<f32>(0.0)) & (rawSun <= vec3<f32>(1e12)),
  );
}

// View-dependent Schlick grazing waxy-cuticle sky sheen (F0 = 0.035) active even on shadowed
// and dusk/night foliage crowns, matching terrain.wgsl horizon sky-reflection tint at zero extra fetches.
fn shadeTreeCuticleSkySheen(
  worldN: vec3<f32>,
  viewDir: vec3<f32>,
  distM: f32,
  isLeaf: f32,
) -> vec3<f32> {
  if (isLeaf <= 0.02 || distM >= 420.0) {
    return vec3<f32>(0.0);
  }
  let rawN = safeNormalizeTree(worldN, vec3<f32>(0.0, 0.0, 1.0));
  let V = safeNormalizeTree(viewDir, vec3<f32>(0.0, 0.0, 1.0));
  var nSide = rawN;
  if (dot(nSide, V) < 0.0) {
    nSide = -nSide;
  }
  let Nh = tvec3(nSide);
  let Vh = tvec3(V);
  let ndotv = clamp(dot(Nh, Vh), tf16(0.001), tf16(1.0));
  let omv = tf16(1.0) - ndotv;
  let omv2 = omv * omv;
  let fresnel = tf16(0.035) + tf16(0.615) * (omv2 * omv2 * omv);
  let R = reflect(-Vh, Nh);
  let rUp = clamp(R.z, tf16(0.0), tf16(1.0));
  let omr = tf16(1.0) - rUp;
  let sunVisH = tf16(treeSafeSunVis());
  let sunColH = tvec3(min(treeSafeSunCol(), vec3<f32>(16.0)));
  let skyEnvDay =
    sunColH *
    mix(tvec3(tf16(0.10), tf16(0.17), tf16(0.30)), tvec3(tf16(0.36), tf16(0.48), tf16(0.66)), omr * omr) *
    (tf16(0.14) + tf16(0.86) * sunVisH);
  let skyEnvCol = mix(
    tvec3(tf16(0.008), tf16(0.012), tf16(0.022)),
    skyEnvDay,
    smoothstep(tf16(0.0), tf16(0.15), sunVisH),
  );
  let skyReflVis = smoothstep(tf16(-0.18), tf16(0.22), R.z);
  let distFade = tf16(1.0 - smoothstep(120.0, 420.0, distM));
  return treeHdrClamp(vec3<f32>(skyEnvCol * (fresnel * skyReflVis * distFade * tf16(isLeaf) * tf16(0.42))));
}

// Close-range (< 90 m) LOD0 sunlit GGX micro-specular highlight over frond-vein perturbed normals.
fn shadeTreeFrondVeinGgx(
  worldN: vec3<f32>,
  viewDir: vec3<f32>,
  distM: f32,
  isLeaf: f32,
  frondTrans: f32,
) -> vec3<f32> {
  let sunVis = treeSafeSunVis();
  if (isLeaf <= 0.5 || distM >= 90.0 || sunVis <= 1e-4) {
    return vec3<f32>(0.0);
  }
  let rawN = safeNormalizeTree(worldN, vec3<f32>(0.0, 0.0, 1.0));
  let V = safeNormalizeTree(viewDir, vec3<f32>(0.0, 0.0, 1.0));
  let L = safeNormalizeTree(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  var nSide = rawN;
  if (dot(nSide, V) < 0.0) {
    nSide = -nSide;
  }
  let ndotl = max(dot(nSide, L), 0.0);
  if (ndotl <= 1e-4) {
    return vec3<f32>(0.0);
  }
  let ndotv = clamp(dot(nSide, V), 0.001, 1.0);
  let H = safeNormalizeTree(L + V, nSide);
  let ndoth = clamp(dot(nSide, H), 0.0, 1.0);
  if (ndoth <= 1e-4) {
    return vec3<f32>(0.0);
  }
  let vdoth = clamp(dot(V, H), 0.0, 1.0);
  let tClamped = clamp(frondTrans, 0.0, 1.0);
  let a = mix(0.28, 0.16, tClamped);
  let a2 = a * a;
  let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
  let omvh = 1.0 - vdoth;
  let omvh2 = omvh * omvh;
  let fresnel = 0.035 + 0.58 * (omvh2 * omvh2 * omvh);
  let kG = mix(0.26, 0.18, tClamped);
  let visDenom = max((ndotl * (1.0 - kG) + kG) * (ndotv * (1.0 - kG) + kG), 0.08);
  let ct = min((a2 * 0.318309886) / (denom * denom * 4.0 * visDenom) * fresnel * ndotl, 3.0);
  let distFade = 1.0 - smoothstep(45.0, 90.0, distM);
  let sunCol = min(treeSafeSunCol(), vec3<f32>(16.0));
  return treeHdrClamp(sunCol * (ct * distFade * sunVis * smoothstep(0.05, 0.35, ndotl) * 0.55));
}

fn shadeTreeCrownDetail(
  frondN: vec3<f32>,
  viewDirDist: vec4<f32>,
  isLeaf: f32,
  isLod0: bool,
  frondTrans: f32,
) -> vec3<f32> {
  let sheen = shadeTreeCuticleSkySheen(frondN, viewDirDist.xyz, viewDirDist.w, isLeaf);
  if (!isLod0) {
    return sheen;
  }
  return treeHdrClamp(
    sheen + shadeTreeFrondVeinGgx(frondN, viewDirDist.xyz, viewDirDist.w, isLeaf, frondTrans),
  );
}
`;
