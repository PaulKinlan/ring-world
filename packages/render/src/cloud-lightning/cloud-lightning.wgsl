// Distant Thunderhead Intra-Cloud Sheet Glow & Soft Anvil Illumination (`?flags=cloud-lightning`,
// order 426 = PASS_ORDER.clouds + 116).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(6, visible)`), WCAG-calm additive blending (`one`, `one`),
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, exact left-handed
// Arcward camera-facing billboard basis through `cylinderCamRelPos`, zero power calls,
// zero fragment derivatives, strict `smoothstep(lo < hi)`, slow breathing swells (`<= 0.35 Hz`),
// HDR cap (`<= 0.34`), and exact 0-px `reducedMotion` freeze.

struct CloudLightningUniforms {
  // x: animTimeS (frozen constant under reducedMotion), y: hdrCap (<= 0.34), z: visGain, w: ceilingAltM
  params: vec4<f32>,
  // x: minDistM, y: maxDistM, z: reducedMotionFlag (0 or 1), w: maxFreqHz (0.35)
  rangeParams: vec4<f32>,
  // rgb: cool violet-blue intra-cloud core tint, w: reserved
  violetColor: vec4<f32>,
  // rgb: warm-amber atmospheric scattered anvil heat-lightning tint, w: reserved
  amberColor: vec4<f32>,
};

struct CloudLightningCell {
  // x: ds, y: du, z: centerAltM, w: halfHeightM
  anchorAndAlt: vec4<f32>,
  // x: halfWidthM, y: warmMix (0..1), z: freqHz (0.10..0.28 <= 0.35), w: phaseRad
  shapeAndColor: vec4<f32>,
  // x: intensity, y: anvilBias, z: lobeSkew (-1..1), w: distFade
  bloomAndMeta: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: u (0..1), y: v (0 = top anvil crown, 1 = lower storm belly), z: swellGain, w: warmMix
  @location(0) uvSwellWarm: clvec4,
  // x: anvilBias, y: lobeShift, z: phaseRad, w: distFade
  @location(1) @interpolate(flat, either) cellMeta: clvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cl: CloudLightningUniforms;
@group(0) @binding(2) var<storage, read> cells: array<CloudLightningCell>;

const CL_TAU: f32 = 6.28318530718;
const CL_HDR_CAP: f32 = 0.34;

fn clampCloudLightningHdr(rgb: vec3<f32>, cap: f32) -> vec3<f32> {
  // Metal-3-fast-math-safe ordered-comparison guard: maps NaN/negative -> 0, +Inf -> safeCap,
  // and scales high luminance uniformly to preserve violet-amber thunderhead hue.
  let safeCap = select(CL_HDR_CAP, clamp(cap, 0.0, CL_HDR_CAP), (cap >= 0.0) & (cap <= 1e20));
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let safeRgb = select(
    select(vec3<f32>(0.0), vec3<f32>(safeCap), rgb > vec3<f32>(1e20)),
    rgb,
    ok,
  );
  let peak = max(safeRgb.x, max(safeRgb.y, safeRgb.z));
  if (peak <= safeCap) {
    return safeRgb;
  }
  return safeRgb * (safeCap / max(peak, 1e-5));
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let c = cells[iid];
  var u = 0.0;
  var v = 0.0;
  if (vid == 1u) {
    u = 0.0;
    v = 1.0;
  } else if (vid == 2u) {
    u = 1.0;
    v = 0.0;
  } else if (vid == 3u) {
    u = 1.0;
    v = 0.0;
  } else if (vid == 4u) {
    u = 0.0;
    v = 1.0;
  } else if (vid == 5u) {
    u = 1.0;
    v = 1.0;
  }

  let dsBase = c.anchorAndAlt.x;
  let duBase = c.anchorAndAlt.y;
  let centerAlt = c.anchorAndAlt.z;
  let halfH = c.anchorAndAlt.w;
  let halfW = c.shapeAndColor.x;
  let warmMix = c.shapeAndColor.y;
  let freqHz = min(c.shapeAndColor.z, cl.rangeParams.w);
  let phaseRad = c.shapeAndColor.w;
  let intensity = c.bloomAndMeta.x;
  let anvilBias = c.bloomAndMeta.y;
  let lobeSkew = c.bloomAndMeta.z;
  let distFade = c.bloomAndMeta.w;

  // Left-handed Arcward horizontal camera-facing billboard basis (+s forward, +u right, +h up):
  // right horizontal tangent perpendicular to camera-to-cell vector (dsBase, duBase).
  let horizLen = max(length(vec2<f32>(dsBase, duBase)), 1.0);
  let rightS = -duBase / horizLen;
  let rightU = dsBase / horizLen;

  // Cumulonimbus anvil flare: broader horizontal shelf near top (v = 0), narrower belly at base (v = 1).
  let anvilFlare = mix(1.26, 0.84, v);
  let across = (u - 0.5) * 2.0 * halfW * anvilFlare;
  let ds = dsBase + rightS * across;
  let du = duBase + rightU * across;

  // Vertical elevation strictly clamped below ceilingAltM (<= 0.55 * R on closed cylinders).
  let rawAlt = centerAlt + (0.5 - v) * 2.0 * halfH;
  let altM = clamp(rawAlt, 120.0, cl.params.w);

  let camRel = cylinderCamRelPos(ds, du, altM, frame.cameraRing.z, frame.ring.x);

  // WCAG 2.3.1 slow, smooth intra-cloud breathing/swelling envelope (<= 0.35 Hz, NEVER strobe).
  let animT = cl.params.x;
  let secondaryFreq = min(freqHz * 1.24, cl.rangeParams.w);
  let waveA = 0.5 + 0.5 * sin(animT * freqHz * CL_TAU + phaseRad);
  let waveB = 0.5 + 0.5 * sin(animT * secondaryFreq * CL_TAU - phaseRad * 1.37);
  // Smooth raised-cosine breathing swell: simmers softly, never snaps or strobes.
  let smoothA = waveA * waveA * (3.0 - 2.0 * waveA);
  let smoothB = waveB * waveB * (3.0 - 2.0 * waveB);
  let swell = 0.24 + 0.76 * (0.64 * smoothA + 0.36 * smoothB);
  let swellGain = intensity * distFade * swell * cl.params.z;

  var out: VOut;
  if (!(swellGain > 0.002) || !(swellGain <= 1e20)) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.uvSwellWarm = clvec4(clf16(0.0), clf16(0.0), clf16(0.0), clf16(0.0));
    out.cellMeta = clvec4(clf16(0.0), clf16(0.0), clf16(0.0), clf16(0.0));
    return out;
  }

