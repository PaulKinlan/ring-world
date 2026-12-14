import { TILE_HEIGHT_SAMPLES, TILE_QUADS, tileEdgeM } from '@arcward/core';

const LAYER_HEIGHT_FLOATS = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;

/**
 * Applies `softenPointyRenderHeights` when `maxH` clears shoreline elevation and caches the
 * resulting elevation buffer into `layerHeights[layer]` so GroundCover matches terrain crests.
 */
export function resolveSoftenedLayerHeights(
  rawHeights: Float32Array,
  smoothScratch: Float32Array,
  level: number,
  maxH: number,
  waterLevelM: number,
  layerHeights: Float32Array,
  layerHasHeights: Uint8Array,
  layer: number,
): Float32Array {
  const uploadHeights =
    maxH > waterLevelM + 1.5
      ? softenPointyRenderHeights(
          rawHeights,
          smoothScratch,
          tileEdgeM(level) / TILE_QUADS,
          waterLevelM,
        )
      : rawHeights;
  if (uploadHeights.length >= LAYER_HEIGHT_FLOATS) {
    layerHeights.set(
      uploadHeights.length === LAYER_HEIGHT_FLOATS
        ? uploadHeights
        : uploadHeights.subarray(0, LAYER_HEIGHT_FLOATS),
      layer * LAYER_HEIGHT_FLOATS,
    );
    layerHasHeights[layer] = 1;
  } else {
    layerHasHeights[layer] = 0;
  }
  return uploadHeights;
}

/**
 * Softens isolated upward V-cusp peaks and coarse LOD pyramid spikes once at tile upload time
 * (0.000 ms runtime GPU cost). Operates purely inside the `67x67` 1-texel overlap apron (`[1..65]`
 * reading from immutable `src[ix+-1, iy+-1]`), keeping tile border seams bit-exact while leaving
 * oceans, shorelines (`<= waterLevelM + 1.5 m`), flat planes, and gentle slopes untouched (#6183).
 */
export function softenPointyRenderHeights(
  src: Float32Array,
  dst: Float32Array,
  stepM: number,
  waterLevelM = 0,
): Float32Array {
  if (src.length < LAYER_HEIGHT_FLOATS || dst.length < LAYER_HEIGHT_FLOATS || stepM <= 0) {
    return src;
  }
  const shoreLo = waterLevelM + 1.5;
  const invShoreBand = 1 / 6;
  const cuspThresh = Math.max(0.22, 0.032 * stepM);
  const spikeThresh = cuspThresh * 0.45;
  const coarseBlend = Math.min(1, Math.max(0, (stepM - 4) / 28)) * 0.24;

  let changed = false;
  for (let iy = 1; iy < TILE_HEIGHT_SAMPLES - 1; iy++) {
    const row = iy * TILE_HEIGHT_SAMPLES;
    for (let ix = 1; ix < TILE_HEIGHT_SAMPLES - 1; ix++) {
      const idx = row + ix;
      const r = src[idx] as number;
      if (!(r > shoreLo)) continue;
      const hW = Math.max(src[idx - 1] as number, waterLevelM);
      const hE = Math.max(src[idx + 1] as number, waterLevelM);
      const hS = Math.max(src[idx - TILE_HEIGHT_SAMPLES] as number, waterLevelM);
      const hN = Math.max(src[idx + TILE_HEIGHT_SAMPLES] as number, waterLevelM);
      const hMidS = 0.5 * (hW + hE);
      const hMidU = 0.5 * (hS + hN);
      const hAvg = 0.5 * (hMidS + hMidU);
      const excess = r - hAvg;
      if (excess <= 0) continue;
      const lapS = r - hMidS;
      const lapU = r - hMidU;
      const spikeExcess = Math.max(0, Math.min(lapS, lapU) - spikeThresh);
      const crestExcess = Math.max(0, excess - cuspThresh);
      const rawDelta = spikeExcess * 0.72 + crestExcess * 0.44 + excess * coarseBlend;
      if (rawDelta <= 0) continue;
      if (!changed) {
        dst.set(src.length === LAYER_HEIGHT_FLOATS ? src : src.subarray(0, LAYER_HEIGHT_FLOATS));
        changed = true;
      }
      const st = Math.min(1, (r - shoreLo) * invShoreBand);
      const shoreW = st * st * (3 - 2 * st);
      const delta = Math.min(excess, rawDelta * shoreW);
      dst[idx] = r - delta;
    }
  }
  return changed ? dst : src;
}
