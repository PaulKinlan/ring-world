// Opaque geometry prepass vertex & fragment shaders for TerrainPass (PASS_ORDER.prepass = 150).
// Appended to the composed terrain WGSL in `pass.ts`.
struct PrepassVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) atlasUv: vec2<f32>,
  @location(2) detailCoord: vec2<f32>,
  // xyz: cosTheta, sinTheta, morph
  @location(3) cylAndMorph: vec3<f32>,
  // xy: waterClearanceM, waterMask; z: unwrapped Option B cylinder sBandCoord
  @location(4) waterState: vec3<f32>,
  @location(5) @interpolate(flat, either) layerInfo: vec2<u32>,
  @location(6) prevClip: vec4<f32>,
  @location(7) digSUH: vec3<f32>,
  @location(8) rimFaceSign: f32,
};

@vertex
fn vsPrepass(in: VIn, @builtin(instance_index) instIdx: u32) -> PrepassVOut {
  let base = computeTerrainVert(in, instIdx);
  var out: PrepassVOut;
  out.pos = base.pos;
  out.camRelPos = base.camRelPos;
  out.atlasUv = base.atlasUv;
  out.detailCoord = base.detailCoord;
  out.cylAndMorph = base.cylAndMorph.xyz;
  out.waterState = vec3<f32>(base.waterState.xy, base.waterState.w);
  out.layerInfo = base.layerInfo;
  out.prevClip = frame.prevViewProj * vec4<f32>(base.camRelPos, 1.0);
  out.digSUH = vec3<f32>(base.digSU, base.rimState.z);
  out.rimFaceSign = base.rimState.x;
  return out;
}

struct PrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

struct PrepassFarVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) prevClip: vec4<f32>,
  // xy: cylCosSin, z: unwrapped Option B cylinder sBandCoord
  @location(1) cylCosSin: vec3<f32>,
  @location(2) digSUH: vec3<f32>,
  @location(3) rimFaceSign: f32,
};

@vertex
fn vsPrepassFar(in: VIn, @builtin(instance_index) instIdx: u32) -> PrepassFarVOut {
  let base = computeTerrainVert(in, instIdx);
  var out: PrepassFarVOut;
  out.pos = base.pos;
  out.prevClip = frame.prevViewProj * vec4<f32>(base.camRelPos, 1.0);
  out.cylCosSin = vec3<f32>(base.cylAndMorph.xy, base.waterState.w);
  out.digSUH = vec3<f32>(base.digSU, base.rimState.z);
  out.rimFaceSign = base.rimState.x;
  return out;
}

fn terrainOctSignH(v: tv2) -> tv2 {
  return tv2(
    select(tf(-1.0), tf(1.0), v.x >= tf(0.0)),
    select(tf(-1.0), tf(1.0), v.y >= tf(0.0)),
  );
}

fn terrainOctEncodeH(n: tv3) -> tv2 {
  let invL1 = tf(1.0) / max(abs(n.x) + abs(n.y) + abs(n.z), tf(1e-4));
  var p = n.xy * invL1;
  if (n.z < tf(0.0)) {
    p = (tv2(tf(1.0)) - abs(p.yx)) * terrainOctSignH(p);
  }
  return clamp(p * tf(0.5) + tf(0.5), tv2(tf(0.0)), tv2(tf(1.0)));
}

@fragment
fn fsPrepassFar(in: PrepassFarVOut) -> PrepassOut {
  if (TER_HAS_WINDOW_CUTOUT && terrain.detail.z > 0.0) {
    let wPhase = fract(in.cylCosSin.z);
    if (wPhase > 0.5125 && wPhase < 0.9875) {
      discard;
    }
  }
  if (TER_HAS_DIG_CUTOUT && isInDigCutout(in.digSUH.xy, in.digSUH.z)) {
    discard;
  }
  let curUv =
    in.pos.xy * frame.internalSize.zw - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevClip.w > 1e-6) {
    let prevNdc = in.prevClip.xy / in.prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    motionUv = curUv - prevUv;
  }
  let cylUp = tv3(-tf(in.cylCosSin.y), tf(0.0), tf(in.cylCosSin.x));
  let isRim = abs(in.rimFaceSign) > 0.0001;
  let preN = select(cylUp, tv3(tf(0.0), tf(select(-1.0, 1.0, in.rimFaceSign > 0.0)), tf(0.0)), isRim);
  var out: PrepassOut;
  out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(preN)), select(0.85, 0.52, isRim), 1.0 / 255.0);
  out.motion = motionUv;
  return out;
}