  // Gentle internal glow drift across the cloud deck (frozen under reducedMotion).
  let driftPhase = animT * min(freqHz * 0.65, cl.rangeParams.w) * CL_TAU + phaseRad;
  let lobeShift = lobeSkew * 0.22 * sin(driftPhase);

  // Farther thunderheads shift gently warmer through atmospheric horizon scattering.
  let distNorm = clamp(
    (horizLen - cl.rangeParams.x) / max(cl.rangeParams.y - cl.rangeParams.x, 1.0),
    0.0,
    1.0,
  );
  let effectiveWarm = clamp(warmMix * 0.72 + distNorm * 0.38, 0.0, 1.0);

  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvSwellWarm = clvec4(
    clf16(u),
    clf16(v),
    clf16(clamp(swellGain, 0.0, 64.0)),
    clf16(effectiveWarm),
  );
  out.cellMeta = clvec4(
    clf16(clamp(anvilBias, 0.0, 1.0)),
    clf16(clamp(lobeShift, -1.0, 1.0)),
    clf16(clamp(phaseRad, 0.0, CL_TAU)),
    clf16(clamp(distFade, 0.0, 1.0)),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvSwellWarm.x);
  let v = f32(in.uvSwellWarm.y);
  let swellGain = f32(in.uvSwellWarm.z);
  let warmMix = f32(in.uvSwellWarm.w);
  let anvilBias = f32(in.cellMeta.x);
  let lobeShift = f32(in.cellMeta.y);
  let phaseRad = f32(in.cellMeta.z);

