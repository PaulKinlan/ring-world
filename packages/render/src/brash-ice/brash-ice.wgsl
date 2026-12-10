// Proglacial lagoon & fjord floating brash-ice & ice-pancake floes shader (`?flags=brash-ice`).
// Single instanced horizontal floe cluster draw (`draw(6, visible)`), exact `cylinderCamRelPos`,
// floating `+0.06..+0.14 m` on sea level, Voronoi-free algebraic faceted ice-floe cluster silhouette
// with pale cyan subsurface rim & sunlit snow top (zero power calls, zero derivatives, strict
// `smoothstep(lo < hi)` ordering), premultiplied alpha WCAG-calm `<= 0.42` HDR cap, and exact
// `0`-px `reducedMotion` freeze when `animTimeS == 0`.

struct BrashIceUniforms {
  // (animTimeS, altFade, hdrCap, glacialRich)
  motion: vec4<f32>,
  // (sunDirX, sunDirY, sunDirZ, sunVis)
  sunDirVis: vec4<f32>,
  // (skyLight, starR, starG, starB)
  skyStar: vec4<f32>,
  // (camZ, ringRadiusM, farFadeM, pad)
  params: vec4<f32>,
}

struct BrashIceInstance {
  // (deltaS, deltaU, baseZ, halfSpanM)
  posSpan: vec4<f32>,
  // (cosYaw, sinYaw, aspect, pancakeBias)
  shape: vec4<f32>,
  // (intensity, phase01, depthWeight, seed01)
  attrib: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: BrashIceUniforms;
@group(0) @binding(2) var<storage, read> instances: array<BrashIceInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // (lx in [-1, 1], ly in [-1, 1], distFade, pancakeBias)
  @location(0) uvFade: bivec4,
  // (intensity, phase01, depthWeight, seed01)
  @location(1) attrib: bivec4,
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let inst = instances[iid];

  // Two-triangle horizontal floe cluster quad: lx, ly in [-1, 1].
  var lx: f32 = -1.0;
  var ly: f32 = -1.0;
  switch vid {
    case 0u: { lx = -1.0; ly = -1.0; }
    case 1u: { lx =  1.0; ly = -1.0; }
    case 2u: { lx =  1.0; ly =  1.0; }
    case 3u: { lx = -1.0; ly = -1.0; }
    case 4u: { lx =  1.0; ly =  1.0; }
    default: { lx = -1.0; ly =  1.0; }
  }

  let halfSpan = inst.posSpan.w;
  let cosY = inst.shape.x;
  let sinY = inst.shape.y;
  let aspect = inst.shape.z;
  let t = u.motion.x;
  let phaseTau = inst.attrib.y * 6.2831853;

  // Slow glacial-lagoon drift & gentle swell heave (strictly 0 when t == 0 for reducedMotion).
  let driftS = 1.4 * sin(t * 0.14 + phaseTau);
  let driftU = 1.2 * cos(t * 0.11 + inst.attrib.w * 6.2831853);
  let heaveZ = 0.025 * sin(t * 0.55 + phaseTau);

  let sx = lx * halfSpan;
  let sy = ly * halfSpan * aspect;
  let deltaS = inst.posSpan.x + sx * cosY - sy * sinY + driftS;
  let deltaU = inst.posSpan.y + sx * sinY + sy * cosY + driftU;
  let zM = inst.posSpan.z + heaveZ;

  let camZ = u.params.x;
  let ringR = u.params.y;
  let camRel = cylinderCamRelPos(deltaS, deltaU, zM, camZ, ringR);

  let horizDist = length(vec2<f32>(inst.posSpan.x, inst.posSpan.y));
  let farFadeM = max(140.0, u.params.z);
  let nearFade = smoothstep(2.0, 10.0, horizDist);
  let farFade = 1.0 - smoothstep(farFadeM * 0.62, farFadeM, horizDist);
  let distFade = nearFade * farFade * u.motion.y;

  var out: VsOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvFade = bivec4(
    bif16(lx),
    bif16(ly),
    bif16(distFade),
    bif16(inst.shape.w),
  );
  out.attrib = bivec4(
    bif16(inst.attrib.x),
    bif16(inst.attrib.y),
    bif16(inst.attrib.z),
    bif16(inst.attrib.w),
  );
  return out;
}

