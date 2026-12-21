// Floating glacier pancake & brash-ice floe raft patches (`?flags=brash-ice`).
// Notice: the `f16` directive and `bif16` type-alias header are injected by `pass.ts`.

const BI_TWO_PI: f32 = 6.28318530718;

struct BrashIceUniforms {
  // x: simTimeS, y: altFade, z: hdrCap, w: oceanMix
  motion: vec4<f32>,
  // x,y,z: sunDir, w: sunVisible
  sunDirVis: vec4<f32>,
  // x: skyLight, y,z,w: starColor
  skyStar: vec4<f32>,
  // x: camH, y: radiusM, z: farFadeM, w: unused
  params: vec4<f32>,
}

struct BrashIceInstance {
  // x: absS - camS, y: absU - camU, z: waterH, w: halfSpanM
  posSpan: vec4<f32>,
  // x: cosYaw, y: sinYaw, z: aspectRatio, w: rimWarmth
  shape: vec4<f32>,
  // x: opacity, y: phase01, z: snowBrightness, w: seed01
  attrib: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: BrashIceUniforms;
@group(0) @binding(2) var<storage, read> instances: array<BrashIceInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // uvPhase: (lx, ly, wrapped slushPhase1, wrapped slushPhase2)
  @location(0) uvPhase: vec4<f32>,
  // jxJyFacetAlpha: (jx, jy, facetMix, alphaScale)
  @location(1) @interpolate(flat, either) jxJyFacetAlpha: bivec4,
  // attribRimHdrSeed: (snowBrightness, rimWeight, hdrCap, wrapped seedTau)
  @location(2) @interpolate(flat, either) attribRimHdrSeed: vec4<f32>,
}

fn biWrapAngle(angleRad: f32) -> f32 {
  return fract(angleRad / BI_TWO_PI) * BI_TWO_PI;
}

fn clampBrashIceHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let clean = max(rgb, vec3<f32>(0.0));
  let peak = max(clean.r, max(clean.g, clean.b));
  let cap = select(0.42, maxHdr, maxHdr > 0.0 && maxHdr <= 16.0);
  if (!(peak >= 0.0 && peak <= 1e6)) {
    return vec3<f32>(0.0);
  }
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return clean * scale;
}

