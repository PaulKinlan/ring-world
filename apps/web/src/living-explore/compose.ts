// Curated `?flags=living-explore` umbrella preset composition (Living Explore v7).
// Pure, deterministic flag planner: composes the verified exploration core stack + 67 lightweight
// zero-HUD world-life & atmospheric spectacles, curated quick-themes, strictly honors `no-<flag>`
// / `-<flag>` opt-outs, deduplicates against explicit & default flags, and safely skips any
// unregistered flag via `flagByName()`.
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { AppOptions } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling the curated Living Explore bundle (`?flags=living-explore`). */
export const LIVING_EXPLORE_FLAG = 'living-explore';

/**
 * Debug cyan landmark banner flag — intentionally excluded from default `LIVING_EXPLORE_FLAGS`
 * (fixes `@visual-qa` `#3119` Catch #3 bottom-center collision with `Captions: On`) and exposed
 * strictly as an opt-in Debug toggle in the Explore Modes drawer.
 */
export const DEBUG_NOTABLE_FEATURES_FLAG = 'worldgen-notable-features';

/** True when `requested` explicitly opts out of `flag` via `no-<flag>` or `-<flag>`. */
function isOptedOut(requested: ReadonlySet<string>, flag: string): boolean {
  return requested.has(`no-${flag}`) || requested.has(`-${flag}`);
}

/**
 * Eagerly discovers sibling `src/flags/*.ts` modules while strictly excluding `living-explore.ts`
 * itself so the module graph stays 100% acyclic with `skeleton/flags.ts`.
 */
const siblingFlagModules = import.meta.glob<FeatureFlag>(
  [
    '../flags/*.ts',
    '!../flags/*.test.ts',
    '!../flags/*.browser.test.ts',
    '!../flags/living-explore.ts',
  ],
  { eager: true, import: 'default' },
);

/** Returns all registered sibling web `FeatureFlag` modules (excluding `living-explore`). */
export function discoverSiblingFlags(): FeatureFlag[] {
  const out: FeatureFlag[] = [];
  for (const mod of Object.values(siblingFlagModules)) {
    if (mod && typeof mod === 'object' && typeof mod.name === 'string') {
      out.push(mod);
    }
  }
  return out;
}

/**
 * Safe runtime lookup for a sibling web flag by canonical name (`living-explore` itself is
 * excluded so callers never recurse). Returns `undefined` if the flag is not yet registered on
 * `main`, allowing Living Explore v3 to skip unmerged features without coupling.
 */
export function flagByName(
  name: string,
  registeredFlags: readonly FeatureFlag[] = discoverSiblingFlags(),
): FeatureFlag | undefined {
  if (!name || name === LIVING_EXPLORE_FLAG) return undefined;
  for (const f of registeredFlags) {
    if (f && typeof f.name === 'string' && f.name === name) {
      return f;
    }
  }
  return undefined;
}

/**
 * Lightweight, always-safe zero-HUD world-life & atmospheric spectacles included directly in
 * default `?flags=living-explore` (Living Explore v7 — 67 passes). Every flag maps to a live
 * auto-discovered `packages/render/src/<name>/pass.ts` pass activated directly via
 * `opts.workerFlags -> app.ts -> render.send({ type: 'init', flags }) -> enabledPasses()`
 * (zero extra HUD widgets, zero layout overlap, coalesced Metal 3 render passes with strict
 * 0-draw fast-skips outside their active time/biome/altitude).
 */
export const LIVING_EXPLORE_DEFAULT_SPECTACLES: readonly string[] = [
  // v5 core 30 zero-HUD spectacles
  'arch-optics',
  'sun-shafts',
  'shore-glow',
  'hero-landmarks',
  'sky-flocks',
  'sea-traffic',
  'coastal-surf',
  'habitat-lights',
  'geothermal-plumes',
  'valley-mist',
  'ice-halo',
  'galactic-band',
  'noctilucent',
  'cloud-glory',
  'sky-rainbow',
  'cloud-virga',
  'reef-shoals',
  'airglow-limb',
  'wingtip-trails',
  'water-caustics',
  'sand-devils',
  'nacreous-clouds',
  'iceberg-drift',
  'lenticular-caps',
  'cylinder-cityglow',
  'ocean-spouts',
  'kelp-forest',
  'sun-glitter',
  'fog-bow',
  'canopy-mist',
  // v6 Wave 600–700 verified zero-HUD spectacles (+29 -> 59 total)
  'diamond-dust',
  'anticrepuscular-rays',
  'volcanic-embers',
  'zodiacal-band',
  'blossom-drift',
  'sea-phosphor',
  'halo-sundogs',
  'circumzenithal-arc',
  'cliff-spray',
  'noctilucent-clouds',
  'cloud-lightning',
  'river-rapids',
  'dune-saltation',
  'oneill-mirror-glint',
  'solar-corona',
  'ocean-dolphins',
  'glacier-calving',
  'arch-earthshine',
  'endcap-veil',
  'subsun-glint',
  'green-flash',
  'lagoon-manta',
  'canyon-swifts',
  'alpine-spindrift',
  'axial-beams',
  'meadow-fireflies',
  'salt-mirage',
  'sun-pillars',
  'twilight-arch',
  // v7 Wave 700+ verified zero-HUD spectacles (+8 -> 67 total)
  'lagoon-shafts',
  'canopy-spores',
  'canyon-shimmer',
  'gegenschein',
  'eclipse-corona',
  'brash-ice',
  'reef-jellyfish',
  'lagoon-turtles',
  // v8 M3/M4/M6 freshly wired zero-HUD render spectacles (+6 -> 73 total)
  'builders-gate',
  'rim-launch-plumes',
  'orbital-relays',
  'migration-flocks',
  'rim-wall-plumes',
  'cloud-glories',
];

