// Compute shader fragment-replacement baker for TerrainPass toroidal clipmap (#5376, #4722).
// Prepended by FRAME_UNIFORMS_WGSL, SEASON_LOOK_WGSL, OCTAHEDRAL_WGSL, and terrainMaterialWgsl(1).
// Evaluates real GpuTileCache height/slope/material arrays + @group(1) SurfaceLibrary detail
// into 64x64 toroidal clipmap blocks (`rgba8unorm` sRGB albedo+roughness, octahedral localN+flags).

struct TerrainClipmapBakeBlock {
  // x: blockUvOriginS, y: blockUvOriginU, z: blockUvSpan, w: nominalDistM
  tileRectAndDist: vec4<f32>,
  // x: dstX (texels), y: dstY (texels), z: clipLayer (0..3), w: tileLayer (GpuTileCache layer)
  dstAndLayer: vec4<u32>,
  // x: detailOriginS (m, mod 4096), y: detailOriginU (m, mod 4096), z: texelM (m), w: tileEdgeM (m)
  detailAndScale: vec4<f32>,
};

struct TerrainClipmapBakeParams {
  // x: waterLevelM, y: suppressBefore (0 = M1 flat, >0 = seabed suppress), z: blockCount (<= 16), w: surfacesActive (0 or 1)
  worldControl: vec4<f32>,
  // rgb: linear water albedo, a: water roughness
  waterMaterial: vec4<f32>,
  // rgb: linear seabed albedo, a: seabed roughness
  seabedMaterial: vec4<f32>,
  blocks: array<TerrainClipmapBakeBlock, 16>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> bake: TerrainClipmapBakeParams;
@group(0) @binding(2) var heightTex: texture_2d_array<f32>;
@group(0) @binding(3) var slopeTex: texture_2d_array<f32>;
@group(0) @binding(4) var materialTex: texture_2d_array<f32>;
@group(0) @binding(5) var linearSampler: sampler;
@group(0) @binding(6) var albedoRoughnessDst: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(7) var normalFlagsDst: texture_storage_2d_array<rgba8unorm, write>;

fn tcLinearToSrgb(c: vec3<f32>) -> vec3<f32> {
  let x = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  let lo = x * 12.92;
  let hi = 1.055 * pow(max(x, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055);
  return select(hi, lo, x <= vec3<f32>(0.0031308));
}

fn tcOctEncode(nIn: vec3<f32>) -> vec2<f32> {
  let l1 = abs(nIn.x) + abs(nIn.y) + abs(nIn.z);
  let n = nIn / max(l1, 1e-6);
  var p = n.xy;
  if (n.z < 0.0) {
    let sx = select(-1.0, 1.0, p.x >= 0.0);
    let sy = select(-1.0, 1.0, p.y >= 0.0);
    p = (vec2<f32>(1.0) - abs(p.yx)) * vec2<f32>(sx, sy);
  }
  return clamp(p * 0.5 + vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(1.0));
}

fn tcSampleHeight(tileUv: vec2<f32>, layer: i32) -> f32 {
  let c = clamp(tileUv * 64.0 + vec2<f32>(1.0), vec2<f32>(1.0), vec2<f32>(65.0));
  let ix0 = min(i32(floor(c.x)), 64);
  let iy0 = min(i32(floor(c.y)), 64);
  let fx = c.x - f32(ix0);
  let fy = c.y - f32(iy0);
  let h00 = textureLoad(heightTex, vec2<i32>(ix0, iy0), layer, 0).r;
  let h10 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0), layer, 0).r;
  let h01 = textureLoad(heightTex, vec2<i32>(ix0, iy0 + 1), layer, 0).r;
  let h11 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0 + 1), layer, 0).r;
  return mix(mix(h00, h10, fx), mix(h01, h11, fx), fy);
}

fn tcIsWaterMat(c: vec4<f32>) -> bool {
  let drgb = c.rgb - bake.waterMaterial.rgb;
  return dot(drgb, drgb) < 0.0036 && abs(c.a - bake.waterMaterial.a) < 0.10;
}

