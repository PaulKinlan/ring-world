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

// True when hardware reversed-Z depthCompare ('greater-equal' at z = 1e-6) rejects terrain
// in Early-Z without per-pixel fragment textureLoad(depthTex).
override GF_HW_DEPTH: bool = false;

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> gf: GreenFlashUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawDir: vec3<f32>,
}

// Metal-3-fast-math-safe ordered-comparison HDR cap preserving emerald/cyan/gold dispersion hue.
fn clampGreenFlashHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.42, maxHdr, maxHdr > 0.0 && maxHdr <= 2.0);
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

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  // Retain VS depthTex dimensions check on all variants so Metal 3 keeps readOnlyDepth scheduling hazard-free.
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  let depthMissing = depthDims.x <= 0 || depthDims.y <= 0;
  let outZ = select(0.0, 1e-6, GF_HW_DEPTH);
  var out: VsOut;
  if (depthMissing || !(gf.params.x > 1e-4) || !(gf.params.x <= 4.0)) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.rawDir = gf.camFwd.xyz;
    return out;
  }

  // Tight spherical-cap bounding triangle snapped to exact integer pixels so subpixel snap matches fullscreen.
  var minFwd = 1.0;
  var minX = 10.0;
  var maxX = -10.0;
  var minY = 10.0;
  var maxY = -10.0;
  let sh = gf.sunBasis.xy;
  let st = gf.sunBasis.zw;
  for (var iz = 0u; iz < 2u; iz = iz + 1u) {
    let z = select(-0.094, 0.094, iz == 1u);
    let rXY = sqrt(max(1.0 - z * z, 0.0));
    for (var ia = 0u; ia < 3u; ia = ia + 1u) {
      let sAz = select(select(-0.276, 0.0, ia == 1u), 0.276, ia == 2u);
      let cAz = sqrt(1.0 - sAz * sAz);
      let hxy = sh * cAz + st * sAz;
      let d = vec3<f32>(hxy.x * rXY, hxy.y * rXY, z);
      let f = dot(d, gf.camFwd.xyz);
      minFwd = min(minFwd, f);
      let sx = dot(d, gf.camRight.xyz) / (max(f, 0.01) * gf.camRight.w);
      let sy = dot(d, gf.camUp.xyz) / (max(f, 0.01) * gf.camFwd.w);
      minX = min(minX, sx);
      maxX = max(maxX, sx);
      minY = min(minY, sy);
      maxY = max(maxY, sy);
    }
  }

  var p = vec2<f32>(0.0);
  if (minFwd > 0.14) {
    let rawBx0 = max(-1.0, minX - 0.04);
    let rawBx1 = min(1.0, maxX + 0.04);
    let rawBy0 = max(-1.0, minY - 0.04);
    let rawBy1 = min(1.0, maxY + 0.04);
    if (rawBx0 >= rawBx1 || rawBy0 >= rawBy1) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      out.rawDir = gf.camFwd.xyz;
      return out;
    }
    let dimsF = vec2<f32>(depthDims);
    let px0 = floor((rawBx0 * 0.5 + 0.5) * dimsF.x);
    let px1 = ceil((rawBx1 * 0.5 + 0.5) * dimsF.x);
    let py0 = floor((rawBy0 * 0.5 + 0.5) * dimsF.y);
    let py1 = ceil((rawBy1 * 0.5 + 0.5) * dimsF.y);
    let bx0 = (px0 / dimsF.x) * 2.0 - 1.0;
    let bx1 = (px1 / dimsF.x) * 2.0 - 1.0;
    let by0 = (py0 / dimsF.y) * 2.0 - 1.0;
    let by1 = (py1 / dimsF.y) * 2.0 - 1.0;
    if (vid == 0u) {
      p = vec2<f32>(bx0, by0);
    } else if (vid == 1u) {
      p = vec2<f32>(bx0 + 2.0 * (bx1 - bx0), by0);
    } else {
      p = vec2<f32>(bx0, by0 + 2.0 * (by1 - by0));
    }
  } else {
    if (vid == 0u) {
      p = vec2<f32>(-1.0, -1.0);
    } else if (vid == 1u) {
      p = vec2<f32>(3.0, -1.0);
    } else {
      p = vec2<f32>(-1.0, 3.0);
    }
  }
  out.pos = vec4<f32>(p, outZ, 1.0);
  out.rawDir =
    gf.camFwd.xyz + gf.camRight.xyz * (p.x * gf.camRight.w) + gf.camUp.xyz * (p.y * gf.camFwd.w);
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  // Reconstruct unit view ray in Arcward left-handed camera-local frame.
  let dirLen2 = dot(in.rawDir, in.rawDir);
  if (!(dirLen2 > 1e-8) || !(dirLen2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let ray = in.rawDir * inverseSqrt(dirLen2);

  // Fast horizon band early-out BEFORE reading `depthTex`.
  let absZ = abs(ray.z);
  if (absZ > 0.09) {
    return vec4<f32>(0.0);
  }

  // Fast solar-azimuth cone early-out BEFORE reading `depthTex` (`acos(0.965) ~ 15.2 deg`).
  let horizLen2 = dot(ray.xy, ray.xy);
  let horizDir = ray.xy * inverseSqrt(max(horizLen2, 1e-10));
  let azDot = dot(horizDir, gf.sunBasis.xy);
  if (azDot < 0.965) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z when GF_HW_DEPTH=true,
  // or software textureLoad(depthTex) fallback when coalescing into a depthless pass.
  if (!GF_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex));
    let coord = clamp(
      vec2<i32>(in.pos.xy),
      vec2<i32>(0, 0),
      max(dims - vec2<i32>(1, 1), vec2<i32>(0, 0)),
    );
    let sceneDepth = textureLoad(depthTex, coord, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  // Signed horizontal & vertical angular offsets from the dispersing upper solar limb.
  let dAzF = dot(horizDir, gf.sunBasis.zw);
  let dZF = ray.z - gf.camUp.w;

  // Smooth boundary fadeouts so the fast early-out bounds never show a hard edge.
  let horizEdge = gf_f(1.0 - smoothstep(0.058, 0.09, absZ));
  let azEdge = gf_f(smoothstep(0.965, 0.985, azDot));
  let windowFade = horizEdge * azEdge;

  // Atmospheric mirage shimmer (strictly static when animPhase == 0 under reducedMotion).
  let shimmer = gf_f(
    0.88 +
      0.12 *
        sin(dAzF * 95.0 + gf.params.y * 2.0 + gf.params.z) *
        cos(dZF * 170.0 - gf.params.y * 1.3 + gf.params.z * 0.5),
  );

  // Scale before squaring in gf_f so narrow dispersion offsets stay far above f16 normal min (6.1e-5).
  let sAzEh1 = gf_f(dAzF * 45.737379);
  let sAzEh2 = gf_f(dAzF * 16.114748);
  let sZEh1 = gf_f(dZF * 128.80603);
  let sZEh2 = gf_f(dZF * 55.042344);
  let emeraldH = exp2(-(sAzEh1 * sAzEh1)) + gf_f(0.36) * exp2(-(sAzEh2 * sAzEh2));
  let emeraldV = exp2(-(sZEh1 * sZEh1)) + gf_f(0.30) * exp2(-(sZEh2 * sZEh2));
  let emeraldAmp = gf_f(0.34) * emeraldH * emeraldV * shimmer;

  let dzCyanF = dZF - 0.0055;
  let sAzCy1 = gf_f(dAzF * 53.040129);
  let sAzCy2 = gf_f(dAzF * 21.486331);
  let sZCy = gf_f(dzCyanF * 149.53853);
  let cyanH = exp2(-(sAzCy1 * sAzCy1)) + gf_f(0.22) * exp2(-(sAzCy2 * sAzCy2));
  let cyanV = exp2(-(sZCy * sZCy));
  let cyanAmp = gf_f(0.21 * gf.extra.x) * cyanH * cyanV * shimmer;

  let dzGoldF = dZF + 0.0065;
  let sAzGd1 = gf_f(dAzF * 34.394911);
  let sAzGd2 = gf_f(dAzF * 12.597478);
  let sZGd = gf_f(dzGoldF * 110.73801);
  let goldH = gf_f(0.68) * exp2(-(sAzGd1 * sAzGd1)) + gf_f(0.32) * exp2(-(sAzGd2 * sAzGd2));
  let goldV = exp2(-(sZGd * sZGd));
  let goldAmp = gf_f(0.14) * goldH * goldV;

  let emeraldCol = gf_vec3(gf_f(0.08), gf_f(0.98), gf_f(0.54));
  let cyanCol = gf_vec3(gf_f(0.16), gf_f(0.90), gf_f(1.00));
  let goldCol = gf_vec3(gf_f(1.00), gf_f(0.82), gf_f(0.28));

  let combined16 =
    (emeraldCol * emeraldAmp + cyanCol * cyanAmp + goldCol * goldAmp) *
    (gf_f(clamp(gf.params.x, 0.0, 2.0)) * windowFade);
  return vec4<f32>(clampGreenFlashHdr(vec3<f32>(combined16), gf.params.w), 0.0);
}
