// Persistent Options Drawer preferences & categorized feature catalog for Wave 1–3 Flag Graduation
// & Field Exploration Pack (#2330, decision 2026-12-09-graduate-flags-to-core-with-options).
// Pure, SSR/private-browsing safe, zero eager heavy-package imports.
import { parseFlags } from '@arcward/core';

export const OPTIONS_DRAWER_FLAG = 'options-drawer';
export const OPTIONS_STORAGE_KEY = 'arcward.options.v1';

export type OptionCategoryId =
  | 'world-visuals'
  | 'craft-exploration'
  | 'audio-captions'
  | 'hud-comfort';

export interface OptionCategoryMeta {
  readonly id: OptionCategoryId;
  readonly label: string;
  readonly summary: string;
}

export const OPTION_CATEGORIES: readonly OptionCategoryMeta[] = Object.freeze([
  Object.freeze({
    id: 'world-visuals',
    label: 'World & Visuals',
    summary: 'Atmosphere, habitats, world generators, living weather & visual fidelity',
  }),
  Object.freeze({
    id: 'craft-exploration',
    label: 'Craft & Exploration',
    summary: 'Navigation aids, field instruments, journals, scenic flight & building tools',
  }),
  Object.freeze({
    id: 'audio-captions',
    label: 'Audio & Captions',
    summary: 'Procedural soundscape, mute, directional WCAG captions & channel mix',
  }),
  Object.freeze({
    id: 'hud-comfort',
    label: 'HUD & Comfort',
    summary: 'Auto-declutter HUD, perf monitor, contrast, reduced motion & accessibility',
  }),
]);

export type OptionApplyMode = 'live' | 'reload';

export interface OptionToggleDefinition {
  readonly id: string;
  readonly flag: string;
  readonly label: string;
  readonly description: string;
  readonly category: OptionCategoryId;
  readonly defaultOn: boolean;
  readonly applyMode: OptionApplyMode;
  readonly shortcut?: string;
}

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

const WAVE1_CORE_SET = new Set<string>(WAVE1_GRADUATED_CORE_FLAGS);
const GRADUATED_CORE_SET = new Set<string>(GRADUATED_CORE_FLAGS);

