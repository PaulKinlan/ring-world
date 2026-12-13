// Fragment shader helpers and entry tails for TerrainPass toroidal clipmap sampling (#5376, #4722).
// Prepended with FRAME_UNIFORMS_WGSL, SEASON_LOOK_WGSL, OCTAHEDRAL_WGSL, ambientSampleWgsl,
// shadowAtWgsl, analytical surfaceMat(@group(3) @binding(4)), terrain-sample.wgsl, and terrain.wgsl base.

override TER_HAS_AO: bool = true;
override TER_HAS_NEAR_SHADOW: bool = true;
override TER_SURFACES_ACTIVE: bool = true;

struct ClipmapStageSurface {
  albedo: vec3<f32>,
  roughness: f32,
  localN: vec3<f32>,
};

fn tcPassClassifySurfaceId(
  shoreWater: f32,
  albedo: vec3<f32>,
  roughness: f32,
  localNz: f32,
) -> u32 {
  if (shoreWater > 0.5) {
    return 0u;
  }
  if (roughness < 0.72 && min(albedo.r, min(albedo.g, albedo.b)) > 0.55) {
    return 4u;
  }
  if (roughness < 0.50) {
    return 5u;
  }
  if (1.0 - localNz > 0.16) {
    return 3u;
  }
  if (roughness >= 0.85 && albedo.r - albedo.g > 0.03) {
    return 1u;
  }
  if (
    roughness >= 0.82 &&
    abs(albedo.r - albedo.g) <= 0.045 &&
    albedo.g <= albedo.r + 0.025 &&
    max(albedo.r, albedo.b) < 0.45
  ) {
    return 3u;
  }
  return 2u;
}

fn tcPassSurfaceMoisture(heightAboveWaterM: f32, localNz: f32) -> f32 {
  if (!TER_HAS_WET || heightAboveWaterM >= 12.0 || localNz <= 0.65) {
    return 0.0;
  }
  let nearShore = 1.0 - smoothstep(0.0, 12.0, heightAboveWaterM);
  let flatEnough = 1.0 - smoothstep(0.12, 0.35, 1.0 - localNz);
  return clamp(nearShore, 0.0, 1.0) * flatEnough;
}

