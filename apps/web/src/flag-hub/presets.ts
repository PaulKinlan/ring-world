// Curated web Flag Hub v2 presets, catalog descriptions, and live hotkey guides
// (Refs #1413, #1644, #331, #3598). Layered cleanly atop `@arcward/ui` defaults without altering
// upstream package constants or `demos/m2-m6-showcase` preset IDs.
import {
  FLAG_HUB_CATALOG,
  FLAG_HUB_FLAG,
  FLAG_HUB_PRESETS,
  type FlagHubDetail,
  type FlagHubEntry,
  type FlagHubPreset,
  normalizeFlagHubDetail,
} from '@arcward/ui';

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
      'Complete O’Neill Island Three living-cylinder expedition: 3+3 windows, Living Explore spectacles, interior Scenic Tour, autopilot, World Lab, Field Guide & mini-map.',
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
      'M6 orbital departure & high-altitude flight: whole-ring System Space, Builders’ Jump Gate, rim launch & rim-wall plumes, Ringworld Flight megastructures, Soaring HUD & orbital mini-map.',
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

const ENTRY_DESCRIPTION_OVERRIDES: Readonly<Record<string, string>> = {
  digging:
    'Smooth Surface Nets terrain excavation, core sampling & OPFS edit persistence (Q carve/apply, Shift+Q HUD).',
  'living-explore':
    'Flagship Living Explore v5 bundle: 30+ zero-HUD optical & living-world spectacles, living weather, Audio Director, Controls Guide & 4 Preset Packs (Alt+Shift+L).',
  'world-lab':
    'World Lab v8 switcher for Open Ringworlds, Island Three, Rama O’Neill cylinders, 26+ pluggable world generators, category chips, search & Copy Link (Alt+Shift+0).',
  'oneill-cylinder':
    'Closed O’Neill habitat cylinder end-caps, Option B 3+3 window bands, axial microgravity & mirrored solar vistas.',
  'habitat-telemetry':
    'Habitat Telemetry v3: generator physics profile, Option B seam proximity, live tAt() solar clock & Copy Telemetry Snapshot (Alt+Shift+Y).',
  'soaring-hud':
    'Soaring HUD v2: Total-Energy variometer, O’Neill gravity & ceiling envelope, m/s|km/h toggle & Option B strip banner (Alt+Shift+6).',
  'ring-minimap':
    'Live SVG Ringworld orbital terminator map & O’Neill 3+3 cross-section with radial 0g altitude dot (Alt+Shift+5).',
  'sound-mixer':
    'Sound Mixer v3: interactive category mixer, 5 acoustic presets & live habitat/Option B acoustic status (Alt+Shift+4).',
  'audio-compass':
    'Audio Compass v7: directional spatial sound radar, 26+-generator soundscape profiles & Copy Acoustic Snapshot (Alt+Shift+8).',
  'shared-directory':
    'Shared Worlds Directory v3: browse active /w/ worlds with habitat/generator filters, live counts & MCP join CLI copy (Alt+Shift+7).',
  'photo-studio':
    'Photo Studio v4: 26+ generator postcard stamps, 4:3 framing, live compass bearing, WCAG AAA copy & PNG export (Alt+Shift+9).',
  'scenic-tour':
    'Scenic Tour v3: O’Neill cylinder interior flythrough & pluggable world-generator spline tours with instant player take-over (Alt+Shift+U).',
  'ring-atlas':
    'Ring Atlas v3: visual landmark search/filter, Option B 3+3 sector overlay, bookmarks & 1-click Copy Pin Link (Alt+Shift+Z).',
  'offline-cache':
    'Bounded 32 MiB static asset pre-warm cache & instant last-spot session resume (Alt+Shift+Q).',
  'agent-explorer':
    'Autonomous AI Explorer v3 with 4 exploration personas, O’Neill Option B safe pathing, live perception readout & MCP prompt copy (Alt+Shift+G).',
  'mcp-connect':
    'MCP Connect v5: WebMCP v7 (18 tools) & Remote MCP v8 (18 tools / 6 resources) directories, habitat-aware CLI snippets & 1-click Copy (Alt+Shift+N).',
  'controls-guide':
    'Controls Guide v3: Wave 600+ hotkey reference, input-device filter & 1-click Markdown Cheat Sheet copy (?).',
  'contextual-hud':
    'Quietly fades idle HUD chrome during exploration; hover edges or press Alt+Shift+K to reveal.',
  'weather-coupled':
    'World-coupled living rainstorms, gusts, shifting cloud decks & localized downpours.',
  'audio-director':
    'Adaptive soundscape director mixing biome, altitude, storm & habitat acoustics with WCAG captions (Alt+Shift+D).',
  'thermal-plumes':
    'Diegetic sunlit mist & pollen rising thermal updraft ribbons for soaring flight.',
  'shared-edits':
    'Phase-3 collaborative synced digging & building on /w/ shared worlds with optimistic rollback (Alt+Shift+X).',
  'live-presence':
    'Live Presence v2: /r/ <-> /w/ mode toggle, Human+AI co-explorer roster drawer, 1-click /w/ invite & stealth default (Alt+Shift+P).',
  'perf-profiler':
    'Live 300-frame sparkline, p50/p95/p99 frame times, GPU pass bars & JSON snapshot copy (Alt+Shift+O).',
  'expedition-journal':
    'Expedition Journal v4: searchbox, habitat/bookmark filters, 26+-generator Markdown log & discovered landmark milestones (Alt+Shift+1).',
  'fast-travel':
    'Scenic Waypoint Warp launcher for 1-click leaps across ring sectors & curated overlooks (Alt+Shift+2).',
  'field-guide':
    'Live Naturalist & Astrophysics Field Guide with contextual habitat physics cards & auto-discovery milestones (Alt+Shift+3).',
  'flight-autopilot':
    'Autonomous Ringworld & O’Neill flight autopilot with altitude hold, heading cruise & Option B glass-window avoidance.',
  'explorer-avatars':
    'Visible 3D explorer & badged AI companion avatars moving live across /w/ shared worlds.',
  'rim-aurora':
    'Nocturnal orbital rim aurora curtains & geomagnetic glow across high-latitude night skies.',
  'starwell-beams':
    'Volumetric sunlit starwell crepuscular rays shining across distant orbital arches.',
  'arch-sunbeams':
    'High-altitude orbital arch sunbeams piercing cloud layers along the spinward horizon.',
  'landing-beacons':
    'Illuminated ground & harbour landing beacons guiding dusk and night flight approaches.',
  'craft-boost-gates':
    'Aerial slipstream boost gates & luminous flight rings along high-speed soaring corridors.',
  'craft-slipstream':
    'Aerodynamic wingtip & fuselage slipstream ribbons trailing high-speed flight craft.',
  'flight-trials': 'Timed aerial checkpoint courses & precision glider/flycycle soaring trials.',
  'ringworld-flight':
    'Curated Niven Ringworld & high-speed aerial flight showcase combining 3D craft, orbital megastructures & flight spectacles.',
  'warp-streaks':
    'Relativistic high-speed flight warp streaks radiating across the sky during boost climbs & chord dives.',
  'rim-spires':
    'Colossal Ringworld rim-wall structural spires & atmospheric tether towers rising along distant horizon flanks.',
  'space-tethers':
    'Orbital elevator cables & illuminated space-tether ribbons anchoring habitat rims toward zenith.',
  'sky-riders':
    'Distant high-altitude patrol gliders and orbital skiffs cruising along sunlit ring corridors.',
  'craft-sonic-cone':
    'Transonic vapor condensation cone & shock shimmer forming around craft approaching Mach 1.',
  'boost-overdrive':
    'High-energy craft overdrive thruster plumes & peak-Mach surge visual feedback.',
  'starship-docks':
    'Illuminated orbital starship dock silhouettes and beacon pylons poised above ring ports.',
  'builders-gate':
    'Colossal Builders’ Inter-Ring Jump Gate megastructure & luminous harmonic aperture above rim orbit.',
  'rim-launch-plumes':
    'High-altitude magnetic rim-wall launch plume exhaust ribbons & orbital transfer vapour trails.',
  'orbital-relays':
    'High-altitude sunlit orbital relay constellation & harmonic inter-ring beacon flashes.',
  'migration-flocks':
    'Ecology-coupled seasonal bird & glider migration flocks banking along live wind corridors.',
  'rim-wall-plumes':
    'Giant atmospheric rim-wall spill plumes & high-altitude vapour sheets venting along ring walls.',
  'cloud-glories':
    'Diffractive Brocken-spectre cloud glory rings & sunlit water-droplet coronas over cloud decks.',
  'physical-artifacts':
    '3D WebGPU physical Builders’ relics, cairn prisms & wayfinding artifacts grounded across the habitat.',
};

