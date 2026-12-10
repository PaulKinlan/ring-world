// Compute scatter & cull pass for ground cover (prepended with FRAME_UNIFORMS_WGSL).
// Evaluates every world-anchored 0.5 m cell once (instead of per-vertex), samples terrain height,
// slope, and material textures, selects species, checks habitat/clumping/fade, and compacts
// surviving clumps via atomicAdd into an indirect draw buffer.

struct SpeciesGpu {
  meta0: vec4<f32>, // densityProb, clumping, heightMinM, heightMaxM
  meta1: vec4<f32>, // slopeMaxTan, altMinM, altMaxM, bitcast<u32> materialBitmask
  stem: vec4<f32>,  // barkColour.rgb, waterAffinity
  leafA: vec4<f32>, // leafColours[0].rgb, widthScale
  leafB: vec4<f32>, // leafColours[1].rgb, bloomAccent
};

struct GroundCoverParams {
  gridInfo: vec4<f32>,      // tableOriginDs, tableOriginDu, maxRangeM, fadeStartM
  gridCellInfo: vec4<i32>,  // tableWrapCellS, tableWrapCellU, minRelCellS, minRelCellU
  gridDims: vec4<u32>,      // cols, rows, speciesCount, materialCount
  worldParams: vec4<f32>,   // waterLevelM, windStrength, maxBaseDensityProb, unused
  camFwd: vec4<f32>,        // fwdS, fwdU, maxClumpsAsF32, cos(view cone half-angle) or -1
  tiles: array<vec4<f32>, 25>,
  materials: array<vec4<f32>, 8>,
  matMeta: vec4<u32>,       // waterId, f32 bits of max clump amplitude, f32 bits of min, packed rock/sand/snow/grass ids
  species: array<SpeciesGpu, 8>,
  wind: vec4<f32>,          // gust, wave, flutter phase (see groundcover.wgsl), unused
  prevWind: vec4<f32>,      // prev origin wind phases, prev windStrength
  windOrigin: vec4<f32>,    // wrapped world wind origin (s, u), motionScale (0|1), microTimeS
  // O'Neill Option B transparent window strips (0 on open rings & Option A continuous land):
  // x: bandPairs, y: bandPairs / circumferenceM, z: camera strip phase [0, 1), w: reserved
  oneillWindow: vec4<f32>,
};

struct ClumpInstance {
  // xyz: rootDs, rootDu, groundH (origin-relative metres), w: cellHeightM
  rootAndHeight: vec4<f32>,
  // x: slope.x, y: slope.y, z: fade (0..1), w: bladeWidthM
  slopeFadeWidth: vec4<f32>,
  // x: packed foliageCol RGBA8, y: packed baseSoilCol RGBA8, z: cellHash32, w: angleU16 | bloomU8<<16 | microKindU8<<24
  packed: vec4<u32>,
};

struct RockInstance {
  // xyz: rootDs, rootDu, groundH (origin-relative metres), w: radiusM
  posRadius: vec4<f32>,
  // xy: terrain slope (dH/dS, dH/dU), z: flattenZ, w: stretchXY
  slopeScale: vec4<f32>,
  // x: packed rockCol RGBA8, y: packed topDustCol RGBA8, z: cellSeed32, w: angleU16 | dustU8<<16 | fadeU8<<24
  packed: vec4<u32>,
};

struct DrawIndexedIndirectArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: GroundCoverParams;
@group(0) @binding(2) var heightTex: texture_2d_array<f32>;
@group(0) @binding(3) var slopeTex: texture_2d_array<f32>;
@group(0) @binding(4) var materialTex: texture_2d_array<f32>;
@group(0) @binding(5) var linearSampler: sampler;
@group(0) @binding(6) var<storage, read_write> outClumps: array<ClumpInstance>;
@group(0) @binding(7) var<storage, read_write> indirect: DrawIndexedIndirectArgs;
@group(0) @binding(8) var<storage, read_write> outRocks: array<RockInstance>;
@group(0) @binding(9) var<storage, read_write> rockIndirect: DrawIndexedIndirectArgs;

const CELL_SIZE_M: f32 = 0.5;
const CELL_WRAP_COUNT: u32 = 524288u;
const CELL_WRAP_U_COUNT: u32 = 16777216u;
const MAT_UV_MIN: f32 = 0.5 / 65.0;
const MAT_UV_MAX: f32 = 64.5 / 65.0;
// Lateral slack outside the view cone (m); CONE_MARGIN_M in cell.ts.
const CONE_MARGIN_M: f32 = 0.75;
const ROCK_MAX_CELL_PROB: f32 = 0.032;
const MICRO_MAX_RANGE_M: f32 = 25.0;
const MICRO_MAX_RANGE_SQ: f32 = MICRO_MAX_RANGE_M * MICRO_MAX_RANGE_M;
const MICRO_POLLEN_MAX_RANGE_M: f32 = 22.0;
const MICRO_ROCK_MAX_CELL_PROB: f32 = 0.088;
const MICRO_CLUMP_MAX_CELL_PROB: f32 = 0.14;
const MICRO_KIND_GRASS: u32 = 0u;
const MICRO_KIND_REED: u32 = 1u;
const MICRO_KIND_LITTER: u32 = 2u;
const MICRO_KIND_POLLEN: u32 = 3u;
const MAX_ROCK_INSTANCES: u32 = 8192u;
const FAR_THIN_START_M: f32 = 26.0;
const FAR_THIN_START_SQ: f32 = FAR_THIN_START_M * FAR_THIN_START_M;

var<workgroup> wgClumpCount: atomic<u32>;
var<workgroup> wgClumpBase: u32;