/**
 * Curated 85-flag "Living Explore v7" core game bundle:
 * ergonomic interaction, brisk traversal, adaptive controls guide, contextual auto-HUD,
 * accessibility settings, adaptive contrast scrim, Tool Dock, Flag Hub, coupled living weather,
 * adaptive Audio Director + soundscape/ambience/stings, First Light, Photo Mode, Atlas & Survey,
 * plus all 67 lightweight always-safe zero-HUD world-life & atmospheric spectacles live on `main`.
 *
 * `worldgen-notable-features` remains excluded by default (opt-in Debug toggle) so the debug cyan
 * banner never collides with `Captions: On`, and HUD tools (`ring-atlas`, `scenic-tour`,
 * `photo-studio`, `ring-minimap`, `field-guide`, `soaring-hud`, `sound-mixer`, `audio-compass`,
 * `agent-explorer`, `mcp-connect`) stay cleanly toggleable in the categorized drawer so the
 * default screen remains 100% uncluttered.
 */
export const LIVING_EXPLORE_FLAGS: readonly string[] = [
  'interaction-v2',
  'traversal-feel',
  'controls-guide',
  'contextual-hud',
  'a11y-settings',
  'ui-adaptive-scrim',
  'ui-tool-dock',
  'flag-hub',
  'weather-coupled',
  'audio-director',
  'audio-ambience',
  'audio-soundscape',
  'audio-stings',
  'first-light',
  'photo-mode',
  'app-atlas-store',
  'ui-atlas-and-waypoints',
  'ui-survey-callouts',
  ...LIVING_EXPLORE_DEFAULT_SPECTACLES,
];

const LIVING_EXPLORE_BUNDLE_SET: ReadonlySet<string> = new Set(LIVING_EXPLORE_FLAGS);

/**
 * Confirmed merged flags that take effect directly in `@arcward/sim` / `@arcward/render` workers
 * via auto-discovered `packages/render/src/<name>/pass.ts` without requiring a dedicated
 * `apps/web/src/flags/<name>.ts` wrapper.
 */
export const LIVING_EXPLORE_WORKER_FLAGS: ReadonlySet<string> = new Set([
  'traversal-feel',
  ...LIVING_EXPLORE_DEFAULT_SPECTACLES,
]);

export interface ExploreModePreset {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly flags: readonly string[];
}

/** Four curated one-click Preset Packs displayed at the top of the Living Explore v7 drawer. */
export const EXPLORE_PRESET_PACKS: readonly ExploreModePreset[] = [
  {
    id: 'cinematic-explore',
    label: 'Cinematic Explore',
    summary:
      'Living Explore + HiFi optics, all 73 zero-HUD living sky/sea/shore/habitat spectacles & thermals.',
    flags: [
      LIVING_EXPLORE_FLAG,
      'render-hifi',
      'atmo-hifi',
      'sky-delighters',
      'weather-coupled',
      'audio-director',
      'contextual-hud',
      'thermal-plumes',
      ...LIVING_EXPLORE_DEFAULT_SPECTACLES,
    ],
  },
  {
    id: 'oneill-habitat-lab',
    label: "O'Neill Habitat Lab",
    summary:
      'Living Explore + World Lab, O’Neill optics, cylinder cityglow, mirror glint, axial beams, endcap veil, telemetry, mini-map, 3D craft & thermals.',
    flags: [
      LIVING_EXPLORE_FLAG,
      'world-lab',
      'oneill-cylinder',
      'habitat-telemetry',
      'soaring-hud',
      'ring-minimap',
      'habitat-lights',
      'cylinder-cityglow',
      'oneill-mirror-glint',
      'axial-beams',
      'endcap-veil',
      'arch-earthshine',
      'geothermal-plumes',
      'models',
      'craft',
      'ring-thermals',
    ],
  },
  {
    id: 'ai-explorers-shared',
    label: 'AI Explorers & Shared',
    summary:
      'Living Explore + WebMCP, Invite AI Agent, AI companions, avatars, live presence, shared edits & directory.',
    flags: [
      LIVING_EXPLORE_FLAG,
      'webmcp',
      'mcp-connect',
      'agent-explorer',
      'explorer-avatars',
      'live-presence',
      'shared-edits',
      'shared-directory',
    ],
  },
  {
    id: 'photography-tour',
    label: 'Photography & Tour',
    summary:
      'Living Explore + Photo Studio, Scenic Flyover Tour, Field Guide, Ring Atlas, mini-map & golden-hour optics.',
    flags: [
      LIVING_EXPLORE_FLAG,
      'photo-studio',
      'photo-mode',
      'scenic-tour',
      'field-guide',
      'ring-atlas',
      'ring-minimap',
      'arch-optics',
      'sun-shafts',
      'anticrepuscular-rays',
      'twilight-arch',
      'green-flash',
      'halo-sundogs',
      'subsun-glint',
      'shore-glow',
      'hero-landmarks',
      'valley-mist',
      'noctilucent',
      'cloud-glory',
      'cloud-glories',
      'sky-rainbow',
      'sun-glitter',
      'fog-bow',
      'lenticular-caps',
      'alpine-spindrift',
      'canopy-mist',
      'lagoon-shafts',
      'eclipse-corona',
      'canopy-spores',
      'canyon-shimmer',
    ],
  },
];

/** Clean reset preset stripping all opt-in flags back to the bare M1.5 visual stack. */
export const BARE_MINIMAL_PRESET: ExploreModePreset = {
  id: 'bare-minimal',
  label: 'Bare Minimal',
  summary: 'Default M1.5 visual stack only — zero extra HUD panels or audio.',
  flags: [],
};

/** All selectable presets (the 4 headline Preset Packs plus the Bare Minimal reset). */
export const EXPLORE_MODE_PRESETS: readonly ExploreModePreset[] = [
  ...EXPLORE_PRESET_PACKS,
  BARE_MINIMAL_PRESET,
];

export type ExploreModeCategoryId =
  | 'traversal-controls'
  | 'atmosphere-world'
  | 'photography-tour'
  | 'ai-habitats'
  | 'debug';

export type SpectacleGroupId = 'all' | 'sky-optics' | 'ocean-coast' | 'terrain-flora' | 'habitat';

