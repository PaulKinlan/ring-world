// Curved wingtip slipstream ribbons & Mach boost shock rings (`?flags=craft-slipstream`, order 346).
// Prepended with FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts. Uses cylinderCamRelPos
// + reversed-Z depthTex occlusion and zero depthStencilAttachment for sharedColorPass coalescing.

// Hardware reversed-Z early depth rejection (`greater-equal` on read-only depth attachment) strips
// per-pixel fragment `textureLoad(depthTex)` work when coalesced into a `hasReadOnlyDepth` pass.
override CS_HW_DEPTH: bool = false;

const CS_TWO_PI: f32 = 6.283185307179586;
const CS_MAX_HDR: f32 = 2.5;

// Metal-3-fast-math-safe ordered-comparison f32 hue-preserving HDR cap (maps NaN/neg -> 0, +Inf -> cap).
fn clampCraftSlipstreamHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let cap = select(CS_MAX_HDR, maxHdr, maxHdr >= 0.0 && maxHdr <= 64.0);
  let r = select(0.0, select(cap, rgb.r, rgb.r <= 65504.0), rgb.r >= 0.0);
  let g = select(0.0, select(cap, rgb.g, rgb.g <= 65504.0), rgb.g >= 0.0);
  let b = select(0.0, select(cap, rgb.b, rgb.b <= 65504.0), rgb.b >= 0.0);
  let safe = vec3<f32>(r, g, b);
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return safe * scale;
}

struct SlipstreamUniforms {
  // x: active node count, y: timeS, z: reducedMotion (0 or 1), w: shimmerHz (<= 0.30 Hz)
  info: vec4<f32>,
  // x: tierId (0=none, 1=suit, 2=flycycle, 3=ship), y: speedMps, z: boostActive (0 or 1), w: elementsPerNode
  craftMeta: vec4<f32>,
  // rgb: star tint, w: rollRad
  tint: vec4<f32>,
};

struct SlipstreamNodeData {
  // x: ds, y: du, z: h, w: widthM
  base: vec4<f32>,
  // xyz: dir * lengthM (heading vector), w: intensity
  trail: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cs: SlipstreamUniforms;
@group(0) @binding(2) var<storage, read> nodes: array<SlipstreamNodeData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: cs_vec2,
  @location(1) color: cs_vec3,
  @location(2) @interpolate(flat, either) mode: cs_f, // 0=wingtip ribbon, 1=mach ring
};

fn csSafeF16Vec3(rgb: vec3<f32>, maxVal: f32) -> cs_vec3 {
  let finite = select(vec3<f32>(0.0), rgb, (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)));
  let bounded = select(finite, vec3<f32>(maxVal), rgb > vec3<f32>(1e20));
  let peak = max(bounded.r, max(bounded.g, bounded.b));
  let scale = select(1.0, maxVal / max(peak, maxVal), peak > maxVal);
  return cs_vec3(bounded * scale);
}

