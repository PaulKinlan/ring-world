// Carved builders' glyph-inscription OBB decal pass (`?flags=lore-decoder`, #1347).
// Composed after FRAME_UNIFORMS_WGSL, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL, and SKY_LIGHT_WGSL.
// Uses TAA-dynres safe `textureDimensions(depthTex, 0)` and a 6x4 SDF chisel atlas (`768x512`).

alias insf16 = f32;
alias insvec3 = vec3<f32>;

const INSC_HDR_CAP: f32 = 1.65;

// Metal-3 fast-math-safe ordered finite bounds (never use self-inequality).
fn insSafeF16(v: f32) -> insf16 {
  let ok = v >= -60000.0 && v <= 60000.0;
  return insf16(select(0.0, v, ok));
}

fn insSafeF16Vec3(v: vec3<f32>) -> insvec3 {
  let ok = (v >= vec3<f32>(-60000.0)) & (v <= vec3<f32>(60000.0));
  return insvec3(select(vec3<f32>(0.0), v, ok));
}

fn clampInscriptionsHdr(rgb: vec3<f32>) -> vec3<f32> {
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let safe = select(vec3<f32>(0.0), rgb, ok);
  let peak = max(safe.x, max(safe.y, safe.z));
  return select(safe, safe * (INSC_HDR_CAP / max(peak, 1e-6)), peak > INSC_HDR_CAP);
}

override INSC_USE_SPEC: bool = false;
override INSC_HAS_NR: bool = true;
override INSC_HAS_DECODED: bool = true;
override INSC_REDUCED_MOTION: bool = false;
override INSC_SUN_LIT: bool = true;

struct InscriptionDecal {
  // xyz: camera-relative center (m), w: halfWidthM (across 1..4 glyph cells)
  centerHalfWidth: vec4<f32>,
  // xyz: unit reading tangent, w: halfDepthM
  tangentDepth: vec4<f32>,
  // xyz: unit vertical bitangent, w: halfHeightM
  bitangentHalfHeight: vec4<f32>,
  // xyz: unit surface normal, w: packed 4x5-bit slot indices (0..23)
  normalPackedGlyphs: vec4<f32>,
  // x: glyphCount (1..4), y: decodedMask (4 bits), z: weathering [0..1], w: motionScale (0/1)
  glyphMeta: vec4<f32>,
  // rgb: decoded alloy inlay color, w: reserved
  inlayTone: vec4<f32>,
};

struct InscriptionPassParams {
  // x: 1.0 if normalRoughTex is bound, y: active count, z: fadeStartM, w: drawDistanceM
  info: vec4<f32>,
  // Precomputed sin(frame.time.x * 1.256637 + cellIdx * 0.7) for glyph cells 0..3.
  pulseTrig: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> decals: array<InscriptionDecal>;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var normalRoughTex: texture_2d<f32>;
@group(0) @binding(4) var glyphAtlas: texture_2d<f32>;
@group(0) @binding(5) var glyphSampler: sampler;
@group(0) @binding(6) var<uniform> passParams: InscriptionPassParams;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) @interpolate(flat, either) instanceIdx: u32,
  @location(1) @interpolate(flat, either) ringLight: vec2<f32>,
};

const CUBE_CORNERS = array<vec3<f32>, 36>(
  vec3<f32>(-1.0, -1.0, 1.0), vec3<f32>(1.0, -1.0, 1.0), vec3<f32>(1.0, 1.0, 1.0),
  vec3<f32>(-1.0, -1.0, 1.0), vec3<f32>(1.0, 1.0, 1.0), vec3<f32>(-1.0, 1.0, 1.0),
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(1.0, 1.0, -1.0), vec3<f32>(1.0, -1.0, -1.0),
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(-1.0, 1.0, -1.0), vec3<f32>(1.0, 1.0, -1.0),
  vec3<f32>(1.0, -1.0, 1.0), vec3<f32>(1.0, -1.0, -1.0), vec3<f32>(1.0, 1.0, -1.0),
  vec3<f32>(1.0, -1.0, 1.0), vec3<f32>(1.0, 1.0, -1.0), vec3<f32>(1.0, 1.0, 1.0),
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(-1.0, -1.0, 1.0), vec3<f32>(-1.0, 1.0, 1.0),
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(-1.0, 1.0, 1.0), vec3<f32>(-1.0, 1.0, -1.0),
  vec3<f32>(-1.0, 1.0, 1.0), vec3<f32>(1.0, 1.0, 1.0), vec3<f32>(1.0, 1.0, -1.0),
  vec3<f32>(-1.0, 1.0, 1.0), vec3<f32>(1.0, 1.0, -1.0), vec3<f32>(-1.0, 1.0, -1.0),
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(1.0, -1.0, -1.0), vec3<f32>(1.0, -1.0, 1.0),
  vec3<f32>(-1.0, -1.0, -1.0), vec3<f32>(1.0, -1.0, 1.0), vec3<f32>(-1.0, -1.0, 1.0),
);

