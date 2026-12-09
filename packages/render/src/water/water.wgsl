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

// Periodic detail domain matching tile.detailOrigin wrap (64 * TILE_BASE_M = 4096 m, #792).
const WATER_INV_DETAIL_PERIOD: f32 = 1.0 / 4096.0;
const WATER_TAU: f32 = 6.28318530718;

struct GerstnerSpec {
  dir: vec2<f32>,
  harmonics: vec2<f32>,
  wavelengthM: f32,
  amplitudeM: f32,
  steepness: f32,
  speedScale: f32,
};

// Each wave vector is quantized to exact integer harmonics (nx, ny) over 4096 m so
// wave phase, displacement, and normals are bit-continuous across ts0 = 0 and every 4096 m wrap.
const GERSTNER_WAVES = array<GerstnerSpec, 5>(
  GerstnerSpec(vec2<f32>(0.8592929, 0.5114839), vec2<f32>(126.0, 75.0), 27.933838, 0.42, 0.34, 1.0),
  GerstnerSpec(vec2<f32>(0.3794628, -0.9252070), vec2<f32>(89.0, -217.0), 17.463815, 0.25, 0.30, 1.05),
  GerstnerSpec(vec2<f32>(-0.6192170, 0.7852199), vec2<f32>(-235.0, 298.0), 10.792821, 0.14, 0.26, 1.10),
  GerstnerSpec(vec2<f32>(0.9402486, -0.3404887), vec2<f32>(602.0, -218.0), 6.397439, 0.075, 0.22, 1.15),
  GerstnerSpec(vec2<f32>(-0.2501785, -0.9681997), vec2<f32>(-277.0, -1072.0), 3.699390, 0.038, 0.18, 1.20),
);

struct VIn {
  // Reuse terrain's shared 65x65 grid + skirt vertex buffer (skirt vertices collapse cleanly).
  @location(0) gridPos: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) worldCoord: vec2<f32>,
  // xy: flow (m/s), z: signed depth (surfaceM - bedM), w: wet coverage (0..1)
  @location(2) flowDepthCov: vec4<f32>,
  // x: slopeNorm (0..1), y: kindId, z: waveCrest, w: rapidsBoost
  @location(3) surfaceInfo: vec4<f32>,
  @location(4) waveNormal: vec3<f32>,
  // xy: cosTheta, sinTheta for cylinder normal rotation; zw: unused
  @location(5) cyl: vec2<f32>,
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

fn hash4iW(i0: vec2<i32>, i1: vec2<i32>) -> vec4<f32> {
  let x4 = vec4<u32>(u32(i0.x), u32(i1.x), u32(i0.x), u32(i1.x));
  let y4 = vec4<u32>(u32(i0.y), u32(i0.y), u32(i1.y), u32(i1.y));
  var n = x4 * 374761393u + y4 * 668265263u;
  n = (n ^ (n >> vec4<u32>(13u))) * 1274126177u;
  n = n ^ (n >> vec4<u32>(16u));
  return vec4<f32>(n & vec4<u32>(0x00ffffffu)) * (1.0 / 16777216.0);
}

// Periodic scalar quintic value noise in [0, 1] wrapped cleanly on `periodMask` (power-of-two - 1).
fn periodicNoiseW(p: vec2<f32>, periodMask: i32) -> f32 {
  let fl = floor(p);
  let f = p - fl;
  let i0 = vec2<i32>(i32(fl.x) & periodMask, i32(fl.y) & periodMask);
  let i1 = vec2<i32>((i0.x + 1) & periodMask, (i0.y + 1) & periodMask);
  let h = hash4iW(i0, i1);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(h.x, h.y, u.x), mix(h.z, h.w, u.x), u.y);
}

