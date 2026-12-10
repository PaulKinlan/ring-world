// Compressed under-floor tube bulkhead ribs, overhead arched skylight domes, floor maglev guide
// rails, rim-express vacuum track pylons, weightless arch halo, and WCAG-clamped shadow-square
// day/night band flicker shader (?flags=transit, docs/tasks/render-transit-ride.md).
// Prepended with FRAME_UNIFORMS_WGSL and tr_f/tr_v2/tr_v3 aliases in pass.ts.

const TR_TWO_PI: f32 = 6.283185307179586;
const TR_HDR_CAP: f32 = 0.42;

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
  // rgb: precomputed flicker bandCol * flickerAlpha * wave, w: skylightGain
  bandCol: vec4<f32>,
  // xy: (1 / width, 1 / height), z: aspect, w: isCylinder (1 on O'Neill caps, 0 open ring)
  screenScale: vec4<f32>,
  // rgb: tubeTint.rgb * (tubeTint.w * speedNorm * 0.35), w: ribGain (tube ribs / rim track pylons)
  rimTubeRgb: vec4<f32>,
  // rgb: tubeTint.rgb * (speedNorm * streakScale), w: animTimeS (0 when reducedMotion)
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
  let animTimeS = tr.streakTubeRgb.w;
  let streakScale = select(1.0, 0.35, tr.params2.y > 0.5);
  let ribGain = tr.rimTubeRgb.w;
  let skylightGain = tr.bandCol.w;
  let isCylinder = tr.screenScale.w > 0.5;
  let sunVis = tr.params2.x;
  let bandWave = 0.5 + 0.5 * cos(tr.params1.y);

  var totalRgb = tr_v3(tr_f(0.0));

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
      let streamPos = fract(r * (2.6 + 1.8 * seed1) - animTimeS * (3.2 + 2.4 * seed0) * speedNorm + seed0);
      let lineMask = (1.0 - smoothstep(0.08, 0.34, sectorLocal)) *
        smoothstep(0.35, 0.95, streamPos) *
        (1.0 - smoothstep(0.95, 1.0, streamPos));

      let streakEnergy = lineMask * periphMask * (0.28 + 0.36 * seed1);
      totalRgb += tr_v3(tr.streakTubeRgb.rgb) * tr_f(streakEnergy);
    }
  }

  // 2. Evacuated tube bulkhead ribs, overhead arched skylight domes & floor maglev rails (!isRim),
  //    OR anti-spinward rim-wall vacuum track guide pylons (isRim).
  if (periphMask > 0.005 && ribGain > 0.002) {
    let zDepth = 1.85 / max(r, 0.34);
    let dirFlow = select(1.0, tr.params1.x, abs(tr.params1.x) > 0.5);
    let ribScroll = animTimeS * (3.4 * speedNorm) * dirFlow;
    if (!isRim) {
      // 2a. Periodic builder-alloy elliptical bulkhead rings receding down the under-floor tube.
      let ribPhase = fract(zDepth - ribScroll);
      let ribBand = (1.0 - smoothstep(0.0, 0.14, ribPhase)) + smoothstep(0.88, 1.0, ribPhase);
      let archMask = smoothstep(-0.42, 0.35, p.y);
      let ribRgb = select(
        tr_v3(tr_f(0.92), tr_f(0.72), tr_f(0.44)),
        tr_v3(tr_f(0.76), tr_f(0.84), tr_f(0.94)),
        isCylinder,
      );
      totalRgb += ribRgb * tr_f(ribBand * archMask * periphMask * ribGain * 0.62);

      // 2b. Overhead arched skylight bays showing WCAG-clamped passing day/night light bands.
      if (skylightGain > 0.002 && p.y > 0.16) {
        let crownWidth = 0.72 * p.y + 0.30;
        let crownMask = (1.0 - smoothstep(crownWidth * 0.55, crownWidth, abs(p.x))) *
          smoothstep(0.16, 0.42, p.y);
        if (crownMask > 0.005) {
          let bayPhase = fract(zDepth * 0.5 - ribScroll * 0.5);
          let bayWindow = smoothstep(0.14, 0.26, bayPhase) * (1.0 - smoothstep(0.74, 0.86, bayPhase));
          let skyDayRgb = select(
            tr_v3(tr_f(1.0), tr_f(0.88), tr_f(0.68)),
            tr_v3(tr_f(0.94), tr_f(0.92), tr_f(0.82)),
            isCylinder,
          );
          let skyNightRgb = tr_v3(tr_f(0.24), tr_f(0.48), tr_f(0.86));
          let skyMix = clamp(sunVis * (0.35 + 0.65 * bandWave), 0.0, 1.0);
          let bayCol = mix(skyNightRgb, skyDayRgb, tr_f(skyMix));
          totalRgb += bayCol * tr_f(crownMask * bayWindow * periphMask * skylightGain);
        }
      }

      // 2c. Twin lower-floor inductive maglev guide-rails streaming beneath the transit pod.
      if (p.y < -0.18) {
        let railCoord = abs(p.x) / max(-p.y, 0.18);
        let railDist = abs(railCoord - 1.15);
        let railMask = (1.0 - smoothstep(0.03, 0.18, railDist)) * smoothstep(-0.18, -0.45, p.y);
        let railPulse = 0.65 + 0.35 * sin((zDepth * 2.0 - ribScroll * 2.0) * TR_TWO_PI);
        let railRgb = tr_v3(tr_f(0.30), tr_f(0.86), tr_f(0.96));
        totalRgb += railRgb * tr_f(railMask * railPulse * periphMask * ribGain * 0.72);
      }
    } else {
      // 2d. Anti-spinward rim-wall vacuum track guide pylons sweeping along lower-side horizon.
      if (p.y < 0.14 && abs(p.x) > 0.36) {
        let pylonPhase = fract(zDepth * 0.75 - ribScroll * 1.15);
        let pylonBand = smoothstep(0.02, 0.12, pylonPhase) * (1.0 - smoothstep(0.12, 0.28, pylonPhase));
        let horizonBand = (1.0 - smoothstep(0.05, 0.55, abs(p.y + 0.24))) *
          smoothstep(0.36, 0.78, abs(p.x));
        let pylonRgb = tr_v3(tr_f(0.56), tr_f(0.88), tr_f(1.0));
        totalRgb += pylonRgb * tr_f(pylonBand * horizonBand * periphMask * ribGain * 0.78);
      }
    }
  }

  // 3. Evacuated tube rim shimmer or weightless anti-spinward arch edge glow.
  if (periphMask > 0.01 && r > 0.55) {
    let rimEdge = smoothstep(0.55, 1.25, r);
    totalRgb += tr_v3(tr.rimTubeRgb.rgb) * tr_f(rimEdge);
    if ((!TR_USE_SPEC || TR_HAS_RIM_HALO) && isRim && tr.rimTint.w > 0.002) {
      let bandArc = 0.65 + 0.35 * cos(p.x * 1.4 + tr.params1.x * 0.4);
      let weightlessCrown = select(1.0, 1.0 + 0.35 * smoothstep(0.05, 0.65, p.y), tr.params0.z > 0.01);
      totalRgb += tr_v3(tr.rimTint.rgb) * tr_f(rimEdge * tr.rimTint.w * bandArc * weightlessCrown);
    }
  }

  // 4. WCAG-safe shadow-square day/night band shimmer across distant/sky depth pixels.
  if ((!TR_USE_SPEC || TR_HAS_FLICKER) && tr.params1.z > 0.002) {
    let sceneDepth = textureLoad(depthTex, vec2<i32>(in.pos.xy), 0);
    // Modulate distant terrain + sky arch (far depth < 0.015), avoiding foreground strobe.
    if (sceneDepth < 0.015) {
      let farMask = 1.0 - smoothstep(0.0, 0.015, sceneDepth);
      totalRgb += tr_v3(tr.bandCol.rgb) * tr_f(farMask * (0.45 + 0.55 * periphMask));
    }
  }

  let outRgb = vec3<f32>(totalRgb);
  let peak = max(outRgb.r, max(outRgb.g, outRgb.b));
  if (peak <= 1e-4) {
    return vec4<f32>(0.0);
  }
  let clampedRgb = outRgb * min(1.0, TR_HDR_CAP / peak);
  return vec4<f32>(clampedRgb, 0.0);
}
