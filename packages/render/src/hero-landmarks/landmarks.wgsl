// Instanced sculpted 3D hero landmarks & dusk waypoint beacons (`?flags=hero-landmarks`, order 234).
// Prepended by `pipelines.ts` with f16/f32 type aliases (`hlf16`, `hlvec2..hlvec4`), FRAME_UNIFORMS_WGSL,
// CYLINDER_MATH_WGSL, OCTAHEDRAL_WGSL, shadowAtWgsl(1, useF16), and ambientSampleWgsl(2).
//
// Design invariants:
// - ZERO scale shrinking with distance: landmarks retain full true physical dimensions across
//   their entire 4.5 km draw range; outer 3.5..4.5 km horizon fade uses interleaved gradient noise
//   (IGN) screen-door dithering only on fade-band pipelines (`fsHeroLandmarkFade` / `fsHeroLandmarkPrepassFade`),
//   while solid and prepass-equal pipelines are strictly discard-free for hardware Early-Z / HSR.
// - Restrained twilight/night beacon shimmer (`0.22 Hz <= 0.35 Hz`), `sunVis`-gated, frozen cleanly
//   when `reducedMotion` sets `params.config.y = 0.0` (0-px frame delta).
// - Reversed-Z depth-tested (`depthCompare: 'equal'` after M1.5 prepass or `'greater'` standalone),
//   coalesced into `sharedColorPass` (zero extra render passes), zero `pow(0.0, ...)` calls.

struct HeroLandmarksParams {
  // x: animTimeS (wrapped), y: motionScale (0 when reducedMotion, 1 otherwise), z: drawDistanceM, w: reserved
  config: vec4<f32>,
};

struct HeroLandmarkInstance {
  // xyz: camera-relative tangent ds, du, absolute groundH (m); w: horizontal scaleM
  posScale: vec4<f32>,
  // x: yawRad, y: distFade (0..1), z: archetype (0..2), w: seedPhase (0..1)
  orientStyle: vec4<f32>,
  // rgb: weathered stone linear albedo, w: base stone roughness
  stoneCol: vec4<f32>,
  // rgb: waypoint beacon linear RGB, w: vertical heightScale
  beaconCol: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> hlParams: HeroLandmarksParams;
@group(0) @binding(2) var<storage, read> hlInstances: array<HeroLandmarkInstance>;

struct VIn {
  // xyz: local mesh metres (Z-up, embedded -2 m at base), w: material zone (0 stone, 0.35..0.8 alloy, >0.82 beacon)
  @location(0) posMat: vec4<f32>,
  // xyz: local outward CW unit normal, w: beacon emission mask [0..1]
  @location(1) normEmit: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // xyz: worldNormal, w: matZone [0..1]
  @location(0) normMat: hlvec4,
  @location(1) camRelPos: vec3<f32>,
  // rgb: base stone linear albedo, w: beaconEmit [0..1]
  @location(2) stoneEmit: hlvec4,
  // rgb: pre-pulsed beacon linear RGB (already dusk & shimmer modulated), w: distFade [0..1]
  @location(3) beaconFade: hlvec4,
  // xyz: local object metres (world-anchored stone strata & base patina, zero rebase swim), w: roughness
  @location(4) localRough: hlvec4,
};

const HERO_LANDMARKS_HDR_CAP: f32 = 8.0;

fn ignDither(fragXY: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(fragXY, vec2<f32>(0.06711056, 0.00583715))));
}

// Hue-preserving NaN/Inf-safe HDR clamp at the opaque landmark fragment exit (Metal 3 -ffast-math safe).
fn clampLandmarkHdr(rgb: vec3<f32>) -> vec3<f32> {
  let valid = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let finite = select(vec3<f32>(0.0), rgb, valid);
  let peak = max(finite.x, max(finite.y, finite.z));
  if (peak <= HERO_LANDMARKS_HDR_CAP) {
    return finite;
  }
  return finite * (HERO_LANDMARKS_HDR_CAP / peak);
}