@fragment
fn fsPrepass(in: PrepassVOut) -> PrepassOut {
  let surfacesOn = TER_SURFACES_ACTIVE && surfaceMat.flags.x > 0.0;
  // Derivatives must be evaluated in uniform control flow before non-uniform distance early-out or discard.
  var surfDx = vec2<f32>(0.0);
  var surfDy = vec2<f32>(0.0);
  if (surfacesOn) {
    surfDx = dpdx(in.detailCoord);
    surfDy = dpdy(in.detailCoord);
  }
  if (TER_HAS_WINDOW_CUTOUT && terrain.detail.z > 0.0) {
    let wPhase = fract(in.waterState.z);
    if (wPhase > 0.5125 && wPhase < 0.9875) {
      discard;
    }
  }
  if (TER_HAS_DIG_CUTOUT && isInDigCutout(in.digSUH.xy, in.digSUH.z)) {
    discard;
  }

  // Unjittered screen UV (viewProj bakes clip.xy += frame.jitter.xy * clip.w).
  let curUv =
    in.pos.xy * frame.internalSize.zw - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevClip.w > 1e-6) {
    let prevNdc = in.prevClip.xy / in.prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    motionUv = curUv - prevUv;
  }

  let cosTheta = in.cylAndMorph.x;
  let sinTheta = in.cylAndMorph.y;
  let dist2 = dot(in.camRelPos, in.camRelPos);

  var out: PrepassOut;
  out.motion = motionUv;
  if (abs(in.rimFaceSign) > 0.0001) {
    let rimN = tv3(tf(0.0), tf(select(-1.0, 1.0, in.rimFaceSign > 0.0)), tf(0.0));
    out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(rimN)), 0.52, 1.0 / 255.0);
    return out;
  }

  // GTAO exits at 220 m, contact shadows exit at 45 m, and SSR skips terrain (nr.a <= 0.01).
  // Beyond 225 m only depth, motion, and coarse flag metadata are needed — skip all tile/surface taps.
  if (dist2 >= 225.0 * 225.0) {
    let farWater = in.waterState.y > 0.5 && in.waterState.x < 0.15;
    let flags = select(1.0 / 255.0, 2.0 / 255.0, farWater);
    let cylUp = tv3(-tf(sinTheta), tf(0.0), tf(cosTheta));
    out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(cylUp)), 0.85, flags);
    return out;
  }

  let distM = sqrt(dist2);
  let minUv = vec2<f32>(MAT_UV_MIN);
  let maxUv = vec2<f32>(MAT_UV_MAX);
  let matUv = clamp((in.atlasUv * 64.0 + 0.5) * (1.0 / 65.0), minUv, maxUv);
  let layer = in.layerInfo.x;
  let packedParent = in.layerInfo.y;
  let morph = in.cylAndMorph.z;

  var slope = textureSampleLevel(slopeTex, linearSampler, matUv, i32(layer), 0.0).rg;
  let waterClearanceM = in.waterState.x;
  let waterMask = clamp(in.waterState.y, 0.0, 1.0);
  // distM < 225 m is well below the 1800 m contour transition, so shoreWater reduces to closeShoreWater.
  let shoreWater = waterMask * (1.0 - smoothstep(0.01, 0.15, waterClearanceM));

  if (!surfacesOn) {
    var slopeH = tv2(slope);
    if (morph > 0.002 && (packedParent & 0x80000000u) != 0u) {
      let pMatUv = terrainParentMatUv(matUv, packedParent);
      let parentLayer = (packedParent >> 2u) & 0x007fffffu;
      let pSlope = textureSampleLevel(slopeTex, linearSampler, pMatUv, i32(parentLayer), 0.0).rg;
      slopeH = mix(slopeH, tv2(pSlope), tf(morph));
    }
    slopeH = slopeH * tf(1.0 - shoreWater);
    let localNH = normalize(tv3(-slopeH.x, -slopeH.y, tf(1.0)));
    let cH = tf(cosTheta);
    let sH = tf(sinTheta);
    let NH = tv3(
      localNH.x * cH - localNH.z * sH,
      localNH.y,
      localNH.x * sH + localNH.z * cH,
    );
    let flags = select(1.0 / 255.0, 2.0 / 255.0, shoreWater > 0.5);
    out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(NH)), 0.85, flags);
    return out;
  }

  let matSample = textureSampleLevel(materialTex, linearSampler, matUv, i32(layer), 0.0);
  var albedo = matSample.rgb;
  var roughness = matSample.a;
  if (morph > 0.002 && (packedParent & 0x80000000u) != 0u) {
    let pMatUv = terrainParentMatUv(matUv, packedParent);
    let parentLayer = (packedParent >> 2u) & 0x007fffffu;
    let pMat = textureSampleLevel(materialTex, linearSampler, pMatUv, i32(parentLayer), 0.0);
    let pSlope = textureSampleLevel(slopeTex, linearSampler, pMatUv, i32(parentLayer), 0.0).rg;
    let pIsWater =
      (1.0 - smoothstep(0.01, 0.08, length(pMat.rgb - terrain.waterMaterial.rgb))) *
      (1.0 - smoothstep(0.02, 0.12, abs(pMat.a - terrain.waterMaterial.a)));
    albedo = mix(albedo, mix(pMat.rgb, albedo, pIsWater), morph);
    roughness = mix(roughness, mix(pMat.a, roughness, pIsWater), morph);
    slope = mix(slope, mix(pSlope, slope, pIsWater), morph);
  }

  albedo = mix(albedo, terrain.waterMaterial.rgb, shoreWater);
  roughness = mix(roughness, terrain.waterMaterial.a, shoreWater);
  slope = slope * (1.0 - shoreWater);

  // evaluateTerrainSurfacePrepassGrad normalizes macroNormal internally via surfaceSafeNormalize (#736).
  let localN = vec3<f32>(-slope.x, -slope.y, 1.0);
  let rawNormZ = inverseSqrt(1.0 + dot(slope, slope));
  let surfDetailPos = vec3<f32>(in.detailCoord, waterClearanceM);
  let surfMatId = classifyTerrainSurfaceId(shoreWater, albedo, roughness, rawNormZ);
  let surfMoisture = terrainSurfaceMoisture(waterClearanceM, rawNormZ);
  out.normalRoughness = evaluateTerrainSurfacePrepassGrad(
    surfDetailPos,
    vec3<f32>(surfDx, 0.0),
    vec3<f32>(surfDy, 0.0),
    localN,
    roughness,
    surfMoisture,
    surfMatId,
    distM,
    vec2<f32>(cosTheta, sinTheta),
  );
  return out;
}

