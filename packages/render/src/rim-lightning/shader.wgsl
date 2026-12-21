// Calm atmospheric rimwall storm-front sheet-glow pass (`?flags=rim-lightning`, order 343).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Uses cylinderCamRelPos, RL_USE_HW_EARLY_Z zero-discard reversed-Z depthCompare: 'greater-equal'
// with depthTex fallback for depthless sharedColorPass hosts, VS textureDimensions(depthTex, 0)
// scheduling fix, WCAG 2.3.1 <= 0.22 Hz gentle storm-sheet swell (0 Hz under reducedMotion),
// zero-SFU Remez degree-5 harmonics, and hue-preserving HDR cap (<= 0.28).

override RL_USE_HW_EARLY_Z: bool = false;

const RL_TWO_PI: f32 = 6.283185307179586;
const RL_INV_TWO_PI: f32 = 0.15915494309189535;
const RL_MAX_HDR_CAP: f32 = 0.28;

// Hue-preserving NaN-safe HDR clamp at the single additive fragment exit.
fn clampLightningHdr(rgb: vec3<f32>) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let peak = max(finite.x, max(finite.y, finite.z));
  if (peak <= RL_MAX_HDR_CAP) {
    return finite;
  }
  return finite * (RL_MAX_HDR_CAP / peak);
}

struct LightningUniforms {
  // x: active cell count, y: timeS, z: reducedMotion (0 or 1), w: pulseHz (<= 0.22 Hz)
  info: vec4<f32>,
  // x: segmentsPerCell, y: stormIntensity, z: eclipseBoost, w: airDensity
  stormMeta: vec4<f32>,
  // rgb: star tint, w: twilightBoost
  tint: vec4<f32>,
};

struct LightningCellData {
  // x: ds, y: du, z: baseAltitudeM, w: spanS
  span: vec4<f32>,
  // x: sheetHeightM, y: intensity, z: paletteId (0=ice-violet, 1=cobalt-cyan, 2=amber-anvil), w: phaseOffset
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> rl: LightningUniforms;
@group(0) @binding(2) var<storage, read> cells: array<LightningCellData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // xy: (segT, vHeight), z: intensity, w: sheetPulse
  @location(0) uvIntPulse: rlvec4,
  // x: paletteId, y: phase (turns)
  @location(1) @interpolate(flat, either) palPhase: vec2<f32>,
};

fn lightningPaletteColor(paletteId: f32, vHeight: rlf16) -> rlvec3 {
  if (paletteId < 0.5) {
    // High-altitude anvil ice-violet base into pale ozone-lavender discharge glow.
    let lowCol = rlvec3(0.42, 0.54, 0.98);
    let highCol = rlvec3(0.76, 0.62, 0.96);
    return mix(lowCol, highCol, smoothstep(rlf16(0.15), rlf16(0.85), vHeight));
  }
  if (paletteId < 1.5) {
    // Cool cobalt storm core into crisp cyan cloud-top glow.
    let lowCol = rlvec3(0.26, 0.58, 0.96);
    let highCol = rlvec3(0.46, 0.86, 0.98);
    return mix(lowCol, highCol, smoothstep(rlf16(0.15), rlf16(0.85), vHeight));
  }
  // Dust-sheared warm rimwall anvil glow.
  let lowCol = rlvec3(0.92, 0.58, 0.34);
  let highCol = rlvec3(0.86, 0.72, 0.92);
  return mix(lowCol, highCol, smoothstep(rlf16(0.18), rlf16(0.84), vHeight));
}

