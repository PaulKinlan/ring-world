// Deterministic 7-channel acoustic balance state, dB math, presets & private storage persistence
// for `?flags=ambient-mixer` (Refs #1844). Zero banned `Math.*`/`Date`/`**` (`@arcward/detmath` only).
import { clamp, dexp, dlog } from '@arcward/detmath';

export const AMBIENT_MIXER_FLAG = 'ambient-mixer';
export const AMBIENT_MIXER_EVENT = 'arcward:ambient-mixer';
export const AMBIENT_MIXER_TOGGLE_KEY = 'KeyA';
export const AMBIENT_MIXER_STORAGE_KEY = 'arcward.ambient-mixer.v1';

export const AMBIENT_MIN_DB = -48;
export const AMBIENT_MAX_DB = 6;
const LN10_OVER_20 = 0.11512925464970229;
const TWENTY_OVER_LN10 = 8.685889638065037;

export const AMBIENT_CHANNEL_IDS = [
  'master',
  'wind',
  'weather',
  'fauna',
  'craft',
  'echoStones',
  'chimes',
] as const;

export type AmbientChannelId = (typeof AMBIENT_CHANNEL_IDS)[number];

export interface AmbientChannelMeta {
  readonly id: AmbientChannelId;
  readonly label: string;
  readonly canSolo: boolean;
}

export const AMBIENT_CHANNEL_META: readonly AmbientChannelMeta[] = [
  { id: 'master', label: 'Master', canSolo: false },
  { id: 'wind', label: 'Wind', canSolo: true },
  { id: 'weather', label: 'Weather', canSolo: true },
  { id: 'fauna', label: 'Fauna', canSolo: true },
  { id: 'craft', label: 'Craft', canSolo: true },
  { id: 'echoStones', label: 'Echo Stones', canSolo: true },
  { id: 'chimes', label: 'Chimes', canSolo: true },
] as const;

export type AmbientPresetId =
  | 'ringworld-natural'
  | 'quiet-glider'
  | 'storm-immersion'
  | 'night-chorus';

export interface AmbientPreset {
  readonly id: AmbientPresetId;
  readonly label: string;
  readonly gainsDb: Readonly<Record<AmbientChannelId, number>>;
}

export const AMBIENT_MIXER_PRESETS: readonly AmbientPreset[] = [
  {
    id: 'ringworld-natural',
    label: 'Ringworld Natural',
    gainsDb: {
      master: 0,
      wind: 0,
      weather: 0,
      fauna: 0,
      craft: -2,
      echoStones: 0,
      chimes: 0,
    },
  },
  {
    id: 'quiet-glider',
    label: 'Quiet Glider',
    gainsDb: {
      master: -2,
      wind: 2,
      weather: -10,
      fauna: -6,
      craft: -4,
      echoStones: -6,
      chimes: -4,
    },
  },
  {
    id: 'storm-immersion',
    label: 'Storm Immersion',
    gainsDb: {
      master: 0,
      wind: 3,
      weather: 4,
      fauna: -12,
      craft: -8,
      echoStones: -4,
      chimes: 2,
    },
  },
  {
    id: 'night-chorus',
    label: 'Night Chorus',
    gainsDb: {
      master: 0,
      wind: -6,
      weather: -8,
      fauna: 4,
      craft: -10,
      echoStones: 3,
      chimes: 3,
    },
  },
] as const;

export interface AmbientChannelState {
  readonly gainDb: number;
  readonly muted: boolean;
  readonly solo: boolean;
}

export interface AmbientMixerState {
  readonly activePresetId: AmbientPresetId | null;
  readonly channels: Readonly<Record<AmbientChannelId, AmbientChannelState>>;
}

export interface AmbientMixerSnapshot {
  readonly state: AmbientMixerState;
  readonly anySolo: boolean;
  readonly masterMuted: boolean;
  readonly effectiveGains: Readonly<Record<AmbientChannelId, number>>;
  readonly effectiveDb: Readonly<Record<AmbientChannelId, number>>;
}

/** Clamps decibel slider values cleanly into `[-48, +6]` and normalizes `-0` to `+0`. */
export function clampAmbientDb(db: number, fallback = 0): number {
  if (typeof db !== 'number' || !Number.isFinite(db)) {
    return fallback === 0 ? 0 : fallback;
  }
  const c = Math.round(clamp(db, AMBIENT_MIN_DB, AMBIENT_MAX_DB));
  return c === 0 ? 0 : c;
}

