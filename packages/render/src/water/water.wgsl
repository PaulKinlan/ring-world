// High-fidelity ring-world water shader (PASS_ORDER.water = 280, prepassKind = 'waterSurface').
// Composed with FRAME_UNIFORMS_WGSL, OCTAHEDRAL_WGSL, and reflection-at.wgsl.
//
// Supports two quality modes via `params.tuning.z`:
// - hero (> 0.5): 5-octave Gerstner waves, two-phase flow-mapped micro-ripples, screen-space
//   refraction of `sceneCopy` with Beer-Lambert depth absorption and dry-edge rejection,
//   SSR + sky-and-arch probe reflections via `reflectionAt(...)`, animated foam, Fresnel glint,
//   emissive glow, and far-distance fade back into terrain's water material.
// - laptop (<= 0.5): 2-octave Gerstner waves, single-phase flow ripples, tinted Beer-Lambert
//   depth fade (no refraction fetch), probe-only reflection via `sampleReflectionProbe(...)`,
//   foam, Fresnel glint, emissive glow, and far-distance fade.

// Pipeline-specialized boolean overrides allow Metal / Dawn to statically fold dead quality,
// emissive, sceneCopy refraction, and SSR branches while preserving uniform defaults for raw WGSL tests.
override W_IS_HERO: bool = true;
override W_HAS_EMISSIVE: bool = true;
override W_HAS_SCENE_COPY: bool = true;
override W_HAS_REFL: bool = true;
override W_CAN_FLY: bool = true;
override W_HAS_MICRO: bool = true;
override W_HW_DEPTH: bool = false;
override W_HAS_ONEILL_LIT: bool = true;
override W_HAS_FAR_LIT: bool = true;
override W_HAS_ICE: bool = true;

// Replaced with `enable f16;` + f16 aliases in WaterPass when `shader-f16` is supported.
alias wf16 = f32;
alias wvec2 = vec2<f32>;
alias wvec3 = vec3<f32>;
alias wvec4 = vec4<f32>;

struct WaterParams {
  // xyz: absorptionPerM (R, G, B), w: base roughness
  absorptionAndRoughness: vec4<f32>,
  // xyz: scatterRGB, w: waveScale (0..1)
  scatterAndWave: vec4<f32>,
  // xyz: foamRGB, w: wind wave gain
  foamAndWind: vec4<f32>,
  // xyz: emissiveRGB, w: animation time (s)
  emissiveAndTime: vec4<f32>,
  // x: farFadeStartM, y: farFadeEndM, z: isHero (1 or 0), w: hasSceneCopy (1 or 0)
  tuning: vec4<f32>,
  // x: flowCycleS, y: flowStrengthM, z: nearM (0.05), w: hasReflection (1 or 0)
  flowAndDepth: vec4<f32>,
  // x: slopeThreshold, y: speedThresholdMs, z: foamGain, w: foamBrightness (#325 rapids hook)
  rapids: vec4<f32>,
  // O'Neill Option B transparent window strips (0 on open rings & Option A continuous land):
  // x: bandPairs, y: bandPairs / circumferenceM, z: camera strip phase [0, 1), w: reserved
  oneillWindow: vec4<f32>,
};

struct WaterTileInstance {
  // xy: tile corner offset from floating origin (ds, du) in m; z: edgeM; w: layer index (as f32)
  originEdgeLayer: vec4<f32>,
  // xy: periodic 4096 m detail anchor (s, u) in m; z: tile waterKind hint; w: vertex grid step (m)
  detailOrigin: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> water: WaterParams;
@group(0) @binding(2) var<storage, read> waterTiles: array<WaterTileInstance>;
// 65x65xN rgba32float: (surfaceM, bedM, flowS, flowU)
@group(0) @binding(3) var surfaceBedTex: texture_2d_array<f32>;
// 65x65xN rgba8unorm: (coverage, kind / 255, slopeNorm, rapidsBoost)
@group(0) @binding(4) var waterMetaTex: texture_2d_array<f32>;
@group(0) @binding(5) var sceneCopyTex: texture_2d<f32>;
@group(0) @binding(6) var reflectionTex: texture_2d<f32>;
@group(0) @binding(7) var reflectionProbe: texture_2d<f32>;
@group(0) @binding(8) var reflectionSampler: sampler;
@group(0) @binding(9) var rippleTex: texture_2d<f32>;
@group(0) @binding(10) var rippleSampler: sampler;
@group(1) @binding(0) var sceneDepthTex: texture_depth_2d;

// Periodic detail domain matching tile.detailOrigin wrap (64 * TILE_BASE_M = 4096 m, #792).
const WATER_INV_DETAIL_PERIOD: f32 = 1.0 / 4096.0;
const WATER_TAU: f32 = 6.28318530718;
const WATER_LOG2E: f32 = 1.44269504;

struct GerstnerSpec {
  dir: vec2<f32>,
  dirSq: vec2<f32>,
  dirXY: f32,
  harmonics: vec2<f32>,
  nyqLo: f32,
  nyqHi: f32,
  k: f32,
  amplitudeM: f32,
  steepness: f32,
  sqrtKSpeed: f32,
};

// Each wave vector is quantized to exact integer harmonics (nx, ny) over 4096 m so
// wave phase, displacement, and normals are bit-continuous across ts0 = 0 and every 4096 m wrap.
const GERSTNER_WAVES = array<GerstnerSpec, 5>(
  GerstnerSpec(vec2<f32>(0.8592929, 0.5114839), vec2<f32>(0.7383843064308167, 0.2616157829761505), 0.43951448798179626, vec2<f32>(126.0, 75.0), 6.98345947265625, 13.9669189453125, 0.22493097186088562, 0.42, 0.34, 0.4742688834667206),
  GerstnerSpec(vec2<f32>(0.3794628, -0.925207), vec2<f32>(0.14399202167987823, 0.856007993221283), -0.35108163952827454, vec2<f32>(89.0, -217.0), 4.3659539222717285, 8.731907844543457, 0.3597830832004547, 0.25, 0.3, 0.6298101544380188),
  GerstnerSpec(vec2<f32>(-0.619217, 0.7852199), vec2<f32>(0.38342970609664917, 0.6165702939033508), -0.4862215220928192, vec2<f32>(-235.0, 298.0), 2.6982052326202393, 5.3964104652404785, 0.582163393497467, 0.14, 0.26, 0.8392959833145142),
  GerstnerSpec(vec2<f32>(0.9402486, -0.3404887), vec2<f32>(0.8840674161911011, 0.11593255400657654), -0.32014402747154236, vec2<f32>(602.0, -218.0), 1.5993597507476807, 3.1987195014953613, 0.9821407198905945, 0.075, 0.22, 1.1396846771240234),
  GerstnerSpec(vec2<f32>(-0.2501785, -0.9681997), vec2<f32>(0.06258928030729294, 0.9374106526374817), 0.24222274124622345, vec2<f32>(-277.0, -1072.0), 0.9248474836349487, 1.8496949672698975, 1.698438286781311, 0.038, 0.18, 1.5638898611068726),
);

struct VIn {
  // Reuse terrain's shared 65x65 grid + skirt vertex buffer (skirt vertices collapse cleanly).
  @location(0) gridPos: vec4<f32>,
};

struct PrepassVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRelAndAct: vec4<f32>,
  @location(1) worldCoordInfo: vec4<f32>,
  @location(2) flowDepthCov: vec4<f32>,
  // Unit macro wave normal packed in f16 (saves 6 B/frag TBDR interpolation on Metal 3, #736)
  @location(3) worldNormal: wvec3,
  @location(4) oneillBandPhase: f32,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // xyz: camRelPos, w: precomputed ripple detail activity (0..1)
  @location(0) camRelAndAct: vec4<f32>,
  // xy: worldCoord (m), z: precomputed flow speed (m/s), w: kindId
  @location(1) worldCoordInfo: vec4<f32>,
  // xy: flow (m/s), z: signed depth (surfaceM - bedM), w: wet coverage (0..1)
  @location(2) flowDepthCov: vec4<f32>,
  // Pre-rotated world-space macro wave normal packed in f16 (-6 B/frag TBDR bandwidth, #736)
  @location(3) worldNormal: wvec3,
  // Precomputed [0, 1] vertex foam drivers packed in f16 (-8 B/frag TBDR bandwidth, #736)
  @location(4) foamInfo: wvec4,
  // Continuous O'Neill Option B strip phase (fract >= 0.5 -> transparent window strip; 0 when inactive)
  @location(5) oneillBandPhase: f32,
};

fn sincSafeW(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 1e-2) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 / 120.0);
  }
  return sin(x) / x;
}

fn waveKindScaleW(kindId: u32) -> f32 {
  if (kindId == 1u) { return 1.0; }   // sea
  if (kindId == 2u) { return 0.42; }  // lake
  if (kindId == 3u) { return 0.14; }  // river
  if (kindId == 4u) { return 0.06; }  // stream
  return 0.0;
}

// Deep-winter still-water ice drive & coverage (docs/tasks/render-water-ice.md, choice SL4 / #5212).
// Consumes SEASON_LOOK_WGSL helpers (`seasonSnowOnFlat`, `seasonLeaf`, `seasonSnowLineM`).
// Strictly 0 at neutral (`snow = 0, leaf = 1, snowLineShiftM = 0`) and on flowing/open kinds
// (`sea`, `river`, `stream`), freezing shallow still-water shorelines before deeper centers.
const WATER_ICE_SNOW_LO: f32 = 0.35;
const WATER_ICE_SNOW_HI: f32 = 0.85;
const WATER_ICE_COLD_SHIFT_M: f32 = 600.0;

