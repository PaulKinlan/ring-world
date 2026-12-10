// Sunlit gorge & cascade mist spray-bows shader (`?flags=gorge-spraybows`).
// Single instanced vertical billboard draw (`draw(6, visible)`), exact `cylinderCamRelPos`,
// algebraic 6-band pastel spectral arc with shimmering cascade mist veil (zero power calls,
// zero screen-space derivatives, zero alpha-kill, strict `smoothstep(lo < hi)` ordering),
// premultiplied alpha WCAG-calm `<= 0.34` HDR cap, and exact `0`-px `reducedMotion` freeze.

const GS_TWO_PI: f32 = 6.28318530718;

struct GorgeSpraybowsUniforms {
  // (camRightS, camRightU, animTimeS, hdrCap)
  camBasis: vec4<f32>,
  // (sunDirX, sunDirY, sunDirZ, sunVis)
  sunDirVis: vec4<f32>,
  // (skyLight, starR, starG, starB)
  skyStar: vec4<f32>,
  // (camZ, ringRadiusM, farFadeM, altFade)
  params: vec4<f32>,
}

struct GorgeSpraybowInstance {
  // (deltaS, deltaU, baseZ, halfWidthM)
  posSpan: vec4<f32>,
  // (heightM, driftS, driftU, arcTilt)
  shape: vec4<f32>,
  // (intensity, phase01, shimmerFreq, seed01)
  attrib: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: GorgeSpraybowsUniforms;
@group(0) @binding(2) var<storage, read> instances: array<GorgeSpraybowInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // (u in [-1, 1], v in [0, 1], arcTilt, hdrCap)
  @location(0) uvFade: gsvec4,
  // (effAlphaScale, shimmerFreq, phase1Tau, phase2Tau)
  @location(1) @interpolate(flat) attrib: vec4<f32>,
  // Pre-shaded ambient mist color (including brightness gain)
  @location(2) @interpolate(flat) mistStar: gsvec3,
  // Star color multiplied by brightness gain
  @location(3) @interpolate(flat) starBright: gsvec3,
}

