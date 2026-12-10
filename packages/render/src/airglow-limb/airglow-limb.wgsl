// Nocturnal Orbital Airglow Limb (`?flags=airglow-limb`):
// 557.7 nm emerald-green atomic oxygen airglow band topped by a fine 589 nm amber-gold sodium/OH upper fringe.
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Strictly open-sky depth-gated (hardware Early-Z `greater-equal` at `z = 1e-6` when
// `AG_HW_DEPTH = true`, `textureLoad(depthTex)` fallback when `false`),
// tight integer-pixel-snapped 2-triangle horizon quad (`6` verts) enclosing `dir.z in [-0.02, 0.32]`,
// left-handed Arcward camera basis, 0-`atan2` Chebyshev gravity wave + `exp2`, zero fragment derivatives,
// WCAG-calm 0.16 HDR additive cap, and exact 0-byte reducedMotion freeze.

override AG_HW_DEPTH: bool = false;

struct AirglowLimbUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: maxHdr (0.16)
  camUp: vec4<f32>,
  // x: strength [0, 1], y: animTimeS (0 when reducedMotion), z: seedPhase, w: reducedMotionFlag
  params0: vec4<f32>,
  // rgb: 557.7 nm emerald-green airglow color, a: greenCenterDeg (3.4)
  greenCol: vec4<f32>,
  // rgb: 589.3 nm amber-gold upper fringe color, a: amberCenterDeg (6.6)
  amberCol: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ag: AirglowLimbUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawDir: vec3<f32>,
  @location(1) @interpolate(flat) lonSC: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  // Query depthTex dims in VS so Metal 3 schedules Early-Z cleanly, and snap a tight horizon quad to pixel rows.
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  let depthMissing = depthDims.x <= 0 || depthDims.y <= 0;
  let strength = ag.params0.x;
  let inactive = depthMissing || !(strength > 1e-4) || !(strength <= 1e20);
  let outZ = select(0.0, 1e-6, AG_HW_DEPTH);
  let pLon = ag.params0.z + ag.params0.y * 0.11;
  var out: VOut;
  out.lonSC = vec4<f32>(cos(pLon), sin(pLon), ag.params0.y * 0.08, 0.0);
  let f = ag.camFwd.xyz;
  if (inactive) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.rawDir = f;
    return out;
  }

  let rxVec = ag.camRight.xyz * ag.camRight.w;
  let uyVec = ag.camUp.xyz * ag.camFwd.w;
  let c00 = f - rxVec - uyVec;
  let c10 = f + rxVec - uyVec;
  let c01 = f - rxVec + uyVec;
  let c11 = f + rxVec + uyVec;
  let maxLen = sqrt(max(max(dot(c00, c00), dot(c10, c10)), max(dot(c01, c01), dot(c11, c11))));
  let rxAbs = abs(rxVec.z);
  let uy = uyVec.z;
  var by0 = -1.0;
  var by1 = 1.0;
  if (abs(uy) > 0.05) {
    let loZ = -0.0205 * maxLen - rxAbs;
    let hiZ = 0.3205 * maxLen + rxAbs;
    let yA = (loZ - f.z) / uy;
    let yB = (hiZ - f.z) / uy;
    let rawY0 = max(-1.0, min(yA, yB));
    let rawY1 = min(1.0, max(yA, yB));
    if (rawY0 >= rawY1) {
      out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
      out.rawDir = f;
      return out;
    }
    let dimsF = vec2<f32>(depthDims);
    let py0 = floor((rawY0 * 0.5 + 0.5) * dimsF.y);
    let py1 = ceil((rawY1 * 0.5 + 0.5) * dimsF.y);
    by0 = (py0 / dimsF.y) * 2.0 - 1.0;
    by1 = (py1 / dimsF.y) * 2.0 - 1.0;
  }
  var ndc = vec2<f32>(-1.0, by0);
  if (vid == 1u || vid == 3u || vid == 4u) {
    ndc.x = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    ndc.y = by1;
  }
  out.pos = vec4<f32>(ndc, outZ, 1.0);
  out.rawDir = f + rxVec * ndc.x + uyVec * ndc.y;
  return out;
}