fn waterIceDriveW() -> f32 {
  let snow = clamp(seasonSnowOnFlat(1.0, 0.0), 0.0, 1.0);
  if (snow <= WATER_ICE_SNOW_LO) {
    return 0.0;
  }
  let leaf = clamp(seasonLeaf(), 0.0, 1.0);
  let shiftM = seasonSnowLineM(0.0);
  let snowTerm = smoothstep(WATER_ICE_SNOW_LO, WATER_ICE_SNOW_HI, snow);
  let coldShift = clamp(-shiftM / WATER_ICE_COLD_SHIFT_M, 0.0, 1.0);
  let coldCue = clamp(max(1.0 - leaf, coldShift), 0.0, 1.0);
  return snowTerm * (0.55 + 0.45 * coldCue);
}

fn waterIceFactorW(kindId: u32, speed: f32, depthM: f32, patchNoise: f32) -> f32 {
  if (kindId != 2u) {
    return 0.0;
  }
  let drive = waterIceDriveW();
  if (drive <= 1e-4) {
    return 0.0;
  }
  let stillMask = 1.0 - smoothstep(0.12, 0.45, max(0.0, speed));
  if (stillMask <= 1e-4) {
    return 0.0;
  }
  let depthNorm = clamp(max(0.0, depthM) / 5.0, 0.0, 1.0);
  let threshold = 0.08 + depthNorm * 0.62 + (clamp(patchNoise, 0.0, 1.0) - 0.5) * 0.16;
  return smoothstep(threshold - 0.10, threshold + 0.14, drive) * stillMask;
}

const WATER_RIPPLE_SCALE: f32 = 255.0 / 63.0;
const WATER_RIPPLE_BIAS: f32 = 128.0 / 63.0;

// Two-octave capillary ripple gradient sampled from precomputed seamless periodic texture
// (`rippleTex`, 64-cell period) with rotated 3-4-5 second octave for >2 km non-repeating detail.
// Single-octave ripple fetch used on laptop tier and >48 m distance where the 64 m octave is sub-texel.
fn rippleFieldGrad1Mip(p: vec2<f32>, mip: f32) -> wvec3 {
  let t0 = textureSampleLevel(rippleTex, rippleSampler, p * (1.0 / 128.0), mip);
  let g0 = wvec2(t0.gb) * wf16(WATER_RIPPLE_SCALE) - wf16(WATER_RIPPLE_BIAS);
  return wvec3(wf16(t0.r), g0 * wf16(0.52));
}

fn rippleFieldGradMip(p: vec2<f32>, mip: f32) -> wvec3 {
  // Soft mip bias smooths the 4-texel value-noise lattice zero-derivative seams so calm ponds
  // never show a static rotated crosshatch waffle in grazing reflections.
  let mip0 = min(mip + 0.45, 6.0);
  let mip1 = min(mip + 0.90, 6.0);
  let t0 = textureSampleLevel(rippleTex, rippleSampler, p * (1.0 / 128.0), mip0);
  let rot = vec2<f32>(p.x - 0.75 * p.y, 0.75 * p.x + p.y) + vec2<f32>(17.3, -9.1);
  let t1 = textureSampleLevel(rippleTex, rippleSampler, rot * (1.0 / 64.0), mip1);
  let g0 = wvec2(t0.gb) * wf16(WATER_RIPPLE_SCALE) - wf16(WATER_RIPPLE_BIAS);
  let g1 = wvec2(t1.gb) * wf16(WATER_RIPPLE_SCALE) - wf16(WATER_RIPPLE_BIAS);
  let gr1 = wvec2(g1.x + wf16(0.75) * g1.y, wf16(-0.75) * g1.x + g1.y);
  return wvec3(wf16(t0.r) * wf16(0.6) + wf16(t1.r) * wf16(0.4), g0 * wf16(0.36) + gr1 * wf16(0.24));
}

fn rippleFieldGrad(p: vec2<f32>) -> wvec3 {
  return rippleFieldGradMip(p, 0.0);
}

fn gerstnerStep(
  w: GerstnerSpec,
  effAmpScale: f32,
  vertexStepM: f32,
  fracCoord: vec2<f32>,
  sqrtG: f32,
  timeS: f32,
  waveCountF: f32,
  invN: f32,
  disp: ptr<function, vec3<f32>>,
  tS: ptr<function, vec3<f32>>,
  bU: ptr<function, vec3<f32>>,
  crest: ptr<function, f32>,
  computeFoam: bool,
) {
  // Attenuate wavelengths below 2x vertex spacing to eliminate Nyquist moire on coarse LOD tiles (#792).
  let nyquist = 1.0 - smoothstep(w.nyqLo, w.nyqHi, vertexStepM);
  let a = w.amplitudeM * effAmpScale * nyquist;
  if (a <= 1e-5) {
    return;
  }
  let omega = sqrtG * w.sqrtKSpeed;
  let wa = w.k * a;
  let q = min(w.steepness, 0.7 / max(1e-4, wa * waveCountF));
  let ph = fract(dot(w.harmonics, fracCoord)) * WATER_TAU - omega * timeS;
  let cp = cos(ph);
  let sp = sin(ph);
  let qa = q * a;
  let qwaSp = q * wa * sp;
  let xyQwaSp = w.dirXY * qwaSp;
  (*disp).x += w.dir.x * qa * cp;
  (*disp).y += w.dir.y * qa * cp;
  (*disp).z += a * sp;
  (*tS).x -= w.dirSq.x * qwaSp;
  (*tS).y -= xyQwaSp;
  (*tS).z += w.dir.x * wa * cp;
  (*bU).x -= xyQwaSp;
  (*bU).y -= w.dirSq.y * qwaSp;
  (*bU).z += w.dir.y * wa * cp;
  if (computeFoam) {
    (*crest) += max(0.0, sp) * invN * clamp(effAmpScale * nyquist * 1.6, 0.0, 1.0);
  }
}

fn safeNormalizeWater(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-8)), len2 > 1e-8);
}

fn safeNormalizeWater16(v: wvec3, fallback: wvec3) -> wvec3 {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, wf16(1e-4))), len2 > wf16(1e-4));
}

