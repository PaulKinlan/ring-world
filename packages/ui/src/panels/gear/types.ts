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
  return Math.max(min, Math.min(max, value));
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
    const src = item as Record<string, unknown>;
    const id = typeof src.id === 'string' ? src.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof src.label === 'string' && src.label.trim() ? src.label.trim() : id;
    const ringKey = typeof src.ringKey === 'string' ? src.ringKey.trim() : '';
    const radiusM = clampFinite(src.radiusM, 28, 1, 5_000);
    const deployedAtTimeS = clampFinite(src.deployedAtTimeS, 0, 0, 1e12);
    out.push({
      id,
      label,
      ringKey,
      pos:
        src.pos && typeof src.pos === 'object' && !Array.isArray(src.pos)
          ? (src.pos as RingPos)
          : undefined,
      radiusM,
      deployedAtTimeS,
    });
  }
  return out;
}

export function normalizeGearHudDetail(raw: unknown): NormalizedGearHudDetail {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const active = src.active === true;
  const visible = typeof src.visible === 'boolean' ? src.visible : undefined;
  const unlockedLensIds = normalizeLensIds(src.unlockedLensIds);
  const rawLens =
    typeof src.activeLens === 'string' && LENS_SET.has(src.activeLens)
      ? (src.activeLens as SurveyLensId)
      : 'standard';
  const activeLens = unlockedLensIds.includes(rawLens) ? rawLens : 'standard';

  const unlockedSuitTiers = normalizeSuitTiers(src.unlockedSuitTiers);
  const rawSuit =
    typeof src.equippedSuit === 'string' && SUIT_SET.has(src.equippedSuit)
      ? (src.equippedSuit as SuitGearTier)
      : 'none';
  const equippedSuit = unlockedSuitTiers.includes(rawSuit) ? rawSuit : 'none';

  const pressurized = src.pressurized === true || equippedSuit === 'pressurized-rim-suit';
  const beacons = normalizeBeacons(src.beacons);
  const rawBeaconId = typeof src.activeBeaconId === 'string' ? src.activeBeaconId.trim() : '';
  const activeBeaconId =
    rawBeaconId && beacons.some((b) => b.id === rawBeaconId) ? rawBeaconId : null;

  return {
    active,
    visible,
    activeLens,
    unlockedLensIds,
    equippedSuit,
    unlockedSuitTiers,
    pressurized,
    climbGripFactor: clampFinite(src.climbGripFactor, 1.0, 0.5, 4.0),
    warmthProtection: clampFinite(src.warmthProtection, 0, 0, 1),
    surveyRangeFactor: clampFinite(src.surveyRangeFactor, 1.0, 0.5, 8.0),
    scriptDecodeRangeM: clampFinite(src.scriptDecodeRangeM, 0, 0, 5_000),
    thermalRevealRangeM: clampFinite(src.thermalRevealRangeM, 0, 0, 10_000),
    activeBeaconId,
    beacons,
    repairedTransitCount: Math.trunc(clampFinite(src.repairedTransitCount, 0, 0, 10_000)),
    repairedLightMask:
      typeof src.repairedLightMask === 'number' && Number.isFinite(src.repairedLightMask)
        ? src.repairedLightMask >>> 0
        : 0,
    repairedLightCount: Math.trunc(clampFinite(src.repairedLightCount, 0, 0, MAX_LIGHT_RELAYS)),
  };
}

export function isLightRelayRepaired(mask: number, index: number): boolean {
  if (typeof mask !== 'number' || !Number.isFinite(mask)) return false;
  if (!Number.isInteger(index) || index < 0 || index >= MAX_LIGHT_RELAYS) return false;
  return (((mask >>> 0) >>> index) & 1) === 1;
}

export function nextUnrepairedRelayIndex(mask: number, maxSlots = UI_VISIBLE_LIGHT_RELAYS): number {
  const safeSlots =
    typeof maxSlots === 'number' && Number.isFinite(maxSlots)
      ? Math.trunc(maxSlots)
      : UI_VISIBLE_LIGHT_RELAYS;
  const limit = Math.max(1, Math.min(MAX_LIGHT_RELAYS, safeSlots));
  const safeMask = typeof mask === 'number' && Number.isFinite(mask) ? mask : 0;
  for (let i = 0; i < limit; i++) {
    if (!isLightRelayRepaired(safeMask, i)) return i;
  }
  return -1;
}

export function formatGearPillLabel(detail: NormalizedGearHudDetail): string {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return 'Gear';
  const suitMeta = UI_GEAR_SUITS.find((s) => s.tier === detail.equippedSuit);
  const shortSuit = suitMeta?.shortName ?? 'Gear';
  const count = Array.isArray(detail.beacons) ? detail.beacons.length : 0;
  return count > 0
    ? `Gear · ${shortSuit} · ${count}/${MAX_DEPLOYED_BEACONS}`
    : `Gear · ${shortSuit}`;
}
