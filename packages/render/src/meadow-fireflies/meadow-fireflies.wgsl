// Upper-meadow twilight fireflies & daytime sunlit butterflies / pollen drift (`?flags=meadow-fireflies`).
// Single instanced draw call (`draw(6, visible)`), premultiplied alpha blending so night fireflies
// glow additively while sunlit daytime butterflies read crisply over bright skies & green meadows.
// Zero exponential power calls, zero fragment derivatives, all smoothstep(lo < hi),
// `shader-f16` packed varyings with automatic `f32` fallback, exact `0`-px `reducedMotion` freeze.

struct MeadowParams {
  // x: animTimeS (0 when reducedMotion), y: motionScale (0 or 1), z: fireflyGain, w: dayFloraGain
  timing: vec4<f32>,
  // xyz: sun tint (linear), w: daylight [0, 1]
  lighting: vec4<f32>,
  // xyz: ring duskLantern primary RGB, w: splitWingFactor [0, 1]
  ringPrimary: vec4<f32>,
  // xyz: ring duskLantern secondary RGB, w: biolumPulseHz [0.45, 2.2]
  ringSecondary: vec4<f32>,
  // xyz: ring duskLantern accent RGB, w: serenityAlpha [0, 1]
  ringAccent: vec4<f32>,
  // xyz: ring dusk biolum RGB, w: biolumGain [0.55, 2.0]
  ringBiolum: vec4<f32>,
}

