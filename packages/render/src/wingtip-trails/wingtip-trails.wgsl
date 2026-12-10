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
  // z: density * distFade, w: maxAlpha
  @location(0) tvDensMax: wtvec4,
  // rgb: pre-lit contrail radiance with curl crest highlight (hoisted to VS)
  @location(1) rgb: wtvec3,
  // xy: linear helical vortex wisp phases (phaseA, phaseB) interpolated from VS
  @location(2) wispPhases: vec2<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> wt: WingtipTrailsUniforms;
@group(0) @binding(2) var<storage, read> trails: array<WingtipTrailInstance>;

const WT_TAU: f32 = 6.28318530718;
const WT_SEGMENTS: u32 = 12u;
const WT_VERTS_PER_RIBBON: u32 = 72u;
const WT_INV_SEGMENTS: f32 = 1.0 / 12.0;

fn wtFiniteF32(v: f32) -> bool {
  return v > -1.0e30 && v < 1.0e30;
}

fn wtFiniteVec3(v: vec3<f32>) -> bool {
  return wtFiniteF32(v.x) && wtFiniteF32(v.y) && wtFiniteF32(v.z);
}

fn wtFiniteVec4(v: vec4<f32>) -> bool {
  return wtFiniteF32(v.x) && wtFiniteF32(v.y) && wtFiniteF32(v.z) && wtFiniteF32(v.w);
}

fn wtSafeF16Scalar(v: f32) -> wtf16 {
  return wtf16(clamp(select(0.0, v, wtFiniteF32(v)), -60000.0, 60000.0));
}

fn wtSafeF16Vec3(v: vec3<f32>) -> wtvec3 {
  return wtvec3(wtSafeF16Scalar(v.x), wtSafeF16Scalar(v.y), wtSafeF16Scalar(v.z));
}

fn wtSafeNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  if (len2 > 1e-12 && len2 < 1e24) {
    return v * inverseSqrt(len2);
  }
  return fallback;
}

fn clampWingtipTrailHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.0, max(maxHdr, 0.0), wtFiniteF32(maxHdr));
  let clean = vec3<f32>(
    select(0.0, max(rgb.x, 0.0), wtFiniteF32(rgb.x)),
    select(0.0, max(rgb.y, 0.0), wtFiniteF32(rgb.y)),
    select(0.0, max(rgb.z, 0.0), wtFiniteF32(rgb.z)),
  );
  let peak = max(clean.x, max(clean.y, clean.z));
  if (peak <= safeCap) {
    return clean;
  }
  return clean * (safeCap / max(peak, 1e-6));
}

