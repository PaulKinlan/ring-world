// Instanced upper-atmosphere grazing rim meteors & ionized twilight bolides (`?flags=rim-meteors`,
// order 268). Prepended by `pass.ts` with f16/f32 type aliases (`rmf16`, `rmvec2..rmvec4`) and
// FRAME_UNIFORMS_WGSL.
//
// Design invariants:
// - Single instanced draw call (`draw(6, visible)`) coalesced into `ctx.sharedColorPass` with
//   additive HDR blending, `depthWriteEnabled: false`, and reversed-Z `depthCompare: 'greater-equal'`
//   so foreground terrain, mountains, and rim walls naturally occlude low grazing streaks (`0` leak).
// - Hot white-gold ablation head tapering into emerald-cyan / amber / sapphire ionized trail;
//   zero `pow()`, zero fragment derivatives, exact `0`-px `reducedMotion` freeze.

struct RimMeteorsParams {
  // x: animTimeS (wrapped), y: motionScale (0 when reducedMotion, 1 otherwise),
  // z: skyGain [0..1], w: reserved
  config: vec4<f32>,
};

struct RimMeteorInstance {
  // xyz: unit upper-atmosphere head ray direction, w: isBolide (0 | 1)
  headDirBolide: vec4<f32>,
  // xyz: unit upper-atmosphere tail ray direction, w: ribbon halfWidthPx
  tailDirWidth: vec4<f32>,
  // rgb: ionized trail linear RGB, w: intensity envelope
  colorIntensity: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> rmParams: RimMeteorsParams;
@group(0) @binding(2) var<storage, read> rmMeteors: array<RimMeteorInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  // x: along-trail u (0 = ablation head, 1 = tail tip), y: across-ribbon v [-1..1],
  // z: isBolide, w: intensity
  @location(0) uvMeta: rmvec4,
  // rgb: ionized trail linear RGB
  @location(1) trailColor: rmvec3,
};

// 6-vertex ribbon quad: u in {0 (head), 1 (tail)}, v in {-1, +1}.
const RIBBON_UVS = array<vec2<f32>, 6>(
  vec2<f32>(0.0, -1.0),
  vec2<f32>(0.0, 1.0),
  vec2<f32>(1.0, 1.0),
  vec2<f32>(0.0, -1.0),
  vec2<f32>(1.0, 1.0),
  vec2<f32>(1.0, -1.0),
);

@vertex
fn vsRimMeteor(
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32,
) -> VOut {
  var out: VOut;
  out.uvMeta = rmvec4(rmf16(0.0));
  out.trailColor = rmvec3(rmf16(0.0));
  let m = rmMeteors[instIdx];
  let rawIntensity = m.colorIntensity.w;
  if (!(rawIntensity > 0.01) || !(rawIntensity <= 1e20)) {
    out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }
  let intensity = min(rawIntensity, 2.0);

  // Project upper-atmosphere ablation vault (~95 km) so depth sits just above reversed-Z sky (0.0)
  // and strictly behind foreground mountains, trees, and rim walls!
  let vaultDistM = 95000.0;
  let headClip = frame.viewProj * vec4<f32>(m.headDirBolide.xyz * vaultDistM, 1.0);
  let tailClip = frame.viewProj * vec4<f32>(m.tailDirWidth.xyz * vaultDistM, 1.0);
  if (
    !(headClip.w > 1.0) ||
    !(tailClip.w > 1.0) ||
    !(headClip.w <= 1e20) ||
    !(tailClip.w <= 1e20)
  ) {
    out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
  let vpSize = select(frame.viewport.xy, frame.internalSize.xy, hasInternal);
  let invVp = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);

  let headNdc = headClip.xy / headClip.w;
  let tailNdc = tailClip.xy / tailClip.w;
  let deltaPx = (tailNdc - headNdc) * (vpSize * 0.5);
  let segLenPx = length(deltaPx);
  if (!(segLenPx >= 0.75) || !(segLenPx <= 1e20)) {
    out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let tangentPx = deltaPx / segLenPx;
  let perpPx = vec2<f32>(-tangentPx.y, tangentPx.x);

  let uv = RIBBON_UVS[vertIdx];
  let halfW = clamp(
    select(2.8, m.tailDirWidth.w, m.tailDirWidth.w > 0.0 && m.tailDirWidth.w <= 64.0),
    1.8,
    32.0,
  );
  // Slight forward padding at the leading ablation head so the incandescent coma isn't clipped.
  let padPx = select(0.0, -halfW * 1.1, uv.x < 0.5);
  let baseClip = mix(headClip, tailClip, uv.x);
  let offsetPx = perpPx * (uv.y * halfW) + tangentPx * padPx;
  let offsetNdc = offsetPx * (invVp * 2.0);

  let bolideFlag = select(0.0, clamp(m.headDirBolide.w, 0.0, 1.0), m.headDirBolide.w >= 0.0 && m.headDirBolide.w <= 1e20);
  let tr = select(0.0, min(m.colorIntensity.r, 4.0), m.colorIntensity.r >= 0.0 && m.colorIntensity.r <= 1e20);
  let tg = select(0.0, min(m.colorIntensity.g, 4.0), m.colorIntensity.g >= 0.0 && m.colorIntensity.g <= 1e20);
  let tb = select(0.0, min(m.colorIntensity.b, 4.0), m.colorIntensity.b >= 0.0 && m.colorIntensity.b <= 1e20);

  out.clipPos = vec4<f32>(baseClip.xy + offsetNdc * baseClip.w, baseClip.z, baseClip.w);
  out.uvMeta = rmvec4(rmf16(uv.x), rmf16(uv.y), rmf16(bolideFlag), rmf16(intensity));
  out.trailColor = rmvec3(rmf16(tr), rmf16(tg), rmf16(tb));
  return out;
}

// Metal-3 fast-math-safe ordered-comparison f32 hue-preserving HDR cap (no self-equality).
fn clampRimMeteorHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(2.2, min(maxHdr, 4.0), maxHdr > 0.0 && maxHdr <= 1e20);
  let r = select(select(0.0, safeCap, rgb.r > 1e20), rgb.r, rgb.r >= 0.0 && rgb.r <= 1e20);
  let g = select(select(0.0, safeCap, rgb.g > 1e20), rgb.g, rgb.g >= 0.0 && rgb.g <= 1e20);
  let b = select(select(0.0, safeCap, rgb.b > 1e20), rgb.b, rgb.b >= 0.0 && rgb.b <= 1e20);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, safeCap / max(peak, 1e-6), peak > safeCap);
  return clean * scale;
}

