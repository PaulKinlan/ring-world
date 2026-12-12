// Curated web Flag Hub v2 presets, catalog descriptions, and live hotkey guides
// (Refs #1413, #1644, #331, #3598). Layered cleanly atop `@arcward/ui` defaults without altering
// upstream package constants or `demos/m2-m6-showcase` preset IDs.
import {
  FLAG_HUB_PRESETS,
  type FlagHubDetail,
  type FlagHubEntry,
  type FlagHubPreset,
  normalizeFlagHubDetail,
} from '@arcward/ui';
import { allFlags, type FeatureFlag, type FlagHubListing } from '../skeleton/flags.ts';

export interface FlagHubCatalogInput {
  readonly name: string;
  readonly task: string;
  readonly turnsOn: string;
}

export type FlagHubControlItem = NonNullable<FlagHubDetail['controls']>[number];

const SHOWCASE_TONIGHT_FLAGS: readonly string[] = [
  'render-hifi',
  'atmo-hifi',
  'models',
  'craft',
  'digging',
  'audio-stings',
  'audio-soundscape',
  'fauna',
  'ecology',
  'weather',
  'weather-precip',
  'terminator-weather',
  'underground-caves',
  'caves-lighting',
  'ring-thermals',
  'transit',
  'signal-cairns',
  'echo-stones',
  'world-markings',
  'lore-decoder',
  'building',
  'gear',
  'survival',
  'system-space',
];

/** Curated 1-click Wave 500–600+ Experience Bundles placed at the top of the Flag Hub modal. */
export const EXPERIENCE_BUNDLE_PRESETS: readonly FlagHubPreset[] = [
  {
    id: 'living-world',
    label: 'Living World',
    summary:
      'Flagship Living Explore bundle: optical spectacles, living weather, Audio Director, Controls Guide & auto-HUD.',
    flags: ['living-explore'],
  },
  {
    id: 'scenic-flight',
    label: 'Scenic Flight',
    summary:
      'Soaring variometer HUD, Orbital & O’Neill mini-map, sunlit rising thermals, guided scenic flyover & hi-fi skies.',
    flags: [
      'soaring-hud',
      'ring-minimap',
      'thermal-plumes',
      'scenic-tour',
      'sky-delighters',
      'render-hifi',
      'atmo-hifi',
    ],
  },
  {
    id: 'oneill-habitat',
    label: "O'Neill Habitat",
    summary:
      'Closed O’Neill cylinder end-caps & 3+3 windows, 26+-generator World Lab switcher & live microgravity g(h) telemetry.',
    flags: ['oneill-cylinder', 'world-lab', 'habitat-telemetry'],
  },
  {
    id: 'ai-agents-multiplayer',
    label: 'Shared Worlds & AI Party',
    summary:
      'Full multiplayer & AI party suite: Shared Worlds Directory, live /w/ presence beacons, synced edits, autonomous companions & MCP bridge.',
    flags: [
      'webmcp',
      'agent-explorer',
      'mcp-connect',
      'shared-directory',
      'live-presence',
      'shared-edits',
    ],
  },
  {
    id: 'oneill-showcase',
    label: "O'Neill Showcase",
    summary:
      'Complete O’Neill Closed Cylinder living-habitat expedition: 3+3 windows, Living Explore spectacles, interior Scenic Tour, autopilot, World Lab, Field Guide & mini-map.',
    flags: [
      'oneill-cylinder',
      'living-explore',
      'world-lab',
      'habitat-telemetry',
      'scenic-tour',
      'flight-autopilot',
      'field-guide',
      'ring-minimap',
    ],
  },
  {
    id: 'ai-agent-multiplayer',
    label: 'AI Agents & MCP Lab',
    summary:
      'WebMCP in-browser agent tools, Remote MCP CLI snippets, autonomous AI companions, live /w/ presence & collaborative shared edits.',
    flags: ['webmcp', 'mcp-connect', 'agent-explorer', 'live-presence', 'shared-edits'],
  },
];

