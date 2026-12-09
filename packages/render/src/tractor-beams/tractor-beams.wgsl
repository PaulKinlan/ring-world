// No Man's Sky Starship Landing-Pad Holographic Tractor-Beams & Docking Guidance Rings
// (`?flags=tractor-beams`, order 411 = PASS_ORDER.clouds + 101).
// All phase & trig math evaluated in f32 inside `@vertex`; only bounded [-1, 1] / [0, 1] scalars
// pass into `@fragment` (`f16` when supported, `f32` fallback). Zero power calls, derivatives,
// or synchronization primitives.

struct TractorBeamsUniforms {
  // x: animTimeS (0 under reducedMotion), y: maxAlpha (<= 0.52), z: twilightWeight (0..1), w: sunGain (0..1)
  params: vec4<f32>,
  // rgb: emerald-cyan docking lock tint, w: beamGlowScale
  lockColor: vec4<f32>,
  // rgb: amber-gold guidance approach tint, w: ringBrightness
  amberColor: vec4<f32>,
  // reserved
  extra: vec4<f32>,
};

struct TractorBeamInstance {
  // x: ds, y: du, z: groundH, w: beamHeightM
  posAndHeight: vec4<f32>,
  // x: padRadiusM, y: phase01, z: pulseFreq, w: modeMix
  shapeAndPhase: vec4<f32>,
  // x: yawRad, yzw: reserved
  extra: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // Bounded [0, 1] / [-1, 1]: x: uLocal, y: vAlong, z: fadeAlpha, w: isRing
  @location(0) geomCoord: tb_vec4,
  // Bounded trig waves from f32 VS: x: scanWave, y: scanHarm, z: modeMix, w: ringFlash
  @location(1) waveCoord: tb_vec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> tb: TractorBeamsUniforms;
@group(0) @binding(2) var<storage, read> beams: array<TractorBeamInstance>;

const TB_TAU: f32 = 6.28318530718;
const TB_CURTAIN_VERTS: u32 = 36u; // 6 facets * 6 verts
const TB_RING_SIDES: u32 = 8u;
const TB_RING_VERTS: u32 = 48u; // 8 sides * 6 verts

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let b = beams[iid];
  let ds0 = b.posAndHeight.x;
  let du0 = b.posAndHeight.y;
  let baseH = b.posAndHeight.z;
  let beamH = b.posAndHeight.w;
  let padR = b.shapeAndPhase.x;
  let phase01 = b.shapeAndPhase.y;
  let pulseFreq = b.shapeAndPhase.z;
  let modeMix = clamp(b.shapeAndPhase.w, 0.0, 1.0);
  let yaw = b.extra.x;

  let animTime = tb.params.x;

  var localDs = 0.0;
  var localDu = 0.0;
  var localH = baseH;
  var uCoord = 0.0;
  var vCoord = 0.0;
  var isRing = 0.0;
  var ringFlash = 0.0;

  if (vid < TB_CURTAIN_VERTS) {
    // Translucent hexagonal holographic docking beam prism rising from the landing pad.
    let facet = vid / 6u;
    let corner = vid - facet * 6u;
    let a0 = yaw + f32(facet) * (TB_TAU / 6.0);
    let a1 = yaw + f32(facet + 1u) * (TB_TAU / 6.0);

    var a = a0;
    var hFrac = 0.0;
    var across = 0.0;
    if (corner == 1u) {
      a = a1;
      hFrac = 0.0;
      across = 1.0;
    } else if (corner == 2u) {
      a = a0;
      hFrac = 1.0;
      across = 0.0;
    } else if (corner == 3u) {
      a = a0;
      hFrac = 1.0;
      across = 0.0;
    } else if (corner == 4u) {
      a = a1;
      hFrac = 0.0;
      across = 1.0;
    } else if (corner == 5u) {
      a = a1;
      hFrac = 1.0;
      across = 1.0;
    }

    let coneR = padR * (0.48 + 0.52 * hFrac);
    localDs = cos(a) * coneR;
    localDu = sin(a) * coneR;
    localH = baseH + hFrac * beamH;
    uCoord = across * 2.0 - 1.0;
    vCoord = hFrac;
    isRing = 0.0;
  } else {
    // Concentric ascending holographic docking guidance rings pulsing skyward along beam.
    let rVid = vid - TB_CURTAIN_VERTS;
    let ringIdx = min(rVid / TB_RING_VERTS, 2u);
    let localR = rVid - ringIdx * TB_RING_VERTS;
    let seg = min(localR / 6u, TB_RING_SIDES - 1u);
    let corner = localR - seg * 6u;

    let progress = fract(phase01 + f32(ringIdx) * 0.33333334 + animTime * pulseFreq * 0.16);
    let ringAlt = baseH + progress * (beamH * 0.85);
    let ringMidR = padR * (0.62 + 0.36 * progress);
    let ringBandW = max(1.8, padR * 0.14);

    let a0 = yaw + f32(seg) * (TB_TAU / 8.0);
    let a1 = yaw + f32(seg + 1u) * (TB_TAU / 8.0);

    var a = a0;
    var radOff = -1.0;
    if (corner == 1u) {
      a = a1;
      radOff = -1.0;
    } else if (corner == 2u) {
      a = a0;
      radOff = 1.0;
    } else if (corner == 3u) {
      a = a0;
      radOff = 1.0;
    } else if (corner == 4u) {
      a = a1;
      radOff = -1.0;
    } else if (corner == 5u) {
      a = a1;
      radOff = 1.0;
    }

    let r = ringMidR + radOff * ringBandW;
    localDs = cos(a) * r;
    localDu = sin(a) * r;
    localH = ringAlt;
    uCoord = radOff;
    vCoord = progress;
    isRing = 1.0;
    ringFlash = 1.0 - smoothstep(0.55, 1.0, progress);
  }

