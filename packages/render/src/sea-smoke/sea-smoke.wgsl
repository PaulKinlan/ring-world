// Arctic fjord evaporation sea-smoke steam tendrils shader (`?flags=sea-smoke`).
// Single instanced vertical curling ribbon draw (`draw(6, visible)`), exact `cylinderCamRelPos`,
// algebraic braided curling tendrils + low-sun backlit silver-cyan scatter (zero power calls,
// zero screen-space derivatives, strict `smoothstep(lo < hi)` ordering), premultiplied alpha
// WCAG-calm `<= 0.30` HDR cap, and exact `0`-px `reducedMotion` freeze when `animTimeS == 0`.

struct SeaSmokeUniforms {
  // (camRightS, camRightU, animTimeS, hdrCap)
  camBasis: vec4<f32>,
  // (sunDirX, sunDirY, sunDirZ, sunVis)
  sunDirVis: vec4<f32>,
  // (skyLight, atmDensity, starColdness, altFade)
  skyAtm: vec4<f32>,
  // (camZ, ringRadiusM, farFadeM, polarRich)
  params: vec4<f32>,
}

struct SeaSmokeInstance {
  // (deltaS, deltaU, baseZ, halfWidthM)
  posSpan: vec4<f32>,
  // (heightM, driftDirS, driftDirU, curlFreq)
  shape: vec4<f32>,
  // (intensity, phase01, depthWeight, seed01)
  attrib: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: SeaSmokeUniforms;
@group(0) @binding(2) var<storage, read> instances: array<SeaSmokeInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // (u in [-1, 1], v in [0, 1], envPreScale, curlFreq)
  @location(0) uvFade: ssvec4,
  // pre-wrapped trig phase offsets (sway1, sway2, cA, cB)
  @location(1) @interpolate(flat) phases: vec4<f32>,
  // hoisted uniform + instance mist palette * 0.52
  @location(2) @interpolate(flat) mistInfo: ssvec3,
  // hoisted backlit forward-scatter tint * (0.46 * 0.52)
  @location(3) @interpolate(flat) glowInfo: ssvec3,
  // pre-wrapped puff1 / puff2 phase offsets in f32
  @location(4) @interpolate(flat) puffPhases: vec2<f32>,
  // normalized camera-to-vertex ray for algebraic forward-scatter backlighting
  @location(5) viewRay: ssvec3,
}

