// Pure hysteresis-debounced directional accessibility caption cue tracker for wildlife calls
// (`docs/tasks/audio-fauna.md`, `docs/design/30-accessibility.md`).
// Evaluates environmental wildlife cues independently of user `faunaGain` mute/trim settings.
import { cueDirectionFromPan, type SoundscapeCueDirection } from '../soundscape/cues.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';
import type { FaunaAudioParams } from './types.ts';

/** DOM CustomEvent name dispatched when `?flags=fauna` emits a wildlife caption cue. */
export const AUDIO_FAUNA_CUE_EVENT = 'arcward:audio-fauna-cue';

/** Minimum per-kind caption cooldown in milliseconds to prevent threshold chatter. */
export const FAUNA_CUE_COOLDOWN_MS = 3_000;

export type FaunaCueKind =
  | 'dawn-chorus'
  | 'bird-chorus'
  | 'insect-choir'
  | 'glider-cry'
  | 'herd-nearby';

/** Compatible with `packages/ui/src/panels/audio-captions` `AudioCaptionCue`. */
export interface FaunaCueEvent {
  readonly kind: FaunaCueKind;
  readonly label: string;
  readonly direction: SoundscapeCueDirection;
  readonly pan: number;
  readonly intensity: number;
  readonly tsMs: number;
}

export interface FaunaCueTracker {
  readonly active: Record<FaunaCueKind, boolean>;
  readonly lastEmittedMs: Record<FaunaCueKind, number>;
}

interface FaunaCueRule {
  readonly kind: FaunaCueKind;
  readonly label: string;
  readonly enterThreshold: number;
  readonly exitThreshold: number;
  readonly measure: (p: Readonly<FaunaAudioParams>) => number;
  readonly pan: (p: Readonly<FaunaAudioParams>) => number;
}

const FAUNA_CUE_RULES: readonly FaunaCueRule[] = [
  {
    kind: 'dawn-chorus',
    label: 'Dawn chorus singing',
    enterThreshold: 0.45,
    exitThreshold: 0.22,
    measure: (p) =>
      clamp01(
        clamp01(p.dawnDuskFactor) * Math.max(clamp01(p.birdActivity), clamp01(p.faunaDensity)),
      ),
    pan: () => 0,
  },
  {
    kind: 'bird-chorus',
    label: 'Birdsong in canopy',
    enterThreshold: 0.42,
    exitThreshold: 0.2,
    measure: (p) => clamp01(p.birdActivity) * (1 - 0.5 * clamp01(p.dawnDuskFactor)),
    pan: () => 0,
  },
  {
    kind: 'insect-choir',
    label: 'Insects & cicadas humming',
    enterThreshold: 0.42,
    exitThreshold: 0.2,
    measure: (p) => clamp01(p.insectActivity),
    pan: () => 0,
  },
  {
    kind: 'glider-cry',
    label: 'Glider calling overhead',
    enterThreshold: 0.3,
    exitThreshold: 0.16,
    measure: (p) => clamp01(p.gliderActivity),
    pan: (p) => clampFinite(p.gliderPan, -1, 1, 0),
  },
  {
    kind: 'herd-nearby',
    label: 'Herd moving nearby',
    enterThreshold: 0.32,
    exitThreshold: 0.16,
    measure: (p) => clamp01(p.herdProximity),
    pan: (p) => clampFinite(p.herdPan, -1, 1, 0),
  },
];

/** Allocates tracking state for `evaluateFaunaCues`. */
export function createFaunaCueTracker(): FaunaCueTracker {
  return {
    active: {
      'dawn-chorus': false,
      'bird-chorus': false,
      'insect-choir': false,
      'glider-cry': false,
      'herd-nearby': false,
    },
    lastEmittedMs: {
      'dawn-chorus': Number.NEGATIVE_INFINITY,
      'bird-chorus': Number.NEGATIVE_INFINITY,
      'insect-choir': Number.NEGATIVE_INFINITY,
      'glider-cry': Number.NEGATIVE_INFINITY,
      'herd-nearby': Number.NEGATIVE_INFINITY,
    },
  };
}

/**
 * Evaluates active wildlife caption cue transitions with hysteresis and cooldown debouncing.
 * Reuses caller `out` array when supplied for zero per-frame allocations.
 */
export function evaluateFaunaCues(
  tracker: FaunaCueTracker,
  params: Readonly<FaunaAudioParams>,
  nowMs: number,
  out?: FaunaCueEvent[],
): FaunaCueEvent[] {
  const events = Array.isArray(out) ? out : [];
  events.length = 0;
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
    return events;
  }
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const hasAir =
    Number.isFinite(params.airDensity) &&
    params.airDensity > 0 &&
    Number.isFinite(params.airThicknessM) &&
    params.airThicknessM > 0;
  const sub = clampFinite(params.submerged, 0, 1, 0);
  const eligible = hasAir && sub < 0.9;

  for (const rule of FAUNA_CUE_RULES) {
    const intensity = eligible ? rule.measure(params) : 0;
    const wasActive = tracker.active[rule.kind];

    if (wasActive) {
      if (intensity < rule.exitThreshold) {
        tracker.active[rule.kind] = false;
      }
      continue;
    }

    if (intensity >= rule.enterThreshold) {
      const lastMs = tracker.lastEmittedMs[rule.kind];
      const elapsed = safeNow - lastMs;
      if (!Number.isFinite(lastMs) || elapsed < 0 || elapsed >= FAUNA_CUE_COOLDOWN_MS) {
        tracker.active[rule.kind] = true;
        tracker.lastEmittedMs[rule.kind] = safeNow;
        const pan = params.mono ? 0 : rule.pan(params);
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
