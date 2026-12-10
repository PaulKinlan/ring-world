// Procedural exponential polar horizon skirt displaced by OverviewData heights and curved onto
// the inner ring cylinder using the same cancellation-free sinc formula as terrain.wgsl.
// Expected prepends: FRAME_UNIFORMS_WGSL, OCTAHEDRAL_WGSL.

struct SkirtUniforms {
  // x: camSNorm [0, 1), y: camH (m), z: uMinRel (m), w: uMaxRel (m)
  cam: vec4<f32>,
  // x: invCircumferenceM, y: invHalfWidthM, z: camUNorm, w: waterLevelM
  ring: vec4<f32>,
  // x: innerM, y: logRatio, z: biasBaseM, w: biasSlope
  radial: vec4<f32>,
  // x: invWidth, y: invHeight, z: maxMip, w: hasAir
  tex: vec4<f32>,
  // xyz: atmosphere tintRGB, w: invOuterM
  tint: vec4<f32>,
  // x: Option B O'Neill window bandPairs (0 on open rings & Option A; e.g. 3 for bands=6)
  // y: nearFloorH (m) upper elevation clamp inside resident CDLOD terrain coverage
  // z: nearReleaseM (m) radius where the near floor clamp begins releasing to true overview relief
  // w: 1 when terrain-aware near-field floor clamp is active, 0 otherwise
  band: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> skirt: SkirtUniforms;
@group(0) @binding(2) var overviewAlbedo: texture_2d<f32>;
@group(0) @binding(3) var overviewHeights: texture_2d<f32>;
@group(0) @binding(4) var overviewSampler: sampler;

override ANGULAR_SEGS: u32 = 160u;
override RADIAL_RINGS: u32 = 32u;
override SKIRT_USE_SPEC: bool = false;
override SKIRT_HAS_AIR: bool = true;
override SKIRT_HAS_WATER: bool = true;

const SKIRT_TWO_PI: f32 = 6.283185307179586;
const SKIRT_HDR_CAP: f32 = 8.0;

alias skf16 = f32;
alias skvec3 = vec3<f32>;

// NaN- and +Inf-safe hue-preserving HDR cap (SKIRT_HDR_CAP = 8.0) matching TerrainPass headroom.
// Uses ordered comparisons (>= 0.0 and <= 1e20) rather than self-equality so Apple Metal 3 -ffast-math cannot fold NaN checks away.
fn skirtClampHdr(rgb: vec3<f32>) -> vec3<f32> {
  let clean = select(
    select(vec3<f32>(0.0), vec3<f32>(1e20), rgb > vec3<f32>(1e20)),
    rgb,
    (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20)),
  );
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, SKIRT_HDR_CAP / max(peak, SKIRT_HDR_CAP), peak > SKIRT_HDR_CAP);
  return clean * scale;
}
const SKIRT_PI: f32 = 3.141592653589793;
// Stop growing downward bias beyond CDLOD terrain/water coverage (~24 km) so distant
// 50-280 km mountain chains and ocean horizons stay at their true curved elevation.
const SKIRT_BIAS_MAX_R_M: f32 = 24000.0;

struct VOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) distNorm: f32,
  @location(2) camRelPos: vec3<f32>,
  @location(3) cylCosSin: vec2<f32>,
  @location(4) slopeSU: vec2<f32>,
  @location(5) sBandCoord: f32,
};

struct PrepassVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) distNorm: f32,
  @location(2) cylCosSin: vec2<f32>,
  @location(3) prevUvW: vec3<f32>,
  @location(4) sBandCoord: f32,
};

struct SkirtPrepassOut {
  @location(0) normalRoughness: vec4<f32>,
  @location(1) motion: vec2<f32>,
};

fn skirtSincSafe(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 1e-2) {
    let x2 = x * x;
    return 1.0 - x2 * (1.0 / 6.0 - x2 / 120.0);
  }
  return sin(x) / x;
}

