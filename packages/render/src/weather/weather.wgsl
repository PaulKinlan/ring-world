// Screen-anchored GPU precipitation (rain streaks, snow crystals, desert dust),
// near-ground wet-surface sheen, and WCAG-bounded distant storm lightning sky flash.
// When `?flags=weather-coupled` is active (`wu.coupled.x > 0`), upgrades to World-Coupled
// Living Storms: 3D-parallax wind-slanted sheets, directional cloud-to-cloud sheet lightning
// around `flashAz`, atmospheric storm-front horizon darkening, and wet-basin specular sheen.
// Prepended with FRAME_UNIFORMS_WGSL and DEPTH_RECONSTRUCT_WGSL in pass.ts.
// Zero fragment derivatives (`dpdx`/`dpdy`/`fwidth`), dynamic-res safe via `textureDimensions(depthTex)`.

alias wx_f = f32;
alias wx_v2 = vec2<f32>;
alias wx_v3 = vec3<f32>;

// Pipeline specialization overrides: default W_USE_SPEC = false reads runtime uniforms
// (baseline fallback and unit tests); specialized render pipelines set W_USE_SPEC = true
// so Metal/Tint dead-code-eliminates inactive precipitation, wet-sheen, sky-flash, and
// coupled-storm paths.
override W_USE_SPEC: bool = false;
override W_KIND: u32 = 0u;
override W_HAS_WET: bool = false;
override W_HAS_FLASH: bool = false;
override W_IS_COUPLED: bool = false;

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
  // x: coupledStrength [0,1], y: camFwdS, z: camFwdU, w: camPitchRad
  coupled: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> wu: WeatherUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // x: shear, y: fallScale, z: rightWind, w: fwdParallax (hoisted once per triangle).
  @location(0) @interpolate(flat) p0: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VsOut {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;
  let coupled = clamp(wu.coupled.x, 0.0, 1.0);
  let rightWind = wu.windAndEnv.x * wu.camera.y + wu.windAndEnv.y * wu.camera.z;
  let fwdWind = wu.windAndEnv.x * wu.coupled.y + wu.windAndEnv.y * wu.coupled.z;
  let baseShear = clamp(rightWind * 0.022, -0.55, 0.55);
  let pitchCos = cos(wu.coupled.w);
  let pitchSinAbs = abs(sin(wu.coupled.w));
  let coupledShear = clamp(rightWind * 0.028, -0.72, 0.72) * (1.0 - 0.32 * pitchSinAbs);
  let shear = mix(baseShear, coupledShear, coupled);
  let fallScale = mix(1.0, 0.58 + 0.42 * max(pitchCos, 0.15), coupled);
  let fwdParallax = clamp(fwdWind * 0.0022, -0.075, 0.075) * coupled;
  return VsOut(
    vec4<f32>(x, y, 0.0, 1.0),
    vec4<f32>(shear, fallScale, rightWind, fwdParallax),
  );
}

