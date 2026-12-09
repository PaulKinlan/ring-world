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
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Validates and clamps an untrusted `CAVES_HUD_EVENT` payload safely. */
export function normalizeCavesHudDetail(raw: unknown): NormalizedCavesHudDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = Boolean(r.active);
  const visible = r.visible === undefined ? true : Boolean(r.visible);
  const depthBelowM = clamp(finiteOr(r.depthBelowM, 0), 0, 10_000);
  const enclosure = clamp(finiteOr(r.enclosure, 0), 0, 1);
  const waterDepthM = clamp(finiteOr(r.waterDepthM, 0), 0, 500);
  const flooded = Boolean(r.flooded) || waterDepthM >= FLOODED_CHAMBER_THRESHOLD_M;
  const shaftKind: CaveShaftKind =
    typeof r.shaftKind === 'string' && VALID_SHAFTS.has(r.shaftKind)
      ? (r.shaftKind as CaveShaftKind)
      : 'none';
  const nearestShaftDistM = clamp(finiteOr(r.nearestShaftDistM, 50_000), 0, 50_000);
  const wrappedDeg = ((finiteOr(r.shaftBearingDeg, 0) % 360) + 360) % 360;
  const shaftBearingDeg = wrappedDeg >= 360 || wrappedDeg === 0 ? 0 : wrappedDeg;
  const skylightLux = clamp(finiteOr(r.skylightLux, 0.5), 0, 1);
  const headlampOn = Boolean(r.headlampOn);
  const headlampCharge = clamp(finiteOr(r.headlampCharge, 1), 0, 1);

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
  if (d.flooded) return 'flooded';
  const enclosure = clamp(finiteOr(d.enclosure, 0), 0, 1);
  const skylightLux = clamp(finiteOr(d.skylightLux, 0.5), 0, 1);
  const headlampCharge = clamp(finiteOr(d.headlampCharge, 0), 0, 1);
  const depthBelowM = clamp(finiteOr(d.depthBelowM, 0), 0, 10_000);
  if (enclosure >= 0.65 && skylightLux < 0.08 && (!d.headlampOn || headlampCharge < 0.15)) {
    return 'low-lamp';
  }
  if (depthBelowM >= 45 || enclosure >= 0.75) return 'deep';
  return 'safe';
}

/** Formats underground depth readout (`-28 m ↓` or `Surface`). */
export function formatCaveDepthReadout(d: NormalizedCavesHudDetail): string {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'Surface · 0 m';
  const depthBelowM = clamp(finiteOr(d.depthBelowM, 0), 0, 10_000);
  const enclosure = clamp(finiteOr(d.enclosure, 0), 0, 1);
  if (depthBelowM < 0.5 && enclosure < 0.05) return 'Surface · 0 m';
  return `-${Math.round(depthBelowM)} m ↓`;
}

/** Formats nearest skylight/starwell shaft distance & cardinal bearing. */
export function formatShaftDistance(d: NormalizedCavesHudDetail): string {
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    return `${SHAFT_LABELS.none} · 0% enclosed`;
  }
  const enclosure = clamp(finiteOr(d.enclosure, 0), 0, 1);
  const nearestShaftDistM = clamp(finiteOr(d.nearestShaftDistM, 50_000), 0, 50_000);
  const shaftKind: CaveShaftKind =
    typeof d.shaftKind === 'string' && Object.hasOwn(SHAFT_LABELS, d.shaftKind)
      ? (d.shaftKind as CaveShaftKind)
      : 'none';
  if (shaftKind === 'none' || nearestShaftDistM >= 49_000) {
    return `${SHAFT_LABELS.none} · ${Math.round(enclosure * 100)}% enclosed`;
  }
  const bearing = finiteOr(d.shaftBearingDeg, 0);
  const idx = ((Math.round(bearing / 45) % 8) + 8) % 8;
  const dir = CARDINALS[idx] ?? 'N';
  const distStr =
    nearestShaftDistM < 1000
      ? `${Math.round(nearestShaftDistM)} m`
      : `${(nearestShaftDistM / 1000).toFixed(1)} km`;
  return `${SHAFT_LABELS[shaftKind]} ${distStr} ${dir}`;
}

/** Formats chamber moisture/skylight/lamp status subline. */
export function formatChamberSummary(d: NormalizedCavesHudDetail): string {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'Sky 0% · Lamp Off';
  const headlampCharge = clamp(finiteOr(d.headlampCharge, 0), 0, 1);
  const lamp = d.headlampOn ? `Lamp ${Math.round(headlampCharge * 100)}%` : 'Lamp Off';
  if (d.flooded) {
    const waterDepthM = clamp(finiteOr(d.waterDepthM, 0), 0, 500);
    const wd = waterDepthM > 0 ? ` ${waterDepthM.toFixed(1)} m` : '';
    return `Flooded${wd} · ${lamp}`;
  }
  const skylightLux = clamp(finiteOr(d.skylightLux, 0), 0, 1);
  return `Sky ${Math.round(skylightLux * 100)}% · ${lamp}`;
}
