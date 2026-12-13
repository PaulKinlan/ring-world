// Flag pack constants & Living Ring graduation sets for the Unified Options Drawer.
// Pure module: zero runtime imports so cold-boot diet checks stay untouched (#5582).

/**
 * Wave 1 graduated exploration & UI core defaults (`defaultOn: true` in Options Drawer):
 * low-overhead, zero-clutter features providing clean controls help, contextual HUD decluttering,
 * contrast-adaptive scrims, accessible comfort settings, survey callouts, and instant class switching.
 */
export const WAVE1_GRADUATED_CORE_FLAGS: readonly string[] = Object.freeze([
  'contextual-hud',
  'ui-adaptive-scrim',
  'controls-guide',
  'a11y-settings',
  'ui-survey-callouts',
  'instant-class-switch',
]);

/**
 * Wave 2 graduated craft core default (`defaultOn: true` in Options Drawer & core).
 * Field Guide, Expedition Journal, Ring Mini-Map & Flight Autopilot demoted to opt-in under `#5374`.
 */
export const WAVE2_GRADUATED_CORE_FLAGS: readonly string[] = Object.freeze(['craft']);

/**
 * Wave 3 graduated audio core defaults (`defaultOn: true` in Options Drawer).
 * Field Journal & Ring Thermals demoted to opt-in under `#5374`.
 */
export const WAVE3_GRADUATED_CORE_FLAGS: readonly string[] = Object.freeze([
  'audio-ambience',
  'audio-stings',
]);

/** Union of all Wave 1–3 graduated core flags activated cleanly in the Options Drawer. */
export const GRADUATED_CORE_FLAGS: readonly string[] = Object.freeze([
  ...WAVE1_GRADUATED_CORE_FLAGS,
  ...WAVE2_GRADUATED_CORE_FLAGS,
  ...WAVE3_GRADUATED_CORE_FLAGS,
]);

/** All 10 opt-in Field Exploration Pack instruments (`#2330`), toggled together or individually. */
export const FIELD_EXPLORATION_PACK_FLAGS: readonly string[] = Object.freeze([
  'waypoints',
  'eclipse-watch',
  'star-compass',
  'biome-scanner',
  'outpost-radio',
  'thermal-radar',
  'arch-lens',
  'ring-codex',
  'flythrough-tours',
  'ambient-mixer',
]);

/** All 6 Ring-Native Travel Mechanics (`#173`), toggled together or individually. */
export const RING_TRAVEL_PACK_FLAGS = Object.freeze([
  'chord-drive',
  'coriolis-hops',
  'rim-ascender',
  'ring-thermals',
  'hydro-skimmer',
  'craft',
] as const);

/**
 * Accepted M3 Living Ring High-tier defaults exposed as individual player toggles in
 * `World & Visuals` (`2026-12-13-m3-living-ring-graduation`, `#5582`).
 * Demoted opt-in extras (`migration-flocks`, `terminator-weather`, `overview-plants`) are excluded.
 */
export const LIVING_RING_OPTION_FLAGS: readonly string[] = Object.freeze([
  'fauna',
  'weather-coupled',
  'weather-precip',
  'caves-lighting',
  'season-look',
]);

export const LIVING_RING_OPTION_SET: ReadonlySet<string> = new Set(LIVING_RING_OPTION_FLAGS);
