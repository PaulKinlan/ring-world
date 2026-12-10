// 3D Ringworld Chord-Drive Ballistic Arc Ribbon, Apex Marker & Landing Target Ring
// (`?flags=chord-arc`, order 348). Prepended with FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL.
// Uses cancellation-free cylinderCamRelPos + reversed-Z depthTex occlusion and zero
// depthStencilAttachment so it coalesces directly into `ctx.sharedColorPass`.

const CA_TWO_PI: f32 = 6.283185307179586;
const CA_MAX_HDR: f32 = 1.65;

// Metal-3-fast-math-safe ordered-comparison NaN/Inf stripping + hue-preserving HDR peak cap.
fn clampChordArcHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(0.0, min(maxHdr, 64.0), maxHdr >= 0.0);
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let safe = min(nonNeg, vec3<f32>(1e20));
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return safe * scale;
}

// True when the pass attaches read-only reversed-Z depth (`depthCompare: 'greater-equal'`),
// letting hardware Early-Z handle occlusion without per-fragment `textureLoad(depthTex)`.
override CA_HW_DEPTH: bool = false;

struct ChordArcUniforms {
  // x: instanceCount, y: timeS, z: reducedMotion (0|1), w: pulseHz (<= 0.35 Hz)
  info: vec4<f32>,
  // x: airTopM, y: progressNorm, z: phaseId, w: intensity
  flight: vec4<f32>,
  // x: radiusM, y: camH, z: apexAltM, w: dashCount
  ringMeta: vec4<f32>,
  // x: apexAboveAir, y: hasApex, z: hasTarget, w: spare
  flags: vec4<f32>,
};

struct ChordArcInstanceData {
  // x: ds0, y: du0, z: h0, w: t0
  p0: vec4<f32>,
  // x: ds1 (or radiusM), y: du1 (or aboveAir), z: h1, w: t1
  p1: vec4<f32>,
  // x: mode (0=ribbon, 1=apex, 2=target), y: baseWidthM, z: effectiveG, w: alpha
  params: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ca: ChordArcUniforms;
@group(0) @binding(2) var<storage, read> instances: array<ChordArcInstanceData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: ca_vec3,
  // x: tArc along trajectory, y: altitudeNorm (h / airTopM), z: alpha, w: mode
  @location(2) info: vec4<f32>,
};

fn caSafeNorm(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 > 1e-8) {
    return v * inverseSqrt(l2);
  }
  return fallback;
}

