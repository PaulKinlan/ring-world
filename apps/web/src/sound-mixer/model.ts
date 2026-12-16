// Pure state, persistence, acoustic environment classification, AudioDirector bridge syncing,
// and hotkey guards for the lazy `?flags=sound-mixer` feature.
import type { RingSpec } from '@arcward/core';
import { inheritEntry } from '@arcward/worldgen';
import {
  classifySoundMixerHabitatStatus,
  resolveSoundMixerBandPairs,
} from './model/environment.ts';
import { getSoundMixerPreset } from './model/presets.ts';
import type {
  SoundMixerGeneratorSoundscape,
  SoundMixerHabitatStatus,
  SoundMixerSnapshotInput,
} from './model/types.ts';

export {
  SOUND_MIXER_CHANNELS,
  type SoundMixerChannelDef,
  type SoundMixerChannelId,
} from './channels.ts';
export {
  classifyAcousticEnvironment,
  classifySoundMixerHabitatStatus,
  resolveSoundMixerBandPairs,
  wrapSoundMixerAbsS,
} from './model/environment.ts';
export {
  applyMixerToDirector,
  isSoundMixerCleanViewActive,
  isSoundMixerModalOpen,
  shouldCloseSoundMixerOnEscape,
  shouldToggleSoundMixer,
} from './model/guards.ts';
export {
  applySoundMixerPreset,
  detectSoundMixerPreset,
  getSoundMixerPreset,
  loadSoundMixerState,
  normalizeSoundMixerState,
  SOUND_MIXER_PRESETS,
  saveSoundMixerState,
} from './model/presets.ts';
export { extractDirectorTelemetry } from './model/telemetry.ts';
export {
  A11Y_SETTINGS_CHANGE_EVENT_NAME,
  A11Y_SETTINGS_EVENT_NAME,
  type AcousticEnvironmentBadge,
  type AcousticEnvironmentKind,
  AUDIO_DIRECTOR_GLOBAL_KEY,
  AUDIO_DIRECTOR_STATUS_EVENT_NAME,
  type AudioDirectorBridgeLike,
  DEFAULT_SOUND_MIXER_STATE,
  MAX_SOUND_MIXER_STORAGE_BYTES,
  SOUND_MIXER_EVENT,
  SOUND_MIXER_STORAGE_KEY,
  type SoundMixerAtmosphereMode,
  type SoundMixerEngineChip,
  type SoundMixerEngineChipId,
  type SoundMixerGeneratorSoundscape,
  type SoundMixerHabitatStatus,
  type SoundMixerPoseLike,
  type SoundMixerPresetDef,
  type SoundMixerPresetId,
  type SoundMixerPresetSelection,
  type SoundMixerSnapshotInput,
  type SoundMixerState,
  type SoundMixerStripKind,
  type StorageLike,
} from './model/types.ts';

/** Procedural soundscape layer inventory across all 20 live built-in world generators. */
const ONEILL_HABITAT_SOUNDSCAPE: { readonly label: string; readonly layers: readonly string[] } = {
  label: "O'Neill Interior FDN",
  layers: ['cylinder-resonance', 'biome-bed', 'water-acoustics', 'fauna', 'beacons'],
};

const GENERATOR_SOUNDSCAPE_PROFILES: Readonly<
  Record<string, { readonly label: string; readonly layers: readonly string[] }>
