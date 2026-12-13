// Validated 4-level toroidal clipmap sampler helper for TerrainPass (@group(3), #5376, #4722).
// Checks a compact 256-bit per-level block residency mask so unbaked cold-start / border
// texels smoothly fall back to coarser resident clipmap levels or tile material without seams.

struct TerrainClipmapInfo {
  // Per-level x: centerS (m), y: centerU (m), z: invSpanM (1/m), w: halfExtentM (m)
  levels: array<vec4<f32>, 4>,
  // x: fadeStart [0.80], y: fadeEnd [0.95], z: activeLevelCount (4), w: clipMaxDistM
  control: vec4<f32>,
  // x: camClipS (m), y: camClipU (m), z: blocksPerSide (16 or 8), w: clipEnableFlag (1 or 0)
  originAndGrid: vec4<f32>,
  // 256-bit toroidal block validity bitmask per level (2 vec4<u32> = 8 u32 per level)
  validMasks: array<vec4<u32>, 8>,
};

struct TerrainClipmapSample {
  albedo: vec3<f32>,
  roughness: f32,
  localNormal: vec3<f32>,
  hit: f32,
};

@group(3) @binding(0) var<uniform> cmInfo: TerrainClipmapInfo;
@group(3) @binding(1) var cmAlbedoTex: texture_2d_array<f32>;
@group(3) @binding(2) var cmNormalTex: texture_2d_array<f32>;
@group(3) @binding(3) var cmSampler: sampler;

fn tcSrgbToLinear(srgb: vec3<f32>) -> vec3<f32> {
  let c = clamp(srgb, vec3<f32>(0.0), vec3<f32>(1.0));
  return c * (c * (c * 0.305306011 + 0.682171111) + 0.012522878);
}