fn skirtSafeNormalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  return select(fallback, v * inverseSqrt(max(len2, 1e-12)), len2 > 1e-12);
}

fn skirtWaterWeight(waterMask: f32) -> f32 {
  return smoothstep(0.15, 0.75, waterMask);
}

// Ring-scale-aware relief slopes sampled once per shared grid vertex and interpolated in `fs`.
fn skirtVertexSlopes(uv: vec2<f32>) -> vec2<f32> {
  let invW = skirt.tex.x;
  let invH = skirt.tex.y;
  let hL = textureSampleLevel(overviewHeights, overviewSampler, uv - vec2<f32>(invW, 0.0), 0.0).r;
  let hR = textureSampleLevel(overviewHeights, overviewSampler, uv + vec2<f32>(invW, 0.0), 0.0).r;
  let hD = textureSampleLevel(overviewHeights, overviewSampler, uv - vec2<f32>(0.0, invH), 0.0).r;
  let hU = textureSampleLevel(overviewHeights, overviewSampler, uv + vec2<f32>(0.0, invH), 0.0).r;
  // Physical 2-texel span (metres) along circumference (s) and ring width (u).
  let invSpanS = 1.35 / max(2.0 * invW / max(skirt.ring.x, 1e-12), 64.0);
  let invSpanU = 1.35 / max(4.0 * invH / max(skirt.ring.y, 1e-12), 64.0);
  return vec2<f32>(
    clamp((hL - hR) * invSpanS, -0.65, 0.65),
    clamp((hD - hU) * invSpanU, -0.65, 0.65),
  );
}

fn skirtWorldNormalFromSlopes(slopeSU: vec2<f32>, waterWeight: f32, cylCosSin: vec2<f32>) -> vec3<f32> {
  let reliefScale = 1.0 - waterWeight;
  let sS = slopeSU.x * reliefScale;
  let sU = slopeSU.y * reliefScale;
  let invLenN = inverseSqrt(max(sS * sS + sU * sU + 1.0, 1e-12));
  let localN = vec3<f32>(sS * invLenN, sU * invLenN, invLenN);
  let cosTheta = cylCosSin.x;
  let sinTheta = cylCosSin.y;
  let rotN = vec3<f32>(
    localN.x * cosTheta - localN.z * sinTheta,
    localN.y,
    localN.x * sinTheta + localN.z * cosTheta,
  );
  return skirtSafeNormalize(rotN, vec3<f32>(0.0, 0.0, 1.0));
}

