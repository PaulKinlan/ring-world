// Public contract and pure flag-list helpers for `ui-flag-hub` (?flags=flag-hub, #1414).
// Paired cleanly with `apps/web` `web-flag-hub-flag` (`attachFlagHub`).

export const FLAG_HUB_FLAG = 'flag-hub';
export const FLAG_HUB_EVENT = 'arcward:flag-hub';
export const FLAG_HUB_APPLY_EVENT = 'arcward:flag-hub-apply';
export const FLAG_HUB_READY_EVENT = 'arcward:flag-hub-ready';

export type FlagHubMilestoneId =
  | 'm2-craft-audio'
  | 'm3-living-ring'
  | 'm4-transit-lore-building'
  | 'm5-survival-inventory'
  | 'm6-beyond-ring'
  | 'other';

export interface FlagHubMilestoneMeta {
  readonly id: FlagHubMilestoneId;
  readonly label: string;
  readonly summary: string;
}

export interface FlagHubEntry {
  readonly id: string;
  readonly label: string;
  readonly milestone: FlagHubMilestoneId;
  readonly description: string;
  readonly implies?: readonly string[];
}

export interface FlagHubPreset {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly flags: readonly string[];
}

export interface FlagHubWorkbench {
  readonly id: string;
  readonly label: string;
  readonly pkg: string;
  readonly summary: string;
  readonly href: string;
}

export interface FlagHubItem {
  readonly name: string;
  readonly task: string;
  readonly turnsOn: string;
  readonly active: boolean;
}

export type FlagHubApplySource = 'toggle' | 'preset' | 'apply' | 'clear';

export interface FlagHubDetail {
  readonly active?: boolean;
  readonly visible?: boolean;
  readonly open?: boolean;
  readonly activeFlags?: readonly string[];
  readonly availableFlags?: readonly FlagHubItem[];
  readonly urlPreview?: string;
  readonly entries?: readonly FlagHubEntry[];
  readonly presets?: readonly FlagHubPreset[];
  readonly workbenches?: readonly FlagHubWorkbench[];
  readonly note?: string;
  readonly keepHubFlag?: boolean;
}

export type FlagHubPanelDetail = FlagHubDetail;

export interface NormalizedFlagHubDetail {
  readonly visible: boolean;
  readonly open: boolean | undefined;
  readonly activeFlags: readonly string[];
  readonly availableFlags: readonly FlagHubItem[];
  readonly urlPreview: string;
  readonly entries: readonly FlagHubEntry[];
  readonly presets: readonly FlagHubPreset[];
  readonly workbenches: readonly FlagHubWorkbench[];
  readonly note: string;
  readonly keepHubFlag: boolean;
}

export interface FlagHubApplyDetail {
  readonly flags: readonly string[];
  readonly keepHub: boolean;
  readonly presetId: string | null;
  readonly source: FlagHubApplySource;
  readonly urlQuery: string;
}

export const FLAG_HUB_MILESTONES: readonly FlagHubMilestoneMeta[] = [
  {
    id: 'm2-craft-audio',
    label: 'M2 Craft & Audio',
    summary: 'Flight drive, ground acoustics, earned audio stings, wind & scale guides.',
  },
  {
    id: 'm3-living-ring',
    label: 'M3 Living Ring',
    summary: 'Wildlife herds, ecology flora, storms, thermals, stellar light & sky beacons.',
  },
  {
    id: 'm4-transit-lore-building',
    label: 'M4 Transit / Lore / Building',
    summary:
      'Rim transit tubes, cave lighting, ring lore decoder, artifacts, cairns, markings & shelters.',
  },
  {
    id: 'm5-survival-inventory',
    label: 'M5 Survival, Gear & Comfort',
    summary:
      'Survival vitals, opt-in gear kit, quick jumps, a11y settings, HUD callouts & mobile layout.',
  },
  {
    id: 'm6-beyond-ring',
    label: 'M6 Beyond the Ring & Dev',
    summary:
      'Whole-ring space flight, high-detail rendering, shader/crash debug tools & atlas storage.',
  },
  {
    id: 'other',
    label: 'Other Registered Flags',
    summary: 'Additional auto-discovered flags available in the current web build.',
  },
];

