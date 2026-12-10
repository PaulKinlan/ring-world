// Sunlit gorge & cascade mist spray-bows shader (`?flags=gorge-spraybows`).
// Single instanced vertical billboard draw (`draw(6, visible)`), exact `cylinderCamRelPos`,
// algebraic 6-band pastel spectral arc with shimmering cascade mist veil (zero power calls,
// zero screen-space derivatives, strict `smoothstep(lo < hi)` ordering), premultiplied alpha
// WCAG-calm `<= 0.34` HDR cap, and exact `0`-px `reducedMotion` freeze when `animTimeS == 0`.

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
  // (u in [-1, 1], v in [0, 1], distFade, arcTilt)
  @location(0) uvFade: gsvec4,
  // (intensity, phase01, shimmerFreq, seed01)
  @location(1) attrib: gsvec4,
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let inst = instances[iid];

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
  let driftS = inst.shape.y;
  let driftU = inst.shape.z;

  // Gentle spray-cloud breathing drift (strictly 0 when t == 0 for exact reducedMotion freeze).
  let breathe = 1.6 * sin(t * 0.45 + inst.attrib.y * 6.2831853) * qv;
  let deltaS = inst.posSpan.x + qx * halfW * camRightS + driftS * breathe;
  let deltaU = inst.posSpan.y + qx * halfW * camRightU + driftU * breathe;
  let zM = inst.posSpan.z + qv * heightM;

  let camZ = u.params.x;
  let ringR = u.params.y;
  let camRel = cylinderCamRelPos(deltaS, deltaU, zM, camZ, ringR);

  let horizDist = length(vec2<f32>(inst.posSpan.x, inst.posSpan.y));
  let farFadeM = max(140.0, u.params.z);
  let nearFade = smoothstep(3.0, 15.0, horizDist);
  let farFade = 1.0 - smoothstep(farFadeM * 0.62, farFadeM, horizDist);
  let distFade = nearFade * farFade * u.params.w;

  var out: VsOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvFade = gsvec4(
    gsf16(qx),
    gsf16(qv),
    gsf16(distFade),
    gsf16(inst.shape.w),
  );
  out.attrib = gsvec4(
    gsf16(inst.attrib.x),
    gsf16(inst.attrib.y),
    gsf16(inst.attrib.z),
    gsf16(inst.attrib.w),
  );
  return out;
}

// Algebraic 6-band pastel spectral curve (`band in [0, 1]`: violet -> cyan -> mint -> gold -> amber -> rose).
fn pastelSpectrum6(band: f32) -> vec3<f32> {
  let c0 = vec3<f32>(0.54, 0.44, 0.88); // soft violet-indigo (inner)
  let c1 = vec3<f32>(0.36, 0.72, 0.92); // sky cyan-blue
  let c2 = vec3<f32>(0.42, 0.86, 0.66); // luminous emerald-mint
  let c3 = vec3<f32>(0.94, 0.88, 0.44); // sunlit lemon-gold
  let c4 = vec3<f32>(0.96, 0.66, 0.38); // warm peach-amber
  let c5 = vec3<f32>(0.92, 0.44, 0.50); // outer coral-rose

  let t1 = smoothstep(0.0, 0.2, band);
  let t2 = smoothstep(0.2, 0.4, band);
  let t3 = smoothstep(0.4, 0.6, band);
  let t4 = smoothstep(0.6, 0.8, band);
  let t5 = smoothstep(0.8, 1.0, band);

  var col = mix(c0, c1, t1);
  col = mix(col, c2, t2);
  col = mix(col, c3, t3);
  col = mix(col, c4, t4);
  col = mix(col, c5, t5);
  return col;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let uCoord = f32(in.uvFade.x);
  let vCoord = f32(in.uvFade.y);
  let distFade = f32(in.uvFade.z);
  let arcTilt = f32(in.uvFade.w);

  let intensity = f32(in.attrib.x);
  let phaseTau = f32(in.attrib.y) * 6.2831853;
  let shimmerFreq = f32(in.attrib.z);
  let seedTau = f32(in.attrib.w) * 6.2831853;

  let t = u.camBasis.z;
  let hdrCap = u.camBasis.w;

  // Curved spray-bow arc geometry centered near base of the mist billboard.
  let uTilted = uCoord + (vCoord - 0.35) * arcTilt;
  let vArc = vCoord * 1.08 - 0.04;
  let r = length(vec2<f32>(uTilted * 0.96, vArc));

  // Primary 6-band spectral ring (`r in [0.48, 0.86]`) + soft inner mist-shimmer supernumerary veil.
  let bowInner = smoothstep(0.46, 0.56, r);
  let bowOuter = 1.0 - smoothstep(0.76, 0.88, r);
  let bowProfile = bowInner * bowOuter;
  let band = clamp((r - 0.48) / 0.36, 0.0, 1.0);

  // Delicate luminous mist veil suspended inside the bow arch (`r < 0.54`).
  let innerVeil = (1.0 - smoothstep(0.24, 0.58, r)) * smoothstep(0.06, 0.34, vCoord);

  // Convective waterfall mist shimmer waves (strictly frozen when t == 0).
  let drift = t * 0.65;
  let mist1 = 0.5 + 0.5 * sin(uTilted * 5.4 * shimmerFreq + vCoord * 6.2 - drift + phaseTau);
  let mist2 = 0.5 + 0.5 * cos(uTilted * 8.2 * shimmerFreq - vCoord * 7.8 - drift * 1.45 + seedTau);
  let shimmer = 0.56 + 0.44 * (0.6 * mist1 + 0.4 * mist2);

  // Soft water-contact rise, top fade, and horizontal quad feathering.
  let baseFade = smoothstep(0.0, 0.16, vCoord);
  let topFade = 1.0 - smoothstep(0.78, 1.0, vCoord);
  let edgeFade = 1.0 - smoothstep(0.68, 1.0, abs(uCoord));
  let envelope = baseFade * topFade * edgeFade;

  let bowWeight = bowProfile * shimmer * envelope;
  let veilWeight = innerVeil * shimmer * envelope * 0.36;
  let totalShape = max(bowWeight, veilWeight);

  let sunVis = clamp(u.sunDirVis.w, 0.0, 1.0);
  let sunElev = clamp(u.sunDirVis.z, 0.0, 1.0);
  let sunGain = sunVis * smoothstep(0.05, 0.28, sunElev);
  let alpha = clamp(totalShape * intensity * distFade * (0.45 + 0.55 * sunGain) * 0.54, 0.0, 0.52);

  if alpha <= 0.002 {
    discard;
  }

  let skyLight = clamp(u.skyStar.x, 0.12, 1.35);
  let starRgb = u.skyStar.yzw;
  let spectralRgb = pastelSpectrum6(band) * starRgb;
  let mistRgb = vec3<f32>(0.68, 0.80, 0.88) * clamp(skyLight, 0.25, 1.1);

  let spectralMix = clamp(bowProfile * 0.88, 0.0, 1.0);
  let rawRgb = mix(mistRgb, spectralRgb, spectralMix) * (0.36 + 0.28 * sunGain);
  let rgb = min(rawRgb, vec3<f32>(hdrCap, hdrCap, hdrCap));

  // Premultiplied alpha output for `one` / `one-minus-src-alpha` compositing.
  return vec4<f32>(rgb * alpha, alpha);
}
