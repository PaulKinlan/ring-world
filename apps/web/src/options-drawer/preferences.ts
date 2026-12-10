// Persistent Options Drawer preferences & categorized feature catalog for Wave 1 Flag Graduation
// (decision 2026-12-09-graduate-flags-to-core-with-options). Pure, SSR/private-browsing safe,
// zero eager heavy-package imports.
import { parseFlags } from '@arcward/core';

export const OPTIONS_DRAWER_FLAG = 'options-drawer';
export const OPTIONS_STORAGE_KEY = 'arcward.options.v1';

export type OptionCategoryId =
  | 'world-visuals'
  | 'craft-exploration'
  | 'audio-captions'
  | 'hud-comfort';

export interface OptionCategoryMeta {
  readonly id: OptionCategoryId;
  readonly label: string;
  readonly summary: string;
}

export const OPTION_CATEGORIES: readonly OptionCategoryMeta[] = [
  {
    id: 'world-visuals',
    label: 'World & Visuals',
    summary: 'Atmosphere, habitats, world generators, living weather & visual fidelity',
  },
  {
    id: 'craft-exploration',
    label: 'Craft & Exploration',
    summary: 'Navigation aids, journals, scenic flight, survival opt-in & building tools',
  },
  {
    id: 'audio-captions',
    label: 'Audio & Captions',
    summary: 'Procedural soundscape, mute, directional WCAG captions & channel mix',
  },
  {
    id: 'hud-comfort',
    label: 'HUD & Comfort',
    summary: 'Auto-declutter HUD, contrast, reduced motion, UI scaling & accessibility',
  },
];

export type OptionApplyMode = 'live' | 'reload';

export interface OptionToggleDefinition {
  readonly id: string;
  readonly flag: string;
  readonly label: string;
  readonly description: string;
  readonly category: OptionCategoryId;
  readonly defaultOn: boolean;
  readonly applyMode: OptionApplyMode;
  readonly shortcut?: string;
}

/**
 * Wave 1 graduated exploration & UI core defaults (`defaultOn: true` in Options Drawer):
 * low-overhead, zero-clutter features providing clean controls help, contextual HUD decluttering,
 * contrast-adaptive scrims, accessible comfort settings, survey callouts, and instant class switching.
 */
export const WAVE1_GRADUATED_CORE_FLAGS: readonly string[] = [
  'contextual-hud',
  'ui-adaptive-scrim',
  'controls-guide',
  'a11y-settings',
  'ui-survey-callouts',
  'instant-class-switch',
];

const WAVE1_CORE_SET = new Set<string>(WAVE1_GRADUATED_CORE_FLAGS);

