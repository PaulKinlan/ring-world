// Event contract, sanitization, and subterranean hazard formatting for `?flags=caves-lighting`
// (`ui-caves-hud`, docs/tasks/ui-caves-hud.md). Strictly Layer-6 UI types (zero sim/worldgen imports).

/** Dispatched on `document` to drive the dormant subterranean depth & headlamp HUD. */
export const CAVES_HUD_EVENT = 'arcward:caves-hud';

/** Dispatched on `document` once mounted so boot coordinators can replay live cave telemetry. */
export const CAVES_HUD_READY_EVENT = 'arcward:caves-hud-ready';

/** Dispatched on `document` when the explorer toggles the suit headlamp or pings a skylight shaft. */
export const CAVES_HUD_ACTION_EVENT = 'arcward:caves-hud-action';

export type CaveShaftKind = 'none' | 'sinkhole' | 'cavern-mouth' | 'starwell' | 'chamber';
export type CaveHazardLevel = 'safe' | 'deep' | 'low-lamp' | 'flooded';
export type CavesHudActionKind = 'toggle-headlamp' | 'ping-shaft';

export interface CavesHudDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  /** Vertical depth below surface ground level in metres (`>= 0`). */
  readonly depthBelowM?: number;
  /** Subterranean rock enclosure factor `[0, 1]`. */
  readonly enclosure?: number;
  readonly flooded?: boolean;
  /** Local flooded-chamber water depth above floor in metres (`>= 0`). */
  readonly waterDepthM?: number;
  readonly shaftKind?: CaveShaftKind;
  /** Horizontal distance to the nearest sinkhole/mouth/starwell exit in metres (`>= 0`). */
  readonly nearestShaftDistM?: number;
  /** Compass bearing to nearest shaft in degrees `[0, 360)`. */
  readonly shaftBearingDeg?: number;
  /** Normalized skylight penetration `[0, 1]`. */
  readonly skylightLux?: number;
  readonly headlampOn?: boolean;
  /** Normalized headlamp power reserve `[0, 1]`. */
  readonly headlampCharge?: number;
}

export interface NormalizedCavesHudDetail {
  readonly active: boolean;
  readonly visible: boolean;
  readonly depthBelowM: number;
  readonly enclosure: number;
  readonly flooded: boolean;
  readonly waterDepthM: number;
  readonly shaftKind: CaveShaftKind;
  readonly nearestShaftDistM: number;
  readonly shaftBearingDeg: number;
  readonly skylightLux: number;
  readonly headlampOn: boolean;
  readonly headlampCharge: number;
}

export interface CavesHudActionDetail {
  readonly action: CavesHudActionKind;
  readonly headlampOn: boolean;
}

export const FLOODED_CHAMBER_THRESHOLD_M = 0.35;

const VALID_SHAFTS = new Set<string>(['none', 'sinkhole', 'cavern-mouth', 'starwell', 'chamber']);
const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

const SHAFT_LABELS: Record<CaveShaftKind, string> = {
  none: 'Sealed Rock',
  sinkhole: 'Sinkhole Shaft',
  'cavern-mouth': 'Cavern Mouth',
  starwell: 'Starwell Opening',
  chamber: 'Deep Chamber',
};

function clamp(v: number, lo: number, hi: number): number {
  const clamped = Math.max(lo, Math.min(hi, v));
  return clamped === 0 ? 0 : clamped;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? (v === 0 ? 0 : v) : fallback;
}

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const r = obj as Record<string, unknown>;
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

/** Validates and clamps an untrusted `CAVES_HUD_EVENT` payload safely. */
export function normalizeCavesHudDetail(raw: unknown): NormalizedCavesHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const active = Boolean(own(raw, 'active'));
  const rawVisible = own(raw, 'visible');
  const visible = rawVisible === undefined ? true : Boolean(rawVisible);
  const depthBelowM = clamp(finiteOr(own(raw, 'depthBelowM'), 0), 0, 10_000);
  const enclosure = clamp(finiteOr(own(raw, 'enclosure'), 0), 0, 1);
  const waterDepthM = clamp(finiteOr(own(raw, 'waterDepthM'), 0), 0, 500);
  const flooded = Boolean(own(raw, 'flooded')) || waterDepthM >= FLOODED_CHAMBER_THRESHOLD_M;
  const rawShaft = own(raw, 'shaftKind');
  const shaftKind: CaveShaftKind =
    typeof rawShaft === 'string' && VALID_SHAFTS.has(rawShaft)
      ? (rawShaft as CaveShaftKind)
      : 'none';
  const nearestShaftDistM = clamp(finiteOr(own(raw, 'nearestShaftDistM'), 50_000), 0, 50_000);
  const rawDeg = finiteOr(own(raw, 'shaftBearingDeg'), 0) % 360;
  const normalizedDeg = rawDeg < 0 ? rawDeg + 360 : rawDeg;
  const shaftBearingDeg = normalizedDeg === 0 ? 0 : normalizedDeg;
  const skylightLux = clamp(finiteOr(own(raw, 'skylightLux'), 0.5), 0, 1);
  const headlampOn = Boolean(own(raw, 'headlampOn'));
  const headlampCharge = clamp(finiteOr(own(raw, 'headlampCharge'), 1), 0, 1);

  return {
    active,
    visible,
    depthBelowM,
    enclosure,
    flooded,
    waterDepthM,
    shaftKind,
    nearestShaftDistM,
    shaftBearingDeg,
    skylightLux,
    headlampOn,
    headlampCharge,
  };
}

