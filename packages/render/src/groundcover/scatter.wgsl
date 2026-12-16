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
  // x: bandPairs, y: bandPairs / circumferenceM, z: camera strip phase [0, 1), w: isHighQuality (1|0)
  oneillWindow: vec4<f32>,
  // Reversed-Z Hi-Z occlusion culling: x mode (0 off, 1 viewProj, 2 prevViewProj), y mip0W, z mip0H, w mipCount
  hizConfig: vec4<f32>,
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
@group(0) @binding(9) var<storage, read_write> rockIndirect: array<DrawIndexedIndirectArgs, 2>;
@group(0) @binding(10) var hizTex: texture_2d<f32>;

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
const MAX_LOW_BOULDERS: u32 = 2048u;
const MAX_LOW_PEBBLES: u32 = MAX_ROCK_INSTANCES - MAX_LOW_BOULDERS;
const LOW_ROCK_SMOOTH_MIN_RADIUS_M: f32 = 0.25;
const LOW_ROCK_SMOOTH_MAX_DIST_M: f32 = 18.0;
const FAR_THIN_START_M: f32 = 26.0;
const FAR_THIN_START_SQ: f32 = FAR_THIN_START_M * FAR_THIN_START_M;
// Season look (62, #5209) snow-burial & dormancy thresholds matching season.ts.
const GC_SNOW_FULL_BURIAL: f32 = 0.85;
const GC_SNOW_REED_FULL_BURIAL: f32 = 0.9;
const GC_SNOW_LITTER_BURIAL: f32 = 0.3;
const GC_SNOW_POLLEN_MAX: f32 = 0.1;
const GC_LEAF_POLLEN_MIN: f32 = 0.35;

fn gcApplySeasonStraw(col: vec3<f32>, isDeciduous: bool) -> vec3<f32> {
  let dormant = clamp(1.0 - seasonLeaf(), 0.0, 1.0);
  if (frame.season.w <= 1e-5 && dormant <= 1e-5) {
    return col;
  }
  var tinted = seasonDryTint(col);
  if (dormant > 1e-5) {
    let straw = vec3<f32>(0.6, 0.48, 0.24);
    let lumaW = vec3<f32>(0.2126, 0.7152, 0.0722);
    let strawMatched = straw * (dot(tinted, lumaW) / dot(straw, lumaW));
    let leafFactor = select(0.22, 0.72, isDeciduous);
    tinted = mix(tinted, strawMatched, dormant * leafFactor);
  }
  return tinted;
}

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

fn classifyMaterial(matSample: gcvec4) -> u32 {
  let count = min(params.gridDims.w, 8u);
  let waterId = params.matMeta.x;
  var bestId = waterId;
  var bestDist = gcf16(65000.0);
  for (var i = 0u; i < count; i++) {
    if (i == waterId) {
      continue;
    }
    let refMat = gcvec4(params.materials[i]);
    if (refMat.a <= gcf16(0.0)) {
      continue;
    }
    let drgb = (matSample.rgb - refMat.rgb) * gcf16(2.0);
    let da = (matSample.a - refMat.a) * gcf16(0.45);
    let d2 = dot(drgb, drgb) + da * da;
    if (d2 < bestDist) {
      bestDist = d2;
      bestId = i;
    }
  }
  return bestId;
}

fn ringCamRelPos(toRoot: vec2<f32>, groundH: f32, dh: f32) -> vec3<f32> {
  let theta = toRoot.x / max(1000.0, frame.ring.x);
  let s1 = 1.0 - theta * theta * (1.0 / 6.0);
  let halfTheta = 0.5 * theta;
  let s2 = 1.0 - halfTheta * halfTheta * (1.0 / 6.0);
  let sinHalf = halfTheta * s2;
  return vec3<f32>(
    toRoot.x * s1 - groundH * (theta * s1),
    toRoot.y,
    dh + toRoot.x * (s2 * sinHalf) - 2.0 * groundH * (sinHalf * sinHalf),
  );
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
  let p = ringCamRelPos(toRoot, groundH, dh);
  let clip = vp * vec4<f32>(p, 1.0);
  let row0 = vec3<f32>(vp[0].x, vp[1].x, vp[2].x);
  let row1 = vec3<f32>(vp[0].y, vp[1].y, vp[2].y);
  return clip.w < -radiusM * length(row3) ||
    clip.w + clip.x < -radiusM * length(row3 + row0) ||
    clip.w - clip.x < -radiusM * length(row3 - row0) ||
    clip.w + clip.y < -radiusM * length(row3 + row1) ||
    clip.w - clip.y < -radiusM * length(row3 - row1);
}