struct MeadowInstance {
  // x: relS_m, y: relU_m, z: groundH_m, w: baseAgl_m
  posAgl: vec4<f32>,
  // x: driftRadiusM, y: freqHz, z: phaseRad, w: sizeM
  motion: vec4<f32>,
  // x: kind (0=firefly, 1=butterfly, 2=pollen), y: hueSeed, z: nightWeight, w: dayWeight
  style: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> mfParams: MeadowParams;
@group(0) @binding(2) var<storage, read> mfInstances: array<MeadowInstance>;

const MF_HDR_CAP: f32 = 2.4;

fn mfClampHdr(rgb: vec3<f32>) -> mfvec3 {
  // Pre-cast clamp to [0, 64] guarantees finite f16 arithmetic even under extreme radiance.
  let finite = clamp(max(rgb, vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(64.0));
  let peak = max(finite.x, max(finite.y, finite.z));
  let scaled = select(finite, finite * (MF_HDR_CAP / max(peak, 1e-5)), peak > MF_HDR_CAP);
  return mfvec3(mff16(scaled.x), mff16(scaled.y), mff16(scaled.z));
}

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // Kept f32 for exact butterfly silhouette smoothsteps and reciprocal wing-spread scaling.
  @location(0) uv: vec2<f32>,
  // x: kind, y: hueSeed, z: firefly/pollen envelope or invWingSpread for butterfly, w: distFade * roleWeight
  @location(1) @interpolate(flat, either) traits: mfvec4,
}

@vertex
fn vsMeadowFirefly(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = mfInstances[iid];
  let kind = inst.style.x;
  let hueSeed = inst.style.y;
  let nightW = inst.style.z;
  let dayW = inst.style.w;
  let roleWeight = select(dayW, nightW, kind < 0.5);

  // `mfParams.timing.x` is already frozen at `MEADOW_FIREFLIES_FROZEN_TIME_S` when `reducedMotion` is on.
  let t = select(18.25, mfParams.timing.x, mfParams.timing.y > 0.5);
  let driftR = inst.motion.x;
  let freqHz = inst.motion.y;
  let phase = inst.motion.z;
  let baseSize = inst.motion.w;

  // Organic wrap-safe Lissajous hover drift (completely frozen when motionScale == 0).
  let driftAngle = t * (0.42 + 0.25 * hueSeed) + phase;
  let driftAngle2 = t * (0.68 + 0.31 * (1.0 - hueSeed)) + phase * 1.73;
  let ds = inst.posAgl.x + cos(driftAngle) * driftR;
  let du = inst.posAgl.y + sin(driftAngle2) * driftR;
  let verticalBob = sin(driftAngle * 1.45 + phase * 0.5) * (0.35 + 0.25 * driftR);
  let worldH = max(inst.posAgl.z + 0.45, inst.posAgl.z + inst.posAgl.w + verticalBob);

  // Exact inner-cylinder camera-relative coordinates.
  let centerCamRel = cylinderCamRelPos(ds, du, worldH, frame.cameraRing.z, frame.ring.x);
  let dist = length(centerCamRel);

  // Soft distance fade (prevents abrupt pop-in at outer 84 m boundary or near camera lens).
  let nearFade = smoothstep(0.55, 2.0, dist);
  let farFade = 1.0 - smoothstep(58.0, 84.0, dist);
  let serenityAlpha = clamp(mfParams.ringAccent.w, 0.0, 1.0);
  let vis = roleWeight * nearFade * farFade * serenityAlpha;
  if (vis <= 0.005) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  // Compute organic temporal envelope:
  // - Firefly (kind 0): smooth staggered bioluminescent pulse modulated by ring duskResponse.
  // - Butterfly (kind 1): reciprocal wingSpread precomputed for fragment silhouette.
  // - Pollen (kind 2): gentle sunlit shimmer.
  var envVal = 1.0;
  let pulseMul = clamp(mfParams.ringSecondary.w, 0.45, 2.2);
  let ph = t * freqHz * select(1.0, pulseMul, kind < 0.5) * 6.2831853 + phase;
  if (kind < 0.5) {
    let cycle = 0.5 + 0.5 * sin(ph);
    let flash = smoothstep(0.28, 0.92, cycle);
    envVal = 0.22 + 0.78 * flash;
  } else if (kind < 1.5) {
    envVal = 1.0 / (0.42 + 0.58 * abs(sin(ph)));
  } else {
    let shimmer = 0.5 + 0.5 * sin(ph);
    envVal = 0.55 + 0.45 * shimmer;
  }

  // Camera right & up extracted directly from rows 0 & 1 of `frame.viewProj` so billboards stay
  // accurately oriented for any yaw/pitch/roll in Arcward's left-handed frame.
  let vp = frame.viewProj;
  let rawRight = vec3<f32>(vp[0][0], vp[1][0], vp[2][0]);
  let rawUp = vec3<f32>(vp[0][1], vp[1][1], vp[2][1]);
  let rightLen = max(1e-5, length(rawRight));
  let upLen = max(1e-5, length(rawUp));
  let camRight = rawRight / rightLen;
  let camUp = rawUp / upLen;

  // Slight distance-aware floor on radius so far fireflies/butterflies stay readable without aliasing.
  let minAngularRadius = dist * 0.0042;
  let sizeM = max(baseSize, min(baseSize * 2.6, minAngularRadius));
  // Butterflies tilt slightly along their drift tangent for graceful flight silhouettes.
  var axisR = camRight;
  var axisU = camUp;
  if (kind > 0.5 && kind < 1.5) {
    let bankAngle = 0.38 * cos(driftAngle2);
    let cb = cos(bankAngle);
    let sb = sin(bankAngle);
    axisR = camRight * cb + camUp * sb;
    axisU = -camRight * sb + camUp * cb;
  }

  var quadUv = vec2<f32>(-1.0, -1.0);
  if (vid == 1u || vid == 2u || vid == 4u) {
    quadUv.x = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    quadUv.y = 1.0;
  }

  let worldPos = centerCamRel + (axisR * quadUv.x + axisU * quadUv.y) * sizeM;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = quadUv;
  out.traits = mfvec4(
    mff16(clamp(kind, 0.0, 4.0)),
    mff16(clamp(hueSeed, 0.0, 1.0)),
    mff16(clamp(envVal, 0.0, 16.0)),
    mff16(clamp(vis, 0.0, 4.0)),
  );
  return out;
}

@fragment
fn fsMeadowFirefly(in: VsOut) -> @location(0) vec4<f32> {
  let uv = in.uv;
  let kind = in.traits.x;
  let hueSeed = in.traits.y;
  let envVal = in.traits.z;
  let vis = in.traits.w;

  // Return transparent zero rather than discard: under premultiplied blending (`one`,
  // `one-minus-src-alpha`), zero contributes nothing while keeping Apple Metal 3 Early-Z active.
  if (kind < mff16(0.5)) {
    // Twilight / night bioluminescent meadow firefly: bright warm yellow-chartreuse core + soft halo.
    let r2 = dot(uv, uv);
    if (r2 >= 1.0) {
      return vec4<f32>(0.0);
    }
    let core = mff16(1.0 - smoothstep(0.0, 0.22, r2));
    let halo = mff16(1.0 - smoothstep(0.04, 0.96, r2));
    let haloSoft = halo * halo;
    let ev = envVal * vis;
    let lum = (core * mff16(0.65) + haloSoft * mff16(0.42)) * ev;

    // Ring-native dusk spore-lantern bioluminescent spectrum driven by biosphere biolumRgb & duskResponse.
    let biolumBoost = clamp(mfParams.ringBiolum.w, 0.55, 2.0);
    let primaryGlow = mfClampHdr(mfParams.ringBiolum.xyz * 1.45);
    let secondaryGlow = mfClampHdr(mfParams.ringPrimary.xyz * 1.35 + mfParams.ringAccent.xyz * 0.25);
    let glowCol = mix(primaryGlow, secondaryGlow, hueSeed) * min(mff16(1.15), lum * mff16(1.1 * biolumBoost));
    let cappedGlow = mfClampHdr(vec3<f32>(glowCol));
    // Low alpha with premultiplied blend behaves cleanly like soft HDR additive bioluminescence.
    let alpha = clamp(haloSoft * ev * mff16(0.28), mff16(0.0), mff16(0.35));
    return vec4<f32>(vec3<f32>(cappedGlow), f32(alpha));
  }

  if (kind < mff16(1.5)) {
    // Daytime sunlit fluttering pollinator: twin symmetrical wings with ring strangeness split-wing morph.
    let ax = abs(uv.x) * f32(envVal);
    if (ax > 1.05) {
      return vec4<f32>(0.0);
    }

    let splitMorph = clamp(mfParams.ringPrimary.w, 0.0, 1.0);
    // Upper forewing + lower hindwing lobes (separating into slender twin vanes on high-strangeness rings).
    let foreDx = (ax - (0.48 + 0.08 * splitMorph)) * (1.75 + 0.25 * splitMorph);
    let foreDy = (uv.y - (0.26 + 0.08 * splitMorph)) * (1.65 + 0.35 * splitMorph);
    let foreR2 = foreDx * foreDx + foreDy * foreDy;

    let hindDx = (ax - (0.36 + 0.06 * splitMorph)) * 2.15;
    let hindDy = (uv.y + (0.32 + 0.08 * splitMorph)) * (1.95 + 0.25 * splitMorph);
    let hindR2 = hindDx * hindDx + hindDy * hindDy;

    let bodyMask = mff16(
      (1.0 - smoothstep(0.03, 0.11, abs(uv.x))) * (1.0 - smoothstep(0.32, 0.52, abs(uv.y))),
    );
    let wingMask = mff16(
      max(1.0 - smoothstep(0.55, 0.96, foreR2), 1.0 - smoothstep(0.55, 0.96, hindR2)),
    );
    let shape = max(wingMask, bodyMask);
    if (shape <= mff16(0.02)) {
      return vec4<f32>(0.0);
    }

    // Ring-native pollinator wing palettes driven by TreeOfLife niche hues.
    let sunTint = mfClampHdr(mfParams.lighting.xyz);
    let wingA = mfClampHdr(mfParams.ringPrimary.xyz * 1.45);
    let wingB = mfClampHdr(mfParams.ringSecondary.xyz * 1.45);
    let wingC = mfClampHdr(mfParams.ringAccent.xyz * 1.45);
    let baseWing = select(
      mix(wingB, wingC, clamp((hueSeed - mff16(0.55)) * mff16(2.2), mff16(0.0), mff16(1.0))),
      mix(wingA, wingB, clamp(hueSeed * mff16(1.8), mff16(0.0), mff16(1.0))),
      hueSeed < mff16(0.55),
    );
    // Subtle dark wing-edge accent and thorax body for natural silhouette readability.
    let wingShade = mff16(0.78 + 0.22 * (1.0 - smoothstep(0.35, 0.9, min(foreR2, hindR2))));
    let litWing = baseWing * sunTint * wingShade;
    let bodyCol = mfvec3(mff16(0.14), mff16(0.11), mff16(0.09)) * sunTint;
    let rgb = mix(litWing, bodyCol, clamp(bodyMask * mff16(0.9), mff16(0.0), mff16(1.0)));
    let alpha = clamp(shape * vis * mff16(0.92), mff16(0.0), mff16(0.94));
    let cappedRgb = mfClampHdr(vec3<f32>(rgb * alpha));
    return vec4<f32>(vec3<f32>(cappedRgb), f32(alpha));
  }

  // Daytime drifting sunlit spore/pollen mote tinted by ring flora secondary/accent hues.
  let r2 = dot(uv, uv);
  if (r2 >= 1.0) {
    return vec4<f32>(0.0);
  }
  let disc = mff16(1.0 - smoothstep(0.08, 0.94, r2));
  let discSoft = disc * disc;
  let sunTint = mfClampHdr(mfParams.lighting.xyz);
  let pollenCol = mix(
    mfClampHdr(mfParams.ringSecondary.xyz * 1.4 + vec3<f32>(0.18)),
    mfClampHdr(mfParams.ringAccent.xyz * 1.4 + vec3<f32>(0.22)),
    hueSeed,
  ) * sunTint;
  let alpha = clamp(discSoft * envVal * vis * mff16(0.46), mff16(0.0), mff16(0.48));
  let cappedPollen = mfClampHdr(vec3<f32>(pollenCol * alpha * mff16(1.15)));
  return vec4<f32>(vec3<f32>(cappedPollen), f32(alpha * mff16(0.42)));
}
