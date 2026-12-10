// Deep-ocean surfacing whale flukes & sunlit V-shaped blow-spout mist plumes (`?flags=ocean-spouts`,
// order 288 = PASS_ORDER.water + 8). Single instanced draw call (`draw(6, visible)`) combining
// upright backlit mist spout + surfacing whale fluke silhouettes (kind 0) and horizontal expanding
// pale-turquoise splash rings (kind 1) via exact `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`) and
// algebraic Henyey-Greenstein forward Mie scatter (`g = 0.58`). Premultiplied alpha blending,
// reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`), `shader-f16` + `f32`,
// zero exponential power calls, zero fragment derivatives, all `smoothstep(lo < hi)`, WCAG-calm
// alpha cap, exact `0`-px `reducedMotion` freeze.

struct OceanSpoutsParams {
  // x: animTimeS (frozen when reducedMotion), y: motionScale (0 or 1), z: daylight [0, 1], w: hdrCap
  timing: vec4<f32>,
  // xyz: unit sun direction (local frame), w: unused
  sunDir: vec4<f32>,
  // xyz: sunlit radiance tint (linear), w: unused
  sunTint: vec4<f32>,
}

const OS_HDR_CAP: f32 = 1.45;

fn osFinitePos(v: f32) -> f32 {
  return select(0.0, v, v >= 0.0 && v <= 1e20);
}

fn osSafeNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let lenSq = dot(v, v);
  if (lenSq > 1e-12 && lenSq <= 1e20) {
    return v * inverseSqrt(max(lenSq, 1e-12));
  }
  return fallback;
}

fn osSafeF16Vec3(v: vec3<f32>) -> osvec3 {
  let clean = clamp(
    vec3<f32>(osFinitePos(v.x), osFinitePos(v.y), osFinitePos(v.z)),
    vec3<f32>(0.0),
    vec3<f32>(64.0),
  );
  return osvec3(clean);
}

fn clampOceanSpoutHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(OS_HDR_CAP, capIn, capIn > 0.0 && capIn <= 64.0);
  let clean = vec3<f32>(osFinitePos(rgb.x), osFinitePos(rgb.y), osFinitePos(rgb.z));
  let peak = max(clean.x, max(clean.y, clean.z));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return clean * scale;
}

struct OceanSpoutInstance {
  // x: relS_m, y: relU_m, z: spoutHeightM, w: ringRadiusM
  posScale: vec4<f32>,
  // x: lifeU [0, 1], y: headingRad, z: phaseOffsetS, w: cycleLenS
  cycle: vec4<f32>,
  // x: kind (0=upright spout+fluke, 1=surface splash ring), y: hueSeed, z: windLean, w: flukeScale
  style: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> osParams: OceanSpoutsParams;
@group(0) @binding(2) var<storage, read> osInstances: array<OceanSpoutInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // For kind 0: x in [-1, 1], y in [0, 1]; for kind 1: x,y in [-1, 1]
  @location(0) uv: osvec2,
  // x: kind, y: lifeU, z: hueSeed, w: distFade
  @location(1) traits: osvec4,
  // x: mieBoost, y: windLean, z: flukeScale
  @location(2) optics: osvec3,
  // Kept strictly f32 and reduced mod 10*PI in VS so high session times never quantize/freeze.
  @location(3) animPhase: f32,
}

fn osCulledVOut() -> VsOut {
  var out: VsOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uv = osvec2(vec2<f32>(0.0, 0.0));
  out.traits = osvec4(vec4<f32>(0.0, 0.0, 0.0, 0.0));
  out.optics = osvec3(vec3<f32>(0.0, 0.0, 0.0));
  out.animPhase = 0.0;
  return out;
}