fn tcSampleMatSuppressed(uv: vec2<f32>, layer: i32) -> vec4<f32> {
  let p = clamp(uv * 65.0 - vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(64.0));
  let i0 = vec2<i32>(floor(p));
  let i1 = min(i0 + vec2<i32>(1), vec2<i32>(64));
  let f = p - vec2<f32>(i0);
  var c00 = textureLoad(materialTex, vec2<i32>(i0.x, i0.y), layer, 0);
  var c10 = textureLoad(materialTex, vec2<i32>(i1.x, i0.y), layer, 0);
  var c01 = textureLoad(materialTex, vec2<i32>(i0.x, i1.y), layer, 0);
  var c11 = textureLoad(materialTex, vec2<i32>(i1.x, i1.y), layer, 0);
  if (tcIsWaterMat(c00)) { c00 = bake.seabedMaterial; }
  if (tcIsWaterMat(c10)) { c10 = bake.seabedMaterial; }
  if (tcIsWaterMat(c01)) { c01 = bake.seabedMaterial; }
  if (tcIsWaterMat(c11)) { c11 = bake.seabedMaterial; }
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}

fn tcClassifySurfaceId(
  shoreWater: f32,
  albedo: vec3<f32>,
  roughness: f32,
  localNz: f32,
) -> u32 {
  if (shoreWater > 0.5) {
    return 0u;
  }
  if (roughness < 0.72 && min(albedo.r, min(albedo.g, albedo.b)) > 0.55) {
    return 4u;
  }
  if (roughness < 0.50) {
    return 5u;
  }
  if (1.0 - localNz > 0.16) {
    return 3u;
  }
  if (roughness >= 0.85 && albedo.r - albedo.g > 0.03) {
    return 1u;
  }
  if (
    roughness >= 0.82 &&
    abs(albedo.r - albedo.g) <= 0.045 &&
    albedo.g <= albedo.r + 0.025 &&
    max(albedo.r, albedo.b) < 0.45
  ) {
    return 3u;
  }
  return 2u;
}

fn tcSurfaceMoisture(heightAboveWaterM: f32, localNz: f32) -> f32 {
  if (!TER_HAS_WET || heightAboveWaterM >= 12.0 || localNz <= 0.65) {
    return 0.0;
  }
  let nearShore = 1.0 - smoothstep(0.0, 12.0, heightAboveWaterM);
  let flatEnough = 1.0 - smoothstep(0.12, 0.35, 1.0 - localNz);
  return clamp(nearShore, 0.0, 1.0) * flatEnough;
}

