// Public UI event and plain-data contracts for opt-in M5 Survival Cues, Check yourself view,
// and black-out screen (`docs/tasks/ui-survival-cues.md`, #5963, `?flags=survival`, design 75 SM3).
// Layer 6 `@arcward/ui`: mirrors `packages/sim/src/survival` strictly as plain data with zero `@arcward/sim` imports.
import type { PanelInstance } from '../../types.ts';

export const SIM_SURVIVAL_FLAG = 'survival';
export const SURVIVAL_HUD_EVENT = 'arcward:survival';
export const SURVIVAL_READY_EVENT = 'arcward:survival-ready';
export const SURVIVAL_ACTION_EVENT = 'arcward:survival-action';

export type SurvivalAlertLevel = 'nominal' | 'advisory' | 'warning' | 'critical';
export type SurvivalActionKind = 'drink' | 'eat' | 'rest-warm' | 'respawn' | 'toggle-always-meters';
export type SurvivalNeedKey = 'hydration' | 'nutrition' | 'warmth' | 'air';
export type SurvivalNeedCueLevel = 'none' | 'half' | 'quarter' | 'tenth';

export interface SurvivalNeedCues {
  readonly hydration: SurvivalNeedCueLevel;
  readonly nutrition: SurvivalNeedCueLevel;
  readonly warmth: SurvivalNeedCueLevel;
  readonly air: SurvivalNeedCueLevel;
}

export interface SurvivalCueEntry {
  readonly need: SurvivalNeedKey;
  readonly level: Exclude<SurvivalNeedCueLevel, 'none'>;
  readonly tierLabel: 'NOTICE' | 'WARN' | 'URGENT';
  readonly text: string;
  readonly caption: string;
}

export interface SurvivalActionDetail {
  readonly action: SurvivalActionKind;
}

export interface SurvivalHazardFlags {
  readonly dehydrated: boolean;
  readonly hungry: boolean;
  readonly chilled: boolean;
  readonly hypoxia: boolean;
  readonly overheated: boolean;
  readonly fallImpact: boolean;
  readonly sheltered: boolean;
  readonly incapacitated: boolean;
}

export interface SurvivalHudDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  readonly alwaysMeters?: boolean;
  readonly hydration: number;
  readonly nutrition: number;
  readonly warmth: number;
  readonly air: number;
  readonly health: number;
  readonly ambientTempC: number;
  readonly airDensity: number;
  readonly wetness: number;
  readonly sheltered: boolean;
  readonly pressurized: boolean;
  readonly alert: SurvivalAlertLevel;
  readonly hazards: SurvivalHazardFlags;
  readonly needsRespawn: boolean;
  readonly lastFallSpeedMps: number;
  readonly lastFallDamage: number;
  readonly respawnCount: number;
  readonly cues?: Partial<SurvivalNeedCues>;
  readonly packSlotsUsed?: number;
  readonly packMaxSlots?: number;
  readonly packWeightKg?: number;
  readonly packMaxWeightKg?: number;
  readonly packSummary?: string;
  readonly wakeLabel?: string;
}

export interface SurvivalCuesOptions {
  /** Whether permanent meters stay visible instead of quiet cue-only HUD (SM3 setting). */
  readonly alwaysMeters?: boolean;
  /** Compatibility fallback for `mountSurvivalPanel` / showcase callers expecting inline meters. */
  readonly defaultAlwaysMeters?: boolean;
  /** Default destination label shown on blackout screen. */
  readonly wakeLabel?: string;
  /** Invoked when a need crosses down through half, quarter, or tenth. */
  readonly onCue?: (cue: SurvivalCueEntry) => void;
  /** Invoked when the player clicks a Check yourself or blackout action button. */
  readonly onAction?: (action: SurvivalActionKind) => void;
}

export interface SurvivalCuesApi extends PanelInstance {
  readonly setAlwaysMeters: (on: boolean) => void;
  readonly openCheckYourself: (open?: boolean) => void;
  readonly showBlackout: (wakeLabel: string) => void;
  readonly applySnapshot: (detail: SurvivalHudDetail) => void;
}

