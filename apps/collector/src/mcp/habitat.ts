// O'Neill Cylinder & Open Ring habitat geometry inspector for Remote Headless MCP v2.
// Implements the exact shared Option B strip-phase convention (`#3109`/`#3112`, `ring-spec.ts:126`):
//   - `ends !== 'caps'` or `bands <= 1`: continuous land (`stripStatus = 'continuous'`).
//   - `ends === 'caps'` and even `bands >= 2` (e.g. `bands = 6` -> 3 land + 3 window strips):
//     `floor(f * bands) % 2 === 0` -> `'land'`, `=== 1` -> `'window'`.
import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingEnds,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';

export type HabitatStripStatus = 'continuous' | 'land' | 'window';

export interface HabitatGeometryInfo {
  readonly ends: RingEnds;
  readonly bands: number;
  readonly generator: string;
  readonly isCylinder: boolean;
  readonly interiorDiameterM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly nearestEndCapDistM: number | null;
  readonly endCapSide: 'port' | 'starboard' | null;
  readonly stripStatus: HabitatStripStatus;
  readonly stripIndex: number;
  readonly windowPairCount: number;
}

/** Computes wrapped circumferential coordinate `absS` in `[0, circumferenceM)` safely. */
export function safeAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const raw = wrappedTs0 * TILE_BASE_M + (Number.isFinite(pos.s) ? pos.s : 0);
  return Number.isFinite(raw) ? floorMod(raw, circumferenceM) : 0;
}

const MAX_HABITAT_BANDS = 12;

/**
 * Resolves effective Option B band count for a habitat spec:
 * - Open rings (`ends !== 'caps'`) always return `1` (continuous).
 * - Enclosed cylinders (`ends === 'caps'`) with an explicit finite `bands` honor that value:
 *   `bands < 2` (including `0`, `0.5`, and `1`) resolves to `1` (explicit Option A continuous),
 *   and `bands >= 2` floors and caps at `12`.
 * - Enclosed cylinders with omitted or non-finite `bands` and `generator === 'oneill-banded-v1'`
 *   (trimmed, case-insensitive) default to `6` alternating strips (`3L+3W`), matching
 *   `ring-spec.ts` / WebMCP v11 / MCP Connect v5.
 */
export function resolveHabitatBands(
  spec: Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: RingSpec['generator'] },
): number {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  if (ends !== 'caps') return DEFAULT_RING_BANDS;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    if (spec.bands < 2) return DEFAULT_RING_BANDS;
    return Math.min(MAX_HABITAT_BANDS, Math.floor(spec.bands));
  }
  const generator = (typeof spec.generator === 'string' ? spec.generator : DEFAULT_WORLD_GENERATOR)
    .trim()
    .toLowerCase();
  if (generator === 'oneill-banded-v1') return 6;
  return DEFAULT_RING_BANDS;
}

/**
 * Normalizes even (`6`), odd (`3`), and defaulted `oneill-banded-v1` (omitted `bands`) Option B
 * cylinder configurations to exact Land/Window pair count (`0` for continuous rings/cylinders).
 */
export function resolveOptionBPairCount(
  spec: Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: RingSpec['generator'] },
): number {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const rawBands = resolveHabitatBands(spec);
  if (ends !== 'caps' || rawBands <= 1) return 0;
  return rawBands % 2 === 0 ? rawBands / 2 : rawBands;
}

/** Computes exact land-vs-window strip classification matching `ring-spec.ts` & `#3109`/`#3112`. */
export function classifyHabitatStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & {
    readonly generator?: RingSpec['generator'];
  },
  pos: Readonly<RingPos>,
): { stripStatus: HabitatStripStatus; stripIndex: number; windowPairCount: number } {
  const windowPairCount = resolveOptionBPairCount(spec);
  if (windowPairCount <= 0) {
    return { stripStatus: 'continuous', stripIndex: 0, windowPairCount: 0 };
  }
  const stripCount = windowPairCount * 2;
  const circumferenceM =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const absS = safeAbsS(pos, circumferenceM);
  const f = circumferenceM > 0 ? absS / circumferenceM : 0;
  const stripIndex = floorMod(Math.floor(f * stripCount), stripCount);
  return {
    stripStatus: stripIndex % 2 === 0 ? 'land' : 'window',
    stripIndex,
    windowPairCount,
  };
}

/** Summarizes O'Neill Cylinder / Open Ring habitat geometry at `pos` for MCP perception & topo cards. */
export function describeHabitatGeometry(
  spec: RingSpec,
  pos: Readonly<RingPos>,
): HabitatGeometryInfo {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands = resolveHabitatBands(spec);
  const generator = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const isCylinder = ends === 'caps';
  const safeWidthM = Number.isFinite(spec.widthM) && spec.widthM >= 0 ? spec.widthM : 0;
  const safeRadiusM = Number.isFinite(spec.radiusM) && spec.radiusM >= 0 ? spec.radiusM : 0;
  const safeCircumferenceM =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM >= 0 ? spec.circumferenceM : 0;
  const halfW = safeWidthM * 0.5;
  const safeU = Number.isFinite(pos.u) ? pos.u : 0;
  const nearestEndCapDistM = isCylinder
    ? Math.max(0, Math.round((halfW - Math.abs(safeU)) * 10) / 10)
    : null;
  const endCapSide: 'port' | 'starboard' | null = isCylinder
    ? safeU >= 0
      ? 'starboard'
      : 'port'
    : null;
  const { stripStatus, stripIndex, windowPairCount } = classifyHabitatStrip(spec, pos);

  return {
    ends,
    bands,
    generator,
    isCylinder,
    interiorDiameterM: Math.round(safeRadiusM * 2 * 10) / 10,
    widthM: Math.round(safeWidthM * 10) / 10,
    circumferenceM: Math.round(safeCircumferenceM * 10) / 10,
    nearestEndCapDistM,
    endCapSide,
    stripStatus,
    stripIndex,
    windowPairCount,
  };
}

/** Formats a compact single-line habitat badge for SVG topographic/horizon headers. */
export function formatHabitatBadge(info: HabitatGeometryInfo): string {
  if (!info.isCylinder) return 'RIM';
  const diamKm = (info.interiorDiameterM / 1_000).toFixed(1);
  if (info.stripStatus === 'continuous') {
    return `CAPS Ø${diamKm}km`;
  }
  return `CAPS Ø${diamKm}km · ${info.stripStatus.toUpperCase()}`;
}