export const OPTION_TOGGLE_CATALOG: readonly OptionToggleDefinition[] = Object.freeze(
  (
    [
      // 1. World & Visuals
      {
        id: 'render-hifi',
        flag: 'render-hifi',
        label: 'Hi-Fi Visual Stack',
        description:
          'Full 16-pass terrain, ocean reflections, trees, clouds & atmospheric scattering.',
        category: 'world-visuals',
        defaultOn: true,
        applyMode: 'reload',
      },
      {
        id: 'four-tier-quality',
        flag: 'four-tier-quality',
        label: '4-Tier Quality Preset',
        description:
          'Smart integrated-GPU default (medium on laptops) and automatic ultra/high/medium/low downshift.',
        category: 'world-visuals',
        defaultOn: true,
        applyMode: 'reload',
      },
      {
        id: 'living-explore',
        flag: 'living-explore',
        label: 'Living Ring Spectacles',
        description:
          'Curated atmospheric spectacles, living weather, wildlife & scenic exploration pack.',
        category: 'world-visuals',
        defaultOn: false,
        applyMode: 'reload',
      },
      {
        id: 'oneill-cylinder',
        flag: 'oneill-cylinder',
        label: "O'Neill Cylinder Habitat",
        description: 'Closed rotating O’Neill cylinder with 3+3 sky windows & axial microgravity.',
        category: 'world-visuals',
        defaultOn: false,
        applyMode: 'reload',
      },
      {
        id: 'world-lab',
        flag: 'world-lab',
        label: 'World Lab (24+ Biomes)',
        description: 'Switch terrain generators, ring scales, sun phases & cylinder bands live.',
        category: 'world-visuals',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+L',
      },
      {
        id: 'weather-coupled',
        flag: 'weather-coupled',
        label: 'Dynamic Coupled Weather',
        description:
          'Storm fronts, wind gusts & precipitation synced between atmosphere and surface.',
        category: 'world-visuals',
        defaultOn: true,
        applyMode: 'reload',
      },
      {
        id: 'weather-precip',
        flag: 'weather-precip',
        label: 'Precipitation & Storm Barometer',
        description:
          'GPU rain, snow and dust sheets, wet-surface sheen & synoptic barometer readout.',
        category: 'world-visuals',
        defaultOn: true,
        applyMode: 'reload',
      },
      {
        id: 'sky-arch-beacons',
        flag: 'sky-arch-beacons',
        label: 'Sky-Arch Presence Beacons',
        description:
          'Ring-wide explorer beacons, sky-arch constellations & opt-in privacy controls (demo explorers until live presence ships).',
        category: 'world-visuals',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'U',
      },
      {
        id: 'render-shadows',
        flag: 'render-shadows',
        label: 'Sun & Terrain Shadows',
        description: 'Directional shadow cascades & horizon occlusion across ring ridges.',
        category: 'world-visuals',
        defaultOn: true,
        applyMode: 'reload',
      },

      // 2. Craft & Exploration
      {
        id: 'ui-survey-callouts',
        flag: 'ui-survey-callouts',
        label: 'World Survey Callouts',
        description: 'Diegetic world-space callout markers over surveyed terrain & overhead arch.',
        category: 'craft-exploration',
        defaultOn: true,
        applyMode: 'live',
        shortcut: 'I',
      },
      {
        id: 'instant-class-switch',
        flag: 'instant-class-switch',
        label: 'Instant Ring Class Switch',
        description: 'Hot-swap ring scale (1–9 or Keep View) in place preserving altitude & time.',
        category: 'craft-exploration',
        defaultOn: true,
        applyMode: 'live',
        shortcut: '1–9',
      },
      {
        id: 'craft',
        flag: 'craft',
        label: 'Flying Craft Hangar',
        description: 'Switch between Wing Suit, Flycycle & Cruiser flight tiers.',
        category: 'craft-exploration',
        defaultOn: true,
        applyMode: 'live',
      },
      {
        id: 'expedition-journal',
        flag: 'expedition-journal',
        label: 'Expedition Journal',
        description:
          'Distance odometer, milestone badges, custom stamps & Markdown travelogue export.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+1',
      },
      {
        id: 'ring-minimap',
        flag: 'ring-minimap',
        label: 'Orbital & Cylinder Mini-Map',
        description: 'Live top-down/cross-section ring radar showing terminator & 0g height.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+5',
      },
      {
        id: 'field-guide',
        flag: 'field-guide',
        label: 'Field Guide Encyclopedia',
        description: 'In-world reference cards for ring physics, biomes, optics & craft.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+3',
      },
      {
        id: 'flight-autopilot',
        flag: 'flight-autopilot',
        label: 'Flight Autopilot & Cruise',
        description: 'Auto-level cruise, ridge follow & waypoint flight corridor assist.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+=',
      },
      {
        id: 'ring-thermals',
        flag: 'ring-thermals',
        label: 'Ring Thermals & Variometer',
        description: 'Terminator surfing, spire uplifts, rim cascades & lift-variometer HUD.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'L',
      },
      // Ring-Native Travel Mechanics (#173)
      {
        id: 'chord-drive',
        flag: 'chord-drive',
        label: 'Sub-Orbital Chord Drive',
        description:
          'Ballistic high-altitude chord targeting & pulse launch above the atmospheric slab.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'G / H',
      },
      {
        id: 'coriolis-hops',
        flag: 'coriolis-hops',
        label: 'Coriolis Hops & Effective Gravity',
        description:
          'Rotating-frame hop preview, spinward/anti-spinward drift & effective-gravity gauge.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+\\',
      },
      {
        id: 'rim-ascender',
        flag: 'rim-ascender',
        label: 'Rim-Wall Ascender & Sky-Track',
        description:
          'Rim-wall barometric climb, vacuum sky-track cruise & controlled re-entry telemetry.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: "Alt+Shift+'",
      },
      {
        id: 'hydro-skimmer',
        flag: 'hydro-skimmer',
        label: 'River Hydro-Skimmer & Cascade',
        description: 'Hydrofoil river skimming, current boost & rim-cascade launch telemetry.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+Home',
      },
      {
        id: 'field-journal',
        flag: 'field-journal',
        label: 'Field Photo-Survey Logbook',
        description: 'Private expedition logbook with local photo-survey entries & coordinates.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'J',
      },
      {
        id: 'echo-stones',
        flag: 'echo-stones',
        label: 'Resonance Echo-Stones',
        description: 'Harmonic 3D monoliths with directional captions & local composition storage.',
        category: 'craft-exploration',
        defaultOn: true,
        applyMode: 'reload',
        shortcut: 'N',
      },
      {
        id: 'models',
        flag: 'models',
        label: '3D Landmarks & Craft Models',
        description: 'Instanced 3D ruins, stations, props & personal flying craft meshes.',
        category: 'craft-exploration',
        defaultOn: true,
        applyMode: 'reload',
      },
      {
        id: 'fast-travel',
        flag: 'fast-travel',
        label: 'Fast Travel & Bookmarks',
        description: 'Swoop-warp to nearby peaks, coasts, spinward sectors or saved coordinates.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+2',
      },
      {
        id: 'quick-jump',
        flag: 'quick-jump',
        label: 'Quick-Jump Teleport',
        description: 'Point-and-click surface or overhead arch teleport targeting.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'T',
      },
      {
        id: 'next-overlook',
        flag: 'next-overlook',
        label: 'Next Scenic Overlook',
        description: 'Cycle to spatially separated scenic viewpoints around your location.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'G',
      },
      {
        id: 'scenic-tour',
        flag: 'scenic-tour',
        label: 'Guided Scenic Tour',
        description: 'Automated curated camera flyover across ring spectacles & habitats.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
      },
      {
        id: 'photo-mode',
        flag: 'photo-mode',
        label: 'Photo & Timelapse Studio',
        description: 'Solar fraction scrubber, rule-of-thirds framing & postcard PNG capture.',
        category: 'craft-exploration',
        defaultOn: true,
        applyMode: 'live',
        shortcut: 'Shift+P',
      },
      {
        id: 'survival',
        flag: 'survival',
        label: 'Gentle Survival Mode (Opt-In)',
        description:
          'Mild climate & craft stamina vitals complementing chill default Explore mode.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
      },
      {
        id: 'lore-decoder',
        flag: 'lore-decoder',
        label: 'Builders’ Script & Lore',
        description: 'Decode ring inscriptions, histories & cross-ring mystery glyphs.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'reload',
        shortcut: 'Shift+L',
      },

      // Field Exploration Pack (#2330) instruments
      {
        id: 'waypoints',
        flag: 'waypoints',
        label: 'Waypoints & Azimuth Strip',
        description: 'Top-edge azimuth strip, curated landmarks, personal pins & adaptive ETA.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Shift+M',
      },
      {
        id: 'eclipse-watch',
        flag: 'eclipse-watch',
        label: 'Eclipse Watch Predictor',
        description: 'Shadow-plate eclipse countdown, penumbra timeline & orbital phase diagram.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Shift+E',
      },
      {
        id: 'star-compass',
        flag: 'star-compass',
        label: 'Star & Arch Compass Rose',
        description: 'Spinward, anti-spinward, rimward, solar & overhead arch heading dial.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+C',
      },
      {
        id: 'biome-scanner',
        flag: 'biome-scanner',
        label: 'Biome & Species Scanner',
        description: 'Live terrain, climate, moisture, elevation & local wildlife telemetry.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Shift+J',
      },
      {
        id: 'outpost-radio',
        flag: 'outpost-radio',
        label: 'Outpost Radio Receiver',
        description: 'Procedural 118–136 MHz relay scanner for weather buoys & arch beacons.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+R',
      },
      {
        id: 'thermal-radar',
        flag: 'thermal-radar',
        label: 'Thermal Updraft Radar',
        description: '2D polar sweep of nearby spire uplifts, waterfall mist & rim cascades.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+.',
      },
      {
        id: 'arch-lens',
        flag: 'arch-lens',
        label: 'Arch Survey Lens',
        description:
          'Reticle inspector triangulating visible arch ridges, antipode arcs & rim walls.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+X',
      },
      {
        id: 'ring-codex',
        flag: 'ring-codex',
        label: 'Ring Scale Codex',
        description: 'Offline encyclopedia indexing ring classes, physical scales & landmarks.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+[',
      },
      {
        id: 'flythrough-tours',
        flag: 'flythrough-tours',
        label: 'Curated Flythrough Tours',
        description: 'Guided sightseeing flight loops across major habitats & scenic ridges.',
        category: 'craft-exploration',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Shift+Z',
      },

      // 3. Audio & Captions
      {
        id: 'audio-soundscape',
        flag: 'audio-soundscape',
        label: 'Living Soundscape',
        description: 'Procedural wind, surf, thermals & flight audio after first gesture.',
        category: 'audio-captions',
        defaultOn: true,
        applyMode: 'live',
      },
      {
        id: 'audio-ambience',
        flag: 'audio-ambience',
        label: 'Procedural Wind & Surf Ambience',
        description: 'AudioWorklet wind, thin-air fade, shelter muffling & shoreline water.',
        category: 'audio-captions',
        defaultOn: true,
        applyMode: 'live',
      },
      {
        id: 'audio-stings',
        flag: 'audio-stings',
        label: 'Discovery & Dawn Stings',
        description:
          'Earned landmark discovery, dawn crossing & arch-reveal audio cues with captions.',
        category: 'audio-captions',
        defaultOn: true,
        applyMode: 'live',
      },
      {
        id: 'audio-director',
        flag: 'audio-director',
        label: 'Adaptive Audio Director',
        description: 'Mood-aware harmonic swell & spatial mix automation during exploration.',
        category: 'audio-captions',
        defaultOn: true,
        applyMode: 'live',
      },
      {
        id: 'ambient-mixer',
        flag: 'ambient-mixer',
        label: 'Ambient Layer Mixer',
        description:
          'Live gain sliders and solo/mute controls for wind, water, fauna, chimes & glider.',
        category: 'audio-captions',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+]',
      },
      {
        id: 'sound-mixer',
        flag: 'sound-mixer',
        label: 'Soundscape Stem Mixer',
        description: 'Visual per-stem level meters & live acoustic environment inspection.',
        category: 'audio-captions',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+4',
      },

      // 4. HUD & Comfort
      {
        id: 'contextual-hud',
        flag: 'contextual-hud',
        label: 'Contextual Auto-HUD',
        description:
          'Hides dormant telemetry panels until weather, caves or craft make them active.',
        category: 'hud-comfort',
        defaultOn: true,
        applyMode: 'live',
        shortcut: 'Alt+Shift+K',
      },
      {
        id: 'ui-adaptive-scrim',
        flag: 'ui-adaptive-scrim',
        label: 'Adaptive HUD Scrim',
        description: 'Automatically adapts panel opacity across night, dusk & noon glare.',
        category: 'hud-comfort',
        defaultOn: true,
        applyMode: 'live',
      },
      {
        id: 'controls-guide',
        flag: 'controls-guide',
        label: 'Controls Quick-Reference',
        description: 'Compact ? shortcut pill showing Keyboard, Touch & Gamepad bindings.',
        category: 'hud-comfort',
        defaultOn: true,
        applyMode: 'live',
        shortcut: '?',
      },
      {
        id: 'a11y-settings',
        flag: 'a11y-settings',
        label: 'Accessibility & Comfort Tokens',
        description: 'Applies persisted UI scale, contrast, reduced motion & aim assist tokens.',
        category: 'hud-comfort',
        defaultOn: true,
        applyMode: 'live',
      },
      {
        id: 'keyboard-lock',
        flag: 'keyboard-lock',
        label: 'Fullscreen Escape Menu Lock',
        description:
          'Locks Esc during Fullscreen + Pointer Lock so quick Esc taps open Options instead of exiting fullscreen.',
        category: 'hud-comfort',
        defaultOn: true,
        applyMode: 'live',
      },
      {
        id: 'gamepad-haptics',
        flag: 'gamepad-haptics',
        label: 'Gamepad Rumble Haptics',
        description:
          'Subtle dual-rumble pulses on craft boost, touchdown, thermals & digging (off with Reduced Motion).',
        category: 'hud-comfort',
        defaultOn: true,
        applyMode: 'live',
      },
      {
        id: 'perf-profiler',
        flag: 'perf-profiler',
        label: 'FPS & Perf HUD',
        description:
          'Live 300-frame sparkline, p50/p95/p99 hitch monitor, GPU pass bars & JSON copy.',
        category: 'hud-comfort',
        defaultOn: false,
        applyMode: 'live',
        shortcut: 'Alt+Shift+O',
      },
    ] satisfies OptionToggleDefinition[]
  ).map((item) => Object.freeze(item)),
);

