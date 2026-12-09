// Temporary local contract mirror matching `docs/tasks/ui-a11y-settings.md` (#1335 / PR #1340).
// Delete this file and import directly from `@arcward/ui` once PR #1340 merges onto `main`.

export const A11Y_SETTINGS_FLAG = 'a11y-settings';
export const A11Y_SETTINGS_STORAGE_KEY = 'arcward.a11y.v1';
export const A11Y_SETTINGS_EVENT = 'arcward:a11y-settings';
export const A11Y_SETTINGS_READY_EVENT = 'arcward:a11y-settings-ready';
export const A11Y_SETTINGS_CHANGE_EVENT = 'arcward:a11y-settings-change';

export interface A11yPreferences {
  readonly uiScale: number;
  readonly highContrast: boolean;
  readonly reducedMotion: boolean;
  readonly softenFlashes: boolean;
  readonly captionScale: number;
  readonly monoAudio: boolean;
  readonly ambienceGain: number;
  readonly effectsGain: number;
  readonly uiGain: number;
}

export const DEFAULT_A11Y_PREFERENCES: A11yPreferences = {
  uiScale: 1,
  highContrast: false,
  reducedMotion: false,
  softenFlashes: true,
  captionScale: 1,
  monoAudio: false,
  ambienceGain: 1,
  effectsGain: 1,
  uiGain: 1,
};
