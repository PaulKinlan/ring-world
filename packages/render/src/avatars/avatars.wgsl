// 3D Instanced Remote Explorer & AI-Agent Avatar Pass (`?flags=explorer-avatars`, order 349).
// Prepended with FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Renders sleek human/agent silhouettes (explorer, flycycle, ship) + distinct elevated geometric
// diamond/halo AI-Agent emblems (`mode == 3`) with reversed-Z depthTex occlusion and
// `ctx.sharedColorPass` coalescing.

// Hardware reversed-Z early depth rejection (`greater-equal` on read-only depth attachment)
// eliminates per-fragment `textureLoad(depthTex)` checks when coalesced (`hasReadOnlyDepth`).
override AV_HW_DEPTH: bool = false;

const AV_TWO_PI: f32 = 6.283185307179586;
const AVATAR_HDR_CAP: f32 = 2.4;

fn clampAvatarHdr(rgb: vec3<f32>) -> vec3<f32> {
  let safe = vec3<f32>(
    select(0.0, rgb.x, rgb.x == rgb.x),
    select(0.0, rgb.y, rgb.y == rgb.y),
    select(0.0, rgb.z, rgb.z == rgb.z),
  );
  let clamped = clamp(safe, vec3<f32>(0.0), vec3<f32>(1e20));
  let peak = max(clamped.x, max(clamped.y, clamped.z));
  if (peak > AVATAR_HDR_CAP) {
    return clamped * (AVATAR_HDR_CAP / peak);
  }
  return clamped;
}

struct AvatarUniforms {
  // x: instanceCount, y: timeS, z: reducedMotion (0|1), w: pulseHz (<= 0.35 Hz)
  info: vec4<f32>,
  // x: radiusM, y: camH, z: hideAgents, w: intensity
  ringMeta: vec4<f32>,
  // x: humanCount, y: agentCount, z: agentEmblems, w: spare
  counts: vec4<f32>,
  spare: vec4<f32>,
};

struct AvatarInstanceData {
  // x: ds, y: du, z: h, w: scaleM
  posScale: vec4<f32>,
  // x: yawRad, y: pitchRad, z: speedMps, w: accentHue
  motion: vec4<f32>,
  // x: mode (0=explorer, 1=flycycle, 2=ship, 3=agent-emblem), y: isAgent (0|1), z: alpha, w: idx
  flags: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> av: AvatarUniforms;
@group(0) @binding(2) var<storage, read> instances: array<AvatarInstanceData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) color: vec3<f32>,
  // x: mode (0..3), y: isAnimatedAgent (0|1), z: alpha * breathe, w: phase
  @location(2) @interpolate(flat) info: vec4<f32>,
};

fn avSafeNorm(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 > 1e-8) {
    return v * inverseSqrt(l2);
  }
  return fallback;
}