export const FLAG_HUB_CATALOG: readonly FlagHubEntry[] = [
  // M2 Craft & Audio
  {
    id: 'craft',
    label: 'Craft',
    milestone: 'm2-craft-audio',
    description: 'Flight & surface craft controls with airframe telemetry.',
  },
  {
    id: 'chord-drive',
    label: 'Chord Drive',
    milestone: 'm2-craft-audio',
    description: 'Harmonic chord-drive arc and thrust resonance HUD (KeyG/KeyH).',
    implies: ['craft'],
  },
  {
    id: 'audio-soundscape',
    label: 'Audio Soundscape',
    milestone: 'm2-craft-audio',
    description: 'Slipstream wind, altitude hush, footsteps, hall reverb & directional captions.',
  },
  {
    id: 'audio-stings',
    label: 'Audio Stings',
    milestone: 'm2-craft-audio',
    description: 'Ring-seeded earned-moment stings for discovery, dawn & arch views.',
  },
  {
    id: 'audio-ambience',
    label: 'Audio Ambience',
    milestone: 'm2-craft-audio',
    description: 'Procedural AudioWorklet wind, thin-air fade & shoreline water ambience.',
  },
  {
    id: 'digging',
    label: 'Digging',
    milestone: 'm2-craft-audio',
    description: 'Smooth Surface Nets terrain excavation & surface core sampling.',
  },
  {
    id: 'scale-guide',
    label: 'Scale Guide',
    milestone: 'm2-craft-audio',
    description: 'Interactive distance & ring-curvature scale overlays (Earth & Moon).',
  },
  {
    id: 'arch-sightlines',
    label: 'Arch Sightlines',
    milestone: 'm2-craft-audio',
    description: 'Overhead ring-arch landmark callouts, gaze readout & shadow sightlines (KeyO).',
  },

  // M3 Living Ring
  {
    id: 'fauna',
    label: 'Fauna',
    milestone: 'm3-living-ring',
    description: 'Boid herds, terrain-conforming wildlife, and directional calls.',
  },
  {
    id: 'ecology',
    label: 'Ecology',
    milestone: 'm3-living-ring',
    description: 'Whole-ring seasonal ecology balance and Field Readout HUD (Shift+E).',
  },
  {
    id: 'overview-plants',
    label: 'Overview Plants',
    milestone: 'm3-living-ring',
    description: 'Living-world forest and biosphere colour cover along the sky arch.',
  },
  {
    id: 'micro-life',
    label: 'Micro Life',
    milestone: 'm3-living-ring',
    description: 'GPU-driven sunlit pollen, twilight fireflies, and wind-carried debris.',
  },
  {
    id: 'weather',
    label: 'Weather',
    milestone: 'm3-living-ring',
    description: 'Synoptic storm fronts, telemetry HUD (Shift+W), and delayed thunder audio.',
  },
  {
    id: 'weather-precip',
    label: 'Weather Precip',
    milestone: 'm3-living-ring',
    description: 'GPU rain streaks, snow crystals, dust sheets & WCAG lightning flashes.',
    implies: ['weather'],
  },
  {
    id: 'terminator-weather',
    label: 'Terminator Weather',
    milestone: 'm3-living-ring',
    description: 'Shadow-square dawn mist, dew glint & dusk cooling gusts.',
  },
  {
    id: 'ring-thermals',
    label: 'Ring Thermals',
    milestone: 'm3-living-ring',
    description: 'Spin-driven thermal updrafts, spire uplifts & variometer HUD (KeyL).',
  },
  {
    id: 'sky-delighters',
    label: 'Sky Delighters',
    milestone: 'm3-living-ring',
    description: 'Sister rings, seeded meteors, eclipse corona & upper-band spectacle.',
  },
  {
    id: 'sky-arch-beacons',
    label: 'Arch Beacons',
    milestone: 'm3-living-ring',
    description: 'Long-range ring-arch constellations & privacy presence sightlines (KeyU).',
  },
  {
    id: 'sky-living-artefact-signals',
    label: 'Living-Artefact Signals',
    milestone: 'm3-living-ring',
    description: 'Thrusters, rim vents & fault arcs on weathered, failing & wrecked rings.',
  },
  {
    id: 'class-atmosphere',
    label: 'Class Atmosphere',
    milestone: 'm3-living-ring',
    description: 'Per-class stellar colour temperature & atmospheric scatter profiles.',
  },

  // M4 Transit / Lore / Building
  {
    id: 'transit',
    label: 'Transit',
    milestone: 'm4-transit-lore-building',
    description: 'Under-floor tubes, rim express stations & shadow-flicker HUD (KeyZ).',
  },
  {
    id: 'underground-caves',
    label: 'Underground Caves',
    milestone: 'm4-transit-lore-building',
    description: 'Bioluminescent mineral/fungal caverns & dynamic CaveReverb acoustics.',
  },
  {
    id: 'caves-lighting',
    label: 'Caves Lighting',
    milestone: 'm4-transit-lore-building',
    description: 'Starwell skylight shafts, SDF enclosure bounce light & suit lamp (Shift+C).',
    implies: ['underground-caves'],
  },
  {
    id: 'lore-decoder',
    label: 'Lore Decoder',
    milestone: 'm4-transit-lore-building',
    description: 'Builders cipher decoder and cross-ring inscription log.',
  },
  {
    id: 'field-journal',
    label: 'Field Journal',
    milestone: 'm4-transit-lore-building',
    description: 'Private expedition journal, photo-survey notes & OPFS/IDB storage (KeyJ).',
  },
  {
    id: 'physical-artifacts',
    label: 'Artifacts',
    milestone: 'm4-transit-lore-building',
    description: 'Deterministic river bottles & wind chimes with spatial audio (KeyY).',
  },
  {
    id: 'echo-stones',
    label: 'Echo Stones',
    milestone: 'm4-transit-lore-building',
    description: 'Procedural resonance Echo-Stones with harmonic motifs & captions (KeyN).',
  },
  {
    id: 'signal-cairns',
    label: 'Signal Cairns',
    milestone: 'm4-transit-lore-building',
    description: 'Player-placed Trail Cairns & beacons with phrase wheel & tracking (KeyB).',
  },
  {
    id: 'world-markings',
    label: 'World Markings',
    milestone: 'm4-transit-lore-building',
    description: 'Discoverable markings, Stamp & Stencil Kit (KeyX) & projected WebGPU decals.',
  },
  {
    id: 'building',
    label: 'Building',
    milestone: 'm4-transit-lore-building',
    description: '5-part modular snap-grid shelter construction & weather enclosure (Shift+B).',
  },

  // M5 Survival, Gear & Comfort
  {
    id: 'survival',
    label: 'Survival & Inventory',
    milestone: 'm5-survival-inventory',
    description: 'Hydration, thermal/hypoxia hazards, shelter warmth & pack HUD.',
  },
  {
    id: 'gear',
    label: 'Field Gear',
    milestone: 'm5-survival-inventory',
    description: 'Equipment loadout presets, Signal Beacon (G) & Light Relay (H) kit (Shift+G).',
  },
  {
    id: 'a11y-settings',
    label: 'A11y Settings',
    milestone: 'm5-survival-inventory',
    description: '75-200% UI scale, high-contrast scrim, reduced motion, captions & channel gains.',
  },
  {
    id: 'quick-jump',
    label: 'Quick Jump',
    milestone: 'm5-survival-inventory',
    description: 'Point-and-click instant teleport to ground terrain or overhead arch (KeyT).',
  },
  {
    id: 'next-overlook',
    label: 'Next Overlook',
    milestone: 'm5-survival-inventory',
    description: 'Cycle between curated scenic overlooks along the ring via KeyG.',
  },
  {
    id: 'instant-class-switch',
    label: 'Instant Class Switch',
    milestone: 'm5-survival-inventory',
    description: 'Hot-swap ring classes (1-9) or Keep view preserving elevation & look.',
  },
  {
    id: 'postcard',
    label: 'Postcard Capture',
    milestone: 'm5-survival-inventory',
    description: 'Clean PNG postcard export with optional ring address caption & share URL.',
  },
  {
    id: 'ui-survey-callouts',
    label: 'Survey Callouts',
    milestone: 'm5-survival-inventory',
    description: 'Projected world-space survey callout pins on terrain & sky arch (KeyI).',
  },
  {
    id: 'ui-atlas-and-waypoints',
    label: 'Atlas & Waypoints',
    milestone: 'm5-survival-inventory',
    description: 'Named survey readout + Mark, waypoint markers, discovery toast & atlas.',
  },
  {
    id: 'ui-adaptive-scrim',
    label: 'Adaptive Scrim',
    milestone: 'm5-survival-inventory',
    description: 'HUD panel scrim opacity dynamically tuned to local sky & sun contrast.',
  },
  {
    id: 'ui-onboarding-and-privacy',
    label: 'Onboarding & Privacy',
    milestone: 'm5-survival-inventory',
    description: 'Calm Arcward overlay with arrival hints, reticle & telemetry notice.',
  },
  {
    id: 'ui-mobile-layout',
    label: 'Mobile UI Layout',
    milestone: 'm5-survival-inventory',
    description: 'Phone overlay with single Menu button, top readout & clear thumb zones.',
  },
  {
    id: 'input-touch-and-drag-look',
    label: 'Touch & Drag Look',
    milestone: 'm5-survival-inventory',
    description: 'Dual-thumb touch sticks/buttons, mouse drag-to-look & keyboard look.',
  },
  {
    id: 'mobile-shell',
    label: 'Mobile Shell',
    milestone: 'm5-survival-inventory',
    description: 'Fullscreen phone shell, landscape orientation, wake lock & pinch guard.',
  },
  {
    id: 'mobile-quality-tier',
    label: 'Mobile Quality Tier',
    milestone: 'm5-survival-inventory',
    description: 'Adaptive mobile resolution scaling & missing-WebGPU guidance screen.',
  },

  // M6 Beyond the Ring & Dev
  {
    id: 'system-space',
    label: 'System Space',
    milestone: 'm6-beyond-ring',
    description: 'Rim-wall launch ports, star-centered whole-ring reveal & jump chart.',
  },
  {
    id: 'render-hifi',
    label: 'Render HiFi',
    milestone: 'm6-beyond-ring',
    description: 'Full M1.5/M6 visual stack (Hillaire sky, PBR, shadows, water, TAA & post).',
  },
  {
    id: 'atmo-hifi',
    label: 'Atmo HiFi',
    milestone: 'm6-beyond-ring',
    description: 'Hillaire multi-scattering atmosphere, froxel haze & volumetric shafts.',
  },
  {
    id: 'shader-debug',
    label: 'Shader Debug',
    milestone: 'm6-beyond-ring',
    description: 'Interactive render debug pass pill (1-4), pixel probe & GPU budget strip.',
  },
  {
    id: 'crash-replay',
    label: 'Crash Replay',
    milestone: 'm6-beyond-ring',
    description: 'Deterministic 30s quantized input-ring crash capture (Shift+Alt+R).',
  },
  {
    id: 'worldgen-notable-features',
    label: 'Notable Features Debug',
    milestone: 'm6-beyond-ring',
    description: 'Debug posts and score markers on nearby notable terrain features.',
  },
  {
    id: 'app-atlas-store',
    label: 'Atlas IDB Store',
    milestone: 'm6-beyond-ring',
    description: 'Persist each visited ring atlas locally in IndexedDB between sessions.',
  },
  {
    id: 'app-sector-link-landing',
    label: 'Sector Link Landing',
    milestone: 'm6-beyond-ring',
    description: 'Land bare ring & sector links 50-300 m facing the best notable feature.',
  },
  {
    id: 'copy-snapshots',
    label: 'Copy Snapshots',
    milestone: 'm6-beyond-ring',
    description: 'Debug transport mode copying sim snapshots over MessagePort instead of SAB.',
  },
];

