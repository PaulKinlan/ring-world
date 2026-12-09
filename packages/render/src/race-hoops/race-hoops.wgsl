// Ringworld / No Man's Sky Aerial Boost-Gate Race Hoops & Checkpoint Energy Arches
// (`?flags=race-hoops`, order 412 = PASS_ORDER.clouds + 102).
// All phase & trig math evaluated in f32 inside `@vertex`; only bounded [-1, 1] / [0, 1] scalars
// pass into `@fragment` (`f16` when supported, `f32` fallback). Zero power calls, derivatives,
// or synchronization primitives.

struct RaceHoopsUniforms {
  // x: animTimeS (0 under reducedMotion), y: maxAlpha (<= 0.56), z: twilightWeight (0..1), w: sunGain (0..1)
  params: vec4<f32>,
  // rgb: next-gate hyperspace cyan-mint tint, w: glowScale
  nextColor: vec4<f32>,
  // rgb: upcoming boost-gate electric violet-magenta tint, w: finBoost
  upcomingColor: vec4<f32>,
  // reserved
  extra: vec4<f32>,
};

struct RaceHoopInstance {
  // x: ds, y: du, z: centerH, w: hoopRadiusM
  posAndSize: vec4<f32>,
  // x: headingRad, y: phase01, z: pulseFreq, w: gateMix
  orientAndPhase: vec4<f32>,
  // x: cosHeading, y: sinHeading, zw: reserved
  extra: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // Bounded: x: acrossBand (-1..+1), y: arcNorm (0..1), z: fadeAlpha (0..1), w: isFin (0 or 1)
  @location(0) archCoord: rh_vec4,
  // Bounded trig waves computed strictly in f32 VS: x: ringWave, y: pulseHarm, z: gateMix, w: finGlow
  @location(1) waveAttr: rh_vec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> rh: RaceHoopsUniforms;
@group(0) @binding(2) var<storage, read> hoops: array<RaceHoopInstance>;

const RH_TAU: f32 = 6.28318530718;
const RH_RING_SEGS: u32 = 16u;
const RH_RING_VERTS: u32 = 96u; // 16 * 6
const RH_FIN_VERTS: u32 = 6u;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let hp = hoops[iid];
  let ds0 = hp.posAndSize.x;
  let du0 = hp.posAndSize.y;
  let centerH = hp.posAndSize.z;
  let hoopR = hp.posAndSize.w;
  let phase01 = hp.orientAndPhase.y;
  let pulseFreq = hp.orientAndPhase.z;
  let gateMix = clamp(hp.orientAndPhase.w, 0.0, 1.0);
  let dirS = hp.extra.x;
  let dirU = hp.extra.y;
  let perpS = -dirU;
  let perpU = dirS;

  let animTime = rh.params.x;
  let spinOffset = animTime * pulseFreq * 0.45 + phase01 * RH_TAU;

  var localDs = 0.0;
  var localDu = 0.0;
  var localDh = 0.0;
  var acrossBand = 0.0;
  var arcNorm = 0.0;
  var isFin = 0.0;
  var finGlow = 0.5;

  if (vid < RH_RING_VERTS) {
    let seg = vid / 6u;
    let corner = vid - seg * 6u;
    let a0 = (f32(seg) / f32(RH_RING_SEGS)) * RH_TAU + spinOffset * 0.25;
    let a1 = (f32(seg + 1u) / f32(RH_RING_SEGS)) * RH_TAU + spinOffset * 0.25;

    var a = a0;
    var radOff = -1.0;
    var uIdx = 0.0;
    if (corner == 1u) {
      a = a1;
      radOff = -1.0;
      uIdx = 1.0;
    } else if (corner == 2u) {
      a = a0;
      radOff = 1.0;
      uIdx = 0.0;
    } else if (corner == 3u) {
      a = a0;
      radOff = 1.0;
      uIdx = 0.0;
    } else if (corner == 4u) {
      a = a1;
      radOff = -1.0;
      uIdx = 1.0;
    } else if (corner == 5u) {
      a = a1;
      radOff = 1.0;
      uIdx = 1.0;
    }

    let bandHalfW = max(1.6, hoopR * 0.14);
    let r = hoopR + radOff * bandHalfW;
    let ringX = cos(a) * r;
    let ringY = sin(a) * r;

    localDs = perpS * ringX;
    localDu = perpU * ringX;
    localDh = ringY;
    acrossBand = radOff;
    arcNorm = (f32(seg) + uIdx) / f32(RH_RING_SEGS);
    isFin = 0.0;
  } else {
    // 4 rotating chevron stabilizer fins framing the holographic boost hoop.
    let fVid = vid - RH_RING_VERTS;
    let finIdx = min(fVid / RH_FIN_VERTS, 3u);
    let corner = fVid - finIdx * RH_FIN_VERTS;
    let a = f32(finIdx) * (RH_TAU * 0.25) + spinOffset;

    var lenFrac = 0.0;
    var across = -1.0;
    if (corner == 1u) {
      lenFrac = 0.0;
      across = 1.0;
    } else if (corner == 2u) {
      lenFrac = 1.0;
      across = -1.0;
    } else if (corner == 3u) {
      lenFrac = 1.0;
      across = -1.0;
    } else if (corner == 4u) {
      lenFrac = 0.0;
      across = 1.0;
    } else if (corner == 5u) {
      lenFrac = 1.0;
      across = 1.0;
    }

    let ca = cos(a);
    let sa = sin(a);
    let finInnerR = hoopR * (1.06 + lenFrac * 0.34);
    let finWidth = hoopR * 0.14 * (1.0 - 0.35 * lenFrac);
    let ringX = ca * finInnerR - sa * (across * finWidth);
    let ringY = sa * finInnerR + ca * (across * finWidth);

    localDs = perpS * ringX + dirS * (lenFrac * 6.0);
    localDu = perpU * ringX + dirU * (lenFrac * 6.0);
    localDh = ringY;
    acrossBand = across;
    arcNorm = lenFrac;
    isFin = 1.0;
    finGlow = clamp(0.65 + 0.35 * sin(spinOffset * 2.0 + f32(finIdx)), 0.0, 1.0);
  }

