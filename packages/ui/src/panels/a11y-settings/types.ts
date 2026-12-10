// Public UI event and storage contracts for the dormant Accessibility & Comfort panel
// (`docs/tasks/ui-a11y-settings.md`, #1335, `?flags=a11y-settings`, `docs/design/30-accessibility.md`).
// Layer 6 `@arcward/ui` only; zero edits to `style.ts`.

export const A11Y_SETTINGS_FLAG = 'a11y-settings';
export const A11Y_SETTINGS_STORAGE_KEY = 'arcward.a11y.v1';

/** Dispatched on `document` by runtime to activate/hydrate Accessibility & Comfort panel. */
export const A11Y_SETTINGS_EVENT = 'arcward:a11y-settings';

/** Dispatched synchronously on `document` on mount for late-mount hydration replay. */
export const A11Y_SETTINGS_READY_EVENT = 'arcward:a11y-settings-ready';

/** Dispatched on `document` whenever accessibility preferences change or hydrate. */
export const A11Y_SETTINGS_CHANGE_EVENT = 'arcward:a11y-settings-change';

export const A11Y_UI_SCALE_MIN = 0.75;
export const A11Y_UI_SCALE_MAX = 2.0;
export const A11Y_UI_SCALE_STEP = 0.05;
export const A11Y_CAPTION_SCALE_MIN = 0.85;
export const A11Y_CAPTION_SCALE_MAX = 1.75;
export const A11Y_SCALE_PRESETS = [0.75, 1, 1.25, 1.5, 2] as const;

export type A11ySurveyAimAssist = 'off' | 'gentle' | 'wide';
export type A11yOneHandedPreset = 'standard' | 'left-hand' | 'right-hand';

export const A11Y_SURVEY_AIM_ASSIST_OPTIONS: readonly {
  readonly id: A11ySurveyAimAssist;
  readonly label: string;
  readonly snapRadiusDeg: number;
}[] = [
  { id: 'off', label: 'Off', snapRadiusDeg: 0 },
  { id: 'gentle', label: 'Gentle', snapRadiusDeg: 4 },
  { id: 'wide', label: 'Wide', snapRadiusDeg: 9 },
];

export const A11Y_ONE_HANDED_PRESETS: readonly {
  readonly id: A11yOneHandedPreset;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    id: 'standard',
    label: 'Standard',
    hint: 'WASD move · Mouse look · Shift sprint · Click survey',
  },
  {
    id: 'left-hand',
    label: 'Left-Hand',
    hint: 'WASD move · Q/E turn · R/F pitch · Shift sprint · G survey',
  },
  {
    id: 'right-hand',
    label: 'Right-Hand',
    hint: 'IJKL / Arrows move · U/O turn · H/N pitch · RShift sprint · P survey',
  },
];

const VALID_SURVEY_AIM_ASSIST: ReadonlySet<string> = new Set(
  A11Y_SURVEY_AIM_ASSIST_OPTIONS.map((o) => o.id),
);
const VALID_ONE_HANDED_PRESETS: ReadonlySet<string> = new Set(
  A11Y_ONE_HANDED_PRESETS.map((p) => p.id),
);

export function surveyAimAssistDeg(mode: A11ySurveyAimAssist | undefined): number {
  if (mode === 'wide') return 9;
  if (mode === 'gentle') return 4;
  return 0;
}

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
  /** Motor accessibility (30-accessibility.md): toggle sprint & survey instead of holding. */
  readonly holdToToggleInput?: boolean;
  /** Motor accessibility (30-accessibility.md): survey pointer snap-assist radius. */
  readonly surveyAimAssist?: A11ySurveyAimAssist;
  /** Motor accessibility (30-accessibility.md): one-handed keyboard control preset. */
  readonly oneHandedPreset?: A11yOneHandedPreset;
}

export interface A11ySettingsPanelDetail {
  readonly active: boolean;
  readonly openDialog?: boolean;
  readonly preferences?: Partial<A11yPreferences>;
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
  holdToToggleInput: false,
  surveyAimAssist: 'off',
  oneHandedPreset: 'standard',
};

/** Hard upper bound on serialized a11y preferences loaded from localStorage. */
export const MAX_A11Y_STORAGE_BYTES = 4096;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function clamp(v: number, lo: number, hi: number): number {
  const n = Math.max(lo, Math.min(hi, v));
  return n === 0 ? 0 : n;
}

export function clampA11yScale(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  const n = Math.round(clamp(value, A11Y_UI_SCALE_MIN, A11Y_UI_SCALE_MAX) * 100) / 100;
  return n === 0 ? 0 : n;
}

export function clampCaptionScale(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  const n = Math.round(clamp(value, A11Y_CAPTION_SCALE_MIN, A11Y_CAPTION_SCALE_MAX) * 100) / 100;
  return n === 0 ? 0 : n;
}

export function clampGain(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  const n = Math.round(clamp(value, 0, 1) * 100) / 100;
  return n === 0 ? 0 : n;
}

