// Pure state, persistence, and deterministic 5-stem environmental level math for `?flags=ambient-mixer`
// (#2330): Wind, Water, Fauna, Chimes, and Glider sliders with Solo/Mute, Reset, and a11y mute sync.
import { normalisePos, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, dcos, dsin, floorMod } from '@arcward/detmath';
import { type AudioA11yPreferences, DEFAULT_AUDIO_A11Y_PREFERENCES } from '../audio/a11y-bridge.ts';

export const AMBIENT_MIXER_STORAGE_KEY = 'arcward.ambient-mixer.v1';
export const MAX_AMBIENT_MIXER_STORAGE_BYTES = 4_096;
export const AMBIENT_MIXER_EVENT = 'arcward:ambient-mixer';

export const AMBIENT_LAYER_IDS = ['wind', 'water', 'fauna', 'chimes', 'glider'] as const;
export type AmbientLayerId = (typeof AMBIENT_LAYER_IDS)[number];

export interface AmbientLayerMeta {
  readonly id: AmbientLayerId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly defaultGain: number;
  readonly color: string;
}

export const AMBIENT_LAYERS: readonly AmbientLayerMeta[] = Object.freeze([
  {
    id: 'wind',
    label: 'Wind & Rim Shear',
    shortLabel: 'Wind',
    description: 'High-slab airflow and katabatic rimwall wind gusts',
    defaultGain: 0.8,
    color: '#38bdf8',
  },
  {
    id: 'water',
    label: 'Water & Cascades',
    shortLabel: 'Water',
    description: 'Surf, rivers, and rim-cascade mist acoustics',
    defaultGain: 0.75,
    color: '#22d3ee',
  },
  {
    id: 'fauna',
    label: 'Canopy & Fauna',
    shortLabel: 'Fauna',
    description: 'Living woodland chorus and distant flock calls',
    defaultGain: 0.7,
    color: '#34d399',
  },
  {
    id: 'chimes',
    label: 'Builders Chimes',
    shortLabel: 'Chimes',
    description: 'Harmonic resonance beacons and acoustic landmarks',
    defaultGain: 0.65,
    color: '#a78bfa',
  },
  {
    id: 'glider',
    label: 'Glider Slipstream',
    shortLabel: 'Glider',
    description: 'Airframe airflow, wing whistle, and thermal rush',
    defaultGain: 0.75,
    color: '#fbbf24',
  },
]);

export interface AmbientLayerState {
  readonly gain: number;
  readonly muted: boolean;
  readonly solo: boolean;
}

export interface AmbientMixerState {
  readonly version: 1;
  readonly masterGain: number;
  readonly layers: Readonly<Record<AmbientLayerId, AmbientLayerState>>;
}

export interface AmbientMixerSnapshot {
  readonly state: AmbientMixerState;
  readonly effectiveGains: Readonly<Record<AmbientLayerId, number>>;
  readonly stemLevels: Readonly<Record<AmbientLayerId, number>>;
  readonly anySolo: boolean;
  readonly globalMuted: boolean;
  readonly activeCount: number;
  readonly statusSummary: string;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function clampUnit(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(clamp(value, 0, 1) * 100) / 100;
  return cleanZero(rounded);
}

/** Builds a fresh default mixer state for all 5 environmental stems. */
export function createDefaultAmbientMixerState(): AmbientMixerState {
  const layers: Record<string, AmbientLayerState> = {};
  for (const meta of AMBIENT_LAYERS) {
    layers[meta.id] = {
      gain: meta.defaultGain,
      muted: false,
      solo: false,
    };
  }
  return {
    version: 1,
    masterGain: 0.85,
    layers: layers as Readonly<Record<AmbientLayerId, AmbientLayerState>>,
  };
}

export const DEFAULT_AMBIENT_MIXER_STATE: AmbientMixerState = createDefaultAmbientMixerState();

/** Safely normalizes untrusted JSON into a clamped, prototype-safe `AmbientMixerState`. */
export function normalizeAmbientMixerState(raw: unknown): AmbientMixerState {
  const defaults = createDefaultAmbientMixerState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const masterGain = Object.hasOwn(obj, 'masterGain')
    ? clampUnit(obj.masterGain, defaults.masterGain)
    : defaults.masterGain;

  const rawLayers = Object.hasOwn(obj, 'layers') ? obj.layers : null;
  const layerSource =
    rawLayers && typeof rawLayers === 'object' && !Array.isArray(rawLayers)
      ? (rawLayers as Record<string, unknown>)
      : null;

  const normalizedLayers: Record<string, AmbientLayerState> = {};
  for (const meta of AMBIENT_LAYERS) {
    const fallback = defaults.layers[meta.id];
    if (!layerSource || FORBIDDEN_KEYS.has(meta.id) || !Object.hasOwn(layerSource, meta.id)) {
      normalizedLayers[meta.id] = fallback;
      continue;
    }
    const candidate = layerSource[meta.id];
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      normalizedLayers[meta.id] = fallback;
      continue;
    }
    const c = candidate as Record<string, unknown>;
    normalizedLayers[meta.id] = {
      gain: Object.hasOwn(c, 'gain') ? clampUnit(c.gain, fallback.gain) : fallback.gain,
      muted: Object.hasOwn(c, 'muted') && typeof c.muted === 'boolean' ? c.muted : fallback.muted,
      solo: Object.hasOwn(c, 'solo') && typeof c.solo === 'boolean' ? c.solo : fallback.solo,
    };
  }