@vertex
fn vsMain(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VsOut {
  let inst = instances[iid];

  let horizDist = length(vec2<f32>(inst.posSpan.x, inst.posSpan.y));
  let farFadeM = max(140.0, u.params.z);
  let distFade =
    smoothstep(2.0, 10.0, horizDist) *
    (1.0 - smoothstep(farFadeM * 0.62, farFadeM, horizDist)) *
    clamp(u.motion.y, 0.0, 1.0);
  let alphaScale = clamp(inst.attrib.x, 0.0, 1.0) * distFade * (0.72 + 0.28 * clamp(u.motion.w, 0.0, 1.0)) * 0.88;

  var out: VsOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uvPhase = vec4<f32>(0.0);
  out.jxJyFacetAlpha = bivec4(bif16(0.0));
  out.attribRimHdrSeed = vec4<f32>(0.0);
  if (!(alphaScale > 0.004 && alphaScale <= 1.0) || !(inst.posSpan.w > 0.0 && inst.posSpan.w <= 1e4)) {
    return out;
  }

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

  let t = u.motion.x;
  let phaseTau = inst.attrib.y * BI_TWO_PI;
  let seedTau = inst.attrib.w * BI_TWO_PI;

  // Gentle swell bob & melt-water eddy drift (<= 1.5 m/phase, well within pad margin).
  let driftS = 1.4 * sin(t * 0.14 + phaseTau);
  let driftU = 1.2 * cos(t * 0.11 + seedTau);
  let heaveZ = 0.025 * sin(t * 0.55 + phaseTau);

  let sx = lx * inst.posSpan.w;
  let sy = ly * inst.posSpan.w * inst.shape.z;
  let cosY = inst.shape.x;
  let sinY = inst.shape.y;

  let deltaS = inst.posSpan.x + sx * cosY - sy * sinY + driftS;
  let deltaU = inst.posSpan.y + sx * sinY + sy * cosY + driftU;
  let hWorld = inst.posSpan.z + heaveZ;
  let camRel = cylinderCamRelPos(deltaS, deltaU, hWorld, u.params.x, u.params.y);

  let jx = 0.03 * sin(t * 0.42 + phaseTau);
  let jy = 0.03 * cos(t * 0.38 + seedTau);

  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvPhase = vec4<f32>(
    lx,
    ly,
    biWrapAngle(phaseTau + t * 0.28),
    biWrapAngle(seedTau - t * 0.24),
  );
  out.jxJyFacetAlpha = bivec4(
    bif16(clamp(jx, -0.25, 0.25)),
    bif16(clamp(jy, -0.25, 0.25)),
    bif16(mix(0.68, 0.25, clamp(inst.shape.w, 0.0, 1.0))),
    bif16(clamp(alphaScale, 0.0, 1.0)),
  );
  out.attribRimHdrSeed = vec4<f32>(
    clamp(inst.attrib.z, 0.0, 2.0),
    0.35 + 0.65 * clamp(inst.shape.w, 0.0, 1.0),
    clamp(u.motion.z, 0.05, 4.0),
    biWrapAngle(seedTau),
  );
  return out;
}

fn facetedPlateDist(dx: f32, dy: f32, invR: f32, facetMix: f32) -> f32 {
  let s = vec2<f32>(dx * invR, dy * invR);
  let a = abs(s);
  return mix(length(s), max(max(a.x, a.y), (a.x + a.y) * 0.72), facetMix);
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let lx = in.uvPhase.x;
  let ly = in.uvPhase.y;
  let jx = f32(in.jxJyFacetAlpha.x);
  let jy = f32(in.jxJyFacetAlpha.y);
  let facetMix = f32(in.jxJyFacetAlpha.z);

  // Cluster of 5 overlapping angular / pancake ice plates (kept f32 for smoothstep precision).
  let d0 = facetedPlateDist(lx - (-0.08 + jx), ly - ( 0.06 + jy), 1.0 / 0.42, facetMix);
  let d1 = facetedPlateDist(lx - ( 0.44 - jy), ly - ( 0.22 + jx), 1.0 / 0.31, facetMix);
  let d2 = facetedPlateDist(lx - (-0.46 + jy), ly - (-0.24 - jx), 1.0 / 0.30, facetMix);
  let d3 = facetedPlateDist(lx - ( 0.24 + jx), ly - (-0.46 + jy), 1.0 / 0.27, facetMix);
  let d4 = facetedPlateDist(lx - (-0.28 - jx), ly - ( 0.46 - jy), 1.0 / 0.25, facetMix);
  let dMin = min(min(d0, d1), min(min(d2, d3), d4));

  let plateTop = 1.0 - smoothstep(0.74, 0.94, dMin);
  let subShelf = 1.0 - smoothstep(0.88, 1.18, dMin);
  let pancakeRim =
    smoothstep(0.60, 0.80, dMin) *
    (1.0 - smoothstep(0.80, 0.98, dMin)) *
    in.attribRimHdrSeed.y;

  // Fine granular brash-ice slush between plates (skipped cleanly on plate interiors & outside bounds).
  var slush: f32 = 0.0;
  if (dMin > 0.74) {
    let r2 = lx * lx + ly * ly;
    if (r2 < 0.9604) {
      let radialMask = 1.0 - smoothstep(0.58, 0.98, sqrt(r2));
      let slushWave =
        sin(lx * 13.5 + in.uvPhase.z) * cos(ly * 14.5 + in.uvPhase.w) +
        0.5 * sin((lx + ly) * 19.0 + in.attribRimHdrSeed.w);
      slush = smoothstep(0.54, 0.96, slushWave) * radialMask * 0.65;
    }
  }

  let iceCoverage = max(subShelf, slush);
  let alpha = min(iceCoverage * f32(in.jxJyFacetAlpha.w), 0.86);
  if (alpha <= 0.004) {
    return vec4<f32>(0.0);
  }

  let skyLight = clamp(u.skyStar.x, 0.12, 1.35);
  let sunFactor = clamp(u.sunDirVis.w, 0.0, 1.0) * smoothstep(0.02, 0.32, clamp(u.sunDirVis.z, 0.0, 1.0));
  let safeStarRgb = clamp(u.skyStar.yzw, vec3<f32>(0.0), vec3<f32>(4.0));
  let safeSnowBright = clamp(in.attribRimHdrSeed.x, 0.0, 2.0);
  let safeRim = clamp(pancakeRim, 0.0, 2.0);

  let subCyan =
    mix(
      bivec3(bif16(0.14), bif16(0.30), bif16(0.40)),
      bivec3(bif16(0.30), bif16(0.72), bif16(0.84)),
      bif16(clamp(skyLight, 0.0, 1.0)),
    ) * bif16(0.78 + 0.22 * safeSnowBright);
  let snowBase = bivec3(bif16(0.76), bif16(0.86), bif16(0.92)) * bif16(clamp(skyLight, 0.22, 1.15));
  let snowSunlit =
    bivec3(bif16(0.92), bif16(0.96), bif16(0.98)) *
    bivec3(safeStarRgb) *
    bif16(0.35 + 0.65 * sunFactor);
  let snowTop =
    mix(snowBase, snowSunlit, bif16(0.65)) +
    bivec3(bif16(0.14), bif16(0.16), bif16(0.18)) * bif16(safeRim);

  let topBlend = clamp(max(plateTop, slush * 0.55), 0.0, 1.0);
  let lightGain = bif16(0.42 + 0.18 * sunFactor);
  let rawRgb = vec3<f32>(mix(subCyan, snowTop, bif16(topBlend)) * lightGain);
  let rgb = clampBrashIceHdr(rawRgb, in.attribRimHdrSeed.z);
  return vec4<f32>(rgb * alpha, alpha);
}
