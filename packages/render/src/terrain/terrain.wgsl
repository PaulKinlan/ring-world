// CDLOD instanced terrain shader (prepended with FRAME_UNIFORMS_WGSL from @arcward/core).
//
// Shared 65x65 grid + 4 edge skirts instanced once per visible tile:
// - Tile corner offset from the floating origin computed in float64 on CPU.
// - Cancellation-free exact cylinder placement with curvature (safe from 1,000 km to 1.53e11 m).
// - Per-vertex CDLOD morphing between fine and coarse grids with zero T-junctions.
// - Seamless normals from the 65x65 rg16float pre-baked slope texture array (computed from
//   the 67x67 border-padded height field).
// - Hardware bilinear material-colour shading from the 65x65 rgba8unorm-srgb texture array.

alias tf = f32;
alias tv2 = vec2<f32>;
alias tv3 = vec3<f32>;
alias tv4 = vec4<f32>;

override TER_HAS_DETAIL: bool = true;
override TER_HAS_SUPPRESS: bool = true;
override TER_HAS_WINDOW_CUTOUT: bool = true;
override TER_HAS_DIG_CUTOUT: bool = true;
override TER_HAS_WATER: bool = true;
override TER_HAS_RIM_FACE: bool = true;
override TER_HAS_FAR_OCEAN_REFL: bool = true;
override TER_HAS_MAT_FOOTPRINT: bool = true;
override TER_HAS_SMOOTH_SLOPE: bool = true;
override TER_LOW_QUALITY: bool = false;

const TERRAIN_HDR_CAP: f32 = 32.0;

struct TerrainParams {
  // x: camera-relative south rim limit (-W/2 - camU, m);
  // y: camera-relative north rim limit (+W/2 - camU, m);
  // z: rimWallHeightM; w: waterLevelM
  world: vec4<f32>,
  // rgb: linear water albedo, a: water roughness
  waterMaterial: vec4<f32>,
  // x: procedural micro-detail level (1.0 = high, 0.5 = low 1-band, 0.0 = off)
  // y: suppress flat M1 water clamping/shading within this horizontal distance (m); 0 = M1 flat water
  // z: Option B O'Neill cylinder window bandPairs (0 on open rings & Option A; e.g. 3 for bands=6)
  // w: Option B bandPairs / circumferenceM (0 on open rings & Option A)
  detail: vec4<f32>,
  // rgb: linear seabed fallback albedo displayed on water-tagged texels when flat water is suppressed,
  // a: seabed fallback roughness (keeps materialTex tagged as waterMaterial for pIsWater morph checks)
  seabedMaterial: vec4<f32>,
  // x: hasLiveOceanProbe (0 or 1), y: altUnifiedWeight (0..1 across 900..2000 m AGL),
  // z: altFloorLift (0..1 across 2600..3200 m AGL, strictly after WaterPass = 0), w: hasAir (0 or 1)
  ocean: vec4<f32>,
};

struct TileInstance {
  // xy: tile corner offset from floating origin (ds, du) in metres; z: edgeM; w: skirtDepthM
  originAndEdge: vec4<f32>,
  // xy: uvOffset inside resident texture layer (0..1); z: uvScale (1 / 2^ancestorDelta);
  // w: periodic 4096 m s-origin anchor for floating-origin-exact detail
  atlasUvAndStep: vec4<f32>,
  // x: morphStart (m); y: morphEnd (m); z: refH (m); w: periodic 4096 m u-origin anchor
  morphParams: vec4<f32>,
  // x: texture array layer; y: selected tile level; z: resident tile level;
  // w: bit 31 = hasParent, bit 30 = coarseMesh (33x33), bit 29 = parentIsCoarse (33x33),
  //    bit 28 = residentIsCoarse (33x33), bit 27 = parentIsFarCoarse (17x17),
  //    bit 26 = farCoarseMesh (17x17), bit 25 = residentIsFarCoarse (17x17),
  //    bits 2..24 = parentLayer, bit 1 = subU, bit 0 = subS
  tileInfo: vec4<u32>,
};

struct DigCutoutBox {
  // xy: rect (dsMin, duMin), zw: rect (dsMax, duMax) in camera-relative metres
  su: vec4<f32>,
  // x: hMin (world m), y: hMax (world m), zw: unused
  h: vec4<f32>,
};

struct DigCutoutBuffer {
  // x: active cutout count (0..256), yzw: unused
  header: vec4<u32>,
  // xy: union (dsMin, duMin), zw: union (dsMax, duMax) in camera-relative metres
  bounds: vec4<f32>,
  // x: union hMin (world m), y: union hMax (world m), zw: unused
  hBounds: vec4<f32>,
  boxes: array<DigCutoutBox, 256>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> terrain: TerrainParams;
@group(0) @binding(2) var<storage, read> tiles: array<TileInstance>;
@group(0) @binding(3) var heightTex: texture_2d_array<f32>;
@group(0) @binding(4) var slopeTex: texture_2d_array<f32>;
@group(0) @binding(5) var materialTex: texture_2d_array<f32>;
@group(0) @binding(6) var linearSampler: sampler;
@group(0) @binding(7) var<uniform> digCutouts: DigCutoutBuffer;
@group(0) @binding(8) var oceanProbeTex: texture_2d<f32>;
@group(0) @binding(9) var oceanProbeSampler: sampler;

struct VIn {
  // x: gridX (0..64), y: gridY (0..64), z: skirtFlag (0 or 1), w: unused
  @location(0) gridPos: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) atlasUv: vec2<f32>,
  @location(2) detailCoord: vec2<f32>,
  // x: cosTheta, y: sinTheta, z: morph in [0, 1], w: flat-water suppression factor in [0, 1]
  @location(3) cylAndMorph: vec4<f32>,
  // x: height above water level (m, clamped when flat water active), y: water-vertex coverage (0..1),
  // z: true unclamped signed height above water level (m) for smooth sub-quad coastline contours,
  // w: unwrapped Option B cylinder strip-pair coordinate `sNorm * bandPairs` (0 on open rings & Option A)
  @location(4) waterState: vec4<f32>,
  // x: resident layer, y: packedParent bitfield
  @location(5) @interpolate(flat) layerInfo: vec2<u32>,
  // Camera-relative tangent (ds, du) in metres for exact digging cutout discard (DCE'd when !TER_HAS_DIG_CUTOUT)
  @location(6) digSU: vec2<f32>,
  // x: rimFaceSign (+1 North rim skirt bottom, -1 South rim skirt bottom, 0 elsewhere),
  // y: finalH (m), z: terrain crest height h (m)
  @location(7) rimState: vec3<f32>,
};

fn isInDigCutout(su: vec2<f32>, h: f32) -> bool {
  let count = digCutouts.header.x;
  if (count == 0u) {
    return false;
  }
  let b = digCutouts.bounds;
  let hb = digCutouts.hBounds;
  if (su.x < b.x || su.x > b.z || su.y < b.y || su.y > b.w || h < hb.x || h > hb.y) {
    return false;
  }
  for (var i: u32 = 0u; i < count; i++) {
    let box = digCutouts.boxes[i];
    if (
      su.x >= box.su.x && su.x <= box.su.z &&
      su.y >= box.su.y && su.y <= box.su.w &&
      h >= box.h.x && h <= box.h.y
    ) {
      return true;
    }
  }
  return false;
}

// sin(x) / x without cancellation near 0 (exact to float32 precision everywhere).
fn sincSafe(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 1e-2) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 / 120.0);
  }
  return sin(x) / x;
}

// Flat-water suppression state `(suppressWater, farFloorBlend, bayClearanceM)` at a clamped
// camera-relative tangent position `(ds, du)` and vertical offset `dz = waterLevel - camH`.
// Beyond 1600 m (ramping to 3600 m 3D distance), suppressed seabed height clamps at -10 m below
// sea level so WaterPass never depth-clips while HorizonSkirtPass (-46..-146 m) can never poke
// through during the 14..16.1 km WaterPass fade-out or under high-altitude Level 7 ocean tiles
// (#1319). Beyond 180 m, `bayClearanceM` gives shallow submerged bay vertices a smooth grazing
// depth margin (0.65..2.5 m) so coarse flying-altitude terrain quads never Z-fight or stripe
// through WaterPass's h = 0 plane, while inside 180 m near refraction and diving stay untouched.
fn suppressWaterStateAt(ds: f32, du: f32, dz: f32, suppressBefore: f32) -> vec3<f32> {
  if (suppressBefore <= 0.0) {
    return vec3<f32>(0.0, 0.0, 0.0);
  }
  let d2 = ds * ds + du * du;
  var suppressWater: f32 = 0.0;
  // Hold suppressed ocean cleanly at -10 m past WaterPass's radial fade-out (which finishes at
  // suppressBefore + 0.55 * 0.15 * suppressBefore = 1.0825 * suppressBefore), then lift -10 -> 0 m
  // across [1.09, 1.15] * suppressBefore so the two surfaces never intersect or Z-fight (#7162).
  let rampStart = suppressBefore * 1.09;
  let fadeEnd = max(suppressBefore * 1.15, rampStart + 1e-4);
  if (d2 <= rampStart * rampStart) {
    suppressWater = 1.0;
  } else if (d2 < fadeEnd * fadeEnd) {
    suppressWater = 1.0 - smoothstep(rampStart, fadeEnd, sqrt(d2));
  }
  let dist3d2 = d2 + dz * dz;
  let dist3d = select(0.0, sqrt(dist3d2), dist3d2 > 180.0 * 180.0);
  let farFloorBlend = max(
    select(0.0, smoothstep(1600.0, 3600.0, dist3d), dist3d > 1600.0),
    terrain.ocean.y,
  );
  let bayClearanceM = select(
    0.0,
    smoothstep(180.0, 1200.0, dist3d) * 0.65 + smoothstep(1200.0, 5000.0, dist3d) * 1.85,
    dist3d > 180.0,
  );
  return vec3<f32>(suppressWater, farFloorBlend, bayClearanceM);
}

