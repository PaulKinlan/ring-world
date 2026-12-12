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
  readonly showTrigger?: boolean;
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
  readonly showTrigger: boolean | undefined;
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

/** Hard upper bound on species entries accepted per fauna guide snapshot. */
export const MAX_FAUNA_SPECIES = 128;

/** Hard upper bound on sanitized single-line text fields in fauna guide payloads. */
export const MAX_FAUNA_TEXT_LEN = 128;

const BODY_PLAN_SET = new Set<string>(FAUNA_BODY_PLANS);
const DIET_SET = new Set<string>(FAUNA_DIETS);
const ACTIVITY_SET = new Set<string>(FAUNA_ACTIVITY_CYCLES);
const BEHAVIOR_SET = new Set<string>(FAUNA_BEHAVIORS);

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function cleanText(raw: unknown, fallback: string, maxLen = MAX_FAUNA_TEXT_LEN): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = stripControlChars(raw).trim();
  if (cleaned.length === 0) return fallback;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function nonNegInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const n = Math.max(0, Math.floor(value));
  return n === 0 ? 0 : n;
}

function clamp01(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const c = Math.max(0, Math.min(1, value));
  return c === 0 ? 0 : c;
}

function normalizeSpeciesEntry(raw: unknown): NormalizedFaunaGuideSpecies | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const rawIdVal = own(src, 'id');
  const rawId =
    typeof rawIdVal === 'number' && Number.isFinite(rawIdVal) ? Math.floor(rawIdVal) : -1;
  const id = rawId === 0 ? 0 : rawId;
  if (id < 0) return null;
  const name = cleanText(own(src, 'name'), `Species #${id}`);
  const lineageLabel = cleanText(own(src, 'lineageLabel'), 'Unclassified Clade');
  const rawBodyPlan = own(src, 'bodyPlan');
  const bodyPlan: FaunaGuideBodyPlan =
    typeof rawBodyPlan === 'string' && BODY_PLAN_SET.has(rawBodyPlan)
      ? (rawBodyPlan as FaunaGuideBodyPlan)
      : 'grazer';
  const rawDiet = own(src, 'diet');
  const diet: FaunaGuideDiet =
    typeof rawDiet === 'string' && DIET_SET.has(rawDiet)
      ? (rawDiet as FaunaGuideDiet)
      : 'herbivore';
  const rawActivity = own(src, 'activityCycle');
  const activityCycle: FaunaGuideActivityCycle =
    typeof rawActivity === 'string' && ACTIVITY_SET.has(rawActivity)
      ? (rawActivity as FaunaGuideActivityCycle)
      : 'diurnal';
  const rawBehavior = own(src, 'behavior');
  const behavior: FaunaGuideBehavior =
    typeof rawBehavior === 'string' && BEHAVIOR_SET.has(rawBehavior)
      ? (rawBehavior as FaunaGuideBehavior)
      : 'roam';
  const herdCount = nonNegInt(own(src, 'herdCount'));
  const creatureCount = nonNegInt(own(src, 'creatureCount'));
  const scattered = own(src, 'scattered') === true || behavior === 'flee';
  const discovered = own(src, 'discovered') !== false;
  const rawSpeed = own(src, 'cruiseSpeedMps');
  const cruiseSpeedMps =
    typeof rawSpeed === 'number' && Number.isFinite(rawSpeed) && rawSpeed >= 0
      ? rawSpeed === 0
        ? 0
        : rawSpeed
      : 0;
  const habitatHint = cleanText(own(src, 'habitatHint'), 'Inner Ring Floor');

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
  const rawActive = own(src, 'active');
  const rawVisible = own(src, 'visible');
  const rawOpenDialog = own(src, 'openDialog');
  const active =
    typeof rawActive === 'boolean'
      ? rawActive
      : typeof rawVisible === 'boolean'
        ? rawVisible
        : false;
  const openDialog =
    typeof rawOpenDialog === 'boolean'
      ? rawOpenDialog
      : typeof rawActive === 'boolean' && typeof rawVisible === 'boolean'
        ? rawVisible
        : undefined;

  const species: NormalizedFaunaGuideSpecies[] = [];
  const seen = new Set<number>();
  const rawSpecies = own(src, 'species');
  if (Array.isArray(rawSpecies)) {
    for (const item of rawSpecies) {
      if (species.length >= MAX_FAUNA_SPECIES) break;
      const clean = normalizeSpeciesEntry(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      species.push(clean);
    }
  }

  const derivedHerds = species.reduce((acc, s) => acc + s.herdCount, 0);
  const derivedCreatures = species.reduce((acc, s) => acc + s.creatureCount, 0);
  const derivedScatter = species.reduce((acc, s) => acc + (s.scattered ? 1 : 0), 0);

  const rawHerds = own(src, 'activeHerdCount');
  const rawCreatures = own(src, 'creatureCount');
  const rawScatter = own(src, 'scatterCount');
  const activeHerdCount = rawHerds !== undefined ? nonNegInt(rawHerds) : derivedHerds;
  const creatureCount = rawCreatures !== undefined ? nonNegInt(rawCreatures) : derivedCreatures;
  const scatterCount = rawScatter !== undefined ? nonNegInt(rawScatter) : derivedScatter;

  const discoveredCount = species.reduce((acc, s) => acc + (s.discovered ? 1 : 0), 0);
  const rawSelectedId = own(src, 'selectedSpeciesId');
  const selectedIdFloor =
    typeof rawSelectedId === 'number' && Number.isFinite(rawSelectedId)
      ? Math.floor(rawSelectedId)
      : null;
  const selectedIdRaw = selectedIdFloor === 0 ? 0 : selectedIdFloor;
  const selectedSpeciesId =
    selectedIdRaw !== null && seen.has(selectedIdRaw) ? selectedIdRaw : (species[0]?.id ?? null);

  const rawShowTrigger = own(src, 'showTrigger');
  const showTrigger = typeof rawShowTrigger === 'boolean' ? rawShowTrigger : undefined;

  return {
    active,
    showTrigger,
    openDialog,
    ringLabel: cleanText(own(src, 'ringLabel'), 'Current Ring'),
    strangeness: clamp01(own(src, 'strangeness')),
    activeHerdCount,
    creatureCount,
    scatterCount,
    sunPhaseLabel: cleanText(own(src, 'sunPhaseLabel'), 'Daylight'),
    quietObserve: own(src, 'quietObserve') === true,
    selectedSpeciesId,
    statusMessage: cleanText(own(src, 'statusMessage'), ''),
    discoveredCount,
    totalSpeciesCount: species.length,
    species,
  };
}

export function formatFaunaGuidePillLabel(norm: NormalizedFaunaGuideDetail): string {
  const src =
    norm && typeof norm === 'object' && !Array.isArray(norm)
      ? (norm as unknown as Record<string, unknown>)
      : {};
  const total = nonNegInt(own(src, 'totalSpeciesCount'));
  const discovered = Math.min(total, nonNegInt(own(src, 'discoveredCount')));
  const scatter = nonNegInt(own(src, 'scatterCount'));
  const base = total > 0 ? `Fauna ${discovered}/${total}` : 'Fauna Guide';
  return scatter > 0 ? `${base} · ! ${scatter} scatter` : base;
}

export function summarizeScatterStatus(norm: NormalizedFaunaGuideDetail): string {
  const src =
    norm && typeof norm === 'object' && !Array.isArray(norm)
      ? (norm as unknown as Record<string, unknown>)
      : {};
  const scatter = nonNegInt(own(src, 'scatterCount'));
  if (scatter <= 0) return 'Herds calm';
  return scatter === 1 ? '1 herd scatter alert' : `${scatter} herd scatter alerts`;
}
