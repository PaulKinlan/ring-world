// Curated web Flag Hub presets, catalog refinements, and live M2-M6 hotkey guides
// (Refs #1413, #1644, #331). Layered cleanly atop `@arcward/ui` defaults without altering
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
import { allFlags, type FeatureFlag } from '../skeleton/flags.ts';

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
];

function formatFlagLabel(id: string): string {
  return id
    .split('-')
    .filter((part) => part.length > 0)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(' ');
}

function safeAllFlags(): readonly Pick<FeatureFlag, 'name' | 'turnsOn'>[] {
  try {
    const found = allFlags();
    return Array.isArray(found) ? found : [];
  } catch {
    return [];
  }
}

/**
 * Builds the web Flag Hub catalog by preserving all curated entries first and
 * auto-synthesizing fallback entries for any additional flags registered under
 * `apps/web/src/flags/*.ts` (upholding `docs/design/09-parallel-development.md`
 * so parallel feature-flag PRs never collide on a central registry).
 */
export function buildWebEntries(
  registeredFlags: readonly Pick<FeatureFlag, 'name' | 'turnsOn'>[] = safeAllFlags(),
): readonly FlagHubEntry[] {
  const out: FlagHubEntry[] = FLAG_HUB_CATALOG.map((entry) => {
    const nextDesc = ENTRY_DESCRIPTION_OVERRIDES[entry.id];
    return nextDesc ? { ...entry, description: nextDesc } : entry;
  });
  if (!out.some((e) => e.id === FLAG_HUB_FLAG)) {
    out.push({
      id: FLAG_HUB_FLAG,
      label: 'Flag Hub Explorer',
      milestone: 'other',
      description: 'Interactive Milestone Flag Explorer & curated preset switcher (Shift+F).',
    });
  }
  const seen = new Set(out.map((e) => e.id));
  const extras: FlagHubEntry[] = [];
  if (Array.isArray(registeredFlags)) {
    for (const flag of registeredFlags) {
      if (!flag || typeof flag !== 'object' || typeof flag.name !== 'string') continue;
      const id = flag.name.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const turnsOn = typeof flag.turnsOn === 'string' ? flag.turnsOn.trim() : '';
      extras.push({
        id,
        label: formatFlagLabel(id) || id,
        milestone: 'other',
        description: turnsOn.length > 0 ? turnsOn : `Experimental feature flag (${id}).`,
      });
    }
  }
  extras.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const extra of extras) out.push(extra);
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
  // Place Flycycle flight cleanly after M2 Models & Landmarks while preserving all upstream preset IDs.
  const out: FlagHubPreset[] = [];
  for (const preset of base) {
    out.push(preset);
    if (preset.id === 'm2-models-landmarks') {
      for (const extra of EXTRA_WEB_PRESETS) {
        if (!base.some((p) => p.id === extra.id)) {
          out.push(extra);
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