const CATALOG_BY_FLAG = new Map(OPTION_TOGGLE_CATALOG.map((item) => [item.flag, item]));
const SEARCH_HAYSTACK = new Map(
  OPTION_TOGGLE_CATALOG.map((item) => [
    item,
    `${item.label} ${item.description} ${item.flag} ${item.category} ${item.shortcut ?? ''}`.toLowerCase(),
  ]),
);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_FLAG_RE = /^[a-z0-9-]+$/;

export const DEFAULT_CAMERA_FOV_DEG = 80;
export const MIN_CAMERA_FOV_DEG = 50;
export const MAX_CAMERA_FOV_DEG = 110;
export const CAMERA_FOV_CHANGE_EVENT = 'arcward:camera-fov';

/** Clamps a horizontal camera field of view (degrees) into `[50, 110]` (fallback `80`). */
export function clampCameraFovDeg(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_CAMERA_FOV_DEG;
  return Math.round(Math.min(MAX_CAMERA_FOV_DEG, Math.max(MIN_CAMERA_FOV_DEG, raw)));
}

export interface OptionsPreferences {
  readonly version: 1;
  /** Per-flag user overrides (`true` = enabled by user, `false` = disabled by user). */
  readonly flagOverrides: Readonly<Record<string, boolean>>;
  /** Quick master audio mute managed alongside `arcward.a11y.v1` gain sliders. */
  readonly audioMuted: boolean;
  /** Resting horizontal camera FOV in degrees at 16:9 (`50..110`, default `80`, #4857). */
  readonly fovDeg: number;
  readonly lifeDensity?: import('./life-density.ts').LifeDensityMode;
}