/** Curated 1-click M3–M6 Milestone Showcase Bundles referencing verified live flags on `main`. */
export const MILESTONE_SHOWCASE_BUNDLES: readonly FlagHubPreset[] = [
  {
    id: 'm3-living-ring-showcase',
    label: 'M3 Living Ring Showcase',
    summary:
      'M3 Living Ring expedition: live ecology, interactive fauna, seasonal migration flocks, cloud glories, underground caves, focused headlamp lighting, starwell beams & Living Explore spectacles.',
    flags: [
      'ecology',
      'fauna',
      'migration-flocks',
      'cloud-glories',
      'underground-caves',
      'caves-lighting',
      'starwell-beams',
      'living-explore',
    ],
  },
  {
    id: 'm4-shared-transit-showcase',
    label: 'M4 Shared Worlds & Transit Showcase',
    summary:
      'M4 collaborative /w/ exploration: synced shared edits, live multiplayer presence, tube & rim-wall transit, orbital relays, 3D physical artifacts, WebMCP agent tools & AI Explorer.',
    flags: [
      'shared-edits',
      'live-presence',
      'transit',
      'orbital-relays',
      'physical-artifacts',
      'webmcp',
      'agent-explorer',
    ],
  },
  {
    id: 'm5-survival-shelter-showcase',
    label: 'M5 Survival & Shelter Showcase',
    summary:
      'M5 playable survival & shelter loop: climate & crafting vitals, modular shelter building, Surface Nets digging, expedition gear & Audio Director.',
    flags: ['survival', 'building', 'digging', 'gear', 'audio-director'],
  },
  {
    id: 'm6-beyond-ring-showcase',
    label: 'M6 Beyond the Ring Showcase',
    summary:
      'M6 orbital departure & high-altitude flight: whole-ring System Space, Builders’ Jump Gate, rim launch & rim-wall plumes, Orbital Flight megastructures, Soaring HUD & orbital mini-map.',
    flags: [
      'system-space',
      'builders-gate',
      'rim-launch-plumes',
      'rim-wall-plumes',
      'ringworld-flight',
      'soaring-hud',
      'ring-minimap',
    ],
  },
];

const EXTRA_WEB_PRESETS: readonly FlagHubPreset[] = [
  {
    id: 'flycycle-flight',
    label: 'M2 Flycycle & Ship Flight',
    summary:
      'Thermal soaring, Flycycle & Personal Ship cycling (G), Chord Drive pulse climbs (G / H), 3D craft models & stings.',
    flags: [
      'render-hifi',
      'models',
      'craft',
      'chord-drive',
      'ring-thermals',
      'arch-sightlines',
      'audio-soundscape',
      'audio-stings',
    ],
  },
];

