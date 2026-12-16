// Instanced procedural organic fauna v2 vertex-animation, anatomical PBR shading (fur, feathers,
// wet iridescent scales, metallic chitin, brushed alloy + glass visor + optic core), glossy eyes,
// backlit rim subsurface scattering, dusk bioluminescence, and grounded contact shadows (#5229).
// Prepended by `pass.ts` with f16/f32 type aliases (`ff16`, `fvec2..fvec4`), FRAME_UNIFORMS_WGSL,
// CYLINDER_MATH_WGSL, shadowAtWgsl(1), and ambientSampleWgsl(2).

// Pipeline-specialized LOD2 (>= 90 m or crowded herd) folds out procedural micro-detail
// (already faded to 0 beyond 58 m), eye pinpoint catchlight, screen-space GTAO tap, and fine
// multi-joint vertex trig while keeping silhouette motion & lighting visually indistinguishable.
override FAUNA_IS_FAR: bool = false;

struct FaunaParams {
  // x: animTimeS, y: motion mode (0 reduced, 1 distance, 2 preview), z: drawDistanceM, w: shadowFadeDistM
  config: vec4<f32>,
};

struct FaunaInstance {
  // xyz: camera-relative tangent ds, du, absolute h (m); w: bodyLengthM
  posScale: vec4<f32>,
  // x: yawRad, y: pitchRad (explicit + terrestrial slope pitch), z: speedNorm (0..2.5), w: phaseOffset
  orientMotion: vec4<f32>,
  // rgb: base linear albedo [0.02, 0.65], w: heightAspect
  baseAspect: vec4<f32>,
  // rgb: accent linear albedo [0.02, 0.65], w: planId (0..4) + clamped terrestrial rollRad * 0.25
  accentPlan: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> faunaParams: FaunaParams;
@group(0) @binding(2) var<storage, read> faunaInstances: array<FaunaInstance>;

struct FaunaSkinParams {
  // x..w: residency flags [0..1] for plans 0..3 (grazer, glider, shoaler, burrower)
  residencyLo: vec4<f32>,
  // x: plan 4 (construct) residency, y: normalScale, z: albedoScale, w: roughScale
  residencyHi: vec4<f32>,
};

@group(3) @binding(0) var<uniform> faunaSkinParams: FaunaSkinParams;
@group(3) @binding(1) var faunaSkinNormalTex: texture_2d_array<f32>;
@group(3) @binding(2) var faunaSkinMrTex: texture_2d_array<f32>;
@group(3) @binding(3) var faunaSkinSampler: sampler;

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
  @builtin(position) @invariant clipPos: vec4<f32>,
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

fn faunaSkinResidency(planId: i32) -> f32 {
  if (planId == 0) {
    return faunaSkinParams.residencyLo.x;
  } else if (planId == 1) {
    return faunaSkinParams.residencyLo.y;
  } else if (planId == 2) {
    return faunaSkinParams.residencyLo.z;
  } else if (planId == 3) {
    return faunaSkinParams.residencyLo.w;
  }
  return faunaSkinParams.residencyHi.x;
}

// Attribute-free screen-space derivative cotangent frame (Mikkelsen/Schuler) so FAUNA_VERTEX_BYTES
// stays at 48 B while applying OpenGL +Y BC5/RGB8 micro-normal skins cleanly on LOD0/LOD1.
fn perturbFaunaNormal(
  baseN: vec3<f32>,
  dPosX: vec3<f32>,
  dPosY: vec3<f32>,
  dUvX: vec2<f32>,
  dUvY: vec2<f32>,
  tsXY: vec2<f32>,
  strength: f32,
) -> vec3<f32> {
  let dp2perp = cross(dPosY, baseN);
  let dp1perp = cross(baseN, dPosX);
  let T = dp2perp * dUvX.x + dp1perp * dUvY.x;
  let B = dp2perp * dUvX.y + dp1perp * dUvY.y;
  let invMaxSq = max(dot(T, T), dot(B, B));
  if (invMaxSq <= 1e-10) {
    return baseN;
  }
  let invMax = inverseSqrt(invMaxSq);
  let nz = sqrt(max(0.0025, 1.0 - clamp(dot(tsXY, tsXY), 0.0, 0.9975)));
  let ts = normalize(vec3<f32>(tsXY * strength, nz));
  // OpenGL +Y tangent normal points upward (-V), opposite to image +V bitangent B.
  let perturbed = (T * (invMax * ts.x)) + (B * (invMax * (-ts.y))) + baseN * ts.z;
  let lenSq = dot(perturbed, perturbed);
  return select(baseN, perturbed * inverseSqrt(max(lenSq, 1e-12)), lenSq > 1e-12);
}

// steering-ts and fauna-kernel integrate 0.45 radians per max(0.8 m, 1.2 lengths).
// Use an integer number of steps per wrapped phase, including for small animals.
fn groundMotion(
  local: vec3f, part: i32, plan: i32, gait: f32, speed: f32,
  bodyLength: f32, mode: f32, time: f32,
) -> vec3f {
  let drive = smoothstep(0.0, 0.12, speed);
  if (mode == 0.0 || drive == 0.0) { return local; }
  let burrow = plan == 3;
  let tau = 6.283185307;
  let distanceScale = max(1.2, 0.8 / bodyLength);
  let cycles = ceil(select(24.0, 36.0, burrow) * (distanceScale / 1.2));
  let stride = tau * distanceScale / (0.45 * cycles);
  // Preview batches provide a static seed. Only they need a clock.
  let cycle = select(gait * (cycles / tau),
    gait / tau + time * select(1.0, 1.5, burrow) * speed, mode == 2.0);
  let phase = tau * fract(cycle);
  let p = local;
  let spineWave = sin(phase - p.x * 3.4);
  let rock = sin(phase);
  let mass = select(1.0, 0.55, burrow);
  var shift = vec3f(0.0, -0.012 * spineWave, 0.012 * (2.0 * rock * rock - 1.0)) * mass;
  if (part >= 1 && part <= 4) {
    let t = fract(cycle + select(0.0, 0.5, part == 2 || part == 3));
    // Constant backward velocity through stance. Cubic return matches that
    // velocity at both ends. Both diagonals support the body during handoff.
    let swing = saturate((t - 0.56) / 0.44);
    let arch = 4.0 * swing * (1.0 - swing);
    let lift = arch * arch;
    let x = stride * (0.28 - t + smoothstep(0.0, 1.0, swing));
    let shovel = burrow && part <= 2 && local.x > 0.0;
    let z = lift * select(select(0.075, 0.044, burrow), 0.092, shovel);
    let root = smoothstep(0.035, select(0.30, 0.14, burrow), local.z);
    shift = mix(vec3f(x, 0.0, z), shift, root);
    // Load the hock just before toe-off, keeping the sole flat.
    let flex = smoothstep(0.42, 0.56, t) * (1.0 - smoothstep(0.56, 0.84, t));
    shift.x += select(0.14, -0.14, local.x > 0.0) * flex * root * (1.0 - root);
  } else if (part == 5) {
    shift.y += 0.035 * rock * saturate(-local.x - 0.25);
  } else {
    shift.z += 0.008 * rock * smoothstep(0.18, 0.55, local.x);
  }
  return local + shift * drive;
}

fn gliderMotion(local: vec3f, part: i32, phase: f32, speed: f32) -> vec3f {
  var p = local;
  let open = smoothstep(0.0, 0.7, speed);
  p.z -= sin(phase) * 0.028 * open;
  if (part == 1 || part == 2) {
    let span = abs(local.y);
    let outer = max(0.0, span - 0.18);
    let fold = (1.0 - open) * outer;
    let wingPhase = phase - span * 0.72;
    let beat = sin(wingPhase) * open;
    p.y -= sign(local.y) * 0.64 * fold;
    p.x -= 0.48 * fold;
    p.z += 0.16 * fold + 0.24 * beat * min(1.0, span * span);
  } else if (part == 5) {
    p.z += sin(phase - 0.85) * 0.032 * open;
  }
  return p;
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

  if (planId == 1) { return gliderMotion(p, partId, phase, speedNorm); }
  if (FAUNA_IS_FAR && planId == 4) {
    p.z += sin(phase * 0.75) * 0.04;
    return p;
  }
  if (planId == 2) {
    // Shoaler: fluid carangiform traveling axial S-wave intensifying from snout (+0.50) to fluke (-0.62).
    let tailProx = clamp(0.52 - p.x, 0.0, 1.15);
    let wave = sin(phase - p.x * 6.8) * (0.045 + 0.16 * amp) * (tailProx * tailProx);
    p.y += wave;
    if (!FAUNA_IS_FAR && (partId == 1 || partId == 2)) {
      p.z += sin(phase * 1.5 - abs(p.y) * 2.5) * select(1.0, -1.0, partId == 2) * 0.03;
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

// Rigid slope-conforming transform shared by body vertices, normals, prepass, and contact shadows:
// roll around local +x (cross-slope), pitch around local +y (heading slope), then yaw around +z.
fn faunaOrientVec(
  v: vec3<f32>,
  cy: f32,
  syaw: f32,
  cp: f32,
  sp: f32,
  cr: f32,
  sr: f32,
) -> vec3<f32> {
  let ry = v.y * cr - v.z * sr;
  let rz = v.y * sr + v.z * cr;
  let px = v.x * cp - rz * sp;
  let pz = v.x * sp + rz * cp;
  return vec3<f32>(px * cy - ry * syaw, px * syaw + ry * cy, pz);
}

fn faunaOrientLocal(localPos: vec3<f32>, yaw: f32, pitch: f32, roll: f32) -> vec3<f32> {
  return faunaOrientVec(localPos, cos(yaw), sin(yaw), cos(pitch), sin(pitch), cos(roll), sin(roll));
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
  let rawYaw = inst.orientMotion.x;
  let yaw = select(0.0, rawYaw, (rawYaw >= -1e20) && (rawYaw <= 1e20));
  let rawPitch = inst.orientMotion.y;
  let pitch = select(0.0, rawPitch, (rawPitch >= -1e20) && (rawPitch <= 1e20));
  let speedNorm = inst.orientMotion.z;
  let phaseOffset = inst.orientMotion.w;

  let rawPlanRoll = inst.accentPlan.w;
  let safePlanRoll = select(0.0, rawPlanRoll, (rawPlanRoll >= -0.5) && (rawPlanRoll <= 4.5));
  let planId = clamp(i32(floor(safePlanRoll + 0.5)), 0, 4);
  let roll = select(clamp((safePlanRoll - f32(planId)) * 4.0, -1.0, 1.0), 0.0, planId == 1 || planId == 2);
  let partId = i32(in.normPart.w + 0.5);
  let motionScale = saturate(faunaParams.config.y);
  var animPos: vec3f;
  var animPhase = phaseOffset;
  if (planId == 0 || planId == 3) {
    animPos = groundMotion(in.posTone.xyz, partId, planId, phaseOffset, speedNorm,
      scaleM, faunaParams.config.y, faunaParams.config.x);
  } else {
    let rate = select(5.2, 7.0, planId == 2) * (0.4 + 0.6 * speedNorm);
    // Speed changes wing extension, never the accumulated beat phase.
    animPhase += faunaParams.config.x * select(rate, 848.0 * 6.283185307 / 1024.0, planId == 1) * motionScale;
    if (planId == 1 && motionScale == 0.0) { animPhase = 0.0; }
    animPos = animateLocalPos(in.posTone.xyz, partId, planId, animPhase, speedNorm);
  }
  let heightRatio = inst.baseAspect.w;

  let sx = animPos.x * scaleM * distFade;
  let sy = animPos.y * scaleM * distFade;
  let sz = animPos.z * scaleM * heightRatio * distFade;

  // Apply cross-slope roll (+x), heading pitch (+y), and yaw (+z) in tangent (ds, du, dh) space.
  let cr = cos(roll);
  let sr = sin(roll);
  let cp = cos(pitch);
  let sp = sin(pitch);
  let cy = cos(yaw);
  let syaw = sin(yaw);
  let oriented = faunaOrientVec(vec3<f32>(sx, sy, sz), cy, syaw, cp, sp, cr, sr);

  let worldDs = ds0 + oriented.x;
  let worldDu = du0 + oriented.y;
  let worldH = absH + oriented.z;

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
  if (!FAUNA_IS_FAR && planId == 4 && partId == 1) {
    let rot = animPhase * 0.35;
    let rc = cos(rot);
    let rs = sin(rot);
    nIn = vec3<f32>(nIn.x * rc - nIn.y * rs, nIn.x * rs + nIn.y * rc, nIn.z);
  }
  // Account for non-uniform vertical aspect scaling on normals cleanly.
  nIn = vec3<f32>(nIn.x, nIn.y, nIn.z / max(heightRatio, 0.35));
  let nRot = faunaOrientVec(nIn, cy, syaw, cp, sp, cr, sr);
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

struct FaunaPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
}

// Use the exact same animated vertex entry and far specialization as the lit draw.
@fragment
fn fsFaunaPrepass(in: VOut) -> FaunaPrepassOut {
  let n = vec3<f32>(in.normRough.xyz);
  let normal = select(vec3<f32>(0.0, 0.0, 1.0), n, dot(n,n) > 1e-8);
  // No previous pose in the instance stream. Ask resolve to reproject from
  // camera depth rather than inheriting motion from terrain behind the body.
  return FaunaPrepassOut(vec4<f32>(octEncode(normal), 0.56, 0.0), vec2<f32>(2.0));
}

@fragment
fn fsFauna(in: VOut) -> @location(0) vec4<f32> {
  let rawN = vec3<f32>(in.normRough.xyz);
  let nLen2 = dot(rawN, rawN);
  var Nf32 = select(vec3<f32>(0.0, 0.0, 1.0), rawN * inverseSqrt(max(nLen2, 1e-12)), nLen2 > 1e-12);
  let vertexAo = clamp(in.normRough.w, ff16(0.15), ff16(1.0));

  let baseRgb = in.albedoGlow.rgb;
  let tone = clamp(in.albedoGlow.w, ff16(0.0), ff16(1.0));
  let accentRgb = in.accentPulse.rgb;
  let bioPulse = clamp(in.accentPulse.w, ff16(0.0), ff16(1.5));
  let uv = vec2<f32>(f32(in.uvPlanMat.x), f32(in.uvPlanMat.y));
  let planId = i32(f32(in.uvPlanMat.z) + 0.5);
  let matId = i32(f32(in.uvPlanMat.w) + 0.5);

  let distSq = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(distSq, 1e-8));
  let distM = distSq * invDist;
  let Vf32 = -in.camRelPos * invDist;
  let V = fvec3(Vf32);
  let detailFade = select(1.0 - smoothstep(38.0, 58.0, distM), 0.0, FAUNA_IS_FAR);

  // Lazy @group(3) colour-free tintable UV micro-detail skin sampling (#5648).
  // Derivatives are evaluated strictly inside uniform `!FAUNA_IS_FAR`; `textureSampleGrad`
  // keeps dynamic `skinW` branching 100% WebGPU-uniformity compliant and folds out on LOD2.
  var skinSampleMr = vec2<f32>(0.5, 0.5);
  var skinW = 0.0;
  if (!FAUNA_IS_FAR) {
    let skinUv = uv * select(vec2<f32>(2.4, 1.8), vec2<f32>(2.0, 2.0), planId == 4);
    let dPosX = dpdx(in.camRelPos);
    let dPosY = dpdy(in.camRelPos);
    let dUvX = dpdx(skinUv);
    let dUvY = dpdy(skinUv);
    let skinRes = clamp(faunaSkinResidency(planId), 0.0, 1.0);
    let matEligible =
      matId == MAT_BODY || matId == MAT_BELLY || matId == MAT_CREST || matId == MAT_MEMBRANE;
    skinW = detailFade * skinRes * select(0.0, 1.0, matEligible);
    if (skinW > 0.01) {
      let layerIdx = clamp(planId, 0, 4);
      let skinNorm = textureSampleGrad(
        faunaSkinNormalTex,
        faunaSkinSampler,
        skinUv,
        layerIdx,
        dUvX,
        dUvY,
      ).rg;
      skinSampleMr = textureSampleGrad(
        faunaSkinMrTex,
        faunaSkinSampler,
        skinUv,
        layerIdx,
        dUvX,
        dUvY,
      ).rg;
      let tsXY = skinNorm * 2.0 - vec2<f32>(1.0);
      let normStrength =
        clamp(faunaSkinParams.residencyHi.y, 0.0, 2.0) *
        skinW *
        select(0.85, 0.45, matId == MAT_MEMBRANE);
      Nf32 = perturbFaunaNormal(Nf32, dPosX, dPosY, dUvX, dUvY, tsXY, normStrength);
    }
  }
  let N = fvec3(Nf32);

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
  let sunColF = select(
    vec3<f32>(0.0),
    min(frame.sunColor.rgb, vec3<f32>(64.0)),
    (frame.sunColor.rgb >= vec3<f32>(0.0)) & (frame.sunColor.rgb <= vec3<f32>(1e20)),
  );
  let sunCol = fvec3(sunColF);

  let ndotvH = max(dot(N, V), ff16(0.001));
  let ndotv = f32(ndotvH);
  let omv = clamp(ff16(1.0) - ndotvH, ff16(0.0), ff16(1.0));
  let fresnel = omv * omv * omv;

  // --- Anatomical & species-specific procedural surface synthesis ---
  var albedo = mix(baseRgb, accentRgb, tone);
  var rough = ff16(0.56);
  var metallic = ff16(0.0);
  var specStrength = ff16(0.25);
  var sssStrength = ff16(0.35);
  var dayEmissive = fvec3(ff16(0.0));
  var bioMask = ff16(0.0);

  if (planId == 0) {
    // Grazer: organic dappled coat mottling & subtle shoulder stripes + soft velvety fur sheen.
    rough = ff16(0.72);
    specStrength = ff16(0.14);
    sssStrength = ff16(0.42);
    if (!FAUNA_IS_FAR && detailFade > 0.01 && (matId == MAT_BODY || matId == MAT_BELLY || matId == MAT_CREST)) {
      let n = faunaNoise2(uv * vec2<f32>(14.0, 10.0));
      let stripes = 0.5 + 0.5 * sin(uv.x * 26.0 + n * 3.4);
      let dorsalBand = smoothstep(0.22, 0.78, uv.y);
      let mottle = mix(n, stripes, 0.48 * dorsalBand) * detailFade;
      albedo = mix(albedo * ff16(0.84 + 0.28 * mottle), accentRgb, ff16(mottle * 0.32 * dorsalBand));
      rough = clamp(rough + ff16((0.5 - n) * 0.18 * detailFade), ff16(0.46), ff16(0.90));
    }
    bioMask = smoothstep(ff16(0.68), ff16(0.96), tone);
  } else if (planId == 1) {
    // Glider: feathered vane barbs + iridescent wingtip shimmer + strong backlit feather translucency.
    rough = ff16(0.48);
    specStrength = ff16(0.34);
    sssStrength = ff16(0.75);
    if (!FAUNA_IS_FAR && detailFade > 0.01 && (matId == MAT_BODY || matId == MAT_CREST || matId == MAT_MEMBRANE)) {
      let barb = 0.5 + 0.5 * sin(uv.x * 46.0 + uv.y * 8.0);
      let scallop = fract(uv.y * 10.0 + 0.25 * sin(uv.x * 18.0));
      let vaneShade = 0.90 + 0.16 * barb * smoothstep(0.0, 0.35, scallop);
      albedo = albedo * ff16(mix(1.0, vaneShade, detailFade));
      let iridTint = mix(
        fvec3(ff16(0.18), ff16(0.65), ff16(0.72)),
        fvec3(ff16(0.85), ff16(0.64), ff16(0.28)),
        ff16(clamp(uv.x, 0.0, 1.0)),
      );
      let iridW = fresnel * ff16(0.28 * detailFade) * select(ff16(0.4), ff16(1.0), matId == MAT_CREST || matId == MAT_MEMBRANE);
      albedo = mix(albedo, iridTint, iridW);
      rough = clamp(ff16(0.44 + (1.0 - barb) * 0.14 * detailFade), ff16(0.30), ff16(0.72));
    }
    bioMask = smoothstep(ff16(0.64), ff16(0.95), tone);
  } else if (planId == 2) {
    // Shoaler: wet overlapping iridescent scales + crisp specular + translucent fins.
    rough = ff16(0.22);
    specStrength = ff16(0.72);
    sssStrength = ff16(0.65);
    if (!FAUNA_IS_FAR && detailFade > 0.01 && (matId == MAT_BODY || matId == MAT_BELLY || matId == MAT_CREST)) {
      let su = uv.x * 24.0;
      let sv = uv.y * 14.0 + 0.5 * floor(su);
      let cell = fract(vec2<f32>(su, sv)) - vec2<f32>(0.5);
      let scaleDist = dot(cell, cell);
      let scaleRim = smoothstep(0.28, 0.14, scaleDist);
      let irid = mix(
        fvec3(ff16(0.16), ff16(0.72), ff16(0.78)),
        fvec3(ff16(0.42), ff16(0.34), ff16(0.82)),
        clamp(ndotvH * ff16(1.2), ff16(0.0), ff16(1.0)),
      );
      albedo = albedo * ff16(mix(1.0, 0.82 + 0.28 * scaleRim, detailFade));
      albedo = mix(albedo, irid, fresnel * ff16(0.38 * detailFade));
      rough = clamp(ff16(0.18 + (1.0 - scaleRim) * 0.14 * detailFade), ff16(0.12), ff16(0.42));
    }
    bioMask = smoothstep(ff16(0.60), ff16(0.94), tone);
  } else if (planId == 3) {
    // Burrower: segmented metallic chitin carapace plates + luminous seam ridges.
    rough = ff16(0.28);
    metallic = ff16(0.34);
    specStrength = ff16(0.64);
    sssStrength = ff16(0.14);
    if (!FAUNA_IS_FAR && detailFade > 0.01 && (matId == MAT_BODY || matId == MAT_CREST)) {
      let seg = fract(uv.x * 9.0);
      let seam = 1.0 - smoothstep(0.0, 0.10, seg) * smoothstep(1.0, 0.90, seg);
      let grain = faunaNoise2(uv * vec2<f32>(20.0, 16.0));
      albedo = albedo * ff16(mix(1.0, 0.86 + 0.20 * grain, detailFade));
      albedo = mix(albedo, albedo * ff16(0.42), ff16(seam * 0.75 * detailFade));
      rough = clamp(ff16(0.24 + seam * 0.28 * detailFade), ff16(0.16), ff16(0.65));
      // Warm luminous chitin seams along dorsal ridges.
      let seamGlow = ff16(seam * detailFade) * smoothstep(ff16(0.55), ff16(0.92), tone);
      dayEmissive +=
        mix(accentRgb, fvec3(ff16(0.95), ff16(0.56), ff16(0.18)), ff16(0.45)) *
        (seamGlow * ff16(0.85) * bioPulse);
    }
    bioMask = smoothstep(ff16(0.62), ff16(0.95), tone);
  } else {
    // Construct: brushed anodized alloy chassis + panel seams + glass visor + crisp optic core.
    rough = ff16(0.30);
    metallic = ff16(0.56);
    specStrength = ff16(0.78);
    sssStrength = ff16(0.04);
    if (!FAUNA_IS_FAR && detailFade > 0.01 && (matId == MAT_BODY || matId == MAT_TRIM)) {
      let brush = faunaNoise2(vec2<f32>(uv.x * 52.0, uv.y * 7.0));
      let panelU = min(fract(uv.x * 5.0), 1.0 - fract(uv.x * 5.0));
      let panelV = min(fract(uv.y * 4.0), 1.0 - fract(uv.y * 4.0));
      let panelSeam = 1.0 - smoothstep(0.015, 0.05, min(panelU, panelV));
      albedo = albedo * ff16(mix(1.0, 0.90 + 0.18 * brush, detailFade));
      albedo = mix(albedo, albedo * ff16(0.48), ff16(panelSeam * 0.7 * detailFade));
      rough = clamp(
        ff16(0.26 + (1.0 - brush) * 0.10 * detailFade + panelSeam * 0.22 * detailFade),
        ff16(0.14),
        ff16(0.65),
      );
    }
    // Legacy tone-based construct glow preserved cleanly alongside explicit MAT_EMISSIVE.
    let legacyGlow = clamp((tone - ff16(0.84)) * ff16(6.0), ff16(0.0), ff16(1.0));
    if (legacyGlow > ff16(0.01)) {
      dayEmissive +=
        mix(accentRgb, fvec3(ff16(0.24), ff16(0.88), ff16(0.96)), ff16(0.35)) *
        (legacyGlow * ff16(1.35) * bioPulse);
    }
  }

  // --- Shared anatomical material overrides (`matId 1..7`) ---
  if (matId == MAT_BELLY) {
    albedo = mix(albedo, baseRgb * ff16(1.32) + fvec3(ff16(0.045), ff16(0.04), ff16(0.032)), ff16(0.55));
    rough = min(ff16(0.92), rough + ff16(0.12));
    metallic = metallic * ff16(0.3);
  } else if (matId == MAT_CREST) {
    albedo = mix(albedo, accentRgb * ff16(1.15), ff16(0.65));
    bioMask = max(bioMask, select(ff16(0.75), ff16(0.0), planId == 4));
  } else if (matId == MAT_EYE) {
    if (planId == 4) {
      // Construct recessed dark optical glass visor with sharp Fresnel reflection.
      albedo = fvec3(ff16(0.015), ff16(0.024), ff16(0.038));
      rough = ff16(0.06);
      metallic = ff16(0.18);
      specStrength = ff16(1.35);
      sssStrength = ff16(0.0);
    } else {
      // Living creature dark wet eye with glossy clearcoat catchlight.
      albedo = fvec3(ff16(0.012), ff16(0.010), ff16(0.014));
      rough = ff16(0.05);
      metallic = ff16(0.0);
      specStrength = ff16(1.45);
      sssStrength = ff16(0.0);
    }
    bioMask = ff16(0.0);
  } else if (matId == MAT_HORN) {
    // Hard keratin horn / beak / claw / hoof.
    albedo = mix(baseRgb * ff16(0.32) + fvec3(ff16(0.03), ff16(0.025), ff16(0.02)), accentRgb * ff16(0.45), ff16(0.35));
    rough = ff16(0.24);
    metallic = ff16(0.08);
    specStrength = ff16(0.62);
    sssStrength = ff16(0.08);
    bioMask = ff16(0.0);
  } else if (matId == MAT_MEMBRANE) {
    // Thin ear / wing / fin membrane: warm backlit subsurface scattering.
    albedo = mix(baseRgb, accentRgb, ff16(0.45));
    rough = max(ff16(0.32), rough - ff16(0.08));
    sssStrength = ff16(1.15);
  } else if (matId == MAT_EMISSIVE) {
    // Crisp glowing construct optic core / emitter / burrower seam core.
    let coreCol = mix(
      accentRgb * ff16(1.6) + fvec3(ff16(0.06), ff16(0.22), ff16(0.28)),
      fvec3(ff16(0.32), ff16(0.94), ff16(1.0)),
      ff16(0.32),
    );
    albedo = coreCol * ff16(0.45);
    rough = ff16(0.12);
    specStrength = ff16(0.8);
    sssStrength = ff16(0.0);
    dayEmissive = coreCol * (ff16(1.55) * bioPulse);
    bioMask = ff16(0.0);
  } else if (matId == MAT_TRIM) {
    // Dark precision alloy / chitin collar / joint trim.
    albedo = mix(baseRgb * ff16(0.38), fvec3(ff16(0.08), ff16(0.09), ff16(0.11)), ff16(0.5));
    rough = ff16(0.22);
    metallic = max(metallic, ff16(0.52));
    specStrength = ff16(0.82);
    sssStrength = ff16(0.0);
  }

  // --- Colour-free skin mask & linear micro-roughness modulation (#5648; folded out on LOD2) ---
  if (!FAUNA_IS_FAR && skinW > 0.01) {
    let skinMask = clamp(skinSampleMr.r, 0.0, 1.0);
    let skinRough = clamp(skinSampleMr.g, 0.08, 0.96);
    let cavShade = mix(0.76, 1.14, skinMask);
    let accentMix = clamp((skinMask - 0.52) * 0.85, 0.0, 0.42);
    let albedoBlend = clamp(faunaSkinParams.residencyHi.z, 0.0, 1.5) * skinW;
    let roughBlend = clamp(faunaSkinParams.residencyHi.w, 0.0, 1.0) * skinW;
    let tinted = mix(
      albedo * ff16(cavShade),
      accentRgb * ff16(0.92 + 0.18 * skinMask),
      ff16(accentMix),
    );
    albedo = mix(albedo, tinted, ff16(min(albedoBlend, 1.0)));
    rough = mix(rough, ff16(skinRough), ff16(roughBlend * 0.72));
    bioMask = clamp(
      bioMask + ff16(max(0.0, skinMask - 0.55) * 0.35 * skinW) * select(ff16(1.0), ff16(0.0), planId == 4),
      ff16(0.0),
      ff16(1.0),
    );
  }

  // --- Screen-space GTAO combined cleanly with baked anatomical vertex AO (skipped on LOD2 >= 90 m) ---
  var screenAo = ff16(1.0);
  if (!FAUNA_IS_FAR && distM < 90.0 && ambientSampleParams.x > 0.0) {
    let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
    let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
    let screenUv = in.clipPos.xy * invSize;
    screenAo = ff16(ambientAt(screenUv, 1.0, distM));
  }
  let combinedAo = clamp(screenAo * vertexAo, ff16(0.12), ff16(1.0));

  // --- Direct sunlight: wrap diffuse + GGX specular + glossy eye catchlight ---
  let rawNdotL = f32(dot(N, L));
  var direct = fvec3(ff16(0.0));
  var sunShade = 0.0;
  if (sunVis > 1e-5) {
    let sh = shadowAt(in.camRelPos, Nf32);
    sunShade = sh;
    if (sh > 0.0 && rawNdotL > -0.35) {
      let ndotl = max(rawNdotL, 0.0);
      let wrap = max(0.0, (rawNdotL + 0.35) * (1.0 / 1.35));
      let diffWeight = (ff16(1.0) - metallic * ff16(0.72)) * ff16(ndotl * 1.80 + wrap * 0.24);
      var spec = fvec3(ff16(0.0));
      if (ndotl > 0.0) {
        let H = normalize(Lf32 + Vf32);
        let ndoth = max(dot(Nf32, H), 0.0);
        let f0 = mix(fvec3(ff16(0.04)), albedo, metallic);
        let omh = clamp(ff16(1.0) - ff16(max(dot(H, Vf32), 0.0)), ff16(0.0), ff16(1.0));
        let omh2 = omh * omh;
        let fresSpec = f0 + (fvec3(ff16(1.0)) - f0) * (omh2 * omh2 * omh);
        let specScalar = min(
          ggxSpec(ndoth, ndotv, max(ndotl, 0.001), f32(rough)) * f32(specStrength) * ndotl,
          32.0,
        );
        spec = fresSpec * ff16(specScalar);
        // Extra crisp sun catchlight pinpoint on eyes & construct glass visor (UB-free multiply chain).
        if (!FAUNA_IS_FAR && matId == MAT_EYE) {
          let c2 = ndoth * ndoth;
          let c4 = c2 * c2;
          let c8 = c4 * c4;
          let c16 = c8 * c8;
          let c32 = c16 * c16;
          let c64 = c32 * c32;
          let catchlight = min((c64 * c64) * select(2.6, 1.8, planId == 4), 16.0);
          spec += fvec3(ff16(catchlight));
        }
      }
      direct = (albedo * diffWeight + spec) * (sunCol * ff16(sunVis * sh));
    }
  }

  // --- Hemisphere sky + ground bounce + metallic/glass Fresnel reflections ---
  let upFactor = ff16(0.5) + ff16(0.5) * N.z;
  let skyCol = max(sunCol * (ff16(0.28) * sunVisH), fvec3(ff16(0.035), ff16(0.048), ff16(0.072)));
  let sunWarmth = clamp(sunCol, fvec3(ff16(0.4)), fvec3(ff16(1.6)));
  let groundBounce =
    fvec3(ff16(0.058), ff16(0.054), ff16(0.044)) *
    mix(fvec3(ff16(1.0)), sunWarmth, ff16(0.55)) *
    (ff16(0.3) + ff16(0.7) * sunVisH);
  let hemi = mix(groundBounce, skyCol, upFactor);

  // Environment reflection for eyes, construct glass visor, wet scales, and metallic chitin/alloy.
  let envReflectAmt =
    select(
      (ff16(1.0) - rough) * (ff16(0.20) + ff16(0.45) * metallic) * fresnel,
      (ff16(0.14) + ff16(0.86) * fresnel) * ff16(0.95),
      matId == MAT_EYE,
    );
  var envReflect = fvec3(ff16(0.0));
  if (envReflectAmt > ff16(0.005)) {
    let envReflectTint = mix(
      groundBounce * ff16(1.2),
      skyCol * ff16(1.65),
      smoothstep(ff16(-0.2), ff16(0.6), reflect(-V, N).z),
    );
    envReflect = envReflectTint * mix(fvec3(ff16(1.0)), albedo * ff16(1.4), metallic) * envReflectAmt;
  }

  // --- Backlit rim subsurface scattering & sun rim (guarded on sunlit fragments) ---
  var subsurfaceAcc = fvec3(ff16(0.0));
  var sunRimAcc = fvec3(ff16(0.0));
  if (sunVis > 1e-5 && sunShade > 0.0) {
    let litScale = sunVisH * ff16(sunShade);
    if (sssStrength > ff16(0.001)) {
      let viewAgainstSun = clamp(dot(V, -L), ff16(0.0), ff16(1.0));
      if (viewAgainstSun > ff16(0.01)) {
        let backScatter = viewAgainstSun * viewAgainstSun * viewAgainstSun;
        let warmTint = mix(albedo, fvec3(ff16(1.0), ff16(0.74), ff16(0.48)), ff16(0.48));
        let sssAmt = (ff16(0.26) + ff16(0.74) * fresnel) * backScatter * litScale * sssStrength;
        subsurfaceAcc = warmTint * sunCol * (sssAmt * ff16(0.44));
      }
    }
    sunRimAcc =
      sunCol *
      (fresnel * (ff16(0.24) + ff16(0.76) * ff16(max(rawNdotL, 0.0))) * litScale * (ff16(0.24) + ff16(0.14) * specStrength));
  }
  let subsurface = subsurfaceAcc;
  let sunRim = sunRimAcc;

  // --- Dusk/night province-tinted bioluminescent markings (0 in midday sun) ---
  let twilight = clamp(ff16(1.0) - sunVisH * smoothstep(ff16(-0.02), ff16(0.24), L.z), ff16(0.0), ff16(1.0));
  var bioEmissiveAcc = fvec3(ff16(0.0));
  if (twilight > ff16(0.001) && bioMask > ff16(0.001)) {
    let bioTint = mix(
      accentRgb * ff16(1.85) + fvec3(ff16(0.06), ff16(0.20), ff16(0.26)),
      fvec3(ff16(0.24), ff16(0.92), ff16(0.98)),
      ff16(0.28),
    );
    bioEmissiveAcc = min(bioTint * (bioMask * bioPulse * ff16(1.25)), fvec3(ff16(32.0))) * twilight;
  }
  let bioEmissive = bioEmissiveAcc;

  let diffuseHemi = albedo * (ff16(1.0) - metallic * ff16(0.55)) * hemi * combinedAo;
  let color = vec3<f32>(diffuseHemi + envReflect + subsurface + sunRim + dayEmissive + bioEmissive + direct);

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
  let rawPlanRoll = inst.accentPlan.w;
  let safePlanRoll = select(0.0, rawPlanRoll, (rawPlanRoll >= -0.5) && (rawPlanRoll <= 4.5));
  let planId = clamp(i32(floor(safePlanRoll + 0.5)), 0, 4);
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
  let rawYaw = inst.orientMotion.x;
  let yaw = select(0.0, rawYaw, (rawYaw >= -1e20) && (rawYaw <= 1e20));
  let rawPitch = inst.orientMotion.y;
  let pitch = select(0.0, clamp(rawPitch, -1.2, 1.2), (rawPitch >= -1e20) && (rawPitch <= 1e20));
  let roll = clamp((safePlanRoll - f32(planId)) * 4.0, -1.0, 1.0);
  let speedNorm = inst.orientMotion.z;
  let phaseOffset = inst.orientMotion.w;
  let motionScale = saturate(faunaParams.config.y);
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
  // Slight +0.06 m lift along the local ground normal prevents z-fighting while keeping the
  // contact shadow strictly parallel to the terrain slope beneath the animal.
  let shadowLocal = faunaOrientLocal(vec3<f32>(lx, ly, 0.06), yaw, pitch, roll);
  let worldDs = ds0 + shadowLocal.x;
  let worldDu = du0 + shadowLocal.y;
  let worldH = absH + shadowLocal.z;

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
  if (r2 >= 1.0) {
    return vec4<f32>(0.0);
  }
  let edge = 1.0 - smoothstep(0.55, 1.0, r2);
  let core = exp2(-f32(in.uvAlpha.w) * 1.44269504 * r2);
  let alpha = clamp(f32(in.uvAlpha.z) * core * edge, 0.0, 0.72);
  return vec4<f32>(0.0, 0.0, 0.0, alpha);
}
