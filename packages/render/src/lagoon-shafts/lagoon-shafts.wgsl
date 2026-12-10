// Sunlit coral-atoll & lagoon underwater light shafts shader (`?flags=lagoon-shafts`).
// Single instanced refracted underwater light curtain (`draw(6, visible)`), exact `cylinderCamRelPos`,
// Snell-refracted diagonal turquoise-gold sun beams + rippling surface refraction bands
// (zero power calls, zero screen-space derivatives, strict `smoothstep(lo < hi)` ordering),
// premultiplied alpha WCAG-calm `<= 0.34` HDR cap, and exact `0`-px `reducedMotion` freeze.

struct LagoonShaftsUniforms {
  // (camRightS, camRightU, animTimeS, hdrCap)
  camBasis: vec4<f32>,
  // (sunDirX, sunDirY, sunDirZ, sunVis)
  sunDirVis: vec4<f32>,
  // (skyLight, starR, starG, starB)
  skyStar: vec4<f32>,
  // (camZ, ringRadiusM, farFadeM, altFade)
  params: vec4<f32>,
}

struct LagoonShaftInstance {
  // (deltaS, deltaU, floorZ, halfWidthM)
  posSpan: vec4<f32>,
  // (beamDepthM, spreadFactor, rippleFreq, seed01)
  shape: vec4<f32>,
  // (intensity, phase01, clarityWeight, bandBias)
  attrib: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: LagoonShaftsUniforms;
@group(0) @binding(2) var<storage, read> instances: array<LagoonShaftInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // (u in [-1, 1], v in [0, 1] seabed->surface, distFade, rippleFreq)
  @location(0) uvFade: lsvec4,
  // (intensity, phase01, clarityWeight, bandBias)
  @location(1) attrib: lsvec4,
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let inst = instances[iid];

  // Two-triangle underwater curtain: u in [-1, 1], v = 0 at seabed, v = 1 just below water surface.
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

  let floorZ = inst.posSpan.z;
  let halfW = inst.posSpan.w;
  let beamDepth = inst.shape.x;
  let spread = inst.shape.y;

  let camRightS = u.camBasis.x;
  let camRightU = u.camBasis.y;

  // Snell's-law refracted solar slant (n_air / n_water ~= 0.75): as depth increases (1 - v),
  // sunbeams slant diagonally away from the sun while gently spreading wider toward the reef floor.
  let depthFrac = 1.0 - qv;
  let sunZ = max(0.36, u.sunDirVis.z);
  let slantScale = min(0.85, 0.75 / sunZ) * beamDepth * depthFrac;
  let refractS = -u.sunDirVis.x * slantScale;
  let refractU = -u.sunDirVis.y * slantScale;

  let widthScale = 1.0 + depthFrac * spread;
  let deltaS = inst.posSpan.x + qx * halfW * widthScale * camRightS + refractS;
  let deltaU = inst.posSpan.y + qx * halfW * widthScale * camRightU + refractU;
  let zM = floorZ + qv * beamDepth;

  let camZ = u.params.x;
  let ringR = u.params.y;
  let camRel = cylinderCamRelPos(deltaS, deltaU, zM, camZ, ringR);

  let horizDist = length(vec2<f32>(inst.posSpan.x, inst.posSpan.y));
  let farFadeM = max(120.0, u.params.z);
  let nearFade = smoothstep(2.0, 10.0, horizDist);
  let farFade = 1.0 - smoothstep(farFadeM * 0.62, farFadeM, horizDist);
  let distFade = nearFade * farFade * u.params.w;

  var out: VsOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvFade = lsvec4(
    lsf16(qx),
    lsf16(qv),
    lsf16(distFade),
    lsf16(inst.shape.z),
  );
  out.attrib = lsvec4(
    lsf16(inst.attrib.x),
    lsf16(inst.attrib.y),
    lsf16(inst.attrib.z),
    lsf16(inst.attrib.w),
  );
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let uCoord = f32(in.uvFade.x);
  let vCoord = f32(in.uvFade.y);
  let distFade = f32(in.uvFade.z);
  let rippleFreq = f32(in.uvFade.w);