fn tcOctDecode(encoded: vec2<f32>) -> vec3<f32> {
  let f = encoded * 2.0 - vec2<f32>(1.0);
  var n = vec3<f32>(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  if (n.z < 0.0) {
    let sx = select(-1.0, 1.0, n.x >= 0.0);
    let sy = select(-1.0, 1.0, n.y >= 0.0);
    let folded = (vec2<f32>(1.0) - abs(n.yx)) * vec2<f32>(sx, sy);
    n.x = folded.x;
    n.y = folded.y;
  }
  return normalize(n);
}

fn tcBlockBitValid(level: u32, bx: i32, by: i32, blocksPerSide: u32) -> bool {
  let n = i32(blocksPerSide);
  let wx = u32(((bx % n) + n) % n);
  let wy = u32(((by % n) + n) % n);
  let slot = wy * blocksPerSide + wx;
  let vecIdx = level * 2u + (slot >> 7u);
  let comp = (slot >> 5u) & 3u;
  let bitMask = 1u << (slot & 31u);
  return (cmInfo.validMasks[vecIdx][comp] & bitMask) != 0u;
}

fn tcLevelValidAt(level: u32, worldSU: vec2<f32>, invSpanM: f32, blocksPerSide: f32) -> bool {
  let invBlockM = invSpanM * blocksPerSide;
  let halfTexelWorld = 0.5 / (invBlockM * 64.0);
  let pMin = (worldSU - vec2<f32>(halfTexelWorld)) * invBlockM;
  let pMax = (worldSU + vec2<f32>(halfTexelWorld)) * invBlockM;
  let bx0 = i32(floor(pMin.x));
  let by0 = i32(floor(pMin.y));
  let bx1 = i32(floor(pMax.x));
  let by1 = i32(floor(pMax.y));
  let nU32 = u32(blocksPerSide);
  if (!tcBlockBitValid(level, bx0, by0, nU32)) {
    return false;
  }
  if (bx1 != bx0 && !tcBlockBitValid(level, bx1, by0, nU32)) {
    return false;
  }
  if (by1 != by0 && !tcBlockBitValid(level, bx0, by1, nU32)) {
    return false;
  }
  if (bx1 != bx0 && by1 != by0 && !tcBlockBitValid(level, bx1, by1, nU32)) {
    return false;
  }
  return true;
}

fn tcSampleLayerGrad(
  worldSU: vec2<f32>,
  gradX: vec2<f32>,
  gradY: vec2<f32>,
  invSpanM: f32,
  layer: i32,
) -> TerrainClipmapSample {
  let uv = fract(worldSU * invSpanM);
  let dx = gradX * invSpanM;
  let dy = gradY * invSpanM;
  let albRough = textureSampleGrad(cmAlbedoTex, cmSampler, uv, layer, dx, dy);
  let normFlags = textureSampleGrad(cmNormalTex, cmSampler, uv, layer, dx, dy);
  var res: TerrainClipmapSample;
  res.albedo = tcSrgbToLinear(albRough.rgb);
  res.roughness = albRough.a;
  res.localNormal = tcOctDecode(normFlags.rg);
  res.hit = 1.0;
  return res;
}

fn sampleTerrainClipmapPassFromLevel(
  worldSU: vec2<f32>,
  gradX: vec2<f32>,
  gradY: vec2<f32>,
  minLevel: u32,
) -> TerrainClipmapSample {
  var miss: TerrainClipmapSample;
  miss.albedo = vec3<f32>(0.0);
  miss.roughness = 0.85;
  miss.localNormal = vec3<f32>(0.0, 0.0, 1.0);
  miss.hit = 0.0;

  if (cmInfo.originAndGrid.w < 0.5) {
    return miss;
  }

  let fadeStart = cmInfo.control.x;
  let fadeEnd = max(cmInfo.control.y, fadeStart + 1e-4);
  let maxLevel = min(3u, u32(max(1.0, cmInfo.control.z)) - 1u);
  let outerLv = cmInfo.levels[maxLevel];
  let outerDelta = abs(worldSU - outerLv.xy);
  if (max(outerDelta.x, outerDelta.y) >= outerLv.w * fadeEnd) {
    return miss;
  }
  let blocksPerSide = cmInfo.originAndGrid.z;

  var chosenLevel: u32 = 4u;
  var blendT: f32 = 0.0;
  for (var l: u32 = minLevel; l <= maxLevel; l = l + 1u) {
    let lv = cmInfo.levels[l];
    let delta = abs(worldSU - lv.xy);
    let normDist = max(delta.x, delta.y) / max(lv.w, 1e-4);
    if (normDist < fadeEnd && tcLevelValidAt(l, worldSU, lv.z, blocksPerSide)) {
      chosenLevel = l;
      if (l < maxLevel) {
        blendT = smoothstep(fadeStart, fadeEnd, normDist);
      }
      break;
    }
  }

  if (chosenLevel > maxLevel) {
    return miss;
  }

  let primaryInfo = cmInfo.levels[chosenLevel];
  var out = tcSampleLayerGrad(worldSU, gradX, gradY, primaryInfo.z, i32(chosenLevel));
  if (blendT > 1e-4 && chosenLevel < maxLevel) {
    let nextLevel = chosenLevel + 1u;
    let nextInfo = cmInfo.levels[nextLevel];
    let nextDelta = abs(worldSU - nextInfo.xy);
    let nextNormDist = max(nextDelta.x, nextDelta.y) / max(nextInfo.w, 1e-4);
    if (nextNormDist < 0.995 && tcLevelValidAt(nextLevel, worldSU, nextInfo.z, blocksPerSide)) {
      let coarse = tcSampleLayerGrad(worldSU, gradX, gradY, nextInfo.z, i32(nextLevel));
      out.albedo = mix(out.albedo, coarse.albedo, blendT);
      out.roughness = mix(out.roughness, coarse.roughness, blendT);
      out.localNormal = normalize(mix(out.localNormal, coarse.localNormal, blendT));
    }
  }
  return out;
}

fn sampleTerrainClipmapPass(
  worldSU: vec2<f32>,
  gradX: vec2<f32>,
  gradY: vec2<f32>,
) -> TerrainClipmapSample {
  return sampleTerrainClipmapPassFromLevel(worldSU, gradX, gradY, 0u);
}