fn computeWaterVert(in: VIn, instIdx: u32, computeFoam: bool) -> VOut {
  let tile = waterTiles[instIdx];
  let layer = i32(tile.originEdgeLayer.w + 0.5);
  let gx = clamp(i32(round(in.gridPos.x)), 0, 64);
  let gy = clamp(i32(round(in.gridPos.y)), 0, 64);

  let sb = textureLoad(surfaceBedTex, vec2<i32>(gx, gy), layer, 0);
  let metaSample = textureLoad(waterMetaTex, vec2<i32>(gx, gy), layer, 0);

  let surfaceM = sb.x;
  let bedM = sb.y;
  let depthM = surfaceM - bedM;
  let cov = metaSample.r;
  let kindId = u32(max(round(metaSample.g * 255.0), 0.0));
  // Collapse far-dry non-apron vertices (kind == 0) immediately before Gerstner/cylinder math.
  // Keep 1-ring shoreline bank aprons (cov == 0, kind > 0) even on steep cliffs/fjords where
  // depthM < -12 m so shoreline triangles never collapse into rectangular stair-steps (#1049).
  if (cov <= 0.0 && kindId == 0u) {
    var dryOut: VOut;
    dryOut.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
    return dryOut;
  }

  let normPos = vec2<f32>(f32(gx), f32(gy)) * (1.0 / 64.0);
  let edgeM = tile.originEdgeLayer.z;
  let worldCoord = tile.detailOrigin.xy + normPos * edgeM;
  let flow = sb.zw;

  let baseDs = (tile.originEdgeLayer.x + normPos.x * edgeM) - frame.originToCamera.x;
  let baseDu = (tile.originEdgeLayer.y + normPos.y * edgeM) - frame.originToCamera.y;
  let vsDistSq = baseDs * baseDs + baseDu * baseDu;

  let flowSq = dot(flow, flow);
  let speed = select(0.0, sqrt(flowSq), flowSq > 1e-8);
  let vertIce = select(
    0.0,
    waterIceFactorW(kindId, speed, depthM, 0.5),
    W_HAS_ICE && kindId == 2u && frame.season.z > WATER_ICE_SNOW_LO,
  );
  let liquidScale = 1.0 - vertIce;
  let kindScale = waveKindScaleW(kindId);
  var disp = vec3<f32>(0.0);
  var waveN = vec3<f32>(0.0, 0.0, 1.0);
  var crest: f32 = 0.0;
  var hasWave = false;
  if (vsDistSq < 67600.0 && depthM > 0.0 && cov > 0.0 && liquidScale > 1e-4) {
    let shoreDamp = smoothstep(0.0, 3.2, depthM) * cov;
    let ampScale = water.scatterAndWave.w * water.foamAndWind.w * kindScale * shoreDamp * liquidScale;
    if (ampScale > 1e-4) {
      let waveDistFade = 1.0 - smoothstep(110.0, 260.0, sqrt(vsDistSq));
      let effAmpScale = ampScale * waveDistFade;
      if (effAmpScale > 1e-4) {
        let isHero = W_IS_HERO && (water.tuning.z > 0.5);
        let waveCountF = select(2.0, 5.0, isHero);
        let invN = 1.0 / waveCountF;
        let sqrtG = sqrt(max(0.5, frame.ring.w * 9.80665));
        let timeS = water.emissiveAndTime.w;
        let vertexStepM = max(1.0, tile.detailOrigin.w);
        let fracCoord = fract(worldCoord * WATER_INV_DETAIL_PERIOD);
        var tS = vec3<f32>(1.0, 0.0, 0.0);
        var bU = vec3<f32>(0.0, 1.0, 0.0);
        gerstnerStep(GERSTNER_WAVES[0], effAmpScale, vertexStepM, fracCoord, sqrtG, timeS, waveCountF, invN, &disp, &tS, &bU, &crest, computeFoam);
        gerstnerStep(GERSTNER_WAVES[1], effAmpScale, vertexStepM, fracCoord, sqrtG, timeS, waveCountF, invN, &disp, &tS, &bU, &crest, computeFoam);
        if (isHero && vsDistSq <= 57600.0 && kindId <= 2u) {
          gerstnerStep(GERSTNER_WAVES[2], effAmpScale, vertexStepM, fracCoord, sqrtG, timeS, waveCountF, invN, &disp, &tS, &bU, &crest, computeFoam);
          gerstnerStep(GERSTNER_WAVES[3], effAmpScale, vertexStepM, fracCoord, sqrtG, timeS, waveCountF, invN, &disp, &tS, &bU, &crest, computeFoam);
          gerstnerStep(GERSTNER_WAVES[4], effAmpScale, vertexStepM, fracCoord, sqrtG, timeS, waveCountF, invN, &disp, &tS, &bU, &crest, computeFoam);
        }
        // Prevent steep nearshore Gerstner wave troughs from clipping the bed.
        disp.z = max(disp.z, -max(0.0, depthM - 0.18));
        waveN = safeNormalizeWater(cross(tS, bU), vec3<f32>(0.0, 0.0, 1.0));
        hasWave = true;
      }
    }
  }

  let ds = baseDs + disp.x;
  let du = baseDu + disp.y;
  // Pull skirt ring slightly below water level without extending dry quads above the bank.
  let finalH = surfaceM + disp.z - in.gridPos.z * 0.02;
  let camH = frame.cameraRing.z;

  let R = max(1000.0, frame.ring.x);
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafeW(theta);
  let s2 = sincSafeW(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;

  let camRelPos = vec3<f32>(
    ds * s1 - finalH * sinTheta,
    du,
    (finalH - camH) + ds * (s2 * sinHalf) - 2.0 * finalH * (sinHalf * sinHalf),
  );

  let activity =
    max(water.scatterAndWave.w * (0.35 + 0.65 * kindScale), clamp(speed * 0.38, 0.0, 1.0)) *
    liquidScale;
  var worldN = vec3<f32>(-sinTheta, 0.0, cosTheta);
  if (hasWave) {
    worldN = safeNormalizeWater(
      vec3<f32>(
        waveN.x * cosTheta - waveN.z * sinTheta,
        waveN.y,
        waveN.x * sinTheta + waveN.z * cosTheta,
      ),
      vec3<f32>(0.0, 0.0, 1.0),
    );
  }
  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelAndAct = vec4<f32>(camRelPos, activity);
  out.worldCoordInfo = vec4<f32>(worldCoord, speed, f32(kindId));
  out.flowDepthCov = vec4<f32>(flow, depthM, cov);
  out.worldNormal = wvec3(worldN);
  out.oneillBandPhase = select(
    0.0,
    water.oneillWindow.z + ds * water.oneillWindow.y,
    water.oneillWindow.x > 0.5,
  );
  if (computeFoam) {
    let speedMask = smoothstep(water.rapids.y, water.rapids.y + 2.5, speed);
    let dropMask = smoothstep(water.rapids.x, water.rapids.x + 0.19, metaSample.b * 0.35);
    let crestMask = select(wf16(0.0), wf16(smoothstep(0.55, 1.0, crest)), hasWave);
    out.foamInfo = wvec4(wf16(speedMask), wf16(dropMask), crestMask, wf16(metaSample.a));
  } else {
    out.foamInfo = wvec4(wf16(0.0));
  }
  return out;
}

@vertex
fn vs(
  in: VIn,
  @builtin(vertex_index) vi: u32,
  @builtin(instance_index) instIdx: u32,
) -> VOut {
  var out = computeWaterVert(in, instIdx, true);
  if (instIdx == 0u && vi == 0u) {
    // Vertex-stage dependency fence stops Metal 3 TBDR from starting WaterPass before upstream depth/copy/SSR complete.
    let dFence = textureLoad(sceneDepthTex, vec2<i32>(0), 0);
    let cFence = textureLoad(sceneCopyTex, vec2<i32>(0), 0).a;
    let rFence = textureLoad(reflectionTex, vec2<i32>(0), 0).a;
    if (dFence + cFence + rFence < -1e20) {
      out.pos.w += 1.0;
    }
  }
  return out;
}

@vertex
fn vsPrepass(in: VIn, @builtin(instance_index) instIdx: u32) -> PrepassVOut {
  let full = computeWaterVert(in, instIdx, false);
  var out: PrepassVOut;
  out.pos = full.pos;
  out.camRelAndAct = full.camRelAndAct;
  out.worldCoordInfo = full.worldCoordInfo;
  out.flowDepthCov = full.flowDepthCov;
  out.worldNormal = full.worldNormal;
  out.oneillBandPhase = full.oneillBandPhase;
  return out;
}

struct MotionVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRelAndAct: vec4<f32>,
  @location(1) flowDepthCov: vec4<f32>,
  @location(2) oneillBandPhase: f32,
  @location(3) prevUvClip: vec3<f32>,
};

struct WaterMotionReactiveOut {
  @location(0) motion: vec2<f32>,
  @location(1) reactive: f32,
};

@vertex
fn vsMotion(in: VIn, @builtin(instance_index) instIdx: u32) -> MotionVOut {
  let full = computeWaterVert(in, instIdx, false);
  let camRelPos = full.camRelAndAct.xyz;
  let pc = frame.prevViewProj * vec4<f32>(camRelPos, 1.0);
  let halfW = pc.w * 0.5;
  var out: MotionVOut;
  out.pos = full.pos;
  out.camRelAndAct = full.camRelAndAct;
  out.flowDepthCov = full.flowDepthCov;
  out.oneillBandPhase = full.oneillBandPhase;
  out.prevUvClip = vec3<f32>(pc.x * 0.5 + halfW, halfW - pc.y * 0.5, pc.w);
  return out;
}

fn waterMotionDiscardAndFade(in: MotionVOut) -> f32 {
  let cov = in.flowDepthCov.w;
  let depthM = in.flowDepthCov.z;
  if (cov <= 0.05 || depthM <= 0.08) {
    discard;
  }
  if (W_HAS_ONEILL_PREPASS && water.oneillWindow.x > 0.5 && fract(in.oneillBandPhase) >= 0.5) {
    discard;
  }
  var farFade = 1.0;
  if (W_HAS_FAR_PREPASS) {
    let camRelPos = in.camRelAndAct.xyz;
    let farDistSq = dot(camRelPos.xy, camRelPos.xy);
    let farStart = max(water.tuning.x, 0.0);
    let farEnd = max(water.tuning.y, farStart + 1.0);
    if (farDistSq >= farEnd * farEnd) {
      discard;
    }
    if (water.tuning.x <= 0.0 || farDistSq > farStart * farStart) {
      farFade = 1.0 - smoothstep(farStart, farEnd, sqrt(farDistSq));
      if (farFade <= 0.02) {
        discard;
      }
    }
  }
  return farFade;
}

fn computeWaterScreenMotion(in: MotionVOut) -> vec2<f32> {
  let invInternal = select(
    frame.viewport.zw,
    frame.internalSize.zw,
    frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5,
  );
  let curUv = in.pos.xy * invInternal - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  if (in.prevUvClip.z > 1e-6) {
    return curUv - in.prevUvClip.xy / in.prevUvClip.z;
  }
  return vec2<f32>(2.0, 2.0);
}

fn computeWaterReactive(in: MotionVOut, farFade: f32) -> f32 {
  let depthReact = smoothstep(0.08, 0.65, in.flowDepthCov.z);
  let covReact = smoothstep(0.05, 0.45, in.flowDepthCov.w);
  let act = clamp(in.camRelAndAct.w, 0.0, 1.0);
  return clamp((0.35 + 0.50 * act) * depthReact * covReact * farFade, 0.0, 0.9);
}

@fragment
fn fsMotion(in: MotionVOut) -> @location(0) vec2<f32> {
  if (waterMotionDiscardAndFade(in) <= 0.0) {
    discard;
  }
  return computeWaterScreenMotion(in);
}

@fragment
fn fsReactive(in: MotionVOut) -> @location(0) f32 {
  let farFade = waterMotionDiscardAndFade(in);
  return computeWaterReactive(in, farFade);
}

@fragment
fn fsMotionReactive(in: MotionVOut) -> WaterMotionReactiveOut {
  let farFade = waterMotionDiscardAndFade(in);
  var out: WaterMotionReactiveOut;
  out.motion = computeWaterScreenMotion(in);
  out.reactive = computeWaterReactive(in, farFade);
  return out;
}

