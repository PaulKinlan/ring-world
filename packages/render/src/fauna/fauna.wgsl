// Instanced procedural fauna vertex-animation & lit PBR pass (`#1304`, `?flags=fauna`).
// Prepended by `pass.ts` with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, shadowAtWgsl(1),
// and ambientSampleWgsl(2).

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
  // xyz: local position (normalized to bodyLength = 1.0), w: accent mix [0..1]
  @location(0) posTone: vec4<f32>,
  // xyz: local outward normal, w: part code (0 torso, 1..4 limbs/wings, 5 tail)
  @location(1) normPart: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldNormal: vec3<f32>,
  @location(1) camRelPos: vec3<f32>,
  @location(2) albedo: vec3<f32>,
  // x: construct emissive glow [0..1], y: distance fade [0..1], z: roughness
  @location(3) matMeta: vec3<f32>,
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
    // Grazer: diagonal quadruped gait pivoted around hip/shoulder (z ~ 0.54) + gentle torso bob.
    let stride = 0.26 * amp;
    if (partId == 0) {
      p.z += 0.022 * amp * cos(phase * 2.0);
    } else if (partId >= 1 && partId <= 4) {
      var legPhase = phase;
      if (partId == 2 || partId == 3) {
        legPhase += 3.14159265;
      }
      let lever = max(0.0, 0.54 - p.z);
      let s = sin(legPhase);
      p.x += s * stride * lever * 1.9;
      p.z += max(0.0, cos(legPhase)) * 0.09 * amp * lever;
    } else if (partId == 5) {
      let tailFlex = max(0.0, -0.34 - p.x) * 4.5;
      p.y += sin(phase * 1.15) * 0.08 * tailFlex;
      p.z += cos(phase * 2.0) * 0.03 * tailFlex * amp;
    }
  } else if (planId == 1) {
    // Glider: cambered spanwise wingbeat + slight glide soar roll & tail balance.
    if (partId == 1 || partId == 2) {
      let span = abs(p.y);
      let beat = sin(phase) * (0.28 + 0.14 * speedNorm);
      let sweep = span * span;
      p.z += beat * sweep * 0.55;
      p.x -= abs(beat) * sweep * 0.08;
    } else if (partId == 0) {
      p.z -= sin(phase) * 0.035 * (0.5 + 0.5 * amp);
    } else if (partId == 5) {
      p.z += sin(phase - 0.8) * 0.05;
    }
  } else if (planId == 2) {
    // Shoaler: continuous traveling axial S-wave intensifying from head (+0.48) to tail (-0.56).
    let tailProx = clamp(0.5 - p.x, 0.0, 1.1);
    let wave = sin(phase - p.x * 6.2) * (0.04 + 0.15 * amp) * (tailProx * tailProx);
    p.y += wave;
    if (partId == 1 || partId == 2) {
      p.z += sin(phase * 1.5 + select(0.0, 3.14159265, partId == 2)) * 0.025;
    }
  } else if (planId == 3) {
    // Burrower: rapid alternating tripod scuttle + forward digging-claw sweep.
    let scuttle = phase * 1.8;
    if (partId >= 1 && partId <= 4) {
      let lever = max(0.0, 0.22 - p.z);
      var lp = scuttle;
      if (partId == 2 || partId == 3) {
        lp += 3.14159265;
      }
      p.x += sin(lp) * 0.18 * amp * lever * 4.5;
      p.z += max(0.0, cos(lp)) * 0.07 * amp * lever * 4.5;
    } else if (partId == 0) {
      p.z += 0.015 * amp * sin(scuttle * 2.0);
    } else if (partId == 5) {
      p.z += 0.02 * sin(scuttle);
    }
  } else {
    // Construct: calm harmonic hover levitation + slow rotating upper sensor crown.
    let hoverZ = sin(phase * 0.75) * 0.04;
    p.z += hoverZ;
    if (partId == 1) {
      let rot = phase * 0.35;
      let c = cos(rot);
      let s = sin(rot);
      let rx = p.x * c - p.y * s;
      let ry = p.x * s + p.y * c;
      p.x = rx;
      p.y = ry;
    } else if (partId == 2 || partId == 3) {
      p.z += cos(phase * 1.2 + select(0.0, 1.5, partId == 3)) * 0.025;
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
  let scaleM = inst.posScale.w;

  let yaw = inst.orientMotion.x;
  let pitch = inst.orientMotion.y;
  let speedNorm = inst.orientMotion.z;
  let phaseOffset = inst.orientMotion.w;

  let planId = i32(inst.accentPlan.w + 0.5);
  let partId = i32(in.normPart.w + 0.5);
  let rateHz = select(5.2, 7.0, planId == 2 || planId == 3);
  let animPhase = phaseOffset + faunaParams.config.x * rateHz * (0.4 + 0.6 * speedNorm) * faunaParams.config.y;

  let animPos = animateLocalPos(in.posTone.xyz, partId, planId, animPhase, speedNorm);
  let heightRatio = inst.baseAspect.w;

  // Smooth horizon scale taper in outer 12% of draw distance so creatures never pop.
  let approxDist = length(vec3<f32>(ds0, du0, absH - frame.cameraRing.z));
  let drawDist = max(50.0, faunaParams.config.z);
  let distFade = 1.0 - smoothstep(drawDist * 0.88, drawDist, approxDist);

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
  let camRelPos = cylinderCamRelPos(worldDs, worldDu, worldH, frame.cameraRing.z, frame.ring.x);

  // Transform local normal into camera-relative curved cylinder frame.
  let nIn = in.normPart.xyz;
  let npX = nIn.x * cp - nIn.z * sp;
  let npZ = nIn.x * sp + nIn.z * cp;
  let nRot = vec3<f32>(npX * cy - nIn.y * syaw, npX * syaw + nIn.y * cy, npZ);
  let rotNorm = cylinderRotateNormal(nRot, worldDs, frame.ring.x);
  let rotNormLen = length(rotNorm);
  let worldNormal = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rotNorm / max(rotNormLen, 1e-6),
    rotNormLen > 1e-6,
  );

  var out: VOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.worldNormal = worldNormal;
  out.camRelPos = camRelPos;
  out.albedo = mix(inst.baseAspect.rgb, inst.accentPlan.rgb, clamp(in.posTone.w, 0.0, 1.0));
  let constructGlow = select(0.0, clamp((in.posTone.w - 0.82) * 5.5, 0.0, 1.0), planId == 4);
  let rough = select(0.62, 0.34, planId == 2 || planId == 4);
  out.matMeta = vec3<f32>(constructGlow, distFade, rough);
  return out;
}

