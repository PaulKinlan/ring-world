// 3D Articulated Wave 44-B Arcward Explorer Suit Shader (`<= 120 m`, `?flags=explorer-avatars`).
// Prepended with avf16/avvec2..4 aliases, FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, and OCTAHEDRAL_WGSL.

const SUIT_TWO_PI: f32 = 6.283185307179586;
const SUIT_HDR_CAP: f32 = 2.4;

struct SuitUniforms {
  // x: activeCount, y: timeS, z: reducedMotion (0|1), w: pulseHz
  info: vec4<f32>,
  // x: radiusM, y: camH, z: hideAgents, w: intensity
  ringMeta: vec4<f32>,
  // x: useReliefTex (0|1), y: frameLod (0..2), z: spare, w: spare
  counts: vec4<f32>,
  spare: vec4<f32>,
};

struct SuitInstanceData {
  // x: ds, y: du, z: h, w: scaleM
  posScale: vec4<f32>,
  // x: yawRad, y: pitchRad, z: speedMps, w: accentHue
  motion: vec4<f32>,
  // x: velH, y: isAgent (0|1), z: alpha, w: idx
  flags: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> suitAv: SuitUniforms;
@group(0) @binding(2) var<storage, read> suitInstances: array<SuitInstanceData>;

@group(1) @binding(0) var suitNormalTex: texture_2d<f32>;
@group(1) @binding(1) var suitMrTex: texture_2d<f32>;
@group(1) @binding(2) var suitSampler: sampler;

struct SuitVIn {
  @location(0) position: vec3<f32>,
  @location(1) normalOct: vec2<f32>,
  @location(2) uv: vec2<f32>,
  // x: matId/255, y: ao, z: edgeWear, w: boneId/255
  @location(3) masks: vec4<f32>,
};

struct SuitVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) camRelPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) uv: avvec2,
  // x: matId, y: ao, z: edgeWear, w: distCam
  @location(3) masksDist: vec4<f32>,
  // x: isAgent (0|1), y: hue, z: alpha, w: pulsePhase
  @location(4) @interpolate(flat) agentHue: avvec4,
};

