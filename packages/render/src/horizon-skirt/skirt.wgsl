// Procedural exponential polar horizon skirt displaced by OverviewData heights and curved onto
// the inner ring cylinder using the same cancellation-free sinc formula as terrain.wgsl.
// Expected prepends: FRAME_UNIFORMS_WGSL, lightWgsl, OCTAHEDRAL_WGSL.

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
  // x: archBlendStartM (m) radius past terrain coverage where height/shading converge to sky arch
  // y: outerM (m) skirt outer boundary matching datum h = 0 and HifiSkyPass / SkyPass arch
  // z: archStarLum (ring.star.luminositySun for M1.5 HifiSkyPass, 1.0 for M1 SkyPass)
  // w: hasHifiSky (1 when M1.5 HifiSkyPass is active, 0 otherwise)
  arch: vec4<f32>,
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
override SKIRT_ALLOW_DISCARD: bool = true;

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
  @location(6) edgeT: f32,
  // Signed rim-edge drop factor: +0..1 on North (+W/2) outer rim drop, -0..1 on South (-W/2), 0 interior.
  @location(7) rimEdgeDrop: f32,
};

struct PrepassVOut {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) distNorm: f32,
  @location(2) cylCosSin: vec2<f32>,
  @location(3) prevUvW: vec3<f32>,
  @location(4) sBandCoord: f32,
  @location(5) rimEdgeDrop: f32,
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

fn skirtOctEncodeH(n: skvec3) -> vec2<skf16> {
  let invL1 = skf16(1.0) / max(abs(n.x) + abs(n.y) + abs(n.z), skf16(1e-4));
  var p = n.xy * invL1;
  if (n.z < skf16(0.0)) {
    let sx = select(skf16(-1.0), skf16(1.0), p.x >= skf16(0.0));
    let sy = select(skf16(-1.0), skf16(1.0), p.y >= skf16(0.0));
    p = (vec2<skf16>(skf16(1.0)) - abs(p.yx)) * vec2<skf16>(sx, sy);
  }
  return clamp(p * skf16(0.5) + skf16(0.5), vec2<skf16>(skf16(0.0)), vec2<skf16>(skf16(1.0)));
}

fn skirtWorldNormalFromSlopesH(slopeSU: vec2<f32>, waterWeightH: skf16, cylCosSin: vec2<f32>) -> skvec3 {
  let reliefScale = skf16(1.0) - waterWeightH;
  let sS = skf16(slopeSU.x) * reliefScale;
  let sU = skf16(slopeSU.y) * reliefScale;
  let invLenN = inverseSqrt(sS * sS + sU * sU + skf16(1.0));
  let localN = skvec3(sS * invLenN, sU * invLenN, invLenN);
  let cosTheta = skf16(cylCosSin.x);
  let sinTheta = skf16(cylCosSin.y);
  let rotN = skvec3(
    localN.x * cosTheta - localN.z * sinTheta,
    localN.y,
    localN.x * sinTheta + localN.z * cosTheta,
  );
  let len2 = dot(rotN, rotN);
  return select(
    skvec3(skf16(0.0), skf16(0.0), skf16(1.0)),
    rotN * inverseSqrt(max(len2, skf16(1e-4))),
    len2 > skf16(1e-4),
  );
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
  let duRaw = sin(angle) * r;
  let du = clamp(duRaw, uLo, uHi);
  let rimOverPos = max(duRaw - uHi, 0.0);
  let rimOverNeg = max(uLo - duRaw, 0.0);
  let rimStepM = max(r * (SKIRT_TWO_PI / f32(ANGULAR_SEGS)), 64.0);
  let rimDropMag = clamp((max(rimOverPos, rimOverNeg) - rimStepM * 0.25) / max(rimStepM * 0.75, 1.0), 0.0, 1.0);
  let rimEdgeDrop = select(-rimDropMag, rimDropMag, rimOverPos >= rimOverNeg) * select(0.0, 1.0, rimDropMag > 0.0);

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
  // Smoothly taper outer elevation onto the datum cylinder (h = 0) so the skirt outer edge
  // joins HifiSkyPass / SkyPass with zero geometric step at high altitude.
  let archStart = max(skirt.arch.x, 1.0);
  let archEnd = max(skirt.arch.y, archStart + 1.0);
  let edgeT = smoothstep(archStart, archEnd, r);
  // Drop rim-clamped outer skirt vertices cleanly to the megastructure foundation keel
  // (-rimSlabDepthM) instead of pinching a bright floating ribbon along u = +-W/2 (#5487).
  let rimSlabDepthM = clamp(frame.ring.y * 0.0025, 220.0, 1400.0);
  if (rimDropMag > 0.0) {
    finalH = mix(finalH, min(finalH, -rimSlabDepthM), rimDropMag);
  }
  finalH = mix(finalH, 0.0, edgeT);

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
  out.edgeT = edgeT;
  out.rimEdgeDrop = rimEdgeDrop * (1.0 - edgeT);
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
  out.rimEdgeDrop = base.rimEdgeDrop;
  return out;
}