export interface SpectacleGroupFilterDef {
  readonly id: SpectacleGroupId;
  readonly label: string;
}

/** Quick-group filter pills displayed in the Living Explore v6 drawer. */
export const SPECTACLE_GROUP_FILTERS: readonly SpectacleGroupFilterDef[] = [
  { id: 'all', label: 'All' },
  { id: 'sky-optics', label: 'Sky & Optics' },
  { id: 'ocean-coast', label: 'Ocean & Coast' },
  { id: 'terrain-flora', label: 'Terrain & Flora' },
  { id: 'habitat', label: 'Habitat' },
];

export type SpectacleThemeId =
  | 'all-living'
  | 'oneill-solar-optics'
  | 'aurora-night-sky'
  | 'ocean-coastal-life'
  | 'alpine-glacial-volcanic'
  | 'coral-lagoon-woodland'
  | 'orbital-rim-megastructures';

export interface SpectacleThemeDef {
  readonly id: SpectacleThemeId;
  readonly label: string;
  readonly summary: string;
  readonly spectacles: readonly string[];
}

/** Seven curated Spectacle Mixer quick-themes (v7 core 6 + v8 Orbital & Rim Megastructures). */
export const SPECTACLE_THEMES: readonly SpectacleThemeDef[] = [
  {
    id: 'all-living',
    label: 'All Living',
    summary: 'Enable all 73 zero-HUD living sky, sea, terrain & habitat spectacles.',
    spectacles: LIVING_EXPLORE_DEFAULT_SPECTACLES,
  },
  {
    id: 'oneill-solar-optics',
    label: "O'Neill & Solar Optics",
    summary:
      'Solar halos, sundogs, eclipse corona, subsun, green flash & O’Neill mirror/axial optics.',
    spectacles: [
      'arch-optics',
      'sun-shafts',
      'ice-halo',
      'halo-sundogs',
      'circumzenithal-arc',
      'solar-corona',
      'eclipse-corona',
      'subsun-glint',
      'green-flash',
      'sun-pillars',
      'anticrepuscular-rays',
      'twilight-arch',
      'cloud-glory',
      'cloud-glories',
      'sky-rainbow',
      'fog-bow',
      'oneill-mirror-glint',
      'axial-beams',
      'endcap-veil',
      'cylinder-cityglow',
      'habitat-lights',
      'hero-landmarks',
    ],
  },
  {
    id: 'aurora-night-sky',
    label: 'Aurora & Night Sky',
    summary:
      'Galactic band, gegenschein, zodiacal glow, airglow, arch earthshine & dusk bioluminescence.',
    spectacles: [
      'galactic-band',
      'gegenschein',
      'zodiacal-band',
      'airglow-limb',
      'arch-earthshine',
      'noctilucent',
      'noctilucent-clouds',
      'nacreous-clouds',
      'twilight-arch',
      'cloud-lightning',
      'shore-glow',
      'sea-phosphor',
      'meadow-fireflies',
      'canopy-spores',
      'habitat-lights',
      'cylinder-cityglow',
      'volcanic-embers',
    ],
  },
  {
    id: 'ocean-coastal-life',
    label: 'Ocean & Coastal Life',
    summary:
      'Dolphins, sea turtles, jellyfish, lagoon light shafts, whale spouts, mantas, reefs, kelp & brash ice.',
    spectacles: [
      'shore-glow',
      'sea-phosphor',
      'sea-traffic',
      'coastal-surf',
      'cliff-spray',
      'reef-shoals',
      'water-caustics',
      'lagoon-shafts',
      'reef-jellyfish',
      'lagoon-turtles',
      'ocean-spouts',
      'ocean-dolphins',
      'lagoon-manta',
      'kelp-forest',
      'brash-ice',
      'sun-glitter',
      'sky-flocks',
      'green-flash',
    ],
  },
  {
    id: 'alpine-glacial-volcanic',
    label: 'Alpine, Glacial & Volcanic',
    summary:
      'Diamond dust, spindrift, glacier calving, brash ice, volcanic embers, canyon shimmer & dunes.',
    spectacles: [
      'diamond-dust',
      'alpine-spindrift',
      'glacier-calving',
      'iceberg-drift',
      'brash-ice',
      'lenticular-caps',
      'cloud-virga',
      'valley-mist',
      'river-rapids',
      'canyon-swifts',
      'canyon-shimmer',
      'geothermal-plumes',
      'volcanic-embers',
      'sand-devils',
      'dune-saltation',
      'salt-mirage',
      'blossom-drift',
      'canopy-mist',
      'canopy-spores',
    ],
  },
  {
    id: 'coral-lagoon-woodland',
    label: 'Coral Lagoons & Woodlands',
    summary:
      'Sunlit lagoon shafts, sea turtles, moon-jellyfish, gliding mantas, canopy spores, blossoms & shimmer.',
    spectacles: [
      'lagoon-shafts',
      'reef-jellyfish',
      'lagoon-turtles',
      'lagoon-manta',
      'reef-shoals',
      'water-caustics',
      'kelp-forest',
      'sun-glitter',
      'shore-glow',
      'canopy-spores',
      'canopy-mist',
      'blossom-drift',
      'meadow-fireflies',
      'canyon-shimmer',
      'sky-flocks',
      'migration-flocks',
    ],
  },
  {
    id: 'orbital-rim-megastructures',
    label: 'Orbital & Rim Megastructures',
    summary:
      'Builders’ Jump Gate, rim launch & rim-wall plumes, orbital relays, arch optics & O’Neill mirrors.',
    spectacles: [
      'builders-gate',
      'rim-launch-plumes',
      'rim-wall-plumes',
      'orbital-relays',
      'arch-optics',
      'arch-earthshine',
      'oneill-mirror-glint',
      'axial-beams',
      'endcap-veil',
      'hero-landmarks',
      'habitat-lights',
      'cylinder-cityglow',
      'cloud-glories',
    ],
  },
];