fn computeSkirtVert(vid: u32) -> VOut {
  let stride = ANGULAR_SEGS + 1u;
  let ai = vid % stride;
  let ri = vid / stride;

  let t = f32(ri) * (1.0 / f32(RADIAL_RINGS));
  let r = skirt.radial.x * exp(t * skirt.radial.y);
  let angle = f32(ai) * (SKIRT_TWO_PI / f32(ANGULAR_SEGS));
  let ds = cos(angle) * r;
  let uLo = min(skirt.cam.z, skirt.cam.w);
  let uHi = max(skirt.cam.z, skirt.cam.w);
  let du = clamp(sin(angle) * r, uLo, uHi);

  let sUnwrapped = skirt.cam.x + ds * skirt.ring.x;
  let sNorm = fract(sUnwrapped);
  let uNorm = clamp(skirt.ring.z + du * skirt.ring.y, -1.0, 1.0);
  let uv = vec2<f32>(sNorm, uNorm * 0.5 + 0.5);

  let rawH = textureSampleLevel(overviewHeights, overviewSampler, uv, 0.0).r;
  var surfH = rawH;
  var waterMask: f32 = 0.0;
  if (!SKIRT_USE_SPEC || SKIRT_HAS_WATER) {
    waterMask = textureSampleLevel(overviewAlbedo, overviewSampler, uv, 0.0).a;
    surfH = select(rawH, max(rawH, skirt.ring.w), waterMask > 0.5);
  }
  let biasM = skirt.radial.z + min(r, SKIRT_BIAS_MAX_R_M) * skirt.radial.w;
  // Inside TerrainPass's nearshore carved-seabed / bay zone (< 4.2 km), keep water-tagged skirt
  // vertices well below deep carved bay floors so the coarse polar skirt can never poke through
  // shallow coastal waters or refract as horizontal rings inside WaterPass.
  let nearWaterSinkM =
    smoothstep(0.12, 0.55, waterMask) * (1.0 - smoothstep(1400.0, 4200.0, r)) * 120.0;
  var finalH = surfH - biasM - nearWaterSinkM;
  if (skirt.band.w > 0.5) {
    // Inside resident CDLOD terrain coverage (r <= nearReleaseM), clamp the coarse multi-km
    // overview skirt strictly below the lowest resident terrain elevation so it never floats
    // above valleys, lakes, or foreground trees and hijacks reversed-Z depth; smoothly release
    // back to true overview relief across [nearReleaseM, 1.25 * nearReleaseM] for the far horizon.
    let rRelease = max(skirt.band.z, 1.0);
    let release = smoothstep(rRelease, max(rRelease * 1.25, rRelease + 1.0), r);
    finalH = mix(min(finalH, skirt.band.y), finalH, release);
  }

  let invRingR = 1.0 / max(1000.0, frame.ring.x);
  let theta = ds * invRingR;
  let halfTheta = 0.5 * theta;
  let s1 = skirtSincSafe(theta);
  let s2 = skirtSincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let cosTheta = 1.0 - 2.0 * (sinHalf * sinHalf);
  let camH = skirt.cam.y;

  let camRelPos = vec3<f32>(
    ds * s1 - finalH * sinTheta,
    du,
    (finalH - camH) + ds * (s2 * sinHalf) - 2.0 * finalH * (sinHalf * sinHalf),
  );

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  out.uv = uv;
  out.distNorm = clamp(r * skirt.tint.w, 0.0, 1.0);
  out.camRelPos = camRelPos;
  out.cylCosSin = vec2<f32>(cosTheta, sinTheta);
  out.slopeSU = vec2<f32>(0.0, 0.0);
  out.sBandCoord = sUnwrapped * skirt.band.x;
  return out;
}

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  var out = computeSkirtVert(vid);
  out.slopeSU = skirtVertexSlopes(out.uv);
  return out;
}

@vertex
fn vsPrepass(@builtin(vertex_index) vid: u32) -> PrepassVOut {
  let base = computeSkirtVert(vid);
  var out: PrepassVOut;
  out.pos = base.pos;
  out.uv = base.uv;
  out.distNorm = base.distNorm;
  out.cylCosSin = base.cylCosSin;
  let pc = frame.prevViewProj * vec4<f32>(base.camRelPos, 1.0);
  let pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5);
  out.prevUvW = vec3<f32>(
    pc.x * 0.5 + pc.w * pBias.x,
    pc.w * pBias.y - pc.y * 0.5,
    pc.w,
  );
  out.sBandCoord = base.sBandCoord;
  return out;
}