@fragment
fn fsRimMeteor(in: VOut) -> @location(0) vec4<f32> {
  let u = clamp(f32(in.uvMeta.x), 0.0, 1.0);
  let v = f32(in.uvMeta.y);
  let isBolide = clamp(f32(in.uvMeta.z), 0.0, 1.0);
  let intensity = clamp(f32(in.uvMeta.w), 0.0, 2.0);

  // Tapering width profile from glowing ablation head (u ~ 0.05) down to sharp ionized tail (u -> 1).
  let taperWidth = mix(1.0, 0.16, smoothstep(0.04, 1.0, u));
  let vNorm = abs(v) / max(taperWidth, 0.08);
  // Return zero additive emission instead of discard so Early-Z stays active on depthWriteEnabled: false.
  if (!(vNorm < 1.0)) {
    return vec4<f32>(0.0);
  }

  // Smooth core cross-section (algebraic quartic falloff, zero pow(), zero derivatives).
  let edge = 1.0 - vNorm * vNorm;
  let crossCore = edge * edge;
  let crossHalo = edge * 0.35;

  // Longitudinal envelope: blazing ablation head coma + tapering ionized plasma wake.
  let headGlow = exp(-u * u * 75.0) * (1.25 + 0.65 * isBolide);
  let trailFade = (1.0 - smoothstep(0.08, 1.0, u)) * smoothstep(0.0, 0.03, u);

  // Subtle calm bolide plasma shimmer along trail (frozen cleanly when motionScale == 0).
  let rawAnimT = select(0.0, rmParams.config.x, rmParams.config.x >= -1e6 && rmParams.config.x <= 1e6);
  let motionScale = select(0.0, clamp(rmParams.config.y, 0.0, 1.0), rmParams.config.y >= 0.0 && rmParams.config.y <= 1e20);
  let shimmerT = rawAnimT * 6.0 * motionScale;
  let shimmer = 1.0 + (0.14 * isBolide) * sin(u * 26.0 - shimmerT);

  let hotHeadCol = vec3<f32>(1.0, 0.96, 0.84);
  let ionCol = vec3<f32>(in.trailColor);
  let headContrib = hotHeadCol * (headGlow * (crossCore + crossHalo));
  let trailContrib = ionCol * (trailFade * (crossCore * 0.85 + crossHalo * 0.45) * shimmer);

  // WCAG-calm hue-preserving HDR radiance cap.
  let col = clampRimMeteorHdr((headContrib + trailContrib) * intensity, 2.2);
  return vec4<f32>(col, 0.0);
}
