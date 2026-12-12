// Screen-anchored GPU precipitation (rain streaks, snow crystals, desert dust),
// near-ground wet-surface sheen, and WCAG-bounded distant storm lightning sky flash.
// When `?flags=weather-coupled` is active (`wu.coupled.x > 0`), upgrades to World-Coupled
// Living Storms: 3D-parallax wind-slanted sheets, directional cloud-to-cloud sheet lightning
// around `flashAz`, atmospheric storm-front horizon darkening, and wet-basin specular sheen.
// Prepended with FRAME_UNIFORMS_WGSL and DEPTH_RECONSTRUCT_WGSL in pass.ts.
// Dual shader-f16 (wf16 / wvec3) + f32 fallback: depth unprojection, screen UVs, rayDir,
// hashes & coordinates stay f32; fragment catchlight, sheen, tint & HDR cap use wf16 / wvec3.
// Zero pow(), zero fragment derivatives (`dpdx`/`dpdy`/`fwidth`), dynamic-res safe via `textureDimensions(depthTex)`.

const WEATHER_HDR_CAP_F32: f32 = 1.6;
const WEATHER_HDR_CAP: wf16 = wf16(1.6);

fn wxSafeNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let lenSq = dot(v, v);
  let ok = lenSq > 1e-12 && lenSq <= 1e20;
  return select(fallback, v * inverseSqrt(max(lenSq, 1e-12)), ok);
}

fn wxSafeF16Vec3(v: vec3<f32>) -> wvec3 {
  let okX = v.x >= -65504.0 && v.x <= 65504.0;
  let okY = v.y >= -65504.0 && v.y <= 65504.0;
  let okZ = v.z >= -65504.0 && v.z <= 65504.0;
  let safe = vec3<f32>(
    select(0.0, clamp(v.x, -65504.0, 65504.0), okX),
    select(0.0, clamp(v.y, -65504.0, 65504.0), okY),
    select(0.0, clamp(v.z, -65504.0, 65504.0), okZ),
  );
  return wvec3(safe);
}

