// Glowing Flycycle Aerial Slalom Gates & Canyon Wind-Shear Boost Rings
// (`?flags=flycycle-slalom-gates`, order 422 = PASS_ORDER.clouds + 112).
// Pure-f32 trig & cylinder transform inside `@vertex`; `@fragment` uses conditional `shader-f16`
// (`fg_f`/`fg_v3`/`fg_v4`) + pure-`f32` fallback with algebraic shear shimmer, ascending
// smoothstep edges, no power intrinsics, zero derivatives, and zero synchronization barriers.

struct SlalomGatesUniforms {
  // x: wrapped animTimeS (0 when reducedMotion), y: motionScale (0..1), z: shearIntensity, w: maxAlpha
  params: vec4<f32>,
};

struct SlalomGateInstance {
  // x: ds, y: du, z: gateH, w: radiusM
  posRadius: vec4<f32>,
  // x: headingYawRad, y: bankRollRad, z: distFade, w: gatePhase
  orientFade: vec4<f32>,
  // rgb: hoop boost tint, w: boostGain (0..1)
  hoopBoost: vec4<f32>,
  // rgb: pylon/vane tint, w: vortexRateHz (< 0.85 Hz)
  pylonRate: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> fgParams: SlalomGatesUniforms;
@group(0) @binding(2) var<storage, read> fgGates: array<SlalomGateInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // rgb: linear emissive tint (bounded <= 1.5), w: combined alpha/boost gain (<= 2.2)
  @location(0) tintGain: fg_v4,
  // x: longitudinal/theta u in [0, 1], y: radial/edge v in [-1, 1], z: partType (0 hoop, 0.5 pylon, 1 vortex), w: pulse
  @location(1) uvMeta: fg_v4,
};

@vertex
fn vsFlycycleSlalomGates(
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32,
) -> VOut {
  let gate = fgGates[instIdx];
  let distFade = clamp(gate.orientFade.z, 0.0, 1.0);

  var out: VOut;
  if (distFade <= 0.015) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let quadIdx = vertIdx / 6u; // 0..11 = 12 hoop segs; 12..13 = 2 wing pylons; 14..21 = 8 shear vortex arcs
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

  let ds0 = gate.posRadius.x;
  let du0 = gate.posRadius.y;
  let h0 = gate.posRadius.z;
  let radius = max(5.0, gate.posRadius.w);

  let yaw = gate.orientFade.x;
  let roll = gate.orientFade.y;
  let gatePhase = gate.orientFade.w;
  let boostGain = clamp(gate.hoopBoost.w, 0.0, 1.0);
  let rateHz = gate.pylonRate.w;

  let animTime = fgParams.params.x;
  let motionScale = clamp(fgParams.params.y, 0.0, 1.0);
  let shearGain = clamp(fgParams.params.z, 0.5, 1.6);
  let maxAlpha = clamp(fgParams.params.w, 0.05, 0.85);

  // Gate orthonormal frame rotated by heading yaw + aerodynamic slalom bank roll.
  let cy = cos(yaw);
  let sy = sin(yaw);
  let cr = cos(roll);
  let sr = sin(roll);

  // Local gate axes: fwd=(cy, sy, 0), latRight0=(-sy, cy, 0), up0=(0, 0, 1)
  // Rolled right & up around fwd axis:
  let rightS = -sy * cr;
  let rightU = cy * cr;
  let rightH = sr;
  let upS = sy * sr;
  let upU = -cy * sr;
  let upH = cr;

  var locX: f32 = 0.0; // forward offset along flight axis
  var locY: f32 = 0.0; // rolled lateral offset
  var locZ: f32 = 0.0; // rolled vertical offset
  var outRgb = gate.hoopBoost.rgb;
  var outGain: f32 = distFade * maxAlpha;
  var partType: f32 = 0.0;
  var segU: f32 = uNorm;
  var pulseWave: f32 = 0.5;

  if (quadIdx < 12u) {
    // 12-segment banked aerodynamic vortex boost ring.
    partType = 0.0;
    let twoPi = 6.2831853;
    let th0 = f32(quadIdx) * (twoPi / 12.0);
    let th1 = f32(quadIdx + 1u) * (twoPi / 12.0);
    let theta = mix(th0, th1, uNorm);
    let ringR = radius + vNorm * (radius * 0.14);

    locY = cos(theta) * ringR;
    locZ = sin(theta) * ringR;
    locX = vNorm * 1.4;

    let pulseArg = fract(theta * (1.0 / twoPi) * 2.0 - animTime * rateHz * motionScale + gatePhase);
    let wave = 0.5 + 0.5 * cos(pulseArg * twoPi);
    let activePulse = 0.52 + 0.62 * (wave * wave);
    pulseWave = mix(0.75, activePulse, motionScale);
    outGain = distFade * maxAlpha * (0.72 + 0.38 * boostGain) * pulseWave;
    segU = fract(f32(quadIdx) * (1.0 / 12.0) + uNorm * (1.0 / 12.0));
  } else if (quadIdx < 14u) {
    // Port/starboard banked slalom beacon wing pylons flanking the hoop.
    partType = 0.5;
    let wingSide = select(-1.0, 1.0, quadIdx == 13u);
    let innerY = wingSide * (radius * 1.06);
    let outerY = wingSide * (radius * 1.72);
    locY = mix(innerY, outerY, uNorm);
    locZ = uNorm * (radius * 0.24) + vNorm * 2.1;
    locX = mix(-2.2, 2.2, uNorm);

    outRgb = gate.pylonRate.rgb;
    let pylonPulse = 0.5 + 0.5 * sin((animTime * rateHz * 6.2831853 + gatePhase * 6.2831853) * motionScale);
    pulseWave = mix(0.82, 0.55 + 0.72 * pylonPulse, motionScale);
    outGain = distFade * maxAlpha * (0.8 + 0.35 * boostGain) * pulseWave;
    segU = uNorm;
  } else {
    // 8 spiraling translucent canyon wind-shear vortex ribbons funneling through the hoop throat!
    partType = 1.0;
    let arcIdx = quadIdx - 14u;
    let twoPi = 6.2831853;
    let baseAngle = f32(arcIdx) * (twoPi / 8.0) + animTime * rateHz * twoPi * motionScale * 0.55;
    let sweepTheta = baseAngle + uNorm * 0.68;
    let throatR = radius * mix(0.92, 0.62, uNorm);

    locX = mix(-radius * 1.15, radius * 0.72, uNorm);
    locY = cos(sweepTheta) * throatR + vNorm * (-sin(sweepTheta) * 1.65);
    locZ = sin(sweepTheta) * throatR + vNorm * (cos(sweepTheta) * 1.65);

    outRgb = mix(gate.hoopBoost.rgb, gate.pylonRate.rgb, 0.35);
    pulseWave = mix(0.68, 0.88 + 0.32 * sin(baseAngle), motionScale);
    outGain = distFade * maxAlpha * shearGain * 0.68 * (0.7 + 0.45 * boostGain) * pulseWave;
    segU = uNorm;
  }

  let worldDs = ds0 + cy * locX + rightS * locY + upS * locZ;
  let worldDu = du0 + sy * locX + rightU * locY + upU * locZ;
  let worldH = h0 + rightH * locY + upH * locZ;

  let camRel = cylinderCamRelPos(
    worldDs,
    worldDu,
    worldH,
    frame.cameraRing.z,
    frame.ring.x,
  );
  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);

  let clampedTint = clamp(outRgb, vec3<f32>(0.0), vec3<f32>(1.5));
  out.tintGain = fg_v4(
    fg_f(clampedTint.x),
    fg_f(clampedTint.y),
    fg_f(clampedTint.z),
    fg_f(clamp(outGain, 0.0, 2.2)),
  );
  out.uvMeta = fg_v4(
    fg_f(segU),
    fg_f(vNorm),
    fg_f(partType),
    fg_f(clamp(pulseWave, 0.2, 1.3)),
  );
  return out;
}

