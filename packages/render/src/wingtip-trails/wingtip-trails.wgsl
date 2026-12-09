// High-altitude glider & dirigible condensation contrails (`?flags=wingtip-trails`, order 353).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(144, visible)` = 2 twin wingtip ribbons x 12 segments x 6 verts),
// premultiplied alpha blending, depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal',
// pearl-white by day -> warm rose-gold at twilight, helical wingtip vortex curls, zero power calls,
// zero fragment derivatives, strict smoothstep(lo < hi), WCAG-calm alpha cap (<= 0.36), exact 0-px reducedMotion freeze.

struct WingtipTrailsUniforms {
  // x: animTimeS (0 under reducedMotion), y: maxAlpha (<= 0.36), z: twilightWeight (0..1), w: brightness (0..1)
  params: vec4<f32>,
  // rgb: daytime pearl-white tint (modulated by host star color), w: reserved
  dayColor: vec4<f32>,
  // rgb: twilight warm rose-gold sunlit contrail tint, w: reserved
  twilightColor: vec4<f32>,
  // rgb: cool shadow/night silver-blue ambient contrail tint, w: reserved
  nightColor: vec4<f32>,
  // x: sunGain (0..1), yzw: reserved
  lighting: vec4<f32>,
};

struct WingtipTrailInstance {
  // x: noseDs, y: noseDu, z: altM, w: trailLenM
  noseAndAlt: vec4<f32>,
  // x: dirS, y: dirU, z: wingHalfSpanM, w: baseRibbonW
  dirAndSpan: vec4<f32>,
  // x: curveAmpM, y: curlFreq, z: phase01, w: density
  curveAndCurl: vec4<f32>,
  // x: climbDropM, yzw: reserved
  extra: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: along-trail age t (0 = crisp nose, 1 = dissipating tail), y: across-ribbon v (-1..+1),
  // z: density * distFade, w: curlPhase
  @location(0) tvDensCurl: wtvec4,
  // x: phase01, y: curlFreq, z: wingSign (-1 or +1), w: reserved
  @location(1) @interpolate(flat) curlInfo: wtvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> wt: WingtipTrailsUniforms;
@group(0) @binding(2) var<storage, read> trails: array<WingtipTrailInstance>;

const WT_TAU: f32 = 6.28318530718;
const WT_SEGMENTS: u32 = 12u;
const WT_VERTS_PER_RIBBON: u32 = 72u;
const WT_INV_SEGMENTS: f32 = 1.0 / 12.0;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let tr = trails[iid];
  let ribbonIdx = min(vid / WT_VERTS_PER_RIBBON, 1u);
  let wingSign = select(-1.0, 1.0, ribbonIdx == 1u);
  let localVid = vid - ribbonIdx * WT_VERTS_PER_RIBBON;
  let seg = min(localVid / 6u, WT_SEGMENTS - 1u);
  let corner = localVid - seg * 6u;

  var tStep = 0.0;
  var acrossSign = -1.0;
  if (corner == 1u) {
    tStep = 0.0;
    acrossSign = 1.0;
  } else if (corner == 2u) {
    tStep = 1.0;
    acrossSign = -1.0;
  } else if (corner == 3u) {
    tStep = 1.0;
    acrossSign = -1.0;
  } else if (corner == 4u) {
    tStep = 0.0;
    acrossSign = 1.0;
  } else if (corner == 5u) {
    tStep = 1.0;
    acrossSign = 1.0;
  }

  let t = (f32(seg) + tStep) * WT_INV_SEGMENTS;
  let dirS = tr.dirAndSpan.x;
  let dirU = tr.dirAndSpan.y;
  let perpS = -dirU;
  let perpU = dirS;

  let trailLen = tr.noseAndAlt.w;
  let wingHalfSpan = tr.dirAndSpan.z;
  let baseRibbonW = tr.dirAndSpan.w;
  let curveAmp = tr.curveAndCurl.x;
  let curlFreq = tr.curveAndCurl.y;
  let phase01 = tr.curveAndCurl.z;
  let density = tr.curveAndCurl.w;

  // Sweeping aerodynamic flight path trailing behind the glider/dirigible nose (t = 0 -> 1).
  let backDist = t * trailLen;
  let bankBend = t * t * curveAmp;
  // Twin wingtip vortex cores gently spread and curl helically as the wake ages.
  let animPhase = wt.params.x * 0.45;
  let curlAngle = (t * curlFreq + phase01) * WT_TAU + animPhase * wingSign;
  let curlAmp = wingHalfSpan * 0.28 * t;
  let lateralWing = wingSign * wingHalfSpan * (1.0 + t * 0.9) + sin(curlAngle) * curlAmp;
  let vertCurl = cos(curlAngle) * curlAmp * 0.65;