fn avPalette(isAgent: bool, mode: f32, hue: f32) -> vec3<f32> {
  if (mode > 2.5) {
    // AI-Agent geometric diamond/halo emblem: unmistakable electric cyan-violet.
    return mix(vec3<f32>(0.22, 0.95, 1.00), vec3<f32>(0.76, 0.44, 1.00), 0.35 + 0.30 * hue);
  }
  if (isAgent) {
    // AI-Agent body silhouette: cool holographic cyan-indigo.
    return mix(vec3<f32>(0.20, 0.86, 1.00), vec3<f32>(0.54, 0.62, 1.00), hue);
  }
  // Human explorer / craft: warm sunlit amber-gold to coral-cream.
  return mix(vec3<f32>(1.00, 0.78, 0.34), vec3<f32>(1.00, 0.58, 0.38), hue);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = vec3<f32>(0.0);
  out.info = vec4<f32>(0.0);

  let activeCount = u32(max(av.info.x, 0.0) + 0.5);
  if (iid >= activeCount) {
    return out;
  }

  // Retain the vertex-stage depthTex dimensions check on all pipeline variants: on Metal 3 this keeps
  // coalesced `readOnlyDepth` vertex/fragment scheduling hazard-free (~2.4x faster than stripping it).
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let inst = instances[iid];
  let alpha = clamp(inst.flags.z, 0.0, 2.0) * clamp(av.ringMeta.w, 0.0, 2.0);
  if (alpha <= 0.01) {
    return out;
  }

  let radiusM = max(av.ringMeta.x, 1000.0);
  let camH = av.ringMeta.y;
  let mode = inst.flags.x;
  let isAgent = inst.flags.y > 0.5;
  let scaleM = max(inst.posScale.w, 0.5);

  let center = cylinderCamRelPos(
    inst.posScale.x,
    inst.posScale.y,
    inst.posScale.z,
    camH,
    radiusM,
  );
  let distCam = length(center);
  if (distCam < 0.75) {
    return out;
  }

  let viewDir = center / distCam;
  let localUp = cylinderRotateNormal(vec3<f32>(0.0, 0.0, 1.0), inst.posScale.x, radiusM);
  var right = cross(viewDir, localUp);
  if (dot(right, right) < 1e-6) {
    right = cross(viewDir, vec3<f32>(0.0, 1.0, 0.0));
  }
  right = avSafeNorm(right, vec3<f32>(0.0, 1.0, 0.0));
  let up = avSafeNorm(cross(right, viewDir), localUp);

  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);
  let vSigned = select(-1.0, 1.0, (vid & 2u) != 0u);

  // Distance-adaptive minimum angular scale keeps distant explorers & agent emblems readable.
  let minAngularScale = select(distCam * 0.014, distCam * 0.018, mode > 2.5);
  let halfSize = max(scaleM * 0.65, minAngularScale);
  let aspectX = select(1.0, 1.35, mode > 0.5 && mode < 2.5);
  let aspectY = select(1.0, 1.25, mode < 0.5);

  // Subtle vertical hover bob for AI-Agent emblem (frozen under reducedMotion).
  let reducedMotion = av.info.z > 0.5;
  let pulseHz = select(clamp(av.info.w, 0.0, 0.35), 0.0, reducedMotion);
  let bob = select(
    0.0,
    sin(av.info.y * pulseHz * AV_TWO_PI + inst.flags.w * 0.9) * halfSize * 0.10,
    mode > 2.5 && !reducedMotion,
  );

  // Anchor explorer feet near pos.h by shifting body center upward by +halfSize * 0.72.
  let verticalAnchor = select(0.0, halfSize * 0.72, mode < 0.5);
  let worldPos =
    center +
    right * (uCoord * halfSize * aspectX) +
    up * (vSigned * halfSize * aspectY + verticalAnchor + bob);

  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  let outClipZ = select(clip.z, min(clip.z + 2e-5 * max(clip.w, 0.0), clip.w), AV_HW_DEPTH);
  let vsPhase = select(av.info.y * pulseHz * AV_TWO_PI + inst.flags.w * 0.73, 0.0, reducedMotion);
  let vsBreathe = select(0.86 + 0.14 * sin(vsPhase), 0.92, reducedMotion);
  let isAnimAgent = select(0.0, 1.0, isAgent && !reducedMotion);

  out.pos = vec4<f32>(clip.x, clip.y, outClipZ, clip.w);
  out.uv = vec2<f32>(uCoord, vSigned);
  out.color = avPalette(isAgent, mode, clamp(inst.motion.w, 0.0, 1.0));
  out.info = vec4<f32>(mode, isAnimAgent, alpha * vsBreathe, vsPhase);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let alpha = in.info.z;
  if (alpha <= 0.005) {
    return vec4<f32>(0.0);
  }

  let p = in.uv;
  let rad2 = dot(p, p);
  if (rad2 > 1.1664) {
    return vec4<f32>(0.0);
  }

  if (!AV_HW_DEPTH) {
    // Reversed-Z depth occlusion against scene depthTex (sky = 0.0, near > far).
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    let px = clamp(vec2<i32>(floor(in.pos.xy)), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
    let sceneDepth = textureLoad(depthTex, px, 0);
    let fragDepth = clamp(in.pos.z, 0.0, 1.0);
    if (sceneDepth > 0.0 && sceneDepth > fragDepth + 2e-5) {
      return vec4<f32>(0.0);
    }
  }

  let mode = in.info.x;
  let isAnimAgent = in.info.y > 0.5;
  let phase = in.info.w;
  const LOG2E: f32 = 1.4426950408889634;

  var glow = 0.0;
  var coreHighlight = 0.0;

  if (mode < 0.5) {
    // Mode 0: Explorer traveller silhouette (head halo + tapered shoulders/cloak + visor glint).
    let headD = length(p - vec2<f32>(0.0, 0.52));
    let headFill = 1.0 - smoothstep(0.16, 0.25, headD);
    let hRim = (headD - 0.21) * 14.0;
    let headRim = exp2(-(hRim * hRim) * LOG2E);

    let bodyY = clamp(p.y, -0.78, 0.28);
    let bodyWidth = mix(0.18, 0.34, (bodyY + 0.78) / 1.06);
    let bodyDx = abs(p.x) / max(bodyWidth, 0.05);
    let inBodyY = smoothstep(-0.84, -0.70, p.y) * (1.0 - smoothstep(0.22, 0.34, p.y));
    let bodyFill = (1.0 - smoothstep(0.75, 1.05, bodyDx)) * inBodyY;
    let bRim = (bodyDx - 0.92) * 7.5;
    let bodyEdge = exp2(-(bRim * bRim) * LOG2E) * inBodyY;

    let aura = exp2(-rad2 * (3.8 * LOG2E)) * 0.28;
    // Agents get crisp subtle holographic scanlines inside the silhouette.
    let scan = select(1.0, 0.78 + 0.22 * sin(p.y * 28.0 + phase), isAnimAgent);
    glow = (headFill * 0.75 + bodyFill * 0.58) * scan + (headRim + bodyEdge) * 0.95 + aura;
    coreHighlight = max(headRim, bodyEdge) * 0.55;
  } else if (mode < 1.5) {
    // Mode 1: Flycycle sleek swept twin-pod skimmer silhouette.
    let hullW = mix(0.62, 0.14, smoothstep(-0.35, 0.55, p.y));
    let inY = smoothstep(-0.48, -0.32, p.y) * (1.0 - smoothstep(0.45, 0.62, p.y));
    let hullDx = abs(p.x) / max(hullW, 0.08);
    let hull = (1.0 - smoothstep(0.72, 1.02, hullDx)) * inY;
    let dpL = p - vec2<f32>(-0.46, -0.28);
    let dpR = p - vec2<f32>(0.46, -0.28);
    let podL = exp2(-dot(dpL, dpL) * (28.0 * LOG2E));
    let podR = exp2(-dot(dpR, dpR) * (28.0 * LOG2E));
    let aura = exp2(-rad2 * (4.2 * LOG2E)) * 0.30;
    glow = hull * 0.95 + (podL + podR) * 1.15 + aura;
    coreHighlight = min(1.0, podL + podR) * 0.65;
  } else if (mode < 2.5) {
    // Mode 2: Personal Ship delta-wing craft silhouette with dual plasma nacelles.
    let wingW = mix(0.86, 0.16, smoothstep(-0.32, 0.60, p.y));
    let inY = smoothstep(-0.42, -0.24, p.y) * (1.0 - smoothstep(0.50, 0.66, p.y));
    let wingDx = abs(p.x) / max(wingW, 0.08);
    let wing = (1.0 - smoothstep(0.76, 1.02, wingDx)) * inY;
    let wRim = (wingDx - 0.90) * 8.0;
    let wingRim = exp2(-(wRim * wRim) * LOG2E) * inY;
    let dnL = p - vec2<f32>(-0.34, -0.34);
    let dnR = p - vec2<f32>(0.34, -0.34);
    let nacL = exp2(-dot(dnL, dnL) * (22.0 * LOG2E));
    let nacR = exp2(-dot(dnR, dnR) * (22.0 * LOG2E));
    let aura = exp2(-rad2 * (3.5 * LOG2E)) * 0.32;
    glow = wing * 0.85 + wingRim * 0.90 + (nacL + nacR) * 1.25 + aura;
    coreHighlight = min(1.0, wingRim * 0.45 + nacL + nacR) * 0.65;
  } else {
    // Mode 3: Distinct glowing geometric AI-Agent Diamond + Outer Halo Emblem!
    let rad = sqrt(rad2);
    let diamond = abs(p.x) + abs(p.y);
    let dOuter = (diamond - 0.68) * 11.0;
    let outerDiamond = exp2(-(dOuter * dOuter) * LOG2E);
    let dInner = (diamond - 0.32) * 14.0;
    let innerDiamond = exp2(-(dInner * dInner) * LOG2E);
    let dHalo = (rad - 0.86) * 13.0;
    let outerHalo = exp2(-(dHalo * dHalo) * LOG2E) * 0.72;
    let centerCore = exp2(-rad2 * (32.0 * LOG2E)) * 0.95;
    let softAura = exp2(-rad2 * (4.5 * LOG2E)) * 0.38;
    glow = outerDiamond * 1.35 + innerDiamond * 0.95 + outerHalo + centerCore + softAura;
    coreHighlight = min(1.0, outerDiamond * 0.65 + centerCore * 0.80);
  }

  let energy = glow * alpha;
  if (energy <= 0.004) {
    return vec4<f32>(0.0);
  }

  let baseH = avvec3(clamp(in.color, vec3<f32>(0.0), vec3<f32>(64.0)));
  let hiH = avf16(clamp(coreHighlight, 0.0, 0.8));
  let energyH = avf16(clamp(energy, 0.0, 64.0));
  let colH = mix(baseH, avvec3(avf16(0.96), avf16(0.99), avf16(1.0)), hiH);
  return vec4<f32>(clampAvatarHdr(vec3<f32>(colH * energyH)), 0.0);
}