fn suppressWaterAtCorner(
  originS: f32,
  originU: f32,
  stepM: f32,
  gx: i32,
  gy: i32,
  waterLevel: f32,
  suppressBefore: f32,
) -> vec3<f32> {
  if (suppressBefore <= 0.0) {
    return vec3<f32>(0.0, 0.0, 0.0);
  }
  let cds = (originS + f32(gx) * stepM) - frame.originToCamera.x;
  let cdu = clamp((originU + f32(gy) * stepM) - frame.originToCamera.y, terrain.world.x, terrain.world.y);
  return suppressWaterStateAt(cds, cdu, waterLevel - frame.cameraRing.z, suppressBefore);
}

// Maps a raw height sample to (surfaceHeightM, waterMask, rawHeightM). When `suppressWater == 0.0` (default),
// matches M1 flat-ocean clamping bit-for-bit on geometry while preserving rawHeightM for smooth
// sub-quad coastline contouring; when `suppressWater == 1.0` inside 180 m (`bayClearanceM == 0.0`),
// preserves submerged carved seabeds and drops M1 water mask so WaterPass (#323) wave troughs never
// clip terrain; across 180..5000 m, `bayClearanceM` guarantees shallow submerged vertices stay
// cleanly beneath WaterPass's surface without grazing Z-fighting stripes; beyond 1600..3600 m
// (`farFloorBlend -> 1.0`), keeps a -10 m seabed floor and water mask so WaterPass crossfades
// cleanly onto TerrainPass ocean without exposing HorizonSkirtPass (#1319).
fn resolveWaterSample(r: f32, waterLevel: f32, sw: vec3<f32>) -> vec3<f32> {
  let isWater = select(0.0, 1.0, r < waterLevel);
  let clamped = max(r, waterLevel);
  let suppressWater = sw.x * (1.0 - terrain.ocean.z);
  if (suppressWater <= 0.0) {
    return vec3<f32>(clamped, isWater, r);
  }
  let farFloorBlend = sw.y;
  let safeSubmerged = min(r, waterLevel - sw.z);
  let floorH = mix(safeSubmerged, max(safeSubmerged, waterLevel - 10.0), farFloorBlend);
  let effMask = isWater * mix(1.0 - suppressWater, 1.0, farFloorBlend);
  return vec3<f32>(mix(clamped, floorH, suppressWater), effMask, r);
}

// Dry corners (`r >= waterLevel`) and dry buckets (`!TER_HAS_WATER`) ignore suppression completely,
// short-circuiting before computing tangent distance or `suppressWaterAtCorner` (#794).
fn resolveWaterCorner(
  r: f32,
  waterLevel: f32,
  originS: f32,
  originU: f32,
  stepM: f32,
  gx: i32,
  gy: i32,
  suppressBefore: f32,
) -> vec3<f32> {
  if (!TER_HAS_WATER || r >= waterLevel) {
    return vec3<f32>(r, 0.0, r);
  }
  let sw = suppressWaterAtCorner(originS, originU, stepM, gx, gy, waterLevel, suppressBefore);
  return resolveWaterSample(r, waterLevel, sw);
}

// Fast 1-tap lookup at exact grid vertices, branchless 4-tap bilinear during CDLOD morphs.
// Evaluates suppression at each source grid corner before interpolation so morphed edges match.
// Returns (surfaceHeightM, waterMask in [0, 1], rawHeightM).
fn sampleHeight(
  gx: f32,
  gy: f32,
  layer: u32,
  waterLevel: f32,
  originS: f32,
  originU: f32,
  stepM: f32,
  suppressBefore: f32,
) -> vec3<f32> {
  let cx = clamp(gx, 1.0, 65.0);
  let cy = clamp(gy, 1.0, 65.0);
  let ix = i32(floor(cx));
  let iy = i32(floor(cy));
  let l = i32(layer);
  if (cx == f32(ix) && cy == f32(iy)) {
    let r = textureLoad(heightTex, vec2<i32>(ix, iy), l, 0).r;
    return resolveWaterCorner(r, waterLevel, originS, originU, stepM, ix - 1, iy - 1, suppressBefore);
  }
  let ix0 = min(ix, 64);
  let iy0 = min(iy, 64);
  let bx = cx - f32(ix0);
  let by = cy - f32(iy0);
  let gx0 = ix0 - 1;
  let gy0 = iy0 - 1;
  let s00 = resolveWaterCorner(
    textureLoad(heightTex, vec2<i32>(ix0, iy0), l, 0).r,
    waterLevel,
    originS,
    originU,
    stepM,
    gx0,
    gy0,
    suppressBefore,
  );
  // 1D grid-edge morphs slide strictly along s or u; skip unused off-axis texel loads (#6263).
  if (by == 0.0) {
    let s10 = resolveWaterCorner(
      textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0), l, 0).r,
      waterLevel,
      originS,
      originU,
      stepM,
      gx0 + 1,
      gy0,
      suppressBefore,
    );
    return mix(s00, s10, bx);
  }
  if (bx == 0.0) {
    let s01 = resolveWaterCorner(
      textureLoad(heightTex, vec2<i32>(ix0, iy0 + 1), l, 0).r,
      waterLevel,
      originS,
      originU,
      stepM,
      gx0,
      gy0 + 1,
      suppressBefore,
    );
    return mix(s00, s01, by);
  }
  let s10 = resolveWaterCorner(
    textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0), l, 0).r,
    waterLevel,
    originS,
    originU,
    stepM,
    gx0 + 1,
    gy0,
    suppressBefore,
  );
  let s01 = resolveWaterCorner(
    textureLoad(heightTex, vec2<i32>(ix0, iy0 + 1), l, 0).r,
    waterLevel,
    originS,
    originU,
    stepM,
    gx0,
    gy0 + 1,
    suppressBefore,
  );
  let s11 = resolveWaterCorner(
    textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0 + 1), l, 0).r,
    waterLevel,
    originS,
    originU,
    stepM,
    gx0 + 1,
    gy0 + 1,
    suppressBefore,
  );
  return mix(mix(s00, s10, bx), mix(s01, s11, bx), by);
}

// Evaluates surface height and water mask on the stride-2 33x33 coarse triangle mesh
// (diagonal (0,0)->(1,1)) with per-coarse-corner water suppression so morph targets at
// fine/coarse LOD boundaries match the adjacent coarse triangle edges across the fade band.
fn sampleCoarseHeight(
  uv: vec2<f32>,
  layer: u32,
  waterLevel: f32,
  originS: f32,
  originU: f32,
  stepM: f32,
  suppressBefore: f32,
) -> vec3<f32> {
  let pg = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * 64.0;
  let cx = min(i32(floor(pg.x * 0.5)) * 2, 62);
  let cy = min(i32(floor(pg.y * 0.5)) * 2, 62);
  let u = (pg.x - f32(cx)) * 0.5;
  let v = (pg.y - f32(cy)) * 0.5;
  let ix = cx + 1;
  let iy = cy + 1;
  let l = i32(layer);
  let s00 = resolveWaterCorner(
    textureLoad(heightTex, vec2<i32>(ix, iy), l, 0).r,
    waterLevel,
    originS,
    originU,
    stepM,
    cx,
    cy,
    suppressBefore,
  );
  if (u == 0.0 && v == 0.0) {
    return s00;
  }
  if (v == 0.0) {
    let s10 = resolveWaterCorner(
      textureLoad(heightTex, vec2<i32>(ix + 2, iy), l, 0).r,
      waterLevel,
      originS,
      originU,
      stepM,
      cx + 2,
      cy,
      suppressBefore,
    );
    return mix(s00, s10, u);
  }
  if (u == 0.0) {
    let s01 = resolveWaterCorner(
      textureLoad(heightTex, vec2<i32>(ix, iy + 2), l, 0).r,
      waterLevel,
      originS,
      originU,
      stepM,
      cx,
      cy + 2,
      suppressBefore,
    );
    return mix(s00, s01, v);
  }
  let s11 = resolveWaterCorner(
    textureLoad(heightTex, vec2<i32>(ix + 2, iy + 2), l, 0).r,
    waterLevel,
    originS,
    originU,
    stepM,
    cx + 2,
    cy + 2,
    suppressBefore,
  );
  if (u >= v) {
    let s10 = resolveWaterCorner(
      textureLoad(heightTex, vec2<i32>(ix + 2, iy), l, 0).r,
      waterLevel,
      originS,
      originU,
      stepM,
      cx + 2,
      cy,
      suppressBefore,
    );
    return s00 + u * (s10 - s00) + v * (s11 - s10);
  }
  let s01 = resolveWaterCorner(
    textureLoad(heightTex, vec2<i32>(ix, iy + 2), l, 0).r,
    waterLevel,
    originS,
    originU,
    stepM,
    cx,
    cy + 2,
    suppressBefore,
  );
  return s00 + v * (s01 - s00) + u * (s11 - s01);
}

