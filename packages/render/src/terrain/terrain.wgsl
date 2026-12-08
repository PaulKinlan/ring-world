// CDLOD instanced terrain shader (prepended with FRAME_UNIFORMS_WGSL from @arcward/core).
//
// Shared 65x65 grid + 4 edge skirts instanced once per visible tile:
// - Tile corner offset from the floating origin computed in float64 on CPU.
// - Cancellation-free exact cylinder placement with curvature (safe from 1,000 km to 1.53e11 m).
// - Per-vertex CDLOD morphing between fine and coarse grids with zero T-junctions.
// - Seamless normals from the 65x65 rg16float pre-baked slope texture array (computed from
//   the 67x67 border-padded height field).
// - Hardware bilinear material-colour shading from the 65x65 rgba8unorm-srgb texture array.

struct TerrainParams {
  // x: camera-relative south rim limit (-W/2 - camU, m);
  // y: camera-relative north rim limit (+W/2 - camU, m);
  // z: rimWallHeightM; w: unused
  world: vec4<f32>,
};

struct TileInstance {
  // xy: tile corner offset from floating origin (ds, du) in metres; z: edgeM; w: skirtDepthM
  originAndEdge: vec4<f32>,
  // xy: uvOffset inside resident texture layer (0..1); z: uvScale (1 / 2^ancestorDelta);
  // w: sampleStepM = tileEdgeM(residentLevel) / 64.0
  atlasUvAndStep: vec4<f32>,
  // x: morphStart (m); y: morphEnd (m); z: refH (m); w: parentSampleStepM (0 if no resident parent)
  morphParams: vec4<f32>,
  // x: texture array layer; y: selected tile level; z: resident tile level;
  // w: bit 31 = hasParent, bit 30 = coarseMesh, bit 29 = parentIsCoarse, bit 28 = residentIsCoarse,
  //    bits 2..27 = parentLayer, bit 1 = subU, bit 0 = subS
  tileInfo: vec4<u32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> terrain: TerrainParams;
@group(0) @binding(2) var<storage, read> tiles: array<TileInstance>;
@group(0) @binding(3) var heightTex: texture_2d_array<f32>;
@group(0) @binding(4) var slopeTex: texture_2d_array<f32>;
@group(0) @binding(5) var materialTex: texture_2d_array<f32>;
@group(0) @binding(6) var linearSampler: sampler;

struct VIn {
  // x: gridX (0..64), y: gridY (0..64), z: skirtFlag (0 or 1), w: unused
  @location(0) gridPos: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) camRelPos: vec3<f32>,
  @location(2) atlasUv: vec2<f32>,
  @location(3) @interpolate(flat) layer: u32,
};

// sin(x) / x without cancellation near 0 (exact to float32 precision everywhere).
fn sincSafe(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 1e-2) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 / 120.0);
  }
  return sin(x) / x;
}

// Fast 1-tap lookup at exact grid vertices, branchless 4-tap bilinear during CDLOD morphs.
fn sampleHeight(gx: f32, gy: f32, layer: u32) -> f32 {
  let cx = clamp(gx, 1.0, 65.0);
  let cy = clamp(gy, 1.0, 65.0);
  let ix = i32(floor(cx));
  let iy = i32(floor(cy));
  let l = i32(layer);
  if (cx == f32(ix) && cy == f32(iy)) {
    return textureLoad(heightTex, vec2<i32>(ix, iy), l, 0).r;
  }
  let ix0 = min(ix, 64);
  let iy0 = min(iy, 64);
  let bx = cx - f32(ix0);
  let by = cy - f32(iy0);
  let h00 = textureLoad(heightTex, vec2<i32>(ix0, iy0), l, 0).r;
  let h10 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0), l, 0).r;
  let h01 = textureLoad(heightTex, vec2<i32>(ix0, iy0 + 1), l, 0).r;
  let h11 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0 + 1), l, 0).r;
  return mix(mix(h00, h10, bx), mix(h01, h11, bx), by);
}