export interface ExploreModeModuleItem {
  readonly flag: string;
  readonly label: string;
  readonly summary: string;
  /** True when included in default `LIVING_EXPLORE_FLAGS`. */
  readonly defaultInBundle: boolean;
  /** Thematic spectacle/explorer group for quick-filter pills in the v5 drawer. */
  readonly spectacleGroup?: Exclude<SpectacleGroupId, 'all'>;
  /** True for opt-in diagnostic tools hidden from the default bundle. */
  readonly debug?: boolean;
}

export interface ExploreModeCategory {
  readonly id: ExploreModeCategoryId;
  readonly label: string;
  readonly items: readonly ExploreModeModuleItem[];
}

/**
 * Categorized Living Explore v3 drawer sections:
 * Traversal & Controls, Atmosphere & World, Photography, Atlas & Tour, AI Agents & Habitats,
 * and opt-in Debug. Every item is filtered via `flagByName()` (or `LIVING_EXPLORE_WORKER_FLAGS`)
 * so unmerged PR flags skip cleanly until they land on `main`.
 */
export const EXPLORE_MODE_CATEGORIES: readonly ExploreModeCategory[] = [
  {
    id: 'traversal-controls',
    label: 'Traversal & Controls',
    items: [
      {
        flag: 'interaction-v2',
        label: 'Ergonomic Interaction',
        summary: 'One-tap inspect, hover hints & pointer comfort.',
        defaultInBundle: true,
      },
      {
        flag: 'traversal-feel',
        label: 'Brisk Traversal',
        summary: 'Tuned acceleration, stride cadence & aerial momentum.',
        defaultInBundle: true,
      },
      {
        flag: 'controls-guide',
        label: 'Controls Guide (?)',
        summary: 'Adaptive keyboard, touch & gamepad reference overlay.',
        defaultInBundle: true,
      },
      {
        flag: 'contextual-hud',
        label: 'Contextual Auto-HUD',
        summary: 'Fades idle chrome quietly; hover or press Alt+Shift+K.',
        defaultInBundle: true,
      },
      {
        flag: 'ui-tool-dock',
        label: 'Tool Dock',
        summary: 'Compact quick-access switcher for exploration tools.',
        defaultInBundle: true,
      },
      {
        flag: 'a11y-settings',
        label: 'Accessibility Settings',
        summary: 'Hold-to-toggle, survey aim assist & one-handed presets.',
        defaultInBundle: true,
      },
      {
        flag: 'soaring-hud',
        label: 'Soaring Flight HUD',
        summary: 'Vertical variometer, thermal lift indicator & glide-ratio readout.',
        defaultInBundle: false,
      },
      {
        flag: 'offline-cache',
        label: 'Offline Cache & Resume',
        summary: 'Pre-warm static assets & quick-resume your last exploration spot.',
        defaultInBundle: false,
      },
    ],
  },
  {
    id: 'atmosphere-world',
    label: 'Atmosphere & World',
    items: [
      {
        flag: 'arch-optics',
        label: 'Arch Atmospheric Optics',
        summary: 'Overhead Ringworld ocean specular glints, twilight terminators & cloud bands.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'sun-shafts',
        label: 'Dawn/Dusk Sun-Shafts',
        summary: 'Golden-hour crepuscular light rays streaming past cliffs & ridges.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'ice-halo',
        label: '22° Solar Ice Halo',
        summary: 'High-altitude cirrus sundogs & crystalline ice-halo arcs.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'galactic-band',
        label: 'Galactic Star Band',
        summary: 'Luminous Milky Way nebula ribbon arcing across night skies.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'noctilucent',
        label: 'Noctilucent Twilight Clouds',
        summary: 'Electric-blue polar mesospheric ice ripples glowing at deep twilight.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'cloud-glory',
        label: 'Aviation Cloud Glory',
        summary: 'Anti-solar concentric diffraction corona ring over cloud decks.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'cloud-glories',
        label: 'Diffractive Cloud Glories',
        summary: 'Brocken-spectre optical cloud glory coronas above sunlit cloud layers.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'sky-rainbow',
        label: 'Prismatic Sky Rainbow',
        summary: "Double rain-bow arc & Alexander's dark band across sunlit showers.",
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'cloud-virga',
        label: 'Cloud Virga Curtains',
        summary: 'Trailing high-altitude precipitation & snow-fall curtains beneath clouds.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'airglow-limb',
        label: 'Nocturnal Airglow Limb',
        summary: 'Emerald-gold atmospheric airglow band hugging nightside horizons.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'wingtip-trails',
        label: 'Soaring Wingtip Trails',
        summary: 'Delicate high-altitude aerodynamic condensation ribbons in brisk flight.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'nacreous-clouds',
        label: 'Nacreous Mother-of-Pearl Clouds',
        summary: 'Iridescent stratospheric twilight clouds shimmering above cold latitudes.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'lenticular-caps',
        label: 'Orographic Lenticular Caps',
        summary: 'Layered wave-cloud lens caps hovering above alpine peaks & ridges.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'fog-bow',
        label: 'Pearlescent White Fogbow',
        summary: 'Broad ghostly high-altitude anti-solar cloudbow & supernumerary ring.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'diamond-dust',
        label: 'Polar Diamond Dust',
        summary: 'Twinkling sunlit ice-crystal micro-glints suspended in crisp cold air.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'anticrepuscular-rays',
        label: 'Anticrepuscular Rays',
        summary: 'Converging golden-violet twilight sun-shafts opposite the setting sun.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'zodiacal-band',
        label: 'Zodiacal Starlight Band',
        summary: 'Subtle ecliptic interplanetary dust glow arching across clear night skies.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'halo-sundogs',
        label: 'Parhelia Sundogs',
        summary: 'Luminous twin prismatic mock-suns flanking the 22° solar ice halo.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'circumzenithal-arc',
        label: 'Circumzenithal Arc',
        summary: 'Vivid inverted prismatic rainbow curving near the zenith above cirrus ice.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'noctilucent-clouds',
        label: 'Mesospheric Wave Clouds',
        summary: 'Deep-twilight electric-blue undulating noctilucent filaments at high altitude.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'cloud-lightning',
        label: 'Storm Cloud Lightning',
        summary: 'Distant heat-lightning sheet flashes pulsing inside towering storm decks.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'solar-corona',
        label: 'Solar Corona & Streamers',
        summary: 'Luminous pearlescent solar corona halo & equatorial helmet streamers.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'subsun-glint',
        label: 'Aviator Subsun Glint',
        summary: 'Shimmering horizontal ice-plate mirror glint glowing below the horizon.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'green-flash',
        label: 'Horizon Green Flash',
        summary: 'Brief emerald atmospheric refraction pulse at sunrise & sunset.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'sun-pillars',
        label: 'Solar Light Pillars',
        summary: 'Vertical amber-gold ice-crystal light columns rising above low suns.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'twilight-arch',
        label: 'Belt of Venus Twilight Arch',
        summary: 'Rose-indigo antitwilight arch & Earth-shadow band at dusk and dawn.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'gegenschein',
        label: 'Nocturnal Gegenschein Counterglow',
        summary: 'Faint oval deep-sky antisolar interplanetary dust counterglow at midnight.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'eclipse-corona',
        label: 'Shadow-Square Eclipse Corona',
        summary: 'Ringworld shadow-square eclipse diamond-ring glint & chromospheric rim.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'shore-glow',
        label: 'Bioluminescent Shore Glow',
        summary: 'Nocturnal cyan-teal shoreline surf & lagoon glow.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'sea-traffic',
        label: 'Coastal Sea Craft',
        summary: 'Distant ring-sea skiffs & wake ribbons across sunlit straits.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'coastal-surf',
        label: 'Coastal Breaking Surf',
        summary: 'Procedural shoreline foaming surf crests & sunlit sea-spray mist.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'reef-shoals',
        label: 'Shallow Coral Reef Shoals',
        summary: 'Turquoise sunlit reef shelves & coral lagoon shallows.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'water-caustics',
        label: 'Shallow Water Caustics',
        summary: 'Animated refracted sunlight caustic webs across clear seabeds.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'iceberg-drift',
        label: 'Polar Drift Icebergs',
        summary: 'Floating tabular glacial icebergs & sea-ice floes across cold seas.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'ocean-spouts',
        label: 'Ocean Whale Spouts',
        summary: 'Deep-ocean surfacing whale flukes & sunlit blow-spout mist plumes.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'kelp-forest',
        label: 'Coastal Kelp Forests',
        summary: 'Gently swaying underwater kelp fronds along rocky coastal shelves.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'sun-glitter',
        label: 'Ocean Sun Glitter Path',
        summary: 'Sparkling specular wave-crest sun path shimmering across open water.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'sea-phosphor',
        label: 'Sea Phosphor Swells',
        summary: 'Nocturnal bioluminescent dinoflagellate wave trails across dark bays.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'cliff-spray',
        label: 'Coastal Cliff Spray',
        summary: 'Surging white surf plumes exploding along steep coastal headlands.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'ocean-dolphins',
        label: 'Breaching Dolphin Pods',
        summary: 'Playful sunlit dolphin arcs & wakes cruising across coastal straits.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'glacier-calving',
        label: 'Glacier Calving Plumes',
        summary: 'Dramatic ice-shelf calving mist & drifting brash-ice trails.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'lagoon-manta',
        label: 'Lagoon Manta Rays',
        summary: 'Graceful gliding manta silhouettes beneath clear turquoise shallows.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'lagoon-shafts',
        label: 'Sunlit Lagoon Light Shafts',
        summary: 'Volumetric underwater sun-shafts streaming through clear coral-atoll lagoons.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'brash-ice',
        label: 'Glacial Fjord Brash Ice',
        summary: 'Floating proglacial lagoon & fjord brash-ice floes drifting off calving fronts.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'reef-jellyfish',
        label: 'Shallow Reef Moon-Jellyfish',
        summary: 'Translucent pulsing moon-jellyfish blooms gliding across turquoise coral reefs.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'lagoon-turtles',
        label: 'Atoll Gliding Sea Turtles',
        summary:
          'Sunlit sea turtles cruising effortlessly across turquoise reefs & coastal atolls.',
        defaultInBundle: true,
        spectacleGroup: 'ocean-coast',
      },
      {
        flag: 'sky-flocks',
        label: 'Soaring Sky Flocks',
        summary: 'Ambient coastal & valley bird flocks gliding on ridge thermals.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'geothermal-plumes',
        label: 'Geothermal Steam Plumes',
        summary: 'Volcanic fumarole steam columns & alpine hot-spring vents.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'valley-mist',
        label: 'Valley Ground Mist',
        summary: 'Low-lying dawn/dusk river-basin fog beneath sunlit ridges.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'sand-devils',
        label: 'Desert Sand Devils',
        summary: 'Swirling sunlit dust-devil vortices crossing warm arid dunes.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'canopy-mist',
        label: 'Forest Canopy Mist',
        summary: 'Rising morning woodland transpiration wisps glowing in low sunlight.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'volcanic-embers',
        label: 'Volcanic Embers',
        summary: 'Glowing orange ash & cinder sparks drifting above active calderas.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'blossom-drift',
        label: 'Spring Blossom Drift',
        summary: 'Soft sunlit petals drifting across temperate valleys & groves.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'river-rapids',
        label: 'Whitewater River Rapids',
        summary: 'Foaming aerated cascade crests & sunlit mist along swift rivers.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'dune-saltation',
        label: 'Dune Crest Saltation',
        summary: 'Wind-blown golden sand streamers skimming arid dune ridges.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'canyon-swifts',
        label: 'Canyon Swift Flocks',
        summary: 'Agile cliffside & karst-spire swift flocks wheeling in warm thermals.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'alpine-spindrift',
        label: 'Alpine Peak Spindrift',
        summary: 'High-ridge wind-sheared snow plumes trailing towering alpine summits.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'meadow-fireflies',
        label: 'Dusk Meadow Fireflies',
        summary: 'Warm golden bioluminescent firefly pulses drifting across twilight meadows.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'salt-mirage',
        label: 'Salt-Flat Heat Mirage',
        summary: 'Shimmering inverted horizon pools across sunlit arid salt basins.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'canopy-spores',
        label: 'Woodland Canopy Spores',
        summary: 'Sunlit woodland pollen motes & soft dusk bioluminescent forest spores.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'canyon-shimmer',
        label: 'Canyon Thermal Heat Shimmer',
        summary: 'Sunlit badlands & desert rising convection heat-haze shimmer.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'migration-flocks',
        label: 'Seasonal Migration Flocks',
        summary: 'Ecology-coupled seasonal bird & glider flocks banking along wind corridors.',
        defaultInBundle: true,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'hero-landmarks',
        label: 'Hero Landmarks & Beacons',
        summary: 'Seeded Builder monoliths, portal arches & dusk trailhead beacons.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'habitat-lights',
        label: 'Habitat Night Lights',
        summary: 'Nocturnal settlement & shoreline illumination across darkside horizons.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'cylinder-cityglow',
        label: 'O’Neill Cylinder Cityglow',
        summary: 'Warm nightside settlement light pools across closed O’Neill inner skies.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'oneill-mirror-glint',
        label: 'O’Neill Mirror Glint',
        summary: 'Specular sunlight sweeps across external O’Neill solar collector mirrors.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'arch-earthshine',
        label: 'Ringworld Arch Earthshine',
        summary: 'Soft azure-silver reflected glow illuminating the nightside Ringworld arch.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'endcap-veil',
        label: 'O’Neill End-Cap Veil',
        summary: 'Distant atmospheric haze softening towering cylinder end-cap mountains.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'axial-beams',
        label: 'O’Neill Axial Light Beams',
        summary: 'Sweeping volumetric light shafts slanting through 3+3 window bands.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'builders-gate',
        label: 'Builders’ Jump Gate',
        summary: 'Colossal inter-ring jump gate megastructure & harmonic orbital aperture.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'rim-launch-plumes',
        label: 'Rim Launch Plumes',
        summary: 'High-altitude magnetic rim-wall launch plume vapour ribbons.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'rim-wall-plumes',
        label: 'Rim-Wall Spill Plumes',
        summary: 'Atmospheric rim-wall vapour spill plumes venting along distant ring walls.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'orbital-relays',
        label: 'Orbital Relay Constellation',
        summary: 'High-altitude sunlit orbital relays & inter-ring beacon flashes.',
        defaultInBundle: true,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'weather-coupled',
        label: 'Living Weather',
        summary: 'World-coupled rainstorms, gusts & shifting cloud decks.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'audio-director',
        label: 'Audio Director',
        summary: 'Adaptive soundscape mixing across biome, altitude & weather.',
        defaultInBundle: true,
      },
      {
        flag: 'sound-mixer',
        label: 'Soundscape Mixer',
        summary: 'Live per-channel audio faders for ambience, weather, craft & stings.',
        defaultInBundle: false,
      },
      {
        flag: 'audio-compass',
        label: '3D Audio Compass',
        summary: 'Spatialized landmark & horizon chimes for eyes-free orientation.',
        defaultInBundle: false,
      },
      {
        flag: 'thermal-plumes',
        label: 'Rising Thermal Plumes',
        summary: 'Sunlit mist & pollen updraft ribbons for soaring flight.',
        defaultInBundle: false,
        spectacleGroup: 'sky-optics',
      },
      {
        flag: 'first-light',
        label: 'First Light',
        summary: 'Warm sunrise arrival cues & dawn orientation.',
        defaultInBundle: true,
        spectacleGroup: 'sky-optics',
      },
    ],
  },
  {
    id: 'photography-tour',
    label: 'Photography, Atlas & Tour',
    items: [
      {
        flag: 'photo-studio',
        label: 'Photo Studio & Postcards',
        summary: 'Rule-of-Thirds & Golden Spiral guides, solo lighting, letterbox & stamped PNGs.',
        defaultInBundle: false,
      },
      {
        flag: 'photo-mode',
        label: 'Photo Mode',
        summary: 'Free camera, time-of-day scrub & postcard capture.',
        defaultInBundle: true,
      },
      {
        flag: 'scenic-tour',
        label: 'Guided Scenic Flyover',
        summary: 'World-aware 5-stop spline tour with instant player take-over.',
        defaultInBundle: false,
      },
      {
        flag: 'field-guide',
        label: 'Naturalist Field Guide',
        summary: 'Live biome, atmosphere, Coriolis & O’Neill astrophysics field cards.',
        defaultInBundle: false,
        spectacleGroup: 'terrain-flora',
      },
      {
        flag: 'ring-atlas',
        label: 'Ring Atlas & Warp',
        summary: 'Visual landmark cards & instant bookmark warp launcher.',
        defaultInBundle: false,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'ring-minimap',
        label: 'Orbital & Cylinder Mini-Map',
        summary: 'Live SVG orbital terminator & O’Neill 3+3 radial cross-section map.',
        defaultInBundle: false,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'ui-atlas-and-waypoints',
        label: 'Atlas & Waypoints',
        summary: 'Ring overview map & pinned horizon landmarks.',
        defaultInBundle: true,
      },
      {
        flag: 'ui-survey-callouts',
        label: 'Survey Callouts',
        summary: 'In-world geological & elevation callout cards.',
        defaultInBundle: true,
      },
    ],
  },
  {
    id: 'ai-habitats',
    label: 'AI Agents & Habitats',
    items: [
      {
        flag: 'world-lab',
        label: 'World Lab',
        summary: 'Switch Ringworld, O’Neill Banded, Rama & 24+ world generators.',
        defaultInBundle: false,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'oneill-cylinder',
        label: "O'Neill Cylinder Optics",
        summary: 'Closed end-caps, 3+3 window bands & axial vistas.',
        defaultInBundle: false,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'habitat-telemetry',
        label: 'Habitat & 0g Telemetry',
        summary: 'Live effective gravity g(h), microgravity zone & end-cap distance.',
        defaultInBundle: false,
        spectacleGroup: 'habitat',
      },
      {
        flag: 'webmcp',
        label: 'WebMCP Bridge',
        summary: 'Expose live exploration tools to connected AI agents.',
        defaultInBundle: false,
      },
      {
        flag: 'mcp-connect',
        label: 'Invite AI Agent',
        summary: 'Copy MCP config, explorer prompt & live tool status.',
        defaultInBundle: false,
      },
      {
        flag: 'agent-explorer',
        label: 'AI Explorer Companion',
        summary: 'Autonomous in-world AI companions & perception HUD.',
        defaultInBundle: false,
      },
      {
        flag: 'explorer-avatars',
        label: 'Explorer Avatars',
        summary: '3D diamond avatars for nearby players & AI explorers.',
        defaultInBundle: false,
      },
      {
        flag: 'live-presence',
        label: 'Live Shared Presence',
        summary: 'Real-time multiplayer beacons on /w/ shared worlds.',
        defaultInBundle: false,
      },
      {
        flag: 'shared-edits',
        label: 'Shared World Edits',
        summary: 'Collaborative synced digging & building on /w/ worlds.',
        defaultInBundle: false,
      },
      {
        flag: 'shared-directory',
        label: 'Shared Worlds Directory',
        summary: 'Discover active public /w/ worlds with live explorer & agent counts.',
        defaultInBundle: false,
      },
    ],
  },
  {
    id: 'debug',
    label: 'Debug (Opt-In)',
    items: [
      {
        flag: DEBUG_NOTABLE_FEATURES_FLAG,
        label: 'Notable Features Banner',
        summary: 'Diagnostic cyan landmark readout (off by default to clear Captions).',
        defaultInBundle: false,
        debug: true,
      },
      {
        flag: 'perf-profiler',
        label: 'Perf Profiler HUD',
        summary: '300-frame sparkline & live GPU pass timing breakdown.',
        defaultInBundle: false,
        debug: true,
      },
    ],
  },
];

