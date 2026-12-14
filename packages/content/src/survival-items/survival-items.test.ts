import { describe, expect, it } from 'vitest';
import { formatIssues } from '../load.ts';
import { assertSupported } from '../schema-check.ts';
import * as workerdEntry from '../workerd.ts';
import {
  loadSurvivalItemModules,
  loadSurvivalItems,
  SURVIVAL_ITEM_SCHEMA,
  SURVIVAL_RECIPE_SCHEMA,
  survivalItem,
  survivalRecipe,
  validateLoadedSurvivalItems,
  validateSurvivalItems,
} from './index.ts';
import type { SurvivalItemDef, SurvivalLadderStep, SurvivalRecipeDef } from './types.ts';

function validSixStepItems(): Record<string, SurvivalItemDef> {
  const stepItem = (step: SurvivalLadderStep, id: string): SurvivalItemDef => ({
    id,
    kind: step === 1 ? 'material' : step === 6 ? 'gear' : 'part',
    weightKg: 1,
    maxStack: 4,
    ladderStep: step,
    ...(step === 6 ? { worn: true } : {}),
  });
  return {
    './items/soil.json': stepItem(1, 'soil'),
    './items/wood.json': stepItem(2, 'wood'),
    './items/clay.json': { id: 'clay', kind: 'material', weightKg: 1, maxStack: 8, ladderStep: 1 },
    './items/filter-canteen.json': {
      id: 'filter-canteen',
      kind: 'water',
      weightKg: 0.9,
      maxStack: 1,
      ladderStep: 3,
      worn: true,
    },
    './items/salvage.json': {
      id: 'salvage',
      kind: 'material',
      weightKg: 1.4,
      maxStack: 8,
      ladderStep: 4,
    },
    './items/station-repair-kit.json': {
      id: 'station-repair-kit',
      kind: 'gear',
      weightKg: 3,
      maxStack: 1,
      ladderStep: 5,
    },
    './items/suit-helmet.json': stepItem(6, 'suit-helmet'),
  };
}

function validRecipeMap(): Record<string, SurvivalRecipeDef> {
  return {
    './recipes/make-kit.json': {
      id: 'make-kit',
      needs: [{ item: 'salvage', count: 2 }],
      at: 'workstation',
      makes: 'station-repair-kit',
      count: 1,
    },
  };
}