  let ringWaveAngle = (arcNorm * 4.0 + phase01) * RH_TAU - animTime * pulseFreq * 2.4;
  let ringWave = sin(ringWaveAngle);
  let pulseHarm = cos(ringWaveAngle * 2.0);

  let camRel = cylinderCamRelPos(
    ds0 + localDs,
    du0 + localDu,
    centerH + localDh,
    frame.cameraRing.z,
    frame.ring.x,
  );
  let dist = length(camRel);
  let nearFade = smoothstep(10.0, 48.0, dist);
  let farFade = 1.0 - smoothstep(3800.0, 5600.0, dist);
  let fadeAlpha = clamp(nearFade * max(farFade, 0.16), 0.0, 1.0);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.archCoord = rh_vec4(
    rh_f16(acrossBand),
    rh_f16(arcNorm),
    rh_f16(fadeAlpha),
    rh_f16(isFin),
  );
  out.waveAttr = rh_vec4(
    rh_f16(ringWave),
    rh_f16(pulseHarm),
    rh_f16(gateMix),
    rh_f16(finGlow),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let across = in.archCoord.x;
  let arcNorm = rh_f16(clamp(in.archCoord.y, rh_f16(0.0), rh_f16(1.0)));
  let fadeAlpha = rh_f16(clamp(in.archCoord.z, rh_f16(0.0), rh_f16(1.0)));
  let isFin = rh_f16(clamp(in.archCoord.w, rh_f16(0.0), rh_f16(1.0)));

  let ringWave = in.waveAttr.x;
  let pulseHarm = in.waveAttr.y;
  let gateMix = rh_f16(clamp(in.waveAttr.z, rh_f16(0.0), rh_f16(1.0)));
  let finGlow = rh_f16(clamp(in.waveAttr.w, rh_f16(0.0), rh_f16(1.0)));

  let r = abs(across);
  let ringCore = rh_f16(1.0) - smoothstep(rh_f16(0.08), rh_f16(1.0), r);
  let hotEdge = rh_f16(1.0) - smoothstep(rh_f16(0.0), rh_f16(0.38), r);
  let archPulse = rh_f16(0.68) + rh_f16(0.22) * ringWave + rh_f16(0.10) * pulseHarm;

  let ringDensity = (ringCore * (rh_f16(0.55) + rh_f16(0.45) * ringCore) + hotEdge * rh_f16(0.42)) * archPulse;
  let finRamp = rh_f16(1.0) - smoothstep(rh_f16(0.15), rh_f16(1.0), arcNorm);
  let finDensity = ringCore * finRamp * (rh_f16(0.58) + rh_f16(0.42) * finGlow);

  let rawDensity = mix(ringDensity, finDensity, isFin);
  let alpha = min(fadeAlpha * rawDensity * rh_f16(0.76), rh_f16(rh.params.y));
  if (alpha <= rh_f16(0.004)) {
    discard;
  }

  let baseTint = mix(rh.nextColor.rgb, rh.upcomingColor.rgb, f32(gateMix));
  let litTint = mix(baseTint, vec3<f32>(0.96, 1.0, 1.0), f32(hotEdge) * 0.42);
  let glow = mix(rh.nextColor.w, rh.upcomingColor.w, f32(isFin)) * (0.76 + 0.24 * rh.params.w);
  return vec4<f32>(litTint * glow * f32(alpha), f32(alpha));
}