export const FLAG_HUB_PRESETS: readonly FlagHubPreset[] = [
  {
    id: 'living-ring',
    label: 'Living Ring',
    summary: 'M3 wildlife herds, ecology balance, synoptic storms, and sky arcs.',
    flags: ['ecology', 'fauna', 'micro-life', 'weather', 'sky-delighters'],
  },
  {
    id: 'chord-flight',
    label: 'Chord Flight',
    summary: 'M2 flight craft, chord harmonics, thermals, beacons, and soundscape.',
    flags: ['craft', 'chord-drive', 'audio-soundscape', 'ring-thermals', 'sky-arch-beacons'],
  },
  {
    id: 'survival-building',
    label: 'Survival + Building',
    summary: 'M5 survival vitals & field gear paired with M4 shelter building & cave light.',
    flags: ['survival', 'gear', 'building', 'digging', 'weather', 'caves-lighting'],
  },
  {
    id: 'tonight-showcase',
    label: 'Full Field Showcase',
    summary: 'Shipped M2-M6 highlights: gear, stings, caves lighting, transit, fauna & weather.',
    flags: [
      'gear',
      'survival',
      'audio-stings',
      'audio-soundscape',
      'caves-lighting',
      'transit',
      'building',
      'fauna',
      'weather',
    ],
  },
  {
    id: 'system-space',
    label: 'System Space',
    summary: 'M6 orbital departure, whole-ring view, star chart, and HiFi sky.',
    flags: ['system-space', 'render-hifi', 'atmo-hifi', 'audio-soundscape'],
  },
];

