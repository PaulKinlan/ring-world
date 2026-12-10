// Compressed under-floor tube bulkhead ribs, overhead arched skylight domes, floor maglev guide
// rails, rim-express vacuum track pylons, weightless arch halo, and WCAG-clamped shadow-square
// day/night band flicker shader (?flags=transit, docs/tasks/render-transit-ride.md).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

alias trf16 = f32;
alias trvec3 = vec3<f32>;

const TR_TWO_PI: f32 = 6.283185307179586;
const TR_HDR_CAP: f32 = 0.42;

fn clampTransitRideHdr(rgb: vec3<f32>) -> vec3<f32> {
  let clean = min(select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0)), vec3<f32>(1e20));
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > TR_HDR_CAP) {
    return clean * (TR_HDR_CAP / peak);
  }
  return clean;
}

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
  let periphH = trf16(clamp(periphMask, 0.0, 64.0));

  let speedNorm = tr.params0.x;
  let isRim = select(tr.params0.y > 0.5, TR_IS_RIM, TR_USE_SPEC);
  let animTimeS = tr.streakTubeRgb.w;
  let timeSpeed = animTimeS * speedNorm;
  let streakScale = select(1.0, 0.35, tr.params2.y > 0.5);
  let ribGain = tr.rimTubeRgb.w;
  let skylightGain = tr.bandCol.w;
  let isCylinder = tr.screenScale.w > 0.5;
  let sunVis = tr.params2.x;
  let bandWave = 0.5 + 0.5 * cos(tr.params1.y);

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

  // 2. Evacuated tube bulkhead ribs, overhead arched skylight domes & floor maglev rails (!isRim),
  //    OR anti-spinward rim-wall vacuum track guide pylons (isRim).
  if (r2 > 0.1260 && ribGain > 0.002) {
    let zDepth = 1.85 / max(r, 0.34);
    let dirFlow = select(1.0, tr.params1.x, abs(tr.params1.x) > 0.5);
    let ribScroll = timeSpeed * 3.4 * dirFlow;
    if (!isRim) {
      // 2a. Periodic builder-alloy elliptical bulkhead rings receding down the under-floor tube.
      let ribPhase = fract(zDepth - ribScroll);
      let ribBand = (1.0 - smoothstep(0.0, 0.14, ribPhase)) + smoothstep(0.88, 1.0, ribPhase);
      let archMask = smoothstep(-0.42, 0.35, p.y);
      let ribRgb = select(
        trvec3(trf16(0.92), trf16(0.72), trf16(0.44)),
        trvec3(trf16(0.76), trf16(0.84), trf16(0.94)),
        isCylinder,
      );
      totalRgb += vec3<f32>(
        ribRgb * trf16(clamp(ribBand * archMask * periphMask * ribGain * 0.62, 0.0, 64.0)),
      );

      // 2b. Overhead arched skylight bays showing WCAG-clamped passing day/night light bands.
      if (skylightGain > 0.002 && p.y > 0.16) {
        let crownWidth = 0.72 * p.y + 0.30;
        let crownMask = (1.0 - smoothstep(crownWidth * 0.55, crownWidth, abs(p.x))) *
          smoothstep(0.16, 0.42, p.y);
        if (crownMask > 0.005) {
          let bayPhase = fract(zDepth * 0.5 - ribScroll * 0.5);
          let bayWindow = smoothstep(0.14, 0.26, bayPhase) * (1.0 - smoothstep(0.74, 0.86, bayPhase));
          let skyDayRgb = select(
            trvec3(trf16(1.0), trf16(0.88), trf16(0.68)),
            trvec3(trf16(0.94), trf16(0.92), trf16(0.82)),
            isCylinder,
          );
          let skyNightRgb = trvec3(trf16(0.24), trf16(0.48), trf16(0.86));
          let skyMix = trf16(clamp(sunVis * (0.35 + 0.65 * bandWave), 0.0, 1.0));
          let bayCol = mix(skyNightRgb, skyDayRgb, skyMix);
          totalRgb += vec3<f32>(
            bayCol * trf16(clamp(crownMask * bayWindow * periphMask * skylightGain, 0.0, 64.0)),
          );
        }
      }

      // 2c. Twin lower-floor inductive maglev guide-rails streaming beneath the transit pod.
      if (p.y < -0.18) {
        let railCoord = abs(p.x) / max(-p.y, 0.18);
        let railDist = abs(railCoord - 1.15);
        let railMask = (1.0 - smoothstep(0.03, 0.18, railDist)) * smoothstep(0.18, 0.45, -p.y);
        let railPulse = 0.65 + 0.35 * sin((zDepth * 2.0 - ribScroll * 2.0) * TR_TWO_PI);
        let railRgb = trvec3(trf16(0.30), trf16(0.86), trf16(0.96));
        totalRgb += vec3<f32>(
          railRgb * trf16(clamp(railMask * railPulse * periphMask * ribGain * 0.72, 0.0, 64.0)),
        );
      }
    } else {
      // 2d. Anti-spinward rim-wall vacuum track guide pylons sweeping along lower-side horizon.
      if (p.y < 0.14 && abs(p.x) > 0.36) {
        let pylonPhase = fract(zDepth * 0.75 - ribScroll * 1.15);
        let pylonBand = smoothstep(0.02, 0.12, pylonPhase) * (1.0 - smoothstep(0.12, 0.28, pylonPhase));
        let horizonBand = (1.0 - smoothstep(0.05, 0.55, abs(p.y + 0.24))) *
          smoothstep(0.36, 0.78, abs(p.x));
        let pylonRgb = trvec3(trf16(0.56), trf16(0.88), trf16(1.0));
        totalRgb += vec3<f32>(
          pylonRgb * trf16(clamp(pylonBand * horizonBand * periphMask * ribGain * 0.78, 0.0, 64.0)),
        );
      }
    }
  }

  // 3. Evacuated tube rim shimmer or weightless anti-spinward arch edge glow.
  if (r2 > 0.3025) {
    let rimEdge = smoothstep(trf16(0.55), trf16(1.25), trf16(clamp(r, 0.0, 64.0)));
    totalRgb += tr.rimTubeRgb.rgb * f32(rimEdge);
    if ((!TR_USE_SPEC || TR_HAS_RIM_HALO) && isRim && tr.rimTint.w > 0.002) {
      let bandArc = trf16(0.65) + trf16(0.35) * cos(trf16(clamp(p.x * 1.4 + tr.params1.x * 0.4, -64.0, 64.0)));
      let weightlessCrown = select(
        trf16(1.0),
        trf16(clamp(1.0 + 0.35 * smoothstep(0.05, 0.65, p.y), 0.0, 64.0)),
        tr.params0.z > 0.01,
      );
      let rimGainH = trf16(clamp(tr.rimTint.w, 0.0, 64.0));
      totalRgb += tr.rimTint.rgb * f32(rimEdge * rimGainH * bandArc * weightlessCrown);
    }
  }

  // 4. WCAG-safe shadow-square day/night band shimmer across distant/sky depth pixels (bounds-clamped).
  if ((!TR_USE_SPEC || TR_HAS_FLICKER) && tr.params1.z > 0.002) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x > 0 && dims.y > 0) {
      let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      // Modulate distant terrain + sky arch (far depth < 0.015), avoiding foreground strobe.
      if (sceneDepth < 0.015) {
        let farMask = trf16(clamp(1.0 - smoothstep(0.0, 0.015, sceneDepth), 0.0, 1.0));
        totalRgb += tr.bandCol.rgb * f32(farMask * (trf16(0.45) + trf16(0.55) * periphH));
      }
    }
  }

  let cappedRgb = clampTransitRideHdr(totalRgb);
  let peak = max(cappedRgb.r, max(cappedRgb.g, cappedRgb.b));
  if (peak <= 1e-4) {
    return vec4<f32>(0.0);
  }
  return vec4<f32>(cappedRgb, 0.0);
}
