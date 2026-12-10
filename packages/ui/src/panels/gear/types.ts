// Public event contract, catalog metadata, and normalization helpers for `ui-gear`
// (?flags=survival, Wave M5-C #1439, paired with sim-gear #1422).
import type { RingPos } from '@arcward/core';

export const GEAR_FLAG = 'survival';
export const GEAR_HUD_EVENT = 'arcward:gear';
export const GEAR_READY_EVENT = 'arcward:gear-ready';
export const GEAR_ACTION_EVENT = 'arcward:gear-action';

export const MAX_DEPLOYED_BEACONS = 16;
export const MAX_LIGHT_RELAYS = 32;
export const UI_VISIBLE_LIGHT_RELAYS = 4;
export const MAX_GEAR_TEXT_LEN = 96;

export const GEAR_ACTIONS = [
  'unlock-lens',
  'select-lens',
  'unlock-suit',
  'equip-suit',
  'deploy-beacon',
  'activate-beacon',
  'repair-station',
  'repair-light-relay',
] as const;

export type GearAction = (typeof GEAR_ACTIONS)[number];

export const SURVEY_LENS_IDS = [
  'standard',
  'long-range',
  'script-decoder',
  'thermal-scanner',
] as const;

export type SurveyLensId = (typeof SURVEY_LENS_IDS)[number];

export const SUIT_GEAR_TIERS = ['none', 'climbing-rig', 'pressurized-rim-suit'] as const;

export type SuitGearTier = (typeof SUIT_GEAR_TIERS)[number];

export interface GearBeaconRecord {
  readonly id: string;
  readonly label: string;
  readonly ringKey: string;
  readonly pos?: RingPos;
  readonly radiusM: number;
  readonly deployedAtTimeS: number;
}

export interface GearHudDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  readonly activeLens: SurveyLensId;
  readonly unlockedLensIds: readonly SurveyLensId[];
  readonly equippedSuit: SuitGearTier;
  readonly unlockedSuitTiers: readonly SuitGearTier[];
  readonly pressurized: boolean;
  readonly climbGripFactor: number;
  readonly warmthProtection: number;
  readonly surveyRangeFactor: number;
  readonly scriptDecodeRangeM: number;
  readonly thermalRevealRangeM: number;
  readonly activeBeaconId: string | null;
  readonly beacons: readonly GearBeaconRecord[];
  readonly repairedTransitCount: number;
  readonly repairedLightMask: number;
  readonly repairedLightCount: number;
}

export interface NormalizedGearHudDetail {
  readonly active: boolean;
  readonly visible: boolean | undefined;
  readonly activeLens: SurveyLensId;
  readonly unlockedLensIds: readonly SurveyLensId[];
  readonly equippedSuit: SuitGearTier;
  readonly unlockedSuitTiers: readonly SuitGearTier[];
  readonly pressurized: boolean;
  readonly climbGripFactor: number;
  readonly warmthProtection: number;
  readonly surveyRangeFactor: number;
  readonly scriptDecodeRangeM: number;
  readonly thermalRevealRangeM: number;
  readonly activeBeaconId: string | null;
  readonly beacons: readonly GearBeaconRecord[];
  readonly repairedTransitCount: number;
  readonly repairedLightMask: number;
  readonly repairedLightCount: number;
}

export interface GearActionDetail {
  readonly action: GearAction;
  readonly lensId?: SurveyLensId;
  readonly suitTier?: SuitGearTier;
  readonly beaconId?: string;
  readonly label?: string;
  readonly fromStationId?: string;
  readonly toStationId?: string;
  readonly lightRelayIndex?: number;
}

export interface UiGearLensMeta {
  readonly id: SurveyLensId;
  readonly label: string;
  readonly bonusSummary: string;
  readonly costSummary: string;
}

export interface UiGearSuitMeta {
  readonly tier: SuitGearTier;
  readonly label: string;
  readonly shortName: string;
  readonly bonusSummary: string;
  readonly costSummary: string;
}