export const FLAG_HUB_WORKBENCHES: readonly FlagHubWorkbench[] = [
  {
    id: 'all-workbenches',
    label: 'All Workbenches Index',
    pkg: 'all',
    summary: 'Auto-discovered directory of every packages/*/workbench harness.',
    href: '/wb/',
  },
  {
    id: 'ui-m3-m6',
    label: 'UI M3-M6 Showcase',
    pkg: 'ui',
    summary: 'Interactive HUD & modals for survival, gear, transit, lore, journal & chart.',
    href: '/wb/ui/m3-m6.html',
  },
  {
    id: 'ui-overlay',
    label: 'UI M1 Overlay',
    pkg: 'ui',
    summary: 'Core HUD overlay, ring switcher, compass, reticle, survey & a11y controls.',
    href: '/wb/ui/index.html',
  },
  {
    id: 'worldgen-suite',
    label: 'Worldgen Workbench',
    pkg: 'worldgen',
    summary: 'Terrain, caves, transit, ecology, fauna, weather, lore & Tree of Life labs.',
    href: '/wb/worldgen/',
  },
  {
    id: 'render-hifi',
    label: 'Render HiFi Pass',
    pkg: 'render',
    summary: 'Full WebGPU M1.5/M6 visual stack (sky, PBR, water, reflections, TAA & post).',
    href: '/wb/render/hifi.html',
  },
  {
    id: 'render-models',
    label: 'Render Models & Fauna',
    pkg: 'render',
    summary: '3D craft, cairn, wind-chime, wildlife & shelter piece inspection turntable.',
    href: '/wb/render/models.html',
  },
  {
    id: 'render-all',
    label: 'Render Pass Index',
    pkg: 'render',
    summary: 'All WebGPU pass harnesses (clouds, waterfalls, shadows & system space).',
    href: '/wb/render/',
  },
  {
    id: 'audio-soundscape',
    label: 'Audio Soundscape Lab',
    pkg: 'audio',
    summary: 'Procedural AudioWorklet wind, hall reverb, stings, echo stones & captions.',
    href: '/wb/audio/index.html',
  },
  {
    id: 'light-optics',
    label: 'Light & Optics Lab',
    pkg: 'light',
    summary: 'Star spectral temperature, limb darkening, terminator & shadow-square optics.',
    href: '/wb/light/index.html',
  },
  {
    id: 'noise-fields',
    label: 'Noise Field Lab',
    pkg: 'noise',
    summary: 'Interactive procedural fBm, ridged, Voronoi & domain-warp field visualizer.',
    href: '/wb/noise/index.html',
  },
];