fn hashU32(xIn: u32) -> u32 {
  var x = xIn;
  x ^= x >> 16u;
  x *= 0x7feb352du;
  x ^= x >> 15u;
  x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}

fn hashCell2D(cs: i32, cu: i32, salt: u32) -> u32 {
  let hs = u32(cs) * 0x9e3779b1u;
  let hu = u32(cu) * 0x85ebca77u;
  return hashU32(hs ^ hu ^ (salt * 0xc2b2ae3du));
}

fn hashToUnit(h: u32) -> f32 {
  return f32(h & 0x00ffffffu) * (1.0 / 16777216.0);
}

fn cellClumpNoise(cs: i32, cu: i32) -> f32 {
  let ls = cs >> 4u;
  let lu = cu >> 4u;
  let fx = f32(cs & 15) * (1.0 / 16.0);
  let fy = f32(cu & 15) * (1.0 / 16.0);
  let sx = fx * fx * (3.0 - 2.0 * fx);
  let sy = fy * fy * (3.0 - 2.0 * fy);
  const WRAP_S_MASK: u32 = (CELL_WRAP_COUNT >> 4u) - 1u;
  const WRAP_U_MASK: u32 = (CELL_WRAP_U_COUNT >> 4u) - 1u;
  let ws0 = i32(u32(ls) & WRAP_S_MASK);
  let ws1 = i32(u32(ls + 1) & WRAP_S_MASK);
  let wu0 = i32(u32(lu) & WRAP_U_MASK);
  let wu1 = i32(u32(lu + 1) & WRAP_U_MASK);
  let n00 = hashToUnit(hashCell2D(ws0, wu0, 71u));
  let n10 = hashToUnit(hashCell2D(ws1, wu0, 71u));
  let n01 = hashToUnit(hashCell2D(ws0, wu1, 71u));
  let n11 = hashToUnit(hashCell2D(ws1, wu1, 71u));
  return mix(mix(n00, n10, sx), mix(n01, n11, sx), sy);
}

fn regionalPatchNoise(cs: i32, cu: i32, salt: u32) -> f32 {
  let ls = cs >> 7u;
  let lu = cu >> 7u;
  let fx = f32(cs & 127) * (1.0 / 128.0);
  let fy = f32(cu & 127) * (1.0 / 128.0);
  let sx = fx * fx * (3.0 - 2.0 * fx);
  let sy = fy * fy * (3.0 - 2.0 * fy);
  const WRAP_S_MASK: u32 = (CELL_WRAP_COUNT >> 7u) - 1u;
  const WRAP_U_MASK: u32 = (CELL_WRAP_U_COUNT >> 7u) - 1u;
  let ws0 = i32(u32(ls) & WRAP_S_MASK);
  let ws1 = i32(u32(ls + 1) & WRAP_S_MASK);
  let wu0 = i32(u32(lu) & WRAP_U_MASK);
  let wu1 = i32(u32(lu + 1) & WRAP_U_MASK);
  let n00 = hashToUnit(hashCell2D(ws0, wu0, salt));
  let n10 = hashToUnit(hashCell2D(ws1, wu0, salt));
  let n01 = hashToUnit(hashCell2D(ws0, wu1, salt));
  let n11 = hashToUnit(hashCell2D(ws1, wu1, salt));
  return mix(mix(n00, n10, sx), mix(n01, n11, sx), sy);
}

// Samples the active triangle of one terrain quad (3 texel loads instead of 4; terrain/mesh.ts
// splits every quad along v00 - v11, matching triangleLerp in cell.ts bit-for-bit).
fn sampleTerrainHeight(gx: f32, gy: f32, layer: u32, waterLevel: f32) -> vec2<f32> {
  let cx = clamp(gx, 1.0, 65.0);
  let cy = clamp(gy, 1.0, 65.0);
  let ix0 = min(i32(floor(cx)), 64);
  let iy0 = min(i32(floor(cy)), 64);
  let bx = cx - f32(ix0);
  let by = cy - f32(iy0);
  let l = i32(layer);
  let r00 = textureLoad(heightTex, vec2<i32>(ix0, iy0), l, 0).r;
  let r11 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0 + 1), l, 0).r;
  let h00 = max(r00, waterLevel);
  let h11 = max(r11, waterLevel);
  let w00 = select(0.0, 1.0, r00 < waterLevel);
  let w11 = select(0.0, 1.0, r11 < waterLevel);
  if (bx >= by) {
    let r10 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0), l, 0).r;
    let h10 = max(r10, waterLevel);
    let w10 = select(0.0, 1.0, r10 < waterLevel);
    return vec2<f32>(
      h00 + (h10 - h00) * bx + (h11 - h10) * by,
      w00 + (w10 - w00) * bx + (w11 - w10) * by,
    );
  }
  let r01 = textureLoad(heightTex, vec2<i32>(ix0, iy0 + 1), l, 0).r;
  let h01 = max(r01, waterLevel);
  let w01 = select(0.0, 1.0, r01 < waterLevel);
  return vec2<f32>(
    h00 + (h01 - h00) * by + (h11 - h01) * bx,
    w00 + (w01 - w00) * by + (w11 - w01) * bx,
  );
}

fn classifyMaterial(matSample: vec4<f32>) -> u32 {
  let count = min(params.gridDims.w, 8u);
  let waterId = params.matMeta.x;
  var bestId = waterId;
  var bestDist = 1e9;
  for (var i = 0u; i < count; i++) {
    if (i == waterId) {
      continue;
    }
    let refMat = params.materials[i];
    if (refMat.a <= 0.0) {
      continue;
    }
    let drgb = (matSample.rgb - refMat.rgb) * 2.0;
    let da = (matSample.a - refMat.a) * 0.45;
    let d2 = dot(drgb, drgb) + da * da;
    if (d2 < bestDist) {
      bestDist = d2;
      bestId = i;
    }
  }
  return bestId;
}

