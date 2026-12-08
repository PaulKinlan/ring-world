// CDLOD instanced terrain shader (prepended with FRAME_UNIFORMS_WGSL from @arcward/core).
//
// Shared 65x65 grid + 4 edge skirts instanced once per visible tile:
// - Tile corner offset from the floating origin computed in float64 on CPU.
// - Cancellation-free exact cylinder placement with curvature (safe from 1,000 km to 1.53e11 m).
// - Per-vertex CDLOD morphing between fine and coarse grids with zero T-junctions.
// - Seamless normals from the 67x67 (TILE_QUADS + 3)^2 border-padded height texture array.
// - Smooth bilinear material-colour shading from the 65x65 r8uint material texture array.

struct TerrainParams {
  // 16 material slots: rgb = linear albedo, a = roughness (ids 0..5 match @arcward/content).
  materials: array<vec4<f32>, 16>,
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
  // w: bit 31 = hasParent, bits 2..30 = parentLayer, bit 1 = subU, bit 0 = subS
  tileInfo: vec4<u32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> terrain: TerrainParams;
@group(0) @binding(2) var<storage, read> tiles: array<TileInstance>;
@group(0) @binding(3) var heightTex: texture_2d_array<f32>;
@group(0) @binding(4) var materialTex: texture_2d_array<u32>;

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

// Samples height and local slope (dh/dgx, dh/dgy in metres per texel) from the unfilterable
// r32float 67x67 height texture array. Uses exact border-sample centered differences at grid
// vertices and along tile edges (so adjacent tiles share bit-for-bit identical normals), and
// fast 4-tap bilinear derivatives in cell interiors.
fn sampleHeightAndSlope(gx: f32, gy: f32, layer: u32) -> vec3<f32> {
  let cx = clamp(gx, 1.0, 65.0);
  let cy = clamp(gy, 1.0, 65.0);
  let ix = min(i32(floor(cx)), 65);
  let iy = min(i32(floor(cy)), 65);
  let fx = cx - f32(ix);
  let fy = cy - f32(iy);
  let l = i32(layer);

  if (fx == 0.0 && fy == 0.0) {
    let h = textureLoad(heightTex, vec2<i32>(ix, iy), l, 0).r;
    let hL = textureLoad(heightTex, vec2<i32>(ix - 1, iy), l, 0).r;
    let hR = textureLoad(heightTex, vec2<i32>(ix + 1, iy), l, 0).r;
    let hD = textureLoad(heightTex, vec2<i32>(ix, iy - 1), l, 0).r;
    let hU = textureLoad(heightTex, vec2<i32>(ix, iy + 1), l, 0).r;
    return vec3<f32>(h, 0.5 * (hR - hL), 0.5 * (hU - hD));
  }

  let ix0 = min(ix, 64);
  let iy0 = min(iy, 64);
  let bx = cx - f32(ix0);
  let by = cy - f32(iy0);

  if (fx == 0.0) {
    // Along a vertical grid line (including West/East tile edges): exact border normal along s.
    let h0 = textureLoad(heightTex, vec2<i32>(ix, iy0), l, 0).r;
    let h1 = textureLoad(heightTex, vec2<i32>(ix, iy0 + 1), l, 0).r;
    let hL0 = textureLoad(heightTex, vec2<i32>(ix - 1, iy0), l, 0).r;
    let hR0 = textureLoad(heightTex, vec2<i32>(ix + 1, iy0), l, 0).r;
    let hL1 = textureLoad(heightTex, vec2<i32>(ix - 1, iy0 + 1), l, 0).r;
    let hR1 = textureLoad(heightTex, vec2<i32>(ix + 1, iy0 + 1), l, 0).r;
    let dsSlope = 0.5 * mix(hR0 - hL0, hR1 - hL1, by);
    return vec3<f32>(mix(h0, h1, by), dsSlope, h1 - h0);
  }

  if (fy == 0.0) {
    // Along a horizontal grid line (including South/North tile edges): exact border normal along u.
    let h0 = textureLoad(heightTex, vec2<i32>(ix0, iy), l, 0).r;
    let h1 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy), l, 0).r;
    let hD0 = textureLoad(heightTex, vec2<i32>(ix0, iy - 1), l, 0).r;
    let hU0 = textureLoad(heightTex, vec2<i32>(ix0, iy + 1), l, 0).r;
    let hD1 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy - 1), l, 0).r;
    let hU1 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy + 1), l, 0).r;
    let duSlope = 0.5 * mix(hU0 - hD0, hU1 - hD1, bx);
    return vec3<f32>(mix(h0, h1, bx), h1 - h0, duSlope);
  }

  // Strictly interior cell (4 loads total).
  let h00 = textureLoad(heightTex, vec2<i32>(ix0, iy0), l, 0).r;
  let h10 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0), l, 0).r;
  let h01 = textureLoad(heightTex, vec2<i32>(ix0, iy0 + 1), l, 0).r;
  let h11 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0 + 1), l, 0).r;
  let h = mix(mix(h00, h10, bx), mix(h01, h11, bx), by);
  let dsSlope = mix(h10 - h00, h11 - h01, by);
  let duSlope = mix(h01 - h00, h11 - h10, bx);
  return vec3<f32>(h, dsSlope, duSlope);
}