@vertex
fn vs(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) iIdx: u32) -> VsOut {
  let d = decals[iIdx];
  let local = CUBE_CORNERS[min(vIdx, 35u)];
  let posCam = d.centerHalfWidth.xyz
    + d.tangentDepth.xyz * (local.x * d.centerHalfWidth.w)
    + d.bitangentHalfHeight.xyz * (local.y * d.bitangentHalfHeight.w)
    + d.normalPackedGlyphs.xyz * (local.z * d.tangentDepth.w);

  let sNorm = frame.cameraRing.w;
  let halfW = max(frame.ring.y * 0.5, 1.0);
  let uNorm = clamp(frame.cameraRing.y / halfW, -1.0, 1.0);
  let localLight = lightSampleAtVec4x4(
    frame.light[0],
    frame.light[1],
    frame.light[2],
    frame.light[3],
    sNorm,
    uNorm,
  );
  let hasLightBlock =
    (abs(frame.light[0].x) + abs(frame.light[0].y) + abs(frame.light[0].z) +
     abs(frame.light[0].w) + abs(frame.light[1].x) + abs(frame.light[1].y)) > 0.0;
  let blockSunVis = select(1.0, clamp(localLight.sunVisible, 0.0, 1.0), hasLightBlock);
  let blockSky = select(max(frame.sunDir.w * 0.75, 0.04), max(localLight.skyLight, 0.02), hasLightBlock);

  var out: VsOut;
  let clipPos = frame.viewProj * vec4<f32>(posCam, 1.0);
  let clipValid =
    clipPos.w >= -1e20 &&
    clipPos.w <= 1e20 &&
    abs(clipPos.x) <= 1e20 &&
    abs(clipPos.y) <= 1e20 &&
    abs(clipPos.z) <= 1e20;
  out.clipPos = select(vec4<f32>(2.0, 2.0, 0.0, 1.0), clipPos, clipValid);
  out.instanceIdx = iIdx;
  out.ringLight = vec2<f32>(blockSunVis, blockSky);
  return out;
}

