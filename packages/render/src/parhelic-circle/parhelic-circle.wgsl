// 360-degree Horizontal Ice-Crystal Parhelic Circle, ±120-degree Parhelia & 180-degree Anthelion
// Glow (`?flags=parhelic-circle`, order 380 = PASS_ORDER.clouds + 70).
// Prepended by `pass.ts` with f16/f32 aliases (`pcf16`, `pcvec3`).
//
// Design invariants:
// - Tight horizontal NDC ribbon (`draw(6)`) spanning the parhelic elevation band plus fast
//   elevation-band early-out (`abs(rd.z - sinSunElev) > 0.085`) BEFORE reading `depthTex`.
// - Strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> 0` zero terrain bleed).
// - Left-handed Arcward camera basis matching `frame/camera.ts`.
// - Pure algebraic azimuth cosine (`cosRelAz = dot(rayAz, sunAz)`): ±120 deg parhelia at
//   `cosRelAz = -0.5` and 180 deg Anthelion at `cosRelAz = -1.0`.
// - Zero power calls, zero atan2/asin/acos, zero fragment derivatives, strict smoothstep(lo < hi),
//   WCAG-calm HDR cap (`<= 0.24`), and exact 0-byte `reducedMotion` freeze.

struct ParhelicCircleUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camForward: vec4<f32>,
  // xyz: camera right unit vector (left-handed: (-sin(yaw), cos(yaw), 0)), w: aspect
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: animTimeS (strictly 0 under reducedMotion)
  camUp: vec4<f32>,
  // xy: unit horizontal solar azimuth, z: sin(sunElevRad), w: strength [0, 1.35]
  sunParams: vec4<f32>,
  // xyz: star color tint RGB, w: WCAG-calm HDR cap (<= 0.24)
  starTintAndCap: vec4<f32>,
  // xy: minNdc, zw: maxNdc (tight horizontal ribbon covering parhelic band)
  bandBounds: vec4<f32>,
  // x: bandHalfDz (0.085), y: sunElevRad, zw: reserved
  opticsMeta: vec4<f32>,
};

@group(0) @binding(0) var<uniform> pc: ParhelicCircleUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;

override PC_HW_DEPTH: bool = false;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

