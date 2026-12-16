// Constants and public types for the lazy `?flags=sound-mixer` feature.
import type { SoundMixerChannelId } from '../channels.ts';

/** LocalStorage key persisting user sound mixer settings. */
export const SOUND_MIXER_STORAGE_KEY = 'arcward.soundmixer.v1';
/** Maximum persisted mixer JSON payload size accepted before `JSON.parse`. */
export const MAX_SOUND_MIXER_STORAGE_BYTES = 4_096;
/** CustomEvent name emitted on `document` whenever mixer state or open status changes. */
export const SOUND_MIXER_EVENT = 'arcward:sound-mixer';
/** A11y settings events (matching `@arcward/ui` constants without eager UI import). */
export const A11Y_SETTINGS_EVENT_NAME = 'arcward:a11y-settings';
export const A11Y_SETTINGS_CHANGE_EVENT_NAME = 'arcward:a11y-settings-change';
/** AudioDirector status event name (`apps/web/src/audio-director/types.ts`). */
export const AUDIO_DIRECTOR_STATUS_EVENT_NAME = 'arcward:audio-director-status';
/** Global window hook key exposing the live AudioDirector controller when mounted. */
export const AUDIO_DIRECTOR_GLOBAL_KEY = '__arcwardAudioDirector';

export type SoundMixerPresetId =
  | 'balanced'
  | 'nature'
  | 'calm'
  | 'flight'
  | 'volcanic'
  | 'glacial'
  | 'shelter'
  | 'orbital'
  | 'silent';

export type SoundMixerPresetSelection = SoundMixerPresetId | 'custom';

export interface SoundMixerPresetDef {
  readonly id: SoundMixerPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly muted?: boolean;
  readonly gains: Readonly<Record<SoundMixerChannelId, number>>;
}

export interface SoundMixerState {
  readonly master: number;
  readonly music: number;
  readonly habitat: number;
  readonly movement: number;
  readonly weather: number;
  readonly mono: boolean;
  readonly muted: boolean;
  readonly preset: SoundMixerPresetSelection;
}

export const DEFAULT_SOUND_MIXER_STATE: Readonly<SoundMixerState> = Object.freeze({
  master: 0.85,
  music: 0.75,
  habitat: 0.85,
  movement: 0.85,
  weather: 0.8,
  mono: false,
  muted: false,
  preset: 'balanced',
});

export type AcousticEnvironmentKind = 'open-ring' | 'oneill-hall' | 'vacuum' | 'wrecked';

export type SoundMixerAtmosphereMode = 'atmospheric' | 'vacuum' | 'wrecked';

export type SoundMixerStripKind = 'open-ring' | 'continuous-land' | 'land-strip' | 'window-strip';

export interface SoundMixerPoseLike {
  readonly ts0?: number;
  readonly s?: number;
  readonly u?: number;
  readonly h?: number;
}

export interface SoundMixerHabitatStatus {
  readonly atmosphereMode: SoundMixerAtmosphereMode;
  readonly atmosphereLabel: string;
  readonly isSilent: boolean;
  readonly isWrecked: boolean;
  readonly stripKind: SoundMixerStripKind;
  readonly stripLabel: string;
  readonly zoneStatusLabel: string;
  readonly inOptionBWindow: boolean;
  readonly bandPairs: number;
  readonly stripNumber: number;
  readonly environmentKind: AcousticEnvironmentKind;
}

export interface SoundMixerGeneratorSoundscape {
  readonly generatorId: string;
  readonly profileLabel: string;
  readonly layers: readonly string[];
  readonly mutedReason: string | null;
}

export interface AcousticEnvironmentBadge {
  readonly kind: AcousticEnvironmentKind;
  readonly label: string;
  readonly shortLabel: string;
  readonly detail: string;
}

export interface SoundMixerSnapshotInput {
  readonly state: SoundMixerState;
  readonly environment: AcousticEnvironmentBadge;
  readonly habitatStatus: SoundMixerHabitatStatus;
  readonly soundscape: SoundMixerGeneratorSoundscape;
  readonly telemetry: readonly SoundMixerEngineChip[];
}

/** Structural bridge to `window.__arcwardAudioDirector`. */
export interface AudioDirectorBridgeLike {
  readonly muted?: boolean;
  setMuted?(muted: boolean): void;
  getStatus?(): Record<string, unknown> | null;
  readonly director?: {
    setMasterVolume?(volume: number): void;
    setCategoryGain?(category: string, gain: number): void;
    setMono?(mono: boolean): void;
    setMuted?(muted: boolean): void;
  };
}

export type SoundMixerEngineChipId =
  | 'habitat'
  | 'traversal'
  | 'storm'
  | 'shelter'
  | 'builders-gate'
  | 'transit'
  | 'soaring'
  | 'excavation'
  | 'cave-drip'
  | 'aurora-choir'
  | 'tidal-estuary'
  | 'redwood-canopy'
  | 'obsidian-steppe'
  | 'coral-lagoon'
  | 'salar-saltflats'
  | 'mute';

export interface SoundMixerEngineChip {
  readonly id: SoundMixerEngineChipId;
  readonly label: string;
  readonly active: boolean;
  readonly detail: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
