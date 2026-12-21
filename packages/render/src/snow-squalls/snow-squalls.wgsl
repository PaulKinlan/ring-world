// Alpine & Glacial Wind-Sheared Snowfall Squall Curtains (`?flags=snow-squalls`, order 395 =
// PASS_ORDER.clouds + 85). Prepended by `pass.ts` with f16/f32 aliases (`sqf16`, `sqvec2`,
// `sqvec3`, `sqvec4`), FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Single instanced draw (`draw(6, visibleCount)`), exact `cylinderCamRelPos`, left-handed
//   Arcward camera-facing horizontal billboard basis.
// - Wind-sheared diagonal snowfall streaks + sparkling ice-flake micro-glint + sunlit
//   silver-blue translucency (premultiplied alpha, WCAG-calm HDR cap <= 0.34).
// - Zero exponential power calls, zero screen-space derivatives, all `smoothstep(lo < hi)`,
//   and exact 0-byte `reducedMotion` freeze.

struct SnowSquallsUniforms {
  // xy: left-handed camRight (-sin(yaw), cos(yaw)), z: animTimeS (0 when reducedMotion), w: motionScale (0 or 1)
  camAndTime: vec4<f32>,
  // x: densityGain [0, 1], y: maxHdr (<= 0.34), z: maxRangeM (768), w: dayFactor [0, 1]
  squallParams: vec4<f32>,
  // x: camH, y: radiusM, z: sunElevRad, w: squallCount
  ringParams: vec4<f32>,
  // rgb: sunlit silver-blue snow tint, w: reserved
  snowTint: vec4<f32>,
};

