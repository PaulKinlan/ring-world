// High-altitude Ringworld magnetospheric aurora curtains (`?flags=rim-aurora`, order 340).
// Prepended with FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts. Uses cylinderCamRelPos
// so multi-kilometer aurora arcs follow the inner ring cylinder cleanly, with reversed-Z depthTex
// occlusion and zero depthStencilAttachment for sharedColorPass coalescing.

const AURORA_TWO_PI: f32 = 6.283185307179586;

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
  @location(0) uv: vec2<f32>,
  @location(1) intensity: f32,
  @location(2) @interpolate(flat) paletteId: f32,
  @location(3) @interpolate(flat) phase: f32,
};

fn auroraPaletteColor(paletteId: f32, vHeight: f32) -> vec3<f32> {
  // Oxygen emission emerald-green at curtain lower edge transitioning into nitrogen violet/magenta aloft.
  if (paletteId < 0.5) {
    let lowCol = vec3<f32>(0.18, 0.98, 0.68);
    let highCol = vec3<f32>(0.24, 0.62, 0.98);
    return mix(lowCol, highCol, smoothstep(0.1, 0.9, vHeight));
  }
  if (paletteId < 1.5) {
    let lowCol = vec3<f32>(0.34, 0.94, 0.82);
    let highCol = vec3<f32>(0.82, 0.30, 0.96);
    return mix(lowCol, highCol, smoothstep(0.15, 0.85, vHeight));
  }
  // Geomagnetic solar-storm crescent: rose-magenta base into luminous cyan-gold crest.
  let lowCol = vec3<f32>(0.96, 0.38, 0.68);
  let highCol = vec3<f32>(0.42, 0.98, 0.92);
  return mix(lowCol, highCol, smoothstep(0.12, 0.88, vHeight));
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.intensity = 0.0;
  out.paletteId = 0.0;
  out.phase = 0.0;

  let segCount = max(u32(au.camMeta.x + 0.5), 1u);
  let curtainIdx = iid / segCount;
  let segIdx = iid % segCount;
  let activeCount = u32(max(au.info.x, 0.0) + 0.5);
  if (curtainIdx >= activeCount) {
    return out;
  }

  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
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

  // Sinuous magnetospheric ribbon meander along cross-ring u.
  let meanderAmp = clamp(spanS * 0.09, 24.0, 4200.0);
  let waveArg = segT * 2.4 * AURORA_TWO_PI + c.style.w * AURORA_TWO_PI + shimmerPhase * 0.75;
  let segDs = baseDs + (segT - 0.5) * spanS;
  let segDu = baseDu + sin(waveArg) * meanderAmp;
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

  out.pos = clip;
  out.uv = vec2<f32>(segT, vHeight);
  out.intensity = rawIntensity * envEnd * densityGain * boostGain * pulse;
  out.paletteId = c.style.z;
  out.phase = c.style.w * AURORA_TWO_PI + shimmerPhase;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (in.intensity <= 0.005) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (in.pos.z < sceneDepth) {
    return vec4<f32>(0.0);
  }

  // Sharp luminous lower aurora fringe tapering gently skyward + fine magnetic curtain striations.
  let v = clamp(in.uv.y, 0.0, 1.0);
  let bottomEdge = smoothstep(0.0, 0.12, v);
  let topFade = (1.0 - smoothstep(0.28, 1.0, v));
  let vertEnv = bottomEdge * topFade * topFade;

  let striation1 = 0.55 + 0.45 * sin(in.uv.x * 26.0 * AURORA_TWO_PI + in.phase);
  let striation2 = 0.65 + 0.35 * cos(in.uv.x * 11.0 * AURORA_TWO_PI - in.phase * 0.5);
  let rays = striation1 * striation2;

  let baseCol = auroraPaletteColor(in.paletteId, v) * au.tint.rgb;
  let alpha = in.intensity * vertEnv * rays * 0.95;
  return vec4<f32>(baseCol * alpha, 0.0);
}
