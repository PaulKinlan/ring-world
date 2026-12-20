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

// Keep vertex-to-fragment angular offsets wrapped in [-pi, pi] in f32 so f16 trig stays exact
// across high simulation timestamps (e.g. midday timeS = 43_200 -> wrapped 2_240 s).
const SD_TWO_PI: f32 = 6.283185307179586;
const SD_INV_TWO_PI: f32 = 0.15915494309189535;
const SD_HDR_CAP: f32 = 1.6;

fn sdWrap2Pi(a: f32) -> f32 {
  return a - round(a * SD_INV_TWO_PI) * SD_TWO_PI;
}

fn safeSandUnit(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  if (!(len2 > 1e-8 && len2 <= 1e20)) {
    return fallback;
  }
  return v * inverseSqrt(max(len2, 1e-8));
}

fn clampSandHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let clean = max(rgb, vec3<f32>(0.0));
  let peak = max(clean.r, max(clean.g, clean.b));
  let cap = select(SD_HDR_CAP, maxHdr, maxHdr > 0.0 && maxHdr <= 16.0);
  if (!(peak >= 0.0 && peak <= 1e6)) {
    return vec3<f32>(0.0);
  }
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return clean * scale;
}

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x: lateral [-1, 1], y: vertical [0=ground, 1=top] (kept f32 for smoothstep/division edges)
  @location(0) uv: vec2<f32>,
  // x: kind, y: hueSeed, z: spinSign, w: distFade * heatGain
  @location(1) @interpolate(flat, either) traits: sdvec4,
  // x: forward-scatter Mie factor, y: widthRatio (base/top), z: tiltFrac, w: unused
  @location(2) @interpolate(flat, either) optics: sdvec4,
  // Pre-wrapped harmonic offsets in [-pi, pi]: (swayPhase, phase1, phase2, unused)
  @location(3) @interpolate(flat, either) phases: sdvec4,
}

