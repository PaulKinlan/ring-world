// Nocturnal Deep-Sky Gegenschein Antisolar Counterglow fragment pass (?flags=gegenschein).
// - Fast antisolar-cone (`cosAnti < 0.88`), horizon (`open-ring`), and analytic O(1) O'Neill Option B
//   barrel Window Strip early-outs strictly BEFORE `textureLoad(depthTex)`.
// - Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` discarded) for zero foreground bleed.
// - Faint ~14° × 8° elliptical antisolar interplanetary dust counterglow: warm ivory-silver core to
//   dusty slate-indigo outer halo, capped at <= 0.16 HDR.
// - Dual `shader-f16` (`gg_f`/`gg_vec3`) + `f32`, GG_HW_DEPTH hardware Early-Z (`greater-equal`)
//   with VS `textureDimensions(depthTex, 0)` + exact antisolar-cone bbox, zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`.

override GG_HW_DEPTH: bool = false;

struct GegenscheinParams {
  camFwd: vec4<f32>,      // xyz, tanHalfY
  camRight: vec4<f32>,    // xyz, tanHalfX
  camUp: vec4<f32>,       // xyz, clarity
  antiDir: vec4<f32>,     // xyz, strength
  eclTan: vec4<f32>,      // xyz, animPhase
  eclPerp: vec4<f32>,     // xyz, maxHdr
  habitat: vec4<f32>,     // modeFlag (0=open-ring, 1=option-b), bandPairs, camSNorm, seedPhase
  cyl: vec4<f32>,         // u0OverR, rc, halfWOverR, darkness
  extra: vec4<f32>,       // invWidth, invHeight, pad, pad
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> gg: GegenscheinParams;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawRay: vec3<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var clipZ = 0.0;
  if (GG_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      clipZ = -1.0;
    }
  }
  var x0 = -1.0;
  var x1 = 1.0;
  var y0 = -1.0;
  var y1 = 1.0;
  let tx = gg.camRight.w;
  let ty = gg.camFwd.w;
  let cx = dot(gg.antiDir.xyz, gg.camRight.xyz);
  let cy = dot(gg.antiDir.xyz, gg.camUp.xyz);
  let cz = dot(gg.antiDir.xyz, gg.camFwd.xyz);
  let cosMax = 0.878;
  let sinMax = 0.47866063;
  if (cz > sinMax + 0.02 && tx > 1e-5 && ty > 1e-5) {
    let denom = cz * cz - sinMax * sinMax;
    let dx = sinMax * sqrt(max(cosMax * cosMax - cy * cy, 0.0));
    let dy = sinMax * sqrt(max(cosMax * cosMax - cx * cx, 0.0));
    x0 = clamp(((cx * cz - dx) / denom) / tx, -1.0, 1.0);
    x1 = clamp(((cx * cz + dx) / denom) / tx, -1.0, 1.0);
    y0 = clamp(((cy * cz - dy) / denom) / ty, -1.0, 1.0);
    y1 = clamp(((cy * cz + dy) / denom) / ty, -1.0, 1.0);
  }
  var x = x0;
  var y = y0;
  if (x1 <= x0 || y1 <= y0) {
    x = -2.0;
    y = -2.0;
    clipZ = -1.0;
  } else if (vid == 1u) {
    x = 2.0 * x1 - x0;
  } else if (vid == 2u) {
    y = 2.0 * y1 - y0;
  }
  var out: VsOut;
  out.pos = vec4<f32>(x, y, clipZ, 1.0);
  out.rawRay =
    gg.camFwd.xyz +
    gg.camRight.xyz * (x * tx) +
    gg.camUp.xyz * (y * ty);
  return out;
}

const GG_INV_TWO_PI: f32 = 0.15915494309;

// Metal 3 -ffast-math-safe hue-preserving HDR cap using ordered comparisons (no self-equality).
fn clampGegenscheinHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeMax = select(0.16, clamp(maxHdr, 0.0, 0.5), maxHdr >= 0.0);
  let safe = vec3<f32>(
    select(0.0, min(rgb.r, 65504.0), rgb.r >= 0.0),
    select(0.0, min(rgb.g, 65504.0), rgb.g >= 0.0),
    select(0.0, min(rgb.b, 65504.0), rgb.b >= 0.0),
  );
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, safeMax / max(peak, 1e-5), peak > safeMax);
  return safe * scale;
}