/**
 * Resolves a preset's target flag list safely against the currently registered flag catalog so
 * unmerged flags are skipped gracefully rather than emitting dead query tokens.
 */
export function resolvePresetFlags(
  preset: ExploreModePreset,
  registeredFlags: readonly FeatureFlag[] = discoverSiblingFlags(),
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of preset.flags) {
    if (seen.has(name)) continue;
    if (
      name === LIVING_EXPLORE_FLAG ||
      LIVING_EXPLORE_WORKER_FLAGS.has(name) ||
      flagByName(name, registeredFlags) !== undefined
    ) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/**
 * Returns the categorized drawer sections filtered via `flagByName()` so every rendered toggle
 * corresponds to a registered web or worker flag on `main`.
 */
export function resolveVisibleExploreCategories(
  registeredFlags: readonly FeatureFlag[] = discoverSiblingFlags(),
): ExploreModeCategory[] {
  const out: ExploreModeCategory[] = [];
  for (const cat of EXPLORE_MODE_CATEGORIES) {
    const items = cat.items.filter(
      (item) =>
        LIVING_EXPLORE_WORKER_FLAGS.has(item.flag) ||
        flagByName(item.flag, registeredFlags) !== undefined,
    );
    if (items.length > 0) {
      out.push({ id: cat.id, label: cat.label, items });
    }
  }
  return out;
}

/** Filters visible drawer categories cleanly by quick-group pill (`'all'` returns everything). */
export function filterExploreCategoriesByGroup(
  categories: readonly ExploreModeCategory[],
  group: SpectacleGroupId,
): ExploreModeCategory[] {
  if (group === 'all') return [...categories];
  const out: ExploreModeCategory[] = [];
  for (const cat of categories) {
    const items = cat.items.filter((item) => item.spectacleGroup === group);
    if (items.length > 0) {
      out.push({ id: cat.id, label: cat.label, items });
    }
  }
  return out;
}

/**
 * Computes the next `?flags=` list after batch-toggling every flag in a spectacle quick-group
 * ON or OFF (bundle members toggle cleanly via `no-<flag>` opt-outs).
 */
export function buildToggledSpectacleGroupFlags(
  currentFlags: Iterable<string>,
  groupFlags: readonly string[],
  enableGroup: boolean,
): string[] {
  let acc = Array.from(currentFlags);
  for (const flagName of groupFlags) {
    acc = buildToggledLivingExploreFlags(acc, flagName, !enableGroup);
  }
  return acc;
}

/**
 * Computes the next `?flags=` list after applying a curated Living Explore v7 Spectacle Theme:
 * - Ensures `living-explore` remains enabled while preserving all non-spectacle flags.
 * - `'all-living'` clears `no-<flag>` / `-<flag>` opt-outs for all 67 default spectacles.
 * - Focused themes enable their curated spectacles and opt out (`no-<flag>`) the rest cleanly.
 */
export function buildSpectacleThemeFlags(
  currentFlags: Iterable<string>,
  themeId: SpectacleThemeId,
): string[] {
  const theme = SPECTACLE_THEMES.find((t) => t.id === themeId);
  if (!theme) return Array.from(currentFlags);

  const next = new Set<string>();
  for (const raw of currentFlags) {
    const clean = raw.trim().toLowerCase();
    if (clean) next.add(clean);
  }
  next.add(LIVING_EXPLORE_FLAG);

  const wanted = new Set<string>(theme.spectacles);
  for (const spectacle of LIVING_EXPLORE_DEFAULT_SPECTACLES) {
    next.delete(spectacle);
    next.delete(`no-${spectacle}`);
    next.delete(`-${spectacle}`);
    if (theme.id !== 'all-living' && !wanted.has(spectacle)) {
      next.add(`no-${spectacle}`);
    }
  }
  return Array.from(next);
}

/** True when a drawer module is currently active (composed by Living Explore or explicitly requested). */
export function isExploreModuleActive(
  flagName: string,
  plan: LivingExplorePlan,
  requested: ReadonlySet<string>,
): boolean {
  if (isOptedOut(requested, flagName)) return false;
  return plan.activeNames.includes(flagName) || requested.has(flagName);
}

/**
 * Computes the next `?flags=` list after toggling `flagName` inside the Living Explore drawer:
 * - Bundle defaults toggle via `no-<flag>` opt-out (preserving `living-explore`).
 * - Opt-in modules (including Debug toggles like `worldgen-notable-features`) add/remove cleanly.
 */
export function buildToggledLivingExploreFlags(
  currentFlags: Iterable<string>,
  flagName: string,
  currentlyActive: boolean,
): string[] {
  const next = new Set<string>();
  for (const raw of currentFlags) {
    const clean = raw.trim().toLowerCase();
    if (clean) next.add(clean);
  }
  const cleanTarget = flagName.trim().toLowerCase();
  if (!cleanTarget) return Array.from(next);

  const isBundleMember = LIVING_EXPLORE_BUNDLE_SET.has(cleanTarget);
  const optOutNo = `no-${cleanTarget}`;
  const optOutDash = `-${cleanTarget}`;

  if (isBundleMember) {
    if (currentlyActive) {
      next.delete(cleanTarget);
      next.delete(optOutDash);
      next.add(optOutNo);
    } else {
      next.delete(optOutNo);
      next.delete(optOutDash);
    }
  } else {
    next.delete(optOutNo);
    next.delete(optOutDash);
    if (currentlyActive) {
      next.delete(cleanTarget);
    } else {
      next.add(cleanTarget);
    }
  }

  return Array.from(next);
}

export interface LivingExplorePlan {
  /** Ordered, deduplicated member flags active for this session. */
  readonly activeNames: readonly string[];
  /** Member flags explicitly opted out via `no-<flag>` or `-<flag>`. */
  readonly disabledNames: readonly string[];
  /** Member flags not yet registered in `apps/web/src/flags/` (skipped cleanly). */
  readonly missingNames: readonly string[];
  /** Worker flags to append onto `opts.workerFlags` (deduplicated against existing). */
  readonly addedWorkerFlags: readonly string[];
  /**
   * Registered web `FeatureFlag` modules that `living-explore` should delegate `configure()`
   * and `apply()` to (excluding flags already explicitly listed in `requested` or skeleton
   * defaults so `startSkeleton` never double-runs them).
   */
  readonly delegatedWebFlags: readonly FeatureFlag[];
}

/**
 * Resolves the exact composed Living Explore plan for a given `?flags=` request set,
 * registered web flag catalog, and pre-existing `opts.workerFlags`.
 */
export function resolveLivingExplorePlan(
  requested: ReadonlySet<string>,
  registeredFlags: readonly FeatureFlag[],
  existingWorkerFlags: readonly string[] = [],
  defaultFlags: ReadonlySet<string> = new Set(),
): LivingExplorePlan {
  const workerSeen = new Set<string>();
  for (const w of existingWorkerFlags) workerSeen.add(w);
  for (const r of requested) workerSeen.add(r);

  const activeNames: string[] = [];
  const disabledNames: string[] = [];
  const missingNames: string[] = [];
  const addedWorkerFlags: string[] = [];
  const delegatedWebFlags: FeatureFlag[] = [];
  const seenBundle = new Set<string>();

  for (const name of LIVING_EXPLORE_FLAGS) {
    if (seenBundle.has(name)) continue;
    seenBundle.add(name);

    if (isOptedOut(requested, name)) {
      disabledNames.push(name);
      continue;
    }

    const webFlag = flagByName(name, registeredFlags);
    const isWorkerFlag = LIVING_EXPLORE_WORKER_FLAGS.has(name);
    if (!webFlag && !isWorkerFlag) {
      missingNames.push(name);
      continue;
    }

    activeNames.push(name);

    if (!workerSeen.has(name)) {
      workerSeen.add(name);
      addedWorkerFlags.push(name);
    }

    if (webFlag && !requested.has(name) && !defaultFlags.has(name)) {
      delegatedWebFlags.push(webFlag);
    }
  }

  return {
    activeNames,
    disabledNames,
    missingNames,
    addedWorkerFlags,
    delegatedWebFlags,
  };
}

/**
 * Runs `living-explore`'s pre-boot `configure(opts)` step: appends deduplicated worker flags
 * onto `opts.workerFlags` and delegates `configure(opts)` to every composed web flag not
 * already directly enabled by `startSkeleton`.
 */
export function applyLivingExploreConfigure(
  opts: AppOptions,
  registeredFlags: readonly FeatureFlag[] = discoverSiblingFlags(),
): () => void {
  const search = opts.location?.search ?? globalThis.location?.search ?? '';
  const requested = parseFlags(search);
  const existingWorkerFlags = Array.isArray(opts.workerFlags) ? opts.workerFlags : [];
  const defaultSet = new Set<string>(existingWorkerFlags);
  const plan = resolveLivingExplorePlan(
    requested,
    registeredFlags,
    existingWorkerFlags,
    defaultSet,
  );

  if (plan.addedWorkerFlags.length > 0) {
    opts.workerFlags = [...existingWorkerFlags, ...plan.addedWorkerFlags];
  }

  const stops: Array<() => void> = [];
  for (const child of plan.delegatedWebFlags) {
    try {
      const off = child.configure?.(opts);
      if (typeof off === 'function') stops.push(off);
    } catch (err) {
      obs.error(err, { kind: 'living-explore.configure', flag: child.name });
    }
  }

  try {
    obs.event('living-explore.configured', {
      active: plan.activeNames.length,
      disabled: plan.disabledNames.length,
      missing: plan.missingNames.length,
    });
  } catch {
    // Isolate telemetry failures from boot.
  }

  let tornDown = false;
  return () => {
    if (tornDown) return;
    tornDown = true;
    for (const stop of stops.splice(0).reverse()) {
      try {
        stop();
      } catch (err) {
        obs.error(err, { kind: 'living-explore.configure-stop' });
      }
    }
  };
}
