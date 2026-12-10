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
  @location(0) uv: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) @interpolate(flat) mode: f32, // 0=wingtip ribbon, 1=mach ring
};

fn csPalette(tierId: f32, isBoostRing: bool, axialFrac: f32) -> vec3<f32> {
  if (isBoostRing) {
    // Ionized Mach shock halo: hot white-gold ring shifting to cyan/cobalt.
    return mix(vec3<f32>(1.00, 0.88, 0.44), vec3<f32>(0.36, 0.90, 1.00), axialFrac);
  }
  if (tierId < 2.5) {
    // Flycycle: twin cyan-gold ionized wingtip trails.
    return mix(vec3<f32>(0.24, 0.96, 1.00), vec3<f32>(1.00, 0.80, 0.32), axialFrac);
  }
  // Ship: wide cobalt-amber hypersonic engine slipstream wake.
  return mix(vec3<f32>(0.28, 0.62, 1.00), vec3<f32>(1.00, 0.72, 0.28), axialFrac);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = vec3<f32>(0.0);
  out.mode = 0.0;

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
    let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
    if (clip.w <= 1e-4) {
      return out;
    }
    let fade = (1.0 - smoothstep(0.45, 1.0, ringPhase)) * intensity * pulse;
    out.pos = clip;
    out.uv = vec2<f32>(uCoord, vCoord * 2.0 - 1.0);
    out.color = csPalette(cs.craftMeta.x, true, ringPhase) * cs.tint.rgb * (fade * 0.95);
    out.mode = 1.0;
    return out;
  }

  // Twin wingtip ionized ribbons trailing behind the craft along -fwdDir.
  let tipSign = select(-1.0, 1.0, subIdx == 1u);
  let tipOffset = wingRight * (tipSign * wingSpan);
  let tailDs = n.base.x + tipOffset.x - fwdDir.x * (vCoord * trailLen);
  let tailDu = n.base.y + tipOffset.y - fwdDir.y * (vCoord * trailLen);
  let tailH = n.base.z + tipOffset.z - fwdDir.z * (vCoord * trailLen);

  let axialRel = cylinderCamRelPos(tailDs, tailDu, tailH, frame.cameraRing.z, frame.ring.x);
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

  let ribbonHalfW = clamp(wingSpan * 0.14, 0.18, 2.4) * (1.0 - 0.55 * vCoord);
  let worldPos = axialRel + side * (uCoord * ribbonHalfW);
  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  let col = csPalette(cs.craftMeta.x, false, vCoord) * cs.tint.rgb;
  out.pos = clip;
  out.uv = vec2<f32>(uCoord, vCoord);
  out.color = col * (intensity * pulse * 0.92);
  out.mode = 0.0;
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

  let colR = select(0.0, min(in.color.r, 64.0), in.color.r >= 0.0);
  let colG = select(0.0, min(in.color.g, 64.0), in.color.g >= 0.0);
  let colB = select(0.0, min(in.color.b, 64.0), in.color.b >= 0.0);
  let safeCol = cs_vec3(cs_f(colR), cs_f(colG), cs_f(colB));

  if (in.mode > 0.5) {
    let r2 = dot(in.uv, in.uv);
    if (r2 >= 1.0 || r2 <= 0.16) {
      return vec4<f32>(0.0);
    }
    let band = cs_f(clamp(1.0 - abs(sqrt(r2) - 0.72) * 3.8, 0.0, 1.0));
    let rgb = clampCraftSlipstreamHdr(vec3<f32>(safeCol * (band * band * band)), CS_MAX_HDR);
    return vec4<f32>(rgb, 0.0);
  }

  let u2 = in.uv.x * in.uv.x;
  if (u2 >= 1.0) {
    return vec4<f32>(0.0);
  }
  let v = in.uv.y;
  let crossFall = cs_f((1.0 - u2) * (1.0 - u2));
  // Pre-inverted reciprocal smoothstep intervals avoiding per-fragment divisions on `0.08` and `0.75`.
  let t0 = clamp(v * 12.5, 0.0, 1.0);
  let s0 = cs_f(t0 * t0 * (3.0 - 2.0 * t0));
  let t1 = clamp((v - 0.25) * 1.3333334, 0.0, 1.0);
  let s1 = cs_f(1.0 - t1 * t1 * (3.0 - 2.0 * t1));
  let rgb = clampCraftSlipstreamHdr(vec3<f32>(safeCol * (crossFall * s0 * s1)), CS_MAX_HDR);
  return vec4<f32>(rgb, 0.0);
}