@vertex
fn vsHeroLandmark(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let inst = hlInstances[instIdx];
  let distFade = clamp(inst.orientStyle.y, 0.0, 1.0);

  var out: VOut;
  if (distFade <= 0.015) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let ds0 = inst.posScale.x;
  let du0 = inst.posScale.y;
  let groundH = inst.posScale.z;
  // Full true physical dimensions at all distances — ZERO scale shrinking!
  let scaleM = max(0.25, inst.posScale.w);
  let heightScale = max(0.25, inst.beaconCol.w);
  let yaw = inst.orientStyle.x;
  let seedPhase = inst.orientStyle.w;

  let sx = in.posMat.x * scaleM;
  let sy = in.posMat.y * scaleM;
  let sz = in.posMat.z * heightScale;

  let cy = cos(yaw);
  let syaw = sin(yaw);
  let ls = sx * cy - sy * syaw;
  let lu = sx * syaw + sy * cy;

  let worldDs = ds0 + ls;
  let worldDu = du0 + lu;
  let worldH = groundH + sz;

  // Curved ringworld / O'Neill cylinder tangent transform matching Terrain/Fauna/Models.
  let invR = 1.0 / max(1000.0, frame.ring.x);
  let theta = worldDs * invR;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * sinHalf * sinHalf;
  let camRelPos = vec3<f32>(
    worldDs * s1 - worldH * sinTheta,
    worldDu,
    (worldH - frame.cameraRing.z) + worldDs * (s2 * sinHalf) - 2.0 * worldH * (sinHalf * sinHalf),
  );

  // Inverse-transpose non-uniform scale for normal, then yaw + cylinder curvature rotation.
  let nScaled = vec3<f32>(
    in.normEmit.x * heightScale,
    in.normEmit.y * heightScale,
    in.normEmit.z * scaleM,
  );
  let nYaw = vec3<f32>(
    nScaled.x * cy - nScaled.y * syaw,
    nScaled.x * syaw + nScaled.y * cy,
    nScaled.z,
  );
  let rotNorm = vec3<f32>(
    nYaw.x * cosTheta - nYaw.z * sinTheta,
    nYaw.y,
    nYaw.x * sinTheta + nYaw.z * cosTheta,
  );
  let nLenSq = dot(rotNorm, rotNorm);
  let worldNormal = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rotNorm * inverseSqrt(max(nLenSq, 1e-12)),
    nLenSq > 1e-12,
  );

  // Restrained twilight/night waypoint beacon shimmer (0.22 Hz <= 0.35 Hz, sunVis-gated,
  // completely frozen at 0-px delta when reducedMotion sets hlParams.config.y == 0).
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let duskWeight = 1.0 - smoothstep(0.10, 0.58, sunVis);
  let motionScale = clamp(hlParams.config.y, 0.0, 1.0);
  let calmAngle = (hlParams.config.x * 0.22 + seedPhase) * 6.2831853 * motionScale;
  let calmPulse = mix(1.0, 0.86 + 0.14 * sin(calmAngle), motionScale);
  // Subtle sunlit crystalline glint by day (0.14), warm calm waypoint luminescence at dusk/night (1.35).
  let beaconIntensity = mix(0.14, 1.35, duskWeight) * calmPulse * distFade;
  let preBeacon = inst.beaconCol.rgb * beaconIntensity;

  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.normMat = hlvec4(hlvec3(worldNormal), hlf16(clamp(in.posMat.w, 0.0, 1.0)));
  out.camRelPos = camRelPos;
  out.stoneEmit = hlvec4(
    hlvec3(clamp(inst.stoneCol.rgb, vec3<f32>(0.0), vec3<f32>(64.0))),
    hlf16(clamp(in.normEmit.w, 0.0, 1.0)),
  );
  out.beaconFade = hlvec4(
    hlvec3(clamp(preBeacon, vec3<f32>(0.0), vec3<f32>(64.0))),
    hlf16(distFade),
  );
  out.localRough = hlvec4(
    hlvec3(clamp(in.posMat.xyz * 0.1, vec3<f32>(-20.0), vec3<f32>(20.0))),
    hlf16(clamp(inst.stoneCol.w, 0.15, 0.95)),
  );
  return out;
}

struct HeroLandmarkPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

