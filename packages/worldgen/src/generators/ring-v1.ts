// Canonical ringworld generator (`'ring-v1'`): 100% bit-exact passthrough to existing
// `@arcward/worldgen` terrain, overview, and ground functions.
import { DEFAULT_WORLD_GENERATOR } from '@arcward/core';
import { generateRingV1Overview } from '../overview/overview.ts';
import { ringV1GroundFor } from '../terrain/ground.ts';
import { ringV1HeightAt, ringV1MaterialAt, ringV1SampleCoarse } from '../terrain/layers.ts';
import { generateRingV1Tile } from '../terrain/tile.ts';
import type { WorldGenerator } from './types.ts';

export const ringV1Generator: WorldGenerator = Object.freeze({
  id: DEFAULT_WORLD_GENERATOR,
  label: 'Canonical Ringworld (v1)',
  summary: 'Multi-province ringworld continents, rivers, basins, and rim mountains.',
  supportsEnds: Object.freeze(['rim', 'caps'] as const),
  heightAt: ringV1HeightAt,
  materialAt: ringV1MaterialAt,
  sampleCoarse: ringV1SampleCoarse,
  generateTile: generateRingV1Tile,
  generateOverview: generateRingV1Overview,
  groundFor: ringV1GroundFor,
});