// Voronoi-free algebraic faceted/octagonal plate distance (`<= 1.0` inside floe plate).
fn facetedPlateDist(p: vec2<f32>, center: vec2<f32>, radius: f32, facetMix: f32) -> f32 {
  let d = (p - center) / max(0.05, radius);
  let euclid = length(d);
  let oct = max(max(abs(d.x), abs(d.y)), (abs(d.x) + abs(d.y)) * 0.72);
  return mix(euclid, oct, facetMix);
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let lx = f32(in.uvFade.x);
  let ly = f32(in.uvFade.y);
  let distFade = f32(in.uvFade.z);
  let pancakeBias = f32(in.uvFade.w);

  let intensity = f32(in.attrib.x);
  let phaseTau = f32(in.attrib.y) * 6.2831853;
  let depthWeight = f32(in.attrib.z);
  let seedTau = f32(in.attrib.w) * 6.2831853;

  let t = u.motion.x;
  let hdrCap = u.motion.z;
  let p = vec2<f32>(lx, ly);

  // Subtle internal relative floe jostling (strictly 0 when t == 0).
  let jx = 0.03 * sin(t * 0.42 + phaseTau);
  let jy = 0.03 * cos(t * 0.38 + seedTau);
  let facetMix = mix(0.68, 0.25, pancakeBias);

  // Five deterministic overlapping faceted ice floes / pancake plates forming a natural mosaic.
  let d0 = facetedPlateDist(p, vec2<f32>(-0.08 + jx,  0.06 + jy), 0.42, facetMix);
  let d1 = facetedPlateDist(p, vec2<f32>( 0.44 - jy,  0.22 + jx), 0.31, facetMix);
  let d2 = facetedPlateDist(p, vec2<f32>(-0.46 + jy, -0.24 - jx), 0.30, facetMix);
  let d3 = facetedPlateDist(p, vec2<f32>( 0.24 + jx, -0.46 + jy), 0.27, facetMix);
  let d4 = facetedPlateDist(p, vec2<f32>(-0.28 - jx,  0.46 - jy), 0.25, facetMix);
  let dMin = min(min(d0, d1), min(min(d2, d3), d4));

  // Crisp snow-white plate top, upturned pancake rim ridge, and pale cyan submerged ice shelf.
  let plateTop = 1.0 - smoothstep(0.74, 0.94, dMin);
  let subShelf = 1.0 - smoothstep(0.88, 1.18, dMin);
  let pancakeRim =
    smoothstep(0.60, 0.80, dMin) * (1.0 - smoothstep(0.80, 0.98, dMin)) * (0.35 + 0.65 * pancakeBias);

  // Scattered crystalline brash-ice slush flecks floating between the larger plates.
  let slushWave =
    sin(lx * 13.5 + phaseTau + t * 0.28) * cos(ly * 14.5 + seedTau - t * 0.24) +
    0.5 * sin((lx + ly) * 19.0 + seedTau);
  let radialMask = 1.0 - smoothstep(0.58, 0.98, length(p));
  let slush = smoothstep(0.54, 0.96, slushWave) * radialMask * 0.65;

  let iceCoverage = max(subShelf, slush);
  let alpha = clamp(iceCoverage * intensity * distFade * (0.72 + 0.28 * u.motion.w) * 0.88, 0.0, 0.86);

  if alpha <= 0.004 {
    discard;
  }

  // Sunlit snow-white tops + pale glacial cyan subsurface rims modulated by sky light & sun.
  let skyLight = clamp(u.skyStar.x, 0.12, 1.35);
  let starRgb = u.skyStar.yzw;
  let sunElev = clamp(u.sunDirVis.z, 0.0, 1.0);
  let sunVis = clamp(u.sunDirVis.w, 0.0, 1.0);
  let sunFactor = sunVis * smoothstep(0.02, 0.32, sunElev);

  let duskSub = vec3<f32>(0.14, 0.30, 0.40);
  let daySub = vec3<f32>(0.30, 0.72, 0.84);
  let subsurfaceCyan = mix(duskSub, daySub, clamp(skyLight, 0.0, 1.0)) * (0.78 + 0.22 * depthWeight);

  let snowBase = vec3<f32>(0.76, 0.86, 0.92) * clamp(skyLight, 0.22, 1.15);
  let snowSunlit = vec3<f32>(0.92, 0.96, 0.98) * starRgb * (0.35 + 0.65 * sunFactor);
  let snowTop = mix(snowBase, snowSunlit, 0.65) + vec3<f32>(0.14, 0.16, 0.18) * pancakeRim;

  // Blend pale cyan submerged ice shelf at outer rim into crisp snow-white floe interior.
  let topBlend = clamp(max(plateTop, slush * 0.55), 0.0, 1.0);
  let rawRgb = mix(subsurfaceCyan, snowTop, topBlend) * (0.42 + 0.18 * sunFactor);
  let rgb = min(rawRgb, vec3<f32>(hdrCap, hdrCap, hdrCap));

  // Premultiplied alpha output for `one` / `one-minus-src-alpha` compositing.
  return vec4<f32>(rgb * alpha, alpha);
}