fn gsWrapTau(rad: f32) -> f32 {
  return rad - floor(rad / GS_TWO_PI) * GS_TWO_PI;
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let inst = instances[iid];

  let horizDist = length(vec2<f32>(inst.posSpan.x, inst.posSpan.y));
  let farFadeM = max(140.0, u.params.z);
  let nearFade = smoothstep(3.0, 15.0, horizDist);
  let farFade = 1.0 - smoothstep(farFadeM * 0.62, farFadeM, horizDist);
  let distFade = nearFade * farFade * u.params.w;

  let sunVis = clamp(u.sunDirVis.w, 0.0, 1.0);
  let sunElev = clamp(u.sunDirVis.z, 0.0, 1.0);
  let sunGain = sunVis * smoothstep(0.05, 0.28, sunElev);
  let effAlphaScale = inst.attrib.x * distFade * (0.45 + 0.55 * sunGain) * 0.54;

  var out: VsOut;
  if (!(effAlphaScale > 0.002) || !(effAlphaScale <= 1e20)) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uvFade = gsvec4(gsf16(0.0));
    out.attrib = vec4<f32>(0.0);
    out.mistStar = gsvec3(gsf16(0.0));
    out.starBright = gsvec3(gsf16(0.0));
    return out;
  }

  // Two-triangle vertical billboard quad: u in [-1, 1], v in [0, 1].
  var qx: f32 = -1.0;
  var qv: f32 = 0.0;
  switch vid {
    case 0u: { qx = -1.0; qv = 0.0; }
    case 1u: { qx =  1.0; qv = 0.0; }
    case 2u: { qx =  1.0; qv = 1.0; }
    case 3u: { qx = -1.0; qv = 0.0; }
    case 4u: { qx =  1.0; qv = 1.0; }
    default: { qx = -1.0; qv = 1.0; }
  }

  let halfW = inst.posSpan.w;
  let heightM = inst.shape.x;
  let camRightS = u.camBasis.x;
  let camRightU = u.camBasis.y;
  let t = u.camBasis.z;

  // Gentle spray-cloud breathing drift (strictly 0 when t == 0 for exact reducedMotion freeze).
  let breathe = 1.6 * sin(t * 0.45 + inst.attrib.y * GS_TWO_PI) * qv;
  let deltaS = inst.posSpan.x + qx * halfW * camRightS + inst.shape.y * breathe;
  let deltaU = inst.posSpan.y + qx * halfW * camRightU + inst.shape.z * breathe;
  let camRel = cylinderCamRelPos(deltaS, deltaU, inst.posSpan.z + qv * heightM, u.params.x, u.params.y);

  let drift = t * 0.65;
  let phase1 = gsWrapTau(inst.attrib.y * GS_TWO_PI - drift);
  let phase2 = gsWrapTau(inst.attrib.w * GS_TWO_PI - drift * 1.45);
  let brightScale = 0.36 + 0.28 * sunGain;
  let skyLight = clamp(u.skyStar.x, 0.12, 1.35);

  let safeHdrCap = select(0.34, clamp(u.camBasis.w, 0.0, 2.0), u.camBasis.w >= 0.0 && u.camBasis.w <= 1e6);
  let safeStarR = select(1.0, clamp(u.skyStar.y, 0.0, 2.0), u.skyStar.y >= 0.0 && u.skyStar.y <= 1e6);
  let safeStarG = select(1.0, clamp(u.skyStar.z, 0.0, 2.0), u.skyStar.z >= 0.0 && u.skyStar.z <= 1e6);
  let safeStarB = select(1.0, clamp(u.skyStar.w, 0.0, 2.0), u.skyStar.w >= 0.0 && u.skyStar.w <= 1e6);
  let safeStar = vec3<f32>(safeStarR, safeStarG, safeStarB);

  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvFade = gsvec4(
    gsf16(qx),
    gsf16(qv),
    gsf16(clamp(inst.shape.w, -1.0, 1.0)),
    gsf16(safeHdrCap),
  );
  out.attrib = vec4<f32>(effAlphaScale, inst.attrib.z, phase1, phase2);
  out.mistStar = gsvec3(vec3<f32>(0.68, 0.80, 0.88) * clamp(skyLight, 0.25, 1.1) * brightScale);
  out.starBright = gsvec3(safeStar * brightScale);
  return out;
}

fn clampGorgeSpraybowsHdr(raw: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  if (!(maxHdr > 0.0) || !(maxHdr <= 1e20)) {
    return vec3<f32>(0.0);
  }
  let safeR = select(0.0, raw.r, raw.r > 0.0 && raw.r <= 1e20);
  let safeG = select(0.0, raw.g, raw.g > 0.0 && raw.g <= 1e20);
  let safeB = select(0.0, raw.b, raw.b > 0.0 && raw.b <= 1e20);
  let safe = vec3<f32>(safeR, safeG, safeB);
  let peak = max(safe.r, max(safe.g, safe.b));
  return select(safe, safe * (maxHdr / peak), peak > maxHdr);
}

