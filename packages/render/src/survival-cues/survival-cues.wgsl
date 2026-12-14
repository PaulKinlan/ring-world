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

const INNER_BOX: f32 = 0.45;
const BORDER_VERTS = array<vec2<f32>, 24>(
  // Bottom strip: x in [-1, 1], y in [-1, -INNER_BOX]
  vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, -INNER_BOX),
  vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -INNER_BOX), vec2<f32>(-1.0, -INNER_BOX),
  // Top strip: x in [-1, 1], y in [INNER_BOX, 1]
  vec2<f32>(-1.0, INNER_BOX), vec2<f32>(1.0, INNER_BOX), vec2<f32>(1.0, 1.0),
  vec2<f32>(-1.0, INNER_BOX), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0),
  // Left strip: x in [-1, -INNER_BOX], y in [-INNER_BOX, INNER_BOX]
  vec2<f32>(-1.0, -INNER_BOX), vec2<f32>(-INNER_BOX, -INNER_BOX), vec2<f32>(-INNER_BOX, INNER_BOX),
  vec2<f32>(-1.0, -INNER_BOX), vec2<f32>(-INNER_BOX, INNER_BOX), vec2<f32>(-1.0, INNER_BOX),
  // Right strip: x in [INNER_BOX, 1], y in [-INNER_BOX, INNER_BOX]
  vec2<f32>(INNER_BOX, -INNER_BOX), vec2<f32>(1.0, -INNER_BOX), vec2<f32>(1.0, INNER_BOX),
  vec2<f32>(INNER_BOX, -INNER_BOX), vec2<f32>(1.0, INNER_BOX), vec2<f32>(INNER_BOX, INNER_BOX),
);

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = BORDER_VERTS[min(i, 23u)];
  var out: VOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.ndc = p;
  return out;
}

fn scValueNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let px = fract(vec4<f32>(i.x, i.x + 1.0, i.x, i.x + 1.0) * 0.1031);
  let py = fract(vec4<f32>(i.y, i.y, i.y + 1.0, i.y + 1.0) * 0.1031);
  let d = px * (py + 33.33) + py * (px + 33.33) + px * (px + 33.33);
  let h = fract((px + py + 2.0 * d) * (px + d));
  return mix(mix(h.x, h.y, u.x), mix(h.z, h.w, u.x), u.y);
}

fn scEvalPreMult(ndc: vec2<f32>, srgbOut: bool) -> vec4<f32> {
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
  let radSq = dot(clampedNdc, clampedNdc) * 0.72;
  let boxEdge = max(absNdc.x, absNdc.y);
  let rim = boxEdge * 0.68 + min(1.3, radSq) * 0.32;
  if (rim <= 0.40) {
    return vec4<f32>(0.0);
  }

  var premul = vec3<f32>(0.0);
  var totalAlpha: f32 = 0.0;

  if (thirst > 0.0005) {
    let start = 0.88 - thirst * 0.44;
    let band = smoothstep(start, 1.06, rim);
    let ta = min(0.72, band * (0.24 + thirst * 0.48));
    let tColor = select(vec3<f32>(0.18, 0.085, 0.018), vec3<f32>(0.46, 0.32, 0.14), srgbOut);
    premul = tColor * ta;
    totalAlpha = ta;
  }

  if (air > 0.0005) {
    // Low-frequency smooth breath pulse (~0.35 Hz << 3 Hz WCAG flash limit).
    let breath = select(0.04 * sin(animTime * 2.2) * air, 0.0, reducedMotion);
    let start = 0.88 - air * 0.44 + breath;
    let band = smoothstep(start, 1.04, rim);
    let aa = min(0.78, band * (0.26 + air * 0.52));
    let aColor = select(vec3<f32>(0.02, 0.045, 0.11), vec3<f32>(0.14, 0.23, 0.37), srgbOut);
    let invAa = 1.0 - aa;
    premul = premul * invAa + aColor * aa;
    totalAlpha = totalAlpha * invAa + aa;
  }

  if (cold > 0.0005 && rim > 0.45) {
    let shimmer = select(sin(animTime * 1.1) * 0.015, 0.0, reducedMotion);
    let fp = vec2<f32>(clampedNdc.x * aspect * 11.0, clampedNdc.y * 11.0);
    let n0 = scValueNoise(fp);
    // Cheap crystalline facet modulation avoids a 2nd multi-corner noise lookup on laptop.
    let facet = abs(fract(fp.x * 1.35 + fp.y * 0.85) - 0.5) + abs(fract(fp.x * 0.85 - fp.y * 1.35) - 0.5);
    var n = 0.72 * n0 + 0.28 * clamp(facet, 0.0, 1.0);
    if (heroMode) {
      let fineFacet = abs(fract(fp.x * 2.7 - fp.y * 1.9) - 0.5) + abs(fract(fp.x * 1.9 + fp.y * 2.7) - 0.5);
      n = clamp(0.82 * n + 0.18 * fineFacet, 0.0, 1.0);
    }
    let reach = 1.02 - cold * 0.54 + shimmer;
    let frostBand = smoothstep(reach - 0.14, reach + 0.16, rim + (n - 0.5) * 0.22);
    let edgeWeight = smoothstep(0.45, 1.05, rim);
    let fa = min(0.74, frostBand * edgeWeight * (0.28 + cold * 0.54));
    let crest = smoothstep(0.35, 0.92, n);
    let shadowEdge = smoothstep(0.84, 1.06, rim) * (1.0 - crest) * 0.22;
    let frostLinear = vec3<f32>(0.56 + 0.28 * crest, 0.74 + 0.20 * crest, 0.90 + 0.10 * crest) * (1.0 - shadowEdge) +
      vec3<f32>(0.10, 0.18, 0.30) * shadowEdge;
    let frostSrgb = vec3<f32>(0.77 + 0.16 * crest, 0.87 + 0.10 * crest, 0.95 + 0.05 * crest) * (1.0 - shadowEdge) +
      vec3<f32>(0.35, 0.46, 0.58) * shadowEdge;
    let fColor = select(frostLinear, frostSrgb, srgbOut);
    let invFa = 1.0 - fa;
    premul = premul * invFa + fColor * fa;
    totalAlpha = totalAlpha * invFa + fa;
  }

  let clampedAlpha = clamp(totalAlpha, 0.0, 0.92);
  return vec4<f32>(clamp(premul, vec3<f32>(0.0), vec3<f32>(clampedAlpha)), clampedAlpha);
}

@fragment
fn fsLinearTarget(in: VOut) -> @location(0) vec4<f32> {
  return scEvalPreMult(in.ndc, false);
}

@fragment
fn fsSrgbEncode(in: VOut) -> @location(0) vec4<f32> {
  return scEvalPreMult(in.ndc, true);
}
