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

/** Most systems one snapshot may chart, so a corrupt payload cannot build an unbounded DOM. */
export const MAX_UNIVERSE_SYSTEMS = 512;

/** Hard upper bound on sanitized single-line system labels/identifiers. */
export const MAX_UNIVERSE_TEXT_LEN = 128;
/**
 * Upper bound for magnitudes (km/s, AU, ly). Far above any in-game value, but below 1e21,
 * where `toFixed()` switches to exponent notation.
 */
const MAX_HUD_MAGNITUDE = 1e9;
const MAX_STATUS_MESSAGE_CHARS = 500;

/** Clamps into `[lo, hi]` and folds `-0` to `0` so the HUD never renders `-0`. */
function clamp(v: number, lo: number, hi: number): number {
  const c = Math.max(lo, Math.min(hi, v));
  return c === 0 ? 0 : c;
}

/** Reads an own (non-inherited) property so polluted prototypes never leak into the HUD. */
function own(r: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(r, key) ? r[key] : undefined;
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

function finiteNonNeg(raw: unknown, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return clamp(raw, 0, MAX_HUD_MAGNITUDE);
}

function nonEmptyString(raw: unknown, maxLen = MAX_UNIVERSE_TEXT_LEN): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = stripControlChars(raw).trim();
  if (cleaned.length === 0) return undefined;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

export function formatStarRangeAu(au: number): string {
  if (typeof au !== 'number' || !Number.isFinite(au) || au <= 0) return '0.00 AU';
  return `${Math.min(au, MAX_HUD_MAGNITUDE).toFixed(2)} AU`;
}

export function formatDistanceLy(ly: number): string {
  if (typeof ly !== 'number' || !Number.isFinite(ly) || ly <= 0) return 'Local System';
  return `${Math.min(ly, MAX_HUD_MAGNITUDE).toFixed(1)} ly`;
}

function sanitizeSystem(raw: unknown): UniverseSystemEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  const id = nonEmptyString(own(s, 'id'));
  if (!id) return null;
  const rawX = own(s, 'xNorm');
  const rawY = own(s, 'yNorm');
  const xNorm = typeof rawX === 'number' && Number.isFinite(rawX) ? clamp(rawX, 0, 1) : 0.5;
  const yNorm = typeof rawY === 'number' && Number.isFinite(rawY) ? clamp(rawY, 0, 1) : 0.5;
  return {
    id,
    name: nonEmptyString(own(s, 'name')) ?? id,
    starClass: nonEmptyString(own(s, 'starClass'), 32) ?? 'G2V',
    ringClass: nonEmptyString(own(s, 'ringClass'), 32) ?? 'ringlet',
    xNorm,
    yNorm,
    distanceLy: finiteNonNeg(own(s, 'distanceLy'), 0),
    gateLinked: Boolean(own(s, 'gateLinked')),
    discovered: Boolean(own(s, 'discovered')),
    address: nonEmptyString(own(s, 'address')) ?? `/r/${id}`,
  };
}

export function normalizeUniverseChartDetail(raw: unknown): UniverseChartPanelDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const rawMode = own(d, 'mode');
  const mode: UniverseFlightMode =
    typeof rawMode === 'string' && VALID_MODES.has(rawMode)
      ? (rawMode as UniverseFlightMode)
      : 'on-ring';
  const rawSystemsValue = own(d, 'systems');
  const rawSystems: readonly unknown[] = Array.isArray(rawSystemsValue) ? rawSystemsValue : [];
  const systems: UniverseSystemEntry[] = [];
  // Duplicate ids would make selection and the list ambiguous: the first entry wins.
  const seen = new Set<string>();
  for (const sys of rawSystems) {
    if (systems.length >= MAX_UNIVERSE_SYSTEMS) break;
    const clean = sanitizeSystem(sys);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    systems.push(clean);
  }
  const rawOpen = own(d, 'openDialog');
  const rawStatus = own(d, 'statusMessage');
  const statusMessage =
    typeof rawStatus === 'string'
      ? stripControlChars(rawStatus).slice(0, MAX_STATUS_MESSAGE_CHARS)
      : undefined;
  return {
    active: Boolean(own(d, 'active')),
    openDialog: typeof rawOpen === 'boolean' ? rawOpen : undefined,
    mode,
    speedKms: finiteNonNeg(own(d, 'speedKms'), 0),
    starRangeAu: finiteNonNeg(own(d, 'starRangeAu'), 1),
    rimSpinKms: finiteNonNeg(own(d, 'rimSpinKms'), 7),
    currentSystemId: nonEmptyString(own(d, 'currentSystemId')) ?? 'sys-0',
    currentSystemName: nonEmptyString(own(d, 'currentSystemName')) ?? 'Current Ring',
    hasJumpDrive: Boolean(own(d, 'hasJumpDrive')),
    gateNearby: Boolean(own(d, 'gateNearby')),
    systems,
    statusMessage,
  };
}
