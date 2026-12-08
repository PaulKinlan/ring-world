export {
  type AssemblageMember,
  generateTreeOfLife,
  type ProvinceAssemblage,
  provinceAssemblage,
  type TreeOfLife,
} from './assemblage.ts';
export {
  type Biosphere,
  DRIFTER_STRANGENESS_THRESHOLD,
  type DuskResponse,
  generateBiosphere,
  gravityHeightScale,
  type KingdomId,
  MAX_LINEAGES,
  MIN_LINEAGES,
  TREE_OF_LIFE_FLAG,
  type TreeOfLifeOptions,
} from './biosphere.ts';
export {
  deriveLineage,
  type FloraBodyPlan,
  type Gait,
  type Habitat,
  type Lineage,
  type SurfaceKind,
  type Symmetry,
} from './lineages.ts';
export {
  type ClimateAffinity,
  deriveSpecies,
  type EcologicalRole,
  type Species,
  type SurvivalHooks,
} from './species.ts';
