// Sunlit wetland & riverbank iridescent dragonfly darters (`?flags=river-dragonflies`,
// order 386 = PASS_ORDER.clouds + 76).
// Uses exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)` from `CYLINDER_MATH_WGSL`.
// Pure algebraic 4-wing cross-glint silhouette + piecewise hover-and-dart kinematics +
// metallic emerald-teal & cobalt-blue iridescent shimmer (zero exponential calls, zero
// derivatives, all smoothstep(lo < hi), premultiplied alpha WCAG-calm HDR clamp <= 0.55,
// exact 0-px reducedMotion freeze).

struct RiverDragonfliesParams {
  // x = simTimeS, y = sunVisible [0, 1], z = hdrCap (0.55), w = daylight [0, 1]
  anim: vec4<f32>,
  // xyz = sunDirLocal (unit), w = goldenHourFactor [0, 1]
  sunDir: vec4<f32>,
  // xyz = starColorRGB, w = unused
  starRgb: vec4<f32>,
};

struct RiverDragonflyInstance {
  // x = dsM, y = duM, z = hoverHM, w = dartSpanM
  posSpan: vec4<f32>,
  // x = dartDirS, y = dartDirU, z = wingspanM, w = phase
  dirWing: vec4<f32>,
  // x = dartFreqHz, y = paletteMix [0, 1], z = distFade [0, 1], w = unused
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: RiverDragonfliesParams;
@group(0) @binding(2) var<storage, read> instances: array<RiverDragonflyInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x = localX in [-1, 1], y = localY in [-1, 1], z = wingShimmer [0, 1], w = paletteMix [0, 1]
  @location(0) wingCoord: rdvec4,
  // x = distFade [0, 1], y = sunCatch [0, 1], z = dartEnergy [0, 1], w = unused
  @location(1) lightInfo: rdvec4,
};

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = instances[iid];

  var corner = vec2<f32>(0.0, 0.0);
  switch (vid) {
    case 0u: { corner = vec2<f32>(-1.0, -1.0); }
    case 1u: { corner = vec2<f32>( 1.0, -1.0); }
    case 2u: { corner = vec2<f32>( 1.0,  1.0); }
    case 3u: { corner = vec2<f32>(-1.0, -1.0); }
    case 4u: { corner = vec2<f32>( 1.0,  1.0); }
    default: { corner = vec2<f32>(-1.0,  1.0); }
  }

  let ds0 = inst.posSpan.x;
  let du0 = inst.posSpan.y;
  let hoverH = inst.posSpan.z;
  let dartSpan = inst.posSpan.w;

  let dir2 = vec2<f32>(inst.dirWing.x, inst.dirWing.y);
  let perp2 = vec2<f32>(-dir2.y, dir2.x);
  let wingspan = inst.dirWing.z;
  let phase = inst.dirWing.w;

  let dartFreq = inst.style.x;
  let paletteMix = inst.style.y;
  let distFade = inst.style.z;
  if (distFade <= 0.005) {
    out.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.wingCoord = rdvec4(rdf16(0.0));
    out.lightInfo = rdvec4(rdf16(0.0));
    return out;
  }

  let simT = params.anim.x;
  let pRad = phase * 6.2831853;

  // Piecewise hover-and-dart cycle:
  // [0.00, 0.56): poised hover at A
  // [0.56, 0.70): sharp forward dart A -> B
  // [0.70, 0.88): poised hover at B
  // [0.88, 1.00): sharp return dart B -> A
  let cyc = fract(simT * dartFreq + phase);
  let dartOut = smoothstep(0.56, 0.70, cyc);
  let dartBack = smoothstep(0.88, 1.00, cyc);
  let alongFrac = dartOut - dartBack; // 0 at A, 1 at B
  let dartEnergy = clamp(
    smoothstep(0.54, 0.63, cyc) * (1.0 - smoothstep(0.64, 0.73, cyc))
      + smoothstep(0.86, 0.94, cyc) * (1.0 - smoothstep(0.95, 1.00, cyc)),
    0.0,
    1.0,
  );

  // Subtle lateral zig and tiny poised hover tremor
  let lateralShift = sin(cyc * 6.2831853) * dartSpan * 0.16;
  let poiseJitter = 0.04 * sin(simT * 4.2 + pRad * 2.0);
  let off2 = dir2 * ((alongFrac - 0.5) * dartSpan) + perp2 * (lateralShift + poiseJitter);
  let bobZ = 0.12 * sin(simT * 2.4 + pRad) + 0.14 * dartEnergy;

  let bugCamRel = cylinderCamRelPos(
    ds0 + off2.x,
    du0 + off2.y,
    hoverH + bobZ,
    frame.cameraRing.z,
    frame.ring.x,
  );

  // Camera-facing billboard with slight directional tilt during sharp darts
  let distCam = max(0.5, length(bugCamRel));
  let toCam = -bugCamRel / distCam;
  let upWorld = vec3<f32>(0.0, 0.0, 1.0);
  let rawRight = cross(upWorld, toCam);
  let rightLen = max(1e-4, length(rawRight));
  let camRight = rawRight / rightLen;
  let camUp = normalize(cross(toCam, camRight));

  let dartTilt = (dartOut - dartBack - 0.5) * 0.42 + 0.16 * sin(pRad * 3.0);
  let cosR = cos(dartTilt);
  let sinR = sin(dartTilt);
  let tiltRight = camRight * cosR + camUp * sinR;
  let tiltUp = camUp * cosR - camRight * sinR;

  let distScale = 1.0 + smoothstep(10.0, 72.0, distCam) * 1.45;
  let halfW = wingspan * 0.54 * distScale;
  let halfH = wingspan * 0.52 * distScale;

  let localPos =
    bugCamRel
    + tiltRight * (corner.x * halfW)
    + tiltUp * (corner.y * halfH);

  out.clipPos = frame.viewProj * vec4<f32>(localPos, 1.0);

  // Rapid high-frequency 4-wing iridescent shimmer glint
  let wingShimmer = 0.5 + 0.5 * sin(simT * 26.0 + pRad * 11.0);
  let sunD = params.sunDir.xyz;
  let sunCatch = clamp(0.45 + 0.55 * dot(tiltUp, sunD), 0.0, 1.0) * params.anim.y;

  out.wingCoord = rdvec4(rdf16(corner.x), rdf16(corner.y), rdf16(wingShimmer), rdf16(paletteMix));
  out.lightInfo = rdvec4(rdf16(distFade), rdf16(sunCatch), rdf16(dartEnergy), rdf16(0.0));
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let x = f32(in.wingCoord.x);
  let y = f32(in.wingCoord.y);
  let wingShimmer = f32(in.wingCoord.z);
  let paletteMix = f32(in.wingCoord.w);

  let distFade = f32(in.lightInfo.x);
  let sunCatch = f32(in.lightInfo.y);
  let dartEnergy = f32(in.lightInfo.z);

  let hdrCap = params.anim.z;
  let daylight = params.anim.w;
  let goldenFactor = params.sunDir.w;

  if (distFade <= 0.005) {
    discard;
  }

  let ax = abs(x);

  // 1. Slender iridescent needle abdomen, thorax & compound-eye head bulb along x = 0 (bounded gating)
  var bodyMask = 0.0;
  if (ax < 0.121 && y > -0.92 && y < 0.62) {
    let tailTaper = 0.055 + 0.035 * smoothstep(-0.20, 0.35, y);
    bodyMask = (1.0 - smoothstep(tailTaper * 0.55, tailTaper + 0.03, ax))
      * smoothstep(-0.92, -0.78, y)
      * (1.0 - smoothstep(0.48, 0.62, y));
  }
  var headMask = 0.0;
  if (ax < 0.130 && y > 0.41 && y < 0.63) {
    let headDist = length(vec2<f32>(ax * 1.1, (y - 0.52) * 1.35));
    headMask = 1.0 - smoothstep(0.07, 0.14, headDist);
  }
  let solidBody = clamp(max(bodyMask, headMask), 0.0, 1.0);

  // 2. Iconic 4-wing outstretched cross-glint silhouette (gated strictly to tilted fore/hind wing bands)
  var foreMask = 0.0;
  if (ax > 0.05 && ax < 0.99 && y > 0.10 && y < 0.52) {
    let foreY = 0.24 + ax * 0.14;
    let dFore = abs(y - foreY);
    if (dFore < 0.135) {
      let foreHalfChord = 0.095 * smoothstep(0.02, 0.22, ax) * (1.0 - smoothstep(0.68, 0.99, ax));
      foreMask = (1.0 - smoothstep(foreHalfChord * 0.45, foreHalfChord + 0.04, dFore))
        * smoothstep(0.05, 0.14, ax)
        * (1.0 - smoothstep(0.88, 0.99, ax));
    }
  }

  var hindMask = 0.0;
  if (ax > 0.05 && ax < 0.94 && y > -0.26 && y < 0.20) {
    let hindY = 0.04 - ax * 0.16;
    let dHind = abs(y - hindY);
    if (dHind < 0.145) {
      let hindHalfChord = 0.105 * smoothstep(0.02, 0.20, ax) * (1.0 - smoothstep(0.62, 0.94, ax));
      hindMask = (1.0 - smoothstep(hindHalfChord * 0.45, hindHalfChord + 0.04, dHind))
        * smoothstep(0.05, 0.14, ax)
        * (1.0 - smoothstep(0.82, 0.94, ax));
    }
  }

  let wingMask = clamp(max(foreMask, hindMask), 0.0, 1.0);
  let wingAlpha = wingMask * (0.44 + 0.36 * wingShimmer + 0.12 * sunCatch);
  let alpha = clamp(max(solidBody * 0.94, wingAlpha) * distFade * (0.78 + 0.18 * daylight), 0.0, 0.94);
  if (alpha <= 0.015) {
    discard;
  }

  // Narrow iridescent body & gossamer wing coloration to rdf16 / rdvec3
  let sc16 = rdf16(sunCatch);
  let ws16 = rdf16(wingShimmer);
  let emeraldCol = rdvec3(rdf16(0.08), rdf16(0.86), rdf16(0.62));
  let cobaltCol = rdvec3(rdf16(0.12), rdf16(0.56), rdf16(0.98));
  let metallicBody = mix(emeraldCol, cobaltCol, rdf16(paletteMix)) * (rdf16(0.58) + rdf16(0.52) * sc16);

  let sunTint = mix(
    rdvec3(rdf16(0.92), rdf16(0.98), rdf16(1.0)),
    rdvec3(rdf16(1.0), rdf16(0.88), rdf16(0.66)),
    rdf16(goldenFactor),
  ) * rdvec3(params.starRgb.xyz);
  let wingCol = mix(rdvec3(rdf16(0.55), rdf16(0.84), rdf16(0.94)), sunTint, rdf16(0.45) + rdf16(0.45) * ws16)
    * (rdf16(0.65) + rdf16(0.45) * sc16 + rdf16(0.18) * rdf16(dartEnergy));

  let rawRgb = mix(wingCol, metallicBody, rdf16(solidBody)) * rdf16(0.45 + 0.55 * daylight);
  let clampedRgb = min(rawRgb, rdvec3(rdf16(hdrCap)));

  // Premultiplied alpha output
  let premul = clampedRgb * rdf16(alpha);
  return vec4<f32>(vec3<f32>(premul), alpha);
}
