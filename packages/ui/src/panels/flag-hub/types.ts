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
    summary: 'Flight drive, ground acoustics, procedural wind & UI soundscape.',
  },
  {
    id: 'm3-living-ring',
    label: 'M3 Living Ring',
    summary: 'Wildlife herds, ecology flora, storms, thermals, and sky beacons.',
  },
  {
    id: 'm4-transit-lore-building',
    label: 'M4 Transit / Lore / Building',
    summary:
      'Rim transit tubes, cave lighting, ring lore decoder, artifacts, and modular shelters.',
  },
  {
    id: 'm5-survival-inventory',
    label: 'M5 Survival & Inventory',
    summary: 'Survival vitals & pack, overlook navigation, and accessibility comfort settings.',
  },
  {
    id: 'm6-beyond-ring',
    label: 'M6 Beyond the Ring',
    summary: 'Star-centered whole-ring flight, universe chart, and high-detail rendering.',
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
    description: 'Harmonic chord-drive arc and thrust resonance HUD.',
    implies: ['craft'],
  },
  {
    id: 'audio-soundscape',
    label: 'Audio Soundscape',
    milestone: 'm2-craft-audio',
    description: 'Slipstream wind, altitude hush, footsteps, and discovery stings.',
  },
  {
    id: 'digging',
    label: 'Digging',
    milestone: 'm2-craft-audio',
    description: 'Terrain excavation & surface core sampling.',
  },
  {
    id: 'scale-guide',
    label: 'Scale Guide',
    milestone: 'm2-craft-audio',
    description: 'Interactive distance & ring-curvature scale overlays.',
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
    description: 'Live biome productivity and water-soil vegetation balance.',
  },
  {
    id: 'micro-life',
    label: 'Micro Life',
    milestone: 'm3-living-ring',
    description: 'Ground-cover swarms, spore drifts, and close-range ambient life.',
  },
  {
    id: 'weather',
    label: 'Weather',
    milestone: 'm3-living-ring',
    description: 'Synoptic storm fronts, precipitation, thunder, and weather HUD.',
  },
  {
    id: 'ring-thermals',
    label: 'Ring Thermals',
    milestone: 'm3-living-ring',
    description: 'Spin-driven thermal updraft ribbons and climb hints.',
  },
  {
    id: 'sky-delighters',
    label: 'Sky Delighters',
    milestone: 'm3-living-ring',
    description: 'High-arch iridescence, meteors, and upper-band sky spectacle.',
  },
  {
    id: 'sky-arch-beacons',
    label: 'Arch Beacons',
    milestone: 'm3-living-ring',
    description: 'Long-range ring-arch horizon landmarks and presence sightlines.',
  },

  // M4 Transit / Lore / Building
  {
    id: 'transit',
    label: 'Transit',
    milestone: 'm4-transit-lore-building',
    description: 'Under-floor tubes, rim express stations, and shadow-flicker rides.',
  },
  {
    id: 'caves-lighting',
    label: 'Caves Lighting',
    milestone: 'm4-transit-lore-building',
    description: 'Subterranean starwell shafts, cavern bounce light, and suit lamp.',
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
    description: 'Collected rubbings, survey bookmarks, and expedition notes.',
  },
  {
    id: 'physical-artifacts',
    label: 'Artifacts',
    milestone: 'm4-transit-lore-building',
    description: 'In-world relics, cairn markers, and scan readouts.',
  },
  {
    id: 'building',
    label: 'Building',
    milestone: 'm4-transit-lore-building',
    description: '5-part modular snap-grid shelter construction & weather enclosure.',
  },

  // M5 Survival & Inventory
  {
    id: 'survival',
    label: 'Survival & Inventory',
    milestone: 'm5-survival-inventory',
    description: 'Hydration, shelter warmth, pack slots, and craft pouch.',
  },
  {
    id: 'a11y-settings',
    label: 'A11y Settings',
    milestone: 'm5-survival-inventory',
    description: 'UI/caption scaling, high-contrast outlines, reduced motion, mono audio.',
  },
  {
    id: 'quick-jump',
    label: 'Quick Jump',
    milestone: 'm5-survival-inventory',
    description: 'Instant biome landmark hops along the ring coordinate loop.',
  },
  {
    id: 'next-overlook',
    label: 'Next Overlook',
    milestone: 'm5-survival-inventory',
    description: 'Guided jump control to curated geological vistas.',
  },

  // M6 Beyond the Ring
  {
    id: 'system-space',
    label: 'System Space',
    milestone: 'm6-beyond-ring',
    description: 'Rim-wall launch ports, star-centered whole-ring reveal, and jump chart.',
  },
  {
    id: 'render-hifi',
    label: 'Render HiFi',
    milestone: 'm6-beyond-ring',
    description: 'TAA, atmospheric scattering, shadows, and crisp material reflections.',
  },
  {
    id: 'atmo-hifi',
    label: 'Atmo HiFi',
    milestone: 'm6-beyond-ring',
    description: 'High-order volumetric haze and limb scatter LUT pass.',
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
    summary: 'M5 survival vitals & inventory paired with M4 modular shelter building.',
    flags: ['survival', 'building', 'digging', 'weather', 'caves-lighting'],
  },
  {
    id: 'system-space',
    label: 'System Space',
    summary: 'M6 orbital departure, whole-ring view, star chart, and HiFi sky.',
    flags: ['system-space', 'render-hifi', 'atmo-hifi', 'audio-soundscape'],
  },
];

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
    note,
    keepHubFlag,
  };
}
