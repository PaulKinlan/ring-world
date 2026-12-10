// Tidewater glacier ice-cliff calving mist & brash-ice plumes shader
// (`?flags=glacier-calving`, unused order 373 = PASS_ORDER.clouds + 63).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(6, visible)`), premultiplied alpha blending,
// depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal', exact cylinderCamRelPos,
// zero `discard` (preserving Metal TBDR Early-Z), algebraic rolling ice-mist & backlit frost
// Henyey-Greenstein Mie scatter, zero power calls, zero fragment derivatives, strict
// smoothstep(lo < hi), `NaN`-safe hue-preserving WCAG-calm HDR cap (`GC_HDR_CAP <= 0.36`),
// and exact 0-px `reducedMotion` freeze.

const GC_HDR_CAP: f32 = 0.36;

fn clampGlacierCalvingHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(GC_HDR_CAP, clamp(capIn, 0.05, GC_HDR_CAP), capIn > 0.0 && capIn == capIn);
  let safe = vec3<f32>(
    select(0.0, max(0.0, rgb.x), rgb.x == rgb.x && rgb.x < 1e6),
    select(0.0, max(0.0, rgb.y), rgb.y == rgb.y && rgb.y < 1e6),
    select(0.0, max(0.0, rgb.z), rgb.z == rgb.z && rgb.z < 1e6),
  );
  let peak = max(safe.x, max(safe.y, safe.z));
  if (peak <= cap) {
    return safe;
  }
  return safe * (cap / peak);
}

struct GlacierCalvingUniforms {
  // x: animTimeS (0 under reducedMotion), y: sunIntensity (0..1), z: skyLight (0..1), w: hdrCap (0.36)
  params: vec4<f32>,
  // rgb: sunlit luminous frost-white mist highlight, w: reserved
  sunFrostColor: vec4<f32>,
  // rgb: deep glacier-cyan mist core & shadow tint, w: reserved
  glacierBlueColor: vec4<f32>,
  // xyz: unit local sunDir, w: reserved
  sunDir: vec4<f32>,
};

struct GlacierCalvingInstance {
  // x: ds, y: du, z: baseZ, w: intensity
  posAndIntensity: vec4<f32>,
  // x: seaDirS, y: seaDirU, z: heightM, w: widthM
  seaAndSize: vec4<f32>,
  // x: surgeRateHz, y: phase01, z: maxDistM, w: reserved
  motionAndFade: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: u (-1..+1 across plume), y: v (0 = fjord waterline -> 1 = billow crest), z: intensity * distFade, w: phase01
  @location(0) uvFadePhase: gcvec4,
  // x: surgeRateHz, y: backlitMieGain (0..1), z: sunVis, w: reserved
  @location(1) scatterInfo: gcvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> gc: GlacierCalvingUniforms;
@group(0) @binding(2) var<storage, read> plumes: array<GlacierCalvingInstance>;

const GC_TAU: f32 = 6.28318530718;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let inst = plumes[iid];
  let ds0 = inst.posAndIntensity.x;
  let du0 = inst.posAndIntensity.y;
  let baseZ = inst.posAndIntensity.z;
  let intensity = inst.posAndIntensity.w;

  let seaDirS = inst.seaAndSize.x;
  let seaDirU = inst.seaAndSize.y;
  let heightM = inst.seaAndSize.z;
  let halfWid = inst.seaAndSize.w * 0.5;

  let surgeRateHz = inst.motionAndFade.x;
  let phase01 = inst.motionAndFade.y;
  let maxDistM = max(120.0, inst.motionAndFade.z);

  var u = -1.0;
  var v = 0.0;
  if (vid == 1u) {
    u = 1.0;
    v = 0.0;
  } else if (vid == 2u) {
    u = 1.0;
    v = 1.0;
  } else if (vid == 3u) {
    u = -1.0;
    v = 0.0;
  } else if (vid == 4u) {
    u = 1.0;
    v = 1.0;
  } else if (vid == 5u) {
    u = -1.0;
    v = 1.0;
  }

  // Camera-facing horizontal billboard axis perpendicular to camera ray in Arcward's left-handed frame.
  let centerRel = cylinderCamRelPos(ds0, du0, baseZ + heightM * 0.35, frame.cameraRing.z, frame.ring.x);
  let horizLen = max(1.0, length(centerRel.xy));
  let camRightS = -centerRel.y / horizLen;
  let camRightU = centerRel.x / horizLen;

  // Plume widens and leans gently seaward as it billows off the tidewater ice wall.
  let spread = 1.0 + v * 0.45;
  let seaPush = (2.5 + v * 7.5);
  let ds = ds0 + seaDirS * seaPush + camRightS * (u * halfWid * spread);
  let du = du0 + seaDirU * seaPush + camRightU * (u * halfWid * spread);
  let worldZ = baseZ + v * heightM;

  let rel = cylinderCamRelPos(ds, du, worldZ, frame.cameraRing.z, frame.ring.x);
  let distM = length(rel);
  let distFade = (1.0 - smoothstep(maxDistM * 0.65, maxDistM, distM)) *
    smoothstep(4.0, 16.0, distM);

