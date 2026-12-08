// Procedural instanced groundcover pass (order 240, prepended with FRAME_UNIFORMS_WGSL).
// World-anchored 0.5 m blade clumps placed directly from terrain heightTex, slopeTex, and materialTex.

struct SpeciesGpu {
  // x: densityProb (0..1), y: clumping (0..1), z: heightMinM, w: heightMaxM
  meta0: vec4<f32>,
  // x: slopeMaxTan, y: altMinM, z: altMaxM, w: bitcast<u32> materialBitmask
  meta1: vec4<f32>,
  // xyz: stem/barkColour linear RGB, w: waterAffinity (-1..+1)
  stem: vec4<f32>,
  // xyz: leafColours[0] linear RGB, w: widthScale
  leafA: vec4<f32>,
  // xyz: leafColours[1] linear RGB, w: bloomAccent
  leafB: vec4<f32>,
};

struct GroundCoverParams {
  // x: tableOriginDs (m), y: tableOriginDu (m), z: maxRangeM, w: fadeStartM
  gridInfo: vec4<f32>,
  // x: tableWrapCellS, y: tableWrapCellU, z: minRelCellS, w: minRelCellU
  gridCellInfo: vec4<i32>,
  // x: cols, y: rows, z: speciesCount, w: materialCount
  gridDims: vec4<u32>,
  // x: waterLevelM, y: windStrength, z: detailLevel (0.5 low / 1.0 high), w: animTimeS
  worldParams: vec4<f32>,
  // xyz: camera forward (s, u, h), w: behind-camera cull dot threshold
  camFwd: vec4<f32>,
  // 3x3 level-0 tile lookup window: (uvOffS, uvOffU, uvScale, layer or -1)
  tiles: array<vec4<f32>, 9>,
  // Material classifier centroids ordered by id 0..7: (r, g, b, roughness)
  materials: array<vec4<f32>, 8>,
  // x: waterId
  matMeta: vec4<u32>,
  species: array<SpeciesGpu, 8>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: GroundCoverParams;
@group(0) @binding(2) var heightTex: texture_2d_array<f32>;
@group(0) @binding(3) var slopeTex: texture_2d_array<f32>;
@group(0) @binding(4) var materialTex: texture_2d_array<f32>;
@group(0) @binding(5) var linearSampler: sampler;

struct VIn {
  // x: bladeIndex (0..3), y: verticalFrac (0..1), z: side (-1, 0, +1), w: radialScale (0|1)
  @location(0) bladeVert: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) nrm: vec3<f32>,
  @location(2) col: vec3<f32>,
  // x: verticalFrac lv (0..1), y: ground ao (0.25..1.0), z: backlit weight, w: fade
  @location(3) shading: vec4<f32>,
};

const CELL_SIZE_M: f32 = 0.5;
const CELL_WRAP_COUNT: u32 = 524288u;
const CELL_WRAP_U_COUNT: u32 = 16777216u;
const MAT_UV_MIN: f32 = 0.5 / 65.0;
const MAT_UV_MAX: f32 = 64.5 / 65.0;
const TAU: f32 = 6.28318530718;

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
  let ws0 = i32(u32(ls) % (CELL_WRAP_COUNT >> 4u));
  let ws1 = i32(u32(ls + 1) % (CELL_WRAP_COUNT >> 4u));
  let wu0 = i32(u32(lu) % (CELL_WRAP_U_COUNT >> 4u));
  let wu1 = i32(u32(lu + 1) % (CELL_WRAP_U_COUNT >> 4u));
  let n00 = hashToUnit(hashCell2D(ws0, wu0, 71u));
  let n10 = hashToUnit(hashCell2D(ws1, wu0, 71u));
  let n01 = hashToUnit(hashCell2D(ws0, wu1, 71u));
  let n11 = hashToUnit(hashCell2D(ws1, wu1, 71u));
  return mix(mix(n00, n10, sx), mix(n01, n11, sx), sy);
}