export const DEFAULT_OPTIONS_PREFERENCES: OptionsPreferences = Object.freeze({
  version: 1,
  flagOverrides: Object.freeze({}),
  audioMuted: false,
  fovDeg: DEFAULT_CAMERA_FOV_DEG,
  lifeDensity: 'serene',
});

/** Normalizes untrusted or partial stored preferences safely (zero prototype pollution). */
export function normalizeOptionsPreferences(raw: unknown): OptionsPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return DEFAULT_OPTIONS_PREFERENCES;
  }
  const obj = raw as Record<string, unknown>;
  const flagOverrides: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
  const rawOverrides = Object.hasOwn(obj, 'flagOverrides') ? obj.flagOverrides : undefined;
  if (rawOverrides && typeof rawOverrides === 'object' && !Array.isArray(rawOverrides)) {
    for (const [key, val] of Object.entries(rawOverrides as Record<string, unknown>)) {
      const clean = key.trim().toLowerCase();
      if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(clean)) continue;
      if (!VALID_FLAG_RE.test(clean) || typeof val !== 'boolean') continue;
      flagOverrides[clean] = val;
    }
  }
  const plainOverrides: Record<string, boolean> = {};
  for (const k of Object.keys(flagOverrides).sort()) {
    plainOverrides[k] = Boolean(flagOverrides[k]);
  }
  const rawAudioMuted = Object.hasOwn(obj, 'audioMuted') ? obj.audioMuted : undefined;
  const density = Object.hasOwn(obj, 'lifeDensity') ? obj.lifeDensity : undefined;
  const rawFovDeg = Object.hasOwn(obj, 'fovDeg') ? obj.fovDeg : undefined;
  return Object.freeze({
    version: 1,
    flagOverrides: Object.freeze(plainOverrides),
    audioMuted: rawAudioMuted === true,
    fovDeg: clampCameraFovDeg(rawFovDeg),
    lifeDensity: density === 'minimal' || density === 'rich' ? density : 'serene',
  });
}

