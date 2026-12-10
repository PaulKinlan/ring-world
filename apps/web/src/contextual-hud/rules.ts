// Pure contextual visibility rules and hotkey guards for `?flags=contextual-hud` (#2822).
// Zero DOM construction; deterministic state -> panel visibility evaluation.
import type { CraftTier } from '@arcward/core';
import { type FrontPhase, STORM_WATCH_DIST_M, type WeatherPrecipKind } from '@arcward/ui';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

export const CONTEXTUAL_HUD_FLAG = 'contextual-hud';

/** Collision-free `Alt+Shift+K` shortcut to temporarily peek all active HUD panels. */
export const CONTEXTUAL_HUD_PEEK_KEY = 'KeyK';

/** Subterranean rock enclosure threshold above which `caves-hud` auto-shows. */
export const CAVES_ENCLOSURE_THRESHOLD = 0.25;

/** Minimum normalized precipitation rate (`[0, 1]`) treated as active weather. */
export const WEATHER_PRECIP_RATE_THRESHOLD = 0.02;

/** Wind speed threshold (m/s) treated as storm-worthy weather telemetry. */
export const WEATHER_STORM_WIND_MPS = 14;

export const CONTEXTUAL_PANEL_IDS = [
  'thermals',
  'caves-hud',
  'weather-hud',
  'craft',
  'flight-deck',
] as const;

export type ContextualPanelId = (typeof CONTEXTUAL_PANEL_IDS)[number];

export interface ContextualHudState {
  readonly mode: 'walk' | 'fly';
  readonly gliding: boolean;
  readonly craftTier: CraftTier | null;
  readonly caveActive: boolean;
  readonly caveEnclosure: number;
  readonly weatherActive: boolean;
  readonly weatherPrecipKind: WeatherPrecipKind;
  readonly weatherPrecipRate: number;
  readonly weatherFrontPhase: FrontPhase;
  readonly weatherStormCellDistM: number;
  readonly weatherWindSpeedMps: number;
  readonly peekAll: boolean;
}

export interface ContextualPanelVisibility {
  readonly thermals: boolean;
  readonly 'caves-hud': boolean;
  readonly 'weather-hud': boolean;
  readonly craft: boolean;
  readonly 'flight-deck': boolean;
}

export function defaultContextualHudState(
  initialMode: 'walk' | 'fly' = 'walk',
): ContextualHudState {
  return {
    mode: initialMode,
    gliding: false,
    craftTier: null,
    caveActive: false,
    caveEnclosure: 0,
    weatherActive: false,
    weatherPrecipKind: 'none',
    weatherPrecipRate: 0,
    weatherFrontPhase: 'clear',
    weatherStormCellDistM: 100_000,
    weatherWindSpeedMps: 0,
    peekAll: false,
  };
}

/** True when the explorer is mounted in any active personal craft tier (`suit`, `flycycle`, `ship`). */
export function isCraftMounted(craftTier: CraftTier | null): boolean {
  return craftTier !== null && craftTier !== 'none';
}

/** True when the explorer is airborne, soaring on a glider, or piloting an aerial craft. */
export function isAirborneOrGliding(
  state: Pick<ContextualHudState, 'mode' | 'gliding' | 'craftTier'> | null | undefined,
): boolean {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
  return (
    state.mode === 'fly' ||
    state.gliding === true ||
    state.craftTier === 'flycycle' ||
    state.craftTier === 'ship'
  );
}

/** True when subterranean enclosure crosses the contextual cave HUD threshold (`> 0.25`). */
export function isSubterraneanEnclosure(
  state: Pick<ContextualHudState, 'caveActive' | 'caveEnclosure'> | null | undefined,
): boolean {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
  return (
    state.caveActive === true &&
    Number.isFinite(state.caveEnclosure) &&
    state.caveEnclosure > CAVES_ENCLOSURE_THRESHOLD
  );
}

