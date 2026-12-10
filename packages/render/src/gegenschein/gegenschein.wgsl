// Nocturnal Deep-Sky Gegenschein Antisolar Counterglow fragment pass (?flags=gegenschein).
// - Fast antisolar-cone (`cosAnti < 0.88`), horizon (`open-ring`), and analytic O(1) O'Neill Option B
//   barrel Window Strip early-outs strictly BEFORE `textureLoad(depthTex)`.
// - Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` discarded) for zero foreground bleed.
// - Faint ~14° × 8° elliptical antisolar interplanetary dust counterglow: warm ivory-silver core to
//   dusty slate-indigo outer halo, capped at <= 0.16 HDR.
// - Dual `shader-f16` (`gg_f`/`gg_vec3`) + `f32`, zero `pow()`, zero derivatives, all `smoothstep(lo < hi)`.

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
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32((vid >> 1u) & 1u) * 4 - 1);
  var out: VsOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return out;
}

const GG_INV_TWO_PI: f32 = 0.15915494309;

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
  // Reconstruct camera ray in Arcward local frame (x=s, y=u, z=up).
  let ndcX = in.uv.x * 2.0 - 1.0;
  let ndcY = 1.0 - in.uv.y * 2.0;
  let rawRay =
    gg.camFwd.xyz +
    gg.camRight.xyz * (ndcX * gg.camRight.w) +
    gg.camUp.xyz * (ndcY * gg.camFwd.w);
  let ray = normalize(rawRay);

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

  // 3) Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` means foreground terrain/geometry -> 0 bleed).
  let dims = textureDimensions(depthTex);
  let pix = vec2<i32>(
    clamp(i32(in.pos.x), 0, max(i32(dims.x) - 1, 0)),
    clamp(i32(in.pos.y), 0, max(i32(dims.y) - 1, 0)),
  );
  let sceneDepth = textureLoad(depthTex, pix, 0);
  if (sceneDepth > 1e-6) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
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

  let strength = gg.antiDir.w;
  let maxHdr = gg.eclPerp.w;
  let scale = strength * habitatMask * coneFade * dustTex * maxHdr;
  let rgb = min(vec3<f32>(glowRgb) * scale, vec3<f32>(maxHdr));
  return vec4<f32>(rgb, 0.0);
}
