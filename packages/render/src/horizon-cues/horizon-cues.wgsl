// Diegetic atmospheric Horizon Pull cues (`?flags=horizon-cues`, order 393 = PASS_ORDER.clouds + 83).
// Renders subtle distant atmospheric cues (light shafts, twilight bloom-valley glow, tidal mirror
// shimmer, rising geothermal vapour plumes & circling thermal soarers, distant migration ribbons)
// in one instanced draw call (`draw(6, visible)`) with ZERO HUD diamonds or waypoint arrows.
// Uses premultiplied alpha blending, reversed-Z `greater-equal` depth testing, zero exponential power calls,
// zero fragment derivatives, zero pixel discards (preserving Metal 3 Early-Z), `shader-f16` + `f32`,
// and exact `0`-px `prefers-reduced-motion` freeze.

struct HorizonCueParams {
  // x: animTimeS (frozen when reducedMotion), y: motionScale (0 or 1), z: daylight [0, 1], w: twilightGain [0, 1]
  timing: vec4<f32>,
  // xyz: star/arch light tint (linear), w: serenityGain [0, 1]
  lighting: vec4<f32>,
}

struct HorizonCueInstance {
  // x: relS_m, y: relU_m, z: baseH_m, w: widthM
  posScale: vec4<f32>,
  // x: heightM, y: tintR, z: tintG, w: tintB
  heightTint: vec4<f32>,
  // x: shaderKind (0..5), y: phaseRad, z: gain, w: orbitRadiusOrSpeed
  motionFade: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> hcParams: HorizonCueParams;
@group(0) @binding(2) var<storage, read> hcInstances: array<HorizonCueInstance>;

const HC_HDR_CAP: f32 = 1.6;
const HC_FROZEN_TIME: f32 = 24.5;

fn hcClampHdr(rgb: vec3<f32>) -> hcvec3 {
  let finite = clamp(max(rgb, vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(32.0));
  let peak = max(finite.x, max(finite.y, finite.z));
  let scaled = select(finite, finite * (HC_HDR_CAP / max(peak, 1e-5)), peak > HC_HDR_CAP);
  return hcvec3(hcf16(scaled.x), hcf16(scaled.y), hcf16(scaled.z));
}

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // Local billboard coordinates in `[-1, 1] x [-1, 1]`; kept f32 for exact silhouette smoothsteps.
  @location(0) uv: vec2<f32>,
  // x: shaderKind (0..5), y: gain, z: pulseOrFlap, w: phaseFrac
  @location(1) @interpolate(flat, either) traits: hcvec4,
  // Linear cue tint RGB, w: atmospheric daylight factor
  @location(2) @interpolate(flat, either) tint: hcvec4,
}

@vertex
fn vsHorizonCue(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = hcInstances[iid];
  let kind = inst.motionFade.x;
  let phase = inst.motionFade.y;
  let gain = inst.motionFade.z;
  let orbitParam = inst.motionFade.w;

  if (gain <= 0.005) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let t = select(HC_FROZEN_TIME, hcParams.timing.x, hcParams.timing.y > 0.5);
  var ds = inst.posScale.x;
  var du = inst.posScale.y;
  var baseH = inst.posScale.z;
  let widthM = inst.posScale.w;
  let heightM = inst.heightTint.x;

  // Apply gentle diegetic orbital/drift motion for circling thermal soarers (4) and migration ribbons (5).
  var pulseOrFlap = 1.0;
  if (kind > 3.5 && kind < 4.5) {
    // Circling thermal soarer orbiting around the geothermal updraft column.
    let ang = t * 0.24 + phase;
    ds += cos(ang) * orbitParam;
    du += sin(ang) * orbitParam;
    baseH += sin(ang * 2.0 + phase) * 8.0;
    pulseOrFlap = 0.72 + 0.28 * sin(t * 2.2 + phase);
  } else if (kind > 4.5) {
    // Slow distant ridgeline migration drift.
    let sway = t * 0.18 + phase;
    ds += sin(sway) * orbitParam;
    du += cos(sway * 0.73 + phase) * (orbitParam * 0.55);
    baseH += sin(sway * 1.4) * 5.0;
    pulseOrFlap = 0.65 + 0.35 * sin(t * 3.6 + phase);
  } else if (kind < 0.5) {
    // Monolith light shaft gentle harmonic breathe.
    pulseOrFlap = 0.82 + 0.18 * sin(t * 0.55 + phase);
  } else if (kind < 1.5) {
    // Dusk bloom valley soft bioluminescent shimmer.
    pulseOrFlap = 0.78 + 0.22 * sin(t * 0.42 + phase);
  } else if (kind < 2.5) {
    // Tidal mirror horizon glint wave.
    pulseOrFlap = 0.84 + 0.16 * cos(t * 0.38 + phase);
  } else {
    // Geothermal vapour rise pulse.
    pulseOrFlap = 0.8 + 0.2 * sin(t * 0.75 + phase);
  }

  // Vertical-anchored cues (light shafts, plumes, valley mist) rise above `baseH`;
  // aerial cues (soarers, ribbons) centre around `baseH`.
  let isAnchoredColumn = kind < 3.5;
  let centerH = select(baseH, baseH + heightM * 0.5, isAnchoredColumn);
  let centerCamRel = cylinderCamRelPos(ds, du, centerH, frame.cameraRing.z, frame.ring.x);

  // Build billboard axes: cylindrical vertical columns stay world-up aligned along `+Z` (ring up)
  // while facing horizontally toward the camera; aerial silhouettes face the camera cleanly.
  let vp = frame.viewProj;
  let rawRight = vec3<f32>(vp[0][0], vp[1][0], vp[2][0]);
  let rawUp = vec3<f32>(vp[0][1], vp[1][1], vp[2][1]);
  let camRight = rawRight / max(1e-5, length(rawRight));
  let camUp = rawUp / max(1e-5, length(rawUp));

  let worldUp = vec3<f32>(0.0, 0.0, 1.0);
  let horizVec = vec3<f32>(centerCamRel.x, centerCamRel.y, 0.0);
  let horizLen = length(horizVec);
  let cylRight = select(
    camRight,
    vec3<f32>(-horizVec.y / max(1e-5, horizLen), horizVec.x / max(1e-5, horizLen), 0.0),
    horizLen > 1.0,
  );

  let axisR = select(camRight, cylRight, isAnchoredColumn);
  let axisU = select(camUp, worldUp, isAnchoredColumn);

  var quadUv = vec2<f32>(-1.0, -1.0);
  if (vid == 1u || vid == 2u || vid == 4u) {
    quadUv.x = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    quadUv.y = 1.0;
  }

  let worldPos = centerCamRel + axisR * (quadUv.x * widthM * 0.5) + axisU * (quadUv.y * heightM * 0.5);
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = quadUv;
  out.traits = hcvec4(
    hcf16(clamp(kind, 0.0, 6.0)),
    hcf16(clamp(gain, 0.0, 2.0)),
    hcf16(clamp(pulseOrFlap, 0.0, 2.0)),
    hcf16(fract(phase * 0.15915494)),
  );
  out.tint = hcvec4(
    hcf16(clamp(inst.heightTint.y, 0.0, 1.5)),
    hcf16(clamp(inst.heightTint.z, 0.0, 1.5)),
    hcf16(clamp(inst.heightTint.w, 0.0, 1.5)),
    hcf16(clamp(hcParams.timing.z, 0.0, 1.0)),
  );
  return out;
}

@fragment
fn fsHorizonCue(in: VsOut) -> @location(0) vec4<f32> {
  let uv = in.uv;
  let kind = in.traits.x;
  let gain = in.traits.y;
  let pulse = in.traits.z;
  let phaseFrac = in.traits.w;
  let tint = in.tint.xyz;
  let daylight = in.tint.w;

  // Vertical coordinate v in [0, 1] from base to top.
  let v = clamp(uv.y * 0.5 + 0.5, 0.0, 1.0);
  let ax = abs(uv.x);

  if (kind < hcf16(0.5)) {
    // 0: Resonant Builder Monolith Sanctuary — slender pale atmospheric light column.
    let taper = 0.35 + 0.65 * (1.0 - v * 0.55);
    let core = 1.0 - smoothstep(0.0, 0.34 * taper, ax);
    let sheath = 1.0 - smoothstep(0.05, 0.96 * taper, ax);
    let vertFade = smoothstep(0.0, 0.12, v) * (1.0 - smoothstep(0.32, 1.0, v));
    let mask = hcf16((core * 0.52 + sheath * sheath * 0.34) * vertFade);
    let lum = mask * gain * pulse * hcf16(0.58);
    if (lum <= hcf16(0.002)) {
      return vec4<f32>(0.0);
    }
    let rgb = hcClampHdr(vec3<f32>(tint * lum));
    let alpha = clamp(lum * hcf16(0.32), hcf16(0.0), hcf16(0.28));
    return vec4<f32>(vec3<f32>(rgb), f32(alpha));
  }

  if (kind < hcf16(1.5)) {
    // 1: Dusk Bioluminescent Bloom Valley — rising dome of soft twilight mist glow.
    let dx = uv.x;
    let dy = (v - 0.28) * 1.45;
    let r2 = dx * dx + dy * dy;
    if (r2 >= 1.0) {
      return vec4<f32>(0.0);
    }
    let dome = 1.0 - smoothstep(0.04, 0.98, r2);
    let baseSoft = smoothstep(0.0, 0.2, v);
    let mask = hcf16(dome * dome * baseSoft);
    let lum = mask * gain * pulse * hcf16(0.55);
    let rgb = hcClampHdr(vec3<f32>(tint * lum));
    let alpha = clamp(lum * hcf16(0.36), hcf16(0.0), hcf16(0.32));
    return vec4<f32>(vec3<f32>(rgb), f32(alpha));
  }

  if (kind < hcf16(2.5)) {
    // 2: Tidal Mirror Salt Basin — wide low-altitude specular horizon shimmer veil.
    let horiz = 1.0 - smoothstep(0.08, 0.98, ax);
    let band = smoothstep(0.0, 0.32, v) * (1.0 - smoothstep(0.35, 0.95, v));
    let ripple = 0.85 + 0.15 * sin(uv.x * 12.0 + f32(phaseFrac) * 6.2831853);
    let mask = hcf16(horiz * horiz * band * ripple);
    let sunTint = hcClampHdr(hcParams.lighting.xyz);
    let lum = mask * gain * pulse * hcf16(0.52);
    let rgb = hcClampHdr(vec3<f32>(tint * sunTint * lum));
    let alpha = clamp(lum * hcf16(0.38), hcf16(0.0), hcf16(0.34));
    return vec4<f32>(vec3<f32>(rgb), f32(alpha));
  }

  if (kind < hcf16(3.5)) {
    // 3: Geothermal Updraft Spire — wispy rising mineral vapour column widening aloft.
    let spread = 0.38 + 0.62 * v;
    let wispShift = sin(v * 7.5 + f32(phaseFrac) * 6.2831853) * 0.14 * v;
    let radial = abs(uv.x - wispShift) / max(0.25, spread);
    let col = 1.0 - smoothstep(0.08, 0.98, radial);
    let vert = smoothstep(0.0, 0.14, v) * (1.0 - smoothstep(0.45, 1.0, v));
    let mask = hcf16(col * col * vert);
    let sunBoost = hcf16(0.42 + 0.58 * f32(daylight));
    let lum = mask * gain * pulse * sunBoost * hcf16(0.46);
    if (lum <= hcf16(0.002)) {
      return vec4<f32>(0.0);
    }
    let rgb = hcClampHdr(vec3<f32>(tint * lum));
    let alpha = clamp(lum * hcf16(0.44), hcf16(0.0), hcf16(0.36));
    return vec4<f32>(vec3<f32>(rgb), f32(alpha));
  }

  // 4 & 5: Distant gliding thermal soarer / migration ribbon chevron silhouette.
  let wingCurve = uv.y - (ax * ax * 0.38 - 0.12) * f32(pulse);
  let wingThick = mix(0.26, 0.08, smoothstep(0.0, 0.92, ax));
  let spanMask = 1.0 - smoothstep(0.68, 0.98, ax);
  let bodyMask = 1.0 - smoothstep(wingThick * 0.45, wingThick, abs(wingCurve));
  let silhouette = hcf16(spanMask * bodyMask);
  if (silhouette <= hcf16(0.02)) {
    return vec4<f32>(0.0);
  }
  let alpha = clamp(silhouette * gain * hcf16(0.72), hcf16(0.0), hcf16(0.76));
  let lit = hcClampHdr(vec3<f32>(tint * (hcf16(0.35) + daylight * hcf16(0.65)) * alpha));
  return vec4<f32>(vec3<f32>(lit), f32(alpha));
}
