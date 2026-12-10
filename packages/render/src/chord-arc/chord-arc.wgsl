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
  @location(1) color: vec3<f32>,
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

fn caRegimeColor(altNorm: f32, tArc: f32, phaseId: f32) -> vec3<f32> {
  // Warm amber-gold inside atmosphere -> luminous cyan-azure at vacuum entry -> starlight violet at apex -> emerald-cyan on descent.
  let atmoColor = vec3<f32>(1.00, 0.72, 0.24);
  let vacColor = vec3<f32>(0.24, 0.90, 1.00);
  let apexColor = vec3<f32>(0.68, 0.56, 1.00);
  let reentryColor = vec3<f32>(0.22, 0.96, 0.72);

  let vacMix = smoothstep(0.65, 1.25, altNorm);
  let highMix = smoothstep(1.6, 4.0, altNorm);
  var col = mix(atmoColor, vacColor, vacMix);
  col = mix(col, apexColor, highMix * 0.55);
  // Subtle emerald tint approaching landing zone.
  let descendMix = smoothstep(0.72, 0.98, tArc) * (1.0 - vacMix * 0.45);
  col = mix(col, reentryColor, descendMix * 0.65);
  // Active coast boosts luminous clarity slightly over preview mode.
  let activeBoost = select(1.0, 1.16, phaseId > 0.5);
  return col * activeBoost;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = vec3<f32>(0.0);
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
  var col = vec3<f32>(0.0);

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
    col = select(vec3<f32>(1.00, 0.78, 0.30), vec3<f32>(0.58, 0.90, 1.00), aboveAir);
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

    col = vec3<f32>(0.24, 0.98, 0.78);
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
  var col = ca_vec3(min(select(vec3<f32>(0.0), in.color, in.color >= vec3<f32>(0.0)), vec3<f32>(64.0)));

  if (mode < 0.5) {
    // Ribbon cross-section: crisp luminous core + soft outer plasma sheath.
    let cross = abs(in.uv.x);
    let cross2 = cross * cross;
    let core = exp2(ca_f(-min(cross2 * 15.86964545, 40.0)));
    let sheath = exp2(ca_f(-min(cross2 * 4.03954612, 40.0))) * ca_f(0.42);

    // Animated directional pulse dashes traveling launch (0) -> target (1).
    let tArc = in.info.x;
    let dashCount = max(ca.ringMeta.w, 8.0);
    let dashCoord = fract(tArc * dashCount - phase * 2.0);
    let dashPulse = ca_f(select(
      0.52 + 0.68 * smoothstep(0.10, 0.42, dashCoord) * (1.0 - smoothstep(0.58, 0.92, dashCoord)),
      0.88,
      reducedMotion,
    ));

    // Dim already-flown tail slightly during active flight so remaining trajectory stands out.
    let progress = ca.flight.y;
    let phaseId = ca.flight.z;
    let trailWeight = ca_f(select(1.0, mix(0.32, 1.15, smoothstep(progress - 0.06, progress + 0.03, tArc)), phaseId > 0.5));

    // Gentle endpoint taper at exact launch/landing anchors.
    let endFade = ca_f(smoothstep(0.0, 0.035, tArc) * (1.0 - smoothstep(0.965, 1.0, tArc)));
    glow = (core * ca_f(1.15) + sheath) * dashPulse * trailWeight * max(endFade, ca_f(0.25));
    col = mix(col, ca_vec3(ca_f(0.96), ca_f(0.99), ca_f(1.0)), core * ca_f(0.45));
  } else if (mode < 1.5) {
    // Altitude apex marker: crisp diamond reticle + soft concentric altitude halo.
    let p = in.uv;
    let diamond = abs(p.x) + abs(p.y);
    let rad = length(p);
    if (rad > 1.0) {
      return vec4<f32>(0.0);
    }
    let dRing = (diamond - 0.58) * 8.5;
    let ring = exp2(ca_f(-min((dRing * dRing) * 1.44269504, 40.0)));
    let halo = exp2(ca_f(-min(rad * rad * 6.49212768, 40.0))) * ca_f(0.55);
    let breathe = ca_f(select(0.84 + 0.16 * sin(fract(phase) * CA_TWO_PI), 0.92, reducedMotion));
    glow = (ring * ca_f(1.25) + halo) * breathe;
    col = mix(col, ca_vec3(ca_f(1.0), ca_f(1.0), ca_f(1.0)), ring * ca_f(0.55));
  } else {
    // Landing target ring: crisp outer circle + secondary pulse ring + center dot.
    let rad = length(in.uv);
    if (rad > 1.0) {
      return vec4<f32>(0.0);
    }
    let dOuter = (rad - 0.80) * 14.0;
    let outerRing = exp2(ca_f(-min((dOuter * dOuter) * 1.44269504, 40.0)));
    let pulseRad = select(fract(phase) * 0.78, 0.44, reducedMotion);
    let dInner = (rad - pulseRad) * 12.0;
    let innerRing = exp2(ca_f(-min((dInner * dInner) * 1.44269504, 40.0))) * ca_f((1.0 - pulseRad * 0.7) * 0.75);
    let centerDot = exp2(ca_f(-min(rad * rad * 51.9370215, 40.0))) * ca_f(0.85);
    glow = outerRing * ca_f(1.25) + innerRing + centerDot;
    col = mix(col, ca_vec3(ca_f(0.92), ca_f(1.0), ca_f(0.96)), outerRing * ca_f(0.45));
  }

  let safeAlpha = clamp(select(0.0, alpha, alpha >= 0.0), 0.0, 4.0);
  let energy = f32(glow) * safeAlpha;
  if (energy <= 0.004) {
    return vec4<f32>(0.0);
  }

  return vec4<f32>(clampChordArcHdr(vec3<f32>(col) * energy, CA_MAX_HDR), 0.0);
}