fn hash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  // Returning vec4(0.0) under src-alpha / one-minus-src-alpha blend is an exact no-op
  // while keeping hardware Early-Z / Forward Pixel Kill enabled on Metal 3 TBDR GPUs.
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let pix = clamp(vec2<i32>(in.clipPos.xy), vec2<i32>(0, 0), dims - vec2<i32>(1, 1));
  let depth = textureLoad(depthTex, pix, 0);
  if (!(depth > 0.0 && depth <= 1.0)) {
    return vec4<f32>(0.0);
  }

  // Always scale @builtin(position).xy by 1 / textureDimensions(depthTex, 0) for TAA dynres safety.
  let invDims = vec2<f32>(1.0) / vec2<f32>(dims);
  let ndc = pixelToNdc(in.clipPos.xy, invDims);
  let posCam = unprojectReversedZ(ndc, depth, frame.invViewProj);

  let d = decals[in.instanceIdx];
  let rel = posCam - d.centerHalfWidth.xyz;
  let lx = dot(rel, d.tangentDepth.xyz) / max(d.centerHalfWidth.w, 1e-4);
  let ly = dot(rel, d.bitangentHalfHeight.xyz) / max(d.bitangentHalfHeight.w, 1e-4);
  let lz = dot(rel, d.normalPackedGlyphs.xyz) / max(d.tangentDepth.w, 1e-4);
  if (abs(lx) > 1.0 || abs(ly) > 1.0 || abs(lz) > 1.0) {
    return vec4<f32>(0.0);
  }

  let fadeStart = max(passParams.info.z, 0.0);
  let drawDist = max(passParams.info.w, fadeStart + 1.0);
  let camDistSq = dot(posCam, posCam);
  if (!(camDistSq >= 0.0 && camDistSq < drawDist * drawDist)) {
    return vec4<f32>(0.0);
  }
  var distFade: insf16 = insf16(1.0);
  if (camDistSq > fadeStart * fadeStart) {
    let camDist = sqrt(camDistSq);
    distFade = insf16(1.0 - smoothstep(fadeStart, drawDist, camDist));
    if (distFade <= insf16(0.002)) {
      return vec4<f32>(0.0);
    }
  }

  let glyphCount = clamp(floor(d.glyphMeta.x + 0.5), 1.0, 4.0);
  let uBand = (lx * 0.5 + 0.5) * glyphCount;
  let cellIdx = u32(clamp(floor(uBand), 0.0, glyphCount - 1.0));
  let cellU = clamp(fract(uBand), 0.02, 0.98);
  let cellV = clamp(0.5 - ly * 0.5, 0.02, 0.98);

  let packed = u32(max(d.normalPackedGlyphs.w + 0.5, 0.0));
  let slot = (packed >> (cellIdx * 5u)) & 31u;
  if (slot >= 24u) {
    return vec4<f32>(0.0);
  }
  // Exact row = slot / 6, col = slot % 6 for 0 <= slot < 24 without integer division.
  let row = (slot * 43u) >> 8u;
  let col = slot - row * 6u;
  let atlasInv = vec2<f32>(1.0 / 6.0, 1.0 / 4.0);
  let atlasUv = (vec2<f32>(f32(col), f32(row)) + vec2<f32>(cellU, cellV)) * atlasInv;

  let sdf = textureSampleLevel(glyphAtlas, glyphSampler, atlasUv, 0.0).r;
  // Early-out outside carved groove & chisel bevel (~78% of OBB fragments rejected here).
  if (sdf <= 0.32) {
    return vec4<f32>(0.0);
  }

  let sdf16 = insf16(clamp(sdf, 0.0, 1.0));
  let g16 = smoothstep(insf16(0.46), insf16(0.56), sdf16);
  let b16 = smoothstep(insf16(0.32), insf16(0.50), sdf16) * (insf16(1.0) - g16 * insf16(0.65));

  // Weathering pits attenuate shallow edges naturally while keeping deep carved centers legible.
  let weatherH = insf16(clamp(d.glyphMeta.z, 0.0, 1.0));
  var weatherCut: insf16 = insf16(1.0);
  if (weatherH > insf16(0.0)) {
    let grain = hash21(vec2<f32>(lx * 42.0 + f32(in.instanceIdx) * 3.1, ly * 42.0));
    weatherCut = insf16(1.0) - weatherH * insf16(0.55) * insf16(step(0.62, grain));
  }
  let alpha = clamp((b16 * insf16(0.68) + g16 * insf16(0.94)) * weatherCut * distFade, insf16(0.0), insf16(1.0));
  if (alpha <= insf16(0.01)) {
    return vec4<f32>(0.0);
  }

  var sunVis: insf16 = insf16(0.0);
  var specCatch: insf16 = insf16(0.0);
  let safeSunCol = insSafeF16Vec3(clamp(frame.sunColor.rgb, vec3<f32>(0.0), vec3<f32>(32.0)));
  let safeSkyLight = insSafeF16(clamp(in.ringLight.y, 0.0, 4.0));
  var irr = safeSunCol * (insf16(0.24) * safeSkyLight);
  if (!INSC_USE_SPEC || INSC_SUN_LIT) {
    // Approximate chisel bevel gradient cleanly from 2 SDF offsets inside the cell (keep f32 for exact diff).
    let epsUv = vec2<f32>(0.0018, 0.0027);
    let sdfR = textureSampleLevel(glyphAtlas, glyphSampler, atlasUv + vec2<f32>(epsUv.x, 0.0), 0.0).r;
    let sdfB = textureSampleLevel(glyphAtlas, glyphSampler, atlasUv + vec2<f32>(0.0, epsUv.y), 0.0).r;

    let safeDecalN = insSafeF16Vec3(d.normalPackedGlyphs.xyz);
    var surfN = safeDecalN;
    if ((!INSC_USE_SPEC || INSC_HAS_NR) && passParams.info.x > 0.5) {
      let nrDims = vec2<i32>(textureDimensions(normalRoughTex, 0));
      if (nrDims.x > 0 && nrDims.y > 0) {
        let nrPix = clamp(pix, vec2<i32>(0, 0), nrDims - vec2<i32>(1, 1));
        let nr = textureLoad(normalRoughTex, nrPix, 0);
        if (nr.w > 0.001 || nr.z > 0.001) {
          surfN = insSafeF16Vec3(octDecode(nr.xy));
        }
      }
    }

    let bevelStrength = (1.0 - d.glyphMeta.z * 0.55) * 4.5;
    let gradT = insSafeF16((sdf - sdfR) * bevelStrength);
    let gradB = insSafeF16((sdfB - sdf) * bevelStrength);
    let chiselRaw = surfN + insSafeF16Vec3(d.tangentDepth.xyz) * gradT + insSafeF16Vec3(d.bitangentHalfHeight.xyz) * gradB;
    let chiselLen2 = dot(chiselRaw, chiselRaw);
    let chiselN = select(
      safeDecalN,
      chiselRaw * inverseSqrt(max(chiselLen2, insf16(1e-4))),
      chiselLen2 > insf16(1e-4) && chiselLen2 <= insf16(60000.0),
    );

    let sunRaw = insSafeF16Vec3(frame.sunDir.xyz);
    let sunLen2 = dot(sunRaw, sunRaw);
    let L = select(
      insvec3(0.0, 0.0, 1.0),
      sunRaw * inverseSqrt(max(sunLen2, insf16(1e-4))),
      sunLen2 > insf16(1e-4) && sunLen2 <= insf16(60000.0),
    );
    sunVis = clamp(insSafeF16(frame.sunDir.w) * insSafeF16(in.ringLight.x), insf16(0.0), insf16(1.0));
    let ndl = max(dot(chiselN, L), insf16(0.0));
    irr = safeSunCol * (ndl * insf16(1.65) * sunVis) + irr;

    // Power-free Blinn-Phong star-lit rim glint along freshly chiselled builder-alloy bevels.
    let viewVec = -posCam * inverseSqrt(max(camDistSq, 1e-4));
    let halfRaw = L + insSafeF16Vec3(viewVec);
    let halfLen2 = dot(halfRaw, halfRaw);
    let H = select(
      L,
      halfRaw * inverseSqrt(max(halfLen2, insf16(1e-4))),
      halfLen2 > insf16(1e-4) && halfLen2 <= insf16(60000.0),
    );
    let ndh = max(dot(chiselN, H), insf16(0.0));
    let ndh2 = ndh * ndh;
    let ndh4 = ndh2 * ndh2;
    let ndh8 = ndh4 * ndh4;
    let alloyFactor = insSafeF16(1.0 - d.glyphMeta.z * 0.6);
    specCatch = ndh8 * sunVis * alloyFactor * insf16(0.42);
  }

  // Darkened carved stone recess + star-lit chisel bevel rim + warm builder-alloy inlay when decoded.
  let carvedStone = insvec3(0.055, 0.06, 0.068) * mix(insf16(1.0), insf16(0.42), g16);
  let bevelGlint = safeSunCol * (specCatch * b16);
  var hdr = carvedStone * irr + insvec3(0.012, 0.014, 0.016) * b16 + bevelGlint;
  if (!INSC_USE_SPEC || INSC_HAS_DECODED) {
    let maskInt = u32(max(d.glyphMeta.y + 0.5, 0.0));
    let isDecoded = ((maskInt >> cellIdx) & 1u) != 0u;
    if (isDecoded) {
      // Gentle non-flashing <= 0.20 Hz breathing glow (0 under reducedMotion).
      var pulse: insf16 = insf16(1.0);
      if ((!INSC_USE_SPEC || !INSC_REDUCED_MOTION) && d.glyphMeta.w != 0.0) {
        pulse = insf16(1.0) + insf16(0.18) * insSafeF16(d.glyphMeta.w) * insSafeF16(passParams.pulseTrig[cellIdx]);
      }
      let core16 = smoothstep(insf16(0.54), insf16(0.66), sdf16);
      let safeInlay = insSafeF16Vec3(clamp(d.inlayTone.rgb, vec3<f32>(0.0), vec3<f32>(2.0)));
      let inlayBase = safeInlay * (insf16(0.48) * g16 + insf16(0.16) * b16);
      let inlayCore = mix(safeInlay, insvec3(1.0, 0.94, 0.80), insf16(0.35)) * (insf16(0.28) * core16);
      hdr += (inlayBase + inlayCore) * (pulse * (insf16(0.55) + insf16(0.45) * sunVis));
    }
  }

  let clampedRgb = clampInscriptionsHdr(vec3<f32>(hdr));
  let alphaF32 = f32(alpha);
  let safeAlpha = select(0.0, clamp(alphaF32, 0.0, 1.0), alphaF32 >= 0.0 && alphaF32 <= 1.0);
  return vec4<f32>(clampedRgb, safeAlpha);
}
