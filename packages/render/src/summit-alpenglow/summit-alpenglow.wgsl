// High-Peak Sunset & Sunrise Rose-Coral Alpenglow Atmospheric Halo (`?flags=summit-alpenglow`,
// order 384 = PASS_ORDER.clouds + 74).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw (`draw(6, visible)`), WCAG-calm additive blending (`one`, `one`),
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, exact `cylinderCamRelPos`,
// left-handed Arcward camera-facing billboard basis, zero power calls, zero fragment derivatives,
// strict `smoothstep(lo < hi)`, HDR cap (`<= 0.28`), and exact 0-px `reducedMotion` freeze.

struct SummitAlpenglowUniforms {
  // x: animTimeS (strictly 0 under reducedMotion), y: hdrCap (<= 0.28), z: strength, w: deepTwilight01
  params: vec4<f32>,
  // xyz: unit sun direction, w: sunElevRad
  sunDir: vec4<f32>,
  // rgb: warm sunlit rose-coral crest tint, w: reserved
  coralColor: vec4<f32>,
  // rgb: deeper blue-hour magenta-crimson twilight veil tint, w: reserved
  crimsonColor: vec4<f32>,
};

struct SummitAlpenglowInstance {
  // x: ds, y: du, z: summitH (>= 340 m), w: halfHeightM
  anchorAndElev: vec4<f32>,
  // x: halfWidthM, y: prominence01, z: phase01, w: distFade
  shapeAndGlow: vec4<f32>,
  // x: crimsonBias, yzw: reserved
  tintMeta: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: u (0..1), y: v (0 = top crest -> 1 = lower shoulder)
  @location(0) uvCoord: vec2<saf16>,
  // x: glowScale * 0.58, y: crimsonMix, z: phase01, w: sunSideBias (-1..1)
  @location(1) @interpolate(flat, either) summitMeta: savec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sa: SummitAlpenglowUniforms;
@group(0) @binding(2) var<storage, read> summits: array<SummitAlpenglowInstance>;

const SA_TAU: f32 = 6.28318530718;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let s = summits[iid];
  var u = 0.0;
  var v = 0.0;
  if (vid == 1u) {
    u = 0.0;
    v = 1.0;
  } else if (vid == 2u) {
    u = 1.0;
    v = 0.0;
  } else if (vid == 3u) {
    u = 1.0;
    v = 0.0;
  } else if (vid == 4u) {
    u = 0.0;
    v = 1.0;
  } else if (vid == 5u) {
    u = 1.0;
    v = 1.0;
  }

  let dsBase = s.anchorAndElev.x;
  let duBase = s.anchorAndElev.y;
  let summitH = s.anchorAndElev.z;
  let halfH = s.anchorAndElev.w;
  let halfW = s.shapeAndGlow.x;
  let prom01 = s.shapeAndGlow.y;
  let phase01 = s.shapeAndGlow.z;
  let distFade = s.shapeAndGlow.w;

  // Left-handed Arcward horizontal camera-facing billboard basis perpendicular to camera ray.
  let horizLen = max(length(vec2<f32>(dsBase, duBase)), 1.0);
  let rightS = -duBase / horizLen;
  let rightU = dsBase / horizLen;

  // Slight horizontal broadening toward the summit's lower shoulders.
  let widthScale = mix(0.92, 1.18, v);
  let across = (u - 0.5) * 2.0 * halfW * widthScale;
  let ds = dsBase + rightS * across;
  let du = duBase + rightU * across;

  // Center the luminous halo slightly above the summit crest so alpenglow crowns the peak.
  let altM = summitH + (0.68 - v) * 1.45 * halfH;
  let camRel = cylinderCamRelPos(ds, du, altM, frame.cameraRing.z, frame.ring.x);

  // Project horizontal sun direction onto billboard right axis so sunlit flank glows warmest.
  let sunSideBias = clamp(sa.sunDir.x * rightS + sa.sunDir.y * rightU, -1.0, 1.0);
  let glowScale = sa.params.z * distFade * (0.55 + 0.45 * prom01);
  if (!(glowScale > 0.002) || !(glowScale <= 1e20)) {
    var emptyOut: VOut;
    emptyOut.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    emptyOut.uvCoord = vec2<saf16>(saf16(0.0));
    emptyOut.summitMeta = savec4(saf16(0.0));
    return emptyOut;
  }
  let safeGlow = min(glowScale, 4.0);
  let safeCrimson = select(0.5, clamp(s.tintMeta.x * 0.55 + sa.params.w * 0.55, 0.0, 1.0), s.tintMeta.x >= -1e6 && s.tintMeta.x <= 1e6);
  let safePhase = select(0.0, clamp(phase01, 0.0, 1.0), phase01 >= 0.0 && phase01 <= 1.0);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvCoord = vec2<saf16>(saf16(u), saf16(v));
  out.summitMeta = savec4(
    saf16(safeGlow * 0.58),
    saf16(safeCrimson),
    saf16(safePhase),
    saf16(sunSideBias),
  );
  return out;
}