// Metal-3 fast-math safe ordered-comparison f32 hue-preserving HDR clamp (zero self-equality).
fn clampParhelicCircleHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.24, maxHdr, maxHdr > 0.0 && maxHdr <= 1e20);
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb > vec3<f32>(0.0));
  let bounded = select(vec3<f32>(safeCap), nonNeg, nonNeg <= vec3<f32>(1e20));
  let clean = select(bounded, rgb, ok);
  let peak = max(clean.x, max(clean.y, clean.z));
  let scale = min(1.0, safeCap / max(peak, 1e-5));
  return clean * scale;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let b = pc.bandBounds;
  var x = b.x;
  var y = b.y;
  if (vid == 1u) {
    x = b.z;
    y = b.y;
  } else if (vid == 2u) {
    x = b.x;
    y = b.w;
  } else if (vid == 3u) {
    x = b.z;
    y = b.y;
  } else if (vid == 4u) {
    x = b.z;
    y = b.w;
  } else if (vid == 5u) {
    x = b.x;
    y = b.w;
  }
  let depthDims = textureDimensions(depthTex, 0);
  let depthTexMissing = (depthDims.x | depthDims.y) == 0u;
  var out: VOut;
  out.pos = vec4<f32>(
    select(x, 2.0, depthTexMissing),
    select(y, 2.0, depthTexMissing),
    0.0,
    1.0,
  );
  out.ndc = vec2<f32>(x, y);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let tanHalf = pc.camForward.w;
  let aspect = pc.camRight.w;
  let rawDir = pc.camForward.xyz
    + pc.camRight.xyz * (in.ndc.x * aspect * tanHalf)
    + pc.camUp.xyz * (in.ndc.y * tanHalf);
  let len2 = dot(rawDir, rawDir);
  if (!(len2 > 1e-8) || !(len2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let rd = rawDir * inverseSqrt(len2);

  // Fast elevation-band early-out BEFORE sampling depthTex!
  let sinSun = pc.sunParams.z;
  let dz = rd.z - sinSun;
  let absDz = abs(dz);
  let bandHalf = pc.opticsMeta.x;
  if (absDz > bandHalf || rd.z < 0.0) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z handles ro-depth when PC_HW_DEPTH is true.
  if (!PC_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      return vec4<f32>(0.0);
    }
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  // Unit horizontal azimuth cosine relative to sun (zero atan2/acos/pow).
  let horizLen2 = rd.x * rd.x + rd.y * rd.y;
  if (!(horizLen2 > 1e-8) || !(horizLen2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let invHoriz = inverseSqrt(horizLen2);
  let rayAz = vec2<f32>(rd.x * invHoriz, rd.y * invHoriz);
  let sunAz = pc.sunParams.xy;
  let cosRelAz = clamp(dot(rayAz, sunAz), -1.0, 1.0);
  let sinRelAz = rayAz.x * sunAz.y - rayAz.y * sunAz.x;

  // Smooth band edge mask & horizon clearance.
  let bandEdge = 1.0 - smoothstep(0.045, bandHalf, absDz);
  let horizonVis = smoothstep(0.0, 0.035, rd.z);
  if (bandEdge <= 0.002 || horizonVis <= 0.002) {
    return vec4<f32>(0.0);
  }

  let animT = pc.camUp.w;
  // Subtle serene cirrus-crystal veil shimmer (exact 0 motion when animTimeS == 0 under reducedMotion).
  let cirrusShimmer = 0.90 + 0.10 * sin(cosRelAz * 7.5 + sinRelAz * 6.2 - animT * 0.24);

  // 1) Crisp 360-degree horizontal pearly-white parhelic ring at constant solar elevation.
  let dzCore = dz * 64.0;
  let dzSheath = dz * 24.0;
  let ringCore = 1.0 / (1.0 + dzCore * dzCore + 0.35 * dzCore * dzCore * dzCore * dzCore);
  let ringSheath = 0.28 / (1.0 + dzSheath * dzSheath);
  // Subtle forward-scatter lift toward the solar hemisphere while staying clearly visible all 360 deg.
  let azProfile = 0.72 + 0.28 * (0.5 + 0.5 * cosRelAz);
  let parhelicRing = (ringCore + ringSheath) * azProfile * 0.56;

  // 2) ±120-degree Parhelia (bright pearly mock-sun nodes at exact cos(±120 deg) = -0.5).
  let d120 = cosRelAz + 0.5;
  let dz120 = dz * 42.0;
  let parhelia120 = (1.0 / (1.0 + 185.0 * d120 * d120 + 6200.0 * d120 * d120 * d120 * d120))
    * (1.0 / (1.0 + dz120 * dz120)) * 0.62;

  // 3) 180-degree Anthelion glow (luminous pearly-ivory node directly opposite the sun at cosRelAz = -1).
  let d180 = max(cosRelAz + 1.0, 0.0);
  let dz180 = dz * 32.0;
  let anthelionCore = (1.0 / (1.0 + 52.0 * d180 + 1100.0 * d180 * d180))
    * (1.0 / (1.0 + dz180 * dz180)) * 0.72;
  // Faint oblique anthelic arc cross-glow hugging the 180-degree node.
  let anthelicHalo = (1.0 / (1.0 + 18.0 * d180 + 220.0 * d180 * d180))
    * (1.0 / (1.0 + dzSheath * dzSheath)) * 0.20;

  let totalGlow = (parhelicRing + parhelia120 + anthelionCore + anthelicHalo) * cirrusShimmer;

  // Pearly-white ice-reflection palette softly tinted by star color (parhelic reflection is achromatic!).
  let starTint = pc.starTintAndCap.xyz;
  let pearlWhite = mix(vec3<f32>(0.94, 0.96, 1.0), starTint, 0.26);
  let nodeWarm = mix(vec3<f32>(1.0, 0.97, 0.92), starTint, 0.35);
  let nodeShare = clamp((parhelia120 + anthelionCore) / max(totalGlow + 0.02, 0.02), 0.0, 1.0);
  let tint = mix(pearlWhite, nodeWarm, nodeShare * 0.55);

  let strength = pc.sunParams.w;
  let rawRgb = tint * totalGlow * strength * bandEdge * horizonVis * 0.42;

  // Strict WCAG-calm hue-preserving HDR clamp <= 0.24.
  let hdrCap = pc.starTintAndCap.w;
  let clamped = pcvec3(clampParhelicCircleHdr(rawRgb, hdrCap));
  return vec4<f32>(vec3<f32>(clamped), 0.0);
}