export function normalizeA11yPreferences(raw: unknown): A11yPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_A11Y_PREFERENCES;
  const r = raw as Record<string, unknown>;
  const uiScale = own(r, 'uiScale');
  const highContrast = own(r, 'highContrast');
  const reducedMotion = own(r, 'reducedMotion');
  const softenFlashes = own(r, 'softenFlashes');
  const captionScale = own(r, 'captionScale');
  const monoAudio = own(r, 'monoAudio');
  const ambienceGain = own(r, 'ambienceGain');
  const effectsGain = own(r, 'effectsGain');
  const uiGain = own(r, 'uiGain');
  const holdToToggleInput = own(r, 'holdToToggleInput');
  const surveyAimAssist = own(r, 'surveyAimAssist');
  const oneHandedPreset = own(r, 'oneHandedPreset');
  return {
    uiScale:
      typeof uiScale === 'number' ? clampA11yScale(uiScale) : DEFAULT_A11Y_PREFERENCES.uiScale,
    highContrast:
      typeof highContrast === 'boolean' ? highContrast : DEFAULT_A11Y_PREFERENCES.highContrast,
    reducedMotion:
      typeof reducedMotion === 'boolean' ? reducedMotion : DEFAULT_A11Y_PREFERENCES.reducedMotion,
    softenFlashes:
      typeof softenFlashes === 'boolean' ? softenFlashes : DEFAULT_A11Y_PREFERENCES.softenFlashes,
    captionScale:
      typeof captionScale === 'number'
        ? clampCaptionScale(captionScale)
        : DEFAULT_A11Y_PREFERENCES.captionScale,
    monoAudio: typeof monoAudio === 'boolean' ? monoAudio : DEFAULT_A11Y_PREFERENCES.monoAudio,
    ambienceGain:
      typeof ambienceGain === 'number'
        ? clampGain(ambienceGain)
        : DEFAULT_A11Y_PREFERENCES.ambienceGain,
    effectsGain:
      typeof effectsGain === 'number'
        ? clampGain(effectsGain)
        : DEFAULT_A11Y_PREFERENCES.effectsGain,
    uiGain: typeof uiGain === 'number' ? clampGain(uiGain) : DEFAULT_A11Y_PREFERENCES.uiGain,
    holdToToggleInput:
      typeof holdToToggleInput === 'boolean'
        ? holdToToggleInput
        : DEFAULT_A11Y_PREFERENCES.holdToToggleInput,
    surveyAimAssist:
      typeof surveyAimAssist === 'string' && VALID_SURVEY_AIM_ASSIST.has(surveyAimAssist)
        ? (surveyAimAssist as A11ySurveyAimAssist)
        : DEFAULT_A11Y_PREFERENCES.surveyAimAssist,
    oneHandedPreset:
      typeof oneHandedPreset === 'string' && VALID_ONE_HANDED_PRESETS.has(oneHandedPreset)
        ? (oneHandedPreset as A11yOneHandedPreset)
        : DEFAULT_A11Y_PREFERENCES.oneHandedPreset,
  };
}

export function normalizeA11ySettingsDetail(raw: unknown): A11ySettingsPanelDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const rawPrefs = own(d, 'preferences');
  const prefsRaw =
    rawPrefs && typeof rawPrefs === 'object' && !Array.isArray(rawPrefs)
      ? (rawPrefs as Partial<A11yPreferences>)
      : undefined;
  const rawOpen = own(d, 'openDialog');
  return {
    active: Boolean(own(d, 'active')),
    openDialog: typeof rawOpen === 'boolean' ? rawOpen : undefined,
    preferences: prefsRaw,
  };
}

export function loadA11yPreferences(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): A11yPreferences {
  if (!storage) return DEFAULT_A11Y_PREFERENCES;
  try {
    const raw = storage.getItem(A11Y_SETTINGS_STORAGE_KEY);
    if (!raw || raw.length > MAX_A11Y_STORAGE_BYTES) return DEFAULT_A11Y_PREFERENCES;
    return normalizeA11yPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_A11Y_PREFERENCES;
  }
}

export function saveA11yPreferences(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  prefs: A11yPreferences,
): void {
  if (!storage) return;
  try {
    storage.setItem(A11Y_SETTINGS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Private browsing or quota full; non-fatal.
  }
}

/**
 * Apply scale, contrast, caption scale, and motion tokens cleanly onto `.aw-ui`
 * root (or parent element) without modifying shared `style.ts`.
 */
export function applyA11yPreferencesToHost(
  uiRoot: HTMLElement | null,
  prefs: A11yPreferences,
): void {
  if (!uiRoot) return;
  uiRoot.style.setProperty('--aw-scale', prefs.uiScale.toFixed(2));
  uiRoot.style.setProperty('--aw-caption-scale', prefs.captionScale.toFixed(2));

  if (prefs.highContrast) {
    uiRoot.setAttribute('data-aw-hc', 'true');
    uiRoot.style.setProperty('--aw-bg-alpha', '0.96');
    uiRoot.style.setProperty('--aw-line', 'rgb(186 230 253 / 0.72)');
    uiRoot.style.setProperty('--aw-control-line', 'rgb(224 242 254 / 0.86)');
    uiRoot.style.setProperty('--aw-dim', '#e2e8f0');
  } else {
    uiRoot.removeAttribute('data-aw-hc');
    uiRoot.style.removeProperty('--aw-bg-alpha');
    uiRoot.style.removeProperty('--aw-line');
    uiRoot.style.removeProperty('--aw-control-line');
    uiRoot.style.removeProperty('--aw-dim');
  }

  if (prefs.reducedMotion) {
    uiRoot.setAttribute('data-aw-reduced-motion', 'true');
  } else {
    uiRoot.removeAttribute('data-aw-reduced-motion');
  }

  if (prefs.holdToToggleInput) {
    uiRoot.setAttribute('data-aw-hold-toggle', 'true');
  } else {
    uiRoot.removeAttribute('data-aw-hold-toggle');
  }

  if (prefs.surveyAimAssist && prefs.surveyAimAssist !== 'off') {
    uiRoot.setAttribute('data-aw-survey-assist', prefs.surveyAimAssist);
  } else {
    uiRoot.removeAttribute('data-aw-survey-assist');
  }

  if (prefs.oneHandedPreset && prefs.oneHandedPreset !== 'standard') {
    uiRoot.setAttribute('data-aw-one-handed', prefs.oneHandedPreset);
  } else {
    uiRoot.removeAttribute('data-aw-one-handed');
  }
}