@fragment
fn fsFlycycleSlalomGates(in: VOut) -> @location(0) vec4<f32> {
  let u = clamp(in.uvMeta.x, fg_f(0.0), fg_f(1.0));
  let vAbs = abs(in.uvMeta.y);
  let partType = in.uvMeta.z;
  let pulse = in.uvMeta.w;

  // Radial plasma core + outer aerodynamic shimmer halo (ascending smoothstep bounds).
  let soft = max(fg_f(0.0), fg_f(1.0) - vAbs);
  let halo = soft * soft;
  let core = fg_f(1.0) - smoothstep(fg_f(0.06), fg_f(0.54), vAbs);

  // Taper ends gently for pylons & spiraling wind-shear ribbons, continuous on closed hoop!
  let isHoop = fg_f(1.0) - smoothstep(fg_f(0.05), fg_f(0.25), partType);
  let endTaper = smoothstep(fg_f(0.0), fg_f(0.18), u) * (fg_f(1.0) - smoothstep(fg_f(0.82), fg_f(1.0), u));
  let lonMask = mix(endTaper, fg_f(1.0), isHoop);

  let energy = (halo * fg_f(0.58) + core * fg_f(0.74)) * lonMask;
  if (energy <= fg_f(0.008)) {
    discard;
  }

  let alpha = clamp(energy * in.tintGain.w, fg_f(0.0), fg_f(0.76));
  if (alpha <= fg_f(0.004)) {
    discard;
  }

  let whiteCore = fg_v3(fg_f(0.95), fg_f(0.97), fg_f(1.0));
  let neonRgb = mix(in.tintGain.rgb, whiteCore, core * fg_f(0.52) * min(pulse, fg_f(1.1)));
  let outRgb = clamp(neonRgb * alpha * fg_f(1.32), fg_v3(fg_f(0.0)), fg_v3(fg_f(1.56)));

  return vec4<f32>(
    f32(outRgb.x),
    f32(outRgb.y),
    f32(outRgb.z),
    f32(alpha),
  );
}
