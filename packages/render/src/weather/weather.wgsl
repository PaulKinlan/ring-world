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
// so Metal/Tint dead-code-eliminates inactive precipitation, wet-sheen, sky-flash, coupled, and 3rd-layer paths.
override W_USE_SPEC: bool = false;
override W_KIND: u32 = 0u;
override W_HAS_WET: bool = false;
override W_HAS_FLASH: bool = false;
override W_COUPLED: bool = false;
override W_LOW_QUALITY: bool = false;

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

struct WeatherVsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x: shear, y: fallScale, z: fwdParallax, w: rightWind
  @location(0) @interpolate(flat, either) motion: vec4<f32>,
  // xyz: tint (f16-safe), w: precipLight
  @location(1) @interpolate(flat, either) tintAndLight: vec4<f32>,
  // xyz: pre-lit active precipitation color, w: nightAlphaScale
  @location(2) @interpolate(flat, either) precipColAndAlpha: vec4<f32>,
  // Precomputed fall phase offsets for up to 4 parallax rain/snow sheets.
  @location(3) @interpolate(flat, either) fallPhase: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> WeatherVsOut {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;

  let t = wu.windAndEnv.w;
  let coupled = clamp(wu.coupled.x, 0.0, 1.0);
  let rightWind = wu.windAndEnv.x * wu.camera.y + wu.windAndEnv.y * wu.camera.z;
  let fwdWind = wu.windAndEnv.x * wu.coupled.y + wu.windAndEnv.y * wu.coupled.z;
  let baseShear = clamp(rightWind * 0.022, -0.55, 0.55);
  let pitchCos = cos(wu.coupled.w);
  let pitchSin = sin(wu.coupled.w);
  let coupledShear = clamp(rightWind * 0.028, -0.72, 0.72) * (1.0 - 0.32 * abs(pitchSin));
  let shear = mix(baseShear, coupledShear, coupled);
  let fallScale = mix(1.0, 0.58 + 0.42 * max(pitchCos, 0.15), coupled);
  let fwdParallax = clamp(fwdWind * 0.0022, -0.075, 0.075) * coupled;

  let tintH = wxSafeF16Vec3(wu.tint.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let starColH = wxSafeF16Vec3(max(frame.sunColor.rgb, vec3<f32>(0.25, 0.25, 0.25)));
  // Power-free star-tinted forward-scatter raindrop & snowflake catchlight (0 at night).
  let sunDirUnit = wxSafeNorm3(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let camViewUnit = wxSafeNorm3(
    vec3<f32>(wu.coupled.y, wu.coupled.z, pitchSin),
    vec3<f32>(1.0, 0.0, 0.0),
  );
  let fwdCos = clamp(dot(camViewUnit, sunDirUnit), 0.0, 1.0);
  let fwd2 = fwdCos * fwdCos;
  let starCatchlight = wf16((0.12 + 0.34 * fwd2 * fwd2) * sunVis);
  let dayFactor = smoothstep(0.0, 0.25, sunVis);
  let flashV = select(0.0, wu.metrics.w, wu.metrics.w > 1e-4);
  let precipLight = min(wf16(1.25), wf16(0.16 + 0.84 * dayFactor + clamp(flashV * 3.5, 0.0, 0.65)));
  let nightAlphaScale = wf16(0.55 + 0.45 * dayFactor);

  let kindV = u32(max(wu.metrics.x + 0.5, 0.0));
  var preLitCol = tintH * precipLight;
  var fallPhase = vec4<f32>(0.0);
  if (kindV == 1u) {
    preLitCol = (tintH * wf16(1.05) + starColH * starCatchlight) * precipLight;
    fallPhase = vec4<f32>(4.2, 3.1, 2.3, 1.7) * (t * fallScale);
  } else if (kindV == 2u) {
    preLitCol = (tintH + starColH * (starCatchlight * wf16(0.75))) * precipLight;
    fallPhase = vec4<f32>(0.75, 0.52, 0.38, 0.28) * (t * fallScale);
  }

  var out: WeatherVsOut;
  out.clipPos = vec4<f32>(x, y, 0.0, 1.0);
  out.motion = vec4<f32>(shear, fallScale, fwdParallax, rightWind);
  out.tintAndLight = vec4<f32>(vec3<f32>(tintH), f32(precipLight));
  out.precipColAndAlpha = vec4<f32>(vec3<f32>(preLitCol), f32(nightAlphaScale));
  out.fallPhase = fallPhase;
  return out;
}

fn wxHash21(cell: vec2<i32>, salt: u32) -> f32 {
  let ux = bitcast<u32>(cell.x);
  let uy = bitcast<u32>(cell.y);
  var h = (ux * 374761393u) ^ (uy * 668265263u) ^ (salt * 2246822519u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) * 5.960464477539063e-8;
}

fn rainLayer(
  uv: vec2<f32>,
  shear: f32,
  tFall: f32,
  scale: vec2<f32>,
  salt: u32,
) -> f32 {
  let p = vec2<f32>((uv.x - uv.y * shear) * scale.x, uv.y * scale.y + tFall);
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
  tFall: f32,
  scale: vec2<f32>,
  salt: u32,
) -> f32 {
  let sway = 0.045 * sin(t * 1.4 + uv.y * 5.0 + f32(salt & 7u));
  let p = vec2<f32>((uv.x - uv.y * shear * 0.45 + sway) * scale.x, uv.y * scale.y + tFall);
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
fn fs(in: WeatherVsOut) -> @location(0) vec4<f32> {
  let fragPos = in.clipPos;
  let kind = select(u32(max(wu.metrics.x + 0.5, 0.0)), W_KIND, W_USE_SPEC);
  let precipRate = wu.metrics.y;
  let wetSurface = select(wu.metrics.z, select(0.0, wu.metrics.z, W_HAS_WET), W_USE_SPEC);
  let flash = select(wu.metrics.w, select(0.0, wu.metrics.w, W_HAS_FLASH), W_USE_SPEC);
  let stormIntensity = wu.storm.x;
  let isCoupled = select(wu.coupled.x > 1e-4, W_COUPLED, W_USE_SPEC);
  let coupled = select(0.0, clamp(wu.coupled.x, 0.0, 1.0), isCoupled);
  let hasCoupledFront = isCoupled && stormIntensity > 1e-4;
  if (precipRate <= 1e-4 && wetSurface <= 1e-4 && flash <= 1e-4 && !hasCoupledFront) {
    discard;
  }

  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    discard;
  }
  let invDims = 1.0 / max(vec2<f32>(dims), vec2<f32>(1.0));
  let uv = fragPos.xy * invDims;
  if (W_USE_SPEC && W_KIND == 3u && !W_HAS_WET && !W_HAS_FLASH && !W_COUPLED && (1.0 - uv.y) >= 0.92) {
    discard;
  }
  let coord = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), max(dims - vec2<i32>(1), vec2<i32>(0)));
  let depth = textureLoad(depthTex, coord, 0);

  let hasSolid = depth > 1e-6;
  var dist = 1e9;
  var rel = vec3<f32>(0.0, 1.0, 0.0);
  let hasWet = (!W_USE_SPEC || W_HAS_WET) && wetSurface > 1e-4;
  // Reversed-Z lower bound: dist = length(rel) >= REVERSED_Z_NEAR_M / depth. When uncoupled,
  // pixels beyond the maximum active range (140 m wet sheen, 22 m rain/snow, 3.5 m dust)
  // cannot be occluded or wet-shaded, so skip the 4x4 matrix unprojection and sqrt.
  let minDepthNeed = select(
    select(
      select(2.0, REVERSED_Z_NEAR_M / 3.5, (!W_USE_SPEC || W_KIND == 3u) && kind == 3u),
      REVERSED_Z_NEAR_M / 22.0,
      (!W_USE_SPEC || W_KIND == 1u || W_KIND == 2u) && (kind == 1u || kind == 2u),
    ),
    REVERSED_Z_NEAR_M / 140.0,
    hasWet,
  );
  let needsUnproject = isCoupled || depth > minDepthNeed;
  if (hasSolid && needsUnproject) {
    let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
    rel = unprojectReversedZ(ndc, depth, frame.invViewProj);
    dist = length(rel);
  }

  // Reconstruct pixel world ray direction when coupled storms need directional azimuth alignment.
  var rayDir = vec3<f32>(wu.coupled.y, wu.coupled.z, 0.0);
  var stormAzAlign = 0.5;
  if (isCoupled) {
    if (hasSolid && dist > 1e-4) {
      rayDir = rel / dist;
    } else {
      let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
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
  let shear = in.motion.x;
  let fallScale = in.motion.y;
  let fwdParallax = in.motion.z;
  let rightWind = in.motion.w;

  var outRgb = vec3<f32>(0.0);
  var outAlpha = wf16(0.0);
  let tintH = wvec3(in.tintAndLight.xyz);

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
    outRgb += vec3<f32>(slateCol * frontAlpha);
    outAlpha = clamp(outAlpha + frontAlpha, wf16(0.0), wf16(0.55));
  }

  // 1. Wet-surface ground sheen, lowland wet-basin specular modulation, and dark specular damping.
  // Ringworld local camera-relative coordinates are Z-up (+X = +s, +Y = +u, +Z = +h).
  let wetMaxDist = select(140.0, mix(140.0, 220.0, coupled), isCoupled);
  if (hasWet && hasSolid && dist < wetMaxDist && dist > 0.1) {
    let distFade = 1.0 - smoothstep(25.0, wetMaxDist, dist);
    let viewDir = rel / dist;
    let omz = clamp(1.0 - abs(viewDir.z), 0.0, 1.0);
    // Power-free grazing curve matching omz^2.2 cleanly with zero pow().
    let grazing = omz * omz * (0.82 + 0.18 * omz);
    let ripple = 0.75 + 0.25 * sin(rel.x * 1.3 + rel.y * 1.1 + t * 5.5);
    var coupledBasinBoost = 1.0;
    var wetDarkCoeff = 0.16;
    if (isCoupled) {
      let worldH = wu.camera.x + rel.z;
      let basinMask = 1.0 - smoothstep(18.0, 170.0, max(worldH, 0.0));
      coupledBasinBoost = 1.0 + coupled * (0.55 * basinMask + 0.22 * stormAzAlign);
      wetDarkCoeff = 0.16 + coupled * 0.09 * basinMask;
    }
    let sheen = wf16(wetSurface * distFade * grazing * wu.storm.w * ripple * coupledBasinBoost);
    let wetDark = wf16(wetSurface * distFade * wetDarkCoeff);
    // Slight wet albedo darkening mixed cleanly with forward star/sky & lightning wet glint.
    outAlpha = clamp(outAlpha + wetDark, wf16(0.0), wf16(0.50));
    if (isCoupled && (!W_USE_SPEC || W_HAS_FLASH)) {
      let flashSpecular =
        wvec3(wf16(0.76), wf16(0.85), wf16(1.0)) *
        wf16(flash * coupled * (0.45 + 0.95 * stormAzAlign * stormAzAlign) * 1.25);
      outRgb += vec3<f32>((tintH * wf16(0.45) + flashSpecular) * sheen);
    } else {
      outRgb += vec3<f32>(tintH * (wf16(0.45) * sheen));
    }
  }

  // 2. Parallax screen-anchored precipitation sheets occluded by closer solid geometry.
  if ((!W_USE_SPEC || W_KIND != 0u) && kind != 0u && precipRate > 1e-4) {
    var sheetAccum = 0.0;
    let d0 = 4.5;
    let d1 = 11.0;
    let d2 = 22.0;
    let d3 = 42.0;
    let centered = uv - vec2<f32>(0.5, 0.5);
    let uvNear = uv + centered * fwdParallax;
    let uvMid = uv + centered * (fwdParallax * 0.55);
    var gustWave = 1.0;
    if (isCoupled) {
      gustWave = mix(1.0, 0.84 + 0.16 * sin(t * 1.7 + uv.x * 3.4 - rightWind * 0.08), coupled);
    }

    let preLitCol = wvec3(in.precipColAndAlpha.xyz);
    let nightAlphaScale = wf16(in.precipColAndAlpha.w);
    let fp = in.fallPhase;

    let isLowQuality = W_USE_SPEC && W_LOW_QUALITY;
    if (kind == 1u) {
      let w0 = select(0.30, 0.36, isLowQuality);
      let w1 = select(0.22, 0.28, isLowQuality);
      if (!hasSolid || dist > d0) {
        sheetAccum += w0 * rainLayer(uvNear, shear, fp.x, vec2<f32>(86.0, 8.5 * fallScale), 11u);
      }
      if (!hasSolid || dist > d1) {
        sheetAccum += w1 * rainLayer(uvMid + vec2<f32>(0.37, 0.19), shear * 0.9, fp.y, vec2<f32>(132.0, 13.5 * fallScale), 29u);
      }
      if (!isLowQuality && (!hasSolid || dist > d2)) {
        sheetAccum += 0.15 * rainLayer(uv + vec2<f32>(0.61, 0.53), shear * 0.8, fp.z, vec2<f32>(184.0, 19.5 * fallScale), 53u);
      }
      if (!isLowQuality && isCoupled && (!hasSolid || dist > d3)) {
        sheetAccum += 0.10 * coupled * rainLayer(uv + vec2<f32>(0.19, 0.77), shear * 0.68, fp.w, vec2<f32>(240.0, 25.0 * fallScale), 89u);
      }
      if (sheetAccum > 0.0) {
        let streakF = clamp(sheetAccum * precipRate * gustWave, 0.0, 0.38);
        var streakScale = streakF;
        if (isCoupled && (!W_USE_SPEC || W_HAS_FLASH)) {
          let flashRainBoost = 1.0 + flash * coupled * (1.2 + 2.4 * stormAzAlign * stormAzAlign);
          streakScale = streakF * flashRainBoost;
        }
        outRgb += in.precipColAndAlpha.xyz * streakScale;
        outAlpha = max(outAlpha, wf16(streakF) * (wf16(0.45) * nightAlphaScale));
      }
    } else if (kind == 2u) {
      let w0 = select(0.26, 0.32, isLowQuality);
      let w1 = select(0.20, 0.25, isLowQuality);
      if (!hasSolid || dist > d0) {
        sheetAccum += w0 * snowLayer(uvNear, shear, t, fp.x, vec2<f32>(38.0, 22.0 * fallScale), 17u);
      }
      if (!hasSolid || dist > d1) {
        sheetAccum += w1 * snowLayer(uvMid + vec2<f32>(0.29, 0.41), shear * 0.85, t, fp.y, vec2<f32>(58.0, 34.0 * fallScale), 41u);
      }
      if (!isLowQuality && (!hasSolid || dist > d2)) {
        sheetAccum += 0.14 * snowLayer(uv + vec2<f32>(0.73, 0.13), shear * 0.7, t, fp.z, vec2<f32>(86.0, 48.0 * fallScale), 79u);
      }
      if (!isLowQuality && isCoupled && (!hasSolid || dist > d3)) {
        sheetAccum += 0.09 * coupled * snowLayer(uv + vec2<f32>(0.11, 0.63), shear * 0.55, t, fp.w, vec2<f32>(116.0, 64.0 * fallScale), 131u);
      }
      if (sheetAccum > 0.0) {
        let flake = wf16(clamp(sheetAccum * precipRate * gustWave, 0.0, 0.34));
        outRgb += vec3<f32>(preLitCol * flake);
        outAlpha = max(outAlpha, flake * (wf16(0.48) * nightAlphaScale));
      }
    } else if (kind == 3u) {
      let lowBand = 1.0 - smoothstep(0.35, 0.92, 1.0 - uv.y);
      // Grit is exactly 0 outside the low band and unused within 3.5 m of solid ground, so skip
      // both noise layers there.
      if (lowBand > 0.0 && (!hasSolid || dist > 3.5)) {
        let dA = dustLayer(uvNear, rightWind, t, vec2<f32>(7.0, 4.5), 101u);
        let dB = dustLayer(uvMid + vec2<f32>(0.41, 0.27), rightWind * 0.7, t * 0.75, vec2<f32>(13.0, 8.0), 151u);
        let grit = wf16(clamp((0.55 * dA + 0.45 * dB) * lowBand * precipRate * gustWave * 0.38, 0.0, 0.44));
        outRgb += vec3<f32>(preLitCol * grit);
        outAlpha = max(outAlpha, grit * (wf16(0.78) * nightAlphaScale));
      }
    }
  }

  // 3. WCAG 2.2 SC 2.3.1-bounded distant sky/horizon lightning pulse & directional sheet illumination.
  if ((!W_USE_SPEC || W_HAS_FLASH) && flash > 1e-4) {
    let skyMask = select(0.24, 1.0, !hasSolid);
    let upperSky = smoothstep(0.0, 0.75, 1.0 - uv.y);
    var flashAdd = vec3<f32>(0.78, 0.86, 1.0) * (flash * skyMask * (0.35 + 0.65 * upperSky));
    if (isCoupled) {
      let azCone = stormAzAlign * stormAzAlign * stormAzAlign;
      let anvilBand =
        smoothstep(-0.02, 0.14, rayDir.z) * (1.0 - smoothstep(0.26, 0.68, rayDir.z));
      let directionalScale = (0.28 + 1.15 * azCone) * (0.55 + 0.65 * anvilBand);
      let sheetColor = vec3<f32>(0.74, 0.84, 1.0) * (flash * skyMask * directionalScale);
      flashAdd = mix(flashAdd, sheetColor, coupled);
    }
    outRgb += flashAdd;
  }

  if (outAlpha <= wf16(0.0) && outRgb.r <= 0.0 && outRgb.g <= 0.0 && outRgb.b <= 0.0) {
    discard;
  }

  let rawAlpha = f32(outAlpha);
  let safeAlpha = select(0.0, clamp(rawAlpha, 0.0, 0.85), rawAlpha >= 0.0 && rawAlpha <= 1e20);
  return vec4<f32>(vec3<f32>(clampWeatherHdr(wvec3(outRgb))), safeAlpha);
}