fn wtCulledVOut() -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.tvDensMax = wtvec4(wtf16(0.0), wtf16(0.0), wtf16(0.0), wtf16(0.0));
  out.rgb = wtvec3(wtf16(0.0), wtf16(0.0), wtf16(0.0));
  out.wispPhases = vec2<f32>(0.0, 0.0);
  return out;
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let tr = trails[iid];
  // Strictly per-instance offscreen cull BEFORE vid corner expansion so malformed/hidden instances never stretch across clip space.
  let instValid =
    wtFiniteVec4(tr.noseAndAlt) &&
    wtFiniteVec4(tr.dirAndSpan) &&
    wtFiniteVec4(tr.curveAndCurl) &&
    wtFiniteF32(tr.extra.x) &&
    wtFiniteVec4(wt.params) &&
    wtFiniteVec3(wt.dayColor.rgb) &&
    wtFiniteVec3(wt.twilightColor.rgb) &&
    wtFiniteVec3(wt.nightColor.rgb) &&
    wtFiniteF32(wt.lighting.x) &&
    tr.noseAndAlt.w > 1.0 &&
    tr.dirAndSpan.z > 0.01 &&
    tr.dirAndSpan.w > 0.01 &&
    tr.curveAndCurl.w > 0.004 &&
    wt.params.y > 0.003 &&
    wt.params.w > 0.001;
  if (!instValid) {
    return wtCulledVOut();
  }

  let rawDir = vec2<f32>(tr.dirAndSpan.x, tr.dirAndSpan.y);
  let dirLen2 = dot(rawDir, rawDir);
  if (!(dirLen2 > 1e-8 && dirLen2 < 1e12)) {
    return wtCulledVOut();
  }
  let dirInv = inverseSqrt(dirLen2);
  let dirS = rawDir.x * dirInv;
  let dirU = rawDir.y * dirInv;
  let perpS = -dirU;
  let perpU = dirS;

  let ribbonIdx = min(vid / WT_VERTS_PER_RIBBON, 1u);
  let wingSign = select(-1.0, 1.0, ribbonIdx == 1u);
  let localVid = vid - ribbonIdx * WT_VERTS_PER_RIBBON;
  let seg = min(localVid / 6u, WT_SEGMENTS - 1u);
  let corner = localVid - seg * 6u;

  let tStep = select(0.0, 1.0, corner == 2u || corner == 3u || corner == 5u);
  let acrossSign = select(-1.0, 1.0, corner == 1u || corner == 4u || corner == 5u);

  let t = (f32(seg) + tStep) * WT_INV_SEGMENTS;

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
  let curlWave = sin(curlAngle);
  let curlAmp = wingHalfSpan * 0.28 * t;
  let lateralWing = wingSign * wingHalfSpan * (1.0 + t * 0.9) + curlWave * curlAmp;
  let vertCurl = cos(curlAngle) * curlAmp * 0.65;

  let centerDs = tr.noseAndAlt.x - dirS * backDist + perpS * (bankBend + lateralWing);
  let centerDu = tr.noseAndAlt.y - dirU * backDist + perpU * (bankBend + lateralWing);
  let centerAlt = tr.noseAndAlt.z - t * tr.extra.x + vertCurl;

  let centerCamRel = cylinderCamRelPos(centerDs, centerDu, centerAlt, frame.cameraRing.z, frame.ring.x);

  // Tangent vector along the ribbon in camera-relative space so billboard ribbon always faces camera.
  let rawTang = vec3<f32>(-dirS, -dirU, 0.0) + vec3<f32>(perpS, perpU, 0.0) * (2.0 * t * curveAmp / max(trailLen, 1.0));
  let tang = wtSafeNorm3(rawTang, vec3<f32>(-dirS, -dirU, 0.0));
  let toCam = wtSafeNorm3(-centerCamRel + vec3<f32>(0.0, 0.0, 1e-4), vec3<f32>(0.0, 0.0, 1.0));
  let sideAxis = wtSafeNorm3(cross(tang, toCam), vec3<f32>(perpS, perpU, 0.0));

  // Contrail expands smoothly as turbulent wingtip vortices diffuse downstream.
  let ribbonHalfW = baseRibbonW * (0.48 + 2.1 * t);
  let posCamRel = centerCamRel + sideAxis * (acrossSign * ribbonHalfW);

  let dist = length(centerCamRel);
  let nearFade = smoothstep(140.0, 480.0, dist);
  let farFade = 1.0 - smoothstep(9500.0, 13200.0, dist);
  let distFade = nearFade * max(farFade, 0.12);

  // Pearl-white sunlit day contrails -> warm rose-gold twilight contrails -> cool silver-blue night,
  // with subtle vortex-ridge highlight along illuminated curl crests (affine in curlWave -> hoisted to VS).
  let sunlitCol = mix(wt.dayColor.rgb, wt.twilightColor.rgb, clamp(wt.params.z, 0.0, 1.0));
  let litCol = mix(wt.nightColor.rgb, sunlitCol, clamp(wt.lighting.x, 0.0, 1.0));
  let rgb = litCol * ((0.86 + 0.14 * curlWave) * clamp(wt.params.w, 0.0, 2.0));

  // Helical wingtip vortex wisp phases are exact linear functions of (t, acrossSign) -> hoisted to VS.
  let wispPhase = (t * curlFreq * 2.4 + phase01) * WT_TAU + wt.params.x * 0.35 * wingSign;
  let phaseA = wispPhase + acrossSign * 2.6 * wingSign;
  let phaseB = wispPhase * 1.73 - acrossSign * 1.8;

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(posCamRel, 1.0);
  out.tvDensMax = wtvec4(
    wtSafeF16Scalar(t),
    wtSafeF16Scalar(acrossSign),
    wtSafeF16Scalar(clamp(density * distFade, 0.0, 4.0)),
    wtSafeF16Scalar(clamp(wt.params.y, 0.0, 1.0)),
  );
  out.rgb = wtSafeF16Vec3(max(rgb, vec3<f32>(0.0)));
  out.wispPhases = vec2<f32>(phaseA, phaseB);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let t = in.tvDensMax.x;
  let across = in.tvDensMax.y;
  let density = in.tvDensMax.z;
  let maxAlpha = in.tvDensMax.w;

  // Soft Gaussian-like cross-section across the condensation core (algebraic, zero power calls).
  let r = abs(across);
  let coreProfile = wtf16(1.0) - smoothstep(wtf16(0.08), wtf16(1.0), r);
  let crossEnv = coreProfile * (wtf16(0.45) + wtf16(0.55) * coreProfile);

  // Crisp condensation nucleation right behind the wingtip, gradually diffusing into feathery puffs.
  let noseRamp = smoothstep(wtf16(0.0), wtf16(0.06), t);
  let tailFade = wtf16(1.0) - smoothstep(wtf16(0.18), wtf16(1.0), t);
  let alongEnv = noseRamp * tailFade * (wtf16(0.35) + wtf16(0.65) * tailFade);

  // Helical wingtip vortex wisps & turbulent breakup toward the tail (0 motion when animTimeS == 0).
  let wispA = wtf16(sin(in.wispPhases.x));
  let wispB = wtf16(cos(in.wispPhases.y));
  let puffNoise = clamp(
    wtf16(0.54) + wtf16(0.30) * wispA + wtf16(0.22) * wispB,
    wtf16(0.0),
    wtf16(1.0),
  );
  let vortexPuff = mix(
    wtf16(0.88),
    wtf16(0.52) + wtf16(0.48) * puffNoise,
    smoothstep(wtf16(0.10), wtf16(0.85), t),
  );

  let rawAlpha = density * crossEnv * alongEnv * vortexPuff * wtf16(0.62);
  let alpha = min(rawAlpha, maxAlpha);
  // Premultiplied alpha (one / one-minus-src-alpha) with depthWriteEnabled: false: returning 0.0
  // is an exact no-op while preserving hardware TBDR Early-Z (zero fragment kill).
  let valid = crossEnv > wtf16(0.004) && alongEnv > wtf16(0.004) && alpha > wtf16(0.003);
  let outAlpha = select(0.0, clamp(f32(alpha), 0.0, 1.0), valid && wtFiniteF32(f32(alpha)));
  let premulRgb = clampWingtipTrailHdr(vec3<f32>(in.rgb) * outAlpha, 1.6);
  return vec4<f32>(premulRgb, outAlpha);
}
