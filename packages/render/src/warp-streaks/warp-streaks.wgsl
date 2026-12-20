// Instanced peripheral pulse-drive velocity speed-lines & relativistic star-streaks
// (`?flags=warp-streaks`, order 359, Refs #736).
// Prepended with `wsf16`/`wsvec*` aliases in pass.ts.
// Generates 96 tapered radial streak blades purely from vertex_index (0..3) & instance_index (0..95)
// outside the hard central exclusion zone (r >= 0.47 > 0.42), with zero vertex buffers, zero
// central-tile rasterization, zero atan2 in fragment, and additive premultiplied HDR blend.

const WS_TWO_PI: f32 = 6.283185307179586;
const WS_HARD_EXCLUSION_R: f32 = 0.42;
const WS_FINE_COUNT: u32 = 64u;
const WS_TOTAL_COUNT: u32 = 96u;
const WS_MAX_HDR: f32 = 2.6;

// Metal 3 -ffast-math-safe hue-preserving HDR cap using ordered comparisons (no self-equality).
fn clampWarpStreaksHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safe = vec3<f32>(
    select(0.0, min(rgb.r, 65504.0), rgb.r >= 0.0),
    select(0.0, min(rgb.g, 65504.0), rgb.g >= 0.0),
    select(0.0, min(rgb.b, 65504.0), rgb.b >= 0.0),
  );
  let peak = max(safe.r, max(safe.g, safe.b));
  let scale = select(1.0, maxHdr / max(peak, 1e-5), peak > maxHdr);
  return safe * scale;
}

struct WarpStreaksUniforms {
  // x: intensity, y: overdriveMix, z: animPhase, w: aspect
  params0: vec4<f32>,
  // x: innerRadius (>= 0.42), y: outerRadius, z: streakDensity, w: streakSpeed
  params1: vec4<f32>,
  // x: focusOffsetX, y: focusOffsetY, z: starTintR, w: starTintG
  focus: vec4<f32>,
  // x: starTintB, y: boostRamp, z: speedRamp, w: reserved
  tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> ws: WarpStreaksUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: wsvec2,
  @location(1) @interpolate(flat, either) colorGain: wsvec3,
};

fn wsHashU32(n: u32) -> f32 {
  var h = (n * 0x27d4eb2du) ^ 0x165667b1u;
  h = (h ^ (h >> 15u)) * 0x85ebca6bu;
  h = (h ^ (h >> 13u)) * 0xc2b2ae35u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) * 5.9604644775390625e-8;
}