// Smooth periodic value noise returning (value in [0, 1], d/dx, d/dy) wrapped cleanly on `periodMask`.
fn periodicNoiseGradW(p: vec2<f32>, periodMask: i32) -> vec3<f32> {
  let fl = floor(p);
  let f = p - fl;
  let i0 = vec2<i32>(i32(fl.x) & periodMask, i32(fl.y) & periodMask);
  let i1 = vec2<i32>((i0.x + 1) & periodMask, (i0.y + 1) & periodMask);
  let h = hash4iW(i0, i1);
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

// Two-octave 4096 m-periodic capillary ripple gradient at metre coordinate `p` (#792).
// Octave 0: 0.5 cyc/m -> period 2048 cells (mask 2047).
// Octave 1: 3-4-5 rotated lattice (1.0, -0.75; 0.75, 1.0) = 1.25 cyc/m; shifting p by 4096 m
// shifts rot by integer multiples of 1024 cells (4096 and +-3072) -> exact wrap on mask 1023.
fn rippleFieldGrad(p: vec2<f32>) -> vec3<f32> {
  let n0 = periodicNoiseGradW(p * 0.5, 2047);
  let rot = vec2<f32>(p.x - 0.75 * p.y, 0.75 * p.x + p.y);
  let n1 = periodicNoiseGradW(rot + vec2<f32>(17.3, -9.1), 1023);
  let g1 = vec2<f32>(n1.y + 0.75 * n1.z, -0.75 * n1.y + n1.z);
  return vec3<f32>(n0.x * 0.6 + n1.x * 0.4, n0.yz * (0.5 * 0.65) + g1 * 0.35);
}

@vertex
fn vs(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let tile = waterTiles[instIdx];
  let layer = i32(tile.originEdgeLayer.w + 0.5);
  let gx = clamp(i32(round(in.gridPos.x)), 0, 64);
  let gy = clamp(i32(round(in.gridPos.y)), 0, 64);

  let sb = textureLoad(surfaceBedTex, vec2<i32>(gx, gy), layer, 0);
  let metaSample = textureLoad(waterMetaTex, vec2<i32>(gx, gy), layer, 0);

  let normPos = vec2<f32>(f32(gx), f32(gy)) * (1.0 / 64.0);
  let edgeM = tile.originEdgeLayer.z;
  let worldCoord = tile.detailOrigin.xy + normPos * edgeM;

  let surfaceM = sb.x;
  let bedM = sb.y;
  let depthM = surfaceM - bedM;
  let flow = sb.zw;
  let cov = metaSample.r;
  let kindId = u32(round(metaSample.g * 255.0));
  let kindScale = waveKindScaleW(kindId);

  let isHero = water.tuning.z > 0.5;
  let waveCount = select(2, 5, isHero);
  let shoreDamp = smoothstep(0.0, 3.2, max(depthM, 0.0)) * cov;
  let ampScale = water.scatterAndWave.w * water.foamAndWind.w * kindScale * shoreDamp;
  let g = max(0.5, frame.ring.w * 9.80665);
  let timeS = water.emissiveAndTime.w;

  let baseDs = (tile.originEdgeLayer.x + normPos.x * edgeM) - frame.originToCamera.x;
  let baseDu = (tile.originEdgeLayer.y + normPos.y * edgeM) - frame.originToCamera.y;
  let vsDistSq = baseDs * baseDs + baseDu * baseDu;

  var disp = vec3<f32>(0.0);
  var tS = vec3<f32>(1.0, 0.0, 0.0);
  var bU = vec3<f32>(0.0, 1.0, 0.0);
  var crest: f32 = 0.0;
  let invN = 1.0 / f32(waveCount);
  let waveDistFade = 1.0 - smoothstep(110.0, 260.0, sqrt(vsDistSq));
  let vertexStepM = max(1.0, tile.detailOrigin.w);
  let effAmpScale = ampScale * waveDistFade;
  if (effAmpScale > 1e-4 && vsDistSq < 67600.0) {
    let activeWaves = select(waveCount, 2, vsDistSq > 57600.0);
    let fracCoord = fract(worldCoord * WATER_INV_DETAIL_PERIOD);
    for (var i = 0; i < activeWaves; i++) {
      let w = GERSTNER_WAVES[i];
      // Attenuate wavelengths below 2x vertex spacing to eliminate Nyquist moire on coarse LOD tiles (#792).
      let nyquist = 1.0 - smoothstep(w.wavelengthM * 0.25, w.wavelengthM * 0.50, vertexStepM);
      let a = w.amplitudeM * effAmpScale * nyquist;
      if (a <= 1e-5) {
        continue;
      }
      let k = WATER_TAU / w.wavelengthM;
      let omega = sqrt(g * k) * w.speedScale;
      let q = min(w.steepness, 0.7 / max(1e-4, k * a * f32(waveCount)));
      let ph = fract(dot(w.harmonics, fracCoord)) * WATER_TAU - omega * timeS;
      let cp = cos(ph);
      let sp = sin(ph);
      let qa = q * a;
      let wa = k * a;
      disp.x += w.dir.x * qa * cp;
      disp.y += w.dir.y * qa * cp;
      disp.z += a * sp;
      tS.x -= w.dir.x * w.dir.x * q * wa * sp;
      tS.y -= w.dir.x * w.dir.y * q * wa * sp;
      tS.z += w.dir.x * wa * cp;
      bU.x -= w.dir.x * w.dir.y * q * wa * sp;
      bU.y -= w.dir.y * w.dir.y * q * wa * sp;
      bU.z += w.dir.y * wa * cp;
      crest += max(0.0, sp) * invN * clamp(effAmpScale * nyquist * 1.6, 0.0, 1.0);
    }
  }
  // Prevent steep nearshore Gerstner wave troughs (incl. horizontal orbital shoreward shift) from clipping the bed.
  disp.z = max(disp.z, -max(0.0, depthM - 0.18));
  let waveN = normalize(cross(tS, bU));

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

  var out: VOut;
  // Collapse completely dry vertices behind the camera far plane so dry tile regions rasterize cheaply.
  if (cov <= 0.0 && depthM < -12.0) {
    out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  } else {
    out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  }
  out.camRelPos = camRelPos;
  out.worldCoord = worldCoord;
  out.flowDepthCov = vec4<f32>(flow, depthM, cov);
  out.surfaceInfo = vec4<f32>(metaSample.b, f32(kindId), crest, metaSample.a);
  out.waveNormal = waveN;
  out.cyl = vec2<f32>(cosTheta, sinTheta);
  return out;
}

fn evaluateSurfaceDetail(in: VOut, distM: f32) -> vec4<f32> {
  // Returns (normal.x, normal.y, normal.z, foamNoise01) in camera-relative local frame.
  let cosT = in.cyl.x;
  let sinT = in.cyl.y;
  if (distM >= 180.0) {
    let wn = in.waveNormal;
    let farN = normalize(vec3<f32>(wn.x * cosT - wn.z * sinT, wn.y, wn.x * sinT + wn.z * cosT));
    return vec4<f32>(farN, 0.5);
  }
  let distFade = 1.0 - smoothstep(32.0, 180.0, distM);
  let flow = in.flowDepthCov.xy;
  let speed = length(flow);
  let timeS = water.emissiveAndTime.w;
  let isHero = water.tuning.z > 0.5;
  let waveScale = water.scatterAndWave.w;
  let windVel = frame.wind.xy * 0.12 + vec2<f32>(0.22, 0.14);
  let effFlow = select(windVel, flow, speed > 0.05);
  let cycleS = max(0.5, water.flowAndDepth.x);
  let strengthM = water.flowAndDepth.y;

  var rSample: vec3<f32>;
  if (isHero && distM < 75.0) {
    let jitter = periodicNoiseW(in.worldCoord * 0.125, 511) * 0.35;
    let t = timeS / cycleS + jitter;
    let p0 = fract(t);
    let p1 = fract(t + 0.5);
    let w0 = 1.0 - abs(2.0 * p0 - 1.0);
    let w1 = 1.0 - w0;
    let d0 = (p0 - 0.5) * strengthM;
    let d1 = (p1 - 0.5) * strengthM;
    let s0 = rippleFieldGrad(in.worldCoord - effFlow * d0);
    let s1 = rippleFieldGrad(in.worldCoord - effFlow * d1);
    rSample = s0 * w0 + s1 * w1;
  } else {
    let offset = effFlow * (timeS * 0.28);
    rSample = rippleFieldGrad(in.worldCoord - offset);
  }

  let detailKindScale = waveKindScaleW(u32(round(in.surfaceInfo.y)));
  let activity = max(waveScale * (0.35 + 0.65 * detailKindScale), clamp(speed * 0.38, 0.0, 1.0));
  let bumpAmp = activity * 0.24 * distFade;
  let lx = in.waveNormal.x - rSample.y * bumpAmp;
  let ly = in.waveNormal.y - rSample.z * bumpAmp;
  let lz = max(0.15, in.waveNormal.z);
  let worldN = normalize(vec3<f32>(
    lx * cosT - lz * sinT,
    ly,
    lx * sinT + lz * cosT,
  ));
  return vec4<f32>(worldN, rSample.x);
}

// Lightweight normal evaluator for `fsPrepass` (#794): `waterSurface` stores octahedral
// normals for ReflectionsPass / SSR and does not consume `foamNoise`. Beyond 90 m the
// interpolated Gerstner macro normal suffices; within 90 m a single-phase ripple gradient
// matches the animated flow direction without two-phase periodicNoiseW + double ripple fetches.
fn evaluatePrepassWaterNormal(in: VOut, distSq: f32) -> vec3<f32> {
  let cosT = in.cyl.x;
  let sinT = in.cyl.y;
  if (distSq >= 8100.0) {
    let wn = in.waveNormal;
    return normalize(vec3<f32>(wn.x * cosT - wn.z * sinT, wn.y, wn.x * sinT + wn.z * cosT));
  }
  let distFade = 1.0 - smoothstep(24.0, 90.0, sqrt(distSq));
  let flow = in.flowDepthCov.xy;
  let speed = length(flow);
  let timeS = water.emissiveAndTime.w;
  let waveScale = water.scatterAndWave.w;
  let windVel = frame.wind.xy * 0.12 + vec2<f32>(0.22, 0.14);
  let effFlow = select(windVel, flow, speed > 0.05);
  let rSample = rippleFieldGrad(in.worldCoord - effFlow * (timeS * 0.28));
  let detailKindScale = waveKindScaleW(u32(round(in.surfaceInfo.y)));
  let activity = max(waveScale * (0.35 + 0.65 * detailKindScale), clamp(speed * 0.38, 0.0, 1.0));
  let bumpAmp = activity * 0.24 * distFade;
  let lx = in.waveNormal.x - rSample.y * bumpAmp;
  let ly = in.waveNormal.y - rSample.z * bumpAmp;
  let lz = max(0.15, in.waveNormal.z);
  return normalize(vec3<f32>(
    lx * cosT - lz * sinT,
    ly,
    lx * sinT + lz * cosT,
  ));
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
fn fsPrepass(in: VOut) -> WaterPrepassOut {
  if (in.flowDepthCov.w <= 0.02 || in.flowDepthCov.z <= 0.0) {
    discard;
  }
  let farDistSq = dot(in.camRelPos.xy, in.camRelPos.xy);
  if (water.tuning.x <= 0.0 || farDistSq > water.tuning.x * water.tuning.x) {
    let farAlpha = 1.0 - smoothstep(water.tuning.x, water.tuning.y, sqrt(farDistSq));
    if (farAlpha <= 0.01) {
      discard;
    }
  }
  let worldN = evaluatePrepassWaterNormal(in, dot(in.camRelPos, in.camRelPos));
  let kindByte = max(1.0, round(in.surfaceInfo.y));
  var out: WaterPrepassOut;
  out.waterDepth = in.pos.z;
  out.waterSurface = vec4<f32>(
    octEncode(worldN),
    clamp(water.absorptionAndRoughness.w, 0.0, 1.0),
    (kindByte + 0.5) / 16.0,
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let cov = in.flowDepthCov.w;
  let depthM = in.flowDepthCov.z;
  if (cov <= 0.01 || depthM <= 0.0) {
    discard;
  }
  let farDistSq = dot(in.camRelPos.xy, in.camRelPos.xy);
  var farFade: f32 = 1.0;
  if (water.tuning.x <= 0.0 || farDistSq > water.tuning.x * water.tuning.x) {
    farFade = 1.0 - smoothstep(water.tuning.x, water.tuning.y, sqrt(farDistSq));
    if (farFade <= 0.005) {
      discard;
    }
  }
  let distM = length(in.camRelPos);

  let isHero = water.tuning.z > 0.5;
  let hasSceneCopy = water.tuning.w > 0.5;
  let detail = evaluateSurfaceDetail(in, distM);
  let N = detail.xyz;
  let foamNoise = detail.w;
  let V = -in.camRelPos / max(distM, 1e-6);
  let ndotv = clamp(dot(N, V), 0.001, 1.0);
  let R = reflect(-V, N);

  let L = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;
  let ndotl = max(dot(N, L), 0.0);

  let absorption = water.absorptionAndRoughness.xyz;
  let baseRough = water.absorptionAndRoughness.w;
  let scatter = water.scatterAndWave.xyz;
  let foamRgb = water.foamAndWind.xyz;
  let emissive = water.emissiveAndTime.xyz;

  // Optical path lengthens at grazing viewing angles (clamped against flat-angle blowout).
  let optDepth = depthM / max(0.32, ndotv);
  let transmittance = exp(-absorption * optDepth);
  let skyAmbient = mix(vec3<f32>(0.03, 0.04, 0.05), vec3<f32>(0.18, 0.26, 0.38), 0.15 + 0.85 * sunVis);
  let bodyCol = scatter * (sunCol * (sunVis * 1.45) + skyAmbient * 2.2);

  let invInternal = select(frame.viewport.zw, frame.internalSize.zw, frame.internalSize.x > 0.5);
  let screenUv = in.pos.xy * invInternal;
  var underCol: vec3<f32>;
  if (isHero && hasSceneCopy) {
    // Deep opaque ocean/lake has negligible bed transmittance (< 0.2%); skip full-res sceneCopy fetch.
    if (max(transmittance.r, max(transmittance.g, transmittance.b)) > 0.002) {
      let edgeRefract = smoothstep(0.15, 0.9, depthM) * smoothstep(0.35, 0.95, cov);
      let refractStrength = clamp(depthM * 0.012, 0.0, 0.028) * edgeRefract * (1.0 - smoothstep(20.0, 260.0, distM));
      let refractUv = clamp(screenUv + N.xy * refractStrength, vec2<f32>(0.001), vec2<f32>(0.999));
      let bg = textureSampleLevel(sceneCopyTex, reflectionSampler, refractUv, 0.0).rgb;
      underCol = bg * transmittance + bodyCol * (vec3<f32>(1.0) - transmittance);
    } else {
      underCol = bodyCol;
    }
  } else {
    // Laptop tier: tinted Beer-Lambert depth fade without a distorted sceneCopy refraction tap.
    let shallowHint = vec3<f32>(0.24, 0.22, 0.17) * (sunCol * sunVis + skyAmbient);
    underCol = mix(bodyCol, shallowHint, transmittance * 0.45);
  }

  // Reflections: hero with live SSR reads reflectionAt (SSR + probe); otherwise sample probe directly.
  let reflUv = clamp(screenUv + N.xy * 0.018, vec2<f32>(0.0), vec2<f32>(1.0));
  let hasReflection = water.flowAndDepth.w > 0.5;
  var reflCol: vec3<f32>;
  if (isHero && hasReflection) {
    reflCol = reflectionAt(reflUv, R, baseRough);
  } else {
    reflCol = sampleReflectionProbe(R, baseRough);
  }

  // Foam from shore shallows, downstream speed, steep surface drop, and wave crests.
  var shoreFoam: f32 = 0.0;
  if (depthM < 0.72) {
    let shoreBand = 1.0 - smoothstep(0.04, 0.72, depthM);
    let shorePulse = 0.08 * sin(water.emissiveAndTime.w * 2.2 - depthM * 7.0);
    shoreFoam = shoreBand * smoothstep(0.24, 0.72, foamNoise + shoreBand * 0.46 + shorePulse);
  }
  let flowSq = dot(in.flowDepthCov.xy, in.flowDepthCov.xy);
  let rapidsBoost = in.surfaceInfo.w;
  var rapidsFoam: f32 = 0.0;
  if (flowSq > 0.0 || rapidsBoost > 0.0) {
    let speed = sqrt(flowSq);
    let speedMask = smoothstep(water.rapids.y, water.rapids.y + 2.5, speed);
    let baseRapids = speedMask * smoothstep(0.32, 0.78, foamNoise + speedMask * 0.35);
    let boostRapids = rapidsBoost * smoothstep(0.18, 0.68, foamNoise + rapidsBoost * 0.5);
    rapidsFoam = clamp((baseRapids + boostRapids) * water.rapids.z, 0.0, 1.0);
  }
  let slope = in.surfaceInfo.x * 0.35;
  var dropFoam: f32 = 0.0;
  if (slope > water.rapids.x) {
    let dropMask = smoothstep(water.rapids.x, water.rapids.x + 0.19, slope);
    dropFoam = clamp(dropMask * smoothstep(0.2, 0.65, foamNoise + dropMask * 0.45) * water.rapids.z, 0.0, 1.0);
  }
  var crestFoam: f32 = 0.0;
  if (in.surfaceInfo.z > 0.55) {
    crestFoam = smoothstep(0.55, 1.0, in.surfaceInfo.z) * smoothstep(0.35, 0.8, foamNoise) * 0.75;
  }
  let foam = clamp(max(max(shoreFoam, rapidsFoam), max(dropFoam, crestFoam)), 0.0, 1.0);

  let oneMinusV = 1.0 - ndotv;
  let o2 = oneMinusV * oneMinusV;
  let fresnel = (0.02 + 0.98 * o2 * o2 * oneMinusV) * (1.0 - foam * 0.85);

  // Crisp GGX direct star glint.
  var spec = vec3<f32>(0.0);
  if (ndotl > 1e-4 && sunVis > 1e-4) {
    let H = normalize(L + V);
    let ndoth = max(dot(N, H), 0.0);
    let alpha = max(0.008, baseRough * baseRough);
    let a2 = alpha * alpha;
    let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    let D = a2 / (3.14159265 * denom * denom);
    let glint = min(D * fresnel * ndotl * 0.45, 18.0);
    spec = sunCol * (glint * sunVis);
  }

  let surfaceCol = mix(underCol, reflCol, fresnel) + spec;
  var color = surfaceCol;
  if (foam > 0.0) {
    let foamLit = foamRgb * (sunCol * (ndotl * sunVis * 1.35) + skyAmbient * 1.8) * water.rapids.w;
    color = mix(surfaceCol, foamLit, foam);
  }
  if (max(emissive.r, max(emissive.g, emissive.b)) > 1e-5) {
    let glowDepth = 0.45 + 0.55 * (1.0 - exp(-depthM * 1.2)) + foam * 0.4;
    color += emissive * glowDepth;
  }

  let baseEdgeWidth = select(0.28, 0.08, isHero && hasSceneCopy);
  let edgeWidth = max(baseEdgeWidth, distM * 0.0018);
  let shoreAlpha = smoothstep(0.0, edgeWidth, depthM) * smoothstep(0.01, 0.22, cov);
  let opaqueBlend = select(max(shoreAlpha * (1.0 - transmittance.g * 0.48), max(fresnel, foam)), shoreAlpha, isHero && hasSceneCopy);
  return vec4<f32>(color, clamp(opaqueBlend * farFade, 0.0, 1.0));
}
