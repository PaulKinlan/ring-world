// A small, fixed catalogue for the Flag Hub panel and helper tests. The panel takes its entries as input (the web app derives them from each flag's own definition), so tests supply their own rather than reading a catalogue from this package.
import type { FlagHubEntry } from './types.ts';

export const FIXTURE_FLAG_HUB_CATALOG: readonly FlagHubEntry[] = [
  {
    id: 'craft',
    label: 'Craft',
    milestone: 'm2-craft-audio',
    description: 'Flight and surface craft controls.',
  },
  {
    id: 'audio-stings',
    label: 'Audio Stings',
    milestone: 'm2-craft-audio',
    description: 'Earned-moment stings.',
  },
  {
    id: 'fauna',
    label: 'Fauna',
    milestone: 'm3-living-ring',
    description: 'Wildlife herds.',
  },
  {
    id: 'weather',
    label: 'Weather',
    milestone: 'm3-living-ring',
    description: 'Living weather.',
  },
  {
    id: 'underground-caves',
    label: 'Underground Caves',
    milestone: 'm4-transit-lore-building',
    description: 'Subterranean caverns.',
  },
  {
    id: 'caves-lighting',
    label: 'Caves Lighting',
    milestone: 'm4-transit-lore-building',
    description: 'Cave lighting and headlamp.',
    implies: ['underground-caves'],
  },
  {
    id: 'gear',
    label: 'Gear',
    milestone: 'm5-survival-inventory',
    description: 'Opt-in gear kit.',
  },
  {
    id: 'system-space',
    label: 'System Space',
    milestone: 'm6-beyond-ring',
    description: 'Whole-ring space flight.',
  },
];
