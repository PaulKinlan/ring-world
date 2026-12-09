// Painterly 3D atmospheric wind-streamline & ridge-lift ribbon shader (`?flags=wind-ribbons`, order 303).
// Composed with f16/f32 aliases, FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
// Single instanced draw call (`draw(72, visible)`), algebraic falloffs (no power calls), zero fragment derivatives,
// strict smoothstep(lo < hi), reversed-Z depthCompare 'greater-equal' with depthWriteEnabled false.

struct WindRibbonUniforms {
  // x: animTimeS (0 under reducedMotion), y: sunVis (0..1), z: maxAlpha (<= 0.34), w: densityGain
  params: vec4<f32>,
  // xyz: sunlit laminar mist RGB, w: ambient floor
  laminarColor: vec4<f32>,
  // xyz: warm sunlit ridge-lift highlight RGB, w: unused
  ridgeColor: vec4<f32>,
  // xyz: twilight / archlight night tint RGB, w: unused
  nightColor: vec4<f32>,
  // reserved
  reserved: vec4<f32>,
};

struct WindRibbonInstance {
  // xy: camera-relative anchor (ds, du) m; z: baseH (m); w: lengthM
  anchorAndLen: vec4<f32>,
  // xy: unit wind dir (dirS, dirU); z: upward ridge-lift arch (m); w: lateral S-curve sway (m)
  dirAndLift: vec4<f32>,
  // x: ribbon width (m), y: phase01, z: ridgeMix (0..1), w: distance fadeAlpha (0..1)
  style: vec4<f32>,
  // x: wind speed (m/s), y: wave cycles, z: dist3d (m), w: reserved
  misc: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: along-ribbon t (0..1), y: across-ribbon v (-1..1), z: ridgeMix (0..1), w: fadeAlpha
  @location(0) uvRidgeFade: wrvec4,
  // x: phase01, y: pulseSpeed (cycles/s), z: sunDotFactor, w: reserved
  @location(1) animInfo: wrvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> wr: WindRibbonUniforms;
@group(0) @binding(2) var<storage, read> ribbons: array<WindRibbonInstance>;

const WR_PI: f32 = 3.14159265359;
const WR_TAU: f32 = 6.28318530718;
const WR_SEGMENTS: u32 = 12u;
const WR_INV_SEGMENTS: f32 = 1.0 / 12.0;

fn safeNormalizeWR(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-8)), len2 > 1e-8);
}

fn evalRibbonPointCamRel(inst: WindRibbonInstance, t: f32, timeS: f32) -> vec3<f32> {
  let lenM = inst.anchorAndLen.w;
  let along = (t - 0.5) * lenM;
  let dirS = inst.dirAndLift.x;
  let dirU = inst.dirAndLift.y;
  let perpS = -dirU;
  let perpU = dirS;

  let freq = inst.misc.y;
  let wavePhase = (t * freq - timeS * 0.16 + inst.style.y) * WR_TAU;
  let sway = sin(wavePhase) * inst.dirAndLift.w * sin(t * WR_PI);
  let arch = sin(t * WR_PI) * inst.dirAndLift.z + sin(wavePhase * 0.7) * 1.4 * sin(t * WR_PI);

  let ds = inst.anchorAndLen.x + dirS * along + perpS * sway;
  let du = inst.anchorAndLen.y + dirU * along + perpU * sway;
  let h = inst.anchorAndLen.z + arch;

  return cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x);
}

