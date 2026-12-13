import type { TraversalMode, TraversalSurface } from '@arcward/audio';
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { resolveOptionBStripCount } from './shared.ts';

/** Default base gain for `traversal-audio` (6-surface footsteps, jump/land, glider/fly aero). */
export const AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN = 0.25;

/** Live status snapshot for the `traversal-audio` AudioWorklet bridge. */
export interface AudioDirectorTraversalStatus {
  readonly active: boolean;
  readonly mode: TraversalMode;
  readonly surface: TraversalSurface;
  readonly grounded: boolean;
  readonly speedMps: number;
  readonly verticalSpeedMps: number;
}

/**
 * Classifies live locomotion mode for `traversal-audio` across walk (`4.0`), sprint (`9.5`),
 * dash (`15.0 m/s`), Suit→Glider glide, airborne jump/fall, and high-speed Fly.
 */
export function classifyTraversalMode(
  simMode: 'walk' | 'fly',
  grounded: boolean,
  horizontalSpeedMps: number,
  verticalSpeedMps: number,
): TraversalMode {
  if (simMode === 'fly') return 'fly';
  const speed = Number.isFinite(horizontalSpeedMps) ? Math.max(0, horizontalSpeedMps) : 0;
  const vz = Number.isFinite(verticalSpeedMps) ? verticalSpeedMps : 0;
  if (!grounded) {
    if (speed >= 7.0 && vz <= 2.5 && vz >= -45) return 'glider';
    return 'airborne';
  }
  if (speed >= 12.5) return 'dash';
  if (speed >= 6.8) return 'sprint';
  return 'walk';
}

/**
 * Resolves the active `TraversalSurface` (`grass`, `sand`, `rock`, `snow`, `shallow_water`,
 * or `metal` for O'Neill Option B cylinder mullions/window decks) from live `RingSpec` and pose.
 */
export function resolveTraversalSurfaceForPose(
  spec:
    | Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'oceanFraction' | 'generator'>
    | null
    | undefined,
  pos: RingPos,
  groundH: number,
  aglM: number,
): TraversalSurface {
  // O'Neill Option B banded cylinders: mullion borders & window strips ring as structural metal.
  const stripCount = resolveOptionBStripCount(spec);
  if (
    stripCount >= 2 &&
    spec &&
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
  ) {
    const circ = spec.circumferenceM;
    const rawS = absS(pos);
    const wrappedS = ((rawS % circ) + circ) % circ;
    const stripPos = (wrappedS / circ) * stripCount;
    const stripIndex = Math.floor(stripPos) % stripCount;
    const fracInStrip = stripPos - Math.floor(stripPos);
    if (stripIndex % 2 === 1 || fracInStrip < 0.025 || fracInStrip > 0.975) {
      return 'metal';
    }
  }

  const safeGround = Number.isFinite(groundH) ? groundH : 12;
  const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 0;
  const hasOcean =
    typeof spec?.oceanFraction === 'number' &&
    Number.isFinite(spec.oceanFraction) &&
    spec.oceanFraction > 0.05;

  if (hasOcean && safeGround <= 1.2 && safeAgl <= 2.5) return 'shallow_water';
  if (hasOcean && safeGround <= 6.5) return 'sand';
  if (safeGround >= 420) return 'snow';
  if (safeGround >= 180) return 'rock';
  return 'grass';
}