export const OPTION_TOGGLE_CATALOG: readonly OptionToggleDefinition[] = [
  // 1. World & Visuals
  {
    id: 'render-hifi',
    flag: 'render-hifi',
    label: 'Hi-Fi Visual Stack',
    description: 'Full 16-pass terrain, ocean reflections, trees, clouds & atmospheric scattering.',
    category: 'world-visuals',
    defaultOn: true,
    applyMode: 'reload',
  },
  {
    id: 'living-explore',
    flag: 'living-explore',
    label: 'Living Ring Spectacles',
    description:
      'Curated atmospheric spectacles, living weather, wildlife & scenic exploration pack.',
    category: 'world-visuals',
    defaultOn: false,
    applyMode: 'reload',
  },
  {
    id: 'oneill-cylinder',
    flag: 'oneill-cylinder',
    label: "O'Neill Cylinder Habitat",
    description: 'Closed rotating Island Three cylinder with 3+3 sky windows & axial microgravity.',
    category: 'world-visuals',
    defaultOn: false,
    applyMode: 'reload',
  },
  {
    id: 'world-lab',
    flag: 'world-lab',
    label: 'World Lab (24+ Biomes)',
    description: 'Switch terrain generators, ring scales, sun phases & cylinder bands live.',
    category: 'world-visuals',
    defaultOn: false,
    applyMode: 'live',
    shortcut: 'Alt+Shift+L',
  },
  {
    id: 'weather-coupled',
    flag: 'weather-coupled',
    label: 'Dynamic Coupled Weather',
    description: 'Storm fronts, wind gusts & precipitation synced between atmosphere and surface.',
    category: 'world-visuals',
    defaultOn: false,
    applyMode: 'reload',
  },
  {
    id: 'render-shadows',
    flag: 'render-shadows',
    label: 'Sun & Terrain Shadows',
    description: 'Directional shadow cascades & horizon occlusion across ring ridges.',
    category: 'world-visuals',
    defaultOn: true,
    applyMode: 'reload',
  },

  // 2. Craft & Exploration
  {
    id: 'ui-survey-callouts',
    flag: 'ui-survey-callouts',
    label: 'World Survey Callouts',
    description: 'Diegetic world-space callout markers over surveyed terrain & overhead arch.',
    category: 'craft-exploration',
    defaultOn: true,
    applyMode: 'live',
    shortcut: 'I',
  },
  {
    id: 'instant-class-switch',
    flag: 'instant-class-switch',
    label: 'Instant Ring Class Switch',
    description: 'Hot-swap ring scale (1–9 or Keep View) in place preserving altitude & time.',
    category: 'craft-exploration',
    defaultOn: true,
    applyMode: 'live',
    shortcut: '1–9',
  },
  {
    id: 'expedition-journal',
    flag: 'expedition-journal',
    label: 'Expedition Journal',
    description: 'Distance odometer, milestone badges, custom stamps & Markdown travelogue export.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
    shortcut: 'Alt+Shift+1',
  },
  {
    id: 'ring-minimap',
    flag: 'ring-minimap',
    label: 'Orbital & Cylinder Mini-Map',
    description: 'Live top-down/cross-section ring radar showing terminator & 0g height.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
    shortcut: 'Alt+Shift+5',
  },
  {
    id: 'fast-travel',
    flag: 'fast-travel',
    label: 'Fast Travel & Bookmarks',
    description: 'Swoop-warp to nearby peaks, coasts, spinward sectors or saved coordinates.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
    shortcut: 'Alt+Shift+2',
  },
  {
    id: 'field-guide',
    flag: 'field-guide',
    label: 'Field Guide Encyclopedia',
    description: 'In-world reference cards for ring physics, biomes, optics & craft.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
  },
  {
    id: 'quick-jump',
    flag: 'quick-jump',
    label: 'Quick-Jump Teleport',
    description: 'Point-and-click surface or overhead arch teleport targeting.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
    shortcut: 'T',
  },
  {
    id: 'next-overlook',
    flag: 'next-overlook',
    label: 'Next Scenic Overlook',
    description: 'Cycle to spatially separated scenic viewpoints around your location.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
    shortcut: 'G',
  },
  {
    id: 'flight-autopilot',
    flag: 'flight-autopilot',
    label: 'Flight Autopilot & Cruise',
    description: 'Auto-level cruise, ridge follow & waypoint flight corridor assist.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
  },
  {
    id: 'scenic-tour',
    flag: 'scenic-tour',
    label: 'Guided Scenic Tour',
    description: 'Automated curated camera flyover across ring spectacles & habitats.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
  },
  {
    id: 'photo-mode',
    flag: 'photo-mode',
    label: 'Photo & Timelapse Studio',
    description: 'Solar fraction scrubber, rule-of-thirds framing & postcard PNG capture.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
    shortcut: 'Shift+P',
  },
  {
    id: 'survival',
    flag: 'survival',
    label: 'Gentle Survival Mode (Opt-In)',
    description: 'Mild climate & craft stamina vitals complementing chill default Explore mode.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
  },
  {
    id: 'lore-decoder',
    flag: 'lore-decoder',
    label: 'Builders’ Script & Lore',
    description: 'Decode ring inscriptions, histories & cross-ring mystery glyphs.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'reload',
  },
  {
    id: 'craft',
    flag: 'craft',
    label: 'Flying Craft Hangar',
    description: 'Switch between Wing Suit, Flycycle & Cruiser flight tiers.',
    category: 'craft-exploration',
    defaultOn: false,
    applyMode: 'live',
  },

  // 3. Audio & Captions
  {
    id: 'audio-soundscape',
    flag: 'audio-soundscape',
    label: 'Living Soundscape',
    description: 'Procedural wind, surf, thermals & flight audio after first gesture.',
    category: 'audio-captions',
    defaultOn: true,
    applyMode: 'live',
  },
  {
    id: 'audio-director',
    flag: 'audio-director',
    label: 'Adaptive Audio Director',
    description: 'Mood-aware harmonic swell & spatial mix automation during exploration.',
    category: 'audio-captions',
    defaultOn: false,
    applyMode: 'live',
  },
  {
    id: 'sound-mixer',
    flag: 'sound-mixer',
    label: 'Soundscape Stem Mixer',
    description: 'Visual per-stem level meters & live EQ inspection.',
    category: 'audio-captions',
    defaultOn: false,
    applyMode: 'live',
  },

  // 4. HUD & Comfort
  {
    id: 'contextual-hud',
    flag: 'contextual-hud',
    label: 'Contextual Auto-HUD',
    description: 'Hides dormant telemetry panels until weather, caves or craft make them active.',
    category: 'hud-comfort',
    defaultOn: true,
    applyMode: 'live',
    shortcut: 'Alt+Shift+K',
  },
  {
    id: 'ui-adaptive-scrim',
    flag: 'ui-adaptive-scrim',
    label: 'Adaptive HUD Scrim',
    description: 'Automatically adapts panel opacity across night, dusk & noon glare.',
    category: 'hud-comfort',
    defaultOn: true,
    applyMode: 'live',
  },
  {
    id: 'controls-guide',
    flag: 'controls-guide',
    label: 'Controls Quick-Reference',
    description: 'Compact ? shortcut pill showing Keyboard, Touch & Gamepad bindings.',
    category: 'hud-comfort',
    defaultOn: true,
    applyMode: 'live',
    shortcut: '?',
  },
  {
    id: 'a11y-settings',
    flag: 'a11y-settings',
    label: 'Accessibility & Comfort Tokens',
    description: 'Applies persisted UI scale, contrast, reduced motion & aim assist tokens.',
    category: 'hud-comfort',
    defaultOn: true,
    applyMode: 'live',
  },
];