// Two-octave mipmapped distant ocean-swell gradient & foam noise (#1049), plus a 3rd
// non-orthogonal `(3, -2) / 4096` octave when flying (`flyFactor > 0.001`) so lakes, bays,
// and oceans viewed from 300–1,500 m AGL stay crisp and organic without grid tiling.
// Every octave uses exact integer harmonics over the 4096 m periodic detail domain so
// swells remain bit-continuous across ts0 = 0 and every 4096 m tile wrap.
fn evaluateMacroSwell(
  worldCoord: vec2<f32>,
  effFlow: vec2<f32>,
  timeS: f32,
  distM: f32,
  flyFactor: f32,
  isHero: bool,
) -> wvec3 {
  let distMipRelax = smoothstep(1800.0, 6000.0, distM);
  let mipScale = mix(1.0, mix(0.52, 1.0, distMipRelax), flyFactor);
  let baseMip = log2(max(distM * 0.0022 * mipScale, 1e-4));
  let mipA = clamp(baseMip, 0.0, mix(4.5, mix(3.0, 5.5, distMipRelax), flyFactor));
  // Exact log2(0.0008 / 0.0022) = -1.4594316 avoids a second log2() on every mid/far ocean pixel (#736).
  let mipB = clamp(baseMip - 1.4594316, 0.0, mix(4.0, mix(2.8, 5.0, distMipRelax), flyFactor));
  let driftA = effFlow * (timeS * 1.15);
  let uvA = (worldCoord - driftA) * (4.0 * WATER_INV_DETAIL_PERIOD);
  let rotCoord = vec2<f32>(worldCoord.x - worldCoord.y, worldCoord.x + worldCoord.y);
  let rotDrift = vec2<f32>(effFlow.x - effFlow.y, effFlow.x + effFlow.y) * (timeS * 0.65);
  let uvB = (rotCoord - rotDrift) * WATER_INV_DETAIL_PERIOD;

  // Issue both macro-swell texture fetches back-to-back to hide latency on Apple Metal 3.
  let tA = textureSampleLevel(rippleTex, rippleSampler, uvA, mipA);
  let tB = textureSampleLevel(rippleTex, rippleSampler, uvB, mipB);
  let gA = wvec2(tA.gb) * wf16(WATER_RIPPLE_SCALE) - wf16(WATER_RIPPLE_BIAS);
  let gB = wvec2(tB.gb) * wf16(WATER_RIPPLE_SCALE) - wf16(WATER_RIPPLE_BIAS);
  let grB = wvec2(gB.x + gB.y, -gB.x + gB.y) * wf16(0.70710678);

  var h = wf16(tA.r) * wf16(0.55) + wf16(tB.r) * wf16(0.45);
  var grad = gA * wf16(0.58) + grB * wf16(0.42);

  if (isHero && flyFactor > 0.001 && distM < 2200.0) {
    // 3rd non-orthogonal `(3, -2)` / `(2, 3)` harmonic breaks diagonal tiling at 300–1,500 m AGL.
    let skewCoord = vec2<f32>(
      3.0 * worldCoord.x - 2.0 * worldCoord.y,
      2.0 * worldCoord.x + 3.0 * worldCoord.y,
    );
    let skewDrift = vec2<f32>(
      3.0 * effFlow.x - 2.0 * effFlow.y,
      2.0 * effFlow.x + 3.0 * effFlow.y,
    ) * (timeS * 0.85);
    let uvC = (skewCoord - skewDrift) * WATER_INV_DETAIL_PERIOD + vec2<f32>(0.37, 0.61);
    let mipC = clamp(log2(max(distM * 0.0014, 1e-4)), 0.0, 3.2);
    let tC = textureSampleLevel(rippleTex, rippleSampler, uvC, mipC);
    let gC = wvec2(tC.gb) * wf16(WATER_RIPPLE_SCALE) - wf16(WATER_RIPPLE_BIAS);
    // Rotate gradient back by transpose of [[3, -2], [2, 3]] / sqrt(13).
    let grC = wvec2(
      wf16(0.8320503) * gC.x + wf16(0.5547002) * gC.y,
      wf16(-0.5547002) * gC.x + wf16(0.8320503) * gC.y,
    );
    let wC = wf16(0.32 * flyFactor);
    h = mix(h, wf16(tC.r), wC);
    grad = grad * (wf16(1.0) - wC * wf16(0.45)) + grC * (wC * wf16(1.35));
  }

  return wvec3(h, grad);
}

fn evaluateSurfaceDetail(in: VOut, distM: f32, kindIdFs: u32, flyFactor: f32, isHero: bool) -> wvec4 {
  // Returns (normal.x, normal.y, normal.z, foamNoise01) in camera-relative local frame.
  let flow = in.flowDepthCov.xy;
  let speed = in.worldCoordInfo.z;
  let worldCoord = in.worldCoordInfo.xy;
  let timeS = water.emissiveAndTime.w;
  let windVel = frame.wind.xy * 0.12 + vec2<f32>(0.22, 0.14);
  let effFlow = select(windVel, flow, speed > 0.05);

  var nXY = in.worldNormal.xy;
  var foamNoise = wf16(0.5);
  var hasMicro = false;

  let microCutoff = select(72.0, 110.0, isHero);
  if (W_HAS_MICRO && distM < microCutoff) {
    let distFade = wf16(1.0 - smoothstep(select(20.0, 28.0, isHero), microCutoff, distM));
    let cycleS = max(0.5, water.flowAndDepth.x);
    let strengthM = water.flowAndDepth.y;
    let mip = clamp(log2(max(1.0, distM * 0.04)), 0.0, 6.0);

    var rSample: wvec3;
    // Two-phase flow-map crossfading prevents UV shear on flowing rivers; uniform wind drift
    // over calm lakes/seas scrolls cleanly with a single ripple pair (-60% ripple texture fetches).
    if (isHero && distM < 75.0 && speed > 0.05) {
      let jitter = textureSampleLevel(rippleTex, rippleSampler, worldCoord * (1.0 / 512.0), mip).a * 0.35;
      let t = timeS / cycleS + jitter;
      let p0 = fract(t);
      let p1 = fract(t + 0.5);
      let w0 = wf16(1.0 - abs(2.0 * p0 - 1.0));
      let w1 = wf16(1.0) - w0;
      let d0 = (p0 - 0.5) * strengthM;
      let d1 = (p1 - 0.5) * strengthM;
      let s0 = rippleFieldGradMip(worldCoord - effFlow * d0, mip);
      let s1 = rippleFieldGradMip(worldCoord - effFlow * d1, mip);
      rSample = s0 * w0 + s1 * w1;
    } else if (isHero && distM < 48.0) {
      let offset = effFlow * (timeS * 0.28);
      rSample = rippleFieldGradMip(worldCoord - offset, mip);
    } else {
      let offset = effFlow * (timeS * 0.28);
      rSample = rippleFieldGrad1Mip(worldCoord - offset, mip);
    }

    let bumpAmp = wf16(in.camRelAndAct.w * 0.24) * distFade;
    nXY -= rSample.yz * bumpAmp;
    foamNoise = rSample.x;
    hasMicro = true;
  }

  // Blend into seamless 4096 m-periodic macro ocean swells beyond 55 m so mid/far bays and
  // open sea keep living wave normals, sky reflections, and broken surf foam (#1049).
  let macroStart = select(38.0, 55.0, isHero);
  if (distM > macroStart) {
    let macroFade = wf16(smoothstep(macroStart, select(100.0, 150.0, isHero), distM));
    let macroSwell = evaluateMacroSwell(worldCoord, effFlow, timeS, distM, flyFactor, isHero);
    let kindScaleH = wf16(waveKindScaleW(kindIdFs));
    let depthMaskH =
      wf16(0.25) + wf16(0.75) * smoothstep(wf16(0.0), wf16(4.0), wf16(min(max(in.flowDepthCov.z, 0.0), 8.0)));
    let camAboveSwell = max(-in.camRelAndAct.z, 0.0);
    let highAltCalm = 1.0 - smoothstep(1000.0, 2400.0, camAboveSwell);
    let distSwellCalm = 1.0 - smoothstep(2600.0, 11000.0, distM);
    let flyH = wf16(flyFactor * distSwellCalm * highAltCalm);
    let farCalmH = wf16(0.25 + 0.75 * distSwellCalm * highAltCalm);
    let altSwellGainH = wf16(1.0) + wf16(0.65) * flyH;
    let macroAmp =
      wf16(in.camRelAndAct.w) *
      (wf16(0.08) + wf16(0.20) * kindScaleH) *
      depthMaskH *
      farCalmH *
      altSwellGainH *
      macroFade;
    nXY -= macroSwell.yz * macroAmp;
    foamNoise = select(macroSwell.x, mix(foamNoise, macroSwell.x, macroFade), hasMicro);
  }

  let worldN = safeNormalizeWater16(
    wvec3(nXY.x, nXY.y, in.worldNormal.z),
    wvec3(wf16(0.0), wf16(0.0), wf16(1.0)),
  );
  return wvec4(worldN, foamNoise);
}

// Lightweight normal evaluator for `fsPrepass` (#794): `waterSurface` stores octahedral
// normals for ReflectionsPass / SSR and does not consume `foamNoise`. Smoothly crossfades
// near capillary ripples (< 110 m) into distant macro ocean swells (> 55 m) so SSR never
// exhibits a hard distance-ring seam (#1194).
override W_HAS_ONEILL_PREPASS: bool = true;
override W_HAS_FAR_PREPASS: bool = true;
override W_PREPASS_DISCARD: bool = true;

fn octEncodeWater16(n: wvec3) -> wvec2 {
  let invL1 = wf16(1.0) / max(abs(n.x) + abs(n.y) + abs(n.z), wf16(1e-4));
  var p = n.xy * invL1;
  if (n.z < wf16(0.0)) {
    let sx = select(wf16(-1.0), wf16(1.0), p.x >= wf16(0.0));
    let sy = select(wf16(-1.0), wf16(1.0), p.y >= wf16(0.0));
    p = (wvec2(wf16(1.0)) - abs(p.yx)) * wvec2(sx, sy);
  }
  return clamp(p * wf16(0.5) + wf16(0.5), wvec2(wf16(0.0)), wvec2(wf16(1.0)));
}

