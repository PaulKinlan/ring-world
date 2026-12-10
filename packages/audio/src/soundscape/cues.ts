// Pure hysteresis-debounced directional acoustic cue tracker for WCAG 2.2 AA sound captions
// (`docs/tasks/audio-soundscape.md`, `docs/design/30-accessibility.md`).
// Evaluates environmental fields independently of user audio gain trims / mute state.
import { clamp01, clampFinite } from './dsp.ts';
import type { SoundscapeParams } from './params.ts';

/** Per-kind minimum hysteresis cooldown between re-triggers (ms). */
export const SOUNDSCAPE_CUE_COOLDOWN_MS = 2_500;

export type SoundscapeCueKind =
  | 'rim-shear'
  | 'high-altitude-air'
  | 'cave-reverb'
  | 'cave-drips'
  | 'shadow-hush'
  | 'water-rush'
  | 'waterfall-roar'
  | 'biome-chorus'
  | 'cliff-echo'
  | 'craft-slipstream'
  | 'builders-hall';

export type SoundscapeCueDirection = 'left' | 'center' | 'right';

export interface SoundscapeCueEvent {
  readonly kind: SoundscapeCueKind;
  readonly label: string;
  readonly direction: SoundscapeCueDirection;
  readonly pan: number;
  readonly intensity: number;
  readonly tsMs: number;
}

export interface SoundscapeCueTracker {
  readonly active: Record<SoundscapeCueKind, boolean>;
  readonly lastEmittedMs: Record<SoundscapeCueKind, number>;
}

interface CueRule {
  readonly kind: SoundscapeCueKind;
  readonly label: string;
  readonly enterThreshold: number;
  readonly exitThreshold: number;
  readonly airRequired: boolean;
  /** True when sound conducts directly through water while submerged even without air. */
  readonly underwaterConduction?: boolean;
  readonly maxSubmerged: number;
  readonly measure: (p: Readonly<SoundscapeParams>) => number;
  readonly pan: (p: Readonly<SoundscapeParams>) => number;
}

function finite01(v: number): number {
  return clampFinite(v, 0, 1, 0);
}

const CUE_RULES: readonly CueRule[] = [
  {
    kind: 'rim-shear',
    label: 'Rim-wall shear',
    enterThreshold: 0.3,
    exitThreshold: 0.16,
    airRequired: true,
    maxSubmerged: 0.95,
    measure: (p) => finite01(p.rimProximity),
    pan: (p) => clampFinite(p.rimPan, -1, 1, 0),
  },
  {
    kind: 'high-altitude-air',
    label: 'Thin high-altitude air',
    enterThreshold: 0.35,
    exitThreshold: 0.2,
    airRequired: true,
    maxSubmerged: 0.5,
    measure: (p) => finite01(p.highAltitude),
    pan: () => 0,
  },
  {
    kind: 'cave-reverb',
    label: 'Cave resonance',
    enterThreshold: 0.35,
    exitThreshold: 0.2,
    airRequired: true,
    maxSubmerged: 0.85,
    measure: (p) => finite01(p.enclosure),
    pan: () => 0,
  },
  {
    kind: 'cave-drips',
    label: 'Water drips echoing',
    enterThreshold: 0.25,
    exitThreshold: 0.12,
    airRequired: true,
    maxSubmerged: 0.49,
    measure: (p) => {
      const enc = finite01(p.enclosure);
      const drip = finite01(p.dripActivity);
      return enc > 0.25 && drip > 0.05 ? clamp01(0.7 * drip + 0.3 * enc) : 0;
    },
    pan: () => 0,
  },
  {
    kind: 'shadow-hush',
    label: 'Shadow-edge stillness',
    enterThreshold: 0.45,
    exitThreshold: 0.25,
    airRequired: true,
    maxSubmerged: 0.85,
    measure: (p) => clamp01(1 - clampFinite(p.daylight, 0, 1, 1)),
    pan: () => 0,
  },
  {
    kind: 'water-rush',
    label: 'Rushing water',
    enterThreshold: 0.35,
    exitThreshold: 0.18,
    airRequired: true,
    underwaterConduction: true,
    maxSubmerged: 1,
    measure: (p) => finite01(p.waterProximity),
    pan: (p) => clampFinite(p.waterPan, -1, 1, 0),
  },
  {
    kind: 'waterfall-roar',
    label: 'Waterfall cascading',
    enterThreshold: 0.28,
    exitThreshold: 0.14,
    airRequired: true,
    maxSubmerged: 0.9,
    measure: (p) => finite01(p.waterfallProximity),
    pan: (p) => clampFinite(p.waterfallPan, -1, 1, 0),
  },
  {
    kind: 'biome-chorus',
    label: 'Living canopy & chorus',
    enterThreshold: 0.35,
    exitThreshold: 0.18,
    airRequired: true,
    maxSubmerged: 0.25,
    measure: (p) =>
      Math.max(finite01(p.biomeChorus), finite01(p.foliageRustle) * 0.85) *
      (1 - Math.max(finite01(p.enclosure), finite01(p.hallResonance)) * 0.7),
    pan: () => 0,
  },
  {
    kind: 'cliff-echo',
    label: 'Canyon echo',
    enterThreshold: 0.38,
    exitThreshold: 0.2,
    airRequired: true,
    maxSubmerged: 0.85,
    measure: (p) =>
      finite01(p.cliffEcho) * (1 - Math.max(finite01(p.enclosure), finite01(p.hallResonance))),
    pan: () => 0,
  },
  {
    kind: 'craft-slipstream',
    label: 'High-speed slipstream',
    enterThreshold: 0.35,
    exitThreshold: 0.18,
    airRequired: true,
    maxSubmerged: 0.25,
    measure: (p) => finite01(p.craftAirspeed),
    pan: () => 0,
  },
  {
    kind: 'builders-hall',
    label: "Builders' hall resonance",
    enterThreshold: 0.35,
    exitThreshold: 0.2,
    airRequired: true,
    maxSubmerged: 0.85,
    measure: (p) => finite01(p.hallResonance),
    pan: () => 0,
  },
];