fn evalHeroLandmarkPrepass(in: VOut) -> HeroLandmarkPrepassOut {
  let nRaw = vec3<f32>(in.normMat.xyz);
  let nLenSq = dot(nRaw, nRaw);
  let N = select(vec3<f32>(0.0, 0.0, 1.0), nRaw * inverseSqrt(max(nLenSq, 1e-12)), nLenSq > 1e-12);
  let matZone = f32(in.normMat.w);
  let isMetal = smoothstep(0.38, 0.66, matZone) * (1.0 - smoothstep(0.78, 0.92, matZone));
  let roughness = mix(clamp(f32(in.localRough.w), 0.55, 0.95), 0.28, isMetal);

  let invSize = select(
    frame.viewport.zw,
    frame.internalSize.zw,
    frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5,
  );
  let curUv =
    in.clipPos.xy * invSize - vec2<f32>(frame.jitter.x * 0.5, -frame.jitter.y * 0.5);
  let prevClip = frame.prevViewProj * vec4<f32>(in.camRelPos, 1.0);
  var motionUv = vec2<f32>(2.0, 2.0);
  if (prevClip.w > 1e-6) {
    let prevNdc = prevClip.xy / prevClip.w;
    let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
    motionUv = curUv - prevUv;
  }

  var out: HeroLandmarkPrepassOut;
  out.normalRoughness = vec4<f32>(octEncode(N), roughness, 1.0 / 255.0);
  out.motion = motionUv;
  return out;
}

// Discard-free opaque prepass entry (Phase (a) before terrain -> full hardware Early-Z / HSR).
@fragment
fn fsHeroLandmarkPrepass(in: VOut) -> HeroLandmarkPrepassOut {
  return evalHeroLandmarkPrepass(in);
}

// Outer-range (3.5..4.5 km) horizon dither prepass entry (Phase (c) after terrain Hi-Z).
@fragment
fn fsHeroLandmarkPrepassFade(in: VOut) -> HeroLandmarkPrepassOut {
  let distFade = f32(in.beaconFade.w);
  if (distFade < 0.995) {
    if (ignDither(in.clipPos.xy) > distFade) {
      discard;
    }
  }
  return evalHeroLandmarkPrepass(in);
}

