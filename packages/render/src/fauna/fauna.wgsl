// Instanced procedural organic fauna v2 vertex-animation, anatomical PBR shading (fur, feathers,
// wet iridescent scales, metallic chitin, brushed alloy + glass visor + optic core), glossy eyes,
// backlit rim subsurface scattering, dusk bioluminescence, and grounded contact shadows (#5229).
// Prepended by `pass.ts` with f16/f32 type aliases (`ff16`, `fvec2..fvec4`), FRAME_UNIFORMS_WGSL,
// CYLINDER_MATH_WGSL, shadowAtWgsl(1), and ambientSampleWgsl(2).

struct FaunaParams {
  // x: animTimeS, y: motionScale (0 when reducedMotion), z: drawDistanceM, w: shadowFadeDistM
  config: vec4<f32>,
};

struct FaunaInstance {
  // xyz: camera-relative tangent ds, du, absolute h (m); w: bodyLengthM
  posScale: vec4<f32>,
  // x: yawRad, y: pitchRad, z: speedNorm (0..2.5), w: phaseOffset
  orientMotion: vec4<f32>,
  // rgb: base linear albedo [0.02, 0.65], w: heightAspect
  baseAspect: vec4<f32>,
  // rgb: accent linear albedo [0.02, 0.65], w: planId (0..4)
  accentPlan: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> faunaParams: FaunaParams;
@group(0) @binding(2) var<storage, read> faunaInstances: array<FaunaInstance>;

// Material region IDs packed into `uvAoMat.w` (#5228/#5229/#5230 contract):
// 0: body, 1: belly, 2: crest, 3: eye (or glass visor on construct), 4: horn/beak/claw/hoof,
// 5: membrane (ear/wing/fin translucency), 6: emissive (optic core / glowing seams), 7: trim.
const MAT_BODY: i32 = 0;
const MAT_BELLY: i32 = 1;
const MAT_CREST: i32 = 2;
const MAT_EYE: i32 = 3;
const MAT_HORN: i32 = 4;
const MAT_MEMBRANE: i32 = 5;
const MAT_EMISSIVE: i32 = 6;
const MAT_TRIM: i32 = 7;

struct VIn {
  // xyz: local position (normalized to bodyLength = 1.0), w: accent/biolum mix [0..1]
  @location(0) posTone: vec4<f32>,
  // xyz: smooth/crease-split local outward normal, w: part code (0 torso, 1..4 limbs/wings, 5 tail)
  @location(1) normPart: vec4<f32>,
  // xy: body-space UV [0..1], z: baked vertex AO [0..1], w: anatomical materialId (0..7)
  @location(2) uvAoMat: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // xyz: worldNormal, w: baked anatomical vertex AO [0..1]
  @location(0) normRough: fvec4,
  @location(1) camRelPos: vec3<f32>,
  // rgb: base linear albedo, w: tone [0..1]
  @location(2) albedoGlow: fvec4,
  // rgb: accent linear albedo, w: bioPulse [0..1]
  @location(3) accentPulse: fvec4,
  // xy: body UV [0..1], z: planId (0..4), w: materialId (0..7)
  @location(4) uvPlanMat: fvec4,
};

struct ShadowVOut {
  @builtin(position) clipPos: vec4<f32>,
  // xy: local quad [-1..1], z: opacity scale, w: hover softness
  @location(0) uvAlpha: fvec4,
};

fn faunaHash21(p: vec2<f32>) -> f32 {
  let q = fract(p * vec2<f32>(123.34, 456.21));
  let d = dot(q, q + 45.32);
  return fract(d * (q.x + q.y));
}

fn faunaNoise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = faunaHash21(i);
  let b = faunaHash21(i + vec2<f32>(1.0, 0.0));
  let c = faunaHash21(i + vec2<f32>(0.0, 1.0));
  let d = faunaHash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn ggxSpec(ndoth: f32, ndotv: f32, ndotl: f32, rough: f32) -> f32 {
  let a = max(0.04, rough * rough);
  let a2 = a * a;
  let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
  let D = a2 / max(3.14159265 * denom * denom, 1e-5);
  let k = (rough + 1.0);
  let k8 = (k * k) * 0.125;
  let gv = ndotv / max(ndotv * (1.0 - k8) + k8, 1e-4);
  let gl = ndotl / max(ndotl * (1.0 - k8) + k8, 1e-4);
  return (D * gv * gl) / max(4.0 * ndotv * ndotl, 0.05);
}

fn animateLocalPos(
  localPos: vec3<f32>,
  partId: i32,
  planId: i32,
  phase: f32,
  speedNorm: f32,
) -> vec3<f32> {
  var p = localPos;
  let amp = min(1.0, 0.25 + 0.75 * speedNorm);

  if (planId == 0) {
    // Grazer: organic traveling spine undulation + neck stride bob + 2-joint quadruped gait + tail whip.
    let stride = 0.26 * amp;
    if (partId == 0) {
      let spineWave = sin(phase - p.x * 3.4);
      let neckFlex = smoothstep(0.18, 0.56, p.x);
      p.y += spineWave * 0.026 * amp;
      p.z += cos(phase * 2.0 - p.x * 2.2) * 0.024 * amp + sin(phase) * 0.022 * neckFlex * amp;
    } else if (partId >= 1 && partId <= 4) {
      let signFlip = select(1.0, -1.0, partId == 2 || partId == 3);
      let lever = max(0.0, 0.54 - p.z);
      let kneeBend = sin(phase + 0.45) * signFlip * 0.032 * amp * sin(clamp(lever / 0.54, 0.0, 1.0) * 3.14159);
      p.x += (sin(phase) * signFlip) * stride * lever * 1.9 + kneeBend;
      p.z += max(0.0, cos(phase) * signFlip) * 0.095 * amp * lever;
    } else if (partId == 5) {
      let tailFlex = max(0.0, -0.34 - p.x) * 4.2;
      p.y += sin(phase * 1.15 - p.x * 4.5) * 0.09 * tailFlex;
      p.z += cos(phase * 2.0) * 0.032 * tailFlex * amp;
    }
  } else if (planId == 1) {
    // Glider: multi-stage phase-lagged dihedral wing-flap articulation + soar counter-lift & tail pitch.
    if (partId == 1 || partId == 2) {
      let span = abs(p.y);
      let wingPhase = phase - span * 0.72;
      let beat = sin(wingPhase) * (0.3 + 0.16 * speedNorm);
      let innerFlex = span * span;
      let tipLag = smoothstep(0.35, 1.04, span);
      p.z += beat * innerFlex * 0.58 + cos(wingPhase) * tipLag * 0.055 * amp;
      p.x -= abs(beat) * innerFlex * 0.09;
    } else if (partId == 0) {
      p.z -= sin(phase) * 0.038 * (0.5 + 0.5 * amp);
      p.y += sin(phase * 0.5 - p.x * 2.4) * 0.012 * amp;
    } else if (partId == 5) {
      p.z += sin(phase - 0.85) * 0.06;
    }
  } else if (planId == 2) {
    // Shoaler: fluid carangiform traveling axial S-wave intensifying from snout (+0.50) to fluke (-0.62).
    let tailProx = clamp(0.52 - p.x, 0.0, 1.15);
    let wave = sin(phase - p.x * 6.8) * (0.045 + 0.16 * amp) * (tailProx * tailProx);
    p.y += wave;
    if (partId == 1 || partId == 2) {
      p.z += sin(phase * 1.5 - abs(p.y) * 2.5) * select(1.0, -1.0, partId == 2) * 0.03;
    }
  } else if (planId == 3) {
    // Burrower: organic segmented carapace spine pitch/roll + rapid alternating tripod scuttle + claw dig.
    let scuttle = phase * 1.8;
    if (partId >= 1 && partId <= 4) {
      let lever = max(0.0, 0.23 - p.z);
      let signFlip = select(1.0, -1.0, partId == 2 || partId == 3);
      p.x += (sin(scuttle) * signFlip) * 0.18 * amp * lever * 4.5;
      p.z += max(0.0, cos(scuttle) * signFlip) * 0.075 * amp * lever * 4.5;
    } else if (partId == 0) {
      p.z += 0.016 * amp * sin(scuttle * 2.0 - p.x * 3.0);
      p.y += 0.012 * amp * sin(scuttle - p.x * 3.2);
    } else if (partId == 5) {
      p.z += 0.024 * sin(scuttle - p.x * 4.0);
      p.y += 0.018 * amp * cos(scuttle);
    }
  } else {
    // Construct: calm harmonic hover levitation + slow counter-rotating collar/ring + emitter articulation.
    p.z += sin(phase * 0.75) * 0.04;
    if (partId == 1) {
      let rot = phase * 0.35;
      let c = cos(rot);
      let s = sin(rot);
      let rx = p.x * c - p.y * s;
      let ry = p.x * s + p.y * c;
      p.x = rx;
      p.y = ry;
    } else if (partId == 2 || partId == 3) {
      p.z += cos(phase * 1.2 + select(0.0, 1.5, partId == 3)) * 0.028;
    }
  }

  return p;
}

@vertex
fn vsFauna(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let inst = faunaInstances[instIdx];
  let ds0 = inst.posScale.x;
  let du0 = inst.posScale.y;
  let absH = inst.posScale.z;

  // Smooth horizon scale taper in outer 12% of draw distance; cull collapsed instances in VS so FS has no discard.
  let dz0 = absH - frame.cameraRing.z;
  let approxDistSq = ds0 * ds0 + du0 * du0 + dz0 * dz0;
  let drawDist = max(50.0, faunaParams.config.z);
  let fadeStart = drawDist * 0.88;
  var distFade = 1.0;
  if (approxDistSq >= drawDist * drawDist) {
    distFade = 0.0;
  } else if (approxDistSq > fadeStart * fadeStart) {
    distFade = 1.0 - smoothstep(fadeStart, drawDist, sqrt(approxDistSq));
  }

  var out: VOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  out.normRough = fvec4(ff16(0.0));
  out.camRelPos = vec3<f32>(0.0);
  out.albedoGlow = fvec4(ff16(0.0));
  out.accentPulse = fvec4(ff16(0.0));
  out.uvPlanMat = fvec4(ff16(0.0));
  distFade = select(0.0, distFade, (distFade > 0.0) && (distFade <= 1e20));
  if (distFade <= 0.01) {
    return out;
  }

  let scaleM = inst.posScale.w;
  let yaw = inst.orientMotion.x;
  let pitch = inst.orientMotion.y;
  let speedNorm = inst.orientMotion.z;
  let phaseOffset = inst.orientMotion.w;

  let planId = i32(inst.accentPlan.w + 0.5);
  let partId = i32(in.normPart.w + 0.5);
  let motionScale = faunaParams.config.y;
  let rateHz = select(5.2, 7.0, planId == 2 || planId == 3);
  let animPhase = phaseOffset + faunaParams.config.x * rateHz * (0.4 + 0.6 * speedNorm) * motionScale;

  let animPos = animateLocalPos(in.posTone.xyz, partId, planId, animPhase, speedNorm);
  let heightRatio = inst.baseAspect.w;

  let sx = animPos.x * scaleM * distFade;
  let sy = animPos.y * scaleM * distFade;
  let sz = animPos.z * scaleM * heightRatio * distFade;

  // Apply gentle pitch around local +y, then yaw in tangent (ds, du, dh) plane.
  let cp = cos(pitch);
  let sp = sin(pitch);
  let px = sx * cp - sz * sp;
  let pz = sx * sp + sz * cp;

  let cy = cos(yaw);
  let syaw = sin(yaw);
  let ls = px * cy - sy * syaw;
  let lu = px * syaw + sy * cy;

  let worldDs = ds0 + ls;
  let worldDu = du0 + lu;
  let worldH = absH + pz;

  // Combine camera-relative cylinder transform and normal tangent rotation into one trig evaluation.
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

  // Transform local normal (including construct rotating collar/ring normal spin) into curved cylinder frame.
  var nIn = in.normPart.xyz;
  if (planId == 4 && partId == 1) {
    let rot = animPhase * 0.35;
    let rc = cos(rot);
    let rs = sin(rot);
    nIn = vec3<f32>(nIn.x * rc - nIn.y * rs, nIn.x * rs + nIn.y * rc, nIn.z);
  }
  // Account for non-uniform vertical aspect scaling on normals cleanly.
  nIn = vec3<f32>(nIn.x, nIn.y, nIn.z / max(heightRatio, 0.35));
  let npX = nIn.x * cp - nIn.z * sp;
  let npZ = nIn.x * sp + nIn.z * cp;
  let nRot = vec3<f32>(npX * cy - nIn.y * syaw, npX * syaw + nIn.y * cy, npZ);
  let rotNorm = vec3<f32>(
    nRot.x * cosTheta - nRot.z * sinTheta,
    nRot.y,
    nRot.x * sinTheta + nRot.z * cosTheta,
  );
  let nLenSq = dot(rotNorm, rotNorm);
  let worldNormal = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rotNorm * inverseSqrt(max(nLenSq, 1e-12)),
    nLenSq > 1e-12,
  );