@fragment
fn fsPrepass(in: PrepassVOut) -> SkirtPrepassOut {
  if (skirt.band.x > 0.0) {
    let wPhase = fract(in.sBandCoord);
    if (wPhase > 0.5125 && wPhase < 0.9875) {
      discard;
    }
  }
  var waterWeight: f32 = 0.0;
  if (!SKIRT_USE_SPEC || SKIRT_HAS_WATER) {
    let maxMip = max(skirt.tex.z, 0.0);
    let lod = clamp(in.distNorm * maxMip * 0.75, 0.0, maxMip);
    let waterMask = textureSampleLevel(overviewAlbedo, overviewSampler, in.uv, lod).a;
    waterWeight = skirtWaterWeight(waterMask);
  }
  // Horizon skirt sits >= 256 m (well beyond GTAO 220 m and contact-shadow 45 m fades),
  // so cylinder-up normal avoids 4 overviewHeights fetches per fragment (#794); `cylCosSin`
  // is unit `(cosTheta, sinTheta)` directly.
  let n = vec3<f32>(-in.cylCosSin.y, 0.0, in.cylCosSin.x);
  let roughness = mix(0.88, 0.20, waterWeight);

  // Unjittered screen UV (jitter bias is baked into prevUvW.xy in vsPrepass).
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevUvW.z > 1e-6) {
    motionUv = in.pos.xy * frame.internalSize.zw - in.prevUvW.xy * (1.0 / in.prevUvW.z);
  }

  var out: SkirtPrepassOut;
  out.normalRoughness = vec4<f32>(octEncode(n), roughness, 0.0);
  out.motion = motionUv;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (skirt.band.x > 0.0) {
    let wPhase = fract(in.sBandCoord);
    if (wPhase > 0.5125 && wPhase < 0.9875) {
      discard;
    }
  }
  let maxMip = max(skirt.tex.z, 0.0);
  let lod = clamp(in.distNorm * maxMip * 0.75, 0.0, maxMip);
  let ov = textureSampleLevel(overviewAlbedo, overviewSampler, in.uv, lod);
  let albedo = ov.rgb;
  let waterWeight = select(0.0, skirtWaterWeight(ov.a), !SKIRT_USE_SPEC || SKIRT_HAS_WATER);

  let sunDir = frame.sunDir.xyz;
  let rawSunVis = frame.sunDir.w;
  let sunVis = select(
    select(0.0, 1.0, rawSunVis > 1.0),
    rawSunVis,
    rawSunVis >= 0.0 && rawSunVis <= 1.0,
  );
  let rawSun = frame.sunColor.rgb;
  let sunCol = select(
    select(vec3<f32>(0.0), vec3<f32>(1e12), rawSun > vec3<f32>(1e12)),
    rawSun,
    (rawSun >= vec3<f32>(0.0)) & (rawSun <= vec3<f32>(1e12)),
  );
  let sunColH = skvec3(min(sunCol, vec3<f32>(16.0)));
  let rawTint = skirt.tint.xyz;
  let safeTint = select(
    select(vec3<f32>(0.0), vec3<f32>(16.0), rawTint > vec3<f32>(16.0)),
    rawTint,
    (rawTint >= vec3<f32>(0.0)) & (rawTint <= vec3<f32>(16.0)),
  );
  let tintH = skvec3(safeTint);
  let hasAir = select(skirt.tex.w, select(0.0, 1.0, SKIRT_HAS_AIR), SKIRT_USE_SPEC);
  let nightFill = vec3<f32>(0.008, 0.011, 0.018);
  var skyLight: f32 = 0.0;
  var totalLight = nightFill;
  if (sunVis > 0.0) {
    let n = skirtWorldNormalFromSlopes(in.slopeSU, waterWeight, in.cylCosSin);
    let ndl = max(dot(n, sunDir), 0.0);
    skyLight = clamp(sunDir.z * 2.5 + 0.18, 0.0, 1.0) * sunVis;
    let sunTerm = sunCol * (sunVis * (0.16 + 0.84 * ndl) * 1.1);
    let skyBounce = vec3<f32>(tintH * skf16(skyLight * 0.14 * hasAir));
    totalLight = sunTerm + skyBounce + nightFill;
  }

  // Subtle slope-driven relief boost on far land harmonizes the 24..280 km skirt with
  // TerrainPass's extended macro relief when flying at altitude.
  let slopeMag = clamp(length(in.slopeSU), 0.0, 0.85);
  let reliefLift = 1.0 + (slopeMag - 0.12) * 0.24 * (1.0 - waterWeight);
  let landAlbedo = albedo * clamp(reliefLift, 0.88, 1.18);

  // Output un-hazed linear scene radiance matching TerrainPass so AtmospherePass applies haze once.
  let landColor = landAlbedo * totalLight;
  var colour = landColor;

  // Seamless reflective ocean horizon beyond WaterPass (14-16 km) out to 280 km:
  // grazing Schlick Fresnel sky reflection + horizon lift + distance-broadened GGX sun glint.
  if ((!SKIRT_USE_SPEC || SKIRT_HAS_WATER) && waterWeight > 0.001) {
    let dist2 = dot(in.camRelPos, in.camRelPos);
    let V = -in.camRelPos * inverseSqrt(max(dist2, 1.0));
    let nw = vec3<f32>(-in.cylCosSin.y, 0.0, in.cylCosSin.x);
    let rawNdotV = dot(nw, V);
    let ndotv = clamp(rawNdotV, 0.001, 1.0);
    let omv = 1.0 - ndotv;
    let omv2 = omv * omv;
    let fresnel = 0.02 + 0.98 * (omv2 * omv2 * omv);

    let skyReflNight = mix(
      vec3<f32>(0.004, 0.006, 0.011),
      vec3<f32>(0.008, 0.012, 0.022),
      hasAir,
    );
    var skyRefl = skyReflNight;
    var waterGlint = vec3<f32>(0.0);
    if (sunVis > 0.0) {
      if (!SKIRT_USE_SPEC || SKIRT_HAS_AIR) {
        let R = (2.0 * rawNdotV) * nw - V;
        let rUp = clamp(dot(R, nw), 0.0, 1.0);
        let omr = max(1.0 - rUp, 0.0);
        let horizonLift = select(0.0, exp2(log2(max(omr, 1e-6)) * 2.2), omr > 1e-6);
        // Calibrated to match WaterPass sky probe & TerrainPass distant ocean reflection (#1319)
        // without over-bright pale-cyan horizon boost or glowing night water.
        let skyZenH = tintH * skf16(0.52);
        let skyHorH = mix(skvec3(skf16(0.54), skf16(0.64), skf16(0.80)), tintH * skf16(1.05), skf16(0.50));
        let skyBaseH = mix(skyZenH, skyHorH, skf16(horizonLift));
        let sunDot = max(dot(R, sunDir), 0.0);
        let sunDot2 = sunDot * sunDot;
        let sunFwd = (sunDot2 * sunDot2 * sunDot2) * sunVis;
        let sunTintH = mix(skvec3(skf16(1.0)), sunColH, skf16(0.45));
        let skyReflDay =
          (vec3<f32>(skyBaseH * sunTintH * skf16(0.14 + 0.86 * skyLight)) + sunCol * (sunFwd * 0.28)) *
          hasAir;
        skyRefl = mix(skyReflNight, skyReflDay, smoothstep(0.0, 0.15, sunVis));
      }

      let ndotlW = max(dot(nw, sunDir), 0.0);
      if (ndotlW > 1e-4 && sunVis > 1e-4) {
        let hv = sunDir + V;
        let hv2 = dot(hv, hv);
        if (hv2 > 1e-8) {
          let H = hv * inverseSqrt(hv2);
          let ndoth = max(dot(nw, H), 0.0);
          let roughW = mix(0.14, 0.28, in.distNorm);
          let a = roughW * roughW;
          let a2 = a * a;
          let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
          let ggxD = a2 / (SKIRT_PI * denom * denom);
          waterGlint = sunCol * (min(ggxD * fresnel * ndotlW * 0.40, 4.0) * sunVis);
        }
      }
    }

    let waterDiffuse = landColor * 0.72;
    let waterColor = mix(waterDiffuse, skyRefl, clamp(fresnel * 0.86, 0.0, 0.88)) + waterGlint;
    colour = mix(landColor, waterColor, waterWeight);
  }

  return vec4<f32>(skirtClampHdr(colour), 1.0);
}