/** Verified live Wave 600–700 render-worker spectacle passes on `main` selectable via `?flags=<id>`. */
export const WAVE_600_700_RENDER_SPECTACLE_ENTRIES: readonly FlagHubEntry[] = [
  {
    id: 'arch-earthshine',
    label: 'Arch Earthshine',
    milestone: 'm6-beyond-ring',
    description:
      'Opposite-wall nocturnal archlight sky bounce illuminating Ringworld night horizons.',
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

/** Prototype-key-safe check for whether `flagId` has a curated Flag Hub description override. */
export function hasCuratedFlagHubDescription(flagId: string | null | undefined): boolean {
  return (
    typeof flagId === 'string' &&
    flagId.length > 0 &&
    Object.hasOwn(ENTRY_DESCRIPTION_OVERRIDES, flagId)
  );
}

export function buildWebEntries(
  discoveredFlags: readonly FlagHubCatalogInput[] = [],
): readonly FlagHubEntry[] {
  const out: FlagHubEntry[] = FLAG_HUB_CATALOG.map((entry) => {
    const nextDesc = hasCuratedFlagHubDescription(entry.id)
      ? ENTRY_DESCRIPTION_OVERRIDES[entry.id]
      : undefined;
    return nextDesc ? { ...entry, description: nextDesc } : entry;
  });
  const seen = new Set(out.map((e) => e.id));
  if (!seen.has(FLAG_HUB_FLAG)) {
    out.push({
      id: FLAG_HUB_FLAG,
      label: 'Flag Hub Explorer',
      milestone: 'other',
      description: 'Interactive Milestone Flag Explorer & curated preset switcher (Shift+F).',
    });
    seen.add(FLAG_HUB_FLAG);
  }
  for (const spectacle of WAVE_600_700_RENDER_SPECTACLE_ENTRIES) {
    if (seen.has(spectacle.id)) continue;
    out.push(spectacle);
    seen.add(spectacle.id);
  }
  for (const flag of discoveredFlags) {
    if (seen.has(flag.name)) continue;
    const curatedDesc = hasCuratedFlagHubDescription(flag.name)
      ? ENTRY_DESCRIPTION_OVERRIDES[flag.name]
      : undefined;
    const rawDesc = curatedDesc ?? (flag.turnsOn || flag.task || flag.name).trim();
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