// True when a sphere of `radiusM` round a cell root lies wholly outside the view: behind the
// camera or past a side, top or bottom plane of `frame.viewProj` (reversed-Z infinite far, so
// there is no far plane). The azimuth cone in evalScatterCell ignores pitch; this also drops
// cells under or over the view. `toRoot` is the camera-relative ds, du of the root, `groundH`
// its height above the datum and `dh` that height less the camera's. Curvature uses the same
// cylinder mapping as the draw shaders, to second order (|theta| <= 60 m / 1000 m).
fn sphereOutsideView(toRoot: vec2<f32>, groundH: f32, dh: f32, radiusM: f32) -> bool {
  let vp = frame.viewProj;
  let row3 = vec3<f32>(vp[0].w, vp[1].w, vp[2].w);
  if (dot(row3, row3) < 0.5) {
    return false;
  }
  let theta = toRoot.x / max(1000.0, frame.ring.x);
  let s1 = 1.0 - theta * theta * (1.0 / 6.0);
  let halfTheta = 0.5 * theta;
  let s2 = 1.0 - halfTheta * halfTheta * (1.0 / 6.0);
  let sinHalf = halfTheta * s2;
  let p = vec3<f32>(
    toRoot.x * s1 - groundH * (theta * s1),
    toRoot.y,
    dh + toRoot.x * (s2 * sinHalf) - 2.0 * groundH * (sinHalf * sinHalf),
  );
  let clip = vp * vec4<f32>(p, 1.0);
  let row0 = vec3<f32>(vp[0].x, vp[1].x, vp[2].x);
  let row1 = vec3<f32>(vp[0].y, vp[1].y, vp[2].y);
  return clip.w < -radiusM * length(row3) ||
    clip.w + clip.x < -radiusM * length(row3 + row0) ||
    clip.w - clip.x < -radiusM * length(row3 - row0) ||
    clip.w + clip.y < -radiusM * length(row3 + row1) ||
    clip.w - clip.y < -radiusM * length(row3 - row1);
}