fn tcEvaluateFarFallback(
  detailPosM: vec3<f32>,
  macroNormal: vec3<f32>,
  baseAlbedo: vec3<f32>,
  baseRoughness: f32,
  moisture: f32,
  materialId: u32,
  distM: f32,
  cylCosSin: vec2<f32>,
) -> SurfaceMaterialResult {
  let macroN = surfaceSafeNormalize(macroNormal, vec3<f32>(0.0, 0.0, 1.0));
  let enabledMix = clamp(surfaceMat.flags.x, 0.0, 1.0);
  if (enabledMix <= 0.0 || materialId == 0u) {
    var passOut: SurfaceMaterialResult;
    passOut.albedo = max(baseAlbedo, vec3<f32>(0.0));
    passOut.localNormal = macroN;
    passOut.normal = surfaceRotateToWorld(macroN, cylCosSin);
    passOut.roughness = clamp(baseRoughness, 0.04, 1.0);
    passOut.normalRoughness = vec4<f32>(0.0);
    return passOut;
  }

  let slope = clamp(1.0 - clamp(macroN.z, 0.0, 1.0), 0.0, 1.0);
  let maxLayers = surfaceMat.flags.y;
  let d = max(distM, 0.0);
  let tintBlend = sm_f(clamp(surfaceMat.strataColorB.a, 0.0, 1.0));
  let safeBase = max(sm_v3(baseAlbedo), sm_v3(0.0));
  let sandOverride = materialId == 1u && surfaceMat.layerIds.x != 4u && surfaceMat.layerIds.x != 11u;
  let flatTintBlend = select(tintBlend, tintBlend * sm_f(0.12), sandOverride);
  let snowMask = select(
    0.0,
    surfaceSnowFactor(detailPosM.z, slope, materialId, surfaceMat.strata.w),
    TER_HAS_SNOW,
  );
  let snowFull = TER_HAS_SNOW && snowMask >= 0.995;
  var albedo = safeBase;
  var roughness = sm_f(clamp(baseRoughness, 0.04, 1.0));
  let macroH = sm_v3(macroN);
  var localN = macroH;

  if (!snowFull) {
    let baseW = sm_v4(surfaceLayerWeights(slope, detailPosM.z, moisture, materialId, maxLayers));
    let col0 = mix(safeBase, sm_v3(surfaceMat.layerTint0.rgb), flatTintBlend);
    let col1 = mix(safeBase, sm_v3(surfaceMat.layerTint1.rgb), tintBlend);
    let col2 = mix(safeBase, sm_v3(surfaceMat.layerTint2.rgb), tintBlend);
    let col3 = mix(safeBase, sm_v3(surfaceMat.layerTint3.rgb), tintBlend);
    albedo = col0 * baseW.x + col1 * baseW.y + col2 * baseW.z + col3 * baseW.w;
    let r0 = sm_f(clamp(select(surfaceMat.layerTint0.a, 0.90, sandOverride), 0.06, 0.98));
    let r1 = sm_f(clamp(surfaceMat.layerTint1.a, 0.06, 0.98));
    let r2 = sm_f(clamp(surfaceMat.layerTint2.a, 0.06, 0.98));
    let r3 = sm_f(clamp(surfaceMat.layerTint3.a, 0.06, 0.98));
    roughness = r0 * baseW.x + r1 * baseW.y + r2 * baseW.z + r3 * baseW.w;

    if (TER_HAS_STRATA && surfaceMat.strata.x > 0.0 && surfaceMat.strata.y > 0.0) {
      let rockExposure = clamp(f32(baseW.z) + f32(baseW.y) * 0.45 + 0.15 * smoothstep(0.05, 0.25, slope), 0.0, 1.0);
      if (rockExposure > 0.001) {
        let strataFade = 1.0 - smoothstep(1800.0, 6000.0, d) * 0.45;
        let strataMod = surfaceStrataTint(
          detailPosM.xy,
          detailPosM.z,
          surfaceMat.strata.x * rockExposure * strataFade,
          surfaceMat.strata.y,
          surfaceMat.strataColorA.rgb,
          surfaceMat.strataColorB.rgb,
        );
        albedo = clamp(albedo * strataMod, sm_v3(0.0), sm_v3(1.5));
      }
    }

    var hasFarMassif = false;
    var farMassifX = sm_f(0.5);
    if (d < 24000.0) {
      let geoVis = 1.0 - smoothstep(10000.0, 24000.0, d);
      if (geoVis > 0.005) {
        let rockness = clamp(f32(baseW.z) + f32(baseW.y) * 0.55 + smoothstep(0.06, 0.24, slope) * 0.45, 0.0, 1.0);
        let tonalAmp = sm_f(mix(0.48, 1.0, rockness) * geoVis);
        let farNoiseUv = vec2<f32>(
          detailPosM.x * 0.0078125 + detailPosM.z * 0.015625,
          detailPosM.y * 0.0078125 - detailPosM.z * 0.011,
        );
        if (d < 16000.0) {
          let midGradFade = 1.0 - smoothstep(1600.0, 6000.0, d);
          var gMidX = sm_f(0.0);
          var gMidGrad = sm_v2(0.0, 0.0);
          if (midGradFade > 0.001) {
            let gMid = surfaceNoiseGradH(detailPosM.xy * 0.03125, 127);
            gMidX = gMid.x;
            gMidGrad = gMid.yz;
          } else {
            gMidX = surfaceNoiseValH(detailPosM.xy * 0.03125, 127);
          }
          let gFar = surfaceNoiseGradH(farNoiseUv, 31);
          let gMassif = surfaceNoiseGradH(detailPosM.xy * 0.00390625, 15);
          hasFarMassif = true;
          farMassifX = gMassif.x;
          let tonalDelta =
            (gMidX - sm_f(0.5)) * sm_f(0.28) +
            (gFar.x - sm_f(0.5)) * sm_f(0.36) +
            (gMassif.x - sm_f(0.5)) * sm_f(0.26);
          albedo = clamp(albedo * (sm_f(1.0) + tonalDelta * tonalAmp), sm_v3(0.0), sm_v3(1.5));
          let cragSlope =
            (gMidGrad * sm_f(0.14 * midGradFade) +
              gFar.yz * sm_f(0.13) +
              gMassif.yz * sm_f(0.09)) *
            sm_f(mix(0.38, 1.0, rockness) * geoVis * (1.0 - smoothstep(3500.0, 16000.0, d)));
          localN = surfaceSafeNormalizeH(
            sm_v3(localN.x - cragSlope.x, localN.y - cragSlope.y, localN.z),
            macroH,
          );
        } else {
          let gMidX = surfaceNoiseValH(detailPosM.xy * 0.03125, 127);
          let gFarX = surfaceNoiseValH(farNoiseUv, 31);
          let gMassifX = surfaceNoiseValH(detailPosM.xy * 0.00390625, 15);
          hasFarMassif = true;
          farMassifX = gMassifX;
          let tonalDelta =
            (gMidX - sm_f(0.5)) * sm_f(0.28) +
            (gFarX - sm_f(0.5)) * sm_f(0.36) +
            (gMassifX - sm_f(0.5)) * sm_f(0.26);
          albedo = clamp(albedo * (sm_f(1.0) + tonalDelta * tonalAmp), sm_v3(0.0), sm_v3(1.5));
        }
      }
    }

    if (TER_HAS_GEOLOGY && slope > 0.30 && d < 4800.0 && materialId != 0u && snowMask < 0.95) {
      if (slope < 0.50 && d < 1200.0) {
        let talusRes = applyTalusScreeTransition(
          detailPosM, macroN, albedo, roughness, localN, slope, materialId, snowMask, d,
        );
        albedo = talusRes.albedo;
        roughness = talusRes.roughness;
        localN = talusRes.localNormal;
      }
      if (slope > 0.42) {
        let cliffRes = applyCliffGeology(
          detailPosM, macroN, albedo, roughness, localN, slope, materialId, snowMask, d,
        );
        albedo = cliffRes.albedo;
        roughness = cliffRes.roughness;
        localN = cliffRes.localNormal;
      }
    }

    albedo = surfaceApplyDryGrass(albedo, slope, materialId);

    if (TER_HAS_CANOPY && materialId == 2u && d > 260.0 && d < 26000.0 && slope < 0.38 && snowMask < 0.95) {
      let canopyRes = applyFarForestCanopyCore(
        detailPosM, macroN, albedo, roughness, localN, slope, materialId, snowMask, d, hasFarMassif, farMassifX,
      );
      albedo = canopyRes.albedo;
      roughness = canopyRes.roughness;
      localN = canopyRes.localNormal;
    }
  }

  if (TER_HAS_SNOW && snowMask > 0.005) {
    let rawSnowAlb = mix(sm_v3(safeBase), sm_v3(surfaceMat.snowColor.rgb), sm_f(tintBlend));
    let rawSnowR = clamp(sm_f(surfaceMat.strataColorA.a), sm_f(0.08), sm_f(0.96));
    var snowAlb = rawSnowAlb;
    var snowR = rawSnowR;
    var snowN = macroH;
    if (d < 5500.0 && slope < 0.62) {
      let sastrugi = applyAlpineSnowSastrugi(
        detailPosM, macroN, rawSnowAlb, rawSnowR, macroH, slope, d,
      );
      snowAlb = sastrugi.albedo;
      snowR = sastrugi.roughness;
      snowN = sastrugi.localNormal;
    }
    let snowMaskH = sm_f(snowMask);
    if (snowFull) {
      albedo = snowAlb;
      roughness = snowR;
      localN = snowN;
    } else {
      albedo = mix(albedo, snowAlb, snowMaskH);
      roughness = mix(roughness, snowR, snowMaskH);
      localN = surfaceSafeNormalizeH(mix(localN, snowN, snowMaskH), macroH);
    }
  }

  let enabledMixH = sm_f(enabledMix);
  let finalAlbedo = vec3<f32>(mix(sm_v3(safeBase), albedo, enabledMixH));
  let finalRough = clamp(mix(baseRoughness, f32(roughness), enabledMix), 0.04, 1.0);
  let finalLocalN = vec3<f32>(surfaceSafeNormalizeH(mix(macroH, localN, enabledMixH), macroH));
  var out: SurfaceMaterialResult;
  out.albedo = finalAlbedo;
  out.localNormal = finalLocalN;
  out.normal = surfaceRotateToWorld(finalLocalN, cylCosSin);
  out.roughness = finalRough;
  out.normalRoughness = vec4<f32>(0.0);
  return out;
}