/** True during active precipitation, approaching/squall fronts, nearby storm cells, or gale winds. */
export function isActiveWeatherOrStorm(
  state:
    | Pick<
        ContextualHudState,
        | 'weatherActive'
        | 'weatherPrecipKind'
        | 'weatherPrecipRate'
        | 'weatherFrontPhase'
        | 'weatherStormCellDistM'
        | 'weatherWindSpeedMps'
      >
    | null
    | undefined,
): boolean {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
  if (!state.weatherActive) return false;
  if (state.weatherFrontPhase === 'vacuum') return false;
  if (
    state.weatherPrecipKind !== 'none' &&
    Number.isFinite(state.weatherPrecipRate) &&
    state.weatherPrecipRate > WEATHER_PRECIP_RATE_THRESHOLD
  ) {
    return true;
  }
  if (state.weatherFrontPhase === 'squall' || state.weatherFrontPhase === 'approaching') {
    return true;
  }
  if (
    Number.isFinite(state.weatherStormCellDistM) &&
    state.weatherStormCellDistM <= STORM_WATCH_DIST_M
  ) {
    return true;
  }
  if (
    Number.isFinite(state.weatherWindSpeedMps) &&
    state.weatherWindSpeedMps >= WEATHER_STORM_WIND_MPS
  ) {
    return true;
  }
  return false;
}

/**
 * Evaluates which contextual telemetry panels should be shown vs. faded/collapsed.
 * When `state.peekAll` is true (`Alt+Shift+K`), every panel is revealed (while panels whose
 * own feature flag is inactive stay hidden by their own `[hidden]` attribute).
 */
export function evaluateContextualHud(
  state: ContextualHudState | null | undefined,
): ContextualPanelVisibility {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return {
      thermals: false,
      'caves-hud': false,
      'weather-hud': false,
      craft: false,
      'flight-deck': false,
    };
  }
  if (state.peekAll) {
    return {
      thermals: true,
      'caves-hud': true,
      'weather-hud': true,
      craft: true,
      'flight-deck': true,
    };
  }
  const mounted = isCraftMounted(state.craftTier);
  return {
    thermals: isAirborneOrGliding(state),
    'caves-hud': isSubterraneanEnclosure(state),
    'weather-hud': isActiveWeatherOrStorm(state),
    craft: mounted,
    'flight-deck': mounted,
  };
}

/** True when Clean View is active via `html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, or `.aw-clean`. */
export function isContextualHudCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc !== 'object') return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard body mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
      if (doc.querySelector('.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector failures on minimal mocks.
    }
  }
  return false;
}

function isModalBlocked(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      return doc.querySelector('[aria-modal="true"]:not([hidden])') != null;
    } catch {
      return false;
    }
  }
  return false;
}

export type ContextualHudKeyEvent = Pick<
  KeyboardEvent,
  | 'defaultPrevented'
  | 'repeat'
  | 'isComposing'
  | 'keyCode'
  | 'altKey'
  | 'shiftKey'
  | 'ctrlKey'
  | 'metaKey'
  | 'code'
  | 'target'
> & { composedPath?: () => readonly EventTarget[] };

/**
 * Returns true strictly for a valid, unblocked `Alt+Shift+K` shortcut press.
 * Protects IME composition, editable text controls, open modal dialogs, and `.aw-clean` Clean View.
 */
export function shouldToggleContextualHudPeek(
  e: ContextualHudKeyEvent,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (!e || typeof e !== 'object') return false;
  if (e.defaultPrevented || e.repeat) return false;
  if (e.isComposing || e.keyCode === 229) return false;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== CONTEXTUAL_HUD_PEEK_KEY) {
    return false;
  }
  if (isContextualHudCleanViewActive(doc)) return false;
  if (isModalBlocked(doc)) return false;

  let pathTarget: EventTarget | null | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path) && path.length > 0) {
        pathTarget = path[0];
      }
    } catch {
      pathTarget = undefined;
    }
  }
  if (isEditableKeyTarget(pathTarget ?? e.target)) return false;
  if (pathTarget && pathTarget !== e.target && isEditableKeyTarget(e.target)) return false;
  if (doc && isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement)) {
    return false;
  }
  return true;
}
