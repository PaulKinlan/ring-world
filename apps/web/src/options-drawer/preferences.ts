// Persistent Options Drawer preferences & categorized feature catalog for Wave 1–3 Flag Graduation
// & Field Exploration Pack (#2330, decision 2026-12-09-graduate-flags-to-core-with-options).
// Pure, SSR/private-browsing safe, zero eager heavy-package imports.
import { parseFlags } from '@arcward/core';
import {
  FIELD_EXPLORATION_PACK_FLAGS,
  GRADUATED_CORE_FLAGS,
  LIVING_RING_OPTION_FLAGS,
  LIVING_RING_OPTION_SET,
  RING_TRAVEL_PACK_FLAGS,
  WAVE1_GRADUATED_CORE_FLAGS,
  WAVE2_GRADUATED_CORE_FLAGS,
  WAVE3_GRADUATED_CORE_FLAGS,
} from './packs.ts';
import {
  CAMERA_FOV_CHANGE_EVENT,
  clampCameraFovDeg,
  DEFAULT_CAMERA_FOV_DEG,
  DEFAULT_OPTIONS_PREFERENCES,
  loadOptionsPreferences,
  MAX_CAMERA_FOV_DEG,
  MIN_CAMERA_FOV_DEG,
  normalizeOptionsPreferences,
  OPTIONS_STORAGE_KEY,
  type OptionsPreferences,
  saveOptionsPreferences,
} from './storage.ts';

export {
  CAMERA_FOV_CHANGE_EVENT,
  clampCameraFovDeg,
  DEFAULT_CAMERA_FOV_DEG,
  DEFAULT_OPTIONS_PREFERENCES,
  FIELD_EXPLORATION_PACK_FLAGS,
  GRADUATED_CORE_FLAGS,
  LIVING_RING_OPTION_FLAGS,
  loadOptionsPreferences,
  MAX_CAMERA_FOV_DEG,
  MIN_CAMERA_FOV_DEG,
  normalizeOptionsPreferences,
  OPTIONS_STORAGE_KEY,
  type OptionsPreferences,
  RING_TRAVEL_PACK_FLAGS,
  saveOptionsPreferences,
  WAVE1_GRADUATED_CORE_FLAGS,
  WAVE2_GRADUATED_CORE_FLAGS,
  WAVE3_GRADUATED_CORE_FLAGS,
};

export const OPTIONS_DRAWER_FLAG = 'options-drawer';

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
        id: 'fauna',
        flag: 'fauna',
        label: 'Ring-Native Wildlife (Fauna)',
        description:
          'Procedural boid herds, local terrain steering (< 400 m) & spatial wildlife calls.',
        category: 'world-visuals',
        defaultOn: true,
        applyMode: 'reload',
      },
      {
        id: 'season-look',
        flag: 'season-look',
        label: 'Seasonal Surface Look',
        description: 'Year-round seasonal colour progression across trees, grass, ground & water.',
        category: 'world-visuals',
        defaultOn: true,
        applyMode: 'reload',
      },
      {
        id: 'caves-lighting',
        flag: 'caves-lighting',
        label: 'Caves Lighting & Starwell Shafts',
        description:
          'Skylight/starwell shafts inside caves, subterranean enclosure lighting & suit headlamp (Shift+C).',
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
        defaultOn: true,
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

/** True when `requested` explicitly opts out of `flag` via `no-<flag>` or `-<flag>`. */
export function isOptionOptedOut(requested: ReadonlySet<string>, flag: string): boolean {
  return requested.has(`no-${flag}`) || requested.has(`-${flag}`);
}

/** True when `flag` is an M3 Living Ring default suppressed by `?flags=no-living-ring` or `no-render-hifi`. */
export function isLivingRingOptedOutByUmbrella(
  requested: ReadonlySet<string>,
  flag: string,
): boolean {
  if (!LIVING_RING_OPTION_SET.has(flag)) return false;
  if (isOptionOptedOut(requested, 'living-ring')) return true;
  return !requested.has('render-hifi') && isOptionOptedOut(requested, 'render-hifi');
}

export interface ResolveEffectiveOptionOptions {
  readonly lowStart?: boolean;
  readonly pendingReloadFlags?: ReadonlySet<string>;
}

/**
 * Resolves the effective boolean state for a catalog flag, honoring explicit URL overrides first
 * (`?flags=name` or `?flags=no-name` / `-name`), umbrella opt-outs (`no-living-ring`) & low-start
 * skips (`?q=low`), then persisted `localStorage` overrides, `app.flags`, and catalog `defaultOn`.
 */
export function resolveEffectiveOptionEnabled(
  flag: string,
  prefs: OptionsPreferences,
  urlRequested: ReadonlySet<string>,
  activeAppFlags: ReadonlySet<string>,
  options?: ResolveEffectiveOptionOptions,
): boolean {
  if (urlRequested.has(flag)) return true;
  if (isOptionOptedOut(urlRequested, flag)) return false;
  const skippedByBootContext =
    isLivingRingOptedOutByUmbrella(urlRequested, flag) ||
    (options?.lowStart === true && LIVING_RING_OPTION_SET.has(flag));
  if (
    skippedByBootContext &&
    !activeAppFlags.has(flag) &&
    !options?.pendingReloadFlags?.has(flag)
  ) {
    return false;
  }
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

export interface BuildOptionsReloadFlagListOptions {
  readonly lowStart?: boolean;
  readonly pendingReloadFlags?: ReadonlySet<string>;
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
  options?: BuildOptionsReloadFlagListOptions,
): string[] {
  const urlRequested = parseFlags(currentSearch);
  const activeSet = new Set(activeAppFlags);
  const next = new Set<string>();

  for (const raw of urlRequested) {
    if (!raw) continue;
    if (raw.startsWith('no-') || raw.startsWith('-')) {
      const stripped = raw.startsWith('no-') ? raw.slice(3) : raw.slice(1);
      if (
        Object.hasOwn(prefs.flagOverrides, stripped) ||
        options?.pendingReloadFlags?.has(stripped)
      ) {
        continue;
      }
    } else if (Object.hasOwn(prefs.flagOverrides, raw) || options?.pendingReloadFlags?.has(raw)) {
      continue;
    }
    next.add(raw);
  }

  for (const active of activeAppFlags) {
    if (!Object.hasOwn(prefs.flagOverrides, active) && !options?.pendingReloadFlags?.has(active)) {
      next.add(active);
    }
  }

  for (const [flag, enabled] of Object.entries(prefs.flagOverrides)) {
    const entry = CATALOG_BY_FLAG.get(flag);
    const skippedLivingRing =
      options !== undefined &&
      LIVING_RING_OPTION_SET.has(flag) &&
      (options.lowStart === true || isLivingRingOptedOutByUmbrella(urlRequested, flag));
    if (enabled) {
      // Preserve ?q=low or ?flags=no-living-ring skips unless this flag was active or toggled in-session.
      if (
        skippedLivingRing &&
        !urlRequested.has(flag) &&
        !activeSet.has(flag) &&
        !options.pendingReloadFlags?.has(flag)
      ) {
        continue;
      }
      next.delete(`no-${flag}`);
      next.delete(`-${flag}`);
      next.add(flag);
    } else {
      next.delete(flag);
      if (entry?.defaultOn && !skippedLivingRing) {
        next.add(`no-${flag}`);
      }
    }
  }

  return Array.from(next).sort();
}
