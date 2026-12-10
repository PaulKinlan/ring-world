// Instanced volcanic fumarole steam plumes & geothermal hot-spring vents (`?flags=geothermal-plumes`,
// order 304). Prepended by `pass.ts` with f16/f32 type aliases (`gpf16`, `gpvec2..gpvec4`),
// FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw call coalesced into `sharedColorPass` (standard alpha blend,
//   `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, compatible with
//   both writable and read-only depth attachments).
// - Zero geometric scale shrinking with distance (outer 3.2..4.0 km fades strictly via opacity).
// - Warm sunrise/sunset forward Henyey-Greenstein Mie rim scatter (algebraic, zero `pow()`,
//   zero fragment derivatives); exact 0-px `reducedMotion` freeze when `gpParams.config.y = 0`.

struct GeothermalParams {
  // x: animTimeS (wrapped), y: motionScale (0 when reducedMotion, 1 otherwise),
  // z: drawDistanceM, w: hdrCap (hue-preserving linear radiance cap)
  config: vec4<f32>,
};

const GP_HDR_CAP: f32 = 1.85;

fn clampGeothermalHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(GP_HDR_CAP, capIn, capIn == capIn && capIn > 0.0);
  let r = select(0.0, rgb.x, rgb.x == rgb.x && rgb.x > 0.0);
  let g = select(0.0, rgb.y, rgb.y == rgb.y && rgb.y > 0.0);
  let b = select(0.0, rgb.z, rgb.z == rgb.z && rgb.z > 0.0);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.x, max(clean.y, clean.z));
  let scale = select(1.0, cap / peak, peak > cap);
  return clean * scale;
}

struct GeothermalPuffInstance {
  // xyz: camera-relative tangent ds, du, absH (m); w: physical billow radiusM
  posRadius: vec4<f32>,
  // x: opacity [0..0.6], y: age [0..1], z: swirlSeed [0..1], w: rotAngleRad
  puffStyle: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> gpParams: GeothermalParams;
@group(0) @binding(2) var<storage, read> gpPuffs: array<GeothermalPuffInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // xy: rotated billboard uv [-1..1], z: opacity, w: swirlSeed
  @location(0) uvMeta: gpvec4,
  // rgb: pre-lit steam body linear RGB (sunlit white + warm Mie scatter), w: rimMieBoost
  @location(1) steamColor: gpvec4,
};

const QUAD_CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0),
  vec2<f32>(1.0, -1.0),
  vec2<f32>(1.0, 1.0),
  vec2<f32>(-1.0, -1.0),
  vec2<f32>(1.0, 1.0),
  vec2<f32>(-1.0, 1.0),
);