@fragment
fn fsPrepass(in: PrepassVOut) -> SkirtPrepassOut {
  if (SKIRT_ALLOW_DISCARD && skirt.band.x > 0.0) {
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
  // is unit `(cosTheta, sinTheta)` directly, encoded in skf16/skvec3 (#736).
  let cylNH = skvec3(skf16(-in.cylCosSin.y), skf16(0.0), skf16(in.cylCosSin.x));
  let isRimEdge = abs(in.rimEdgeDrop) > 0.05;
  let rimNH = skvec3(skf16(0.0), skf16(select(-1.0, 1.0, in.rimEdgeDrop > 0.0)), skf16(0.0));
  let nH = select(cylNH, rimNH, isRimEdge);
  let roughnessH = select(mix(skf16(0.88), skf16(0.20), skf16(waterWeight)), skf16(0.52), isRimEdge);

  // Unjittered screen UV (jitter bias is baked into prevUvW.xy in vsPrepass).
  var motionUv = vec2<f32>(2.0, 2.0);
  if (in.prevUvW.z > 1e-6) {
    motionUv = in.pos.xy * frame.internalSize.zw - in.prevUvW.xy * (1.0 / in.prevUvW.z);
  }

  var out: SkirtPrepassOut;
  out.normalRoughness = vec4<f32>(vec2<f32>(skirtOctEncodeH(nH)), f32(roughnessH), 0.0);
  out.motion = motionUv;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (SKIRT_ALLOW_DISCARD && skirt.band.x > 0.0) {
    let wPhase = fract(in.sBandCoord);
    if (wPhase > 0.5125 && wPhase < 0.9875) {
      discard;
    }
  }
  let maxMip = max(skirt.tex.z, 0.0);
  let lod = clamp(in.distNorm * maxMip * 0.75, 0.0, maxMip);
  let ov = textureSampleLevel(overviewAlbedo, overviewSampler, in.uv, lod);
  let albedoH = skvec3(clamp(ov.rgb, vec3<f32>(0.0), vec3<f32>(16.0)));
  let waterWeight = select(0.0, skirtWaterWeight(ov.a), !SKIRT_USE_SPEC || SKIRT_HAS_WATER);
  let waterWeightH = skf16(waterWeight);

  let sunDir = frame.sunDir.xyz;
  let sunDirH = skvec3(clamp(sunDir, vec3<f32>(-1.0), vec3<f32>(1.0)));
  let rawSunVis = frame.sunDir.w;
  let sunVis = select(
    select(0.0, 1.0, rawSunVis > 1.0),
    rawSunVis,
    rawSunVis >= 0.0 && rawSunVis <= 1.0,
  );
  let sunVisH = skf16(sunVis);
  let rawSun = frame.sunColor.rgb;
  let sunCol = select(
    select(vec3<f32>(0.0), vec3<f32>(1e12), rawSun > vec3<f32>(1e12)),
    rawSun,
    (rawSun >= vec3<f32>(0.0)) & (rawSun <= vec3<f32>(1e12)),
  );
  let sunColH = skvec3(min(sunCol, vec3<f32>(16.0)));
  let sunPeak = max(sunCol.r, max(sunCol.g, sunCol.b));
  let sunColLitH = skvec3(sunCol * select(1.0, 1024.0 / max(sunPeak, 1024.0), sunPeak > 1024.0));
  let rawTint = skirt.tint.xyz;
  let safeTint = select(
    select(vec3<f32>(0.0), vec3<f32>(16.0), rawTint > vec3<f32>(16.0)),
    rawTint,
    (rawTint >= vec3<f32>(0.0)) & (rawTint <= vec3<f32>(16.0)),
  );
  let tintH = skvec3(safeTint);
  let hasAir = select(skirt.tex.w, select(0.0, 1.0, SKIRT_HAS_AIR), SKIRT_USE_SPEC);
  let hasAirH = skf16(clamp(hasAir, 0.0, 1.0));
  let nightFillH = skvec3(skf16(0.008), skf16(0.011), skf16(0.018));
  var skyLightH: skf16 = skf16(0.0);
  var totalLightH = nightFillH;
  if (sunVis > 0.0) {
    let nH = skirtWorldNormalFromSlopesH(in.slopeSU, waterWeightH, in.cylCosSin);
    let ndlH = max(dot(nH, sunDirH), skf16(0.0));
    skyLightH = clamp(sunDirH.z * skf16(2.5) + skf16(0.18), skf16(0.0), skf16(1.0)) * sunVisH;
    let sunTermH = sunColLitH * (sunVisH * (skf16(0.16) + skf16(0.84) * ndlH) * skf16(1.1));
    let skyBounceH = tintH * (skyLightH * skf16(0.14) * hasAirH);
    totalLightH = sunTermH + skyBounceH + nightFillH;
  }

  // Subtle slope-driven relief boost on far land harmonizes the 24..280 km skirt with
  // TerrainPass's extended macro relief when flying at altitude.
  let slopeMagH = clamp(skf16(length(in.slopeSU)), skf16(0.0), skf16(0.85));
  let reliefLiftH = skf16(1.0) + (slopeMagH - skf16(0.12)) * skf16(0.24) * (skf16(1.0) - waterWeightH);
  let landAlbedoH = albedoH * clamp(reliefLiftH, skf16(0.88), skf16(1.18));

  // Output un-hazed linear scene radiance matching TerrainPass so AtmospherePass applies haze once.
  let landColorH = landAlbedoH * totalLightH;
  var colourH = landColorH;

  // Seamless reflective ocean horizon beyond WaterPass (14-16 km) out to 280 km:
  // grazing Schlick Fresnel sky reflection + horizon lift + distance-broadened GGX sun glint.
  if ((!SKIRT_USE_SPEC || SKIRT_HAS_WATER) && waterWeight > 0.001) {
    // Keep camera-relative view vector and GGX microfacet denominator in f32 (> 65504 m safe).
    let dist2 = dot(in.camRelPos, in.camRelPos);
    let V = -in.camRelPos * inverseSqrt(max(dist2, 1.0));
    let Vh = skvec3(V);
    let nw = vec3<f32>(-in.cylCosSin.y, 0.0, in.cylCosSin.x);
    let nwH = skvec3(nw);
    let rawNdotVH = dot(nwH, Vh);
    let ndotvH = clamp(rawNdotVH, skf16(0.001), skf16(1.0));
    let omvH = skf16(1.0) - ndotvH;
    let omv2H = omvH * omvH;
    let fresnelH = skf16(0.02) + skf16(0.98) * (omv2H * omv2H * omvH);

    let skyReflNightH = mix(
      skvec3(skf16(0.004), skf16(0.006), skf16(0.011)),
      skvec3(skf16(0.008), skf16(0.012), skf16(0.022)),
      hasAirH,
    );
    var skyReflH = skyReflNightH;
    var waterGlintH = skvec3(skf16(0.0));
    if (sunVis > 0.0) {
      if (!SKIRT_USE_SPEC || SKIRT_HAS_AIR) {
        let Rh = (skf16(2.0) * rawNdotVH) * nwH - Vh;
        let rUp = clamp(f32(dot(Rh, nwH)), 0.0, 1.0);
        let omr = max(1.0 - rUp, 0.0);
        let horizonLift = select(0.0, exp2(log2(max(omr, 1e-6)) * 2.2), omr > 1e-6);
        // Calibrated to match WaterPass sky probe & TerrainPass distant ocean reflection (#1319)
        // without over-bright pale-cyan horizon boost or glowing night water.
        let skyZenH = tintH * skf16(0.52);
        let skyHorH = mix(skvec3(skf16(0.54), skf16(0.64), skf16(0.80)), tintH * skf16(1.05), skf16(0.50));
        let skyBaseH = mix(skyZenH, skyHorH, skf16(horizonLift));
        let sunDotH = max(dot(Rh, sunDirH), skf16(0.0));
        let sunDot2H = sunDotH * sunDotH;
        let sunFwdH = (sunDot2H * sunDot2H * sunDot2H) * sunVisH;
        let sunTintH = mix(skvec3(skf16(1.0)), sunColH, skf16(0.45));
        let skyReflDayH =
          (skyBaseH * sunTintH * (skf16(0.14) + skf16(0.86) * skyLightH) + sunColLitH * (sunFwdH * skf16(0.28))) *
          hasAirH;
        skyReflH = mix(skyReflNightH, skyReflDayH, smoothstep(skf16(0.0), skf16(0.15), sunVisH));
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
          waterGlintH = sunColLitH * skf16(min(ggxD * f32(fresnelH) * ndotlW * 0.40, 4.0) * sunVis);
        }
      }
    }

    let waterDiffuseH = landColorH * skf16(0.72);
    let waterColorH = mix(waterDiffuseH, skyReflH, clamp(fresnelH * skf16(0.86), skf16(0.0), skf16(0.88))) + waterGlintH;
    colourH = mix(landColorH, waterColorH, waterWeightH);
  }

  // Far-field megastructure rim-edge slab shading along u = +-W/2 (#5487): replaces pinched
  // bright snow/overview strips with weathered alloy hull plating, repeating buttress rhythm,
  // and shadowed keel depth matching TerrainPass and RimEdgeRenderer.
  let rimAbs = abs(in.rimEdgeDrop);
  if (rimAbs > 0.005) {
    let rimSign = select(-1.0, 1.0, in.rimEdgeDrop > 0.0);
    let rimN = skvec3(skf16(0.0), skf16(rimSign), skf16(0.0));
    let sArc = in.uv.x / max(skirt.ring.x, 1e-12);
    let buttress = 0.5 + 0.5 * cos(sArc * (SKIRT_TWO_PI / 256.0));
    let course = 0.5 + 0.5 * cos(rimAbs * 18.849556);
    let rimAlbH = mix(
      skvec3(skf16(0.115), skf16(0.125), skf16(0.140)),
      skvec3(skf16(0.190), skf16(0.200), skf16(0.218)),
      skf16(buttress * 0.65 + course * 0.35),
    );
    let keelOccH = skf16(1.0 - smoothstep(0.55, 1.0, rimAbs) * 0.48);
    let rimNdlH = max(dot(rimN, sunDirH), skf16(0.0));
    let rimSunH = sunColLitH * (sunVisH * (skf16(0.10) + skf16(0.90) * rimNdlH) * skf16(1.15));
    let rimSkyH = tintH * (skyLightH * skf16(0.12) * hasAirH);
    let rimLitH = rimAlbH * (rimSunH + rimSkyH + nightFillH) * keelOccH;
    colourH = mix(colourH, rimLitH, skf16(smoothstep(0.005, 0.25, rimAbs)));
  }

  // Smoothly converge outer skirt radiance toward the pre-atmosphere HifiSkyPass / SkyPass
  // inner-arch formula so no brightness, limb-air, or star-angle seam appears at r = outerM.
  if (in.edgeT > 0.001) {
    let archDist2 = dot(in.camRelPos, in.camRelPos);
    let archInvDist = inverseSqrt(max(archDist2, 1.0));
    let archDir = in.camRelPos * archInvDist;
    let archDist = archDist2 * archInvDist;
    let ringR = max(1000.0, frame.ring.x);
    let archTRing = archDist / ringR;
    let archFarMix = smoothstep(0.05, 0.25, archTRing);

    let pixAng = max(frame.viewport.w, 1e-4);
    let invHalfWOverR = skirt.ring.y * ringR;
    let duTex = archTRing * pixAng * invHalfWOverR * 0.5 / max(skirt.tex.y, 1e-6);
    let dsTex = max(archTRing * pixAng * (1.0 / SKIRT_TWO_PI), 1e-6) / max(skirt.tex.x, 1e-6);
    let archLod = clamp(log2(max(max(dsTex, duTex), 1.0)), 0.0, maxMip);
    let ovArch = textureSampleLevel(overviewAlbedo, overviewSampler, in.uv, archLod);
    let archAlbedoH = skvec3(clamp(ovArch.rgb, vec3<f32>(0.0), vec3<f32>(16.0)));
    let archWaterMask = select(0.0, clamp(ovArch.a, 0.0, 1.0), !SKIRT_USE_SPEC || SKIRT_HAS_WATER);

    let cylN = skirtSafeNormalize(vec3<f32>(-in.cylCosSin.y, 0.0, in.cylCosSin.x), vec3<f32>(0.0, 0.0, 1.0));
    let ndvArchRaw = dot(cylN, -archDir);
    let archViewCos = max(0.02, ndvArchRaw);

    let fl0 = frame.light[0];
    let hasFrameLight = (abs(fl0.x) + abs(fl0.y) + abs(fl0.z) + abs(fl0.w)) > 0.0;
    var hitSL = sunDir;
    var hitSunVis = sunVis;
    var hitSkyLight = select(0.0, clamp(sunDir.z * 2.5 + 0.18, 0.0, 1.0) * sunVis, sunVis > 0.0);
    if (hasFrameLight) {
      let hitUNorm = clamp(in.uv.y * 2.0 - 1.0, -1.0, 1.0);
      let hl = lightSampleAtVec4x4(frame.light[0], frame.light[1], frame.light[2], frame.light[3], in.uv.x, hitUNorm);
      hitSL = hl.sunDirLocal;
      hitSunVis = clamp(hl.sunVisible, 0.0, 1.0);
      hitSkyLight = clamp(hl.skyLight, 0.0, 1.0);
    }

    let archNdl = skf16(max(hitSL.z, 0.0));
    let archSunVis = skf16(hitSunVis);
    let archFarMixH = skf16(archFarMix);
    let archAmbFloor = mix(skf16(0.18), skf16(0.06), archFarMixH);
    let archDiffTerm = archSunVis * (archAmbFloor + (skf16(1.0) - archAmbFloor) * archNdl);
    let archSunScale = mix(skf16(1.15), skf16(2.55), archFarMixH);
    let archSkyBounce =
      skf16(hitSkyLight) *
      mix(skf16(0.16), skf16(0.07), archFarMixH) *
      mix(skvec3(skf16(0.55), skf16(0.72), skf16(1.0)), tintH, skf16(0.5));

    let archStarRaw = sunCol * max(skirt.arch.z, 0.0);
    let archStarPeak = max(archStarRaw.r, max(archStarRaw.g, archStarRaw.b));
    let archStarScale = select(1.0, 16000.0 / max(archStarPeak, 16000.0), archStarPeak > 16000.0);
    let archStarF32 = archStarRaw * archStarScale;
    let archStarColH = skvec3(archStarF32);

    var specArch: f32 = 0.0;
    if (archWaterMask > 0.001 && hitSunVis > 0.001 && hitSL.z > 0.0) {
      let sunCam = skirtSafeNormalize(
        vec3<f32>(
          in.cylCosSin.x * hitSL.x - in.cylCosSin.y * hitSL.z,
          hitSL.y,
          in.cylCosSin.y * hitSL.x + in.cylCosSin.x * hitSL.z,
        ),
        cylN,
      );
      let halfVec = skirtSafeNormalize(sunCam - archDir, vec3<f32>(0.0));
      let ndv = max(ndvArchRaw, 0.0);
      let ndh = max(dot(cylN, halfVec), 0.0);
      let omv = 1.0 - ndv;
      let omv2 = omv * omv;
      let fresnel = 0.02 + 0.98 * (omv2 * omv2 * omv);
      let h2 = ndh * ndh;
      let h4 = h2 * h2;
      let h8 = h4 * h4;
      let h16 = h8 * h8;
      let h32 = h16 * h16;
      let h64 = h32 * h32;
      specArch = archWaterMask * hitSunVis * hitSL.z * (0.05 + 0.95 * fresnel) * (h64 * h8 * 1.8 + h8 * h2 * 0.14);
    }

    var archColH =
      archAlbedoH * (archStarColH * (skvec3(archDiffTerm * archSunScale) + archSkyBounce) + nightFillH) +
      skvec3(min(archStarF32 * specArch, vec3<f32>(16000.0)));
    if (skirt.arch.w > 0.5) {
      if (hasAir > 0.5) {
        let archAirDepth = skf16(1.0 - exp(-0.35 / archViewCos));
        let archLimbCol = mix(
          tintH * skvec3(skf16(0.45), skf16(0.72), skf16(1.0)),
          skvec3(skf16(0.55), skf16(0.78), skf16(1.0)),
          skf16(0.4),
        );
        let surfaceLit = archSunVis * (skf16(0.35) + skf16(0.65) * archNdl);
        let limbAdd = archLimbCol * archStarColH * (archAirDepth * surfaceLit * skf16(0.22));
        archColH = archColH * (skf16(1.0) - skf16(0.42) * archAirDepth) + limbAdd;
      }
      let rawBright = frame.artDials.y;
      let archBright = select(1.0, max(rawBright, 0.0), rawBright >= 0.0 && rawBright <= 1e20);
      archColH = skvec3(vec3<f32>(archColH) * archBright);
    }
    colourH = mix(colourH, archColH, skf16(clamp(in.edgeT, 0.0, 1.0)));
  }

  return vec4<f32>(skirtClampHdr(vec3<f32>(colourH)), 1.0);
}