  return {
    version: 1,
    masterGain,
    layers: normalizedLayers as Readonly<Record<AmbientLayerId, AmbientLayerState>>,
  };
}

/** Loads persisted mixer state cleanly, never throwing on SSR or private-browsing storage. */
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
  if (!target || typeof target.getItem !== 'function') return createDefaultAmbientMixerState();
  try {
    const raw = target.getItem(AMBIENT_MIXER_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw || raw.length > MAX_AMBIENT_MIXER_STORAGE_BYTES) {
      return createDefaultAmbientMixerState();
    }
    return normalizeAmbientMixerState(JSON.parse(raw));
  } catch {
    return createDefaultAmbientMixerState();
  }
}

/** Saves mixer state safely to `localStorage`, returning `false` cleanly if blocked. */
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
    target.setItem(AMBIENT_MIXER_STORAGE_KEY, JSON.stringify(normalizeAmbientMixerState(state)));
    return true;
  } catch {
    return false;
  }
}

/** Updates a single channel field immutably and returns a normalized `AmbientMixerState`. */
export function updateAmbientLayer(
  state: AmbientMixerState,
  layerId: AmbientLayerId,
  patch: Partial<AmbientLayerState>,
): AmbientMixerState {
  const prev = state.layers[layerId];
  return normalizeAmbientMixerState({
    ...state,
    layers: {
      ...state.layers,
      [layerId]: {
        gain: patch.gain !== undefined ? patch.gain : prev.gain,
        muted: patch.muted !== undefined ? patch.muted : prev.muted,
        solo: patch.solo !== undefined ? patch.solo : prev.solo,
      },
    },
  });
}

/** Updates the master gain immutably and returns a normalized `AmbientMixerState`. */
export function updateAmbientMasterGain(
  state: AmbientMixerState,
  masterGain: number,
): AmbientMixerState {
  return normalizeAmbientMixerState({
    ...state,
    masterGain,
  });
}

/** Computes effective per-stem gain `[0, 1]` respecting Solo/Mute precedence, master, and a11y prefs. */
export function computeEffectiveLayerGains(
  state: AmbientMixerState,
  globalMuted: boolean,
  a11y: AudioA11yPreferences = DEFAULT_AUDIO_A11Y_PREFERENCES,
): {
  readonly gains: Readonly<Record<AmbientLayerId, number>>;
  readonly anySolo: boolean;
} {
  let anySolo = false;
  for (const id of AMBIENT_LAYER_IDS) {
    if (state.layers[id].solo) {
      anySolo = true;
      break;
    }
  }

  const out: Record<string, number> = {};
  for (const id of AMBIENT_LAYER_IDS) {
    if (globalMuted) {
      out[id] = 0;
      continue;
    }
    const layer = state.layers[id];
    if (layer.muted || (anySolo && !layer.solo)) {
      out[id] = 0;
      continue;
    }
    const busScale =
      id === 'wind' || id === 'water' || id === 'fauna' ? a11y.ambienceGain : a11y.effectsGain;
    out[id] = cleanZero(clamp(layer.gain * state.masterGain * clampUnit(busScale, 1), 0, 1));
  }

  return {
    gains: out as Readonly<Record<AmbientLayerId, number>>,
    anySolo,
  };
}

