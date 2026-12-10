// Physical 22-degree atmospheric ice-crystal halo & twin sundogs (parhelia) shader
// (`?flags=ice-halo`, order 267). Hardware early-Z sky-only fullscreen triangle at z = 0.0
// (reversed-Z sky clear depth) coalescing cleanly into sharedColorPass. Zero textures,
// pure algebraic Gaussians, zero screen-space derivatives.

struct IceHaloUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camForward: vec4<f32>,
  // xyz: camera right unit vector, w: viewport aspect ratio
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: timeS (strictly 0 when reducedMotion)
  camUp: vec4<f32>,
  // xyz: unit direction toward sun, w: sunVisible [0, 1]
  sunDirAndVis: vec4<f32>,
  // x: haloStrength, y: sundogStrength, z: parhelionCos, w: reducedMotion (0 or 1)
  params: vec4<f32>,
  // xyz: star/sun tint RGB, w: WCAG-calm max HDR radiance cap (<= 0.35)
  sunTint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> ih: IceHaloUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
  // Pre-projected scalar products (linear over clip-space triangle coordinates):
  // x = dot(ray, sunDir), y = dot(ray.xy, parhelicRight.xy).
  @location(1) linDots: vec2<f32>,
};

override IH_USE_SPEC: bool = false;
override IH_HAS_SUNDOG: bool = true;

// Per-channel cosine centers for hexagonal ice-crystal minimum deviation (inner red -> outer blue):
// red ~21.54 deg (cos 0.9302), green ~21.84 deg (cos 0.9281), blue ~22.26 deg (cos 0.9254).
const IH_COS_R: f32 = 0.9302;
const IH_COS_G: f32 = 0.9281;
const IH_COS_B: f32 = 0.9254;
const IH_INNER_CUTOFF_COS: f32 = 0.9345; // ~20.85 deg: sharp inner dark sky boundary

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let tanHalf = ih.camForward.w;
  let aspect = ih.camRight.w;
  let sunDir = ih.sunDirAndVis.xyz;
  let sx = dot(sunDir, ih.camRight.xyz);
  let sy = dot(sunDir, ih.camUp.xyz);
  let sz = dot(sunDir, ih.camForward.xyz);

  // Conservative screen-space NDC bounding rectangle for the cone dot(v, sunDir) >= 0.795 (cos >= 0.80 margin)
  // whenever the cone stays strictly in front of the z = 0 camera plane (sz > 0.625); falls back to [-1, 1]^2 otherwise.
  var x0 = -1.0;
  var x1 = 1.0;
  var y0 = -1.0;
  var y1 = 1.0;
  var visible = true;
  if (sz > 0.625) {
    let c2 = 0.632025;
    let s2 = 0.367975;
    let invDen = 1.0 / (sz * sz - s2);
    let radX = sqrt(max(0.0, s2 * (c2 - sy * sy)));
    let radY = sqrt(max(0.0, s2 * (c2 - sx * sx)));
    let invSX = 1.0 / max(aspect * tanHalf, 1e-6);
    let invSY = 1.0 / max(tanHalf, 1e-6);
    x0 = max(-1.02, ((sx * sz - radX) * invDen) * invSX);
    x1 = min(1.02, ((sx * sz + radX) * invDen) * invSX);
    y0 = max(-1.02, ((sy * sz - radY) * invDen) * invSY);
    y1 = min(1.02, ((sy * sz + radY) * invDen) * invSY);
    visible = x1 > -1.0 && x0 < 1.0 && y1 > -1.0 && y0 < 1.0 && x1 > x0 && y1 > y0;
  }

  let qx = select(x0, x1, vid == 1u || vid == 4u || vid == 5u);
  let qy = select(y0, y1, vid == 2u || vid == 3u || vid == 5u);
  let x = select(2.0, qx, visible);
  let y = select(2.0, qy, visible);
  // Exact reversed-Z sky clear depth z = 0.0; empty quads collapse offscreen at (2.0, 2.0, 0.0, 1.0).
  let pz = 0.0;

  let sunHorizLen2 = dot(sunDir.xy, sunDir.xy);
  let hasHoriz = sunHorizLen2 > 1e-4;
  let sunHoriz = select(vec2<f32>(1.0, 0.0), sunDir.xy * inverseSqrt(max(sunHorizLen2, 1e-8)), hasHoriz);
  let pRight = vec2<f32>(-sunHoriz.y, sunHoriz.x);
  let ray = ih.camForward.xyz + ih.camRight.xyz * (x * aspect * tanHalf) + ih.camUp.xyz * (y * tanHalf);

  var out: VOut;
  out.pos = vec4<f32>(x, y, pz, 1.0);
  out.ray = ray;
  out.linDots = vec2<f32>(dot(ray, sunDir), dot(ray.xy, pRight));
  return out;
}

// Asymmetric Gaussian ring profile in cosine space across RGB simultaneously using pre-inverted sigmas:
// crisp inner edge (d > 0 -> smaller angle), softer outer ice-crystal scatter tail (d < 0 -> larger angle).
fn ihBandProfile3(cosAngle: f32, cosCenter: vec3<f32>, invInner: vec3<f32>, invOuter: vec3<f32>) -> vec3<f32> {
  let d = vec3<f32>(cosAngle) - cosCenter;
  let invSig = select(invOuter, invInner, d > vec3<f32>(0.0));
  let norm = d * invSig;
  return exp(-0.5 * norm * norm);
}

