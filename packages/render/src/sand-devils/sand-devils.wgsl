// Sunbaked desert dust devils & windblown sand-crest veils (`?flags=sand-devils`, order 306).
// Single instanced draw call (`draw(6, visible)`) of upright cylindrical-billboard quads using
// exact `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`) and algebraic Henyey-Greenstein forward Mie
// scatter (`g = 0.56`). Premultiplied alpha blending, reversed-Z `depthCompare: 'greater-equal'`
// (`depthWriteEnabled: false`), `shader-f16` + `f32`, zero exponential power calls, zero fragment
// derivatives, all `smoothstep(lo < hi)`, WCAG-calm alpha cap, exact `0`-px `reducedMotion` freeze.

struct SandDevilsParams {
  // x: animTimeS (frozen when reducedMotion), y: motionScale (0 or 1), z: daylight [0, 1], w: unused
  timing: vec4<f32>,
  // xyz: unit sun direction (local frame), w: unused
  sunDir: vec4<f32>,
  // xyz: sunlit desert radiance tint (linear), w: unused
  sunTint: vec4<f32>,
}

struct SandDevilInstance {
  // x: relS_m, y: relU_m, z: groundH_m, w: heightM
  posHeight: vec4<f32>,
  // x: baseWidthM, y: topWidthM, z: driftSpeedMps, w: phaseRad
  shapeMotion: vec4<f32>,
  // x: kind (0=dust devil vortex, 1=sand-crest veil), y: hueSeed, z: spinSign, w: tiltFrac
  style: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sdParams: SandDevilsParams;
@group(0) @binding(2) var<storage, read> sdInstances: array<SandDevilInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x: lateral [-1, 1], y: vertical [0=ground, 1=top]
  @location(0) uv: sdvec2,
  // x: kind, y: hueSeed, z: spinSign * phase, w: distFade * heatGain
  @location(1) traits: sdvec4,
  // x: forward-scatter Mie factor, y: widthRatio (base/top), z: tiltFrac, w: bounded phaseRad [0, 2pi]
  @location(2) optics: sdvec4,
}

@vertex
fn vsSandDevil(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = sdInstances[iid];
  let kind = inst.style.x;
  let hueSeed = inst.style.y;
  let spinSign = inst.style.z;
  let tiltFrac = inst.style.w;

  // Frozen cleanly at `SAND_DEVILS_FROZEN_TIME_S` when `reducedMotion` is active.
  let t = select(31.5, sdParams.timing.x, sdParams.timing.y > 0.5);
  let phase = inst.shapeMotion.w;
  let driftSpeed = inst.shapeMotion.z;

  // Lazy meandering drift across warm desert basin (bounded ±18 m around anchor so never crosses windows).
  let driftCycle = t * 0.14 * driftSpeed + phase;
  let ds = inst.posHeight.x + sin(driftCycle) * 14.0;
  let du = inst.posHeight.y + cos(driftCycle * 0.78 + phase) * 10.0;
  let groundH = inst.posHeight.z;
  let heightM = inst.posHeight.w;
  let baseW = inst.shapeMotion.x;
  let topW = inst.shapeMotion.y;

  let basePos = cylinderCamRelPos(ds, du, groundH, frame.cameraRing.z, frame.ring.x);
  let topPos = cylinderCamRelPos(ds, du, groundH + heightM, frame.cameraRing.z, frame.ring.x);
  let upAxis = normalize(topPos - basePos);

  let midPos = 0.5 * (basePos + topPos);
  let dist = max(1e-3, length(midPos));
  let viewDir = midPos / dist;

  // Upright cylindrical billboard right axis perpendicular to view ray & local up.
  let rawRight = cross(viewDir, upAxis);
  let rightLen = length(rawRight);
  let rightAxis = select(vec3<f32>(0.0, 1.0, 0.0), rawRight / max(1e-5, rightLen), rightLen > 1e-4);

  // Algebraic Henyey-Greenstein forward Mie scatter toward sun (zero exponential power calls!).
  let sunDir = normalize(sdParams.sunDir.xyz);
  let cosTheta = clamp(dot(viewDir, sunDir), -1.0, 1.0);
  let g = 0.56;
  let denom = 1.0 + g * g - 2.0 * g * cosTheta;
  let hgRaw = (1.0 - g * g) / (denom * sqrt(max(1e-4, denom)));
  let mieBoost = clamp(hgRaw * 0.34, 0.12, 1.35);

  var quadUv = vec2<f32>(0.0, 0.0);
  if (vid == 0u) {
    quadUv = vec2<f32>(-1.0, 0.0);
  } else if (vid == 1u) {
    quadUv = vec2<f32>(1.0, 0.0);
  } else if (vid == 2u) {
    quadUv = vec2<f32>(1.0, 1.0);
  } else if (vid == 3u) {
    quadUv = vec2<f32>(-1.0, 0.0);
  } else if (vid == 4u) {
    quadUv = vec2<f32>(1.0, 1.0);
  } else {
    quadUv = vec2<f32>(-1.0, 1.0);
  }

  let halfExtent = max(baseW, topW) * 0.72;
  let worldPos = mix(basePos, topPos, quadUv.y) + rightAxis * (quadUv.x * halfExtent);

  let nearFade = smoothstep(8.0, 26.0, dist);
  let farFade = 1.0 - smoothstep(760.0, 1080.0, dist);
  let heatGain = smoothstep(0.28, 0.65, sdParams.timing.z);

  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = sdvec2(quadUv);
  out.traits = sdvec4(vec4<f32>(kind, hueSeed, spinSign, nearFade * farFade * heatGain));
  // Keep varying bounded in [0, 2pi] for f16 precision; compute t * 2.8 + phase in f32 in fragment.
  out.optics = sdvec4(vec4<f32>(mieBoost, clamp(baseW / max(1.0, topW), 0.15, 1.0), tiltFrac, phase));
  return out;
}

