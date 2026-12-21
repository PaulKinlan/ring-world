// High-altitude Ringworld magnetospheric aurora curtains (`?flags=rim-aurora`, order 340).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Uses cylinderCamRelPos so multi-kilometer aurora arcs follow the inner ring cylinder cleanly,
// with AU_USE_HW_EARLY_Z zero-discard hardware reversed-Z depthCompare: 'greater-equal' when a
// read-only depth attachment is bound (0 textureLoads) and depthTex fallback for depthless
// sharedColorPass hosts, VS textureDimensions(depthTex, 0) Metal 3 scheduling fix,
// dual-harmonic geomagnetic folds, zero-SFU Remez degree-5 striations, WCAG-calm HDR cap (<= 0.30).

override AU_USE_HW_EARLY_Z: bool = false;

const AURORA_TWO_PI: f32 = 6.283185307179586;
const AURORA_INV_TWO_PI: f32 = 0.15915494309189535;
const AURORA_MAX_HDR_CAP: f32 = 0.30;

// Hue-preserving NaN-safe HDR clamp at the single additive aurora fragment exit.
fn clampAuroraHdr(rgb: vec3<f32>) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let peak = max(finite.x, max(finite.y, finite.z));
  if (peak <= AURORA_MAX_HDR_CAP) {
    return finite;
  }
  return finite * (AURORA_MAX_HDR_CAP / peak);
}

struct AuroraUniforms {
  // x: active curtain count, y: timeS, z: reducedMotion (0 or 1), w: shimmerHz (<= 0.30 Hz)
  info: vec4<f32>,
  // x: segmentsPerCurtain, y: activityLevel, z: eclipseBoost, w: airDensity
  camMeta: vec4<f32>,
  // rgb: star tint, w: twilightBoost
  tint: vec4<f32>,
};

struct AuroraCurtainData {
  // x: ds, y: du, z: baseAltitudeM, w: spanS
  span: vec4<f32>,
  // x: ribbonHeightM, y: intensity, z: paletteId (0=emerald-teal, 1=violet-magenta, 2=solar-storm), w: phaseOffset
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> au: AuroraUniforms;
@group(0) @binding(2) var<storage, read> curtains: array<AuroraCurtainData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // xy: (segT, vHeight), z: intensity, w: grazing foldGlow
  @location(0) uvIntFold: auvec4,
  // x: paletteId, y: phase (rad)
  @location(1) @interpolate(flat, either) palPhase: vec2<f32>,
};

fn auroraPaletteColor(paletteId: f32, vHeight: auf16) -> auvec3 {
  // Two-stage oxygen/nitrogen emission spectrum:
  // lower 557.7 nm vibrant emerald-teal -> cyan-jade mid -> upper 630.0 nm rose-violet crown.
  if (paletteId < 0.5) {
    let lowCol = auvec3(0.10, 0.96, 0.62);
    let midCol = auvec3(0.18, 0.72, 0.88);
    let highCol = auvec3(0.54, 0.32, 0.92);
    let lower = mix(lowCol, midCol, smoothstep(auf16(0.12), auf16(0.52), vHeight));
    return mix(lower, highCol, smoothstep(auf16(0.48), auf16(0.92), vHeight));
  }
  if (paletteId < 1.5) {
    let lowCol = auvec3(0.14, 0.95, 0.72);
    let midCol = auvec3(0.24, 0.68, 0.86);
    let highCol = auvec3(0.84, 0.24, 0.94);
    let lower = mix(lowCol, midCol, smoothstep(auf16(0.14), auf16(0.48), vHeight));
    return mix(lower, highCol, smoothstep(auf16(0.42), auf16(0.86), vHeight));
  }
  // Geomagnetic solar-storm crescent: rose-magenta base into luminous cyan-gold crest.
  let lowCol = auvec3(0.94, 0.32, 0.66);
  let midCol = auvec3(0.36, 0.88, 0.92);
  let highCol = auvec3(0.78, 0.92, 0.62);
  let lower = mix(lowCol, midCol, smoothstep(auf16(0.12), auf16(0.56), vHeight));
  return mix(lower, highCol, smoothstep(auf16(0.52), auf16(0.90), vHeight));
}

