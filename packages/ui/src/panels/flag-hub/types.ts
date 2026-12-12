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

export interface FlagHubControlEntry {
  readonly id: string;
  readonly keys: string;
  readonly action: string;
  readonly summary: string;
  /** Feature flag enabling this shortcut; omitted for always-active bare `/` core controls. */
  readonly flag?: string;
}

export type FlagHubApplySource = 'toggle' | 'preset' | 'apply' | 'clear';

export interface FlagHubDetail {
  readonly active?: boolean;
  readonly visible?: boolean;
  readonly showTrigger?: boolean;
  readonly open?: boolean;
  readonly activeFlags?: readonly string[];
  readonly availableFlags?: readonly FlagHubItem[];
  readonly urlPreview?: string;
  readonly entries?: readonly FlagHubEntry[];
  readonly presets?: readonly FlagHubPreset[];
  readonly workbenches?: readonly FlagHubWorkbench[];
  readonly controls?: readonly FlagHubControlEntry[];
  readonly note?: string;
  readonly keepHubFlag?: boolean;
}

export type FlagHubPanelDetail = FlagHubDetail;

export interface NormalizedFlagHubDetail {
  readonly visible: boolean;
  readonly showTrigger: boolean | undefined;
  readonly open: boolean | undefined;
  readonly activeFlags: readonly string[];
  readonly availableFlags: readonly FlagHubItem[];
  readonly urlPreview: string;
  readonly entries: readonly FlagHubEntry[];
  readonly presets: readonly FlagHubPreset[];
  readonly workbenches: readonly FlagHubWorkbench[];
  readonly controls: readonly FlagHubControlEntry[];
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

export const FLAG_HUB_PRESETS: readonly FlagHubPreset[] = [
  {
    id: 'm2-models-landmarks',
    label: 'M2 Models & Landmarks',
    summary: 'M2 3D models, craft flight, chord harmonics, digging, arch sightlines & stings.',
    flags: [
      'render-hifi',
      'models',
      'craft',
      'chord-drive',
      'digging',
      'arch-sightlines',
      'audio-soundscape',
      'audio-stings',
    ],
  },
  {
    id: 'living-ring',
    label: 'M3 Living Ring',
    summary: 'M3 fauna herds & guide, synoptic & terminator weather, underground caves & ecology.',
    flags: [
      'fauna',
      'weather',
      'weather-precip',
      'terminator-weather',
      'caves-lighting',
      'underground-caves',
      'ecology',
      'micro-life',
      'ring-thermals',
      'sky-delighters',
    ],
  },
  {
    id: 'shared-transit',
    label: 'M4 Shared Worlds & Transit',
    summary: 'M4 rim express transit, signal cairns, echo stones, markings, lore & building.',
    flags: [
      'transit',
      'signal-cairns',
      'echo-stones',
      'world-markings',
      'lore-decoder',
      'building',
    ],
  },
  {
    id: 'survival-visor',
    label: 'M5 Survival & Survey Visor',
    summary: 'M5 survival vitals & audio paired with Survey Lens Visor (Shift+V), gear & storms.',
    flags: ['survival', 'gear', 'building', 'digging', 'weather'],
  },
  {
    id: 'system-space',
    label: 'M6 Beyond the Ring',
    summary: 'M6 orbital departure, whole-ring view, star chart, and HiFi sky.',
    flags: ['system-space', 'render-hifi', 'atmo-hifi', 'audio-soundscape'],
  },
  {
    id: 'tonight-showcase',
    label: 'All M2–M6 Showcase',
    summary:
      'Complete shipped M2-M6 field showcase: models, digging, caves, terminator weather, echo stones, cairns, transit, gear & survival.',
    flags: [
      'render-hifi',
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
      'transit',
      'signal-cairns',
      'echo-stones',
      'lore-decoder',
      'building',
      'gear',
      'survival',
    ],
  },
];

export const FLAG_HUB_CONTROLS: readonly FlagHubControlEntry[] = [
  // Core `/` controls (always available without extra flags)
  {
    id: 'core-move',
    keys: 'WASD / Arrows',
    action: 'Move & Steer',
    summary: 'Walk across ring terrain or fly in three axes once flight is toggled.',
  },
  {
    id: 'core-look',
    keys: 'Click / Drag / Esc',
    action: 'Mouse Look',
    summary: 'Click canvas for pointer-lock look, drag with mouse/touch, or Esc to release.',
  },
  {
    id: 'core-vertical',
    keys: 'Space / C / Ctrl',
    action: 'Jump & Crouch',
    summary: 'Jump or ascend while flying (Space); crouch or descend (C / Left Ctrl).',
  },
  {
    id: 'core-fly',
    keys: 'F',
    action: 'Fly Mode',
    summary: 'Toggle between terrain walking and free camera flight.',
  },
  {
    id: 'core-survey',
    keys: 'E',
    action: 'Survey Reticle',
    summary: 'Inspect elevation, distance, and sightline bearings under the reticle.',
  },
  {
    id: 'core-hud-clean',
    keys: '` / H',
    action: 'HUD & Clean View',
    summary: 'Toggle HUD overlay (`) or clean screenshot mode hiding panels (H).',
  },
  {
    id: 'core-panels',
    keys: 'M · R · T · K · 1–9',
    action: 'Panels & Ring Class',
    summary: 'Focus Ring Picker (M/R), Time (T), Share (K), or hot-swap presets (1–9).',
  },

  // Live M2–M6 flag shortcuts (dynamically highlighted when flag is active)
  {
    id: 'flag-hub-toggle',
    keys: 'Shift+F',
    action: 'Flag Explorer',
    summary: 'Open or close this Feature & Milestone Flags dialog.',
    flag: FLAG_HUB_FLAG,
  },
  {
    id: 'flag-craft-tier',
    keys: 'G',
    action: 'Cycle Craft Tier',
    summary: 'Switch Suit Boost, Flycycle, and Personal Ship flight tiers.',
    flag: 'craft',
  },
  {
    id: 'flag-chord-drive',
    keys: 'G / H',
    action: 'Chord Drive',
    summary: 'Lock ballistic arc target (G) & launch/abort pulse climb (H) above air slab.',
    flag: 'chord-drive',
  },
  {
    id: 'flag-scale-guide',
    keys: 'V',
    action: 'Scale Guide',
    summary: 'Toggle Earth, Moon, and along-arch distance scale comparator.',
    flag: 'scale-guide',
  },
  {
    id: 'flag-arch-sightlines',
    keys: 'O',
    action: 'Arch Sightlines',
    summary: 'Toggle overhead sky-arch landmarks and shadow-square sightlines.',
    flag: 'arch-sightlines',
  },
  {
    id: 'flag-fauna',
    keys: 'Shift+K',
    action: 'Creature Guide',
    summary: 'Toggle Fauna Bestiary & wildlife sightings field guide.',
    flag: 'fauna',
  },
  {
    id: 'flag-ecology',
    keys: 'Shift+E',
    action: 'Ecology Readout',
    summary: 'Toggle biosphere seasonal vitality & flora Field Readout HUD.',
    flag: 'ecology',
  },
  {
    id: 'flag-weather',
    keys: 'Shift+W',
    action: 'Weather Forecast',
    summary: 'Toggle synoptic barometer & approaching storm front HUD.',
    flag: 'weather',
  },
  {
    id: 'flag-ring-thermals',
    keys: 'L',
    action: 'Thermal Variometer',
    summary: 'Toggle thermal updraft, spire uplift & sink variometer HUD.',
    flag: 'ring-thermals',
  },
  {
    id: 'flag-arch-beacons',
    keys: 'U',
    action: 'Arch Beacons',
    summary: 'Toggle sky-arch presence beacons & privacy controls.',
    flag: 'sky-arch-beacons',
  },
  {
    id: 'flag-transit',
    keys: 'Z',
    action: 'Rim Transit',
    summary: 'Open under-floor express tube & rim-wall transit selector.',
    flag: 'transit',
  },
  {
    id: 'flag-caves-lighting',
    keys: 'Shift+C',
    action: 'Suit Headlamp',
    summary: 'Toggle suit headlamp and cavern lighting readout inside caves.',
    flag: 'caves-lighting',
  },
  {
    id: 'flag-lore-decoder',
    keys: 'Shift+L',
    action: 'Lore Decoder',
    summary: 'Open Builders script cipher decoder & cross-ring inscription log.',
    flag: 'lore-decoder',
  },
  {
    id: 'flag-field-journal',
    keys: 'J',
    action: 'Field Journal',
    summary: 'Open private photo-survey expedition logbook.',
    flag: 'field-journal',
  },
  {
    id: 'flag-artifacts',
    keys: 'Y',
    action: 'Artifacts & Chimes',
    summary: 'Inspect or collect nearby river bottles and wind chimes.',
    flag: 'physical-artifacts',
  },
  {
    id: 'flag-echo-stones',
    keys: 'N',
    action: 'Echo Stones',
    summary: 'Open harmonic Echo-Stone resonance composer.',
    flag: 'echo-stones',
  },
  {
    id: 'flag-signal-cairns',
    keys: 'B',
    action: 'Signal Cairns',
    summary: 'Open Trail Cairn phrase-wheel composer & beacon tracking.',
    flag: 'signal-cairns',
  },
  {
    id: 'flag-world-markings',
    keys: 'X',
    action: 'Markings Kit',
    summary: 'Toggle surface Stamp & Stencil Kit for projected rock decals.',
    flag: 'world-markings',
  },
  {
    id: 'flag-building',
    keys: 'Shift+B',
    action: 'Build Shelters',
    summary: 'Toggle modular 5-piece shelter construction mode.',
    flag: 'building',
  },
  {
    id: 'flag-survival',
    keys: 'B',
    action: 'Survival & Pack',
    summary: 'Toggle thermal/hypoxia vitals, breather warmth & pack HUD.',
    flag: 'survival',
  },
  {
    id: 'flag-gear',
    keys: 'Shift+G / Shift+V',
    action: 'Field Gear & Visor',
    summary: 'Open Gear Kit (Shift+G) or toggle Survey Lens Visor (Shift+V).',
    flag: 'gear',
  },
  {
    id: 'flag-quick-jump',
    keys: 'T',
    action: 'Quick Jump',
    summary: 'Point-and-click instant teleport to ground terrain or sky arch.',
    flag: 'quick-jump',
  },
  {
    id: 'flag-next-overlook',
    keys: 'G',
    action: 'Next Overlook',
    summary: 'Cycle curated scenic viewpoints along the ring.',
    flag: 'next-overlook',
  },
  {
    id: 'flag-postcard',
    keys: 'P',
    action: 'Postcard PNG',
    summary: 'Capture clean shareable PNG postcard with ring address link.',
    flag: 'postcard',
  },
  {
    id: 'flag-survey-callouts',
    keys: 'I',
    action: 'Survey Callouts',
    summary: 'Toggle projected world-space terrain & sky-arch survey pins.',
    flag: 'ui-survey-callouts',
  },
  {
    id: 'flag-system-space',
    keys: 'Shift+U',
    action: 'Universe Chart',
    summary: 'Open Universe Star Chart & orbital rim-wall departure view.',
    flag: 'system-space',
  },
  {
    id: 'flag-shader-debug',
    keys: '1–4',
    action: 'Shader Debug Views',
    summary: 'Cycle live render debug pass inspection modes.',
    flag: 'shader-debug',
  },
  {
    id: 'flag-crash-replay',
    keys: 'Shift+Alt+R',
    action: 'Crash Replay',
    summary: 'Export quantized 30s input-ring crash replay bundle.',
    flag: 'crash-replay',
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
    id: 'render-all',
    label: 'Render Pass Index',
    pkg: 'render',
    summary: 'All WebGPU pass harnesses (sky, clouds, shadows, water & reflections).',
    href: '/wb/render/',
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
    id: 'render-fauna',
    label: 'Render Fauna Pass',
    pkg: 'render',
    summary: 'M3 procedural wildlife boids, gait cycles & directional herd showcase.',
    href: '/wb/render/fauna.html',
  },
  {
    id: 'render-weather',
    label: 'Render Weather & Precip',
    pkg: 'render',
    summary: 'M3 rain streaks, snow crystals, dust sheets & cloud shadows harness.',
    href: '/wb/render/weather.html',
  },
  {
    id: 'render-building',
    label: 'Render Building Shelters',
    pkg: 'render',
    summary: 'M4 modular shelter snap-grid pieces, interior bounce & weather enclosure.',
    href: '/wb/render/building.html',
  },
  {
    id: 'render-caves-lighting',
    label: 'Render Caves Lighting',
    pkg: 'render',
    summary: 'M3-D starwell skylight shafts, SDF cavern enclosure & headlamp harness.',
    href: '/wb/render/caves-lighting.html',
  },
  {
    id: 'render-system-space',
    label: 'Render System Space',
    pkg: 'render',
    summary: 'M6 orbital ring panorama, rim wall departure & star chart optics.',
    href: '/wb/render/system-space.html',
  },
  {
    id: 'worldgen-suite',
    label: 'Worldgen Workbench',
    pkg: 'worldgen',
    summary: 'Terrain, caves, transit, ecology, fauna, weather, lore & Tree of Life labs.',
    href: '/wb/worldgen/',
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
    href: '/wb/ui/',
  },
  {
    id: 'audio-soundscape',
    label: 'Audio Soundscape Lab',
    pkg: 'audio',
    summary: 'Procedural AudioWorklet M1-M6 wind, transit, survival, stings & captions.',
    href: '/wb/audio/',
  },
  {
    id: 'light-optics',
    label: 'Light & Optics Lab',
    pkg: 'light',
    summary: 'Star spectral temperature, limb darkening, terminator & shadow-square optics.',
    href: '/wb/light/',
  },
  {
    id: 'noise-fields',
    label: 'Noise Field Lab',
    pkg: 'noise',
    summary: 'Interactive procedural fBm, ridged, Voronoi & domain-warp field visualizer.',
    href: '/wb/noise/',
  },
];

/** Hard upper bound on list entries accepted per flag-hub snapshot payload. */
export const MAX_FLAG_HUB_ITEMS = 512;

/** Hard upper bound on sanitized single-line text fields in flag-hub payloads. */
export const MAX_FLAG_HUB_TEXT_LEN = 200;

const WORKBENCH_HREF_RE = /^\/wb(?:\/(?:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*\/?)?)?$/;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function cleanText(raw: unknown, maxLen = MAX_FLAG_HUB_TEXT_LEN): string {
  if (typeof raw !== 'string') return '';
  const cleaned = stripControlChars(raw).trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

export function sanitizeWorkbenchHref(raw: string): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim();
  if (!clean || clean.includes('..') || clean.includes('//') || clean.includes('\\')) return '';
  return WORKBENCH_HREF_RE.test(clean) ? clean : '';
}

const FLAG_TOKEN_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function normalizeFlagToken(raw: string): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim().toLowerCase();
  return FLAG_TOKEN_RE.test(clean) ? clean : '';
}