/**
 * Deterministic dB-to-linear-amplitude conversion (`10^(db/20)` via `@arcward/detmath` `dexp`).
 * Values at or below `AMBIENT_MIN_DB` (`-48 dB`) treat as hard mute (`0`).
 */
export function dbToLinearGain(db: number): number {
  if (typeof db !== 'number' || !Number.isFinite(db)) return 0;
  if (db <= AMBIENT_MIN_DB) return 0;
  const clamped = clamp(db, AMBIENT_MIN_DB, AMBIENT_MAX_DB);
  const raw = dexp(clamped * LN10_OVER_20);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw;
}

/**
 * Converts linear gain `(0, 2]` back to rounded decibels via `@arcward/detmath` `dlog`.
 */
export function linearGainToDb(gain: number): number {
  if (typeof gain !== 'number' || !Number.isFinite(gain) || gain <= 0) {
    return AMBIENT_MIN_DB;
  }
  const db = dlog(gain) * TWENTY_OVER_LN10;
  return clampAmbientDb(db, AMBIENT_MIN_DB);
}

/** Formats channel gain nicely for UI readouts (`Mute`, `0 dB`, `+3 dB`, `-12 dB`). */
export function formatDbLabel(db: number, muted: boolean): string {
  if (muted || !Number.isFinite(db) || db <= AMBIENT_MIN_DB) return 'Mute';
  const rounded = Math.round(db);
  if (rounded === 0) return '0 dB';
  return rounded > 0 ? `+${rounded} dB` : `${rounded} dB`;
}

/** Creates initial mixer state from `presetId` (defaults to `'ringworld-natural'`). */
export function createAmbientMixerState(
  presetId: AmbientPresetId = 'ringworld-natural',
): AmbientMixerState {
  const preset =
    AMBIENT_MIXER_PRESETS.find((p) => p.id === presetId) ??
    (AMBIENT_MIXER_PRESETS[0] as AmbientPreset);
  const channels = {} as Record<AmbientChannelId, AmbientChannelState>;
  for (const id of AMBIENT_CHANNEL_IDS) {
    channels[id] = {
      gainDb: clampAmbientDb(preset.gainsDb[id], 0),
      muted: false,
      solo: false,
    };
  }
  return {
    activePresetId: preset.id,
    channels,
  };
}

/** Applies a curated acoustic preset while preserving clean channel bounds. */
export function applyAmbientPreset(
  presetId: AmbientPresetId,
  prev?: AmbientMixerState,
): AmbientMixerState {
  const preset = AMBIENT_MIXER_PRESETS.find((p) => p.id === presetId);
  if (!preset) return prev ?? createAmbientMixerState();
  const channels = {} as Record<AmbientChannelId, AmbientChannelState>;
  for (const id of AMBIENT_CHANNEL_IDS) {
    channels[id] = {
      gainDb: clampAmbientDb(preset.gainsDb[id], 0),
      muted: false,
      solo: false,
    };
  }
  return {
    activePresetId: preset.id,
    channels,
  };
}

/** Returns a new state with one channel's gain updated (`activePresetId` clears to `null`). */
export function setChannelGainDb(
  state: AmbientMixerState,
  id: AmbientChannelId,
  gainDb: number,
): AmbientMixerState {
  const cur = state.channels[id];
  if (!cur) return state;
  const nextDb = clampAmbientDb(gainDb, cur.gainDb);
  return {
    activePresetId: null,
    channels: {
      ...state.channels,
      [id]: {
        gainDb: nextDb,
        muted: nextDb <= AMBIENT_MIN_DB,
        solo: cur.solo,
      },
    },
  };
}

/** Toggles Mute on any channel cleanly. */
export function toggleChannelMute(
  state: AmbientMixerState,
  id: AmbientChannelId,
): AmbientMixerState {
  const cur = state.channels[id];
  if (!cur) return state;
  return {
    activePresetId: state.activePresetId,
    channels: {
      ...state.channels,
      [id]: {
        ...cur,
        muted: !cur.muted,
      },
    },
  };
}

