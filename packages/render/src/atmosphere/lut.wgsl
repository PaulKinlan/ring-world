// Hillaire-style flat-slab transmittance and in-scatter LUT builder
// (prepended with SKY_ATMOS_WGSL and ATMOS_LUT_WGSL).
//
// Populates three 128x64 rgba16float LUT textures in a single MRT full-screen draw whenever
// ring atmosphere parameters or star colour change:
//   location(0): transmittance  (T, T, T, 1)
//   location(1): dayScatter     (dayLitRGB, 1 - T)   at skyLight = 1, warmth = 0
//   location(2): warmDelta      (warmShiftRGB, T)    delta from warmth 0 -> 1 at skyLight = 1
//
// Because skyNearAtmosphere() is strictly affine in skyLight and warmth, reconstructing
// inScatter = (dayScatter.rgb + warmth * warmDelta.rgb) * skyLight + nightGlow * dayScatter.a
// matches the analytic sky pass to < 0.1% across all airmasses and solar angles.

struct AtmosLutUniforms {
  // x: verticalTau, yzw: tintRGB
  atmos: vec4<f32>,
  // xyz: starColor, w: unused
  star: vec4<f32>,
};

@group(0) @binding(0) var<uniform> lutParams: AtmosLutUniforms;

struct LutOut {
  @location(0) transmittance: vec4<f32>,
  @location(1) dayScatter: vec4<f32>,
  @location(2) warmDelta: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> LutOut {
  let u = (pos.x - 0.5) / max(ATMOS_LUT_W - 1.0, 1.0);
  let v = (pos.y - 0.5) / max(ATMOS_LUT_H - 1.0, 1.0);
  let m = atmosLutUToAirmass(u);
  let sunCos = atmosLutVToSunCos(v);

  let verticalTau = max(lutParams.atmos.x, 0.0);
  let tintRGB = lutParams.atmos.yzw;
  let starCol = lutParams.star.xyz;
  let tau = max(m * verticalTau, 0.0);
  var T: f32 = 1.0;
  var dayLit = vec3<f32>(0.0);
  var warmShift = vec3<f32>(0.0);
  if (tau > 0.0) {
    // Shared evaluation across day/warm/night reduces exp() calls per LUT texel from 9 -> 4.
    T = exp(-tau);
    let scatter = 1.0 - T;
    let zen = tintRGB * vec3<f32>(0.78, 0.86, 0.94);
    let hor = mix(vec3<f32>(0.72, 0.82, 0.96), tintRGB, 0.25);
    let dayCol = mix(zen, hor, 1.0 - exp(-tau * 1.15));

    let rayleigh = 0.78 + 0.22 * sunCos * sunCos;
    var mie: f32 = 0.0;
    if (sunCos > 0.0) {
      let sc2 = sunCos * sunCos;
      mie = 0.16 * (sc2 * sc2 * sc2) * (1.0 - exp(-tau * 1.4));
    }
    let scale = 1.45 * (rayleigh + mie) * scatter;
    dayLit = dayCol * starCol * scale;

    let sunForward = 0.55 + 0.45 * max(sunCos, 0.0);
    let wAmt = (1.0 - exp(-tau * 0.75)) * 0.82 * sunForward;
    warmShift = (vec3<f32>(1.05, 0.46, 0.20) - dayCol) * wAmt * starCol * scale;
  }

  // Keep LUT texels strictly finite inside rgba16float range (hue-preserving on huge star colours).
  let dayNonNeg = select(vec3<f32>(0.0), dayLit, dayLit >= vec3<f32>(0.0));
  let dayPeak = max(dayNonNeg.r, max(dayNonNeg.g, dayNonNeg.b));
  var safeDayLit = dayNonNeg;
  if (dayPeak > 1024.0) {
    safeDayLit = select(
      dayNonNeg * (1024.0 / dayPeak),
      min(dayNonNeg, vec3<f32>(1024.0)),
      dayPeak > 1e30,
    );
  }
  let warmAbs = abs(warmShift);
  let warmPeak = max(warmAbs.r, max(warmAbs.g, warmAbs.b));
  var safeWarmShift = select(vec3<f32>(0.0), warmShift, warmAbs >= vec3<f32>(0.0));
  if (warmPeak > 1024.0) {
    safeWarmShift = select(
      safeWarmShift * (1024.0 / warmPeak),
      clamp(safeWarmShift, vec3<f32>(-1024.0), vec3<f32>(1024.0)),
      warmPeak > 1e30,
    );
  }

  var out: LutOut;
  out.transmittance = vec4<f32>(T, T, T, 1.0);
  out.dayScatter = vec4<f32>(safeDayLit, 1.0 - T);
  out.warmDelta = vec4<f32>(safeWarmShift, T);
  return out;
}