  // Algebraic Henyey-Greenstein forward Mie frost scatter (g = 0.54, zero power calls).
  let viewDir = rel / max(1.0, distM);
  let cosTheta = clamp(dot(viewDir, gc.sunDir.xyz), -1.0, 1.0);
  let g = 0.54;
  let denom = max(0.20, 1.0 + g * g - 2.0 * g * cosTheta);
  let hg = (1.0 - g * g) / (denom * sqrt(denom));
  // Normalize peak (g=0.54 -> max ~ 7.3) into [0..1] backlit frost glow.
  let mieGain = clamp(hg * 0.14, 0.0, 1.0) * gc.params.y;

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(rel, 1.0);
  // Pre-cast bounds keep shader-f16 varyings strictly finite and overflow-free.
  out.uvFadePhase = gcvec4(
    gcf16(clamp(u, -1.0, 1.0)),
    gcf16(clamp(v, 0.0, 1.0)),
    gcf16(clamp(intensity * distFade, 0.0, 2.0)),
    gcf16(clamp(phase01, 0.0, 1.0)),
  );
  out.scatterInfo = gcvec4(
    gcf16(clamp(surgeRateHz, 0.0, 4.0)),
    gcf16(clamp(mieGain, 0.0, 2.0)),
    gcf16(clamp(gc.params.y, 0.0, 1.0)),
    gcf16(0.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvFadePhase.x);
  let v = f32(in.uvFadePhase.y);
  let fade = f32(in.uvFadePhase.z);
  let phase01 = f32(in.uvFadePhase.w);
  let surgeRateHz = f32(in.scatterInfo.x);
  let mieGain = f32(in.scatterInfo.y);
  let sunVis = f32(in.scatterInfo.z);

  // Soft billowing ice-plume dome envelope (grounded at fjord sea base, fading smoothly upward & laterally).
  let sideEnv = 1.0 - smoothstep(0.28, 0.98, abs(u));
  let vertEnv = smoothstep(0.0, 0.14, v) * (1.0 - smoothstep(0.45, 0.99, v));
  let env = sideEnv * vertEnv * fade;
  // Premultiplied zero output preserves Metal TBDR Early-Z (`depthWriteEnabled: false`).
  if (env <= 0.01) {
    return vec4<f32>(0.0);
  }

  let phase = phase01 * GC_TAU;
  let t = gc.params.x;
  // Gentle rolling calving-mist billow & cyclic splash surge (strictly frozen when animTimeS == 0).
  let rise = t * 0.36;
  let surgeWave = select(
    0.72 + 0.28 * sin(t * surgeRateHz * GC_TAU + phase),
    0.86,
    t == 0.0,
  );

  // 1. Rolling billowing glacier-mist puffs curling upward & outward.
  let billowA = 0.5 + 0.5 * sin(u * 3.8 + sin(v * 4.2 - rise + phase) * 1.1 + phase);
  let billowB = 0.5 + 0.5 * cos(v * 5.6 - rise * 1.35 + u * 2.4 - phase * 1.4);
  let mist = smoothstep(0.22, 0.90, billowA * 0.58 + billowB * 0.42);

  // 2. Sparkling brash-ice spray flecks bursting near the cold fjord base (v in 0..0.48).
  let brashBand = 1.0 - smoothstep(0.18, 0.52, v);
  let speckWave = 0.5 + 0.5 * sin(u * 13.5 + v * 16.0 - rise * 2.2 + phase * 2.3);
  let sp2 = speckWave * speckWave;
  let brashSparkle = sp2 * sp2 * brashBand;

  let density = clamp((mist * 0.72 + brashSparkle * 0.44) * env * surgeWave, 0.0, 1.0);
  if (density <= 0.015) {
    return vec4<f32>(0.0);
  }

  let alpha = clamp(density * 0.78, 0.0, 0.84);
  let ambientFloor = gcf16(0.26 + 0.74 * clamp(gc.params.z, 0.0, 1.0));
  let glacierCore = gcvec3(clamp(gc.glacierBlueColor.xyz, vec3<f32>(0.0), vec3<f32>(64.0))) * ambientFloor;
  let sunFrost = gcvec3(clamp(gc.sunFrostColor.xyz, vec3<f32>(0.0), vec3<f32>(64.0)));

  // Backlit frost forward scatter warms/brightens upper & sunlit plume rims; deep glacier-cyan stays rich in shade.
  let rimMix = gcf16(clamp(sunVis * 0.42 + mieGain * 0.58 + brashSparkle * 0.32, 0.0, 1.0));
  let rgb = mix(glacierCore, sunFrost, rimMix) +
    gcvec3(gcf16(0.82), gcf16(0.94), gcf16(1.0)) * gcf16(clamp(brashSparkle * (0.18 + 0.32 * sunVis), 0.0, 4.0));

  // Premultiplied alpha with NaN-safe hue-preserving WCAG-calm HDR clamp (<= 0.36).
  let premul = clampGlacierCalvingHdr(vec3<f32>(rgb) * alpha, gc.params.w);
  return vec4<f32>(premul, alpha);
}