fn matEntry(id: u32) -> vec4<f32> {
  return terrain.materials[min(id, 15u)];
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
  let sampleStepM = tile.atlasUvAndStep.w;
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

  // CDLOD morph: odd grid coordinates slide smoothly toward even coarse grid coordinates.
  let fracPart = fract(in.gridPos.xy * 0.5) * 2.0;
  let morphedGrid = in.gridPos.xy - fracPart * morph;
  let morphedNorm = morphedGrid * invQuads;

  let ds = (tileOriginS + morphedNorm.x * edgeM) - frame.originToCamera.x;
  let duUnclamped = (tileOriginU + morphedNorm.y * edgeM) - frame.originToCamera.y;

  // Clamp camera-relative du directly against float64-computed rim limits (no absolute u in f32).
  let du = clamp(duUnclamped, terrain.world.x, terrain.world.y);
  let sampleNormU = clamp(morphedNorm.y + (du - duUnclamped) / max(1.0, edgeM), 0.0, 1.0);

  // Sample height and seamless border-sample normal from the 67x67 height texture array.
  let atlasUv = uvOff + vec2<f32>(morphedNorm.x, sampleNormU) * uvScale;
  let gx = atlasUv.x * 64.0 + 1.0;
  let gy = atlasUv.y * 64.0 + 1.0;
  let hs = sampleHeightAndSlope(gx, gy, layer);
  var h = hs.x;

  let invStep = 1.0 / max(1e-4, sampleStepM);
  var dhds = hs.y * invStep;
  var dhdu = hs.z * invStep;

  // Blend height and slope smoothly toward the resident parent tile during CDLOD morph so
  // omitted fine octaves never pop at L / L+1 boundaries.
  let packedParent = tile.tileInfo.w;
  if (morph > 0.0 && (packedParent & 0x80000000u) != 0u) {
    let parentLayer = (packedParent >> 2u) & 0x1fffffffu;
    let subS = f32(packedParent & 1u);
    let subU = f32((packedParent >> 1u) & 1u);
    let parentUv = vec2<f32>(subS * 0.5, subU * 0.5) + vec2<f32>(morphedNorm.x, sampleNormU) * 0.5;
    let parentHs = sampleHeightAndSlope(parentUv.x * 64.0 + 1.0, parentUv.y * 64.0 + 1.0, parentLayer);
    let invParentStep = 1.0 / max(1e-4, tile.morphParams.w);
    h = mix(h, parentHs.x, morph);
    dhds = mix(dhds, parentHs.y * invParentStep, morph);
    dhdu = mix(dhdu, parentHs.z * invParentStep, morph);
  }

  let localN = normalize(vec3<f32>(-dhds, -dhdu, 1.0));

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
  // Smooth bilinear blend of the 4 neighbouring material colours in the 65x65 r8uint layer.
  let mc = clamp(in.atlasUv * 64.0, vec2<f32>(0.0), vec2<f32>(64.0));
  let mx = min(i32(floor(mc.x)), 63);
  let my = min(i32(floor(mc.y)), 63);
  let fx = mc.x - f32(mx);
  let fy = mc.y - f32(my);
  let l = i32(in.layer);

  let m00 = matEntry(textureLoad(materialTex, vec2<i32>(mx, my), l, 0).r);
  let m10 = matEntry(textureLoad(materialTex, vec2<i32>(mx + 1, my), l, 0).r);
  let m01 = matEntry(textureLoad(materialTex, vec2<i32>(mx, my + 1), l, 0).r);
  let m11 = matEntry(textureLoad(materialTex, vec2<i32>(mx + 1, my + 1), l, 0).r);
  let mat = mix(mix(m00, m10, fx), mix(m01, m11, fx), fy);

  let albedo = mat.rgb;
  let roughness = mat.a;

  let N = normalize(in.worldNormal);
  let L = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;

  let ndotl = max(dot(N, L), 0.0);
  let V = normalize(-in.camRelPos);
  let H = normalize(L + V);
  let ndoth = max(dot(N, H), 0.0);

  let shininess = mix(96.0, 4.0, roughness * roughness);
  let specWeight = mix(0.32, 0.02, roughness);
  let spec = sunCol * (pow(ndoth, shininess) * specWeight * sunVis * step(1e-4, ndotl));

  // Hemisphere ambient scaled by star visibility so shadow-plate dusk dims sky fill naturally.
  let skyFill = vec3<f32>(0.15, 0.22, 0.34) * (0.12 + 0.88 * sunVis);
  let groundFill = vec3<f32>(0.04, 0.035, 0.03) * (0.15 + 0.85 * sunVis);
  let hemi = mix(groundFill, skyFill, 0.5 + 0.5 * N.z);

  let diffuse = albedo * sunCol * (ndotl * sunVis * 2.2);
  let color = albedo * hemi + diffuse + spec;
  return vec4<f32>(color, 1.0);
}
