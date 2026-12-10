// Sunlit turquoise underwater lagoon crepuscular light shafts (`?flags=lagoon-shafts`).
// Notice: the `f16` directive and `lsf16` type-alias header are injected by `pass.ts`.

const LS_TWO_PI: f32 = 6.28318530718;

struct LagoonShaftsUniforms {
  // x: camRightS, y: camRightU, z: simTimeS, w: hdrCap
  camBasis: vec4<f32>,
  // x,y,z: sunDir (into sky), w: sunVisible
  sunDirVis: vec4<f32>,
  // x: skyLight, y,z,w: starColor
  skyStar: vec4<f32>,
  // x: camH, y: radiusM, z: farFadeM, w: altFade
  params: vec4<f32>,
}

struct LagoonShaftInstance {
  // x: absS - camS, y: absU - camU, z: floorH, w: halfWidthM
  posSpan: vec4<f32>,
  // x: heightM, y: spreadRatio, z: rippleFreq, w: slantFactor
  shape: vec4<f32>,
  // x: opacity, y: phase01, z: clarity, w: swayBias
  attrib: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: LagoonShaftsUniforms;
@group(0) @binding(2) var<storage, read> instances: array<LagoonShaftInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // x: uCoord, y: vCoord, z: slantBias, w: hdrCap
  @location(0) uvHdr: lsvec4,
  // x: effAlphaScale, y: rippleFreq, z/w: wrapped shimmer phases
  @location(1) @interpolate(flat) attrib: vec4<f32>,
  // x/y: wrapped sway phases
  @location(2) @interpolate(flat) phases: lsvec4,
  @location(3) @interpolate(flat) deepAquaLit: lsvec3,
  @location(4) @interpolate(flat) surfTurqLit: lsvec3,
  @location(5) @interpolate(flat) coreHiLit: lsvec3,
}

fn lsWrapAngle(angleRad: f32) -> f32 {
  return fract(angleRad / LS_TWO_PI) * LS_TWO_PI;
}

