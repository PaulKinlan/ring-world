// No Man's Sky-inspired Sequential Pulsed Starship Runway Approach Strobes & Guided Pad
// Lead-In Chevrons (`?flags=dock-strobes`, order 394).
// All trig & glidepath sequential wave phase run strictly in pure `f32` inside `@vertex`;
// `@fragment` uses only bounded [0, 1] / [-1, 1] scalars (`f16` when supported, pure `f32`
// fallback) with no power intrinsics, zero derivatives, and zero barriers.

struct DockStrobesUniforms {
  // x: wrapped animTimeS (0 when reducedMotion), y: motionScale (0..1), z: twilightBoost, w: maxAlpha
  params: vec4<f32>,
};

struct DockStrobeLane {
  // x: ds, y: du, z: floorH, w: approachYawRad
  originYaw: vec4<f32>,
  // x: laneLenM, y: halfWidthM, z: distFade, w: lanePhase
  fadePhase: vec4<f32>,
  // x: endAltOffsetM, y: padAltOffsetM, z: chevronSizeM, w: approachBoost
  glideSlope: vec4<f32>,
  // rgb: holo neon linear tint, w: strobeRateHz (< 1.0 Hz)
  tintPulse: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> dsParams: DockStrobesUniforms;
@group(0) @binding(2) var<storage, read> dsLanes: array<DockStrobeLane>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // rgb: linear holo strobe color (bounded <= 1.5), w: combined alpha/pulse gain (<= 2.2)
  @location(0) tintGain: ds_v4,
  // x: longitudinal u in [0, 1], y: transverse v in [-1, 1], z: isThreshold (0 or 1), w: coreTintMix
  @location(1) uvMeta: ds_v4,
};

@vertex
fn vsDockStrobes(
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32,
) -> VOut {
  let lane = dsLanes[instIdx];
  let distFade = clamp(lane.fadePhase.z, 0.0, 1.0);

  var out: VOut;
  if (distFade <= 0.015) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let elemIdx = vertIdx / 12u; // 0..7 = sequential chevrons, 8 = dual threshold markers
  let wingIdx = (vertIdx % 12u) / 6u; // 0 = left (-1), 1 = right (+1)
  let quadV = vertIdx % 6u;

  // Quad corners: 2 triangles covering u in [0, 1], v in [-1, 1]
  var uNorm: f32 = 0.0;
  var vNorm: f32 = -1.0;
  if (quadV == 1u || quadV == 3u) {
    uNorm = 1.0;
  } else if (quadV == 2u) {
    uNorm = 1.0;
    vNorm = 1.0;
  } else if (quadV == 4u) {
    uNorm = 1.0;
    vNorm = 1.0;
  } else if (quadV == 5u) {
    vNorm = 1.0;
  }

  let ds0 = lane.originYaw.x;
  let du0 = lane.originYaw.y;
  let floorH = lane.originYaw.z;
  let yaw = lane.originYaw.w;

  let fwdS = cos(yaw);
  let fwdU = sin(yaw);
  let rightS = -fwdU;
  let rightU = fwdS;

  let wingSign = select(-1.0, 1.0, wingIdx == 1u);
  let laneLenM = max(60.0, lane.fadePhase.x);
  let halfWidthM = max(4.0, lane.fadePhase.y);
  let lanePhase = lane.fadePhase.w;
  let endAlt = lane.glideSlope.x;
  let padAlt = lane.glideSlope.y;
  let chevSize = max(2.0, lane.glideSlope.z);
  let approachBoost = clamp(lane.glideSlope.w, 0.0, 1.0);

  let animTime = dsParams.params.x;
  let motionScale = clamp(dsParams.params.y, 0.0, 1.0);
  let twilightGain = dsParams.params.z;
  let maxAlpha = clamp(dsParams.params.w, 0.05, 0.9);
  let strobeRate = lane.tintPulse.w;

  var localDs: f32 = 0.0;
  var localDu: f32 = 0.0;
  var localH: f32 = floorH + padAlt;
  var pulseGain: f32 = 1.0;
  var isThreshold: f32 = 0.0;

  if (elemIdx < 8u) {
    // frac goes 0.0 (farthest outer gate) -> 1.0 (closest approach chevron near pad).
    let frac = f32(elemIdx) * (1.0 / 7.0);
    let alongPad = mix(laneLenM, 26.0, frac);
    let centerS = ds0 - fwdS * alongPad;
    let centerU = du0 - fwdU * alongPad;
    let centerH = floorH + mix(endAlt, padAlt, frac);

    let span = mix(halfWidthM * 1.15, halfWidthM * 0.56, frac);
    // Inner apex points toward the pad (+fwd); outer wingtips sweep back (-fwd).
    let apexS = centerS + fwdS * (chevSize * 0.48) + rightS * (wingSign * 1.15);
    let apexU = centerU + fwdU * (chevSize * 0.48) + rightU * (wingSign * 1.15);
    let tipS = centerS - fwdS * (chevSize * 0.55) + rightS * (wingSign * span);
    let tipU = centerU - fwdU * (chevSize * 0.55) + rightU * (wingSign * span);

    let spineS = mix(apexS, tipS, uNorm);
    let spineU = mix(apexU, tipU, uNorm);
    let spineH = centerH + uNorm * (chevSize * 0.14);

    // Banked ribbon thickness combining vertical visibility + horizontal glide-deck spread
    // so chevrons stay crisp from both horizon (pitch=0) and elevated approach dive angles.
    let ribbonHalfThick = chevSize * mix(0.24, 0.18, uNorm);
    localDs = spineS + fwdS * (vNorm * ribbonHalfThick * 0.48);
    localDu = spineU + fwdU * (vNorm * ribbonHalfThick * 0.48);
    localH = spineH + vNorm * (ribbonHalfThick * 0.88);

    // Sequential wave traveling inward along frac 0 -> 1 toward touchdown threshold.
    let sweepPhase = fract(animTime * strobeRate * motionScale + lanePhase);
    let rawDelta = abs(frac - sweepPhase);
    let wrapDelta = min(rawDelta, 1.0 - rawDelta);
    let packet = clamp(1.0 - wrapDelta * 3.5, 0.0, 1.0);
    let activePulse = 0.24 + 0.96 * (packet * packet);
    let staticPulse = 0.58 + 0.34 * frac;
    pulseGain = mix(staticPulse, activePulse, motionScale);
  } else {
    // Dual luminous runway threshold pylons at touchdown gate (along = 14 m ahead of pad center).
    isThreshold = 1.0;
    let alongGate = 14.0;
    let baseS = ds0 - fwdS * alongGate + rightS * (wingSign * halfWidthM * 0.56);
    let baseU = du0 - fwdU * alongGate + rightU * (wingSign * halfWidthM * 0.56);
    let pillarHeight = 7.5 + padAlt * 0.35;
    let halfThick = 1.65;

    localDs = baseS + fwdS * (vNorm * halfThick);
    localDu = baseU + fwdU * (vNorm * halfThick);
    localH = floorH + mix(1.2, 1.2 + pillarHeight, uNorm);

    let arrivalPhase = fract(animTime * strobeRate * motionScale + lanePhase - 0.95);
    let arrivalDelta = min(arrivalPhase, 1.0 - arrivalPhase);
    let arrival = clamp(1.0 - arrivalDelta * 4.2, 0.0, 1.0);
    let activeGate = 0.48 + 0.72 * (arrival * arrival);
    pulseGain = mix(0.75, activeGate, motionScale);
  }

  let camRelPos = cylinderCamRelPos(
    localDs,
    localDu,
    localH,
    frame.cameraRing.z,
    frame.ring.x,
  );
  out.clipPos = frame.viewProj * vec4<f32>(camRelPos, 1.0);

  let combinedGain = clamp(
    distFade * pulseGain * (1.0 + 0.35 * approachBoost) * twilightGain * maxAlpha,
    0.0,
    2.2,
  );
  let clampedTint = clamp(lane.tintPulse.rgb, vec3<f32>(0.0), vec3<f32>(1.5));
  out.tintGain = ds_v4(
    ds_f(clampedTint.x),
    ds_f(clampedTint.y),
    ds_f(clampedTint.z),
    ds_f(combinedGain),
  );
  out.uvMeta = ds_v4(
    ds_f(uNorm),
    ds_f(vNorm),
    ds_f(isThreshold),
    ds_f(clamp(0.45 + 0.35 * pulseGain, 0.2, 1.0)),
  );
  return out;
}