// Analytic O(1) O'Neill Option B barrel Window Strip mask matching `gegenscheinWindowMask` in model.ts.
fn gg_oneill_window_mask(ray: vec3<f32>) -> f32 {
  let u0OverR = gg.cyl.x;
  let rc = gg.cyl.y;
  let halfWOverR = gg.cyl.z;
  let bandPairs = gg.habitat.y;
  let camSNorm = gg.habitat.z;

  let a = ray.x * ray.x + ray.z * ray.z;
  if (a <= 1e-8) {
    return 0.0;
  }
  let b = -rc * ray.z;
  let c = rc * rc - 1.0;
  let disc = b * b - a * c;
  if (disc <= 0.0) {
    return 0.0;
  }
  let tBarrel = (-b + sqrt(disc)) / a;
  if (tBarrel <= 0.0) {
    return 0.0;
  }

  let hitY = u0OverR + tBarrel * ray.y;
  let absHitY = abs(hitY);
  if (absHitY >= halfWOverR) {
    return 0.0;
  }

  let hitX = tBarrel * ray.x;
  let hitZ = -rc + tBarrel * ray.z;
  let dTheta = atan2(hitX, -hitZ);
  let sNorm = fract(camSNorm + dTheta * GG_INV_TWO_PI);
  let bandPhase = fract(sNorm * bandPairs);

  if (bandPhase <= 0.508 || bandPhase >= 0.992) {
    return 0.0;
  }

  let winIn = smoothstep(0.508, 0.532, bandPhase);
  let winOut = 1.0 - smoothstep(0.968, 0.992, bandPhase);
  let capEdge = 1.0 - smoothstep(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp(winIn * winOut * capEdge, 0.0, 1.0);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  // Normalized camera ray in Arcward local frame (x=s, y=u, z=up) interpolated from VS.
  let rayLenSq = dot(in.rawRay, in.rawRay);
  if (!(rayLenSq > 1e-10)) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let ray = in.rawRay * inverseSqrt(rayLenSq);

  // 1) Fast antisolar-cone early-out strictly BEFORE `textureLoad(depthTex)`.
  let cosAnti = dot(ray, gg.antiDir.xyz);
  if (cosAnti < 0.88) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  let isOptionB = gg.habitat.x > 0.5;
  var habitatMask: f32 = 1.0;
  // 2) Fast horizon (`open-ring`) or analytic O(1) Option B barrel early-out BEFORE `textureLoad(depthTex)`.
  if (isOptionB) {
    habitatMask = gg_oneill_window_mask(ray);
    if (habitatMask <= 0.0) {
      return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
  } else {
    if (ray.z < 0.01) {
      return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
    habitatMask = smoothstep(0.01, 0.09, ray.z);
  }

  // 3) Strictly open-sky reversed-Z depth gate when hardware Early-Z is inactive (`sceneDepth > 1e-6` -> 0 bleed).
  if (!GG_HW_DEPTH) {
    let dims = textureDimensions(depthTex);
    let pix = vec2<i32>(
      clamp(i32(in.pos.x), 0, max(i32(dims.x) - 1, 0)),
      clamp(i32(in.pos.y), 0, max(i32(dims.y) - 1, 0)),
    );
    let sceneDepth = textureLoad(depthTex, pix, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
  }

  // Project onto ecliptic-plane major (`~14°` full width -> `0.122 rad` semi-axis) and minor (`~8°` -> `0.070 rad`) axes.
  let u = dot(ray, gg.eclTan.xyz);
  let v = dot(ray, gg.eclPerp.xyz);

  // Inner elliptical opposition-surge core (`~14° × 8°`) + outer gossamer zodiacal counterglow halo.
  let uCore = u / 0.122;
  let vCore = v / 0.07;
  let rCore2 = uCore * uCore + vCore * vCore;
  let coreProfile = 1.0 - smoothstep(0.0, 1.85, rCore2);
  let coreWeight = coreProfile * coreProfile;

  let uHalo = u / 0.27;
  let vHalo = v / 0.145;
  let rHalo2 = uHalo * uHalo + vHalo * vHalo;
  let haloProfile = 1.0 - smoothstep(0.0, 2.2, rHalo2);
  let haloWeight = haloProfile * haloProfile * 0.56;

  // Soft circular cone fade near `cosAnti = 0.88` so the outer boundary vanishes seamlessly.
  let coneFade = smoothstep(0.88, 0.945, cosAnti);

  // Ultra-subtle deep-sky dust micro-texture & calm shimmer (locks cleanly when animPhase == 0).
  let seedPhase = gg.habitat.w;
  let animPhase = gg.eclTan.w;
  let dustTex =
    0.92 +
    0.08 * sin(u * 24.0 + v * 16.0 + seedPhase) * cos(u * 15.0 - v * 29.0 + animPhase);

  let coreCol = gg_vec3(gg_f(1.0), gg_f(0.95), gg_f(0.87)); // warm ivory-silver antisolar core
  let haloCol = gg_vec3(gg_f(0.46), gg_f(0.54), gg_f(0.82)); // dusty slate-indigo outer halo

  let glowRgb = coreCol * gg_f(coreWeight * 0.85) + haloCol * gg_f(haloWeight);

  let rawStrength = gg.antiDir.w;
  let strength = select(0.0, clamp(rawStrength, 0.0, 2.0), rawStrength >= 0.0);
  let rawMaxHdr = gg.eclPerp.w;
  let maxHdr = select(0.16, clamp(rawMaxHdr, 0.0, 0.5), rawMaxHdr >= 0.0);
  let scale = strength * habitatMask * coneFade * dustTex * maxHdr;
  let rgb = clampGegenscheinHdr(vec3<f32>(glowRgb) * scale, maxHdr);
  return vec4<f32>(rgb, 0.0);
}
