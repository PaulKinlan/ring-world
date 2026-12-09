// Screen-anchored GPU precipitation (rain streaks, snow crystals, desert dust),
// near-ground wet-surface sheen, and WCAG-bounded distant storm lightning sky flash.
// Prepended with FRAME_UNIFORMS_WGSL and DEPTH_RECONSTRUCT_WGSL in pass.ts.
// Zero fragment derivatives (`dpdx`/`dpdy`/`fwidth`), dynamic-res safe via `textureDimensions(depthTex)`.

// Pipeline specialization overrides: default W_USE_SPEC = false reads runtime uniforms
// (baseline fallback and unit tests); specialized render pipelines set W_USE_SPEC = true
// so Metal/Tint dead-code-eliminates inactive precipitation, wet-sheen, and sky-flash paths.
override W_USE_SPEC: bool = false;
override W_KIND: u32 = 0u;
override W_HAS_WET: bool = false;
override W_HAS_FLASH: bool = false;

struct WeatherUniforms {
  // x: kind (0=none, 1=rain, 2=snow, 3=dust), y: precipRate [0,1], z: wetSurface [0,1], w: lightningFlash [0,0.18]
  metrics: vec4<f32>,
  // x: windS_mps, y: windU_mps, z: airDensity, w: wrappedTimeS [0, 3600)
  windAndEnv: vec4<f32>,
  // x: camHeightM, y: camRightS, z: camRightU, w: seedUnit [0,1)
  camera: vec4<f32>,
  // xyz: star-coupled precip tint, w: hazeStrength [0,1]
  tint: vec4<f32>,
  // x: stormIntensity, y: flashAzCos, z: flashAzSin, w: rainSheen
  storm: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> wu: WeatherUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

fn wxHash21(cell: vec2<i32>, salt: u32) -> f32 {
  let ux = bitcast<u32>(cell.x);
  let uy = bitcast<u32>(cell.y);
  var h = (ux * 374761393u) ^ (uy * 668265263u) ^ (salt * 2246822519u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) / 16777216.0;
}

fn rainLayer(
  uv: vec2<f32>,
  shear: f32,
  t: f32,
  scale: vec2<f32>,
  fallSpeed: f32,
  salt: u32,
) -> f32 {
  let p = vec2<f32>((uv.x - uv.y * shear) * scale.x, uv.y * scale.y + t * fallSpeed);
  let cid = vec2<i32>(floor(p));
  let f = fract(p);
  let r0 = wxHash21(cid, salt);
  if (r0 > 0.42) {
    return 0.0;
  }
  let r1 = wxHash21(cid, salt ^ 0x9e3779b9u);
  let xPos = 0.2 + 0.6 * r1;
  let dx = abs(f.x - xPos);
  if (dx >= 0.065) {
    return 0.0;
  }
  let streak = 1.0 - smoothstep(0.0, 0.065, dx);
  let yFade = sin(clamp(f.y, 0.0, 1.0) * 3.14159265);
  return streak * yFade * (0.45 + 0.55 * r0);
}

fn snowLayer(
  uv: vec2<f32>,
  shear: f32,
  t: f32,
  scale: vec2<f32>,
  fallSpeed: f32,
  salt: u32,
) -> f32 {
  let sway = 0.045 * sin(t * 1.4 + uv.y * 5.0 + f32(salt & 7u));
  let p = vec2<f32>((uv.x - uv.y * shear * 0.45 + sway) * scale.x, uv.y * scale.y + t * fallSpeed);
  let cid = vec2<i32>(floor(p));
  let f = fract(p) - vec2<f32>(0.5, 0.5);
  let r0 = wxHash21(cid, salt);
  if (r0 > 0.34) {
    return 0.0;
  }
  let r1 = wxHash21(cid, salt ^ 0x85ebca6bu);
  let d = f - vec2<f32>(r0 - 0.17, r1 - 0.5) * 0.36;
  let dist2 = dot(d, d);
  if (dist2 >= 0.0256) {
    return 0.0;
  }
  let dist = sqrt(dist2);
  return (1.0 - smoothstep(0.02, 0.16, dist)) * (0.5 + 0.5 * r1);
}

fn dustLayer(
  uv: vec2<f32>,
  crossWind: f32,
  t: f32,
  scale: vec2<f32>,
  salt: u32,
) -> f32 {
  let dir = select(-1.0, 1.0, crossWind >= 0.0);
  let p = vec2<f32>(uv.x * scale.x - dir * t * 3.6, (uv.y + sin(uv.x * 4.0 + t * 0.7) * 0.03) * scale.y);
  let f = floor(p);
  let i = vec2<i32>(i32(f.x), i32(f.y));
  let u = fract(p);
  let s = u * u * (3.0 - 2.0 * u);
  let a = wxHash21(i, salt);
  let b = wxHash21(i + vec2<i32>(1, 0), salt);
  let c = wxHash21(i + vec2<i32>(0, 1), salt);
  let d = wxHash21(i + vec2<i32>(1, 1), salt);
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

@fragment
fn fs(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let kind = select(u32(max(wu.metrics.x + 0.5, 0.0)), W_KIND, W_USE_SPEC);
  let precipRate = wu.metrics.y;
  let wetSurface = select(wu.metrics.z, select(0.0, wu.metrics.z, W_HAS_WET), W_USE_SPEC);
  let flash = select(wu.metrics.w, select(0.0, wu.metrics.w, W_HAS_FLASH), W_USE_SPEC);
  if (precipRate <= 1e-4 && wetSurface <= 1e-4 && flash <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let invDims = 1.0 / max(vec2<f32>(dims), vec2<f32>(1.0));
  let uv = fragPos.xy * invDims;
  if (W_USE_SPEC && W_KIND == 3u && !W_HAS_WET && !W_HAS_FLASH && (1.0 - uv.y) >= 0.92) {
    return vec4<f32>(0.0);
  }
  let coord = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
  let depth = textureLoad(depthTex, coord, 0);
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);

  var hasSolid = depth > 1e-6;
  var dist = 1e9;
  var rel = vec3<f32>(0.0, 1.0, 0.0);
  if (hasSolid && (!W_USE_SPEC || W_HAS_WET || W_KIND != 0u)) {
    rel = unprojectReversedZ(ndc, depth, frame.invViewProj);
    dist = length(rel);
  }

  let t = wu.windAndEnv.w;
  let rightWind = wu.windAndEnv.x * wu.camera.y + wu.windAndEnv.y * wu.camera.z;
  let shear = clamp(rightWind * 0.022, -0.55, 0.55);

  var outRgb = vec3<f32>(0.0);
  var outAlpha = 0.0;

  // 1. Wet-surface ground sheen & dark specular damping on nearby opaque terrain (<= 140 m).
  // Ringworld local camera-relative coordinates are Z-up (+X = +s, +Y = +u, +Z = +h).
  if ((!W_USE_SPEC || W_HAS_WET) && hasSolid && wetSurface > 1e-4 && dist < 140.0 && dist > 0.1) {
    let distFade = 1.0 - smoothstep(25.0, 140.0, dist);
    let viewDir = rel / dist;
    let omz = clamp(1.0 - abs(viewDir.z), 0.0, 1.0);
    let grazing = select(0.0, pow(max(omz, 1e-6), 2.2), omz > 1e-6);
    let ripple = 0.75 + 0.25 * sin(rel.x * 1.3 + rel.y * 1.1 + t * 5.5);
    let sheen = wetSurface * distFade * grazing * wu.storm.w * ripple;
    // Slight wet albedo darkening mixed cleanly with forward star/sky wet glint.
    outAlpha = clamp(outAlpha + wetSurface * distFade * 0.16, 0.0, 0.45);
    outRgb += wu.tint.xyz * sheen * 0.45;
  }

  // 2. Three parallax screen-anchored precipitation sheets occluded by closer solid geometry.
  if ((!W_USE_SPEC || W_KIND != 0u) && kind != 0u && precipRate > 1e-4) {
    var sheetAccum = 0.0;
    let d0 = 4.5;
    let d1 = 11.0;
    let d2 = 22.0;

    if (kind == 1u) {
      if (!hasSolid || dist > d0) {
        sheetAccum += 0.48 * rainLayer(uv, shear, t, vec2<f32>(74.0, 7.5), 4.2, 11u);
      }
      if (!hasSolid || dist > d1) {
        sheetAccum += 0.34 * rainLayer(uv + vec2<f32>(0.37, 0.19), shear * 0.9, t, vec2<f32>(118.0, 12.0), 3.1, 29u);
      }
      if (!hasSolid || dist > d2) {
        sheetAccum += 0.22 * rainLayer(uv + vec2<f32>(0.61, 0.53), shear * 0.8, t, vec2<f32>(168.0, 18.0), 2.3, 53u);
      }
      let streak = clamp(sheetAccum * precipRate, 0.0, 0.52);
      outRgb += wu.tint.xyz * streak * 1.15;
      outAlpha = max(outAlpha, streak * 0.65);
    } else if (kind == 2u) {
      if (!hasSolid || dist > d0) {
        sheetAccum += 0.50 * snowLayer(uv, shear, t, vec2<f32>(26.0, 15.0), 0.75, 17u);
      }
      if (!hasSolid || dist > d1) {
        sheetAccum += 0.35 * snowLayer(uv + vec2<f32>(0.29, 0.41), shear * 0.85, t, vec2<f32>(42.0, 24.0), 0.52, 41u);
      }
      if (!hasSolid || dist > d2) {
        sheetAccum += 0.22 * snowLayer(uv + vec2<f32>(0.73, 0.13), shear * 0.7, t, vec2<f32>(66.0, 36.0), 0.38, 79u);
      }
      let flake = clamp(sheetAccum * precipRate, 0.0, 0.58);
      outRgb += wu.tint.xyz * flake;
      outAlpha = max(outAlpha, flake * 0.72);
    } else if (kind == 3u) {
      let lowBand = 1.0 - smoothstep(0.35, 0.92, 1.0 - uv.y);
      // Grit is exactly 0 outside the low band and unused within 3.5 m of solid ground, so skip
      // both noise layers there.
      if (lowBand > 0.0 && (!hasSolid || dist > 3.5)) {
        let dA = dustLayer(uv, rightWind, t, vec2<f32>(7.0, 4.5), 101u);
        let dB = dustLayer(uv + vec2<f32>(0.41, 0.27), rightWind * 0.7, t * 0.75, vec2<f32>(13.0, 8.0), 151u);
        let grit = clamp((0.55 * dA + 0.45 * dB) * lowBand * precipRate * 0.38, 0.0, 0.42);
        outRgb += wu.tint.xyz * grit;
        outAlpha = max(outAlpha, grit * 0.78);
      }
    }
  }

  // 3. WCAG 2.2 SC 2.3.1-bounded distant sky/horizon lightning pulse.
  if ((!W_USE_SPEC || W_HAS_FLASH) && flash > 1e-4) {
    let skyMask = select(0.24, 1.0, !hasSolid);
    let upperSky = smoothstep(0.0, 0.75, 1.0 - uv.y);
    let flashColor = vec3<f32>(0.78, 0.86, 1.0) * flash * skyMask * (0.35 + 0.65 * upperSky);
    outRgb += flashColor;
  }

  return vec4<f32>(outRgb, clamp(outAlpha, 0.0, 0.85));
}
