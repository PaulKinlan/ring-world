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
      'Closed O’Neill cylinder end-caps & 3+3 windows, 11-generator World Lab switcher & live microgravity g(h) telemetry.',
    flags: ['oneill-cylinder', 'world-lab', 'habitat-telemetry'],
  },
  {
    id: 'ai-agents-multiplayer',
    label: 'AI Agents & Multiplayer',
    summary:
      'WebMCP agent bridge, autonomous AI companions, Invite AI Agent, Shared Worlds directory, live beacons & synced edits.',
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
    label: 'AI Agent & Multiplayer',
    summary:
      'Core AI & multiplayer suite: WebMCP v3 in-browser tools, MCP Connect v2 snippets, autonomous AI companions, live /w/ presence & collaborative shared edits.',
    flags: ['webmcp', 'mcp-connect', 'agent-explorer', 'live-presence', 'shared-edits'],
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
    'Flagship Living Explore v4 bundle: 14 zero-HUD optical & living-world spectacles, living weather, Audio Director, Controls Guide & 4 Preset Packs (Alt+Shift+L).',
  'world-lab':
    'World Lab v5 switcher for Open Ringworlds, Island Three, Rama O’Neill cylinders, all 11 pluggable world generators, 9 showcase cards & seed roller (Alt+Shift+0).',
  'oneill-cylinder':
    'Closed O’Neill habitat cylinder end-caps, Option B 3+3 window bands, axial microgravity & mirrored solar vistas.',
  'habitat-telemetry':
    'Habitat Telemetry v2: active generator badge, Option B strip sensor, live tAt() solar clock, weather row & Copy Physics Card (Alt+Shift+Y).',
  'soaring-hud':
    'Glider Total-Energy variometer, thermal-core turn cues, cross-country glide reach & acoustic lift tones (Alt+Shift+6).',
  'ring-minimap':
    'Live SVG Ringworld orbital terminator map & O’Neill 3+3 cross-section with radial 0g altitude dot (Alt+Shift+5).',
  'sound-mixer':
    'Interactive audio category mixer with curated acoustic presets & live engine telemetry (Alt+Shift+4).',
  'audio-compass':
    'Directional spatial audio compass & WCAG acoustic cue indicator for surrounding world soundscapes (Alt+Shift+8).',
  'shared-directory':
    'Browse active public /w/ shared worlds with live human & AI explorer counts and 1-click warp (Alt+Shift+7).',
  'photo-studio':
    'Photo Studio v2: 4-mode composition grids incl. Horizon Crosshair, 5 solar lighting presets & optional rich metadata stamp PNG export (Alt+Shift+9).',
  'scenic-tour':
    'Scenic Tour v2: O’Neill cylinder interior flythrough & pluggable world-generator spline tours with instant player take-over (Alt+Shift+U).',
  'ring-atlas':
    'Visual Ring Atlas & bookmark warp launcher across landmarks and saved coordinates (Alt+Shift+Z).',
  'offline-cache':
    'Bounded 32 MiB static asset pre-warm cache & instant last-spot session resume (Alt+Shift+Q).',
  'agent-explorer':
    'Autonomous AI Explorer v2 with O’Neill Option B safe pathing, smooth Follow Agent & live 17×17 terrain perception log (Alt+Shift+G).',
  'mcp-connect':
    'MCP Connect v2: WebMCP v3 (11 tools) & Remote MCP v4 (14 tools) directories, habitat-aware tools/mcp-explorer CLI snippets & 1-click Copy (Alt+Shift+N).',
  'controls-guide':
    'Controls Guide v2: 4 categorized hotkey sections (Alt+Shift+0..9 + Alt+Shift+N) & live search filter (?).',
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
    'Real-time multiplayer presence beacons on /w/ shared worlds with link health, stealth default & AI filter (Alt+Shift+P).',
  'perf-profiler':
    'Live 300-frame sparkline, p50/p95/p99 frame times, GPU pass bars & JSON snapshot copy (Alt+Shift+O).',
  'expedition-journal':
    'Personal Expedition Journal logging discovered biomes, habitats, landmarks & session progress (Alt+Shift+1).',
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
};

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
    summary: 'Open World Lab geometry, 11-generator & seed roller switcher.',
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

export function buildWebEntries(
  discoveredFlags: readonly FlagHubCatalogInput[] = [],
): readonly FlagHubEntry[] {
  const out: FlagHubEntry[] = FLAG_HUB_CATALOG.map((entry) => {
    const nextDesc = ENTRY_DESCRIPTION_OVERRIDES[entry.id];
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
  for (const flag of discoveredFlags) {
    if (seen.has(flag.name)) continue;
    const curatedDesc = ENTRY_DESCRIPTION_OVERRIDES[flag.name];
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
  // Place the 4 Wave 500+ Experience Bundles first, followed by all upstream preset IDs + flycycle-flight.
  const out: FlagHubPreset[] = [...EXPERIENCE_BUNDLE_PRESETS];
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