const WORKBENCH_HREF_RE = /^\/wb(?:\/(?:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*\/?)?)?$/;

export function sanitizeWorkbenchHref(raw: string): string {
  const clean = raw.trim();
  if (!clean || clean.includes('..') || clean.includes('//') || clean.includes('\\')) return '';
  return WORKBENCH_HREF_RE.test(clean) ? clean : '';
}

const FLAG_TOKEN_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function normalizeFlagToken(raw: string): string {
  const clean = raw.trim().toLowerCase();
  return FLAG_TOKEN_RE.test(clean) ? clean : '';
}

export function normalizeFlagList(flags: Iterable<string> | undefined): string[] {
  if (!flags) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of flags) {
    if (typeof item !== 'string') continue;
    for (const part of item.split(',')) {
      const token = normalizeFlagToken(part);
      if (!token || seen.has(token)) continue;
      seen.add(token);
      out.push(token);
    }
  }
  return out;
}

export function parseFlagsQuery(search: string): string[] {
  if (!search) return [];
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  return normalizeFlagList(params.getAll('flags'));
}

export function formatFlagsQuery(flags: readonly string[]): string {
  const normalized = normalizeFlagList(flags);
  if (normalized.length === 0) return '';
  return `flags=${normalized.join(',')}`;
}

function withImpliedFlags(flags: readonly string[], catalog: readonly FlagHubEntry[]): string[] {
  const byId = new Map<string, FlagHubEntry>();
  for (const entry of catalog) byId.set(entry.id, entry);
  const out = normalizeFlagList(flags);
  const seen = new Set(out);
  for (const flag of out) {
    const entry = byId.get(flag);
    if (!entry?.implies) continue;
    for (const dep of entry.implies) {
      const clean = normalizeFlagToken(dep);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  }
  return out;
}

export function toggleFlagInList(
  current: readonly string[],
  flagId: string,
  options?: {
    keepHubFlag?: boolean;
    catalog?: readonly FlagHubEntry[];
  },
): string[] {
  const token = normalizeFlagToken(flagId);
  const list = normalizeFlagList(current);
  const keepHubFlag = options?.keepHubFlag ?? true;
  if (!token) {
    return keepHubFlag && !list.includes(FLAG_HUB_FLAG) ? [FLAG_HUB_FLAG, ...list] : list;
  }

  const idx = list.indexOf(token);
  let next: string[];
  if (idx >= 0) {
    next = list.filter((f) => f !== token);
  } else {
    next = [...list, token];
    if (options?.catalog) {
      next = withImpliedFlags(next, options.catalog);
    }
  }

  if (keepHubFlag && !next.includes(FLAG_HUB_FLAG)) {
    next = [FLAG_HUB_FLAG, ...next];
  }
  return next;
}

export function applyPresetToFlags(
  current: readonly string[],
  preset: FlagHubPreset,
  options?: {
    keepHubFlag?: boolean;
    preserveUnknown?: boolean;
    catalog?: readonly FlagHubEntry[];
  },
): string[] {
  const keepHubFlag = options?.keepHubFlag ?? true;
  const preserveUnknown = options?.preserveUnknown ?? true;
  const catalog = options?.catalog ?? FLAG_HUB_CATALOG;
  const catalogIds = new Set(catalog.map((e) => e.id));
  for (const entry of catalog) {
    for (const imp of entry.implies ?? []) catalogIds.add(imp);
  }
  const presetIds = new Set(FLAG_HUB_PRESETS.flatMap((p) => p.flags));

  const next: string[] = [];
  if (keepHubFlag) next.push(FLAG_HUB_FLAG);

  if (preserveUnknown) {
    for (const f of normalizeFlagList(current)) {
      if (f === FLAG_HUB_FLAG) continue;
      if (!catalogIds.has(f) && !presetIds.has(f)) {
        next.push(f);
      }
    }
  }

  next.push(...normalizeFlagList(preset.flags));
  return withImpliedFlags(next, catalog);
}

export function matchingPresetId(
  flags: readonly string[],
  presets: readonly FlagHubPreset[] = FLAG_HUB_PRESETS,
): string | null {
  const active = new Set(normalizeFlagList(flags));
  for (const preset of presets) {
    if (preset.flags.length === 0) continue;
    if (preset.flags.every((f) => active.has(f))) return preset.id;
  }
  return null;
}

function normalizeEntries(entries: readonly FlagHubEntry[] | undefined): readonly FlagHubEntry[] {
  if (!entries || entries.length === 0) return FLAG_HUB_CATALOG;
  const validMilestones = new Set<FlagHubMilestoneId>(FLAG_HUB_MILESTONES.map((m) => m.id));
  const out: FlagHubEntry[] = [];
  const seen = new Set<string>();
  for (const raw of entries) {
    const id = normalizeFlagToken(raw.id);
    if (!id || seen.has(id) || !validMilestones.has(raw.milestone)) continue;
    seen.add(id);
    out.push({
      id,
      label: raw.label.trim() || id,
      milestone: raw.milestone,
      description: raw.description.trim(),
      implies: raw.implies ? normalizeFlagList(raw.implies) : undefined,
    });
  }
  return out.length > 0 ? out : FLAG_HUB_CATALOG;
}

function normalizeAvailableFlags(
  items: readonly FlagHubItem[] | undefined,
): readonly FlagHubItem[] {
  if (!items || items.length === 0) return [];
  const out: FlagHubItem[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const name = normalizeFlagToken(typeof raw.name === 'string' ? raw.name : '');
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      task: typeof raw.task === 'string' ? raw.task.trim() : '',
      turnsOn: typeof raw.turnsOn === 'string' ? raw.turnsOn.trim() : '',
      active: raw.active === true,
    });
  }
  return out;
}

