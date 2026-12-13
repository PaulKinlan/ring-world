// Shallow-coast swaying giant kelp fronds & sunlit underwater canopy (`?flags=kelp-forest`, order 282).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(78, visible)` = 2 crossed 6-segment swaying kelp ribbons +
// 1 subsurface floating canopy mat quad), premultiplied alpha blending, depthWriteEnabled: false,
// reversed-Z depthCompare: 'greater-equal', zero power calls, zero fragment derivatives,
// strict smoothstep(lo < hi), exact 0-px reducedMotion freeze.

struct KelpForestUniforms {
  // x: animTimeS (0 under reducedMotion), y: sunIntensity (0..1), z: ambientIntensity (0..1), w: reserved
  params: vec4<f32>,
  // rgb: deep kelp frond base color, w: reserved
  deepColor: vec4<f32>,
  // rgb: upper kelp & canopy highlight, w: reserved
  amberColor: vec4<f32>,
  // rgb: coastal water absorption tint, w: reserved
  waterTint: vec4<f32>,
  // xyz: ring aquaticFlora primary RGB, w: frondWidthMul [0.8, 1.65]
  ringPrimary: vec4<f32>,
  // xyz: ring aquaticFlora secondary RGB, w: kelpSwayStiffness [0.55, 1.85]
  ringSecondary: vec4<f32>,
  // xyz: ring aquaticFlora accent RGB, w: serenityAlpha [0, 1]
  ringAccent: vec4<f32>,
  // xyz: ring dusk biolum RGB, w: biolumGain [0.55, 2.0]
  ringBiolum: vec4<f32>,
};

struct KelpClusterInstance {
  // x: ds, y: du, z: bedH (-14..-2 m), w: topZ (<= -0.25 m)
  posAndDepth: vec4<f32>,
  // x: canopyRadiusM, y: frondHalfWidthM, z: yawRad, w: phase01
  sizeAndYaw: vec4<f32>,
  // x: swayAmpM, y: amberTint (0..1), zw: reserved
  swayAndTint: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: u (-1..+1 across ribbon or canopy), y: v (0 = seabed -> 1 = top, or -1..+1 on canopy),
  // z: partId (0 = swaying kelp ribbon, 1 = subsurface canopy mat), w: distFade
  @location(0) uvPartFade: kfvec4,
  // x: subDepthM (positive depth beneath water surface), y: amberTint, z: phase01, w: reserved
  @location(1) depthTint: kfvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> kf: KelpForestUniforms;
@group(0) @binding(2) var<storage, read> clusters: array<KelpClusterInstance>;

const KF_TAU: f32 = 6.28318530718;
const KF_SEGMENTS: u32 = 6u;
const KF_RIBBON_VERTS: u32 = 36u;
const KF_INV_SEGMENTS: f32 = 1.0 / 6.0;
const KF_HDR_CAP: f32 = 2.4;

fn kfClampHdr(rgb: vec3<f32>) -> vec3<f32> {
  // Metal-3-fast-math-safe ordered-comparison guard: maps NaN/negative -> 0, +Inf -> KF_HDR_CAP,
  // and scales high luminance uniformly to preserve hue.
  let finitePos = select(
    vec3<f32>(0.0),
    rgb,
    (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)),
  );
  let safeRgb = select(finitePos, vec3<f32>(KF_HDR_CAP), rgb > vec3<f32>(1e20));
  let peak = max(safeRgb.x, max(safeRgb.y, safeRgb.z));
  if (peak <= KF_HDR_CAP) {
    return safeRgb;
  }
  return safeRgb * (KF_HDR_CAP / max(peak, 1e-5));
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let c = clusters[iid];
  let ds0 = c.posAndDepth.x;
  let du0 = c.posAndDepth.y;
  let bedH = c.posAndDepth.z;
  let topZ = c.posAndDepth.w;
  let canopyR = c.sizeAndYaw.x;
  let frondHalfW = c.sizeAndYaw.y;
  let yaw = c.sizeAndYaw.z;
  let phase01 = c.sizeAndYaw.w;
  let swayAmp = c.swayAndTint.x;
  let amberTint = c.swayAndTint.y;

  let timeS = kf.params.x;
  let frondWidthMul = clamp(kf.ringPrimary.w, 0.8, 1.65);
  let swayStiff = clamp(kf.ringSecondary.w, 0.55, 1.85);
  let swayRate = sqrt(swayStiff);
  let swayScale = clamp(1.0 / swayRate, 0.65, 1.45);
  // Smooth underwater ocean-surge drift (strictly 0 when animTimeS == 0 under reducedMotion).
  let surgeArg = timeS * 0.85 * swayRate + phase01 * KF_TAU;
  let surgeS = select(sin(surgeArg) * swayAmp * swayScale, 0.0, timeS == 0.0);
  let surgeU = select(cos(surgeArg * 0.72 + 1.3) * swayAmp * 0.75 * swayScale, 0.0, timeS == 0.0);

