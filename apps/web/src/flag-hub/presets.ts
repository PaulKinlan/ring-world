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

/** Four curated 1-click Wave 500+ Experience Bundles placed at the top of the Flag Hub modal. */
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
      'Closed O’Neill cylinder end-caps & 3+3 windows, 7-generator World Lab switcher & live microgravity g(h) telemetry.',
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
    'Flagship Living Explore v3 bundle: optical spectacles, living weather, Audio Director, Controls Guide & 4 Preset Packs (Alt+Shift+L).',
  'world-lab':
    'World Lab switcher for Open Ringworlds, Island Three, Rama O’Neill cylinders & pluggable world generators (Alt+Shift+0).',
  'oneill-cylinder':
    'Closed O’Neill habitat cylinder end-caps, Option B 3+3 window bands, axial microgravity & mirrored solar vistas.',
  'habitat-telemetry':
    'Live effective gravity g(h), axis microgravity zone, end-cap distance & Option B strip telemetry pill (Alt+Shift+Y).',
  'soaring-hud':
    'Glider Total-Energy variometer, thermal-core turn cues, cross-country glide reach & acoustic lift tones.',
  'ring-minimap':
    'Live SVG Ringworld orbital terminator map & O’Neill 3+3 cross-section with radial 0g altitude dot (Alt+Shift+5).',
  'sound-mixer':
    'Interactive audio category mixer for ambience, weather, fauna, music & UI spatial balance.',
  'audio-compass':
    'Directional spatial audio compass & WCAG acoustic cue indicator for surrounding world soundscapes.',
  'shared-directory':
    'Browse active public /w/ shared worlds with live human & AI explorer counts and 1-click warp.',
  'photo-studio':
    'Rule-of-Thirds & Golden Spiral SVG guides, solo lighting presets, aspect letterbox framing & stamped PNG export (Alt+Shift+9).',
  'scenic-tour':
    'World-aware 5-stop spline scenic flyover tour with instant player take-over (Alt+Shift+U).',
  'ring-atlas':
    'Visual Ring Atlas & bookmark warp launcher across landmarks and saved coordinates (Alt+Shift+Z).',
  'offline-cache':
    'Bounded 32 MiB static asset pre-warm cache & instant last-spot session resume (Alt+Shift+Q).',
  'agent-explorer':
    'Autonomous in-world AI explorer companions with live 17×17 terrain perception lens & reasoning log (Alt+Shift+G).',
  'mcp-connect':
    'Invite an AI Agent: 1-click Copy mcpServers JSON, Explorer Prompt & live WebMCP tool status (Alt+Shift+N).',
  'controls-guide':
    'Adaptive quick-reference controls overlay for Trackpad/Keyboard, Touch, Gamepad & one-handed presets (?).',
  'contextual-hud':
    'Quietly fades idle HUD chrome during exploration; hover edges or press Alt+Shift+K to reveal.',
  'weather-coupled':
    'World-coupled living rainstorms, gusts, shifting cloud decks & localized downpours.',
  'audio-director':
    'Adaptive soundscape director mixing biome, altitude, habitat acoustics & WCAG directional captions (Alt+Shift+D).',
  'thermal-plumes':
    'Diegetic sunlit mist & pollen rising thermal updraft ribbons for soaring flight.',
  'shared-edits':
    'Phase-3 collaborative synced digging & building on /w/ shared worlds with optimistic rollback (Alt+Shift+X).',
  'live-presence':
    'Real-time multiplayer presence beacons on /w/ shared worlds with stealth default & AI filter (Alt+Shift+P).',
  'perf-profiler':
    'Live 300-frame sparkline, p50/p95/p99 frame times, GPU pass bars & JSON snapshot copy (Alt+Shift+O).',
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
    summary: 'Open World Lab geometry & 7-generator switcher.',
    flag: 'world-lab',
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
    summary: 'Open composition guides, solo lighting presets & stamped PNG postcard studio.',
    flag: 'photo-studio',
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
