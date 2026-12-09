// Pure canonical `@arcward/address` preset definitions and URL builder for the standalone
// Ringworld & No Man's Sky Flight Showcase launcher (`demos/ringworld-flight-showcase/`).
import { formatAddress, parseAddress } from '../../packages/address/src/index.ts';
import type { RingOverrides, WorldAddress } from '../../packages/core/src/index.ts';

export type ShowcaseTargetOrigin = 'https://arcward.app' | 'http://localhost:5173' | '';

export interface ShowcasePreset {
  readonly id: string;
  readonly category: 'Composite' | 'Flight & Craft' | 'Megastructures' | 'Worlds & Generators';
  readonly title: string;
  readonly summary: string;
  readonly badges: readonly string[];
  readonly ring: string;
  readonly t: number;
  readonly look: readonly [number, number];
  readonly alt: number;
  readonly gen?: string;
  readonly overrides: RingOverrides;
  readonly flags: readonly string[];
  readonly hotkeys?: string;
}

export interface ShowcaseOptionToggle {
  readonly id: string;
  readonly flag: string;
  readonly label: string;
  readonly summary: string;
}

export const SHOWCASE_MODIFIER_FLAGS: readonly ShowcaseOptionToggle[] = [
  {
    id: 'mod-fly',
    flag: 'fly',
    label: 'Start Airborne (+fly)',
    summary: 'Boot directly in aerial flight mode instead of walking on the ground.',
  },
  {
    id: 'mod-craft',
    flag: 'craft',
    label: 'Craft Tiers (+craft)',
    summary: 'Enable Suit Boost, Kzinti Flycycle & Personal Starship tier switcher.',
  },
  {
    id: 'mod-models',
    flag: 'models',
    label: '3D Models (+models)',
    summary: 'Enable instanced procedural 3D Flycycle, Starship & station GLB meshes.',
  },
  {
    id: 'mod-flag-hub',
    flag: 'flag-hub',
    label: 'Flag Hub (+flag-hub)',
    summary: 'Include live Milestone Flag Explorer overlay via Shift+F.',
  },
];