// Gentle high-altitude ice-cirrus veil modulation (0-drift when reducedMotion freezes timeS = 0).
fn ihCirrusVeil(rd: vec3<f32>, timeS: f32) -> f32 {
  let drift = timeS * 0.018;
  let invZ = 1.0 / max(rd.z + 0.28, 0.28);
  let skyP = rd.xy * invZ;
  let w1 = sin(skyP.x * 2.1 + skyP.y * 1.3 + drift);
  let w2 = cos(skyP.x * 4.7 - skyP.y * 3.1 - drift * 0.65);
  return 0.80 + 0.13 * w1 + 0.07 * w2;
}

// Metal-3-fast-math-safe ordered-comparison HDR cap preserving prismatic rainbow dispersion hue.
fn clampIceHaloHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.35, maxHdr, maxHdr > 0.0 && maxHdr <= 2.0);
  let r = select(0.0, select(cap, rgb.r, rgb.r <= 1e20), rgb.r > 0.0);
  let g = select(0.0, select(cap, rgb.g, rgb.g <= 1e20), rgb.g > 0.0);
  let b = select(0.0, select(cap, rgb.b, rgb.b <= 1e20), rgb.b > 0.0);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > cap) {
    return clean * (cap / max(peak, 1e-6));
  }
  return clean;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let len2 = dot(in.ray, in.ray);
  if (!(len2 > 1e-8) || !(len2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let invLen = inverseSqrt(len2);

  // Broad early-out: entire 22-deg halo + sundogs + outer tail sit within cosAngle in [0.80, 0.945].
  let cosAngle = clamp(in.linDots.x * invLen, -1.0, 1.0);
  if (cosAngle < 0.80 || cosAngle > 0.945) {
    return vec4<f32>(0.0);
  }

  let rd = in.ray * invLen;
  // Sky-above-horizon envelope: smoothly fades near horizon so halo never bleeds below ground plane.
  let horizonFade = smoothstep(-0.02, 0.06, rd.z);
  if (horizonFade <= 0.001) {
    return vec4<f32>(0.0);
  }

  // Authentic dark inner sky inside minimum deviation (~21.5 deg): smooth cutoff inside IH_INNER_CUTOFF_COS.
  let innerDarkMask = 1.0 - smoothstep(0.9308, IH_INNER_CUTOFF_COS, cosAngle);

  // 1. 22-degree circular ice-crystal halo with inner-red -> pearl -> outer-blue dispersion.
  let haloStrength = ih.params.x;
  let hRGB = ihBandProfile3(
    cosAngle,
    vec3<f32>(IH_COS_R, IH_COS_G, IH_COS_B),
    vec3<f32>(277.777771, 263.157898, 250.0),
    vec3<f32>(90.909088, 84.745766, 78.125),
  );
  let haloDispersion = hRGB * vec3<f32>(1.12, 0.96, 0.88) * innerDarkMask;

  // Subtle upper/lower tangent-arc brightening at top & bottom of the 22-deg ring.
  let sideDot = abs(in.linDots.y * invLen);
  let absDElev = abs(rd.z - ih.sunDirAndVis.z);
  let tangentBoost = 1.0 + 0.16 * (1.0 - smoothstep(0.08, 0.28, sideDot)) * smoothstep(0.18, 0.36, absDElev);
  let haloRgb = haloDispersion * (haloStrength * 0.19 * tangentBoost);

  // 2. Twin horizontal sundogs (parhelia) flanking the sun at the sun's altitude.
  let sundogStrength = ih.params.y;
  var sundogRgb = vec3<f32>(0.0);
  let sunDirXY = ih.sunDirAndVis.xy;
  let doSundog = select(sundogStrength > 0.004 && dot(sunDirXY, sunDirXY) > 1e-4, IH_HAS_SUNDOG, IH_USE_SPEC);
  if (doSundog && absDElev < 0.16 && sideDot > 0.22) {
    let parCos = ih.params.z;
    // Narrow vertical band locked to solar elevation + horizontal wing flanking sun on both sides.
    let dEn = absDElev * 27.777778;
    let vBand = exp(-0.5 * dEn * dEn);
    let flankMask = smoothstep(0.22, 0.34, sideDot);
    let parInnerCut = 1.0 - smoothstep(parCos + 0.0035, parCos + 0.0095, cosAngle);

    // Stronger prismatic inner-red -> bright white core -> cool outer parhelic tail.
    let sRGB = ihBandProfile3(
      cosAngle,
      vec3<f32>(parCos + 0.0022, parCos, parCos - 0.0026),
      vec3<f32>(333.333344, 312.5, 294.117645),
      vec3<f32>(68.965515, 57.142857, 45.454544),
    );
    // Subtle outward-streaming parhelic tail (pure white-blue beyond 23..29 deg along horizon).
    let tailMask = (1.0 - smoothstep(parCos - 0.008, parCos + 0.001, cosAngle)) * smoothstep(0.84, 0.91, cosAngle);
    let tail = vec3<f32>(0.88, 0.94, 1.00) * (tailMask * 0.16);

    let dogDispersion = sRGB * vec3<f32>(1.25, 1.02, 0.90) * parInnerCut + tail;
    sundogRgb = dogDispersion * (vBand * flankMask * sundogStrength * 0.24);
  }

  let cirrus = ihCirrusVeil(rd, ih.camUp.w);
  let rawRgb = (haloRgb + sundogRgb) * ih.sunTint.rgb * (cirrus * horizonFade);
  return vec4<f32>(clampIceHaloHdr(rawRgb, ih.sunTint.w), 0.0);
}