// Evaluates surface height and water mask on the stride-4 17x17 far-coarse triangle mesh
// (diagonal (0,0)->(1,1)) with compile-time stride constants.
fn sampleFarCoarseHeight(
  uv: vec2<f32>,
  layer: u32,
  waterLevel: f32,
  originS: f32,
  originU: f32,
  stepM: f32,
  suppressBefore: f32,
) -> vec3<f32> {
  let pg = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * 64.0;
  let cx = min(i32(floor(pg.x * 0.25)) * 4, 60);
  let cy = min(i32(floor(pg.y * 0.25)) * 4, 60);
  let u = (pg.x - f32(cx)) * 0.25;
  let v = (pg.y - f32(cy)) * 0.25;
  let ix = cx + 1;
  let iy = cy + 1;
  let l = i32(layer);
  let s00 = resolveWaterCorner(
    textureLoad(heightTex, vec2<i32>(ix, iy), l, 0).r,
    waterLevel,
    originS,
    originU,
    stepM,
    cx,
    cy,
    suppressBefore,
  );
  if (u == 0.0 && v == 0.0) {
    return s00;
  }
  if (v == 0.0) {
    let s10 = resolveWaterCorner(
      textureLoad(heightTex, vec2<i32>(ix + 4, iy), l, 0).r,
      waterLevel,
      originS,
      originU,
      stepM,
      cx + 4,
      cy,
      suppressBefore,
    );
    return mix(s00, s10, u);
  }
  if (u == 0.0) {
    let s01 = resolveWaterCorner(
      textureLoad(heightTex, vec2<i32>(ix, iy + 4), l, 0).r,
      waterLevel,
      originS,
      originU,
      stepM,
      cx,
      cy + 4,
      suppressBefore,
    );
    return mix(s00, s01, v);
  }
  let s11 = resolveWaterCorner(
    textureLoad(heightTex, vec2<i32>(ix + 4, iy + 4), l, 0).r,
    waterLevel,
    originS,
    originU,
    stepM,
    cx + 4,
    cy + 4,
    suppressBefore,
  );
  if (u >= v) {
    let s10 = resolveWaterCorner(
      textureLoad(heightTex, vec2<i32>(ix + 4, iy), l, 0).r,
      waterLevel,
      originS,
      originU,
      stepM,
      cx + 4,
      cy,
      suppressBefore,
    );
    return s00 + u * (s10 - s00) + v * (s11 - s10);
  }
  let s01 = resolveWaterCorner(
    textureLoad(heightTex, vec2<i32>(ix, iy + 4), l, 0).r,
    waterLevel,
    originS,
    originU,
    stepM,
    cx,
    cy + 4,
    suppressBefore,
  );
  return s00 + v * (s01 - s00) + u * (s11 - s01);
}

const MAT_UV_MIN: f32 = 0.5 / 65.0;
const MAT_UV_MAX: f32 = 64.5 / 65.0;

// Derives exact 65x65 parent material/slope texel UV from child `matUv` + `packedParent` quadrant
// bits when `hasParent` is set (`residentLevel == selectedLevel`, so `uvOff == 0`, `uvScale == 1`),
// eliminating the `@location(2) parentUv` varying and unconditional parent UV derivatives (#4722).
fn terrainParentMatUv(matUv: vec2<f32>, packedParent: u32) -> vec2<f32> {
  let subS = f32(packedParent & 1u);
  let subU = f32((packedParent >> 1u) & 1u);
  return matUv * 0.5 + vec2<f32>(subS * 32.0 + 0.25, subU * 32.0 + 0.25) * (1.0 / 65.0);
}

fn isWaterMaterialSample(c: vec4<f32>) -> bool {
  let drgb = c.rgb - terrain.waterMaterial.rgb;
  return dot(drgb, drgb) < 0.0036 &&
    abs(c.a - terrain.waterMaterial.a) < 0.10;
}

// Re-samples the 4 bilinear materialTex corners replacing waterMaterial corners with seabedMaterial
// so suppressed shorelines never leak a dark-blue bilinear staircase outline onto dry beaches (#792).
fn sampleMatSuppressed(uv: vec2<f32>, layer: u32, suppressFrac: f32) -> vec4<f32> {
  let p = clamp(uv * 65.0 - vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(64.0));
  let i0 = vec2<i32>(floor(p));
  let i1 = min(i0 + vec2<i32>(1), vec2<i32>(64));
  let f = p - vec2<f32>(i0);
  let l = i32(layer);
  var c00 = textureLoad(materialTex, vec2<i32>(i0.x, i0.y), l, 0);
  var c10 = textureLoad(materialTex, vec2<i32>(i1.x, i0.y), l, 0);
  var c01 = textureLoad(materialTex, vec2<i32>(i0.x, i1.y), l, 0);
  var c11 = textureLoad(materialTex, vec2<i32>(i1.x, i1.y), l, 0);
  if (isWaterMaterialSample(c00)) { c00 = mix(c00, terrain.seabedMaterial, suppressFrac); }
  if (isWaterMaterialSample(c10)) { c10 = mix(c10, terrain.seabedMaterial, suppressFrac); }
  if (isWaterMaterialSample(c01)) { c01 = mix(c01, terrain.seabedMaterial, suppressFrac); }
  if (isWaterMaterialSample(c11)) { c11 = mix(c11, terrain.seabedMaterial, suppressFrac); }
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}

// Anisotropic footprint-filtered material sample on the 65x65 rgba8unorm-srgb array, smoothing
// grazing horizon transitions without bleeding across tile boundaries or pulling water onto land.
fn sampleMatFootprint(
  uv: vec2<f32>,
  dx: vec2<f32>,
  dy: vec2<f32>,
  layer: u32,
  excludeWater: bool,
) -> vec4<f32> {
  let c0 = textureSampleLevel(materialTex, linearSampler, uv, i32(layer), 0.0);
  let dxSq = dot(dx, dx);
  let dySq = dot(dy, dy);
  let fSq = max(dxSq, dySq);
  const FOOTPRINT_MIN_SQ: f32 = (0.85 / 65.0) * (0.85 / 65.0);
  if (fSq <= FOOTPRINT_MIN_SQ) {
    return c0;
  }
  let footprint = sqrt(fSq) * 65.0;
  let maxSpan = vec2<f32>(2.0 / 65.0);
  let minUv = vec2<f32>(MAT_UV_MIN);
  let maxUv = vec2<f32>(MAT_UV_MAX);
  // Limit filter radius symmetrically by edge distance so shared borders stay bit-exact.
  let edgeMargin = min(uv - minUv, maxUv - uv);
  let bound = min(edgeMargin, maxSpan);
  let l = i32(layer);
  // Water-free fast path (compile-time active when `!TER_HAS_WATER`): weights sum identically to 1.0,
  // avoiding all 5 `isWaterMaterialSample` checks, `wSum` accumulation, and division (#4722).
  if (!excludeWater) {
    var filtered = c0 * 0.36;
    if (dxSq > FOOTPRINT_MIN_SQ) {
      let ox = clamp(dx * 0.5, -bound, bound);
      filtered +=
        textureSampleLevel(materialTex, linearSampler, uv - ox, l, 0.0) * 0.16 +
        textureSampleLevel(materialTex, linearSampler, uv + ox, l, 0.0) * 0.16;
    } else {
      filtered += c0 * 0.32;
    }
    if (dySq > FOOTPRINT_MIN_SQ) {
      let oy = clamp(dy * 0.5, -bound, bound);
      filtered +=
        textureSampleLevel(materialTex, linearSampler, uv - oy, l, 0.0) * 0.16 +
        textureSampleLevel(materialTex, linearSampler, uv + oy, l, 0.0) * 0.16;
    } else {
      filtered += c0 * 0.32;
    }
    return mix(c0, filtered, smoothstep(0.85, 1.85, footprint));
  }
  let c0Water = isWaterMaterialSample(c0);
  var wSum = select(0.36, 0.0, c0Water);
  var acc = c0 * wSum;
  // Skip texture taps along screen axes whose footprint is already sub-texel.
  if (dxSq > FOOTPRINT_MIN_SQ) {
    let ox = clamp(dx * 0.5, -bound, bound);
    let c1 = textureSampleLevel(materialTex, linearSampler, uv - ox, l, 0.0);
    let c2 = textureSampleLevel(materialTex, linearSampler, uv + ox, l, 0.0);
    let w1 = select(0.16, 0.0, isWaterMaterialSample(c1));
    let w2 = select(0.16, 0.0, isWaterMaterialSample(c2));
    acc += c1 * w1 + c2 * w2;
    wSum += w1 + w2;
  } else {
    let wX = select(0.32, 0.0, c0Water);
    acc += c0 * wX;
    wSum += wX;
  }
  if (dySq > FOOTPRINT_MIN_SQ) {
    let oy = clamp(dy * 0.5, -bound, bound);
    let c3 = textureSampleLevel(materialTex, linearSampler, uv - oy, l, 0.0);
    let c4 = textureSampleLevel(materialTex, linearSampler, uv + oy, l, 0.0);
    let w3 = select(0.16, 0.0, isWaterMaterialSample(c3));
    let w4 = select(0.16, 0.0, isWaterMaterialSample(c4));
    acc += c3 * w3 + c4 * w4;
    wSum += w3 + w4;
  } else {
    let wY = select(0.32, 0.0, c0Water);
    acc += c0 * wY;
    wSum += wY;
  }
  if (wSum <= 1e-4) {
    return c0;
  }
  let filtered = select(acc / wSum, acc, wSum >= 0.999);
  if (c0Water) {
    return filtered;
  }
  return mix(c0, filtered, smoothstep(0.85, 1.85, footprint));
}

fn hash4i(i0: vec2<i32>, i1: vec2<i32>) -> vec4<f32> {
  let x4 = vec4<u32>(u32(i0.x), u32(i1.x), u32(i0.x), u32(i1.x));
  let y4 = vec4<u32>(u32(i0.y), u32(i0.y), u32(i1.y), u32(i1.y));
  var n = x4 * 374761393u + y4 * 668265263u;
  n = (n ^ (n >> vec4<u32>(13u))) * 1274126177u;
  n = n ^ (n >> vec4<u32>(16u));
  return vec4<f32>(n & vec4<u32>(0x00ffffffu)) * (1.0 / 16777216.0);
}

// Periodic C2 value noise returning (value in [0, 1], dVal/dx, dVal/dy) wrapped cleanly on periodMask.
fn periodicNoiseGrad(p: vec2<f32>, periodMask: i32) -> vec3<f32> {
  let fl = floor(p);
  let f = p - fl;
  let i0 = vec2<i32>(i32(fl.x) & periodMask, i32(fl.y) & periodMask);
  let i1 = vec2<i32>((i0.x + 1) & periodMask, (i0.y + 1) & periodMask);

  let h = hash4i(i0, i1);
  let f2 = f * f;
  let fm1 = f - 1.0;
  let u = f2 * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f2 * fm1 * fm1;

  let k1 = h.y - h.x;
  let k2 = h.z - h.x;
  let k3 = h.x - h.y - h.z + h.w;
  return vec3<f32>(
    h.x + k1 * u.x + k2 * u.y + k3 * u.x * u.y,
    (k1 + k3 * u.y) * du.x,
    (k2 + k3 * u.x) * du.y,
  );
}