fn evaluatePrepassWaterNormal(in: PrepassVOut, distSq: f32) -> wvec3 {
  let flow = in.flowDepthCov.xy;
  let speed = in.worldCoordInfo.z;
  let worldCoord = in.worldCoordInfo.xy;
  let timeS = water.emissiveAndTime.w;
  let windVel = frame.wind.xy * 0.12 + vec2<f32>(0.22, 0.14);
  let effFlow = select(windVel, flow, speed > 0.05);
  let invDist = inverseSqrt(max(distSq, 1e-8));
  let distM = distSq * invDist;
  var nXY = in.worldNormal.xy;
  let prepassKind = waveKindScaleW(u32(max(round(in.worldCoordInfo.w), 0.0)));

  if (W_HAS_MICRO && distSq < 12100.0) {
    let distFade = wf16(1.0 - smoothstep(28.0, 110.0, distM));
    // Keep prepass reflection normals smooth across calm inland ponds so 8-bit octahedral
    // quantization in waterSurface does not scatter quarter-res SSR rays into a crosshatch.
    let mip = clamp(log2(max(1.0, distM * 0.04)) + 1.0, 0.75, 6.0);
    let rippleP = worldCoord - effFlow * (timeS * 0.28);
    var rSample: wvec3;
    if (distSq < 2304.0) {
      rSample = rippleFieldGradMip(rippleP, mip);
    } else {
      rSample = rippleFieldGrad1Mip(rippleP, mip);
    }
    let calmScale = 0.45 + 0.55 * max(prepassKind, clamp(speed * 0.4, 0.0, 1.0));
    let bumpAmp = wf16(in.camRelAndAct.w * 0.16 * calmScale) * distFade;
    nXY -= rSample.yz * bumpAmp;
  }

  if (distSq > 3025.0) {
    let macroFade = wf16(smoothstep(55.0, 110.0, distM));
    let rotCoord = vec2<f32>(worldCoord.x - worldCoord.y, worldCoord.x + worldCoord.y);
    let rotDrift = vec2<f32>(effFlow.x - effFlow.y, effFlow.x + effFlow.y) * (timeS * 0.65);
    let uvB = (rotCoord - rotDrift) * WATER_INV_DETAIL_PERIOD;
    let mipB = clamp(log2(distM * 0.0012), 0.0, 4.0);
    let tB = textureSampleLevel(rippleTex, rippleSampler, uvB, mipB);
    let gB = wvec2(tB.gb) * wf16(WATER_RIPPLE_SCALE) - wf16(WATER_RIPPLE_BIAS);
    let grB = wvec2(gB.x + gB.y, -gB.x + gB.y) * wf16(0.70710678);
    let prepassFlyH = select(
      wf16(0.0),
      smoothstep(wf16(40.0), wf16(320.0), wf16(min(max(-in.camRelAndAct.z, 0.0), 512.0))),
      W_CAN_FLY,
    );
    let macroAmp =
      wf16(in.camRelAndAct.w) *
      (wf16(0.08) + wf16(0.16) * wf16(prepassKind)) *
      (wf16(1.0) + wf16(0.45) * prepassFlyH) *
      macroFade;
    nXY -= grB * macroAmp;
  }

  return safeNormalizeWater16(
    wvec3(nXY.x, nXY.y, in.worldNormal.z),
    wvec3(wf16(0.0), wf16(0.0), wf16(1.0)),
  );
}

struct WaterPrepassOut {
  @location(0) waterDepth: f32,
  @location(1) waterSurface: vec4<f32>,
};

// Depth-tested read-only prepass output matching #349 split targets (decision
// 2026-12-08-water-surface-depth-precision): colour 0 is reversed-Z clip depth (`r32float`,
// 0 where dry); colour 1 is `rgba8unorm` (`.rg` = octahedral normal, `.b` = base roughness,
// `.a` = encoded water kind/flags, 0 where dry).
@fragment
fn fsPrepass(in: PrepassVOut) -> WaterPrepassOut {
  if (W_PREPASS_DISCARD) {
    if (in.flowDepthCov.w <= 0.02 || in.flowDepthCov.z <= 0.0) {
      discard;
    }
    if (W_HAS_ONEILL_PREPASS && water.oneillWindow.x > 0.5 && fract(in.oneillBandPhase) >= 0.5) {
      discard;
    }
  }
  let camRelPos = in.camRelAndAct.xyz;
  if (W_PREPASS_DISCARD && W_HAS_FAR_PREPASS) {
    let farDistSq = dot(camRelPos.xy, camRelPos.xy);
    let farStart = max(water.tuning.x, 0.0);
    let farEnd = max(water.tuning.y, farStart + 1.0);
    if (farDistSq >= farEnd * farEnd) {
      discard;
    }
    if (water.tuning.x <= 0.0 || farDistSq > farStart * farStart) {
      let farAlpha = 1.0 - smoothstep(farStart, farEnd, sqrt(farDistSq));
      if (farAlpha <= 0.01) {
        discard;
      }
    }
  }
  let worldN = evaluatePrepassWaterNormal(in, dot(camRelPos, camRelPos));
  let kindByte = max(1.0, round(in.worldCoordInfo.w));
  let prepassKindId = u32(max(round(in.worldCoordInfo.w), 0.0));
  var prepassN = worldN;
  var prepassRough = clamp(water.absorptionAndRoughness.w, 0.0, 1.0);
  if (W_HAS_ICE && prepassKindId == 2u && frame.season.z > WATER_ICE_SNOW_LO) {
    let prepassIce = waterIceFactorW(prepassKindId, in.worldCoordInfo.z, in.flowDepthCov.z, 0.5);
    if (prepassIce > 0.001) {
      prepassN = safeNormalizeWater16(
        mix(worldN, in.worldNormal, wf16(prepassIce)),
        in.worldNormal,
      );
      prepassRough = mix(prepassRough, 0.24, prepassIce);
    }
  }
  var out: WaterPrepassOut;
  out.waterDepth = in.pos.z;
  out.waterSurface = vec4<f32>(
    vec2<f32>(octEncodeWater16(prepassN)),
    prepassRough,
    (kindByte + 0.5) / 16.0,
  );
  return out;
}

// 4-tap diagonal bilinear filter over `reflectionTex` removes quarter/checker-trace SSR dither
// on calm mirror water while rejecting dry `0.0` bank texels so shorelines stay halo-free.
fn sampleSmoothWaterReflection(
  uv: vec2<f32>,
  reflectDir: vec3<f32>,
  roughness: f32,
  invSize: vec2<f32>,
) -> wvec3 {
  let d = invSize * 1.25;
  let s0 = wvec4(textureSampleLevel(reflectionTex, reflectionSampler, uv + vec2<f32>(-d.x, -d.y), 0.0));
  let s1 = wvec4(textureSampleLevel(reflectionTex, reflectionSampler, uv + vec2<f32>(d.x, -d.y), 0.0));
  let s2 = wvec4(textureSampleLevel(reflectionTex, reflectionSampler, uv + vec2<f32>(-d.x, d.y), 0.0));
  let s3 = wvec4(textureSampleLevel(reflectionTex, reflectionSampler, uv + vec2<f32>(d.x, d.y), 0.0));
  let ones = wvec4(wf16(1.0));
  let w0 = select(wf16(0.0), wf16(1.0), dot(s0, ones) > wf16(1e-4));
  let w1 = select(wf16(0.0), wf16(1.0), dot(s1, ones) > wf16(1e-4));
  let w2 = select(wf16(0.0), wf16(1.0), dot(s2, ones) > wf16(1e-4));
  let w3 = select(wf16(0.0), wf16(1.0), dot(s3, ones) > wf16(1e-4));
  let wSum = w0 + w1 + w2 + w3;
  if (wSum <= wf16(0.5)) {
    let p = sampleReflectionProbe(reflectDir, roughness);
    return wvec3(min(select(vec3<f32>(0.0), p, p >= vec3<f32>(0.0)), vec3<f32>(64.0)));
  }
  let invWSum = wf16(1.0) / wSum;
  let ssr = (s0 * w0 + s1 * w1 + s2 * w2 + s3 * w3) * invWSum;
  let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0;
  let inBounds = select(
    wf16(1.0),
    wf16(1.0 - smoothstep(0.92, 1.0, edge)),
    edge > 0.92,
  );
  let weight = clamp(ssr.a, wf16(0.0), wf16(1.0)) * inBounds;
  let ssrRgb = min(select(wvec3(wf16(0.0)), ssr.rgb, ssr.rgb >= wvec3(wf16(0.0))), wvec3(wf16(64.0)));
  if (weight >= wf16(0.999)) {
    return ssrRgb;
  }
  let pRaw = sampleReflectionProbe(reflectDir, roughness);
  let probe = wvec3(min(select(vec3<f32>(0.0), pRaw, pRaw >= vec3<f32>(0.0)), vec3<f32>(64.0)));
  let mixed = mix(probe, ssrRgb, weight);
  return min(select(wvec3(wf16(0.0)), mixed, mixed >= wvec3(wf16(0.0))), wvec3(wf16(64.0)));
}

// Hue-preserving NaN/+Inf-safe HDR headroom clamp (WATER_HDR_CAP = 6.0) keeping star glints vivid
// without Metal 3 f16 +Inf * 0 = NaN overflow or fast-math NaN passthrough.
const WATER_HDR_CAP: f32 = 6.0;