  let tone = clamp(in.posTone.w, 0.0, 1.0);
  let bakedAo = clamp(in.uvAoMat.z, 0.15, 1.0);
  let matId = clamp(in.uvAoMat.w, 0.0, 7.0);

  // Calm 0.25 Hz breathing pulse (WCAG 2.2 SC 2.3.1 safe, frozen when motionScale == 0).
  let bioPulse = select(
    0.86,
    0.74 + 0.26 * sin(faunaParams.config.x * 1.5707963 * motionScale + phaseOffset * 1.7),
    motionScale > 0.01,
  );
  let safeBaseRgb = select(
    vec3<f32>(0.18),
    min(inst.baseAspect.rgb, vec3<f32>(4.0)),
    (inst.baseAspect.rgb >= vec3<f32>(0.0)) & (inst.baseAspect.rgb <= vec3<f32>(1e20)),
  );
  let safeAccentRgb = select(
    vec3<f32>(0.18),
    min(inst.accentPlan.rgb, vec3<f32>(4.0)),
    (inst.accentPlan.rgb >= vec3<f32>(0.0)) & (inst.accentPlan.rgb <= vec3<f32>(1e20)),
  );

  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.normRough = fvec4(fvec3(worldNormal), ff16(bakedAo));
  out.camRelPos = camRelPos;
  out.albedoGlow = fvec4(fvec3(safeBaseRgb), ff16(tone));
  out.accentPulse = fvec4(fvec3(safeAccentRgb), ff16(bioPulse));
  out.uvPlanMat = fvec4(ff16(in.uvAoMat.x), ff16(in.uvAoMat.y), ff16(f32(planId)), ff16(matId));
  return out;
}