/** Verified live Wave 600–700 render-worker spectacle passes on `main` selectable via `?flags=<id>`. */
export const WAVE_600_700_RENDER_SPECTACLE_ENTRIES: readonly FlagHubEntry[] = [
  {
    id: 'arch-earthshine',
    label: 'Arch Earthshine',
    milestone: 'm6-beyond-ring',
    description: 'Opposite-wall nocturnal archlight sky bounce illuminating ring night horizons.',
  },
  {
    id: 'endcap-veil',
    label: 'O’Neill End-Cap Veil',
    milestone: 'm6-beyond-ring',
    description:
      'O’Neill cylinder hemispherical end-cap atmospheric veil & luminous zero-G axial hub halo.',
  },
  {
    id: 'oneill-mirror-glint',
    label: 'O’Neill Mirror Glint',
    milestone: 'm6-beyond-ring',
    description:
      '45-degree O’Neill solar mirror sky-glint & sunlit structural mullion bands across Option B windows.',
  },
  {
    id: 'green-flash',
    label: 'Emerald Green Flash',
    milestone: 'm3-living-ring',
    description:
      'Grazing-horizon sunset and sunrise refractive atmospheric emerald-cyan dispersion flash.',
  },
  {
    id: 'subsun-glint',
    label: 'Aviator Subsun Glint',
    milestone: 'm3-living-ring',
    description:
      'High-altitude aviator subsun ice-plate mirror reflection shimmering beneath cloud decks.',
  },
  {
    id: 'solar-corona',
    label: 'Eclipse Solar Corona',
    milestone: 'm6-beyond-ring',
    description:
      'Shadow-square eclipse solar corona helmet streamers and luminous diamond-ring flare.',
  },
  {
    id: 'circumzenithal-arc',
    label: 'Circumzenithal Arc',
    milestone: 'm3-living-ring',
    description:
      'High-altitude prismatic overhead ice-crystal circumzenithal rainbow arc in crisp skies.',
  },
  {
    id: 'noctilucent-clouds',
    label: 'Noctilucent Clouds',
    milestone: 'm3-living-ring',
    description:
      'Electric-blue twilight mesospheric noctilucent cloud billows glowing after sunset.',
  },
  {
    id: 'glacier-calving',
    label: 'Glacier Calving Plumes',
    milestone: 'm3-living-ring',
    description:
      'Tidewater glacier ice-cliff calving mist clouds and drifting brash-ice sea plumes.',
  },
  {
    id: 'lagoon-manta',
    label: 'Lagoon Manta Rays',
    milestone: 'm3-living-ring',
    description:
      'Gliding subsurface shallow-lagoon manta ray squadrons and sunlit turquoise reef schools.',
  },
  {
    id: 'ocean-dolphins',
    label: 'Coastal Dolphin Pods',
    milestone: 'm3-living-ring',
    description:
      'Breaching coastal dolphin pods leaping in sunlit silver splash arcs across open swells.',
  },
  {
    id: 'canyon-swifts',
    label: 'Canyon Swift Flocks',
    milestone: 'm3-living-ring',
    description:
      'Wheeling sheer-cliff, karst-spire & canyon swift flocks banking along sunlit rock faces.',
  },
  {
    id: 'dune-saltation',
    label: 'Dune Sand Saltation',
    milestone: 'm3-living-ring',
    description:
      'Wind-driven golden sand saltation streamers skimming across sunlit desert dune crests.',
  },
  {
    id: 'river-rapids',
    label: 'River Rapids & Foam',
    milestone: 'm3-living-ring',
    description: 'Cascading whitewater river rapids, standing foam ribbons and sunlit creek spray.',
  },
  {
    id: 'salt-mirage',
    label: 'Salar Heat Mirage',
    milestone: 'm3-living-ring',
    description:
      'Sunlit salar salt-flat & desert inferior heat-mirage sky-reflection pools receding as you approach.',
  },
  {
    id: 'builders-gate',
    label: 'Builders’ Jump Gate',
    milestone: 'm6-beyond-ring',
    description:
      'Colossal Builders’ Inter-Ring Jump Gate megastructure & luminous harmonic aperture above rim orbit.',
  },
  {
    id: 'rim-launch-plumes',
    label: 'Rim Launch Plumes',
    milestone: 'm6-beyond-ring',
    description:
      'High-altitude magnetic rim-wall launch plume exhaust ribbons & orbital transfer vapour trails.',
  },
  {
    id: 'orbital-relays',
    label: 'Orbital Relays',
    milestone: 'm4-transit-lore-building',
    description:
      'High-altitude sunlit orbital relay constellation & harmonic inter-ring beacon flashes.',
  },
  {
    id: 'migration-flocks',
    label: 'Migration Flocks',
    milestone: 'm3-living-ring',
    description:
      'Ecology-coupled seasonal bird & glider migration flocks banking along live wind corridors.',
  },
  {
    id: 'rim-wall-plumes',
    label: 'Rim-Wall Spill Plumes',
    milestone: 'm6-beyond-ring',
    description:
      'Giant atmospheric rim-wall spill plumes & high-altitude vapour sheets venting along ring walls.',
  },
  {
    id: 'cloud-glories',
    label: 'Cloud Glories',
    milestone: 'm3-living-ring',
    description:
      'Diffractive Brocken-spectre cloud glory rings & sunlit water-droplet coronas over cloud decks.',
  },
  {
    id: 'physical-artifacts',
    label: 'Physical Artifacts',
    milestone: 'm4-transit-lore-building',
    description:
      '3D WebGPU physical Builders’ relics, cairn prisms & wayfinding artifacts grounded across the habitat.',
  },
];

const EXTRA_WEB_CONTROLS: readonly FlagHubControlItem[] = [
  {
    id: 'flag-digging',
    keys: 'Q / Shift+Q',
    action: 'Digging & Sampler',
    summary: 'Carve or apply brush at gaze (Q) and toggle the Digging HUD (Shift+Q).',
    flag: 'digging',
  },
  {
    id: 'flag-models',
    keys: 'Look / G',
    action: '3D Models & Craft',
    summary:
      'Render instanced 3D ruins, stations, props, and mounted craft (when paired with craft).',
    flag: 'models',
  },
  {
    id: 'flag-underground-caves',
    keys: 'Walk / Shift+C',
    action: 'Subterranean Caves',
    summary:
      'Explore bioluminescent caverns with CaveReverb acoustics (add caves-lighting for Shift+C headlamp).',
    flag: 'underground-caves',
  },
  {
    id: 'flag-terminator-weather',
    keys: 'Auto / Shift+W',
    action: 'Terminator Storms',
    summary:
      'Dawn mist, dew glint & dusk gusts at shadow-square terminators (pair with weather for Shift+W HUD).',
    flag: 'terminator-weather',
  },
  {
    id: 'flag-world-lab',
    keys: 'Alt+Shift+0',
    action: 'World Lab',
    summary: 'Open World Lab geometry, 26+-generator & seed roller switcher.',
    flag: 'world-lab',
  },
  {
    id: 'flag-expedition-journal',
    keys: 'Alt+Shift+1',
    action: 'Expedition Journal',
    summary: 'Open personal Expedition Journal logbook & biome/landmark milestones.',
    flag: 'expedition-journal',
  },
  {
    id: 'flag-fast-travel',
    keys: 'Alt+Shift+2',
    action: 'Fast Travel',
    summary: 'Open Scenic Waypoint Warp launcher for instant leaps across the habitat.',
    flag: 'fast-travel',
  },
  {
    id: 'flag-field-guide',
    keys: 'Alt+Shift+3',
    action: 'Field Guide',
    summary: 'Open Naturalist & Astrophysics Field Guide with live habitat cards.',
    flag: 'field-guide',
  },
  {
    id: 'flag-ring-minimap',
    keys: 'Alt+Shift+5',
    action: 'Ring & Cylinder Mini-Map',
    summary: 'Toggle live SVG orbital terminator & O’Neill 3+3 cross-section mini-map.',
    flag: 'ring-minimap',
  },
  {
    id: 'flag-photo-studio',
    keys: 'Alt+Shift+9',
    action: 'Photo Studio',
    summary: 'Open composition guides, 5 lighting presets & stamped PNG postcard studio.',
    flag: 'photo-studio',
  },
  {
    id: 'flag-mcp-connect',
    keys: 'Alt+Shift+N',
    action: 'MCP Connect',
    summary: 'Open AI Agent MCP / WebMCP directories & habitat-aware CLI snippets.',
    flag: 'mcp-connect',
  },
];

