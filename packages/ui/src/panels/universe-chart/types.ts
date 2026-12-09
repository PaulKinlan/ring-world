// Public UI event and plain-data contracts for the dormant Wave M6-B Universe Star Chart
// & Builders' Gate jump selector (`docs/tasks/ui-universe-chart.md`, #1393, `?flags=system-space`,
// `docs/design/29-leaving-the-ring.md`). Layer 6 `@arcward/ui`: zero `@arcward/sim` imports.

export const SYSTEM_SPACE_FLAG = 'system-space';
export const UNIVERSE_CHART_EVENT = 'arcward:universe-chart';
export const UNIVERSE_CHART_READY_EVENT = 'arcward:universe-chart-ready';
export const UNIVERSE_CHART_ACTION_EVENT = 'arcward:universe-chart-action';

export type UniverseFlightMode = 'on-ring' | 'rim-launch' | 'system-space' | 'whole-ring-reveal';

export const UI_UNIVERSE_MODE_LABELS: Readonly<Record<UniverseFlightMode, string>> = {
  'on-ring': 'On Ring Surface',
  'rim-launch': 'Rim Port Launch',
  'system-space': 'System Space',
  'whole-ring-reveal': 'Whole-Ring Reveal',
};

export interface UniverseSystemEntry {
  readonly id: string;
  readonly name: string;
  readonly starClass: string;
  readonly ringClass: string;
  readonly xNorm: number;
  readonly yNorm: number;
  readonly distanceLy: number;
  readonly gateLinked: boolean;
  readonly discovered: boolean;
  readonly address: string;
}

export interface UniverseChartPanelDetail {
  readonly active: boolean;
  readonly openDialog?: boolean;
  readonly mode: UniverseFlightMode;
  readonly speedKms: number;
  readonly starRangeAu: number;
  readonly rimSpinKms: number;
  readonly currentSystemId: string;
  readonly currentSystemName: string;
  readonly hasJumpDrive: boolean;
  readonly gateNearby: boolean;
  readonly systems: readonly UniverseSystemEntry[];
  readonly statusMessage?: string;
}

export type UniverseChartActionDetail =
  | { readonly action: 'launch-rim-port' }
  | { readonly action: 'return-rim-port' }
  | { readonly action: 'select-system'; readonly systemId: string }
  | {
      readonly action: 'jump-system';
      readonly systemId: string;
      readonly method: 'gate' | 'jump-drive';
    };

const VALID_MODES = new Set<string>(['on-ring', 'rim-launch', 'system-space', 'whole-ring-reveal']);

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function finiteNonNeg(raw: unknown, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(0, raw);
}

export function formatStarRangeAu(au: number): string {
  if (typeof au !== 'number' || !Number.isFinite(au) || au <= 0) return '0.00 AU';
  return `${au.toFixed(2)} AU`;
}

export function formatDistanceLy(ly: number): string {
  if (typeof ly !== 'number' || !Number.isFinite(ly) || ly <= 0) return 'Local System';
  return `${ly.toFixed(1)} ly`;
}

function sanitizeSystem(raw: unknown): UniverseSystemEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.id !== 'string' || !s.id.trim()) return null;
  const id = s.id.trim();
  const xNorm =
    typeof s.xNorm === 'number' && Number.isFinite(s.xNorm) ? clamp(s.xNorm, 0, 1) : 0.5;
  const yNorm =
    typeof s.yNorm === 'number' && Number.isFinite(s.yNorm) ? clamp(s.yNorm, 0, 1) : 0.5;
  return {
    id,
    name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : id,
    starClass: typeof s.starClass === 'string' && s.starClass.trim() ? s.starClass.trim() : 'G2V',
    ringClass:
      typeof s.ringClass === 'string' && s.ringClass.trim() ? s.ringClass.trim() : 'ringlet',
    xNorm,
    yNorm,
    distanceLy: finiteNonNeg(s.distanceLy, 0),
    gateLinked: Boolean(s.gateLinked),
    discovered: Boolean(s.discovered),
    address: typeof s.address === 'string' && s.address.trim() ? s.address.trim() : `/r/${id}`,
  };
}

export function normalizeUniverseChartDetail(raw: unknown): UniverseChartPanelDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const mode: UniverseFlightMode =
    typeof d.mode === 'string' && VALID_MODES.has(d.mode)
      ? (d.mode as UniverseFlightMode)
      : 'on-ring';
  const rawSystems = Array.isArray(d.systems) ? d.systems : [];
  const systems: UniverseSystemEntry[] = [];
  for (const sys of rawSystems) {
    const clean = sanitizeSystem(sys);
    if (clean) systems.push(clean);
  }
  return {
    active: Boolean(d.active),
    openDialog: typeof d.openDialog === 'boolean' ? d.openDialog : undefined,
    mode,
    speedKms: finiteNonNeg(d.speedKms, 0),
    starRangeAu: finiteNonNeg(d.starRangeAu, 1),
    rimSpinKms: finiteNonNeg(d.rimSpinKms, 7),
    currentSystemId:
      typeof d.currentSystemId === 'string' && d.currentSystemId.trim()
        ? d.currentSystemId.trim()
        : 'sys-0',
    currentSystemName:
      typeof d.currentSystemName === 'string' && d.currentSystemName.trim()
        ? d.currentSystemName.trim()
        : 'Current Ring',
    hasJumpDrive: Boolean(d.hasJumpDrive),
    gateNearby: Boolean(d.gateNearby),
    systems,
    statusMessage: typeof d.statusMessage === 'string' ? d.statusMessage : undefined,
  };
}