@vertex
fn vsSandDevil(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.traits = sdvec4(sdf16(0.0));
  out.optics = sdvec4(sdf16(0.0));
  out.phases = sdvec4(sdf16(0.0));

  let inst = sdInstances[iid];
  let kind = clamp(inst.style.x, 0.0, 1.0);
  let hueSeed = clamp(inst.style.y, 0.0, 1.0);
  let spinSign = select(-1.0, 1.0, inst.style.z >= 0.0);
  let tiltFrac = clamp(inst.style.w, -1.0, 1.0);

  // Frozen cleanly at `SAND_DEVILS_FROZEN_TIME_S` when `reducedMotion` is active.
  let safeT = select(31.5, sdParams.timing.x, abs(sdParams.timing.x) <= 1e6);
  let t = select(31.5, safeT, sdParams.timing.y > 0.5);
  let phase = inst.shapeMotion.w;
  let driftSpeed = clamp(inst.shapeMotion.z, 0.0, 40.0);

  // Lazy meandering drift across warm desert basin (bounded ±18 m around anchor so never crosses windows).
  let driftCycle = t * 0.14 * driftSpeed + phase;
  let ds = inst.posHeight.x + sin(driftCycle) * 14.0;
  let du = inst.posHeight.y + cos(driftCycle * 0.78 + phase) * 10.0;
  let groundH = inst.posHeight.z;
  let heightM = inst.posHeight.w;
  let baseW = inst.shapeMotion.x;
  let topW = inst.shapeMotion.y;
  if (
    !(heightM > 0.0 && heightM <= 1e4) ||
    !(baseW > 0.0 && baseW <= 1e4) ||
    !(topW > 0.0 && topW <= 1e4)
  ) {
    return out;
  }

  let basePos = cylinderCamRelPos(ds, du, groundH, frame.cameraRing.z, frame.ring.x);
  let topPos = cylinderCamRelPos(ds, du, groundH + heightM, frame.cameraRing.z, frame.ring.x);
  let upAxis = safeSandUnit(topPos - basePos, vec3<f32>(0.0, 0.0, 1.0));

  let midPos = 0.5 * (basePos + topPos);
  let dist = max(1e-3, length(midPos));
  let nearFade = smoothstep(8.0, 26.0, dist);
  let farFade = 1.0 - smoothstep(760.0, 1080.0, dist);
  let heatGain = smoothstep(0.28, 0.65, clamp(sdParams.timing.z, 0.0, 1.0));
  let vis = nearFade * farFade * heatGain;
  if (!(vis > 0.005 && vis <= 1.0)) {
    return out;
  }

  let viewDir = midPos / dist;

  // Upright cylindrical billboard right axis perpendicular to view ray & local up.
  let rawRight = cross(viewDir, upAxis);
  let rightLen = length(rawRight);
  let rightAxis = select(vec3<f32>(0.0, 1.0, 0.0), rawRight / max(1e-5, rightLen), rightLen > 1e-4);

  // Algebraic Henyey-Greenstein forward Mie scatter toward sun (zero exponential power calls!).
  let sunDir = safeSandUnit(sdParams.sunDir.xyz, vec3<f32>(0.6, 0.2, 0.77));
  let cosTheta = clamp(dot(viewDir, sunDir), -1.0, 1.0);
  let g = 0.56;
  let denom = 1.0 + g * g - 2.0 * g * cosTheta;
  let hgRaw = (1.0 - g * g) / (denom * sqrt(max(1e-4, denom)));
  let mieBoost = clamp(hgRaw * 0.34, 0.12, 1.35);

  var quadUv = vec2<f32>(-1.0, 0.0);
  if (vid == 1u || vid == 2u || vid == 4u) {
    quadUv.x = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    quadUv.y = 1.0;
  }

  let halfExtent = max(baseW, topW) * 0.72;
  let worldPos = mix(basePos, topPos, quadUv.y) + rightAxis * (quadUv.x * halfExtent);

  let animPhase = t * 2.8 + phase;
  let phSway = sdWrap2Pi(animPhase * 0.55);
  let ph1 = select(sdWrap2Pi(animPhase * 2.4), sdWrap2Pi(animPhase * 2.1), kind < 0.5);
  let ph2 = select(
    sdWrap2Pi(animPhase * 3.6 - hueSeed * SD_TWO_PI),
    sdWrap2Pi(animPhase * 3.3 - hueSeed * 6.283),
    kind < 0.5,
  );

  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = quadUv;
  out.traits = sdvec4(vec4<f32>(kind, hueSeed, spinSign, vis));
  out.optics = sdvec4(vec4<f32>(mieBoost, clamp(baseW / max(1.0, topW), 0.15, 1.0), tiltFrac, 0.0));
  out.phases = sdvec4(vec4<f32>(phSway, ph1, ph2, 0.0));
  return out;
}