  // Evaluate bounded trig waves strictly in f32 VS.
  let scanAngle = (vCoord * 6.0 + phase01) * TB_TAU - animTime * pulseFreq * 3.2;
  let scanWave = sin(scanAngle);
  let scanHarm = cos(scanAngle * 2.0);

  let camRel = cylinderCamRelPos(
    ds0 + localDs,
    du0 + localDu,
    localH,
    frame.cameraRing.z,
    frame.ring.x,
  );
  let dist = length(camRel);
  let nearFade = smoothstep(8.0, 40.0, dist);
  let farFade = 1.0 - smoothstep(3200.0, 4800.0, dist);
  let fadeAlpha = clamp(nearFade * max(farFade, 0.14), 0.0, 1.0);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.geomCoord = tb_vec4(
    tb_f16(uCoord),
    tb_f16(vCoord),
    tb_f16(fadeAlpha),
    tb_f16(isRing),
  );
  out.waveCoord = tb_vec4(
    tb_f16(scanWave),
    tb_f16(scanHarm),
    tb_f16(modeMix),
    tb_f16(ringFlash),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = in.geomCoord.x;
  let v = tb_f16(clamp(in.geomCoord.y, tb_f16(0.0), tb_f16(1.0)));
  let fadeAlpha = tb_f16(clamp(in.geomCoord.z, tb_f16(0.0), tb_f16(1.0)));
  let isRing = tb_f16(clamp(in.geomCoord.w, tb_f16(0.0), tb_f16(1.0)));

  let scanWave = in.waveCoord.x;
  let scanHarm = in.waveCoord.y;
  let modeMix = tb_f16(clamp(in.waveCoord.z, tb_f16(0.0), tb_f16(1.0)));
  let ringFlash = tb_f16(clamp(in.waveCoord.w, tb_f16(0.0), tb_f16(1.0)));

  // Ring bands have a tight radial filament; curtain beam fades smoothly upward.
  let radialDist = abs(u);
  let ringProfile = tb_f16(1.0) - smoothstep(tb_f16(0.15), tb_f16(1.0), radialDist);
  let curtainHeight = (tb_f16(1.0) - smoothstep(tb_f16(0.05), tb_f16(1.0), v)) *
    smoothstep(tb_f16(0.0), tb_f16(0.04), v);
  let curtainPulse = tb_f16(0.55) + tb_f16(0.28) * scanWave + tb_f16(0.17) * scanHarm;
  let curtainDensity = curtainHeight * curtainPulse * (tb_f16(0.68) - radialDist * tb_f16(0.18));
  let ringDensity = ringProfile * (tb_f16(0.55) + tb_f16(0.45) * ringFlash);

  let rawDensity = mix(curtainDensity, ringDensity, isRing);
  let alpha = min(fadeAlpha * rawDensity * tb_f16(0.74), tb_f16(tb.params.y));
  if (alpha <= tb_f16(0.004)) {
    discard;
  }

  let baseTint = mix(tb.lockColor.rgb, tb.amberColor.rgb, f32(modeMix));
  let ringHotTint = mix(baseTint, vec3<f32>(0.92, 1.0, 0.96), f32(isRing) * 0.42 * f32(ringProfile));
  let lumScale = mix(tb.lockColor.w, tb.amberColor.w, f32(isRing)) * (0.72 + 0.28 * tb.params.w);
  return vec4<f32>(ringHotTint * lumScale * f32(alpha), f32(alpha));
}