describe('survival item & recipe schemas (bad fixture per rule)', () => {
  it('uses only JSON Schema keywords supported by schema-check.ts', () => {
    expect(() => assertSupported(SURVIVAL_ITEM_SCHEMA)).not.toThrow();
    expect(() => assertSupported(SURVIVAL_RECIPE_SCHEMA)).not.toThrow();
  });

  it('rejects each invalid item schema rule with a clear path message', () => {
    const base: SurvivalItemDef = {
      id: 'soil',
      kind: 'material',
      weightKg: 0.8,
      maxStack: 24,
      ladderStep: 1,
    };

    const cases: Array<{ name: string; fixture: unknown; expectMatch: RegExp }> = [
      {
        name: 'missing required weightKg',
        fixture: { id: 'soil', kind: 'material', maxStack: 24, ladderStep: 1 },
        expectMatch: /missing required property "weightKg"/,
      },
      {
        name: 'unknown extra property',
        fixture: { ...base, rarity: 'rare' },
        expectMatch: /unknown property "rarity"/,
      },
      {
        name: 'bad id pattern (uppercase/underscore)',
        fixture: { ...base, id: 'Bad_Soil' },
        expectMatch: /\/id: .*does not match \^/,
      },
      {
        name: 'invalid kind enum',
        fixture: { ...base, kind: 'weapon' },
        expectMatch: /\/kind: "weapon" is not one of/,
      },
      {
        name: 'zero weightKg (exclusiveMinimum)',
        fixture: { ...base, weightKg: 0 },
        expectMatch: /\/weightKg: 0 must be greater than 0/,
      },
      {
        name: 'non-integer maxStack',
        fixture: { ...base, maxStack: 1.5 },
        expectMatch: /\/maxStack: expected an integer/,
      },
      {
        name: 'ladderStep out of 1..6',
        fixture: { ...base, ladderStep: 7 },
        expectMatch: /\/ladderStep: 7 is above the maximum 6/,
      },
      {
        name: 'non-boolean worn',
        fixture: { ...base, kind: 'gear', worn: 'yes' },
        expectMatch: /\/worn: expected true or false/,
      },
      {
        name: 'invalid edibilityPart enum',
        fixture: { ...base, kind: 'food', edibilityPart: 'bark' },
        expectMatch: /\/edibilityPart: "bark" is not one of/,
      },
    ];

    for (const c of cases) {
      const loaded = loadSurvivalItemModules({
        items: { './items/soil.json': c.fixture },
        recipes: {},
      });
      const text = formatIssues(validateLoadedSurvivalItems(loaded));
      expect(text, c.name).toMatch(c.expectMatch);
    }
  });

  it('rejects each invalid recipe schema rule with a clear path message', () => {
    const base: SurvivalRecipeDef = {
      id: 'craft-torch',
      needs: [{ item: 'wood', count: 1 }],
      at: 'hands',
      makes: 'torch',
      count: 1,
    };

    const cases: Array<{ name: string; fixture: unknown; expectMatch: RegExp }> = [
      {
        name: 'missing required at',
        fixture: { id: 'craft-torch', needs: base.needs, makes: 'torch', count: 1 },
        expectMatch: /missing required property "at"/,
      },
      {
        name: 'unknown extra recipe property',
        fixture: { ...base, craftTimeS: 5 },
        expectMatch: /unknown property "craftTimeS"/,
      },
      {
        name: 'empty needs array',
        fixture: { ...base, needs: [] },
        expectMatch: /\/needs: expected at least 1 items/,
      },
      {
        name: 'zero input count inside needs',
        fixture: { ...base, needs: [{ item: 'wood', count: 0 }] },
        expectMatch: /\/needs\/0\/count: 0 is below the minimum 1/,
      },
      {
        name: 'invalid crafting station enum',
        fixture: { ...base, at: 'forge' },
        expectMatch: /\/at: "forge" is not one of/,
      },
      {
        name: 'zero output count',
        fixture: { ...base, count: 0 },
        expectMatch: /\/count: 0 is below the minimum 1/,
      },
    ];

    for (const c of cases) {
      const loaded = loadSurvivalItemModules({
        items: {},
        recipes: { './recipes/craft-torch.json': c.fixture },
      });
      const text = formatIssues(validateLoadedSurvivalItems(loaded));
      expect(text, c.name).toMatch(c.expectMatch);
    }
  });

  it('rejects every cross-file rule with a clear fixture message', () => {
    // 1. Duplicate item id + mismatched file name.
    const dupItems = loadSurvivalItemModules({
      items: {
        ...validSixStepItems(),
        './items/duplicate-soil.json': {
          id: 'soil',
          kind: 'material',
          weightKg: 0.8,
          maxStack: 24,
          ladderStep: 1,
        },
      },
      recipes: validRecipeMap(),
    });
    const dupText = formatIssues(validateLoadedSurvivalItems(dupItems));
    expect(dupText).toMatch(/id "soil" is already used/);
    expect(dupText).toMatch(/file name must be "soil\.json"/);

    // 2. Duplicate recipe id + mismatched file name.
    const dupRecipes = loadSurvivalItemModules({
      items: validSixStepItems(),
      recipes: {
        ...validRecipeMap(),
        './recipes/wrong-kit.json': {
          id: 'make-kit',
          needs: [{ item: 'salvage', count: 2 }],
          at: 'workstation',
          makes: 'station-repair-kit',
          count: 1,
        },
      },
    });
    const dupRecText = formatIssues(validateLoadedSurvivalItems(dupRecipes));
    expect(dupRecText).toMatch(/id "make-kit" is already used/);
    expect(dupRecText).toMatch(/file name must be "make-kit\.json"/);

    // 3. worn: true on material.
    const wornMat = loadSurvivalItemModules({
      items: {
        ...validSixStepItems(),
        './items/soil.json': {
          id: 'soil',
          kind: 'material',
          weightKg: 0.8,
          maxStack: 24,
          ladderStep: 1,
          worn: true,
        },
      },
      recipes: validRecipeMap(),
    });
    expect(formatIssues(validateLoadedSurvivalItems(wornMat))).toMatch(
      /worn is only allowed on gear or water/,
    );

    // 4. edibilityPart on non-food & food missing edibilityPart when uncrafted.
    const badFood = loadSurvivalItemModules({
      items: {
        ...validSixStepItems(),
        './items/clay.json': {
          id: 'clay',
          kind: 'material',
          weightKg: 1,
          maxStack: 8,
          ladderStep: 1,
          edibilityPart: 'root',
        },
        './items/arch-fruit.json': {
          id: 'arch-fruit',
          kind: 'food',
          weightKg: 0.3,
          maxStack: 8,
          ladderStep: 1,
        },
      },
      recipes: validRecipeMap(),
    });
    const foodText = formatIssues(validateLoadedSurvivalItems(badFood));
    expect(foodText).toMatch(/edibilityPart is only allowed on food/);
    expect(foodText).toMatch(/foraged food items must set edibilityPart/);

    // 5. Missing ladder step coverage.
    const itemsMissingStep5 = validSixStepItems();
    delete itemsMissingStep5['./items/station-repair-kit.json'];
    const missingStep = loadSurvivalItemModules({
      items: itemsMissingStep5,
      recipes: {},
    });
    expect(formatIssues(validateLoadedSurvivalItems(missingStep))).toMatch(
      /ladderStep 5 has no survival item/,
    );

    // 6. Unknown makes, unknown input, self-craft, and duplicate input.
    const badRecipes = loadSurvivalItemModules({
      items: validSixStepItems(),
      recipes: {
        './recipes/bad-outputs.json': {
          id: 'bad-outputs',
          needs: [{ item: 'missing-input', count: 1 }],
          at: 'hands',
          makes: 'missing-output',
          count: 1,
        },
        './recipes/self-loop.json': {
          id: 'self-loop',
          needs: [
            { item: 'salvage', count: 1 },
            { item: 'salvage', count: 1 },
          ],
          at: 'camp',
          makes: 'salvage',
          count: 2,
        },
      },
    });
    const recText = formatIssues(validateLoadedSurvivalItems(badRecipes));
    expect(recText).toMatch(/makes: unknown survival item "missing-output"/);
    expect(recText).toMatch(/needs\/0\/item: unknown survival item "missing-input"/);
    expect(recText).toMatch(/cannot consume its own output "salvage"/);
    expect(recText).toMatch(/duplicate input item "salvage"/);

    // 7. Malformed handles and Windows backslash paths.
    expect(validateLoadedSurvivalItems(null as never).length).toBeGreaterThan(0);
    const winItems = Object.fromEntries(
      Object.entries(validSixStepItems()).map(([k, v]) => [k.replace(/\//g, '\\'), v]),
    );
    const winRecipes = Object.fromEntries(
      Object.entries(validRecipeMap()).map(([k, v]) => [k.replace(/\//g, '\\'), v]),
    );
    expect(
      validateLoadedSurvivalItems(
        loadSurvivalItemModules({ items: winItems, recipes: winRecipes }),
      ),
    ).toEqual([]);
  });
});

describe('shipped survival items and recipes (design 75 section 8)', () => {
  it('pass schema and cross-file validation with zero issues', () => {
    expect(formatIssues(validateSurvivalItems())).toBe('');
  });

  it('are sorted deterministically by ASCII id and non-empty', () => {
    const { items, recipes } = loadSurvivalItems();
    expect(items.length).toBeGreaterThanOrEqual(20);
    expect(recipes.length).toBeGreaterThanOrEqual(10);
    const itemIds = items.map((i) => i.id);
    const recipeIds = recipes.map((r) => r.id);
    expect(itemIds).toEqual([...itemIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(recipeIds).toEqual([...recipeIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  it('cover every ladder step 1..6, every station, and all core design-75 items', () => {
    const { items, recipes } = loadSurvivalItems();
    const itemIds = new Set(items.map((i) => i.id));
    for (const id of [
      'flask',
      'filter-canteen',
      'trail-ration',
      'fire-kit',
      'lean-to',
      'warm-cloak',
      'torch',
      'suit-helmet',
      'suit-seal',
      'station-repair-kit',
      'soil',
      'sand',
      'clay',
      'rock',
      'wood',
      'fibre',
      'salvage',
    ]) {
      expect(itemIds.has(id), `missing item ${id}`).toBe(true);
    }

    for (const step of [1, 2, 3, 4, 5, 6] as const) {
      expect(
        items.some((i) => i.ladderStep === step),
        `step ${step}`,
      ).toBe(true);
    }

    const stations = new Set(recipes.map((r) => r.at));
    expect([...stations].sort()).toEqual(['camp', 'hands', 'workstation']);

    // Generic food items point at edibility parts rather than named fruits.
    const foodParts = new Set(
      items.filter((i) => i.kind === 'food' && i.edibilityPart).map((i) => i.edibilityPart),
    );
    expect([...foodParts].sort()).toEqual(['animal-product', 'fruit', 'leaf', 'resin', 'root']);
  });

  it('matches between index.ts and workerd.ts entry points', () => {
    const defCatalog = loadSurvivalItems();
    const wkdCatalog = workerdEntry.loadSurvivalItems();
    expect(wkdCatalog).toEqual(defCatalog);
    expect(workerdEntry.validateSurvivalItems()).toEqual([]);
    for (const item of defCatalog.items) {
      expect(workerdEntry.survivalItem(item.id)).toEqual(survivalItem(item.id));
    }
    for (const recipe of defCatalog.recipes) {
      expect(workerdEntry.survivalRecipe(recipe.id)).toEqual(survivalRecipe(recipe.id));
    }
  });
});