export const UI_SURVIVAL_ALERT_LABELS: Readonly<Record<SurvivalAlertLevel, string>> = {
  nominal: 'Nominal',
  advisory: 'Advisory',
  warning: 'Warning',
  critical: 'Critical',
};

const VALID_ALERTS = new Set<string>(['nominal', 'advisory', 'warning', 'critical']);
const VALID_CUE_LEVELS = new Set<string>(['none', 'half', 'quarter', 'tenth']);
const NEED_KEYS: readonly SurvivalNeedKey[] = ['hydration', 'nutrition', 'warmth', 'air'];

export const CUE_SEVERITY_RANK: Readonly<Record<SurvivalNeedCueLevel, number>> = {
  none: 0,
  half: 1,
  quarter: 2,
  tenth: 3,
};

const CUE_COPY: Readonly<
  Record<
    SurvivalNeedKey,
    Readonly<
      Record<Exclude<SurvivalNeedCueLevel, 'none'>, Omit<SurvivalCueEntry, 'need' | 'level'>>
    >
  >
> = {
  hydration: {
    half: { tierLabel: 'NOTICE', text: 'Thirsty', caption: 'Caption: dry throat, sip water soon' },
    quarter: { tierLabel: 'WARN', text: 'Parched', caption: 'Caption: dry-mouth rasp, find water' },
    tenth: {
      tierLabel: 'URGENT',
      text: 'Severely dehydrated',
      caption: 'Caption: pulse thudding, drink now',
    },
  },
  nutrition: {
    half: { tierLabel: 'NOTICE', text: 'Hungry', caption: 'Caption: light stomach rumble' },
    quarter: {
      tierLabel: 'WARN',
      text: 'Hollow and weak',
      caption: 'Caption: weary sigh, eat a ration',
    },
    tenth: {
      tierLabel: 'URGENT',
      text: 'Starving',
      caption: 'Caption: faintness setting in, eat now',
    },
  },
  warmth: {
    half: { tierLabel: 'NOTICE', text: 'Cool air', caption: 'Caption: brisk breeze, watch shade' },
    quarter: {
      tierLabel: 'WARN',
      text: 'Chilled',
      caption: 'Caption: shiver and frost edge, seek warmth',
    },
    tenth: {
      tierLabel: 'URGENT',
      text: 'Freezing',
      caption: 'Caption: teeth chatter, light fire or shelter',
    },
  },
  air: {
    half: {
      tierLabel: 'NOTICE',
      text: 'Air thinning',
      caption: 'Caption: deeper breaths at altitude',
    },
    quarter: {
      tierLabel: 'WARN',
      text: 'Thin air',
      caption: 'Caption: heavy breathing, descend or seal',
    },
    tenth: {
      tierLabel: 'URGENT',
      text: 'Suffocating',
      caption: 'Caption: gasping breath, get to breathable air',
    },
  },
};

function clamp(v: number, lo: number, hi: number): number {
  const c = Math.max(lo, Math.min(hi, v));
  return c === 0 ? 0 : c;
}

function finiteClamp(raw: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return clamp(raw, lo, hi);
}

/** Non-colour status code alongside every meter bar (`docs/design/30-accessibility.md`). */
export function formatSurvivalStatBadge(value0to100: number): 'OK' | 'LOW' | 'CRIT' {
  if (typeof value0to100 !== 'number' || !Number.isFinite(value0to100)) return 'OK';
  if (value0to100 <= 20) return 'CRIT';
  if (value0to100 <= 45) return 'LOW';
  return 'OK';
}

export function formatSurvivalAlertLabel(alert: SurvivalAlertLevel): string {
  return typeof alert === 'string' && Object.hasOwn(UI_SURVIVAL_ALERT_LABELS, alert)
    ? UI_SURVIVAL_ALERT_LABELS[alert]
    : UI_SURVIVAL_ALERT_LABELS.nominal;
}

/** Derives a cue threshold level (`none | half | quarter | tenth`) from a 0..100 need value. */
export function deriveNeedCueLevel(value0to100: number): SurvivalNeedCueLevel {
  if (typeof value0to100 !== 'number' || !Number.isFinite(value0to100)) return 'none';
  if (value0to100 <= 10) return 'tenth';
  if (value0to100 <= 25) return 'quarter';
  if (value0to100 <= 50) return 'half';
  return 'none';
}

