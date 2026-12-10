// Deep-twilight electric-blue mesospheric noctilucent wave clouds shader
// (`?flags=noctilucent-clouds`, order 366 = PASS_ORDER.clouds + 56).
// Composed with f16/f32 aliases in pass.ts. Tight projected twilight-horizon ribbon mesh
// (`36 x 2` quads = `draw(432, 1)` — 1 draw call, >85% of screen pixels outside the low solar
// horizon band are never rasterized), additive HDR blending (`one + one`), zero-discard hardware
// read-only reversed-Z depth test (`NC_HW_DEPTH`, `greater-equal` at `z = 1e-6 * vFwd`) with
// software `sceneDepth > 1e-6` depthless fallback, zero power calls, zero atan2/asin,
// zero fragment derivatives, strict smoothstep(lo < hi), WCAG-calm HDR cap (<= 0.30),
// and exact 0-byte reducedMotion freeze.

override NC_HW_DEPTH: bool = false;

struct NoctilucentUniforms {
  // xyz: unit camFwd, w: invTanHalfFov
  camFwd: vec4<f32>,
  // xyz: unit camRight, w: invTanHalfFovAspect
  camRight: vec4<f32>,
  // xyz: unit camUp, w: aspect
  camUp: vec4<f32>,
  // xy: unit horizontal solar direction, zw: horizontal unit sunRight
  solarAxes: vec4<f32>,
  // x: strength (0..1), y: animTimeS (0 under reducedMotion), z: maxHdr (0.30), w: seedPhase
  params: vec4<f32>,
  // rgb: star tint, w: twilightWarmth (0..1)
  starAndWarmth: vec4<f32>,
  // x: halfAzRad (~1.187), y: minElevRad (0.014), z: maxElevRad (0.401), w: sunElevRad
  bounds: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // Solar-aligned ray (horizDot, sideCoord, z): linear in skyDir, exact after normalization.
  @location(0) localRay: vec3<f32>,
};

@group(0) @binding(0) var<uniform> nc: NoctilucentUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;

const NC_AZ_SEGS: u32 = 36u;
const NC_EL_SEGS: u32 = 2u;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let quad = vid / 6u;
  let corner = vid % 6u;
  let azSeg = quad % NC_AZ_SEGS;
  let elSeg = quad / NC_AZ_SEGS;

  var dAzIdx: u32 = 0u;
  var dElIdx: u32 = 0u;
  if (corner == 1u) {
    dAzIdx = 1u;
  } else if (corner == 2u || corner == 4u) {
    dAzIdx = 1u;
    dElIdx = 1u;
  } else if (corner == 5u) {
    dElIdx = 1u;
  }

  let uAz = f32(azSeg + dAzIdx) / f32(NC_AZ_SEGS);
  let vEl = f32(elSeg + dElIdx) / f32(NC_EL_SEGS);

  let dAz = (uAz * 2.0 - 1.0) * nc.bounds.x;
  let cosAz = cos(dAz);
  let sinAz = sin(dAz);
  // Real noctilucent twilight arch peaks over solar azimuth (~23 deg) and tapers cleanly at +/-68 deg wings.
  let archTop = mix(0.15, nc.bounds.z, cosAz * cosAz);
  let elev = mix(nc.bounds.y, archTop, vEl);

  let sunHoriz = vec3<f32>(nc.solarAxes.x, nc.solarAxes.y, 0.0);
  let sunRight = vec3<f32>(nc.solarAxes.z, nc.solarAxes.w, 0.0);
  let horizDir = sunHoriz * cosAz + sunRight * sinAz;
  let cosE = cos(elev);
  let sinE = sin(elev);
  let skyDir = vec3<f32>(horizDir.x * cosE, horizDir.y * cosE, sinE);

  let vFwd = dot(skyDir, nc.camFwd.xyz);
  let vRight = dot(skyDir, nc.camRight.xyz);
  let vUp = dot(skyDir, nc.camUp.xyz);

  // Non-DCE depthTex retention in VS unlocks Metal 3 HW Early-Z (depthCompare: greater-equal at 1e-6).
  let dDims = textureDimensions(depthTex, 0);
  let hasDepthTex = dDims.x > 0u && dDims.y > 0u;
  let zClip = select(0.0, 1e-6 * vFwd, NC_HW_DEPTH);

  var out: VOut;
  if (!hasDepthTex) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.localRay = vec3<f32>(1.0, 0.0, 0.0);
    return out;
  }
  out.pos = vec4<f32>(vRight * nc.camRight.w, vUp * nc.camFwd.w, zClip, vFwd);
  out.localRay = vec3<f32>(cosAz * cosE, sinAz * cosE, sinE);
  return out;
}