struct RimFaceShading {
  albedo: vec3<f32>,
  roughness: f32,
  localN: vec3<f32>,
  ao: f32,
  emit: vec3<f32>,
};

fn rimFaceHash2(a: f32, b: f32) -> f32 {
  var h = bitcast<u32>(i32(floor(a))) * 0x9e3779b1u;
  h = (h ^ (bitcast<u32>(i32(floor(b))) * 0x85ebca77u)) * 0xc2b2ae3du;
  h = h ^ (h >> 15u);
  h = h * 0x2c1b3c6du;
  h = h ^ (h >> 12u);
  return f32(h >> 8u) * (1.0 / 16777216.0);
}

fn rimFaceBandAA(coord: f32, period: f32, bandW: f32, fw: f32) -> f32 {
  let rel = abs(coord - period * floor(coord / period + 0.5));
  let halfW = 0.5 * bandW;
  let edge = max(fw * 1.15, 0.08);
  let cov = 1.0 - smoothstep(halfW - edge, halfW + edge, rel);
  let fade = 1.0 - smoothstep(period * 0.25, period * 0.70, fw);
  return mix(bandW / period, cov, fade);
}

fn rimFaceBevelSlope(coord: f32, period: f32, topHalfW: f32, bevelW: f32, fw: f32) -> vec2<f32> {
  let rel = coord - period * floor(coord / period + 0.5);
  let a = abs(rel);
  let fade = 1.0 - smoothstep(period * 0.22, period * 0.62, fw);
  let outer = topHalfW + bevelW;
  let fwSafe = max(fw * 0.9, 0.08);
  let mask = (1.0 - smoothstep(outer - fwSafe, outer + fwSafe, a)) * fade;
  let onBevel = smoothstep(topHalfW - fwSafe, topHalfW + fwSafe, a) * mask;
  let slope = select(-1.0, 1.0, rel >= 0.0) * onBevel;
  return vec2<f32>(mask, slope);
}

// Multi-scale linear-PBR rim-edge retaining cliff + megastructure foundation wall (#5487).
// Runs strictly on pixels belonging to the vertical rim-boundary skirt (abs(rimState.x) > 1e-4).
fn evalTerrainRimFace(
  sWorld: f32,
  elevM: f32,
  crestM: f32,
  slabDepthM: f32,
  rimSign: f32,
  fwS: f32,
  fwH: f32,
  topAlbedo: vec3<f32>,
) -> RimFaceShading {
  let depthBelowCrest = max(crestM - elevM, 0.0);
  let slabD = max(slabDepthM, 120.0);

  // Bedrock cliff thickness adapts to mountain height above datum: thick (~300 m) under tall
  // alpine rim spill mountains, tapering cleanly down to 0 on low coastal rims.
  let strataWarp = (periodicNoiseGrad(vec2<f32>(sWorld * 0.004, elevM * 0.002), 255).x - 0.5) * 48.0;
  let bedrockThickM = clamp((crestM - 24.0) * 0.42, 0.0, 320.0);
  let collarCenterM = max(48.0, crestM - bedrockThickM) + strataWarp * 0.35;
  let bedrockMask = smoothstep(collarCenterM - 22.0, collarCenterM + 34.0, elevM) * smoothstep(28.0, 90.0, crestM);

  // --- Zone 1: Stratified retaining bedrock cliff + alpine snow cornice lip ---
  let strataNoise = periodicNoiseGrad(vec2<f32>(sWorld * 0.015625, (elevM + strataWarp) * 0.0625), 511);
  let rockMicro = periodicNoiseGrad(vec2<f32>(sWorld * 0.0625, elevM * 0.125), 1023);
  let band1 = 0.5 + 0.5 * sin((elevM + strataWarp) * 0.16 + strataNoise.x * 2.4);
  let band2 = 0.5 + 0.5 * sin((elevM + strataWarp * 0.6) * 0.42 - rockMicro.x * 1.8);
  let strataMix = clamp(band1 * 0.62 + band2 * 0.38, 0.0, 1.0);
  var rockCol = mix(vec3<f32>(0.11, 0.115, 0.13), vec3<f32>(0.28, 0.26, 0.235), strataMix);
  let crevice = smoothstep(0.68, 0.92, rockMicro.x);
  rockCol *= 1.0 - crevice * 0.48;

  // Soft snow/frost cornice lip right below high snowy terrain crests so terrain never looks sliced.
  let snowCrest = smoothstep(320.0, 520.0, crestM) * (1.0 - smoothstep(4.0, 28.0 + strataNoise.x * 20.0, depthBelowCrest));
  let snowFrostStreak = smoothstep(360.0, 620.0, crestM) * smoothstep(0.58, 0.86, strataNoise.x) * (1.0 - smoothstep(20.0, 160.0, depthBelowCrest)) * 0.45;
  let lipCol = mix(vec3<f32>(0.64, 0.68, 0.75), max(topAlbedo, vec3<f32>(0.50)), 0.50);
  rockCol = mix(rockCol, lipCol, clamp(snowCrest + snowFrostStreak, 0.0, 0.92));

  let rockNormal = normalize(vec3<f32>(
    (strataNoise.y * 0.52 + rockMicro.y * 0.34),
    rimSign,
    (strataNoise.z * 0.62 + (band2 - 0.5) * 0.38),
  ));

  // --- Zone 2 & 3: Monumental weathered megastructure alloy wall with buttresses & galleries ---
  let pier = rimFaceBevelSlope(sWorld, 256.0, 13.0, 9.0, fwS);
  let rib = rimFaceBevelSlope(sWorld, 64.0, 2.6, 2.0, fwS);
  let vSeam = rimFaceBandAA(sWorld, 32.0, 0.70, fwS);
  let hGallery = rimFaceBevelSlope(elevM + 24.0, 96.0, 7.0, 5.5, fwH);
  let hSeam = rimFaceBandAA(elevM, 24.0, 0.55, fwH);

  let rowIdx = floor(elevM / 24.0);
  let colIdx = floor((sWorld + (rowIdx - 2.0 * floor(rowIdx * 0.5)) * 16.0) / 32.0);
  let cellFade = 1.0 - smoothstep(12.0, 48.0, max(fwS, fwH));
  let pHash = rimFaceHash2(colIdx, rowIdx);
  let panelTone = mix(1.0, 0.78 + 0.44 * pHash, cellFade);
  let weatheredPatch = select(0.0, 1.0, pHash > 0.82) * cellFade;

  var hullCol = vec3<f32>(0.18, 0.195, 0.218) * panelTone;
  hullCol = mix(hullCol, vec3<f32>(0.27, 0.25, 0.225), weatheredPatch * 0.65);
  let pierMask = pier.x;
  let ribMask = rib.x * (1.0 - pierMask * 0.8);
  hullCol = mix(hullCol, vec3<f32>(0.275, 0.29, 0.315), pierMask * 0.78);
  hullCol = mix(hullCol, vec3<f32>(0.23, 0.245, 0.268), ribMask * 0.55);
  var hullRough = mix(mix(0.46, 0.64, pHash * cellFade), 0.34, max(pierMask * 0.75, ribMask * 0.45));

  // Chamfered retaining coping collar locking the bedrock cliff onto the megastructure wall.
  let collarDist = abs(elevM - collarCenterM);
  let collarBand = (1.0 - smoothstep(14.0, 26.0, collarDist)) * smoothstep(28.0, 90.0, crestM);
  let collarBevel = clamp((elevM - collarCenterM) / 14.0, -1.0, 1.0) * collarBand;
  hullCol = mix(hullCol, vec3<f32>(0.31, 0.325, 0.35), collarBand * 0.85);
  hullRough = mix(hullRough, 0.34, collarBand * 0.8);

  let sTilt = pier.y * 0.65 + rib.y * 0.36 * (1.0 - pierMask);
  let hTilt = hGallery.y * 0.50 * (1.0 - pierMask * 0.55) + collarBevel * 0.62;
  let hullNormal = normalize(vec3<f32>(sTilt, rimSign, hTilt));

  let galleryTrough = hGallery.x * (1.0 - pierMask * 0.75);
  let pierEdgeCrevice =
    rimFaceBandAA(sWorld - 24.0, 256.0, 5.0, fwS) + rimFaceBandAA(sWorld + 24.0, 256.0, 5.0, fwS);
  var hullAo =
    (1.0 - max(vSeam * 0.42, hSeam * 0.44)) *
    (1.0 - galleryTrough * 0.64) *
    (1.0 - clamp(pierEdgeCrevice, 0.0, 1.0) * 0.38);
  // Shadow directly under the bedrock-to-megastructure coping collar.
  let underCollarShadow = smoothstep(collarCenterM - 48.0, collarCenterM - 16.0, elevM) * (1.0 - smoothstep(collarCenterM - 16.0, collarCenterM - 4.0, elevM)) * smoothstep(28.0, 90.0, crestM);
  hullAo *= 1.0 - underCollarShadow * 0.52;

  // Sparse recessed maintenance gallery warm light slits between 256 m buttresses.
  let bayMask = (1.0 - pierMask) * smoothstep(0.30, 0.82, galleryTrough) * (1.0 - bedrockMask);
  let slit = rimFaceBandAA(sWorld + 128.0, 256.0, 18.0, fwS) * rimFaceBandAA(elevM + 24.0, 96.0, 2.8, fwH);
  let bayHash = rimFaceHash2(floor((sWorld + 128.0) / 256.0), floor((elevM + 24.0) / 96.0));
  let litBay = select(0.0, 1.0, bayHash > 0.54);
  let slitFade = 1.0 - smoothstep(24.0, 120.0, max(fwS, fwH));
  let emit = vec3<f32>(1.05, 0.60, 0.24) * (bayMask * slit * litBay * slitFade * 0.42);

  // Progressive darkened keel transition near the bottom of the foundation slab.
  let keelFrac = clamp(-elevM / slabD, 0.0, 1.0);
  let keelAo = 1.0 - smoothstep(0.65, 1.0, keelFrac) * 0.56;

  // Combine bedrock strata (upper) and megastructure hull (lower).
  let rockAo = 1.0 - crevice * 0.28;
  var out: RimFaceShading;
  out.albedo = mix(hullCol, rockCol, bedrockMask * (1.0 - collarBand));
  out.roughness = mix(hullRough, mix(0.88, 0.46, snowCrest), bedrockMask * (1.0 - collarBand));
  out.localN = normalize(mix(hullNormal, rockNormal, bedrockMask * (1.0 - collarBand)));
  out.ao = mix(hullAo, rockAo, bedrockMask * (1.0 - collarBand)) * keelAo;
  out.emit = emit;
  return out;
}

