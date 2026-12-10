// Electric-blue twilight noctilucent mesospheric clouds shader (`?flags=noctilucent`, order 266).
// Prepended with f16/f32 aliases in pass.ts. Hardware early-Z sky-only fullscreen triangle at
// z = 0.0 (reversed-Z sky clear depth) coalescing cleanly into sharedColorPass. Zero textures,
// pure algebraic waves, hue-preserving HDR cap, zero screen-space derivatives.

struct NoctilucentUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camForward: vec4<f32>,
  // xyz: camera right unit vector (left-handed: (-sin(yaw), cos(yaw), 0)), w: viewport aspect ratio
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: timeS (strictly 0 when reducedMotion)
  camUp: vec4<f32>,
  // xy: twilight sun horizontal unit azimuth, z: intensity [0, 1], w: ring seed phase [0, 1)
  twilight: vec4<f32>,
  // x: sunDir.z, y: WCAG-calm max HDR cap (<= 0.32), z: reducedMotion (0 or 1), w: eclipseMode (0 or 1)
  params: vec4<f32>,
};

@group(0) @binding(0) var<uniform> nlc: NoctilucentUniforms;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

const NLC_TWO_PI: f32 = 6.283185307179586;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  var out: VOut;
  // Exact reversed-Z sky clear depth z = 0.0 for hardware early-Z rejection on foreground pixels.
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.ndc = vec2<f32>(x, y);
  return out;
}

// Smooth continuous trigonometric gravity-wave octave (zero derivatives, zero branches).
fn nlcWave(p: vec2<f32>, phase: f32) -> f32 {
  let a = sin(p.x + phase) * cos(p.y * 0.72 - phase * 0.45);
  let b = sin(p.x * 1.43 - p.y * 0.91 + phase * 0.63);
  return 0.5 + 0.30 * a + 0.20 * b;
}

fn nlcIsFinite(v: f32) -> bool {
  return v >= -1e30 && v <= 1e30;
}

fn nlcSafeNonNeg(v: f32) -> f32 {
  return select(0.0, max(v, 0.0), nlcIsFinite(v));
}