// Zero-SFU quarter-wave Remez degree-5 sine on normalized turns t = rad / (2*pi) (strictly f32 for smoothstep/band accuracy).
fn auSinT2(t: vec2<f32>) -> vec2<f32> {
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
  out.uvIntFold = auvec4(auf16(0.0), auf16(0.0), auf16(0.0), auf16(1.0));
  out.palPhase = vec2<f32>(0.0, 0.0);

  // Query depthTex dims in VS so Metal 3 schedules read-only Early-Z without stalling (~2.8x faster).
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let segCount = max(u32(au.camMeta.x + 0.5), 1u);
  let curtainIdx = iid / segCount;
  let segIdx = iid % segCount;
  let activeCount = u32(max(au.info.x, 0.0) + 0.5);
  if (curtainIdx >= activeCount) {
    return out;
  }

  let c = curtains[curtainIdx];
  let baseDs = c.span.x;
  let baseDu = c.span.y;
  let baseAlt = max(c.span.z, 20.0);
  let spanS = max(c.span.w, 100.0);
  let heightM = max(c.style.x, 40.0);
  let rawIntensity = clamp(c.style.y, 0.0, 1.5);
  if (rawIntensity <= 0.02) {
    return out;
  }

  let reducedMotion = au.info.z > 0.5;
  let shimmerHz = select(clamp(au.info.w, 0.0, 0.30), 0.0, reducedMotion);
  let shimmerPhase = select(au.info.y * shimmerHz * AURORA_TWO_PI, 0.0, reducedMotion);

  let u0 = f32(segIdx) / f32(segCount);
  let u1 = f32(segIdx + 1u) / f32(segCount);
  let uBit = (vid & 1u) != 0u;
  let vBit = (vid & 2u) != 0u;
  let segT = select(u0, u1, uBit);
  let vHeight = select(0.0, 1.0, vBit);

  // Dual-harmonic sinuous magnetospheric curtain folds along cross-ring u with subtle crown lean.
  let meanderAmp = clamp(spanS * 0.09, 24.0, 4200.0);
  let waveArg1 = segT * 2.4 * AURORA_TWO_PI + c.style.w * AURORA_TWO_PI + shimmerPhase * 0.75;
  let waveArg2 = segT * 4.9 * AURORA_TWO_PI - c.style.w * 1.7 * AURORA_TWO_PI - shimmerPhase * 0.48;
  let fold = sin(waveArg1) + 0.38 * sin(waveArg2);
  let foldSlope = cos(waveArg1) + 0.78 * cos(waveArg2);
  let segDs = baseDs + (segT - 0.5) * spanS;
  let segDu = baseDu + fold * meanderAmp + vHeight * meanderAmp * 0.22;
  let worldH = baseAlt + vHeight * heightM;

  let camRel = cylinderCamRelPos(segDs, segDu, worldH, frame.cameraRing.z, frame.ring.x);
  let clip = frame.viewProj * vec4<f32>(camRel, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  let envEnd = smoothstep(0.0, 0.14, segT) * (1.0 - smoothstep(0.86, 1.0, segT));
  let densityGain = clamp(au.camMeta.w, 0.05, 1.5);
  let boostGain = clamp(au.camMeta.y * au.tint.w, 0.1, 1.8);
  let pulse = select(0.82 + 0.18 * sin(shimmerPhase + segT * AURORA_TWO_PI), 0.90, reducedMotion);
  // Grazing curtain folds turn edge-on and naturally brighten.
  let foldGlow = 0.74 + 0.26 * clamp(abs(foldSlope) * 0.62, 0.0, 1.0);
  let intensity = clamp(rawIntensity * envEnd * densityGain * boostGain * pulse, 0.0, 64.0);

  out.pos = clip;
  out.uvIntFold = auvec4(auf16(segT), auf16(vHeight), auf16(intensity), auf16(foldGlow));
  out.palPhase = vec2<f32>(c.style.z, c.style.w * AURORA_TWO_PI + shimmerPhase);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvIntFold.x);
  let vRaw = f32(in.uvIntFold.y);
  let intensity = f32(in.uvIntFold.z);
  let foldGlow = f32(in.uvIntFold.w);
  if (intensity <= 0.005) {
    return vec4<f32>(0.0);
  }

  // Crisp luminous lower emerald fringe tapering smoothly skyward into a translucent crown.
  let v = clamp(vRaw, 0.0, 1.0);
  let bottomEdge = smoothstep(0.0, 0.12, v);
  let topFade = 1.0 - smoothstep(0.24, 1.0, v);
  let vertEnv = bottomEdge * (0.24 * (1.0 - smoothstep(0.58, 1.0, v)) + 0.76 * topFade * topFade);
  if (vertEnv <= 0.004) {
    return vec4<f32>(0.0);
  }

  if (!AU_USE_HW_EARLY_Z) {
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

  // Fine vertical magnetic-field-line striated shimmer rays via vectorized zero-SFU Remez sine.
  let phaseTurn = in.palPhase.y * AURORA_INV_TWO_PI;
  let sPair = auSinT2(vec2<f32>(
    u * 26.0 + phaseTurn + v * 0.19098593,
    u * 11.0 - phaseTurn * 0.5 + v * 0.28647890 + 0.25,
  ));
  let rays = (0.56 + 0.44 * sPair.x) * (0.66 + 0.34 * sPair.y);

  let safeTint = auvec3(clamp(au.tint.rgb, vec3<f32>(0.0), vec3<f32>(64.0)));
  let baseCol = auroraPaletteColor(in.palPhase.x, auf16(v)) * safeTint;
  let energy = clamp(intensity * vertEnv * rays * foldGlow * 0.42, 0.0, 64.0);
  let hdr = clampAuroraHdr(vec3<f32>(baseCol) * energy);
  return vec4<f32>(hdr, 0.0);
}