@fragment
fn fsDockStrobes(in: VOut) -> @location(0) vec4<f32> {
  let u = clamp(in.uvMeta.x, ds_f(0.0), ds_f(1.0));
  let vAbs = abs(in.uvMeta.y);
  let isThresh = in.uvMeta.z;
  let coreMix = in.uvMeta.w;

  // Clean longitudinal tip bevel & transverse core+halo profile (algebraic square falloff,
  // ascending smoothstep edges strictly low < high per WGSL spec).
  let endFade =
    smoothstep(ds_f(0.0), ds_f(0.14), u) *
    (ds_f(1.0) - smoothstep(ds_f(0.84), ds_f(1.0), u));
  let haloSoft = max(ds_f(0.0), ds_f(1.0) - vAbs);
  let halo = haloSoft * haloSoft;
  let core = ds_f(1.0) - smoothstep(ds_f(0.08), ds_f(0.56), vAbs);

  let energy = (halo * ds_f(0.68) + core * ds_f(0.62)) * endFade;
  if (energy <= ds_f(0.008)) {
    discard;
  }

  let alpha = clamp(energy * in.tintGain.w, ds_f(0.0), ds_f(0.82));
  if (alpha <= ds_f(0.004)) {
    discard;
  }

  let whiteCore = ds_v3(ds_f(0.92), ds_f(0.96), ds_f(1.0));
  let thresholdGold = ds_v3(ds_f(1.2), ds_f(0.92), ds_f(0.38));
  let baseTint = mix(in.tintGain.rgb, thresholdGold, isThresh * ds_f(0.28));
  let neonRgb = mix(baseTint, whiteCore, core * coreMix * ds_f(0.58));

  // Bounded HDR emission premultiplied by alpha.
  let outRgb = clamp(neonRgb * alpha * ds_f(1.35), ds_v3(ds_f(0.0)), ds_v3(ds_f(1.65)));
  return vec4<f32>(
    f32(outRgb.x),
    f32(outRgb.y),
    f32(outRgb.z),
    f32(alpha),
  );
}