fn waterHdrClamp(rgb: vec3<f32>) -> vec3<f32> {
  let clean = min(select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0)), vec3<f32>(1e20));
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > WATER_HDR_CAP) {
    return clean * (WATER_HDR_CAP / peak);
  }
  return clean;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Under src-alpha/one-minus-src-alpha color + one/one-minus-src-alpha alpha blending with
  // depthWriteEnabled = false, returning vec4(0.0) is a bit-exact no-op with zero `discard`
  // statements, unlocking Apple Metal 3 TBDR Early-Z when W_HW_DEPTH == true.
  let cov = in.flowDepthCov.w;
  let depthM = in.flowDepthCov.z;
  if (cov <= 0.01 || depthM <= 0.0) {
    return vec4<f32>(0.0);
  }
  if (W_HAS_ONEILL_LIT && water.oneillWindow.x > 0.5 && fract(in.oneillBandPhase) >= 0.5) {
    return vec4<f32>(0.0);
  }
  let camRelPos = in.camRelAndAct.xyz;
  let farDistSq = dot(camRelPos.xy, camRelPos.xy);
  var farFade = 1.0;
  if (W_HAS_FAR_LIT) {
    let farStart = max(water.tuning.x, 0.0);
    let rawFarEnd = max(water.tuning.y, farStart + 1.0);
    // Complete WaterPass radial alpha fade strictly ahead of TerrainPass's -10 m -> 0 m lift
    // (1.09..1.15 * suppressBefore) so the two surfaces never intersect or Z-fight (#7162).
    let farEnd = farStart + max((rawFarEnd - farStart) * 0.55, 1.0);
    if (farDistSq >= farEnd * farEnd) {
      return vec4<f32>(0.0);
    }
    if (water.tuning.x <= 0.0 || farDistSq > farStart * farStart) {
      farFade = 1.0 - smoothstep(farStart, farEnd, sqrt(farDistSq));
      if (farFade <= 0.005) {
        return vec4<f32>(0.0);
      }
    }
  }
  let camAboveWater = max(-camRelPos.z, 0.0);
  let altFade = select(
    1.0,
    1.0 - smoothstep(OCEAN_ALT_FADE_START_M, OCEAN_ALT_FADE_END_M, camAboveWater),
    W_CAN_FLY,
  );
  if (altFade <= 0.005) {
    return vec4<f32>(0.0);
  }
  if (!W_HW_DEPTH) {
    let depthDims = vec2<i32>(textureDimensions(sceneDepthTex, 0));
    if (depthDims.x <= 0 || depthDims.y <= 0) {
      return vec4<f32>(0.0);
    }
    let depthMax = depthDims - vec2<i32>(1);
    let depthPx = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthMax);
    let sceneZ = textureLoad(sceneDepthTex, depthPx, 0);
    if (in.pos.z <= sceneZ) {
      return vec4<f32>(0.0);
    }
  }
  let distSq = farDistSq + camRelPos.z * camRelPos.z;
  let invDistM = inverseSqrt(max(distSq, 1e-8));
  let distM = distSq * invDistM;

  let isHero = W_IS_HERO && (water.tuning.z > 0.5);
  let hasSceneCopy = W_HAS_SCENE_COPY && (water.tuning.w > 0.5);
  let kindIdFs = u32(max(round(in.worldCoordInfo.w), 0.0));
  // Height of camera directly above this water surface: strictly 0 for eye-level (<= 40 m) so
  // ground/shoreline views remain 100% bit-exact while flying (300–1,200 m AGL) unlocks full
  // multi-scale swells, shallow-turquoise -> deep-cobalt bathymetry, glint sparkle, and whitecaps.
  let flyFactor = select(0.0, smoothstep(40.0, 320.0, camAboveWater), W_CAN_FLY);
  let detail = evaluateSurfaceDetail(in, distM, kindIdFs, flyFactor, isHero);
  var N = detail.xyz;
  let foamNoise = detail.w;
  var iceCover: f32 = 0.0;
  var iceFrost: f32 = 0.5;
  if (W_HAS_ICE && kindIdFs == 2u && frame.season.z > WATER_ICE_SNOW_LO) {
    let mipIce = clamp(log2(max(1.0, distM * 0.03)), 0.0, 5.0);
    iceFrost = textureSampleLevel(
      rippleTex,
      rippleSampler,
      in.worldCoordInfo.xy * (1.0 / 32.0),
      mipIce,
    ).r;
    iceCover = waterIceFactorW(kindIdFs, in.worldCoordInfo.z, depthM, iceFrost);
    if (W_HAS_ICE && iceCover > 0.001) {
      N = safeNormalizeWater16(mix(N, in.worldNormal, wf16(iceCover)), in.worldNormal);
    }
  }
  let V = wvec3(-camRelPos * invDistM);
  let ndotv = clamp(dot(N, V), wf16(0.001), wf16(1.0));
  let R = reflect(-V, N);

  let L = wvec3(safeNormalizeWater(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0)));
  let sunVisF = select(0.0, min(frame.sunDir.w, 1.0), frame.sunDir.w >= 0.0);
  let sunVis = wf16(sunVisF);
  let sunColF = min(
    select(vec3<f32>(0.0), frame.sunColor.rgb, frame.sunColor.rgb >= vec3<f32>(0.0)),
    vec3<f32>(64.0),
  );
  let sunCol = wvec3(sunColF);
  let ndotl = max(dot(N, L), wf16(0.0));

  let absorption = water.absorptionAndRoughness.xyz;
  let baseRough = water.absorptionAndRoughness.w;
  let scatter = wvec3(min(select(vec3<f32>(0.0), water.scatterAndWave.xyz, water.scatterAndWave.xyz >= vec3<f32>(0.0)), vec3<f32>(64.0)));
  let foamRgb = wvec3(min(select(vec3<f32>(0.0), water.foamAndWind.xyz, water.foamAndWind.xyz >= vec3<f32>(0.0)), vec3<f32>(64.0)));
  let emissive = wvec3(min(select(vec3<f32>(0.0), water.emissiveAndTime.xyz, water.emissiveAndTime.xyz >= vec3<f32>(0.0)), vec3<f32>(64.0)));

  // Optical path lengthens at grazing viewing angles; skip exp2() on optically deep water (< 0.4%).
  let minAbs = min(absorption.r, min(absorption.g, absorption.b));
  let optDepth = depthM / max(0.32, f32(ndotv));
  var transmittance = wvec3(wf16(0.0));
  if (optDepth * minAbs < 5.6) {
    transmittance = wvec3(exp2(-absorption * (optDepth * WATER_LOG2E)));
  }
  let sunElev = clamp(f32(L.z) * 2.5 + 0.12, 0.0, 1.0);
  let dayLight = sunVis * wf16(sunElev);
  let skyAmbient = mix(
    wvec3(wf16(0.010), wf16(0.014), wf16(0.022)),
    wvec3(wf16(0.16), wf16(0.23), wf16(0.34)),
    dayLight,
  );
  var bodyCol =
    scatter * (sunCol * (sunVis * wf16(1.35 * max(sunElev, 0.15))) + skyAmbient * wf16(2.0));
  var deepBasin = 0.0;
  let bathyRelax =
    (1.0 - smoothstep(2800.0, 9500.0, distM)) *
    (1.0 - smoothstep(950.0, 2000.0, camAboveWater));
  if (flyFactor > 0.001 && bathyRelax > 0.001) {
    // High-altitude bathymetric absorption gradient: luminous shallow-turquoise shelves
    // transitioning smoothly into rich deep-cobalt basins & open ocean (zero extra fetches).
    let d16 = wf16(min(depthM, 64.0));
    let flyH = wf16(flyFactor * bathyRelax);
    let shallowShelfH =
      smoothstep(wf16(0.25), wf16(2.2), d16) * (wf16(1.0) - smoothstep(wf16(4.5), wf16(16.0), d16));
    deepBasin = f32(smoothstep(wf16(5.5), wf16(34.0), d16));
    let deepBasinH = wf16(deepBasin);
    let shelfTint = mix(
      wvec3(wf16(1.0)),
      wvec3(wf16(0.58), wf16(1.36), wf16(1.30)),
      shallowShelfH * wf16(0.72) * flyH,
    );
    let cobaltTint = mix(
      wvec3(wf16(1.0)),
      wvec3(wf16(0.26), wf16(0.54), wf16(0.92)),
      deepBasinH * wf16(0.80) * flyH,
    );
    let deepLuma = wf16(1.0) - wf16(0.44) * deepBasinH * flyH;
    bodyCol = bodyCol * shelfTint * cobaltTint * deepLuma;
  }

  let invInternal = select(
    frame.viewport.zw,
    frame.internalSize.zw,
    frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5,
  );
  let screenUv = in.pos.xy * invInternal;
  var underCol = bodyCol;
  let maxT = max(transmittance.r, max(transmittance.g, transmittance.b));
  if (isHero && hasSceneCopy && (!W_HAS_ICE || iceCover < 0.999)) {
    if (maxT > wf16(0.004)) {
      var refractUv = screenUv;
      if (distM < 260.0) {
        let edgeRefract = smoothstep(0.15, 0.9, depthM) * smoothstep(0.35, 0.95, cov);
        let refractStrength = clamp(depthM * 0.012, 0.0, 0.028) * edgeRefract * (1.0 - smoothstep(20.0, 260.0, distM));
        if (refractStrength > 1e-5) {
          var depthDims: vec2<i32>;
          if (W_HW_DEPTH) {
            depthDims = vec2<i32>(select(
              frame.viewport.xy,
              frame.internalSize.xy,
              frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5,
            ));
          } else {
            depthDims = vec2<i32>(textureDimensions(sceneDepthTex, 0));
          }
          let depthMax = max(depthDims - vec2<i32>(1), vec2<i32>(0));
          let candUv = clamp(screenUv + vec2<f32>(N.xy) * refractStrength, vec2<f32>(0.001), vec2<f32>(0.999));
          let refractPx = clamp(vec2<i32>(candUv * vec2<f32>(depthDims)), vec2<i32>(0), depthMax);
          let refractZ = textureLoad(sceneDepthTex, refractPx, 0);
          // Reject refracted samples hitting foreground/dry occluders (reversed-Z: closer >= in.pos.z) or sky (<= 0).
          refractUv = select(candUv, screenUv, refractZ >= in.pos.z || refractZ <= 0.0);
        }
      }
      let bgRaw = textureSampleLevel(sceneCopyTex, reflectionSampler, refractUv, 0.0).rgb;
      var bg = wvec3(min(select(vec3<f32>(0.0), bgRaw, bgRaw >= vec3<f32>(0.0)), vec3<f32>(64.0)));
      // Zero-extra-fetch shallow seabed caustics focused through the animated capillary ripple field (#1194).
      if (distM < 85.0 && f32(sunVis) > 0.01 && f32(L.z) > 0.04) {
        let cRidge = max(wf16(0.0), wf16(1.0) - abs(foamNoise - wf16(0.52)) * wf16(5.2));
        let caustic =
          cRidge * cRidge *
          wf16(
            smoothstep(0.08, 0.55, depthM) *
            exp2(depthM * (-0.35 * WATER_LOG2E)) *
            (1.0 - smoothstep(25.0, 85.0, distM)),
          ) *
          L.z * sunVis;
        bg *= wvec3(wf16(1.0)) + sunCol * (caustic * wf16(0.85));
      }
      underCol = bg * transmittance + bodyCol * (wvec3(wf16(1.0)) - transmittance);
    } else {
      // Deep water already attenuates seabed below 0.4%; skip full-res sceneCopy fetch.
      underCol = bodyCol;
    }
  } else {
    // Laptop tier: tinted Beer-Lambert depth fade without a distorted sceneCopy refraction tap.
    let shallowHint = wvec3(wf16(0.24), wf16(0.22), wf16(0.17)) * (sunCol * sunVis + skyAmbient);
    underCol = mix(bodyCol, shallowHint, transmittance * wf16(0.45));
  }

  // Foam from shore shallows, downstream speed, steep surface drop, and wave crests.
  let speedMask = in.foamInfo.x;
  let dropMask = in.foamInfo.y;
  let crestMask = in.foamInfo.z;
  let rapidsBoost = in.foamInfo.w;
  // Scale open-sea surf band gently with viewing distance so distant island coasts keep readable
  // broken white surf lace without ringing calm inland lakes or narrow river banks (#1049).
  let shoreMaxDepth = select(
    0.42,
    clamp(0.78 + max(0.0, distM - 180.0) * 0.0009, 0.78, 1.85),
    kindIdFs == 1u,
  );
  var foam = wf16(0.0);
  if (depthM < shoreMaxDepth) {
    // Multi-frequency organic breakup prevents a razor-straight continuous white shoreline stripe
    // on calm inland ponds while preserving scalloped, broken coastal surf on open seas.
    let waveEnergy = clamp(water.scatterAndWave.w * water.foamAndWind.w, 0.0, 1.5);
    let shoreKindGain = select(
      select(0.22, 0.30, kindIdFs == 2u) * clamp(0.45 + 0.55 * waveEnergy, 0.25, 1.25),
      1.0,
      kindIdFs == 1u,
    );
    let wc = in.worldCoordInfo.xy;
    let tShore = water.emissiveAndTime.w;
    var patchVal = foamNoise;
    var laceVal = foamNoise;
    var shorePulse = wf16(0.0);
    if (distM < select(320.0, 1200.0, isHero)) {
      let shorePatch = wf16(textureSampleLevel(
        rippleTex,
        rippleSampler,
        wc * (1.0 / 24.0) - vec2<f32>(tShore * 0.012, tShore * 0.008),
        1.0,
      ).r);
      patchVal = shorePatch;
      if (isHero && distM < 450.0) {
        let shoreLace = wf16(textureSampleLevel(
          rippleTex,
          rippleSampler,
          vec2<f32>(wc.x * 0.8 - wc.y * 0.6, wc.x * 0.6 + wc.y * 0.8) * (1.0 / 9.0) +
            vec2<f32>(tShore * 0.025, -tShore * 0.018),
          0.5,
        ).r);
        laceVal = shoreLace;
      }
      let warpedDepthPulse = depthM / max(0.35, 0.55 + f32(patchVal) * 0.90);
      shorePulse = wf16(0.09 * sin(tShore * 1.9 - warpedDepthPulse * 6.5 + f32(patchVal) * 4.2));
    }
    let organic = foamNoise * wf16(0.42) + laceVal * wf16(0.38) + patchVal * wf16(0.20);
    let warpedDepth = depthM / max(0.35, 0.55 + f32(patchVal) * 0.90);
    let innerFade = smoothstep(0.015, 0.12, depthM);
    let shoreBand = wf16((1.0 - smoothstep(0.04, shoreMaxDepth, warpedDepth)) * innerFade);
    let farFoamFade = wf16(select(1.0, 1.0 - 0.35 * smoothstep(240.0, 2200.0, distM), kindIdFs == 1u));
    let foamLo = wf16(select(0.46, mix(0.34, 0.44, smoothstep(120.0, 600.0, distM)), kindIdFs == 1u));
    let foamHi = wf16(select(0.84, 0.78, kindIdFs == 1u));
    let shoreWave = smoothstep(foamLo, foamHi, organic + shoreBand * wf16(0.22) + shorePulse);
    let patchGate = select(
      smoothstep(wf16(0.30), wf16(0.76), patchVal * wf16(0.70) + laceVal * wf16(0.30)),
      wf16(0.35) + wf16(0.65) * smoothstep(wf16(0.18), wf16(0.65), patchVal),
      kindIdFs == 1u,
    );
    foam = shoreBand * shoreWave * patchGate * wf16(shoreKindGain) * farFoamFade;
  }
  if (max(max(speedMask, rapidsBoost), max(dropMask, crestMask)) > wf16(0.001)) {
    var dynamicFoam = wf16(0.0);
    let foamGain = wf16(water.rapids.z);
    if (speedMask > wf16(0.001) || rapidsBoost > wf16(0.001)) {
      let baseRapids = speedMask * smoothstep(wf16(0.32), wf16(0.78), foamNoise + speedMask * wf16(0.35));
      let boostRapids = rapidsBoost * smoothstep(wf16(0.18), wf16(0.68), foamNoise + rapidsBoost * wf16(0.5));
      dynamicFoam = max(dynamicFoam, (baseRapids + boostRapids) * foamGain);
    }
    if (dropMask > wf16(0.001)) {
      dynamicFoam = max(dynamicFoam, dropMask * smoothstep(wf16(0.2), wf16(0.65), foamNoise + dropMask * wf16(0.45)) * foamGain);
    }
    if (crestMask > wf16(0.001)) {
      dynamicFoam = max(dynamicFoam, crestMask * smoothstep(wf16(0.35), wf16(0.8), foamNoise) * wf16(0.75));
    }
    foam = clamp(max(foam, dynamicFoam), wf16(0.0), wf16(1.0));
  }
  // Subtle wind-driven distant whitecap breakup on open seas and large lakes when flying,
  // reusing already-sampled macro swell height & normal slope (zero extra texture fetches).
  if (flyFactor > 0.001 && distM > 140.0 && depthM > 1.5 && kindIdFs <= 2u) {
    let windSpeed = length(frame.wind.xy);
    let waveEnergy = clamp(water.scatterAndWave.w * water.foamAndWind.w, 0.0, 1.5);
    let windDrive = smoothstep(2.0, 10.5, windSpeed) * waveEnergy;
    if (windDrive > 0.005) {
      let swellSlope = length(N.xy);
      let kindWhitecap = select(wf16(0.45), wf16(1.0), kindIdFs == 1u);
      let crestBreak =
        smoothstep(wf16(0.66), wf16(0.88), foamNoise) * smoothstep(wf16(0.05), wf16(0.20), swellSlope);
      let distWhitecapFade =
        wf16(smoothstep(140.0, 380.0, distM) * (1.0 - 0.55 * smoothstep(2600.0, 5200.0, distM)));
      let whitecap = clamp(
        wf16(windDrive * flyFactor) * kindWhitecap * crestBreak * distWhitecapFade * wf16(0.65),
        wf16(0.0),
        wf16(0.55),
      );
      foam = clamp(max(foam, whitecap), wf16(0.0), wf16(1.0));
    }
  }

  let oneMinusV = wf16(1.0) - ndotv;
  let o2 = oneMinusV * oneMinusV;
  // Near the 0..0.26 m bank contact edge, the rising shore occludes the grazing horizon sky probe
  // so shallow edges blend smoothly into the bank instead of flashing a 1-px sky-probe hairline.
  let shoreHorizonOcc = smoothstep(wf16(0.02), wf16(0.26), wf16(min(depthM, 1.0)));
  let fresnelAlt = mix(
    wf16(1.0),
    wf16(0.78),
    wf16(flyFactor * bathyRelax * deepBasin) * smoothstep(wf16(0.18), wf16(0.65), ndotv),
  );
  let fresnel =
    (wf16(0.02) + wf16(0.98) * o2 * o2 * oneMinusV) *
    (wf16(1.0) - foam * wf16(0.85)) *
    mix(wf16(0.18), wf16(1.0), shoreHorizonOcc) * fresnelAlt;

  var surfaceCol = underCol;
  if (foam < wf16(0.995) && (!W_HAS_ICE || iceCover < 0.999)) {
    // Reflections: hero with live SSR reads a 4-tap filtered reflection sample (gentle 0.006 UV
    // ripple kick avoids double-distorting SSR already traced with prepass wave normals).
    let hasReflection = W_HAS_REFL && (water.flowAndDepth.w > 0.5);
    var reflCol: wvec3;
    if (isHero && hasReflection && distM < 1800.0) {
      let reflUv = clamp(screenUv + vec2<f32>(N.xy) * 0.006, vec2<f32>(0.0), vec2<f32>(1.0));
      reflCol = wvec3(sampleSmoothWaterReflection(reflUv, vec3<f32>(R), baseRough, invInternal));
    } else {
      let probeRaw = sampleReflectionProbe(vec3<f32>(R), baseRough);
      reflCol = wvec3(min(select(vec3<f32>(0.0), probeRaw, probeRaw >= vec3<f32>(0.0)), vec3<f32>(64.0)));
    }

    // Translucent backlit wave-crest subsurface scattering (energy-conserving, zero extra fetches, #1194).
    var sss = wvec3(wf16(0.0));
    if (f32(sunVis) > 1e-4 && depthM > 0.2) {
      let backDot = max(dot(V, -L), wf16(0.0));
      let backLit = backDot * backDot * backDot * backDot;
      let sssWave = (wf16(0.14) + wf16(0.86) * crestMask) * wf16(smoothstep(0.2, 2.5, depthM)) * (wf16(1.0) - foam * wf16(0.9));
      sss = scatter * sunCol * (sunVis * (wf16(0.08) + wf16(0.82) * backLit) * sssWave * (wf16(1.0) - ndotv * wf16(0.65)));
    }

    // Crisp GGX direct star glint with distance-filtered roughness broadening across swells (#1049).
    var spec = wvec3(wf16(0.0));
    if (f32(ndotl) > 1e-4 && f32(sunVis) > 1e-4) {
      let hv = vec3<f32>(L + V);
      let hLen2 = dot(hv, hv);
      if (hLen2 > 1e-8) {
        let H = hv * inverseSqrt(hLen2);
        let ndoth = max(dot(vec3<f32>(N), H), 0.0);
        let specLo = min(baseRough, 0.24);
        let specRough = clamp(
          baseRough + 0.065 * smoothstep(90.0, 2400.0, distM) * in.camRelAndAct.w,
          specLo,
          0.24,
        );
        let alpha = max(0.008, specRough * specRough);
        let a2 = alpha * alpha;
        let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
        let D = (a2 * 0.318309886) / (denom * denom);
        var glintF = min(D * f32(fresnel * ndotl) * 0.45, 18.0);
        // Power-free star-tinted capillary wave micro-glint on near/mid shorelines, lakes, and rivers.
        if (distM < 260.0 && ndoth > 0.65) {
          if (isHero || distM < 110.0) {
            let capFade = 1.0 - smoothstep(select(18.0, 25.0, isHero), select(110.0, 260.0, isHero), distM);
            if (capFade > 0.001) {
              let ndh2 = ndoth * ndoth;
              let ndh4 = ndh2 * ndh2;
              let ndh8 = ndh4 * ndh4;
              let ndh32 = ndh8 * ndh8 * ndh8 * ndh8;
              let capFacet = 0.35 + 0.65 * f32(smoothstep(wf16(0.45), wf16(0.85), foamNoise));
              let capGlint = ndh32 * f32(fresnel * ndotl) * capFade * capFacet * 1.35;
              glintF = min(glintF + capGlint, 18.0);
            }
          }
        }
        if (isHero && flyFactor > 0.001) {
          // Crisp grazing Fresnel sparkle lobe across sunlit distant wave ridges.
          let sparkleRough = max(0.032, min(baseRough * 0.65, 0.09));
          let spA = sparkleRough * sparkleRough;
          let spA2 = spA * spA;
          let spDenom = ndoth * ndoth * (spA2 - 1.0) + 1.0;
          let spD = (spA2 * 0.318309886) / (spDenom * spDenom);
          let grazing = smoothstep(wf16(0.08), wf16(0.78), wf16(1.0) - ndotv);
          let facetGate = wf16(0.25) + wf16(1.15) * smoothstep(wf16(0.50), wf16(0.86), foamNoise);
          let sparkle = min(spD * f32(fresnel * ndotl * grazing * facetGate) * flyFactor * 0.32, 14.0);
          glintF = min(glintF + sparkle, 20.0);
        }
        let glint = wf16(glintF);
        spec = sunCol * (glint * sunVis);
      }
    }
    surfaceCol = mix(underCol + sss, reflCol, fresnel) + spec;
  }
  var color = surfaceCol;
  if (foam > wf16(0.0)) {
    // Attenuate foam with sun + elevation-scaled ambient irradiance so shadowed dusk/night
    // shorelines never glow bright white under auto-exposure.
    let foamIrrad = sunCol * (ndotl * sunVis * wf16(1.15)) + skyAmbient * wf16(1.15);
    let foamLit = foamRgb * foamIrrad * wf16(water.rapids.w);
    let effFoam = select(foam, foam * wf16(1.0 - iceCover * 0.92), iceCover > 0.001);
    color = mix(surfaceCol, foamLit, effFoam);
  }
  if (W_HAS_ICE && iceCover > 0.001) {
    // Still-water deep-winter ice sheet (choice SL4 / #5212): glacial blue-white tint,
    // shore-biased frost/snow dusting, distinct roughness (0.14 glaze .. 0.42 frost),
    // and air-ice Fresnel reflections with no waves.
    let iceSnow = clamp(seasonSnowOnFlat(1.0, 0.0), 0.0, 1.0);
    let iceDust = clamp(
      smoothstep(0.32, 0.82, iceFrost) * (0.45 + 0.55 * iceSnow) +
        (1.0 - smoothstep(0.0, 2.2, depthM)) * 0.25 * iceSnow,
      0.0,
      1.0,
    );
    let iceRough = mix(0.14, 0.42, iceDust);
    let iceBase = mix(
      vec3<f32>(0.58, 0.72, 0.82),
      vec3<f32>(0.44, 0.61, 0.75),
      smoothstep(0.5, 5.0, depthM),
    );
    let iceAlbedo = wvec3(mix(iceBase, vec3<f32>(0.80, 0.86, 0.91), iceDust));
    let iceDiffuse = iceAlbedo * (sunCol * (ndotl * sunVis * wf16(1.05)) + skyAmbient * wf16(1.45));
    let hasIceRefl = W_HAS_REFL && (water.flowAndDepth.w > 0.5);
    var iceRefl: wvec3;
    if (isHero && hasIceRefl) {
      iceRefl = wvec3(sampleSmoothWaterReflection(screenUv, vec3<f32>(R), iceRough, invInternal));
    } else {
      let iceProbeRaw = sampleReflectionProbe(vec3<f32>(R), iceRough);
      iceRefl = wvec3(
        min(select(vec3<f32>(0.0), iceProbeRaw, iceProbeRaw >= vec3<f32>(0.0)), vec3<f32>(64.0)),
      );
    }
    let iceFresnel =
      (wf16(0.018) + wf16(0.982) * o2 * o2 * oneMinusV) *
      wf16(mix(0.75, 0.28, iceDust)) *
      mix(wf16(0.25), wf16(1.0), shoreHorizonOcc);
    var iceSpec = wvec3(wf16(0.0));
    if (f32(ndotl) > 1e-4 && f32(sunVis) > 1e-4) {
      let hvIce = vec3<f32>(L + V);
      let hLen2Ice = dot(hvIce, hvIce);
      if (hLen2Ice > 1e-8) {
        let hIce = hvIce * inverseSqrt(hLen2Ice);
        let ndothIce = max(dot(vec3<f32>(N), hIce), 0.0);
        let aIce = max(0.02, iceRough * iceRough);
        let a2Ice = aIce * aIce;
        let denomIce = ndothIce * ndothIce * (a2Ice - 1.0) + 1.0;
        let dIce = (a2Ice * 0.318309886) / (denomIce * denomIce);
        let specIceF = min(dIce * f32(iceFresnel * ndotl) * 0.42, 12.0);
        iceSpec = sunCol * (wf16(specIceF) * sunVis);
      }
    }
    let iceCol = mix(iceDiffuse, iceRefl, iceFresnel) + iceSpec;
    color = mix(color, iceCol, wf16(iceCover));
  }
  if (W_HAS_EMISSIVE && dot(water.emissiveAndTime.xyz, water.emissiveAndTime.xyz) > 1e-8) {
    let glowDepth = wf16(0.45 + 0.55 * (1.0 - exp2(depthM * (-1.2 * WATER_LOG2E)))) + foam * wf16(0.4);
    color += emissive * glowDepth;
  }

  // Smoothly converge deep WaterPass ocean to the shared unified ocean shader ahead of both
  // radial farFade (14 km) and altitude handoff (1.2..2.6 km) so TerrainPass blends invisibly (#7162).
  let handoffBlend =
    max(
      smoothstep(5000.0, 12500.0, distM),
      select(0.0, smoothstep(1000.0, 2100.0, camAboveWater), W_CAN_FLY),
    ) * smoothstep(1.5, 10.0, depthM);
  if (handoffBlend > 0.001 && (!W_HAS_ICE || iceCover < 0.999)) {
    let nwOcean = safeNormalizeWater(vec3<f32>(in.worldNormal), vec3<f32>(0.0, 0.0, 1.0));
    let distNormOcean = clamp((distM - 1500.0) / 38000.0, 0.0, 1.0);
    let unifiedOcean = evaluateUnifiedOceanSurface(
      vec3<f32>(V),
      nwOcean,
      nwOcean,
      vec3<f32>(L),
      sunColF,
      sunVisF,
      distNormOcean,
      vec3<f32>(scatter),
      vec3<f32>(0.24, 0.36, 0.56),
      1.0,
      water.oneillWindow.w > 0.5,
      reflectionProbe,
      reflectionSampler,
    );
    let effHandoff = handoffBlend * (1.0 - iceCover);
    color = mix(color, wvec3(unifiedOcean), wf16(effHandoff));
  }

  let baseEdgeWidth = select(0.28, 0.14, isHero && hasSceneCopy);
  let edgeWidth = max(baseEdgeWidth, distM * 0.0018);
  var shoreAlpha = wf16(1.0);
  if (depthM < edgeWidth || cov < 0.12) {
    shoreAlpha = wf16(smoothstep(0.0, edgeWidth, depthM) * smoothstep(0.005, 0.12, cov));
  }
  let baseOpaqueBlend = select(
    max(shoreAlpha * (wf16(1.0) - transmittance.g * wf16(0.48)), max(fresnel, foam)),
    shoreAlpha,
    isHero && hasSceneCopy,
  );
  let opaqueBlend = select(
    baseOpaqueBlend,
    mix(baseOpaqueBlend, shoreAlpha, wf16(iceCover)),
    W_HAS_ICE && iceCover > 0.001,
  );
  return vec4<f32>(
    waterHdrClamp(vec3<f32>(color)),
    f32(clamp(opaqueBlend * wf16(farFade * altFade), wf16(0.0), wf16(1.0))),
  );
}
