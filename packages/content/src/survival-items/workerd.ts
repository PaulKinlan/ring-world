import itemBuilderPart from './items/builder-part.json' with { type: 'json' };
import itemClay from './items/clay.json' with { type: 'json' };
import itemFibre from './items/fibre.json' with { type: 'json' };
import itemFilterCanteen from './items/filter-canteen.json' with { type: 'json' };
import itemFireKit from './items/fire-kit.json' with { type: 'json' };
import itemFlask from './items/flask.json' with { type: 'json' };
import itemForagedAnimalProduct from './items/foraged-animal-product.json' with { type: 'json' };
import itemForagedFruit from './items/foraged-fruit.json' with { type: 'json' };
import itemForagedLeaf from './items/foraged-leaf.json' with { type: 'json' };
import itemForagedResin from './items/foraged-resin.json' with { type: 'json' };
import itemForagedRoot from './items/foraged-root.json' with { type: 'json' };
import itemLeanTo from './items/lean-to.json' with { type: 'json' };
import itemRock from './items/rock.json' with { type: 'json' };
import itemSalvage from './items/salvage.json' with { type: 'json' };
import itemSand from './items/sand.json' with { type: 'json' };
import itemSoil from './items/soil.json' with { type: 'json' };
import itemStationRepairKit from './items/station-repair-kit.json' with { type: 'json' };
import itemSuitHelmet from './items/suit-helmet.json' with { type: 'json' };
import itemSuitSeal from './items/suit-seal.json' with { type: 'json' };
import itemSurveyLens from './items/survey-lens.json' with { type: 'json' };
import itemTorch from './items/torch.json' with { type: 'json' };
import itemTrailRation from './items/trail-ration.json' with { type: 'json' };
import itemWarmCloak from './items/warm-cloak.json' with { type: 'json' };
import itemWood from './items/wood.json' with { type: 'json' };
import { loadSurvivalItemModules, validateLoadedSurvivalItems } from './load.ts';
import recipeBuilderPart from './recipes/builder-part.json' with { type: 'json' };
import recipeFilterCanteen from './recipes/filter-canteen.json' with { type: 'json' };
import recipeFireKit from './recipes/fire-kit.json' with { type: 'json' };
import recipeFlask from './recipes/flask.json' with { type: 'json' };
import recipeLeanTo from './recipes/lean-to.json' with { type: 'json' };
import recipeStationRepairKit from './recipes/station-repair-kit.json' with { type: 'json' };
import recipeSuitHelmet from './recipes/suit-helmet.json' with { type: 'json' };
import recipeSuitSeal from './recipes/suit-seal.json' with { type: 'json' };
import recipeSurveyLens from './recipes/survey-lens.json' with { type: 'json' };
import recipeTorch from './recipes/torch.json' with { type: 'json' };
import recipeTrailRation from './recipes/trail-ration.json' with { type: 'json' };
import recipeWarmCloak from './recipes/warm-cloak.json' with { type: 'json' };
import type { SurvivalItemDef, SurvivalItemsCatalog, SurvivalRecipeDef } from './types.ts';

const loaded = loadSurvivalItemModules({
  items: {
    './items/builder-part.json': itemBuilderPart,
    './items/clay.json': itemClay,
    './items/fibre.json': itemFibre,
    './items/filter-canteen.json': itemFilterCanteen,
    './items/fire-kit.json': itemFireKit,
    './items/flask.json': itemFlask,
    './items/foraged-animal-product.json': itemForagedAnimalProduct,
    './items/foraged-fruit.json': itemForagedFruit,
    './items/foraged-leaf.json': itemForagedLeaf,
    './items/foraged-resin.json': itemForagedResin,
    './items/foraged-root.json': itemForagedRoot,
    './items/lean-to.json': itemLeanTo,
    './items/rock.json': itemRock,
    './items/salvage.json': itemSalvage,
    './items/sand.json': itemSand,
    './items/soil.json': itemSoil,
    './items/station-repair-kit.json': itemStationRepairKit,
    './items/suit-helmet.json': itemSuitHelmet,
    './items/suit-seal.json': itemSuitSeal,
    './items/survey-lens.json': itemSurveyLens,
    './items/torch.json': itemTorch,
    './items/trail-ration.json': itemTrailRation,
    './items/warm-cloak.json': itemWarmCloak,
    './items/wood.json': itemWood,
  },
  recipes: {
    './recipes/builder-part.json': recipeBuilderPart,
    './recipes/filter-canteen.json': recipeFilterCanteen,
    './recipes/fire-kit.json': recipeFireKit,
    './recipes/flask.json': recipeFlask,
    './recipes/lean-to.json': recipeLeanTo,
    './recipes/station-repair-kit.json': recipeStationRepairKit,
    './recipes/suit-helmet.json': recipeSuitHelmet,
    './recipes/suit-seal.json': recipeSuitSeal,
    './recipes/survey-lens.json': recipeSurveyLens,
    './recipes/torch.json': recipeTorch,
    './recipes/trail-ration.json': recipeTrailRation,
    './recipes/warm-cloak.json': recipeWarmCloak,
  },
});

export function loadSurvivalItems(): SurvivalItemsCatalog {
  return {
    items: loaded.items,
    recipes: loaded.recipes,
  };
}

export function validateSurvivalItems(): ReturnType<typeof validateLoadedSurvivalItems> {
  return validateLoadedSurvivalItems(loaded);
}

export function survivalItem(id: string): SurvivalItemDef | undefined {
  return typeof id === 'string' ? loaded.itemById.get(id) : undefined;
}

export function survivalRecipe(id: string): SurvivalRecipeDef | undefined {
  return typeof id === 'string' ? loaded.recipeById.get(id) : undefined;
}
