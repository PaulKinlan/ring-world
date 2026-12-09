// Canonical ringworld generator (`'ring-v1'`): 100% bit-exact passthrough to existing
// `@arcward/worldgen` terrain, overview, and ground functions.
import { DEFAULT_WORLD_GENERATOR } from '@arcward/core';
import { generateOverview } from '../overview/overview.ts';
import { groundFor } from '../terrain/ground.ts';
import { heightAt, materialAt, sampleCoarse } from '../terrain/layers.ts';
import { generateTile } from '../terrain/tile.ts';
import type { WorldGenerator } from './types.ts';

export const ringV1Generator: WorldGenerator = Object.freeze({
  id: DEFAULT_WORLD_GENERATOR,
  label: 'Canonical Ringworld (v1)',
  summary: 'Multi-province ringworld continents, rivers, basins, and rim mountains.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt,
  materialAt,
  sampleCoarse,
  generateTile,
  generateOverview,
  groundFor,
});