fn evalScatterCell(gid: vec3<u32>, outClump: ptr<function, ClumpInstance>) -> bool {
  let cols = params.gridDims.x;
  let rows = params.gridDims.y;
  if (gid.x >= cols || gid.y >= rows) {
    return false;
  }

  let relS = params.gridCellInfo.z + i32(gid.x);
  let relU = params.gridCellInfo.w + i32(gid.y);
  let cs = i32((u32(params.gridCellInfo.x) + u32(relS)) & (CELL_WRAP_COUNT - 1u));
  let cu = i32((u32(params.gridCellInfo.y) + u32(relU)) & (CELL_WRAP_U_COUNT - 1u));

  let jx = hashToUnit(hashCell2D(cs, cu, 11u));
  let jy = hashToUnit(hashCell2D(cs, cu, 23u));

  let cellRelS = f32(relS) + jx;
  let cellRelU = f32(relU) + jy;

  // Subtract originToCamera from the tile-table origin first so camera-relative offsets are
  // bit-identical before and after floating-origin rebases.
  let toRoot = vec2<f32>(
    (params.gridInfo.x - frame.originToCamera.x) + cellRelS * CELL_SIZE_M,
    (params.gridInfo.y - frame.originToCamera.y) + cellRelU * CELL_SIZE_M,
  );
  if (params.oneillWindow.x > 0.5 && fract(params.oneillWindow.z + toRoot.x * params.oneillWindow.y) >= 0.5) {
    return false;
  }
  let dist2 = dot(toRoot, toRoot);
  let maxRangeM = params.gridInfo.z;
  let maxRange2 = maxRangeM * maxRangeM;
  if (dist2 > maxRange2) {
    return false;
  }
  // Since 3D distance >= horizontal distance, cells past the fade-to-0.01 threshold horizontally
  // always produce fade <= 0.00725 < 0.01 and can skip tile lookup and texture loads cleanly.
  let fadeCutoff = mix(params.gridInfo.w, maxRangeM, 0.95);
  if (dist2 >= fadeCutoff * fadeCutoff) {
    return false;
  }

  // View cone from the pitched frustum (frustumAzimuthHalfAngle in cell.ts): drop clumps more
  // than CONE_MARGIN_M outside it. coneCos is -1 when every direction is in view.
  let coneCos = params.camFwd.w;
  if (coneCos > -1.0) {
    let horizFwd = dot(toRoot, params.camFwd.xy);
    let lateral = sqrt(max(0.0, dist2 - horizFwd * horizFwd));
    let coneSin = sqrt(max(0.0, 1.0 - coneCos * coneCos));
    if (lateral * coneCos - horizFwd * coneSin > CONE_MARGIN_M) {
      return false;
    }
  }

  // Reject cells neither grass, rocks, nor near-field (< 25 m) micro-dressing can occupy
  // before reading tile descriptors or textures.
  let spawnDraw = hashToUnit(hashCell2D(cs, cu, 37u));
  let rockDraw = hashToUnit(hashCell2D(cs, cu, 211u));
  let isNearField = dist2 < MICRO_MAX_RANGE_SQ;
  var microDraw: f32 = 1.0;
  var pollenDraw: f32 = 1.0;
  var canMicroPre = false;
  if (isNearField) {
    microDraw = hashToUnit(hashCell2D(cs, cu, 701u));
    pollenDraw = hashToUnit(hashCell2D(cs, cu, 743u));
    canMicroPre = microDraw < MICRO_CLUMP_MAX_CELL_PROB || pollenDraw < 0.006;
  }
  let maxP = params.worldParams.z;
  let maxAmpBound = bitcast<f32>(params.matMeta.y);
  var canGrassPre = spawnDraw < min(1.0, maxP * (1.0 + maxAmpBound));
  let rockCap = select(ROCK_MAX_CELL_PROB, MICRO_ROCK_MAX_CELL_PROB, isNearField);
  let canRockPre = rockDraw < rockCap;
  var farT = 0.0;
  let farDistActive = maxRangeM > 32.0 && dist2 > FAR_THIN_START_SQ;
  if (farDistActive) {
    farT = smoothstep(FAR_THIN_START_M, maxRangeM, sqrt(dist2));
    if (canGrassPre) {
      let farKeep = mix(1.0, 0.18, farT);
      if (hashToUnit(hashCell2D(cs, cu, 307u)) >= farKeep) {
        canGrassPre = false;
      }
    }
  }
  if (!canGrassPre && !canRockPre && !canMicroPre) {
    return false;
  }

  let tileCoord = vec2<f32>(cellRelS, cellRelU) * (1.0 / 128.0);
  let tx = clamp(i32(floor(tileCoord.x)), 0, 4);
  let ty = clamp(i32(floor(tileCoord.y)), 0, 4);
  let entry = params.tiles[ty * 5 + tx];
  if (entry.w < 0.0) {
    return false;
  }
  let layer = u32(entry.w);
  let tileUv = tileCoord - vec2<f32>(f32(tx), f32(ty));
  let atlasUv = entry.xy + tileUv * entry.z;

  // Above the noise mean the largest clump amplitude gives the highest density; below it the
  // smallest does (clumpDensityUpperBound in cell.ts).
  var clump = 0.5;
  var canGrass = false;
  if (canGrassPre) {
    clump = cellClumpNoise(cs, cu);
    let clumpSigned = clump * 2.0 - 1.0;
    let boundAmp = select(bitcast<f32>(params.matMeta.z), maxAmpBound, clumpSigned > 0.0);
    let upperDens = clamp(maxP * (1.0 + boundAmp * clumpSigned), 0.0, 1.0);
    canGrass = spawnDraw < upperDens;
  }
  if (!canGrass && !canRockPre && !canMicroPre) {
    return false;
  }

  let waterLevel = params.worldParams.x;
  let surface = sampleTerrainHeight(atlasUv.x * 64.0 + 1.0, atlasUv.y * 64.0 + 1.0, layer, waterLevel);
  let groundH = surface.x;
  if (surface.y > 0.08 || groundH <= waterLevel + 0.02) {
    return false;
  }

  let camH = frame.cameraRing.z;
  let dh = groundH - camH;
  let dist3dSq = dist2 + dh * dh;
  if (dist3dSq >= maxRange2) {
    return false;
  }
  let dist3d = sqrt(dist3dSq);
  let fade = 1.0 - smoothstep(params.gridInfo.w, maxRangeM, dist3d);
  if (fade <= 0.01) {
    return false;
  }

  let matUv = clamp((atlasUv * 64.0 + 0.5) * (1.0 / 65.0), vec2<f32>(MAT_UV_MIN), vec2<f32>(MAT_UV_MAX));
  let slope = textureSampleLevel(slopeTex, linearSampler, matUv, i32(layer), 0.0).rg;
  let matSample = textureSampleLevel(materialTex, linearSampler, matUv, i32(layer), 0.0);
  let slopeTan = length(slope);
  let matId = classifyMaterial(matSample);
  if (matId == params.matMeta.x) {
    return false;
  }

  let packedIds = params.matMeta.w;
  let rockId = packedIds & 0xffu;
  let sandId = (packedIds >> 8u) & 0xffu;
  let snowId = (packedIds >> 16u) & 0xffu;
  let grassId = (packedIds >> 24u) & 0xffu;
  let isRockMat = matId == rockId;
  let isSandMat = matId == sandId;
  let isSnowMat = matId == snowId;
  let isGrassMat = matId == grassId;
  let hAboveWater = groundH - waterLevel;
  let nearFieldFade = select(0.0, 1.0 - smoothstep(17.5, MICRO_MAX_RANGE_M, dist3d), isNearField && dist3d < MICRO_MAX_RANGE_M);

  // Emit procedural instanced rocks directly (~1-2% of cells = zero atomic contention and keeps
  // live register footprint compact across the grass workgroupBarrier), plus biome-aware
  // near-field (< 25 m) shoreline pebbles and mossy forest-floor stones.
  if (canRockPre) {
    let macroCluster = regionalPatchNoise(cs, cu, 613u);
    let localCluster = cellClumpNoise(cs + 317, cu - 191);
    let rockCluster = clamp(0.45 * macroCluster + 0.55 * localCluster, 0.0, 1.0);
    var rockProb: f32 = 0.0;
    if (isRockMat) {
      rockProb = (0.010 + 0.022 * rockCluster) * (1.0 - smoothstep(1.3, 1.9, slopeTan));
    } else if (isSnowMat) {
      rockProb = (0.004 + 0.014 * rockCluster) * smoothstep(0.14, 0.40, slopeTan);
    } else if (isSandMat) {
      rockProb = (0.004 + 0.012 * rockCluster) * smoothstep(0.18, 0.8, hAboveWater);
    } else {
      let hillSlopeBoost = 1.0 + 1.45 * smoothstep(0.10, 0.45, slopeTan);
      rockProb = min(0.030, (0.006 + 0.016 * rockCluster * rockCluster) * hillSlopeBoost) *
        (1.0 - smoothstep(0.85, 1.35, slopeTan));
    }

    var shorePebbleProb: f32 = 0.0;
    var mossyStoneProb: f32 = 0.0;
    let forestFloorMask = smoothstep(0.48, 0.78, localCluster) * (1.0 - smoothstep(0.45, 0.65, slopeTan));
    if (nearFieldFade > 0.02) {
      if (isSandMat && hAboveWater <= 3.2 && slopeTan < 0.45) {
        let shoreBand = smoothstep(0.03, 0.22, hAboveWater) * (1.0 - smoothstep(1.8, 3.2, hAboveWater));
        shorePebbleProb = 0.056 * shoreBand * (0.45 + 0.55 * rockCluster) * nearFieldFade;
      } else if (isGrassMat && hAboveWater > 1.8 && slopeTan < 0.65) {
        mossyStoneProb = 0.011 * forestFloorMask * nearFieldFade;
      }
    }

    let isBaseRock = rockDraw < rockProb;
    let isShorePebble = !isBaseRock && shorePebbleProb > 0.0 && rockDraw < rockProb + shorePebbleProb;
    let isMossyStone = !isBaseRock && !isShorePebble && mossyStoneProb > 0.0 && rockDraw < rockProb + mossyStoneProb;

    if (isBaseRock || isShorePebble || isMossyStone) {
      let sizeU = hashToUnit(hashCell2D(cs, cu, 227u));
      let sizePow = sizeU * sizeU;
      var radiusM: f32 = 0.0;
      var minRockRad = select(0.06, mix(0.06, 0.16, farT), farDistActive);
      if (isShorePebble) {
        radiusM = mix(0.065, 0.21, sizePow) * nearFieldFade * fade;
        minRockRad = 0.04;
      } else if (isMossyStone) {
        radiusM = mix(0.09, 0.29, sizePow) * nearFieldFade * fade;
        minRockRad = 0.05;
      } else {
        let outcropBoost = select(1.0, 0.95 + 0.55 * rockCluster, isRockMat || slopeTan > 0.25);
        let sandShrink = select(1.0, 0.60, isSandMat);
        let baseRad = mix(0.24, 1.32, sizePow) * outcropBoost * sandShrink;
        // Thin tiny pebbles smoothly at range while keeping boulders readable to the horizon.
        let sizeFade = smoothstep(0.08, 0.34, baseRad - (1.0 - fade) * 0.22);
        radiusM = baseRad * fade * sizeFade;
      }
      // Bound of the sculpted, stretched (<= 1.32) and flattened shell round its root.
      if (radiusM >= minRockRad && !sphereOutsideView(toRoot, groundH, dh, radiusM * 1.6 + 0.25)) {
        let rIdx = atomicAdd(&rockIndirect.instanceCount, 1u);
        if (rIdx < MAX_ROCK_INSTANCES) {
          let toneU = hashToUnit(hashCell2D(cs, cu, 241u));
          let flatU = hashToUnit(hashCell2D(cs, cu, 257u));
          let stretchU = hashToUnit(hashCell2D(cs, cu, 269u));
          let rockAngleU = hashToUnit(hashCell2D(cs, cu, 281u));

          let slateCol = vec3<f32>(0.16, 0.165, 0.18);
          let graniteCol = vec3<f32>(0.24, 0.22, 0.195);
          let warmStoneCol = vec3<f32>(0.28, 0.23, 0.18);
          let mineralCol = select(
            mix(graniteCol, warmStoneCol, (toneU - 0.5) * 2.0),
            mix(slateCol, graniteCol, toneU * 2.0),
            toneU < 0.5,
          );
          var rockCol = mix(mineralCol, matSample.rgb * 0.65, 0.15);
          var topDustCol = mix(matSample.rgb * 0.88, mineralCol * 1.12, select(0.25, 0.55, isRockMat || isSandMat));
          var dustStrength = select(select(0.42, 0.72, isSnowMat), 0.16, isRockMat || isSandMat);
          var flattenZ = select(mix(0.55, 0.94, flatU), mix(0.32, 0.56, flatU), isSandMat);

          if (isShorePebble) {
            // Smooth water-worn wet beach/river pebbles: darkened damp stone with low dust for wet glint.
            let wetBank = 1.0 - smoothstep(0.25, 1.35, hAboveWater);
            let dampTint = mix(1.0, 0.68, wetBank);
            rockCol = mix(mineralCol * 0.95, vec3<f32>(0.22, 0.21, 0.19), 0.25) * dampTint;
            topDustCol = mix(matSample.rgb * 0.78, mineralCol * 1.05, 0.62) * dampTint;
            dustStrength = mix(0.11, 0.05, wetBank);
            flattenZ = mix(0.24, 0.42, flatU);
          } else if (isMossyStone) {
            // Grounded forest-floor mossy stone with velvety emerald-olive moss cap.
            let mossCol = mix(vec3<f32>(0.095, 0.21, 0.055), matSample.rgb * 0.92, 0.35);
            rockCol = mix(mineralCol * 0.82, vec3<f32>(0.13, 0.145, 0.135), 0.30);
            topDustCol = mossCol;
            dustStrength = mix(0.76, 0.94, toneU);
            flattenZ = mix(0.38, 0.64, flatU);
          } else if (isGrassMat && nearFieldFade > 0.02 && forestFloorMask > 0.35) {
            // Subtle near-field mossy top cap enrichment on existing wooded fieldstones (< 25 m).
            let mossBlend = 0.45 * nearFieldFade * forestFloorMask;
            let mossCol = mix(vec3<f32>(0.095, 0.21, 0.055), matSample.rgb * 0.92, 0.35);
            topDustCol = mix(topDustCol, mossCol, mossBlend);
            dustStrength = mix(dustStrength, 0.82, mossBlend);
          }

          let stretchXY = mix(0.80, 1.32, stretchU);

          let rAngleBits = u32(round(rockAngleU * 65535.0)) & 0xffffu;
          let rDustBits = (u32(round(clamp(dustStrength, 0.0, 1.0) * 255.0)) & 0xffu) << 16u;
          let rFadeBits = (u32(round(clamp(fade, 0.0, 1.0) * 255.0)) & 0xffu) << 24u;

          var rInst: RockInstance;
          rInst.posRadius = vec4<f32>(toRoot.x, toRoot.y, groundH, radiusM);
          rInst.slopeScale = vec4<f32>(slope.x, slope.y, flattenZ, stretchXY);
          rInst.packed = vec4<u32>(
            pack4x8unorm(vec4<f32>(rockCol, 1.0)),
            pack4x8unorm(vec4<f32>(topDustCol, 1.0)),
            hashCell2D(cs, cu, 293u),
            rAngleBits | rDustBits | rFadeBits,
          );
          outRocks[rIdx] = rInst;
        }
      }
    }
  }

  var emittedGrass = false;
  if (canGrass) {
    let spCount = min(params.gridDims.z, 8u);
    let matBit = 1u << matId;
    let shoreBias = 1.0 - smoothstep(0.5, 22.0, hAboveWater);
    let dryBias = smoothstep(35.0, 220.0, hAboveWater);
    let drift = regionalPatchNoise(cs, cu, 509u);
    let speciesPickU = hashToUnit(hashCell2D(cs, cu, 97u));
    let speciesPickSalt = u32(speciesPickU * 65535.0);

    // Single-pass species selection avoids an 8-float register array while matching colony scoring.
    var chosenIdx = 0u;
    var bestScore = -1.0;
    var anyEligible = false;
    for (var i = 0u; i < spCount; i++) {
      let sp = params.species[i];
      let mask = bitcast<u32>(sp.meta1.w);
      if ((mask & matBit) != 0u && slopeTan <= sp.meta1.x && groundH >= sp.meta1.y && groundH <= sp.meta1.z) {
        let aff = sp.stem.w;
        let moisturePref = mix(1.0, 0.25 + 1.65 * shoreBias, max(0.0, aff)) *
          mix(1.0, 0.35 + 1.45 * dryBias, max(0.0, -aff));
        let altNorm = clamp((groundH - sp.meta1.y) / max(1.0, sp.meta1.z - sp.meta1.y), 0.0, 1.0);
        let altAffinity = 0.55 + 0.65 * (1.0 - abs(altNorm * 2.0 - 0.6));
        let colony = 0.5 + 0.5 * cos((drift + f32(i) * 0.29) * 6.2831853);
        let w = sp.meta0.x * moisturePref * altAffinity * (0.28 + 1.15 * colony);
        if (w > 1e-6) {
          anyEligible = true;
          let score = w * (0.72 + 0.28 * hashToUnit(hashU32(speciesPickSalt ^ (i * 0x9e3779b1u))));
          if (score > bestScore) {
            bestScore = score;
            chosenIdx = i;
          }
        }
      }
    }

    if (anyEligible) {
      let sp = params.species[chosenIdx];
      let baseP = sp.meta0.x;
      let maxAmp = min(0.85, (1.0 - baseP) / max(baseP, 1e-5));
      let amp = sp.meta0.y * maxAmp;
      let effDensity = clamp(baseP * (1.0 + amp * (clump * 2.0 - 1.0)), 0.0, 1.0);
      if (spawnDraw < effDensity) {
        let heightU = hashToUnit(hashCell2D(cs, cu, 53u));
        let shoreThin = smoothstep(0.25, 1.2, hAboveWater);
        let clumpScale = 0.72 + 0.40 * clump;
        let isShrubTuft = sp.meta0.w >= 0.25 && clump > 0.68 && hashToUnit(hashCell2D(cs, cu, 163u)) < 0.12;
        let shrubHeightMul = select(1.0, 1.35, isShrubTuft);
        let shrubWidthMul = select(1.0, 1.55, isShrubTuft);
        let shrubToneMul = select(1.0, 0.82, isShrubTuft);
        let cellHeightM = mix(sp.meta0.z, sp.meta0.w, heightU * heightU) * clumpScale * shrubHeightMul * fade * shoreThin;
        if (cellHeightM >= 0.015 && !sphereOutsideView(toRoot, groundH, dh, 1.6 + 2.0 * cellHeightM)) {
          let tintU = hashToUnit(hashCell2D(cs, cu, 83u));
          let rawTint = clamp(mix(tintU, drift, 0.62), 0.0, 1.0);
          let cosPair = dot(normalize(sp.leafA.rgb + vec3<f32>(1e-4)), normalize(sp.leafB.rgb + vec3<f32>(1e-4)));
          let tint = select(smoothstep(0.74, 0.96, rawTint), rawTint, cosPair > 0.72);
          let rawLeaf = mix(sp.leafA.rgb, sp.leafB.rgb, tint) * (0.44 * shrubToneMul);

          let foliageCol = mix(matSample.rgb * 1.04, rawLeaf, 0.35 + 0.65 * fade);
          let rootCol = mix(matSample.rgb * 0.90, rawLeaf * 0.85, 0.35);

          let farWidthMul = select(1.0, 1.0 + 0.45 * farT, farDistActive);
          let widthM = (0.020 + 0.012 * hashToUnit(hashCell2D(cs, cu, 149u))) * sp.leafA.w * shrubWidthMul * (0.45 + 0.55 * fade) * farWidthMul;

          let angleU = hashToUnit(hashCell2D(cs, cu, 67u));
          let angleBits = u32(round(angleU * 65535.0)) & 0xffffu;
          let bloomBits = (u32(round(clamp(tint * sp.leafB.w, 0.0, 1.0) * 255.0)) & 0xffu) << 16u;

          (*outClump).rootAndHeight = vec4<f32>(toRoot.x, toRoot.y, groundH, cellHeightM);
          (*outClump).slopeFadeWidth = vec4<f32>(slope.x, slope.y, fade, widthM);
          (*outClump).packed = vec4<u32>(
            pack4x8unorm(vec4<f32>(foliageCol, 1.0)),
            pack4x8unorm(vec4<f32>(rootCol, 1.0)),
            hashCell2D(cs, cu, 131u),
            angleBits | bloomBits | (MICRO_KIND_GRASS << 24u),
          );
          emittedGrass = true;
        }
      }
    }
  }
  if (emittedGrass) {
    return true;
  }

  // Near-field (< 25 m) biome-aware micro-dressing on otherwise unoccupied cells:
  //   1. Shoreline reeds/sedge along wet/sand banks (MICRO_KIND_REED)
  //   2. Fallen forest-floor botanical litter & moss tufts under wooded ground (MICRO_KIND_LITTER)
  //   3. Subtle floating sunlit pollen/spore flecks in warm daylight (MICRO_KIND_POLLEN)
  if (!canMicroPre || nearFieldFade <= 0.02) {
    return false;
  }

  let mHeightU = hashToUnit(hashCell2D(cs, cu, 719u));
  let mWidthU = hashToUnit(hashCell2D(cs, cu, 733u));
  let mTintU = hashToUnit(hashCell2D(cs, cu, 751u));
  let mAngleU = hashToUnit(hashCell2D(cs, cu, 761u));
  let mAngleBits = u32(round(mAngleU * 65535.0)) & 0xffffu;

  // 1. Shoreline reeds & sedge clusters along wet/sand banks (0.04..3.2 m above water).
  if ((isSandMat || isGrassMat) && slopeTan < 0.45 && hAboveWater >= 0.04 && hAboveWater <= 3.2) {
    let reedBand = smoothstep(0.04, 0.26, hAboveWater) * (1.0 - smoothstep(1.9, 3.2, hAboveWater));
    let reedPatch = smoothstep(0.32, 0.72, cellClumpNoise(cs + 173, cu - 89));
    let reedProb = select(0.045, 0.115, isSandMat) * reedBand * (0.35 + 0.65 * reedPatch);
    if (microDraw < reedProb) {
      let reedH = mix(0.42, 1.06, mHeightU * mHeightU) * (0.75 + 0.35 * reedPatch) * nearFieldFade * fade;
      if (reedH >= 0.04 && !sphereOutsideView(toRoot, groundH, dh, 1.4 + 1.8 * reedH)) {
        let reedW = (0.015 + 0.008 * mWidthU) * (0.55 + 0.45 * nearFieldFade);
        let rootCol = mix(matSample.rgb * 0.55, vec3<f32>(0.08, 0.11, 0.05), 0.65);
        let stalkCol = mix(vec3<f32>(0.15, 0.23, 0.08), vec3<f32>(0.34, 0.29, 0.13), mTintU);
        let foliageCol = mix(matSample.rgb * 0.90, stalkCol, 0.45 + 0.55 * nearFieldFade);
        let bloomBits = (u32(round(mix(0.55, 1.0, mTintU) * 255.0)) & 0xffu) << 16u;

        (*outClump).rootAndHeight = vec4<f32>(toRoot.x, toRoot.y, groundH, reedH);
        (*outClump).slopeFadeWidth = vec4<f32>(slope.x, slope.y, nearFieldFade * fade, reedW);
        (*outClump).packed = vec4<u32>(
          pack4x8unorm(vec4<f32>(foliageCol, 1.0)),
          pack4x8unorm(vec4<f32>(rootCol, 1.0)),
          hashCell2D(cs, cu, 773u),
          mAngleBits | bloomBits | (MICRO_KIND_REED << 24u),
        );
        return true;
      }
    }
  }

  // 2. Fallen forest-floor botanical litter, fallen leaves & damp moss tufts (< 25 m).
  if (isGrassMat && slopeTan < 0.65 && hAboveWater > 2.0) {
    let litterPatch = cellClumpNoise(cs - 251, cu + 409);
    let litterProb = (0.012 + 0.046 * smoothstep(0.40, 0.78, litterPatch)) * (1.0 - smoothstep(0.45, 0.65, slopeTan));
    if (microDraw < litterProb) {
      let litterH = mix(0.032, 0.085, mHeightU) * nearFieldFade * fade;
      if (litterH >= 0.012 && !sphereOutsideView(toRoot, groundH, dh, 0.8 + 2.0 * litterH)) {
        let litterW = (0.036 + 0.024 * mWidthU) * (0.60 + 0.40 * nearFieldFade);
        let amberLeaf = vec3<f32>(0.29, 0.17, 0.07);
        let russetLeaf = vec3<f32>(0.20, 0.10, 0.055);
        let mossFrond = vec3<f32>(0.105, 0.19, 0.065);
        let rawLitter = select(
          mix(russetLeaf, mossFrond, (mTintU - 0.55) * (1.0 / 0.45)),
          mix(amberLeaf, russetLeaf, mTintU * (1.0 / 0.55)),
          mTintU < 0.55,
        );
        let foliageCol = mix(matSample.rgb * 0.76, rawLitter, 0.65 + 0.35 * nearFieldFade);
        let rootCol = mix(matSample.rgb * 0.62, rawLitter * 0.65, 0.50);
        let bloomBits = (u32(round(clamp((1.0 - mTintU) * 0.45, 0.0, 1.0) * 255.0)) & 0xffu) << 16u;

        (*outClump).rootAndHeight = vec4<f32>(toRoot.x, toRoot.y, groundH, litterH);
        (*outClump).slopeFadeWidth = vec4<f32>(slope.x, slope.y, nearFieldFade * fade, litterW);
        (*outClump).packed = vec4<u32>(
          pack4x8unorm(vec4<f32>(foliageCol, 1.0)),
          pack4x8unorm(vec4<f32>(rootCol, 1.0)),
          hashCell2D(cs, cu, 787u),
          mAngleBits | bloomBits | (MICRO_KIND_LITTER << 24u),
        );
        return true;
      }
    }
  }

  // 3. Subtle floating sunlit pollen & spore flecks in warm daylight (< 22 m).
  let rawSunVis = frame.sunDir.w;
  let sunVis = select(
    select(0.0, 1.0, rawSunVis > 1.0),
    rawSunVis,
    rawSunVis >= 0.0 && rawSunVis <= 1.0,
  );
  if (
    pollenDraw < 0.0055 &&
    sunVis > 0.15 &&
    frame.sunDir.z > 0.08 &&
    dist3d > 1.2 &&
    dist3d < MICRO_POLLEN_MAX_RANGE_M &&
    (isGrassMat || isSandMat) &&
    hAboveWater > 0.15
  ) {
    let pollenFade = smoothstep(1.2, 3.0, dist3d) * (1.0 - smoothstep(14.0, MICRO_POLLEN_MAX_RANGE_M, dist3d));
    if (pollenFade > 0.05) {
      let hoverH = mix(0.45, 2.05, mHeightU);
      let fleckR = mix(0.011, 0.019, mWidthU) * pollenFade;
      if (!sphereOutsideView(toRoot, groundH + hoverH * 0.5, dh + hoverH * 0.5, hoverH * 0.6 + 0.9)) {
        let pollenCol = mix(vec3<f32>(0.98, 0.88, 0.56), vec3<f32>(0.94, 0.96, 0.76), mTintU);
        let sporeCol = mix(vec3<f32>(0.92, 0.80, 0.45), vec3<f32>(0.85, 0.92, 0.68), mTintU);
        let shimmerBits = (u32(round(pollenFade * 255.0)) & 0xffu) << 16u;

        (*outClump).rootAndHeight = vec4<f32>(toRoot.x, toRoot.y, groundH, hoverH);
        (*outClump).slopeFadeWidth = vec4<f32>(slope.x, slope.y, pollenFade, fleckR);
        (*outClump).packed = vec4<u32>(
          pack4x8unorm(vec4<f32>(pollenCol, 1.0)),
          pack4x8unorm(vec4<f32>(sporeCol, 1.0)),
          hashCell2D(cs, cu, 797u),
          mAngleBits | shimmerBits | (MICRO_KIND_POLLEN << 24u),
        );
        return true;
      }
    }
  }

  return false;
}