/** Reads persisted `arcward.options.v1` preferences safely (never throws in SSR / private browsing). */
export function loadOptionsPreferences(
  storage?: Pick<Storage, 'getItem'> | null,
): OptionsPreferences {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.getItem !== 'function') return DEFAULT_OPTIONS_PREFERENCES;
  try {
    const raw = target.getItem(OPTIONS_STORAGE_KEY);
    if (!raw) return DEFAULT_OPTIONS_PREFERENCES;
    return normalizeOptionsPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_OPTIONS_PREFERENCES;
  }
}

/** Keys the Drawer owns inside the shared `arcward.options.v1` object. */
const DRAWER_PREFERENCE_KEYS: ReadonlySet<string> = new Set([
  'version',
  'flagOverrides',
  'audioMuted',
  'fovDeg',
  'lifeDensity',
]);
/** Same cap as the ⚙ Options panel uses for this key; larger blobs are treated as corrupt. */
const MAX_SHARED_OPTIONS_BYTES = 16 * 1024;

/**
 * Keys other writers keep in `arcward.options.v1` (the ⚙ Options panel stores quality, UI
 * scale, FPS counter and audio there). Read back so a Drawer save never erases them (#4741).
 */
function readForeignOptionKeys(target: Partial<Pick<Storage, 'getItem'>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof target.getItem !== 'function') return out;
  try {
    const raw = target.getItem(OPTIONS_STORAGE_KEY);
    if (!raw || raw.length > MAX_SHARED_OPTIONS_BYTES) return out;
    const prev: unknown = JSON.parse(raw);
    if (!prev || typeof prev !== 'object' || Array.isArray(prev)) return out;
    for (const [key, value] of Object.entries(prev as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(key) || DRAWER_PREFERENCE_KEYS.has(key)) continue;
      out[key] = value;
    }
  } catch {
    // Corrupt shared data: drop it and write the Drawer's own keys only.
  }
  return out;
}