/** Formats accessible cue line + audio/body caption for a threshold crossing. */
export function formatSurvivalCue(
  need: SurvivalNeedKey,
  level: Exclude<SurvivalNeedCueLevel, 'none'>,
): SurvivalCueEntry {
  const entry = CUE_COPY[need][level];
  return {
    need,
    level,
    tierLabel: entry.tierLabel,
    text: entry.text,
    caption: entry.caption,
  };
}

/** Formats a readable pack readout for the Check yourself view. */
export function formatPackSummary(detail: SurvivalHudDetail): string {
  if (typeof detail.packSummary === 'string' && detail.packSummary.trim().length > 0) {
    return detail.packSummary.trim();
  }
  const hasSlots =
    typeof detail.packSlotsUsed === 'number' &&
    Number.isFinite(detail.packSlotsUsed) &&
    typeof detail.packMaxSlots === 'number' &&
    Number.isFinite(detail.packMaxSlots);
  const hasWeight =
    typeof detail.packWeightKg === 'number' &&
    Number.isFinite(detail.packWeightKg) &&
    typeof detail.packMaxWeightKg === 'number' &&
    Number.isFinite(detail.packMaxWeightKg);
  if (hasSlots && hasWeight) {
    return `Pack: ${Math.round(detail.packSlotsUsed as number)} / ${Math.round(detail.packMaxSlots as number)} slots · ${(detail.packWeightKg as number).toFixed(1)} / ${(detail.packMaxWeightKg as number).toFixed(1)} kg`;
  }
  if (hasSlots) {
    return `Pack: ${Math.round(detail.packSlotsUsed as number)} / ${Math.round(detail.packMaxSlots as number)} slots`;
  }
  return detail.needsRespawn ? 'Pack: left where you fell' : 'Pack: ready for the trip';
}

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const r = obj as Record<string, unknown>;
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

export function resolveNormalizedCues(detail: SurvivalHudDetail): SurvivalNeedCues {
  const rawCues = detail.cues;
  return {
    hydration:
      rawCues && typeof rawCues.hydration === 'string' && VALID_CUE_LEVELS.has(rawCues.hydration)
        ? rawCues.hydration
        : deriveNeedCueLevel(detail.hydration),
    nutrition:
      rawCues && typeof rawCues.nutrition === 'string' && VALID_CUE_LEVELS.has(rawCues.nutrition)
        ? rawCues.nutrition
        : deriveNeedCueLevel(detail.nutrition),
    warmth:
      rawCues && typeof rawCues.warmth === 'string' && VALID_CUE_LEVELS.has(rawCues.warmth)
        ? rawCues.warmth
        : deriveNeedCueLevel(detail.warmth),
    air:
      rawCues && typeof rawCues.air === 'string' && VALID_CUE_LEVELS.has(rawCues.air)
        ? rawCues.air
        : deriveNeedCueLevel(detail.air),
  };
}