fn shadeHeroLandmark(in: VOut) -> vec4<f32> {
  let nRaw = vec3<f32>(in.normMat.xyz);
  let nLenSq = dot(nRaw, nRaw);
  let N = select(vec3<f32>(0.0, 0.0, 1.0), nRaw * inverseSqrt(max(nLenSq, 1e-12)), nLenSq > 1e-12);

  let distSq = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(distSq, 1e-8));
  let distM = distSq * invDist;
  let V = -in.camRelPos * invDist;

  let matZone = f32(in.normMat.w);
  let beaconEmit = f32(in.stoneEmit.w);
  let stoneBase = vec3<f32>(in.stoneEmit.rgb);
  let localP = vec3<f32>(in.localRough.xyz) * 10.0;
  let baseStoneRough = f32(in.localRough.w);

  // Carved weathered stone vs brushed Builder alloy trim.
  let isMetal = smoothstep(0.38, 0.66, matZone) * (1.0 - smoothstep(0.78, 0.92, matZone));

  // Procedural world-anchored stone strata & base plinth patina (zero texture lookups, zero rebase swim).
  let strata = 0.5 + 0.5 * sin(localP.z * 2.15 + sin(localP.x * 0.45 + localP.y * 0.35) * 1.4);
  let grain = 0.5 + 0.5 * sin(localP.x * 5.7 + localP.y * 4.3 + localP.z * 3.1);
  let basePatina = 1.0 - smoothstep(-0.5, 4.2, localP.z);
  let carvedStone = stoneBase * (0.86 + 0.16 * strata + 0.08 * grain) * mix(1.0, 0.78, basePatina);

  // Brushed gunmetal-bronze Builder alloy trim with anisotropic-feel micro-roughness.
  let alloyAlbedo = mix(vec3<f32>(0.34, 0.32, 0.29), vec3<f32>(0.48, 0.42, 0.31), strata);
  let albedo = mix(carvedStone, alloyAlbedo, isMetal);
  let metalness = isMetal * 0.84;
  let roughness = mix(
    clamp(baseStoneRough + (grain - 0.5) * 0.10, 0.55, 0.95),
    clamp(0.24 + 0.10 * grain, 0.18, 0.42),
    isMetal,
  );

  let sunLenSq = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLenSq, 1e-12)),
    sunLenSq > 1e-12,
  );
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;

  var ao = 1.0;
  if (distM < 320.0 && ambientSampleParams.x > 0.0) {
    let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
    let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
    let screenUv = in.clipPos.xy * invSize;
    ao = ambientAt(screenUv, 1.0, distM);
  }
  // Subtle structural cavity darkening at ground-contact plinth & recessed bands.
  let structAo = mix(0.76, 1.0, smoothstep(-0.5, 3.0, localP.z));
  let totalAo = ao * structAo;

  let ndotv = max(dot(N, V), 0.001);
  let omv = clamp(1.0 - ndotv, 0.0, 1.0);
  let omv2 = omv * omv;
  let fresnel5 = omv2 * omv2 * omv;
  let f0 = mix(vec3<f32>(0.04), albedo, metalness);
  let fresnel = f0 + (vec3<f32>(1.0) - f0) * fresnel5;

  let rawNdotL = dot(N, L);
  var direct = vec3<f32>(0.0);
  if (sunVis > 1e-5 && rawNdotL > -0.15) {
    let sh = shadowAt(in.camRelPos, N);
    if (sh > 0.0) {
      let ndotl = max(rawNdotL, 0.0);
      let diffWeight = (1.0 - metalness) * (1.0 / 3.14159265);
      // Algebraic GGX microfacet specular (zero pow()).
      let hRaw = L + V;
      let hLenSq = dot(hRaw, hRaw);
      let H = select(N, hRaw * inverseSqrt(max(hLenSq, 1e-12)), hLenSq > 1e-12);
      let ndoth = max(dot(N, H), 0.0);
      let vdoth = max(dot(V, H), 0.0);
      let a = roughness * roughness;
      let a2 = max(a * a, 0.0012);
      let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
      let D = a2 / max(3.14159265 * denom * denom, 1e-5);
      let omh = clamp(1.0 - vdoth, 0.0, 1.0);
      let omh2 = omh * omh;
      let Fspec = f0 + (vec3<f32>(1.0) - f0) * (omh2 * omh2 * omh);
      let vis = 0.25 / max(ndotl * ndotv + 0.12, 0.12);
      let spec = Fspec * (D * vis * 0.45);
      let diffuse = albedo * (diffWeight * 3.14159265 * (ndotl * 1.65 + max(0.0, rawNdotL + 0.15) * 0.12));
      direct = (diffuse + spec * (0.35 + 1.45 * ndotl)) * sunCol * (sunVis * sh);
    }
  }

  // Analytic hemisphere & horizon sky-bounce IBL so dark metallic trim & shadowed stone stay sculpted.
  let upFactor = 0.5 + 0.5 * N.z;
  let zenithSky = max(sunCol * (0.28 * sunVis), vec3<f32>(0.022, 0.034, 0.058));
  let horizonGlow = max(sunCol * (0.36 * sunVis), vec3<f32>(0.036, 0.044, 0.062));
  let groundBounce = vec3<f32>(0.055, 0.050, 0.042) * (0.28 + 0.72 * sunVis);
  let hemi = mix(groundBounce, zenithSky, upFactor);

  let reflZ = reflect(-V, N).z;
  let envReflect = mix(
    groundBounce * 1.15,
    mix(horizonGlow, zenithSky, smoothstep(0.0, 0.65, max(reflZ, 0.0))),
    smoothstep(-0.22, 0.18, reflZ),
  );
  let indirectDiff = albedo * (1.0 - metalness) * hemi * totalAo;
  let indirectSpec = envReflect * fresnel * (1.0 - roughness * 0.65) * mix(0.45, 1.0, totalAo);

  // Restrained dusk/night waypoint beacon emission on crown crystals, glyph bands, and portal inner ring.
  let emissive = select(vec3<f32>(0.0), vec3<f32>(in.beaconFade.rgb) * beaconEmit, beaconEmit > 0.02);

  let color = direct + indirectDiff + indirectSpec + emissive;
  return vec4<f32>(clampLandmarkHdr(color), 1.0);
}

// Discard-free lit fragment entry (used by prepass-equal coalesced path and solid standalone draws).
@fragment
fn fsHeroLandmark(in: VOut) -> @location(0) vec4<f32> {
  return shadeHeroLandmark(in);
}

// Dithered lit fragment entry (used only for outer 3.5..4.5 km fade band when prepass did not run).
@fragment
fn fsHeroLandmarkFade(in: VOut) -> @location(0) vec4<f32> {
  let distFade = f32(in.beaconFade.w);
  if (distFade < 0.995) {
    if (ignDither(in.clipPos.xy) > distFade) {
      discard;
    }
  }
  return shadeHeroLandmark(in);
}
