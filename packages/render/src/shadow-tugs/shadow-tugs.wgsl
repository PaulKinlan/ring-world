// Niven Ringworld Shadow-Square Station-Keeping Attitude-Thruster Tugs & Solar-Sail Arrays
// (`?flags=shadow-tugs`, order 385 = PASS_ORDER.clouds + 75).
// Composed with stf16/stvec aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw (`draw(18, tugCount, 0, 0)`): 3 crisp geometric parts per tug:
//   part 0: tensioned golden-kapton & silver diamond solar-sail array catching starlight
//   part 1: armored titanium tug spine + warm-amber nav beacons
//   part 2: pulsing cyan ion RCS attitude-thruster exhaust cones (<= 0.35 Hz WCAG-safe)
// Premultiplied-alpha blending, reversed-Z `greater-equal` (`depthWriteEnabled: false`), zero
// power calls, zero derivatives, ascending `smoothstep`, HDR cap <= 0.42, exact 0-px `reducedMotion` freeze.

struct ShadowTugsUniforms {
  // x: animTimeS (frozen under reducedMotion), y: hdrCap (<= 0.42), z: maxFreqHz (0.35), w: ceilingAltM
  params: vec4<f32>,
  // x: minDistM, y: maxDistM, z: reducedMotionFlag (0 or 1), w: unused
  rangeParams: vec4<f32>,
  // rgb: local star tint
  sunTint: vec4<f32>,
};

struct ShadowTugInstance {
  // x: ds, y: du, z: altM, w: scaleM
  posScale: vec4<f32>,
  // x: headingRad, y: rollBias, z: phaseRad, w: freqHz (<= 0.35)
  attitude: vec4<f32>,
  // x: sailCant, y: thrustBias, z: variant, w: distFade
  telemetry: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: u (0..1), y: v (0..1), z: partKind (0 = sail, 1 = hull, 2 = ion plume), w: pulse (0..1)
  @location(0) uvKindPulse: stvec4,
  // x: sunGlint (0..1), y: distFade (0..1), z: thrustBias (0..1), w: variant (0..1)
  @location(1) shadeMeta: stvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> st: ShadowTugsUniforms;
@group(0) @binding(2) var<storage, read> tugs: array<ShadowTugInstance>;

const ST_TAU: f32 = 6.28318530718;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let tug = tugs[iid];
  let partIdx = vid / 6u;
  let qv = vid % 6u;

  var u = 0.0;
  var v = 0.0;
  if (qv == 1u || qv == 4u) {
    u = 0.0;
    v = 1.0;
  } else if (qv == 2u || qv == 3u) {
    u = 1.0;
    v = 0.0;
  } else if (qv == 5u) {
    u = 1.0;
    v = 1.0;
  }

  let dsBase = tug.posScale.x;
  let duBase = tug.posScale.y;
  let baseAlt = tug.posScale.z;
  let scaleM = tug.posScale.w;

  let heading = tug.attitude.x;
  let rollBias = tug.attitude.y;
  let phaseRad = tug.attitude.z;
  let freqHz = min(tug.attitude.w, st.params.z);

  let sailCant = tug.telemetry.x;
  let thrustBias = tug.telemetry.y;
  let variant = tug.telemetry.z;
  let distFade = tug.telemetry.w;

  let animT = st.params.x;
  let pulsePhase = animT * freqHz * ST_TAU + phaseRad;
  let waveA = 0.5 + 0.5 * sin(pulsePhase);
  let waveB = 0.5 + 0.5 * cos(animT * min(freqHz * 0.72, st.params.z) * ST_TAU - phaseRad);
  let pulse = 0.25 + 0.75 * (waveA * waveA * (3.0 - 2.0 * waveA));

  // Station-keeping hover micro-bob & gentle attitude adjustment (exact 0 when reducedMotion = 1).
  let motionMask = 1.0 - st.rangeParams.z;
  let hoverS = motionMask * sin(animT * 0.14 + phaseRad) * scaleM * 0.35;
  let hoverU = motionMask * cos(animT * 0.11 + phaseRad * 1.3) * scaleM * 0.28;
  let hoverH = motionMask * (waveB - 0.5) * scaleM * 0.22;