export const RINGWORLD_SHOWCASE_PRESETS: readonly ShowcasePreset[] = [
  {
    id: 'ringworld-flight',
    category: 'Composite',
    title: 'Full Ringworld Flight Bundle',
    summary:
      'One-flag composite activating Sky Riders, sonic vapor cones, warp streaks, rim spires, space tethers, shadow squares, starship docks & all flight HUDs.',
    badges: ['Niven + NMS', 'Composite Flag', '?flags=ringworld-flight'],
    ring: 'amber-hollow',
    t: 0.38,
    look: [0, 16],
    alt: 220,
    overrides: { ringClass: 'great' },
    flags: ['ringworld-flight'],
    hotkeys: 'Alt+Shift+F Deck · Alt+Shift+T Trials · Alt+Shift+= Autopilot · Alt+Shift+6 Soaring',
  },
  {
    id: 'sky-riders-sonic-cone',
    category: 'Flight & Craft',
    title: 'Sky Riders + Mach Sonic Cone',
    summary:
      'Niven Ringworld Feline Sky-Rider aerial patrols flying in patrol formations alongside No Man’s Sky transonic condensation cones & shock diamonds.',
    badges: ['Sky Riders', 'Sonic Cone', 'Metal 3 f16'],
    ring: 'amber-hollow',
    t: 0.4,
    look: [12, 10],
    alt: 180,
    overrides: { ringClass: 'tuned' },
    flags: ['sky-riders', 'craft-sonic-cone'],
    hotkeys: 'Press F to fly · Space up · C down · Scroll speed',
  },
  {
    id: 'warp-spires-tethers',
    category: 'Megastructures',
    title: 'Warp Streaks, Rim Spires & Space Tethers',
    summary:
      'High-speed NMS warp starlight streaks framing colossal Ringworld rim-wall structural spires and orbital skyhook beanstalk tethers climbing the Arch.',
    badges: ['Warp Streaks', 'Rim Spires', 'Space Tethers'],
    ring: 'velvet-ridge',
    t: 0.36,
    look: [0, 26],
    alt: 320,
    overrides: { ringClass: 'great' },
    flags: ['warp-streaks', 'rim-spires', 'space-tethers'],
    hotkeys: 'Look upward (+26 deg pitch) to sweep the tethers and rim spires',
  },
  {
    id: 'shadow-squares',
    category: 'Megastructures',
    title: 'Orbiting Shadow-Square Eclipse Curtain',
    summary:
      'Larry Niven’s orbital shadow-square ring sweeping across the central star with tensile wire filaments and diamond-ring eclipse rim flare.',
    badges: ['Niven Canon', 'Eclipse Curtain', 'PASS 264'],
    ring: 'amber-hollow',
    t: 0.49,
    look: [0, 42],
    alt: 120,
    overrides: { ringClass: 'great', light: 'squares' },
    flags: ['shadow-squares'],
    hotkeys: 'KeyT adjusts orbital day fraction across eclipse transit',
  },
  {
    id: 'boost-overdrive-docks',
    category: 'Flight & Craft',
    title: 'Boost Overdrive & Starship Docks',
    summary:
      'No Man’s Sky boost overdrive telemetry HUD paired with illuminated orbital starship docking pads and approach guidance beacons.',
    badges: ['Boost Overdrive', 'Starship Docks', 'NMS HUD'],
    ring: 'jade-reach',
    t: 0.39,
    look: [0, 8],
    alt: 140,
    overrides: { ringClass: 'tuned' },
    flags: ['boost-overdrive', 'starship-docks'],
    hotkeys: 'Boost HUD monitors heat & overdrive surge cadence',
  },
  {
    id: 'oneill-option-b-flight',
    category: 'Worlds & Generators',
    title: 'O’Neill Island Three (Option B 3+3)',
    summary:
      'Closed Island Three habitat cylinder with 6 alternating 60-degree strips (3 land + 3 glass window bays), axial 0g telemetry, cityglow & full flight showcase.',
    badges: ['Option B 3+3', 'oneill-banded-v1', 'O’Neill Telemetry'],
    ring: 'island-three-banded',
    t: 0.42,
    look: [0, 22],
    alt: 280,
    gen: 'oneill-banded-v1',
    overrides: {
      ringClass: 'bishop',
      radiusM: 3_259.5,
      widthM: 32_000,
      light: 'artificial',
      gravityG: 1,
      oceanFraction: 0.25,
    },
    flags: ['oneill-cylinder', 'habitat-telemetry', 'cylinder-cityglow', 'ringworld-flight'],
    hotkeys: 'Alt+Shift+Y g(h) + Option B strip readout · Alt+Shift+5 mini-map',
  },
  {
    id: 'fist-of-god-flight',
    category: 'Worlds & Generators',
    title: 'Fist-of-God Crater Spire Soaring',
    summary:
      'Niven’s colossal Fist-of-God Ringworld impact mound protruding above the air slab — ideal high-altitude soaring target for Flycycles & Ships.',
    badges: ['fist-of-god-v1', 'Great Ring', 'High Altitude'],
    ring: 'fist-of-god-spire',
    t: 0.38,
    look: [0, 14],
    alt: 420,
    gen: 'fist-of-god-v1',
    overrides: { ringClass: 'great' },
    flags: ['ringworld-flight', 'soaring-hud'],
    hotkeys: 'KeyL thermals · Alt+Shift+6 Total-Energy variometer',
  },
];

export interface BuiltShowcaseUrl {
  readonly path: string;
  readonly href: string;
  readonly parsedFlags: readonly string[];
}

/**
 * Builds a canonical `@arcward/address` URL (`formatAddress`) for `preset`, safely merging any
 * optional modifier flags and deduplicating tokens without hand-concatenated query strings.
 */
export function buildShowcaseUrl(
  preset: ShowcasePreset,
  targetOrigin: ShowcaseTargetOrigin = 'https://arcward.app',
  extraFlags: Iterable<string> = [],
): BuiltShowcaseUrl {
  const mergedFlags = new Set<string>(preset.flags);
  for (const flag of extraFlags) {
    const clean = flag.trim().toLowerCase();
    if (clean) mergedFlags.add(clean);
  }

  const address: WorldAddress = {
    ring: preset.ring,
    t: preset.t,
    look: [preset.look[0], preset.look[1]],
    alt: preset.alt,
    ...(preset.gen ? { gen: preset.gen } : {}),
    overrides: preset.overrides,
    flags: [...mergedFlags],
  };

  const path = formatAddress(address);
  const parsed = parseAddress(path);
  if ('error' in parsed) {
    throw new Error(`Invalid showcase preset address "${preset.id}": ${parsed.error}`);
  }

  const safeOrigin =
    targetOrigin === 'https://arcward.app' || targetOrigin === 'http://localhost:5173'
      ? targetOrigin
      : '';
  return {
    path,
    href: `${safeOrigin}${path}`,
    parsedFlags: parsed.flags,
  };
}