/**
 * Writes normalized preferences safely to storage, keeping keys owned by the ⚙ Options panel.
 * Returns false if storage rejects.
 */
export function saveOptionsPreferences(
  prefs: OptionsPreferences,
  storage?: (Pick<Storage, 'setItem'> & Partial<Pick<Storage, 'getItem'>>) | null,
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
    const merged = Object.assign(readForeignOptionKeys(target), normalizeOptionsPreferences(prefs));
    target.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(merged));
    return true;
  } catch {
    return false;
  }
}

/** True when `requested` explicitly opts out of `flag` via `no-<flag>` or `-<flag>`. */
export function isOptionOptedOut(requested: ReadonlySet<string>, flag: string): boolean {
  return requested.has(`no-${flag}`) || requested.has(`-${flag}`);
}

/**
 * Resolves the effective boolean state for a catalog flag, honoring URL overrides first
 * (`?flags=name` or `?flags=no-name` / `-name`), then persisted `localStorage` overrides,
 * then `app.flags` runtime state, and finally the catalog's `defaultOn`.
 */
export function resolveEffectiveOptionEnabled(
  flag: string,
  prefs: OptionsPreferences,
  urlRequested: ReadonlySet<string>,
  activeAppFlags: ReadonlySet<string>,
): boolean {
  if (urlRequested.has(flag)) return true;
  if (isOptionOptedOut(urlRequested, flag)) return false;
  const override = Object.hasOwn(prefs.flagOverrides, flag) ? prefs.flagOverrides[flag] : undefined;
  if (typeof override === 'boolean') return override;
  if (activeAppFlags.has(flag)) return true;
  const entry = CATALOG_BY_FLAG.get(flag);
  return entry?.defaultOn === true;
}

/**
 * Computes the Wave 1 default-on core flags + user-enabled `localStorage` live flags to hydrate
 * on boot without duplicating flags already active in `activeAppFlags` or disabled via `?flags=no-<name>`.
 */