fn tcSampleTileBase(
  atlasUv: vec2<f32>,
  layer: u32,
  packedParent: u32,
  morph: f32,
  shoreWater: f32,
  suppressFrac: f32,
  waterClearanceM: f32,
) -> ClipmapStageSurface {
  let minUv = vec2<f32>(MAT_UV_MIN);
  let maxUv = vec2<f32>(MAT_UV_MAX);
  let matUv = clamp((atlasUv * 64.0 + 0.5) * (1.0 / 65.0), minUv, maxUv);
  var mat = textureSampleLevel(materialTex, linearSampler, matUv, i32(layer), 0.0);
  var slope = textureSampleLevel(slopeTex, linearSampler, matUv, i32(layer), 0.0).rg;
  if (morph > 0.002 && (packedParent & 0x80000000u) != 0u) {
    let parentLayer = (packedParent >> 2u) & 0x03ffffffu;
    let pMatUv = terrainParentMatUv(matUv, packedParent);
    let pMat = textureSampleLevel(materialTex, linearSampler, pMatUv, i32(parentLayer), 0.0);
    let pSlope = textureSampleLevel(slopeTex, linearSampler, pMatUv, i32(parentLayer), 0.0).rg;
    if (TER_HAS_WATER) {
      let pDiffRgb = pMat.rgb - terrain.waterMaterial.rgb;
      var pIsWater = 0.0;
      if (dot(pDiffRgb, pDiffRgb) < 0.0064) {
        pIsWater =
          (1.0 - smoothstep(0.01, 0.08, length(pDiffRgb))) *
          (1.0 - smoothstep(0.02, 0.12, abs(pMat.a - terrain.waterMaterial.a)));
      }
      mat = mix(mat, mix(pMat, mat, pIsWater), morph);
      slope = mix(slope, mix(pSlope, slope, pIsWater), morph);
    } else {
      mat = mix(mat, pMat, morph);
      slope = mix(slope, pSlope, morph);
    }
  }
  if (TER_HAS_WATER) {
    mat = mix(mat, terrain.waterMaterial, shoreWater);
    slope = slope * (1.0 - shoreWater);
  }
  if (TER_HAS_WATER && TER_HAS_SUPPRESS) {
    if (suppressFrac > 0.0 && waterClearanceM < 12.0) {
      let wDiffRgb = mat.rgb - terrain.waterMaterial.rgb;
      if (dot(wDiffRgb, wDiffRgb) < 0.0064 || mat.a < 0.78) {
        let isWaterTexel =
          (1.0 - smoothstep(0.01, 0.08, length(wDiffRgb))) *
          (1.0 - smoothstep(0.02, 0.12, abs(mat.a - terrain.waterMaterial.a)));
        if (isWaterTexel > 0.99) {
          let seabedMix = suppressFrac * (1.0 - smoothstep(0.01, 0.15, waterClearanceM));
          mat = mix(mat, terrain.seabedMaterial, seabedMix);
        } else if (mat.a < 0.78) {
          var cleanMat = sampleMatSuppressed(matUv, layer, suppressFrac);
          if (morph > 0.002 && (packedParent & 0x80000000u) != 0u) {
            let parentLayer = (packedParent >> 2u) & 0x03ffffffu;
            let pMatUv = terrainParentMatUv(matUv, packedParent);
            cleanMat = mix(cleanMat, sampleMatSuppressed(pMatUv, parentLayer, suppressFrac), morph);
          }
          mat = cleanMat;
        }
      }
    }
  }
  var out: ClipmapStageSurface;
  out.albedo = mat.rgb;
  out.roughness = mat.a;
  out.localN = normalize(vec3<f32>(-slope.x, -slope.y, 1.0));
  return out;
}