> = {
  'ring-v1': {
    label: 'Open Ring Temperate',
    layers: ['biome-bed', 'water-acoustics', 'weather', 'fauna', 'beacons'],
  },
  'oneill-habitat-v1': ONEILL_HABITAT_SOUNDSCAPE,
  'topopolis-v1': inheritEntry(ONEILL_HABITAT_SOUNDSCAPE, {
    label: 'Topopolis',
  }),
  'oneill-banded-v1': {
    label: "O'Neill Banded Interior",
    layers: [
      'cylinder-resonance',
      'aurora-choir',
      'biome-bed',
      'water-acoustics',
      'weather',
      'fauna',
      'beacons',
    ],
  },
  'volcanic-caldera-v1': {
    label: 'Volcanic Geothermal',
    layers: ['volcanic-geothermal', 'biome-bed', 'weather', 'beacons'],
  },
  'glacial-icecap-v1': {
    label: 'Glacial Icecap',
    layers: ['alpine-glacier', 'aurora-choir', 'biome-bed', 'weather', 'beacons'],
  },
  'alpine-fjord-v1': {
    label: 'Alpine Fjord & Calving',
    layers: ['alpine-glacier', 'water-acoustics', 'biome-bed', 'weather', 'fauna'],
  },
  'braided-delta-v1': {
    label: 'Braided Delta Rapids',
    layers: ['tidal-estuary', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'coral-atoll-v1': {
    label: 'Coral Atoll Surf',
    layers: ['coral-lagoon', 'water-acoustics', 'biome-bed', 'weather', 'fauna'],
  },
  'archipelago-v1': {
    label: 'Archipelago Surf',
    layers: ['coral-lagoon', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'karst-towers-v1': {
    label: 'Karst Falls & Echoes',
    layers: ['water-acoustics', 'cave-drip', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'canyon-rift-v1': {
    label: 'Canyon Rift Reverb',
    layers: ['desert-canyon', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'cloud-forest-v1': {
    label: 'Tepui Cloud Forest',
    layers: ['redwood-canopy', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'salt-flats-v1': {
    label: 'Salar Salt-Flat Stillness',
    layers: ['salar-saltflats', 'desert-canyon', 'biome-bed', 'weather', 'beacons'],
  },
  'desert-dunes-v1': {
    label: 'Desert Dune Wind',
    layers: ['desert-canyon', 'biome-bed', 'weather', 'beacons'],
  },
  'mesa-buttes-v1': {
    label: 'Mesa Canyon Wind',
    layers: ['obsidian-steppe', 'desert-canyon', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'basalt-columns-v1': {
    label: 'Basalt Sea-Stack Surf',
    layers: ['obsidian-steppe', 'water-acoustics', 'biome-bed', 'weather', 'fauna'],
  },
  'terraced-garden-v1': {
    label: 'Terraced Garden Breeze',
    layers: ['redwood-canopy', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'fist-of-god-v1': {
    label: 'High-Peak Alpine Wind',
    layers: ['alpine-glacier', 'biome-bed', 'weather', 'beacons'],
  },
  'badlands-hoodoos-v1': {
    label: 'Badlands Hoodoo Wind',
    layers: ['desert-canyon', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'glacial-lagoons-v1': {
    label: 'Glacial Lagoon & Icebergs',
    layers: ['alpine-glacier', 'aurora-choir', 'water-acoustics', 'biome-bed', 'weather', 'fauna'],
  },
  'sea-stacks-v1': {
    label: 'Sea-Stack Headland Surf',
    layers: ['obsidian-steppe', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'limestone-cenotes-v1': {
    label: 'Turquoise Cenote Karst',
    layers: [
      'tidal-estuary',
      'water-acoustics',
      'cave-drip',
      'biome-bed',
      'weather',
      'fauna',
      'beacons',
    ],
  },
  'mangrove-deltas-v1': {
    label: 'Tidal Mangrove Deltas',
    layers: ['tidal-estuary', 'water-acoustics', 'biome-bed', 'weather', 'fauna', 'beacons'],
  },
  'obsidian-steppes-v1': {
    label: 'Obsidian Basalt Steppes',
    layers: ['obsidian-steppe', 'desert-canyon', 'biome-bed', 'weather', 'beacons'],
  },
  'bioluminescent-fjords-v1': {
    label: 'Bioluminescent Fjord Surf',
    layers: [
      'coral-lagoon',
      'alpine-glacier',
      'aurora-choir',
      'water-acoustics',
      'biome-bed',
      'weather',
      'fauna',
      'beacons',
    ],
  },
  'redwood-calderas-v1': {
    label: 'Redwood Caldera Canopy',
    layers: [
      'redwood-canopy',
      'volcanic-geothermal',
      'water-acoustics',
      'biome-bed',
      'weather',
      'fauna',
      'beacons',
    ],
  },
};

/** Returns true when `generatorId` has a curated non-fallback soundscape profile. */
export function hasCuratedSoundscapeProfile(generatorId: string): boolean {
  return Object.hasOwn(GENERATOR_SOUNDSCAPE_PROFILES, generatorId);
}

/**
 * Resolves the active procedural audio layers for all 20 built-in world generators (with graceful
 * fallback for future generators), honoring airless vacuum, wrecked-hulk silence, and O'Neill
 * Option B glass window muting.
 */
export function resolveSoundMixerGeneratorSoundscape(
  spec:
    | (Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'atmosphere' | 'name'> & {
        readonly condition?: RingSpec['condition'];
        readonly generator?: string;
      })
    | null
    | undefined,
  habitatStatus?: SoundMixerHabitatStatus | null,
): SoundMixerGeneratorSoundscape {
  const status = habitatStatus ?? classifySoundMixerHabitatStatus(spec);
  const rawGen = typeof spec?.generator === 'string' && spec.generator.trim() ? spec.generator : '';
  const fallbackId =
    spec?.ends === 'caps'
      ? resolveSoundMixerBandPairs(spec) >= 1
        ? 'oneill-banded-v1'
        : 'oneill-habitat-v1'
      : 'ring-v1';
  const generatorId = rawGen || fallbackId;
  const entry = Object.hasOwn(GENERATOR_SOUNDSCAPE_PROFILES, generatorId)
    ? (GENERATOR_SOUNDSCAPE_PROFILES[generatorId] as {
        readonly label: string;
        readonly layers: readonly string[];
      })
    : (GENERATOR_SOUNDSCAPE_PROFILES[fallbackId] as {
        readonly label: string;
        readonly layers: readonly string[];
      });

  if (status.isSilent) {
    return {
      generatorId,
      profileLabel: entry.label,
      layers: [],
      mutedReason: status.atmosphereLabel,
    };
  }

  let layers = [...entry.layers];
  if (spec?.ends === 'caps' && !layers.includes('cylinder-resonance')) {
    layers = ['cylinder-resonance', ...layers];
  }
  if (status.inOptionBWindow) {
    const windowLayers = layers.filter(
      (l) =>
        l === 'cylinder-resonance' || l === 'aurora-choir' || l === 'weather' || l === 'beacons',
    );
    return {
      generatorId,
      profileLabel: entry.label,
      layers: windowLayers.length > 0 ? windowLayers : ['cylinder-resonance', 'beacons'],
      mutedReason: 'Glass Window · Muted',
    };
  }
  return {
    generatorId,
    profileLabel: entry.label,
    layers,
    mutedReason: null,
  };
}

/** Formats a shareable multi-line Mix Preset & Live Soundscape Snapshot for 1-click clipboard copy. */
export function formatSoundMixerSnapshotText(input: SoundMixerSnapshotInput): string {
  const presetDef = getSoundMixerPreset(input.state.preset);
  const presetLabel = presetDef ? presetDef.label : 'Custom';
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const layersText =
    input.soundscape.layers.length > 0
      ? input.soundscape.layers.join(', ')
      : `None (${input.soundscape.mutedReason ?? 'Silent'})`;
  const lines = [
    `Arcward Sound Mixer Snapshot — ${input.soundscape.profileLabel} (${input.soundscape.generatorId})`,
    `Preset: ${presetLabel} | Mix: ${input.state.mono ? 'Mono' : 'Stereo'} | Mute: ${input.state.muted ? 'Muted' : 'Live'}`,
    `Buses: Master ${pct(input.state.master)} | Music ${pct(input.state.music)} | Habitat ${pct(input.state.habitat)} | Movement ${pct(input.state.movement)} | Weather ${pct(input.state.weather)}`,
    `Environment: ${input.environment.label} | Atmosphere: ${input.habitatStatus.atmosphereLabel} | Zone: ${input.habitatStatus.zoneStatusLabel}`,
    `Procedural Layers: ${layersText}${input.soundscape.mutedReason && input.soundscape.layers.length > 0 ? ` (${input.soundscape.mutedReason})` : ''}`,
  ];
  if (input.telemetry.length > 0) {
    lines.push(
      `Director Telemetry: ${input.telemetry.map((c) => `${c.label}=${c.detail}`).join(' | ')}`,
    );
  }
  return lines.join('\n');
}
