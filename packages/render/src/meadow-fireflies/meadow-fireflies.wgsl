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

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: mfvec2,
  // x: kind, y: hueSeed, z: envelope/wingState, w: distFade * roleWeight
  @location(1) traits: mfvec4,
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
  let vis = roleWeight * nearFade * farFade;

  // Compute organic temporal envelope:
  // - Firefly (kind 0): smooth staggered bioluminescent pulse (0.4..1.1 Hz), gentle warm baseline.
  // - Butterfly (kind 1): sinusoidal wing-flap phase in [-1, 1].
  // - Pollen (kind 2): gentle sunlit shimmer.
  var envVal = 1.0;
  if (kind < 0.5) {
    let cycle = 0.5 + 0.5 * sin(t * freqHz * 6.2831853 + phase);
    let flash = smoothstep(0.28, 0.92, cycle);
    envVal = 0.22 + 0.78 * flash;
  } else if (kind < 1.5) {
    envVal = sin(t * freqHz * 6.2831853 + phase);
  } else {
    let shimmer = 0.5 + 0.5 * sin(t * freqHz * 6.2831853 + phase);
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
  let bankAngle = select(0.0, 0.38 * cos(driftAngle2), kind > 0.5 && kind < 1.5);
  let cb = cos(bankAngle);
  let sb = sin(bankAngle);
  let axisR = camRight * cb + camUp * sb;
  let axisU = -camRight * sb + camUp * cb;

  var quadUv = vec2<f32>(0.0, 0.0);
  if (vid == 0u) {
    quadUv = vec2<f32>(-1.0, -1.0);
  } else if (vid == 1u) {
    quadUv = vec2<f32>(1.0, -1.0);
  } else if (vid == 2u) {
    quadUv = vec2<f32>(1.0, 1.0);
  } else if (vid == 3u) {
    quadUv = vec2<f32>(-1.0, -1.0);
  } else if (vid == 4u) {
    quadUv = vec2<f32>(1.0, 1.0);
  } else {
    quadUv = vec2<f32>(-1.0, 1.0);
  }

  let worldPos = centerCamRel + (axisR * quadUv.x + axisU * quadUv.y) * sizeM;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = mfvec2(quadUv);
  out.traits = mfvec4(vec4<f32>(kind, hueSeed, envVal, vis));
  return out;
}

@fragment
fn fsMeadowFirefly(in: VsOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(in.uv);
  let traits = vec4<f32>(in.traits);
  let kind = traits.x;
  let hueSeed = traits.y;
  let envVal = traits.z;
  let vis = traits.w;

  if (vis <= 0.005) {
    discard;
  }

  if (kind < 0.5) {
    // Twilight / night bioluminescent meadow firefly: bright warm yellow-chartreuse core + soft halo.
    let r2 = dot(uv, uv);
    if (r2 >= 1.0) {
      discard;
    }
    let core = 1.0 - smoothstep(0.0, 0.22, r2);
    let halo = 1.0 - smoothstep(0.04, 0.96, r2);
    let haloSoft = halo * halo;
    let lum = (core * 0.65 + haloSoft * 0.42) * envVal * vis;

    // Warm chartreuse-amber bioluminescent spectrum (R > B, G > B; never neon harsh).
    let amberCol = vec3<f32>(1.0, 0.78, 0.22);
    let chartreuseCol = vec3<f32>(0.76, 0.96, 0.28);
    let glowCol = mix(amberCol, chartreuseCol, hueSeed) * min(0.85, lum * 1.15);
    // Low alpha with premultiplied blend behaves cleanly like soft HDR additive bioluminescence.
    let alpha = clamp(haloSoft * envVal * vis * 0.28, 0.0, 0.35);
    return vec4<f32>(glowCol, alpha);
  }

  if (kind < 1.5) {
    // Daytime sunlit fluttering meadow butterfly: twin symmetrical wings animated by `envVal`.
    let wingSpread = 0.42 + 0.58 * abs(envVal);
    let ax = abs(uv.x) / wingSpread;
    if (ax > 1.05) {
      discard;
    }

    // Upper forewing + smaller lower hindwing lobes in local quad space.
    let foreDx = (ax - 0.48) * 1.75;
    let foreDy = (uv.y - 0.26) * 1.65;
    let foreR2 = foreDx * foreDx + foreDy * foreDy;

    let hindDx = (ax - 0.36) * 2.15;
    let hindDy = (uv.y + 0.32) * 1.95;
    let hindR2 = hindDx * hindDx + hindDy * hindDy;

    let bodyMask = (1.0 - smoothstep(0.03, 0.11, abs(uv.x))) * (1.0 - smoothstep(0.32, 0.52, abs(uv.y)));
    let wingMask = max(1.0 - smoothstep(0.55, 0.96, foreR2), 1.0 - smoothstep(0.55, 0.96, hindR2));
    let shape = max(wingMask, bodyMask);
    if (shape <= 0.02) {
      discard;
    }

    // Natural sunlit meadow palettes: warm sulfur-gold, cream-ivory, and delicate pale sky-azure.
    let sunTint = mfParams.lighting.xyz;
    let goldWing = vec3<f32>(0.96, 0.78, 0.26);
    let ivoryWing = vec3<f32>(0.98, 0.95, 0.84);
    let azureWing = vec3<f32>(0.58, 0.82, 0.96);
    let baseWing = select(
      mix(ivoryWing, azureWing, clamp((hueSeed - 0.55) * 2.2, 0.0, 1.0)),
      mix(goldWing, ivoryWing, clamp(hueSeed * 1.8, 0.0, 1.0)),
      hueSeed < 0.55,
    );
    // Subtle dark wing-edge accent and thorax body for natural silhouette readability.
    let wingShade = 0.78 + 0.22 * (1.0 - smoothstep(0.35, 0.9, min(foreR2, hindR2)));
    let litWing = baseWing * sunTint * wingShade;
    let bodyCol = vec3<f32>(0.14, 0.11, 0.09) * sunTint;
    let rgb = mix(litWing, bodyCol, clamp(bodyMask * 0.9, 0.0, 1.0));
    let alpha = clamp(shape * vis * 0.92, 0.0, 0.94);
    return vec4<f32>(rgb * alpha, alpha);
  }

  // Daytime drifting sunlit pollen mote: soft warm golden-cream bokeh speck.
  let r2 = dot(uv, uv);
  if (r2 >= 1.0) {
    discard;
  }
  let disc = 1.0 - smoothstep(0.08, 0.94, r2);
  let discSoft = disc * disc;
  let sunTint = mfParams.lighting.xyz;
  let pollenCol = mix(vec3<f32>(1.0, 0.92, 0.62), vec3<f32>(0.98, 0.96, 0.84), hueSeed) * sunTint;
  let alpha = clamp(discSoft * envVal * vis * 0.46, 0.0, 0.48);
  return vec4<f32>(pollenCol * alpha * 1.15, alpha * 0.42);
}