export const UI_GEAR_LENSES: readonly UiGearLensMeta[] = [
  {
    id: 'standard',
    label: 'Standard Surveyor Eyepiece',
    bonusSummary: '1.00x base range',
    costSummary: 'Included',
  },
  {
    id: 'long-range',
    label: 'Telemetric Dish Lens',
    bonusSummary: '2.25x range · 25 m decode',
    costSummary: '1x Builder Alloy, 1x Resonator Shard',
  },
  {
    id: 'script-decoder',
    label: 'Builder Epigraph Lens',
    bonusSummary: '1.50x range · 180 m decode',
    costSummary: '2x Resonator Shard, 1x Conduit Cell',
  },
  {
    id: 'thermal-scanner',
    label: 'Convection Bolometer Lens',
    bonusSummary: '1.75x range · 1200 m thermal',
    costSummary: '1x Resonator Shard, 2x Conduit Cell',
  },
];

export const UI_GEAR_SUITS: readonly UiGearSuitMeta[] = [
  {
    tier: 'none',
    label: 'Explore Field Jacket',
    shortName: 'Jacket',
    bonusSummary: 'Ambient pressure · 1.00x grip',
    costSummary: 'Included',
  },
  {
    tier: 'climbing-rig',
    label: 'Rim Ascent Climbing Rig',
    shortName: 'Climb Rig',
    bonusSummary: '+35% warmth · 1.35x grip',
    costSummary: '1x Rope Coil, 1x Insulated Wrap',
  },
  {
    tier: 'pressurized-rim-suit',
    label: 'Hermetic Rim Suit',
    shortName: 'Rim Suit',
    bonusSummary: 'Pressurized · +65% warmth · 1.50x grip',
    costSummary: '2x Builder Alloy, 2x Conduit Cell, 1x Insulated Wrap',
  },
];

const LENS_SET = new Set<string>(SURVEY_LENS_IDS);
const SUIT_SET = new Set<string>(SUIT_GEAR_TIERS);

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.max(min, Math.min(max, value));
  return clamped === 0 ? 0 : clamped;
}

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const r = obj as Record<string, unknown>;
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

function sanitizeGearText(raw: unknown, maxLen = MAX_GEAR_TEXT_LEN): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out.trim();
}

function normalizeLensIds(raw: unknown): SurveyLensId[] {
  const out: SurveyLensId[] = ['standard'];
  const seen = new Set<string>(out);
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && LENS_SET.has(item) && !seen.has(item)) {
        seen.add(item);
        out.push(item as SurveyLensId);
      }
    }
  }
  return out;
}

function normalizeSuitTiers(raw: unknown): SuitGearTier[] {
  const out: SuitGearTier[] = ['none'];
  const seen = new Set<string>(out);
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && SUIT_SET.has(item) && !seen.has(item)) {
        seen.add(item);
        out.push(item as SuitGearTier);
      }
    }
  }
  return out;
}

function normalizeBeacons(raw: unknown): GearBeaconRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: GearBeaconRecord[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_DEPLOYED_BEACONS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = sanitizeGearText(own(item, 'id'), 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = sanitizeGearText(own(item, 'label')) || id;
    const ringKey = sanitizeGearText(own(item, 'ringKey'), 64);
    const radiusM = clampFinite(own(item, 'radiusM'), 28, 1, 5_000);
    const deployedAtTimeS = clampFinite(own(item, 'deployedAtTimeS'), 0, 0, 1e12);
    const rawPos = own(item, 'pos');
    out.push({
      id,
      label,
      ringKey,
      pos:
        rawPos && typeof rawPos === 'object' && !Array.isArray(rawPos)
          ? (rawPos as RingPos)
          : undefined,
      radiusM,
      deployedAtTimeS,
    });
  }
  return out;
}

