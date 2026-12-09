// Compressed under-floor tube speed-lines, rim-express weightless halo, and WCAG-clamped
// shadow-square day/night band flicker shader (?flags=transit, docs/tasks/render-transit-ride.md).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

const TR_TWO_PI: f32 = 6.283185307179586;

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

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (tr.params2.w < 0.5) {
    return vec4<f32>(0.0);
  }
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let invDims = 1.0 / vec2<f32>(dims);
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let uv = (vec2<f32>(px) + 0.5) * invDims;
  let aspect = f32(dims.x) * invDims.y;

  // Keep central viewport sightline (r < 0.34) crisp and unobstructed.
  let p = vec2<f32>((uv.x * 2.0 - 1.0) * aspect, 1.0 - uv.y * 2.0);
  let r = length(p);
  let periphMask = smoothstep(0.34, 0.92, r);

  let speedNorm = tr.params0.x;
  let isRim = tr.params0.y > 0.5;
  let timeS = tr.params1.w;
  let streakScale = select(1.0, 0.35, tr.params2.y > 0.5);

  var totalRgb = vec3<f32>(0.0);

  // 1. Peripheral compressed-ride radial speed streaks around outer screen edges.
  if (periphMask > 0.002 && speedNorm > 0.01 && streakScale > 0.01) {
    let ang = atan2(p.y, p.x);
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

      let streakEnergy = lineMask * periphMask * speedNorm * (0.28 + 0.36 * seed1) * streakScale;
      totalRgb += tr.tubeTint.rgb * streakEnergy;
    }
  }

  // 2. Evacuated tube rim shimmer or weightless anti-spinward arch edge glow.
  if (periphMask > 0.01 && r > 0.55) {
    let rimEdge = smoothstep(0.55, 1.25, r);
    totalRgb += tr.tubeTint.rgb * (rimEdge * tr.tubeTint.w * speedNorm * 0.35);
    if (isRim && tr.rimTint.w > 0.002) {
      let bandArc = 0.65 + 0.35 * cos(p.x * 1.4 + tr.params1.x * 0.4);
      totalRgb += tr.rimTint.rgb * (rimEdge * tr.rimTint.w * bandArc);
    }
  }

  // 3. WCAG-safe shadow-square day/night band shimmer across distant/sky depth pixels.
  let flickerAlpha = tr.params1.z;
  if (flickerAlpha > 0.002) {
    let sceneDepth = textureLoad(depthTex, px, 0);
    // Modulate distant terrain + sky arch (far depth < 0.015), avoiding foreground strobe.
    if (sceneDepth < 0.015) {
      let farMask = 1.0 - smoothstep(0.0, 0.015, sceneDepth);
      let wave = 0.5 + 0.5 * cos(tr.params1.y);
      let bandTint = mix(vec3<f32>(0.18, 0.28, 0.52), vec3<f32>(0.92, 0.86, 0.72), tr.params2.x);
      totalRgb += bandTint * (flickerAlpha * wave * farMask * (0.45 + 0.55 * periphMask));
    }
  }

  if (dot(totalRgb, totalRgb) <= 1e-8) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(totalRgb, 0.0);
}