@fragment
fn fsSandDevil(in: VsOut) -> @location(0) vec4<f32> {
  let uv = in.uv;
  let kind = in.traits.x;
  let hueSeed = in.traits.y;
  let spinSign = in.traits.z;
  let vis = in.traits.w;

  let mieBoost = in.optics.x;
  let widthRatio = in.optics.y;
  let tiltFrac = in.optics.z;
  let phSway = in.phases.x;
  let ph1 = in.phases.y;
  let ph2 = in.phases.z;
  let safeTint = clamp(sdParams.sunTint.xyz, vec3<f32>(0.0), vec3<f32>(4.0));
  let sunTint = sdvec3(safeTint);
  let daylight = sdf16(clamp(sdParams.timing.z, 0.0, 1.0));

  // Warm terracotta-ochre & sunbaked sandstone dust palette (R > G > B).
  let terracotta = sdvec3(sdf16(0.76), sdf16(0.44), sdf16(0.24));
  let ochreSand = sdvec3(sdf16(0.88), sdf16(0.66), sdf16(0.38));
  let baseSand = mix(terracotta, ochreSand, hueSeed);
  let backlitRim = sdvec3(sdf16(1.0), sdf16(0.80), sdf16(0.48)) * sunTint;

  // Return transparent zero rather than discard: under premultiplied blending (`one`,
  // `one-minus-src-alpha`), zero contributes nothing while keeping Apple Metal 3 Early-Z active.
  let v = uv.y;
  if (kind < sdf16(0.5)) {
    // Tall swirling helical dust-devil vortex funnel (v = 0 ground skirt -> v = 1 dispersing crown).
    let sway = f32(sin(sdf16(v * 4.4) - phSway)) * 0.09 * v + f32(tiltFrac) * v * 0.65;
    let halfW = mix(f32(widthRatio) * 0.52, 0.88, v * (0.55 + 0.45 * v));
    let xNorm = (uv.x - sway) / max(0.08, halfW);
    let ax = abs(xNorm);
    if (ax >= 1.05) {
      return vec4<f32>(0.0);
    }

    let xN = sdf16(xNorm);
    let axH = sdf16(ax);
    let vH = sdf16(v);
    // Soft radial cylinder falloff + slight limb brightening where dust optical depth peaks.
    let radial = sdf16(1.0) - smoothstep(sdf16(0.18), sdf16(1.0), axH);
    let limbGlow = smoothstep(sdf16(0.35), sdf16(0.82), axH)
      * (sdf16(1.0) - smoothstep(sdf16(0.82), sdf16(1.02), axH));

    // Dual-harmonic ascending helical dust ribbons spiraling up the vortex column.
    let helix1 = sdf16(0.5) + sdf16(0.5) * sin(vH * sdf16(15.0) - ph1 + xN * sdf16(3.4) * spinSign);
    let helix2 = sdf16(0.5) + sdf16(0.5) * sin(vH * sdf16(26.0) - ph2 - xN * sdf16(5.2) * spinSign);
    let swirlDensity = sdf16(0.48) + sdf16(0.34) * helix1 + sdf16(0.18) * helix2;

    // Ground dust-skirt flare near v = 0, graceful dispersion fade approaching crown v = 1.
    let skirtFlare = sdf16(1.0) + sdf16(0.45) * (sdf16(1.0) - smoothstep(sdf16(0.0), sdf16(0.22), vH));
    let baseFade = smoothstep(sdf16(0.0), sdf16(0.05), vH);
    let crownFade = sdf16(1.0) - smoothstep(sdf16(0.62), sdf16(1.0), vH);
    let density = radial * swirlDensity * skirtFlare * baseFade * crownFade;
    if (density <= sdf16(0.015)) {
      return vec4<f32>(0.0);
    }

    let shadeCol = baseSand * (sdf16(0.62) + sdf16(0.38) * daylight) * sunTint;
    let litCol = mix(
      shadeCol,
      backlitRim,
      clamp(limbGlow * sdf16(0.65) * mieBoost + sdf16(0.18) * mieBoost, sdf16(0.0), sdf16(0.78)),
    );
    let alpha = clamp(density * vis * sdf16(0.44), sdf16(0.0), sdf16(0.42));
    let rgb = clampSandHdr(vec3<f32>(litCol), SD_HDR_CAP);
    return vec4<f32>(rgb * f32(alpha), f32(alpha));
  }

  // Low windblown backlit sand-crest veil drifting horizontally across warm ridges & dunes.
  let vH = sdf16(v);
  let xH = sdf16(uv.x);
  let stream = sdf16(0.5) + sdf16(0.5) * sin(xH * sdf16(6.8) - ph1 + vH * sdf16(3.5));
  let wisp = sdf16(0.5) + sdf16(0.5) * sin(xH * sdf16(13.5) - ph2 - vH * sdf16(5.0));
  let horizMask = sdf16(1.0) - smoothstep(sdf16(0.25), sdf16(0.98), abs(xH));
  let vertMask = smoothstep(sdf16(0.0), sdf16(0.14), vH)
    * (sdf16(1.0) - smoothstep(sdf16(0.22), sdf16(0.96), vH));
  let veil = horizMask * vertMask * (sdf16(0.42) + sdf16(0.38) * stream + sdf16(0.20) * wisp);
  if (veil <= sdf16(0.015)) {
    return vec4<f32>(0.0);
  }

  let veilCol = mix(
    baseSand * sunTint * sdf16(0.85),
    backlitRim,
    clamp(sdf16(0.32) * mieBoost + sdf16(0.28) * vH, sdf16(0.0), sdf16(0.82)),
  );
  let alpha = clamp(veil * vis * sdf16(0.36), sdf16(0.0), sdf16(0.36));
  let rgb = clampSandHdr(vec3<f32>(veilCol), SD_HDR_CAP);
  return vec4<f32>(rgb * f32(alpha), f32(alpha));
}
