// Carved builders' glyph-inscription OBB decal pass (`?flags=lore-decoder`, #1347).
// Composed after FRAME_UNIFORMS_WGSL, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL, and SKY_LIGHT_WGSL.
// Uses TAA-dynres safe `textureDimensions(depthTex, 0)` and a 6x4 SDF chisel atlas (`768x512`).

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
  @location(0) @interpolate(flat) instanceIdx: u32,
  @location(1) @interpolate(flat) ringLight: vec2<f32>,
};

fn cubeCorner(vIdx: u32) -> vec3<f32> {
  let c0 = vec3<f32>(-1.0, -1.0,  1.0);
  let c1 = vec3<f32>( 1.0, -1.0,  1.0);
  let c2 = vec3<f32>( 1.0,  1.0,  1.0);
  let c3 = vec3<f32>(-1.0,  1.0,  1.0);
  let c4 = vec3<f32>(-1.0, -1.0, -1.0);
  let c5 = vec3<f32>( 1.0, -1.0, -1.0);
  let c6 = vec3<f32>( 1.0,  1.0, -1.0);
  let c7 = vec3<f32>(-1.0,  1.0, -1.0);
  switch (vIdx) {
    case 0u: { return c0; } case 1u: { return c1; } case 2u: { return c2; }
    case 3u: { return c0; } case 4u: { return c2; } case 5u: { return c3; }
    case 6u: { return c4; } case 7u: { return c6; } case 8u: { return c5; }
    case 9u: { return c4; } case 10u: { return c7; } case 11u: { return c6; }
    case 12u: { return c1; } case 13u: { return c5; } case 14u: { return c6; }
    case 15u: { return c1; } case 16u: { return c6; } case 17u: { return c2; }
    case 18u: { return c4; } case 19u: { return c0; } case 20u: { return c3; }
    case 21u: { return c4; } case 22u: { return c3; } case 23u: { return c7; }
    case 24u: { return c3; } case 25u: { return c2; } case 26u: { return c6; }
    case 27u: { return c3; } case 28u: { return c6; } case 29u: { return c7; }
    case 30u: { return c4; } case 31u: { return c5; } case 32u: { return c1; }
    case 33u: { return c4; } case 34u: { return c1; } default: { return c0; }
  }
}