export function resolveWave1BootFlags(
  search: string,
  prefs: OptionsPreferences,
  activeAppFlags: readonly string[] = [],
): string[] {
  const urlRequested = parseFlags(search);
  const activeSet = new Set(activeAppFlags);
  const candidates = new Set<string>(WAVE1_GRADUATED_CORE_FLAGS);
  for (const [k, v] of Object.entries(prefs.flagOverrides)) {
    if (v === true) candidates.add(k);
  }
  const out: string[] = [];
  for (const flag of candidates) {
    if (flag === OPTIONS_DRAWER_FLAG) continue;
    if (activeSet.has(flag)) continue;
    if (isOptionOptedOut(urlRequested, flag)) continue;
    const override = Object.hasOwn(prefs.flagOverrides, flag)
      ? prefs.flagOverrides[flag]
      : undefined;
    if (override === false) continue;
    if (override === true || WAVE1_CORE_SET.has(flag)) {
      out.push(flag);
    }
  }
  return out.sort();
}

/**
 * Computes all Wave 1–3 default-on graduated core flags + user-enabled `localStorage` live flags
 * to hydrate on boot without duplicating flags already active in `activeAppFlags` or disabled via
 * `?flags=no-<name>` / `-<name>`.
 */
export function resolveGraduatedBootFlags(
  search: string,
  prefs: OptionsPreferences,
  activeAppFlags: readonly string[] = [],
): string[] {
  const urlRequested = parseFlags(search);
  const activeSet = new Set(activeAppFlags);
  const candidates = new Set<string>(GRADUATED_CORE_FLAGS);
  for (const [k, v] of Object.entries(prefs.flagOverrides)) {
    if (v === true) candidates.add(k);
  }
  const out: string[] = [];
  for (const flag of candidates) {
    if (flag === OPTIONS_DRAWER_FLAG) continue;
    if (activeSet.has(flag)) continue;
    if (isOptionOptedOut(urlRequested, flag)) continue;
    const override = Object.hasOwn(prefs.flagOverrides, flag)
      ? prefs.flagOverrides[flag]
      : undefined;
    if (override === false) continue;
    if (override === true || GRADUATED_CORE_SET.has(flag)) {
      out.push(flag);
    }
  }
  return out.sort();
}

function getSearchHaystack(item: OptionToggleDefinition): string {
  const cached = SEARCH_HAYSTACK.get(item);
  if (cached !== undefined) return cached;
  return `${item.label} ${item.description} ${item.flag} ${item.category} ${item.shortcut ?? ''}`.toLowerCase();
}

function matchesTokens(item: OptionToggleDefinition, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = getSearchHaystack(item);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok && !hay.includes(tok)) return false;
  }
  return true;
}

/** Filters `OPTION_TOGGLE_CATALOG` by category and/or search query cleanly. */
export function filterOptionCatalog(
  query: string,
  category?: OptionCategoryId | 'all',
  catalog: readonly OptionToggleDefinition[] = OPTION_TOGGLE_CATALOG,
): OptionToggleDefinition[] {
  const cleanQuery = query.trim().toLowerCase();
  const tokens = cleanQuery.length > 0 ? cleanQuery.split(/\s+/).filter(Boolean) : [];
  const out: OptionToggleDefinition[] = [];
  for (let i = 0; i < catalog.length; i++) {
    const item = catalog[i];
    if (!item) continue;
    if (category && category !== 'all' && item.category !== category) continue;
    if (!matchesTokens(item, tokens)) continue;
    out.push(item);
  }
  return out;
}

/** Computes live category match counts for badge rendering in a single pass. */
export function countOptionsByCategory(
  query: string,
  catalog: readonly OptionToggleDefinition[] = OPTION_TOGGLE_CATALOG,
): Readonly<Record<OptionCategoryId | 'all', number>> {
  const cleanQuery = query.trim().toLowerCase();
  const tokens = cleanQuery.length > 0 ? cleanQuery.split(/\s+/).filter(Boolean) : [];
  let all = 0;
  let worldVisuals = 0;
  let craftExploration = 0;
  let audioCaptions = 0;
  let hudComfort = 0;
  for (let i = 0; i < catalog.length; i++) {
    const item = catalog[i];
    if (!item || !matchesTokens(item, tokens)) continue;
    all += 1;
    if (item.category === 'world-visuals') worldVisuals += 1;
    else if (item.category === 'craft-exploration') craftExploration += 1;
    else if (item.category === 'audio-captions') audioCaptions += 1;
    else if (item.category === 'hud-comfort') hudComfort += 1;
  }
  return Object.freeze({
    all,
    'world-visuals': worldVisuals,
    'craft-exploration': craftExploration,
    'audio-captions': audioCaptions,
    'hud-comfort': hudComfort,
  });
}