@vertex
fn vsOceanSpout(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = osInstances[iid];
  let ds = inst.posScale.x;
  let du = inst.posScale.y;
  let spoutH = inst.posScale.z;
  let ringR = inst.posScale.w;

  let lifeU = inst.cycle.x;
  let heading = inst.cycle.y;
  let phaseOff = inst.cycle.z;
  let kind = inst.style.x;
  let hueSeed = inst.style.y;
  let windLean = inst.style.z;
  let flukeScale = inst.style.w;

  // Frozen cleanly at `OCEAN_SPOUTS_FROZEN_TIME_S` when `reducedMotion` is active.
  let t = select(26.5, osParams.timing.x, osParams.timing.y > 0.5);

  let basePos = cylinderCamRelPos(ds, du, 0.08, frame.cameraRing.z, frame.ring.x);
  let topPos = cylinderCamRelPos(ds, du, 0.08 + spoutH, frame.cameraRing.z, frame.ring.x);
  let upAxis = osSafeNorm3(topPos - basePos, vec3<f32>(0.0, 0.0, 1.0));
  let midPos = 0.5 * (basePos + topPos);
  let dist = max(1e-3, length(midPos));
  let viewDir = osSafeNorm3(midPos, vec3<f32>(1.0, 0.0, 0.0));

  let nearFade = smoothstep(10.0, 28.0, dist);
  let farFade = 1.0 - smoothstep(1400.0, 1920.0, dist);
  let distFade = nearFade * farFade;
  if (!(distFade > 0.005 && distFade <= 1e20)) {
    return osCulledVOut();
  }

  // Algebraic Henyey-Greenstein forward Mie scatter toward sun (`g = 0.58`, zero power calls).
  let sunDir = osSafeNorm3(osParams.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let cosTheta = clamp(dot(viewDir, sunDir), -1.0, 1.0);
  let g = 0.58;
  let denom = 1.0 + g * g - 2.0 * g * cosTheta;
  let hgRaw = (1.0 - g * g) / (denom * sqrt(max(1e-4, denom)));
  let mieBoost = clamp(hgRaw * 0.34, 0.14, 1.45);

  var quadUv = vec2<f32>(0.0, 0.0);
  var worldPos = basePos;

  if (kind < 0.5) {
    // Upright cylindrical-billboard quad spanning waterline (0) -> spout crown (spoutH).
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

    let rightAxis = osSafeNorm3(cross(viewDir, upAxis), vec3<f32>(0.0, 1.0, 0.0));
    let halfW = spoutH * 0.62;
    worldPos = mix(basePos, topPos, quadUv.y) + rightAxis * (quadUv.x * halfW);
  } else {
    // Horizontal water-surface quad for expanding pale-turquoise splash & whitewater ring.
    if (vid == 0u) {
      quadUv = vec2<f32>(-1.0, -1.0);
    } else if (vid == 1u) {
      quadUv = vec2<f32>(1.0, -1.0);
    } else if (vid == 2u) {
      quadUv = vec2<f32>(1.0, 1.0);
    } else if (vid == 3u) {
      quadUv = vec2<f32>(-1.0, -1.0);
    } else if (vid == 4u) {
      quadUv = vec2<f32>(1.0, 1.0);
    } else {
      quadUv = vec2<f32>(-1.0, 1.0);
    }

    let ch = cos(heading);
    let sh = sin(heading);
    let dsVert = ds + (ch * quadUv.x - sh * quadUv.y) * ringR;
    let duVert = du + (sh * quadUv.x + ch * quadUv.y) * ringR;
    worldPos = cylinderCamRelPos(dsVert, duVert, 0.08, frame.cameraRing.z, frame.ring.x);
  }

  // Wrap animation phase in f32 modulo 10*PI (exact LCM period of 1.0, 2.4, and 1.8 trig terms
  // in fsOceanSpout) so high session times never overflow or quantize in shader-f16.
  let rawPhase = t * 2.1 + phaseOff;
  let phasePeriod = 31.41592653589793;
  let wrappedPhase = rawPhase - floor(rawPhase * (1.0 / phasePeriod)) * phasePeriod;

  let clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  let clipFinite =
    clipPos.x >= -1e20 && clipPos.x <= 1e20 &&
    clipPos.y >= -1e20 && clipPos.y <= 1e20 &&
    clipPos.z >= -1e20 && clipPos.z <= 1e20 &&
    clipPos.w >= -1e20 && clipPos.w <= 1e20;
  if (!clipFinite) {
    return osCulledVOut();
  }
  out.clipPos = clipPos;
  out.uv = osvec2(clamp(quadUv, vec2<f32>(-1.0), vec2<f32>(1.0)));
  out.traits = osvec4(
    clamp(vec4<f32>(kind, lifeU, hueSeed, distFade), vec4<f32>(0.0), vec4<f32>(1.0)),
  );
  out.optics = osvec3(
    vec3<f32>(
      clamp(mieBoost, 0.0, 4.0),
      clamp(windLean, -2.0, 2.0),
      clamp(flukeScale, 0.0, 4.0),
    ),
  );
  out.animPhase = wrappedPhase;
  return out;
}

@fragment
fn fsOceanSpout(in: VsOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(in.uv);
  let traits = vec4<f32>(in.traits);
  let optics = vec3<f32>(in.optics);

  let kind = traits.x;
  let lifeU = traits.y;
  let hueSeed = traits.z;
  let distFade = traits.w;
  if (distFade <= 0.005) {
    return vec4<f32>(0.0);
  }

  let mieBoost = in.optics.x;
  let windLean = optics.y;
  let flukeScale = optics.z;
  let animPhase = in.animPhase;
  let lightLevel = osf16(clamp(0.20 + 0.80 * osParams.timing.z, 0.0, 4.0));
  let sunTint = osSafeF16Vec3(osParams.sunTint.xyz);

  if (kind >= 0.5) {
    // Horizontal expanding pale-turquoise splash & foam ring on the ocean surface.
    let r = length(uv);
    if (r >= 1.0) {
      return vec4<f32>(0.0);
    }

    // Two concentric expanding splash rings driven cleanly by surfacing `lifeU`.
    let ring1R = 0.16 + lifeU * 0.78;
    let ring2R = 0.06 + max(0.0, lifeU - 0.22) * 0.72;
    let ring1 = (1.0 - smoothstep(0.02, 0.13, abs(r - ring1R))) * (1.0 - smoothstep(0.68, 1.0, lifeU));
    let ring2 = (1.0 - smoothstep(0.02, 0.11, abs(r - ring2R))) *
      smoothstep(0.20, 0.34, lifeU) *
      (1.0 - smoothstep(0.74, 1.0, lifeU));

    // Churning turquoise boil at center during surfacing breach.
    let coreBoil = (1.0 - smoothstep(0.06, 0.36, r)) *
      smoothstep(0.02, 0.18, lifeU) *
      (1.0 - smoothstep(0.65, 0.96, lifeU));

    let rippleMod = 0.78 + 0.22 * sin(atan2(uv.y, uv.x) * 7.0 + animPhase);
    let foamMask = max(max(ring1, ring2 * 0.85), coreBoil * 0.7) * rippleMod;
    if (foamMask <= 0.02) {
      return vec4<f32>(0.0);
    }

    let turquoiseFoam = osvec3(osf16(0.54), osf16(0.86), osf16(0.88)) * lightLevel;
    let brightCrest = osvec3(osf16(0.94), osf16(0.98), osf16(1.0)) * sunTint * lightLevel;
    let rgb = mix(
      turquoiseFoam,
      brightCrest,
      clamp(osf16(ring1) * osf16(0.75) + osf16(0.2) * mieBoost, osf16(0.0), osf16(0.92)),
    );
    let alpha = clamp(osf16(foamMask * distFade * 0.44), osf16(0.0), osf16(0.46));
    let cappedRgb = clampOceanSpoutHdr(vec3<f32>(rgb), osParams.timing.w);
    return vec4<f32>(cappedRgb * f32(alpha), f32(alpha));
  }

  // Upright quad (kind 0): V-shaped sunlit blow-spout mist plume + dark surfacing whale fluke.
  let x = uv.x;
  let v = uv.y;

  // 1. V-shaped twin-jet blow spout active during lifeU in [0.0, 0.74].
  let spoutRise = smoothstep(0.0, 0.22, lifeU);
  let spoutDissipate = 1.0 - smoothstep(0.46, 0.76, lifeU);
  let spoutEnv = spoutRise * spoutDissipate;
  let maxReach = mix(0.22, 0.98, smoothstep(0.0, 0.36, lifeU));
  var mistAlpha = 0.0;

  if (spoutEnv > 0.01 && v <= maxReach) {
    let leanX = x - windLean * v * v * 1.4;
    // Characteristic twin-nostril baleen whale V-plume spreading cleanly from waterline to crown.
    let jetSpread = 0.05 + 0.24 * v;
    let plumeWidth = 0.065 + 0.19 * v + 0.08 * smoothstep(0.42, 0.76, lifeU);
    let leftDist = abs(leanX + jetSpread) / plumeWidth;
    let rightDist = abs(leanX - jetSpread) / plumeWidth;
    let jetMask = max(1.0 - smoothstep(0.22, 1.0, leftDist), 1.0 - smoothstep(0.22, 1.0, rightDist));
    let billow = 0.68 + 0.20 * sin(v * 14.0 - animPhase * 2.4 + hueSeed * 6.283) +
      0.12 * cos(leanX * 18.0 + v * 9.0 - animPhase * 1.8);
    let heightFade = smoothstep(0.0, 0.06, v) * (1.0 - smoothstep(maxReach * 0.62, maxReach, v));
    mistAlpha = clamp(jetMask * billow * heightFade * spoutEnv * distFade * 0.52, 0.0, 0.48);
  }

  // 2. Dark surfacing whale tail fluke silhouette active during lifeU in [0.34, 0.96].
  let flukeArc = smoothstep(0.34, 0.56, lifeU) * (1.0 - smoothstep(0.74, 0.96, lifeU));
  var flukeAlpha = 0.0;
  if (flukeArc > 0.01 && v < 0.42) {
    // Fluke rises smoothly from v = 0 up to v = 0.28 * flukeScale then slips beneath surface.
    let liftY = flukeArc * 0.26 * flukeScale;
    let fx = x / max(0.2, 0.36 * flukeScale);
    let fy = (v - liftY * 0.55) / max(0.08, 0.16 * flukeScale);
    let afx = abs(fx);

    // Swept crescent twin tail-lobes with authentic V-notch at center (afx < 0.14).
    let upperCurve = 0.55 + 0.38 * smoothstep(0.08, 0.85, afx) - 0.32 * smoothstep(0.78, 1.02, afx);
    let notchDip = 0.38 * (1.0 - smoothstep(0.0, 0.16, afx));
    let lowerCurve = -0.35 + 0.48 * smoothstep(0.18, 0.92, afx);
    let inFlukeY = smoothstep(lowerCurve - 0.12, lowerCurve + 0.08, fy) *
      (1.0 - smoothstep(upperCurve - notchDip - 0.10, upperCurve - notchDip + 0.08, fy));
    let inFlukeX = 1.0 - smoothstep(0.88, 1.02, afx);

    // Peduncle tail stock descending vertically into the waterline.
    let stockMask = (1.0 - smoothstep(0.10, 0.20, afx)) *
      smoothstep(-0.95, -0.75, fy) *
      (1.0 - smoothstep(-0.1, 0.15, fy));
    let waterClip = smoothstep(0.0, 0.025, v);
    let shape = max(inFlukeY * inFlukeX, stockMask) * waterClip;
    flukeAlpha = clamp(shape * flukeArc * distFade * 0.92, 0.0, 0.92);
  }

  let totalAlpha = max(mistAlpha, flukeAlpha);
  if (totalAlpha <= 0.01) {
    return vec4<f32>(0.0);
  }

  // Sunlit backlit mist plume (cool pearl in shade, radiant white-gold toward sun).
  let shadeMist = osvec3(osf16(0.76), osf16(0.86), osf16(0.92)) * lightLevel;
  let sunlitMist = osvec3(osf16(1.0), osf16(0.97), osf16(0.90)) * sunTint * lightLevel;
  let mistCol = mix(
    shadeMist,
    sunlitMist,
    clamp(osf16(0.45) + osf16(0.45) * mieBoost, osf16(0.0), osf16(0.95)),
  );

  // Wet dark pelagic whale skin with subtle sky/water sheen along upper curve.
  let flukeCol = mix(
    osvec3(osf16(0.05), osf16(0.09), osf16(0.14)),
    osvec3(osf16(0.14), osf16(0.24), osf16(0.30)) * sunTint,
    clamp(in.uv.y * osf16(2.5), osf16(0.0), osf16(0.6)),
  ) * lightLevel;

  // Composite dark wet fluke cleanly over/through the mist base (premultiplied alpha).
  let mA = f32(mistAlpha);
  let fA = f32(flukeAlpha);
  let safeMist = clampOceanSpoutHdr(vec3<f32>(mistCol), osParams.timing.w);
  let safeFluke = clampOceanSpoutHdr(vec3<f32>(flukeCol), osParams.timing.w);
  let outRgb = safeFluke * fA + safeMist * mA * (1.0 - fA);
  let outA = clamp(fA + mA * (1.0 - fA), 0.0, 0.94);
  return vec4<f32>(clampOceanSpoutHdr(outRgb, osParams.timing.w), outA);
}