// Metal-3 ordered finite hue-preserving HDR cap in f32.
fn nlcClampHdr(rgb: vec3<f32>, hdrCap: f32) -> vec3<f32> {
  let cap = select(0.32, clamp(hdrCap, 0.05, 2.0), nlcIsFinite(hdrCap));
  let clean = vec3<f32>(nlcSafeNonNeg(rgb.r), nlcSafeNonNeg(rgb.g), nlcSafeNonNeg(rgb.b));
  let peak = max(clean.r, max(clean.g, clean.b));
  if (peak > cap) {
    return clean * (cap / max(peak, 1e-6));
  }
  return clean;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let tanHalf = nlc.camForward.w;
  let aspect = nlc.camRight.w;
  let rawDir = nlc.camForward.xyz
    + nlc.camRight.xyz * (in.ndc.x * aspect * tanHalf)
    + nlc.camUp.xyz * (in.ndc.y * tanHalf);
  let len2 = dot(rawDir, rawDir);
  if (!(len2 > 1e-8 && len2 <= 1e18)) {
    return vec4<f32>(0.0);
  }
  let rd = rawDir * inverseSqrt(len2);

  // Noctilucent clouds inhabit the ~82 km mesosphere, framing the low-to-mid upper twilight sky.
  if (rd.z <= 0.015 || rd.z >= 0.78) {
    return vec4<f32>(0.0);
  }

  let lowFade = smoothstep(0.02, 0.14, rd.z);
  let highFade = 1.0 - smoothstep(0.40, 0.74, rd.z);
  let elevEnv = lowFade * highFade;
  if (elevEnv <= 0.002) {
    return vec4<f32>(0.0);
  }

  // Azimuthal alignment relative to the twilight sun direction.
  let azLen2 = dot(nlc.twilight.xy, nlc.twilight.xy);
  let sunAz = select(
    vec2<f32>(1.0, 0.0),
    nlc.twilight.xy * inverseSqrt(max(azLen2, 1e-8)),
    azLen2 > 1e-8 && azLen2 <= 1e12,
  );
  let sunPerp = vec2<f32>(-sunAz.y, sunAz.x);
  let hLen2 = dot(rd.xy, rd.xy);
  let rdHoriz = select(sunAz, rd.xy * inverseSqrt(max(hLen2, 1e-8)), hLen2 > 1e-6);
  let azAlign = clamp(dot(rdHoriz, sunAz), -1.0, 1.0);

  // Stronger luminous glow across the twilight arch facing the sun (full-sky wrap in shadow-square eclipse).
  let eclipseMode = nlc.params.w > 0.5;
  let azEnv = select(0.28 + 0.72 * smoothstep(-0.35, 0.85, azAlign), 0.78 + 0.22 * azAlign, eclipseMode);

  // Project onto an ~82 km curved mesospheric dome oriented along twilight wind shear.
  let domeScale = 1.0 / max(rd.z + 0.16, 0.16);
  let alongSun = dot(rd.xy, sunAz) * domeScale;
  let crossSun = dot(rd.xy, sunPerp) * domeScale;
  let seedOff = nlc.twilight.w * NLC_TWO_PI;
  let drift = nlc.camUp.w * 0.014;

  // Shear-warped dome coordinates (anisotropic 4:1 aspect for classic elongated mesospheric sheets).
  let warp = sin(crossSun * 0.55 + alongSun * 0.35 + seedOff) * 0.45
    + cos(crossSun * 1.15 - alongSun * 0.62 - drift * 0.7) * 0.22;
  let q = vec2<f32>(alongSun * 1.95 + warp + drift, crossSun * 0.52 - drift * 0.35);

  // 1. Broad silvery mesospheric veil (macro envelope gating where wave bands appear).
  let veil = nlcWave(q * vec2<f32>(0.85, 0.95), seedOff);
  let veilMask = smoothstep(0.32, 0.78, veil);
  if (veilMask <= 0.004) {
    return vec4<f32>(0.0);
  }

  // 2. Parallel gravity-wave bands (luminous electric-cyan ribbons).
  let bandPhase = q.x * 2.85 + sin(q.y * 1.7 + seedOff * 0.7) * 1.15 - drift * 1.1;
  let bandWave = 0.5 + 0.5 * sin(bandPhase);
  let bands = bandWave * bandWave * (0.72 + 0.28 * veil);

  // 3. Delicate intersecting herringbone gravity-wave cross-ripples.
  let rippleA = 0.5 + 0.5 * sin(q.x * 5.6 + q.y * 3.8 + warp * 1.6 + drift * 1.4);
  let rippleB = 0.5 + 0.5 * sin(q.x * 4.9 - q.y * 4.4 - warp * 1.2 - drift * 0.9);
  let ripples = rippleA * rippleA * 0.55 + rippleB * rippleB * 0.45;

  let filament = veilMask * (0.34 + 0.44 * bands + 0.28 * ripples);
  if (filament <= 0.005) {
    return vec4<f32>(0.0);
  }

  // Signature electric-cyan -> silver-blue noctilucent spectrum (B > G > R) with hue-preserving HDR cap.
  let coreHighlight = smoothstep(0.52, 0.95, filament);
  let cyanBand = nlcvec3(nlcf16(0.24), nlcf16(0.64), nlcf16(1.00));
  let silverCore = nlcvec3(nlcf16(0.72), nlcf16(0.90), nlcf16(1.00));
  let palette = mix(cyanBand, silverCore, nlcf16(coreHighlight * 0.78));

  let energy = clamp(nlcSafeNonNeg(nlc.twilight.z) * elevEnv * azEnv * filament * 0.42, 0.0, 4.0);
  let capped = nlcClampHdr(vec3<f32>(palette) * energy, nlc.params.y);
  return vec4<f32>(capped, 0.0);
}