fn clampNoctilucentCloudsHdr(raw: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  if (!(maxHdr > 0.0) || !(maxHdr <= 1e20)) {
    return vec3<f32>(0.0);
  }
  let safeR = select(0.0, raw.r, raw.r > 0.0 && raw.r <= 1e20);
  let safeG = select(0.0, raw.g, raw.g > 0.0 && raw.g <= 1e20);
  let safeB = select(0.0, raw.b, raw.b > 0.0 && raw.b <= 1e20);
  let safe = vec3<f32>(safeR, safeG, safeB);
  let peak = max(safe.r, max(safe.g, safe.b));
  return select(safe, safe * (maxHdr / max(peak, 1e-6)), peak > maxHdr);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = nc.params.x;
  if (!(strength > 1e-4) || !(strength <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let lrLen2 = dot(in.localRay, in.localRay);
  if (!(lrLen2 > 1e-12) || !(lrLen2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let lr = in.localRay * inverseSqrt(lrLen2);
  let horizDot = lr.x;
  let sideCoord = lr.y;
  let rayZ = lr.z;

  // Zero-discard additive exits preserve Metal 3 HW Early-Z while emitting exact 0 under one+one blend.
  if (rayZ <= 0.012 || rayZ >= 0.405 || horizDot <= 0.34) {
    return vec4<f32>(0.0);
  }

  // Software depthless fallback; bypassed cleanly when NC_HW_DEPTH hardware Early-Z is active.
  if (!NC_HW_DEPTH) {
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

  // Azimuthal & vertical envelope centered on the solar twilight arch (1 deg..22 deg above horizon).
  let azRatio = sideCoord / max(0.35, horizDot);
  let absAzRatio = abs(azRatio);
  let azEnv = 1.0 - smoothstep(0.65, 2.15, absAzRatio);
  let elevEnv = smoothstep(0.014, 0.068, rayZ) * (1.0 - smoothstep(0.22, 0.395, rayZ));
  let envelope = azEnv * elevEnv;
  if (envelope <= 1e-3) {
    return vec4<f32>(0.0);
  }

  // Perspective projection onto a virtual 82 km mesospheric ice-crystal shell.
  let shellDepth = 1.0 / (rayZ + 0.052);
  let sx = azRatio * shellDepth * 0.46;
  let sy = shellDepth;

  let t = nc.params.y;
  let phase = nc.params.w;
  // Gentle mesospheric wind drift & gravity-wave creep (strictly 0 when animTimeS == 0).
  let driftX = t * 0.018;
  let driftY = t * 0.007;
  let wx = sx + driftX;
  let wy = sy + driftY;

  // Domain warp creating organic sweeping noctilucent wisps & combed ice filaments (4 trig ops total).
  let warpA = sin(wx * 0.68 + wy * 0.52 + phase) * 0.85;
  let warpB = cos(wx * 0.54 - wy * 0.66 + phase * 1.3) * 0.62;

  // 1. Primary sweeping planetary gravity-wave bands (long luminous ribbons across the twilight arch).
  let bandWave = 0.5 + 0.5 * sin(wy * 2.45 + wx * 0.62 + warpA * 1.35 + phase);
  let bandMask = smoothstep(0.32, 0.92, bandWave);
  let bandSharp = bandMask * bandMask;

  // 2. Cross-rippling fine herringbone gravity billows (delicate bright ice-silver filaments).
  let ripple = 0.5 + 0.5 * sin(wx * 4.6 - wy * 3.1 + warpB * 1.9 + warpA * 0.8 + phase * 1.6);
  let filament = smoothstep(0.46, 0.96, ripple);
  let filamentSharp = filament * filament;

  // 3. Soft continuous mesospheric ice veil holding the bands together (reuses domain warp, 0 extra trig).
  let veil = smoothstep(0.16, 0.84, 0.5 + 0.34 * warpA + 0.28 * warpB);
  let density = ncf16(
    (veil * 0.24 + bandSharp * 0.52 + filamentSharp * bandMask * 0.58) * envelope
  );
  if (f32(density) <= 1e-3) {
    return vec4<f32>(0.0);
  }

  // Chromatic noctilucent palette: unmistakable electric cyan-blue with silver-ice wave crests,
  // subtly warmer pale pearl-cyan right along the lowest horizon lip.
  let lowLip = ncf16((1.0 - smoothstep(0.025, 0.11, rayZ)) * (0.4 + 0.6 * nc.starAndWarmth.w));
  let crestMix = ncf16(filamentSharp * bandMask);
  let electricBlue = ncvec3(ncf16(0.20), ncf16(0.62), ncf16(1.16));
  let iceSilver = ncvec3(ncf16(0.64), ncf16(0.90), ncf16(1.18));
  let warmLipTint = ncvec3(ncf16(0.84), ncf16(0.92), ncf16(1.06));

  let baseColor = mix(electricBlue, iceSilver, crestMix * ncf16(0.65));
  let tinted = mix(baseColor, warmLipTint, lowLip * ncf16(0.32));
  let safeStarR = select(1.0, clamp(nc.starAndWarmth.x, 0.0, 2.0), nc.starAndWarmth.x >= 0.0 && nc.starAndWarmth.x <= 1e6);
  let safeStarG = select(1.0, clamp(nc.starAndWarmth.y, 0.0, 2.0), nc.starAndWarmth.y >= 0.0 && nc.starAndWarmth.y <= 1e6);
  let safeStarB = select(1.0, clamp(nc.starAndWarmth.z, 0.0, 2.0), nc.starAndWarmth.z >= 0.0 && nc.starAndWarmth.z <= 1e6);
  let starTint = ncvec3(ncf16(safeStarR), ncf16(safeStarG), ncf16(safeStarB));

  // Gentle vertical brightness lift near the middle of the arch (4 deg..14 deg).
  let archLift = ncf16(0.75 + 0.35 * smoothstep(0.04, 0.16, rayZ));
  let combined = tinted * starTint * density * archLift * ncf16(clamp(strength, 0.0, 2.0) * 0.44);
  let hdr = clampNoctilucentCloudsHdr(vec3<f32>(combined), nc.params.z);
  return vec4<f32>(hdr, 0.0);
}
