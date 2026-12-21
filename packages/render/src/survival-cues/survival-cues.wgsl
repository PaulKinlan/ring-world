// Screen-space body cues for survival mode (design 75 §4 & design 30 accessibility):
// - Cold: crystalline frost creeping inward from screen borders & corners
// - Thirst: warm dry ochre-amber outer vignette
// - Air: cool hypoxia edge vignette with gentle <= 0.35 Hz pulse (static under reducedMotion)

@group(0) @binding(0) var<uniform> frame: FrameUniforms;

struct SurvivalCuesUniforms {
  // x: cold 0..1, y: thirst 0..1, z: air 0..1, w: animTimeS (0 when reducedMotion is active)
  cues: vec4<f32>,
  // x: reducedMotion (0|1), y: enabled (0|1), z: aspect (w/h), w: heroMode (0=laptop | 1=hero)
  flags: vec4<f32>,
};

@group(0) @binding(1) var<uniform> sc: SurvivalCuesUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
  // x: thirstStart, y: airStart, z: coldReachMin, w: minRim
  @location(1) @interpolate(flat, either) starts: vec4<f32>,
};

const BORDER_UNIT_VERTS = array<vec2<f32>, 24>(
  // Inner edges use +/-0.5 sentinel replaced by conservative +/-innerCut in vertex shader.
  // Bottom strip
  vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, -0.5),
  vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -0.5), vec2<f32>(-1.0, -0.5),
  // Top strip
  vec2<f32>(-1.0, 0.5), vec2<f32>(1.0, 0.5), vec2<f32>(1.0, 1.0),
  vec2<f32>(-1.0, 0.5), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0),
  // Left strip
  vec2<f32>(-1.0, -0.5), vec2<f32>(-0.5, -0.5), vec2<f32>(-0.5, 0.5),
  vec2<f32>(-1.0, -0.5), vec2<f32>(-0.5, 0.5), vec2<f32>(-1.0, 0.5),
  // Right strip
  vec2<f32>(0.5, -0.5), vec2<f32>(1.0, -0.5), vec2<f32>(1.0, 0.5),
  vec2<f32>(0.5, -0.5), vec2<f32>(1.0, 0.5), vec2<f32>(0.5, 0.5),
);

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let cold = clamp(sc.cues.x, 0.0, 1.0);
  let thirst = clamp(sc.cues.y, 0.0, 1.0);
  let air = clamp(sc.cues.z, 0.0, 1.0);
  let isActive = sc.flags.y >= 0.5 && (cold > 0.0005 || thirst > 0.0005 || air > 0.0005);

  let reducedMotion = sc.flags.x >= 0.5;
  let animTime = select(max(sc.cues.w, 0.0), 0.0, reducedMotion);

  let thirstStart = 0.88 - thirst * 0.44;
  // Low-frequency smooth breath pulse (~0.35 Hz << 3 Hz WCAG flash limit).
  let breath = select(0.04 * sin(animTime * 2.2) * air, 0.0, reducedMotion);
  let airStart = 0.88 - air * 0.44 + breath;
  let shimmer = select(sin(animTime * 1.1) * 0.015, 0.0, reducedMotion);
  let coldReachMin = (1.02 - cold * 0.54 + shimmer) - 0.14;

  let tMin = select(2.0, thirstStart, thirst > 0.0005);
  let aMin = select(2.0, airStart, air > 0.0005);
  let cMin = select(2.0, max(0.45, coldReachMin - 0.11), cold > 0.0005);
  let minRim = clamp(min(tMin, min(aMin, cMin)), 0.40, 0.92);

  // Max rim inside [-c, +c]^2 is 0.4608 * c^2 + 0.68 * c at corners (+/-c, +/-c).
  let innerCut = clamp((-0.68 + sqrt(0.4624 + 1.8432 * minRim)) * 1.0850694 - 0.002, 0.45, 0.90);

  let raw = BORDER_UNIT_VERTS[min(i, 23u)];
  let p = select(
    vec2<f32>(0.0),
    vec2<f32>(
      select(raw.x, sign(raw.x) * innerCut, abs(raw.x) < 0.75),
      select(raw.y, sign(raw.y) * innerCut, abs(raw.y) < 0.75),
    ),
    isActive,
  );

  var out: VOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.ndc = p;
  out.starts = vec4<f32>(thirstStart, airStart, coldReachMin, minRim);
  return out;
}

fn scValueNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let qx = fract(vec2<f32>(i.x, i.x + 1.0) * 0.3183099) + 0.1;
  let qy = fract(vec2<f32>(i.y, i.y + 1.0) * 0.3678794) + 0.1;
  let px = qx.xyxy;
  let py = qy.xxyy;
  let h = fract(50.0 * (px * py * (px + py)));
  return mix(mix(h.x, h.y, u.x), mix(h.z, h.w, u.x), u.y);
}

