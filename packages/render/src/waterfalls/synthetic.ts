// Deterministic carved cliff, plunge-pool, and terrain tile generator for waterfall
// workbenches, browser integration tests, and GPU checks (#325).
import {
  floorMod,
  quantiseWaterFlow,
  type RingSpec,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  type TileKey,
  tileEdgeM,
  WATER_KIND_IDS,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { DEFAULT_TERRAIN_MATERIALS } from '../terrain/materials.ts';
import {
  buildWaterfallPreset,
  createRapidsBoostAt,
  type WaterfallFeature,
  type WaterfallPresetId,
} from './features.ts';

const matIdByKey = (key: string, fallback: number): number =>
  DEFAULT_TERRAIN_MATERIALS.find((m) => m.key === key)?.id ?? fallback;
const MAT_WATER = matIdByKey('water', 0);
const MAT_SAND = matIdByKey('sand', 1);
const MAT_GRASS = matIdByKey('grass', 2);
const MAT_ROCK = matIdByKey('rock', 3);

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export interface SyntheticWaterfallScene {
  readonly preset: WaterfallPresetId;
  readonly ring: RingSpec;
  readonly features: WaterfallFeature[];
  readonly baseBedH: number;
  readonly heightAt: (sAbsM: number, uM: number) => number;
  readonly materialAt: (sAbsM: number, uM: number, h: number) => number;
  readonly rapidsBoostAt: (sAbsM: number, uM: number) => number;
  readonly defaultCamera: {
    readonly s: number;
    readonly u: number;
    readonly h: number;
    readonly yaw: number;
    readonly pitch: number;
    readonly fovDeg: number;
  };
  readonly buildTiles: () => TileData[];
}

/** Shortest signed distance along s with ring wrap. */
function deltaS(a: number, b: number, c: number): number {
  let d = (a - b) % c;
  if (d > c * 0.5) d -= c;
  else if (d <= -c * 0.5) d += c;
  return d;
}

export function createSyntheticWaterfallScene(
  preset: WaterfallPresetId,
  ring: RingSpec,
): SyntheticWaterfallScene {
  const { features, baseBedH } = buildWaterfallPreset(preset, ring, 2);
  const main = features[0] as WaterfallFeature;
  const c = ring.circumferenceM;
  const lipS = floorMod(main.ts0 * TILE_BASE_M + main.s, c);
  const lipU = main.u;

  const heightAt = (sAbsM: number, uM: number): number => {
    const ds = deltaS(sAbsM, lipS, c);
    const du = uM - lipU;
    if (preset === 'rim-cascade-5km') {
      // Gentle foothills rising cleanly toward +W/2 rim wall base around `baseBedH` (2600 m).
      const distFromWall = Math.max(0, ring.widthM * 0.5 - uM);
      const foothill = baseBedH * smoothstep(28_000, 0, distFromWall);
      const undulation = Math.sin(sAbsM * 0.0008) * 140 + Math.cos(uM * 0.0012) * 90;
      return foothill + undulation * 0.35;
    }

    // Channel coordinates: along flow (+s) and across canyon (+u).
    const along = ds * main.flowDirS + du * main.flowDirU;
    const across = Math.abs(-ds * main.flowDirU + du * main.flowDirS);

    // Plateau uphill behind brink (`along < 0`), plunging cliff escarpment (`0..chuteRun`), basin ahead.
    const cliffTransition = 1 - smoothstep(-2, main.chuteRunM * 0.85, along);
    const plateauH = main.lipH * cliffTransition + baseBedH * (1 - cliffTransition);

    // Sculpt rocky canyon walls flanking the waterfall width + plunge basin scour.
    const channelHalfW = main.widthM * 0.58;
    const wallRise = smoothstep(channelHalfW, channelHalfW * 2.8 + 18, across);
    const ridgeNoise =
      Math.sin(sAbsM * 0.045 + uM * 0.03) * (preset === 'cataract-300m' ? 28 : 2.8) +
      Math.cos(sAbsM * 0.11 - uM * 0.08) * (preset === 'cataract-300m' ? 14 : 1.4);

    // Carve an upstream river bed notch & deeper plunge pool right at the foot.
    const channelCarve =
      along < 2
        ? smoothstep(channelHalfW * 1.15, 0, across) * Math.min(3.5, main.widthM * 0.12)
        : 0;
    const footDist = Math.hypot(along - main.chuteRunM, across * 0.8);
    const plungeCarve =
      smoothstep(main.widthM * 1.7 + 12, 0, footDist) * Math.min(8, main.dropM * 0.08 + 2.2);

    const downstreamCarve =
      preset === 'cascade-10m' && along > main.chuteRunM * 0.55
        ? smoothstep(channelHalfW * 1.35, 0, across) *
          smoothstep(main.chuteRunM * 0.5, main.chuteRunM * 0.85, along) *
          1.8
        : 0;

    const wallExtra =
      wallRise * (cliffTransition * 18 + (preset === 'cataract-300m' ? 110 : 9) + ridgeNoise);

    return plateauH + wallExtra - channelCarve - plungeCarve - downstreamCarve;
  };

  const materialAt = (sAbsM: number, uM: number, h: number): number => {
    if (preset === 'rim-cascade-5km') {
      return h > 2100 ? MAT_ROCK : MAT_GRASS;
    }
    const ds = deltaS(sAbsM, lipS, c);
    const du = uM - lipU;
    const along = ds * main.flowDirS + du * main.flowDirU;
    const across = Math.abs(-ds * main.flowDirU + du * main.flowDirS);
    const cliffZone = along > -8 && along < main.chuteRunM + 10;
    if (across < main.widthM * 0.85 && !cliffZone) return MAT_WATER;
    if (h > baseBedH + main.dropM * 0.25 || cliffZone) return MAT_ROCK;
    return h < baseBedH + 2.4 ? MAT_SAND : MAT_GRASS;
  };

  const ringKey = computeRingKey(ring);
  const buildTiles = (): TileData[] => {
    if (preset === 'rim-cascade-5km') {
      // Rim cascade 200 km landmark sits against SkyPass's rim wall; return an empty tile list
      // at camera foot or small local ground tiles so distant rim wall remains crisp against sky.
      return [];
    }

    const tiles: TileData[] = [];
    const halfW = ring.widthM * 0.5;
    const seen = new Set<string>();
    const addPatch = (level: number, radS: number, radU: number) => {
      const edgeM = tileEdgeM(level);
      const scale = 1 << level;
      const centerTs = Math.floor(lipS / (TILE_BASE_M * scale));
      const tuCenter = Math.floor(lipU / edgeM);
      const tilesAround = Math.round(c / edgeM);
      for (let duTile = -radU; duTile <= radU; duTile++) {
        const tu = tuCenter + duTile;
        if (tu * edgeM >= halfW || (tu + 1) * edgeM <= -halfW) continue;
        for (let dsTile = -radS; dsTile <= radS + 1; dsTile++) {
          const ts = floorMod(centerTs + dsTile, tilesAround);
          const id = `${level}:${ts}:${tu}`;
          if (seen.has(id)) continue;
          seen.add(id);
          const key: TileKey = { level, ts, tu };
          const originS = ts * edgeM;
          const originU = tu * edgeM;

          const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
          const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
          const waterSurface = new Float32Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(
            Number.NaN,
          );
          const waterKind = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
          const waterFlow = new Int8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2);

          const stepM = edgeM / TILE_QUADS;
          let minH = Number.POSITIVE_INFINITY;
          let maxH = Number.NEGATIVE_INFINITY;

          for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
            const u = originU + (gy - 1) * stepM;
            for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
              const sAbs = floorMod(originS + (gx - 1) * stepM, c);
              const h = heightAt(sAbs, u);
              heights[gy * TILE_HEIGHT_SAMPLES + gx] = h;
              if (gx >= 1 && gx <= TILE_QUADS + 1 && gy >= 1 && gy <= TILE_QUADS + 1) {
                if (h < minH) minH = h;
                if (h > maxH) maxH = h;
              }
            }
          }

          for (let my = 0; my < TILE_MATERIAL_SAMPLES; my++) {
            const u = originU + my * stepM;
            for (let mx = 0; mx < TILE_MATERIAL_SAMPLES; mx++) {
              const m = my * TILE_MATERIAL_SAMPLES + mx;
              const sAbs = floorMod(originS + mx * stepM, c);
              const h = heights[(my + 1) * TILE_HEIGHT_SAMPLES + (mx + 1)] ?? baseBedH;
              material[m] = materialAt(sAbs, u, h);

              const ds = deltaS(sAbs, lipS, c);
              const du = u - lipU;
              const along = ds * main.flowDirS + du * main.flowDirU;
              const across = Math.abs(-ds * main.flowDirU + du * main.flowDirS);
              const channelHalfW = main.widthM * 0.56;
              if (across < channelHalfW && along < 2) {
                waterSurface[m] = main.lipH;
                waterKind[m] = WATER_KIND_IDS.river;
                waterFlow[m * 2] = quantiseWaterFlow(main.flowDirS * 2.4);
                waterFlow[m * 2 + 1] = quantiseWaterFlow(main.flowDirU * 2.4);
              } else if (across < channelHalfW * 1.4 && along > main.chuteRunM * 0.65) {
                waterSurface[m] = baseBedH;
                waterKind[m] = WATER_KIND_IDS.river;
                waterFlow[m * 2] = quantiseWaterFlow(main.flowDirS * 3.1);
                waterFlow[m * 2 + 1] = quantiseWaterFlow(main.flowDirU * 3.1);
              }
            }
          }

          tiles.push({
            key,
            ringKey,
            heights,
            material,
            minH,
            maxH,
            waterSurface,
            waterKind,
            waterFlow,
          });
        }
      }
    };

    if (preset === 'cascade-10m') {
      addPatch(0, 3, 2);
      addPatch(1, 2, 2);
      addPatch(2, 2, 2);
      addPatch(4, 2, 2);
      addPatch(6, 2, 1);
      addPatch(8, 1, 1);
      addPatch(10, 1, 1);
    } else {
      addPatch(2, 3, 2);
      addPatch(3, 2, 2);
      addPatch(5, 2, 2);
      addPatch(7, 2, 1);
      addPatch(9, 1, 1);
      addPatch(11, 1, 1);
    }
    return tiles;
  };

  let defaultCamera: SyntheticWaterfallScene['defaultCamera'];
  if (preset === 'cascade-10m') {
    defaultCamera = {
      s: floorMod(lipS + 86, c),
      u: lipU - 10,
      h: baseBedH + 11.5,
      yaw: Math.atan2(10, -78),
      pitch: -0.055,
      fovDeg: 62,
    };
  } else if (preset === 'cataract-300m') {
    defaultCamera = {
      s: floorMod(lipS + 460, c),
      u: lipU - 18,
      h: baseBedH + 28,
      yaw: Math.atan2(18, -435),
      pitch: 0.25,
      fovDeg: 65,
    };
  } else {
    // 200 km across the ring facing the +u rim wall cascade directly.
    defaultCamera = {
      s: floorMod(lipS - 28_000, c),
      u: lipU - 198_030,
      h: 950,
      yaw: Math.atan2(198_030, 28_000),
      pitch: 0.014,
      fovDeg: 54,
    };
  }

  return {
    preset,
    ring,
    features,
    baseBedH,
    heightAt,
    materialAt,
    rapidsBoostAt: createRapidsBoostAt(features, c),
    defaultCamera,
    buildTiles,
  };
}
