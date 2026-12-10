// Pure directional sound caption queue and WCAG-friendly formatting helpers
// (`docs/tasks/audio-soundscape.md`, `docs/design/30-accessibility.md`).

/** DOM CustomEvent dispatched on `document` when `?flags=audio-soundscape` emits a cue. */
export const AUDIO_SOUNDSCAPE_CUE_EVENT = 'arcward:audio-soundscape-cue';

/** Storage key remembering the user's caption visibility toggle (`'on'` | `'off'`). */
export const AUDIO_CAPTIONS_STORAGE_KEY = 'arcward.ui.audioCaptions';

/** Storage key remembering the user's HUD audio mute toggle (`'muted'` | `'on'`). */
export const AUDIO_MUTE_STORAGE_KEY = 'arcward.audio.muted.v1';

/** DOM CustomEvent dispatched on `document` when HUD mute state toggles (`{ detail: { muted } }`). */
export const AUDIO_MUTE_CHANGE_EVENT = 'arcward:audio-mute-change';

/** DOM CustomEvent dispatched on `document` when `audio-soundscape` activates or tears down. */
export const AUDIO_SOUNDSCAPE_STATE_EVENT = 'arcward:audio-soundscape-state';

/** `document.documentElement` attribute marking an active `audio-soundscape` runtime. */
export const AUDIO_SOUNDSCAPE_ACTIVE_ATTR = 'data-arcward-audio-soundscape';

/** Reads persisted procedural-audio mute preference safely (`false` by default). */
export function readStoredAudioMuted(storage?: Pick<Storage, 'getItem'> | null): boolean {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.getItem !== 'function') return false;
  try {
    const raw = target.getItem(AUDIO_MUTE_STORAGE_KEY);
    return raw === 'muted' || raw === 'true' || raw === '1';
  } catch {
    return false;
  }
}

/** Persists procedural-audio mute preference safely (`'muted'` | `'on'`). */
export function writeStoredAudioMuted(
  muted: boolean,
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.setItem !== 'function') return false;
  try {
    target.setItem(AUDIO_MUTE_STORAGE_KEY, muted ? 'muted' : 'on');
    return true;
  } catch {
    return false;
  }
}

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
  const kind = typeof cue.kind === 'string' ? cue.kind.trim() : '';
  const label = typeof cue.label === 'string' ? cue.label.trim() : '';
  if (!kind || !label) return pruneCaptions(current, nowMs);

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

  const filtered = pruneCaptions(current, safeNow).filter((s) => s.kind !== kind);
  return [next, ...filtered].slice(0, MAX_CAPTIONS);
}

/** Drops any caption slot whose `expiresAtMs <= nowMs`. */
export function pruneCaptions(current: readonly CaptionSlot[], nowMs: number): CaptionSlot[] {
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  return current.filter((s) => s.expiresAtMs > safeNow);
}

/** Cross-feature DOM event names bridged into WCAG audio captions (M4/M5/M6). */
export const CAPTION_BUILDING_ENCLOSURE_EVENT = 'arcward:building-enclosure';
export const CAPTION_GEAR_BEACON_EVENT = 'arcward:gear-beacon-deployed';
export const CAPTION_TRANSIT_RELAY_EVENT = 'arcward:transit-relay-repaired';
export const CAPTION_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';

/** Minimum cooldown (ms) per transition kind so cross-feature captions never spam. */
export const CAPTION_TRANSITION_COOLDOWN_MS = 6_000;

export interface CrossFeatureCaptionTracker {
  inShelter: boolean;
  beaconActive: boolean;
  inOrbitalVacuum: boolean;
  readonly lastRelayStations: Set<string>;
  readonly lastEmittedMs: Map<string, number>;
}

/** Creates a fresh transition-only state tracker for M4/M5/M6 cross-feature captions. */
export function createCrossFeatureCaptionTracker(): CrossFeatureCaptionTracker {
  return {
    inShelter: false,
    beaconActive: false,
    inOrbitalVacuum: false,
    lastRelayStations: new Set(),
    lastEmittedMs: new Map(),
  };
}

/** Clears transition history cleanly on ring change or panel teardown. */
export function resetCrossFeatureCaptionTracker(tracker: CrossFeatureCaptionTracker): void {
  tracker.inShelter = false;
  tracker.beaconActive = false;
  tracker.inOrbitalVacuum = false;
  tracker.lastRelayStations.clear();
  tracker.lastEmittedMs.clear();
}