fn clampWeatherHdr(rgb: wvec3) -> wvec3 {
  let c = vec3<f32>(rgb);
  let okR = c.r >= 0.0 && c.r <= 1e20;
  let okG = c.g >= 0.0 && c.g <= 1e20;
  let okB = c.b >= 0.0 && c.b <= 1e20;
  let safeRgb = vec3<f32>(
    select(0.0, c.r, okR),
    select(0.0, c.g, okG),
    select(0.0, c.b, okB),
  );
  let peak = max(safeRgb.r, max(safeRgb.g, safeRgb.b));
  let scale = select(1.0, WEATHER_HDR_CAP_F32 / max(peak, 1e-6), peak > WEATHER_HDR_CAP_F32);
  return wvec3(safeRgb * scale);
}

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
  // x: coupledStrength [0,1], y: camFwdS, z: camFwdU, w: camPitchRad
  coupled: vec4<f32>,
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
  if (r0 > 0.30) {
    return 0.0;
  }
  let r1 = wxHash21(cid, salt ^ 0x9e3779b9u);
  let xPos = 0.2 + 0.6 * r1;
  let dx = abs(f.x - xPos);
  if (dx >= 0.038) {
    return 0.0;
  }
  let streak = 1.0 - smoothstep(0.0, 0.038, dx);
  let yFade = sin(clamp(f.y, 0.0, 1.0) * 3.14159265);
  return streak * yFade * (0.40 + 0.60 * r0);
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
  if (r0 > 0.22) {
    return 0.0;
  }
  let r1 = wxHash21(cid, salt ^ 0x85ebca6bu);
  let d = f - vec2<f32>(r0 - 0.11, r1 - 0.5) * 0.42;
  let dist2 = dot(d, d);
  if (dist2 >= 0.0081) {
    return 0.0;
  }
  let dist = sqrt(dist2);
  return (1.0 - smoothstep(0.012, 0.09, dist)) * (0.45 + 0.55 * r1);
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
  let stormIntensity = wu.storm.x;
  let coupled = clamp(wu.coupled.x, 0.0, 1.0);
  let hasCoupledFront = coupled > 1e-4 && stormIntensity > 1e-4;
  if (precipRate <= 1e-4 && wetSurface <= 1e-4 && flash <= 1e-4 && !hasCoupledFront) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let invDims = 1.0 / max(vec2<f32>(dims), vec2<f32>(1.0));
  let uv = fragPos.xy * invDims;
  if (W_USE_SPEC && W_KIND == 3u && !W_HAS_WET && !W_HAS_FLASH && !hasCoupledFront && (1.0 - uv.y) >= 0.92) {
    return vec4<f32>(0.0);
  }
  let coord = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
  let depth = textureLoad(depthTex, coord, 0);
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);

  var hasSolid = depth > 1e-6;
  var dist = 1e9;
  var rel = vec3<f32>(0.0, 1.0, 0.0);
  if (hasSolid && (!W_USE_SPEC || W_HAS_WET || W_KIND != 0u || hasCoupledFront)) {
    rel = unprojectReversedZ(ndc, depth, frame.invViewProj);
    dist = length(rel);
  }

  // Reconstruct pixel world ray direction when coupled storms need directional azimuth alignment.
  var rayDir = vec3<f32>(wu.coupled.y, wu.coupled.z, 0.0);
  var stormAzAlign = 0.5;
  if (coupled > 1e-4) {
    if (hasSolid && dist > 1e-4) {
      rayDir = rel / dist;
    } else {
      let farRel = unprojectReversedZ(ndc, 1e-4, frame.invViewProj);
      let farLen = length(farRel);
      if (farLen > 1e-4) {
        rayDir = farRel / farLen;
      }
    }
    let hLen = length(rayDir.xy);
    if (hLen > 1e-4) {
      let rayHoriz = rayDir.xy / hLen;
      let azDot = dot(rayHoriz, wu.storm.yz);
      stormAzAlign = clamp(azDot * 0.5 + 0.5, 0.0, 1.0);
    }
  }

  let t = wu.windAndEnv.w;
  let rightWind = wu.windAndEnv.x * wu.camera.y + wu.windAndEnv.y * wu.camera.z;
  let fwdWind = wu.windAndEnv.x * wu.coupled.y + wu.windAndEnv.y * wu.coupled.z;
  let baseShear = clamp(rightWind * 0.022, -0.55, 0.55);
  let pitchCos = cos(wu.coupled.w);
  let pitchSinAbs = abs(sin(wu.coupled.w));
  let coupledShear = clamp(rightWind * 0.028, -0.72, 0.72) * (1.0 - 0.32 * pitchSinAbs);
  let shear = mix(baseShear, coupledShear, coupled);
  let fallScale = mix(1.0, 0.58 + 0.42 * max(pitchCos, 0.15), coupled);

  var outRgb = wvec3(wf16(0.0));
  var outAlpha = wf16(0.0);
  let tintH = wxSafeF16Vec3(wu.tint.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let starColH = wxSafeF16Vec3(max(frame.sunColor.rgb, vec3<f32>(0.25, 0.25, 0.25)));

  // 0. World-coupled atmospheric storm-front horizon darkening & looming squall curtain.
  if (hasCoupledFront && (!hasSolid || dist > 280.0)) {
    let frontFocus = stormAzAlign * stormAzAlign;
    let farMask = select(smoothstep(280.0, 1400.0, dist), 1.0, !hasSolid);
    let horizonBand =
      smoothstep(-0.10, 0.06, rayDir.z) * (1.0 - smoothstep(0.18, 0.62, rayDir.z));
    let squallCurtain =
      smoothstep(0.0, 0.16, 0.16 - abs(rayDir.z - 0.06)) * frontFocus * (0.55 + 0.45 * wu.tint.w);
    let frontAlpha = wf16(clamp(
      stormIntensity * coupled * farMask * (horizonBand * (0.28 + 0.72 * frontFocus) * 0.34 + squallCurtain * 0.14),
      0.0,
      0.42,
    ));
    let slateCol = wvec3(wf16(0.045), wf16(0.065), wf16(0.105)) * (wvec3(wf16(0.5)) + tintH * wf16(0.5));
    outRgb += slateCol * frontAlpha;
    outAlpha = clamp(outAlpha + frontAlpha, wf16(0.0), wf16(0.55));
  }

  // 1. Wet-surface ground sheen, lowland wet-basin specular modulation, and dark specular damping.
  // Ringworld local camera-relative coordinates are Z-up (+X = +s, +Y = +u, +Z = +h).
  let wetMaxDist = mix(140.0, 220.0, coupled);
  if ((!W_USE_SPEC || W_HAS_WET) && hasSolid && wetSurface > 1e-4 && dist < wetMaxDist && dist > 0.1) {
    let distFade = 1.0 - smoothstep(25.0, wetMaxDist, dist);
    let viewDir = rel / dist;
    let omz = clamp(1.0 - abs(viewDir.z), 0.0, 1.0);
    // Power-free grazing curve matching omz^2.2 cleanly with zero pow().
    let grazing = omz * omz * (0.82 + 0.18 * omz);
    let ripple = 0.75 + 0.25 * sin(rel.x * 1.3 + rel.y * 1.1 + t * 5.5);
    let worldH = wu.camera.x + rel.z;
    let basinMask = 1.0 - smoothstep(18.0, 170.0, max(worldH, 0.0));
    let coupledBasinBoost = 1.0 + coupled * (0.55 * basinMask + 0.22 * stormAzAlign);
    let sheen = wf16(wetSurface * distFade * grazing * wu.storm.w * ripple * coupledBasinBoost);
    let wetDark = wf16(wetSurface * distFade * (0.16 + coupled * 0.09 * basinMask));
    // Slight wet albedo darkening mixed cleanly with forward star/sky & lightning wet glint.
    outAlpha = clamp(outAlpha + wetDark, wf16(0.0), wf16(0.50));
    let flashSpecular =
      wvec3(wf16(0.76), wf16(0.85), wf16(1.0)) *
      wf16(flash * coupled * (0.45 + 0.95 * stormAzAlign * stormAzAlign) * 1.25);
    outRgb += (tintH * wf16(0.45) + flashSpecular) * sheen;
  }

  // 2. Parallax screen-anchored precipitation sheets occluded by closer solid geometry.
  if ((!W_USE_SPEC || W_KIND != 0u) && kind != 0u && precipRate > 1e-4) {
    var sheetAccum = 0.0;
    let d0 = 4.5;
    let d1 = 11.0;
    let d2 = 22.0;
    let d3 = 42.0;
    let centered = uv - vec2<f32>(0.5, 0.5);
    let fwdParallax = clamp(fwdWind * 0.0022, -0.075, 0.075) * coupled;
    let uvNear = uv + centered * fwdParallax;
    let uvMid = uv + centered * (fwdParallax * 0.55);
    let gustWave = mix(1.0, 0.84 + 0.16 * sin(t * 1.7 + uv.x * 3.4 - rightWind * 0.08), coupled);

    // Power-free star-tinted forward-scatter raindrop & snowflake catchlight (0 at night).
    let sunDirUnit = wxSafeNorm3(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
    let camViewUnit = wxSafeNorm3(
      vec3<f32>(wu.coupled.y, wu.coupled.z, sin(wu.coupled.w)),
      vec3<f32>(1.0, 0.0, 0.0),
    );
    let fwdCos = clamp(dot(camViewUnit, sunDirUnit), 0.0, 1.0);
    let fwd2 = fwdCos * fwdCos;
    let starCatchlight = wf16((0.12 + 0.34 * fwd2 * fwd2) * sunVis);
    let dayFactor = smoothstep(0.0, 0.25, sunVis);
    let precipLight = min(wf16(1.25), wf16(0.16 + 0.84 * dayFactor + clamp(flash * 3.5, 0.0, 0.65)));
    let nightAlphaScale = wf16(0.55 + 0.45 * dayFactor);

    if (kind == 1u) {
      if (!hasSolid || dist > d0) {
        sheetAccum += 0.30 * rainLayer(uvNear, shear, t, vec2<f32>(86.0, 8.5 * fallScale), 4.2 * fallScale, 11u);
      }
      if (!hasSolid || dist > d1) {
        sheetAccum += 0.22 * rainLayer(uvMid + vec2<f32>(0.37, 0.19), shear * 0.9, t, vec2<f32>(132.0, 13.5 * fallScale), 3.1 * fallScale, 29u);
      }
      if (!hasSolid || dist > d2) {
        sheetAccum += 0.15 * rainLayer(uv + vec2<f32>(0.61, 0.53), shear * 0.8, t, vec2<f32>(184.0, 19.5 * fallScale), 2.3 * fallScale, 53u);
      }
      if (coupled > 1e-4 && (!hasSolid || dist > d3)) {
        sheetAccum += 0.10 * coupled * rainLayer(uv + vec2<f32>(0.19, 0.77), shear * 0.68, t, vec2<f32>(240.0, 25.0 * fallScale), 1.7 * fallScale, 89u);
      }
      let streak = wf16(clamp(sheetAccum * precipRate * gustWave, 0.0, 0.38));
      let flashRainBoost = wf16(1.0 + flash * coupled * (1.2 + 2.4 * stormAzAlign * stormAzAlign));
      let rainCol = tintH * wf16(1.05) + starColH * starCatchlight;
      outRgb += rainCol * streak * flashRainBoost * precipLight;
      outAlpha = max(outAlpha, streak * wf16(0.45) * nightAlphaScale);
    } else if (kind == 2u) {
      if (!hasSolid || dist > d0) {
        sheetAccum += 0.26 * snowLayer(uvNear, shear, t, vec2<f32>(38.0, 22.0 * fallScale), 0.75 * fallScale, 17u);
      }
      if (!hasSolid || dist > d1) {
        sheetAccum += 0.20 * snowLayer(uvMid + vec2<f32>(0.29, 0.41), shear * 0.85, t, vec2<f32>(58.0, 34.0 * fallScale), 0.52 * fallScale, 41u);
      }
      if (!hasSolid || dist > d2) {
        sheetAccum += 0.14 * snowLayer(uv + vec2<f32>(0.73, 0.13), shear * 0.7, t, vec2<f32>(86.0, 48.0 * fallScale), 0.38 * fallScale, 79u);
      }
      if (coupled > 1e-4 && (!hasSolid || dist > d3)) {
        sheetAccum += 0.09 * coupled * snowLayer(uv + vec2<f32>(0.11, 0.63), shear * 0.55, t, vec2<f32>(116.0, 64.0 * fallScale), 0.28 * fallScale, 131u);
      }
      let flake = wf16(clamp(sheetAccum * precipRate * gustWave, 0.0, 0.34));
      let snowCol = tintH + starColH * (starCatchlight * wf16(0.75));
      outRgb += snowCol * flake * precipLight;
      outAlpha = max(outAlpha, flake * wf16(0.48) * nightAlphaScale);
    } else if (kind == 3u) {
      let lowBand = 1.0 - smoothstep(0.35, 0.92, 1.0 - uv.y);
      // Grit is exactly 0 outside the low band and unused within 3.5 m of solid ground, so skip
      // both noise layers there.
      if (lowBand > 0.0 && (!hasSolid || dist > 3.5)) {
        let dA = dustLayer(uvNear, rightWind, t, vec2<f32>(7.0, 4.5), 101u);
        let dB = dustLayer(uvMid + vec2<f32>(0.41, 0.27), rightWind * 0.7, t * 0.75, vec2<f32>(13.0, 8.0), 151u);
        let grit = wf16(clamp((0.55 * dA + 0.45 * dB) * lowBand * precipRate * gustWave * 0.38, 0.0, 0.44));
        outRgb += tintH * grit * precipLight;
        outAlpha = max(outAlpha, grit * wf16(0.78) * nightAlphaScale);
      }
    }
  }

  // 3. WCAG 2.2 SC 2.3.1-bounded distant sky/horizon lightning pulse & directional sheet illumination.
  if ((!W_USE_SPEC || W_HAS_FLASH) && flash > 1e-4) {
    let skyMask = select(0.24, 1.0, !hasSolid);
    let upperSky = smoothstep(0.0, 0.75, 1.0 - uv.y);
    let baseFlash = wvec3(wf16(0.78), wf16(0.86), wf16(1.0)) * wf16(flash * skyMask * (0.35 + 0.65 * upperSky));
    if (coupled > 1e-4) {
      let azCone = stormAzAlign * stormAzAlign * stormAzAlign;
      let anvilBand =
        smoothstep(-0.02, 0.14, rayDir.z) * (1.0 - smoothstep(0.26, 0.68, rayDir.z));
      let directionalScale = (0.28 + 1.15 * azCone) * (0.55 + 0.65 * anvilBand);
      let sheetColor = wvec3(wf16(0.74), wf16(0.84), wf16(1.0)) * wf16(flash * skyMask * directionalScale);
      outRgb += mix(baseFlash, sheetColor, wf16(coupled));
    } else {
      outRgb += baseFlash;
    }
  }

  let rawAlpha = f32(outAlpha);
  let safeAlpha = select(0.0, clamp(rawAlpha, 0.0, 0.85), rawAlpha >= 0.0 && rawAlpha <= 1e20);
  return vec4<f32>(vec3<f32>(clampWeatherHdr(outRgb)), safeAlpha);
}
