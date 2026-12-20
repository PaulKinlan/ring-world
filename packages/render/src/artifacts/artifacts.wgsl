// M4 Physical Artifacts WGSL vertex & fragment body (bottles, wind chimes & Builders' relics,
// ?flags=physical-artifacts, order 252, Refs #194).
// Dual shader-f16 (af_f / af_v3) + f32 fallback: world/cylinder/clip/normal/shadow/AO/GGX denom
// math stays strictly f32; fragment Schlick Fresnel, sky-horizon IBL, patina weathering,
// and hue-preserving HDR cap (2.4) use af_f / af_v3.
// Zero pow(), zero derivatives, zero fragment discard (preserves Apple TBDR early-Z),
// strictly ordered smoothstep(lo < hi), exact 0-byte reducedMotion freeze.

const ARTIFACT_HDR_CAP: f32 = 2.4;
const ARTIFACT_CULLED_CLIP: vec4<f32> = vec4<f32>(2.0, 2.0, 2.0, 1.0);

struct ArtifactInstance {
  // x: ds (m), y: du (m), z: absH (m), w: scale
  relPosScale: vec4<f32>,
  // xyz: surface up normal, w: kindIdx (0=bottle, 1=chime, 2=relic)
  normalKind: vec4<f32>,
  // rgb: base albedo, w: patina [0..1]
  baseRgbPatina: vec4<f32>,
  // rgb: resonant glow HDR color, w: resonance [0..1]
  glowRgbResonance: vec4<f32>,
  // x: pulseHz, y: seed, z: metallic, w: driftingFlag
  animMeta: vec4<f32>,
};

struct ArtifactParams {
  drawDistFadeTimeMotion: vec4<f32>, // (drawDistM, fadeStartM, timeS, motionScale)
  countPad: vec4<f32>,               // (instanceCount, 0, 0, 0)
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: ArtifactParams;
@group(0) @binding(2) var<storage, read> instances: array<ArtifactInstance>;

struct ArtifactVertIn {
  @location(0) posPart: vec4<f32>,
  @location(1) normRough: vec4<f32>,
};

struct ArtifactVertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldRel: vec3<f32>,
  @location(1) worldNorm: vec3<f32>,
  @location(2) @interpolate(flat, either) baseRgb: vec3<f32>,
  @location(3) @interpolate(flat, either) glowRgb: vec3<f32>,
  @location(4) meta0: vec4<f32>, // (partTag, roughness, metallic, patina)
  @location(5) meta1: vec4<f32>, // (resonance, pulseWave, distFade, kindIdx)
};

fn buildArtifactBasis(upIn: vec3<f32>) -> mat3x3<f32> {
  let upLen2 = dot(upIn, upIn);
  let up = select(vec3<f32>(0.0, 0.0, 1.0), upIn * inverseSqrt(max(upLen2, 1e-8)), upLen2 > 1e-8);
  let refAxis = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(up.x) > 0.85);
  let right = normalize(cross(refAxis, up));
  let fwd = cross(up, right);
  return mat3x3<f32>(right, fwd, up);
}

fn clampArtifactHdr(rgb: vec3<f32>) -> vec3<f32> {
  let clean = min(select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0)), vec3<f32>(1e20));
  let peak = max(clean.x, max(clean.y, clean.z));
  if (peak > ARTIFACT_HDR_CAP) {
    return clean * (ARTIFACT_HDR_CAP / peak);
  }
  return clean;
}

