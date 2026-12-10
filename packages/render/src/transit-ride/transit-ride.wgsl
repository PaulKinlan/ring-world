// Compressed under-floor tube speed-lines, rim-express weightless halo, and WCAG-clamped
// shadow-square day/night band flicker shader (?flags=transit, docs/tasks/render-transit-ride.md).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

alias trf16 = f32;
alias trvec3 = vec3<f32>;

override TR_USE_SPEC: bool = false;
override TR_IS_RIM: bool = false;
override TR_HAS_STREAKS: bool = true;
override TR_HAS_RIM_HALO: bool = true;
override TR_HAS_FLICKER: bool = true;

struct TransitRideUniforms {
  // x: speedNorm, y: isRimExpress, z: weightlessFactor, w: progress
  params0: vec4<f32>,
  // x: dirSign, y: bandPhaseRad, z: clampedPulseAlpha, w: timeS
  params1: vec4<f32>,
  // x: sunVisible, y: reducedMotion, z: altFactor, w: active
  params2: vec4<f32>,
  // rgb: streak tint, w: tunnel edge glow
  tubeTint: vec4<f32>,
  // rgb: weightless halo tint, w: halo gain
  rimTint: vec4<f32>,
  // rgb: precomputed flicker bandCol * flickerAlpha * wave, w: 0
  bandCol: vec4<f32>,
  // xy: (1 / width, 1 / height), z: aspect, w: 0
  screenScale: vec4<f32>,
  // rgb: tubeTint.rgb * (tubeTint.w * speedNorm * 0.35), w: 0
  rimTubeRgb: vec4<f32>,
  // rgb: tubeTint.rgb * (speedNorm * streakScale), w: 0
  streakTubeRgb: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> tr: TransitRideUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) p: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var out: VOut;
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.p = vec2<f32>(x * tr.screenScale.z, y);
  return out;
}

fn trHash1(n: f32) -> f32 {
  let x = fract(sin(n * 127.1 + 311.7) * 43758.5453123);
  return x;
}

// Returns atan2(y, x) / (2 * pi) + 0.5 directly in [0, 1] using exact degree-11 minimax
// coefficients scaled by 1 / (2 * pi), avoiding per-pixel division and phase shift.
fn trFastAtan2Turns(y: f32, x: f32) -> f32 {
  let ax = abs(x);
  let ay = abs(y);
  let swap = ay > ax;
  let mn = min(ax, ay);
  let mx = max(ax, ay);
  if (mx <= 1e-8) {
    return 0.5;
  }
  let z = mn / mx;
  let z2 = z * z;
  let a = z * (0.15915132 + z2 * (-0.05293867 + z2 * (0.03080340 + z2 * (-0.01853087 + z2 * (0.00838004 - z2 * 0.00186549)))));
  var r = select(a, 0.25 - a, swap);
  r = select(r, 0.5 - r, x < 0.0);
  return select(0.5 + r, 0.5 - r, y < 0.0);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (tr.params2.w < 0.5) {
    return vec4<f32>(0.0);
  }
  // Keep central viewport sightline (r < 0.34, periphMask <= 0.002 for r^2 <= 0.126) crisp.
  let p = in.p;
  let r2 = dot(p, p);
  if (TR_USE_SPEC && !TR_HAS_FLICKER && r2 <= 0.1260) {
    return vec4<f32>(0.0);
  }
  let r = sqrt(r2);
  let periphMask = smoothstep(0.34, 0.92, r);
  let periphH = trf16(periphMask);

  let speedNorm = tr.params0.x;
  let isRim = select(tr.params0.y > 0.5, TR_IS_RIM, TR_USE_SPEC);
  let timeSpeed = tr.params1.w * speedNorm;
  let streakScale = select(1.0, 0.35, tr.params2.y > 0.5);

  var totalRgb = vec3<f32>(0.0);

  // 1. Peripheral compressed-ride radial speed streaks around outer screen edges.
  if ((!TR_USE_SPEC || TR_HAS_STREAKS) && r2 > 0.1260 && speedNorm > 0.01 && streakScale > 0.01) {
    let sectorCount = select(48.0, 64.0, isRim);
    let angNorm = trFastAtan2Turns(p.y, p.x) * sectorCount;
    let sectorLocal = abs(fract(angNorm) - 0.5) * 2.0;

    // 1.0 - smoothstep(0.08, 0.34, sectorLocal) is 0 for sectorLocal >= 0.34 (~66% of sector area).
    if (sectorLocal < 0.34) {
      let sectorId = floor(angNorm);
      let seed0 = trHash1(sectorId);
      let seed1 = trHash1(sectorId + 73.0);
      let streamPos = fract(r * (2.6 + 1.8 * seed1) - timeSpeed * (3.2 + 2.4 * seed0) + seed0);
      if (streamPos > 0.35) {
        let lineMask = (1.0 - smoothstep(0.08, 0.34, sectorLocal)) *
          smoothstep(0.35, 0.95, streamPos) *
          (1.0 - smoothstep(0.95, 1.0, streamPos));

        let streakEnergy = lineMask * periphMask * (0.28 + 0.36 * seed1);
        totalRgb += tr.streakTubeRgb.rgb * streakEnergy;
      }
    }
  }

  // 2. Evacuated tube rim shimmer or weightless anti-spinward arch edge glow.
  if (r2 > 0.3025) {
    let rimEdge = smoothstep(trf16(0.55), trf16(1.25), trf16(r));
    totalRgb += tr.rimTubeRgb.rgb * f32(rimEdge);
    if ((!TR_USE_SPEC || TR_HAS_RIM_HALO) && isRim && tr.rimTint.w > 0.002) {
      let bandArc = trf16(0.65) + trf16(0.35) * cos(trf16(p.x * 1.4 + tr.params1.x * 0.4));
      totalRgb += tr.rimTint.rgb * f32(rimEdge * trf16(tr.rimTint.w) * bandArc);
    }
  }

  // 3. WCAG-safe shadow-square day/night band shimmer across distant/sky depth pixels.
  if ((!TR_USE_SPEC || TR_HAS_FLICKER) && tr.params1.z > 0.002) {
    let sceneDepth = textureLoad(depthTex, vec2<i32>(in.pos.xy), 0);
    // Modulate distant terrain + sky arch (far depth < 0.015), avoiding foreground strobe.
    if (sceneDepth < 0.015) {
      let farMask = trf16(1.0 - smoothstep(0.0, 0.015, sceneDepth));
      totalRgb += tr.bandCol.rgb * f32(farMask * (trf16(0.45) + trf16(0.55) * periphH));
    }
  }

  return vec4<f32>(totalRgb, 0.0);
}
