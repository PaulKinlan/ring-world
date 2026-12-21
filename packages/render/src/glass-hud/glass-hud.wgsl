// Frosted-glass HTML-in-Canvas HUD composite pass (Design 66, #5378).
// Prepended with FRAME_UNIFORMS_WGSL in glass-hud-pass.ts.
// Separate entry points handle linear vs sRGB output targets without pipeline constants (#5074).
// All SDF, corner radius, and screen UV coordinates stay strictly in f32 so Retina
// viewports never suffer f16 pre-rounding edge seams.

const GH_MAX_PANELS: u32 = 8u;
const GH_OUTER_PAD_PX: f32 = 4.0;
const GH_LUMA_WEIGHTS: vec3<f32> = vec3<f32>(0.2126, 0.7152, 0.0722);

struct GlassHudPanel {
  // xy: top-left pixel coords, zw: width, height (px)
  rectPx: vec4<f32>,
  // x: corner radius (px), y: overall opacity (0..1), z: frosted refraction px (0..10), w: rim sheen strength (0..1)
  geom: vec4<f32>,
  // rgb: dark glass tint (linear), w: visor curvature (0..0.35)
  tint: vec4<f32>,
  // x: >0.5 if htmlTex is premultiplied, y: >0.5 if htmlTex requires sRGB->linear decode,
  // z: minimum WCAG scrim alpha (0..0.95), w: accent glow multiplier (0..1)
  mode: vec4<f32>,
};

