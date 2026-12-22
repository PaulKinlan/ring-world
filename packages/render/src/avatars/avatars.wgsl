// 3D Instanced Remote Explorer & AI-Agent Avatar Pass (`?flags=explorer-avatars`, order 349).
// Prepended with FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Renders sleek human/agent silhouettes (explorer, flycycle, ship) + distinct elevated geometric
// diamond/halo AI-Agent emblems (`mode == 3`) with reversed-Z depthTex occlusion and
// `ctx.sharedColorPass` coalescing.

// Hardware reversed-Z early depth rejection (`greater-equal` on read-only depth attachment)
// eliminates per-fragment `textureLoad(depthTex)` checks when coalesced (`hasReadOnlyDepth`).
override AV_HW_DEPTH: bool = false;

const AV_TWO_PI: f32 = 6.283185307179586;
const AV_LOG2E: f32 = 1.4426950408889634;
const AVATAR_HDR_CAP: f32 = 2.4;

fn clampAvatarHdr(rgb: vec3<f32>) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)));
  let clamped = select(finite, vec3<f32>(AVATAR_HDR_CAP), rgb > vec3<f32>(1e20));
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
  // x: mode (0=explorer, 1=flycycle, 2=ship, 3=agent-emblem, 4=light held up), y: isAgent (0|1), z: alpha, w: idx
  flags: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> av: AvatarUniforms;
@group(0) @binding(2) var<storage, read> instances: array<AvatarInstanceData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: avvec2,
  @location(1) @interpolate(flat, either) color: avvec3,
  // x: mode (0..4), y: isAnimatedAgent (0|1), z: alpha * breathe, w: wrapped phase [0, 2*pi)
  @location(2) @interpolate(flat, either) info: avvec4,
};

fn avSafeNorm(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 > 1e-8) {
    return v * inverseSqrt(l2);
  }
  return fallback;
}

