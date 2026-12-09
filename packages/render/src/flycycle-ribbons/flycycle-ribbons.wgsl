// Arcward Acoustic-Wing Flycycle Glowing Ion-Glide Wingtip Contrail Ribbons
// (`?flags=flycycle-ribbons`, order 423 = PASS_ORDER.clouds + 113).
// All phase & trig math runs in pure f32 inside `@vertex`; only bounded [-1, 1] / [0, 1] scalars
// cross into `@fragment` (`f16` when supported, `f32` fallback). Zero power calls, derivatives,
// or synchronization primitives.

struct FlycycleRibbonsUniforms {
  // x: animTimeS (0 under reducedMotion), y: maxAlpha (<= 0.44), z: twilightWeight (0..1), w: sunGain (0..1)
  params: vec4<f32>,
  // rgb: primary cerulean-cyan ion plasma ribbon tint, w: glowScale
  cyanTint: vec4<f32>,
  // rgb: secondary golden-amber solar plasma ribbon tint, w: reserved
  amberTint: vec4<f32>,
  // rgb: cool night/eclipse deep cobalt ambient base, w: reserved
  nightTint: vec4<f32>,
  // reserved
  extra: vec4<f32>,
};

struct FlycycleRibbonInstance {
  // x: noseDs, y: noseDu, z: altM, w: ribbonLenM
  noseAndAlt: vec4<f32>,
  // x: dirS, y: dirU, z: wingHalfSpanM, w: baseRibbonW
  dirAndSpan: vec4<f32>,
  // x: bankAmpM, y: pulseFreq, z: phase01, w: ionMix
  motionAndHue: vec4<f32>,
  // x: climbDropM, y: alphaScale, zw: reserved
  extra: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // Bounded varyings in [0, 1] / [-1, 1]: x: t, y: acrossSign, z: alphaWeight, w: ionMix
  @location(0) ribbonCoord: fr_vec4,
  // Bounded trig waves computed cleanly in f32 VS: x: pulseWave, y: shimmerWave, z: curlWave, w: coreBoost
  @location(1) waveAttr: fr_vec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> fr: FlycycleRibbonsUniforms;
@group(0) @binding(2) var<storage, read> ribbons: array<FlycycleRibbonInstance>;

const FR_TAU: f32 = 6.28318530718;
const FR_SEGMENTS: u32 = 12u;
const FR_VERTS_PER_RIBBON: u32 = 72u;
const FR_INV_SEGMENTS: f32 = 1.0 / 12.0;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let rb = ribbons[iid];
  let ribbonIdx = min(vid / FR_VERTS_PER_RIBBON, 1u);
  let wingSign = select(-1.0, 1.0, ribbonIdx == 1u);
  let localVid = vid - ribbonIdx * FR_VERTS_PER_RIBBON;
  let seg = min(localVid / 6u, FR_SEGMENTS - 1u);
  let corner = localVid - seg * 6u;

  var tStep = 0.0;
  var acrossSign = -1.0;
  if (corner == 1u) {
    tStep = 0.0;
    acrossSign = 1.0;
  } else if (corner == 2u) {
    tStep = 1.0;
    acrossSign = -1.0;
  } else if (corner == 3u) {
    tStep = 1.0;
    acrossSign = -1.0;
  } else if (corner == 4u) {
    tStep = 0.0;
    acrossSign = 1.0;
  } else if (corner == 5u) {
    tStep = 1.0;
    acrossSign = 1.0;
  }

  let t = (f32(seg) + tStep) * FR_INV_SEGMENTS;
  let dirS = rb.dirAndSpan.x;
  let dirU = rb.dirAndSpan.y;
  let perpS = -dirU;
  let perpU = dirS;

  let ribbonLen = rb.noseAndAlt.w;
  let wingHalfSpan = rb.dirAndSpan.z;
  let baseRibbonW = rb.dirAndSpan.w;
  let bankAmp = rb.motionAndHue.x;
  let pulseFreq = rb.motionAndHue.y;
  let phase01 = rb.motionAndHue.z;
  let ionMix = clamp(rb.motionAndHue.w, 0.0, 1.0);
  let alphaScale = clamp(rb.extra.y, 0.0, 1.0);

  // All phase and trig math evaluated strictly in f32 in vertex shader.
  let animTime = fr.params.x;
  let backDist = t * ribbonLen;
  let bankBend = t * t * bankAmp;

  let pulsePhase = (t * pulseFreq + phase01) * FR_TAU - animTime * 2.1;
  let curlPhase = (t * (pulseFreq * 0.65) + phase01 * 1.37) * FR_TAU + animTime * 0.9 * wingSign;
  let shimmerPhase = (t * 4.5 + phase01 * 2.1) * FR_TAU - animTime * 3.1 * wingSign;

  let pulseWave = sin(pulsePhase);
  let curlWave = sin(curlPhase);
  let shimmerWave = cos(shimmerPhase);

  let curlAmp = wingHalfSpan * 0.24 * t;
  let lateralWing = wingSign * wingHalfSpan * (1.0 + t * 0.65) + curlWave * curlAmp;
  let vertCurl = cos(curlPhase) * curlAmp * 0.55;

