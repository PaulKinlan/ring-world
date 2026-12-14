// Pluggable world-generation contract (design 36, #2219).
// Each world generator lives in its own file under `packages/worldgen/src/generators/`
// so new topologies (e.g. O'Neill habitats, banded cylinders, custom profiles) compose
// cleanly without modifying the canonical `'ring-v1'` path.
import type {
  CoarseSample,
  Ground,
  MaterialId,
  OverviewData,
  RingEnds,
  TileData,
  TileKey,
  WorldGeneratorId,
} from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import type { WaterInfo } from '../water/carve/valley.ts';

/** Pluggable pure-deterministic world-generation profile. */
export interface WorldGenerator {
  readonly id: WorldGeneratorId;
  readonly label: string;
  readonly summary: string;
  readonly supportsEnds: readonly RingEnds[];
  heightAt(ctx: RingContext, ts0: number, s: number, u: number, octaves?: number): number;
  materialAt(ctx: RingContext, ts0: number, s: number, u: number, heightM?: number): MaterialId;
  waterAt?(
    ctx: RingContext,
    ts0: number,
    s: number,
    u: number,
    groundM: number,
    out: WaterInfo,
  ): boolean;
  sampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample;
  generateTile(ctx: RingContext, key: TileKey): TileData;
  generateOverview(
    ctx: RingContext,
    width: number,
    height: number,
    rows?: readonly [number, number],
  ): OverviewData;
  groundFor(ctx: RingContext): Ground;
}
