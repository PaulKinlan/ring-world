// Public UI event and plain-data contracts for the dormant Wave M5-A Survival HUD
// (`docs/tasks/ui-survival.md`, #1330, `?flags=survival`, `docs/design/27-survival.md`).
// Layer 6 `@arcward/ui`: mirrors `sim-survival` (#1329) strictly as plain data with
// zero `@arcward/sim` imports.

export const SIM_SURVIVAL_FLAG = 'survival';
export const SURVIVAL_HUD_EVENT = 'arcward:survival';
export const SURVIVAL_READY_EVENT = 'arcward:survival-ready';
export const SURVIVAL_ACTION_EVENT = 'arcward:survival-action';

export type SurvivalAlertLevel = 'nominal' | 'advisory' | 'warning' | 'critical';
export type SurvivalActionKind = 'drink' | 'eat' | 'rest-warm' | 'respawn';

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
}

export const UI_SURVIVAL_ALERT_LABELS: Readonly<Record<SurvivalAlertLevel, string>> = {
  nominal: 'Nominal',
  advisory: 'Advisory',
  warning: 'Warning',
  critical: 'Critical',
};

const VALID_ALERTS = new Set<string>(['nominal', 'advisory', 'warning', 'critical']);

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

export function normalizeSurvivalHudDetail(raw: unknown): SurvivalHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const hRaw =
    d.hazards && typeof d.hazards === 'object' && !Array.isArray(d.hazards)
      ? (d.hazards as Record<string, unknown>)
      : {};
  const alert: SurvivalAlertLevel =
    typeof d.alert === 'string' && VALID_ALERTS.has(d.alert)
      ? (d.alert as SurvivalAlertLevel)
      : 'nominal';
  const rawTemp =
    typeof d.ambientTempC === 'number' && Number.isFinite(d.ambientTempC)
      ? clamp(d.ambientTempC, -273, 500)
      : 18;
  const rawRespawn =
    typeof d.respawnCount === 'number' && Number.isFinite(d.respawnCount)
      ? Math.max(0, Math.round(d.respawnCount))
      : 0;
  return {
    active: Boolean(d.active),
    visible: typeof d.visible === 'boolean' ? d.visible : true,
    hydration: finiteClamp(d.hydration, 0, 100, 100),
    nutrition: finiteClamp(d.nutrition, 0, 100, 100),
    warmth: finiteClamp(d.warmth, 0, 100, 100),
    air: finiteClamp(d.air, 0, 100, 100),
    health: finiteClamp(d.health, 0, 100, 100),
    ambientTempC: rawTemp === 0 ? 0 : rawTemp,
    airDensity: finiteClamp(d.airDensity, 0, 1, 1),
    wetness: finiteClamp(d.wetness, 0, 1, 0),
    sheltered: Boolean(d.sheltered),
    pressurized: Boolean(d.pressurized),
    alert,
    hazards: {
      dehydrated: Boolean(hRaw.dehydrated),
      hungry: Boolean(hRaw.hungry),
      chilled: Boolean(hRaw.chilled),
      hypoxia: Boolean(hRaw.hypoxia),
      overheated: Boolean(hRaw.overheated),
      fallImpact: Boolean(hRaw.fallImpact),
      sheltered: Boolean(hRaw.sheltered),
      incapacitated: Boolean(hRaw.incapacitated),
    },
    needsRespawn: Boolean(d.needsRespawn),
    lastFallSpeedMps: finiteClamp(d.lastFallSpeedMps, 0, 10_000, 0),
    lastFallDamage: finiteClamp(d.lastFallDamage, 0, 100, 0),
    respawnCount: rawRespawn === 0 ? 0 : rawRespawn,
  };
}