fn computeTerrainVert(in: VIn, instIdx: u32) -> VOut {
  let tile = tiles[instIdx];
  let tileOriginS = tile.originAndEdge.x;
  let tileOriginU = tile.originAndEdge.y;
  let edgeM = tile.originAndEdge.z;
  let skirtDepthM = tile.originAndEdge.w;
  let uvOff = tile.atlasUvAndStep.xy;
  let uvScale = tile.atlasUvAndStep.z;
  let morphStart = tile.morphParams.x;
  let morphEnd = tile.morphParams.y;
  let refH = tile.morphParams.z;
  let layer = tile.tileInfo.x;

  let invQuads = 1.0 / 64.0;
  let rawNorm = in.gridPos.xy * invQuads;
  let camH = frame.cameraRing.z;

  // Unmorphed reference distance to camera (matches select.ts Euclidean distance to h = refH).
  let rawDs = (tileOriginS + rawNorm.x * edgeM) - frame.originToCamera.x;
  let rawDu = (tileOriginU + rawNorm.y * edgeM) - frame.originToCamera.y;
  let morphDist = length(vec3<f32>(rawDs, rawDu, refH - camH));
  let morph = clamp((morphDist - morphStart) / max(1e-4, morphEnd - morphStart), 0.0, 1.0);

  // CDLOD morph: odd grid coordinates (stride 1), 4k+2 (stride 2 coarse), or 8k+4 (stride 4 farCoarse)
  // slide smoothly toward the parent level's coarser grid coordinates.
  let packedParent = tile.tileInfo.w;
  let isFarCoarse = (packedParent & 0x04000000u) != 0u;
  let isCoarse = isFarCoarse || (packedParent & 0x40000000u) != 0u;
  let meshStep = select(select(1, 2, isCoarse), 4, isFarCoarse);
  let invPeriod = select(select(0.5, 0.25, isCoarse), 0.125, isFarCoarse);
  let period = select(select(2.0, 4.0, isCoarse), 8.0, isFarCoarse);
  let fracPart = fract(in.gridPos.xy * invPeriod) * period;
  let morphedGrid = in.gridPos.xy - fracPart * morph;
  let morphedNorm = morphedGrid * invQuads;

  let ds = (tileOriginS + morphedNorm.x * edgeM) - frame.originToCamera.x;
  let duUnclamped = (tileOriginU + morphedNorm.y * edgeM) - frame.originToCamera.y;

  // Clamp camera-relative du directly against float64-computed rim limits (no absolute u in f32).
  let du = clamp(duUnclamped, terrain.world.x, terrain.world.y);
  let sampleNormU = clamp(morphedNorm.y + (du - duUnclamped) / max(1.0, edgeM), 0.0, 1.0);

  // Sample surface height and water-vertex mask from 67x67 r32float.
  // Suppression is evaluated at each source tile's grid corner so fine/coarse LOD transitions
  // agree verbatim across [suppressBefore, suppressBefore * 1.15].
  let waterLevel = terrain.world.w;
  let suppressBefore = terrain.detail.y;
  let invUvScale = 1.0 / uvScale;
  let resOriginS = tileOriginS - (uvOff.x * invUvScale) * edgeM;
  let resOriginU = tileOriginU - (uvOff.y * invUvScale) * edgeM;
  let resStepM = (edgeM * invUvScale) * invQuads;
  let atlasUv = uvOff + vec2<f32>(morphedNorm.x, sampleNormU) * uvScale;
  var surface: vec3<f32>;
  if ((packedParent & 0x02000000u) != 0u && (!isFarCoarse || uvScale < 0.999)) {
    surface = sampleFarCoarseHeight(
      atlasUv,
      layer,
      waterLevel,
      resOriginS,
      resOriginU,
      resStepM,
      suppressBefore,
    );
  } else if ((packedParent & 0x10000000u) != 0u && !isCoarse) {
    surface = sampleCoarseHeight(
      atlasUv,
      layer,
      waterLevel,
      resOriginS,
      resOriginU,
      resStepM,
      suppressBefore,
    );
  } else {
    surface = sampleHeight(
      atlasUv.x * 64.0 + 1.0,
      atlasUv.y * 64.0 + 1.0,
      layer,
      waterLevel,
      resOriginS,
      resOriginU,
      resStepM,
      suppressBefore,
    );
  }

  // Blend height and water mask smoothly toward the resident parent tile during CDLOD morph
  // so omitted fine octaves never pop at L / L+1 boundaries.
  if (morph > 0.002 && (packedParent & 0x80000000u) != 0u) {
    let subS = f32(packedParent & 1u);
    let subU = f32((packedParent >> 1u) & 1u);
    let parentUv = vec2<f32>(subS * 0.5, subU * 0.5) + vec2<f32>(morphedNorm.x, sampleNormU) * 0.5;
    let parentLayer = (packedParent >> 2u) & 0x007fffffu;
    let parentOriginS = tileOriginS - subS * edgeM;
    let parentOriginU = tileOriginU - subU * edgeM;
    let parentStepM = (edgeM * 2.0) * invQuads;
    var parentSurface: vec3<f32>;
    if ((packedParent & 0x08000000u) != 0u) {
      parentSurface = sampleFarCoarseHeight(
        parentUv,
        parentLayer,
        waterLevel,
        parentOriginS,
        parentOriginU,
        parentStepM,
        suppressBefore,
      );
    } else if ((packedParent & 0x20000000u) != 0u) {
      parentSurface = sampleCoarseHeight(
        parentUv,
        parentLayer,
        waterLevel,
        parentOriginS,
        parentOriginU,
        parentStepM,
        suppressBefore,
      );
    } else {
      parentSurface = sampleHeight(
        parentUv.x * 64.0 + 1.0,
        parentUv.y * 64.0 + 1.0,
        parentLayer,
        waterLevel,
        parentOriginS,
        parentOriginU,
        parentStepM,
        suppressBefore,
      );
    }
    // Keep a dry child's unclamped signed height above sea level when morphing toward a water parent.
    if (surface.y <= 0.0 && parentSurface.y > 0.0) {
      parentSurface.z = max(parentSurface.z, waterLevel);
    }
    surface = mix(surface, parentSurface, morph);
  }
  var effectiveSuppress: f32 = 0.0;
  if (TER_HAS_WATER && TER_HAS_SUPPRESS) {
    let sw = suppressWaterStateAt(ds, du, waterLevel - camH, suppressBefore);
    effectiveSuppress = sw.x * (1.0 - sw.y);
  }

  let h = surface.x;

  // Edge skirt hangs outward (-h) to cover any residual height step between LOD levels.
  // On true rim-boundary edges (|u| == widthM/2), extend the outer skirt solidly down to the
  // megastructure foundation keel (-rimSlabDepthM) so elevated terrain never exposes hollow space (#5487).
  let rimSlabDepthM = clamp(frame.ring.y * 0.0025, 220.0, 1400.0);
  let isNorthRimSkirt = in.gridPos.z > 0.5 && in.gridPos.y >= 63.5 && duUnclamped >= terrain.world.y - 0.5;
  let isSouthRimSkirt = in.gridPos.z > 0.5 && in.gridPos.y <= 0.5 && duUnclamped <= terrain.world.x + 0.5;
  let isRimSkirt = isNorthRimSkirt || isSouthRimSkirt;
  let rimBottomH = min(h - skirtDepthM, -rimSlabDepthM);
  let finalH = select(h - in.gridPos.z * skirtDepthM, rimBottomH, isRimSkirt);
  let rimFaceSign = select(0.0, select(-1.0, 1.0, isNorthRimSkirt), isRimSkirt);

  // Exact cancellation-free inner-cylinder placement in camera-relative coordinates:
  //   X = (R - h) * sin(theta) = ds * sinc(theta) - h * sin(theta)
  //   Y = du
  //   Z = (R - camH) - (R - h) * cos(theta)
  //     = (h - camH) + ds * sinc(theta/2) * sin(theta/2) - 2 * h * sin^2(theta/2)
  let R = max(1000.0, frame.ring.x);
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;

  let camRelPos = vec3<f32>(
    ds * s1 - finalH * sinTheta,
    du,
    (finalH - camH) + ds * (s2 * sinHalf) - 2.0 * finalH * (sinHalf * sinHalf),
  );

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.atlasUv = atlasUv;
  out.detailCoord =
    vec2<f32>(tile.atlasUvAndStep.w, tile.morphParams.w) + vec2<f32>(morphedNorm.x, sampleNormU) * edgeM;
  out.cylAndMorph = vec4<f32>(cosTheta, sinTheta, morph, effectiveSuppress);
  let sBandCoord = select(0.0, frame.cameraRing.w * terrain.detail.z + ds * terrain.detail.w, TER_HAS_WINDOW_CUTOUT);
  out.waterState = vec4<f32>(h - waterLevel, surface.y, surface.z - waterLevel, sBandCoord);
  out.layerInfo = vec2<u32>(layer, packedParent);
  out.digSU = vec2<f32>(ds, du);
  out.rimState = vec3<f32>(rimFaceSign, finalH, h);
  return out;
}

