// Nocturnal bioluminescent shoreline & shallow-reef phosphorescence (`?flags=sea-phosphor`,
// order 309 = PASS_ORDER.atmosphere + 9).
// Uses `cylinderCamRelPos` from `CYLINDER_MATH_WGSL` so coastal surf ribbons and shallow-reef
// blooms curve seamlessly along the ring/cylinder water surface. Pure algebraic wave-pulse
// shimmer: zero `discard;` (Metal TBDR Early-Z preserved under additive blend via zero output),
// zero exponential exponentiation calls, zero derivatives, all smoothstep(lo < hi), hue-preserving
// NaN/+Inf-safe WCAG-calm HDR clamp (<= 0.42), and exact 0-px reduced-motion freeze.

const SP_HDR_CAP: f32 = 0.42;

fn clampSeaPhosphorHdr(rgbIn: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(SP_HDR_CAP, clamp(capIn, 0.05, 4.0), capIn > 0.0 && capIn < 1e9);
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

struct SeaPhosphorParams {
  // x = simTimeS (wrapped [0, 8192)), y = nightGain [0, 1], z = reducedMotion (0 or 1), w = hdrCap (0.42)
  anim: vec4<f32>,
  // x = archlightBoost [0, 0.25], y = ambientStarWarmth, z = unused, w = unused
  env: vec4<f32>,
};

struct SeaPhosphorInstance {
  // x = dsM, y = duM, z = hM, w = lengthM
  posLen: vec4<f32>,
  // x = tangS, y = tangU, z = widthM, w = phase
  orient: vec4<f32>,
  // x = kind (0 = surf ribbon, 1 = reef bloom), y = hueTint, z = shelfWeight, w = distFade
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: SeaPhosphorParams;
@group(0) @binding(2) var<storage, read> instances: array<SeaPhosphorInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // xy = quad uv in [-1, 1], z = phase, w = kind
  @location(0) uvPhaseKind: spvec4,
  // x = hueTint, y = combinedGain, z = lengthM / 32, w = widthM / 16
  @location(1) glowInfo: spvec4,
};

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = instances[iid];

  // Two-triangle horizontal coastal quad in [-1, 1] x [-1, 1]
  var corner = vec2<f32>(0.0, 0.0);
  switch (vid) {
    case 0u: { corner = vec2<f32>(-1.0, -1.0); }
    case 1u: { corner = vec2<f32>( 1.0, -1.0); }
    case 2u: { corner = vec2<f32>( 1.0,  1.0); }
    case 3u: { corner = vec2<f32>(-1.0, -1.0); }
    case 4u: { corner = vec2<f32>( 1.0,  1.0); }
    default: { corner = vec2<f32>(-1.0,  1.0); }
  }

  let ds0 = inst.posLen.x;
  let du0 = inst.posLen.y;
  let h0 = inst.posLen.z;
  let halfLen = inst.posLen.w * 0.5;
  let halfWid = inst.orient.z * 0.5;

  let tangS = inst.orient.x;
  let tangU = inst.orient.y;
  // Cross-shore normal perpendicular to shoreline tangent
  let normS = -tangU;
  let normU = tangS;

  let simT = params.anim.x;
  let phase = inst.orient.w;
  let kind = inst.style.x;

  // Gentle shoreward wave surge oscillation (exact frozen offset when reducedMotion fixes simT)
  let surgePhase = simT * 0.65 + phase * 6.2831853;
  let surgeAmp = select(1.45, 0.55, kind > 0.5);
  let surgeOffset = sin(surgePhase) * surgeAmp;

  let localAlong = corner.x * halfLen;
  let localAcross = corner.y * halfWid + surgeOffset;

  let ds = ds0 + tangS * localAlong + normS * localAcross;
  let du = du0 + tangU * localAlong + normU * localAcross;

  let camRel = cylinderCamRelPos(ds, du, h0, frame.cameraRing.z, frame.ring.x);
  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);

  let gain = clamp(params.anim.y * inst.style.z * inst.style.w, 0.0, 2.0);
  if (gain <= 0.002) {
    out.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.uvPhaseKind = spvec4(spf16(0.0), spf16(0.0), spf16(0.0), spf16(0.0));
    out.glowInfo = spvec4(spf16(0.0), spf16(0.0), spf16(0.0), spf16(0.0));
    return out;
  }

  out.uvPhaseKind = spvec4(
    spf16(corner.x),
    spf16(corner.y),
    spf16(clamp(phase, 0.0, 1.0)),
    spf16(clamp(kind, 0.0, 1.0)),
  );
  out.glowInfo = spvec4(
    spf16(clamp(inst.style.y, 0.0, 1.0)),
    spf16(gain),
    spf16(clamp(inst.posLen.w * 0.03125, 0.0, 16.0)),
    spf16(clamp(inst.orient.z * 0.0625, 0.0, 16.0)),
  );
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(f32(in.uvPhaseKind.x), f32(in.uvPhaseKind.y));
  let phase = f32(in.uvPhaseKind.z);
  let kind = f32(in.uvPhaseKind.w);
  let hueTint = clamp(f32(in.glowInfo.x), 0.0, 1.0);
  let baseGain = clamp(f32(in.glowInfo.y), 0.0, 2.0);

  let simT = params.anim.x;
  let hdrCap = params.anim.w;
  let archBoost = clamp(params.env.x, 0.0, 0.5);

  let r2 = dot(uv, uv);
  if (r2 >= 1.0 || baseGain <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Soft elliptical outer envelope (exact 0 at quad edge, no hard corners)
  let edgeFade = smoothstep(0.0, 0.55, 1.0 - r2);
  let edgeSoft = edgeFade * edgeFade;

  let pRad = phase * 6.2831853;
  var pattern = 0.0;
  var crestSpark = 0.0;

  if (kind < 0.5) {
    // Kind 0: Shoreline surf-line dinoflagellate wave-crest ribbon
    // Undulating sinuous wave spine along uv.x with twin surging ripple crests
    let spine = 0.24 * sin(uv.x * 4.4 + simT * 1.15 + pRad)
      + 0.11 * cos(uv.x * 8.1 - simT * 0.85 + pRad * 1.7);
    let distSpine = abs(uv.y - spine);
    let primaryBand = 1.0 - smoothstep(0.05, 0.42, distSpine);
    let trailingLine = 1.0 - smoothstep(0.06, 0.34, abs(uv.y - spine + 0.30));

    // Algebraic shimmer pulse along breaking foam crest
    let shimmer = 0.5 + 0.5 * sin(uv.x * 9.5 - simT * 2.1 + pRad * 2.3);
    let shimmer2 = shimmer * shimmer;
    let pulse = 0.72 + 0.28 * sin(simT * 1.05 + pRad);

    let alongTaper = 1.0 - smoothstep(0.55, 0.98, abs(uv.x));
    pattern = (primaryBand * (0.78 + 0.42 * shimmer2) + trailingLine * 0.42) * alongTaper * pulse;
    crestSpark = primaryBand * primaryBand * shimmer2 * alongTaper;
  } else {
    // Kind 1: Shallow-reef submerged tidal phosphorescence bloom
    let swellA = 0.5 + 0.5 * sin(uv.x * 3.6 + uv.y * 2.9 + simT * 0.72 + pRad);
    let swellB = 0.5 + 0.5 * cos(uv.x * 5.2 - uv.y * 4.3 - simT * 0.58 + pRad * 1.4);
    let organic = 0.42 + 0.58 * (swellA * swellB);
    let breathe = 0.76 + 0.24 * sin(simT * 0.68 + pRad * 1.9);
    let core = 1.0 - smoothstep(0.05, 0.92, r2);
    pattern = core * organic * breathe * 0.82;
    crestSpark = core * core * swellA * swellB * 0.45;
  }

  let intensity = pattern * edgeSoft * baseGain * (1.0 + archBoost);
  if (intensity <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Bioluminescent dinoflagellate palette: electric cyan-blue (#16d4ff) <-> marine teal (#20ebcf)
  // Strictly cool bioluminescent emission (B > R and G > R).
  let cyanBlue = vec3<f32>(0.08, 0.76, 1.00);
  let aquaTeal = vec3<f32>(0.10, 0.94, 0.84);
  let surfTint = mix(cyanBlue, aquaTeal, hueTint * 0.65 + kind * 0.35);
  let crestWhite = vec3<f32>(0.38, 0.95, 1.00);

  let rawColor = mix(surfTint, crestWhite, clamp(crestSpark * 0.55, 0.0, 0.55)) * intensity;
  // Hue-preserving NaN/+Inf-safe WCAG-calm HDR clamp (<= 0.42 peak) so shorelines glow cleanly without hue shift.
  let calmRgb = clampSeaPhosphorHdr(rawColor, hdrCap);
  return vec4<f32>(calmRgb, 1.0);
}