// Algebraic 6-band pastel spectral curve (`band in [0, 1]`: violet -> cyan -> mint -> gold -> amber -> rose).
fn pastelSpectrum6(band: gsf16) -> gsvec3 {
  let c0 = gsvec3(gsf16(0.54), gsf16(0.44), gsf16(0.88)); // soft violet-indigo (inner)
  let c1 = gsvec3(gsf16(0.36), gsf16(0.72), gsf16(0.92)); // sky cyan-blue
  let c2 = gsvec3(gsf16(0.42), gsf16(0.86), gsf16(0.66)); // luminous emerald-mint
  let c3 = gsvec3(gsf16(0.94), gsf16(0.88), gsf16(0.44)); // sunlit lemon-gold
  let c4 = gsvec3(gsf16(0.96), gsf16(0.66), gsf16(0.38)); // warm peach-amber
  let c5 = gsvec3(gsf16(0.92), gsf16(0.44), gsf16(0.50)); // outer coral-rose

  var col = mix(c0, c1, smoothstep(gsf16(0.0), gsf16(0.2), band));
  col = mix(col, c2, smoothstep(gsf16(0.2), gsf16(0.4), band));
  col = mix(col, c3, smoothstep(gsf16(0.4), gsf16(0.6), band));
  col = mix(col, c4, smoothstep(gsf16(0.6), gsf16(0.8), band));
  col = mix(col, c5, smoothstep(gsf16(0.8), gsf16(1.0), band));
  return col;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let uCoord = f32(in.uvFade.x);
  let vCoord = f32(in.uvFade.y);
  let arcTilt = f32(in.uvFade.z);
  let effAlphaScale = in.attrib.x;

  // Soft water-contact rise, top fade, and horizontal quad feathering BEFORE arc math or trig.
  let baseFade = smoothstep(0.0, 0.16, vCoord);
  let topFade = 1.0 - smoothstep(0.78, 1.0, vCoord);
  let edgeFade = 1.0 - smoothstep(0.68, 1.0, abs(uCoord));
  let envScale = baseFade * topFade * edgeFade * effAlphaScale;
  if (!(envScale > 0.002) || !(envScale <= 1e20)) {
    return vec4<f32>(0.0);
  }

  // Curved spray-bow arc geometry centered near base of the mist billboard; early-out outside r = 0.88.
  let uTilted = uCoord + (vCoord - 0.35) * arcTilt;
  let vArc = vCoord * 1.08 - 0.04;
  let ux = uTilted * 0.96;
  let r2 = ux * ux + vArc * vArc;
  if (!(r2 >= 0.0) || !(r2 < 0.7744)) {
    return vec4<f32>(0.0);
  }

  let r = sqrt(r2);
  let bowInner = smoothstep(0.46, 0.56, r);
  let bowOuter = 1.0 - smoothstep(0.76, 0.88, r);
  let bowProfile = bowInner * bowOuter;
  let innerVeil = (1.0 - smoothstep(0.24, 0.58, r)) * smoothstep(0.06, 0.34, vCoord);
  let shapeMax = max(bowProfile, innerVeil * 0.36);
  if (!(shapeMax * envScale > 0.002) || !(shapeMax * envScale <= 1e20)) {
    return vec4<f32>(0.0);
  }

  // Convective waterfall mist shimmer waves (strictly frozen when t == 0).
  let shimmerFreq = in.attrib.y;
  let mist1 = 0.5 + 0.5 * sin(uTilted * 5.4 * shimmerFreq + vCoord * 6.2 + in.attrib.z);
  let mist2 = 0.5 + 0.5 * cos(uTilted * 8.2 * shimmerFreq - vCoord * 7.8 + in.attrib.w);
  let shimmer = 0.56 + 0.44 * (0.6 * mist1 + 0.4 * mist2);

  let alpha = min(shapeMax * shimmer * envScale, 0.52);
  if (!(alpha > 0.002) || !(alpha <= 1e20)) {
    return vec4<f32>(0.0);
  }

  var rawRgb = in.mistStar;
  if (bowProfile > 0.0) {
    let band = clamp((r - 0.48) / 0.36, 0.0, 1.0);
    let spectralRgb = pastelSpectrum6(gsf16(band)) * in.starBright;
    rawRgb = mix(rawRgb, spectralRgb, gsf16(clamp(bowProfile * 0.88, 0.0, 1.0)));
  }
  let rgb = clampGorgeSpraybowsHdr(vec3<f32>(rawRgb), f32(in.uvFade.w));

  // Premultiplied alpha output for `one` / `one-minus-src-alpha` compositing.
  return vec4<f32>(rgb * alpha, alpha);
}
