// Quarter-resolution volumetric cloud raymarch compute shader (`CLOUD_MARCH_*`).
import { buildCloudMarchPreludeWgsl } from './pass-shader-march-sample.ts';

const CLOUD_MARCH_MAIN_WGSL = /* wgsl */ `
// Along-ray jitter alone always sees the same quarter-pixel centre. Above the
// deck, integrate the footprint instead: one quadrant per frame, all 4x4
// subcells in 16 frames. Scramble the phase so neighbouring rays don't sway
// together. History stays centred on the pixel whose mean we are estimating.
fn cloudRayOffset(px: vec2<u32>, slot: u32, aboveTopM: f32, enabled: bool) -> vec2<f32> {
  if (!enabled || aboveTopM <= 0.0) { return vec2<f32>(0.0); }
  let phase = slot ^ (px.x * 5u + px.y * 11u);
  let quadrant = vec2<u32>(phase, phase >> 1u) & vec2<u32>(1u);
  let fine = (vec2<u32>(phase >> 2u, phase >> 3u) & vec2<u32>(1u)) ^ quadrant.yx;
  let cell = quadrant * 2u + fine;
  return (vec2<f32>(cell) - 1.5) * (0.25 * smoothstep(0.0, 500.0, aboveTopM));
}

@compute @workgroup_size(16, 2, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let qW = u32(cu.sizes.z);
  let qH = u32(cu.sizes.w);
  if (gid.x >= qW || gid.y >= qH) {
    return;
  }
  let offset = cloudRayOffset(gid.xy, u32(cu.temporal.w), cu.shell0.x - cu.layer.y,
    cu.controls.z > 0.5 && cu.temporal.x > 1.0);
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5) + offset) * cu.invSizes.zw;
  let nearRay = unjitteredNearRay(uv);
  let nearLen = length(nearRay);
  let dir = nearRay / max(nearLen, 1e-12);
  let h0 = cu.shell0.x;
  let R = cu.shell0.y;
  let invTwoR = cu.atmosTint.w;
  let maxDistM = max(cu.range.x, 1000.0);
  let fadeStartM = max(cu.range.y, 0.0);
  let fadeEndM = max(cu.range.z, fadeStartM + 1.0);
  let farKm = maxDistM * 0.001;

  // Test the shell intersection before loading full-res depthTex so below-horizon and shell-miss
  // rays skip all 4 depth32float loads cleanly (~35% fewer depth fetches).
  let segFull = cloudShellSegment(
    dir.x,
    dir.z,
    h0,
    cu.layer.x,
    cu.layer.y,
    cu.shell0.w,
    cu.shell1.x,
    cu.shell0.z,
    R,
    maxDistM,
  );
  if (segFull.y <= segFull.x || cu.layer.z <= 0.0 || cu.layer.w <= 0.0) {
    textureStore(outColor, vec2<i32>(gid.xy), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    textureStore(outDepth, vec2<i32>(gid.xy), vec4<f32>(farKm, farKm, 0.0, farKm));
    return;
  }

  let fullW = i32(cu.sizes.x);
  let fullH = i32(cu.sizes.y);
  let depthMax = max(vec2<i32>(textureDimensions(depthTex)) - vec2<i32>(1), vec2<i32>(0));
  let x0 = clamp((i32(gid.x) * fullW) / i32(qW), 0, depthMax.x);
  let x1 = clamp(((i32(gid.x) + 1) * fullW - 1) / i32(qW), 0, depthMax.x);
  let y0 = clamp((i32(gid.y) * fullH) / i32(qH), 0, depthMax.y);
  let y1 = clamp(((i32(gid.y) + 1) * fullH - 1) / i32(qH), 0, depthMax.y);

  // Reversed Z: smallest depth across the quarter-res block is the farthest surface, so sky
  // gaps beside near foreground silhouettes still receive valid marched clouds.
  let d00 = textureLoad(depthTex, vec2<i32>(x0, y0), 0);
  let d10 = textureLoad(depthTex, vec2<i32>(x1, y0), 0);
  let d01 = textureLoad(depthTex, vec2<i32>(x0, y1), 0);
  let d11 = textureLoad(depthTex, vec2<i32>(x1, y1), 0);
  let minDepth = min(min(d00, d10), min(d01, d11));

  let tLimit = select(
    maxDistM,
    min(nearLen / max(minDepth, 1e-30), maxDistM),
    minDepth > 0.0,
  );
  let limKm = tLimit * 0.001;
  let seg = vec2<f32>(segFull.x, min(segFull.y, tLimit));
  if (seg.y <= seg.x) {
    textureStore(outColor, vec2<i32>(gid.xy), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    textureStore(outDepth, vec2<i32>(gid.xy), vec4<f32>(limKm, limKm, 0.0, limKm));
    return;
  }

  let baseM = cu.layer.x;
  let topM = cu.layer.y;
  let thickness = topM - baseM;
  let t0 = seg.x;
  let t1 = seg.y;
  let segLen = t1 - t0;
  // Scale base step conservatively with distance so grazing mid-range clouds (15..40 km) use
  // the hero step budget smoothly instead of slicing into horizontal pancakes (#1207).
  let baseStepM = max(150.0, t0 * 0.016);
  let minSteps = min(CLOUD_STEPS, 20);
  let effectiveSteps = clamp(i32(ceil(segLen / baseStepM)), minSteps, CLOUD_STEPS);
  let dt = segLen / f32(effectiveSteps);
  let jit = select(0.5, cloudStepJitter(gid.xy, cu.temporal.w), cu.controls.z > 0.5);
  let tJit0 = t0 + jit * dt;
  let detailAllowed = CLOUD_USE_DETAIL && cu.controls.y > 0.5;
  // Cap empty-space jump stride physically in metres so distant grazing rays never leap across
  // an isolated cumulus tower (~1.2-2.2 km) in an un-jittered blind gap (#1207).
  let maxCloudEmptyStride = clamp(i32(420.0 / max(dt, 1.0)), 1, min(CLOUD_MAX_EMPTY_STRIDE, 2));
  let maxFastSkipStride = clamp(i32(900.0 / max(dt, 1.0)), 1, CLOUD_MAX_EMPTY_STRIDE);

  let sunLen = length(frame.sunDir.xyz);
  let sunDir = select(vec3<f32>(0.0, 0.0, 1.0), frame.sunDir.xyz / sunLen, sunLen > 1e-6);
  let sunVis = select(0.0, min(frame.sunDir.w, 1.0), frame.sunDir.w >= 0.0);
  let sunColor = min(
    select(vec3<f32>(0.0), frame.sunColor.rgb, frame.sunColor.rgb >= vec3<f32>(0.0)),
    vec3<f32>(1e6),
  );
  let sunElev = sunDir.z;
  let sunDay = smoothstep(-0.04, 0.08, sunElev) * sunVis;
  let useHifi = cu.hifi.x > 0.5;
  let activeSunDay = select(0.0, select(sunDay, smoothstep(-0.05, 0.08, sunElev) * sunVis, useHifi), CLOUD_USE_SUN);
  let skyLight = clamp(smoothstep(-0.12, 0.28, sunElev) * (0.25 + 0.75 * sunVis), 0.0, 1.0);
  let warmth = clamp(1.0 - smoothstep(0.0, 0.34, max(sunElev, 0.0)), 0.0, 1.0) * sunVis;
  let tauV = cu.shell1.y * select(0.0, min(frame.artDials.x, 100.0), frame.artDials.x >= 0.0);
  let mu = dot(dir, sunDir);
  let powderTermBase = smoothstep(0.15, 0.85, mu);
  let tintRGB = cu.atmosTint.xyz;

  // Hoist loop-invariant ambient hemisphere fill; compute direct solar transmittance and 3-octave HG phases only when sun is active.
  var sunRadBase = vec3<f32>(0.0);
  var sunRadTop = vec3<f32>(0.0);
  var skyTop: vec3<f32>;
  var groundBounce: vec3<f32>;
  var ph0: f32 = 0.0;
  var ph1: f32 = 0.0;
  var ph2: f32 = 0.0;
  if (useHifi) {
    let rawSkyTop = mix(hifiSkyLight.up.xyz, hifiSkyLight.side.xyz, 0.62) * 1.15;
    let rawGroundBounce = hifiSkyLight.down.xyz * 0.95;
    skyTop = min(select(vec3<f32>(0.0), rawSkyTop, rawSkyTop >= vec3<f32>(0.0)), vec3<f32>(1e6));
    groundBounce = min(
      select(vec3<f32>(0.0), rawGroundBounce, rawGroundBounce >= vec3<f32>(0.0)),
      vec3<f32>(1e6),
    );
  } else {
    let zenithTint = tintRGB * vec3<f32>(0.78, 0.86, 0.94);
    let horizTint = mix(vec3<f32>(0.72, 0.82, 0.96), tintRGB, 0.25);
    let warmAmb = mix(vec3<f32>(1.0), vec3<f32>(1.18, 0.72, 0.48), warmth * 0.65);
    skyTop = mix(zenithTint, horizTint, 0.48) * sunColor * warmAmb * (skyLight * 1.02);
    groundBounce = mix(vec3<f32>(0.15, 0.19, 0.27), horizTint * 0.30, 0.45) * sunColor * warmAmb * (skyLight * 0.72);
  }
  if (activeSunDay > 1e-4) {
    if (useHifi) {
      let rawStar = hifiU.star.xyz * HIFI_INV_SOLAR;
      let starNorm = min(select(vec3<f32>(0.0), rawStar, rawStar >= vec3<f32>(0.0)), vec3<f32>(1e6));
      let tBase = hifiSampleTrans(hifiTransTex, hifiLutSampler, hifiU, baseM, sunElev);
      let tTop = hifiSampleTrans(hifiTransTex, hifiLutSampler, hifiU, topM, sunElev);
      sunRadBase = starNorm * tBase * (activeSunDay * 16.0);
      sunRadTop = starNorm * tTop * (activeSunDay * 16.0);
    } else {
      let invSunElev = 1.0 / max(sunElev, 0.045);
      let sunExt = vec3<f32>(0.16, 0.40, 0.82) * tauV;
      let airBase = clamp(1.0 - baseM * cu.shell1.z, 0.05, 1.0);
      let airTop = clamp(1.0 - topM * cu.shell1.z, 0.05, 1.0);
      sunRadBase = sunColor * exp2(-min(airBase * invSunElev, 14.0) * sunExt * 1.44269504) * (activeSunDay * 16.0);
      sunRadTop = sunColor * exp2(-min(airTop * invSunElev, 14.0) * sunExt * 1.44269504) * (activeSunDay * 16.0);
    }
    ph0 = mix(
      cloudHenyeyGreenstein(mu, CLOUD_PHASE_FORWARD_G),
      cloudHenyeyGreenstein(mu, CLOUD_PHASE_BACK_G),
      CLOUD_PHASE_BACK_SHARE,
    );
    let mu1 = mu * CLOUD_MS_ECCENTRICITY;
    ph1 = CLOUD_MS_ENERGY * mix(
      cloudHenyeyGreenstein(mu1, CLOUD_PHASE_FORWARD_G),
      cloudHenyeyGreenstein(mu1, CLOUD_PHASE_BACK_G),
      CLOUD_PHASE_BACK_SHARE,
    );
    let mu2 = mu1 * CLOUD_MS_ECCENTRICITY;
    ph2 = (CLOUD_MS_ENERGY * CLOUD_MS_ENERGY) * mix(
      cloudHenyeyGreenstein(mu2, CLOUD_PHASE_FORWARD_G),
      cloudHenyeyGreenstein(mu2, CLOUD_PHASE_BACK_G),
      CLOUD_PHASE_BACK_SHARE,
    );
  }
  let nightFill = tintRGB * vec3<f32>(0.012, 0.016, 0.024);
  // Pre-clamp loop-invariant radiances <= 2048 so inner-loop cf16/cvec3 scattering never overflows 65504 even on 1e6 star tests.
  let sunRadBaseH = cvec3(min(max(sunRadBase, vec3<f32>(0.0)), vec3<f32>(2048.0)));
  let sunRadTopH = cvec3(min(max(sunRadTop, vec3<f32>(0.0)), vec3<f32>(2048.0)));
  let dSunRadH = sunRadTopH - sunRadBaseH;
  let skyTopH = cvec3(min(max(skyTop, vec3<f32>(0.0)), vec3<f32>(2048.0)));
  let groundBounceH = cvec3(min(max(groundBounce, vec3<f32>(0.0)), vec3<f32>(2048.0)));
  let dAmbH = skyTopH - groundBounceH;
  let nightFillH = cvec3(min(max(nightFill, vec3<f32>(0.0)), vec3<f32>(64.0)));
  let ph0H = cf16(ph0);
  let ph1H = cf16(ph1);
  let ph2H = cf16(ph2);
  let msExt1H = cf16(CLOUD_MS_EXTINCTION);
  let msExt2H = cf16(CLOUD_MS_EXTINCTION * CLOUD_MS_EXTINCTION);
  let powderTermBaseH = cf16(powderTermBase);
  // Hoist loop-invariant forward-scatter silver-lining angular lobe; skips 3 smoothsteps/step for ~80% of sky rays.
  let silverFwd0 = smoothstep(0.62, 0.985, mu);
  let silverFwd2 = silverFwd0 * silverFwd0;
  let silverFwdH = cf16(silverFwd2 * silverFwd2 * 0.42);
  let sunSUv = sunDir.xy * CLOUD_SHAPE_INV_PERIOD;
  // Hoist loop-invariant ray height curvature & noise UV slopes out of the 20..96-step march loop.
  let quadHeightCoeff = dir.x * dir.x * invTwoR;
  let dirSUv = dir.xy * CLOUD_SHAPE_INV_PERIOD;
  let dirDUv = dir.xy * CLOUD_DETAIL_INV_PERIOD;

  var TH: cf16 = cf16(1.0);
  var LH = cvec3(cf16(0.0));
  var dAcc: f32 = 0.0;
  var wAcc: f32 = 0.0;
  var i: i32 = 0;
  var emptyRun: i32 = 0;
  var prevStride: i32 = 1;
  var skipPhased = false;
  var lastWeatherT: f32 = -1e9;
  var cachedCov: f32 = 0.0;
  var cachedEffThick: f32 = 1.0;
  var cachedInvEffThick: f32 = 0.0;
  var cachedThreshold: f32 = 1.0;
  var cachedInvCovRange: f32 = 0.0;
  var cachedCovScale: f32 = 0.6;
  var cachedThresholdH: cf16 = cf16(1.0);
  var cachedInvCovRangeH: cf16 = cf16(0.0);
  var cachedCovScaleH: cf16 = cf16(0.6);
  var cachedDensityScale: f32 = 1.0;

  loop {
    if (i >= effectiveSteps) {
      break;
    }
    let t = tJit0 + f32(i) * dt;
    let heightM = h0 + t * (dir.z - t * quadHeightCoeff);
    var hitCoarse = false;
    var cov: f32 = 0.0;
    var invEffThick: f32 = 0.0;
    var hf: f32 = 0.0;
    var densityScale: f32 = 1.0;
    var coarseD: f32 = 0.0;
    var fastSkip = false;

    if (heightM > baseM && heightM < topM) {
      // Weather map texels span 1.25 km; reuse the bilinear sample across consecutive steps within 300 m.
      if (abs(t - lastWeatherT) >= 300.0) {
        let pXy = dir.xy * t;
        let wUv = clamp(
          vec2<f32>(0.5) + (pXy - cu.weather.xy) * cu.weather.z,
          vec2<f32>(0.0),
          vec2<f32>(1.0),
        );
        let weather = textureSampleLevel(weatherTex, clampSampler, wUv, 0.0);
        cachedCov = weather.x;
        if (cachedCov >= 0.01) {
          let covC = clamp(cachedCov, 0.0, 1.0);
          let covReach = covC * CLOUD_COVERAGE_REACH;
          cachedThreshold = 1.0 - covReach;
          cachedInvCovRange = 1.0 / covReach;
          cachedCovScale = 0.6 + 0.4 * covC;
          cachedThresholdH = cf16(cachedThreshold);
          cachedInvCovRangeH = cf16(cachedInvCovRange);
          cachedCovScaleH = cf16(cachedCovScale);
          let typeScale = mix(1.0, mix(0.74, 1.0, weather.y), cu.weather.w);
          cachedEffThick = max(thickness * typeScale, 1.0);
          cachedInvEffThick = 1.0 / cachedEffThick;
          cachedDensityScale = weather.z;
        }
        lastWeatherT = t;
      }
      cov = cachedCov;
      if (cov < 0.01) {
        fastSkip = true;
      } else {
        invEffThick = cachedInvEffThick;
        hf = (heightM - baseM) * invEffThick;
        if (hf > 0.0 && hf < 1.0) {
          let hfH0 = cf16(hf);
          let hp = cloudRiseH(hfH0) * (cf16(1.0) - smoothstep(cf16(0.35), cf16(1.0), hfH0 * cachedCovScaleH));
          if (hp > cachedThresholdH) {
            let sUv = vec3<f32>(
              cu.noiseOffset.x + dirSUv.x * t,
              cu.noiseOffset.y + dirSUv.y * t,
              heightM * CLOUD_SHAPE_INV_PERIOD,
            );
            let shapeVal = cf16(textureSampleLevel(shapeTex, repeatSampler, sUv, 0.0).x);
            coarseD = f32(clamp((shapeVal * hp - cachedThresholdH) * cachedInvCovRangeH, cf16(0.0), cf16(1.0)));
            densityScale = cachedDensityScale;
            hitCoarse = coarseD > 0.002;
          } else {
            fastSkip = true;
          }
        } else {
          fastSkip = true;
        }
      }
    } else {
      fastSkip = true;
    }

    if (hitCoarse) {
      if (prevStride > 1) {
        // Rewind to the first skipped step; emptyRun resets to 0, guaranteeing progress.
        i = max(0, i - (prevStride - 1));
        prevStride = 1;
        emptyRun = 0;
        skipPhased = false;
        continue;
      }
      emptyRun = 0;
      prevStride = 1;
      skipPhased = false;
      let distFade = 1.0 - smoothstep(fadeStartM, fadeEndM, t);
      var d = coarseD;
      // Skip 32^3 detail erosion once voxels shrink below quarter-res pixel footprint or deep in opaque cloud.
      if (detailAllowed && t < 18000.0 && TH > cf16(0.08)) {
        let dUv = vec3<f32>(
          cu.noiseOffset.z + dirDUv.x * t,
          cu.noiseOffset.w + dirDUv.y * t,
          heightM * CLOUD_DETAIL_INV_PERIOD,
        );
        let dn = textureSampleLevel(detailTex, repeatSampler, dUv, 0.0).x;
        d = cloudErode(d, dn, hf);
      }
      let lightScale = cu.layer.w * densityScale;
      let dens = d * lightScale * distFade;
      if (dens > 0.002) {
        var od: f32 = 0.0;
        if (activeSunDay > 1e-4) {
          let p = dir * t;
          let farOrDeep = t > 9000.0 || TH < cf16(0.35);
          let midRange = t > 3500.0 || TH < cf16(0.65);
          var lightSteps = CLOUD_LIGHT_STEPS;
          var growth = CLOUD_LIGHT_STEP_GROWTH;
          if (farOrDeep && CLOUD_LIGHT_STEPS > 3) {
            lightSteps = 3;
            growth = 2.35;
          } else if (midRange && CLOUD_LIGHT_STEPS > 4) {
            lightSteps = 4;
            growth = 2.15;
          }
          // Peel k = 0 (optional detail erosion) out of k = 1..lightSteps-1 so the remaining steps stay detailTex-free,
          // and factor loop-invariant lightScale = cu.layer.w * densityScale out of all light steps.
          var ls: f32 = CLOUD_LIGHT_STEP_M;
          var lt: f32 = ls;
          let effTopM = baseM + cachedEffThick;
          let detailInLight = detailAllowed && t < 10000.0 && TH > cf16(0.2);
          let lThresholdH = cachedThresholdH;
          let lInvCovRangeH = cachedInvCovRangeH;
          let lCovScaleH = cachedCovScaleH;
          let odMaxRaw = 360.0 / max(lightScale, 1e-6);
          let lp0 = p + sunDir * lt;
          let lh0 = fastHeightAboveFloor(lp0.x, lp0.z, h0, invTwoR);
          var odRaw: f32 = 0.0;
          var exitLight = lh0 >= effTopM && sunElev >= 0.0;
          if (!exitLight) {
            if (lh0 > baseM) {
              odRaw = f32(sampleDensityWithWeather(
                lp0,
                lh0,
                lThresholdH,
                lInvCovRangeH,
                lCovScaleH,
                invEffThick,
                detailInLight && CLOUD_DETAIL_LIGHT_STEPS > 0,
              )) * ls;
              exitLight = odRaw > odMaxRaw;
            }
            if (!exitLight) {
              let baseSUv = vec2<f32>(
                cu.noiseOffset.x + dirSUv.x * t,
                cu.noiseOffset.y + dirSUv.y * t,
              );
              for (var k: i32 = 1; k < lightSteps; k = k + 1) {
                ls = ls * growth;
                lt = lt + ls;
                let lpX = p.x + sunDir.x * lt;
                let lpZ = p.z + sunDir.z * lt;
                let lh = fastHeightAboveFloor(lpX, lpZ, h0, invTwoR);
                if (lh >= effTopM && sunElev >= 0.0) {
                  break;
                }
                odRaw = odRaw + f32(sampleCoarseLightDensityUv(
                  baseSUv.x + sunSUv.x * lt,
                  baseSUv.y + sunSUv.y * lt,
                  lh,
                  baseM,
                  lThresholdH,
                  lInvCovRangeH,
                  lCovScaleH,
                  invEffThick,
                )) * ls;
                if (odRaw > odMaxRaw) {
                  break;
                }
              }
            }
          }
          od = odRaw * lightScale;
        }
        let hfH = cf16(hf);
        let heightAoH = cf16(0.48) + cf16(0.52) * hfH;
        let ambH = (groundBounceH + dAmbH * (cf16(0.25) + cf16(0.75) * hfH)) * heightAoH + nightFillH;
        var LsH = ambH;
        if (activeSunDay > 1e-4) {
          let sOdL2H = max(cf16(-(CLOUD_SIGMA_PER_M * 1.44269504) * od), cf16(-20.0));
          var powderTermH = cf16(1.0);
          if (powderTermBaseH < cf16(0.999)) {
            let pH = cf16(1.0) - exp2(max(cf16(-dens * (CLOUD_SIGMA_PER_M * CLOUD_POWDER_M * 1.44269504)), cf16(-20.0)));
            powderTermH = mix(mix(cf16(1.0), pH, cf16(0.55)), cf16(1.0), powderTermBaseH);
          }
          // Apply powder edge contrast only to 1st-order direct scattering and preserve isotropic
          // deep water-droplet multiple scattering so sunlit cloud tops gleam bright white from
          // above and away from the star instead of crushing into dark purple-grey.
          let lightTrH = exp2(sOdL2H);
          let directMsH = ph0H * lightTrH * powderTermH;
          var silverH: cf16 = cf16(0.0);
          if (silverFwdH > cf16(0.0)) {
            let crestH = cf16(0.35) + cf16(0.65) * cf16(smoothstep(0.22, 0.92, hf));
            let rimH = cf16(smoothstep(0.02, 0.28, d)) * (cf16(1.0) - cf16(smoothstep(0.32, 0.92, d)));
            silverH = silverFwdH * crestH * rimH * lightTrH;
          }
          let isoMsH = (cf16(0.145) * (cf16(0.35) + cf16(0.65) * hfH)) * exp2(sOdL2H * cf16(0.065));
          let msH =
            directMsH +
            ph1H * exp2(sOdL2H * msExt1H) +
            ph2H * exp2(sOdL2H * msExt2H) +
            isoMsH +
            silverH;
          let sunRadH = sunRadBaseH + dSunRadH * hfH;
          LsH = LsH + sunRadH * msH;
        }

        let segTH = exp2(max(cf16(-dens * (CLOUD_SIGMA_PER_M * 1.44269504) * dt), cf16(-20.0)));
        let wH = TH * (cf16(1.0) - segTH);
        LH = LH + LsH * wH;
        let wF = f32(wH);
        dAcc = dAcc + t * wF;
        wAcc = wAcc + wF;
        TH = TH * segTH;
        if (TH < cf16(0.02)) {
          TH = cf16(0.0);
          break;
        }
      }
      i = i + 1;
    } else {
      emptyRun = emptyRun + 1;
      var targetStride: i32 = 1;
      if (fastSkip) {
        targetStride = maxFastSkipStride;
      } else if (emptyRun >= 1) {
        targetStride = maxCloudEmptyStride;
      }
      var stride = targetStride;
      // Offset the first multi-step skip by per-pixel/frame jitter so every residue class mod
      // targetStride is covered spatially and temporally with zero blind zones (#1207).
      if (!skipPhased && targetStride > 1 && cu.controls.z > 0.5) {
        stride = clamp(1 + i32(jit * f32(targetStride)), 1, targetStride);
        skipPhased = true;
      }
      prevStride = stride;
      i = i + stride;
    }
  }

  let reprojDistM = select(0.5 * (t0 + t1), dAcc / max(wAcc, 1e-4), wAcc > 1e-4);
  var T = f32(TH);
  let L = vec3<f32>(LH);
  var outL = L;
  if (T < 0.9999) {
    // Exact insertion of (L, T) at reprojDistM into an already-hazed background colour buffer:
    // L_1 + T_1 * (L + T * (L_2 + T_2 * bg)) = (1 - T) * L_1 + T_1 * L + T * bg_hazed.
    if (useHifi) {
      let inSlab = hifiU.flags.z > -0.1 && hifiU.flags.z < hifiU.geom.x && abs(hifiU.geom.z) <= 1.0;
      if (inSlab) {
        let atm = hifiCloudNearAerial(uv, dir, reprojDistM);
        let atmTr = select(1.0, clamp(atm.transmittance, 0.0, 1.0), atm.transmittance >= 0.0);
        let atmScat = min(
          select(vec3<f32>(0.0), atm.inScatter, atm.inScatter >= vec3<f32>(0.0)),
          vec3<f32>(1e6),
        );
        outL = atmTr * L + (1.0 - T) * atmScat;
      }
    } else if (tauV > 0.0 && cu.shell1.z > 0.0) {
      let tauCloud = tauV * (reprojDistM * cu.shell1.z);
      let atm = skyNearAtmosphere(tauCloud, tintRGB, sunColor, skyLight, warmth, mu);
      outL = atm.transmittance * L + (1.0 - T) * atm.inScatter;
    }
    if (CLOUD_USE_FAR_DISSOLVE && cu.range.w > 0.0) {
      let farBlend = smoothstep(fadeStartM, fadeEndM, reprojDistM) * clamp(cu.range.w, 0.0, 0.95);
      let keep = clamp(1.0 - farBlend, 0.0, 1.0);
      outL = outL * keep;
      T = mix(1.0, T, keep);
    }
  }

  let cappedL = vec3<f32>(cvec3(clampCloudHdr(outL)));
  let safeT = select(1.0, clamp(T, 0.0, 1.0), T >= 0.0);
  textureStore(outColor, vec2<i32>(gid.xy), vec4<f32>(cappedL, safeT));
  // x: marchEndKm (for disocclusion), y: reprojDistKm, z: hasSegment, w: opaque tLimitKm
  textureStore(outDepth, vec2<i32>(gid.xy), vec4<f32>(t1 * 0.001, reprojDistM * 0.001, 1.0, limKm));
}
`;

function buildCloudMarchWgsl(useF16: boolean): string {
  return `${buildCloudMarchPreludeWgsl(useF16)}${CLOUD_MARCH_MAIN_WGSL}`;
}

export const CLOUD_MARCH_WGSL = buildCloudMarchWgsl(false);
export const CLOUD_MARCH_F16_WGSL = buildCloudMarchWgsl(true);
