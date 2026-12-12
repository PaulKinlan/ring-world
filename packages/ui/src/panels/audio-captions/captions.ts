// Pure directional sound caption queue and WCAG-friendly formatting helpers
// (`docs/tasks/audio-soundscape.md`, `docs/design/30-accessibility.md`).

/** DOM CustomEvent dispatched on `document` when `?flags=audio-soundscape` emits a cue. */
export const AUDIO_SOUNDSCAPE_CUE_EVENT = 'arcward:audio-soundscape-cue';

/** Storage key remembering the user's caption visibility toggle (`'on'` | `'off'`). */
export const AUDIO_CAPTIONS_STORAGE_KEY = 'arcward.ui.audioCaptions';

/** DOM CustomEvent dispatched on `document` when caption visibility toggles (`{ detail: { enabled } }`). */
export const AUDIO_CAPTIONS_CHANGE_EVENT = 'arcward:audio-captions-change';

/** Storage key remembering the user's HUD audio mute toggle (`'muted'` | `'on'`). */
export const AUDIO_MUTE_STORAGE_KEY = 'arcward.audio.muted.v1';

/** DOM CustomEvent dispatched on `document` when HUD mute state toggles (`{ detail: { muted } }`). */
export const AUDIO_MUTE_CHANGE_EVENT = 'arcward:audio-mute-change';

/** DOM CustomEvent dispatched on `document` when `audio-soundscape` activates or tears down. */
export const AUDIO_SOUNDSCAPE_STATE_EVENT = 'arcward:audio-soundscape-state';

/** `document.documentElement` attribute marking an active `audio-soundscape` runtime. */
export const AUDIO_SOUNDSCAPE_ACTIVE_ATTR = 'data-arcward-audio-soundscape';

/** `document.documentElement` attribute suppressing resting audio-captions bar on bare `/` (`'off'`). */
export const AUDIO_SOUNDSCAPE_CONTROLS_ATTR = 'data-arcward-audio-controls';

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
export const MAX_CAPTION_KIND_LEN = 48;
export const MAX_CAPTION_LABEL_LEN = 160;
export const MAX_TRACKED_RELAY_STATIONS = 128;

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

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sanitizeCaptionText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += ' ';
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out.trim();
}

/** Inserts or updates a cue in newest-first order capped cleanly at `MAX_CAPTIONS` (`2`). */
export function upsertCaption(
  current: readonly CaptionSlot[],
  cue: AudioCaptionCue,
  nowMs: number,
): CaptionSlot[] {
  const safeCurrent = Array.isArray(current) ? current : [];
  if (!cue || typeof cue !== 'object' || Array.isArray(cue)) {
    return pruneCaptions(safeCurrent, nowMs);
  }
  const cueObj = cue as unknown as Record<string, unknown>;
  const kind = sanitizeCaptionText(ownProp(cueObj, 'kind'), MAX_CAPTION_KIND_LEN);
  const label = sanitizeCaptionText(ownProp(cueObj, 'label'), MAX_CAPTION_LABEL_LEN);
  if (!kind || !label) return pruneCaptions(safeCurrent, nowMs);

  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const rawDir = ownProp(cueObj, 'direction');
  const dir = normalizeDirection(typeof rawDir === 'string' ? rawDir : undefined);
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
    (s) => Boolean(s) && Number.isFinite(s.expiresAtMs) && s.expiresAtMs > safeNow,
  );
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
  if (prev !== undefined && safeNow >= prev && safeNow - prev < CAPTION_TRANSITION_COOLDOWN_MS) {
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
  if (!tracker) return null;
  const d =
    detail && typeof detail === 'object' && !Array.isArray(detail)
      ? (detail as Record<string, unknown>)
      : null;

  if (eventType === CAPTION_BUILDING_ENCLOSURE_EVENT) {
    if (!d) return null;
    const rawEnc = ownProp(d, 'enclosure');
    const enclosure = typeof rawEnc === 'number' && Number.isFinite(rawEnc) ? rawEnc : 0;
    const rawWarmth = ownProp(d, 'hearthWarmth');
    const warmth = typeof rawWarmth === 'number' && Number.isFinite(rawWarmth) ? rawWarmth : 0;
    const rawHearthLit = ownProp(d, 'hearthLit');
    const hearthLit =
      typeof rawHearthLit === 'boolean' ? rawHearthLit : enclosure > 0.25 && warmth > 0.05;
    const pressurized = ownProp(d, 'pressurized') === true;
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
    const rawActive = d ? ownProp(d, 'active') : undefined;
    const active = typeof rawActive === 'boolean' ? rawActive : true;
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
    const rawStage = ownProp(d, 'stage');
    const stage = typeof rawStage === 'string' ? rawStage : 'online';
    if (stage !== 'online') return null;
    const cleanId = sanitizeCaptionText(ownProp(d, 'stationId'), 64);
    const stationId = cleanId.length > 0 ? cleanId : '__default__';
    if (tracker.lastRelayStations.has(stationId)) return null;
    if (tracker.lastRelayStations.size >= MAX_TRACKED_RELAY_STATIONS) {
      const oldest = tracker.lastRelayStations.values().next().value;
      if (oldest !== undefined) tracker.lastRelayStations.delete(oldest);
    }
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
    const rawAero = ownProp(d, 'aeroAuthority');
    const aero = typeof rawAero === 'number' && Number.isFinite(rawAero) ? rawAero : 1;
    const rawRcs = ownProp(d, 'rcsAuthority');
    const rcs = typeof rawRcs === 'number' && Number.isFinite(rawRcs) ? rawRcs : 0;
    const orbitalReady = ownProp(d, 'orbitalHandoffReady') === true;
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