const CATALOG_BY_FLAG = new Map(OPTION_TOGGLE_CATALOG.map((item) => [item.flag, item]));
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_FLAG_RE = /^[a-z0-9-]+$/;

export interface OptionsPreferences {
  readonly version: 1;
  /** Per-flag user overrides (`true` = enabled by user, `false` = disabled by user). */
  readonly flagOverrides: Readonly<Record<string, boolean>>;
  /** Quick master audio mute managed alongside `arcward.a11y.v1` gain sliders. */
  readonly audioMuted: boolean;
}

export const DEFAULT_OPTIONS_PREFERENCES: OptionsPreferences = {
  version: 1,
  flagOverrides: {},
  audioMuted: false,
};

/** Normalizes untrusted or partial stored preferences safely (zero prototype pollution). */
export function normalizeOptionsPreferences(raw: unknown): OptionsPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return DEFAULT_OPTIONS_PREFERENCES;
  }
  const obj = raw as Record<string, unknown>;
  const flagOverrides: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
  const rawOverrides = obj.flagOverrides;
  if (rawOverrides && typeof rawOverrides === 'object' && !Array.isArray(rawOverrides)) {
    for (const [key, val] of Object.entries(rawOverrides as Record<string, unknown>)) {
      const clean = key.trim().toLowerCase();
      if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(clean)) continue;
      if (!VALID_FLAG_RE.test(clean) || typeof val !== 'boolean') continue;
      flagOverrides[clean] = val;
    }
  }
  const plainOverrides: Record<string, boolean> = {};
  for (const k of Object.keys(flagOverrides).sort()) {
    plainOverrides[k] = Boolean(flagOverrides[k]);
  }
  return {
    version: 1,
    flagOverrides: plainOverrides,
    audioMuted: obj.audioMuted === true,
  };
}

/** Reads persisted `arcward.options.v1` preferences safely (never throws in SSR / private browsing). */
export function loadOptionsPreferences(
  storage?: Pick<Storage, 'getItem'> | null,
): OptionsPreferences {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.getItem !== 'function') return DEFAULT_OPTIONS_PREFERENCES;
  try {
    const raw = target.getItem(OPTIONS_STORAGE_KEY);
    if (!raw) return DEFAULT_OPTIONS_PREFERENCES;
    return normalizeOptionsPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_OPTIONS_PREFERENCES;
  }
}

/** Writes normalized preferences safely to storage. Returns false if storage rejects. */
export function saveOptionsPreferences(
  prefs: OptionsPreferences,
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.setItem !== 'function') return false;
  try {
    target.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(normalizeOptionsPreferences(prefs)));
    return true;
  } catch {
    return false;
  }
}

/** True when `requested` explicitly opts out of `flag` via `no-<flag>` or `-<flag>`. */
export function isOptionOptedOut(requested: ReadonlySet<string>, flag: string): boolean {
  return requested.has(`no-${flag}`) || requested.has(`-${flag}`);
}

