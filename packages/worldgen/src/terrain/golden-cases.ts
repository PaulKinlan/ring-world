// Shared golden test cases for @arcward/worldgen (20 tiles per preset, task step 2).
import {
  GEN_VERSION,
  TILE_HEIGHT_SAMPLES,
  TILE_LEVELS,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { fingerprint64, Pcg32, seedFromName } from '@arcward/rng';
import { ringContext } from '../context/ring-context.ts';
import { generateTile } from './tile.ts';

export const TILES_PER_PRESET = 20;

export interface GoldenTileEntry {
  key: string;
  fingerprint: string;
}

export interface GoldenTerrainData {
  gen: string;
  presets: Record<string, GoldenTileEntry[]>;
}

const HEIGHT_BYTES = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES * 4;
const MAT_BYTES = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
const DIGEST_BUF = new Uint8Array(HEIGHT_BYTES + MAT_BYTES + 8);
const BOUNDS_F32 = new Float32Array(2);
const BOUNDS_U8 = new Uint8Array(BOUNDS_F32.buffer);

/** Compute a single 64-bit fingerprint over heights, materials and minH/maxH of one tile. */
export function fingerprintTile(tile: TileData): string {
  const hBytes = new Uint8Array(
    tile.heights.buffer,
    tile.heights.byteOffset,
    tile.heights.byteLength,
  );
  DIGEST_BUF.set(hBytes, 0);
  DIGEST_BUF.set(tile.material, HEIGHT_BYTES);
  BOUNDS_F32[0] = tile.minH;
  BOUNDS_F32[1] = tile.maxH;
  DIGEST_BUF.set(BOUNDS_U8, HEIGHT_BYTES + MAT_BYTES);
  return fingerprint64(DIGEST_BUF);
}

/** Deterministic list of 20 TileKeys covering all 13 levels, wrap boundaries and rims. */
function goldenKeysForRing(presetName: string, circumferenceM: number, widthM: number): TileKey[] {
  const rng = new Pcg32(seedFromName(`worldgen-golden-tiles-${presetName}`));
  const keys: TileKey[] = [];

  // 13 tiles covering every level 0..12, alternating wrap boundaries and random positions.
  for (let level = 0; level < TILE_LEVELS; level++) {
    const countS = tilesAround(level, circumferenceM);
    const edge = tileEdgeM(level);
    const maxTu = Math.max(0, Math.floor((widthM * 0.48) / edge));
    const ts = level === 0 ? 0 : level === 1 ? countS - 1 : Math.floor(rng.nextFloat() * countS);
    const tu =
      level === 0
        ? 0
        : level === 2
          ? maxTu
          : level === 3
            ? -maxTu
            : maxTu > 0
              ? Math.floor(rng.nextFloat() * (2 * maxTu + 1)) - maxTu
              : 0;
    keys.push({ level, ts, tu });
  }

  // 7 more tiles exercising wrap seam pairs and near-rim spill mountains at fine and mid LODs.
  const extraLevels = [0, 0, 2, 4, 6, 8, 12];
  for (let i = 0; i < extraLevels.length; i++) {
    const level = extraLevels[i] as number;
    const countS = tilesAround(level, circumferenceM);
    const edge = tileEdgeM(level);
    const maxTu = Math.max(0, Math.floor((widthM * 0.48) / edge));
    const ts =
      i === 0
        ? countS - 1
        : i === 1
          ? Math.floor(countS / 2)
          : Math.floor(rng.nextFloat() * countS);
    const tu =
      i === 6 ? maxTu : maxTu > 0 ? Math.floor(rng.nextFloat() * (2 * maxTu + 1)) - maxTu : 0;
    keys.push({ level, ts, tu });
  }

  return keys;
}

/** Generate the complete golden fingerprint table (20 tiles per preset). */
export function goldenTerrainCases(): GoldenTerrainData {
  const out: Record<string, GoldenTileEntry[]> = {};
  for (const presetName of Object.keys(presets).sort()) {
    const { spec } = ringSpecFromName(`golden-${presetName}`, presets[presetName]);
    const ctx = ringContext(spec);
    const keys = goldenKeysForRing(presetName, spec.circumferenceM, spec.widthM);
    out[presetName] = keys.map((k) => {
      const tile = generateTile(ctx, k);
      return {
        key: `${k.level}/${k.ts}/${k.tu}`,
        fingerprint: fingerprintTile(tile),
      };
    });
  }
  return { gen: GEN_VERSION, presets: out };
}
