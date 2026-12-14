// Passive live-coupling event constants & safe payload parsers for M5 Survival (`?flags=survival`).
function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function clampFinite(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
}

/** Passive M5 modular shelter enclosure & hearth warmth event (`#3334`). */
export const SURVIVAL_BUILDING_ENCLOSURE_EVENT = 'arcward:building-enclosure';
/** Passive M3 seasonal ecology forcing event (`?flags=ecology`). */
export const SURVIVAL_ECOLOGY_EVENT = 'arcward:ecology';
/** Passive M2/M6 craft flight-envelope event (`#3410`). */
export const SURVIVAL_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';

export interface BuildingEnclosureDetail {
  readonly active: boolean;
  readonly sheltered: boolean;
  readonly enclosure: number;
  readonly hearthWarmth: number;
  readonly hasBeacon: boolean;
}

export interface EcologySeasonDetail {
  readonly tempDeltaC: number;
  readonly wetnessScale: number;
  readonly seasonLabel: string;
}

export interface CraftEnvelopeDetail {
  readonly regime: string;
  readonly shielded: boolean;
}

export function parseBuildingEnclosureEvent(raw: unknown): BuildingEnclosureDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const active = own(raw, 'active') !== false;
  const enclosure = clampFinite(own(raw, 'enclosure'), 0, 1, 0);
  const hearthWarmth = clampFinite(own(raw, 'hearthWarmth'), 0, 1, 0);
  const hasBeacon = own(raw, 'hasBeacon') === true;
  const sheltered = active && (own(raw, 'sheltered') === true || enclosure >= 0.4 || hasBeacon);
  return { active, sheltered, enclosure, hearthWarmth, hasBeacon };
}

export function parseEcologyEvent(raw: unknown): EcologySeasonDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const tempDeltaC = clampFinite(own(raw, 'tempDeltaC'), -40, 40, 0);
  const wetnessScale = clampFinite(own(raw, 'wetnessScale'), 0, 4, 1);
  const q = own(raw, 'seasonQuarter');
  const label =
    q === 'spring-bloom'
      ? 'Spring Bloom'
      : q === 'summer-peak'
        ? 'Summer Peak'
        : q === 'autumn-drift'
          ? 'Autumn Drift'
          : q === 'winter-refuge'
            ? 'Winter Refuge'
            : typeof own(raw, 'seasonLabel') === 'string'
              ? (own(raw, 'seasonLabel') as string)
              : '';
  return { tempDeltaC, wetnessScale, seasonLabel: label };
}

export function parseCraftEnvelopeEvent(raw: unknown): CraftEnvelopeDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = own(raw, 'regime');
  const regime = typeof r === 'string' && r.length > 0 ? r : 'surface-aero';
  const mounted = own(raw, 'mounted') === true;
  const shielded =
    mounted &&
    (regime === 'exosphere-rcs' ||
      regime === 'orbital-handoff' ||
      regime === 'oneill-axial-lowg' ||
      own(raw, 'shielded') === true);
  return { regime, shielded };
}
