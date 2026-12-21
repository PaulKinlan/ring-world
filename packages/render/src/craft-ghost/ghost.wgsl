// Translucent holographic craft silhouette, beacon column, and ribbon wake trail
// (`?flags=craft-ghost`, Refs #331, #1115). Prepended with FRAME_UNIFORMS_WGSL in pass.ts.

// Hardware reversed-Z early depth rejection (`greater-equal` on read-only depth attachment) strips
// per-pixel fragment `textureLoad(depthTex)` work when coalesced (`hasReadOnlyDepth`).
override GG_HW_DEPTH: bool = false;
const GG_MAX_HDR: f32 = 2.6;

// Metal 3 -ffast-math-safe hue-preserving HDR cap using ordered comparisons (no self-equality).
fn clampGhostHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)));
  let safe = select(finite, vec3<f32>(maxHdr), rgb > vec3<f32>(1e20));
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, maxHdr / max(peak, 1e-5), peak > maxHdr);
  return safe * scale;
}

struct GhostInstance {
  // xyz: camera-relative position (m), w: kind (0 = ribbon node, 1 = ghost craft + beacon)
  posKind: vec4<f32>,
  // x: fwdS, y: fwdU, z: trail age [0..1] (kind 0) or boost (kind 1), w: trail scale / craft roll
  attrs: vec4<f32>,
};

struct GhostUniforms {
  // xyz: camera right, w: timeS
  camRight: vec4<f32>,
  // xyz: camera up, w: reducedMotion (0 or 1)
  camUp: vec4<f32>,
  // x: mode (0=PB emerald-cyan, 1=Champion solar-gold), y: maxDistM, z: speedMps, w: count
  cfg: vec4<f32>,
  // reserved
  spare: vec4<f32>,
  items: array<GhostInstance, 33>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ghost: GhostUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct GhostVOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: gg_vec2,
  @location(1) @interpolate(flat, either) kind: gg_f,
  @location(2) @interpolate(flat, either) ageBoost: gg_f,
  @location(3) @interpolate(flat, either) mode: gg_f,
  @location(4) @interpolate(flat, either) distFade: gg_f,
};

fn safeGhostNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 <= 1e-10) {
    return fallback;
  }
  return v * inverseSqrt(l2);
}

fn ghostQuadUv(vid: u32) -> vec2<f32> {
  let x = select(-1.0, 1.0, (vid & 1u) != 0u);
  let y = select(-1.0, 1.0, (vid & 2u) != 0u);
  return vec2<f32>(x, y);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> GhostVOut {
  var vres: GhostVOut;
  vres.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  vres.uv = gg_vec2(gg_f(0.0));
  vres.kind = gg_f(0.0);
  vres.ageBoost = gg_f(0.0);
  vres.mode = gg_f(0.0);
  vres.distFade = gg_f(0.0);

  if (iid >= 33u) {
    return vres;
  }

  // Retain the vertex-stage depthTex dimensions check on all pipeline variants: on Metal 3 this keeps
  // vertex/fragment scheduling hazard-free across both depthless and coalesced `readOnlyDepth` draws.
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return vres;
  }

  let inst = ghost.items[iid];
  let center = inst.posKind.xyz;
  let kind = inst.posKind.w;
  let distM = sqrt(max(dot(center, center), 0.25));
  let maxDistM = max(ghost.cfg.y, 1000.0);
  let distFade = 1.0 - smoothstep(maxDistM * 0.72, maxDistM, distM);
  if (distFade <= 0.002) {
    return vres;
  }

  let q = ghostQuadUv(vid);
  let isCraft = kind > 0.5;
  let minAngular = distM * 0.004;

  var worldPos: vec3<f32>;
  if (isCraft) {
    let toCam = safeGhostNorm3(-center, vec3<f32>(-1.0, 0.0, 0.0));
    let right = safeGhostNorm3(vec3<f32>(-toCam.y, toCam.x, 0.0), ghost.camRight.xyz);
    let halfW = max(3.6, minAngular * 1.4);
    let totalH = max(14.0, halfW * 3.8);
    // Anchor craft center at y = -0.35 so upper 65% forms a tall beacon spire.
    let yOff = (q.y * 0.5 + 0.5) * totalH - halfW;
    worldPos = center + right * (q.x * halfW) + vec3<f32>(0.0, 0.0, yOff);
  } else {
    let fwd = safeGhostNorm3(vec3<f32>(inst.attrs.x, inst.attrs.y, 0.0), vec3<f32>(1.0, 0.0, 0.0));
    let side = safeGhostNorm3(vec3<f32>(-fwd.y, fwd.x, 0.0), ghost.camRight.xyz);
    let age01 = clamp(inst.attrs.z, 0.0, 1.0);
    let scale = max(inst.attrs.w, 0.5) * (1.0 - age01 * 0.55);
    let wHalf = max(1.6 * scale, minAngular * 0.55);
    let lHalf = max(4.2 * scale, minAngular * 0.85);
    worldPos = center + side * (q.x * wHalf) + fwd * (q.y * lHalf);
  }

  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  let outClipZ = select(clip.z, min(clip.z + 0.00015 * max(clip.w, 0.0), clip.w), GG_HW_DEPTH);
  vres.pos = vec4<f32>(clip.x, clip.y, outClipZ, clip.w);
  vres.uv = gg_vec2(q);
  vres.kind = select(gg_f(0.0), gg_f(1.0), isCraft);
  vres.ageBoost = gg_f(clamp(select(0.0, inst.attrs.z, inst.attrs.z >= 0.0), 0.0, 4.0));
  vres.mode = select(gg_f(0.0), gg_f(1.0), ghost.cfg.x > 0.5);
  vres.distFade = gg_f(clamp(distFade, 0.0, 1.0));
  return vres;
}