struct GlassHudUniforms {
  // x: count (0..8), y: target width (px), z: target height (px), w: >0.5 if sceneTex is HDR linear
  header: vec4<f32>,
  // x: reducedMotion (0|1), y: highContrast (0|1), z: sunSheenScale (0..1), w: phase (rad)
  style: vec4<f32>,
  panels: array<GlassHudPanel, 8>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> hud: GlassHudUniforms;
@group(0) @binding(2) var sceneTex: texture_2d<f32>;
@group(0) @binding(3) var htmlTex: texture_2d<f32>;
@group(0) @binding(4) var hudSampler: sampler;

struct GlassVOut {
  @builtin(position) pos: vec4<f32>,
  // Panel UV in [0, 1] inside rectPx (slightly outside in the 4px halo pad)
  @location(0) uv: vec2<f32>,
  // Fullscreen backdrop UV in [0, 1]
  @location(1) screenUv: vec2<f32>,
  // Local pixel position relative to panel center (f32)
  @location(2) localPx: vec2<f32>,
  @location(3) @interpolate(flat, either) slot: u32,
};

fn ghCorner(vid: u32) -> vec2<f32> {
  // Strip order: (0,0), (1,0), (0,1), (1,1)
  return vec2<f32>(select(0.0, 1.0, (vid & 1u) != 0u), select(0.0, 1.0, (vid & 2u) != 0u));
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> GlassVOut {
  var out: GlassVOut;
  let slot = min(iid, GH_MAX_PANELS - 1u);
  let panel = hud.panels[slot];
  let tw = max(hud.header.y, 1.0);
  let th = max(hud.header.z, 1.0);
  let pw = max(panel.rectPx.z, 1.0);
  let ph = max(panel.rectPx.w, 1.0);

  let c = ghCorner(vid);
  // Expand quad by GH_OUTER_PAD_PX on every side for the 1px AA border + outer glow.
  let minPx = panel.rectPx.xy - vec2<f32>(GH_OUTER_PAD_PX);
  let spanPx = vec2<f32>(pw, ph) + vec2<f32>(GH_OUTER_PAD_PX * 2.0);
  let px = minPx + c * spanPx;

  let screenUv = px / vec2<f32>(tw, th);
  let ndc = vec2<f32>(screenUv.x * 2.0 - 1.0, 1.0 - screenUv.y * 2.0);
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = (px - panel.rectPx.xy) / vec2<f32>(pw, ph);
  out.screenUv = screenUv;
  out.localPx = px - (panel.rectPx.xy + vec2<f32>(pw * 0.5, ph * 0.5));
  out.slot = slot;

  if (f32(iid) >= hud.header.x || panel.geom.y <= 0.0) {
    out.pos = vec4<f32>(0.0, 0.0, -2.0, 1.0);
  }
  return out;
}

fn ghSdRoundedBox(p: vec2<f32>, halfExtent: vec2<f32>, radius: f32) -> f32 {
  let r = min(max(radius, 0.0), min(halfExtent.x, halfExtent.y));
  let q = abs(p) - (halfExtent - vec2<f32>(r));
  return length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

fn ghRoundedBoxNormal(p: vec2<f32>, halfExtent: vec2<f32>, radius: f32) -> vec2<f32> {
  let r = min(max(radius, 0.0), min(halfExtent.x, halfExtent.y));
  let inner = halfExtent - vec2<f32>(r);
  let s = sign(p);
  let q = abs(p) - inner;
  let d = vec2<f32>(
    select(q.x, max(q.x, 0.0), q.x > 0.0 || q.y > 0.0),
    select(q.y, max(q.y, 0.0), q.x > 0.0 || q.y > 0.0),
  );
  let len2 = dot(d, d);
  if (len2 > 1e-8) {
    return (d * inverseSqrt(len2)) * s;
  }
  let domX = abs(p.x) / max(halfExtent.x, 1.0) >= abs(p.y) / max(halfExtent.y, 1.0);
  return select(vec2<f32>(0.0, s.y), vec2<f32>(s.x, 0.0), domX);
}

fn ghDecodeSrgb(c: vec3<f32>) -> vec3<f32> {
  let safe = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  let lo = safe / 12.92;
  let hi = pow((safe + 0.055) / 1.055, vec3<f32>(2.4));
  return select(hi, lo, safe <= vec3<f32>(0.04045));
}

fn ghEncodeSrgb(c: vec3<f32>) -> vec3<f32> {
  let safe = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  let lo = safe * 12.92;
  let hi = 1.055 * pow(max(safe, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - 0.055;
  return select(hi, lo, safe <= vec3<f32>(0.0031308));
}

fn ghCompressHdrBackdrop(hdr: vec3<f32>) -> vec3<f32> {
  // Ordered finite clamp for Apple Metal 3 -ffast-math.
  let safe = select(
    select(vec3<f32>(0.0), vec3<f32>(65504.0), hdr > vec3<f32>(65504.0)),
    hdr,
    (hdr >= vec3<f32>(0.0)) & (hdr <= vec3<f32>(65504.0)),
  );
  let rawExp = frame.exposure.x;
  let exposure = select(1.0, min(rawExp, 64.0), rawExp > 1e-5 && rawExp <= 64.0);
  let x = safe * exposure;
  // Lightweight filmic roll-off matching TonemapPass's ACES curve so backdrop brightness aligns.
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn ghSampleFrostedBackdrop(baseUv: vec2<f32>, visorCurvature: f32, blurPx: f32) -> vec3<f32> {
  let invSize = vec2<f32>(1.0 / max(hud.header.y, 1.0), 1.0 / max(hud.header.z, 1.0));
  let isHdr = hud.header.w > 0.5;
  // Optional ultra-subtle visor radial compression (disabled under reduced-motion).
  let centered = baseUv - vec2<f32>(0.5);
  let r2 = dot(centered, centered);
  let uv0 = clamp(baseUv - centered * (visorCurvature * r2 * 0.15), vec2<f32>(0.001), vec2<f32>(0.999));

  let s0Raw = textureSampleLevel(sceneTex, hudSampler, uv0, 0.0).rgb;
  let s0 = select(clamp(s0Raw, vec3<f32>(0.0), vec3<f32>(1.0)), ghCompressHdrBackdrop(s0Raw), isHdr);
  if (blurPx <= 0.15) {
    return s0;
  }

  let rad = vec2<f32>(blurPx) * invSize;
  // 6-tap hexagonal frosted kernel around uv0 (weight 2 at center + 6 outer = 8 total).
  let kCos60: f32 = 0.5;
  let kSin60: f32 = 0.8660254;
  var acc = s0 * 2.0;
  let taps = array<vec2<f32>, 6>(
    vec2<f32>(1.0, 0.0),
    vec2<f32>(kCos60, kSin60),
    vec2<f32>(-kCos60, kSin60),
    vec2<f32>(-1.0, 0.0),
    vec2<f32>(-kCos60, -kSin60),
    vec2<f32>(kCos60, -kSin60),
  );
  for (var i = 0u; i < 6u; i++) {
    let tuv = clamp(uv0 + taps[i] * rad, vec2<f32>(0.001), vec2<f32>(0.999));
    let sampleRgb = textureSampleLevel(sceneTex, hudSampler, tuv, 0.0).rgb;
    let lin = select(clamp(sampleRgb, vec3<f32>(0.0), vec3<f32>(1.0)), ghCompressHdrBackdrop(sampleRgb), isHdr);
    acc += lin;
  }
  return acc * 0.125;
}

fn ghShade(in: GlassVOut) -> vec4<f32> {
  // Always sample htmlTex at mip 0 first in uniform control flow.
  let htmlSample = textureSampleLevel(
    htmlTex,
    hudSampler,
    clamp(in.uv, vec2<f32>(0.0), vec2<f32>(1.0)),
    0.0,
  );
  let panel = hud.panels[in.slot];
  let reducedMotion = hud.style.x > 0.5;
  let highContrast = hud.style.y > 0.5;
  let sunSheenScale = clamp(hud.style.z, 0.0, 1.0);

  let halfExtent = vec2<f32>(max(panel.rectPx.z, 1.0), max(panel.rectPx.w, 1.0)) * 0.5;
  let radius = panel.geom.x;
  let opacity = clamp(panel.geom.y, 0.0, 1.0);
  let blurPx = select(clamp(panel.geom.z, 0.0, 10.0), 0.0, reducedMotion);
  let rimStrength = clamp(panel.geom.w, 0.0, 1.0);
  let visorCurve = select(clamp(panel.tint.w, 0.0, 0.35), 0.0, reducedMotion);

  let dist = ghSdRoundedBox(in.localPx, halfExtent, radius);
  if (dist > GH_OUTER_PAD_PX || opacity <= 0.0) {
    return vec4<f32>(0.0);
  }

  let bodyCov = clamp(0.5 - dist, 0.0, 1.0);
  let outerHalo = exp(-max(dist, 0.0) * 1.15) * clamp(1.0 - dist / GH_OUTER_PAD_PX, 0.0, 1.0);

  // Subtle frosted backdrop + world-light sky fill.
  let backdrop = ghSampleFrostedBackdrop(in.screenUv, visorCurve, blurPx);
  let backdropLuma = clamp(dot(backdrop, GH_LUMA_WEIGHTS), 0.0, 1.0);

  // Adaptive WCAG AA (>= 4.5:1) scrim: raise dark backing alpha automatically over bright snow/clouds/sun.
  // With dark glass base <= 0.018 linear and white/light HUD text >= 0.69 linear (0.85 sRGB),
  // contrast >= 4.5 requires frosted leak (1 - scrimAlpha) * L_bg <= ~0.115.
  let maxBackdropLeak = 0.105;
  let minRequiredScrim = select(0.60, 1.0 - maxBackdropLeak / max(backdropLuma, 0.01), backdropLuma > 0.26);
  let floorScrim = clamp(panel.mode.z, 0.55, 0.96);
  let scrimAlpha = select(
    clamp(max(floorScrim, minRequiredScrim), 0.58, 0.92),
    clamp(max(0.90, minRequiredScrim), 0.90, 0.97),
    highContrast,
  );

  // Sun / arch tint softly grazing the frosted slab & optical border.
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = clamp(max(frame.sunColor.rgb, vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(2.5));
  let normSunCol = sunCol / max(max(sunCol.r, max(sunCol.g, sunCol.b)), 1.0);
  let skyTint = mix(vec3<f32>(0.55, 0.72, 0.95), normSunCol, 0.55 * sunVis);

  let glassBaseTint = max(panel.tint.rgb, vec3<f32>(0.0)) + skyTint * (0.008 * sunSheenScale);
  let interiorGlass = mix(backdrop * 0.72, glassBaseTint, scrimAlpha);

  // Inner 1.5px Fresnel / specular rim aligned softly with frame.sunDir.xy.
  let borderMask = exp(-abs(dist + 0.65) * 1.45) * bodyCov;
  let edgeNormal = ghRoundedBoxNormal(in.localPx, halfExtent, radius);
  let sunDir2 = vec2<f32>(frame.sunDir.x, -frame.sunDir.y);
  let sunLen2 = dot(sunDir2, sunDir2);
  let sun2Unit = select(vec2<f32>(0.55, -0.83), sunDir2 * inverseSqrt(max(sunLen2, 1e-8)), sunLen2 > 1e-6);
  let directional = pow(clamp(dot(edgeNormal, sun2Unit) * 0.5 + 0.5, 0.0, 1.0), 2.5);
  let rimIntensity = rimStrength * sunSheenScale * mix(0.35, 1.0, directional);
  let rimCol = mix(vec3<f32>(0.72, 0.84, 0.98), normSunCol, 0.45 * sunVis) * (0.22 * rimIntensity);

  // Outer soft halo on active border (subtle bloom feel without obscuring interior text).
  let haloAlpha = outerHalo * (1.0 - bodyCov) * (0.14 * (0.35 + 0.65 * panel.mode.w));
  let haloCol = skyTint * (0.18 * (0.4 + 0.6 * directional));

  // Unpack HTML-in-Canvas panel texture (handling straight vs premul + sRGB vs linear upload).
  let isPremul = panel.mode.x > 0.5;
  let needsDecode = panel.mode.y > 0.5;
  let inBorderClip = select(0.0, 1.0, all(in.uv >= vec2<f32>(0.0)) && all(in.uv <= vec2<f32>(1.0)));
  let htmlAlpha = clamp(htmlSample.a, 0.0, 1.0) * inBorderClip;
  let straightHtml = select(
    clamp(htmlSample.rgb, vec3<f32>(0.0), vec3<f32>(1.0)),
    clamp(htmlSample.rgb / max(htmlAlpha, 1e-4), vec3<f32>(0.0), vec3<f32>(1.0)),
    isPremul && htmlAlpha > 1e-4,
  );
  let htmlLin = select(straightHtml, ghDecodeSrgb(straightHtml), needsDecode);

  let panelSurface = interiorGlass + rimCol * borderMask;
  let compositedInterior = mix(panelSurface, htmlLin, htmlAlpha);

  let totalPremul = (compositedInterior * bodyCov + haloCol * haloAlpha) * opacity;
  let totalAlpha = clamp(bodyCov + haloAlpha, 0.0, 1.0) * opacity;
  return vec4<f32>(totalPremul, totalAlpha);
}

@fragment
fn fsLinearTarget(in: GlassVOut) -> @location(0) vec4<f32> {
  return ghShade(in);
}

@fragment
fn fsSrgbEncode(in: GlassVOut) -> @location(0) vec4<f32> {
  let c = ghShade(in);
  if (c.a <= 1e-5) {
    return vec4<f32>(0.0);
  }
  let straight = clamp(c.rgb / c.a, vec3<f32>(0.0), vec3<f32>(1.0));
  return vec4<f32>(ghEncodeSrgb(straight) * c.a, c.a);
}