  let effHeading = heading + motionMask * 0.08 * sin(pulsePhase * 0.5);
  let fwdS = cos(effHeading);
  let fwdU = sin(effHeading);
  let rightS = -fwdU;
  let rightU = fwdS;

  var localFwd = 0.0;
  var localRight = 0.0;
  var localUp = 0.0;

  let sx = (u - 0.5) * 2.0;
  let sy = (0.5 - v) * 2.0;

  if (partIdx == 0u) {
    // Part 0: Tensioned diamond Solar-Sail Array flanking the tug frame.
    let cantAngle = sailCant + 0.06 * motionMask * (waveB - 0.5);
    localRight = sx * scaleM * 2.35;
    localUp = sy * scaleM * 1.45 * cos(cantAngle);
    localFwd = sy * scaleM * 0.75 * sin(cantAngle);
  } else if (partIdx == 1u) {
    // Part 1: Armored Tug Spine + Shadow-Square grapple boom.
    localFwd = sx * scaleM * 1.35;
    localRight = sy * scaleM * 0.34 * rollBias;
    localUp = sy * scaleM * 0.38;
  } else {
    // Part 2: Twin pulsing cyan ion RCS attitude-thruster exhaust cones.
    let plumeExpand = 0.86 + 0.28 * pulse;
    let coneHalfW = mix(scaleM * 0.24, scaleM * 0.85 * plumeExpand, u);
    localFwd = mix(scaleM * 0.25, -scaleM * 3.1 * plumeExpand, u);
    localRight = (v - 0.5) * 2.0 * coneHalfW;
    localUp = (v - 0.5) * 2.0 * coneHalfW * 0.55 - scaleM * 0.08;
  }

  let ds = dsBase + hoverS + fwdS * localFwd + rightS * localRight;
  let du = duBase + hoverU + fwdU * localFwd + rightU * localRight;
  let altM = clamp(baseAlt + hoverH + localUp, 120.0, st.params.w);

  let camRel = cylinderCamRelPos(ds, du, altM, frame.cameraRing.z, frame.ring.x);