export function normalizeSurvivalHudDetail(raw: unknown): SurvivalHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawHazards = own(raw, 'hazards');
  const hRaw =
    rawHazards && typeof rawHazards === 'object' && !Array.isArray(rawHazards) ? rawHazards : {};
  const rawAlert = own(raw, 'alert');
  const alert: SurvivalAlertLevel =
    typeof rawAlert === 'string' && VALID_ALERTS.has(rawAlert)
      ? (rawAlert as SurvivalAlertLevel)
      : 'nominal';
  const rawTempIn = own(raw, 'ambientTempC');
  const rawTemp =
    typeof rawTempIn === 'number' && Number.isFinite(rawTempIn) ? clamp(rawTempIn, -273, 500) : 18;
  const rawRespawnIn = own(raw, 'respawnCount');
  const rawRespawn =
    typeof rawRespawnIn === 'number' && Number.isFinite(rawRespawnIn)
      ? Math.max(0, Math.round(rawRespawnIn))
      : 0;
  const rawVisible = own(raw, 'visible');
  const rawAlwaysMeters = own(raw, 'alwaysMeters');

  const rawCuesObj = own(raw, 'cues');
  let cues: Partial<SurvivalNeedCues> | undefined;
  if (rawCuesObj && typeof rawCuesObj === 'object' && !Array.isArray(rawCuesObj)) {
    const nextCues: Record<string, SurvivalNeedCueLevel> = {};
    for (const key of NEED_KEYS) {
      const val = own(rawCuesObj, key);
      if (typeof val === 'string' && VALID_CUE_LEVELS.has(val)) {
        nextCues[key] = val as SurvivalNeedCueLevel;
      }
    }
    if (Object.keys(nextCues).length > 0) {
      cues = nextCues as Partial<SurvivalNeedCues>;
    }
  }

  const rawPackSummary = own(raw, 'packSummary');
  const rawWakeLabel = own(raw, 'wakeLabel');
  const rawSlotsUsed = own(raw, 'packSlotsUsed');
  const rawMaxSlots = own(raw, 'packMaxSlots');
  const rawWeight = own(raw, 'packWeightKg');
  const rawMaxWeight = own(raw, 'packMaxWeightKg');

  return {
    active: Boolean(own(raw, 'active')),
    visible: typeof rawVisible === 'boolean' ? rawVisible : true,
    ...(typeof rawAlwaysMeters === 'boolean' ? { alwaysMeters: rawAlwaysMeters } : {}),
    hydration: finiteClamp(own(raw, 'hydration'), 0, 100, 100),
    nutrition: finiteClamp(own(raw, 'nutrition'), 0, 100, 100),
    warmth: finiteClamp(own(raw, 'warmth'), 0, 100, 100),
    air: finiteClamp(own(raw, 'air'), 0, 100, 100),
    health: finiteClamp(own(raw, 'health'), 0, 100, 100),
    ambientTempC: rawTemp === 0 ? 0 : rawTemp,
    airDensity: finiteClamp(own(raw, 'airDensity'), 0, 1, 1),
    wetness: finiteClamp(own(raw, 'wetness'), 0, 1, 0),
    sheltered: Boolean(own(raw, 'sheltered')),
    pressurized: Boolean(own(raw, 'pressurized')),
    alert,
    hazards: {
      dehydrated: Boolean(own(hRaw, 'dehydrated')),
      hungry: Boolean(own(hRaw, 'hungry')),
      chilled: Boolean(own(hRaw, 'chilled')),
      hypoxia: Boolean(own(hRaw, 'hypoxia')),
      overheated: Boolean(own(hRaw, 'overheated')),
      fallImpact: Boolean(own(hRaw, 'fallImpact')),
      sheltered: Boolean(own(hRaw, 'sheltered')),
      incapacitated: Boolean(own(hRaw, 'incapacitated')),
    },
    needsRespawn: Boolean(own(raw, 'needsRespawn')),
    lastFallSpeedMps: finiteClamp(own(raw, 'lastFallSpeedMps'), 0, 10_000, 0),
    lastFallDamage: finiteClamp(own(raw, 'lastFallDamage'), 0, 100, 0),
    respawnCount: rawRespawn === 0 ? 0 : rawRespawn,
    ...(cues ? { cues } : {}),
    ...(typeof rawPackSummary === 'string' && rawPackSummary.trim().length > 0
      ? { packSummary: rawPackSummary.trim() }
      : {}),
    ...(typeof rawSlotsUsed === 'number' && Number.isFinite(rawSlotsUsed)
      ? { packSlotsUsed: Math.max(0, Math.round(rawSlotsUsed)) }
      : {}),
    ...(typeof rawMaxSlots === 'number' && Number.isFinite(rawMaxSlots)
      ? { packMaxSlots: Math.max(1, Math.round(rawMaxSlots)) }
      : {}),
    ...(typeof rawWeight === 'number' && Number.isFinite(rawWeight)
      ? { packWeightKg: Math.max(0, rawWeight) }
      : {}),
    ...(typeof rawMaxWeight === 'number' && Number.isFinite(rawMaxWeight)
      ? { packMaxWeightKg: Math.max(1, rawMaxWeight) }
      : {}),
    ...(typeof rawWakeLabel === 'string' && rawWakeLabel.trim().length > 0
      ? { wakeLabel: rawWakeLabel.trim() }
      : {}),
  };
}