// Lean common-case prepass entry points (#5834), used only when the frame has no Option B window
// cutout, no digging cutout, and no rim-edge tiles in the band. They drop the varyings those
// features need (detailCoord, sBandCoord, digSUH, rimFaceSign) and pre-scale the previous-frame
// clip position, cutting per-vertex output from 92 B to 60 B (near) and from 44 B to 20 B (far)
// in the TBDR parameter buffer. Their output matches fsPrepass (TER_SURFACES_ACTIVE = 0) and
// fsPrepassFar on every fragment they run on.
struct PrepassLeanVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) atlasUv: vec2<f32>,
  // xyz: cosTheta, sinTheta, morph
  @location(2) cylAndMorph: vec3<f32>,
  // (prevClip.x * 0.5 + prevClip.w * 0.5, prevClip.w * 0.5 - prevClip.y * 0.5, prevClip.w)
  @location(3) prevUvClip: vec3<f32>,
  // x: waterClearanceM, y: waterMask
  @location(4) waterState: vec2<f32>,
  @location(5) @interpolate(flat, either) layerInfo: vec2<u32>,
};

@vertex
fn vsPrepassLean(in: VIn, @builtin(instance_index) instIdx: u32) -> PrepassLeanVOut {
  let base = computeTerrainVert(in, instIdx);
  let pc = frame.prevViewProj * vec4<f32>(base.camRelPos, 1.0);
  let halfW = pc.w * 0.5;
  var out: PrepassLeanVOut;
  out.pos = base.pos;
  out.camRelPos = base.camRelPos;
  out.atlasUv = base.atlasUv;
  out.cylAndMorph = base.cylAndMorph.xyz;
  out.prevUvClip = vec3<f32>(pc.x * 0.5 + halfW, halfW - pc.y * 0.5, pc.w);
  out.waterState = base.waterState.xy;
  out.layerInfo = base.layerInfo;
  return out;
}

