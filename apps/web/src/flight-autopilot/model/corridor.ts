// O'Neill Option B land-vs-window strip normalization and corridor status (`#6978`).
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { wrapAutopilotAbsS } from './presets.ts';
import type { FlightAutopilotOneillCorridorStatus } from './types.ts';

/**
 * Normalizes O'Neill Option B cylinder band pairs so even (`bands: 6`), odd (`bands: 3`),
 * and defaulted `oneill-banded-v1` (omitted `bands`) all resolve consistently to `3` pairs (`3L+3W`),
 * while explicit Option A (`bands < 2`) and open rings (`ends !== 'caps'`) resolve to `0`.
 */
export function resolveOneillBandPairs(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const fallbackBands =
    typeof spec.generator === 'string' && spec.generator.trim().toLowerCase() === 'oneill-banded-v1'
      ? 6
      : 1;
  const raw =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) ? spec.bands : fallbackBands;
  if (!Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * True when the active habitat is a closed O'Neill Option B banded cylinder (`ends === 'caps'` and
 * effective `bands >= 2`, including defaulted `oneill-banded-v1`), where "Stay on Land Strip" applies.
 */
export function supportsLandStripGuard(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): boolean {
  return resolveOneillBandPairs(spec) > 0;
}

/**
 * Computes the live O'Neill Option B strip corridor readout (Land vs Glass Window strip, 1-based
 * strip index, normalized `NL+NW` layout, and corridor-guard status) matching `@arcward/sim`.
 */
export function resolveOneillStripCorridor(
  spec:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & { readonly generator?: string })
    | null
    | undefined,
  pos: RingPos,
  stayOnLandStrip: boolean,
  guardActive: boolean,
): FlightAutopilotOneillCorridorStatus {
  const bandPairs = resolveOneillBandPairs(spec);
  if (bandPairs <= 0 || !spec) {
    return {
      supported: false,
      bandPairs: 0,
      stripKind: 'open',
      stripIndex: 0,
      stripLabel: 'Open Ring',
      layoutLabel: 'Open',
      guardStatus: 'n/a',
      guardLabel: 'Open habitat',
    };
  }
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > TILE_BASE_M
      ? spec.circumferenceM
      : 20_480;
  const f = wrapAutopilotAbsS(pos, C) / C;
  const pairFloat = f * bandPairs;
  const pairIdx = Math.floor(pairFloat) % bandPairs;
  const phase = pairFloat - Math.floor(pairFloat);
  const stripKind: 'land' | 'window' = phase < 0.5 ? 'land' : 'window';
  const stripIndex = pairIdx + 1;
  const layoutLabel = `${bandPairs}L+${bandPairs}W`;
  const stripLabel =
    stripKind === 'land'
      ? `Land Strip ${stripIndex}/${bandPairs}`
      : `Glass Window Strip ${stripIndex}/${bandPairs}`;

  let guardStatus: 'steering' | 'armed' | 'off';
  let guardLabel: string;
  if (!stayOnLandStrip) {
    guardStatus = 'off';
    guardLabel = 'Corridor guard off (free window flight)';
  } else if (guardActive) {
    guardStatus = 'steering';
    guardLabel = 'Corridor guard steering back to Land Strip';
  } else if (stripKind === 'window') {
    guardStatus = 'armed';
    guardLabel = 'Corridor guard armed (will steer into Land Strip)';
  } else {
    guardStatus = 'armed';
    guardLabel = 'Corridor guard armed (inside habitable Land Strip)';
  }

  return {
    supported: true,
    bandPairs,
    stripKind,
    stripIndex,
    stripLabel,
    layoutLabel,
    guardStatus,
    guardLabel,
  };
}