fn clampAirglowLimbHdr(raw: vec3<f32>, maxHdr: f32) -> vec3<f32> {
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
  let strength = ag.params0.x;
  if (!(strength > 1e-4) || !(strength <= 1e20)) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let dirLen2 = dot(in.rawDir, in.rawDir);
  if (!(dirLen2 > 1e-12) || !(dirLen2 <= 1e20)) {
    return vec4<f32>(0.0);
  }
  let dir = in.rawDir * inverseSqrt(dirLen2);

  // Fast elevation early-out BEFORE reading depthTex: airglow limb sits cleanly in 0..16 deg above horizon.
  if (dir.z <= -0.02 || dir.z >= 0.32) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z handles readOnlyDepth; depthless loads depthTex.
  if (!AG_HW_DEPTH) {
    let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDimsI.x > 0 && depthDimsI.y > 0) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (sceneDepth > 1e-6) {
        return vec4<f32>(0.0);
      }
    }
  }

  let horizonMask = ag_f(smoothstep(-0.015, 0.015, dir.z));
  let elevDegF = max(dir.z, 0.0) * 57.2957795;
  let elevDeg = ag_f(elevDegF);

  // Gentle mesospheric gravity-wave modulation along horizon azimuth (Chebyshev 5 replaces atan2 + sin).
  let hLen2 = dir.x * dir.x + dir.y * dir.y;
  let invH = inverseSqrt(max(hLen2, 1e-10));
  let c1 = ag_f(dir.x * invH);
  let s1 = ag_f(dir.y * invH);
  let c2 = c1 * c1 - s1 * s1;
  let s2 = ag_f(2.0) * c1 * s1;
  let c4 = c2 * c2 - s2 * s2;
  let s4 = ag_f(2.0) * c2 * s2;
  let c5 = c4 * c1 - s4 * s1;
  let s5 = s4 * c1 + c4 * s1;
  let sinAz5 = s5 * ag_f(in.lonSC.x) + c5 * ag_f(in.lonSC.y);
  let cosLat = ag_f(cos(elevDegF * 0.75 - in.lonSC.z));
  let gravWave = ag_f(0.84) + ag_f(0.16) * sinAz5 * cosLat;

  // 1. 557.7 nm emerald-green atomic oxygen airglow band (lower primary van Rhijn limb).
  let dGreen = elevDeg - ag_f(ag.greenCol.a);
  let greenBand = exp2(-(dGreen * dGreen) * ag_f(0.19 * 1.4426950)) *
    (ag_f(1.0) - smoothstep(ag_f(8.5), ag_f(14.0), elevDeg));

  // 2. 589.3 nm sodium/OH amber-gold upper fringe hovering above the emerald band.
  let dAmber = elevDeg - ag_f(ag.amberCol.a);
  let amberFringe = exp2(-(dAmber * dAmber) * ag_f(0.34 * 1.4426950)) *
    smoothstep(ag_f(3.8), ag_f(5.4), elevDeg) *
    (ag_f(1.0) - smoothstep(ag_f(10.5), ag_f(15.5), elevDeg));

  let safeGreen = ag_vec3(clamp(ag.greenCol.rgb, vec3<f32>(0.0), vec3<f32>(2.0)));
  let safeAmber = ag_vec3(clamp(ag.amberCol.rgb, vec3<f32>(0.0), vec3<f32>(2.0)));
  let rgb =
    safeGreen * (greenBand * ag_f(0.92)) +
    safeAmber * (amberFringe * ag_f(0.68));

  let scale = clamp(strength, 0.0, 2.0) * f32(horizonMask) * f32(gravWave);
  let capped = clampAirglowLimbHdr(vec3<f32>(rgb) * scale, ag.camUp.w);
  return vec4<f32>(capped, 0.0);
}
