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
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var out: VOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.ndc = p;
  return out;
}

fn scHash21(p: vec2<f32>) -> f32 {
  let h = sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453123;
  return fract(h);
}

fn scValueNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = scHash21(i);
  let b = scHash21(i + vec2<f32>(1.0, 0.0));
  let c = scHash21(i + vec2<f32>(0.0, 1.0));
  let d = scHash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn scSrgbEncode(c: vec3<f32>) -> vec3<f32> {
  let safe = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  let lo = safe * 12.92;
  let hi = 1.055 * pow(max(safe, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - 0.055;
  return select(hi, lo, safe <= vec3<f32>(0.0031308));
}

fn scEvalPreMult(ndc: vec2<f32>) -> vec4<f32> {
  if (sc.flags.y < 0.5) {
    return vec4<f32>(0.0);
  }
  let cold = clamp(sc.cues.x, 0.0, 1.0);
  let thirst = clamp(sc.cues.y, 0.0, 1.0);
  let air = clamp(sc.cues.z, 0.0, 1.0);
  if (cold <= 0.0005 && thirst <= 0.0005 && air <= 0.0005) {
    return vec4<f32>(0.0);
  }

  let reducedMotion = sc.flags.x >= 0.5;
  let aspect = clamp(sc.flags.z, 0.25, 4.0);
  let heroMode = sc.flags.w >= 0.5;
  let animTime = select(max(sc.cues.w, 0.0), 0.0, reducedMotion);

  let clampedNdc = clamp(ndc, vec2<f32>(-1.0), vec2<f32>(1.0));
  let absNdc = abs(clampedNdc);
  let radial = length(clampedNdc * 0.92);
  let boxEdge = max(absNdc.x, absNdc.y);
  let rim = boxEdge * 0.62 + min(1.3, radial) * 0.38;

  var frostAlpha: f32 = 0.0;
  var frostRgb = vec3<f32>(0.0);
  if (cold > 0.0005) {
    let shimmer = select(sin(animTime * 1.1) * 0.015, 0.0, reducedMotion);
    let fp = vec2<f32>(clampedNdc.x * aspect * 7.5, clampedNdc.y * 7.5);
    var n =
      0.62 * scValueNoise(fp) +
      0.38 * scValueNoise(fp * 2.15 + vec2<f32>(3.1, -1.7));
    if (heroMode) {
      n = n * 0.8 + 0.2 * scValueNoise(fp * 4.5 + vec2<f32>(-2.3, 4.1));
    }
    let reach = 1.02 - cold * 0.56 + shimmer;
    let frostBand = smoothstep(reach - 0.14, reach + 0.16, rim + (n - 0.5) * 0.22);
    let edgeWeight = smoothstep(0.45, 1.05, rim);
    frostAlpha = min(0.74, frostBand * edgeWeight * (0.28 + cold * 0.54));
    let crest = smoothstep(0.35, 0.92, n);
    // Slight cool dark backing on extreme corner border ensures visibility even against snow.
    let shadowEdge = smoothstep(0.84, 1.06, rim) * (1.0 - crest) * 0.22;
    frostRgb = vec3<f32>(0.56 + 0.28 * crest, 0.74 + 0.20 * crest, 0.90 + 0.10 * crest) * (1.0 - shadowEdge) +
      vec3<f32>(0.10, 0.18, 0.30) * shadowEdge;
  }

  var thirstAlpha: f32 = 0.0;
  if (thirst > 0.0005) {
    let start = 0.94 - thirst * 0.50;
    let band = smoothstep(start, 1.12, rim);
    thirstAlpha = min(0.60, band * (0.14 + thirst * 0.46));
  }

  var airAlpha: f32 = 0.0;
  if (air > 0.0005) {
    // Low-frequency smooth breath pulse (~0.35 Hz << 3 Hz WCAG flash limit).
    let breath = select(0.05 * sin(animTime * 2.2) * air, 0.0, reducedMotion);
    let start = 0.92 - air * 0.54 + breath;
    let band = smoothstep(start, 1.10, rim);
    airAlpha = min(0.72, band * (0.16 + air * 0.56));
  }

  let vigAlpha = min(0.84, 1.0 - (1.0 - thirstAlpha) * (1.0 - airAlpha));
  let vigDenom = max(thirstAlpha + airAlpha, 1e-5);
  let vigRgb =
    (vec3<f32>(0.14, 0.072, 0.022) * thirstAlpha +
      vec3<f32>(0.025, 0.045, 0.095) * airAlpha) /
    vigDenom;

  let totalAlpha = clamp(1.0 - (1.0 - vigAlpha) * (1.0 - frostAlpha), 0.0, 0.92);
  let premulLinear =
    vigRgb * vigAlpha * (1.0 - frostAlpha) + frostRgb * frostAlpha;
  let safeAlpha = max(totalAlpha, 1e-5);
  let straightLinear = clamp(premulLinear / safeAlpha, vec3<f32>(0.0), vec3<f32>(1.0));
  return vec4<f32>(straightLinear, totalAlpha);
}

@fragment
fn fsLinearTarget(in: VOut) -> @location(0) vec4<f32> {
  let straight = scEvalPreMult(in.ndc);
  return vec4<f32>(straight.rgb * straight.a, straight.a);
}

@fragment
fn fsSrgbEncode(in: VOut) -> @location(0) vec4<f32> {
  let straight = scEvalPreMult(in.ndc);
  let encoded = scSrgbEncode(straight.rgb);
  return vec4<f32>(encoded * straight.a, straight.a);
}
