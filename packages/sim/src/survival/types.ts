// Shared types and DOM/HUD event contract for opt-in M5 Survival (`?flags=survival`, #1329).
// Aligned with `docs/design/27-survival.md` and `ui-survival` (`packages/ui/src/panels/survival`).
import type { RingPos } from '@arcward/core';

/** Feature flag enabling opt-in M5 survival needs and hazards (`?flags=survival`). */
export const SIM_SURVIVAL_FLAG = 'survival';

/** Real per-tick CPU budget target for `survival/system.ts` in milliseconds. */
export const BUDGET_SURVIVAL_TICK_MS = 0.2;

/** CustomEvent dispatched by the web bridge to update the opt-in survival HUD pill. */
export const SURVIVAL_HUD_EVENT = 'arcward:survival';

/** CustomEvent dispatched synchronously by `ui-survival` when mounted so bridge replays state. */
export const SURVIVAL_READY_EVENT = 'arcward:survival-ready';

/** CustomEvent dispatched by `ui-survival` buttons for manual survival actions. */
export const SURVIVAL_ACTION_EVENT = 'arcward:survival-action';

export const SURVIVAL_ACTIONS = [
  'drink',
  'eat',
  'rest-warm',
  'respawn',
  'toggle-always-meters',
] as const;
export type SurvivalAction = (typeof SURVIVAL_ACTIONS)[number];

export interface SurvivalActionDetail {
  readonly action: SurvivalAction;
}

export type SurvivalAlertLevel = 'nominal' | 'advisory' | 'warning' | 'critical';

export type SurvivalNeedKey = 'hydration' | 'nutrition' | 'warmth' | 'air';

export type SurvivalNeedCueLevel = 'none' | 'half' | 'quarter' | 'tenth';

export type SurvivalNeedCues = Record<SurvivalNeedKey, SurvivalNeedCueLevel>;

export interface SurvivalHazardFlags {
  dehydrated: boolean;
  hungry: boolean;
  chilled: boolean;
  hypoxia: boolean;
  overheated: boolean;
  fallImpact: boolean;
  sheltered: boolean;
  incapacitated: boolean;
}

export interface SurvivalState {
  active: boolean;
  hydration: number;
  nutrition: number;
  warmth: number;
  air: number;
  health: number;
  ambientTempC: number;
  airDensity: number;
  wetness: number;
  sheltered: boolean;
  pressurized: boolean;
  alert: SurvivalAlertLevel;
  readonly cue: SurvivalNeedCues;
  readonly hazards: SurvivalHazardFlags;
  needsRespawn: boolean;
  lastFallSpeedMps: number;
  lastFallDamage: number;
  respawnCount: number;
  shelterPos: RingPos | null;
}

/** Serializable payload mirrored by `@arcward/ui`'s `ui-survival` panel. */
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
  readonly cue?: Readonly<SurvivalNeedCues>;
  readonly hazards: Readonly<SurvivalHazardFlags>;
  readonly needsRespawn: boolean;
  readonly lastFallSpeedMps: number;
  readonly lastFallDamage: number;
  readonly respawnCount: number;
}

export interface SurvivalEnvironmentInput {
  /** Direct solar exposure factor in `[0, 1]` (`0` inside shadow-square umbra). */
  readonly sunVisible?: number;
  /** Regional biome temperature offset relative to temperate baseline `21 °C`. */
  readonly biomeHeatC?: number;
  /** Precipitation thermal cooling strength in `[0, 1]`. */
  readonly precipCooling?: number;
  /** Ambient wind speed in m/s affecting chill when wet or cold. */
  readonly windMps?: number;
  /** True on rings or plates experiencing permanent shadow stall (`02`, `27-survival.md`). */
  readonly stalledPlate?: boolean;
  /** Hull-breach proximity factor in `[0, 1]` dropping local breathable density. */
  readonly breachProximity?: number;
}

export interface SurvivalStepInputs {
  /** Player altitude above ring datum, metres. */
  altitudeM: number;
  /** True when sprinting or exerting hard on foot/swimming. */
  exerting: boolean;
  /** True while player is standing/wading/swimming in surface water. */
  inWater: boolean;
  /** True if water column is drinkable freshwater (`river` / `stream` / `lake`). */
  inFreshwater: boolean;
  /** True while within shelter radius. */
  sheltered: boolean;
  /** True while protected inside a pressurized craft cabin (`ship`). */
  pressurized: boolean;
  /** Normalized air density `[0, 1]` before breach attenuation. */
  airDensity: number;
  /** Direct sun fraction in `[0, 1]`. */
  sunVisible: number;
  /** Biome temperature offset, °C. */
  biomeHeatC: number;
  /** Precipitation chill factor `[0, 1]`. */
  precipCooling: number;
  /** Wind speed, m/s. */
  windMps: number;
  /** Permanent night on stalled shadow plate. */
  stalledPlate: boolean;
  /** Breach proximity factor in `[0, 1]`. */
  breachProximity: number;
  /** Downward landing speed on touchdown this tick (`0` if not landing). */
  landingSpeedMps: number;
  /** Impact attenuation multiplier (`1` unarmoured, `< 1` with suit/craft/glider). */
  fallDampingFactor: number;
  /** True when the user actively drinks while in freshwater. */
  crouchDrink: boolean;
  /** Optional world address attached to `survival.need_quarter` telemetry events. */
  address?: string;
}

export interface SurvivalTuning {
  readonly comfortTempC: number;
  readonly lapseRateCPerM: number;
  readonly shadowNightDropC: number;
  readonly stalledPlateExtraDropC: number;
  readonly wetChillDropC: number;
  readonly precipChillDropC: number;
  readonly hydrationBaseRatePerS: number;
  readonly nutritionBaseRatePerS: number;
  readonly desertHeatThresholdC: number;
  readonly desertHydrationMultiplier: number;
  readonly exertionMultiplier: number;
  readonly coldThresholdC: number;
  readonly hotThresholdC: number;
  readonly hypoxiaDensityThreshold: number;
  readonly airRecoveryRatePerS: number;
  readonly airDrainMaxRatePerS: number;
  readonly warmthShelterRecoveryPerS: number;
  readonly safeFallSpeedMps: number;
  readonly fallDamagePerMps: number;
  readonly criticalHealthDrainPerS: number;
  readonly advisoryThreshold: number;
  readonly warningThreshold: number;
  readonly criticalThreshold: number;
  readonly defaultShelterRadiusM: number;
  readonly respawnHealth: number;
  readonly respawnHydration: number;
  readonly respawnNutrition: number;
  readonly respawnWarmth: number;
}
