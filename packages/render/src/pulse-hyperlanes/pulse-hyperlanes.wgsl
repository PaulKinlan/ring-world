// No Man's Sky / Ringworld Pulse-Drive Space-Lane Corridors & Convoy Hyperlanes
// (`?flags=pulse-hyperlanes`, order 421 = PASS_ORDER.clouds + 111).
// All trig & spline tangent math evaluated in pure `f32` inside `@vertex`; only bounded
// [0, 1] / [-1, 1] scalars pass into `@fragment` (`f16` when supported, pure `f32` fallback)
// with algebraic falloff, ascending smoothstep bounds, no power intrinsics, zero
// derivatives, and zero barriers.

struct PulseHyperlanesUniforms {
  // x: wrapped animTimeS (0 when reducedMotion), y: motionScale (0..1), z: convoyGlow, w: maxAlpha
  params: vec4<f32>,
};

struct PulseHyperlaneInstance {
  // x: startDs, y: startDu, z: startAltM, w: archLiftM
  originArch: vec4<f32>,
  // x: spanS, y: spanU, z: deltaAltM, w: railHalfSepM
  spanSep: vec4<f32>,
  // x: bendS, y: bendU, z: distFade, w: lanePhase
  bendFade: vec4<f32>,
  // rgb: hyperlane filament tint (linear <= 1.48), w: convoyRateCps (< 1.0 Hz)
  tintRate: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> phParams: PulseHyperlanesUniforms;
@group(0) @binding(2) var<storage, read> phLanes: array<PulseHyperlaneInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // rgb: linear emission color (bounded <= 1.5), w: combined glow gain (bounded <= 2.4)
  @location(0) tintGain: ph_v4,
  // x: longitudinal u in [0, 1], y: transverse v in [-1, 1], z: isConvoy (0 or 1), w: pulsePhase
  @location(1) uvMeta: ph_v4,
};

// Quadratic arched Bezier point along orbital corridor (t in [0, 1]).
fn evalHyperlanePos(lane: PulseHyperlaneInstance, t: f32) -> vec3<f32> {
  let arch = 4.0 * t * (1.0 - t);
  let s = lane.originArch.x + lane.spanSep.x * t + lane.bendFade.x * arch;
  let u = lane.originArch.y + lane.spanSep.y * t + lane.bendFade.y * arch;
  let h = lane.originArch.z + lane.spanSep.z * t + lane.originArch.w * arch;
  return vec3<f32>(s, u, h);
}

// NaN-safe camera-facing horizontal ribbon expansion basis from camera-relative position.
fn safeHyperlaneExpand(camRel: vec3<f32>, upBias: f32) -> vec3<f32> {
  let c = cross(vec3<f32>(0.0, 0.0, 1.0), camRel);
  let lenSq = dot(c, c);
  let right = select(vec3<f32>(1.0, 0.0, 0.0), c * inverseSqrt(lenSq), lenSq > 1e-8);
  let raw = right * sqrt(max(0.0, 1.0 - upBias * upBias)) + vec3<f32>(0.0, 0.0, upBias);
  let rLenSq = dot(raw, raw);
  return select(vec3<f32>(0.0, 0.0, 1.0), raw * inverseSqrt(rLenSq), rLenSq > 1e-8);
}

