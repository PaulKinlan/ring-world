// Procedural Shoreline Breaking Surf & Sunlit Sea-Spray Mist shader (`?flags=coastal-surf`, order 284).
// Prepended with FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, and f16/f32 type aliases in pass.ts.
// Pure algebraic foam & spray waves, hue-preserving HDR cap, zero screen-space derivatives, hardware reversed-Z depth test.

const CS_TWO_PI: f32 = 6.283185307179586;
const CS_HDR_CAP: f32 = 2.4;

fn csClampHdr(rgb: vec3<f32>, cap: f32) -> csvec3 {
  // Pre-cast clamp to [0, 64] guarantees finite f16 arithmetic even under extreme radiance.
  let finite = clamp(max(rgb, vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(64.0));
  let limit = clamp(cap, 0.25, CS_HDR_CAP);
  let peak = max(finite.x, max(finite.y, finite.z));
  let scaled = select(finite, finite * (limit / max(peak, 1e-5)), peak > limit);
  return csvec3(csf16(scaled.x), csf16(scaled.y), csf16(scaled.z));
}

struct CoastalSurfUniforms {
  // x: instanceCount, y: timeS (0 when reducedMotion), z: reducedMotion (0 or 1), w: airDensity
  info: vec4<f32>,
  // x: sunVisible, y: skyLight, z: sunDirZ, w: altFade
  lighting: vec4<f32>,
  // xyz: sun/star tint RGB, w: maxFoamLuma
  sunTint: vec4<f32>,
};

struct CoastalSurfInstance {
  // xyz: camera-relative waterline anchor (relS, relU, relH), w: tangent half-length (m)
  posAndLen: vec4<f32>,
  // xy: onshore unit vector (from water toward beach), z: swath width (m), w: phaseSeed [0, 1)
  dirAndWidth: vec4<f32>,
  // x: sprayHeightM, y: slopeIntensity, z: kind (0=breaking surf, 1=sunlit sea-spray), w: distFade
  shapeAndFade: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cs: CoastalSurfUniforms;
@group(0) @binding(2) var<storage, read> items: array<CoastalSurfInstance>;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: csvec2,
  @location(1) litColor: csvec3,
  @location(2) @interpolate(flat, either) params: csvec4, // x: phase, y: intensity, z: kind, w: alphaScale
};

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = csvec2(csf16(0.0), csf16(0.0));
  out.litColor = csvec3(csf16(0.0), csf16(0.0), csf16(0.0));
  out.params = csvec4(csf16(0.0), csf16(0.0), csf16(0.0), csf16(0.0));

  let activeCount = u32(max(cs.info.x, 0.0) + 0.5);
  if (iid >= activeCount) {
    return out;
  }

  let item = items[iid];
  let anchorRel = item.posAndLen.xyz;
  let halfLen = max(item.posAndLen.w, 8.0);
  let shoreDir = item.dirAndWidth.xy;
  let swathW = max(item.dirAndWidth.z, 6.0);
  let phaseSeed = item.dirAndWidth.w;
  let sprayH = max(item.shapeAndFade.x, 2.5);
  let intensity = clamp(item.shapeAndFade.y, 0.2, 1.5);
  let kind = item.shapeAndFade.z;
  let distFade = clamp(item.shapeAndFade.w, 0.0, 1.0);
  if (distFade <= 0.005) {
    return out;
  }

  let tangent = vec2<f32>(-shoreDir.y, shoreDir.x);
  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);
  let vCoord = select(0.0, 1.0, (vid & 2u) != 0u);

  let isSpray = kind >= 0.5;
  var xy = anchorRel.xy;
  var worldH = 0.14;
  if (!isSpray) {
    // Breaking surf ribbon: spans seaward (-0.65 * swathW) across waterline to onshore (+0.35 * swathW).
    let crossOffset = (vCoord - 0.65) * swathW;
    let shoreLift = smoothstep(0.5, 1.0, vCoord) * 0.22;
    xy = anchorRel.xy + tangent * (uCoord * halfLen) + shoreDir * crossOffset;
    worldH = 0.14 + shoreLift;
  } else {
    // Onshore sunlit sea-spray mist: rises vertically above breaking crest and drifts onshore.
    let driftOnshore = (vCoord * 0.55 - 0.15) * swathW;
    xy = anchorRel.xy + tangent * (uCoord * halfLen) + shoreDir * driftOnshore;
    worldH = 0.05 + vCoord * sprayH;
  }

  // Bend onto concave habitat-ring curvature.
  let curvedRel = cylinderCamRelPos(xy.x, xy.y, worldH, frame.cameraRing.z, frame.ring.x);
  let clip = frame.viewProj * vec4<f32>(curvedRel, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  // Natural lighting: sunlit golden-white foam/spray in daylight, gentle cool twilight/archlight at night.
  let sunVis = clamp(cs.lighting.x, 0.0, 1.0);
  let skyLight = clamp(cs.lighting.y, 0.0, 1.0);
  let sunElev = cs.lighting.z;
  let twilightWarm = (1.0 - smoothstep(0.04, 0.35, sunElev)) * sunVis;
  let sunRgb = cs.sunTint.rgb * mix(vec3<f32>(1.0), vec3<f32>(1.14, 0.88, 0.72), twilightWarm);
  let ambientRgb = mix(vec3<f32>(0.10, 0.14, 0.22), vec3<f32>(0.36, 0.46, 0.58), skyLight);
  let directRgb = sunRgb * (0.78 * sunVis);
  let tint = select(vec3<f32>(0.96, 0.98, 1.00), vec3<f32>(0.92, 0.96, 1.00), isSpray);
  let alphaScale = clamp(distFade * intensity * select(0.76, 0.32 * (0.45 + 0.55 * sunVis), isSpray), 0.0, 2.0);

  out.pos = clip;
  out.uv = csvec2(csf16(uCoord), csf16(vCoord));
  out.litColor = csClampHdr((ambientRgb + directRgb) * tint, cs.sunTint.w);
  out.params = csvec4(csf16(clamp(phaseSeed, 0.0, 1.0)), csf16(intensity), csf16(clamp(kind, 0.0, 1.0)), csf16(alphaScale));
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uv.x);
  let v = f32(in.uv.y);
  let u2 = u * u;
  if (u2 >= 1.0 || v <= 0.0 || v >= 1.0) {
    return vec4<f32>(0.0);
  }

  let reducedMotion = cs.info.z > 0.5;
  let timeS = select(cs.info.y, 0.0, reducedMotion);
  let phaseSeed = f32(in.params.x);
  let isSpray = f32(in.params.z) >= 0.5;
  let alphaScale = f32(in.params.w);

  // Smooth longitudinal edge taper so adjacent 48 m shoreline ribbons stitch seamlessly.
  let endFade = (1.0 - u2) * (1.0 - u2 * 0.45);
  var alpha = 0.0;

  if (!isSpray) {
    // 1. Curling shoreward whitewater wave crests + lacy foam reticulation.
    let waveWarp = 0.065 * sin(u * 3.8 + phaseSeed * CS_TWO_PI)
      + 0.035 * cos(u * 7.5 - phaseSeed * 4.3);
    let cycleA = fract(select(timeS * 0.22 + phaseSeed, 0.44 + phaseSeed * 0.35, reducedMotion));
    let cycleB = fract(cycleA + 0.5);

    // Primary breaking roller advancing from v = 0.12 -> 0.88.
    let crestPosA = 0.14 + cycleA * 0.72 + waveWarp;
    let dA = v - crestPosA;
    let sigmaA = select(0.11, 0.055, dA > 0.0); // crisp leading lip, softer trailing foam wake
    let rollerA = exp(-0.5 * (dA / sigmaA) * (dA / sigmaA)) * smoothstep(0.0, 0.18, cycleA) * (1.0 - smoothstep(0.76, 1.0, cycleA));

    // Secondary following wave crest for continuous rhythmic surf.
    let crestPosB = 0.14 + cycleB * 0.72 - waveWarp * 0.7;
    let dB = v - crestPosB;
    let sigmaB = select(0.11, 0.055, dB > 0.0);
    let rollerB = exp(-0.5 * (dB / sigmaB) * (dB / sigmaB)) * smoothstep(0.0, 0.18, cycleB) * (1.0 - smoothstep(0.76, 1.0, cycleB));

    // Lacy cellular foam breakup across the trailing swash apron.
    let lace = 0.62 + 0.24 * sin(u * 11.0 + v * 9.0 + phaseSeed * CS_TWO_PI)
      + 0.14 * cos(u * 17.0 - v * 13.0 + timeS * 0.7);
    let swashApron = smoothstep(0.25, 0.68, v) * (1.0 - smoothstep(0.72, 0.98, v)) * 0.32 * lace;

    let crossEdge = smoothstep(0.0, 0.12, v) * (1.0 - smoothstep(0.84, 1.0, v));
    let foamDensity = min(rollerA + rollerB + swashApron, 1.0) * (0.72 + 0.28 * lace);
    alpha = foamDensity * crossEdge * endFade * alphaScale;
  } else {
    // 2. Soft sunlit onshore sea-spray mist plumes rising off the surf crest.
    let riseDrift = select(timeS * 0.35, 0.0, reducedMotion);
    let puffA = 0.5 + 0.5 * sin(u * 4.6 + phaseSeed * CS_TWO_PI + v * 2.5 - riseDrift);
    let puffB = 0.5 + 0.5 * cos(u * 8.2 - v * 4.2 + phaseSeed * 5.1 + riseDrift * 0.7);
    let mist = (0.45 + 0.35 * puffA + 0.20 * puffB);
    let vertEnv = smoothstep(0.0, 0.22, v) * (1.0 - smoothstep(0.38, 1.0, v));
    alpha = mist * vertEnv * endFade * alphaScale;
  }

  if (alpha <= 0.004) {
    return vec4<f32>(0.0);
  }
  let cappedRgb = csClampHdr(vec3<f32>(in.litColor), cs.sunTint.w);
  let outAlpha = csf16(clamp(alpha, 0.0, 0.92));
  return vec4<f32>(f32(cappedRgb.x), f32(cappedRgb.y), f32(cappedRgb.z), f32(outAlpha));
}