@vertex
fn vs(@builtin(vertex_index) vIdx: u32, @builtin(instance_index) iIdx: u32) -> VsOut {
  let d = decals[iIdx];
  let local = cubeCorner(vIdx);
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
  out.clipPos = frame.viewProj * vec4<f32>(posCam, 1.0);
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
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    discard;
  }
  let pix = clamp(
    vec2<i32>(in.clipPos.xy),
    vec2<i32>(0, 0),
    max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0)),
  );
  let depth = textureLoad(depthTex, pix, 0);
  if (depth <= 0.0) {
    discard;
  }

  // Always scale @builtin(position).xy by 1 / textureDimensions(depthTex, 0) for TAA dynres safety.
  let invDims = vec2<f32>(1.0) / max(vec2<f32>(dims), vec2<f32>(1.0));
  let ndc = pixelToNdc(in.clipPos.xy, invDims);
  let posCam = unprojectReversedZ(ndc, depth, frame.invViewProj);

  let d = decals[in.instanceIdx];
  let rel = posCam - d.centerHalfWidth.xyz;
  let lx = dot(rel, d.tangentDepth.xyz) / max(d.centerHalfWidth.w, 1e-4);
  let ly = dot(rel, d.bitangentHalfHeight.xyz) / max(d.bitangentHalfHeight.w, 1e-4);
  let lz = dot(rel, d.normalPackedGlyphs.xyz) / max(d.tangentDepth.w, 1e-4);
  if (abs(lx) > 1.0 || abs(ly) > 1.0 || abs(lz) > 1.0) {
    discard;
  }

  let camDist = length(posCam);
  let fadeStart = max(passParams.info.z, 0.0);
  let drawDist = max(passParams.info.w, fadeStart + 1.0);
  let distFade = 1.0 - smoothstep(fadeStart, drawDist, camDist);
  if (distFade <= 0.002) {
    discard;
  }

  let glyphCount = clamp(floor(d.glyphMeta.x + 0.5), 1.0, 4.0);
  let uBand = (lx * 0.5 + 0.5) * glyphCount;
  let cellIdx = u32(clamp(floor(uBand), 0.0, glyphCount - 1.0));
  let cellU = clamp(fract(uBand), 0.02, 0.98);
  let cellV = clamp(0.5 - ly * 0.5, 0.02, 0.98);

  let packed = u32(max(d.normalPackedGlyphs.w + 0.5, 0.0));
  let slot = (packed >> (cellIdx * 5u)) & 31u;
  if (slot >= 24u) {
    discard;
  }
  let col = f32(slot % 6u);
  let row = f32(slot / 6u);
  let atlasInv = vec2<f32>(1.0 / 6.0, 1.0 / 4.0);
  let atlasUv = (vec2<f32>(col, row) + vec2<f32>(cellU, cellV)) * atlasInv;

  let sdf = textureSampleLevel(glyphAtlas, glyphSampler, atlasUv, 0.0).r;
  // Early-out outside carved groove & chisel bevel (~78% of OBB fragments rejected here).
  if (sdf <= 0.30) {
    discard;
  }

  // Approximate chisel bevel gradient cleanly from 2 SDF offsets inside the cell.
  let epsUv = vec2<f32>(0.0018, 0.0027);
  let sdfR = textureSampleLevel(glyphAtlas, glyphSampler, atlasUv + vec2<f32>(epsUv.x, 0.0), 0.0).r;
  let sdfB = textureSampleLevel(glyphAtlas, glyphSampler, atlasUv + vec2<f32>(0.0, epsUv.y), 0.0).r;

  var surfN = d.normalPackedGlyphs.xyz;
  if (passParams.info.x > 0.5) {
    let nrDims = vec2<i32>(textureDimensions(normalRoughTex, 0));
    if (nrDims.x > 0 && nrDims.y > 0) {
      let nrPix = clamp(
        pix,
        vec2<i32>(0, 0),
        max(nrDims - vec2<i32>(1, 1), vec2<i32>(0, 0)),
      );
      let nr = textureLoad(normalRoughTex, nrPix, 0);
      if (nr.w > 0.001 || nr.z > 0.001) {
        surfN = octDecode(nr.xy);
      }
    }
  }

  let bevelStrength = (1.0 - d.glyphMeta.z * 0.55) * 4.5;
  let gradT = (sdf - sdfR) * bevelStrength;
  let gradB = (sdfB - sdf) * bevelStrength;
  let chiselRaw = surfN + d.tangentDepth.xyz * gradT + d.bitangentHalfHeight.xyz * gradB;
  let chiselLen2 = dot(chiselRaw, chiselRaw);
  let chiselN = select(
    d.normalPackedGlyphs.xyz,
    chiselRaw * inverseSqrt(max(chiselLen2, 1e-8)),
    chiselLen2 > 1e-8,
  );

  let grooveMask = smoothstep(0.46, 0.56, sdf);
  let bevelRing = smoothstep(0.32, 0.50, sdf) * (1.0 - grooveMask * 0.65);

  // Weathering pits attenuate shallow edges naturally while keeping deep carved centers legible.
  let grain = hash21(vec2<f32>(lx * 42.0 + f32(in.instanceIdx) * 3.1, ly * 42.0));
  let weatherCut = 1.0 - d.glyphMeta.z * 0.55 * step(0.62, grain);
  let alpha = clamp((bevelRing * 0.68 + grooveMask * 0.94) * weatherCut * distFade, 0.0, 1.0);
  if (alpha <= 0.01) {
    discard;
  }

  let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-8)),
    sunLen2 > 1e-8,
  );
  let sunVis = clamp(frame.sunDir.w * in.ringLight.x, 0.0, 1.0);
  let ndl = max(dot(chiselN, L), 0.0);
  let irr = frame.sunColor.rgb * (ndl * 1.65 * sunVis) + frame.sunColor.rgb * (0.24 * in.ringLight.y);

  // Darkened carved stone recess + subtle warm builder-alloy inlay when concept bit is decoded.
  let maskInt = u32(max(d.glyphMeta.y + 0.5, 0.0));
  let isDecoded = ((maskInt >> cellIdx) & 1u) != 0u;
  let carvedStone = vec3<f32>(0.055, 0.06, 0.068) * mix(1.0, 0.42, grooveMask);
  let baseHdr = carvedStone * irr + vec3<f32>(0.012, 0.014, 0.016) * bevelRing;

  var hdr = baseHdr;
  if (isDecoded) {
    // Gentle non-flashing <= 0.20 Hz breathing glow (0 under reducedMotion).
    let pulse = 1.0 + 0.18 * d.glyphMeta.w * sin(frame.time.x * 1.256637 + f32(cellIdx) * 0.7);
    let inlay = d.inlayTone.rgb * (0.48 * grooveMask * pulse);
    hdr += inlay * (0.55 + 0.45 * sunVis);
  }

  return vec4<f32>(max(hdr, vec3<f32>(0.0)), alpha);
}
