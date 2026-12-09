// Public event contract and normalization helpers for `ui-fauna-guide`
// (?flags=fauna, Wave M3-B #1624, paired with worldgen-fauna & sim-fauna).

export const FAUNA_GUIDE_FLAG = 'fauna';
export const FAUNA_GUIDE_EVENT = 'arcward:fauna-guide';
export const FAUNA_GUIDE_ACTION_EVENT = 'arcward:fauna-guide-action';
export const FAUNA_GUIDE_READY_EVENT = 'arcward:fauna-guide-ready';

export const FAUNA_BODY_PLANS = ['grazer', 'glider', 'shoaler', 'burrower', 'construct'] as const;
export type FaunaGuideBodyPlan = (typeof FAUNA_BODY_PLANS)[number];

export const FAUNA_DIETS = [
  'herbivore',
  'omnivore',
  'predator',
  'scavenger',
  'decomposer',
  'autotroph',
] as const;
export type FaunaGuideDiet = (typeof FAUNA_DIETS)[number];

export const FAUNA_ACTIVITY_CYCLES = ['diurnal', 'crepuscular', 'nocturnal', 'continuous'] as const;
export type FaunaGuideActivityCycle = (typeof FAUNA_ACTIVITY_CYCLES)[number];

export const FAUNA_BEHAVIORS = [
  'graze',
  'roam',
  'flee',
  'curious',
  'roost',
  'swim',
  'glide',
  'burrow',
  'patrol',
] as const;
export type FaunaGuideBehavior = (typeof FAUNA_BEHAVIORS)[number];

export interface FaunaGuideSpeciesEntry {
  readonly id: number;
  readonly name: string;
  readonly lineageLabel: string;
  readonly bodyPlan: FaunaGuideBodyPlan;
  readonly diet: FaunaGuideDiet;
  readonly activityCycle: FaunaGuideActivityCycle;
  readonly behavior: FaunaGuideBehavior;
  readonly herdCount: number;
  readonly creatureCount: number;
  readonly scattered: boolean;
  readonly discovered: boolean;
  readonly cruiseSpeedMps?: number;
  readonly habitatHint?: string;
}

export interface FaunaGuideDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  readonly openDialog?: boolean;
  readonly ringLabel?: string;
  readonly strangeness?: number;
  readonly activeHerdCount?: number;
  readonly creatureCount?: number;
  readonly scatterCount?: number;
  readonly sunPhaseLabel?: string;
  readonly quietObserve?: boolean;
  readonly selectedSpeciesId?: number | null;
  readonly statusMessage?: string;
  readonly species?: readonly FaunaGuideSpeciesEntry[];
}

export interface NormalizedFaunaGuideSpecies {
  readonly id: number;
  readonly name: string;
  readonly lineageLabel: string;
  readonly bodyPlan: FaunaGuideBodyPlan;
  readonly diet: FaunaGuideDiet;
  readonly activityCycle: FaunaGuideActivityCycle;
  readonly behavior: FaunaGuideBehavior;
  readonly herdCount: number;
  readonly creatureCount: number;
  readonly scattered: boolean;
  readonly discovered: boolean;
  readonly cruiseSpeedMps: number;
  readonly habitatHint: string;
}

export interface NormalizedFaunaGuideDetail {
  readonly active: boolean;
  readonly openDialog: boolean | undefined;
  readonly ringLabel: string;
  readonly strangeness: number;
  readonly activeHerdCount: number;
  readonly creatureCount: number;
  readonly scatterCount: number;
  readonly sunPhaseLabel: string;
  readonly quietObserve: boolean;
  readonly selectedSpeciesId: number | null;
  readonly statusMessage: string;
  readonly discoveredCount: number;
  readonly totalSpeciesCount: number;
  readonly species: readonly NormalizedFaunaGuideSpecies[];
}

export type FaunaGuideActionDetail =
  | { readonly action: 'select-species'; readonly speciesId: number }
  | { readonly action: 'track-herd'; readonly speciesId: number }
  | { readonly action: 'quiet-observe'; readonly enabled: boolean };

const BODY_PLAN_SET = new Set<string>(FAUNA_BODY_PLANS);
const DIET_SET = new Set<string>(FAUNA_DIETS);
const ACTIVITY_SET = new Set<string>(FAUNA_ACTIVITY_CYCLES);
const BEHAVIOR_SET = new Set<string>(FAUNA_BEHAVIORS);

function nonNegInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function clamp01(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function normalizeSpeciesEntry(raw: unknown): NormalizedFaunaGuideSpecies | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const id = typeof src.id === 'number' && Number.isFinite(src.id) ? Math.floor(src.id) : -1;
  if (id < 0) return null;
  const name = typeof src.name === 'string' && src.name.trim() ? src.name.trim() : `Species #${id}`;
  const lineageLabel =
    typeof src.lineageLabel === 'string' && src.lineageLabel.trim()
      ? src.lineageLabel.trim()
      : 'Unclassified Clade';
  const bodyPlan: FaunaGuideBodyPlan =
    typeof src.bodyPlan === 'string' && BODY_PLAN_SET.has(src.bodyPlan)
      ? (src.bodyPlan as FaunaGuideBodyPlan)
      : 'grazer';
  const diet: FaunaGuideDiet =
    typeof src.diet === 'string' && DIET_SET.has(src.diet)
      ? (src.diet as FaunaGuideDiet)
      : 'herbivore';
  const activityCycle: FaunaGuideActivityCycle =
    typeof src.activityCycle === 'string' && ACTIVITY_SET.has(src.activityCycle)
      ? (src.activityCycle as FaunaGuideActivityCycle)
      : 'diurnal';
  const behavior: FaunaGuideBehavior =
    typeof src.behavior === 'string' && BEHAVIOR_SET.has(src.behavior)
      ? (src.behavior as FaunaGuideBehavior)
      : 'roam';
  const herdCount = nonNegInt(src.herdCount);
  const creatureCount = nonNegInt(src.creatureCount);
  const scattered = src.scattered === true || behavior === 'flee';
  const discovered = src.discovered !== false;
  const cruiseSpeedMps =
    typeof src.cruiseSpeedMps === 'number' &&
    Number.isFinite(src.cruiseSpeedMps) &&
    src.cruiseSpeedMps >= 0
      ? src.cruiseSpeedMps
      : 0;
  const habitatHint =
    typeof src.habitatHint === 'string' && src.habitatHint.trim()
      ? src.habitatHint.trim()
      : 'Inner Ring Floor';

  return {
    id,
    name,
    lineageLabel,
    bodyPlan,
    diet,
    activityCycle,
    behavior,
    herdCount,
    creatureCount,
    scattered,
    discovered,
    cruiseSpeedMps,
    habitatHint,
  };
}

export function normalizeFaunaGuideDetail(raw: unknown): NormalizedFaunaGuideDetail {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const active =
    typeof src.active === 'boolean'
      ? src.active
      : typeof src.visible === 'boolean'
        ? src.visible
        : false;
  const openDialog =
    typeof src.openDialog === 'boolean'
      ? src.openDialog
      : typeof src.active === 'boolean' && typeof src.visible === 'boolean'
        ? src.visible
        : undefined;

  const species: NormalizedFaunaGuideSpecies[] = [];
  const seen = new Set<number>();
  if (Array.isArray(src.species)) {
    for (const item of src.species) {
      const clean = normalizeSpeciesEntry(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      species.push(clean);
    }
  }

  const derivedHerds = species.reduce((acc, s) => acc + s.herdCount, 0);
  const derivedCreatures = species.reduce((acc, s) => acc + s.creatureCount, 0);
  const derivedScatter = species.reduce((acc, s) => acc + (s.scattered ? 1 : 0), 0);

  const activeHerdCount =
    typeof src.activeHerdCount === 'number' && Number.isFinite(src.activeHerdCount)
      ? nonNegInt(src.activeHerdCount)
      : derivedHerds;
  const creatureCount =
    typeof src.creatureCount === 'number' && Number.isFinite(src.creatureCount)
      ? nonNegInt(src.creatureCount)
      : derivedCreatures;
  const scatterCount =
    typeof src.scatterCount === 'number' && Number.isFinite(src.scatterCount)
      ? nonNegInt(src.scatterCount)
      : derivedScatter;

  const discoveredCount = species.reduce((acc, s) => acc + (s.discovered ? 1 : 0), 0);
  const selectedIdRaw =
    typeof src.selectedSpeciesId === 'number' && Number.isFinite(src.selectedSpeciesId)
      ? Math.floor(src.selectedSpeciesId)
      : null;
  const selectedSpeciesId =
    selectedIdRaw !== null && seen.has(selectedIdRaw) ? selectedIdRaw : (species[0]?.id ?? null);

  return {
    active,
    openDialog,
    ringLabel:
      typeof src.ringLabel === 'string' && src.ringLabel.trim()
        ? src.ringLabel.trim()
        : 'Current Ring',
    strangeness: clamp01(src.strangeness),
    activeHerdCount,
    creatureCount,
    scatterCount,
    sunPhaseLabel:
      typeof src.sunPhaseLabel === 'string' && src.sunPhaseLabel.trim()
        ? src.sunPhaseLabel.trim()
        : 'Daylight',
    quietObserve: src.quietObserve === true,
    selectedSpeciesId,
    statusMessage: typeof src.statusMessage === 'string' ? src.statusMessage.trim() : '',
    discoveredCount,
    totalSpeciesCount: species.length,
    species,
  };
}

export function formatFaunaGuidePillLabel(norm: NormalizedFaunaGuideDetail): string {
  if (!norm || typeof norm !== 'object' || Array.isArray(norm)) return 'Fauna Guide';
  const totalSpeciesCount = nonNegInt(norm.totalSpeciesCount);
  const discoveredCount = nonNegInt(norm.discoveredCount);
  const scatterCount = nonNegInt(norm.scatterCount);
  const base =
    totalSpeciesCount > 0 ? `Fauna ${discoveredCount}/${totalSpeciesCount}` : 'Fauna Guide';
  return scatterCount > 0 ? `${base} · ! ${scatterCount} scatter` : base;
}

export function summarizeScatterStatus(norm: NormalizedFaunaGuideDetail): string {
  if (!norm || typeof norm !== 'object' || Array.isArray(norm)) return 'Herds calm';
  const scatterCount = nonNegInt(norm.scatterCount);
  if (scatterCount <= 0) return 'Herds calm';
  return scatterCount === 1 ? '1 herd scatter alert' : `${scatterCount} herd scatter alerts`;
}
