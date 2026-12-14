// Instanced high-altitude soaring thermal bird flocks (`?flags=sky-flocks`, order 238).
// Prepended by `pass.ts` with f16/f32 type aliases (`sff16`, `sfvec2..sfvec4`), FRAME_UNIFORMS_WGSL,
// and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - One instanced colour draw: reversed-Z greater/write, or equal after the shared depth prepass.
// - Procedural sinusoidal dihedral wingbeat smoothly alternating with outstretched thermal soaring
//   glides and realistic inward bank roll; strictly frozen to exact 0-px delta when `reducedMotion`
//   sets `sfParams.config.y = 0.0`.
// - Zero scale shrinking across 2.0 km range (smooth IGN screen-door dither fade in outer 1.6..2.0 km);
//   zero `pow()` calls.

struct SkyFlocksParams {
  // x: animTimeS (wrapped), y: motionScale (0 when reducedMotion, 1 otherwise),
  // z: drawDistanceM, w: hdrCap (hue-preserving linear radiance cap)
  config: vec4<f32>,
  // xyz: ring skyFlock primary RGB, w: wingAspectMul [0.85, 1.55]
  ringPrimary: vec4<f32>,
  // xyz: ring skyFlock secondary RGB, w: flapRateMul [0.55, 2.0]
  ringSecondary: vec4<f32>,
  // xyz: ring skyFlock accent RGB, w: serenityAlpha [0, 1]
  ringAccent: vec4<f32>,
  // xyz: ring biolum RGB, w: biolumGain
  ringBiolum: vec4<f32>,
};

const SF_HDR_CAP: f32 = 2.2;

fn clampSkyFlockHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(SF_HDR_CAP, capIn, capIn == capIn && capIn > 0.0);
  let r = select(0.0, rgb.x, rgb.x == rgb.x && rgb.x > 0.0);
  let g = select(0.0, rgb.y, rgb.y == rgb.y && rgb.y > 0.0);
  let b = select(0.0, rgb.z, rgb.z == rgb.z && rgb.z > 0.0);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.x, max(clean.y, clean.z));
  let scale = select(1.0, cap / peak, peak > cap);
  return clean * scale;
}

struct SkyBirdInstance {
  // xyz: camera-relative tangent ds, du, absH (m); w: wingspanM
  posSpan: vec4<f32>,
  // x: yawRad, y: bankRollRad, z: distFade [0..1], w: wingPhase [0..1]
  orientFade: vec4<f32>,
  // rgb: plumage linear albedo, w: flapRateHz
  plumageRate: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sfParams: SkyFlocksParams;
@group(0) @binding(2) var<storage, read> sfBirds: array<SkyBirdInstance>;

struct VIn {
  // xyz: normalized bird coordinates (+x forward, +y wing, +z up), w: wingFlexMask [0..1]
  @location(0) posWing: vec4<f32>,
  // xyz: outward CW unit normal, w: dark wingtip/tail accent [0..1]
  @location(1) normAccent: vec4<f32>,
};

// Pipeline-overridable flag: disabled (`0`) when all visible birds have `distFade >= 0.995` so
// Metal TBDR Early-Z stays active; enabled (`1`) whenever any bird enters the 1.6..2.0 km fade band.
override SF_ENABLE_DITHER: bool = true;
override SF_PREPASS: bool = false;

struct VOut {
  @builtin(position) @invariant clipPos: vec4<f32>,
  // rgb: pre-lit plumage radiance (flat-normal bird mesh + affine wingMask -> exact in VS), w: distFade
  @location(0) colorFade: sfvec4,
};

fn ignDither(fragXY: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(fragXY, vec2<f32>(0.06711056, 0.00583715))));
}