@fragment
fn fsFauna(in: VOut) -> @location(0) vec4<f32> {
  let rawN = vec3<f32>(in.normRough.xyz);
  let nLen2 = dot(rawN, rawN);
  let N = select(vec3<f32>(0.0, 0.0, 1.0), rawN * inverseSqrt(max(nLen2, 1e-12)), nLen2 > 1e-12);
  let vertexAo = clamp(f32(in.normRough.w), 0.15, 1.0);

  let baseRgb = vec3<f32>(in.albedoGlow.rgb);
  let tone = clamp(f32(in.albedoGlow.w), 0.0, 1.0);
  let accentRgb = vec3<f32>(in.accentPulse.rgb);
  let bioPulse = clamp(f32(in.accentPulse.w), 0.0, 1.5);
  let uv = vec2<f32>(f32(in.uvPlanMat.x), f32(in.uvPlanMat.y));
  let planId = i32(f32(in.uvPlanMat.z) + 0.5);
  let matId = i32(f32(in.uvPlanMat.w) + 0.5);

  let distSq = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(distSq, 1e-8));
  let distM = distSq * invDist;
  let V = -in.camRelPos * invDist;
  let detailFade = 1.0 - smoothstep(38.0, 58.0, distM);

  let sunLenSq = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let Lf32 = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLenSq, 1e-12)),
    sunLenSq > 1e-12,
  );
  let L = fvec3(Lf32);
  let sunVis = select(
    0.0,
    clamp(frame.sunDir.w, 0.0, 1.0),
    (frame.sunDir.w >= -1e20) && (frame.sunDir.w <= 1e20),
  );
  let sunVisH = ff16(sunVis);
  let sunCol = select(
    vec3<f32>(0.0),
    min(frame.sunColor.rgb, vec3<f32>(64.0)),
    (frame.sunColor.rgb >= vec3<f32>(0.0)) & (frame.sunColor.rgb <= vec3<f32>(1e20)),
  );

  let ndotv = max(dot(N, V), 0.001);
  let omv = clamp(1.0 - ndotv, 0.0, 1.0);
  let fresnel = omv * omv * omv;

  // --- Anatomical & species-specific procedural surface synthesis ---
  var albedo = mix(baseRgb, accentRgb, tone);
  var rough = 0.56;
  var metallic = 0.0;
  var specStrength = 0.25;
  var sssStrength = 0.35;
  var dayEmissive = vec3<f32>(0.0);
  var bioMask = 0.0;

  if (planId == 0) {
    // Grazer: organic dappled coat mottling & subtle shoulder stripes + soft velvety fur sheen.
    rough = 0.72;
    specStrength = 0.14;
    sssStrength = 0.42;
    if (detailFade > 0.01 && (matId == MAT_BODY || matId == MAT_BELLY || matId == MAT_CREST)) {
      let n = faunaNoise2(uv * vec2<f32>(14.0, 10.0));
      let stripes = 0.5 + 0.5 * sin(uv.x * 26.0 + n * 3.4);
      let dorsalBand = smoothstep(0.22, 0.78, uv.y);
      let mottle = mix(n, stripes, 0.45 * dorsalBand) * detailFade;
      albedo = mix(albedo * (0.88 + 0.22 * mottle), accentRgb, mottle * 0.22 * dorsalBand);
      rough = clamp(rough + (0.5 - n) * 0.16 * detailFade, 0.48, 0.90);
    }
    bioMask = smoothstep(0.68, 0.96, tone);
  } else if (planId == 1) {
    // Glider: feathered vane barbs + iridescent wingtip shimmer + strong backlit feather translucency.
    rough = 0.48;
    specStrength = 0.34;
    sssStrength = 0.75;
    if (detailFade > 0.01 && (matId == MAT_BODY || matId == MAT_CREST || matId == MAT_MEMBRANE)) {
      let barb = 0.5 + 0.5 * sin(uv.x * 46.0 + uv.y * 8.0);
      let scallop = fract(uv.y * 10.0 + 0.25 * sin(uv.x * 18.0));
      let vaneShade = 0.90 + 0.16 * barb * smoothstep(0.0, 0.35, scallop);
      albedo = albedo * mix(1.0, vaneShade, detailFade);
      let iridTint = mix(vec3<f32>(0.18, 0.65, 0.72), vec3<f32>(0.85, 0.64, 0.28), clamp(uv.x, 0.0, 1.0));
      albedo = mix(albedo, iridTint, fresnel * (0.28 * detailFade) * select(0.4, 1.0, matId == MAT_CREST || matId == MAT_MEMBRANE));
      rough = clamp(0.44 + (1.0 - barb) * 0.14 * detailFade, 0.30, 0.72);
    }
    bioMask = smoothstep(0.64, 0.95, tone);
  } else if (planId == 2) {
    // Shoaler: wet overlapping iridescent scales + crisp specular + translucent fins.
    rough = 0.22;
    specStrength = 0.72;
    sssStrength = 0.65;
    if (detailFade > 0.01 && (matId == MAT_BODY || matId == MAT_BELLY || matId == MAT_CREST)) {
      let su = uv.x * 24.0;
      let sv = uv.y * 14.0 + 0.5 * floor(su);
      let cell = fract(vec2<f32>(su, sv)) - vec2<f32>(0.5);
      let scaleDist = dot(cell, cell);
      let scaleRim = smoothstep(0.28, 0.14, scaleDist);
      let irid = mix(vec3<f32>(0.16, 0.72, 0.78), vec3<f32>(0.42, 0.34, 0.82), clamp(ndotv * 1.2, 0.0, 1.0));
      albedo = albedo * mix(1.0, 0.82 + 0.28 * scaleRim, detailFade);
      albedo = mix(albedo, irid, fresnel * 0.38 * detailFade);
      rough = clamp(0.18 + (1.0 - scaleRim) * 0.14 * detailFade, 0.12, 0.42);
    }
    bioMask = smoothstep(0.60, 0.94, tone);
  } else if (planId == 3) {
    // Burrower: segmented metallic chitin carapace plates + luminous seam ridges.
    rough = 0.28;
    metallic = 0.34;
    specStrength = 0.64;
    sssStrength = 0.14;
    if (detailFade > 0.01 && (matId == MAT_BODY || matId == MAT_CREST || matId == MAT_TRIM)) {
      let seg = fract(uv.x * 9.0);
      let seam = 1.0 - smoothstep(0.0, 0.10, seg) * smoothstep(1.0, 0.90, seg);
      let grain = faunaNoise2(uv * vec2<f32>(20.0, 16.0));
      albedo = albedo * mix(1.0, 0.86 + 0.20 * grain, detailFade);
      albedo = mix(albedo, albedo * 0.42, seam * 0.75 * detailFade);
      rough = clamp(0.24 + seam * 0.28 * detailFade, 0.16, 0.65);
      // Warm luminous chitin seams along dorsal ridges.
      let seamGlow = seam * smoothstep(0.55, 0.92, tone) * detailFade;
      dayEmissive += mix(accentRgb, vec3<f32>(0.95, 0.56, 0.18), 0.45) * (seamGlow * 0.85 * bioPulse);
    }
    bioMask = smoothstep(0.62, 0.95, tone);
  } else {
    // Construct: brushed anodized alloy chassis + panel seams + glass visor + crisp optic core.
    rough = 0.30;
    metallic = 0.56;
    specStrength = 0.78;
    sssStrength = 0.04;
    if (detailFade > 0.01 && (matId == MAT_BODY || matId == MAT_TRIM)) {
      let brush = faunaNoise2(vec2<f32>(uv.x * 52.0, uv.y * 7.0));
      let panelU = min(fract(uv.x * 5.0), 1.0 - fract(uv.x * 5.0));
      let panelV = min(fract(uv.y * 4.0), 1.0 - fract(uv.y * 4.0));
      let panelSeam = 1.0 - smoothstep(0.015, 0.05, min(panelU, panelV));
      albedo = albedo * mix(1.0, 0.90 + 0.18 * brush, detailFade);
      albedo = mix(albedo, albedo * 0.48, panelSeam * 0.7 * detailFade);
      rough = clamp(0.26 + (1.0 - brush) * 0.10 * detailFade + panelSeam * 0.22 * detailFade, 0.14, 0.65);
    }
    // Legacy tone-based construct glow preserved cleanly alongside explicit MAT_EMISSIVE.
    let legacyGlow = clamp((tone - 0.84) * 6.0, 0.0, 1.0);
    if (legacyGlow > 0.01) {
      dayEmissive += mix(accentRgb, vec3<f32>(0.24, 0.88, 0.96), 0.35) * (legacyGlow * 1.35 * bioPulse);
    }
  }

  // --- Shared anatomical material overrides (`matId 1..7`) ---
  if (matId == MAT_BELLY) {
    albedo = mix(albedo, baseRgb * 1.32 + vec3<f32>(0.045, 0.04, 0.032), 0.55);
    rough = min(0.92, rough + 0.12);
    metallic = metallic * 0.3;
  } else if (matId == MAT_CREST) {
    albedo = mix(albedo, accentRgb * 1.15, 0.65);
    bioMask = max(bioMask, select(0.75, 0.0, planId == 4));
  } else if (matId == MAT_EYE) {
    if (planId == 4) {
      // Construct recessed dark optical glass visor with sharp Fresnel reflection.
      albedo = vec3<f32>(0.015, 0.024, 0.038);
      rough = 0.06;
      metallic = 0.18;
      specStrength = 1.35;
      sssStrength = 0.0;
    } else {
      // Living creature dark wet eye with glossy clearcoat catchlight.
      albedo = vec3<f32>(0.012, 0.010, 0.014);
      rough = 0.05;
      metallic = 0.0;
      specStrength = 1.45;
      sssStrength = 0.0;
    }
    bioMask = 0.0;
  } else if (matId == MAT_HORN) {
    // Hard keratin horn / beak / claw / hoof.
    albedo = mix(baseRgb * 0.32 + vec3<f32>(0.03, 0.025, 0.02), accentRgb * 0.45, 0.35);
    rough = 0.24;
    metallic = 0.08;
    specStrength = 0.62;
    sssStrength = 0.08;
    bioMask = 0.0;
  } else if (matId == MAT_MEMBRANE) {
    // Thin ear / wing / fin membrane: warm backlit subsurface scattering.
    albedo = mix(baseRgb, accentRgb, 0.45);
    rough = max(0.32, rough - 0.08);
    sssStrength = 1.15;
  } else if (matId == MAT_EMISSIVE) {
    // Crisp glowing construct optic core / emitter / burrower seam core.
    let coreCol = mix(accentRgb * 1.6 + vec3<f32>(0.06, 0.22, 0.28), vec3<f32>(0.32, 0.94, 1.0), 0.32);
    albedo = coreCol * 0.45;
    rough = 0.12;
    specStrength = 0.8;
    sssStrength = 0.0;
    dayEmissive = coreCol * (1.55 * bioPulse);
    bioMask = 0.0;
  } else if (matId == MAT_TRIM) {
    // Dark precision alloy / chitin collar / joint trim.
    albedo = mix(baseRgb * 0.38, vec3<f32>(0.08, 0.09, 0.11), 0.5);
    rough = 0.22;
    metallic = max(metallic, 0.52);
    specStrength = 0.82;
    sssStrength = 0.0;
  }

  // --- Screen-space GTAO combined cleanly with baked anatomical vertex AO ---
  var screenAo = 1.0;
  if (distM < 240.0 && ambientSampleParams.x > 0.0) {
    let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
    let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
    let screenUv = in.clipPos.xy * invSize;
    screenAo = ambientAt(screenUv, 1.0, distM);
  }
  let combinedAo = clamp(screenAo * vertexAo, 0.12, 1.0);

  // --- Direct sunlight: wrap diffuse + GGX specular + glossy eye catchlight ---
  let rawNdotL = dot(N, Lf32);
  let H = normalize(Lf32 + V);
  let ndoth = max(dot(N, H), 0.0);
  var direct = vec3<f32>(0.0);
  var sunShade = 0.0;
  if (sunVis > 1e-5) {
    let sh = shadowAt(in.camRelPos, N);
    sunShade = sh;
    if (sh > 0.0 && rawNdotL > -0.35) {
      let ndotl = max(rawNdotL, 0.0);
      let wrap = max(0.0, (rawNdotL + 0.35) * (1.0 / 1.35));
      let diffWeight = (1.0 - metallic * 0.72) * (ndotl * 1.80 + wrap * 0.24);
      let f0 = mix(vec3<f32>(0.04), albedo, metallic);
      let omh = clamp(1.0 - max(dot(H, V), 0.0), 0.0, 1.0);
      let omh2 = omh * omh;
      let fresSpec = f0 + (vec3<f32>(1.0) - f0) * (omh2 * omh2 * omh);
      let spec = ggxSpec(ndoth, ndotv, max(ndotl, 0.001), rough) * fresSpec * (specStrength * ndotl);
      direct = (albedo * diffWeight + spec) * (sunCol * (sunVis * sh));
      // Extra crisp sun catchlight pinpoint on eyes & construct glass visor (UB-free multiply chain).
      if (matId == MAT_EYE && ndotl > 0.0) {
        let c2 = ndoth * ndoth;
        let c4 = c2 * c2;
        let c8 = c4 * c4;
        let c16 = c8 * c8;
        let c32 = c16 * c16;
        let c64 = c32 * c32;
        let catchlight = (c64 * c64) * select(2.6, 1.8, planId == 4);
        direct += sunCol * (catchlight * sunVis * sh);
      }
    }
  }

  // --- Hemisphere sky + ground bounce + metallic/glass Fresnel reflections ---
  let upFactor = 0.5 + 0.5 * N.z;
  let skyCol = max(sunCol * (0.28 * sunVis), vec3<f32>(0.035, 0.048, 0.072));
  let sunWarmth = clamp(sunCol, vec3<f32>(0.4), vec3<f32>(1.6));
  let groundBounce =
    vec3<f32>(0.058, 0.054, 0.044) *
    mix(vec3<f32>(1.0), sunWarmth, 0.55) *
    (0.3 + 0.7 * sunVis);
  let hemi = mix(groundBounce, skyCol, upFactor);

  // Environment reflection for eyes, construct glass visor, wet scales, and metallic chitin/alloy.
  let envReflectTint = mix(groundBounce * 1.2, skyCol * 1.65, smoothstep(-0.2, 0.6, reflect(-V, N).z));
  let envReflectAmt =
    select(
      (1.0 - rough) * (0.20 + 0.45 * metallic) * fresnel,
      (0.14 + 0.86 * fresnel) * 0.95,
      matId == MAT_EYE,
    );
  let envReflect = envReflectTint * mix(vec3<f32>(1.0), albedo * 1.4, metallic) * envReflectAmt;

  // --- Backlit rim subsurface scattering (strong on ears/wings/fins, gentle on fur/scales) ---
  let viewAgainstSun = clamp(dot(V, -Lf32), 0.0, 1.0);
  let backScatter = viewAgainstSun * viewAgainstSun * viewAgainstSun;
  let warmTint = mix(albedo, vec3<f32>(1.0, 0.74, 0.48), 0.48);
  let sssAmt = (0.26 + 0.74 * fresnel) * backScatter * sunVis * sunShade * sssStrength;
  let subsurface = warmTint * sunCol * (sssAmt * 0.44);
  let sunRim =
    sunCol * (fresnel * (0.24 + 0.76 * max(rawNdotL, 0.0)) * sunVis * sunShade * (0.24 + 0.14 * specStrength));

  // --- Dusk/night province-tinted bioluminescent markings (0 in midday sun) ---
  let twilight = clamp(ff16(1.0) - sunVisH * smoothstep(ff16(-0.02), ff16(0.24), L.z), ff16(0.0), ff16(1.0));
  let bioTint = mix(accentRgb * 1.85 + vec3<f32>(0.06, 0.20, 0.26), vec3<f32>(0.24, 0.92, 0.98), 0.28);
  let bioEmissive = min(bioTint * (bioMask * bioPulse * 1.25), vec3<f32>(32.0)) * f32(twilight);

  let diffuseHemi = albedo * (1.0 - metallic * 0.55) * hemi * combinedAo;
  let color = diffuseHemi + envReflect + subsurface + sunRim + dayEmissive + bioEmissive + direct;

  let finiteColor = select(
    vec3<f32>(0.0),
    color,
    (color >= vec3<f32>(0.0)) & (color <= vec3<f32>(1e20)),
  );
  let rawColor = select(finiteColor, vec3<f32>(3.0), color > vec3<f32>(1e20));
  let peak = max(rawColor.r, max(rawColor.g, rawColor.b));
  let hdrScale = select(1.0, 3.0 / max(peak, 1e-6), peak > 3.0);
  return vec4<f32>(rawColor * hdrScale, 1.0);
}

