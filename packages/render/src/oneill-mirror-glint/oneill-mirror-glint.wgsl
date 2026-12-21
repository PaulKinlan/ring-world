// O'Neill Cylinder 45-Degree External Solar Mirror Specular Sky-Glint & Window-Mullion Light Bands
// (`?flags=oneill-mirror-glint`, unused order 371 = PASS_ORDER.clouds + 61).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Projects a luminous 45-degree external hinged solar-mirror specular reflection sheen and parallel
// truss-bay window-mullion light bands STRICTLY inside the 3 transparent 60-degree glass window strips
// on open-sky pixels (sceneDepth <= 1e-6), with exact 0 bleed onto land strips, terrain, or end-caps.
// Left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.24 HDR additive cap, and exact 0-byte reducedMotion freeze.

override MG_HW_DEPTH: bool = false;

const MG_INV_TWO_PI: f32 = 0.15915494309;
const MG_TWO_PI: f32 = 6.28318530718;

struct OneillMirrorGlintUniforms {
  // xyz: camFwd, w: tanHalfY
  camFwd: vec4<f32>,
  // xyz: camRight, w: tanHalfX
  camRight: vec4<f32>,
  // xyz: camUp, w: maxHdr (0.24)
  camUp: vec4<f32>,
  // x: rc (1 - h/R), y: cCyl (eh*(2-eh)), z: u0Norm, w: halfWOverR
  cyl0: vec4<f32>,
  // x: rOverHalfW, y: camSNorm, z: bandPairs (>=1), w: strength
  cyl1: vec4<f32>,
  // rgb: warm solar-gold mirror specular sheen color, a: sunElevRad
  mirrorCol: vec4<f32>,
  // rgb: crisp pearl-silver window-mullion highlight color, a: bayCount (18)
  mullionCol: vec4<f32>,
  // x: animTimeS (0 when reducedMotion), y: seedPhase, z: reducedMotionFlag, w: reserved
  anim0: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> mg: OneillMirrorGlintUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) rawDir: vec3<f32>,
  @location(1) @interpolate(flat, either) phases: vec4<f32>,
};

fn wrapTauMG(x: f32) -> f32 {
  return fract(x * MG_INV_TWO_PI) * MG_TWO_PI;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  let depthMissing = depthDims.x <= 0 || depthDims.y <= 0;
  let outZ = select(select(0.0, 1e-6, MG_HW_DEPTH), 2.0, depthMissing);
  let animT = mg.anim0.x;
  let phase = mg.anim0.y;
  let sunElev = mg.mirrorCol.a;
  var out: VOut;
  out.pos = vec4<f32>(ndc, outZ, 1.0);
  out.rawDir =
    mg.camFwd.xyz +
    mg.camRight.xyz * (ndc.x * mg.camRight.w) +
    mg.camUp.xyz * (ndc.y * mg.camFwd.w);
  out.phases = vec4<f32>(
    wrapTauMG(sunElev * 1.4 + phase * 0.25),
    wrapTauMG(-sunElev * 1.2 + animT * 0.06),
    wrapTauMG(animT * 0.09 + phase),
    wrapTauMG(phase + animT * 0.12),
  );
  return out;
}

// Strict Option B transparent window-strip mask: exact 0 on land strips (ph in [0.0, 0.515])
// and retaining lips (ph >= 0.985); smooth 1 across the open 60-degree glass window bays.
fn mgWindowMask(sNorm: f32, bandPairs: f32) -> mg_f {
  if (bandPairs < 0.5) {
    return mg_f(0.0);
  }
  let ph = fract(sNorm * bandPairs);
  return mg_f(smoothstep(0.515, 0.555, ph) * (1.0 - smoothstep(0.945, 0.985, ph)));
}

struct MgCylHit {
  tHull: f32,
  hitCap: bool,
  valid: bool,
};

// Exact analytic ray intersection with the closed cylinder barrel (tHull) vs end-caps (tCap).
fn mgCylinderHit(dir: vec3<f32>) -> MgCylHit {
  let rc = mg.cyl0.x;
  let cCyl = mg.cyl0.y;
  let u0Norm = mg.cyl0.z;
  let halfWOverR = mg.cyl0.w;

  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  var tHull: f32 = 1e6;
  if (a > 1e-8) {
    let disc = max(b * b + a * cCyl, 0.0);
    let sq = sqrt(disc);
    if (cCyl >= 0.0) {
      let t = select(cCyl / max(sq - b, 1e-12), (b + sq) / a, b >= 0.0);
      if (t > 0.0) {
        tHull = t;
      }
    } else if (b > 0.0) {
      let t = (-cCyl) / max(b + sq, 1e-12);
      if (t > 0.0) {
        tHull = t;
      }
    }
  }

  var tCap: f32 = 1e6;
  if (abs(dir.y) > 1e-6 && abs(u0Norm) <= 1.0) {
    let outSign = select(-1.0, 1.0, dir.y > 0.0);
    let t = ((outSign - u0Norm) * halfWOverR) / dir.y;
    if (t > 0.0) {
      tCap = t;
    }
  }

  let hitCap = tCap < tHull;
  let valid = tHull < 1e5 && !hitCap;
  return MgCylHit(tHull, hitCap, valid);
}

