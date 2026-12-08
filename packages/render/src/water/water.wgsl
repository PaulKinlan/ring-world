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
  // xy: periodic 4096 m detail anchor (s, u) in m; z: tile waterKind hint; w: unused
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

struct GerstnerSpec {
  dir: vec2<f32>,
  wavelengthM: f32,
  amplitudeM: f32,
  steepness: f32,
  speedScale: f32,
};

const GERSTNER_WAVES = array<GerstnerSpec, 5>(
  GerstnerSpec(vec2<f32>(0.86, 0.5103), 28.0, 0.42, 0.34, 1.0),
  GerstnerSpec(vec2<f32>(0.38, -0.925), 17.5, 0.25, 0.30, 1.05),
  GerstnerSpec(vec2<f32>(-0.62, 0.7846), 10.8, 0.14, 0.26, 1.10),
  GerstnerSpec(vec2<f32>(0.94, -0.3412), 6.4, 0.075, 0.22, 1.15),
  GerstnerSpec(vec2<f32>(-0.25, -0.9682), 3.7, 0.038, 0.18, 1.20),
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

fn hash2w(p: vec2<f32>) -> f32 {
  let q = fract(p * vec2<f32>(0.1031, 0.1030));
  let r = q + dot(q, q.yx + 33.33);
  return fract((r.x + r.y) * r.x);
}

// Scalar quintic value noise in [0, 1] without derivatives (used for two-phase flow jitter).
fn valueNoiseW(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = p - i;
  let a = hash2w(i);
  let b = hash2w(i + vec2<f32>(1.0, 0.0));
  let c = hash2w(i + vec2<f32>(0.0, 1.0));
  let d = hash2w(i + vec2<f32>(1.0, 1.0));
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Smooth periodic-friendly value noise returning (value in [0, 1], d/dx, d/dy).
fn valueNoiseGradW(p: vec2<f32>) -> vec3<f32> {
  let i = floor(p);
  let f = p - i;
  let a = hash2w(i);
  let b = hash2w(i + vec2<f32>(1.0, 0.0));
  let c = hash2w(i + vec2<f32>(0.0, 1.0));
  let d = hash2w(i + vec2<f32>(1.0, 1.0));
  let f2 = f * f;
  let u = f2 * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f2 * (f - 1.0) * (f - 1.0);
  let k1 = b - a;
  let k2 = c - a;
  let k3 = a - b - c + d;
  return vec3<f32>(
    a + k1 * u.x + k2 * u.y + k3 * u.x * u.y,
    (k1 + k3 * u.y) * du.x,
    (k2 + k3 * u.x) * du.y,
  );
}

// Two-octave capillary ripple gradient at metre coordinate `p`.
fn rippleFieldGrad(p: vec2<f32>) -> vec3<f32> {
  let n0 = valueNoiseGradW(p * 0.42);
  let rot = vec2<f32>(p.x * 0.8 - p.y * 0.6, p.x * 0.6 + p.y * 0.8);
  let n1 = valueNoiseGradW(rot * 1.15 + vec2<f32>(17.3, -9.1));
  let g1 = vec2<f32>(n1.y * 0.8 + n1.z * 0.6, -n1.y * 0.6 + n1.z * 0.8);
  return vec3<f32>(n0.x * 0.6 + n1.x * 0.4, n0.yz * 0.42 * 0.65 + g1 * 1.15 * 0.35);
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
  if (ampScale > 1e-4 && vsDistSq < 3240000.0) {
    let activeWaves = select(waveCount, 2, vsDistSq > 57600.0);
    for (var i = 0; i < activeWaves; i++) {
      let w = GERSTNER_WAVES[i];
      let k = 6.2831853 / w.wavelengthM;
      let omega = sqrt(g * k) * w.speedScale;
      let a = w.amplitudeM * ampScale;
      let q = min(w.steepness, 0.7 / max(1e-4, k * a * f32(waveCount)));
      let ph = k * dot(w.dir, worldCoord) - omega * timeS;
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
      crest += max(0.0, sp) * invN * clamp(ampScale * 1.6, 0.0, 1.0);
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
  let distFade = 1.0 - smoothstep(32.0, 180.0, distM);
  if (distFade <= 0.001) {
    let wn = in.waveNormal;
    let farN = normalize(vec3<f32>(wn.x * cosT - wn.z * sinT, wn.y, wn.x * sinT + wn.z * cosT));
    return vec4<f32>(farN, 0.5);
  }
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
    let jitter = valueNoiseW(in.worldCoord * 0.15) * 0.35;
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
  let localN = normalize(vec3<f32>(
    in.waveNormal.x - rSample.y * bumpAmp,
    in.waveNormal.y - rSample.z * bumpAmp,
    max(0.15, in.waveNormal.z),
  ));
  let worldN = normalize(vec3<f32>(
    localN.x * cosT - localN.z * sinT,
    localN.y,
    localN.x * sinT + localN.z * cosT,
  ));
  return vec4<f32>(worldN, rSample.x);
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
  let distM = length(in.camRelPos);
  let farAlpha = 1.0 - smoothstep(water.tuning.x, water.tuning.y, distM);
  if (farAlpha <= 0.01) {
    discard;
  }
  let detail = evaluateSurfaceDetail(in, distM);
  let kindByte = max(1.0, round(in.surfaceInfo.y));
  var out: WaterPrepassOut;
  out.waterDepth = in.pos.z;
  out.waterSurface = vec4<f32>(
    octEncode(detail.xyz),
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
  let distM = length(in.camRelPos);
  let farFade = 1.0 - smoothstep(water.tuning.x, water.tuning.y, distM);
  if (farFade <= 0.005) {
    discard;
  }

  let isHero = water.tuning.z > 0.5;
  let hasSceneCopy = water.tuning.w > 0.5;
  let detail = evaluateSurfaceDetail(in, distM);
  let N = detail.xyz;
  let foamNoise = detail.w;
  let V = normalize(-in.camRelPos);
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
    let edgeRefract = smoothstep(0.15, 0.9, depthM) * smoothstep(0.35, 0.95, cov);
    let refractStrength = clamp(depthM * 0.012, 0.0, 0.028) * edgeRefract * (1.0 - smoothstep(20.0, 260.0, distM));
    let refractUv = clamp(screenUv + N.xy * refractStrength, vec2<f32>(0.001), vec2<f32>(0.999));
    let bg = textureSampleLevel(sceneCopyTex, reflectionSampler, refractUv, 0.0).rgb;
    underCol = bg * transmittance + bodyCol * (vec3<f32>(1.0) - transmittance);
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
  let speed = length(in.flowDepthCov.xy);
  let slope = in.surfaceInfo.x * 0.35;
  let shoreBand = 1.0 - smoothstep(0.04, 0.72, depthM);
  let shorePulse = 0.08 * sin(water.emissiveAndTime.w * 2.2 - depthM * 7.0);
  let shoreFoam = shoreBand * smoothstep(0.24, 0.72, foamNoise + shoreBand * 0.46 + shorePulse);
  let speedMask = smoothstep(water.rapids.y, water.rapids.y + 2.5, speed);
  let rapidsBoost = in.surfaceInfo.w;
  let baseRapids = speedMask * smoothstep(0.32, 0.78, foamNoise + speedMask * 0.35);
  let boostRapids = rapidsBoost * smoothstep(0.18, 0.68, foamNoise + rapidsBoost * 0.5);
  let rapidsFoam = clamp((baseRapids + boostRapids) * water.rapids.z, 0.0, 1.0);
  let dropMask = smoothstep(water.rapids.x, water.rapids.x + 0.19, slope);
  let dropFoam = clamp(dropMask * smoothstep(0.2, 0.65, foamNoise + dropMask * 0.45) * water.rapids.z, 0.0, 1.0);
  let crestFoam = smoothstep(0.55, 1.0, in.surfaceInfo.z) * smoothstep(0.35, 0.8, foamNoise) * 0.75;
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
  let foamLit = foamRgb * (sunCol * (ndotl * sunVis * 1.35) + skyAmbient * 1.8) * water.rapids.w;
  let glowDepth = 0.45 + 0.55 * (1.0 - exp(-depthM * 1.2)) + foam * 0.4;
  let color = mix(surfaceCol, foamLit, foam) + emissive * glowDepth;

  let edgeWidth = select(0.28, 0.08, isHero && hasSceneCopy);
  let shoreAlpha = smoothstep(0.0, edgeWidth, depthM) * smoothstep(0.01, 0.22, cov);
  let opaqueBlend = select(max(shoreAlpha * (1.0 - transmittance.g * 0.48), max(fresnel, foam)), shoreAlpha, isHero && hasSceneCopy);
  return vec4<f32>(color, clamp(opaqueBlend * farFade, 0.0, 1.0));
}
