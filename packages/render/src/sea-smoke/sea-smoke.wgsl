// Arctic fjord evaporation sea-smoke steam tendrils shader (`?flags=sea-smoke`).
// Single instanced vertical curling ribbon draw (`draw(6, visible)`), exact `cylinderCamRelPos`,
// algebraic braided curling tendrils + low-sun backlit silver-cyan scatter (zero `discard;` so
// Metal TBDR Early-Z stays active via premultiplied zero output, zero power calls, zero
// screen-space derivatives, strict `smoothstep(lo < hi)` ordering), hue-preserving NaN/+Inf-safe
// f32 WCAG-calm `<= 0.30` HDR cap, and exact `0`-px `reducedMotion` freeze when `animTimeS == 0`.

const SS_HDR_CAP: f32 = 0.30;

fn clampSeaSmokeHdr(rgbIn: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(SS_HDR_CAP, clamp(capIn, 0.05, 4.0), capIn > 0.0 && capIn < 1e9);
  let r = select(0.0, max(0.0, rgbIn.x), rgbIn.x >= 0.0 && rgbIn.x < 1e9);
  let g = select(0.0, max(0.0, rgbIn.y), rgbIn.y >= 0.0 && rgbIn.y < 1e9);
  let b = select(0.0, max(0.0, rgbIn.z), rgbIn.z >= 0.0 && rgbIn.z < 1e9);
  let safe = vec3<f32>(r, g, b);
  let peak = max(safe.x, max(safe.y, safe.z));
  if (peak > cap) {
    return safe * (cap / peak);
  }
  return safe;
}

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
  // (u in [-1, 1], v in [0, 1], distFade, curlFreq)
  @location(0) uvFade: ssvec4,
  // (intensity, phase01, depthWeight, seed01)
  @location(1) attrib: ssvec4,
  // normalized camera-to-vertex ray for algebraic forward-scatter backlighting
  @location(2) viewRay: ssvec3,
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

  let horizDist = length(vec2<f32>(inst.posSpan.x, inst.posSpan.y));
  let farFadeM = max(120.0, u.params.z);
  let nearFade = smoothstep(3.5, 16.0, horizDist);
  let farFade = 1.0 - smoothstep(farFadeM * 0.62, farFadeM, horizDist);
  let distFade = clamp(nearFade * farFade * u.skyAtm.w, 0.0, 1.0);

  let rayLen = max(1e-4, length(camRel));
  let viewRay = camRel / rayLen;

  var out: VsOut;
  if (distFade <= 0.002) {
    out.pos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.uvFade = ssvec4(ssf16(0.0), ssf16(0.0), ssf16(0.0), ssf16(1.0));
    out.attrib = ssvec4(ssf16(0.0), ssf16(0.0), ssf16(0.0), ssf16(0.0));
    out.viewRay = ssvec3(ssf16(0.0), ssf16(0.0), ssf16(1.0));
    return out;
  }

  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvFade = ssvec4(
    ssf16(qx),
    ssf16(qv),
    ssf16(distFade),
    ssf16(clamp(inst.shape.w, 0.2, 4.0)),
  );
  out.attrib = ssvec4(
    ssf16(clamp(inst.attrib.x, 0.0, 2.0)),
    ssf16(clamp(inst.attrib.y, 0.0, 1.0)),
    ssf16(clamp(inst.attrib.z, 0.0, 1.0)),
    ssf16(clamp(inst.attrib.w, 0.0, 1.0)),
  );
  out.viewRay = ssvec3(ssf16(viewRay.x), ssf16(viewRay.y), ssf16(viewRay.z));
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let uCoord = f32(in.uvFade.x);
  let vCoord = f32(in.uvFade.y);
  let distFade = f32(in.uvFade.z);
  let curlFreq = f32(in.uvFade.w);

  let intensity = f32(in.attrib.x);
  let phaseTau = f32(in.attrib.y) * 6.2831853;
  let depthWeight = f32(in.attrib.z);
  let seedTau = f32(in.attrib.w) * 6.2831853;

  let t = u.camBasis.z;
  let hdrCap = u.camBasis.w;

  // Rising vertical advection + curling S-wave sway (strictly 0 motion when t == 0).
  let rise = t * 0.42;
  let sway =
    0.22 * sin(vCoord * 4.8 * curlFreq + phaseTau - rise * 1.15) +
    0.11 * sin(vCoord * 9.6 * curlFreq + seedTau - rise * 1.85);
  let uBent = uCoord - sway * (0.22 + 0.78 * vCoord);

  // Two braided curling steam tendrils rising from the cold fjord water surface.
  let cA = -0.26 + 0.18 * sin(vCoord * 3.8 + phaseTau - rise * 0.9);
  let cB =  0.24 + 0.16 * cos(vCoord * 4.4 + seedTau - rise * 1.1);
  let wA = 0.24 + 0.18 * vCoord;
  let wB = 0.22 + 0.20 * vCoord;
  let dA = abs(uBent - cA) / wA;
  let dB = abs(uBent - cB) / wB;
  let strandA = 1.0 - smoothstep(0.15, 1.15, dA);
  let strandB = 1.0 - smoothstep(0.18, 1.18, dB);

  // Low-lying continuous evaporation sheet hugging the water surface (`v < 0.35`).
  let baseSheet = (1.0 - smoothstep(0.08, 0.48, vCoord)) * (1.0 - smoothstep(0.32, 0.96, abs(uBent)));

  // Convective turbulent puffs breaking tendrils into delicate curling wisps.
  let puff1 = 0.5 + 0.5 * sin((uBent * 4.2 + vCoord * 6.5 * curlFreq) - rise * 1.4 + phaseTau);
  let puff2 = 0.5 + 0.5 * cos((uBent * 6.8 - vCoord * 9.2 * curlFreq) + rise * 1.9 + seedTau);
  let eddy = 0.48 + 0.52 * (0.62 * puff1 + 0.38 * puff2);

  // Soft water-surface contact rise & feathery upper dissipation.
  let baseRise = smoothstep(0.0, 0.12, vCoord);
  let topFade = 1.0 - smoothstep(0.38, 1.0, vCoord);
  let edgeFade = 1.0 - smoothstep(0.45, 1.0, abs(uCoord));

  let filament = max(max(strandA, strandB * 0.88), baseSheet * 0.75);
  let densityShape = filament * eddy * baseRise * topFade * edgeFade;

  let atmFactor = clamp(u.skyAtm.y, 0.15, 1.6);
  let polarBoost = mix(0.82, 1.08, u.params.w);
  let alpha = clamp(densityShape * intensity * distFade * atmFactor * polarBoost * 0.52, 0.0, 0.48);

  if alpha <= 0.002 {
    return vec4<f32>(0.0);
  }

  // Silver-cyan Arctic sea-smoke palette modulated by sky light & low-sun backlit forward scatter.
  let skyLight = clamp(u.skyAtm.x, 0.08, 1.25);
  let coldTint = clamp(u.skyAtm.z, 0.0, 1.0);
  let sunDir = u.sunDirVis.xyz;
  let sunVis = clamp(u.sunDirVis.w, 0.0, 1.0);
  let rawRay = vec3<f32>(f32(in.viewRay.x), f32(in.viewRay.y), f32(in.viewRay.z));
  let viewRay = rawRay / max(1e-4, length(rawRay));

  // Algebraic forward-scatter phase (zero power calls: fwd^4 = (fwd^2)^2).
  let fwd = clamp(dot(viewRay, sunDir), 0.0, 1.0);
  let fwd2 = fwd * fwd;
  let fwd4 = fwd2 * fwd2;
  let lowSunWeight =
    smoothstep(-0.08, 0.18, sunDir.z) * (1.0 - smoothstep(0.28, 0.78, sunDir.z));
  let rimHeight = smoothstep(0.16, 0.85, vCoord);
  let backlit = sunVis * (0.35 + 0.65 * lowSunWeight) * (0.28 * fwd2 + 0.72 * fwd4) * (0.45 + 0.55 * rimHeight);

  let duskMist = vec3<f32>(0.14, 0.22, 0.30);
  let dayMist = mix(vec3<f32>(0.54, 0.70, 0.80), vec3<f32>(0.58, 0.78, 0.88), coldTint);
  let mistBase = mix(duskMist, dayMist, clamp(skyLight, 0.0, 1.0)) * (0.68 + 0.32 * depthWeight);
  let backlitGlow = mix(vec3<f32>(0.78, 0.88, 0.94), vec3<f32>(0.92, 0.84, 0.74), lowSunWeight) * backlit * 0.46;

  // Subtle vertical brightening at wispy curl tops while keeping water-hugging base cool & calm.
  let heightLift = 0.86 + 0.24 * vCoord;
  let rawRgb = (mistBase * heightLift + backlitGlow) * 0.52;
  let rgb = clampSeaSmokeHdr(rawRgb, hdrCap);

  // Premultiplied alpha output for `one` / `one-minus-src-alpha` compositing.
  return vec4<f32>(rgb * alpha, alpha);
}
