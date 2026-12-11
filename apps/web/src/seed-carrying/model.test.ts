// Tests for the seed carrying page model (`web-seed-carrying`, #4942): prompts appear only
// with a valid target, and the pouch and plantings survive a reload.
import { describe, expect, it } from 'vitest';
import {
  describeFit,
  formatAge,
  formatDistance,
  plantName,
  SeedCarryingModel,
  seedReasonText,
  storageKeyFor,
} from './model.ts';
import { along, memoryStorage, seedFixtures } from './test-fixtures.ts';

const T0 = 30_000_000;
const DAY_S = 86_400;

describe('prompts appear only with a valid target', () => {
  it('gather: only by a full-grown tree', () => {
    const f = seedFixtures();
    const model = new SeedCarryingModel(f.ctx, null);
    const byTree = model.prompts(f.tree, T0);
    expect(byTree.gather).not.toBeNull();
    expect(byTree.gather?.name).toMatch(/^[A-Z]/);
    expect(byTree.gatherNote).toBe('');
    const inWater = model.prompts(f.water, T0);
    expect(inWater.gather).toBeNull();
    expect(inWater.gatherNote).toBe('');
  });

  it('gather: not when the pouch is full, and it says so', () => {
    const f = seedFixtures();
    const model = new SeedCarryingModel(f.ctx, null);
    for (let i = 0; i < 4; i++) expect(model.gather(f.tree, T0).ok).toBe(true);
    const p = model.prompts(f.tree, T0);
    expect(p.gather).toBeNull();
    expect(p.gatherNote).toBe(seedReasonText('pouch-full'));
    expect(model.gather(f.tree, T0).reason).toBe('pouch-full');
  });

  it('plant: only with seeds, and only where planting would work', () => {
    const f = seedFixtures();
    const model = new SeedCarryingModel(f.ctx, null);
    // No seeds: no plant prompt and no note anywhere.
    expect(model.prompts(f.soil, T0)).toMatchObject({ plant: [], plantNote: '' });
    model.gather(f.tree, T0);
    const onSoil = model.prompts(f.soil, T0);
    expect(onSoil.plant.map((p) => p.speciesIndex)).toEqual([f.treeSpeciesIndex]);
    expect(onSoil.plantNote).toBe('');
    const inWater = model.prompts(f.water, T0);
    expect(inWater.plant).toEqual([]);
    expect(inWater.plantNote).toBe(seedReasonText('under-water'));
    // Asking never plants or spends a seed.
    expect(model.plantings()).toEqual([]);
    expect(model.pouch()[0]?.count).toBe(3);
    // Too close to a planting: the prompt goes, with the reason.
    expect(model.plant(f.treeSpeciesIndex, f.soil, T0).ok).toBe(true);
    const near = model.prompts(along(f.soil, 10), T0 + 60);
    expect(near.plant).toEqual([]);
    expect(near.plantNote).toBe(seedReasonText('too-close'));
    expect(model.prompts(along(f.soil, 40), T0 + 60).plant.length).toBe(1);
  });
});

describe('pouch, groves and saving', () => {
  it('lists groves nearest first with how each is doing', () => {
    const f = seedFixtures();
    const model = new SeedCarryingModel(f.ctx, null);
    model.gather(f.tree, T0);
    model.plant(f.treeSpeciesIndex, f.soil, T0);
    model.plant(f.treeSpeciesIndex, along(f.soil, 120), T0 + 60);
    const C = f.spec.circumferenceM;
    const rows = model.groves(along(f.soil, 100), T0 + 9 * DAY_S, C);
    expect(rows.map((r) => r.id)).toEqual(['grove-2', 'grove-1']);
    expect(rows[0]?.distanceM).toBeCloseTo(20, 3);
    expect(rows[1]?.distanceM).toBeCloseTo(100, 3);
    expect(rows[0]?.state).toMatch(/, 8 days old$/);
    expect(rows[1]?.state).toMatch(/, 9 days old$/);
    expect(rows[0]?.doing.length).toBeGreaterThan(5);
    // Looking ahead changes the words, not the records.
    const later = model.groves(f.soil, T0 + 99 * DAY_S, C);
    expect(later[0]?.state).toMatch(/99 days old/);
    expect(model.plantings().length).toBe(2);
    expect(model.remove('grove-1').ok).toBe(true);
    expect(model.groves(f.soil, T0, C).map((r) => r.id)).toEqual(['grove-2']);
  });

  it('survives a reload, and a damaged save is the same as none', () => {
    const f = seedFixtures();
    const storage = memoryStorage();
    const model = new SeedCarryingModel(f.ctx, storage);
    model.gather(f.tree, T0);
    model.plant(f.treeSpeciesIndex, f.soil, T0);
    expect(storage.map.has(storageKeyFor(f.ctx.ringKey))).toBe(true);

    const again = new SeedCarryingModel(f.ctx, storage);
    again.load();
    expect(again.pouch()).toEqual(model.pouch());
    expect(again.plantings()).toEqual(model.plantings());
    expect(again.version).toBe(1);

    storage.setItem(storageKeyFor(f.ctx.ringKey), '{"version":1,"oops":');
    const broken = new SeedCarryingModel(f.ctx, storage);
    broken.load();
    expect(broken.pouch()).toEqual([]);
    expect(broken.plantings()).toEqual([]);
  });

  it('keeps working when storage throws', () => {
    const f = seedFixtures();
    const storage = memoryStorage();
    storage.setItem = () => {
      throw new Error('quota');
    };
    const model = new SeedCarryingModel(f.ctx, storage);
    expect(model.gather(f.tree, T0).ok).toBe(true);
    expect(model.pouch()[0]?.count).toBe(3);
  });
});

describe('words', () => {
  it('names plants, ages, distances and fits plainly', () => {
    expect(plantName('frost-larch')).toBe('Frost larch');
    expect(plantName('')).toBe('Unknown plant');
    expect(formatAge(120)).toBe('planted just now');
    expect(formatAge(5 * 3600)).toBe('5 h old');
    expect(formatAge(DAY_S)).toBe('1 day old');
    expect(formatAge(30 * DAY_S)).toBe('30 days old');
    expect(formatDistance(3)).toBe('here');
    expect(formatDistance(120)).toBe('120 m');
    expect(formatDistance(2500)).toBe('2.5 km');
    expect(describeFit({ fit: 1, limitingFactor: 'none', stage: 'grove' })).toBe(
      'Suits it perfectly',
    );
    expect(describeFit({ fit: 0.8, limitingFactor: 'too-dry', stage: 'saplings' })).toBe(
      'Suits it well (a little too dry here)',
    );
    expect(describeFit({ fit: 0.4, limitingFactor: 'too-cold', stage: 'grove' })).toBe(
      'Held back: too cold here',
    );
    expect(describeFit({ fit: 0.1, limitingFactor: 'too-wet', stage: 'stunted' })).toBe(
      'Failing: too wet here',
    );
    expect(describeFit({ fit: 0.1, limitingFactor: 'too-wet', stage: 'failed' })).toBe(
      'It was too wet here',
    );
    expect(seedReasonText(undefined)).toBe('That did not work. Try again.');
  });
});