function canEmitKind(tracker: CrossFeatureCaptionTracker, kind: string, nowMs: number): boolean {
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const prev = tracker.lastEmittedMs.get(kind);
  if (prev !== undefined && safeNow - prev < CAPTION_TRANSITION_COOLDOWN_MS) {
    return false;
  }
  tracker.lastEmittedMs.set(kind, safeNow);
  return true;
}

/**
 * Evaluates a passive M4/M5/M6 DOM CustomEvent into a transition-only, rate-limited
 * `AudioCaptionCue` (or `null` if no acoustic state transition occurred or still in cooldown).
 */
export function evaluateCrossFeatureCaption(
  tracker: CrossFeatureCaptionTracker,
  eventType: string,
  detail: unknown,
  nowMs: number,
): AudioCaptionCue | null {
  const d =
    detail && typeof detail === 'object' && !Array.isArray(detail)
      ? (detail as Record<string, unknown>)
      : null;

  if (eventType === CAPTION_BUILDING_ENCLOSURE_EVENT) {
    if (!d) return null;
    const enclosure =
      typeof d.enclosure === 'number' && Number.isFinite(d.enclosure) ? d.enclosure : 0;
    const warmth =
      typeof d.hearthWarmth === 'number' && Number.isFinite(d.hearthWarmth) ? d.hearthWarmth : 0;
    const hearthLit =
      typeof d.hearthLit === 'boolean' ? d.hearthLit : enclosure > 0.25 && warmth > 0.05;
    const pressurized = d.pressurized === true;
    const nowSheltered = enclosure > 0.25 && (hearthLit || pressurized);
    if (!nowSheltered) {
      if (enclosure <= 0.12) tracker.inShelter = false;
      return null;
    }
    if (tracker.inShelter) return null;
    tracker.inShelter = true;
    if (!canEmitKind(tracker, 'shelter-hearth', nowMs)) return null;
    return {
      kind: 'shelter-hearth',
      label: hearthLit
        ? 'Shelter hearth crackling — exterior wind muffled'
        : 'Pressurized shelter dome sealed',
      direction: 'center',
      tsMs: nowMs,
    };
  }

  if (eventType === CAPTION_GEAR_BEACON_EVENT) {
    const active = d && typeof d.active === 'boolean' ? d.active : true;
    if (!active) {
      tracker.beaconActive = false;
      return null;
    }
    if (tracker.beaconActive) return null;
    tracker.beaconActive = true;
    if (!canEmitKind(tracker, 'shelter-beacon', nowMs)) return null;
    return {
      kind: 'shelter-beacon',
      label: 'Shelter beacon pulsing',
      direction: 'center',
      tsMs: nowMs,
    };
  }

  if (eventType === CAPTION_TRANSIT_RELAY_EVENT) {
    if (!d) return null;
    const stage = typeof d.stage === 'string' ? d.stage : 'online';
    if (stage !== 'online') return null;
    const stationId =
      typeof d.stationId === 'string' && d.stationId.trim().length > 0
        ? d.stationId.trim()
        : '__default__';
    if (tracker.lastRelayStations.has(stationId)) return null;
    tracker.lastRelayStations.add(stationId);
    if (!canEmitKind(tracker, 'transit-relay', nowMs)) return null;
    return {
      kind: 'transit-relay',
      label: 'Transit relay chime online',
      direction: 'center',
      tsMs: nowMs,
    };
  }

  if (eventType === CAPTION_CRAFT_ENVELOPE_EVENT) {
    if (!d) return null;
    const aero =
      typeof d.aeroAuthority === 'number' && Number.isFinite(d.aeroAuthority) ? d.aeroAuthority : 1;
    const rcs =
      typeof d.rcsAuthority === 'number' && Number.isFinite(d.rcsAuthority) ? d.rcsAuthority : 0;
    const orbitalReady = d.orbitalHandoffReady === true;
    const nowVacuum = orbitalReady || (aero <= 0.05 && rcs >= 0.85);
    if (!nowVacuum) {
      if (aero >= 0.25 && !orbitalReady) tracker.inOrbitalVacuum = false;
      return null;
    }
    if (tracker.inOrbitalVacuum) return null;
    tracker.inOrbitalVacuum = true;
    if (!canEmitKind(tracker, 'orbital-vacuum', nowMs)) return null;
    return {
      kind: 'orbital-vacuum',
      label: 'Vacuum boundary reached — exterior silent',
      direction: 'center',
      tsMs: nowMs,
    };
  }

  return null;
}