fn tcEvaluateNearTintFallback(
  detailZ: f32,
  macroNormal: vec3<f32>,
  baseAlbedo: vec3<f32>,
  baseRoughness: f32,
  moisture: f32,
  materialId: u32,
) -> ClipmapStageSurface {
  var out: ClipmapStageSurface;
  let macroN = surfaceSafeNormalize(macroNormal, vec3<f32>(0.0, 0.0, 1.0));
  let enabledMix = clamp(surfaceMat.flags.x, 0.0, 1.0);
  if (enabledMix <= 0.0 || materialId == 0u) {
    out.albedo = max(baseAlbedo, vec3<f32>(0.0));
    out.roughness = clamp(baseRoughness, 0.04, 1.0);
    out.localN = macroN;
    return out;
  }
  let slope = clamp(1.0 - clamp(macroN.z, 0.0, 1.0), 0.0, 1.0);
  let tintBlend = clamp(surfaceMat.strataColorB.a, 0.0, 1.0);
  let sandOverride = materialId == 1u && surfaceMat.layerIds.x != 4u && surfaceMat.layerIds.x != 11u;
  let flatTintBlend = select(tintBlend, tintBlend * 0.12, sandOverride);
  let baseW = surfaceLayerWeights(slope, detailZ, moisture, materialId, surfaceMat.flags.y);
  let col0 = mix(baseAlbedo, surfaceMat.layerTint0.rgb, flatTintBlend);
  let col1 = mix(baseAlbedo, surfaceMat.layerTint1.rgb, tintBlend);
  let col2 = mix(baseAlbedo, surfaceMat.layerTint2.rgb, tintBlend);
  let col3 = mix(baseAlbedo, surfaceMat.layerTint3.rgb, tintBlend);
  var alb = col0 * baseW.x + col1 * baseW.y + col2 * baseW.z + col3 * baseW.w;
  let r0 = clamp(select(surfaceMat.layerTint0.a, 0.90, sandOverride), 0.06, 0.98);
  var rgh = r0 * baseW.x + clamp(surfaceMat.layerTint1.a, 0.06, 0.98) * baseW.y + clamp(surfaceMat.layerTint2.a, 0.06, 0.98) * baseW.z + clamp(surfaceMat.layerTint3.a, 0.06, 0.98) * baseW.w;
  if (TER_HAS_SNOW) {
    let snowMask = surfaceSnowFactor(detailZ, slope, materialId, surfaceMat.strata.w);
    if (snowMask > 0.005) {
      let snowAlb = mix(baseAlbedo, surfaceMat.snowColor.rgb, tintBlend);
      alb = mix(alb, snowAlb, snowMask);
      rgh = mix(rgh, clamp(surfaceMat.strataColorA.a, 0.08, 0.96), snowMask);
    }
  }
  out.albedo = mix(baseAlbedo, alb, enabledMix);
  out.roughness = clamp(mix(baseRoughness, rgh, enabledMix), 0.04, 1.0);
  out.localN = macroN;
  return out;
}