@vertex
fn vsWarpStreaks(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uv = wsvec2(0.0, 0.0);
  out.colorGain = wsvec3(0.0, 0.0, 0.0);

  let rawIntensity = ws.params0.x;
  let intensity = select(0.0, min(rawIntensity, 4.0), rawIntensity >= 0.0);
  if (intensity <= 0.005 || iid >= WS_TOTAL_COUNT) {
    return out;
  }

  let isOverdriveStar = iid >= WS_FINE_COUNT;
  let localIdx = select(iid, iid - WS_FINE_COUNT, isOverdriveStar);
  let layerCount = select(f32(WS_FINE_COUNT), f32(WS_TOTAL_COUNT - WS_FINE_COUNT), isOverdriveStar);

  let h0 = wsHashU32(iid + 17u);
  let h1 = wsHashU32(iid * 7u + 131u);
  let h2 = wsHashU32(iid * 13u + 509u);

  let overdrive = clamp(ws.params0.y, 0.0, 1.0);
  let aspect = max(ws.params0.w, 0.25);
  let innerR = max(ws.params1.x, WS_HARD_EXCLUSION_R + 0.04);
  let outerR = max(ws.params1.y, innerR + 0.20);

  // Even circumferential distribution with deterministic jitter + gentle turn-focus steering.
  let theta = ((f32(localIdx) + 0.15 + 0.70 * h0) / layerCount) * WS_TWO_PI;
  let baseDir = vec2<f32>(cos(theta), sin(theta));
  let steered = baseDir + vec2<f32>(ws.focus.x, ws.focus.y) * 0.25;
  let dir = steered * inverseSqrt(max(dot(steered, steered), 1e-6));

  // Exact orthogonal NDC perpendicular vector (`dot(dir, perp) == 0`, so |ndc| >= rTail >= 0.47 > 0.42).
  let perp = vec2<f32>(-dir.y, dir.x);

  // Stream radially outward from innerR (> 0.42) past viewport corners (sqrt(2) ~ 1.414).
  let speedScale = select(0.28 + 0.22 * h2, 0.40 + 0.26 * h2, isOverdriveStar);
  let tCycle = fract(h1 + ws.params0.z * speedScale);
  let rHead = innerR + 0.06 + tCycle * 1.18;
  let baseLen = select(0.16 + 0.22 * h2, 0.24 + 0.34 * h2, isOverdriveStar);
  let streakLen = baseLen * (0.60 + 0.75 * tCycle) * (1.0 + 0.45 * overdrive);
  // Strictly clamp tail >= innerR + 0.01 (>= 0.47 > 0.42): moving along perp only increases |pos|.
  let rTail = max(innerR + 0.01, rHead - streakLen);

  // Triangle strip corners: vid 0=(tail,-), 1=(tail,+), 2=(head,-), 3=(head,+).
  let isHead = (vid & 2u) != 0u;
  let sideSign = select(-1.0, 1.0, (vid & 1u) != 0u);
  let rCurr = select(rTail, rHead, isHead);
  let aspectScale = mix(1.0, 1.0 / aspect, abs(dir.y));
  let halfW = select(0.005 + 0.005 * h0, 0.009 + 0.008 * h0, isOverdriveStar) * (0.75 + 0.65 * tCycle) * aspectScale;

  let ndc = dir * rCurr + perp * (sideSign * halfW);
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = wsvec2(vec2<f32>(sideSign, select(0.0, 1.0, isHead)));

  // Radial perimeter ramp + cycle fade-in/out + cyan-amber pulse-drive palette (computed once per blade).
  let rMid = 0.5 * (rTail + rHead);
  let perim = smoothstep(innerR, outerR, rMid);
  let cycleEnv = smoothstep(0.0, 0.14, tCycle) * (1.0 - smoothstep(0.76, 1.0, tCycle));
  let layerGain = select(0.72 + 0.40 * h0, (0.35 + 1.05 * overdrive) * (0.85 + 0.35 * h0), isOverdriveStar);
  let totalGain = intensity * perim * cycleEnv * layerGain;

  let starTint = vec3<f32>(
    select(1.0, clamp(ws.focus.z, 0.0, 4.0), ws.focus.z >= 0.0),
    select(0.96, clamp(ws.focus.w, 0.0, 4.0), ws.focus.w >= 0.0),
    select(0.92, clamp(ws.tint.x, 0.0, 4.0), ws.tint.x >= 0.0),
  );
  let cyanCol = vec3<f32>(0.26, 0.92, 1.00);
  let whiteCore = vec3<f32>(0.90, 0.97, 1.00) * mix(vec3<f32>(1.0), starTint, 0.22);
  let amberCol = vec3<f32>(1.00, 0.72, 0.26);

  let fineCol = mix(cyanCol, amberCol, overdrive * (0.45 * h0));
  let starCol = mix(mix(cyanCol, amberCol, (0.35 + 0.55 * h2) * overdrive), whiteCore, 0.45);
  let col = clampWarpStreaksHdr(select(fineCol, starCol, isOverdriveStar) * totalGain, WS_MAX_HDR);
  out.colorGain = wsvec3(col);
  return out;
}

@fragment
fn fsWarpStreaks(in: VOut) -> @location(0) vec4<f32> {
  let rawCross = abs(f32(in.uv.x));
  let cross = select(1.0, min(rawCross, 2.0), rawCross >= 0.0);
  let rawAlong = f32(in.uv.y);
  let along = select(0.0, clamp(rawAlong, 0.0, 1.0), rawAlong >= 0.0);
  let core = wsf16(1.0 - smoothstep(0.0, 0.42, cross));
  let halo = wsf16(1.0 - smoothstep(0.0, 1.0, cross));
  let taper = wsf16(smoothstep(0.0, 0.24, along) * (1.0 - smoothstep(0.76, 1.0, along)));
  let profile = (core * core * wsf16(1.30) + halo * wsf16(0.35)) * taper;
  return vec4<f32>(clampWarpStreaksHdr(vec3<f32>(in.colorGain * profile), WS_MAX_HDR), 0.0);
}