/** Returns updated preferences with all 10 `#2330` Field Exploration Pack tools toggled. */
export function buildFieldPackOverrides(
  prefs: OptionsPreferences,
  enabled = true,
): OptionsPreferences {
  const nextOverrides: Record<string, boolean> = { ...prefs.flagOverrides };
  for (const flag of FIELD_EXPLORATION_PACK_FLAGS) {
    nextOverrides[flag] = enabled;
  }
  return normalizeOptionsPreferences({
    ...prefs,
    flagOverrides: nextOverrides,
  });
}

/** True when all 10 `#2330` Field Exploration Pack instruments are effectively enabled. */
export function isFieldPackFullyEnabled(
  prefs: OptionsPreferences,
  urlRequested: ReadonlySet<string>,
  activeAppFlags: ReadonlySet<string>,
): boolean {
  for (const flag of FIELD_EXPLORATION_PACK_FLAGS) {
    if (!resolveEffectiveOptionEnabled(flag, prefs, urlRequested, activeAppFlags)) {
      return false;
    }
  }
  return true;
}

/** Returns updated preferences with all 6 `#173` Ring-Native Travel Mechanics toggled. */
export function setRingTravelPackEnabled(
  prefs: OptionsPreferences,
  enabled = true,
): OptionsPreferences {
  const nextOverrides: Record<string, boolean> = { ...prefs.flagOverrides };
  for (const flag of RING_TRAVEL_PACK_FLAGS) {
    nextOverrides[flag] = enabled;
  }
  return normalizeOptionsPreferences({
    ...prefs,
    flagOverrides: nextOverrides,
  });
}

/** Counts how many of the 6 `#173` Ring-Native Travel Mechanics are effectively enabled. */
export function countRingTravelPackEnabled(
  prefs: OptionsPreferences,
  urlRequested: ReadonlySet<string>,
  activeAppFlags: ReadonlySet<string>,
): number {
  let count = 0;
  for (const flag of RING_TRAVEL_PACK_FLAGS) {
    if (resolveEffectiveOptionEnabled(flag, prefs, urlRequested, activeAppFlags)) {
      count += 1;
    }
  }
  return count;
}

/** True when all 6 `#173` Ring-Native Travel Mechanics are effectively enabled. */
export function isRingTravelPackEnabled(
  prefs: OptionsPreferences,
  urlRequested: ReadonlySet<string>,
  activeAppFlags: ReadonlySet<string>,
): boolean {
  return (
    countRingTravelPackEnabled(prefs, urlRequested, activeAppFlags) ===
    RING_TRAVEL_PACK_FLAGS.length
  );
}

/**
 * Computes the target `?flags=` token list for a reload-required option change while
 * preserving active flags not managed by the Options Drawer and setting explicit `no-<flag>`
 * opt-outs for disabled default-on flags.
 */
export function buildOptionsReloadFlagList(
  currentSearch: string,
  activeAppFlags: readonly string[],
  prefs: OptionsPreferences,
): string[] {
  const urlRequested = parseFlags(currentSearch);
  const next = new Set<string>();

  for (const raw of urlRequested) {
    if (!raw) continue;
    if (raw.startsWith('no-') || raw.startsWith('-')) {
      const stripped = raw.startsWith('no-') ? raw.slice(3) : raw.slice(1);
      if (Object.hasOwn(prefs.flagOverrides, stripped)) continue;
    } else if (Object.hasOwn(prefs.flagOverrides, raw)) {
      continue;
    }
    next.add(raw);
  }

  for (const active of activeAppFlags) {
    if (!Object.hasOwn(prefs.flagOverrides, active)) {
      next.add(active);
    }
  }

  for (const [flag, enabled] of Object.entries(prefs.flagOverrides)) {
    const entry = CATALOG_BY_FLAG.get(flag);
    if (enabled) {
      next.delete(`no-${flag}`);
      next.delete(`-${flag}`);
      next.add(flag);
    } else {
      next.delete(flag);
      if (entry?.defaultOn) {
        next.add(`no-${flag}`);
      }
    }
  }

  return Array.from(next).sort();
}