/** Allocates hysteresis and cooldown state for `evaluateSoundscapeCues`. */
export function createSoundscapeCueTracker(): SoundscapeCueTracker {
  return {
    active: {
      'rim-shear': false,
      'high-altitude-air': false,
      'cave-reverb': false,
      'cave-drips': false,
      'shadow-hush': false,
      'water-rush': false,
      'waterfall-roar': false,
      'biome-chorus': false,
      'cliff-echo': false,
      'craft-slipstream': false,
      'builders-hall': false,
    },
    lastEmittedMs: {
      'rim-shear': Number.NEGATIVE_INFINITY,
      'high-altitude-air': Number.NEGATIVE_INFINITY,
      'cave-reverb': Number.NEGATIVE_INFINITY,
      'cave-drips': Number.NEGATIVE_INFINITY,
      'shadow-hush': Number.NEGATIVE_INFINITY,
      'water-rush': Number.NEGATIVE_INFINITY,
      'waterfall-roar': Number.NEGATIVE_INFINITY,
      'biome-chorus': Number.NEGATIVE_INFINITY,
      'cliff-echo': Number.NEGATIVE_INFINITY,
      'craft-slipstream': Number.NEGATIVE_INFINITY,
      'builders-hall': Number.NEGATIVE_INFINITY,
    },
  };
}

/** Maps a stereo pan in `[-1, 1]` to discrete accessible direction labels. */
export function cueDirectionFromPan(pan: number): SoundscapeCueDirection {
  const safe = clampFinite(pan, -1, 1, 0);
  if (safe <= -0.2) return 'left';
  if (safe >= 0.2) return 'right';
  return 'center';
}

/**
 * Evaluates active environmental cue transitions using per-kind hysteresis thresholds and a
 * `>= 2.5 s` cooldown so threshold jitter cannot chatter captions.
 */
export function evaluateSoundscapeCues(
  tracker: SoundscapeCueTracker,
  params: Readonly<SoundscapeParams>,
  nowMs: number,
): SoundscapeCueEvent[] {
  if (
    !tracker ||
    typeof tracker !== 'object' ||
    Array.isArray(tracker) ||
    !tracker.active ||
    !tracker.lastEmittedMs ||
    !params ||
    typeof params !== 'object' ||
    Array.isArray(params)
  ) {
    return [];
  }
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const hasAir =
    Number.isFinite(params.airDensity) &&
    params.airDensity > 0 &&
    Number.isFinite(params.airThicknessM) &&
    params.airThicknessM > 0;
  const sub = clampFinite(params.submerged, 0, 1, 0);

  const events: SoundscapeCueEvent[] = [];
  for (const rule of CUE_RULES) {
    const hasMedium =
      !rule.airRequired || hasAir || (Boolean(rule.underwaterConduction) && sub > 0.05);
    const eligible = hasMedium && sub <= rule.maxSubmerged;
    const intensity = eligible ? rule.measure(params) : 0;
    const wasActive = tracker.active[rule.kind];

    if (wasActive) {
      if (intensity < rule.exitThreshold) {
        tracker.active[rule.kind] = false;
      }
      continue;
    }

    if (intensity >= rule.enterThreshold) {
      const last = tracker.lastEmittedMs[rule.kind];
      if (
        !Number.isFinite(last) ||
        safeNow < last ||
        safeNow - last >= SOUNDSCAPE_CUE_COOLDOWN_MS
      ) {
        tracker.active[rule.kind] = true;
        tracker.lastEmittedMs[rule.kind] = safeNow;
        const pan = rule.pan(params);
        events.push({
          kind: rule.kind,
          label: rule.label,
          direction: cueDirectionFromPan(pan),
          pan,
          intensity,
          tsMs: safeNow,
        });
      }
    }
  }
  return events;
}