fn regionalPatchNoise(cs: i32, cu: i32, salt: u32) -> f32 {
  // ~96 m ecological drift patch noise (192 cells), periodic on 524,288 / 128 = 4096.
  let ls = cs >> 7u;
  let lu = cu >> 7u;
  let fx = f32(cs & 127) * (1.0 / 128.0);
  let fy = f32(cu & 127) * (1.0 / 128.0);
  let sx = fx * fx * (3.0 - 2.0 * fx);
  let sy = fy * fy * (3.0 - 2.0 * fy);
  let ws0 = i32(u32(ls) % (CELL_WRAP_COUNT >> 7u));
  let ws1 = i32(u32(ls + 1) % (CELL_WRAP_COUNT >> 7u));
  let wu0 = i32(u32(lu) % (CELL_WRAP_U_COUNT >> 7u));
  let wu1 = i32(u32(lu + 1) % (CELL_WRAP_U_COUNT >> 7u));
  let n00 = hashToUnit(hashCell2D(ws0, wu0, salt));
  let n10 = hashToUnit(hashCell2D(ws1, wu0, salt));
  let n01 = hashToUnit(hashCell2D(ws0, wu1, salt));
  let n11 = hashToUnit(hashCell2D(ws1, wu1, salt));
  return mix(mix(n00, n10, sx), mix(n01, n11, sx), sy);
}

fn sincSafe(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 1e-2) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 / 120.0);
  }
  return sin(x) / x;
}

fn sampleTerrainHeight(gx: f32, gy: f32, layer: u32, waterLevel: f32) -> vec2<f32> {
  let cx = clamp(gx, 1.0, 65.0);
  let cy = clamp(gy, 1.0, 65.0);
  let ix0 = min(i32(floor(cx)), 64);
  let iy0 = min(i32(floor(cy)), 64);
  let bx = cx - f32(ix0);
  let by = cy - f32(iy0);
  let l = i32(layer);
  let r00 = textureLoad(heightTex, vec2<i32>(ix0, iy0), l, 0).r;
  let r10 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0), l, 0).r;
  let r01 = textureLoad(heightTex, vec2<i32>(ix0, iy0 + 1), l, 0).r;
  let r11 = textureLoad(heightTex, vec2<i32>(ix0 + 1, iy0 + 1), l, 0).r;
  let h00 = max(r00, waterLevel);
  let h10 = max(r10, waterLevel);
  let h01 = max(r01, waterLevel);
  let h11 = max(r11, waterLevel);
  let w00 = select(0.0, 1.0, r00 < waterLevel);
  let w10 = select(0.0, 1.0, r10 < waterLevel);
  let w01 = select(0.0, 1.0, r01 < waterLevel);
  let w11 = select(0.0, 1.0, r11 < waterLevel);
  return vec2<f32>(
    mix(mix(h00, h10, bx), mix(h01, h11, bx), by),
    mix(mix(w00, w10, bx), mix(w01, w11, bx), by),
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

fn culledVertex() -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
  out.camRelPos = vec3<f32>(0.0);
  out.nrm = vec3<f32>(0.0, 0.0, 1.0);
  out.col = vec3<f32>(0.0);
  out.shading = vec4<f32>(0.0);
  return out;
}