export function normalizeFlagList(flags: Iterable<string> | undefined): string[] {
  if (!flags) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of flags) {
    if (out.length >= MAX_FLAG_HUB_ITEMS) break;
    if (typeof item !== 'string') continue;
    for (const part of item.split(',')) {
      if (out.length >= MAX_FLAG_HUB_ITEMS) break;
      const token = normalizeFlagToken(part);
      if (!token || seen.has(token)) continue;
      seen.add(token);
      out.push(token);
    }
  }
  return out;
}

export function parseFlagsQuery(search: string): string[] {
  if (typeof search !== 'string' || !search) return [];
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
  options: {
    keepHubFlag?: boolean;
    preserveUnknown?: boolean;
    catalog: readonly FlagHubEntry[];
  },
): string[] {
  const keepHubFlag = options.keepHubFlag ?? true;
  const preserveUnknown = options.preserveUnknown ?? true;
  const { catalog } = options;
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
  let bestId: string | null = null;
  let bestCount = 0;
  for (const preset of presets) {
    if (preset.flags.length === 0) continue;
    if (preset.flags.every((f) => active.has(f)) && preset.flags.length > bestCount) {
      bestId = preset.id;
      bestCount = preset.flags.length;
    }
  }
  return bestId;
}

function normalizeEntries(entries: readonly unknown[] | undefined): readonly FlagHubEntry[] {
  if (!entries || entries.length === 0) return [];
  const validMilestones = new Set<string>(FLAG_HUB_MILESTONES.map((m) => m.id));
  const out: FlagHubEntry[] = [];
  const seen = new Set<string>();
  for (const item of entries) {
    if (out.length >= MAX_FLAG_HUB_ITEMS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const rawId = own(raw, 'id');
    const rawMilestone = own(raw, 'milestone');
    const id = typeof rawId === 'string' ? normalizeFlagToken(rawId) : '';
    if (
      !id ||
      seen.has(id) ||
      typeof rawMilestone !== 'string' ||
      !validMilestones.has(rawMilestone)
    ) {
      continue;
    }
    seen.add(id);
    const rawImplies = own(raw, 'implies');
    out.push({
      id,
      label: cleanText(own(raw, 'label')) || id,
      milestone: rawMilestone as FlagHubMilestoneId,
      description: cleanText(own(raw, 'description')),
      implies: Array.isArray(rawImplies) ? normalizeFlagList(rawImplies as string[]) : undefined,
    });
  }
  return out;
}

function normalizeAvailableFlags(items: readonly unknown[] | undefined): readonly FlagHubItem[] {
  if (!items || items.length === 0) return [];
  const out: FlagHubItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (out.length >= MAX_FLAG_HUB_ITEMS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const rawName = own(raw, 'name');
    const name = normalizeFlagToken(typeof rawName === 'string' ? rawName : '');
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      task: cleanText(own(raw, 'task')),
      turnsOn: cleanText(own(raw, 'turnsOn')),
      active: own(raw, 'active') === true,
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

function normalizePresets(presets: readonly unknown[] | undefined): readonly FlagHubPreset[] {
  if (!presets || presets.length === 0) return FLAG_HUB_PRESETS;
  const out: FlagHubPreset[] = [];
  const seen = new Set<string>();
  for (const item of presets) {
    if (out.length >= MAX_FLAG_HUB_ITEMS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const rawId = own(raw, 'id');
    const rawFlags = own(raw, 'flags');
    const id = typeof rawId === 'string' ? normalizeFlagToken(rawId) : '';
    const flags = Array.isArray(rawFlags) ? normalizeFlagList(rawFlags as string[]) : [];
    if (!id || seen.has(id) || flags.length === 0) continue;
    seen.add(id);
    out.push({
      id,
      label: cleanText(own(raw, 'label')) || id,
      summary: cleanText(own(raw, 'summary')),
      flags,
    });
  }
  return out.length > 0 ? out : FLAG_HUB_PRESETS;
}

function normalizeWorkbenches(items: readonly unknown[] | undefined): readonly FlagHubWorkbench[] {
  if (!items || items.length === 0) return FLAG_HUB_WORKBENCHES;
  const out: FlagHubWorkbench[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (out.length >= MAX_FLAG_HUB_ITEMS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const rawId = own(raw, 'id');
    const rawHref = own(raw, 'href');
    const id = typeof rawId === 'string' ? normalizeFlagToken(rawId) : '';
    const href = sanitizeWorkbenchHref(typeof rawHref === 'string' ? rawHref : '');
    if (!id || !href || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: cleanText(own(raw, 'label')) || id,
      pkg: cleanText(own(raw, 'pkg'), 48) || 'pkg',
      summary: cleanText(own(raw, 'summary')),
      href,
    });
  }
  return out.length > 0 ? out : FLAG_HUB_WORKBENCHES;
}

function normalizeControls(items: readonly unknown[] | undefined): readonly FlagHubControlEntry[] {
  if (!items || items.length === 0) return FLAG_HUB_CONTROLS;
  const out: FlagHubControlEntry[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (out.length >= MAX_FLAG_HUB_ITEMS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const rawId = own(raw, 'id');
    const rawFlag = own(raw, 'flag');
    const id = normalizeFlagToken(typeof rawId === 'string' ? rawId : '');
    const keys = cleanText(own(raw, 'keys'), 48);
    const action = cleanText(own(raw, 'action'), 64);
    const summary = cleanText(own(raw, 'summary'));
    const flag = typeof rawFlag === 'string' ? normalizeFlagToken(rawFlag) : '';
    if (!id || !keys || !action || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      keys,
      action,
      summary,
      ...(flag ? { flag } : {}),
    });
  }
  return out.length > 0 ? out : FLAG_HUB_CONTROLS;
}

export function normalizeFlagHubDetail(raw: unknown): NormalizedFlagHubDetail {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawActive = own(src, 'active');
  const rawVisible = own(src, 'visible');
  const rawOpen = own(src, 'open');
  const hasActive = typeof rawActive === 'boolean';
  // If `active` is passed (`web-flag-hub-flag`), `active` toggles panel pill presence while
  // `open` or `visible` opens/closes the modal dialog. Otherwise `visible` controls pill presence.
  const visible = hasActive ? (rawActive as boolean) : rawVisible === true;
  const open =
    typeof rawOpen === 'boolean'
      ? rawOpen
      : hasActive && typeof rawVisible === 'boolean'
        ? (rawVisible as boolean)
        : undefined;
  const rawKeep = own(src, 'keepHubFlag');
  const keepHubFlag = typeof rawKeep === 'boolean' ? rawKeep : true;
  const rawAvailable = own(src, 'availableFlags');
  const availableFlags = normalizeAvailableFlags(
    Array.isArray(rawAvailable) ? rawAvailable : undefined,
  );
  const fromAvailableActive = availableFlags.filter((i) => i.active).map((i) => i.name);
  const rawActiveFlags = own(src, 'activeFlags');
  const activeFlags = normalizeFlagList([
    ...(Array.isArray(rawActiveFlags) ? (rawActiveFlags as string[]) : []),
    ...fromAvailableActive,
  ]);
  const rawEntries = own(src, 'entries');
  const baseEntries = normalizeEntries(Array.isArray(rawEntries) ? rawEntries : undefined);
  const entries = mergeEntriesWithAvailable(baseEntries, availableFlags);
  const rawPresets = own(src, 'presets');
  const presets = normalizePresets(Array.isArray(rawPresets) ? rawPresets : undefined);
  const rawWorkbenches = own(src, 'workbenches');
  const workbenches = normalizeWorkbenches(
    Array.isArray(rawWorkbenches) ? rawWorkbenches : undefined,
  );
  const rawControls = own(src, 'controls');
  const controls = normalizeControls(Array.isArray(rawControls) ? rawControls : undefined);
  const note = cleanText(own(src, 'note'));
  const urlPreview = cleanText(own(src, 'urlPreview'), 512);
  const rawShowTrigger = own(src, 'showTrigger');
  const showTrigger = typeof rawShowTrigger === 'boolean' ? rawShowTrigger : undefined;
  return {
    visible,
    showTrigger,
    open,
    activeFlags,
    availableFlags,
    urlPreview,
    entries,
    presets,
    workbenches,
    controls,
    note,
    keepHubFlag,
  };
}