@fragment
fn fsSandDevil(in: VsOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(in.uv);
  let traits = vec4<f32>(in.traits);
  let optics = vec4<f32>(in.optics);

  let kind = traits.x;
  let hueSeed = traits.y;
  let spinSign = traits.z;
  let vis = traits.w;
  if (vis <= 0.005) {
    discard;
  }

  let mieBoost = optics.x;
  let widthRatio = optics.y;
  let tiltFrac = optics.z;
  let animT = select(31.5, sdParams.timing.x, sdParams.timing.y > 0.5);
  let animPhase = animT * 2.8 + optics.w;
  let sunTint = sdParams.sunTint.xyz;
  let daylight = sdParams.timing.z;

  // Warm terracotta-ochre & sunbaked sandstone dust palette (R > G > B).
  let terracotta = vec3<f32>(0.76, 0.44, 0.24);
  let ochreSand = vec3<f32>(0.88, 0.66, 0.38);
  let baseSand = mix(terracotta, ochreSand, hueSeed);
  let backlitRim = vec3<f32>(1.0, 0.80, 0.48);

  if (kind < 0.5) {
    // Tall swirling helical dust-devil vortex funnel (v = 0 ground skirt -> v = 1 dispersing crown).
    let v = uv.y;
    let sway = sin(v * 4.4 - animPhase * 0.55) * 0.09 * v + tiltFrac * v * 0.65;
    let halfW = mix(widthRatio * 0.52, 0.88, v * (0.55 + 0.45 * v));
    let xNorm = (uv.x - sway) / max(0.08, halfW);
    let ax = abs(xNorm);
    if (ax >= 1.05) {
      discard;
    }

    // Soft radial cylinder falloff + slight limb brightening where dust optical depth peaks.
    let radial = 1.0 - smoothstep(0.18, 1.0, ax);
    let limbGlow = smoothstep(0.35, 0.82, ax) * (1.0 - smoothstep(0.82, 1.02, ax));

    // Dual-harmonic ascending helical dust ribbons spiraling up the vortex column.
    let helix1 = 0.5 + 0.5 * sin(v * 15.0 - animPhase * 2.1 + xNorm * 3.4 * spinSign);
    let helix2 = 0.5 + 0.5 * sin(v * 26.0 - animPhase * 3.3 - xNorm * 5.2 * spinSign + hueSeed * 6.283);
    let swirlDensity = 0.48 + 0.34 * helix1 + 0.18 * helix2;

    // Ground dust-skirt flare near v = 0, graceful dispersion fade approaching crown v = 1.
    let skirtFlare = 1.0 + 0.45 * (1.0 - smoothstep(0.0, 0.22, v));
    let baseFade = smoothstep(0.0, 0.05, v);
    let crownFade = 1.0 - smoothstep(0.62, 1.0, v);
    let density = radial * swirlDensity * skirtFlare * baseFade * crownFade;
    if (density <= 0.015) {
      discard;
    }

    let shadeCol = baseSand * (0.62 + 0.38 * daylight) * sunTint;
    let litCol = mix(shadeCol, backlitRim * sunTint, clamp(limbGlow * 0.65 * mieBoost + 0.18 * mieBoost, 0.0, 0.78));
    let alpha = clamp(density * vis * 0.44, 0.0, 0.42);
    return vec4<f32>(litCol * alpha, alpha);
  }

  // Low windblown backlit sand-crest veil drifting horizontally across warm ridges & dunes.
  let v = uv.y;
  let stream = 0.5 + 0.5 * sin(uv.x * 6.8 - animPhase * 2.4 + v * 3.5);
  let wisp = 0.5 + 0.5 * sin(uv.x * 13.5 - animPhase * 3.6 - v * 5.0 + hueSeed * 6.283);
  let horizMask = 1.0 - smoothstep(0.25, 0.98, abs(uv.x));
  let vertMask = smoothstep(0.0, 0.14, v) * (1.0 - smoothstep(0.22, 0.96, v));
  let veil = horizMask * vertMask * (0.42 + 0.38 * stream + 0.20 * wisp);
  if (veil <= 0.015) {
    discard;
  }

  let veilCol = mix(baseSand * sunTint * 0.85, backlitRim * sunTint, clamp(0.32 * mieBoost + 0.28 * v, 0.0, 0.82));
  let alpha = clamp(veil * vis * 0.36, 0.0, 0.36);
  return vec4<f32>(veilCol * alpha, alpha);
}