// Hardware bilinear sample of pre-baked dimensionless slopes (dh/ds, dh/du) from 65x65 rg16float.
fn sampleSlope(atlasUv: vec2<f32>, layer: u32) -> vec2<f32> {
  let uv = (clamp(atlasUv, vec2<f32>(0.0), vec2<f32>(1.0)) * 64.0 + 0.5) * (1.0 / 65.0);
  return textureSampleLevel(slopeTex, linearSampler, uv, i32(layer), 0.0).rg;
}

// Evaluates height on the stride-2 33x33 coarse triangle mesh (diagonal (0,0)->(1,1)) so
// morph targets at the fine/coarse transition boundary match the coarse edge chords exactly.
fn sampleCoarseHeight(uv: vec2<f32>, layer: u32) -> f32 {
  let pg = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * 64.0;
  let cx = min(i32(floor(pg.x * 0.5)) * 2, 62);
  let cy = min(i32(floor(pg.y * 0.5)) * 2, 62);
  let u = (pg.x - f32(cx)) * 0.5;
  let v = (pg.y - f32(cy)) * 0.5;
  let ix = cx + 1;
  let iy = cy + 1;
  let l = i32(layer);
  let h00 = textureLoad(heightTex, vec2<i32>(ix, iy), l, 0).r;
  let h11 = textureLoad(heightTex, vec2<i32>(ix + 2, iy + 2), l, 0).r;
  if (u >= v) {
    let h10 = textureLoad(heightTex, vec2<i32>(ix + 2, iy), l, 0).r;
    return h00 + u * (h10 - h00) + v * (h11 - h10);
  }
  let h01 = textureLoad(heightTex, vec2<i32>(ix, iy + 2), l, 0).r;
  return h00 + v * (h01 - h00) + u * (h11 - h01);
}

// Evaluates slope on the stride-2 33x33 coarse triangle mesh matching coarse rasterization normals.
fn sampleCoarseSlope(uv: vec2<f32>, layer: u32) -> vec2<f32> {
  let pg = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * 64.0;
  let cx = min(i32(floor(pg.x * 0.5)) * 2, 62);
  let cy = min(i32(floor(pg.y * 0.5)) * 2, 62);
  let u = (pg.x - f32(cx)) * 0.5;
  let v = (pg.y - f32(cy)) * 0.5;
  let l = i32(layer);
  let s00 = textureLoad(slopeTex, vec2<i32>(cx, cy), l, 0).rg;
  let s11 = textureLoad(slopeTex, vec2<i32>(cx + 2, cy + 2), l, 0).rg;
  if (u >= v) {
    let s10 = textureLoad(slopeTex, vec2<i32>(cx + 2, cy), l, 0).rg;
    return s00 + u * (s10 - s00) + v * (s11 - s10);
  }
  let s01 = textureLoad(slopeTex, vec2<i32>(cx, cy + 2), l, 0).rg;
  return s00 + v * (s01 - s00) + u * (s11 - s01);
}