@fragment
fn fsPrepassLean(in: PrepassLeanVOut) -> PrepassOut {
  let curUv =
    in.pos.xy * frame.internalSize.zw - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevUvClip.z > 1e-6) {
    motionUv = curUv - in.prevUvClip.xy / in.prevUvClip.z;
  }
  let cosTheta = in.cylAndMorph.x;
  let sinTheta = in.cylAndMorph.y;
  let dist2 = dot(in.camRelPos, in.camRelPos);

  var out: PrepassOut;
  out.motion = motionUv;
  if (dist2 >= 225.0 * 225.0) {
    let farWater = in.waterState.y > 0.5 && in.waterState.x < 0.15;
    let flags = select(1.0 / 255.0, 2.0 / 255.0, farWater);
    let cylUp = tv3(-tf(sinTheta), tf(0.0), tf(cosTheta));
    out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(cylUp)), 0.85, flags);
    return out;
  }

  let minUv = vec2<f32>(MAT_UV_MIN);
  let maxUv = vec2<f32>(MAT_UV_MAX);
  let matUv = clamp((in.atlasUv * 64.0 + 0.5) * (1.0 / 65.0), minUv, maxUv);
  let layer = in.layerInfo.x;
  let packedParent = in.layerInfo.y;
  let morph = in.cylAndMorph.z;
  var slopeH = tv2(textureSampleLevel(slopeTex, linearSampler, matUv, i32(layer), 0.0).rg);
  if (morph > 0.002 && (packedParent & 0x80000000u) != 0u) {
    let pMatUv = terrainParentMatUv(matUv, packedParent);
    let parentLayer = (packedParent >> 2u) & 0x007fffffu;
    let pSlope = textureSampleLevel(slopeTex, linearSampler, pMatUv, i32(parentLayer), 0.0).rg;
    slopeH = mix(slopeH, tv2(pSlope), tf(morph));
  }
  let waterMask = clamp(in.waterState.y, 0.0, 1.0);
  let shoreWater = waterMask * (1.0 - smoothstep(0.01, 0.15, in.waterState.x));
  slopeH = slopeH * tf(1.0 - shoreWater);
  let localNH = normalize(tv3(-slopeH.x, -slopeH.y, tf(1.0)));
  let cH = tf(cosTheta);
  let sH = tf(sinTheta);
  let NH = tv3(
    localNH.x * cH - localNH.z * sH,
    localNH.y,
    localNH.x * sH + localNH.z * cH,
  );
  let flags = select(1.0 / 255.0, 2.0 / 255.0, shoreWater > 0.5);
  out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(NH)), 0.85, flags);
  return out;
}

struct PrepassFarLeanVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  // (prevClip.x * 0.5 + prevClip.w * 0.5, prevClip.w * 0.5 - prevClip.y * 0.5, prevClip.w)
  @location(0) prevUvClip: vec3<f32>,
  // xy: cosTheta, sinTheta
  @location(1) cylCosSin: vec2<f32>,
};

@vertex
fn vsPrepassFarLean(in: VIn, @builtin(instance_index) instIdx: u32) -> PrepassFarLeanVOut {
  let base = computeTerrainVert(in, instIdx);
  let pc = frame.prevViewProj * vec4<f32>(base.camRelPos, 1.0);
  let halfW = pc.w * 0.5;
  var out: PrepassFarLeanVOut;
  out.pos = base.pos;
  out.prevUvClip = vec3<f32>(pc.x * 0.5 + halfW, halfW - pc.y * 0.5, pc.w);
  out.cylCosSin = base.cylAndMorph.xy;
  return out;
}

@fragment
fn fsPrepassFarLean(in: PrepassFarLeanVOut) -> PrepassOut {
  let curUv =
    in.pos.xy * frame.internalSize.zw - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevUvClip.z > 1e-6) {
    motionUv = curUv - in.prevUvClip.xy / in.prevUvClip.z;
  }
  let cylUp = tv3(-tf(in.cylCosSin.y), tf(0.0), tf(in.cylCosSin.x));
  var out: PrepassOut;
  out.normalRoughness = vec4<f32>(vec2<f32>(terrainOctEncodeH(cylUp)), 0.85, 1.0 / 255.0);
  out.motion = motionUv;
  return out;
}