fn rotAroundX(v: vec3<f32>, pivot: vec3<f32>, angle: f32) -> vec3<f32> {
  let p = v - pivot;
  let c = cos(angle);
  let s = sin(angle);
  return pivot + vec3<f32>(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
}

fn rotVecX(n: vec3<f32>, angle: f32) -> vec3<f32> {
  let c = cos(angle);
  let s = sin(angle);
  return vec3<f32>(n.x, n.y * c - n.z * s, n.y * s + n.z * c);
}

fn rotAroundY(v: vec3<f32>, pivot: vec3<f32>, angle: f32) -> vec3<f32> {
  let p = v - pivot;
  let c = cos(angle);
  let s = sin(angle);
  return pivot + vec3<f32>(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);
}

fn rotVecY(n: vec3<f32>, angle: f32) -> vec3<f32> {
  let c = cos(angle);
  let s = sin(angle);
  return vec3<f32>(n.x * c + n.z * s, n.y, -n.x * s + n.z * c);
}

struct PosedSuit {
  pos: vec3<f32>,
  normal: vec3<f32>,
};

fn poseExplorerVertex(
  inPos: vec3<f32>,
  inNorm: vec3<f32>,
  boneId: i32,
  inst: SuitInstanceData,
) -> PosedSuit {
  var p = inPos;
  var n = inNorm;
  let reduced = suitAv.info.z > 0.5;
  if (reduced) {
    return PosedSuit(p, n);
  }

  let t = suitAv.info.y;
  let idx = inst.flags.w;
  let speed = clamp(inst.motion.z, 0.0, 40.0);
  let pitch = clamp(inst.motion.y, -1.2, 1.2);
  let velH = clamp(inst.flags.x, -25.0, 25.0);

  let breathePhase = t * 1.65 + idx * 0.73;
  let breathe = sin(breathePhase);

  let flyWeight = clamp(
    max(abs(pitch) * 1.4, (speed - 5.5) * 0.16) + abs(velH) * 0.22,
    0.0,
    1.0,
  );
  let walkWeight = smoothstep(0.35, 2.1, speed) * (1.0 - flyWeight);
  let strideRate = 3.2 + min(speed, 8.0) * 0.85;
  let walkPhase = t * strideRate + idx * 1.13;
  let sWalk = sin(walkPhase);
  let cWalk = cos(walkPhase);

  let hipPivot = vec3<f32>(0.0, 0.92, 0.0);
  let waistPivot = vec3<f32>(0.0, 0.95, 0.0);
  let isUpper = boneId >= 1 && boneId <= 7;

  if (isUpper) {
    // Subtle chest breathing rise + slight shoulder settle.
    p.y = p.y + breathe * 0.008;
    if (boneId == 1 || boneId == 3) {
      let puff = 1.0 + breathe * 0.012;
      p.z = p.z * puff;
      p.x = p.x * (1.0 + breathe * 0.006);
    }
  }

  // Limb articulations prior to upper-body twist/lean.
  if (boneId == 4 || boneId == 5) {
    let shL = vec3<f32>(0.22, 1.40, 0.0);
    let armAng = -sWalk * 0.36 * walkWeight - 0.12 * flyWeight;
    if (boneId == 5) {
      let elbL = vec3<f32>(0.272, 1.15, 0.014);
      let bend = (0.18 + max(0.0, sWalk) * 0.32) * walkWeight + 0.24 * flyWeight;
      p = rotAroundX(p, elbL, -bend);
      n = rotVecX(n, -bend);
    }
    p = rotAroundX(p, shL, armAng);
    n = rotVecX(n, armAng);
  } else if (boneId == 6 || boneId == 7) {
    let shR = vec3<f32>(-0.22, 1.40, 0.0);
    let armAng = sWalk * 0.36 * walkWeight - 0.12 * flyWeight;
    if (boneId == 7) {
      let elbR = vec3<f32>(-0.272, 1.15, 0.014);
      let bend = (0.18 + max(0.0, -sWalk) * 0.32) * walkWeight + 0.24 * flyWeight;
      p = rotAroundX(p, elbR, -bend);
      n = rotVecX(n, -bend);
    }
    p = rotAroundX(p, shR, armAng);
    n = rotVecX(n, armAng);
  } else if (boneId == 8 || boneId == 9) {
    let hipL = vec3<f32>(0.11, 0.92, 0.0);
    let thighAng = sWalk * 0.44 * walkWeight - 0.24 * flyWeight;
    if (boneId == 9) {
      let kneeL = vec3<f32>(0.115, 0.51, 0.014);
      let kneeBend = max(0.0, -cWalk) * 0.52 * walkWeight + 0.18 * flyWeight;
      p = rotAroundX(p, kneeL, kneeBend);
      n = rotVecX(n, kneeBend);
    }
    p = rotAroundX(p, hipL, thighAng);
    n = rotVecX(n, thighAng);
  } else if (boneId == 10 || boneId == 11) {
    let hipR = vec3<f32>(-0.11, 0.92, 0.0);
    let thighAng = -sWalk * 0.44 * walkWeight - 0.24 * flyWeight;
    if (boneId == 11) {
      let kneeR = vec3<f32>(-0.115, 0.51, 0.014);
      let kneeBend = max(0.0, cWalk) * 0.52 * walkWeight + 0.18 * flyWeight;
      p = rotAroundX(p, kneeR, kneeBend);
      n = rotVecX(n, kneeBend);
    }
    p = rotAroundX(p, hipR, thighAng);
    n = rotVecX(n, thighAng);
  }

  if (isUpper) {
    let yawTwist = cWalk * 0.055 * walkWeight;
    p = rotAroundY(p, waistPivot, yawTwist);
    n = rotVecY(n, yawTwist);
    let flyLean = clamp(0.32 * flyWeight - pitch * 0.35 + walkWeight * 0.06, -0.25, 0.52);
    p = rotAroundX(p, waistPivot, flyLean);
    n = rotVecX(n, flyLean);
  }

  // Subtle stride bounce (pelvis stays grounded at rest).
  p.y = max(0.0, p.y + abs(sWalk) * 0.032 * walkWeight);
  let len2 = dot(n, n);
  if (len2 > 1e-8) {
    n = n * inverseSqrt(len2);
  }
  return PosedSuit(p, n);
}

fn suitToLocalBasis(v: vec3<f32>, c: f32, sn: f32) -> vec3<f32> {
  return vec3<f32>(v.z * c - v.x * sn, v.z * sn + v.x * c, v.y);
}

fn suitRingBasis(ds: f32, radiusM: f32) -> vec2<f32> {
  let R = max(1000.0, radiusM);
  let theta = ds / R;
  let halfTheta = 0.5 * theta;
  let sinTheta = theta * sincSafe(theta);
  let sinHalf = halfTheta * sincSafe(halfTheta);
  return vec2<f32>(1.0 - 2.0 * sinHalf * sinHalf, sinTheta);
}

fn suitRotateRing(localV: vec3<f32>, cs: vec2<f32>) -> vec3<f32> {
  return vec3<f32>(
    localV.x * cs.x - localV.z * cs.y,
    localV.y,
    localV.x * cs.y + localV.z * cs.x,
  );
}

fn placeSuitVertex(
  in: SuitVIn,
  inst: SuitInstanceData,
) -> SuitVOut {
  var out: SuitVOut;
  let rawNorm = octDecode(in.normalOct * 0.5 + 0.5);
  let boneId = i32(round(in.masks.w * 255.0));
  let posed = poseExplorerVertex(in.position, rawNorm, boneId, inst);

  let scale = max(inst.posScale.w, 0.4) / 1.85;
  let yaw = inst.motion.x;
  let cy = cos(yaw);
  let sy = sin(yaw);
  let localPos = suitToLocalBasis(posed.pos, cy, sy) * scale;
  let localN = suitToLocalBasis(posed.normal, cy, sy);

  let radiusM = max(suitAv.ringMeta.x, 1000.0);
  let camH = suitAv.ringMeta.y;
  let center = cylinderCamRelPos(
    inst.posScale.x,
    inst.posScale.y,
    inst.posScale.z,
    camH,
    radiusM,
  );
  let ringCs = suitRingBasis(inst.posScale.x, radiusM);
  let camRelPos = suitRotateRing(localPos, ringCs) + center;
  let worldN = normalize(suitRotateRing(localN, ringCs));

  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.camRelPos = camRelPos;
  out.worldNormal = worldN;
  out.uv = avvec2(in.uv);
  out.masksDist = vec4<f32>(in.masks.xyz, length(center));

  let reduced = suitAv.info.z > 0.5;
  let pulseHz = select(clamp(suitAv.info.w, 0.0, 0.35), 0.0, reduced);
  let phase = fract((suitAv.info.y * pulseHz * SUIT_TWO_PI + inst.flags.w * 0.73) / SUIT_TWO_PI) * SUIT_TWO_PI;
  out.agentHue = avvec4(
    avf16(inst.flags.y),
    avf16(clamp(inst.motion.w, 0.0, 1.0)),
    avf16(clamp(inst.flags.z, 0.0, 2.0)),
    avf16(phase),
  );
  return out;
}

@vertex
fn vsSuit(in: SuitVIn, @builtin(instance_index) iid: u32) -> SuitVOut {
  let count = u32(max(suitAv.info.x, 0.0) + 0.5);
  if (iid >= count) {
    var empty: SuitVOut;
    empty.pos = vec4<f32>(0.0, 0.0, -2.0, 1.0);
    empty.camRelPos = vec3<f32>(0.0);
    empty.worldNormal = vec3<f32>(0.0, 0.0, 1.0);
    empty.uv = avvec2(avf16(0.0));
    empty.masksDist = vec4<f32>(0.0);
    empty.agentHue = avvec4(avf16(0.0));
    return empty;
  }
  return placeSuitVertex(in, suitInstances[iid]);
}

struct SuitPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

@fragment
fn fsSuitPrepass(in: SuitVOut, @builtin(front_facing) frontFacing: bool) -> SuitPrepassOut {
  var n = normalize(in.worldNormal);
  if (!frontFacing) {
    n = -n;
  }
  var out: SuitPrepassOut;
  out.normalRoughness = vec4<f32>(octEncode(n), 0.45, 1.0 / 255.0);
  out.motion = vec2<f32>(2.0, 2.0);
  return out;
}

fn clampSuitHdr(rgb: vec3<f32>) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)));
  let clamped = select(finite, vec3<f32>(SUIT_HDR_CAP), rgb > vec3<f32>(1e20));
  let peak = max(clamped.x, max(clamped.y, clamped.z));
  if (peak > SUIT_HDR_CAP) {
    return clamped * (SUIT_HDR_CAP / peak);
  }
  return clamped;
}