  var localS = 0.0;
  var localU = 0.0;
  var worldZ = topZ;
  var uvX = 0.0;
  var uvY = 0.0;
  var partId = 0.0;

  if (vid < 72u) {
    // Part 0: Two crossed vertical swaying kelp frond ribbons (36 verts each).
    partId = 0.0;
    let ribbonIdx = vid / KF_RIBBON_VERTS;
    let localVid = vid - ribbonIdx * KF_RIBBON_VERTS;
    let seg = min(localVid / 6u, KF_SEGMENTS - 1u);
    let corner = localVid - seg * 6u;

    var vStep = 0.0;
    var sideSign = -1.0;
    if (corner == 1u) {
      vStep = 0.0;
      sideSign = 1.0;
    } else if (corner == 2u) {
      vStep = 1.0;
      sideSign = -1.0;
    } else if (corner == 3u) {
      vStep = 1.0;
      sideSign = -1.0;
    } else if (corner == 4u) {
      vStep = 0.0;
      sideSign = 1.0;
    } else if (corner == 5u) {
      vStep = 1.0;
      sideSign = 1.0;
    }

    let hT = (f32(seg) + vStep) * KF_INV_SEGMENTS;
    let ribAng = yaw + f32(ribbonIdx) * 1.5707963;
    let axisS = cos(ribAng);
    let axisU = sin(ribAng);

    // Kelp stalks arch smoothly with the current as they approach the surface canopy.
    let bend = hT * hT;
    let waveRipple = select(sin(surgeArg + hT * 2.8) * 0.35 * hT, 0.0, timeS == 0.0);
    let widthProfile = frondHalfW * frondWidthMul * (0.65 + 0.55 * sin(hT * 3.14159));

    localS = axisS * (sideSign * widthProfile) + surgeS * bend + axisS * waveRipple;
    localU = axisU * (sideSign * widthProfile) + surgeU * bend - axisU * waveRipple;
    worldZ = mix(bedH, topZ, hT);
    uvX = sideSign;
    uvY = hT;
  } else {
    // Part 1: Sunlit floating subsurface kelp canopy mat at topZ (~ -0.25 m).
    partId = 1.0;
    let corner = vid - 72u;
    var qx = -1.0;
    var qy = -1.0;
    if (corner == 1u) {
      qx = -1.0;
      qy = 1.0;
    } else if (corner == 2u) {
      qx = 1.0;
      qy = -1.0;
    } else if (corner == 3u) {
      qx = 1.0;
      qy = -1.0;
    } else if (corner == 4u) {
      qx = -1.0;
      qy = 1.0;
    } else if (corner == 5u) {
      qx = 1.0;
      qy = 1.0;
    }

    let cYaw = cos(yaw);
    let sYaw = sin(yaw);
    localS = (qx * cYaw - qy * sYaw) * canopyR + surgeS;
    localU = (qx * sYaw + qy * cYaw) * canopyR + surgeU;
    worldZ = topZ;
    uvX = qx;
    uvY = qy;
  }

  let ds = ds0 + localS;
  let du = du0 + localU;
  let camRel = cylinderCamRelPos(ds, du, worldZ, frame.cameraRing.z, frame.ring.x);
  let dist = length(camRel);
  let serenityAlpha = clamp(kf.ringAccent.w, 0.0, 1.0);
  let farFade = (1.0 - smoothstep(145.0, 235.0, dist)) * serenityAlpha;