fn wxMixU(baseH: u32, salt: u32) -> u32 {
  var h = baseH ^ (salt * 2246822519u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return h & 0x00ffffffu;
}

fn wxHash21(cell: vec2<i32>, salt: u32) -> f32 {
  let baseH = (bitcast<u32>(cell.x) * 374761393u) ^ (bitcast<u32>(cell.y) * 668265263u);
  return f32(wxMixU(baseH, salt)) * (1.0 / 16777216.0);
}

fn rainLayer(
  uv: vec2<f32>,
  shear: f32,
  t: f32,
  scale: vec2<f32>,
  fallSpeed: f32,
  salt: u32,
) -> wx_f {
  let p = vec2<f32>((uv.x - uv.y * shear) * scale.x, uv.y * scale.y + t * fallSpeed);
  let cid = vec2<i32>(floor(p));
  let baseH = (bitcast<u32>(cid.x) * 374761393u) ^ (bitcast<u32>(cid.y) * 668265263u);
  let h0 = wxMixU(baseH, salt);
  // 0.42 * 16777216 = 7046430.72 -> h0 > 7046430u matches r0 > 0.42 bit-identically.
  if (h0 > 7046430u) {
    return wx_f(0.0);
  }
  let f = fract(p);
  let r1 = f32(wxMixU(baseH, salt ^ 0x9e3779b9u)) * (1.0 / 16777216.0);
  let dx = abs(f.x - (0.2 + 0.6 * r1));
  if (dx >= 0.065) {
    return wx_f(0.0);
  }
  let r0 = wx_f(f32(h0) * (1.0 / 16777216.0));
  let streak = wx_f(1.0 - smoothstep(0.0, 0.065, dx));
  let yFade = sin(wx_f(f.y) * wx_f(3.14159265));
  return streak * yFade * (wx_f(0.45) + wx_f(0.55) * r0);
}

fn snowLayer(
  uv: vec2<f32>,
  shear: f32,
  t: f32,
  scale: vec2<f32>,
  fallSpeed: f32,
  salt: u32,
) -> wx_f {
  let sway = 0.045 * sin(t * 1.4 + uv.y * 5.0 + f32(salt & 7u));
  let p = vec2<f32>((uv.x - uv.y * shear * 0.45 + sway) * scale.x, uv.y * scale.y + t * fallSpeed);
  let cid = vec2<i32>(floor(p));
  let baseH = (bitcast<u32>(cid.x) * 374761393u) ^ (bitcast<u32>(cid.y) * 668265263u);
  let h0 = wxMixU(baseH, salt);
  // 0.34 * 16777216 = 5704253.44 -> h0 > 5704253u matches r0 > 0.34 bit-identically.
  if (h0 > 5704253u) {
    return wx_f(0.0);
  }
  let f = fract(p) - vec2<f32>(0.5, 0.5);
  let r0 = f32(h0) * (1.0 / 16777216.0);
  let r1 = f32(wxMixU(baseH, salt ^ 0x85ebca6bu)) * (1.0 / 16777216.0);
  let d = f - vec2<f32>(r0 - 0.17, r1 - 0.5) * 0.36;
  let dist2 = dot(d, d);
  if (dist2 >= 0.0256) {
    return wx_f(0.0);
  }
  let dist = sqrt(dist2);
  return wx_f(1.0 - smoothstep(0.02, 0.16, dist)) * (wx_f(0.5) + wx_f(0.5) * wx_f(r1));
}

fn dustLayer(
  uv: vec2<f32>,
  crossWind: f32,
  t: f32,
  scale: vec2<f32>,
  salt: u32,
) -> wx_f {
  let dir = select(-1.0, 1.0, crossWind >= 0.0);
  let p = vec2<f32>(uv.x * scale.x - dir * t * 3.6, (uv.y + sin(uv.x * 4.0 + t * 0.7) * 0.03) * scale.y);
  let fl = floor(p);
  let i = vec2<i32>(i32(fl.x), i32(fl.y));
  let u = wx_v2(fract(p));
  let s = u * u * (wx_v2(wx_f(3.0)) - wx_f(2.0) * u);
  let a = wx_f(wxHash21(i, salt));
  let b = wx_f(wxHash21(i + vec2<i32>(1, 0), salt));
  let c = wx_f(wxHash21(i + vec2<i32>(0, 1), salt));
  let d = wx_f(wxHash21(i + vec2<i32>(1, 1), salt));
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let kind = select(u32(max(wu.metrics.x + 0.5, 0.0)), W_KIND, W_USE_SPEC);
  let precipRate = wx_f(wu.metrics.y);
  let wetSurface = wx_f(select(wu.metrics.z, select(0.0, wu.metrics.z, W_HAS_WET), W_USE_SPEC));
  let flash = wx_f(select(wu.metrics.w, select(0.0, wu.metrics.w, W_HAS_FLASH), W_USE_SPEC));
  let rawCoupled = clamp(wu.coupled.x, 0.0, 1.0);
  let isCoupled = select(rawCoupled > 1e-4, W_IS_COUPLED, W_USE_SPEC);
  let coupled = select(0.0, rawCoupled, isCoupled);
  let coupledH = wx_f(coupled);
  let stormIntensity = wx_f(wu.storm.x);
  let hasCoupledFront = isCoupled && stormIntensity > wx_f(1e-4);
  if (precipRate <= wx_f(1e-4) && wetSurface <= wx_f(1e-4) && flash <= wx_f(1e-4) && !hasCoupledFront) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let invDims = 1.0 / max(vec2<f32>(dims), vec2<f32>(1.0));
  let uv = in.pos.xy * invDims;
  if (W_USE_SPEC && W_KIND == 3u && !W_HAS_WET && !W_HAS_FLASH && !W_IS_COUPLED && (1.0 - uv.y) >= 0.92) {
    return vec4<f32>(0.0);
  }
  let coord = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
  let depth = textureLoad(depthTex, coord, 0);
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);

  let hasSolid = depth > 1e-6;
  var dist2 = 1e18;
  var dist = 1e9;
  var rel = vec3<f32>(0.0, 1.0, 0.0);
  let needRel = !W_USE_SPEC || W_HAS_WET || W_KIND != 0u || W_IS_COUPLED;
  let needDist = !W_USE_SPEC || W_HAS_WET || W_IS_COUPLED || W_KIND == 3u;
  if (hasSolid && needRel) {
    rel = unprojectReversedZ(ndc, depth, frame.invViewProj);
    dist2 = dot(rel, rel);
    if (needDist) {
      dist = sqrt(dist2);
    }
  }

  // Reconstruct pixel world ray direction when coupled storms need directional azimuth alignment.
  var rayDir = wx_v3(wx_f(wu.coupled.y), wx_f(wu.coupled.z), wx_f(0.0));
  var stormAzAlign = wx_f(0.5);
  if (isCoupled) {
    var rd = vec3<f32>(wu.coupled.y, wu.coupled.z, 0.0);
    if (hasSolid && dist > 1e-4) {
      rd = rel / dist;
    } else {
      let farClip = frame.invViewProj * vec4<f32>(ndc, 1e-4, 1.0);
      if (abs(farClip.w) > 1e-12) {
        let farDir = farClip.xyz * select(-1.0, 1.0, farClip.w > 0.0);
        let farLen2 = dot(farDir, farDir);
        if (farLen2 > 1e-12) {
          rd = farDir * inverseSqrt(farLen2);
        }
      }
    }
    rayDir = wx_v3(rd);
    let hLen2 = dot(rd.xy, rd.xy);
    if (hLen2 > 1e-8) {
      let rayHoriz = rd.xy * inverseSqrt(hLen2);
      let azDot = dot(rayHoriz, wu.storm.yz);
      stormAzAlign = clamp(wx_f(azDot * 0.5 + 0.5), wx_f(0.0), wx_f(1.0));
    }
  }

  let shear = in.p0.x;
  let fallScale = in.p0.y;
  let rightWind = in.p0.z;
  let fwdParallax = in.p0.w;
  let t = wu.windAndEnv.w;
  let tint = wx_v3(wu.tint.xyz);

  var outRgb = wx_v3(wx_f(0.0));
  var outAlpha = wx_f(0.0);

  // 0. World-coupled atmospheric storm-front horizon darkening & looming squall curtain.
  if (hasCoupledFront && (!hasSolid || dist > 280.0)) {
    let frontFocus = stormAzAlign * stormAzAlign;
    let farMask = select(wx_f(smoothstep(280.0, 1400.0, dist)), wx_f(1.0), !hasSolid);
    let horizonBand =
      smoothstep(wx_f(-0.10), wx_f(0.06), rayDir.z) * (wx_f(1.0) - smoothstep(wx_f(0.18), wx_f(0.62), rayDir.z));
    let squallCurtain =
      smoothstep(wx_f(0.0), wx_f(0.16), wx_f(0.16) - abs(rayDir.z - wx_f(0.06))) * frontFocus * (wx_f(0.55) + wx_f(0.45) * wx_f(wu.tint.w));
    let frontAlpha = clamp(
      stormIntensity * coupledH * farMask * (horizonBand * (wx_f(0.28) + wx_f(0.72) * frontFocus) * wx_f(0.34) + squallCurtain * wx_f(0.14)),
      wx_f(0.0),
      wx_f(0.42),
    );
    let slateCol = wx_v3(wx_f(0.045), wx_f(0.065), wx_f(0.105)) * (wx_v3(wx_f(0.5)) + wx_f(0.5) * tint);
    outRgb += slateCol * frontAlpha;
    outAlpha = clamp(outAlpha + frontAlpha, wx_f(0.0), wx_f(0.55));
  }

  // 1. Wet-surface ground sheen, lowland wet-basin specular modulation, and dark specular damping.
  // Local camera-relative ring coordinates are Z-up (+X = +s, +Y = +u, +Z = +h).
  let wetMaxDist = mix(140.0, 220.0, coupled);
  if ((!W_USE_SPEC || W_HAS_WET) && hasSolid && wetSurface > wx_f(1e-4) && dist < wetMaxDist && dist > 0.1) {
    let distFade = wx_f(1.0 - smoothstep(25.0, wetMaxDist, dist));
    let viewDir = rel / dist;
    let omz = clamp(1.0 - abs(viewDir.z), 0.0, 1.0);
    let grazing = wx_f(select(0.0, pow(max(omz, 1e-6), 2.2), omz > 1e-6));
    let ripple = wx_f(0.75 + 0.25 * sin(rel.x * 1.3 + rel.y * 1.1 + t * 5.5));
    var coupledBasinBoost = wx_f(1.0);
    var basinMask = wx_f(0.0);
    if (isCoupled) {
      let worldH = wu.camera.x + rel.z;
      basinMask = wx_f(1.0 - smoothstep(18.0, 170.0, max(worldH, 0.0)));
      coupledBasinBoost = wx_f(1.0) + coupledH * (wx_f(0.55) * basinMask + wx_f(0.22) * stormAzAlign);
    }
    let sheen = wetSurface * distFade * grazing * wx_f(wu.storm.w) * ripple * coupledBasinBoost;
    let wetDark = wetSurface * distFade * (wx_f(0.16) + coupledH * wx_f(0.09) * basinMask);
    // Slight wet albedo darkening mixed cleanly with forward star/sky & lightning wet glint.
    outAlpha = clamp(outAlpha + wetDark, wx_f(0.0), wx_f(0.50));
    var specCol = tint * wx_f(0.45);
    if (isCoupled && (!W_USE_SPEC || W_HAS_FLASH)) {
      let flashSpecular = wx_v3(wx_f(0.76), wx_f(0.85), wx_f(1.0)) * (flash * coupledH * (wx_f(0.45) + wx_f(0.95) * stormAzAlign * stormAzAlign) * wx_f(1.25));
      specCol += flashSpecular;
    }
    outRgb += specCol * sheen;
  }

  // 2. Parallax screen-anchored precipitation sheets occluded by closer solid geometry.
  if ((!W_USE_SPEC || W_KIND != 0u) && kind != 0u && precipRate > wx_f(1e-4)) {
    var sheetAccum = wx_f(0.0);
    var uvNear = uv;
    var uvMid = uv;
    var gustWave = wx_f(1.0);
    if (isCoupled) {
      let centered = uv - vec2<f32>(0.5, 0.5);
      uvNear = uv + centered * fwdParallax;
      uvMid = uv + centered * (fwdParallax * 0.55);
      gustWave = mix(wx_f(1.0), wx_f(0.84 + 0.16 * sin(t * 1.7 + uv.x * 3.4 - rightWind * 0.08)), coupledH);
    }

    if (kind == 1u) {
      if (!hasSolid || dist2 > 20.25) {
        sheetAccum += wx_f(0.48) * rainLayer(uvNear, shear, t, vec2<f32>(74.0, 7.5 * fallScale), 4.2 * fallScale, 11u);
      }
      if (!hasSolid || dist2 > 121.0) {
        sheetAccum += wx_f(0.34) * rainLayer(uvMid + vec2<f32>(0.37, 0.19), shear * 0.9, t, vec2<f32>(118.0, 12.0 * fallScale), 3.1 * fallScale, 29u);
      }
      if (!hasSolid || dist2 > 484.0) {
        sheetAccum += wx_f(0.22) * rainLayer(uv + vec2<f32>(0.61, 0.53), shear * 0.8, t, vec2<f32>(168.0, 18.0 * fallScale), 2.3 * fallScale, 53u);
      }
      if (isCoupled && (!hasSolid || dist2 > 1764.0)) {
        sheetAccum += wx_f(0.14) * coupledH * rainLayer(uv + vec2<f32>(0.19, 0.77), shear * 0.68, t, vec2<f32>(224.0, 24.0 * fallScale), 1.7 * fallScale, 89u);
      }
      let streak = clamp(sheetAccum * precipRate * gustWave, wx_f(0.0), wx_f(0.56));
      var flashRainBoost = wx_f(1.0);
      if (isCoupled && (!W_USE_SPEC || W_HAS_FLASH)) {
        flashRainBoost = wx_f(1.0) + flash * coupledH * (wx_f(1.2) + wx_f(2.4) * stormAzAlign * stormAzAlign);
      }
      outRgb += tint * streak * wx_f(1.15) * flashRainBoost;
      outAlpha = max(outAlpha, streak * wx_f(0.65));
    } else if (kind == 2u) {
      if (!hasSolid || dist2 > 20.25) {
        sheetAccum += wx_f(0.50) * snowLayer(uvNear, shear, t, vec2<f32>(26.0, 15.0 * fallScale), 0.75 * fallScale, 17u);
      }
      if (!hasSolid || dist2 > 121.0) {
        sheetAccum += wx_f(0.35) * snowLayer(uvMid + vec2<f32>(0.29, 0.41), shear * 0.85, t, vec2<f32>(42.0, 24.0 * fallScale), 0.52 * fallScale, 41u);
      }
      if (!hasSolid || dist2 > 484.0) {
        sheetAccum += wx_f(0.22) * snowLayer(uv + vec2<f32>(0.73, 0.13), shear * 0.7, t, vec2<f32>(66.0, 36.0 * fallScale), 0.38 * fallScale, 79u);
      }
      if (isCoupled && (!hasSolid || dist2 > 1764.0)) {
        sheetAccum += wx_f(0.14) * coupledH * snowLayer(uv + vec2<f32>(0.11, 0.63), shear * 0.55, t, vec2<f32>(92.0, 48.0 * fallScale), 0.28 * fallScale, 131u);
      }
      let flake = clamp(sheetAccum * precipRate * gustWave, wx_f(0.0), wx_f(0.60));
      outRgb += tint * flake;
      outAlpha = max(outAlpha, flake * wx_f(0.72));
    } else if (kind == 3u) {
      let lowBand = 1.0 - smoothstep(0.35, 0.92, 1.0 - uv.y);
      // Grit is exactly 0 outside the low band and unused within 3.5 m of solid ground, so skip
      // both noise layers there.
      if (lowBand > 0.0 && (!hasSolid || dist > 3.5)) {
        let dA = dustLayer(uvNear, rightWind, t, vec2<f32>(7.0, 4.5), 101u);
        let dB = dustLayer(uvMid + vec2<f32>(0.41, 0.27), rightWind * 0.7, t * 0.75, vec2<f32>(13.0, 8.0), 151u);
        let grit = clamp((wx_f(0.55) * dA + wx_f(0.45) * dB) * wx_f(lowBand) * precipRate * gustWave * wx_f(0.38), wx_f(0.0), wx_f(0.44));
        outRgb += tint * grit;
        outAlpha = max(outAlpha, grit * wx_f(0.78));
      }
    }
  }

  // 3. WCAG 2.2 SC 2.3.1-bounded distant sky/horizon lightning pulse & directional sheet illumination.
  if ((!W_USE_SPEC || W_HAS_FLASH) && flash > wx_f(1e-4)) {
    let skyMask = select(wx_f(0.24), wx_f(1.0), !hasSolid);
    let upperSky = smoothstep(wx_f(0.0), wx_f(0.75), wx_f(1.0 - uv.y));
    let baseFlash = wx_v3(wx_f(0.78), wx_f(0.86), wx_f(1.0)) * flash * skyMask * (wx_f(0.35) + wx_f(0.65) * upperSky);
    if (isCoupled) {
      let azCone = stormAzAlign * stormAzAlign * stormAzAlign;
      let anvilBand =
        smoothstep(wx_f(-0.02), wx_f(0.14), rayDir.z) * (wx_f(1.0) - smoothstep(wx_f(0.26), wx_f(0.68), rayDir.z));
      let directionalScale = (wx_f(0.28) + wx_f(1.15) * azCone) * (wx_f(0.55) + wx_f(0.65) * anvilBand);
      let sheetColor = wx_v3(wx_f(0.74), wx_f(0.84), wx_f(1.0)) * flash * skyMask * directionalScale;
      outRgb += mix(baseFlash, sheetColor, coupledH);
    } else {
      outRgb += baseFlash;
    }
  }

  return vec4<f32>(vec3<f32>(outRgb), f32(clamp(outAlpha, wx_f(0.0), wx_f(0.85))));
}