fn csPalette(tierId: f32, isBoostRing: bool, axialFrac: cs_f) -> cs_vec3 {
  if (isBoostRing) {
    // Ionized Mach shock halo: hot white-gold ring shifting to cyan/cobalt.
    return mix(
      cs_vec3(cs_f(1.00), cs_f(0.88), cs_f(0.44)),
      cs_vec3(cs_f(0.36), cs_f(0.90), cs_f(1.00)),
      axialFrac,
    );
  }
  if (tierId < 2.5) {
    // Flycycle: twin cyan-gold ionized wingtip trails.
    return mix(
      cs_vec3(cs_f(0.24), cs_f(0.96), cs_f(1.00)),
      cs_vec3(cs_f(1.00), cs_f(0.80), cs_f(0.32)),
      axialFrac,
    );
  }
  // Ship: wide cobalt-amber hypersonic engine slipstream wake.
  return mix(
    cs_vec3(cs_f(0.28), cs_f(0.62), cs_f(1.00)),
    cs_vec3(cs_f(1.00), cs_f(0.72), cs_f(0.28)),
    axialFrac,
  );
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  // Strictly outside NDC clip volume so culled quads never stretch to viewport center (0, 0).
  out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  out.uv = cs_vec2(cs_f(0.0));
  out.color = cs_vec3(cs_f(0.0));
  out.mode = cs_f(0.0);

  let elemCount = max(u32(cs.craftMeta.w + 0.5), 1u);
  let nodeIdx = iid / elemCount;
  let subIdx = iid % elemCount;
  let activeCount = u32(max(cs.info.x, 0.0) + 0.5);
  if (nodeIdx >= activeCount) {
    return out;
  }

  let boostActive = cs.craftMeta.z > 0.5;
  let isMachRing = subIdx == 2u;
  if (isMachRing && !boostActive) {
    return out;
  }

  // Retain the vertex-stage depthTex dimensions check on all pipeline variants: on Metal 3 this keeps
  // coalesced `readOnlyDepth` vertex/fragment scheduling hazard-free (~2.4x faster than stripping it).
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let n = nodes[nodeIdx];
  let intensity = clamp(n.trail.w, 0.0, 2.0);
  if (intensity <= 0.02) {
    return out;
  }

  let trailLen2 = dot(n.trail.xyz, n.trail.xyz);
  if (trailLen2 <= 1e-6) {
    return out;
  }
  let trailLen = sqrt(trailLen2);
  let fwdDir = n.trail.xyz / trailLen;

  // Construct lateral wing & local up axes rolled by craft rollRad.
  let upHint = vec3<f32>(0.0, 0.0, 1.0);
  var baseRight = cross(fwdDir, upHint);
  let rightLen2 = dot(baseRight, baseRight);
  if (rightLen2 > 1e-6) {
    baseRight = baseRight * inverseSqrt(rightLen2);
  } else {
    baseRight = vec3<f32>(0.0, 1.0, 0.0);
  }
  let baseUp = cross(baseRight, fwdDir);
  let roll = cs.tint.w;
  let cr = cos(roll);
  let sr = sin(roll);
  let wingRight = baseRight * cr + baseUp * sr;
  let wingUp = -baseRight * sr + baseUp * cr;

  let reducedMotion = cs.info.z > 0.5;
  let shimmerHz = select(clamp(cs.info.w, 0.0, 0.30), 0.0, reducedMotion);
  let shimmerPhase = select(cs.info.y * shimmerHz * CS_TWO_PI, 0.0, reducedMotion) + f32(nodeIdx) * 0.45;
  let pulse = select(0.84 + 0.16 * sin(shimmerPhase), 0.90, reducedMotion);

  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);
  let vCoord = select(0.0, 1.0, (vid & 2u) != 0u);
  let wingSpan = max(n.base.w, 0.5);

  if (isMachRing) {
    // Expanding sonic shock ring perpendicular to fwdDir around the craft node.
    let ringPhase = select(fract(cs.info.y * 0.28 + f32(nodeIdx) * 0.18), 0.35, reducedMotion);
    let ringRadius = wingSpan * (1.25 + 1.65 * ringPhase);
    let ringCenter = cylinderCamRelPos(
      n.base.x - fwdDir.x * (ringPhase * 6.0),
      n.base.y - fwdDir.y * (ringPhase * 6.0),
      n.base.z - fwdDir.z * (ringPhase * 6.0),
      frame.cameraRing.z,
      frame.ring.x,
    );
    let worldPos = ringCenter + wingRight * (uCoord * ringRadius) + wingUp * ((vCoord * 2.0 - 1.0) * ringRadius);
    let clipRowW = vec4<f32>(
      frame.viewProj[0].w,
      frame.viewProj[1].w,
      frame.viewProj[2].w,
      frame.viewProj[3].w,
    );
    let centerW = dot(clipRowW, vec4<f32>(ringCenter, 1.0));
    let minCornerW =
      centerW -
      abs(dot(clipRowW.xyz, wingRight)) * ringRadius -
      abs(dot(clipRowW.xyz, wingUp)) * ringRadius;
    if (centerW <= 0.15 || minCornerW <= 0.05) {
      return out;
    }
    let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
    let fadeH = cs_f((1.0 - smoothstep(0.45, 1.0, ringPhase)) * intensity * pulse * 0.95);
    let starH = csSafeF16Vec3(cs.tint.rgb, 64.0);
    out.pos = clip;
    out.uv = cs_vec2(cs_f(uCoord), cs_f(vCoord * 2.0 - 1.0));
    out.color = csPalette(cs.craftMeta.x, true, cs_f(ringPhase)) * starH * fadeH;
    out.mode = cs_f(1.0);
    return out;
  }

  // Twin wingtip ionized ribbons trailing behind the craft along -fwdDir.
  // Clip the ribbon segment uniformly against w = 0.15 so trailing vertices behind the camera
  // never collapse a single triangle vertex toward screen center.
  let tipSign = select(-1.0, 1.0, subIdx == 1u);
  let tipOffset = wingRight * (tipSign * wingSpan);
  let startRel = cylinderCamRelPos(
    n.base.x + tipOffset.x,
    n.base.y + tipOffset.y,
    n.base.z + tipOffset.z,
    frame.cameraRing.z,
    frame.ring.x,
  );
  let endRel = cylinderCamRelPos(
    n.base.x + tipOffset.x - fwdDir.x * trailLen,
    n.base.y + tipOffset.y - fwdDir.y * trailLen,
    n.base.z + tipOffset.z - fwdDir.z * trailLen,
    frame.cameraRing.z,
    frame.ring.x,
  );
  let clipRowW = vec4<f32>(
    frame.viewProj[0].w,
    frame.viewProj[1].w,
    frame.viewProj[2].w,
    frame.viewProj[3].w,
  );
  let startW = dot(clipRowW, vec4<f32>(startRel, 1.0));
  let endW = dot(clipRowW, vec4<f32>(endRel, 1.0));
  let nearClipW = 0.15;
  if (max(startW, endW) <= nearClipW) {
    return out;
  }
  var v0 = 0.0;
  var v1 = 1.0;
  var p0 = startRel;
  var p1 = endRel;
  if (startW < nearClipW) {
    let t = clamp((nearClipW - startW) / max(endW - startW, 1e-5), 0.0, 1.0);
    p0 = mix(startRel, endRel, t);
    v0 = t;
  } else if (endW < nearClipW) {
    let t = clamp((startW - nearClipW) / max(startW - endW, 1e-5), 0.0, 1.0);
    p1 = mix(startRel, endRel, t);
    v1 = t;
  }
  if (v1 - v0 <= 1e-4) {
    return out;
  }

  let axialRel = select(p0, p1, vCoord > 0.5);
  let effV = select(v0, v1, vCoord > 0.5);
  let axialLen2 = dot(axialRel, axialRel);
  if (axialLen2 <= 1e-8) {
    return out;
  }
  let toCam = -axialRel * inverseSqrt(axialLen2);
  var side = cross(fwdDir, toCam);
  let sideLen2 = dot(side, side);
  if (sideLen2 > 1e-6) {
    side = side * inverseSqrt(sideLen2);
  } else {
    side = wingRight;
  }

  let ribbonHalfW = clamp(wingSpan * 0.14, 0.18, 2.4) * (1.0 - 0.55 * effV);
  let axialW = dot(clipRowW, vec4<f32>(axialRel, 1.0));
  let edgeSpanW = abs(dot(clipRowW.xyz, side)) * ribbonHalfW;
  let safeHalfW = select(ribbonHalfW, min(ribbonHalfW, max(0.0, (axialW - 0.05) / max(abs(dot(clipRowW.xyz, side)), 1e-5))), axialW - edgeSpanW <= 0.05);
  let worldPos = axialRel + side * (uCoord * safeHalfW);
  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);

  let starH = csSafeF16Vec3(cs.tint.rgb, 64.0);
  let colH = csPalette(cs.craftMeta.x, false, cs_f(effV)) * starH;
  out.pos = clip;
  out.uv = cs_vec2(cs_f(uCoord), cs_f(effV));
  out.color = colH * cs_f(intensity * pulse * 0.92);
  out.mode = cs_f(0.0);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (!CS_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      return vec4<f32>(0.0);
    }
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (in.pos.z < sceneDepth) {
      return vec4<f32>(0.0);
    }
  }

  let safeCol = in.color;

  if (in.mode > cs_f(0.5)) {
    let r2 = dot(in.uv, in.uv);
    if (!(r2 > cs_f(0.16) && r2 < cs_f(1.0))) {
      return vec4<f32>(0.0);
    }
    let band = clamp(cs_f(1.0) - abs(sqrt(r2) - cs_f(0.72)) * cs_f(3.8), cs_f(0.0), cs_f(1.0));
    let rgb = clampCraftSlipstreamHdr(vec3<f32>(safeCol * (band * band * band)), CS_MAX_HDR);
    return vec4<f32>(rgb, 0.0);
  }

  let u2 = in.uv.x * in.uv.x;
  if (!(u2 < cs_f(1.0))) {
    return vec4<f32>(0.0);
  }
  let v = in.uv.y;
  let oneMinusU2 = cs_f(1.0) - u2;
  let crossFall = oneMinusU2 * oneMinusU2;
  // Pre-inverted reciprocal smoothstep intervals avoiding per-fragment divisions on `0.08` and `0.75`.
  let t0 = clamp(v * cs_f(12.5), cs_f(0.0), cs_f(1.0));
  let s0 = t0 * t0 * (cs_f(3.0) - cs_f(2.0) * t0);
  let t1 = clamp((v - cs_f(0.25)) * cs_f(1.3333334), cs_f(0.0), cs_f(1.0));
  let s1 = cs_f(1.0) - t1 * t1 * (cs_f(3.0) - cs_f(2.0) * t1);
  let rgb = clampCraftSlipstreamHdr(vec3<f32>(safeCol * (crossFall * s0 * s1)), CS_MAX_HDR);
  return vec4<f32>(rgb, 0.0);
}