@vertex
fn vs(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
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

  // CDLOD morph: odd grid coordinates (stride 1) or 4k+2 coordinates (stride 2 coarse)
  // slide smoothly toward the parent level's even coarse grid coordinates.
  let packedParent = tile.tileInfo.w;
  let isCoarse = (packedParent & 0x40000000u) != 0u;
  let invPeriod = select(0.5, 0.25, isCoarse);
  let period = select(2.0, 4.0, isCoarse);
  let fracPart = fract(in.gridPos.xy * invPeriod) * period;
  let morphedGrid = in.gridPos.xy - fracPart * morph;
  let morphedNorm = morphedGrid * invQuads;

  let ds = (tileOriginS + morphedNorm.x * edgeM) - frame.originToCamera.x;
  let duUnclamped = (tileOriginU + morphedNorm.y * edgeM) - frame.originToCamera.y;

  // Clamp camera-relative du directly against float64-computed rim limits (no absolute u in f32).
  let du = clamp(duUnclamped, terrain.world.x, terrain.world.y);
  let sampleNormU = clamp(morphedNorm.y + (du - duUnclamped) / max(1.0, edgeM), 0.0, 1.0);

  // Sample height from 67x67 r32float and hardware-filtered slope from 65x65 rg16float.
  let atlasUv = uvOff + vec2<f32>(morphedNorm.x, sampleNormU) * uvScale;
  let residentIsCoarse = (packedParent & 0x10000000u) != 0u;
  var h: f32;
  var slope: vec2<f32>;
  if (residentIsCoarse && !isCoarse) {
    h = sampleCoarseHeight(atlasUv, layer);
    slope = sampleCoarseSlope(atlasUv, layer);
  } else {
    h = sampleHeight(atlasUv.x * 64.0 + 1.0, atlasUv.y * 64.0 + 1.0, layer);
    slope = sampleSlope(atlasUv, layer);
  }

  // Blend height and slope smoothly toward the resident parent tile during CDLOD morph so
  // omitted fine octaves never pop at L / L+1 boundaries. When the parent uses the coarse
  // stride-2 mesh, evaluate the coarse triangle surface so odd boundary texels match exactly.
  if (morph > 0.0 && (packedParent & 0x80000000u) != 0u) {
    let parentLayer = (packedParent >> 2u) & 0x03ffffffu;
    let subS = f32(packedParent & 1u);
    let subU = f32((packedParent >> 1u) & 1u);
    let parentUv = vec2<f32>(subS * 0.5, subU * 0.5) + vec2<f32>(morphedNorm.x, sampleNormU) * 0.5;
    var parentH: f32;
    var parentSlope: vec2<f32>;
    if ((packedParent & 0x20000000u) != 0u) {
      parentH = sampleCoarseHeight(parentUv, parentLayer);
      parentSlope = sampleCoarseSlope(parentUv, parentLayer);
    } else {
      parentH = sampleHeight(parentUv.x * 64.0 + 1.0, parentUv.y * 64.0 + 1.0, parentLayer);
      parentSlope = sampleSlope(parentUv, parentLayer);
    }
    h = mix(h, parentH, morph);
    slope = mix(slope, parentSlope, morph);
  }

  let localN = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));

  // Edge skirt hangs outward (-h) to cover any residual height step between LOD levels.
  let finalH = h - in.gridPos.z * skirtDepthM;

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

  // Rotate local tangent-frame normal into camera's local frame along the cylinder arc.
  let worldNormal = vec3<f32>(
    localN.x * cosTheta - localN.z * sinTheta,
    localN.y,
    localN.x * sinTheta + localN.z * cosTheta,
  );

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.worldNormal = worldNormal;
  out.camRelPos = camRelPos;
  out.atlasUv = atlasUv;
  out.layer = layer;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Single hardware sRGB->linear bilinear sample from the 65x65 pre-baked material array.
  let matUv = (in.atlasUv * 64.0 + 0.5) * (1.0 / 65.0);
  let mat = textureSampleLevel(materialTex, linearSampler, matUv, i32(in.layer), 0.0);
  let albedo = mat.rgb;
  let roughness = mat.a;

  let N = normalize(in.worldNormal);
  let L = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;

  let ndotl = max(dot(N, L), 0.0);
  var spec = vec3<f32>(0.0);
  if (ndotl > 1e-4 && sunVis > 1e-4) {
    let V = normalize(-in.camRelPos);
    let H = normalize(L + V);
    let ndoth = max(dot(N, H), 0.0);
    let shininess = mix(96.0, 4.0, roughness * roughness);
    let specWeight = mix(0.32, 0.02, roughness);
    spec = sunCol * (pow(ndoth, shininess) * specWeight * sunVis);
  }

  // Hemisphere ambient scaled by star visibility so shadow-plate dusk dims sky fill naturally.
  let skyFill = vec3<f32>(0.15, 0.22, 0.34) * (0.12 + 0.88 * sunVis);
  let groundFill = vec3<f32>(0.04, 0.035, 0.03) * (0.15 + 0.85 * sunVis);
  let hemi = mix(groundFill, skyFill, 0.5 + 0.5 * N.z);

  let diffuse = albedo * sunCol * (ndotl * sunVis * 2.2);
  let color = albedo * hemi + diffuse + spec;
  return vec4<f32>(color, 1.0);
}