@vertex
fn vs(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  return computeTerrainVert(in, instIdx);
}

// Fast 4-tap GPU cubic B-spline slope filter on 65x65 rg16float slopeTex (C1/C2 continuous interior,
// pinned cleanly to exact hardware bilinear along the 1-texel outer tile rim for 0.0 border seam).
fn sampleSlopeSmoothC1(uv: vec2<f32>, layer: u32, distM: f32, shoreWater: f32) -> vec2<f32> {
  let l = i32(layer);
  if (!TER_HAS_SMOOTH_SLOPE) {
    return textureSampleLevel(slopeTex, linearSampler, uv, l, 0.0).rg;
  }
  let smoothW =
    clamp((distM - 18.0) * (1.0 / 48.0), 0.0, 1.0) *
    (1.0 - smoothstep(1400.0, 2600.0, distM)) *
    (1.0 - shoreWater);
  if (smoothW <= 0.01) {
    return textureSampleLevel(slopeTex, linearSampler, uv, l, 0.0).rg;
  }
  let p = uv * 65.0 - vec2<f32>(0.5);
  let edgePin = clamp(min(min(p.x, p.y), min(64.0 - p.x, 64.0 - p.y)), 0.0, 1.0);
  if (edgePin <= 0.01) {
    return textureSampleLevel(slopeTex, linearSampler, uv, l, 0.0).rg;
  }
  let ip = floor(p);
  let f = p - ip;
  let om = vec2<f32>(1.0) - f;
  let f2 = f * f;
  let om2 = om * om;
  let w0 = om2 * om * (1.0 / 6.0);
  let w1 = vec2<f32>(2.0 / 3.0) - f2 * (vec2<f32>(1.0) - f * 0.5);
  let w2 = vec2<f32>(2.0 / 3.0) - om2 * (vec2<f32>(1.0) - om * 0.5);
  let w3 = f2 * f * (1.0 / 6.0);
  let g0 = w0 + w1;
  let g1 = w2 + w3;
  let inv65 = 1.0 / 65.0;
  let minUv = vec2<f32>(MAT_UV_MIN);
  let maxUv = vec2<f32>(MAT_UV_MAX);
  let t0 = clamp((ip - vec2<f32>(0.5) + w1 / max(g0, vec2<f32>(1e-5))) * inv65, minUv, maxUv);
  let t1 = clamp((ip + vec2<f32>(1.5) + w3 / max(g1, vec2<f32>(1e-5))) * inv65, minUv, maxUv);
  let s00 = textureSampleLevel(slopeTex, linearSampler, vec2<f32>(t0.x, t0.y), l, 0.0).rg;
  let s10 = textureSampleLevel(slopeTex, linearSampler, vec2<f32>(t1.x, t0.y), l, 0.0).rg;
  let s01 = textureSampleLevel(slopeTex, linearSampler, vec2<f32>(t0.x, t1.y), l, 0.0).rg;
  let s11 = textureSampleLevel(slopeTex, linearSampler, vec2<f32>(t1.x, t1.y), l, 0.0).rg;
  let cubicSlope = (s00 * g0.x + s10 * g1.x) * g0.y + (s01 * g0.x + s11 * g1.x) * g1.y;
  let k = smoothW * edgePin;
  if (k >= 0.99) {
    return cubicSlope;
  }
  let c0 = textureSampleLevel(slopeTex, linearSampler, uv, l, 0.0).rg;
  return mix(c0, cubicSlope, k);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Derivatives must run in uniform control flow before conditional filtering or morph blends.
  let minUv = vec2<f32>(MAT_UV_MIN);
  let maxUv = vec2<f32>(MAT_UV_MAX);
  let matUv = clamp((in.atlasUv * 64.0 + 0.5) * (1.0 / 65.0), minUv, maxUv);
  var uvDx: vec2<f32> = vec2<f32>(0.0);
  var uvDy: vec2<f32> = vec2<f32>(0.0);
  if (TER_HAS_MAT_FOOTPRINT) {
    uvDx = dpdx(matUv);
    uvDy = dpdy(matUv);
  }
  var rimFwS: f32 = 0.12;
  var rimFwH: f32 = 0.12;
  if (TER_HAS_RIM_FACE) {
    rimFwS = max(fwidth(in.detailCoord.x), 0.12);
    rimFwH = max(fwidth(in.rimState.y), 0.12);
  }
  var rawSignedFw: f32 = 0.04;
  if (TER_HAS_WATER) {
    rawSignedFw = max(fwidth(in.waterState.z), 0.04);
  }

  let layer = in.layerInfo.x;
  let packedParent = in.layerInfo.y;
  let morph = in.cylAndMorph.z;
  let waterClearanceM = in.waterState.x;
  let rawSignedH = select(waterClearanceM, in.waterState.z, TER_HAS_WATER);
  let excludeWater = TER_HAS_WATER && rawSignedH > 0.05;

  // Open water lies strictly flat at waterLevelM. Close-up (< 1.8 km) uses vertical clearance so
  // steep coastal cliffs stay dry rock right down to sea level; mid/high-altitude coastlines
  // (> 3.5 km, where quad footprints are wide) blend smoothly to the anti-aliased sub-quad
  // `rawSignedH = 0` contour so bays, coves, and islands never stair-step into 90-deg squares (#1055).
  // Dry buckets (`!TER_HAS_WATER`) dead-code eliminate all water mask, contour, and glint paths (#4722).
  let dist2 = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(dist2, 1e-8));
  let distM = dist2 * invDist;
  var suppressFrac: f32 = 0.0;
  var farContourBlend: f32 = 0.0;
  var shoreWater: f32 = 0.0;
  if (TER_HAS_WATER) {
    let waterMask = clamp(in.waterState.y, 0.0, 1.0);
    let farOceanBlend = max(smoothstep(1600.0, 3600.0, distM), terrain.ocean.y);
    suppressFrac = clamp(in.cylAndMorph.w, 0.0, 1.0) * (1.0 - farOceanBlend);
    let closeShoreWater = waterMask * (1.0 - smoothstep(0.01, 0.15, waterClearanceM));
    let contourWater = select(1.0 - smoothstep(-rawSignedFw, 0.0, rawSignedH), 1.0, waterMask >= 0.999) * (1.0 - suppressFrac);
    farContourBlend = max(smoothstep(1800.0, 3500.0, distM), terrain.ocean.y);
    shoreWater = mix(closeShoreWater, contourWater, farContourBlend);
  }

  var mat: vec4<f32>;
  var slope: vec2<f32>;
  if (TER_HAS_WATER && shoreWater >= 0.9999 && suppressFrac <= 0.0) {
    mat = terrain.waterMaterial;
    slope = vec2<f32>(0.0);
  } else {
    if (TER_HAS_MAT_FOOTPRINT) {
      mat = sampleMatFootprint(matUv, uvDx, uvDy, layer, excludeWater);
    } else {
      mat = textureSampleLevel(materialTex, linearSampler, matUv, i32(layer), 0.0);
    }
    slope = sampleSlopeSmoothC1(matUv, layer, distM, shoreWater);

    if (morph > 0.002 && (packedParent & 0x80000000u) != 0u) {
      let parentLayer = (packedParent >> 2u) & 0x007fffffu;
      let pMatUv = terrainParentMatUv(matUv, packedParent);
      // Parent tile is already 2x coarser in world space; a single hardware bilinear tap avoids
      // compiling a second 5-tap anisotropic footprint filter inside fs (#4722).
      let pMat = textureSampleLevel(materialTex, linearSampler, pMatUv, i32(parentLayer), 0.0);
      let pSlope = textureSampleLevel(slopeTex, linearSampler, pMatUv, i32(parentLayer), 0.0).rg;
      if (TER_HAS_WATER) {
        // Keep dry children from morphing into an all-water parent's colour/slope; waterState handles water.
        let pDiffRgb = pMat.rgb - terrain.waterMaterial.rgb;
        var pIsWater = 0.0;
        if (dot(pDiffRgb, pDiffRgb) < 0.0064) {
          pIsWater =
            (1.0 - smoothstep(0.01, 0.08, length(pDiffRgb))) *
            (1.0 - smoothstep(0.02, 0.12, abs(pMat.a - terrain.waterMaterial.a)));
        }
        mat = mix(mat, mix(pMat, mat, pIsWater), morph);
        slope = mix(slope, mix(pSlope, slope, pIsWater), morph);
      } else {
        mat = mix(mat, pMat, morph);
        slope = mix(slope, pSlope, morph);
      }
    }

    if (TER_HAS_WATER) {
      mat = mix(mat, terrain.waterMaterial, shoreWater);
      slope = slope * (1.0 - shoreWater);
    }
  }
  // Display coastal seabed fallback on suppressed water-tagged texels only after morph pIsWater
  // filtering so dry children morphing toward water parents retain their true land material.
  if (TER_HAS_WATER && TER_HAS_SUPPRESS) {
    if (suppressFrac > 0.0 && waterClearanceM < 12.0) {
      let wDiffRgb = mat.rgb - terrain.waterMaterial.rgb;
      if (dot(wDiffRgb, wDiffRgb) < 0.0064 || mat.a < 0.78) {
        let isWaterTexel =
          (1.0 - smoothstep(0.01, 0.08, length(wDiffRgb))) *
          (1.0 - smoothstep(0.02, 0.12, abs(mat.a - terrain.waterMaterial.a)));
        if (isWaterTexel > 0.99) {
          let seabedMix = suppressFrac * (1.0 - smoothstep(0.01, 0.15, waterClearanceM));
          mat = mix(mat, terrain.seabedMaterial, seabedMix);
        } else if (mat.a < 0.78) {
          var cleanMat = sampleMatSuppressed(matUv, layer, suppressFrac);
          if (morph > 0.002 && (packedParent & 0x80000000u) != 0u) {
            let parentLayer = (packedParent >> 2u) & 0x007fffffu;
            let pMatUv = terrainParentMatUv(matUv, packedParent);
            let cleanParent = sampleMatSuppressed(pMatUv, parentLayer, suppressFrac);
            cleanMat = mix(cleanMat, cleanParent, morph);
          }
          mat = cleanMat;
        } else if (isWaterTexel > 0.0) {
          let seabedMix = suppressFrac * isWaterTexel * (1.0 - smoothstep(0.01, 0.15, waterClearanceM));
          mat = mix(mat, terrain.seabedMaterial, seabedMix);
        }
      }
    }
  }

  var albedo: tv3 = tv3(mat.rgb);
  var roughness: tf = tf(mat.a);

  // Floating-origin-exact close-up procedural micro-detail scaled by quality tier (design 34):
  // high runs 3 bands + sand wind ripples; low runs 1 lightweight macro band; detail = 0 turns it off.
  let detailQuality = terrain.detail.x;
  if (TER_HAS_DETAIL) {
    var detailMaxD = 240.0;
    if (TER_LOW_QUALITY) {
      detailMaxD = 110.0;
    }
    if (detailQuality > 0.0 && distM < detailMaxD && shoreWater < 0.98) {
      let dryWeight = tf(1.0 - shoreWater);
      let macroFade = tf(1.0 - smoothstep(32.0, detailMaxD, distM)) * dryWeight;
      let nMacro = periodicNoiseGrad(in.detailCoord * 0.125, 511); // ~8 m surface rolls
      let isSand = smoothstep(tf(0.84), tf(0.90), roughness) * smoothstep(tf(0.02), tf(0.08), albedo.r - albedo.g);
      let nonSand = tf(1.0) - isSand;

      if (detailQuality > 0.75) {
        let rippleFade = tf(1.0 - smoothstep(14.0, 110.0, distM)) * dryWeight;
        let microFade = tf(1.0 - smoothstep(6.0, 48.0, distM)) * dryWeight;

        let nMid = periodicNoiseGrad(in.detailCoord * 0.03125, 127); // ~32 m macro dunes/clumps
        var nMicro = vec3<f32>(0.5, 0.0, 0.0);
        if (microFade > tf(0.001)) {
          nMicro = periodicNoiseGrad(in.detailCoord, 4095); // ~1 m fine grit
        }

        var rippleSlope: f32 = 0.0;
        var rippleTone: tf = tf(0.0);
        if (isSand > tf(0.001) && rippleFade > tf(0.001)) {
          let rippleArg =
            fract(in.detailCoord.x * 0.5 + in.detailCoord.y * 0.25) * 6.2831853 + (nMacro.x - 0.5) * 3.0;
          rippleSlope = cos(rippleArg) * (0.18 * f32(rippleFade) * f32(isSand));
          rippleTone = tf(sin(rippleArg)) * (tf(0.065) * rippleFade);
        }
        let sandSlope =
          vec2<f32>(rippleSlope, rippleSlope * 0.45) +
          nMacro.yz * (0.095 * f32(macroFade) * f32(isSand)) +
          nMid.yz * (0.055 * f32(macroFade) * f32(isSand));
        let sandTone =
          tf((nMid.x - 0.5) * 0.22) * macroFade +
          tf((nMacro.x - 0.5) * 0.16) * macroFade +
          tf((nMicro.x - 0.5) * 0.12) * microFade +
          rippleTone;

        let organicSlope =
          nMicro.yz * (0.11 * f32(microFade) * f32(nonSand)) +
          nMacro.yz * (0.06 * f32(macroFade) * f32(nonSand)) +
          nMid.yz * (0.03 * f32(macroFade) * f32(nonSand));
        let organicTint =
          (tf((nMid.x - 0.5) * 0.16) * macroFade +
            tf((nMacro.x - 0.5) * 0.18) * macroFade +
            tf((nMicro.x - 0.5) * 0.12) * microFade) *
          nonSand;

        slope += sandSlope + organicSlope;
        // Warm sunlit golden crests vs slightly cooler amber dune troughs keep sand tactile in open flats.
        albedo = albedo * (tf(1.0) + sandTone * isSand + organicTint) +
          tv3(0.022, 0.01, -0.018) * (sandTone * isSand);
        if (microFade > tf(0.001)) {
          roughness = clamp(roughness + tf((nMicro.x - 0.5) * 0.10) * microFade, tf(0.05), tf(0.98));
        }
      } else {
        let lowTone = tf((nMacro.x - 0.5) * 0.16) * macroFade;
        slope += nMacro.yz * (0.065 * f32(macroFade));
        albedo = albedo * (tf(1.0) + lowTone) + tv3(0.018, 0.008, -0.014) * (lowTone * isSand);
      }
    }
  }

  // Wet shoreline transition right above water level (1.5 m dampening & sleek roughness, #252).
  let landClearanceM = mix(waterClearanceM, rawSignedH, farContourBlend * (1.0 - suppressFrac));
  if (shoreWater < 0.999 && landClearanceM > -0.08 && landClearanceM < 1.5) {
    let wetShoreBand =
      tf(1.0 - shoreWater) *
      (tf(1.0) - smoothstep(tf(0.0), tf(1.5), tf(max(landClearanceM, 0.0)))) *
      smoothstep(tf(-0.08), tf(0.0), tf(landClearanceM)) *
      (tf(1.0) - smoothstep(tf(0.22), tf(0.48), tf(dot(slope, slope))));
    albedo *= mix(tf(1.0), tf(0.72), wetShoreBand);
    roughness = mix(roughness, tf(0.22), wetShoreBand * tf(0.85));
  }

  var cavityAo: tf = tf(1.0);
  let localN = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));
  let cosTheta = in.cylAndMorph.x;
  let sinTheta = in.cylAndMorph.y;
  var N = normalize(vec3<f32>(
    localN.x * cosTheta - localN.z * sinTheta,
    localN.y,
    localN.x * sinTheta + localN.z * cosTheta,
  ));

  // Option B O'Neill cylinder window-strip cutout: runs after all fragment derivatives (uniform-safe)
  // and keeps a 2.5% strip-width (0.0125 phase) structural retaining-wall lip along 0.0 / 0.5
  // matching `oneill.ts` (`0.015` border rib) so external solar mirrors & deep space shine through.
  // @terrain-tail-begin
  if (TER_HAS_WINDOW_CUTOUT && terrain.detail.z > 0.0) {
    let wPhase = fract(in.waterState.w);
    if (wPhase > 0.5125 && wPhase < 0.9875) {
      discard;
    }
  }
  if (TER_HAS_DIG_CUTOUT && isInDigCutout(in.digSU, in.rimState.z)) {
    discard;
  }

  var rimFaceAo: tf = tf(1.0);
  var rimFaceEmit: tv3 = tv3(0.0);
  if (TER_HAS_RIM_FACE && abs(in.rimState.x) > 0.0001) {
    let rimSign = select(-1.0, 1.0, in.rimState.x > 0.0);
    let rimSlabDepthM = clamp(frame.ring.y * 0.0025, 220.0, 1400.0);
    let rf = evalTerrainRimFace(
      in.detailCoord.x,
      in.rimState.y,
      in.rimState.z,
      rimSlabDepthM,
      rimSign,
      rimFwS,
      rimFwH,
      vec3<f32>(albedo),
    );
    albedo = tv3(rf.albedo);
    roughness = tf(rf.roughness);
    N = normalize(vec3<f32>(
      rf.localN.x * cosTheta - rf.localN.z * sinTheta,
      rf.localN.y,
      rf.localN.x * sinTheta + rf.localN.z * cosTheta,
    ));
    shoreWater = 0.0;
    rimFaceAo = tf(rf.ao);
    rimFaceEmit = tv3(rf.emit);
  }

  let L = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunVisH = tf(sunVis);
  let sunCol = tv3(frame.sunColor.rgb);
  let Nh = tv3(N);
  let Lh = tv3(L);

  let ndotlH = clamp(dot(Nh, Lh), tf(0.0), tf(1.0));
  let ndotl = f32(ndotlH);
  var spec = tv3(0.0);
  if (ndotl > 1e-4 && sunVis > 1e-4) {
    // Compute normalized view direction in f32 before casting to tv3 so large camRelPos (> 65504 m) never overflows f16.
    let V = -in.camRelPos * invDist;
    let Vh = tv3(V);
    let hvSum = Lh + Vh;
    let hvLen2 = dot(hvSum, hvSum);
    let Hh = select(Nh, hvSum * inverseSqrt(max(hvLen2, tf(1e-4))), hvLen2 > tf(1e-4));
    let ndoth = clamp(dot(Nh, Hh), tf(0.0), tf(1.0));
    var landSpec = tv3(0.0);
    if (shoreWater < 0.999 && ndoth > 1e-4) {
      if (!TER_LOW_QUALITY || distM < 2500.0) {
        // @terrain-land-spec-begin
        let r2Spec = f32(roughness * roughness);
        let a = clamp(mix(0.10, 0.28, r2Spec) + 0.04 * smoothstep(90.0, 1200.0, distM), 0.10, 0.55);
        let a2 = a * a;
        let ndh = f32(ndoth);
        let denom = ndh * ndh * (a2 - 1.0) + 1.0;
        let ndotvL = clamp(dot(Nh, Vh), tf(0.001), tf(1.0));
        let vdoth = clamp(dot(Vh, Hh), tf(0.0), tf(1.0));
        let omvh = tf(1.0) - vdoth;
        let omvh2 = omvh * omvh;
        // Roughness-attenuated grazing F90 avoids glossy sheen on matte dry turf/soil while preserving
        // full F0=0.04..1.0 Schlick Fresnel on smooth/wet terrain (roughness < 0.45).
        let f90L = mix(tf(1.0), tf(0.14), roughness * roughness);
        let fresnelL = tf(0.04) + (f90L - tf(0.04)) * (omvh2 * omvh2 * omvh);
        let roughSpecScale = mix(tf(1.0), tf(0.45), smoothstep(tf(0.45), tf(0.90), roughness));
        let kG = clamp(f32(roughness) * 0.35 + 0.12, 0.15, 0.48);
        let visDenom = max(mix(f32(ndotlH), 1.0, kG) * mix(f32(ndotvL), 1.0, kG), 0.08);
        // Single f32 reciprocal avoids denom^2 underflow in f16 and trims Metal 3 VGPR pressure.
        let ctTerm = min((a2 * 0.318309886) / (denom * denom * 4.0 * visDenom) * f32(fresnelL) * f32(ndotlH) * 0.95, 6.0);
        let farSpecCalm = tf(1.0 - smoothstep(180.0, 1200.0, distM) * 0.55);
        let lowSpecFade = select(tf(1.0), tf(1.0 - smoothstep(1600.0, 2500.0, distM)), TER_LOW_QUALITY);
        landSpec = sunCol * (tf(ctTerm) * roughSpecScale * farSpecCalm * lowSpecFade * sunVisH);
        // @terrain-land-spec-end
      }
    }
    spec = landSpec;

    // Anisotropic micro-ripple Fresnel star glint on M1 water (materialId == 0, #252).
    if (TER_HAS_WATER && shoreWater > 0.02) {
      var rippleFade = 0.0;
      if (TER_LOW_QUALITY) {
        if (distM < 1400.0) {
          rippleFade = 1.0 - smoothstep(200.0, 1400.0, distM);
        }
      } else {
        if (distM < 8000.0) {
          rippleFade = 1.0 - smoothstep(400.0, 8000.0, distM);
        }
      }
      var Nwh = Nh;
      if (rippleFade > 0.001) {
        let wave = periodicNoiseGrad(in.detailCoord * vec2<f32>(0.24, 0.62), 511);
        let waveLocalN = normalize(vec3<f32>(
          localN.x - wave.y * (0.065 * rippleFade),
          localN.y - wave.z * (0.095 * rippleFade),
          localN.z,
        ));
        Nwh = tv3(vec3<f32>(
          waveLocalN.x * cosTheta - waveLocalN.z * sinTheta,
          waveLocalN.y,
          waveLocalN.x * sinTheta + waveLocalN.z * cosTheta,
        ));
      }
      let ndotvW = clamp(dot(Nwh, Vh), tf(0.001), tf(1.0));
      let omv = tf(1.0) - ndotvW;
      let omv2 = omv * omv;
      let fresnel = tf(0.02) + tf(0.98) * (omv2 * omv2 * omv);
      let ndothW = clamp(f32(dot(Nwh, Hh)), 0.0, 1.0);
      // Keep GGX denominator in f32 so denom * denom (down to ~3.9e-7) never underflows to 0.0 in f16.
      let a = max(0.025, f32(roughness) * f32(roughness));
      let a2 = a * a;
      let denom = ndothW * ndothW * (a2 - 1.0) + 1.0;
      let ggxD = a2 / (3.14159265 * denom * denom);
      let ndotlW = clamp(dot(Nwh, Lh), tf(0.0), tf(1.0));
      let waterSpec = sunCol * (tf(min(ggxD * f32(fresnel) * f32(ndotlW) * 0.45, 8.0)) * sunVisH);
      spec = mix(landSpec, waterSpec, tf(shoreWater));
    }
  }

  // Calm extreme chroma at > 500 m (design 33: far distance is calmer than the near) and softly
  // trim high-luma albedos (sand/snow) so gentle dune slopes retain clear contrast under ACES.
  let rawLuma = dot(albedo, tv3(0.2126, 0.7152, 0.0722));
  let distCalm = tf(clamp((distM - 500.0) / 3500.0, 0.0, 0.22) * (1.0 - shoreWater));
  let calmedAlbedo = mix(albedo, tv3(rawLuma), distCalm);
  let brightTrim = mix(tf(1.0), tf(0.70), smoothstep(tf(0.28), tf(0.52), rawLuma));
  let shadedAlbedo = calmedAlbedo * brightTrim * rimFaceAo;

  // Hemisphere ambient scaled by star visibility and subtle self-occlusion on away-facing slopes.
  let skyOcc = tf(0.50) + tf(0.50) * ndotlH;
  let skyFill = tv3(0.15, 0.22, 0.34) * (tf(0.12) + tf(0.88) * sunVisH) * skyOcc;
  let groundFill = tv3(0.04, 0.035, 0.03) * (tf(0.15) + tf(0.85) * sunVisH);
  // Overhead ring arch + grazing rim sky bounce keeps shadowed vertical rim cliffs & megastructure
  // plating crisply legible in cool blue-slate ambient rather than crushing to black (#5487).
  let isRimFrag = TER_HAS_RIM_FACE && abs(in.rimState.x) > 0.0001;
  let rimArchFill = tv3(0.24, 0.32, 0.46) * (tf(0.16) + tf(0.84) * sunVisH) * (tf(0.55) + tf(0.45) * clamp(Nh.z + tf(0.35), tf(0.0), tf(1.0)));
  let hemi = select(
    mix(groundFill, skyFill, tf(0.5) + tf(0.5) * Nh.z),
    mix(groundFill * tf(1.4), rimArchFill, tf(0.55) + tf(0.45) * Nh.z),
    isRimFrag,
  );

  let diffuse = shadedAlbedo * sunCol * (ndotlH * sunVisH * tf(2.2));
  var envSpec = tv3(0.0);
  if (shoreWater < 0.999 && roughness < tf(0.45) && (!TER_LOW_QUALITY || distM < 1200.0)) {
    let VhEnv = tv3(-in.camRelPos * invDist);
    let ndotvEnv = clamp(dot(Nh, VhEnv), tf(0.001), tf(1.0));
    let omvEnv = tf(1.0) - ndotvEnv;
    let omvEnv2 = omvEnv * omvEnv;
    let fresnelEnv = tf(0.04) + tf(0.96) * (omvEnv2 * omvEnv2 * omvEnv);
    let wetSmooth = smoothstep(tf(0.45), tf(0.12), roughness);
    let distEnvFade = tf(1.0 - smoothstep(240.0, 1200.0, distM));
    let Renv = reflect(-VhEnv, Nh);
    let cylUpEnv = tv3(tf(-sinTheta), tf(0.0), tf(cosTheta));
    let rUpEnv = clamp(dot(Renv, cylUpEnv), tf(0.0), tf(1.0));
    let omrEnv = tf(1.0) - rUpEnv;
    let skyEnvDay = sunCol * mix(tv3(0.10, 0.17, 0.30), tv3(0.36, 0.48, 0.66), omrEnv * omrEnv) * (tf(0.14) + tf(0.86) * sunVisH);
    let skyEnvCol = mix(tv3(0.008, 0.012, 0.022), skyEnvDay, smoothstep(tf(0.0), tf(0.15), sunVisH));
    let skyReflVis = smoothstep(tf(-0.15), tf(0.15), dot(Renv, cylUpEnv));
    envSpec = skyEnvCol * (fresnelEnv * wetSmooth * distEnvFade * skyReflVis * tf(1.0 - shoreWater) * tf(0.85));
  }
  let ambBase = shadedAlbedo * hemi + envSpec;
  // Keep TERRAIN_LIT_ANCHOR intact for terrain-clipmap while allowing shader-compose to fold envSpec into ambBase.
  let color = shadedAlbedo * hemi + diffuse + spec;
  var outColor: tv3 = color + rimFaceEmit;
  // Unified ocean surface shading matching WaterPass and OverviewSkirtPass via shared live
  // octahedral reflectionProbe when M1.5 water suppression is active (`terrain.detail.y > 0`, #7162).
  // Gated by `terrain.detail.y > 0` so M1 flat-water baselines stay bit-for-bit unchanged.
  if (TER_HAS_FAR_OCEAN_REFL && TER_HAS_WATER && TER_HAS_SUPPRESS) {
    let oceanBlend = max(smoothstep(2000.0, 9000.0, distM), terrain.ocean.y);
    if (shoreWater > 0.01 && terrain.detail.y > 0.0 && oceanBlend > 0.001) {
      let Vw = -in.camRelPos * invDist;
      let nw = vec3<f32>(-sinTheta, 0.0, cosTheta);
      let Nwave = oceanMacroWaveNormal(in.detailCoord, frame.time.x, distM, cosTheta, sinTheta);
      let deepScatter = max(terrain.waterMaterial.rgb * vec3<f32>(0.68, 0.62, 0.68), vec3<f32>(0.0));
      let distNormOcean = clamp((distM - 1500.0) / 38000.0, 0.0, 1.0);
      let hasLiveProbe = terrain.ocean.x > 0.5;
      let unifiedOcean = evaluateUnifiedOceanSurface(
        Vw,
        nw,
        Nwave,
        vec3<f32>(Lh),
        vec3<f32>(sunCol),
        sunVis,
        distNormOcean,
        deepScatter,
        vec3<f32>(0.24, 0.36, 0.56),
        terrain.ocean.w,
        hasLiveProbe,
        oceanProbeTex,
        oceanProbeSampler,
      );
      outColor = mix(outColor, tv3(unifiedOcean), tf(shoreWater * oceanBlend));
    }
  }
  let rawRgb = vec3<f32>(outColor);
  let okRgb = (rawRgb >= vec3<f32>(0.0)) & (rawRgb <= vec3<f32>(1e20));
  let outRgb = select(
    select(vec3<f32>(0.0), vec3<f32>(TERRAIN_HDR_CAP), rawRgb > vec3<f32>(1e20)),
    rawRgb,
    okRgb,
  );
  let outPeak = max(outRgb.r, max(outRgb.g, outRgb.b));
  let safeOut = outRgb * (min(outPeak, TERRAIN_HDR_CAP) / max(outPeak, 1e-6));
  return vec4<f32>(safeOut, 1.0);
}