export function mergeEntriesWithAvailable(
  baseEntries: readonly FlagHubEntry[],
  availableFlags: readonly FlagHubItem[],
): readonly FlagHubEntry[] {
  if (availableFlags.length === 0) return baseEntries;
  const known = new Set(baseEntries.map((e) => e.id));
  const extras: FlagHubEntry[] = [];
  for (const item of availableFlags) {
    if (item.name === FLAG_HUB_FLAG || known.has(item.name)) continue;
    known.add(item.name);
    extras.push({
      id: item.name,
      label: item.name,
      milestone: 'other',
      description: item.turnsOn || item.task || 'Auto-discovered runtime feature flag.',
    });
  }
  return extras.length > 0 ? [...baseEntries, ...extras] : baseEntries;
}

function normalizePresets(presets: readonly FlagHubPreset[] | undefined): readonly FlagHubPreset[] {
  if (!presets || presets.length === 0) return FLAG_HUB_PRESETS;
  const out: FlagHubPreset[] = [];
  const seen = new Set<string>();
  for (const raw of presets) {
    const id = normalizeFlagToken(raw.id);
    const flags = normalizeFlagList(raw.flags);
    if (!id || seen.has(id) || flags.length === 0) continue;
    seen.add(id);
    out.push({
      id,
      label: raw.label.trim() || id,
      summary: raw.summary.trim(),
      flags,
    });
  }
  return out.length > 0 ? out : FLAG_HUB_PRESETS;
}

