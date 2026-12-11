// MIDI note to echo stone tone (task web-midi-instruments, design 47). Pure.
// Every key on a keyboard lands on a tone of the ring's own scale, so anything played
// sounds right on that ring: keys between scale tones snap to the nearest one.

/** The part of the ring's music profile (`musicProfileFromRing`) that sets its scale. */
export interface StoneScale {
  /** The ring's tonic, Hz. */
  readonly rootHz: number;
  /** Scale tones in semitones above the tonic; may span more than an octave. */
  readonly intervals: readonly number[];
}

export interface StoneTone {
  /** Pitch, Hz. Always within `STONE_TONE_MIN_HZ`..`STONE_TONE_MAX_HZ`. */
  readonly hz: number;
  /** Semitones above the ring's tonic at middle C (negative below it). Always a scale tone. */
  readonly semitones: number;
  /** Which tone of the scale within its octave, 0 for the tonic. */
  readonly degree: number;
}

/** MIDI note that plays the ring's tonic: middle C. */
export const STONE_TONIC_NOTE = 60;
/** The lowest and highest pitch a stone sounds; notes beyond fold back by octaves. */
export const STONE_TONE_MIN_HZ = 80;
export const STONE_TONE_MAX_HZ = 2500;

const FALLBACK_ROOT_HZ = 165;

/** The scale's tones within one octave: sorted, unique, always with the tonic. */
export function scalePitchClasses(intervals: readonly number[] | null | undefined): number[] {
  const set = new Set<number>([0]);
  if (Array.isArray(intervals)) {
    for (const raw of intervals) {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
      const r = Math.round(raw);
      set.add(((r % 12) + 12) % 12);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * The stone tone for a MIDI note in a ring's scale. Middle C (60) plays the tonic an
 * octave above `rootHz` (the music's root sits low, 110 to 220 Hz; stones ring higher).
 * A key between two scale tones takes the nearer, the lower on a tie. Never throws:
 * a note that is not a number plays the tonic.
 */
export function noteToStoneTone(note: number, scale: StoneScale | null | undefined): StoneTone {
  const pcs = scalePitchClasses(scale?.intervals);
  const rootRaw = scale?.rootHz;
  const root =
    typeof rootRaw === 'number' && Number.isFinite(rootRaw) && rootRaw > 0
      ? rootRaw
      : FALLBACK_ROOT_HZ;
  const n = Number.isFinite(note) ? Math.min(127, Math.max(0, Math.round(note))) : STONE_TONIC_NOTE;
  const rel = n - STONE_TONIC_NOTE;
  let octave = Math.floor(rel / 12);
  const pc = rel - octave * 12;

  let degree = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pcs.length; i++) {
    const d = Math.abs((pcs[i] as number) - pc);
    if (d < best) {
      best = d;
      degree = i;
    }
  }
  // The tonic of the next octave may be nearer than any tone below (B in a scale ending on A).
  if (12 - pc < best) {
    degree = 0;
    octave++;
  }
  let semitones = octave * 12 + (pcs[degree] as number);
  let hz = root * 2 * 2 ** (semitones / 12);
  while (hz < STONE_TONE_MIN_HZ) {
    hz *= 2;
    semitones += 12;
  }
  while (hz > STONE_TONE_MAX_HZ) {
    hz /= 2;
    semitones -= 12;
  }
  return { hz, semitones, degree };
}