@vertex
fn vsPulseHyperlanes(
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32,
) -> VOut {
  let lane = phLanes[instIdx];
  let distFade = clamp(lane.bendFade.z, 0.0, 1.0);

  var out: VOut;
  if (distFade <= 0.015) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let quadIdx = vertIdx / 6u; // 0..23 = 12 segs x 2 guide rails; 24..26 = 3 convoy pulses
  let quadV = vertIdx % 6u;

  var uNorm: f32 = 0.0;
  var vNorm: f32 = -1.0;
  if (quadV == 1u || quadV == 3u) {
    uNorm = 1.0;
  } else if (quadV == 2u || quadV == 4u) {
    uNorm = 1.0;
    vNorm = 1.0;
  } else if (quadV == 5u) {
    vNorm = 1.0;
  }

  let animTime = phParams.params.x;
  let motionScale = clamp(phParams.params.y, 0.0, 1.0);
  let convoyGlow = clamp(phParams.params.z, 0.5, 1.8);
  let maxAlpha = clamp(phParams.params.w, 0.05, 0.85);
  let lanePhase = lane.bendFade.w;
  let rate = lane.tintRate.w;
  let halfSep = max(2.5, lane.spanSep.w);

  var localPos = vec3<f32>(0.0, 0.0, 0.0);
  var outColor = lane.tintRate.rgb;
  var outGain: f32 = distFade * maxAlpha;
  var isConvoy: f32 = 0.0;
  var segU: f32 = uNorm;
  var phaseMod: f32 = 0.5;

  if (quadIdx < 24u) {
    // Dual parallel braided orbital trade rail filaments along 12 spline segments.
    let segIdx = quadIdx / 2u;
    let railSign = select(-1.0, 1.0, (quadIdx % 2u) == 1u);
    let t0 = f32(segIdx) * (1.0 / 12.0);
    let t1 = f32(segIdx + 1u) * (1.0 / 12.0);
    let tMid = mix(t0, t1, uNorm);

    let p = evalHyperlanePos(lane, tMid);
    let pAhead = evalHyperlanePos(lane, min(1.0, tMid + 0.02));
    let pBehind = evalHyperlanePos(lane, max(0.0, tMid - 0.02));
    let tang = pAhead - pBehind;
    let lenXY = max(1e-3, length(tang.xy));
    let rightXY = vec2<f32>(-tang.y / lenXY, tang.x / lenXY);

    // Subtle helical braid between dual guide rails + ribbon breadth tilted for horizon view.
    let twistArg = tMid * 6.2831853 + lanePhase * 6.2831853 + animTime * 0.45 * motionScale;
    let braidR = railSign * halfSep;
    let latOffset = rightXY * (braidR * cos(twistArg));
    let vertOffset = braidR * 0.35 * sin(twistArg);

    let ribbonHalfW = 4.2;
    localPos = vec3<f32>(p.x + latOffset.x, p.y + latOffset.y, p.z + vertOffset);
    let camRel = cylinderCamRelPos(
      localPos.x,
      localPos.y,
      localPos.z,
      frame.cameraRing.z,
      frame.ring.x,
    );
    let viewExpand = safeHyperlaneExpand(camRel, 0.81);
    out.clipPos = frame.viewProj * vec4<f32>(camRel + viewExpand * (vNorm * ribbonHalfW), 1.0);

    // Traveling pulse packet gliding down the orbital lane + clean end-cap fade.
    let endEnv = 4.0 * tMid * (1.0 - tMid);
    let flowPhase = fract(tMid - animTime * rate * motionScale + lanePhase);
    let wave = 0.5 + 0.5 * cos(flowPhase * 6.2831853 * 2.0);
    let activeRail = 0.48 + 0.65 * (wave * wave);
    let staticRail = 0.72;
    let railGain = mix(staticRail, activeRail, motionScale);

    outGain = distFade * maxAlpha * clamp(0.28 + 0.82 * endEnv, 0.0, 1.1) * railGain;
    segU = tMid;
    phaseMod = clamp(wave, 0.0, 1.0);
  } else {
    // 3 gliding luminous freighter convoy pulse capsules traveling along the corridor!
    isConvoy = 1.0;
    let convoyIdx = quadIdx - 24u;
    let convoyPhase = fract(f32(convoyIdx) * (1.0 / 3.0) + animTime * rate * motionScale + lanePhase);
    let segHalfLen = 0.055; // ~120..180 m ion wake + freighter nose capsule
    let tSample = clamp(mix(convoyPhase - segHalfLen, convoyPhase + segHalfLen * 0.45, uNorm), 0.0, 1.0);

    let p = evalHyperlanePos(lane, tSample);
    let camRel = cylinderCamRelPos(p.x, p.y, p.z, frame.cameraRing.z, frame.ring.x);
    let viewExpand = safeHyperlaneExpand(camRel, 0.88);
    let capsuleHalfW = mix(5.2, 9.6, uNorm);

    out.clipPos = frame.viewProj * vec4<f32>(camRel + viewExpand * (vNorm * capsuleHalfW), 1.0);

    let fadeEnds = smoothstep(0.0, 0.08, convoyPhase) * (1.0 - smoothstep(0.92, 1.0, convoyPhase));
    let brightColor = vec3<f32>(1.45, 0.98, 0.42);
    outColor = mix(lane.tintRate.rgb, brightColor, 0.72);
    outGain = distFade * maxAlpha * convoyGlow * (0.45 + 0.75 * fadeEnds);
    segU = uNorm;
    phaseMod = 0.95;
  }

  let clampedRgb = clamp(outColor, vec3<f32>(0.0), vec3<f32>(1.5));
  out.tintGain = ph_v4(
    ph_f(clampedRgb.x),
    ph_f(clampedRgb.y),
    ph_f(clampedRgb.z),
    ph_f(clamp(outGain, 0.0, 2.4)),
  );
  out.uvMeta = ph_v4(
    ph_f(segU),
    ph_f(vNorm),
    ph_f(isConvoy),
    ph_f(phaseMod),
  );
  return out;
}

@fragment
fn fsPulseHyperlanes(in: VOut) -> @location(0) vec4<f32> {
  let u = clamp(in.uvMeta.x, ph_f(0.0), ph_f(1.0));
  let vAbs = abs(in.uvMeta.y);
  let isConvoy = in.uvMeta.z;
  let modPhase = in.uvMeta.w;

  // Cross-section filament halo + bright core (ascending smoothstep edges strictly lo < hi).
  let soft = max(ph_f(0.0), ph_f(1.0) - vAbs);
  let halo = soft * soft;
  let core = ph_f(1.0) - smoothstep(ph_f(0.08), ph_f(0.55), vAbs);

  let railShape = (halo * ph_f(0.52) + core * ph_f(0.68)) *
    (smoothstep(ph_f(0.0), ph_f(0.08), u) * (ph_f(1.0) - smoothstep(ph_f(0.92), ph_f(1.0), u)));
  // Convoy capsule: glowing comet wake trailing u -> 0, sharp diamond nose toward u -> 1.
  let wakeTaper = smoothstep(ph_f(0.0), ph_f(0.68), u) *
    (ph_f(1.0) - smoothstep(ph_f(0.86), ph_f(1.0), u));
  let convoyShape = (halo * ph_f(0.58) + core * ph_f(0.85)) * wakeTaper;

  let energy = mix(railShape, convoyShape, isConvoy);
  if (energy <= ph_f(0.008)) {
    discard;
  }

  let alpha = clamp(energy * in.tintGain.w, ph_f(0.0), ph_f(0.76));
  if (alpha <= ph_f(0.004)) {
    discard;
  }

  let whiteHot = ph_v3(ph_f(0.96), ph_f(0.98), ph_f(1.0));
  let rgb = mix(in.tintGain.rgb, whiteHot, core * (ph_f(0.35) + ph_f(0.35) * modPhase));
  let outRgb = clamp(rgb * alpha * ph_f(1.28), ph_v3(ph_f(0.0)), ph_v3(ph_f(1.55)));

  return vec4<f32>(
    f32(outRgb.x),
    f32(outRgb.y),
    f32(outRgb.z),
    f32(alpha),
  );
}