struct SnowSquallInstance {
  // x: dsM, y: duM, z: baseH, w: halfWidthM
  posAndWidth: vec4<f32>,
  // x: heightM, y: slant (0.22..0.44), z: phase, w: fallSpeed
  squallInfo: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sq: SnowSquallsUniforms;
@group(0) @binding(2) var<storage, read> squalls: array<SnowSquallInstance>;

const SQ_TWO_PI: f32 = 6.28318530718;

fn clampSnowSquallsHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let clean = max(rgb, vec3<f32>(0.0));
  let peak = max(clean.r, max(clean.g, clean.b));
  let cap = select(0.34, maxHdr, maxHdr > 0.0 && maxHdr <= 16.0);
  if (!(peak >= 0.0 && peak <= 1e6)) {
    return vec3<f32>(0.0);
  }
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return clean * scale;
}

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: sqvec2,
  @location(1) sheetData: sqvec4,
  @location(2) @interpolate(flat, either) fallPhases: sqvec4,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uv = sqvec2(sqf16(0.0));
  out.sheetData = sqvec4(sqf16(0.0));
  out.fallPhases = sqvec4(sqf16(0.0));

  let inst = squalls[iid];
  let dsM = inst.posAndWidth.x;
  let duM = inst.posAndWidth.y;
  let baseH = inst.posAndWidth.z;
  let halfW = inst.posAndWidth.w;
  let heightM = inst.squallInfo.x;
  let slant = clamp(inst.squallInfo.y, 0.0, 1.0);
  let phase = inst.squallInfo.z;
  let fallSpeed = clamp(inst.squallInfo.w, 0.0, 10.0);

  let distHoriz = length(vec2<f32>(dsM, duM));
  let maxRangeM = max(128.0, sq.squallParams.z);
  let rangeFade = 1.0 - smoothstep(maxRangeM * 0.56, maxRangeM, distHoriz);
  let nearFade = smoothstep(8.0, 26.0, distHoriz);
  let visFade = rangeFade * nearFade;
  if (
    !(visFade > 0.002 && visFade <= 1.0) ||
    !(halfW > 0.0 && halfW <= 1e4) ||
    !(heightM > 0.0 && heightM <= 1e4)
  ) {
    return out;
  }

  // Quad corners: 0=(-1,0), 1=(1,0), 2=(1,1), 3=(-1,0), 4=(1,1), 5=(-1,1)
  var sx: f32 = -1.0;
  var sy: f32 = 0.0;
  if (vid == 1u || vid == 2u || vid == 4u) {
    sx = 1.0;
  }
  if (vid == 2u || vid == 4u || vid == 5u) {
    sy = 1.0;
  }

  let basePos = cylinderCamRelPos(
    dsM,
    duM,
    baseH,
    sq.ringParams.x,
    sq.ringParams.y,
  );

  // Wind-sheared horizontal shift increases with altitude sy along camera-facing billboard right.
  let right = vec3<f32>(sq.camAndTime.x, sq.camAndTime.y, 0.0);
  let up = vec3<f32>(0.0, 0.0, 1.0);
  let safeTime = select(0.0, sq.camAndTime.z, abs(sq.camAndTime.z) <= 1e6);
  let drift = safeTime * clamp(sq.camAndTime.w, 0.0, 1.0);
  let shearOffsetM = (sy - 0.5) * heightM * slant;

  let worldPos =
    basePos +
    right * (sx * halfW + shearOffsetM) +
    up * (sy * heightM);

  // Wrap unbounded drift * fallSpeed * harmonic in f32 before truncating to sqf16 (0 under reducedMotion).
  let driftRate = drift * fallSpeed;
  out.pos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = sqvec2(sqf16(sx), sqf16(sy));
  out.sheetData = sqvec4(
    sqf16(clamp(visFade, 0.0, 1.0)),
    sqf16(slant),
    sqf16(fract(phase / SQ_TWO_PI) * SQ_TWO_PI),
    sqf16(0.0),
  );
  out.fallPhases = sqvec4(
    sqf16(fract((driftRate * 4.0) / SQ_TWO_PI) * SQ_TWO_PI),
    sqf16(fract((driftRate * 3.2) / SQ_TWO_PI) * SQ_TWO_PI),
    sqf16(fract((driftRate * 22.0) / SQ_TWO_PI) * SQ_TWO_PI),
    sqf16(fract((driftRate * 37.0) / SQ_TWO_PI) * SQ_TWO_PI),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let sx = f32(in.uv.x);
  let sy = f32(in.uv.y);
  let visFade = f32(in.sheetData.x);
  if (visFade <= 0.002) {
    return vec4<f32>(0.0);
  }

  let slant = f32(in.sheetData.y);
  let phase = f32(in.sheetData.z);
  let p4 = f32(in.fallPhases.x);
  let p32 = f32(in.fallPhases.y);
  let p22 = f32(in.fallPhases.z);
  let p37 = f32(in.fallPhases.w);

  // Soft curtain envelope: fades gently at lateral edges, upper cloud base, and ground contact.
  let xEnv = 1.0 - smoothstep(0.32, 1.0, abs(sx));
  let yEnv = smoothstep(0.0, 0.16, sy) * (1.0 - smoothstep(0.72, 1.0, sy));
  let env = xEnv * yEnv;
  if (env <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Wind-sheared snowfall streak coordinates descending with wrapped harmonic phases (0 when reducedMotion).
  let uShear = sx + (sy - 0.5) * slant * 0.7;

  // 1. Broad volumetric snow-curtain veil with multi-harmonic wind-sheared streaks.
  let streakA = 0.5 + 0.5 * sin(uShear * 14.0 + phase + sin(sy * 4.0 + p4 + phase) * 0.6);
  let streakB = 0.5 + 0.5 * cos(uShear * 27.0 - phase * 1.3 + sy * 3.2 + p32);
  let veil = (0.42 + 0.38 * streakA + 0.20 * streakB) * env;

  // 2. Sparkling crystalline ice-flake micro-glint highlights inside the falling curtain.
  let g1 = sin(uShear * 46.0 + sy * 22.0 + p22 + phase * 2.1);
  let g2 = cos(uShear * 31.0 - sy * 37.0 - p37 - phase * 1.7);
  let glint = smoothstep(0.72, 0.98, g1 * g2) * env;

  let densityGain = clamp(sq.squallParams.x, 0.0, 1.0);
  let alpha = clamp(veil * densityGain * visFade * 0.36, 0.0, 0.42);
  let dayFactor = clamp(sq.squallParams.w, 0.0, 1.0);

  let safeSnowTint = clamp(sq.snowTint.rgb, vec3<f32>(0.0), vec3<f32>(4.0));
  let snowBase = sqvec3(
    sqf16(safeSnowTint.r),
    sqf16(safeSnowTint.g),
    sqf16(safeSnowTint.b),
  );
  let glintCol = sqvec3(sqf16(0.95), sqf16(0.98), sqf16(1.0));
  let premulRgb = vec3<f32>(
    snowBase * sqf16(alpha * (0.72 + 0.28 * dayFactor)) +
    glintCol * sqf16(clamp(glint * densityGain * visFade * (0.08 + 0.12 * dayFactor), 0.0, 2.0)),
  );

  let cappedRgb = clampSnowSquallsHdr(premulRgb, sq.squallParams.y);
  return vec4<f32>(cappedRgb, alpha);
}