// ============================================================================
// Grounded Contact Shadow / Ground AO Disc Pass (`vsFaunaShadow` / `fsFaunaShadow`)
// ============================================================================
// Drawn for grounded (`grazer` 0, `burrower` 3) and low-hovering (`construct` 4) fauna
// immediately before opaque creature bodies (`depthWrite: false`, multiplicative darkening
// `dst * (1 - alpha)`) so creatures sit firmly in grass and on riverbanks without floating.
@vertex
fn vsFaunaShadow(
  @builtin(vertex_index) vIdx: u32,
  @builtin(instance_index) instIdx: u32,
) -> ShadowVOut {
  var out: ShadowVOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  out.uvAlpha = fvec4(ff16(0.0));

  let inst = faunaInstances[instIdx];
  let planId = i32(inst.accentPlan.w + 0.5);
  // Only grounded (`grazer`, `burrower`) and low-hovering (`construct`) fauna cast ground contact AO.
  if (planId == 1 || planId == 2) {
    return out;
  }

  let ds0 = inst.posScale.x;
  let du0 = inst.posScale.y;
  let absH = inst.posScale.z;
  let dz0 = absH - frame.cameraRing.z;
  let approxDistSq = ds0 * ds0 + du0 * du0 + dz0 * dz0;
  let shadowMaxDist = max(45.0, faunaParams.config.w);
  let shadowFadeStart = shadowMaxDist * 0.55;
  var distFade = 1.0;
  if (approxDistSq >= shadowMaxDist * shadowMaxDist) {
    distFade = 0.0;
  } else if (approxDistSq > shadowFadeStart * shadowFadeStart) {
    distFade = 1.0 - smoothstep(shadowFadeStart, shadowMaxDist, sqrt(approxDistSq));
  }
  distFade = select(0.0, distFade, (distFade > 0.0) && (distFade <= 1e20));
  if (distFade <= 0.01) {
    return out;
  }

  let corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, 1.0),
  );
  let q = corners[vIdx % 6u];

  let scaleM = inst.posScale.w;
  let yaw = inst.orientMotion.x;
  let speedNorm = inst.orientMotion.z;
  let phaseOffset = inst.orientMotion.w;
  let motionScale = faunaParams.config.y;
  let rateHz = select(5.2, 7.0, planId == 3);
  let animPhase = phaseOffset + faunaParams.config.x * rateHz * (0.4 + 0.6 * speedNorm) * motionScale;

  // Species-specific footprint ellipse & hover modulation.
  var rx = 0.62 * scaleM;
  var ry = 0.36 * scaleM;
  var baseOpacity = 0.46;
  var softness = 2.6;
  if (planId == 3) {
    rx = 0.66 * scaleM;
    ry = 0.44 * scaleM;
    baseOpacity = 0.48;
    softness = 2.4;
  } else if (planId == 4) {
    let hoverWave = sin(animPhase * 0.75);
    let hoverExpand = 1.0 + 0.08 * hoverWave;
    rx = 0.56 * scaleM * hoverExpand;
    ry = 0.56 * scaleM * hoverExpand;
    baseOpacity = 0.34 - 0.05 * hoverWave;
    softness = 2.1;
  }

  let sunVis = select(
    0.0,
    clamp(frame.sunDir.w, 0.0, 1.0),
    (frame.sunDir.w >= -1e20) && (frame.sunDir.w <= 1e20),
  );
  // Subtle ambient ground occlusion remains even at dusk/night, strengthening in daylight.
  let opacity = baseOpacity * (0.62 + 0.38 * sunVis) * distFade;

  let lx = q.x * rx;
  let ly = q.y * ry;
  let cy = cos(yaw);
  let syaw = sin(yaw);
  let worldDs = ds0 + (lx * cy - ly * syaw);
  let worldDu = du0 + (lx * syaw + ly * cy);
  // Slight +0.06 m lift prevents z-fighting on sloped grass while opaque fauna bodies draw after & overwrite cleanly.
  let worldH = absH + 0.06;

  let invR = 1.0 / max(1000.0, frame.ring.x);
  let theta = worldDs * invR;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let camRelPos = vec3<f32>(
    worldDs * s1 - worldH * sinTheta,
    worldDu,
    (worldH - frame.cameraRing.z) + worldDs * (s2 * sinHalf) - 2.0 * worldH * (sinHalf * sinHalf),
  );

  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.uvAlpha = fvec4(ff16(q.x), ff16(q.y), ff16(opacity), ff16(softness));
  return out;
}

@fragment
fn fsFaunaShadow(in: ShadowVOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(f32(in.uvAlpha.x), f32(in.uvAlpha.y));
  let r2 = dot(uv, uv);
  let edge = 1.0 - smoothstep(0.55, 1.0, r2);
  let core = exp(-f32(in.uvAlpha.w) * r2);
  let alpha = clamp(f32(in.uvAlpha.z) * core * edge, 0.0, 0.72);
  return vec4<f32>(0.0, 0.0, 0.0, alpha);
}
