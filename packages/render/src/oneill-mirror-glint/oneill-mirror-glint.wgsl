// O'Neill Cylinder 45-Degree External Solar Mirror Specular Sky-Glint & Window-Mullion Light Bands
// (`?flags=oneill-mirror-glint`, unused order 371 = PASS_ORDER.clouds + 61).
// Prepended with optional float16 precision alias + FRAME_UNIFORMS_WGSL in pass.ts.
// Projects a luminous 45-degree external hinged solar-mirror specular reflection sheen and parallel
// truss-bay window-mullion light bands STRICTLY inside the 3 transparent 60-degree glass window strips
// on open-sky pixels (sceneDepth <= 1e-6), with exact 0 bleed onto land strips, terrain, or end-caps.
// Left-handed Arcward camera basis, zero exponential power calls, zero fragment derivatives,
// WCAG-calm 0.24 HDR additive cap, and exact 0-byte reducedMotion freeze.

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
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u));
  let ndc = p * 2.0 - 1.0;
  var out: VOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.ndc = ndc;
  return out;
}

// Strict Option B transparent window-strip mask: exact 0 on land strips (ph in [0.0, 0.515])
// and retaining lips (ph >= 0.985); smooth 1 across the open 60-degree glass window bays.
fn mgWindowMask(sNorm: f32, bandPairs: f32) -> f32 {
  if (bandPairs < 0.5) {
    return 0.0;
  }
  let ph = fract(sNorm * bandPairs);
  return smoothstep(0.515, 0.555, ph) * (1.0 - smoothstep(0.945, 0.985, ph));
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

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let strength = mg.cyl1.w;
  if (strength <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Left-handed Arcward camera ray reconstruction matching frame/camera.ts verbatim.
  let rawDir =
    mg.camFwd.xyz +
    mg.camRight.xyz * (in.ndc.x * mg.camRight.w) +
    mg.camUp.xyz * (in.ndc.y * mg.camFwd.w);
  let dirLen2 = dot(rawDir, rawDir);
  if (dirLen2 <= 1e-12) {
    return vec4<f32>(0.0);
  }
  let dir = rawDir * inverseSqrt(dirLen2);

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
  if (winMask <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let uHull = u0Norm + hit.tHull * dir.y * rOverHalfW;
  let capFade = 1.0 - smoothstep(0.86, 0.99, abs(uHull));
  if (capFade <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Strictly open-sky reversed-Z depth gate: terrain, foreground hills & land strips keep exact 0 bleed.
  let depthDimsI = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDimsI.x > 0 && depthDimsI.y > 0) {
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDimsI - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (sceneDepth > 1e-6) {
      return vec4<f32>(0.0);
    }
  }

  // Local window-strip phase in [0, 1] across the 60-degree glass bay (0.5 = mid-span of window).
  let stripPh = fract(sNorm * bandPairs);
  let winU = clamp((stripPh - 0.5) * 2.0, 0.0, 1.0);
  let animT = mg.anim0.x;
  let phase = mg.anim0.y;
  let bayCount = mg.mullionCol.a;

  // 1. 45-degree external solar-mirror specular reflection sheen across the glass bay.
  // Mirror hinge angle shifts the specular centerline gently with solar elevation & subtle axial drift.
  let glintCenter = 0.50 + 0.14 * sin(mg.mirrorCol.a * 1.4 + uHull * 1.2 + phase * 0.25);
  let dStrip = winU - glintCenter;
  let mirrorSheen = exp(-dStrip * dStrip * 14.0);
  let axialMirrorSwell =
    0.72 +
    0.28 * cos(uHull * 2.6 - mg.mirrorCol.a * 1.2 + animT * 0.06) *
      (0.86 + 0.14 * sin(winU * 6.2831853 + animT * 0.09 + phase));

  // 2. Parallel structural truss-bay window-mullion light bands & longitudinal glazing purlin glints.
  let axialRib = 0.5 + 0.5 * cos(uHull * bayCount * MG_TWO_PI);
  let axialBand = smoothstep(0.82, 0.992, axialRib);
  let purlinRib = 0.5 + 0.5 * cos(winU * 6.0 * MG_TWO_PI);
  let purlinGlint = smoothstep(0.88, 0.995, purlinRib);
  let mullionShimmer = 0.78 + 0.22 * sin(uHull * 9.0 + winU * 7.0 + phase + animT * 0.12);

  let mirrorTerm = mg_vec3(mg.mirrorCol.rgb) * mg_f(mirrorSheen * axialMirrorSwell * 0.74);
  let mullionTerm =
    mg_vec3(mg.mullionCol.rgb) *
    mg_f((axialBand * 0.58 + purlinGlint * 0.34) * (0.45 + 0.55 * mirrorSheen) * mullionShimmer);

  let maxHdr = mg.camUp.w;
  let scale = strength * winMask * capFade * 0.28;
  let finalRgb = min((vec3<f32>(mirrorTerm) + vec3<f32>(mullionTerm)) * scale, vec3<f32>(maxHdr));
  return vec4<f32>(finalRgb, 0.0);
}