// Metal-3 fast-math-safe ordered-comparison f32 hue-preserving HDR cap (no self-equality).
fn clampSummitAlpenglowHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.28, min(maxHdr, 4.0), maxHdr > 0.0 && maxHdr <= 1e20);
  let r = select(select(0.0, safeCap, rgb.r > 1e20), rgb.r, rgb.r >= 0.0 && rgb.r <= 1e20);
  let g = select(select(0.0, safeCap, rgb.g > 1e20), rgb.g, rgb.g >= 0.0 && rgb.g <= 1e20);
  let b = select(select(0.0, safeCap, rgb.b > 1e20), rgb.b, rgb.b >= 0.0 && rgb.b <= 1e20);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, safeCap / max(peak, 1e-6), peak > safeCap);
  return clean * scale;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvCoord.x);
  let v = f32(in.uvCoord.y);
  let scaleGlow = f32(in.summitMeta.x);
  let crimsonMix = f32(in.summitMeta.y);
  let phase01 = f32(in.summitMeta.z);
  let sunSideBias = f32(in.summitMeta.w);

  // Folded symmetric edge mask preserving exact 4-corner smoothstep fade without discard.
  let edgeMask = smoothstep(0.0, 0.24, min(u, 1.0 - u)) * smoothstep(0.0, 0.22, min(v, 1.0 - v));

  // Soft elliptical alpenglow veil biased subtly toward the sunlit ridge flank.
  let dx = (u - (0.5 + sunSideBias * 0.12)) * 2.1;
  let dy = (v - 0.52) * 2.3;
  let r2 = dx * dx + dy * dy;
  let crestCore = 1.0 / (1.0 + 2.4 * r2 + 1.8 * r2 * r2);

  // Serene twilight atmospheric veil shimmer (0 motion when animTimeS == 0 under reducedMotion).
  let animT = select(0.0, sa.params.x, sa.params.x >= -1e6 && sa.params.x <= 1e6);
  let cyc = vec2<f32>(
    u * 3.2 + phase01 - animT * (0.22 / SA_TAU) + v * (2.4 / SA_TAU),
    u * 5.4 - phase01 * 1.4 + animT * (0.16 / SA_TAU) - v * (3.1 / SA_TAU),
  );
  let sTri = vec2<saf16>(4.0 * abs(fract(cyc - 0.25) - 0.5) - 1.0);
  let sTri2 = sTri * sTri;
  let sPoly = sTri * (saf16(1.5706268) + sTri2 * (saf16(-0.6432292) + sTri2 * saf16(0.0725924)));
  let veilMod = 0.86 + f32(saf16(0.084) * sPoly.x + saf16(0.056) * sPoly.y);

  // Blend warm rose-coral upper crown with deeper crimson-rose twilight aura.
  let flankWarmth = 0.5 + (u - 0.5) * sunSideBias * 0.9;
  let crownMix = clamp(crimsonMix * (0.65 + 0.35 * v) - 0.22 * flankWarmth, 0.0, 1.0);
  let coral = vec3<f32>(
    select(1.0, min(sa.coralColor.r, 4.0), sa.coralColor.r >= 0.0 && sa.coralColor.r <= 1e20),
    select(0.46, min(sa.coralColor.g, 4.0), sa.coralColor.g >= 0.0 && sa.coralColor.g <= 1e20),
    select(0.44, min(sa.coralColor.b, 4.0), sa.coralColor.b >= 0.0 && sa.coralColor.b <= 1e20),
  );
  let crimson = vec3<f32>(
    select(0.94, min(sa.crimsonColor.r, 4.0), sa.crimsonColor.r >= 0.0 && sa.crimsonColor.r <= 1e20),
    select(0.28, min(sa.crimsonColor.g, 4.0), sa.crimsonColor.g >= 0.0 && sa.crimsonColor.g <= 1e20),
    select(0.50, min(sa.crimsonColor.b, 4.0), sa.crimsonColor.b >= 0.0 && sa.crimsonColor.b <= 1e20),
  );
  let tint = mix(coral, crimson, crownMix);

  let rawRgb = tint * (crestCore * veilMod * edgeMask * scaleGlow);
  let clamped = clampSummitAlpenglowHdr(rawRgb, sa.params.y);

  let keep = max(clamped.r, max(clamped.g, clamped.b)) > 0.0015 && edgeMask > 0.003;
  return vec4<f32>(select(vec3<f32>(0.0), clamped, keep), 0.0);
}