fn scEvalPreMult(in: VOut, srgbOut: bool) -> vec4<f32> {
  if (sc.flags.y < 0.5) {
    return vec4<f32>(0.0);
  }
  let cold = clamp(sc.cues.x, 0.0, 1.0);
  let thirst = clamp(sc.cues.y, 0.0, 1.0);
  let air = clamp(sc.cues.z, 0.0, 1.0);
  if (cold <= 0.0005 && thirst <= 0.0005 && air <= 0.0005) {
    return vec4<f32>(0.0);
  }

  let clampedNdc = clamp(in.ndc, vec2<f32>(-1.0), vec2<f32>(1.0));
  let absNdc = abs(clampedNdc);
  let radSq = dot(absNdc, absNdc) * 0.72;
  let rim = max(absNdc.x, absNdc.y) * 0.68 + min(1.3, radSq) * 0.32;
  if (rim <= in.starts.w) {
    return vec4<f32>(0.0);
  }

  var premul = vec3<f32>(0.0);
  var totalAlpha: f32 = 0.0;

  if (thirst > 0.0005) {
    let band = smoothstep(in.starts.x, 1.06, rim);
    let ta = min(0.72, band * (0.24 + thirst * 0.48));
    let tColor = select(vec3<f32>(0.18, 0.085, 0.018), vec3<f32>(0.46, 0.32, 0.14), srgbOut);
    premul = tColor * ta;
    totalAlpha = ta;
  }

  if (air > 0.0005) {
    let band = smoothstep(in.starts.y, 1.04, rim);
    let aa = min(0.78, band * (0.26 + air * 0.52));
    let aColor = select(vec3<f32>(0.02, 0.045, 0.11), vec3<f32>(0.14, 0.23, 0.37), srgbOut);
    let invAa = 1.0 - aa;
    premul = premul * invAa + aColor * aa;
    totalAlpha = totalAlpha * invAa + aa;
  }

  if (cold > 0.0005 && rim > max(0.45, in.starts.z - 0.11)) {
    let fp = clampedNdc * vec2<f32>(clamp(sc.flags.z, 0.25, 4.0) * 11.0, 11.0);
    let n0 = scValueNoise(fp);
    let fw = fp * 1.35 + vec2<f32>(n0 * 0.9, -n0 * 0.7);
    let frot = abs(fract(vec2<f32>(fw.x + fw.y * 0.65, fw.x * 0.65 - fw.y)) - 0.5);
    var n = 0.72 * n0 + 0.28 * (frot.x + frot.y);
    // Hero mode sharpens frost crystal ridges cleanly without a 2nd noise octave or branch divergence.
    n = mix(n, 1.0 - abs(n * 2.0 - 1.0), select(0.0, 0.18, sc.flags.w >= 0.5));
    let ft = clamp((rim + (n - 0.5) * 0.22 - in.starts.z) * 3.3333333, 0.0, 1.0);
    if (ft > 0.0005) {
      let ew = clamp((rim - 0.45) * 1.6666667, 0.0, 1.0);
      let fa = min(0.74, (ft * ft * (3.0 - 2.0 * ft)) * (ew * ew * (3.0 - 2.0 * ew)) * (0.28 + cold * 0.54));
      let crest = clamp((n - 0.35) * 1.754386, 0.0, 1.0);
      let shadowEdge = clamp((rim - 0.84) * 4.5454545, 0.0, 1.0) * (1.0 - crest) * 0.22;
      let frostBright = select(
        vec3<f32>(0.56, 0.74, 0.90) + vec3<f32>(0.28, 0.20, 0.10) * crest,
        vec3<f32>(0.77, 0.87, 0.95) + vec3<f32>(0.16, 0.10, 0.05) * crest,
        srgbOut,
      );
      let frostDark = select(vec3<f32>(0.10, 0.18, 0.30), vec3<f32>(0.35, 0.46, 0.58), srgbOut);
      let fColor = mix(frostBright, frostDark, shadowEdge);
      let invFa = 1.0 - fa;
      premul = premul * invFa + fColor * fa;
      totalAlpha = totalAlpha * invFa + fa;
    }
  }

  let clampedAlpha = min(totalAlpha, 0.92);
  return vec4<f32>(min(premul, vec3<f32>(clampedAlpha)), clampedAlpha);
}

@fragment
fn fsLinearTarget(in: VOut) -> @location(0) vec4<f32> {
  return scEvalPreMult(in, false);
}

@fragment
fn fsSrgbEncode(in: VOut) -> @location(0) vec4<f32> {
  return scEvalPreMult(in, true);
}