@fragment
fn fsSuit(in: SuitVOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  // Sample relief maps in uniform control flow before per-instance alpha early-out.
  let reliefUv = vec2<f32>(in.uv) * 4.2;
  let normRg = textureSample(suitNormalTex, suitSampler, reliefUv).xy * 2.0 - 1.0;
  let mrSample = textureSample(suitMrTex, suitSampler, reliefUv).xy;

  let alpha = clamp(f32(in.agentHue.z), 0.0, 1.0);
  if (alpha <= 0.01) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  let matId = i32(round(in.masksDist.x * 255.0));
  let ao = mix(0.42, 1.0, clamp(in.masksDist.y, 0.0, 1.0));
  let edgeWear = clamp(in.masksDist.z, 0.0, 1.0);
  let distCam = in.masksDist.w;
  let isAgent = f32(in.agentHue.x) > 0.5;
  let hue = clamp(f32(in.agentHue.y), 0.0, 1.0);
  let pulse = 0.72 + 0.28 * sin(f32(in.agentHue.w));

  var N = normalize(in.worldNormal);
  if (!frontFacing) {
    N = -N;
  }

  if (suitAv.counts.x > 0.5 && distCam < 75.0) {
    let refAxis = select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 0.0, 0.0), abs(N.z) > 0.9);
    let T = normalize(cross(refAxis, N));
    let B = cross(N, T);
    let nz = sqrt(max(0.0025, 1.0 - dot(normRg, normRg)));
    let bumpStrength = select(0.36, 0.62, matId == 1) * select(1.0, 0.05, matId == 7 || matId == 2);
    let tsN = normalize(vec3<f32>(normRg.x * bumpStrength, normRg.y * bumpStrength, nz));
    N = normalize(T * tsN.x + B * tsN.y + N * tsN.z);
  }

  let V = normalize(-in.camRelPos);
  let ndotv = clamp(dot(N, V), 0.001, 1.0);
  let omv = 1.0 - ndotv;
  let omv2 = omv * omv;
  let fresnel = omv2 * omv2 * omv;

  // Colour-free dynamic explorer/province palette tinting per material slot (0..7).
  var baseCol = vec3<f32>(0.68, 0.66, 0.62);
  var rough = clamp(mrSample.y, 0.22, 0.78);
  var metallic = 0.15;
  var emissive = vec3<f32>(0.0);

  let humanArmor = mix(vec3<f32>(0.76, 0.70, 0.60), vec3<f32>(0.78, 0.56, 0.44), hue);
  let humanTrim = mix(vec3<f32>(0.88, 0.62, 0.24), vec3<f32>(0.92, 0.44, 0.28), hue);
  let agentArmor = mix(vec3<f32>(0.24, 0.30, 0.42), vec3<f32>(0.34, 0.26, 0.46), hue);
  let agentGlow = mix(vec3<f32>(0.18, 0.88, 1.0), vec3<f32>(0.72, 0.42, 1.0), hue);

  if (matId == 0) {
    baseCol = select(humanArmor, agentArmor, isAgent) * (0.90 + 0.20 * mrSample.x);
    rough = clamp(mrSample.y * 0.72, 0.22, 0.55);
    metallic = 0.35;
  } else if (matId == 1) {
    baseCol = select(vec3<f32>(0.22, 0.24, 0.27), vec3<f32>(0.15, 0.18, 0.24), isAgent);
    baseCol = baseCol * (0.85 + 0.30 * mrSample.x);
    rough = clamp(mrSample.y * 1.15, 0.58, 0.88);
    metallic = 0.04;
  } else if (matId == 2) {
    let beacon = select(vec3<f32>(1.0, 0.74, 0.28), agentGlow, isAgent);
    baseCol = beacon;
    rough = 0.18;
    emissive = beacon * (1.25 * pulse);
  } else if (matId == 3) {
    baseCol = select(vec3<f32>(0.56, 0.58, 0.62), vec3<f32>(0.42, 0.48, 0.58), isAgent);
    rough = clamp(mrSample.y * 0.62, 0.18, 0.44);
    metallic = 0.86;
  } else if (matId == 4) {
    baseCol = select(humanTrim, agentGlow * 0.75, isAgent);
    rough = 0.36;
    metallic = 0.55;
  } else if (matId == 7) {
    let visorBase = select(vec3<f32>(0.08, 0.06, 0.03), vec3<f32>(0.04, 0.14, 0.22), isAgent);
    let visorSpec = select(vec3<f32>(0.95, 0.72, 0.28), agentGlow, isAgent);
    baseCol = visorBase;
    rough = 0.08;
    metallic = 0.90;
    emissive = visorSpec * (0.35 + 0.95 * fresnel) * select(1.0, pulse, isAgent);
  }

  // Subtle edge wear along armor bevels.
  baseCol = mix(baseCol, vec3<f32>(0.80, 0.82, 0.86), edgeWear * 0.18);

  let sunLen2 = dot(frame.sunDir.xyz, frame.sunDir.xyz);
  let L = select(vec3<f32>(0.4, 0.3, 0.85), frame.sunDir.xyz * inverseSqrt(max(sunLen2, 1e-8)), sunLen2 > 1e-8);
  let sunVis = select(1.0, clamp(frame.sunDir.w, 0.0, 1.0), sunLen2 > 1e-8);
  let rawSun = select(vec3<f32>(0.0), min(frame.sunColor.rgb, vec3<f32>(24.0)), (frame.sunColor.rgb >= vec3<f32>(0.0)) & (frame.sunColor.rgb <= vec3<f32>(1e20)));
  let sunCol = max(rawSun * sunVis, vec3<f32>(0.55, 0.52, 0.48));

  let H = normalize(L + V);
  let ndotl = max(dot(N, L), 0.0);
  let ndoth = max(dot(N, H), 0.0);
  let alphaR = max(rough * rough, 0.02);
  let dDen = (ndoth * ndoth) * (alphaR * alphaR - 1.0) + 1.0;
  let ggx = (alphaR * alphaR) / max(3.14159265 * dDen * dDen, 1e-4);
  let f0 = mix(vec3<f32>(0.04), baseCol, metallic);
  let spec = f0 * min(ggx * 0.28, 6.0);
  let diff = baseCol * (1.0 - metallic * 0.75);

  let hemi = mix(vec3<f32>(0.18, 0.19, 0.22), vec3<f32>(0.46, 0.54, 0.66), clamp(N.z * 0.5 + 0.5, 0.0, 1.0));
  let rimTint = select(vec3<f32>(0.98, 0.78, 0.42), agentGlow, isAgent);
  let rim = rimTint * fresnel * (0.28 + 0.32 * smoothstep(75.0, 120.0, distCam));

  let lit = (diff * ndotl + spec * ndotl) * sunCol + diff * hemi * ao + emissive + rim;
  return vec4<f32>(clampSuitHdr(lit * alpha), alpha);
}