fn avPalette(isAgent: bool, mode: f32, hue: avf16) -> avvec3 {
  if (mode > 3.5) {
    // A light held up in greeting: lamplight, warmer and paler than any suit.
    return avvec3(avf16(1.00), avf16(0.80), avf16(0.46));
  }
  if (mode > 2.5) {
    // AI-Agent geometric diamond/halo emblem: unmistakable electric cyan-violet.
    return mix(
      avvec3(avf16(0.22), avf16(0.95), avf16(1.00)),
      avvec3(avf16(0.76), avf16(0.44), avf16(1.00)),
      avf16(0.35) + avf16(0.30) * hue,
    );
  }
  if (isAgent) {
    // AI-Agent body silhouette: cool holographic cyan-indigo.
    return mix(
      avvec3(avf16(0.20), avf16(0.86), avf16(1.00)),
      avvec3(avf16(0.54), avf16(0.62), avf16(1.00)),
      hue,
    );
  }
  // Human explorer / craft: warm sunlit amber-gold to coral-cream.
  return mix(
    avvec3(avf16(1.00), avf16(0.78), avf16(0.34)),
    avvec3(avf16(1.00), avf16(0.58), avf16(0.38)),
    hue,
  );
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = avvec2(avf16(0.0));
  out.color = avvec3(avf16(0.0));
  out.info = avvec4(avf16(0.0));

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
  let rawPhase = select(av.info.y * pulseHz * AV_TWO_PI + inst.flags.w * 0.73, 0.0, reducedMotion);
  let vsPhase = fract(rawPhase * (1.0 / AV_TWO_PI)) * AV_TWO_PI;
  let vsBreathe = select(0.86 + 0.14 * sin(vsPhase), 0.92, reducedMotion);
  let isAnimAgent = select(0.0, 1.0, isAgent && !reducedMotion);

  out.pos = vec4<f32>(clip.x, clip.y, outClipZ, clip.w);
  out.uv = avvec2(avf16(uCoord), avf16(vSigned));
  out.color = avPalette(isAgent, mode, avf16(clamp(inst.motion.w, 0.0, 1.0)));
  out.info = avvec4(
    avf16(clamp(mode, 0.0, 4.0)),
    avf16(isAnimAgent),
    avf16(clamp(alpha * vsBreathe, 0.0, 4.0)),
    avf16(vsPhase),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let alphaH = in.info.z;
  if (!(alphaH > avf16(0.005))) {
    return vec4<f32>(0.0);
  }

  let p = in.uv;
  let rad2 = dot(p, p);
  if (!(rad2 <= avf16(1.1664))) {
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

  let modeH = in.info.x;
  let isAnimAgent = in.info.y > avf16(0.5);
  let phaseH = in.info.w;
  let log2eH = avf16(AV_LOG2E);
  let minExpH = avf16(-20.0);

  var glowH = avf16(0.0);
  var coreHighlightH = avf16(0.0);

  if (modeH < avf16(0.5)) {
    // Mode 0: Explorer traveller silhouette (head halo + tapered shoulders/cloak + visor glint).
    let headD = length(p - avvec2(avf16(0.0), avf16(0.52)));
    let headFill = avf16(1.0) - smoothstep(avf16(0.16), avf16(0.25), headD);
    let hRim = clamp((headD - avf16(0.21)) * avf16(14.0), avf16(-8.0), avf16(8.0));
    let headRim = exp2(max(-(hRim * hRim) * log2eH, minExpH));

    let bodyY = clamp(p.y, avf16(-0.78), avf16(0.28));
    let bodyWidth = mix(avf16(0.18), avf16(0.34), (bodyY + avf16(0.78)) * avf16(1.0 / 1.06));
    let bodyDx = abs(p.x) / max(bodyWidth, avf16(0.05));
    let inBodyY =
      smoothstep(avf16(-0.84), avf16(-0.70), p.y) *
      (avf16(1.0) - smoothstep(avf16(0.22), avf16(0.34), p.y));
    let bodyFill = (avf16(1.0) - smoothstep(avf16(0.75), avf16(1.05), bodyDx)) * inBodyY;
    let bRim = clamp((bodyDx - avf16(0.92)) * avf16(7.5), avf16(-8.0), avf16(8.0));
    let bodyEdge = exp2(max(-(bRim * bRim) * log2eH, minExpH)) * inBodyY;

    let aura = exp2(max(-rad2 * avf16(3.8 * AV_LOG2E), minExpH)) * avf16(0.28);
    // Agents get crisp subtle holographic scanlines inside the silhouette.
    let scan = select(avf16(1.0), avf16(0.78) + avf16(0.22) * sin(p.y * avf16(28.0) + phaseH), isAnimAgent);
    glowH =
      (headFill * avf16(0.75) + bodyFill * avf16(0.58)) * scan +
      (headRim + bodyEdge) * avf16(0.95) +
      aura;
    coreHighlightH = max(headRim, bodyEdge) * avf16(0.55);
  } else if (modeH < avf16(1.5)) {
    // Mode 1: Flycycle sleek swept twin-pod skimmer silhouette.
    let hullW = mix(avf16(0.62), avf16(0.14), smoothstep(avf16(-0.35), avf16(0.55), p.y));
    let inY =
      smoothstep(avf16(-0.48), avf16(-0.32), p.y) *
      (avf16(1.0) - smoothstep(avf16(0.45), avf16(0.62), p.y));
    let hullDx = abs(p.x) / max(hullW, avf16(0.08));
    let hull = (avf16(1.0) - smoothstep(avf16(0.72), avf16(1.02), hullDx)) * inY;
    let dpL = p - avvec2(avf16(-0.46), avf16(-0.28));
    let dpR = p - avvec2(avf16(0.46), avf16(-0.28));
    let podL = exp2(max(-dot(dpL, dpL) * avf16(28.0 * AV_LOG2E), minExpH));
    let podR = exp2(max(-dot(dpR, dpR) * avf16(28.0 * AV_LOG2E), minExpH));
    let aura = exp2(max(-rad2 * avf16(4.2 * AV_LOG2E), minExpH)) * avf16(0.30);
    glowH = hull * avf16(0.95) + (podL + podR) * avf16(1.15) + aura;
    coreHighlightH = min(avf16(1.0), podL + podR) * avf16(0.65);
  } else if (modeH < avf16(2.5)) {
    // Mode 2: Personal Ship delta-wing craft silhouette with dual plasma nacelles.
    let wingW = mix(avf16(0.86), avf16(0.16), smoothstep(avf16(-0.32), avf16(0.60), p.y));
    let inY =
      smoothstep(avf16(-0.42), avf16(-0.24), p.y) *
      (avf16(1.0) - smoothstep(avf16(0.50), avf16(0.66), p.y));
    let wingDx = abs(p.x) / max(wingW, avf16(0.08));
    let wing = (avf16(1.0) - smoothstep(avf16(0.76), avf16(1.02), wingDx)) * inY;
    let wRim = clamp((wingDx - avf16(0.90)) * avf16(8.0), avf16(-8.0), avf16(8.0));
    let wingRim = exp2(max(-(wRim * wRim) * log2eH, minExpH)) * inY;
    let dnL = p - avvec2(avf16(-0.34), avf16(-0.34));
    let dnR = p - avvec2(avf16(0.34), avf16(-0.34));
    let nacL = exp2(max(-dot(dnL, dnL) * avf16(22.0 * AV_LOG2E), minExpH));
    let nacR = exp2(max(-dot(dnR, dnR) * avf16(22.0 * AV_LOG2E), minExpH));
    let aura = exp2(max(-rad2 * avf16(3.5 * AV_LOG2E), minExpH)) * avf16(0.32);
    glowH = wing * avf16(0.85) + wingRim * avf16(0.90) + (nacL + nacR) * avf16(1.25) + aura;
    coreHighlightH = min(avf16(1.0), wingRim * avf16(0.45) + nacL + nacR) * avf16(0.65);
  } else if (modeH > avf16(3.5)) {
    // Mode 4: a small bright lamp in a wide soft glow.
    let lamp = exp2(max(-rad2 * avf16(60.0 * AV_LOG2E), minExpH));
    let halo = exp2(max(-rad2 * avf16(9.0 * AV_LOG2E), minExpH));
    let edge = max(avf16(1.0) - rad2, avf16(0.0));
    glowH = lamp * avf16(2.4) + halo * avf16(0.55) + edge * edge * avf16(0.12);
    coreHighlightH = lamp * avf16(0.7);
  } else {
    // Mode 3: Distinct glowing geometric AI-Agent Diamond + Outer Halo Emblem!
    let rad = sqrt(max(rad2, avf16(0.0)));
    let diamond = abs(p.x) + abs(p.y);
    let dOuter = clamp((diamond - avf16(0.68)) * avf16(11.0), avf16(-8.0), avf16(8.0));
    let outerDiamond = exp2(max(-(dOuter * dOuter) * log2eH, minExpH));
    let dInner = clamp((diamond - avf16(0.32)) * avf16(14.0), avf16(-8.0), avf16(8.0));
    let innerDiamond = exp2(max(-(dInner * dInner) * log2eH, minExpH));
    let dHalo = clamp((rad - avf16(0.86)) * avf16(13.0), avf16(-8.0), avf16(8.0));
    let outerHalo = exp2(max(-(dHalo * dHalo) * log2eH, minExpH)) * avf16(0.72);
    let centerCore = exp2(max(-rad2 * avf16(32.0 * AV_LOG2E), minExpH)) * avf16(0.95);
    let softAura = exp2(max(-rad2 * avf16(4.5 * AV_LOG2E), minExpH)) * avf16(0.38);
    glowH = outerDiamond * avf16(1.35) + innerDiamond * avf16(0.95) + outerHalo + centerCore + softAura;
    coreHighlightH = min(avf16(1.0), outerDiamond * avf16(0.65) + centerCore * avf16(0.80));
  }

  let energyH = clamp(glowH * alphaH, avf16(0.0), avf16(64.0));
  if (!(energyH > avf16(0.004))) {
    return vec4<f32>(0.0);
  }

  let baseH = clamp(in.color, avvec3(avf16(0.0)), avvec3(avf16(64.0)));
  let hiH = clamp(coreHighlightH, avf16(0.0), avf16(0.8));
  let colH = mix(baseH, avvec3(avf16(0.96), avf16(0.99), avf16(1.0)), hiH);
  return vec4<f32>(clampAvatarHdr(vec3<f32>(colH * energyH)), 0.0);
}