  let intensity = f32(in.attrib.x);
  let phaseTau = f32(in.attrib.y) * 6.2831853;
  let clarityWeight = f32(in.attrib.z);
  let bandBias = f32(in.attrib.w);

  let t = u.camBasis.z;
  let hdrCap = u.camBasis.w;

  // Surface-wave refraction sway focusing sunlight into shimmering diagonal beam filaments
  // (strictly 0 motion when t == 0 for exact 0-px reducedMotion freeze).
  let waveT = t * 1.1;
  let sway =
    0.09 * sin(vCoord * 3.6 + phaseTau + waveT * 0.85) +
    0.05 * cos(uCoord * 4.5 - waveT * 1.35 + phaseTau);
  let uBeam = uCoord + bandBias * (1.0 - vCoord) + sway;

  // Three crisp refracted god-ray filaments descending from surface ripples.
  let r1 = 1.0 - smoothstep(0.06, 0.28, abs(uBeam + 0.44));
  let r2 = 1.0 - smoothstep(0.07, 0.30, abs(uBeam - 0.04));
  let r3 = 1.0 - smoothstep(0.06, 0.26, abs(uBeam - 0.48));
  let rays = max(r2, max(r1 * 0.86, r3 * 0.82));

  // Rippling caustic refraction shimmer bands traveling along the shafts.
  let shimmer1 = 0.5 + 0.5 * sin(uBeam * 9.5 * rippleFreq + waveT * 1.4 + phaseTau);
  let shimmer2 = 0.5 + 0.5 * cos(uBeam * 14.0 * rippleFreq - vCoord * 4.8 - waveT * 1.8 + phaseTau);
  let rippleMod = 0.52 + 0.48 * (0.6 * shimmer1 + 0.4 * shimmer2);

  // Soft seabed absorption & gentle water-surface entry feathering.
  let floorFade = smoothstep(0.0, 0.26, vCoord);
  let surfaceFeather = 1.0 - smoothstep(0.86, 1.0, vCoord);
  let edgeFade = 1.0 - smoothstep(0.56, 1.0, abs(uCoord));
  let depthProfile = (0.38 + 0.62 * vCoord) * floorFade * surfaceFeather * edgeFade;

  let sunVis = clamp(u.sunDirVis.w, 0.0, 1.0);
  let sunElev = clamp(u.sunDirVis.z, 0.0, 1.0);
  let sunGain = sunVis * smoothstep(0.06, 0.34, sunElev);
  let alpha = clamp(rays * rippleMod * depthProfile * intensity * distFade * (0.42 + 0.58 * sunGain) * 0.54, 0.0, 0.50);

  if alpha <= 0.002 {
    discard;
  }

  // Turquoise-gold shallow-surface entry transitioning smoothly to cool aquamarine near the reef floor.
  let skyLight = clamp(u.skyStar.x, 0.15, 1.35);
  let starRgb = u.skyStar.yzw;
  let deepAqua = vec3<f32>(0.18, 0.68, 0.78);
  let surfaceTurquoiseGold = vec3<f32>(0.54, 0.88, 0.82) * starRgb;
  let beamTint = mix(deepAqua, surfaceTurquoiseGold, smoothstep(0.15, 0.92, vCoord));

  // Warm sunlit golden glint right inside the brightest refraction cores.
  let coreHighlight = vec3<f32>(0.88, 0.94, 0.78) * starRgb * smoothstep(0.55, 0.95, rays * rippleMod) * 0.32;
  let rawRgb = (beamTint * (0.65 + 0.35 * clarityWeight) + coreHighlight) * (0.34 + 0.24 * sunGain) * clamp(skyLight, 0.4, 1.15);
  let rgb = min(rawRgb, vec3<f32>(hdrCap, hdrCap, hdrCap));

  // Premultiplied alpha output for `one` / `one-minus-src-alpha` compositing.
  return vec4<f32>(rgb * alpha, alpha);
}
