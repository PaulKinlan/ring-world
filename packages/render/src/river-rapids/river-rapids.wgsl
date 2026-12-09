// Sunlit whitewater river-rapids foam & braided-delta current streaks shader
// (`?flags=river-rapids`, unused order 369 = PASS_ORDER.clouds + 59).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(6, visible)`), premultiplied alpha blending,
// depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal', exact cylinderCamRelPos,
// algebraic downstream chevron V-wakes & sunlit foam sparkle, zero power calls, zero fragment
// derivatives, strict smoothstep(lo < hi), WCAG-calm HDR cap (<= 0.34), and exact 0-px
// reducedMotion freeze.

struct RiverRapidsUniforms {
  // x: animTimeS (0 under reducedMotion), y: sunIntensity (0..1), z: skyLight (0..1), w: hdrCap (0.34)
  params: vec4<f32>,
  // rgb: sunlit warm ivory-silver foam highlight, w: reserved
  sunColor: vec4<f32>,
  // rgb: cool aerated blue-white riffle foam base, w: reserved
  shadeColor: vec4<f32>,
  // xyz: unit local sunDir, w: reserved
  sunDir: vec4<f32>,
};

struct RiverRapidInstance {
  // x: ds, y: du, z: waterZ, w: intensity
  posAndIntensity: vec4<f32>,
  // x: dirS, y: dirU, z: lengthM, w: widthM
  flowAndSize: vec4<f32>,
  // x: speedMps, y: phase01, z: maxDistM, w: reserved
  motionAndFade: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: across (-1..+1), y: along (-1..+1 downstream), z: intensity * distFade, w: phase01
  @location(0) uvFadePhase: rrvec4,
  // x: speedMps, y: sunSparkleGain, z: lengthM * 0.05, w: reserved
  @location(1) motionInfo: rrvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> rr: RiverRapidsUniforms;
@group(0) @binding(2) var<storage, read> rapids: array<RiverRapidInstance>;

const RR_TAU: f32 = 6.28318530718;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let inst = rapids[iid];
  let ds0 = inst.posAndIntensity.x;
  let du0 = inst.posAndIntensity.y;
  let waterZ = inst.posAndIntensity.z;
  let intensity = inst.posAndIntensity.w;

  let dirS = inst.flowAndSize.x;
  let dirU = inst.flowAndSize.y;
  let halfLen = inst.flowAndSize.z * 0.5;
  let halfWid = inst.flowAndSize.w * 0.5;

  let speedMps = inst.motionAndFade.x;
  let phase01 = inst.motionAndFade.y;
  let maxDistM = max(100.0, inst.motionAndFade.z);

  // Across-channel unit perpendicular (-dirU, dirS).
  let perpS = -dirU;
  let perpU = dirS;

  var across = -1.0;
  var along = -1.0;
  if (vid == 1u) {
    across = 1.0;
    along = -1.0;
  } else if (vid == 2u) {
    across = 1.0;
    along = 1.0;
  } else if (vid == 3u) {
    across = -1.0;
    along = -1.0;
  } else if (vid == 4u) {
    across = 1.0;
    along = 1.0;
  } else if (vid == 5u) {
    across = -1.0;
    along = 1.0;
  }

  let ds = ds0 + dirS * (along * halfLen) + perpS * (across * halfWid);
  let du = du0 + dirU * (along * halfLen) + perpU * (across * halfWid);

  let rel = cylinderCamRelPos(ds, du, waterZ, frame.cameraRing.z, frame.ring.x);
  let distM = length(rel);
  let distFade = (1.0 - smoothstep(maxDistM * 0.65, maxDistM, distM)) *
    smoothstep(3.0, 12.0, distM);

  // Forward-sun glint boost when looking toward the sunlit whitewater crests.
  let viewDir = rel / max(1.0, distM);
  let sunDot = max(0.0, dot(viewDir, rr.sunDir.xyz));
  let sparkleGain = rr.params.y * (0.45 + 0.55 * sunDot * sunDot);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(rel, 1.0);
  out.uvFadePhase = rrvec4(
    rrf16(across),
    rrf16(along),
    rrf16(intensity * distFade),
    rrf16(phase01),
  );
  out.motionInfo = rrvec4(
    rrf16(speedMps),
    rrf16(sparkleGain),
    rrf16(halfLen * 0.1),
    rrf16(0.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let across = f32(in.uvFadePhase.x);
  let along = f32(in.uvFadePhase.y);
  let fade = f32(in.uvFadePhase.z);
  let phase01 = f32(in.uvFadePhase.w);
  let speedMps = f32(in.motionInfo.x);
  let sparkleGain = f32(in.motionInfo.y);

  // Soft tapered river-ribbon envelope (tapers smoothly at channel banks and upstream/downstream ends).
  let edgeAcross = 1.0 - smoothstep(0.32, 0.98, abs(across));
  let edgeAlong = 1.0 - smoothstep(0.45, 0.98, abs(along));
  let env = edgeAcross * edgeAlong * fade;
  if (env <= 0.01) {
    discard;
  }

  let phase = phase01 * RR_TAU;
  let t = rr.params.x;
  // Downstream current advection (strictly 0 when animTimeS == 0 under reducedMotion).
  let flowScroll = t * speedMps * 0.24;
  let vFlow = along * 2.2 - flowScroll;

  // 1. Downstream-pointing V-wake chevron ripples fanning out from channel centerline.
  let chevArg = vFlow * 4.8 - abs(across) * 5.2 + phase;
  let chevronWave = 0.5 + 0.5 * sin(chevArg);
  let chevron = smoothstep(0.38, 0.94, chevronWave);
  let chevronCrest = chevron * chevron;

  // 2. Braided longitudinal riffle-foam streaks weaving smoothly along the current.
  let meander = sin(vFlow * 1.9 + phase * 1.4) * 0.22;
  let streakWave = 0.5 + 0.5 * cos((across + meander) * 10.5 + sin(vFlow * 2.6 - phase) * 0.8);
  let streaks = smoothstep(0.44, 0.92, streakWave);

  // 3. Aerated whitewater micro-sparkle (algebraic harmonic, zero power calls).
  let sparkleWave = 0.5 + 0.5 * sin(vFlow * 11.0 + across * 14.0 + phase * 2.1);
  let sp2 = sparkleWave * sparkleWave;
  let sparkle = sp2 * sp2 * sparkleGain;

  let foamMask = clamp((chevronCrest * 0.58 + streaks * 0.46 + chevron * streaks * 0.34) * env, 0.0, 1.0);
  if (foamMask <= 0.015) {
    discard;
  }

  let alpha = clamp(foamMask * 0.82, 0.0, 0.86);
  let sunMix = rrf16(clamp(rr.params.y * 0.78 + sparkle * 0.35, 0.0, 1.0));
  let ambientFloor = rrf16(0.28 + 0.72 * rr.params.z);
  let shadeRgb = rrvec3(rr.shadeColor.xyz) * ambientFloor;
  let sunRgb = rrvec3(rr.sunColor.xyz);
  let baseRgb = mix(shadeRgb, sunRgb, sunMix) + rrvec3(rrf16(0.95), rrf16(0.97), rrf16(1.0)) * rrf16(sparkle * 0.32);

  // Premultiplied alpha with WCAG-calm HDR clamp (<= 0.34).
  let premul = min(vec3<f32>(baseRgb) * alpha, vec3<f32>(rr.params.w));
  return vec4<f32>(premul, alpha);
}