@vertex
fn vsArtifact(v: ArtifactVertIn, @builtin(instance_index) instIdx: u32) -> ArtifactVertOut {
  var out: ArtifactVertOut;
  let inst = instances[instIdx];

  let dh = inst.relPosScale.z - frame.cameraRing.z;
  let dist = length(vec3<f32>(inst.relPosScale.x, inst.relPosScale.y, dh));
  let drawDist = max(params.drawDistFadeTimeMotion.x, 40.0);
  let fadeStart = min(max(20.0, params.drawDistFadeTimeMotion.y), drawDist - 1.0);
  let distFade = 1.0 - smoothstep(fadeStart, drawDist, dist);
  if (distFade <= 0.01) {
    out.clipPos = ARTIFACT_CULLED_CLIP;
    return out;
  }

  let scale = inst.relPosScale.w * distFade;
  let kindIdx = inst.normalKind.w;
  let pulseHz = inst.animMeta.x;
  let seed = inst.animMeta.y;
  let metallic = inst.animMeta.z;
  let drifting = inst.animMeta.w;
  let timeS = params.drawDistFadeTimeMotion.z;
  let motionScale = params.drawDistFadeTimeMotion.w;

  // Exact 0-byte reducedMotion freeze: motionScale == 0 locks phase & sway strictly to 0.
  let phase = timeS * motionScale * pulseHz * 6.2831853 + seed * 6.2831853;
  let activePhase = select(0.0, phase, motionScale > 0.5);
  let pulseWave = select(0.5, 0.5 + 0.5 * sin(activePhase), motionScale > 0.5);

  var localPos = v.posPart.xyz;
  let partTag = v.posPart.w;
  let isBottle = kindIdx < 0.5;
  let isRelic = kindIdx > 1.5;

  // Morph proportions per artifact kind in f32 local space.
  if (isBottle) {
    // Compact glass bottle with cork/alloy seal; tucks chime tubes inside bottle neck.
    localPos.x *= select(0.55, 0.16, partTag > 0.5 && partTag < 1.5);
    localPos.y *= select(0.55, 0.16, partTag > 0.5 && partTag < 1.5);
    localPos.z *= select(0.52, 0.42, partTag > 0.5 && partTag < 1.5);
    let bob = select(0.0, sin(activePhase * 1.15) * 0.045 * drifting, motionScale > 0.5);
    localPos.z += bob;
  } else if (isRelic) {
    // Towering Builders' relic plinth with subtly levitating crown fins.
    localPos.x *= select(1.15, 0.92, partTag > 0.5 && partTag < 1.5);
    localPos.y *= select(1.15, 0.92, partTag > 0.5 && partTag < 1.5);
    localPos.z *= select(1.22, 1.32, partTag > 0.5 && partTag < 1.5);
    let hover = select(0.0, sin(activePhase) * 0.075, motionScale > 0.5 && partTag > 0.5);
    localPos.z += hover;
  } else {
    // Wind chime: slender frame with gentle breeze sway on suspended rods (partTag == 1).
    let sway = select(
      0.0,
      sin(activePhase * 1.35) * 0.06,
      motionScale > 0.5 && partTag > 0.5 && partTag < 1.5,
    );
    let swayFactor = clamp((1.95 - localPos.z) * 0.8, 0.0, 1.0);
    localPos.x += sway * swayFactor;
  }

  let basis = buildArtifactBasis(inst.normalKind.xyz);
  let worldOff = basis * (localPos * scale);
  let worldDs = inst.relPosScale.x + worldOff.x;
  let worldDu = inst.relPosScale.y + worldOff.y;
  let worldH = inst.relPosScale.z + worldOff.z;
  let cylRel = cylinderCamRelPos(worldDs, worldDu, worldH, frame.cameraRing.z, frame.ring.x);

  let worldLocalN = basis * v.normRough.xyz;
  let rotN = cylinderRotateNormal(worldLocalN, worldDs, frame.ring.x);
  let rotLen2 = dot(rotN, rotN);
  let worldNorm = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rotN * inverseSqrt(max(rotLen2, 1e-8)),
    rotLen2 > 1e-8,
  );

  out.clipPos = frame.viewProj * vec4<f32>(cylRel, 1.0);
  out.worldRel = cylRel;
  out.worldNorm = worldNorm;
  out.baseRgb = inst.baseRgbPatina.xyz;
  out.glowRgb = inst.glowRgbResonance.xyz;
  out.meta0 = vec4<f32>(partTag, v.normRough.w, metallic, inst.baseRgbPatina.w);
  out.meta1 = vec4<f32>(inst.glowRgbResonance.w, pulseWave, distFade, kindIdx);
  return out;
}