/**
 * Resolves the effective boolean state for a catalog flag, honoring URL overrides first
 * (`?flags=name` or `?flags=no-name` / `-name`), then persisted `localStorage` overrides,
 * then `app.flags` runtime state, and finally the catalog's `defaultOn`.
 */
export function resolveEffectiveOptionEnabled(
  flag: string,
  prefs: OptionsPreferences,
  urlRequested: ReadonlySet<string>,
  activeAppFlags: ReadonlySet<string>,
): boolean {
  if (urlRequested.has(flag)) return true;
  if (isOptionOptedOut(urlRequested, flag)) return false;
  const override = Object.hasOwn(prefs.flagOverrides, flag) ? prefs.flagOverrides[flag] : undefined;
  if (typeof override === 'boolean') return override;
  if (activeAppFlags.has(flag)) return true;
  const entry = CATALOG_BY_FLAG.get(flag);
  return entry?.defaultOn === true;
}

/**
 * Computes the Wave 1 default-on core flags + user-enabled `localStorage` live flags to hydrate
 * on boot without duplicating flags already active in `activeAppFlags` or disabled via `?flags=no-<name>`.
 */
export function resolveWave1BootFlags(
  search: string,
  prefs: OptionsPreferences,
  activeAppFlags: readonly string[] = [],
): string[] {
  const urlRequested = parseFlags(search);
  const activeSet = new Set(activeAppFlags);
  const candidates = new Set<string>(WAVE1_GRADUATED_CORE_FLAGS);
  for (const [k, v] of Object.entries(prefs.flagOverrides)) {
    if (v === true) candidates.add(k);
  }
  const out: string[] = [];
  for (const flag of candidates) {
    if (flag === OPTIONS_DRAWER_FLAG) continue;
    if (activeSet.has(flag)) continue;
    if (isOptionOptedOut(urlRequested, flag)) continue;
    const override = Object.hasOwn(prefs.flagOverrides, flag)
      ? prefs.flagOverrides[flag]
      : undefined;
    if (override === false) continue;
    if (override === true || WAVE1_CORE_SET.has(flag)) {
      out.push(flag);
    }
  }
  return out.sort();
}

/** Filters `OPTION_TOGGLE_CATALOG` by category and/or search query cleanly. */
export function filterOptionCatalog(
  query: string,
  category?: OptionCategoryId | 'all',
  catalog: readonly OptionToggleDefinition[] = OPTION_TOGGLE_CATALOG,
): OptionToggleDefinition[] {
  const cleanQuery = query.trim().toLowerCase();
  const tokens = cleanQuery.length > 0 ? cleanQuery.split(/\s+/).filter(Boolean) : [];
  return catalog.filter((item) => {
    if (category && category !== 'all' && item.category !== category) return false;
    if (tokens.length === 0) return true;
    const hay =
      `${item.label} ${item.description} ${item.flag} ${item.category} ${item.shortcut ?? ''}`.toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

/**
 * Computes the target `?flags=` token list for a reload-required option change while
 * preserving active flags not managed by the Options Drawer and setting explicit `no-<flag>`
 * opt-outs for disabled default-on flags.
 */
export function buildOptionsReloadFlagList(
  currentSearch: string,
  activeAppFlags: readonly string[],
  prefs: OptionsPreferences,
): string[] {
  const urlRequested = parseFlags(currentSearch);
  const next = new Set<string>();

  for (const raw of urlRequested) {
    if (!raw) continue;
    if (raw.startsWith('no-') || raw.startsWith('-')) {
      const stripped = raw.startsWith('no-') ? raw.slice(3) : raw.slice(1);
      if (Object.hasOwn(prefs.flagOverrides, stripped)) continue;
    } else if (Object.hasOwn(prefs.flagOverrides, raw)) {
      continue;
    }
    next.add(raw);
  }

  for (const active of activeAppFlags) {
    if (!Object.hasOwn(prefs.flagOverrides, active)) {
      next.add(active);
    }
  }

  for (const [flag, enabled] of Object.entries(prefs.flagOverrides)) {
    const entry = CATALOG_BY_FLAG.get(flag);
    if (enabled) {
      next.delete(`no-${flag}`);
      next.delete(`-${flag}`);
      next.add(flag);
    } else {
      next.delete(flag);
      if (entry?.defaultOn) {
        next.add(`no-${flag}`);
      }
    }
  }

  return Array.from(next).sort();
}
