// Hysteresis-debounced directional accessibility caption cue tracker for M6 system-space
// acoustics (`docs/tasks/audio-system-space.md`, `30-accessibility.md`).
// Evaluates spatial and vacuum accessibility cues independently of `masterGain`.
import { cueDirectionFromPan, type SoundscapeCueDirection } from '../soundscape/cues.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';
import type { SystemSpaceAudioEventKind, SystemSpaceAudioParams } from './types.ts';

/** DOM CustomEvent name dispatched when `?flags=system-space` emits a caption cue. */
export const AUDIO_SYSTEM_SPACE_CUE_EVENT = 'arcward:audio-system-space-cue';

/** Minimum per-kind caption cooldown in milliseconds to prevent threshold chatter. */
export const SYSTEM_SPACE_CUE_COOLDOWN_MS = 3_000;

export type SystemSpaceCueKind =
  | 'cabin-pressurized'
  | 'rim-launch'
  | 'vacuum-silence'
  | 'plasma-entry'
  | 'gate-jump'
  | 'dock-seal';

/** Compatible with `packages/ui/src/panels/audio-captions` `AudioCaptionCue`. */
export interface SystemSpaceCueEvent {
  readonly kind: SystemSpaceCueKind;
  readonly label: string;
  readonly direction: SoundscapeCueDirection;
  readonly pan: number;
  readonly intensity: number;
  readonly tsMs: number;
}

export interface SystemSpaceCueTracker {
  readonly active: Record<SystemSpaceCueKind, boolean>;
  readonly lastEmittedMs: Record<SystemSpaceCueKind, number>;
}

const EVENT_LABELS: Readonly<Record<SystemSpaceAudioEventKind, string>> = {
  'rim-launch': 'Magnetic rim-port launch thrust surging',
  'plasma-entry': 'Atmospheric entry plasma roaring',
  'gate-jump': 'Builders’ Gate harmonic jump resonating',
  'dock-seal': 'Rim port airlock docking sealed',
};

interface SystemSpaceCueRule {
  readonly kind: Extract<
    SystemSpaceCueKind,
    'cabin-pressurized' | 'rim-launch' | 'vacuum-silence' | 'plasma-entry'
  >;
  readonly label: string;
  readonly enterThreshold: number;
  readonly exitThreshold: number;
  readonly measure: (p: Readonly<SystemSpaceAudioParams>) => number;
  readonly pan: (p: Readonly<SystemSpaceAudioParams>) => number;
}

const CONTINUOUS_RULES: readonly SystemSpaceCueRule[] = [
  {
    kind: 'cabin-pressurized',
    label: 'Pressurized cabin air humming',
    enterThreshold: 0.35,
    exitThreshold: 0.12,
    measure: (p) => (p.active && p.cabinPressurized ? clamp01(p.cabinLevel) : 0),
    pan: () => 0,
  },
  {
    kind: 'rim-launch',
    label: 'Magnetic rim-port launch thrust surging',
    enterThreshold: 0.25,
    exitThreshold: 0.08,
    measure: (p) =>
      p.active && p.phase === 'launching' && (p.cabinPressurized || p.airDensity > 0.001)
        ? Math.max(0.4, clamp01(p.launchDrive))
        : 0,
    pan: (p) => clampFinite(p.dockPan, -1, 1, 0),
  },
  {
    kind: 'vacuum-silence',
    label: 'Vacuum outside cabin — exterior silent',
    enterThreshold: 0.5,
    exitThreshold: 0.1,
    measure: (p) =>
      p.active && p.phase === 'orbital' && !p.cabinPressurized && p.airDensity <= 0.001 ? 1 : 0,
    pan: () => 0,
  },
  {
    kind: 'plasma-entry',
    label: 'Atmospheric entry plasma roaring',
    enterThreshold: 0.24,
    exitThreshold: 0.08,
    measure: (p) =>
      p.active && p.airDensity > 0.001
        ? clamp01(p.returnPlasma) * clamp01((p.airDensity - 0.001) / 0.32)
        : 0,
    pan: (p) => clampFinite(p.dockPan, -1, 1, 0),
  },
];

export function createSystemSpaceCueTracker(): SystemSpaceCueTracker {
  return {
    active: {
      'cabin-pressurized': false,
      'rim-launch': false,
      'vacuum-silence': false,
      'plasma-entry': false,
      'gate-jump': false,
      'dock-seal': false,
    },
    lastEmittedMs: {
      'cabin-pressurized': -Infinity,
      'rim-launch': -Infinity,
      'vacuum-silence': -Infinity,
      'plasma-entry': -Infinity,
      'gate-jump': -Infinity,
      'dock-seal': -Infinity,
    },
  };
}

/** Returns true if `kind` is a valid discrete `SystemSpaceAudioEventKind`. */
export function isSystemSpaceEventKind(kind: unknown): kind is SystemSpaceAudioEventKind {
  return typeof kind === 'string' && Object.hasOwn(EVENT_LABELS, kind);
}

/** Formats a discrete one-shot accessibility caption event for Builders' Gate / launch / docking. */
export function formatSystemSpaceEventCue(
  kind: SystemSpaceAudioEventKind,
  pan = 0,
  intensity = 0.85,
  tsMs = 0,
): SystemSpaceCueEvent {
  const safeKind: SystemSpaceAudioEventKind = isSystemSpaceEventKind(kind) ? kind : 'dock-seal';
  const safePan = clampFinite(pan, -1, 1, 0);
  const safeIntensity = clamp01(clampFinite(intensity, 0, 1, 0.85));
  return {
    kind: safeKind,
    label: EVENT_LABELS[safeKind],
    direction: cueDirectionFromPan(safePan),
    pan: safePan,
    intensity: safeIntensity,
    tsMs: Number.isFinite(tsMs) ? tsMs : 0,
  };
}

/**
 * Evaluates hysteresis-debounced continuous accessibility cues into `out`.
 * Independent of `masterGain` so muted players still receive spatial & vacuum captions.
 */
export function evaluateSystemSpaceCues(
  tracker: SystemSpaceCueTracker,
  params: Readonly<SystemSpaceAudioParams>,
  nowMs: number,
  out: SystemSpaceCueEvent[] = [],
): SystemSpaceCueEvent[] {
  out.length = 0;
  const ts = Number.isFinite(nowMs) ? nowMs : 0;

  for (let i = 0; i < CONTINUOUS_RULES.length; i++) {
    const rule = CONTINUOUS_RULES[i];
    if (!rule) continue;
    const strength = rule.measure(params);
    const wasActive = tracker.active[rule.kind];

    if (wasActive) {
      if (strength < rule.exitThreshold) {
        tracker.active[rule.kind] = false;
      }
      continue;
    }

    if (strength >= rule.enterThreshold) {
      tracker.active[rule.kind] = true;
      const last = tracker.lastEmittedMs[rule.kind];
      if (ts < last || ts - last >= SYSTEM_SPACE_CUE_COOLDOWN_MS) {
        tracker.lastEmittedMs[rule.kind] = ts;
        const pan = clampFinite(rule.pan(params), -1, 1, 0);
        out.push({
          kind: rule.kind,
          label: rule.label,
          direction: cueDirectionFromPan(pan),
          pan,
          intensity: clamp01(strength),
          tsMs: ts,
        });
      }
    }
  }

  return out;
}