@compute @workgroup_size(8, 8, 1)
fn cs(@builtin(global_invocation_id) gid: vec3<u32>) {
  let blockIdx = gid.z;
  if (blockIdx >= u32(bake.worldControl.z) || gid.x >= 64u || gid.y >= 64u) {
    return;
  }
  let blk = bake.blocks[blockIdx];
  let tileUv = clamp(
    blk.tileRectAndDist.xy + ((vec2<f32>(gid.xy) + vec2<f32>(0.5)) * (1.0 / 64.0)) * blk.tileRectAndDist.z,
    vec2<f32>(0.0),
    vec2<f32>(1.0),
  );
  let matUv = clamp(
    (tileUv * 64.0 + vec2<f32>(0.5)) * (1.0 / 65.0),
    vec2<f32>(0.5 / 65.0),
    vec2<f32>(64.5 / 65.0),
  );
  let tileLayer = i32(blk.dstAndLayer.w);

  let rawH = tcSampleHeight(tileUv, tileLayer);
  let waterLevel = bake.worldControl.x;
  let suppressBefore = bake.worldControl.y;
  let surfacesActive = bake.worldControl.w > 0.5 && surfaceMat.flags.x > 0.0;

  let heightAboveWaterM = max(rawH - waterLevel, 0.0);
  var shoreWater = select(0.0, 1.0, rawH <= waterLevel + 0.02);
  if (suppressBefore > 0.0) {
    shoreWater = 0.0;
  }

  let slope = textureSampleLevel(slopeTex, linearSampler, matUv, tileLayer, 0.0).rg;
  var mat = textureSampleLevel(materialTex, linearSampler, matUv, tileLayer, 0.0);
  if (suppressBefore > 0.0 && rawH - waterLevel < 12.0) {
    let wDiff = mat.rgb - bake.waterMaterial.rgb;
    if (dot(wDiff, wDiff) < 0.0064 || mat.a < 0.78) {
      mat = tcSampleMatSuppressed(matUv, tileLayer);
    }
  } else if (shoreWater > 0.5) {
    mat = bake.waterMaterial;
  }

  var localN = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));
  var albedo = mat.rgb;
  var roughness = mat.a;
  var matFlag: f32 = select(1.0 / 255.0, 0.0, shoreWater > 0.5);

  if (surfacesActive && shoreWater <= 0.5) {
    let texelM = blk.detailAndScale.z;
    let detailPosXY = blk.detailAndScale.xy + tileUv * blk.detailAndScale.w;
    let surfDetailPos = vec3<f32>(detailPosXY, heightAboveWaterM);
    let surfDx = vec3<f32>(texelM, 0.0, slope.x * texelM);
    let surfDy = vec3<f32>(0.0, texelM, slope.y * texelM);
    let surfMatId = tcClassifySurfaceId(shoreWater, mat.rgb, mat.a, localN.z);
    let surfMoisture = tcSurfaceMoisture(heightAboveWaterM, localN.z);
    let surfRes = evaluateTerrainSurfaceGrad(
      surfDetailPos,
      surfDx,
      surfDy,
      localN,
      mat.rgb,
      mat.a,
      surfMoisture,
      surfMatId,
      blk.tileRectAndDist.w,
      vec2<f32>(1.0, 0.0),
    );
    albedo = surfRes.albedo;
    roughness = surfRes.roughness;
    localN = surfRes.localNormal;
    matFlag = f32(surfMatId + 1u) / 255.0;
  } else if (shoreWater <= 0.5 && (frame.season.z > 0.0 || frame.season.w > 0.0 || frame.seasonExtra.w < 0.0)) {
    let m1MatId = tcClassifySurfaceId(shoreWater, mat.rgb, mat.a, localN.z);
    let m1Slope = clamp(1.0 - clamp(localN.z, 0.0, 1.0), 0.0, 1.0);
    if (m1MatId == 2u && frame.season.w > 0.0) {
      let grassMask = 1.0 - smoothstep(0.20, 0.42, m1Slope);
      if (grassMask > 0.001) {
        albedo = mix(albedo, seasonDryTint(albedo), grassMask);
      }
    }
    if (frame.season.z > 0.0 || frame.seasonExtra.w < 0.0) {
      let m1Snow = surfaceSnowFactor(heightAboveWaterM, m1Slope, m1MatId, 420.0);
      if (m1Snow > 0.005) {
        albedo = mix(albedo, vec3<f32>(0.84, 0.87, 0.91), m1Snow);
        roughness = mix(roughness, 0.42, m1Snow);
      }
    }
  }

  let oct = tcOctEncode(localN);
  let cavity = clamp(1.0 - (1.0 - localN.z) * 0.65, 0.25, 1.0);
  let dstCoord = vec2<i32>(i32(blk.dstAndLayer.x + gid.x), i32(blk.dstAndLayer.y + gid.y));
  let clipLayer = i32(blk.dstAndLayer.z);

  textureStore(
    albedoRoughnessDst,
    dstCoord,
    clipLayer,
    vec4<f32>(tcLinearToSrgb(albedo), clamp(roughness, 0.04, 1.0)),
  );
  textureStore(
    normalFlagsDst,
    dstCoord,
    clipLayer,
    vec4<f32>(oct.x, oct.y, cavity, matFlag),
  );
}