function sanitizeAmbientPos(
  pos: RingPos | null | undefined,
  spec: RingSpec | null | undefined,
): RingPos {
  if (!pos || typeof pos !== 'object') {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const hasValidSpec = Boolean(
    spec &&
      Number.isFinite(spec.circumferenceM) &&
      spec.circumferenceM >= TILE_BASE_M &&
      Number.isFinite(spec.widthM) &&
      spec.widthM > 0,
  );
  if (!hasValidSpec || !spec) {
    return {
      ts0: 0,
      s: 0,
      u: Number.isFinite(pos.u) ? cleanZero(pos.u) : 0,
      h: Number.isFinite(pos.h) ? cleanZero(pos.h) : 0,
    };
  }
  const tiles = spec.circumferenceM / TILE_BASE_M;
  const halfW = spec.widthM * 0.5;
  const safeTs0 = Number.isFinite(pos.ts0) ? cleanZero(floorMod(Math.floor(pos.ts0), tiles)) : 0;
  const safeS = Number.isFinite(pos.s) ? cleanZero(pos.s) : 0;
  const safeU = Number.isFinite(pos.u) ? cleanZero(clamp(pos.u, -halfW, halfW)) : 0;
  const safeH = Number.isFinite(pos.h) ? cleanZero(clamp(pos.h, -5_000, 1_000_000)) : 0;
  const norm = normalisePos({ ts0: safeTs0, s: safeS, u: safeU, h: safeH }, spec.circumferenceM);
  return {
    ts0: cleanZero(norm.ts0),
    s: cleanZero(norm.s),
    u: cleanZero(norm.u),
    h: cleanZero(norm.h),
  };
}

/** Evaluates live environmental stem activity and effective mix snapshot cleanly. */
export function evaluateAmbientMixer(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  state: AmbientMixerState,
  globalMuted: boolean,
  timeS = 0,
  a11y: AudioA11yPreferences = DEFAULT_AUDIO_A11Y_PREFERENCES,
): AmbientMixerSnapshot {
  const cleanState = normalizeAmbientMixerState(state);
  const { gains, anySolo } = computeEffectiveLayerGains(cleanState, globalMuted, a11y);
  const safePos = sanitizeAmbientPos(pos, spec);
  const safeTime = Number.isFinite(timeS) ? cleanZero(floorMod(timeS, 86_400)) : 0;

  const altFactor = clamp(safePos.h / 800, 0, 1);
  const widthDenom =
    spec && Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 1_000;
  const rimFrac = clamp(Math.abs(safePos.u) / widthDenom, 0, 1);
  const sectorPhase = cleanZero(floorMod(safePos.ts0 * 0.017 + safePos.s * 0.001, 6.2831853));

  const rawEnv: Record<AmbientLayerId, number> = {
    wind: clamp(
      0.45 + 0.35 * rimFrac + 0.2 * (0.5 + 0.5 * dsin(cleanZero(safeTime * 0.7 + sectorPhase))),
      0.1,
      1,
    ),
    water: clamp(
      0.55 -
        0.25 * altFactor +
        0.25 * (0.5 + 0.5 * dcos(cleanZero(safeTime * 0.9 + sectorPhase * 1.3))),
      0.08,
      1,
    ),
    fauna: clamp(
      0.65 - 0.45 * altFactor + 0.2 * (0.5 + 0.5 * dsin(cleanZero(safeTime * 1.2 + 1.1))),
      0.05,
      1,
    ),
    chimes: clamp(
      0.35 + 0.35 * (0.5 + 0.5 * dcos(cleanZero(safeTime * 0.55 + sectorPhase * 2.1))),
      0.1,
      1,
    ),
    glider: clamp(
      0.2 + 0.65 * altFactor + 0.15 * (0.5 + 0.5 * dsin(cleanZero(safeTime * 1.4))),
      0.05,
      1,
    ),
  };

  const stemLevels: Record<string, number> = {};
  let activeCount = 0;
  for (const id of AMBIENT_LAYER_IDS) {
    const g = gains[id];
    if (g > 0) activeCount += 1;
    stemLevels[id] = cleanZero(clamp(g * rawEnv[id], 0, 1));
  }

  const soloLabels = anySolo
    ? AMBIENT_LAYERS.filter(
        (m) => cleanState.layers[m.id].solo && !cleanState.layers[m.id].muted,
      ).map((m) => m.shortLabel)
    : [];

  const statusSummary = globalMuted
    ? 'Ambient Mixer · Global Audio Muted'
    : anySolo
      ? soloLabels.length > 0
        ? `Ambient Mixer · Solo: ${soloLabels.join(', ')} · Master ${Math.round(cleanState.masterGain * 100)}%`
        : 'Ambient Mixer · Solo muted (0 active stems)'
      : `Ambient Mixer · ${activeCount}/5 stems active · Master ${Math.round(cleanState.masterGain * 100)}%`;

  return {
    state: cleanState,
    effectiveGains: gains,
    stemLevels: stemLevels as Readonly<Record<AmbientLayerId, number>>,
    anySolo,
    globalMuted,
    activeCount,
    statusSummary,
  };
}