export function normalizeGearHudDetail(raw: unknown): NormalizedGearHudDetail {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const active = own(src, 'active') === true;
  const rawVisible = own(src, 'visible');
  const visible = typeof rawVisible === 'boolean' ? rawVisible : undefined;
  const unlockedLensIds = normalizeLensIds(own(src, 'unlockedLensIds'));
  const rawLensIn = own(src, 'activeLens');
  const rawLens =
    typeof rawLensIn === 'string' && LENS_SET.has(rawLensIn)
      ? (rawLensIn as SurveyLensId)
      : 'standard';
  const activeLens = unlockedLensIds.includes(rawLens) ? rawLens : 'standard';

  const unlockedSuitTiers = normalizeSuitTiers(own(src, 'unlockedSuitTiers'));
  const rawSuitIn = own(src, 'equippedSuit');
  const rawSuit =
    typeof rawSuitIn === 'string' && SUIT_SET.has(rawSuitIn) ? (rawSuitIn as SuitGearTier) : 'none';
  const equippedSuit = unlockedSuitTiers.includes(rawSuit) ? rawSuit : 'none';

  const pressurized = own(src, 'pressurized') === true || equippedSuit === 'pressurized-rim-suit';
  const beacons = normalizeBeacons(own(src, 'beacons'));
  const rawBeaconId = sanitizeGearText(own(src, 'activeBeaconId'), 64);
  const activeBeaconId =
    rawBeaconId && beacons.some((b) => b.id === rawBeaconId) ? rawBeaconId : null;
  const rawMask = own(src, 'repairedLightMask');

  return {
    active,
    visible,
    activeLens,
    unlockedLensIds,
    equippedSuit,
    unlockedSuitTiers,
    pressurized,
    climbGripFactor: clampFinite(own(src, 'climbGripFactor'), 1.0, 0.5, 4.0),
    warmthProtection: clampFinite(own(src, 'warmthProtection'), 0, 0, 1),
    surveyRangeFactor: clampFinite(own(src, 'surveyRangeFactor'), 1.0, 0.5, 8.0),
    scriptDecodeRangeM: clampFinite(own(src, 'scriptDecodeRangeM'), 0, 0, 5_000),
    thermalRevealRangeM: clampFinite(own(src, 'thermalRevealRangeM'), 0, 0, 10_000),
    activeBeaconId,
    beacons,
    repairedTransitCount: Math.trunc(clampFinite(own(src, 'repairedTransitCount'), 0, 0, 10_000)),
    repairedLightMask: typeof rawMask === 'number' && Number.isFinite(rawMask) ? rawMask >>> 0 : 0,
    repairedLightCount: Math.trunc(
      clampFinite(own(src, 'repairedLightCount'), 0, 0, MAX_LIGHT_RELAYS),
    ),
  };
}

export function isLightRelayRepaired(mask: number, index: number): boolean {
  if (typeof mask !== 'number' || !Number.isFinite(mask)) return false;
  if (
    typeof index !== 'number' ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= MAX_LIGHT_RELAYS
  ) {
    return false;
  }
  return (((mask >>> 0) >>> index) & 1) === 1;
}

export function nextUnrepairedRelayIndex(mask: number, maxSlots = UI_VISIBLE_LIGHT_RELAYS): number {
  const rawMax =
    typeof maxSlots === 'number' && Number.isFinite(maxSlots) ? maxSlots : UI_VISIBLE_LIGHT_RELAYS;
  const limit = Math.max(1, Math.min(MAX_LIGHT_RELAYS, Math.trunc(rawMax)));
  for (let i = 0; i < limit; i++) {
    if (!isLightRelayRepaired(mask, i)) return i;
  }
  return -1;
}

export function formatGearPillLabel(detail: NormalizedGearHudDetail): string {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return 'Gear · Jacket';
  const equippedSuit = own(detail, 'equippedSuit');
  const suitMeta = UI_GEAR_SUITS.find((s) => s.tier === equippedSuit);
  const shortSuit = suitMeta?.shortName ?? 'Gear';
  const rawBeacons = own(detail, 'beacons');
  const count = Array.isArray(rawBeacons) ? Math.min(rawBeacons.length, MAX_DEPLOYED_BEACONS) : 0;
  return count > 0
    ? `Gear · ${shortSuit} · ${count}/${MAX_DEPLOYED_BEACONS}`
    : `Gear · ${shortSuit}`;
}