@vertex
fn vs(
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32,
) -> VOut {
  let inst = ribbons[instIdx];
  let seg = min(vertIdx / 6u, WR_SEGMENTS - 1u);
  let corner = vertIdx - seg * 6u;

  // Two CCW/CW-consistent triangles per quad segment (cullMode = 'none' for double-sided air ribbons).
  var tStep = 0.0;
  var side = -1.0;
  if (corner == 1u) {
    tStep = 0.0;
    side = 1.0;
  } else if (corner == 2u) {
    tStep = 1.0;
    side = -1.0;
  } else if (corner == 3u) {
    tStep = 1.0;
    side = -1.0;
  } else if (corner == 4u) {
    tStep = 0.0;
    side = 1.0;
  } else if (corner == 5u) {
    tStep = 1.0;
    side = 1.0;
  }

  let t = (f32(seg) + tStep) * WR_INV_SEGMENTS;
  let timeS = wr.params.x;
  let p = evalRibbonPointCamRel(inst, t, timeS);
  let pNext = evalRibbonPointCamRel(inst, min(1.0, t + 0.04), timeS);
  let pPrev = evalRibbonPointCamRel(inst, max(0.0, t - 0.04), timeS);
  let tangent = safeNormalizeWR(pNext - pPrev, vec3<f32>(1.0, 0.0, 0.0));
  let toCam = safeNormalizeWR(-p, vec3<f32>(0.0, 0.0, 1.0));
  let ribbonRight = safeNormalizeWR(cross(tangent, toCam), vec3<f32>(0.0, 1.0, 0.0));

  // Taper width smoothly to needle tips at head and tail.
  let endTaper = sin(t * WR_PI);
  let halfWidth = inst.style.x * (0.28 + 0.72 * endTaper);
  let worldPos = p + ribbonRight * (side * halfWidth);

  let sunDir = safeNormalizeWR(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let viewDir = -toCam;
  let forwardScatter = 0.55 + 0.45 * clamp(dot(viewDir, sunDir), 0.0, 1.0);
  let pulseSpeed = inst.misc.x / max(32.0, inst.anchorAndLen.w);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uvRidgeFade = wrvec4(wrf16(t), wrf16(side), wrf16(inst.style.z), wrf16(inst.style.w));
  out.animInfo = wrvec4(wrf16(inst.style.y), wrf16(pulseSpeed), wrf16(forwardScatter), wrf16(0.0));
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let t = f32(in.uvRidgeFade.x);
  let v = f32(in.uvRidgeFade.y);
  let ridgeMix = f32(in.uvRidgeFade.z);
  let fadeAlpha = f32(in.uvRidgeFade.w);

  // Soft feathery cross-ribbon falloff (pure algebraic squaring).
  let across = clamp(1.0 - v * v, 0.0, 1.0);
  let acrossSoft = across * across;
  if (acrossSoft <= 0.005) {
    discard;
  }

  // Tapered head/tail envelope + animated traveling airflow highlight pulse.
  let ends = smoothstep(0.0, 0.18, t) * (1.0 - smoothstep(0.82, 1.0, t));
  let timeS = wr.params.x;
  let phase01 = f32(in.animInfo.x);
  let pulseSpeed = f32(in.animInfo.y);
  let pulsePhase = fract(t * 1.35 - timeS * pulseSpeed + phase01);
  // Crisp comet-like traveling gust packet: sharp leading head, soft fading tail.
  let pulseHead = smoothstep(0.18, 0.72, pulsePhase) * (1.0 - smoothstep(0.76, 0.98, pulsePhase));
  let filament = 0.28 + 0.72 * pulseHead;

  let alpha = clamp(
    acrossSoft * ends * filament * fadeAlpha * wr.params.z * wr.params.w,
    0.0,
    wr.params.z,
  );
  if (alpha <= 0.003) {
    discard;
  }

  let sunVis = wr.params.y;
  let forwardScatter = f32(in.animInfo.z);
  let dayTint = mix(wr.laminarColor.rgb, wr.ridgeColor.rgb, ridgeMix);
  let sunLit = dayTint * (frame.sunColor.rgb * (sunVis * (0.82 + 0.48 * forwardScatter)));
  let ambient = mix(wr.nightColor.rgb, dayTint * wr.laminarColor.w, sunVis);
  let col = sunLit + ambient;

  return vec4<f32>(col, alpha);
}