  // Specular solar glint off tensioned kapton foil toward viewer (NaN-safe for degenerate/zero inputs).
  let rawView = -camRel;
  let viewLen2 = dot(rawView, rawView);
  let viewDir = select(
    vec3<f32>(1.0, 0.0, 0.0),
    rawView * inverseSqrt(max(viewLen2, 1e-8)),
    viewLen2 > 1e-8,
  );
  let rawSailNorm = cylinderRotateNormal(
    vec3<f32>(sin(sailCant) * 0.55, 0.25 * rollBias, cos(sailCant)),
    dsBase,
    frame.ring.x,
  );
  let normLen2 = dot(rawSailNorm, rawSailNorm);
  let sailNorm = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rawSailNorm * inverseSqrt(max(normLen2, 1e-8)),
    normLen2 > 1e-8,
  );
  let rawSun = frame.sunDir.xyz;
  let sunLen2 = dot(rawSun, rawSun);
  let sunDir = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rawSun * inverseSqrt(max(sunLen2, 1e-8)),
    sunLen2 > 1e-8,
  );
  let rawHalf = sunDir + viewDir;
  let halfLen2 = dot(rawHalf, rawHalf);
  let halfVec = select(
    vec3<f32>(0.0, 0.0, 1.0),
    rawHalf * inverseSqrt(max(halfLen2, 1e-8)),
    halfLen2 > 1e-8,
  );
  let ndoth = max(0.0, abs(dot(sailNorm, halfVec)));
  let ndoth2 = ndoth * ndoth;
  let spec = ndoth2 * ndoth2 * clamp(frame.sunDir.w, 0.0, 1.0);
  let sunGlint = clamp(0.18 + 0.82 * spec, 0.0, 1.0);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvKindPulse = stvec4(
    stf16(u),
    stf16(v),
    stf16(f32(partIdx)),
    stf16(pulse),
  );
  out.shadeMeta = stvec4(
    stf16(sunGlint),
    stf16(distFade),
    stf16(thrustBias),
    stf16(variant),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvKindPulse.x);
  let v = f32(in.uvKindPulse.y);
  let kind = f32(in.uvKindPulse.z);
  let pulse = f32(in.uvKindPulse.w);

  let sunGlint = f32(in.shadeMeta.x);
  let distFade = f32(in.shadeMeta.y);
  let thrustBias = f32(in.shadeMeta.z);
  let variant = f32(in.shadeMeta.w);

  if (distFade <= 0.01) {
    discard;
  }

  let cap = st.params.y;
  let cx = abs(u - 0.5) * 2.0;
  let cy = abs(v - 0.5) * 2.0;

  var rgb = vec3<f32>(0.0);
  var alpha = 0.0;

  if (kind < 0.5) {
    // Part 0: Diamond / octagonal tensioned kapton & aluminized Mylar solar-sail kite
    let diamond = cx * 0.92 + cy * 1.05;
    let bodyMask = 1.0 - smoothstep(0.84, 0.98, diamond);
    if (bodyMask <= 0.005) {
      discard;
    }
    // Cross-tensioned carbon spar ribs + central hub cutout
    let sparH = 1.0 - smoothstep(0.02, 0.07, cy);
    let sparV = 1.0 - smoothstep(0.02, 0.07, cx);
    let sparMask = clamp(sparH + sparV, 0.0, 1.0);
    let goldSail = vec3<f32>(0.34, 0.24, 0.08);
    let silverSail = vec3<f32>(0.24, 0.28, 0.34);
    let foilBase = mix(goldSail, silverSail, clamp(variant * 0.55 + 0.15, 0.0, 1.0));
    let litFoil = foilBase * (0.45 + 0.75 * sunGlint) * st.sunTint.rgb;
    let sparCol = vec3<f32>(0.10, 0.12, 0.16);
    rgb = mix(litFoil, sparCol, sparMask * 0.65);
    alpha = bodyMask * 0.88 * distFade;
  } else if (kind < 1.5) {
    // Part 1: Armored Tug Chassis & Grapple Mast with slow warm-amber nav beacons
    let hullMask =
      (1.0 - smoothstep(0.74, 0.96, cx)) * (1.0 - smoothstep(0.42, 0.76, cy));
    if (hullMask <= 0.005) {
      discard;
    }
    let hullBase = vec3<f32>(0.11, 0.14, 0.18) + vec3<f32>(0.10, 0.11, 0.13) * sunGlint;
    let tipBeacon =
      (1.0 - smoothstep(0.0, 0.18, length(vec2<f32>(cx - 0.72, cy)))) *
      (0.35 + 0.65 * pulse);
    let amberNav = vec3<f32>(0.38, 0.22, 0.06) * tipBeacon;
    rgb = hullBase + amberNav;
    alpha = hullMask * 0.94 * distFade;
  } else {
    // Part 2: Pulsing Cyan Ion Attitude-Thruster Exhaust Cones (twin plumes near centerlines)
    let splitY = abs(abs(v - 0.5) - 0.20) / 0.22;
    let axialFade = smoothstep(0.0, 0.10, u) * (1.0 - smoothstep(0.28, 1.0, u));
    let radialCore = 1.0 - smoothstep(0.18, 0.95, splitY);
    let shockRing = 0.55 + 0.45 * smoothstep(0.15, 0.55, u) * (1.0 - smoothstep(0.55, 0.9, u));
    let plume = axialFade * radialCore * shockRing * (0.55 + 0.45 * pulse) * thrustBias;
    if (plume <= 0.005) {
      discard;
    }
    let innerCyan = vec3<f32>(0.36, 0.42, 0.42);
    let outerIon = vec3<f32>(0.08, 0.26, 0.39);
    rgb = mix(outerIon, innerCyan, radialCore * (1.0 - u * 0.55)) * plume;
    alpha = clamp(plume * 0.72, 0.0, 0.78) * distFade;
  }

  let clampedRgb = clamp(rgb, vec3<f32>(0.0), vec3<f32>(cap));
  let safeAlpha = clamp(alpha, 0.0, 1.0);
  // Premultiplied alpha output: solid hull/sail occludes subtly while cyan ion thrusters glow cleanly.
  return vec4<f32>(clampedRgb * safeAlpha, safeAlpha);
}