@fragment
fn fsArtifact(in: ArtifactVertOut) -> @location(0) vec4<f32> {
  let nLen2 = dot(in.worldNorm, in.worldNorm);
  let N = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.worldNorm * inverseSqrt(max(nLen2, 1e-8)),
    nLen2 > 1e-8,
  );
  let distSq = dot(in.worldRel, in.worldRel);
  let V = -in.worldRel * inverseSqrt(max(distSq, 1e-8));

  let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-8)),
    sunLen2 > 1e-8,
  );
  let sunVis = clamp(select(0.0, frame.sunDir.w, frame.sunDir.w >= 0.0), 0.0, 1.0);
  let hv = L + V;
  let hvLen2 = dot(hv, hv);
  let H = select(N, hv * inverseSqrt(max(hvLen2, 1e-8)), hvLen2 > 1e-8);

  let ndotl = max(dot(N, L), 0.0);
  let ndotv = max(dot(N, V), 0.001);
  let ndoth = max(dot(N, H), 0.0);
  let vdoth = max(dot(V, H), 0.0);

  // Shadow + ambient occlusion sampled strictly in f32.
  let shadow = select(1.0, shadowAt(in.worldRel, N), ndotl > 0.0 && sunVis > 1e-5);
  var ao = 1.0;
  if (distSq < 57600.0) {
    let distM = sqrt(distSq);
    let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
    let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
    let screenUv = in.clipPos.xy * invSize;
    ao = ambientAt(screenUv, 1.0, distM);
  }
  let aoClamped = clamp(ao, 0.0, 1.5);

  let partTag = in.meta0.x;
  let baseRough = clamp(in.meta0.y, 0.08, 0.85);
  let instMetallic = clamp(in.meta0.z, 0.0, 1.0);
  let patina = clamp(in.meta0.w, 0.0, 1.0);
  let resonance = clamp(in.meta1.x, 0.0, 1.0);
  let pulseWave = clamp(in.meta1.y, 0.0, 1.0);
  let distFade = clamp(in.meta1.z, 0.0, 1.0);

  // Alloy collar & chime tubes get elevated metallic sheen; patina softens roughness toward verdigris.
  let isCollar = smoothstep(1.5, 2.0, partTag);
  let isTube = smoothstep(0.5, 1.0, partTag) * (1.0 - isCollar);
  let metalFactor = af_f(
    clamp(max(instMetallic, isCollar * 0.94 + isTube * 0.65) * (1.0 - patina * 0.45), 0.0, 0.98),
  );
  let rough = af_f(clamp(baseRough + patina * 0.28 - isCollar * 0.12, 0.08, 0.92));

  // Weathering patina blends toward verdigris-mineral tint (pre-clamped safely before f16 cast).
  let patinaTint = af_v3(af_f(0.18), af_f(0.36), af_f(0.32));
  let safeBase = clamp(select(vec3<f32>(0.0), in.baseRgb, in.baseRgb >= vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(4.0));
  let safeStar = clamp(
    select(vec3<f32>(0.25), frame.sunColor.rgb, frame.sunColor.rgb >= vec3<f32>(0.0)),
    vec3<f32>(0.25),
    vec3<f32>(64.0),
  );
  let safeGlow = clamp(select(vec3<f32>(0.0), in.glowRgb, in.glowRgb >= vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(64.0));
  let albedo = mix(af_v3(safeBase), patinaTint, af_f(patina * 0.42));
  let starCol = af_v3(safeStar);
  let glowCol = af_v3(safeGlow);

  // Cook-Torrance GGX microfacet specular + Smith visibility (f32 division avoids f16 denom^2 underflow).
  let roughF = f32(rough);
  let a = max(roughF * roughF, 0.015);
  let a2 = a * a;
  let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
  let kG = clamp(roughF * 0.45 + 0.08, 0.08, 0.50);
  let visDenom = max((ndotl * (1.0 - kG) + kG) * (ndotv * (1.0 - kG) + kG), 0.06);
  let ggxScalar = min((a2 * 0.318309886) / (denom * denom * 4.0 * visDenom), 12.0);

  // Power-free 5th-power Schlick Fresnel for direct specular (V.H) and grazing env IBL (N.V).
  let omvh = af_f(clamp(1.0 - vdoth, 0.0, 1.0));
  let omvh2 = omvh * omvh;
  let fresnelSpec = omvh2 * omvh2 * omvh;
  let omv = af_f(clamp(1.0 - ndotv, 0.0, 1.0));
  let omv2 = omv * omv;
  let fresnelView = omv2 * omv2 * omv;
  let f0 = mix(af_v3(af_f(0.05)), albedo, metalFactor);
  let specFresnel = f0 + (af_v3(af_f(1.0)) - f0) * fresnelSpec;
  let envFresnel = f0 + (af_v3(af_f(1.0)) - f0) * fresnelView;

  // Analytical sky-horizon & ground-bounce IBL via reflect(-V, N), matching terrain & hero-landmarks.
  let reflZ = reflect(-V, N).z;
  let rUp = af_f(clamp(reflZ, 0.0, 1.0));
  let omr = af_f(1.0) - rUp;
  let skyZenith = af_v3(af_f(0.10), af_f(0.17), af_f(0.30));
  let skyHorizon = af_v3(af_f(0.36), af_f(0.48), af_f(0.66));
  let skyEnvDay = starCol * mix(skyZenith, skyHorizon, omr * omr) * af_f(0.22 + 0.78 * sunVis);
  let skyEnvCol = mix(
    af_v3(af_f(0.018), af_f(0.026), af_f(0.042)),
    skyEnvDay,
    af_f(smoothstep(0.0, 0.15, sunVis)),
  );
  let groundBounce = af_v3(af_f(0.055), af_f(0.050), af_f(0.042)) * af_f(0.28 + 0.72 * sunVis);
  let envReflect = mix(groundBounce, skyEnvCol, af_f(smoothstep(-0.22, 0.18, reflZ)));
  let hemi = mix(groundBounce, skyEnvCol * af_f(0.75), af_f(0.5 + 0.5 * N.z));

  // Direct sunlight diffuse + GGX specular + sky-horizon reflected sheen + resonant bevel & core glow.
  let directLight = af_f(ndotl * shadow * sunVis);
  let diffTerm =
    albedo * (af_f(1.0) - metalFactor * af_f(0.82)) * (hemi * af_f(aoClamped) + starCol * directLight * af_f(1.35));
  let specTerm =
    specFresnel *
    starCol *
    af_f(ggxScalar * ndotl * shadow * sunVis * (0.85 + 0.65 * f32(metalFactor)));
  let envSpecTerm =
    envReflect * envFresnel * (af_f(1.0) - rough * af_f(0.62)) * af_f(mix(0.45, 1.0, min(aoClamped, 1.0)));

  let bevelRim = fresnelView * af_f(0.20 + 0.45 * isCollar + 0.30 * isTube);
  let resonantShimmer = af_f((0.18 + 0.45 * resonance) * (0.65 + 0.35 * pulseWave));
  let bevelGlint = mix(starCol, glowCol, af_f(0.65)) * bevelRim * af_f(0.45 + 0.45 * resonance);
  let coreEmit = glowCol * af_f(isCollar * 0.42 + isTube * 0.28) * resonantShimmer;

  let lit = clampArtifactHdr(
    vec3<f32>(diffTerm) + vec3<f32>(specTerm) + vec3<f32>(envSpecTerm) + vec3<f32>(bevelGlint) + vec3<f32>(coreEmit),
  );
  return vec4<f32>(lit, distFade);
}
