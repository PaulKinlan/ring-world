// Shared O'Neill Cylinder Option B (3L+3W) normalization helpers for MCP Explorer CLI v10.
// Aligns 1:1 with Remote MCP Server v10 (#3637), WebMCP v9 (#3601), and MCP Connect v7 (#3579):
//   - Open rings (`ends !== 'caps'`) always resolve to `bands = 1` (0 Option B pairs, continuous).
//   - Enclosed cylinders (`ends === 'caps'`) with explicit finite `bands >= 1` honor that value
//     (including explicit `bands: 1` for Option A continuous cylinders).
//   - Enclosed cylinders with omitted `bands` and `generator === 'oneill-banded-v1'` default to
//     `bands = 6` (`3L+3W`, `3` Land/Window pairs).
//   - Odd Option B band counts >= 3 (e.g. `bands: 3`) normalize to `3` pairs (`3L+3W`), while even
//     band counts >= 2 (e.g. `bands: 6`) normalize to `bands / 2` pairs (`3L+3W`).
// Zero third-party dependencies; runs natively on Node 22+.

export interface CliHabitatOptionBSpec {
  readonly ends?: string;
  readonly bands?: number;
  readonly generator?: string;
}

export const MAX_CLI_OPTION_B_BANDS = 12;

function asPlainSpec(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function ownSpecField(spec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(spec, key) ? spec[key] : undefined;
}

/** Resolves effective band count for a habitat spec (`6` for defaulted `oneill-banded-v1`, `1` for Option A / open rings, capped at `12`). */
export function resolveCliOptionBBands(spec: Readonly<CliHabitatOptionBSpec>): number {
  const safeSpec = asPlainSpec(spec);
  if (!safeSpec || ownSpecField(safeSpec, 'ends') !== 'caps') return 1;
  const rawBands = ownSpecField(safeSpec, 'bands');
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    if (rawBands < 2) return 1;
    return Math.min(MAX_CLI_OPTION_B_BANDS, Math.floor(rawBands));
  }
  const rawGen = ownSpecField(safeSpec, 'generator');
  const gen = typeof rawGen === 'string' ? rawGen.trim().toLowerCase() : '';
  if (gen === 'oneill-banded-v1') return 6;
  return 1;
}

/** Resolves normalized Option B Land/Window pair count (`3` for even `6`, odd `3`, or defaulted `oneill-banded-v1`; `0` for continuous). */
export function resolveCliOptionBPairCount(spec: Readonly<CliHabitatOptionBSpec>): number {
  const safeSpec = asPlainSpec(spec);
  if (!safeSpec || ownSpecField(safeSpec, 'ends') !== 'caps') return 0;
  const bands = resolveCliOptionBBands(spec);
  if (bands <= 1) return 0;
  return bands % 2 === 0 ? bands / 2 : bands;
}

/** True whenever the habitat spec resolves to an Option B alternating Land/Window cylinder (`3L+3W`, etc.). */
export function shouldAutoAvoidOptionBWindows(spec: Readonly<CliHabitatOptionBSpec>): boolean {
  return resolveCliOptionBPairCount(spec) > 0;
}

/** Formats a crisp single-line Option B habitat strip label matching Remote MCP v10. */
export function formatCliOptionBStripLabel(spec: Readonly<CliHabitatOptionBSpec>): string {
  const safeSpec = asPlainSpec(spec);
  if (!safeSpec || ownSpecField(safeSpec, 'ends') !== 'caps') return 'Open Ring (continuous)';
  const pairs = resolveCliOptionBPairCount(spec);
  if (pairs > 0) return `Option B (${pairs}L+${pairs}W)`;
  return 'Cylinder (continuous)';
}