@vertex
fn vsMain(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VsOut {
  let inst = instances[iid];

  let horizDist = length(vec2<f32>(inst.posSpan.x, inst.posSpan.y));
  let farFadeM = max(120.0, u.params.z);
  let distFade =
    smoothstep(2.0, 10.0, horizDist) *
    (1.0 - smoothstep(farFadeM * 0.62, farFadeM, horizDist)) *
    u.params.w;

  let sunVis = clamp(u.sunDirVis.w, 0.0, 1.0);
  let sunElev = clamp(u.sunDirVis.z, 0.0, 1.0);
  let sunGain = sunVis * smoothstep(0.06, 0.34, sunElev);
  let effAlphaScale = inst.attrib.x * distFade * (0.42 + 0.58 * sunGain) * 0.54;

  var out: VsOut;
  if (effAlphaScale <= 0.002) {
    out.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.uvHdr = lsvec4(lsf16(0.0));
    out.attrib = vec4<f32>(0.0);
    out.phases = lsvec4(lsf16(0.0));
    out.deepAquaLit = lsvec3(lsf16(0.0));
    out.surfTurqLit = lsvec3(lsf16(0.0));
    out.coreHiLit = lsvec3(lsf16(0.0));
    return out;
  }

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
  let spread = inst.shape.y;
  let depthFrac = 1.0 - qv;
  let spanW = halfW * (1.0 + depthFrac * spread);

  let sunZ = max(0.36, u.sunDirVis.z);
  let slantScale = min(0.85, 0.75 / sunZ) * inst.shape.x * depthFrac;

  let deltaS = inst.posSpan.x + qx * spanW * u.camBasis.x - u.sunDirVis.x * slantScale;
  let deltaU = inst.posSpan.y + qx * spanW * u.camBasis.y - u.sunDirVis.y * slantScale;
  let hWorld = inst.posSpan.z + qv * inst.shape.x;
  let camRel = cylinderCamRelPos(deltaS, deltaU, hWorld, u.params.x, u.params.y);

  let waveT = u.camBasis.z * 1.1;
  let phaseTau = inst.attrib.y * LS_TWO_PI;
  let lightScale = (0.34 + 0.24 * sunGain) * clamp(u.skyStar.x, 0.4, 1.15);
  let clarGain = (0.65 + 0.35 * inst.attrib.z) * lightScale;

  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvHdr = lsvec4(lsf16(qx), lsf16(qv), lsf16(inst.attrib.w), lsf16(u.camBasis.w));
  out.attrib = vec4<f32>(
    effAlphaScale,
    inst.shape.z,
    lsWrapAngle(phaseTau + waveT * 1.4),
    lsWrapAngle(phaseTau - waveT * 1.8),
  );
  out.phases = lsvec4(
    lsf16(lsWrapAngle(phaseTau + waveT * 0.85)),
    lsf16(lsWrapAngle(phaseTau - waveT * 1.35)),
    lsf16(0.0),
    lsf16(0.0),
  );
  out.deepAquaLit = lsvec3(vec3<f32>(0.18, 0.68, 0.78) * clarGain);
  out.surfTurqLit = lsvec3(vec3<f32>(0.54, 0.88, 0.82) * u.skyStar.yzw * clarGain);
  out.coreHiLit = lsvec3(vec3<f32>(0.88, 0.94, 0.78) * u.skyStar.yzw * (0.32 * lightScale));
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let uCoord = in.uvHdr.x;
  let vCoord = in.uvHdr.y;

  let envScale =
    (lsf16(0.38) + lsf16(0.62) * vCoord) *
    smoothstep(lsf16(0.0), lsf16(0.26), vCoord) *
    (lsf16(1.0) - smoothstep(lsf16(0.86), lsf16(1.0), vCoord)) *
    (lsf16(1.0) - smoothstep(lsf16(0.56), lsf16(1.0), abs(uCoord))) *
    lsf16(in.attrib.x);
  if (envScale <= lsf16(0.002)) {
    return vec4<f32>(0.0);
  }

  let sway =
    lsf16(0.09) * sin(vCoord * lsf16(3.6) + in.phases.x) +
    lsf16(0.05) * cos(uCoord * lsf16(4.5) + in.phases.y);
  let uBeam = uCoord + in.uvHdr.z * (lsf16(1.0) - vCoord) + sway;

  let r1 = lsf16(1.0) - smoothstep(lsf16(0.06), lsf16(0.28), abs(uBeam + lsf16(0.44)));
  let r2 = lsf16(1.0) - smoothstep(lsf16(0.07), lsf16(0.30), abs(uBeam - lsf16(0.04)));
  let r3 = lsf16(1.0) - smoothstep(lsf16(0.06), lsf16(0.26), abs(uBeam - lsf16(0.48)));
  let rays = max(r2, max(r1 * lsf16(0.86), r3 * lsf16(0.82)));
  if (rays * envScale <= lsf16(0.002)) {
    return vec4<f32>(0.0);
  }

  let rippleFreq = lsf16(in.attrib.y);
  let shimmer1 = lsf16(0.5) + lsf16(0.5) * sin(uBeam * lsf16(9.5) * rippleFreq + lsf16(in.attrib.z));
  let shimmer2 =
    lsf16(0.5) +
    lsf16(0.5) * cos(uBeam * lsf16(14.0) * rippleFreq - vCoord * lsf16(4.8) + lsf16(in.attrib.w));
  let rippleMod = lsf16(0.52) + lsf16(0.48) * (lsf16(0.6) * shimmer1 + lsf16(0.4) * shimmer2);

  let raysMod = f32(rays * rippleMod);
  let alpha = min(raysMod * f32(envScale), 0.50);
  if (alpha <= 0.002) {
    return vec4<f32>(0.0);
  }

  let beamTint = mix(in.deepAquaLit, in.surfTurqLit, lsf16(smoothstep(0.15, 0.92, f32(vCoord))));
  let rawRgb = beamTint + in.coreHiLit * lsf16(smoothstep(0.55, 0.95, raysMod));
  let rgb = min(rawRgb, lsvec3(in.uvHdr.w));
  return vec4<f32>(vec3<f32>(rgb * lsf16(alpha)), alpha);
}