fn caRegimeColor(altNorm: f32, tArc: f32, phaseId: f32) -> ca_vec3 {
  // Warm amber-gold inside atmosphere -> luminous cyan-azure at vacuum entry -> starlight violet at apex -> emerald-cyan on descent.
  let atmoColor = ca_vec3(ca_f(1.00), ca_f(0.72), ca_f(0.24));
  let vacColor = ca_vec3(ca_f(0.24), ca_f(0.90), ca_f(1.00));
  let apexColor = ca_vec3(ca_f(0.68), ca_f(0.56), ca_f(1.00));
  let reentryColor = ca_vec3(ca_f(0.22), ca_f(0.96), ca_f(0.72));

  let altH = ca_f(clamp(select(0.0, altNorm, altNorm >= 0.0), 0.0, 16.0));
  let tArcH = ca_f(clamp(select(0.0, tArc, tArc >= 0.0), 0.0, 1.0));
  let vacMix = smoothstep(ca_f(0.65), ca_f(1.25), altH);
  let highMix = smoothstep(ca_f(1.6), ca_f(4.0), altH);
  var col = mix(atmoColor, vacColor, vacMix);
  col = mix(col, apexColor, highMix * ca_f(0.55));
  // Subtle emerald tint approaching landing zone.
  let descendMix = smoothstep(ca_f(0.72), ca_f(0.98), tArcH) * (ca_f(1.0) - vacMix * ca_f(0.45));
  col = mix(col, reentryColor, descendMix * ca_f(0.65));
  // Active coast boosts luminous clarity slightly over preview mode.
  let activeBoost = select(ca_f(1.0), ca_f(1.16), phaseId > 0.5);
  return col * activeBoost;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = ca_vec3(ca_f(0.0));
  out.info = vec4<f32>(0.0);

  let activeCount = u32(max(ca.info.x, 0.0) + 0.5);
  if (iid >= activeCount) {
    return out;
  }

  // Retain the vertex-stage depthTex dimensions check across all pipeline variants: on Apple
  // Metal 3 this keeps coalesced readOnlyDepth vertex/fragment scheduling hazard-free.
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let inst = instances[iid];
  let mode = inst.params.x;
  let alpha = clamp(inst.params.w, 0.0, 2.0) * clamp(ca.flight.w, 0.0, 2.0);
  if (alpha <= 0.01) {
    return out;
  }

  let radiusM = max(ca.ringMeta.x, 1000.0);
  let camH = ca.ringMeta.y;
  let airTopM = max(ca.flight.x, 1000.0);
  let phaseId = ca.flight.z;

  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);
  let vCoord = select(0.0, 1.0, (vid & 2u) != 0u);

  var worldPos = vec3<f32>(0.0);
  var tArc = inst.p0.w;
  var altNorm = inst.p0.z / airTopM;
  var col = ca_vec3(ca_f(0.0));

  if (mode < 0.5) {
    // Mode 0: View-facing 3D ballistic ribbon segment connecting p0 -> p1 in cylinder space.
    let c0 = cylinderCamRelPos(inst.p0.x, inst.p0.y, inst.p0.z, camH, radiusM);
    let c1 = cylinderCamRelPos(inst.p1.x, inst.p1.y, inst.p1.z, camH, radiusM);
    let center = mix(c0, c1, vCoord);
    let distCam = length(center);
    if (distCam < 0.5) {
      return out;
    }

    let segDir = caSafeNorm(c1 - c0, vec3<f32>(1.0, 0.0, 0.0));
    let viewDir = center / distCam;
    var side = cross(segDir, viewDir);
    if (dot(side, side) < 1e-6) {
      side = cross(segDir, vec3<f32>(0.0, 0.0, 1.0));
    }
    side = caSafeNorm(side, vec3<f32>(0.0, 1.0, 0.0));

    // Distance-adaptive half-width keeps launch crisp and overhead arch clearly legible across km.
    let halfWidth = max(inst.params.y, distCam * 0.0055);
    // Tiny segment overlap along tangent prevents hairline cracks between adjacent segments.
    let capExtend = min(halfWidth * 0.25, length(c1 - c0) * 0.12);
    let endpointOffset = select(-capExtend, capExtend, vCoord > 0.5);
    worldPos = center + side * (uCoord * halfWidth) + segDir * endpointOffset;

    tArc = mix(inst.p0.w, inst.p1.w, vCoord);
    altNorm = mix(inst.p0.z, inst.p1.z, vCoord) / airTopM;
    col = caRegimeColor(altNorm, tArc, phaseId);
    out.uv = vec2<f32>(uCoord, vCoord);
  } else if (mode < 1.5) {
    // Mode 1: Camera-facing altitude apex diamond/halo beacon above airTopM.
    let center = cylinderCamRelPos(inst.p0.x, inst.p0.y, inst.p0.z, camH, radiusM);
    let distCam = length(center);
    if (distCam < 1.0) {
      return out;
    }
    let viewDir = center / distCam;
    let right = caSafeNorm(cross(viewDir, vec3<f32>(0.0, 0.0, 1.0)), vec3<f32>(0.0, 1.0, 0.0));
    let up = caSafeNorm(cross(right, viewDir), vec3<f32>(0.0, 0.0, 1.0));
    let rWorld = max(inst.p1.x, distCam * 0.022);
    let vSigned = vCoord * 2.0 - 1.0;
    worldPos = center + right * (uCoord * rWorld) + up * (vSigned * rWorld);

    let aboveAir = inst.p1.y > 0.5;
    col = select(
      ca_vec3(ca_f(1.00), ca_f(0.78), ca_f(0.30)),
      ca_vec3(ca_f(0.58), ca_f(0.90), ca_f(1.00)),
      aboveAir,
    );
    out.uv = vec2<f32>(uCoord, vSigned);
  } else {
    // Mode 2: Concentric landing target ring tangent to the ring floor at targetPos.
    let center = cylinderCamRelPos(inst.p0.x, inst.p0.y, inst.p0.z, camH, radiusM);
    let distCam = length(center);
    if (distCam < 1.0) {
      return out;
    }
    let localTanS = cylinderRotateNormal(vec3<f32>(1.0, 0.0, 0.0), inst.p0.x, radiusM);
    let localTanU = vec3<f32>(0.0, 1.0, 0.0);
    let localUp = cylinderRotateNormal(vec3<f32>(0.0, 0.0, 1.0), inst.p0.x, radiusM);
    let rWorld = max(inst.p1.x, distCam * 0.028);
    let vSigned = vCoord * 2.0 - 1.0;
    // Slight elevation lift prevents z-fighting with flat terrain right under the landing ring.
    let liftM = max(1.5, distCam * 0.002);
    worldPos = center + localTanS * (uCoord * rWorld) + localTanU * (vSigned * rWorld) + localUp * liftM;

    col = ca_vec3(ca_f(0.24), ca_f(0.98), ca_f(0.78));
    out.uv = vec2<f32>(uCoord, vSigned);
  }

  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  out.pos = select(
    clip,
    vec4<f32>(clip.x, clip.y, min(clip.z + 2e-5 * clip.w, clip.w), clip.w),
    CA_HW_DEPTH,
  );
  out.color = col;
  out.info = vec4<f32>(tArc, altNorm, alpha, mode);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let alpha = in.info.z;
  if (alpha <= 0.01) {
    return vec4<f32>(0.0);
  }

  // Reversed-Z depth occlusion: hardware depthCompare='greater-equal' when CA_HW_DEPTH=true,
  // or software depthTex read fallback when coalescing into a depthless pass.
  if (!CA_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    let px = clamp(vec2<i32>(floor(in.pos.xy)), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
    let sceneDepth = textureLoad(depthTex, px, 0);
    let fragDepth = clamp(in.pos.z, 0.0, 1.0);
    if (sceneDepth > 0.0 && sceneDepth > fragDepth + 2e-5) {
      return vec4<f32>(0.0);
    }
  }

  let reducedMotion = ca.info.z > 0.5;
  let timeS = ca.info.y;
  let pulseHz = select(clamp(ca.info.w, 0.0, 0.35), 0.0, reducedMotion);
  let phase = select(timeS * pulseHz, 0.0, reducedMotion);
  let mode = in.info.w;

  var glow: ca_f = ca_f(0.0);
  let colF32 = vec3<f32>(in.color);
  var col = ca_vec3(min(select(vec3<f32>(0.0), colF32, colF32 >= vec3<f32>(0.0)), vec3<f32>(64.0)));

  if (mode < 0.5) {
    // Ribbon cross-section: crisp luminous core + soft outer plasma sheath.
    let crossH = ca_f(min(abs(in.uv.x), 4.0));
    let cross2H = crossH * crossH;
    let core = exp2(-min(cross2H * ca_f(15.86964545), ca_f(40.0)));
    let sheath = exp2(-min(cross2H * ca_f(4.03954612), ca_f(40.0))) * ca_f(0.42);

    // Animated directional pulse dashes traveling launch (0) -> target (1).
    let tArc = in.info.x;
    let dashCount = max(ca.ringMeta.w, 8.0);
    let dashCoordH = ca_f(fract(tArc * dashCount - phase * 2.0));
    let dashPulse = select(
      ca_f(0.52) +
        ca_f(0.68) *
          smoothstep(ca_f(0.10), ca_f(0.42), dashCoordH) *
          (ca_f(1.0) - smoothstep(ca_f(0.58), ca_f(0.92), dashCoordH)),
      ca_f(0.88),
      reducedMotion,
    );

    // Dim already-flown tail slightly during active flight so remaining trajectory stands out.
    let progress = ca.flight.y;
    let phaseId = ca.flight.z;
    let tArcH = ca_f(clamp(tArc, 0.0, 1.0));
    let trailWeight = ca_f(select(1.0, mix(0.32, 1.15, smoothstep(progress - 0.06, progress + 0.03, tArc)), phaseId > 0.5));

    // Gentle endpoint taper at exact launch/landing anchors.
    let endFade =
      smoothstep(ca_f(0.0), ca_f(0.035), tArcH) *
      (ca_f(1.0) - smoothstep(ca_f(0.965), ca_f(1.0), tArcH));
    glow = (core * ca_f(1.15) + sheath) * dashPulse * trailWeight * max(endFade, ca_f(0.25));
    col = mix(col, ca_vec3(ca_f(0.96), ca_f(0.99), ca_f(1.0)), core * ca_f(0.45));
  } else if (mode < 1.5) {
    // Altitude apex marker: crisp diamond reticle + soft concentric altitude halo.
    let p = in.uv;
    let rad = length(p);
    if (rad > 1.0) {
      return vec4<f32>(0.0);
    }
    let radH = ca_f(rad);
    let diamondH = ca_f(abs(p.x) + abs(p.y));
    let dRingH = (diamondH - ca_f(0.58)) * ca_f(8.5);
    let ring = exp2(-min((dRingH * dRingH) * ca_f(1.44269504), ca_f(40.0)));
    let halo = exp2(-min(radH * radH * ca_f(6.49212768), ca_f(40.0))) * ca_f(0.55);
    let breathe = ca_f(select(0.84 + 0.16 * sin(fract(phase) * CA_TWO_PI), 0.92, reducedMotion));
    glow = (ring * ca_f(1.25) + halo) * breathe;
    col = mix(col, ca_vec3(ca_f(1.0), ca_f(1.0), ca_f(1.0)), ring * ca_f(0.55));
  } else {
    // Landing target ring: crisp outer circle + secondary pulse ring + center dot.
    let rad = length(in.uv);
    if (rad > 1.0) {
      return vec4<f32>(0.0);
    }
    let radH = ca_f(rad);
    let dOuterH = (radH - ca_f(0.80)) * ca_f(14.0);
    let outerRing = exp2(-min((dOuterH * dOuterH) * ca_f(1.44269504), ca_f(40.0)));
    let pulseRadH = ca_f(select(fract(phase) * 0.78, 0.44, reducedMotion));
    let dInnerH = (radH - pulseRadH) * ca_f(12.0);
    let innerRing =
      exp2(-min((dInnerH * dInnerH) * ca_f(1.44269504), ca_f(40.0))) *
      ((ca_f(1.0) - pulseRadH * ca_f(0.7)) * ca_f(0.75));
    let centerDot = exp2(-min(radH * radH * ca_f(51.9370215), ca_f(40.0))) * ca_f(0.85);
    glow = outerRing * ca_f(1.25) + innerRing + centerDot;
    col = mix(col, ca_vec3(ca_f(0.92), ca_f(1.0), ca_f(0.96)), outerRing * ca_f(0.45));
  }

  let safeAlphaH = ca_f(clamp(select(0.0, alpha, alpha >= 0.0), 0.0, 4.0));
  let energyH = glow * safeAlphaH;
  if (energyH <= ca_f(0.004)) {
    return vec4<f32>(0.0);
  }

  return vec4<f32>(clampChordArcHdr(vec3<f32>(col * energyH), CA_MAX_HDR), 0.0);
}
