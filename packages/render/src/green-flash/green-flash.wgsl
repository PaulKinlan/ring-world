// Sunset & Sunrise Atmospheric Dispersion Emerald Green Flash
// (`?flags=green-flash`, unused order 379 = PASS_ORDER.clouds + 69).
// Fast horizon (`|dir.z| > 0.09`) & solar-azimuth (`azDot < 0.965`) early-out BEFORE reading `depthTex`.
// Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> 0` zero foreground terrain bleed).
// Algebraic exponential dispersion bands (zero `pow`, zero derivatives, strictly `lo < hi` in `smoothstep`, `shader-f16` + `f32`).

struct GreenFlashUniforms {
  camFwd:   vec4<f32>, // xyz = forward, w = tanHalfY
  camRight: vec4<f32>, // xyz = right,   w = tanHalfX
  camUp:    vec4<f32>, // xyz = up,      w = limbZ
  sunBasis: vec4<f32>, // xy = sunHoriz, zw = sunTang
  params:   vec4<f32>, // x = strength, y = animPhase, z = seedPhase, w = maxHdr
  extra:    vec4<f32>, // x = cyanPurity, y = sunElevRad, z = invWidth, w = invHeight
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> gf: GreenFlashUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var p = vec2<f32>(-1.0, -1.0);
  if (vid == 1u) {
    p = vec2<f32>(3.0, -1.0);
  } else if (vid == 2u) {
    p = vec2<f32>(-1.0, 3.0);
  }
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.ndc = p;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  // Reconstruct unit view ray in Arcward left-handed camera-local frame.
  let ray = normalize(
    gf.camFwd.xyz
      + gf.camRight.xyz * (in.ndc.x * gf.camRight.w)
      + gf.camUp.xyz * (in.ndc.y * gf.camFwd.w)
  );

  // Fast horizon band early-out BEFORE reading `depthTex`.
  let absZ = abs(ray.z);
  if (absZ > 0.09) {
    return vec4<f32>(0.0);
  }

  // Fast solar-azimuth cone early-out BEFORE reading `depthTex` (`acos(0.965) ~ 15.2 deg`).
  let horizLen = max(length(ray.xy), 1e-5);
  let horizDir = ray.xy / horizLen;
  let azDot = dot(horizDir, gf.sunBasis.xy);
  if (azDot < 0.965) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: opaque foreground terrain (`depth > 1e-6`) gets exact 0 bleed.
  let dims = vec2<i32>(textureDimensions(depthTex));
  let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0, 0), max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0)));
  let sceneDepth = textureLoad(depthTex, coord, 0);
  if (sceneDepth > 1e-6) {
    return vec4<f32>(0.0);
  }

  let limbZ = gf.camUp.w;
  let strength = gf.params.x;
  let animPhase = gf.params.y;
  let seedPhase = gf.params.z;
  let maxHdr = gf.params.w;
  let cyanPurity = gf.extra.x;

  // Signed horizontal & vertical angular offsets from the dispersing upper solar limb.
  let dAz = dot(horizDir, gf.sunBasis.zw);
  let dZ = ray.z - limbZ;
  let dAz2 = dAz * dAz;

  // Smooth boundary fadeouts so the fast early-out bounds never show a hard edge.
  let horizEdge = 1.0 - smoothstep(0.058, 0.09, absZ);
  let azEdge = smoothstep(0.965, 0.985, azDot);
  let windowFade = horizEdge * azEdge;

  // Atmospheric mirage shimmer (strictly static when animPhase == 0 under reducedMotion).
  let shimmer =
    0.88 +
    0.12 *
      sin(dAz * 95.0 + animPhase * 2.0 + seedPhase) *
      cos(dZ * 170.0 - animPhase * 1.3 + seedPhase * 0.5);

  // 1. Primary emerald-jade Green Flash core + mirage ribbon at the upper solar limb (`dZ ~ 0`).
  let emeraldH = exp(-dAz2 * 1450.0) + 0.36 * exp(-dAz2 * 180.0);
  let emeraldV = exp(-(dZ * dZ) * 11500.0) + 0.30 * exp(-(dZ * dZ) * 2100.0);
  let emeraldAmp = 0.34 * emeraldH * emeraldV * shimmer;

  // 2. Upper turquoise-cyan refractive dispersion fringe (short wavelengths bend higher by ~0.0055 rad).
  let dzCyan = dZ - 0.0055;
  let cyanH = exp(-dAz2 * 1950.0) + 0.22 * exp(-dAz2 * 320.0);
  let cyanV = exp(-(dzCyan * dzCyan) * 15500.0);
  let cyanAmp = 0.21 * cyanPurity * cyanH * cyanV * shimmer;

  // 3. Lower amber-gold solar horizon kiss (longer wavelengths bend less, sitting ~0.0065 rad below).
  let dzGold = dZ + 0.0065;
  let goldH = 0.68 * exp(-dAz2 * 820.0) + 0.32 * exp(-dAz2 * 110.0);
  let goldV = exp(-(dzGold * dzGold) * 8500.0);
  let goldAmp = 0.14 * goldH * goldV;

  let emeraldCol = gf_vec3(gf_f(0.08), gf_f(0.98), gf_f(0.54));
  let cyanCol = gf_vec3(gf_f(0.16), gf_f(0.90), gf_f(1.00));
  let goldCol = gf_vec3(gf_f(1.00), gf_f(0.82), gf_f(0.28));

  let combined16 =
    emeraldCol * gf_f(emeraldAmp) +
    cyanCol * gf_f(cyanAmp) +
    goldCol * gf_f(goldAmp);

  let combined = vec3<f32>(combined16) * (strength * windowFade);
  let capped = min(max(combined, vec3<f32>(0.0)), vec3<f32>(maxHdr));
  return vec4<f32>(capped, 0.0);
}