/** Derives categorical subterranean hazard level for styling & throttled speech cues. */
export function deriveCaveHazard(d: NormalizedCavesHudDetail): CaveHazardLevel {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'safe';
  if (own(d, 'flooded')) return 'flooded';
  const enclosure = clamp(finiteOr(own(d, 'enclosure'), 0), 0, 1);
  const skylightLux = clamp(finiteOr(own(d, 'skylightLux'), 0.5), 0, 1);
  const charge = clamp(finiteOr(own(d, 'headlampCharge'), 1), 0, 1);
  const depth = clamp(finiteOr(own(d, 'depthBelowM'), 0), 0, 10_000);
  if (enclosure >= 0.65 && skylightLux < 0.08 && (!own(d, 'headlampOn') || charge < 0.15)) {
    return 'low-lamp';
  }
  if (depth >= 45 || enclosure >= 0.75) return 'deep';
  return 'safe';
}

/** Formats underground depth readout (`-28 m ↓` or `Surface`). */
export function formatCaveDepthReadout(d: NormalizedCavesHudDetail): string {
  const depth = clamp(finiteOr(own(d, 'depthBelowM'), 0), 0, 10_000);
  const enclosure = clamp(finiteOr(own(d, 'enclosure'), 0), 0, 1);
  if (depth < 0.5 && enclosure < 0.05) return 'Surface · 0 m';
  return `-${Math.round(depth) || 0} m ↓`;
}

/** Formats nearest skylight/starwell shaft distance & cardinal bearing. */
export function formatShaftDistance(d: NormalizedCavesHudDetail): string {
  const enclosure = clamp(finiteOr(own(d, 'enclosure'), 0), 0, 1);
  const distM = clamp(finiteOr(own(d, 'nearestShaftDistM'), 50_000), 0, 50_000);
  const rawShaft = own(d, 'shaftKind');
  const shaftKind: CaveShaftKind =
    typeof rawShaft === 'string' && VALID_SHAFTS.has(rawShaft)
      ? (rawShaft as CaveShaftKind)
      : 'none';
  if (shaftKind === 'none' || distM >= 49_000) {
    return `${SHAFT_LABELS.none} · ${Math.round(enclosure * 100)}% enclosed`;
  }
  const rawDeg = finiteOr(own(d, 'shaftBearingDeg'), 0) % 360;
  const deg = rawDeg < 0 ? rawDeg + 360 : rawDeg;
  const idx = Math.round(deg / 45) % 8;
  const dir = CARDINALS[idx] ?? 'N';
  const distStr =
    Math.round(distM) < 1000 ? `${Math.round(distM)} m` : `${(distM / 1000).toFixed(1)} km`;
  return `${SHAFT_LABELS[shaftKind]} ${distStr} ${dir}`;
}

/** Formats chamber moisture/skylight/lamp status subline. */
export function formatChamberSummary(d: NormalizedCavesHudDetail): string {
  const charge = clamp(finiteOr(own(d, 'headlampCharge'), 1), 0, 1);
  const waterDepthM = clamp(finiteOr(own(d, 'waterDepthM'), 0), 0, 500);
  const skylightLux = clamp(finiteOr(own(d, 'skylightLux'), 0.5), 0, 1);
  const lamp = own(d, 'headlampOn') ? `Lamp ${Math.round(charge * 100)}%` : 'Lamp Off';
  if (own(d, 'flooded') || waterDepthM >= FLOODED_CHAMBER_THRESHOLD_M) {
    const wd = waterDepthM > 0 ? ` ${waterDepthM.toFixed(1)} m` : '';
    return `Flooded${wd} · ${lamp}`;
  }
  return `Sky ${Math.round(skylightLux * 100)}% · ${lamp}`;
}