function normalizeWorkbenches(
  items: readonly FlagHubWorkbench[] | undefined,
): readonly FlagHubWorkbench[] {
  if (!items || items.length === 0) return FLAG_HUB_WORKBENCHES;
  const out: FlagHubWorkbench[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const id = normalizeFlagToken(raw.id);
    const href = sanitizeWorkbenchHref(typeof raw.href === 'string' ? raw.href : '');
    if (!id || !href || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: raw.label.trim() || id,
      pkg: raw.pkg.trim() || 'pkg',
      summary: raw.summary.trim(),
      href,
    });
  }
  return out.length > 0 ? out : FLAG_HUB_WORKBENCHES;
}

export function normalizeFlagHubDetail(raw: unknown): NormalizedFlagHubDetail {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const hasActive = typeof src.active === 'boolean';
  // If `active` is passed (`web-flag-hub-flag`), `active` toggles panel pill presence while
  // `open` or `visible` opens/closes the modal dialog. Otherwise `visible` controls pill presence.
  const visible = hasActive ? (src.active as boolean) : src.visible === true;
  const open =
    typeof src.open === 'boolean'
      ? src.open
      : hasActive && typeof src.visible === 'boolean'
        ? (src.visible as boolean)
        : undefined;
  const keepHubFlag = typeof src.keepHubFlag === 'boolean' ? src.keepHubFlag : true;
  const availableFlags = normalizeAvailableFlags(
    Array.isArray(src.availableFlags) ? (src.availableFlags as FlagHubItem[]) : undefined,
  );
  const fromAvailableActive = availableFlags.filter((i) => i.active).map((i) => i.name);
  const activeFlags = normalizeFlagList([
    ...(Array.isArray(src.activeFlags) ? (src.activeFlags as string[]) : []),
    ...fromAvailableActive,
  ]);
  const baseEntries = normalizeEntries(
    Array.isArray(src.entries) ? (src.entries as FlagHubEntry[]) : undefined,
  );
  const entries = mergeEntriesWithAvailable(baseEntries, availableFlags);
  const presets = normalizePresets(
    Array.isArray(src.presets) ? (src.presets as FlagHubPreset[]) : undefined,
  );
  const workbenches = normalizeWorkbenches(
    Array.isArray(src.workbenches) ? (src.workbenches as FlagHubWorkbench[]) : undefined,
  );
  const note = typeof src.note === 'string' ? src.note.trim() : '';
  const urlPreview = typeof src.urlPreview === 'string' ? src.urlPreview.trim() : '';
  return {
    visible,
    open,
    activeFlags,
    availableFlags,
    urlPreview,
    entries,
    presets,
    workbenches,
    note,
    keepHubFlag,
  };
}
