// Instanced procedural organic fauna vertex-animation, lit PBR, and dusk/night province-tinted
// bioluminescence pass (`#1304`, Concept Sweep Lens 2 #5, `?flags=fauna`).
// Prepended by `pass.ts` with f16/f32 type aliases (`ff16`, `fvec2..fvec4`), FRAME_UNIFORMS_WGSL,
// CYLINDER_MATH_WGSL, shadowAtWgsl(1), and ambientSampleWgsl(2).

struct FaunaParams {
  // x: animTimeS, y: motionScale (0 when reducedMotion), z: drawDistanceM, w: reserved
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

struct VIn {
  // xyz: local position (normalized to bodyLength = 1.0), w: accent/biolum mix [0..1]
  @location(0) posTone: vec4<f32>,
  // xyz: local outward normal, w: part code (0 torso, 1..4 limbs/wings, 5 tail)
  @location(1) normPart: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // xyz: worldNormal, w: roughness
  @location(0) normRough: fvec4,
  @location(1) camRelPos: vec3<f32>,
  // rgb: linear albedo, w: construct emissive glow [0..1]
  @location(2) albedoGlow: fvec4,
  // rgb: pre-pulsed province-tinted dusk/night bioluminescence radiance (scaled by twilight in FS)
  @location(3) bioEmit: fvec3,
};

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
    // Construct: calm harmonic hover levitation + slow counter-rotating hexagonal crown + pylon articulation.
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
  out.bioEmit = fvec3(ff16(0.0));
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

  // Transform local normal into camera-relative curved cylinder frame.
  let nIn = in.normPart.xyz;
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
  let constructGlow = select(0.0, clamp((tone - 0.82) * 5.5, 0.0, 1.0), planId == 4);
  let rough = select(0.58, 0.32, planId == 2 || planId == 4);
  // High-accent dorsal crests, wingtip filaments, shoaler flanks, and carapace ridges glow softly at dusk/night.
  let bioMask = select(smoothstep(0.68, 0.96, tone), 0.0, planId == 4);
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
  let bioTint = mix(safeAccentRgb * 1.85 + vec3<f32>(0.06, 0.20, 0.26), vec3<f32>(0.24, 0.92, 0.98), 0.28);

  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.normRough = fvec4(fvec3(worldNormal), ff16(rough));
  out.camRelPos = camRelPos;
  out.albedoGlow = fvec4(
    fvec3(mix(safeBaseRgb, safeAccentRgb, tone)),
    ff16(constructGlow),
  );
  out.bioEmit = fvec3(min(bioTint * (bioMask * bioPulse * 1.25), vec3<f32>(32.0)));
  return out;
}

@fragment
fn fsFauna(in: VOut) -> @location(0) vec4<f32> {
  // All creature geometry facets carry outward unit normals normalized in vsFauna.
  let N = in.normRough.xyz;
  let albedo = in.albedoGlow.rgb;
  let glow = in.albedoGlow.w;
  let rough = in.normRough.w;
  let distSq = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(distSq, 1e-8));
  let distM = distSq * invDist;
  let V = fvec3(-in.camRelPos * invDist);

  let sunLenSq = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = fvec3(select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLenSq, 1e-12)),
    sunLenSq > 1e-12,
  ));
  let sunVis = select(
    0.0,
    clamp(frame.sunDir.w, 0.0, 1.0),
    (frame.sunDir.w >= -1e20) && (frame.sunDir.w <= 1e20),
  );
  let sunCol = select(
    vec3<f32>(0.0),
    min(frame.sunColor.rgb, vec3<f32>(64.0)),
    (frame.sunColor.rgb >= vec3<f32>(0.0)) & (frame.sunColor.rgb <= vec3<f32>(1e20)),
  );

  var ao = 1.0;
  if (distM < 240.0 && ambientSampleParams.x > 0.0) {
    let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
    let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
    let screenUv = in.clipPos.xy * invSize;
    ao = ambientAt(screenUv, 1.0, distM);
  }

  let rawNdotL = f32(dot(N, L));
  let sunVisH = ff16(sunVis);
  let sunColH = fvec3(sunCol);
  var direct = vec3<f32>(0.0);
  var sunShadeH = ff16(0.0);
  if (sunVis > 1e-5) {
    let sh = shadowAt(in.camRelPos, vec3<f32>(N));
    sunShadeH = ff16(sh);
    if (sh > 0.0 && rawNdotL > -0.35) {
      let ndotl = max(rawNdotL, 0.0);
      // Subtle wrap + fresnel scatter so curved carapace/fur silhouettes remain legible in shade.
      let wrap = max(0.0, (rawNdotL + 0.35) * (1.0 / 1.35));
      direct = vec3<f32>(albedo) * sunCol * ((ndotl * 1.85 + wrap * 0.25) * sunVis * sh);
    }
  }

  let upFactor = ff16(0.5) + ff16(0.5) * N.z;
  let skyCol = max(sunColH * (ff16(0.28) * sunVisH), fvec3(ff16(0.035), ff16(0.048), ff16(0.072)));
  let sunWarmth = clamp(sunColH, fvec3(ff16(0.4)), fvec3(ff16(1.6)));
  let groundBounce =
    fvec3(ff16(0.058), ff16(0.054), ff16(0.044)) *
    mix(fvec3(ff16(1.0)), sunWarmth, ff16(0.55)) *
    (ff16(0.3) + ff16(0.7) * sunVisH);
  let hemi = mix(groundBounce, skyCol, upFactor);

  // Subtle view-dependent rim sheen + star-tinted warm subsurface scattering on backlit wings & grazing herds.
  let omv = clamp(ff16(1.0) - max(dot(N, V), ff16(0.0)), ff16(0.0), ff16(1.0));
  let fresnel = omv * omv * omv;
  let rimAmt = (ff16(1.0) - rough) * ff16(0.22) * fresnel;
  let viewAgainstSun = clamp(dot(V, -L), ff16(0.0), ff16(1.0));
  let backScatter = viewAgainstSun * viewAgainstSun * viewAgainstSun;
  let warmTint = mix(albedo, fvec3(ff16(1.0), ff16(0.76), ff16(0.52)), ff16(0.45));
  let sssAmt =
    (ff16(0.28) + ff16(0.72) * fresnel) *
    backScatter *
    sunVisH *
    sunShadeH *
    (ff16(1.0) - glow * ff16(0.8));
  let subsurface = warmTint * sunColH * (sssAmt * ff16(0.42));
  let sunRim =
    sunColH *
    (fresnel * (ff16(0.28) + ff16(0.72) * max(ff16(rawNdotL), ff16(0.0))) * sunVisH * sunShadeH * ff16(0.26));

  let emissive = select(fvec3(ff16(0.0)), albedo * (glow * ff16(1.45)), glow > ff16(0.01));
  // Dusk/night province-tinted bioluminescent markings: 0 in midday sun, blooms softly in twilight/eclipse/night.
  let twilight = clamp(ff16(1.0) - sunVisH * smoothstep(ff16(-0.02), ff16(0.24), L.z), ff16(0.0), ff16(1.0));
  let bioEmissive = in.bioEmit * twilight;

  let color =
    vec3<f32>(albedo * hemi * ff16(ao) + skyCol * rimAmt + subsurface + sunRim + emissive + bioEmissive) +
    direct;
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