fn boxOccludedByHiZ(
  toRoot: vec2<f32>,
  groundH: f32,
  dh: f32,
  halfXY: f32,
  padDown: f32,
  padUp: f32,
) -> bool {
  if (params.hizConfig.x < 0.5 || params.hizConfig.w < 1.0) {
    return false;
  }
  let usePrev = params.hizConfig.x > 1.5;
  var vp = frame.viewProj;
  if (usePrev) {
    vp = frame.prevViewProj;
  }
  let row3 = vec3<f32>(vp[0].w, vp[1].w, vp[2].w);
  if (dot(row3, row3) < 0.5) {
    return false;
  }
  let p = ringCamRelPos(toRoot, groundH, dh);
  if (usePrev) {
    let centerClip = vp * vec4<f32>(p, 1.0);
    if (centerClip.w <= 1e-4 || max(abs(centerClip.x), abs(centerClip.y)) > 0.98 * centerClip.w) {
      return false;
    }
  }
  return isAabbOccludedByHiZ(
    p - vec3<f32>(halfXY, halfXY, padDown),
    p + vec3<f32>(halfXY, halfXY, padUp),
    vp,
    hizTex,
    params.hizConfig.yz,
    u32(round(params.hizConfig.w)),
    5e-4,
  );
}

fn clumpOccludedByHiZ(toRoot: vec2<f32>, groundH: f32, dh: f32, cellHeightM: f32, slopeTan: f32) -> bool {
  let sClamp = min(max(slopeTan, 0.0), 4.0);
  let padXY = 0.45 + 0.75 * max(cellHeightM, 0.0) + sClamp * 0.35;
  let padDown = 0.35 + sClamp * 0.35;
  let padUp = max(cellHeightM, 0.0) * 1.25 + 0.35;
  return boxOccludedByHiZ(toRoot, groundH, dh, padXY, padDown, padUp);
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
  var farThinScale = 1.0;
  let farDistActive = maxRangeM > 32.0 && dist2 > FAR_THIN_START_SQ;
  if (farDistActive) {
    farT = smoothstep(FAR_THIN_START_M, maxRangeM, sqrt(dist2));
    if (canGrassPre) {
      let farKeep = mix(1.0, 0.18, farT);
      let thinU = hashToUnit(hashCell2D(cs, cu, 307u));
      if (farKeep <= thinU - 0.18) {
        canGrassPre = false;
      } else {
        farThinScale = smoothstep(thinU - 0.18, thinU, farKeep);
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
  let matSampleH = gcvec4(matSample);
  let matRgbH = matSampleH.rgb;
  let slopeTan = length(slope);
  let matId = classifyMaterial(matSampleH);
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
  let terrainNormalUp = inverseSqrt(1.0 + dot(slope, slope));
  let terrainSlopeSin = clamp(slopeTan * terrainNormalUp, 0.0, 1.0);
  let localSnow = seasonSnowOnFlat(terrainNormalUp, terrainSlopeSin);
  let seasonLeafVal = seasonLeaf();
  let seasonBloomVal = seasonBloom();
  let slopeTanH = gcf16(min(slopeTan, 64.0));
  let fadeH = gcf16(fade);
  let nearFieldFadeH = gcf16(nearFieldFade);
  let hAboveWaterH = gcf16(clamp(hAboveWater, 0.0, 256.0));

  // Emit procedural instanced rocks directly (~1-2% of cells = zero atomic contention and keeps
  // live register footprint compact across the grass workgroupBarrier), plus biome-aware
  // near-field (< 25 m) shoreline pebbles and mossy forest-floor stones.
  if (canRockPre) {
    let macroClusterH = gcf16(regionalPatchNoise(cs, cu, 613u));
    let localClusterH = gcf16(cellClumpNoise(cs + 317, cu - 191));
    let rockClusterH = clamp(
      gcf16(0.45) * macroClusterH + gcf16(0.55) * localClusterH,
      gcf16(0.0),
      gcf16(1.0),
    );
    var rockProbH = gcf16(0.0);
    if (isRockMat) {
      rockProbH =
        (gcf16(0.010) + gcf16(0.022) * rockClusterH) *
        (gcf16(1.0) - smoothstep(gcf16(1.3), gcf16(1.9), slopeTanH));
    } else if (isSnowMat) {
      rockProbH =
        (gcf16(0.004) + gcf16(0.014) * rockClusterH) *
        smoothstep(gcf16(0.14), gcf16(0.40), slopeTanH);
    } else if (isSandMat) {
      rockProbH =
        (gcf16(0.004) + gcf16(0.012) * rockClusterH) *
        smoothstep(gcf16(0.18), gcf16(0.8), hAboveWaterH);
    } else {
      let hillSlopeBoostH = gcf16(1.0) + gcf16(1.45) * smoothstep(gcf16(0.10), gcf16(0.45), slopeTanH);
      rockProbH =
        min(
          gcf16(0.030),
          (gcf16(0.006) + gcf16(0.016) * rockClusterH * rockClusterH) * hillSlopeBoostH,
        ) * (gcf16(1.0) - smoothstep(gcf16(0.85), gcf16(1.35), slopeTanH));
    }

    var shorePebbleProbH = gcf16(0.0);
    var mossyStoneProbH = gcf16(0.0);
    let forestFloorMaskH =
      smoothstep(gcf16(0.48), gcf16(0.78), localClusterH) *
      (gcf16(1.0) - smoothstep(gcf16(0.45), gcf16(0.65), slopeTanH));
    if (nearFieldFadeH > gcf16(0.02)) {
      if (isSandMat && hAboveWater <= 3.2 && slopeTan < 0.45) {
        let shoreBandH =
          smoothstep(gcf16(0.03), gcf16(0.22), hAboveWaterH) *
          (gcf16(1.0) - smoothstep(gcf16(1.8), gcf16(3.2), hAboveWaterH));
        shorePebbleProbH =
          gcf16(0.056) * shoreBandH * (gcf16(0.45) + gcf16(0.55) * rockClusterH) * nearFieldFadeH;
      } else if (isGrassMat && hAboveWater > 1.8 && slopeTan < 0.65) {
        mossyStoneProbH = gcf16(0.011) * forestFloorMaskH * nearFieldFadeH;
      }
    }

    let rockDrawH = gcf16(rockDraw);
    let isBaseRock = rockDrawH < rockProbH;
    let isShorePebble =
      !isBaseRock && shorePebbleProbH > gcf16(0.0) && rockDrawH < rockProbH + shorePebbleProbH;
    let isMossyStone =
      !isBaseRock &&
      !isShorePebble &&
      mossyStoneProbH > gcf16(0.0) &&
      rockDrawH < rockProbH + mossyStoneProbH;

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
        let outcropBoost = select(1.0, 0.95 + 0.55 * f32(rockClusterH), isRockMat || slopeTan > 0.25);
        let sandShrink = select(1.0, 0.60, isSandMat);
        let baseRad = mix(0.24, 1.32, sizePow) * outcropBoost * sandShrink;
        // Thin tiny pebbles smoothly at range while keeping boulders readable to the horizon.
        let sizeFade = smoothstep(0.08, 0.34, baseRad - (1.0 - fade) * 0.22);
        radiusM = baseRad * fade * sizeFade;
      }
      // Smoothly taper pebbles to zero across the minimum-radius cutoff so stones never pop.
      radiusM *= smoothstep(minRockRad, minRockRad * 1.6, radiusM);
      // Bound of the sculpted, stretched (<= 1.32) and flattened shell round its root.
      if (
        radiusM >= 0.015 &&
        !sphereOutsideView(toRoot, groundH, dh, radiusM * 1.6 + 0.25) &&
        !boxOccludedByHiZ(
          toRoot,
          groundH,
          dh,
          radiusM * 1.6 + 0.25,
          radiusM * 1.6 + 0.25,
          radiusM * 1.6 + 0.25,
        )
      ) {
        let isHighQuality = params.oneillWindow.w > 0.5;
        let isPebbleLod =
          !isHighQuality &&
          (radiusM < LOW_ROCK_SMOOTH_MIN_RADIUS_M || dist3d >= LOW_ROCK_SMOOTH_MAX_DIST_M);
        var dstRockIdx: u32 = 0xffffffffu;
        if (isPebbleLod) {
          if (atomicLoad(&rockIndirect[1].instanceCount) < MAX_LOW_PEBBLES) {
            let pIdx = atomicAdd(&rockIndirect[1].instanceCount, 1u);
            if (pIdx < MAX_LOW_PEBBLES) {
              dstRockIdx = MAX_LOW_BOULDERS + pIdx;
            } else {
              atomicMin(&rockIndirect[1].instanceCount, MAX_LOW_PEBBLES);
            }
          }
        } else {
          let boulderCap = select(MAX_LOW_BOULDERS, MAX_ROCK_INSTANCES, isHighQuality);
          if (atomicLoad(&rockIndirect[0].instanceCount) < boulderCap) {
            let rIdx = atomicAdd(&rockIndirect[0].instanceCount, 1u);
            if (rIdx < boulderCap) {
              dstRockIdx = rIdx;
            } else {
              atomicMin(&rockIndirect[0].instanceCount, boulderCap);
            }
          }
        }
        if (dstRockIdx != 0xffffffffu) {
          let toneUH = gcf16(hashToUnit(hashCell2D(cs, cu, 241u)));
          let flatUH = gcf16(hashToUnit(hashCell2D(cs, cu, 257u)));
          let stretchUH = gcf16(hashToUnit(hashCell2D(cs, cu, 269u)));
          let rockAngleU = hashToUnit(hashCell2D(cs, cu, 281u));

          let slateCol = gcvec3(gcf16(0.16), gcf16(0.165), gcf16(0.18));
          let graniteCol = gcvec3(gcf16(0.24), gcf16(0.22), gcf16(0.195));
          let warmStoneCol = gcvec3(gcf16(0.28), gcf16(0.23), gcf16(0.18));
          let mineralCol = select(
            mix(graniteCol, warmStoneCol, (toneUH - gcf16(0.5)) * gcf16(2.0)),
            mix(slateCol, graniteCol, toneUH * gcf16(2.0)),
            toneUH < gcf16(0.5),
          );
          var rockCol = mix(mineralCol, matRgbH * gcf16(0.65), gcf16(0.15));
          var topDustCol = mix(
            matRgbH * gcf16(0.88),
            mineralCol * gcf16(1.12),
            select(gcf16(0.25), gcf16(0.55), isRockMat || isSandMat),
          );
          var dustStrength = select(
            select(gcf16(0.42), gcf16(0.72), isSnowMat),
            gcf16(0.16),
            isRockMat || isSandMat,
          );
          var flattenZ = select(
            mix(gcf16(0.55), gcf16(0.94), flatUH),
            mix(gcf16(0.32), gcf16(0.56), flatUH),
            isSandMat,
          );

          if (isShorePebble) {
            // Smooth water-worn wet beach/river pebbles: darkened damp stone with low dust for wet glint.
            let wetBank = gcf16(1.0) - smoothstep(gcf16(0.25), gcf16(1.35), hAboveWaterH);
            let dampTint = mix(gcf16(1.0), gcf16(0.68), wetBank);
            rockCol =
              mix(mineralCol * gcf16(0.95), gcvec3(gcf16(0.22), gcf16(0.21), gcf16(0.19)), gcf16(0.25)) *
              dampTint;
            topDustCol = mix(matRgbH * gcf16(0.78), mineralCol * gcf16(1.05), gcf16(0.62)) * dampTint;
            dustStrength = mix(gcf16(0.11), gcf16(0.05), wetBank);
            flattenZ = mix(gcf16(0.24), gcf16(0.42), flatUH);
          } else if (isMossyStone) {
            // Grounded forest-floor mossy stone with velvety emerald-olive moss cap.
            let mossCol = mix(
              gcvec3(gcf16(0.095), gcf16(0.21), gcf16(0.055)),
              matRgbH * gcf16(0.92),
              gcf16(0.35),
            );
            rockCol = mix(
              mineralCol * gcf16(0.82),
              gcvec3(gcf16(0.13), gcf16(0.145), gcf16(0.135)),
              gcf16(0.30),
            );
            topDustCol = mossCol;
            dustStrength = mix(gcf16(0.76), gcf16(0.94), toneUH);
            flattenZ = mix(gcf16(0.38), gcf16(0.64), flatUH);
          } else if (isGrassMat && nearFieldFadeH > gcf16(0.02) && forestFloorMaskH > gcf16(0.35)) {
            // Subtle near-field mossy top cap enrichment on existing wooded fieldstones (< 25 m).
            let mossBlend = gcf16(0.45) * nearFieldFadeH * forestFloorMaskH;
            let mossCol = mix(
              gcvec3(gcf16(0.095), gcf16(0.21), gcf16(0.055)),
              matRgbH * gcf16(0.92),
              gcf16(0.35),
            );
            topDustCol = mix(topDustCol, mossCol, mossBlend);
            dustStrength = mix(dustStrength, gcf16(0.82), mossBlend);
          }

          let stretchXY = mix(gcf16(0.80), gcf16(1.32), stretchUH);

          let rAngleBits = u32(round(rockAngleU * 65535.0)) & 0xffffu;
          let rDustBits = (u32(round(clamp(f32(dustStrength), 0.0, 1.0) * 255.0)) & 0xffu) << 16u;
          let rFadeBits = (u32(round(clamp(fade, 0.0, 1.0) * 255.0)) & 0xffu) << 24u;

          var rInst: RockInstance;
          rInst.posRadius = vec4<f32>(toRoot.x, toRoot.y, groundH, radiusM);
          rInst.slopeScale = vec4<f32>(slope.x, slope.y, f32(flattenZ), f32(stretchXY));
          rInst.packed = vec4<u32>(
            pack4x8unorm(vec4<f32>(vec3<f32>(rockCol), 1.0)),
            pack4x8unorm(vec4<f32>(vec3<f32>(topDustCol), 1.0)),
            hashCell2D(cs, cu, 293u),
            rAngleBits | rDustBits | rFadeBits,
          );
          outRocks[dstRockIdx] = rInst;
        }
      }
    }
  }

  var emittedGrass = false;
  if (canGrass && localSnow < GC_SNOW_FULL_BURIAL) {
    let spCount = min(params.gridDims.z, 8u);
    let matBit = 1u << matId;
    let shoreBiasH = gcf16(1.0) - smoothstep(gcf16(0.5), gcf16(22.0), hAboveWaterH);
    let dryBiasH = smoothstep(gcf16(35.0), gcf16(220.0), hAboveWaterH);
    let drift = regionalPatchNoise(cs, cu, 509u);
    let driftH = gcf16(drift);
    let speciesPickU = hashToUnit(hashCell2D(cs, cu, 97u));
    let speciesPickSalt = u32(speciesPickU * 65535.0);

    // Single-pass species selection avoids an 8-float register array while matching colony scoring.
    var chosenIdx = 0u;
    var bestScoreH = gcf16(-1.0);
    var anyEligible = false;
    for (var i = 0u; i < spCount; i++) {
      let sp = params.species[i];
      let mask = bitcast<u32>(sp.meta1.w);
      if ((mask & matBit) != 0u && slopeTan <= sp.meta1.x && groundH >= sp.meta1.y && groundH <= sp.meta1.z) {
        let affH = gcf16(sp.stem.w);
        let moisturePrefH =
          mix(gcf16(1.0), gcf16(0.25) + gcf16(1.65) * shoreBiasH, max(gcf16(0.0), affH)) *
          mix(gcf16(1.0), gcf16(0.35) + gcf16(1.45) * dryBiasH, max(gcf16(0.0), -affH));
        let altNormH = gcf16(clamp((groundH - sp.meta1.y) / max(1.0, sp.meta1.z - sp.meta1.y), 0.0, 1.0));
        let altAffinityH = gcf16(0.55) + gcf16(0.65) * (gcf16(1.0) - abs(altNormH * gcf16(2.0) - gcf16(0.6)));
        let colonyH = gcf16(0.5) + gcf16(0.5) * cos((driftH + gcf16(f32(i)) * gcf16(0.29)) * gcf16(6.2831853));
        let wH = gcf16(sp.meta0.x) * moisturePrefH * altAffinityH * (gcf16(0.28) + gcf16(1.15) * colonyH);
        if (wH > gcf16(0.0)) {
          anyEligible = true;
          let pickJitterH = gcf16(hashToUnit(hashU32(speciesPickSalt ^ (i * 0x9e3779b1u))));
          let scoreH = wH * (gcf16(0.72) + gcf16(0.28) * pickJitterH);
          if (scoreH > bestScoreH) {
            bestScoreH = scoreH;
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
        let shrubToneMulH = select(gcf16(1.0), gcf16(0.82), isShrubTuft);
        let rawCellHeightM =
          mix(sp.meta0.z, sp.meta0.w, heightU * heightU) *
          clumpScale *
          shrubHeightMul *
          fade *
          shoreThin *
          farThinScale;
        let burialThreshold = clamp(0.55 + rawCellHeightM * 0.35, 0.55, GC_SNOW_FULL_BURIAL);
        let snowVis = select(
          1.0 - smoothstep(0.05, burialThreshold, localSnow),
          1.0,
          localSnow <= 1e-5,
        );
        let cellHeightM = rawCellHeightM * snowVis;
        if (
          cellHeightM >= 0.015 &&
          !sphereOutsideView(toRoot, groundH, dh, 1.6 + 2.0 * cellHeightM) &&
          !clumpOccludedByHiZ(toRoot, groundH, dh, cellHeightM, slopeTan)
        ) {
          let tintUH = gcf16(hashToUnit(hashCell2D(cs, cu, 83u)));
          let rawTintH = clamp(mix(tintUH, driftH, gcf16(0.62)), gcf16(0.0), gcf16(1.0));
          let leafAH = gcvec3(sp.leafA.rgb);
          let leafBH = gcvec3(sp.leafB.rgb);
          let leafANormH = leafAH * inverseSqrt(max(dot(leafAH, leafAH), gcf16(1e-4)));
          let leafBNormH = leafBH * inverseSqrt(max(dot(leafBH, leafBH), gcf16(1e-4)));
          let cosPairH = dot(leafANormH, leafBNormH);
          let bloomLoH = select(gcf16(0.74), gcf16(max(0.32, 0.74 - 0.36 * seasonBloomVal)), seasonBloomVal > 1e-5);
          let bloomHiH = select(gcf16(0.96), gcf16(max(0.68, 0.96 - 0.22 * seasonBloomVal)), seasonBloomVal > 1e-5);
          let tintH = select(
            smoothstep(bloomLoH, bloomHiH, rawTintH),
            rawTintH,
            cosPairH > gcf16(0.72),
          );
          let rawLeafH = mix(leafAH, leafBH, tintH) * (gcf16(0.44) * shrubToneMulH);

          let clumpFade = fade * select(0.25 + 0.75 * snowVis, 1.0, localSnow <= 1e-5);
          let clumpFadeH = gcf16(clumpFade);
          let isDeciduous = sp.leafA.w >= 0.0;
          let baseFoliage = vec3<f32>(mix(matRgbH * gcf16(1.04), rawLeafH, gcf16(0.35) + gcf16(0.65) * clumpFadeH));
          let baseRoot = vec3<f32>(mix(matRgbH * gcf16(0.90), rawLeafH * gcf16(0.85), gcf16(0.35)));
          let foliageCol = gcApplySeasonStraw(baseFoliage, isDeciduous);
          let rootCol = gcApplySeasonStraw(baseRoot, isDeciduous);

          let farWidthMul = select(1.0, 1.0 + 0.45 * farT, farDistActive);
          let widthM = (0.020 + 0.012 * hashToUnit(hashCell2D(cs, cu, 149u))) * abs(sp.leafA.w) * shrubWidthMul * (0.45 + 0.55 * clumpFade) * farWidthMul;

          let angleU = hashToUnit(hashCell2D(cs, cu, 67u));
          let angleBits = u32(round(angleU * 65535.0)) & 0xffffu;
          let bloomBase = f32(tintH) * sp.leafB.w;
          let bloomVal = select(
            bloomBase,
            clamp(bloomBase + seasonBloomVal * sp.leafB.w * (0.35 + 0.65 * f32(rawTintH)), 0.0, 1.0),
            seasonBloomVal > 1e-5,
          );
          let bloomBits = (u32(round(clamp(bloomVal, 0.0, 1.0) * 255.0)) & 0xffu) << 16u;

          (*outClump).rootAndHeight = vec4<f32>(toRoot.x, toRoot.y, groundH, cellHeightM);
          (*outClump).slopeFadeWidth = vec4<f32>(slope.x, slope.y, clumpFade, widthM);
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
  if (!canMicroPre || nearFieldFadeH <= gcf16(0.02)) {
    return false;
  }

  let mHeightU = hashToUnit(hashCell2D(cs, cu, 719u));
  let mWidthU = hashToUnit(hashCell2D(cs, cu, 733u));
  let mTintUH = gcf16(hashToUnit(hashCell2D(cs, cu, 751u)));
  let mAngleU = hashToUnit(hashCell2D(cs, cu, 761u));
  let mAngleBits = u32(round(mAngleU * 65535.0)) & 0xffffu;
  let microDrawH = gcf16(microDraw);

  // 1. Shoreline reeds & sedge clusters along wet/sand banks (0.04..3.2 m above water).
  if ((isSandMat || isGrassMat) && slopeTan < 0.45 && hAboveWater >= 0.04 && hAboveWater <= 3.2 && localSnow < GC_SNOW_REED_FULL_BURIAL) {
    let reedBandH =
      smoothstep(gcf16(0.04), gcf16(0.26), hAboveWaterH) *
      (gcf16(1.0) - smoothstep(gcf16(1.9), gcf16(3.2), hAboveWaterH));
    let reedPatchH = smoothstep(gcf16(0.32), gcf16(0.72), gcf16(cellClumpNoise(cs + 173, cu - 89)));
    let reedProbH =
      select(gcf16(0.045), gcf16(0.115), isSandMat) *
      reedBandH *
      (gcf16(0.35) + gcf16(0.65) * reedPatchH);
    if (microDrawH < reedProbH) {
      let reedSnowVis = select(
        1.0 - smoothstep(0.10, GC_SNOW_REED_FULL_BURIAL, localSnow),
        1.0,
        localSnow <= 1e-5,
      );
      let reedH = mix(0.42, 1.06, mHeightU * mHeightU) * (0.75 + 0.35 * f32(reedPatchH)) * nearFieldFade * fade * reedSnowVis;
      if (
        reedH >= 0.04 &&
        !sphereOutsideView(toRoot, groundH, dh, 1.4 + 1.8 * reedH) &&
        !clumpOccludedByHiZ(toRoot, groundH, dh, reedH, slopeTan)
      ) {
        let reedW = (0.015 + 0.008 * mWidthU) * (0.55 + 0.45 * nearFieldFade);
        let rootColH = mix(
          matRgbH * gcf16(0.55),
          gcvec3(gcf16(0.08), gcf16(0.11), gcf16(0.05)),
          gcf16(0.65),
        );
        let stalkColH = mix(
          gcvec3(gcf16(0.15), gcf16(0.23), gcf16(0.08)),
          gcvec3(gcf16(0.34), gcf16(0.29), gcf16(0.13)),
          mTintUH,
        );
        let foliageCol = gcApplySeasonStraw(
          vec3<f32>(mix(matRgbH * gcf16(0.90), stalkColH, gcf16(0.45) + gcf16(0.55) * nearFieldFadeH)),
          true,
        );
        let rootCol = gcApplySeasonStraw(vec3<f32>(rootColH), true);
        let bloomBits = (u32(round(f32(mix(gcf16(0.55), gcf16(1.0), mTintUH)) * 255.0)) & 0xffu) << 16u;

        (*outClump).rootAndHeight = vec4<f32>(toRoot.x, toRoot.y, groundH, reedH);
        (*outClump).slopeFadeWidth = vec4<f32>(slope.x, slope.y, nearFieldFade * fade * reedSnowVis, reedW);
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
  if (isGrassMat && slopeTan < 0.65 && hAboveWater > 2.0 && localSnow < GC_SNOW_LITTER_BURIAL) {
    let litterPatchH = gcf16(cellClumpNoise(cs - 251, cu + 409));
    let litterProbH =
      (gcf16(0.012) + gcf16(0.046) * smoothstep(gcf16(0.40), gcf16(0.78), litterPatchH)) *
      (gcf16(1.0) - smoothstep(gcf16(0.45), gcf16(0.65), slopeTanH));
    if (microDrawH < litterProbH) {
      let litterSnowVis = select(
        1.0 - smoothstep(0.02, GC_SNOW_LITTER_BURIAL, localSnow),
        1.0,
        localSnow <= 1e-5,
      );
      let litterH = mix(0.032, 0.085, mHeightU) * nearFieldFade * fade * litterSnowVis;
      if (
        litterH >= 0.012 &&
        !sphereOutsideView(toRoot, groundH, dh, 0.8 + 2.0 * litterH) &&
        !clumpOccludedByHiZ(toRoot, groundH, dh, litterH, slopeTan)
      ) {
        let litterW = (0.036 + 0.024 * mWidthU) * (0.60 + 0.40 * nearFieldFade);
        let amberLeaf = gcvec3(gcf16(0.29), gcf16(0.17), gcf16(0.07));
        let russetLeaf = gcvec3(gcf16(0.20), gcf16(0.10), gcf16(0.055));
        let mossFrond = gcvec3(gcf16(0.105), gcf16(0.19), gcf16(0.065));
        let rawLitter = select(
          mix(russetLeaf, mossFrond, (mTintUH - gcf16(0.55)) * gcf16(1.0 / 0.45)),
          mix(amberLeaf, russetLeaf, mTintUH * gcf16(1.0 / 0.55)),
          mTintUH < gcf16(0.55),
        );
        let foliageColH = mix(matRgbH * gcf16(0.76), rawLitter, gcf16(0.65) + gcf16(0.35) * nearFieldFadeH);
        let rootColH = mix(matRgbH * gcf16(0.62), rawLitter * gcf16(0.65), gcf16(0.50));
        let bloomBits = (u32(round(clamp((1.0 - f32(mTintUH)) * 0.45, 0.0, 1.0) * 255.0)) & 0xffu) << 16u;

        (*outClump).rootAndHeight = vec4<f32>(toRoot.x, toRoot.y, groundH, litterH);
        (*outClump).slopeFadeWidth = vec4<f32>(slope.x, slope.y, nearFieldFade * fade * litterSnowVis, litterW);
        (*outClump).packed = vec4<u32>(
          pack4x8unorm(vec4<f32>(vec3<f32>(foliageColH), 1.0)),
          pack4x8unorm(vec4<f32>(vec3<f32>(rootColH), 1.0)),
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
  let pollenThreshold = select(0.0055, min(0.010, 0.0055 * (1.0 + 0.85 * seasonBloomVal)), seasonBloomVal > 1e-5);
  if (
    pollenDraw < pollenThreshold &&
    localSnow <= GC_SNOW_POLLEN_MAX &&
    seasonLeafVal >= GC_LEAF_POLLEN_MIN &&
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
      let pollenPad = hoverH * 0.6 + 0.45;
      if (
        !sphereOutsideView(toRoot, groundH + hoverH * 0.5, dh + hoverH * 0.5, hoverH * 0.6 + 0.9) &&
        !boxOccludedByHiZ(toRoot, groundH + hoverH * 0.5, dh + hoverH * 0.5, pollenPad, pollenPad, pollenPad)
      ) {
        let pollenColH = mix(
          gcvec3(gcf16(0.98), gcf16(0.88), gcf16(0.56)),
          gcvec3(gcf16(0.94), gcf16(0.96), gcf16(0.76)),
          mTintUH,
        );
        let sporeColH = mix(
          gcvec3(gcf16(0.92), gcf16(0.80), gcf16(0.45)),
          gcvec3(gcf16(0.85), gcf16(0.92), gcf16(0.68)),
          mTintUH,
        );
        let shimmerBits = (u32(round(pollenFade * 255.0)) & 0xffu) << 16u;

        (*outClump).rootAndHeight = vec4<f32>(toRoot.x, toRoot.y, groundH, hoverH);
        (*outClump).slopeFadeWidth = vec4<f32>(slope.x, slope.y, pollenFade, fleckR);
        (*outClump).packed = vec4<u32>(
          pack4x8unorm(vec4<f32>(vec3<f32>(pollenColH), 1.0)),
          pack4x8unorm(vec4<f32>(vec3<f32>(sporeColH), 1.0)),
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

  // @scatter-compact-begin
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
  // @scatter-compact-end
}
