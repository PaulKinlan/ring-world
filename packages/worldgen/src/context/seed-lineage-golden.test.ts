// Launch keeps today's worlds (#5923, decision 2026-12-13-launch-keeps-todays-worlds): with the
// generator label switched from `1-dev` to the release label `1`, every worldgen golden fingerprint
// must still match the committed `golden/1-dev/*.json` bit for bit. Only the `gen` label itself
// (and ring keys, which name the generator) may differ.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@arcward/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@arcward/core')>()),
  GEN_VERSION: '1',
}));

const { GEN_VERSION } = await import('@arcward/core');
const { presets, ringSpecFromName } = await import('@arcward/ringspec');
const { computeCaveGoldenReport } = await import('../caves/golden-cases.ts');
const { goldenClimateCases } = await import('../climate/golden-cases.ts');
const { goldenFaunaCases } = await import('../fauna/golden-cases.ts');
const { computePlantGoldenReport } = await import('../life/placement/golden-cases.ts');
const { goldenTreeShapeCases } = await import('../life/shapes/golden-cases.ts');
const { goldenLoreCases } = await import('../lore/golden-cases.ts');
const { goldenOverviewCases } = await import('../overview/golden-cases.ts');
const { goldenTerrainCases } = await import('../terrain/golden-cases.ts');
const { goldenTransitCases } = await import('../transit/golden-cases.ts');
const { goldenWeatherCases } = await import('../weather/golden-cases.ts');

const goldenCaves = (await import('../../golden/1-dev/caves.json', { with: { type: 'json' } }))
  .default;
const goldenClimate = (await import('../../golden/1-dev/climate.json', { with: { type: 'json' } }))
  .default;
const goldenFauna = (await import('../../golden/1-dev/fauna.json', { with: { type: 'json' } }))
  .default;
const goldenPlants = (
  await import('../life/placement/golden-data.json', { with: { type: 'json' } })
).default;
const goldenTrees = (
  await import('../../golden/1-dev/tree-shapes.json', { with: { type: 'json' } })
).default;
const goldenLore = (await import('../../golden/1-dev/lore.json', { with: { type: 'json' } }))
  .default;
const goldenOverview = (
  await import('../../golden/1-dev/overview.json', { with: { type: 'json' } })
).default;
const goldenTerrain = (await import('../../golden/1-dev/terrain.json', { with: { type: 'json' } }))
  .default;
const goldenTransit = (await import('../../golden/1-dev/transit.json', { with: { type: 'json' } }))
  .default;
const goldenWeather = (await import('../../golden/1-dev/weather.json', { with: { type: 'json' } }))
  .default;

/** Replaces a top-level `gen` label (the only field allowed to follow the version name). */
function withDevLabel<T>(data: T): T {
  if (data && typeof data === 'object' && 'gen' in data) {
    return { ...data, gen: '1-dev' };
  }
  return data;
}

describe('release label 1 builds exactly the 1-dev worlds (#5923)', () => {
  it('runs with the release label', () => {
    expect(GEN_VERSION).toBe('1');
    const firstPreset = Object.keys(presets).sort()[0] as string;
    const { spec } = ringSpecFromName('release-label-check', presets[firstPreset]);
    expect(spec.gen).toBe('1');
  });

  it('matches every committed 1-dev worldgen golden fingerprint', () => {
    expect(withDevLabel(computeCaveGoldenReport())).toEqual(goldenCaves);
    expect(withDevLabel(goldenClimateCases())).toEqual(goldenClimate);
    expect(withDevLabel(goldenFaunaCases())).toEqual(goldenFauna);
    expect(withDevLabel(computePlantGoldenReport())).toEqual(goldenPlants);
    expect(withDevLabel(goldenTreeShapeCases())).toEqual(goldenTrees);
    expect(withDevLabel(goldenLoreCases())).toEqual(goldenLore);
    expect(withDevLabel(goldenOverviewCases())).toEqual(goldenOverview);
    expect(withDevLabel(goldenTerrainCases())).toEqual(goldenTerrain);
    expect(withDevLabel(goldenTransitCases())).toEqual(goldenTransit);
    expect(withDevLabel(goldenWeatherCases())).toEqual(goldenWeather);
  });
});