@compute @workgroup_size(8, 8, 1)
fn cs(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_index) lid: u32,
  @builtin(workgroup_id) wgid: vec3<u32>,
) {
  // Uniform workgroup-level AABB distance & view-cone rejection before any cell hash or barrier.
  let baseOriginS = params.gridInfo.x - frame.originToCamera.x;
  let baseOriginU = params.gridInfo.y - frame.originToCamera.y;
  let bxMin = baseOriginS + f32(params.gridCellInfo.z + i32(wgid.x * 8u)) * CELL_SIZE_M;
  let byMin = baseOriginU + f32(params.gridCellInfo.w + i32(wgid.y * 8u)) * CELL_SIZE_M;
  let bxMax = bxMin + 4.05;
  let byMax = byMin + 4.05;

  let nearX = clamp(0.0, bxMin, bxMax);
  let nearY = clamp(0.0, byMin, byMax);
  let maxRangeM = params.gridInfo.z;
  let fadeCutoff = mix(params.gridInfo.w, maxRangeM, 0.95);
  if (nearX * nearX + nearY * nearY >= fadeCutoff * fadeCutoff) {
    return;
  }

  let coneCos = params.camFwd.w;
  if (coneCos >= 0.0) {
    let fwd = params.camFwd.xy;
    let right = vec2<f32>(-fwd.y, fwd.x);
    let coneSin = sqrt(max(0.0, 1.0 - coneCos * coneCos));
    let nPos = right * coneCos - fwd * coneSin;
    let minPos = select(bxMax, bxMin, nPos.x >= 0.0) * nPos.x + select(byMax, byMin, nPos.y >= 0.0) * nPos.y;
    if (minPos > CONE_MARGIN_M + 0.01) {
      return;
    }
    let nNeg = -right * coneCos - fwd * coneSin;
    let minNeg = select(bxMax, bxMin, nNeg.x >= 0.0) * nNeg.x + select(byMax, byMin, nNeg.y >= 0.0) * nNeg.y;
    if (minNeg > CONE_MARGIN_M + 0.01) {
      return;
    }
  }

  var clumpInst: ClumpInstance;
  let hasClump = evalScatterCell(gid, &clumpInst);
  let maxClumps = u32(params.camFwd.z);

  if (lid == 0u) {
    atomicStore(&wgClumpCount, 0u);
  }
  workgroupBarrier();

  var localClump = 0u;
  if (hasClump) {
    localClump = atomicAdd(&wgClumpCount, 1u);
  }
  workgroupBarrier();

  if (lid == 0u) {
    let cc = atomicLoad(&wgClumpCount);
    if (cc > 0u) {
      wgClumpBase = atomicAdd(&indirect.instanceCount, cc);
    }
  }
  workgroupBarrier();

  if (hasClump) {
    let outIdx = wgClumpBase + localClump;
    if (outIdx < maxClumps) {
      outClumps[outIdx] = clumpInst;
    }
  }
}
