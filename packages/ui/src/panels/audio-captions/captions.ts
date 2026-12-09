// Pure directional sound caption queue and WCAG-friendly formatting helpers
// (`docs/tasks/audio-soundscape.md`, `docs/design/30-accessibility.md`).

/** DOM CustomEvent dispatched on `document` when `?flags=audio-soundscape` emits a cue. */
export const AUDIO_SOUNDSCAPE_CUE_EVENT = 'arcward:audio-soundscape-cue';

/** Storage key remembering the user's caption visibility toggle (`'on'` | `'off'`). */
export const AUDIO_CAPTIONS_STORAGE_KEY = 'arcward.ui.audioCaptions';

/** Auto-fade lifetime (ms) for each displayed sound caption pill. */
export const CAPTION_TTL_MS = 3_500;

/** Maximum simultaneous caption lines keeping the HUD clean (`00-vision.md`). */
export const MAX_CAPTIONS = 2;

export type AudioCaptionDirection = 'left' | 'center' | 'right';

export interface AudioCaptionCue {
  readonly kind: string;
  readonly label: string;
  readonly direction: AudioCaptionDirection;
  readonly pan?: number;
  readonly intensity?: number;
  readonly tsMs?: number;
}

export interface DirectionDisplay {
  readonly chevron: string;
  readonly tag: string;
  readonly aria: string;
}

export interface CaptionSlot {
  readonly kind: string;
  readonly label: string;
  readonly direction: AudioCaptionDirection;
  readonly chevron: string;
  readonly tag: string;
  readonly ariaText: string;
  readonly expiresAtMs: number;
}

const DIRECTION_TABLE: Readonly<Record<AudioCaptionDirection, DirectionDisplay>> = {
  left: { chevron: '‹', tag: 'LEFT', aria: 'from the left' },
  center: { chevron: '•', tag: 'AHEAD', aria: 'ahead or ambient' },
  right: { chevron: '›', tag: 'RIGHT', aria: 'from the right' },
};

/** Normalizes arbitrary strings into a supported `AudioCaptionDirection`. */
export function normalizeDirection(dir: string | undefined): AudioCaptionDirection {
  if (dir === 'left' || dir === 'right' || dir === 'center') return dir;
  return 'center';
}

/** Maps direction to chevron glyph, short tag, and accessible description. */
export function directionIndicator(direction: AudioCaptionDirection): DirectionDisplay {
  return DIRECTION_TABLE[normalizeDirection(direction)];
}

/** Inserts or updates a cue in newest-first order capped cleanly at `MAX_CAPTIONS` (`2`). */
export function upsertCaption(
  current: readonly CaptionSlot[],
  cue: AudioCaptionCue,
  nowMs: number,
): CaptionSlot[] {
  const safeCurrent = Array.isArray(current) ? current : [];
  if (!cue || typeof cue !== 'object') return pruneCaptions(safeCurrent, nowMs);
  const kind = typeof cue.kind === 'string' ? cue.kind.trim() : '';
  const label = typeof cue.label === 'string' ? cue.label.trim() : '';
  if (!kind || !label) return pruneCaptions(safeCurrent, nowMs);

  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const dir = normalizeDirection(cue.direction);
  const display = directionIndicator(dir);
  const next: CaptionSlot = {
    kind,
    label,
    direction: dir,
    chevron: display.chevron,
    tag: display.tag,
    ariaText: `${label} (${display.aria})`,
    expiresAtMs: safeNow + CAPTION_TTL_MS,
  };

  const filtered = pruneCaptions(safeCurrent, safeNow).filter((s) => s.kind !== kind);
  return [next, ...filtered].slice(0, MAX_CAPTIONS);
}

/** Drops any caption slot whose `expiresAtMs <= nowMs`. */
export function pruneCaptions(current: readonly CaptionSlot[], nowMs: number): CaptionSlot[] {
  if (!Array.isArray(current)) return [];
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  return current.filter(
    (s) =>
      s != null &&
      typeof s === 'object' &&
      Number.isFinite(s.expiresAtMs) &&
      s.expiresAtMs > safeNow,
  );
}