  var out: VOut;
  if (farFade <= 0.01) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.uvPartFade = kfvec4(kff16(0.0), kff16(0.0), kff16(0.0), kff16(0.0));
    out.depthTint = kfvec4(kff16(0.0), kff16(0.0), kff16(0.0), kff16(0.0));
    return out;
  }
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvPartFade = kfvec4(
    kff16(clamp(uvX, -2.0, 2.0)),
    kff16(clamp(uvY, -2.0, 2.0)),
    kff16(partId),
    kff16(clamp(farFade, 0.0, 1.0)),
  );
  out.depthTint = kfvec4(
    kff16(clamp(max(-worldZ, 0.0), 0.0, 64.0)),
    kff16(clamp(amberTint, 0.0, 1.0)),
    kff16(clamp(phase01, 0.0, 1.0)),
    kff16(0.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let distFade = f32(in.uvPartFade.w);
  if (distFade <= 0.01) {
    return vec4<f32>(0.0);
  }

  let u = f32(in.uvPartFade.x);
  let v = f32(in.uvPartFade.y);
  let partId = f32(in.uvPartFade.z);
  let subDepth = f32(in.depthTint.x);
  let amberTint = f32(in.depthTint.y);
  let phase01 = f32(in.depthTint.z);

  let sunGain = clamp(kf.params.y, 0.0, 4.0);
  let ambGain = clamp(kf.params.z, 0.0, 4.0);
  let lightFactor = 0.34 * ambGain + 0.66 * sunGain;
  let depthAtten = 1.0 - smoothstep(0.4, 13.5, subDepth);
  let deepCol = clamp(mix(kf.deepColor.rgb, kf.ringPrimary.rgb * 1.15, 0.72), vec3<f32>(0.0), vec3<f32>(16.0));
  let amberCol = clamp(mix(kf.amberColor.rgb, kf.ringSecondary.rgb * 1.35, 0.72), vec3<f32>(0.0), vec3<f32>(16.0));
  let waterCol = clamp(mix(kf.waterTint.rgb, kf.ringAccent.rgb * 0.75, 0.45), vec3<f32>(0.0), vec3<f32>(16.0));
  let duskWeight = 1.0 - smoothstep(0.18, 0.72, clamp(sunGain, 0.0, 1.0));
  let biolumGain = clamp(kf.ringBiolum.w, 0.55, 2.0);
  let biolumTint = clamp(kf.ringBiolum.rgb, vec3<f32>(0.0), vec3<f32>(4.0)) * biolumGain;

  var rawRgb = vec3<f32>(0.0);
  var alpha = 0.0;

  if (partId > 0.5) {
    // Subsurface sunlit ring-native kelp canopy mat: tangled floating fronds.
    let r = length(vec2<f32>(u, v));
    if (r >= 1.0) {
      return vec4<f32>(0.0);
    }
    let ang = atan2(v, u);
    let frondLobes = 0.55 + 0.45 * sin(ang * 5.0 + phase01 * KF_TAU + r * 3.5);
    let wispDetail = 0.62 + 0.38 * cos(u * 9.0 - v * 7.5 + phase01 * KF_TAU);
    let radialFade = 1.0 - smoothstep(0.28, 1.0, r);
    let mask = radialFade * frondLobes * wispDetail;
    alpha = clamp(mask * distFade * 0.72, 0.0, 0.72);
    if (alpha <= 0.008) {
      return vec4<f32>(0.0);
    }
    let canopyCol = mix(deepCol, amberCol, clamp(0.45 + 0.45 * amberTint + 0.15 * frondLobes, 0.0, 1.0));
    let rimGlow = biolumTint * duskWeight * smoothstep(0.45, 0.92, frondLobes) * 0.42;
    rawRgb = mix(waterCol, canopyCol * lightFactor + rimGlow, 0.82);
  } else {
    // Swaying vertical giant kelp frond ribbons: central stipe + undulating serrated leaf blades.
    let absU = abs(u);
    let bladeWave = 0.5 + 0.5 * sin(v * 18.0 + phase01 * KF_TAU + absU * 2.5);
    let bladeWidth = mix(0.28, 0.96, bladeWave) * (1.0 - 0.35 * smoothstep(0.75, 1.0, v));
    let stipeMask = 1.0 - smoothstep(0.08, 0.22, absU);
    let leafMask = 1.0 - smoothstep(bladeWidth * 0.62, bladeWidth, absU);
    let frondMask = max(stipeMask, leafMask * 0.92);
    let endTaper = smoothstep(0.0, 0.08, v) * (1.0 - smoothstep(0.92, 1.0, v));
    alpha = clamp(frondMask * endTaper * distFade * (0.48 + 0.38 * depthAtten), 0.0, 0.84);
    if (alpha <= 0.008) {
      return vec4<f32>(0.0);
    }

    let heightBlend = clamp(v * 0.75 + amberTint * 0.25, 0.0, 1.0);
    let nodeGlow = biolumTint * duskWeight * smoothstep(0.76, 0.99, bladeWave) * (0.35 + 0.65 * v) * 0.5;
    let kelpCol = mix(deepCol, amberCol, heightBlend) * lightFactor + nodeGlow;
    rawRgb = mix(waterCol * lightFactor, kelpCol, 0.32 + 0.68 * depthAtten);
  }

  let cappedRgb = kfClampHdr(rawRgb);
  let safeAlpha = clamp(alpha, 0.0, 1.0);
  return vec4<f32>(cappedRgb * safeAlpha, safeAlpha);
}