fn ssWrapTau(ang: f32) -> f32 {
  let tau = 6.2831853;
  return ang - tau * floor((ang + 3.14159265) * 0.15915494);
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let inst = instances[iid];

  // Two-triangle quad: u in [-1, 1], v in [0, 1] (v = 0 at water surface, v = 1 at wisp crest).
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

  let horizDist = length(vec2<f32>(inst.posSpan.x, inst.posSpan.y));
  let farFadeM = max(120.0, u.params.z);
  let nearFade = smoothstep(3.5, 16.0, horizDist);
  let farFade = 1.0 - smoothstep(farFadeM * 0.62, farFadeM, horizDist);
  let distFade = nearFade * farFade * u.skyAtm.w;

  let atmFactor = clamp(u.skyAtm.y, 0.15, 1.6);
  let polarBoost = mix(0.82, 1.08, u.params.w);
  let envPreScale = inst.attrib.x * distFade * atmFactor * polarBoost * 0.52;
  if (envPreScale <= 0.002) {
    var dead: VsOut;
    dead.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    dead.uvFade = ssvec4(ssf16(0.0));
    dead.phases = vec4<f32>(0.0);
    dead.mistInfo = ssvec3(ssf16(0.0));
    dead.glowInfo = ssvec3(ssf16(0.0));
    dead.puffPhases = vec2<f32>(0.0);
    dead.viewRay = ssvec3(ssf16(0.0));
    return dead;
  }

  let halfW = inst.posSpan.w;
  let heightM = inst.shape.x;
  let camRightS = u.camBasis.x;
  let camRightU = u.camBasis.y;
  let t = u.camBasis.z;
  let driftS = inst.shape.y;
  let driftU = inst.shape.z;

  // Subtle upper katabatic wind lean + gentle slow horizontal breeze sway (0 when t == 0).
  let lean = qv * qv * (2.6 + 0.8 * sin(t * 0.35 + inst.attrib.y * 6.2831853));
  let deltaS = inst.posSpan.x + qx * halfW * camRightS + driftS * lean;
  let deltaU = inst.posSpan.y + qx * halfW * camRightU + driftU * lean;
  let zM = inst.posSpan.z + qv * heightM;

  let camZ = u.params.x;
  let ringR = u.params.y;
  let camRel = cylinderCamRelPos(deltaS, deltaU, zM, camZ, ringR);

  let rayLen = max(1e-4, length(camRel));
  let viewRay = camRel / rayLen;

  let rise = t * 0.42;
  let phaseTau = inst.attrib.y * 6.2831853;
  let seedTau = inst.attrib.w * 6.2831853;

  let skyLight = clamp(u.skyAtm.x, 0.08, 1.25);
  let coldTint = clamp(u.skyAtm.z, 0.0, 1.0);
  let sunZ = u.sunDirVis.z;
  let sunVis = clamp(u.sunDirVis.w, 0.0, 1.0);
  let lowSunWeight =
    smoothstep(-0.08, 0.18, sunZ) * (1.0 - smoothstep(0.28, 0.78, sunZ));
  let duskMist = vec3<f32>(0.14, 0.22, 0.30);
  let dayMist = mix(vec3<f32>(0.54, 0.70, 0.80), vec3<f32>(0.58, 0.78, 0.88), coldTint);
  let mistBaseScaled =
    mix(duskMist, dayMist, clamp(skyLight, 0.0, 1.0)) * ((0.68 + 0.32 * inst.attrib.z) * 0.52);
  let backlitColScaled =
    mix(vec3<f32>(0.78, 0.88, 0.94), vec3<f32>(0.92, 0.84, 0.74), lowSunWeight)
    * (sunVis * (0.35 + 0.65 * lowSunWeight) * 0.46 * 0.52);

  var out: VsOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvFade = ssvec4(
    ssf16(qx),
    ssf16(qv),
    ssf16(envPreScale),
    ssf16(inst.shape.w),
  );
  out.phases = vec4<f32>(
    ssWrapTau(phaseTau - rise * 1.15),
    ssWrapTau(seedTau - rise * 1.85),
    ssWrapTau(phaseTau - rise * 0.9),
    ssWrapTau(seedTau - rise * 1.1),
  );
  out.mistInfo = ssvec3(ssf16(mistBaseScaled.x), ssf16(mistBaseScaled.y), ssf16(mistBaseScaled.z));
  out.glowInfo = ssvec3(ssf16(backlitColScaled.x), ssf16(backlitColScaled.y), ssf16(backlitColScaled.z));
  out.puffPhases = vec2<f32>(ssWrapTau(phaseTau - rise * 1.4), ssWrapTau(seedTau + rise * 1.9));
  out.viewRay = ssvec3(ssf16(viewRay.x), ssf16(viewRay.y), ssf16(viewRay.z));
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let uCoord = f32(in.uvFade.x);
  let vCoord = f32(in.uvFade.y);
  let envPreScale = f32(in.uvFade.z);

  // Soft water-surface contact rise & feathery upper/side dissipation BEFORE any trig calls.
  let baseRise = smoothstep(0.0, 0.12, vCoord);
  let topFade = 1.0 - smoothstep(0.38, 1.0, vCoord);
  let edgeFade = 1.0 - smoothstep(0.45, 1.0, abs(uCoord));
  let envScale = baseRise * topFade * edgeFade * envPreScale;
  if (envScale <= 0.002) {
    return vec4<f32>(0.0);
  }

  let u16 = ssf16(uCoord);
  let v16 = ssf16(vCoord);
  let cf16 = ssf16(in.uvFade.w);

  // Curling S-wave sway with VS-wrapped small angles (exact 0 motion when animTimeS == 0).
  let sway =
    ssf16(0.22) * sin(v16 * ssf16(4.8) * cf16 + ssf16(in.phases.x)) +
    ssf16(0.11) * sin(v16 * ssf16(9.6) * cf16 + ssf16(in.phases.y));
  let uBent16 = u16 - sway * (ssf16(0.22) + ssf16(0.78) * v16);

  // Two braided curling steam tendrils rising from the cold fjord water surface.
  let cA = ssf16(-0.26) + ssf16(0.18) * sin(v16 * ssf16(3.8) + ssf16(in.phases.z));
  let cB = ssf16(0.24) + ssf16(0.16) * cos(v16 * ssf16(4.4) + ssf16(in.phases.w));
  let wA = ssf16(0.24) + ssf16(0.18) * v16;
  let wB = ssf16(0.22) + ssf16(0.20) * v16;
  let dA = abs(uBent16 - cA) / wA;
  let dB = abs(uBent16 - cB) / wB;
  let strandA = ssf16(1.0) - smoothstep(ssf16(0.15), ssf16(1.15), dA);
  let strandB = ssf16(1.0) - smoothstep(ssf16(0.18), ssf16(1.18), dB);

  // Low-lying continuous evaporation sheet hugging the water surface (v < 0.48).
  var baseSheet = ssf16(0.0);
  if (v16 < ssf16(0.48)) {
    baseSheet =
      (ssf16(1.0) - smoothstep(ssf16(0.08), ssf16(0.48), v16)) *
      (ssf16(1.0) - smoothstep(ssf16(0.32), ssf16(0.96), abs(uBent16)));
  }

  let filament = max(max(strandA, strandB * ssf16(0.88)), baseSheet * ssf16(0.75));
  if (f32(filament) * envScale <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Convective turbulent puffs breaking tendrils into delicate curling wisps.
  let puff1 = ssf16(0.5) + ssf16(0.5) * sin((uBent16 * ssf16(4.2) + v16 * ssf16(6.5) * cf16) + ssf16(in.puffPhases.x));
  let puff2 = ssf16(0.5) + ssf16(0.5) * cos((uBent16 * ssf16(6.8) - v16 * ssf16(9.2) * cf16) + ssf16(in.puffPhases.y));
  let eddy = ssf16(0.48) + ssf16(0.52) * (ssf16(0.62) * puff1 + ssf16(0.38) * puff2);

  let alpha = clamp(f32(filament * eddy) * envScale, 0.0, 0.48);
  if (alpha <= 0.002) {
    return vec4<f32>(0.0);
  }

  let sunDir = ssvec3(u.sunDirVis.xyz);
  let viewRay = normalize(in.viewRay);

  // Algebraic forward-scatter phase (zero power calls: fwd^4 = (fwd^2)^2).
  let fwd = clamp(dot(viewRay, sunDir), ssf16(0.0), ssf16(1.0));
  let fwd2 = fwd * fwd;
  let fwd4 = fwd2 * fwd2;
  let rimHeight = smoothstep(ssf16(0.16), ssf16(0.85), v16);
  let backlitScalar =
    (ssf16(0.28) * fwd2 + ssf16(0.72) * fwd4) * (ssf16(0.45) + ssf16(0.55) * rimHeight);

  // Subtle vertical brightening at wispy curl tops while keeping water-hugging base cool & calm.
  let heightLift = ssf16(0.86) + ssf16(0.24) * v16;
  let rawRgb = in.mistInfo * heightLift + in.glowInfo * backlitScalar;
  let rgb = min(rawRgb, ssvec3(ssf16(u.camBasis.w)));

  // Premultiplied alpha output for `one` / `one-minus-src-alpha` compositing.
  let premul = rgb * ssf16(alpha);
  return vec4<f32>(vec3<f32>(premul), alpha);
}
