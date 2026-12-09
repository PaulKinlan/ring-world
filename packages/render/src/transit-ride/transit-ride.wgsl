// Compressed under-floor tube speed-lines, rim-express weightless halo, and WCAG-clamped
// shadow-square day/night band flicker shader (?flags=transit, docs/tasks/render-transit-ride.md).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

const TR_TWO_PI: f32 = 6.283185307179586;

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
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var out: VOut;
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  return out;
}

fn trHash1(n: f32) -> f32 {
  let x = fract(sin(n * 127.1 + 311.7) * 43758.5453123);
  return x;
}

fn trFastAtan2(y: f32, x: f32) -> f32 {
  let ax = abs(x);
  let ay = abs(y);
  let swap = ay > ax;
  let mn = min(ax, ay);
  let mx = max(ax, ay);
  if (mx <= 1e-8) {
    return 0.0;
  }
  let z = mn / mx;
  let z2 = z * z;
  let a = z * (0.99997726 + z2 * (-0.33262347 + z2 * (0.19354346 + z2 * (-0.11643287 + z2 * (0.05265332 - z2 * 0.01172120)))));
  var r = select(a, 1.5707963268 - a, swap);
  r = select(r, 3.1415926536 - r, x < 0.0);
  return select(r, -r, y < 0.0);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (tr.params2.w < 0.5) {
    return vec4<f32>(0.0);
  }
  let uv = in.pos.xy * tr.screenScale.xy;

  // Keep central viewport sightline (r < 0.34) crisp and unobstructed.
  let p = vec2<f32>((uv.x * 2.0 - 1.0) * tr.screenScale.z, 1.0 - uv.y * 2.0);
  let r = length(p);
  let periphMask = smoothstep(0.34, 0.92, r);

  let speedNorm = tr.params0.x;
  let isRim = select(tr.params0.y > 0.5, TR_IS_RIM, TR_USE_SPEC);
  let timeS = tr.params1.w;
  let streakScale = select(1.0, 0.35, tr.params2.y > 0.5);

  var totalRgb = vec3<f32>(0.0);

  // 1. Peripheral compressed-ride radial speed streaks around outer screen edges.
  if ((!TR_USE_SPEC || TR_HAS_STREAKS) && periphMask > 0.002 && speedNorm > 0.01 && streakScale > 0.01) {
    let ang = trFastAtan2(p.y, p.x);
    let sectorCount = select(48.0, 64.0, isRim);
    let angNorm = (ang / TR_TWO_PI + 0.5) * sectorCount;
    let sectorLocal = abs(fract(angNorm) - 0.5) * 2.0;

    // 1.0 - smoothstep(0.08, 0.34, sectorLocal) is 0 for sectorLocal >= 0.34 (~66% of sector area).
    if (sectorLocal < 0.34) {
      let sectorId = floor(angNorm);
      let seed0 = trHash1(sectorId);
      let seed1 = trHash1(sectorId + 73.0);
      let streamPos = fract(r * (2.6 + 1.8 * seed1) - timeS * (3.2 + 2.4 * seed0) * speedNorm + seed0);
      let lineMask = (1.0 - smoothstep(0.08, 0.34, sectorLocal)) *
        smoothstep(0.35, 0.95, streamPos) *
        (1.0 - smoothstep(0.95, 1.0, streamPos));

      let streakEnergy = lineMask * periphMask * (0.28 + 0.36 * seed1);
      totalRgb += tr.streakTubeRgb.rgb * streakEnergy;
    }
  }

  // 2. Evacuated tube rim shimmer or weightless anti-spinward arch edge glow.
  if (periphMask > 0.01 && r > 0.55) {
    let rimEdge = smoothstep(0.55, 1.25, r);
    totalRgb += tr.rimTubeRgb.rgb * rimEdge;
    if ((!TR_USE_SPEC || TR_HAS_RIM_HALO) && isRim && tr.rimTint.w > 0.002) {
      let bandArc = 0.65 + 0.35 * cos(p.x * 1.4 + tr.params1.x * 0.4);
      totalRgb += tr.rimTint.rgb * (rimEdge * tr.rimTint.w * bandArc);
    }
  }

  // 3. WCAG-safe shadow-square day/night band shimmer across distant/sky depth pixels.
  if ((!TR_USE_SPEC || TR_HAS_FLICKER) && tr.params1.z > 0.002) {
    let sceneDepth = textureLoad(depthTex, vec2<i32>(in.pos.xy), 0);
    // Modulate distant terrain + sky arch (far depth < 0.015), avoiding foreground strobe.
    if (sceneDepth < 0.015) {
      let farMask = 1.0 - smoothstep(0.0, 0.015, sceneDepth);
      totalRgb += tr.bandCol.rgb * (farMask * (0.45 + 0.55 * periphMask));
    }
  }

  if (dot(totalRgb, totalRgb) <= 1e-8) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(totalRgb, 0.0);
}