  let centerDs = rb.noseAndAlt.x - dirS * backDist + perpS * (bankBend + lateralWing);
  let centerDu = rb.noseAndAlt.y - dirU * backDist + perpU * (bankBend + lateralWing);
  let centerAlt = rb.noseAndAlt.z - t * rb.extra.x + vertCurl;

  let centerCamRel = cylinderCamRelPos(
    centerDs,
    centerDu,
    centerAlt,
    frame.cameraRing.z,
    frame.ring.x,
  );

  let tang = normalize(
    vec3<f32>(-dirS, -dirU, 0.0) +
    vec3<f32>(perpS, perpU, 0.0) * (2.0 * t * bankAmp / max(ribbonLen, 1.0)),
  );
  let toCam = normalize(-centerCamRel + vec3<f32>(0.0, 0.0, 1e-4));
  var sideAxis = cross(tang, toCam);
  let sideLen = length(sideAxis);
  if (sideLen > 1e-4) {
    sideAxis = sideAxis / sideLen;
  } else {
    sideAxis = vec3<f32>(perpS, perpU, 0.0);
  }

  let ribbonHalfW = baseRibbonW * (0.45 + 1.55 * t) * (0.9 + 0.14 * pulseWave);
  let posCamRel = centerCamRel + sideAxis * (acrossSign * ribbonHalfW);

  let dist = length(centerCamRel);
  let nearFade = smoothstep(45.0, 180.0, dist);
  let farFade = 1.0 - smoothstep(5500.0, 7800.0, dist);
  let distFade = nearFade * max(farFade, 0.15);
  let coreBoost = clamp(0.62 + 0.38 * (0.5 + 0.5 * pulseWave), 0.0, 1.0);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(posCamRel, 1.0);
  out.ribbonCoord = fr_vec4(
    fr_f16(t),
    fr_f16(acrossSign),
    fr_f16(clamp(alphaScale * distFade, 0.0, 1.0)),
    fr_f16(ionMix),
  );
  out.waveAttr = fr_vec4(
    fr_f16(pulseWave),
    fr_f16(shimmerWave),
    fr_f16(curlWave),
    fr_f16(coreBoost),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let t = fr_f16(clamp(in.ribbonCoord.x, fr_f16(0.0), fr_f16(1.0)));
  let across = in.ribbonCoord.y;
  let alphaWeight = fr_f16(clamp(in.ribbonCoord.z, fr_f16(0.0), fr_f16(1.0)));
  let ionMix = fr_f16(clamp(in.ribbonCoord.w, fr_f16(0.0), fr_f16(1.0)));

  let pulseWave = in.waveAttr.x;
  let shimmerWave = in.waveAttr.y;
  let coreBoost = in.waveAttr.w;

  // Bounded algebraic core filament profile across the ribbon (algebraic smoothstep only).
  let r = abs(across);
  let outerSoft = fr_f16(1.0) - smoothstep(fr_f16(0.05), fr_f16(1.0), r);
  let hotCore = fr_f16(1.0) - smoothstep(fr_f16(0.0), fr_f16(0.42), r);
  let crossProfile = outerSoft * (fr_f16(0.38) + fr_f16(0.62) * outerSoft) + hotCore * fr_f16(0.45);
  if (crossProfile <= fr_f16(0.004)) {
    discard;
  }

  let headRamp = smoothstep(fr_f16(0.0), fr_f16(0.05), t);
  let tailFade = fr_f16(1.0) - smoothstep(fr_f16(0.14), fr_f16(1.0), t);
  let alongEnv = headRamp * tailFade * (fr_f16(0.32) + fr_f16(0.68) * tailFade);
  if (alongEnv <= fr_f16(0.004)) {
    discard;
  }

  let pulseGain = fr_f16(0.76) + fr_f16(0.24) * (fr_f16(0.5) + fr_f16(0.3) * pulseWave + fr_f16(0.2) * shimmerWave);
  let maxAlpha = fr_f16(fr.params.y);
  let alpha = min(alphaWeight * crossProfile * alongEnv * pulseGain * fr_f16(0.68), maxAlpha);
  if (alpha <= fr_f16(0.003)) {
    discard;
  }

  let cyan = fr.cyanTint.rgb;
  let amber = fr.amberTint.rgb;
  let twilightW = fr.params.z;
  let sunGain = fr.params.w;

  let baseIon = mix(cyan, amber, f32(ionMix));
  let dayNightIon = mix(fr.nightTint.rgb, baseIon, 0.45 + 0.55 * sunGain);
  let twilightWarmth = mix(dayNightIon, amber * 1.08, twilightW * 0.35);
  let hotCenterTint = mix(twilightWarmth, vec3<f32>(0.96, 0.99, 1.04), f32(hotCore) * 0.45 * f32(coreBoost));

  let glow = clamp(f32(fr.cyanTint.w) * (0.72 + 0.42 * f32(hotCore)), 0.0, 1.55);
  return vec4<f32>(hotCenterTint * glow * f32(alpha), f32(alpha));
}