  let centerDs = tr.noseAndAlt.x - dirS * backDist + perpS * (bankBend + lateralWing);
  let centerDu = tr.noseAndAlt.y - dirU * backDist + perpU * (bankBend + lateralWing);
  let centerAlt = tr.noseAndAlt.z - t * tr.extra.x + vertCurl;

  let centerCamRel = cylinderCamRelPos(centerDs, centerDu, centerAlt, frame.cameraRing.z, frame.ring.x);

  // Tangent vector along the ribbon in camera-relative space so billboard ribbon always faces camera.
  let tang = normalize(vec3<f32>(-dirS, -dirU, 0.0) + vec3<f32>(perpS, perpU, 0.0) * (2.0 * t * curveAmp / max(trailLen, 1.0)));
  let toCam = normalize(-centerCamRel + vec3<f32>(0.0, 0.0, 1e-4));
  var sideAxis = cross(tang, toCam);
  let sideLen = length(sideAxis);
  if (sideLen > 1e-4) {
    sideAxis = sideAxis / sideLen;
  } else {
    sideAxis = vec3<f32>(perpS, perpU, 0.0);
  }

  // Contrail expands smoothly as turbulent wingtip vortices diffuse downstream.
  let ribbonHalfW = baseRibbonW * (0.48 + 2.1 * t);
  let posCamRel = centerCamRel + sideAxis * (acrossSign * ribbonHalfW);

  let dist = length(centerCamRel);
  let nearFade = smoothstep(140.0, 480.0, dist);
  let farFade = 1.0 - smoothstep(9500.0, 13200.0, dist);
  let distFade = nearFade * max(farFade, 0.12);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(posCamRel, 1.0);
  out.tvDensCurl = wtvec4(wtf16(t), wtf16(acrossSign), wtf16(density * distFade), wtf16(sin(curlAngle)));
  out.curlInfo = wtvec4(wtf16(phase01), wtf16(curlFreq), wtf16(wingSign), wtf16(0.0));
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let t = f32(in.tvDensCurl.x);
  let across = f32(in.tvDensCurl.y);
  let density = f32(in.tvDensCurl.z);
  let curlWave = f32(in.tvDensCurl.w);
  let phase01 = f32(in.curlInfo.x);
  let curlFreq = f32(in.curlInfo.y);
  let wingSign = f32(in.curlInfo.z);

  // Soft Gaussian-like cross-section across the condensation core (algebraic, zero power calls).
  let r = abs(across);
  let coreProfile = 1.0 - smoothstep(0.08, 1.0, r);
  let crossEnv = coreProfile * (0.45 + 0.55 * coreProfile);
  if (crossEnv <= 0.004) {
    discard;
  }

  // Crisp condensation nucleation right behind the wingtip, gradually diffusing into feathery puffs.
  let noseRamp = smoothstep(0.0, 0.06, t);
  let tailFade = 1.0 - smoothstep(0.18, 1.0, t);
  let alongEnv = noseRamp * tailFade * (0.35 + 0.65 * tailFade);
  if (alongEnv <= 0.004) {
    discard;
  }

  // Helical wingtip vortex wisps & turbulent breakup toward the tail (0 motion when animTimeS == 0).
  let wispPhase = (t * curlFreq * 2.4 + phase01) * WT_TAU + wt.params.x * 0.35 * wingSign;
  let wispA = sin(wispPhase + across * 2.6 * wingSign);
  let wispB = cos(wispPhase * 1.73 - across * 1.8);
  let vortexPuff = mix(0.88, 0.52 + 0.48 * clamp(0.54 + 0.30 * wispA + 0.22 * wispB, 0.0, 1.0), smoothstep(0.10, 0.85, t));

  let rawAlpha = density * crossEnv * alongEnv * vortexPuff * 0.62;
  let alpha = min(rawAlpha, wt.params.y);
  if (alpha <= 0.003) {
    discard;
  }

  // Pearl-white sunlit day contrails -> warm rose-gold twilight contrails -> cool silver-blue night.
  let twilightW = wt.params.z;
  let sunGain = wt.lighting.x;
  let sunlitCol = mix(wt.dayColor.rgb, wt.twilightColor.rgb, twilightW);
  let litCol = mix(wt.nightColor.rgb, sunlitCol, sunGain);
  // Subtle vortex-ridge highlight along illuminated curl crests.
  let highlight = (0.86 + 0.14 * curlWave) * wt.params.w;
  let rgb = litCol * highlight;

  return vec4<f32>(rgb * alpha, alpha);
}
