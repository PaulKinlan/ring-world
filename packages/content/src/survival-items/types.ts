// Data contract for opt-in survival items and recipes (design 27, design 75 section 8).

export type SurvivalItemKind = 'material' | 'food' | 'water' | 'gear' | 'part';
export type SurvivalLadderStep = 1 | 2 | 3 | 4 | 5 | 6;
export type SurvivalCraftAt = 'hands' | 'camp' | 'workstation';
export type SurvivalEdibilityPart = 'fruit' | 'leaf' | 'root' | 'resin' | 'animal-product';

export interface SurvivalItemDef {
  readonly id: string;
  readonly kind: SurvivalItemKind;
  readonly weightKg: number;
  readonly maxStack: number;
  readonly ladderStep: SurvivalLadderStep;
  readonly worn?: boolean;
  readonly edibilityPart?: SurvivalEdibilityPart;
  readonly nutrition?: number;
  readonly hydration?: number;
  readonly warmthBoost?: number;
  readonly airSealed?: boolean;
  readonly note?: string;
}

export interface SurvivalRecipeNeed {
  readonly item: string;
  readonly count: number;
}

export interface SurvivalRecipeDef {
  readonly id: string;
  readonly needs: readonly SurvivalRecipeNeed[];
  readonly at: SurvivalCraftAt;
  readonly makes: string;
  readonly count: number;
  readonly note?: string;
}

export interface SurvivalItemsCatalog {
  readonly items: readonly SurvivalItemDef[];
  readonly recipes: readonly SurvivalRecipeDef[];
}