@vertex
fn vsGeothermalPuff(
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32,
) -> VOut {
  var out: VOut;
  let puff = gpPuffs[instIdx];
  let opacity = clamp(puff.puffStyle.x, 0.0, 0.65);
  if (opacity <= 0.01) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let worldDs = puff.posRadius.x;
  let worldDu = puff.posRadius.y;
  let worldH = puff.posRadius.z;
  let radiusM = max(1.5, puff.posRadius.w);

  let invR = 1.0 / max(1000.0, frame.ring.x);
  let theta = worldDs * invR;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let camRelPos = vec3<f32>(
    worldDs * s1 - worldH * sinTheta,
    worldDu,
    (worldH - frame.cameraRing.z) + worldDs * (s2 * sinHalf) - 2.0 * worldH * (sinHalf * sinHalf),
  );

  let centerClip = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  if (centerClip.w <= 0.5) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
  let vpSize = select(frame.viewport.xy, frame.internalSize.xy, hasInternal);
  let invVp = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);

  // Project true physical billow radius cleanly into NDC (cap huge near-camera fill to avoid overdraw).
  let focalY = max(0.25, abs(frame.viewProj[1].y));
  let ndcHalfY = clamp((radiusM * focalY) / centerClip.w, 1.5 * invVp.y, 0.34);
  let aspect = max(0.25, vpSize.x * invVp.y);
  let ndcHalfX = ndcHalfY / aspect;

  // Algebraic Henyey-Greenstein forward Mie scatter (g = 0.58, zero pow()) for backlit dawn/dusk rim glow.
  let distSq = dot(camRelPos, camRelPos);
  let viewDir = camRelPos * inverseSqrt(max(distSq, 1e-8));
  let sunLenSq = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let sunDir = select(
    vec3<f32>(0.0, 0.0, 1.0),
    frame.sunDir.xyz * inverseSqrt(max(sunLenSq, 1e-12)),
    sunLenSq > 1e-12,
  );
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sunCol = frame.sunColor.rgb;
  let cosTheta = clamp(dot(viewDir, sunDir), -1.0, 1.0);
  let g = 0.58;
  let hgDenom = max(1.0 + g * g - 2.0 * g * cosTheta, 0.08);
  let hgInv = inverseSqrt(hgDenom);
  let hgPhase = ((1.0 - g * g) * (1.0 / 12.56637)) * (hgInv * hgInv * hgInv);

  // Warm sunrise/sunset golden tint when sun sits near horizon, crisp sunlit white steam at noon.
  let lowSun = 1.0 - smoothstep(0.05, 0.42, max(sunDir.z, 0.0));
  let warmTint = mix(vec3<f32>(0.96, 0.97, 0.99), vec3<f32>(1.0, 0.78, 0.56), lowSun);
  let skyAmbient = max(sunCol * (0.24 * sunVis), vec3<f32>(0.055, 0.072, 0.105));
  let directSteam = sunCol * warmTint * (0.48 * sunVis);
  let mieRim = sunCol * warmTint * (min(hgPhase * 2.2, 1.45) * sunVis);
  let bodyCol = clamp(
    clampGeothermalHdr(skyAmbient + directSteam + mieRim * 0.45, gpParams.config.w),
    vec3<f32>(0.0),
    vec3<f32>(64.0),
  );

  // Rotate billboard UV smoothly so billowing puffs look organic rather than grid-aligned.
  let corner = QUAD_CORNERS[vertIdx];
  let rot = puff.puffStyle.w;
  let cr = cos(rot);
  let sr = sin(rot);
  let rotUv = clamp(
    vec2<f32>(corner.x * cr - corner.y * sr, corner.x * sr + corner.y * cr),
    vec2<f32>(-1.5),
    vec2<f32>(1.5),
  );
  let safeSeed = clamp(puff.puffStyle.z, 0.0, 1.0);
  let safeMieBoost = clamp(length(mieRim) * 0.55, 0.0, 1.0);
  let clipXY = centerClip.xy + vec2<f32>(corner.x * ndcHalfX, corner.y * ndcHalfY) * centerClip.w;

  out.clipPos = vec4<f32>(clipXY, centerClip.z, centerClip.w);
  out.uvMeta = gpvec4(gpf16(rotUv.x), gpf16(rotUv.y), gpf16(opacity), gpf16(safeSeed));
  out.steamColor = gpvec4(gpvec3(bodyCol), gpf16(safeMieBoost));
  return out;
}

@fragment
fn fsGeothermalPuff(in: VOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(in.uvMeta.xy);
  let r2 = dot(uv, uv);
  if (r2 >= 1.0) {
    return vec4<f32>(0.0);
  }

  let baseOpacity = f32(in.uvMeta.z);
  let seed = f32(in.uvMeta.w);
  let swirlT = gpParams.config.x * 0.65 * clamp(gpParams.config.y, 0.0, 1.0);

  // Soft volumetric multi-lobe vapor breakup (zero hard quad edges, zero pow(), zero derivatives).
  let w1 = 0.5 + 0.5 * sin(uv.x * 4.2 + seed * 19.0 + swirlT) * cos(uv.y * 3.8 - seed * 13.0 - swirlT * 0.7);
  let w2 = 0.5 + 0.5 * sin((uv.x + uv.y) * 6.4 - swirlT * 1.1 + seed * 31.0);
  let vapor = 0.62 + 0.26 * w1 + 0.12 * w2;

  let edge = 1.0 - r2;
  let radial = edge * edge;
  let alpha = clamp(radial * vapor * baseOpacity, 0.0, 0.72);
  if (alpha <= 0.004) {
    return vec4<f32>(0.0);
  }

  // Soft silver-gold backlit edge rim along thin outer vapor wisps.
  let rimRing = smoothstep(0.18, 0.85, r2) * (1.0 - smoothstep(0.85, 1.0, r2));
  let rimBoost = 1.0 + rimRing * f32(in.steamColor.w) * 0.55;
  let col = clampGeothermalHdr(vec3<f32>(in.steamColor.rgb) * rimBoost, gpParams.config.w);
  return vec4<f32>(col, alpha);
}