/** Toggles Solo on any non-master channel cleanly. */
export function toggleChannelSolo(
  state: AmbientMixerState,
  id: AmbientChannelId,
): AmbientMixerState {
  if (id === 'master') return state;
  const cur = state.channels[id];
  if (!cur) return state;
  return {
    activePresetId: state.activePresetId,
    channels: {
      ...state.channels,
      [id]: {
        ...cur,
        solo: !cur.solo,
        muted: !cur.solo ? false : cur.muted,
      },
    },
  };
}

/** Resolves effective linear gains and effective dB across master/solo/mute routing. */
export function computeAmbientSnapshot(state: AmbientMixerState): AmbientMixerSnapshot {
  const master = state.channels.master;
  const masterMuted = master.muted || master.gainDb <= AMBIENT_MIN_DB;
  const masterLinear = masterMuted ? 0 : dbToLinearGain(master.gainDb);

  let anySolo = false;
  for (const id of AMBIENT_CHANNEL_IDS) {
    if (id !== 'master' && state.channels[id].solo) {
      anySolo = true;
      break;
    }
  }

  const effectiveGains = {} as Record<AmbientChannelId, number>;
  const effectiveDb = {} as Record<AmbientChannelId, number>;

  effectiveGains.master = masterLinear;
  effectiveDb.master = masterMuted ? Number.NEGATIVE_INFINITY : master.gainDb;

  for (const id of AMBIENT_CHANNEL_IDS) {
    if (id === 'master') continue;
    const ch = state.channels[id];
    const suppressedBySolo = anySolo && !ch.solo;
    if (masterMuted || ch.muted || suppressedBySolo || ch.gainDb <= AMBIENT_MIN_DB) {
      effectiveGains[id] = 0;
      effectiveDb[id] = Number.NEGATIVE_INFINITY;
    } else {
      const linear = dbToLinearGain(ch.gainDb) * masterLinear;
      effectiveGains[id] = linear;
      effectiveDb[id] = clamp(ch.gainDb + master.gainDb, AMBIENT_MIN_DB * 2, AMBIENT_MAX_DB * 2);
    }
  }

  return {
    state,
    anySolo,
    masterMuted,
    effectiveGains,
    effectiveDb,
  };
}

/** Validates untrusted JSON into a safe `AmbientMixerState`. */
export function normalizeAmbientMixerState(raw: unknown): AmbientMixerState {
  const base = createAmbientMixerState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const rec = raw as Record<string, unknown>;

  let activePresetId: AmbientPresetId | null = null;
  if (typeof rec.activePresetId === 'string') {
    const matched = AMBIENT_MIXER_PRESETS.find((p) => p.id === rec.activePresetId);
    if (matched) activePresetId = matched.id;
  }

  const rawChannels = rec.channels;
  if (!rawChannels || typeof rawChannels !== 'object' || Array.isArray(rawChannels)) {
    return activePresetId ? applyAmbientPreset(activePresetId) : base;
  }
  const chRec = rawChannels as Record<string, unknown>;
  const channels = {} as Record<AmbientChannelId, AmbientChannelState>;
  for (const id of AMBIENT_CHANNEL_IDS) {
    const fallback = base.channels[id];
    const item = Object.hasOwn(chRec, id) ? chRec[id] : null;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      channels[id] = fallback;
      continue;
    }
    const r = item as Record<string, unknown>;
    channels[id] = {
      gainDb:
        typeof r.gainDb === 'number' && Number.isFinite(r.gainDb)
          ? clampAmbientDb(r.gainDb, fallback.gainDb)
          : fallback.gainDb,
      muted: typeof r.muted === 'boolean' ? r.muted : fallback.muted,
      solo: id !== 'master' && typeof r.solo === 'boolean' ? r.solo : false,
    };
  }
  return { activePresetId, channels };
}

/** Loads persisted mixer balance safely (`try/catch` for SSR/private browsing). */
export function loadAmbientMixerState(
  storage?: Pick<Storage, 'getItem'> | null,
): AmbientMixerState {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.getItem !== 'function') return createAmbientMixerState();
  try {
    const raw = target.getItem(AMBIENT_MIXER_STORAGE_KEY);
    if (!raw) return createAmbientMixerState();
    return normalizeAmbientMixerState(JSON.parse(raw));
  } catch {
    return createAmbientMixerState();
  }
}

/** Persists mixer balance safely (`try/catch` isolating quota/security errors). */
export function saveAmbientMixerState(
  state: AmbientMixerState,
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.setItem !== 'function') return false;
  try {
    target.setItem(AMBIENT_MIXER_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