@vertex
fn vs(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let cols = params.gridDims.x;
  if (cols == 0u) {
    return culledVertex();
  }
  let cx = i32(instIdx % cols);
  let cy = i32(instIdx / cols);
  let relS = params.gridCellInfo.z + cx;
  let relU = params.gridCellInfo.w + cy;

  // World-anchored periodic cell coordinates (bit-identical to cell.ts).
  let cs = i32((u32(params.gridCellInfo.x) + u32(relS)) % CELL_WRAP_COUNT);
  let cu = i32((u32(params.gridCellInfo.y) + u32(relU)) % CELL_WRAP_U_COUNT);

  let jx = hashToUnit(hashCell2D(cs, cu, 11u));
  let jy = hashToUnit(hashCell2D(cs, cu, 23u));
  let spawnDraw = hashToUnit(hashCell2D(cs, cu, 37u));
  let heightU = hashToUnit(hashCell2D(cs, cu, 53u));
  let angleU = hashToUnit(hashCell2D(cs, cu, 67u));
  let tintU = hashToUnit(hashCell2D(cs, cu, 83u));
  let speciesPickU = hashToUnit(hashCell2D(cs, cu, 97u));

  let cellRelS = f32(relS) + jx;
  let cellRelU = f32(relU) + jy;
  let rootDs = params.gridInfo.x + cellRelS * CELL_SIZE_M;
  let rootDu = params.gridInfo.y + cellRelU * CELL_SIZE_M;

  let toRoot = vec2<f32>(rootDs - frame.originToCamera.x, rootDu - frame.originToCamera.y);
  let horizDist = length(toRoot);
  let maxRangeM = params.gridInfo.z;
  if (horizDist > maxRangeM) {
    return culledVertex();
  }

  // Fast behind-camera cull keeping a 2.5 m collar around camera boots.
  let horizFwd = dot(toRoot, params.camFwd.xy);
  if (horizDist > 2.5 && horizFwd < params.camFwd.w * horizDist) {
    return culledVertex();
  }

  // Lookup 3x3 level-0 tile window (`cellRel / 128` -> tx, ty in 0..2).
  let tileCoord = vec2<f32>(cellRelS, cellRelU) * (1.0 / 128.0);
  let tx = clamp(i32(floor(tileCoord.x)), 0, 2);
  let ty = clamp(i32(floor(tileCoord.y)), 0, 2);
  let entry = params.tiles[ty * 3 + tx];
  if (entry.w < 0.0) {
    return culledVertex();
  }
  let layer = u32(entry.w);
  let tileUv = tileCoord - vec2<f32>(f32(tx), f32(ty));
  let atlasUv = entry.xy + tileUv * entry.z;

  let waterLevel = params.worldParams.x;
  let surface = sampleTerrainHeight(atlasUv.x * 64.0 + 1.0, atlasUv.y * 64.0 + 1.0, layer, waterLevel);
  let groundH = surface.x;
  let waterMask = surface.y;
  if (waterMask > 0.08 || groundH <= waterLevel + 0.02) {
    return culledVertex();
  }

  let camH = frame.cameraRing.z;
  let dist3d = length(vec3<f32>(toRoot.x, toRoot.y, groundH - camH));
  if (dist3d >= maxRangeM) {
    return culledVertex();
  }
  let fadeStartM = params.gridInfo.w;
  let fade = 1.0 - smoothstep(fadeStartM, maxRangeM, dist3d);
  if (fade <= 0.005) {
    return culledVertex();
  }

  let matUv = clamp((atlasUv * 64.0 + 0.5) * (1.0 / 65.0), vec2<f32>(MAT_UV_MIN), vec2<f32>(MAT_UV_MAX));
  let slope = textureSampleLevel(slopeTex, linearSampler, matUv, i32(layer), 0.0).rg;
  let matSample = textureSampleLevel(materialTex, linearSampler, matUv, i32(layer), 0.0);
  let slopeTan = length(slope);
  let matId = classifyMaterial(matSample);
  if (matId == params.matMeta.x) {
    return culledVertex();
  }

  // Select eligible species driven strictly by content parameters (material, slope, altitude, moisture).
  let spCount = min(params.gridDims.z, 8u);
  let matBit = 1u << matId;
  var weights: array<f32, 8>;
  var totalW = 0.0;
  let shoreBias = 1.0 - smoothstep(1.0, 26.0, groundH - waterLevel);
  let dryBias = smoothstep(12.0, 140.0, groundH - waterLevel);

  for (var i = 0u; i < spCount; i++) {
    let sp = params.species[i];
    let mask = bitcast<u32>(sp.meta1.w);
    var w = 0.0;
    if ((mask & matBit) != 0u && slopeTan <= sp.meta1.x && groundH >= sp.meta1.y && groundH <= sp.meta1.z) {
      let aff = sp.stem.w;
      let moisturePref = mix(1.0, 0.35 + 1.45 * shoreBias, max(0.0, aff)) *
        mix(1.0, 0.4 + 1.3 * dryBias, max(0.0, -aff));
      let colony = regionalPatchNoise(cs, cu, 307u + i * 59u);
      w = sp.meta0.x * moisturePref * (0.25 + 1.25 * colony);
    }
    weights[i] = w;
    totalW += w;
  }
  if (totalW <= 1e-6) {
    return culledVertex();
  }

  var chosenIdx = 0u;
  var accumW = 0.0;
  let targetW = speciesPickU * totalW;
  for (var i = 0u; i < spCount; i++) {
    accumW += weights[i];
    if (targetW <= accumW) {
      chosenIdx = i;
      break;
    }
  }
  let sp = params.species[chosenIdx];

  // Mean-preserving clumping modulation matching effectiveCellDensity in cell.ts.
  let clump = cellClumpNoise(cs, cu);
  let baseP = sp.meta0.x;
  let maxAmp = min(0.85, (1.0 - baseP) / max(baseP, 1e-5));
  let amp = sp.meta0.y * maxAmp;
  let effDensity = clamp(baseP * (1.0 + amp * (clump * 2.0 - 1.0)), 0.0, 1.0);
  if (spawnDraw >= effDensity) {
    return culledVertex();
  }

  // Shore softening: thin tufts subtly on damp shore margins.
  let shoreThin = smoothstep(0.25, 1.1, groundH - waterLevel);
  let clumpScale = 0.72 + 0.48 * clump;
  let cellHeightM = mix(sp.meta0.z, sp.meta0.w, heightU * heightU) * clumpScale * fade * shoreThin;
  if (cellHeightM < 0.015) {
    return culledVertex();
  }

  // Expand per-blade tuft properties inside the 0.5 m clump.
  let bladeIdx = in.bladeVert.x;
  let lv = in.bladeVert.y;
  let side = in.bladeVert.z;
  let radialScale = in.bladeVert.w;

  let bHash = hashCell2D(cs, cu, 131u + u32(bladeIdx) * 43u);
  let br0 = hashToUnit(bHash);
  let br1 = hashToUnit(hashU32(bHash ^ 0x9e3779b9u));
  let bAngle = angleU * TAU + bladeIdx * 2.0943951 + (br0 - 0.5) * 0.95;
  let facing = vec2<f32>(cos(bAngle), sin(bAngle));
  let across = vec2<f32>(-facing.y, facing.x);

  // Subtle tuft footprint inside the cell so blades cluster naturally around the cell anchor.
  let spreadR = radialScale * (0.08 + 0.08 * br1);
  let rootOffset = vec2<f32>(cos(bAngle + 0.7), sin(bAngle + 0.7)) * spreadR;
  let bladeS = rootDs + rootOffset.x;
  let bladeU = rootDu + rootOffset.y;

  let bladeHeight = cellHeightM * mix(0.76, 1.18, br1);
  let widthM = (0.032 + 0.018 * br0) * sp.leafA.w * fade;
  let w = widthM * (1.0 - lv * 0.88);

  // Continuous periodic wind gusts traveling across (s, u), anchored strictly at the root (lv=0).
  let timeS = params.worldParams.w;
  let windStr = params.worldParams.y;
  let gust = sin(timeS * 1.0 + cellRelS * 0.14 + cellRelU * 0.09);
  let wave = sin(timeS * 2.0 + bladeS * 0.42 + bladeU * 0.27 + gust * 1.4);
  let flutter = cos(timeS * 4.0 + bladeS * 1.15 - bladeU * 0.85) * 0.22;
  let windDisp = (0.28 + 0.24 * br0 + (wave * 0.24 + flutter * 0.08) * windStr) * lv * lv * bladeHeight;

  let localS = across.x * side * w + facing.x * windDisp;
  let localU = across.y * side * w + facing.y * windDisp;
  // Slight root sink (-0.02 m) keeps stems seated flush on sloped terrain triangles; blade droops smoothly.
  let localH = -0.02 + lv * bladeHeight * (1.0 - 0.24 * lv * lv * (0.6 + 0.6 * br0));

  // Follow exact slope tangent slightly along local offset so peripheral clump blades sit on ground.
  let slopeLift = dot(slope, rootOffset);
  let wpS = bladeS + localS;
  let wpU = bladeU + localU;
  let wpH = groundH + slopeLift + localH;

  // Cancellation-free inner-cylinder placement (matches terrain.wgsl verbatim).
  let dsCam = wpS - frame.originToCamera.x;
  let duCam = wpU - frame.originToCamera.y;
  let R = max(1000.0, frame.ring.x);
  let theta = dsCam / R;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;

  let camRelPos = vec3<f32>(
    dsCam * s1 - wpH * sinTheta,
    duCam,
    (wpH - camH) + dsCam * (s2 * sinHalf) - 2.0 * wpH * (sinHalf * sinHalf),
  );

  // Local normal blends blade facing curvature with terrain surface normal for cohesive meadows.
  let bladeLocalN = normalize(vec3<f32>(-facing.x * 0.65 + across.x * side * 0.35, -facing.y * 0.65 + across.y * side * 0.35, 0.65));
  let terrainLocalN = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));
  let blendedLocalN = normalize(mix(bladeLocalN, terrainLocalN, 0.45));
  let worldN = normalize(vec3<f32>(
    blendedLocalN.x * cosTheta - blendedLocalN.z * sinTheta,
    blendedLocalN.y,
    blendedLocalN.x * sinTheta + blendedLocalN.z * cosTheta,
  ));

  // Color drifts between leafA and leafB across regional clusters + per-clump tint; darkened near soil.
  let drift = regionalPatchNoise(cs, cu, 509u);
  let tint = clamp(mix(tintU, drift, 0.55) + (br0 - 0.5) * 0.18, 0.0, 1.0);
  var bladeCol = mix(sp.leafA.rgb, sp.leafB.rgb, tint) * mix(0.84, 1.18, br1);
  bladeCol = mix(sp.stem.rgb, bladeCol, smoothstep(0.0, 0.42, lv));

  let ao = mix(0.28, 1.05, sqrt(lv));

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.nrm = worldN;
  out.col = bladeCol;
  out.shading = vec4<f32>(lv, ao, sp.leafB.w, fade);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let V = normalize(-in.camRelPos);
  var N = normalize(in.nrm);
  // Two-sided translucent leaf normal orientation: keep lit from whichever side faces the camera.
  if (dot(N, V) < 0.0) {
    N = -N;
  }

  let L = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;
  let lv = in.shading.x;
  let ao = in.shading.y;
  let bloomAccent = in.shading.z;

  // Wrap-diffuse lets grass leaves scatter direct sunlight softly instead of hard lambertian clipping.
  let ndotl = max(dot(N, L), 0.0);
  let wrapDiffuse = max(0.0, (dot(N, L) + 0.38) / 1.38);

  // Subtle glossy cuticle sheen.
  let H = normalize(L + V);
  let ndoth = max(dot(N, H), 0.0);
  let spec = sunCol * (pow(ndoth, 28.0) * 0.09 * sunVis * lv);

  // Translucent backlit sunlight glow when looking into the star (design 33/34).
  let backPow = pow(max(dot(-V, L), 0.0), 3.0);
  let translucent = in.col * vec3<f32>(1.15, 1.25, 0.65) * sunCol * (backPow * sunVis * 0.48 * lv);

  let rawLuma = dot(in.col, vec3<f32>(0.2126, 0.7152, 0.0722));
  let brightTrim = mix(1.0, 0.78, smoothstep(0.32, 0.62, rawLuma)) * (1.0 + 0.05 * bloomAccent * lv);
  let alb = in.col * brightTrim;

  // Shared hemisphere ambient matching terrain.wgsl, scaled by sunVis and root-to-tip AO.
  let skyOcc = 0.52 + 0.48 * ndotl;
  let skyFill = vec3<f32>(0.15, 0.22, 0.34) * (0.12 + 0.88 * sunVis) * skyOcc;
  let groundFill = vec3<f32>(0.04, 0.035, 0.03) * (0.15 + 0.85 * sunVis);
  let hemi = mix(groundFill, skyFill, 0.5 + 0.5 * N.z);

  let diffuse = alb * sunCol * (wrapDiffuse * sunVis * 1.95);
  let color = (alb * hemi + diffuse + translucent + spec) * ao;
  return vec4<f32>(color, 1.0);
}