  if (swellGain <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Smooth quad-edge fade so billboard corners are completely invisible.
  let edgeU = smoothstep(0.0, 0.22, u) * (1.0 - smoothstep(0.78, 1.0, u));
  let edgeV = smoothstep(0.0, 0.18, v) * (1.0 - smoothstep(0.82, 1.0, v));
  let edgeMask = edgeU * edgeV;
  if (edgeMask <= 0.003) {
    return vec4<f32>(0.0);
  }

  // 1) Primary deep intra-cloud sheet discharge core (soft elliptical cumulus bloom).
  let dxCore = (u - (0.5 + lobeShift)) * 2.15;
  let dyCore = (v - 0.56) * 2.55;
  let r2Core = dxCore * dxCore + dyCore * dyCore;
  let coreHalo = 1.0 / (1.0 + 3.2 * r2Core + 2.4 * r2Core * r2Core);
  let coreSheet = coreHalo * (1.0 - smoothstep(0.42, 1.05, sqrt(r2Core)));

  // 2) Secondary off-center intra-cloud sympathetic bloom lobe.
  let dxSub = (u - (0.5 - lobeShift * 1.15)) * 2.55;
  let dySub = (v - 0.44) * 2.85;
  let r2Sub = dxSub * dxSub + dySub * dySub;
  let subSheet = 0.62 / (1.0 + 4.4 * r2Sub);

  // 3) Wide upper anvil crown illumination shelf (soft billowing underside glow).
  let dxAnvil = (u - 0.5) * 1.55;
  let dyAnvil = (v - 0.28) * 3.85;
  let r2Anvil = dxAnvil * dxAnvil + dyAnvil * dyAnvil;
  let anvilShelf = (1.0 / (1.0 + 2.6 * r2Anvil)) * (0.45 + 0.55 * anvilBias);

  // Billowing cumulus cloud density texture (pure trig, zero power calls, zero derivatives).
  let billowA = 0.5 + 0.5 * sin(u * 13.5 + v * 6.2 + phaseRad);
  let billowB = 0.5 + 0.5 * sin(u * 21.0 - v * 9.4 - phaseRad * 1.7);
  let cloudVeil = 0.62 + 0.38 * (0.62 * billowA + 0.38 * billowB);

  // Broad internal sheet scatter diffusion (smooth cloud-diffused glow, never sharp strobing lines).
  let totalBloom = (coreSheet * 0.92 + subSheet * 0.42 + anvilShelf * 0.58) * cloudVeil * edgeMask;
  if (totalBloom <= 0.004) {
    return vec4<f32>(0.0);
  }

  // Blend electric violet-blue core with warm-amber anvil/horizon heat-lightning scatter.
  let coreRatio = clamp(coreSheet / max(coreSheet + anvilShelf + 0.05, 0.05), 0.0, 1.0);
  let violetOk = (cl.violetColor.rgb >= vec3<f32>(0.0)) & (cl.violetColor.rgb <= vec3<f32>(1e20));
  let amberOk = (cl.amberColor.rgb >= vec3<f32>(0.0)) & (cl.amberColor.rgb <= vec3<f32>(1e20));
  let safeViolet = select(
    vec3<f32>(0.56, 0.62, 1.0),
    clamp(cl.violetColor.rgb, vec3<f32>(0.0), vec3<f32>(16.0)),
    violetOk,
  );
  let safeAmber = select(
    vec3<f32>(1.0, 0.68, 0.36),
    clamp(cl.amberColor.rgb, vec3<f32>(0.0), vec3<f32>(16.0)),
    amberOk,
  );
  let anvilTint = mix(safeViolet, safeAmber, warmMix);
  let coreTint = mix(safeViolet, vec3<f32>(0.86, 0.88, 1.0), 0.38 * coreRatio);
  let baseRgb = mix(anvilTint, coreTint, coreRatio * 0.72);

  // WCAG-calm additive HDR luminance strictly clamped <= hdrCap (0.34), preserving hue.
  let rawRgb = baseRgb * totalBloom * swellGain * 0.68;
  let clampedRgb = clampCloudLightningHdr(rawRgb, cl.params.y);

  let maxCh = max(clampedRgb.r, max(clampedRgb.g, clampedRgb.b));
  if (maxCh <= 0.0015) {
    return vec4<f32>(0.0);
  }

  return vec4<f32>(clampedRgb, 0.0);
}