@fragment
fn fs(frag: GhostVOut) -> @location(0) vec4<f32> {
  let distFade = frag.distFade;
  if (!(distFade > gg_f(0.002))) {
    return vec4<f32>(0.0);
  }

  if (!GG_HW_DEPTH) {
    // Reversed-Z occlusion check against opaque terrain depth buffer.
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x > 0 && dims.y > 0) {
      let px = clamp(vec2<i32>(frag.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
      let sceneDepth = textureLoad(depthTex, px, 0);
      if (frag.pos.z + 0.00015 < sceneDepth) {
        return vec4<f32>(0.0);
      }
    }
  }

  let pbColor = gg_vec3(gg_f(0.22), gg_f(0.96), gg_f(0.78));
  let champColor = gg_vec3(gg_f(1.05), gg_f(0.78), gg_f(0.24));
  let tint = select(pbColor, champColor, frag.mode > gg_f(0.5));

  let isCraft = frag.kind > gg_f(0.5);
  var alpha: gg_f = gg_f(0.0);
  var hdrScale: gg_f = gg_f(1.0);

  if (isCraft) {
    // Sleek holographic diamond wing at bottom + rising vertical beacon spire.
    let p = gg_vec2(frag.uv.x, frag.uv.y * gg_f(0.5) + gg_f(0.5));
    let craftCenter = gg_vec2(p.x, (p.y - gg_f(0.14)) * gg_f(5.2));
    let dCraft = abs(craftCenter.x) * gg_f(0.85) + abs(craftCenter.y);
    let craftBody = gg_f(1.0) - smoothstep(gg_f(0.55), gg_f(0.82), dCraft);
    let spireCore =
      (gg_f(1.0) - smoothstep(gg_f(0.03), gg_f(0.22), abs(p.x))) *
      smoothstep(gg_f(0.14), gg_f(0.28), p.y) *
      (gg_f(1.0) - smoothstep(gg_f(0.55), gg_f(1.0), p.y));
    let boostMult = select(gg_f(1.0), gg_f(1.35), frag.ageBoost > gg_f(0.5));
    let calmMult = select(gg_f(1.0), gg_f(0.85), ghost.camUp.w > 0.5);
    alpha = clamp((craftBody * gg_f(0.78) + spireCore * gg_f(0.42)) * distFade * calmMult, gg_f(0.0), gg_f(0.92));
    hdrScale = (gg_f(1.25) + craftBody * gg_f(0.5)) * boostMult;
  } else {
    // Trail chevron wake fading cleanly by age01.
    let age01 = clamp(frag.ageBoost, gg_f(0.0), gg_f(1.0));
    let diamond = abs(frag.uv.x) + abs(frag.uv.y) * gg_f(0.65);
    let body = gg_f(1.0) - smoothstep(gg_f(0.45), gg_f(0.92), diamond);
    let ageFade = (gg_f(1.0) - age01) * (gg_f(1.0) - age01 * gg_f(0.35));
    alpha = clamp(body * ageFade * gg_f(0.56) * distFade, gg_f(0.0), gg_f(0.72));
    hdrScale = gg_f(1.1);
  }

  if (!(alpha > gg_f(0.002))) {
    return vec4<f32>(0.0);
  }
  let hdrRgb = clampGhostHdr(vec3<f32>(tint * (hdrScale * alpha)), GG_MAX_HDR);
  return vec4<f32>(hdrRgb, f32(alpha));
}