// Zero-SFU quarter-wave Remez degree-5 sine on normalized turns t = rad / (2*pi).
fn rlSinT2(t: vec2<f32>) -> vec2<f32> {
  let p = fract(t + 0.5) - 0.5;
  let u = 1.0 - abs(4.0 * abs(p) - 1.0);
  let u2 = u * u;
  let mag = u * (1.5706291 + u2 * (-0.6432292 + u2 * 0.0727068));
  return select(mag, -mag, p < vec2<f32>(0.0));
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uvIntPulse = rlvec4(rlf16(0.0), rlf16(0.0), rlf16(0.0), rlf16(0.7));
  out.palPhase = vec2<f32>(0.0, 0.0);

  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let segCount = max(u32(rl.stormMeta.x + 0.5), 1u);
  let cellIdx = iid / segCount;
  let segIdx = iid % segCount;
  let activeCount = u32(max(rl.info.x, 0.0) + 0.5);
  if (cellIdx >= activeCount) {
    return out;
  }

  let c = cells[cellIdx];
  let baseDs = c.span.x;
  let baseDu = c.span.y;
  let baseAlt = max(c.span.z, 20.0);
  let spanS = max(c.span.w, 100.0);
  let heightM = max(c.style.x, 40.0);
  let rawIntensity = clamp(c.style.y, 0.0, 1.4);
  if (rawIntensity <= 0.02) {
    return out;
  }

  let reducedMotion = rl.info.z > 0.5;
  let pulseHz = select(clamp(rl.info.w, 0.0, 0.22), 0.0, reducedMotion);
  let phaseTurns = rl.info.y * pulseHz + c.style.w;

  let u0 = f32(segIdx) / f32(segCount);
  let u1 = f32(segIdx + 1u) / f32(segCount);
  let uBit = (vid & 1u) != 0u;
  let vBit = (vid & 2u) != 0u;
  let segT = select(u0, u1, uBit);
  let vHeight = select(0.0, 1.0, vBit);

  // Broad storm-cloud sheet arc with gentle lateral anvil bow.
  let bowAmp = clamp(spanS * 0.07, 20.0, 3200.0);
  let bowArg = segT * 1.5 * RL_TWO_PI + c.style.w * RL_TWO_PI;
  let segDs = baseDs + (segT - 0.5) * spanS;
  let segDu = baseDu + sin(bowArg) * bowAmp * (0.6 + 0.4 * vHeight);
  let worldH = baseAlt + vHeight * heightM;

  let camRel = cylinderCamRelPos(segDs, segDu, worldH, frame.cameraRing.z, frame.ring.x);
  let clip = frame.viewProj * vec4<f32>(camRel, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  let envEnd = smoothstep(0.0, 0.16, segT) * (1.0 - smoothstep(0.84, 1.0, segT));
  let densityGain = clamp(rl.stormMeta.w, 0.05, 1.5);
  let stormGain = clamp(rl.stormMeta.y * rl.tint.w, 0.05, 1.8);

  // Smooth, broad <= 0.22 Hz atmospheric sheet swell (zero strobe/flash peaks; steady under reducedMotion).
  let waveTurns = vec2<f32>(phaseTurns, phaseTurns * 0.5 + segT * 0.35);
  let sw = rlSinT2(waveTurns);
  let sheetSwell = select(0.58 + 0.28 * (0.65 * sw.x + 0.35 * sw.y), 0.72, reducedMotion);
  let intensity = clamp(rawIntensity * envEnd * densityGain * stormGain, 0.0, 64.0);

  out.pos = clip;
  out.uvIntPulse = rlvec4(rlf16(segT), rlf16(vHeight), rlf16(intensity), rlf16(sheetSwell));
  out.palPhase = vec2<f32>(c.style.z, phaseTurns);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvIntPulse.x);
  let v = clamp(f32(in.uvIntPulse.y), 0.0, 1.0);
  let intensity = f32(in.uvIntPulse.z);
  let sheetPulse = f32(in.uvIntPulse.w);
  if (intensity <= 0.005) {
    return vec4<f32>(0.0);
  }

  // Soft vertical cloud-deck diffusion peaking through mid-anvil storm layer.
  let lowerFade = smoothstep(0.0, 0.24, v);
  let upperFade = 1.0 - smoothstep(0.45, 1.0, v);
  let vertEnv = lowerFade * upperFade;
  if (vertEnv <= 0.004) {
    return vec4<f32>(0.0);
  }

  if (!RL_USE_HW_EARLY_Z) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      return vec4<f32>(0.0);
    }
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (in.pos.z < sceneDepth) {
      return vec4<f32>(0.0);
    }
  }

  // Broad overlapping sheet-glow cells with soft intra-cloud illumination (zero harsh strobe lines).
  let sPair = rlSinT2(vec2<f32>(
    u * 4.0 + v * 0.35 + in.palPhase.y * 0.25,
    u * 9.0 - v * 0.55 - in.palPhase.y * 0.15 + 0.18,
  ));
  let cloudScatter = (0.64 + 0.36 * sPair.x) * (0.72 + 0.28 * sPair.y);

  let safeTint = rlvec3(clamp(rl.tint.rgb, vec3<f32>(0.0), vec3<f32>(64.0)));
  let baseCol = lightningPaletteColor(in.palPhase.x, rlf16(v)) * safeTint;
  let energy = clamp(intensity * vertEnv * cloudScatter * sheetPulse * 0.44, 0.0, 64.0);
  let hdr = clampLightningHdr(vec3<f32>(baseCol) * energy);
  return vec4<f32>(hdr, 0.0);
}