// IEEE-754 NaN/+Inf-safe hue-preserving f32 HDR cap (avoids Metal 3 f16 min NaN & hue skew).
fn clampMirrorGlintHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeMax = select(0.24, clamp(maxHdr, 0.0, 64.0), maxHdr >= 0.0 && maxHdr <= 1e20);
  let finite = min(select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0)), vec3<f32>(1e20));
  let peak = max(finite.r, max(finite.g, finite.b));
  if (peak > safeMax && peak > 1e-6) {
    return finite * (safeMax / peak);
  }
  return finite;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strengthF32 = clamp(select(0.0, mg.cyl1.w, mg.cyl1.w >= 0.0), 0.0, 64.0);
  let strength = mg_f(strengthF32);
  if (strength <= mg_f(1e-4)) {
    return vec4<f32>(0.0);
  }

  let dirLen2 = dot(in.rawDir, in.rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = in.rawDir * inverseSqrt(dirLen2);

  // Analytic barrel intersection BEFORE reading depthTex: exact 0 on end-caps and outside glass strips!
  let hit = mgCylinderHit(dir);
  if (!hit.valid || hit.tHull <= 0.02) {
    return vec4<f32>(0.0);
  }

  let rc = mg.cyl0.x;
  let u0Norm = mg.cyl0.z;
  let rOverHalfW = mg.cyl1.x;
  let camSNorm = mg.cyl1.y;
  let bandPairs = mg.cyl1.z;

  let qx = hit.tHull * dir.x;
  let qz = hit.tHull * dir.z - rc;
  let phi = atan2(qx, -qz);
  let sNorm = fract(camSNorm + phi * MG_INV_TWO_PI);
  let winMask = mgWindowMask(sNorm, bandPairs);
  if (winMask <= mg_f(1e-4)) {
    return vec4<f32>(0.0);
  }

  let uHull = u0Norm + hit.tHull * dir.y * rOverHalfW;
  let capFade = mg_f(1.0 - smoothstep(0.86, 0.99, abs(uHull)));
  if (capFade <= mg_f(1e-4)) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: hardware Early-Z handles MG_HW_DEPTH=1; keep software fallback for depthless passes.
  if (!MG_HW_DEPTH) {
    let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDimsI.x > 0 && depthDimsI.y > 0) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (sceneDepth > 1e-6) {
        return vec4<f32>(0.0);
      }
    }
  }

  // Local window-strip phase in [0, 1] across the 60-degree glass bay (0.5 = mid-span of window).
  let stripPh = fract(sNorm * bandPairs);
  let winU = clamp((stripPh - 0.5) * 2.0, 0.0, 1.0);
  let bayCount = mg.mullionCol.a;

  // 1. 45-degree external solar-mirror specular reflection sheen across the glass bay.
  // Mirror hinge angle shifts the specular centerline gently with solar elevation & subtle axial drift.
  let glintCenter = 0.50 + 0.14 * sin(uHull * 1.2 + in.phases.x);
  let dStrip = mg_f(winU - glintCenter);
  let mirrorSheen = exp2(-dStrip * dStrip * mg_f(20.197729));
  let axialMirrorSwell =
    mg_f(0.72) +
    mg_f(0.28 * cos(uHull * 2.6 + in.phases.y)) *
      mg_f(0.86 + 0.14 * sin(winU * MG_TWO_PI + in.phases.z));

  // 2. Parallel structural truss-bay window-mullion light bands & longitudinal glazing purlin glints.
  let axialRib = mg_f(0.5 + 0.5 * cos(fract(uHull * bayCount) * MG_TWO_PI));
  let axialBand = smoothstep(mg_f(0.82), mg_f(0.992), axialRib);
  let purlinRib = mg_f(0.5 + 0.5 * cos(fract(winU * 6.0) * MG_TWO_PI));
  let purlinGlint = smoothstep(mg_f(0.88), mg_f(0.995), purlinRib);
  let mullionShimmer = mg_f(
    0.78 + 0.22 * sin(fract((uHull * 9.0 + winU * 7.0) * MG_INV_TWO_PI) * MG_TWO_PI + in.phases.w),
  );

  let mirrorRgbSafe = clamp(
    select(vec3<f32>(0.0), mg.mirrorCol.rgb, mg.mirrorCol.rgb >= vec3<f32>(0.0)),
    vec3<f32>(0.0),
    vec3<f32>(64.0),
  );
  let mullionRgbSafe = clamp(
    select(vec3<f32>(0.0), mg.mullionCol.rgb, mg.mullionCol.rgb >= vec3<f32>(0.0)),
    vec3<f32>(0.0),
    vec3<f32>(64.0),
  );
  let mirrorTerm =
    mg_vec3(mg_f(mirrorRgbSafe.x), mg_f(mirrorRgbSafe.y), mg_f(mirrorRgbSafe.z)) *
    (mirrorSheen * axialMirrorSwell * mg_f(0.74));
  let mullionTerm =
    mg_vec3(mg_f(mullionRgbSafe.x), mg_f(mullionRgbSafe.y), mg_f(mullionRgbSafe.z)) *
    ((axialBand * mg_f(0.58) + purlinGlint * mg_f(0.34)) *
      (mg_f(0.45) + mg_f(0.55) * mirrorSheen) *
      mullionShimmer);

  let scale = strength * winMask * capFade * mg_f(0.28);
  let rawRgb = (mirrorTerm + mullionTerm) * scale;
  let finalRgb = clampMirrorGlintHdr(
    vec3<f32>(f32(rawRgb.x), f32(rawRgb.y), f32(rawRgb.z)),
    mg.camUp.w,
  );
  return vec4<f32>(finalRgb, 0.0);
}