function formatFlagLabel(flagName: string): string {
  return flagName
    .split('-')
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** The Flag Hub entry for a flag that declares a `hub` listing in its own file. */
function entryOf(flag: FeatureFlag, hub: FlagHubListing): FlagHubEntry {
  return {
    id: flag.name,
    label: hub.label,
    milestone: hub.milestone,
    description: hub.description ?? flag.turnsOn,
    ...(hub.implies === undefined ? {} : { implies: hub.implies }),
  };
}

/**
 * The entries the Flag Hub lists: flags that declare a `hub` listing first (in `allFlags()` order), then the render-pass spectacles, then every other discovered flag under "Other" with a label made from its name.
 */
export function buildWebEntries(
  discoveredFlags: readonly FlagHubCatalogInput[] = [],
): readonly FlagHubEntry[] {
  const out: FlagHubEntry[] = [];
  const seen = new Set<string>();
  for (const flag of allFlags()) {
    if (flag.hub === undefined) continue;
    out.push(entryOf(flag, flag.hub));
    seen.add(flag.name);
  }
  for (const spectacle of WAVE_600_700_RENDER_SPECTACLE_ENTRIES) {
    if (seen.has(spectacle.id)) continue;
    out.push(spectacle);
    seen.add(spectacle.id);
  }
  for (const flag of discoveredFlags) {
    if (seen.has(flag.name)) continue;
    const rawDesc = (flag.turnsOn || flag.task || flag.name).trim();
    out.push({
      id: flag.name,
      label: formatFlagLabel(flag.name) || flag.name,
      milestone: 'other',
      description: rawDesc.length > 0 ? rawDesc : flag.name,
    });
    seen.add(flag.name);
  }
  return out;
}

function buildWebPresets(): readonly FlagHubPreset[] {
  const base = FLAG_HUB_PRESETS.map((preset) =>
    preset.id === 'tonight-showcase'
      ? {
          ...preset,
          summary:
            'Complete M2–M6 showcase: models, craft, digging, caves, terminator weather, thermals, cairns, echo stones, markings, transit, gear, survival & system space.',
          flags: SHOWCASE_TONIGHT_FLAGS,
        }
      : preset,
  );
  // Place Experience Bundles + M3–M6 Milestone Showcase Bundles first, followed by all upstream preset IDs + flycycle-flight.
  const out: FlagHubPreset[] = [...EXPERIENCE_BUNDLE_PRESETS, ...MILESTONE_SHOWCASE_BUNDLES];
  const seen = new Set(out.map((p) => p.id));
  for (const preset of base) {
    if (!seen.has(preset.id)) {
      out.push(preset);
      seen.add(preset.id);
    }
    if (preset.id === 'm2-models-landmarks') {
      for (const extra of EXTRA_WEB_PRESETS) {
        if (!seen.has(extra.id)) {
          out.push(extra);
          seen.add(extra.id);
        }
      }
    }
  }
  return out;
}

function buildWebControls(): readonly FlagHubControlItem[] {
  const base = normalizeFlagHubDetail({ visible: true }).controls;
  const seen = new Set(base.map((c) => c.id));
  const extras = EXTRA_WEB_CONTROLS.filter((c) => !seen.has(c.id));
  return [...base, ...extras];
}

export const WEB_FLAG_HUB_ENTRIES: readonly FlagHubEntry[] = buildWebEntries();
export const WEB_FLAG_HUB_PRESETS: readonly FlagHubPreset[] = buildWebPresets();
export const WEB_FLAG_HUB_CONTROLS: readonly FlagHubControlItem[] = buildWebControls();
