// Wind-whipped coastal sea-cliff spray & surf spindrift plumes (`?flags=cliff-spray`,
// order 365 = PASS_ORDER.clouds + 55).
// Uses exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)` from `CYLINDER_MATH_WGSL`.
// Algebraic rising mist curtain + golden-hour forward Mie scatter (zero exponential exponentiation
// calls, zero derivatives, all smoothstep(lo < hi), WCAG-calm HDR clamp <= 0.36, exact 0-px
// reducedMotion freeze).

struct CliffSprayParams {
  // x = simTimeS, y = sunVisible [0, 1], z = hdrCap (0.36), w = daylight [0, 1]
  anim: vec4<f32>,
  // xyz = sunDirLocal (unit), w = goldenHourFactor [0, 1]
  sunDir: vec4<f32>,
  // xyz = starColorRGB, w = unused
  starRgb: vec4<f32>,
};

struct CliffSprayInstance {
  // x = dsM, y = duM, z = baseHM, w = heightM
  posHeight: vec4<f32>,
  // x = upS, y = upU, z = widthM, w = phase
  leanWidth: vec4<f32>,
  // x = strength, y = variant, z = distFade, w = unused
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: CliffSprayParams;
@group(0) @binding(2) var<storage, read> instances: array<CliffSprayInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x = uvX in [-1, 1], y = uvY in [0, 1] (0 = cliff base, 1 = spindrift crest), z = phase, w = variant
  @location(0) uvPhaseVar: csvec4,
  // x = gain, y = forwardScatter [0, 1], z = heightM / 42, w = unused
  @location(1) scatterInfo: csvec4,
};

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = instances[iid];

  // Two-triangle upright plume quad: corner.x in [-1, 1], corner.y in [0, 1]
  var corner = vec2<f32>(0.0, 0.0);
  switch (vid) {
    case 0u: { corner = vec2<f32>(-1.0, 0.0); }
    case 1u: { corner = vec2<f32>( 1.0, 0.0); }
    case 2u: { corner = vec2<f32>( 1.0, 1.0); }
    case 3u: { corner = vec2<f32>(-1.0, 0.0); }
    case 4u: { corner = vec2<f32>( 1.0, 1.0); }
    default: { corner = vec2<f32>(-1.0, 1.0); }
  }

  let ds0 = inst.posHeight.x;
  let du0 = inst.posHeight.y;
  let baseH = inst.posHeight.z;
  let heightM = inst.posHeight.w;

  let upS = inst.leanWidth.x;
  let upU = inst.leanWidth.y;
  let halfW = inst.leanWidth.z * 0.5;
  let phase = inst.leanWidth.w;

  let simT = params.anim.x;
  let pRad = phase * 6.2831853;

  // Periodic surf-impact swell modulates plume surge height & wind-whipped upslope lean.
  let surgeWave = 0.5 + 0.5 * sin(simT * 0.78 + pRad);
  let effHeight = heightM * (0.76 + 0.24 * surgeWave);
  let yFrac = corner.y;

  // Plume fans wider and leans gently upslope with wind as it rises up the sea-cliff face.
  let fanScale = 0.72 + 0.52 * yFrac;
  let leanDist = (yFrac * yFrac) * effHeight * (0.28 + 0.14 * sin(simT * 0.45 + pRad * 1.4));

  let baseCamRel = cylinderCamRelPos(ds0, du0, baseH, frame.cameraRing.z, frame.ring.x);

  // Extract camera horizontal right from viewProj so mist curtains read full-bodied from any angle.
  let vp = frame.viewProj;
  let rawRight = vec3<f32>(vp[0][0], vp[1][0], vp[2][0]);
  let flatRight = vec3<f32>(rawRight.x, rawRight.y, 0.0);
  let rightLen = max(1e-5, length(flatRight));
  let camRight = flatRight / rightLen;

  let worldOffset =
    camRight * (corner.x * halfW * fanScale)
    + vec3<f32>(upS * leanDist, upU * leanDist, yFrac * effHeight);

  let camRel = baseCamRel + worldOffset;
  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);

  // Algebraic Henyey-Greenstein forward Mie scatter (g = 0.56, zero exponentiation calls)
  let viewLen = max(1e-4, length(camRel));
  let viewDir = camRel / viewLen;
  let cosTheta = clamp(dot(viewDir, params.sunDir.xyz), -1.0, 1.0);
  let g = 0.56;
  let denom = max(0.18, 1.0 + g * g - 2.0 * g * cosTheta);
  let hg = (1.0 - g * g) / (denom * sqrt(denom));
  let forwardScatter = clamp((hg - 0.18) * 0.28, 0.0, 1.0) * params.anim.y;

  let gain = inst.style.x * inst.style.z;
  if (gain <= 0.004) {
    out.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.uvPhaseVar = csvec4(csf16(0.0), csf16(0.0), csf16(0.0), csf16(0.0));
    out.scatterInfo = csvec4(csf16(0.0), csf16(0.0), csf16(0.0), csf16(0.0));
    return out;
  }

  out.uvPhaseVar = csvec4(csf16(corner.x), csf16(yFrac), csf16(phase), csf16(inst.style.y));
  out.scatterInfo = csvec4(
    csf16(gain),
    csf16(forwardScatter),
    csf16(effHeight * 0.0238),
    csf16(0.0),
  );
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvPhaseVar.x);
  let v = f32(in.uvPhaseVar.y);
  let phase = f32(in.uvPhaseVar.z);
  let variant = f32(in.uvPhaseVar.w);
  let baseGain = f32(in.scatterInfo.x);
  let forwardScatter = f32(in.scatterInfo.y);

  let simT = params.anim.x;
  let hdrCap = params.anim.z;
  let daylight = params.anim.w;
  let goldenFactor = params.sunDir.w;

  // Soft horizontal & vertical plume envelope (zero hard quad edges)
  let horizWidth = 0.88 - 0.22 * v + 0.12 * sin(v * 3.8 + phase * 6.2831853);
  let horizFade = 1.0 - smoothstep(0.12, max(0.24, horizWidth), abs(u));
  let baseFade = smoothstep(0.0, 0.16, v);
  let topFade = 1.0 - smoothstep(0.45, 0.98, v);
  let envelope = horizFade * horizFade * baseFade * topFade;

  if (envelope <= 0.004 || baseGain <= 0.004) {
    return vec4<f32>(0.0);
  }

  // Rising wind-torn spindrift curtain wisps (upward advection along -v)
  let pRad = phase * 6.2831853;
  let riseA = v * 6.2 - simT * 1.45 + pRad;
  let riseB = v * 11.4 - simT * 2.25 + pRad * 1.63;
  let gust = 0.24 * sin(v * 4.2 - simT * 0.95 + pRad * 0.8);
  let billowA = 0.5 + 0.5 * sin((u + gust) * 5.2 + riseA);
  let billowB = 0.5 + 0.5 * cos((u - gust * 0.7) * 8.6 + riseB);
  let wispCore = 0.42 + 0.58 * (billowA * 0.62 + billowB * 0.38);

  // Subtle vertical streak filaments for breaking surf-burst spindrift
  let streak = 0.5 + 0.5 * sin(u * (9.0 + variant * 6.0) + sin(riseA) * 0.7 + pRad * 2.1);
  let density = envelope * (wispCore * 0.78 + streak * streak * 0.22) * baseGain;

  let alpha = clamp(density * (0.34 + 0.18 * daylight), 0.0, 0.46);
  if (alpha <= 0.004) {
    return vec4<f32>(0.0);
  }

  // Shaded cool silver-blue sea mist -> sunlit pearl-white -> backlit golden-hour amber-ivory
  let nightMist = csvec3(csf16(0.24), csf16(0.34), csf16(0.44));
  let shadeSilver = csvec3(csf16(0.68), csf16(0.78), csf16(0.88));
  let starRgb = csvec3(params.starRgb.xyz);
  let sunlitPearl = csvec3(csf16(0.94), csf16(0.96), csf16(0.98)) * starRgb;
  let goldenGlow = csvec3(csf16(1.00), csf16(0.78), csf16(0.46)) * starRgb;

  let dl = csf16(daylight);
  let gf = csf16(goldenFactor);
  let v16 = in.uvPhaseVar.y;
  let ambientMist = mix(nightMist, shadeSilver, dl);
  let directLift = clamp(dl * (csf16(0.45) + csf16(0.55) * v16), csf16(0.0), csf16(1.0));
  var sprayRgb = mix(ambientMist, sunlitPearl, directLift * csf16(0.65));

  // Golden-hour & forward Mie scatter gilds the sunlit upper spindrift veil
  let backLitStrength = in.scatterInfo.y * (csf16(0.45) + csf16(0.55) * v16);
  let warmTint = mix(
    sunlitPearl,
    goldenGlow,
    clamp(gf * csf16(0.85) + csf16(0.25), csf16(0.0), csf16(1.0)),
  );
  sprayRgb = mix(
    sprayRgb,
    warmTint,
    clamp(backLitStrength * csf16(0.85) + gf * dl * csf16(0.45), csf16(0.0), csf16(0.92)),
  );

  // Premultiplied alpha output with WCAG-calm HDR clamp (<= 0.36)
  let a16 = csf16(alpha);
  let premul = min(sprayRgb * a16, csvec3(csf16(hdrCap), csf16(hdrCap), csf16(hdrCap)));
  return vec4<f32>(vec3<f32>(premul), f32(a16));
}