@vertex
fn vsSkyBird(in: VIn, @builtin(instance_index) instIdx: u32) -> VOut {
  let bird = sfBirds[instIdx];
  let serenityAlpha = clamp(sfParams.ringAccent.w, 0.0, 1.0);
  let distFade = clamp(bird.orientFade.z, 0.0, 1.0) * serenityAlpha;

  var out: VOut;
  if (distFade <= 0.015) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let spanM = max(0.6, bird.posSpan.w);
  let yaw = bird.orientFade.x;
  let bankRoll = bird.orientFade.y;
  let wingPhase = bird.orientFade.w;
  let flapMul = clamp(sfParams.ringSecondary.w, 0.55, 2.0);
  let flapRate = bird.plumageRate.w * flapMul;

  let animTime = sfParams.config.x;
  let motionScale = clamp(sfParams.config.y, 0.0, 1.0);
  let wingMask = clamp(in.posWing.w, 0.0, 1.0);

  // Alternate smoothly between active rhythmic wingbeats (~35% duty) and calm outstretched-dihedral
  // thermal soaring glides (~65% duty). Frozen cleanly at steady glide dihedral under reducedMotion.
  let glideCycle = sin((animTime * 0.14 + wingPhase * 3.1) * 6.2831853 * motionScale);
  let flapEnvelope = smoothstep(0.15, 0.65, glideCycle) * motionScale;
  let beatAngle = (animTime * flapRate + wingPhase * 6.2831853) * 6.2831853 * motionScale;
  let flapWave = sin(beatAngle - wingMask * 0.75);

  var lp = in.posWing.xyz;
  let aspectMul = clamp(sfParams.ringPrimary.w, 0.85, 1.55);
  lp.y *= mix(1.0, aspectMul, wingMask);
  // Gentle upward dihedral when thermalling + smooth sinusoidal articulation during wingbeats.
  let dihedralZ = 0.065 * wingMask;
  let beatZ = (0.28 * wingMask * wingMask + 0.08 * wingMask) * flapWave * flapEnvelope;
  lp.z += dihedralZ + beatZ;
  // Slight span foreshortening at high wingbeat angles & gentle counter-bob on body.
  lp.y *= 1.0 - 0.10 * wingMask * abs(flapWave) * flapEnvelope;
  lp.z -= 0.025 * (1.0 - wingMask) * flapWave * flapEnvelope;

  // Apply full physical wingspan scale (ZERO scale shrinking with distance!).
  let sx = lp.x * spanM;
  let sy = lp.y * spanM;
  let sz = lp.z * spanM;

  // Bank roll around local +x (heading axis), then yaw in ring tangent plane.
  let cr = cos(bankRoll);
  let sr = sin(bankRoll);
  let ry = sy * cr - sz * sr;
  let rz = sy * sr + sz * cr;

  let cy = cos(yaw);
  let syaw = sin(yaw);
  let ls = sx * cy - ry * syaw;
  let lu = sx * syaw + ry * cy;

  let worldDs = bird.posSpan.x + ls;
  let worldDu = bird.posSpan.y + lu;
  let worldH = bird.posSpan.z + rz;

  // Curved ringworld / O'Neill cylinder tangent transform.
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

  // Transform outward normal through bank roll, yaw, and ring curvature.
  let n0 = in.normAccent.xyz;
  let nRoll = vec3<f32>(n0.x, n0.y * cr - n0.z * sr, n0.y * sr + n0.z * cr);
  let nYaw = vec3<f32>(nRoll.x * cy - nRoll.y * syaw, nRoll.x * syaw + nRoll.y * cy, nRoll.z);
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

  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  if (SF_PREPASS) {
    // Reuse the colour varying for normals; do not light birds twice.
    out.colorFade = sfvec4(sfvec3(worldNormal), sff16(distFade));
    return out;
  }

  // Ring-native air-lineage plumage driven by TreeOfLife skyFlock hues + dark wingtip accent.
  let accent = clamp(in.normAccent.w, 0.0, 1.0);
  let ringBody = mix(sfParams.ringPrimary.xyz, sfParams.ringSecondary.xyz, fract(wingPhase * 3.7));
  let nativePlumage = mix(bird.plumageRate.rgb, clamp(ringBody * 1.35, vec3<f32>(0.04), vec3<f32>(0.92)), 0.72);
  let tipTint = mix(nativePlumage * 0.36, sfParams.ringAccent.xyz * 0.65, 0.35);
  let albedo = mix(nativePlumage, tipTint, accent);

  // Every bird triangle has a uniform face normal and affine wingMask, so vertex-evaluated
  // directional + backlit + hemispherical lighting matches per-fragment evaluation while
  // shrinking VOut to a single 8-byte f16 varying and removing fragment uniform reads.
  let sunLenSq = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLenSq, 1e-12)),
    sunLenSq > 1e-12,
  );
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;

  let rawNdotL = dot(worldNormal, L);
  let ndotl = max(rawNdotL, 0.0);
  // Subtle sunlit feather translucency along outer wings when viewed from below.
  let backlit = max(-rawNdotL, 0.0) * wingMask * 0.28;
  let direct = albedo * sunCol * ((ndotl * 1.45 + backlit) * sunVis);

  let upFactor = 0.5 + 0.5 * worldNormal.z;
  let skyCol = max(sunCol * (0.28 * sunVis), vec3<f32>(0.03, 0.045, 0.075));
  let groundBounce = vec3<f32>(0.085, 0.075, 0.058) * (0.30 + 0.70 * sunVis);
  let hemi = mix(groundBounce, skyCol, upFactor);
  let color = clamp(
    clampSkyFlockHdr(albedo * hemi + direct, sfParams.config.w),
    vec3<f32>(0.0),
    vec3<f32>(64.0),
  );

  out.colorFade = sfvec4(sfvec3(color), sff16(distFade));
  return out;
}

fn applyCoverage(in: VOut) {
  if (SF_ENABLE_DITHER) {
    let distFade = f32(in.colorFade.w);
    if (distFade < 0.995) {
      if (ignDither(in.clipPos.xy) > distFade) {
        discard;
      }
    }
  }
}

struct SkyBirdDepth {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

@fragment
fn fsSkyBirdDepth(in: VOut) -> SkyBirdDepth {
  applyCoverage(in);
  // No previous articulated pose: request camera-depth reprojection as for fauna.
  let normal = vec3<f32>(in.colorFade.xyz);
  return SkyBirdDepth(vec4<f32>(octEncode(normal), 0.56, 0.0), vec2<f32>(2.0));
}

@fragment
fn fsSkyBird(in: VOut) -> @location(0) vec4<f32> {
  applyCoverage(in);
  return vec4<f32>(vec3<f32>(in.colorFade.rgb), 1.0);
}