@fragment
fn fsFauna(in: VOut) -> @location(0) vec4<f32> {
  if (in.matMeta.y <= 0.01) {
    discard;
  }
  let nLen = length(in.worldNormal);
  let N = select(
    vec3<f32>(0.0, 0.0, 1.0),
    in.worldNormal / max(nLen, 1e-6),
    nLen > 1e-6,
  );
  let distSq = dot(in.camRelPos, in.camRelPos);
  let invDist = inverseSqrt(max(distSq, 1e-8));
  let distM = distSq * invDist;
  let V = -in.camRelPos * invDist;

  let sunLen = length(frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz / max(sunLen, 1e-6),
    sunLen > 1e-6,
  );
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;

  var ao = 1.0;
  if (distM < 240.0) {
    let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
    let invSize = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);
    let screenUv = in.clipPos.xy * invSize;
    ao = ambientAt(screenUv, 1.0, distM);
  }

  var sh = 1.0;
  if (sunVis > 1e-5) {
    sh = shadowAt(in.camRelPos, N);
  }

  let ndotl = max(dot(N, L), 0.0);
  // Subtle wrap + fresnel scatter so curved carapace/fur silhouettes remain legible in shade.
  let wrap = max(0.0, (dot(N, L) + 0.35) / 1.35);
  let direct = in.albedo * sunCol * ((ndotl * 1.85 + wrap * 0.25) * sunVis * sh);

  let upFactor = 0.5 + 0.5 * N.z;
  let skyCol = max(sunCol * (0.28 * sunVis), vec3<f32>(0.035, 0.048, 0.072));
  let groundBounce = vec3<f32>(0.06, 0.055, 0.045) * (0.3 + 0.7 * sunVis);
  let hemi = mix(groundBounce, skyCol, upFactor);

  // Subtle view-dependent rim sheen scaled by roughness (sleeker for shoaler/construct).
  let omv = clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0);
  let fresnel = omv * omv * omv;
  let rimAmt = (1.0 - in.matMeta.z) * 0.22 * fresnel;
  let emissive = select(vec3<f32>(0.0), in.albedo * (in.matMeta.x * 1.45), in.matMeta.x > 0.01);

  let color = in.albedo * hemi * ao + direct + skyCol * rimAmt + emissive;
  return vec4<f32>(max(color, vec3<f32>(0.0)), 1.0);
}
