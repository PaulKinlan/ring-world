// Deterministic, live-indexed Ringworld Field Codex & #5106 hotkey/bookmark helpers
// for `?flags=ring-codex` (Refs #736, #1844). Zero banned `Math.*`/`Date`/`**`, `-0` safe.
import type { RingSpec } from '@arcward/core';
import { type FaunaCatalog, generateFaunaCatalog } from '@arcward/worldgen';

export const RING_CODEX_FLAG = 'ring-codex';
export const RING_CODEX_TOGGLE_KEY = 'KeyK';
export const RING_CODEX_STORAGE_KEY = 'arcward.ring-codex.bookmarks.v1';

export type CodexTabId = 'engineering' | 'craft' | 'ecology' | 'lore';

export interface CodexTabSpec {
  readonly id: CodexTabId;
  readonly label: string;
}

export const CODEX_TABS: readonly CodexTabSpec[] = [
  { id: 'engineering', label: 'Engineering & Scale' },
  { id: 'craft', label: 'Craft & Flight' },
  { id: 'ecology', label: 'Sky & Ecology' },
  { id: 'lore', label: 'Lore & Landmarks' },
];

export interface CodexMetric {
  readonly label: string;
  readonly value: string;
}

export interface CodexEntry {
  readonly id: string;
  readonly tab: CodexTabId;
  readonly title: string;
  readonly subtitle: string;
  readonly metrics: readonly CodexMetric[];
  readonly body: string;
  readonly linkPath?: string;
}

export interface CodexDocument {
  readonly ringName: string;
  readonly ringClass: string;
  readonly entries: readonly CodexEntry[];
}

export interface CodexStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? cleanZero(v) : fallback;
}

function formatKm(metres: number): string {
  const km = cleanZero(metres / 1000);
  if (km >= 100_000) return `${Math.round(km).toLocaleString('en-US')} km`;
  if (km >= 100) return `${km.toFixed(1)} km`;
  return `${km.toFixed(2)} km`;
}

function formatDurationS(seconds: number): string {
  const s = finiteOr(seconds, 0);
  if (s >= 86_400) return `${(s / 86_400).toFixed(2)} d`;
  if (s >= 3600) return `${(s / 3600).toFixed(2)} h`;
  return `${(s / 60).toFixed(1)} min`;
}

function formatAreaEarths(circumferenceM: number, widthM: number): string {
  const areaKm2 = (circumferenceM / 1000) * (widthM / 1000);
  const earths = cleanZero(areaKm2 / 510_072_000);
  if (earths >= 100) return `${Math.round(earths).toLocaleString('en-US')}x Earth`;
  if (earths >= 1) return `${earths.toFixed(1)}x Earth`;
  return `${(earths * 100).toFixed(2)}% Earth`;
}

/** Builds the deterministic 4-tab Field Codex indexed from the active `RingSpec`. */
export function buildRingCodex(
  spec: RingSpec | null | undefined,
  opts: { readonly catalog?: FaunaCatalog } = {},
): CodexDocument {
  const ringName = spec?.name || 'unknown-ring';
  const ringClass = spec?.ringClass || 'small';
  const radiusM = Math.max(1, finiteOr(spec?.radiusM, 5_000_000));
  const widthM = Math.max(1, finiteOr(spec?.widthM, 320_000));
  const circumferenceM = Math.max(1, finiteOr(spec?.circumferenceM, 31_415_926));
  const gravityG = Math.max(0.01, finiteOr(spec?.gravityG, 1));
  const spinMps = finiteOr(spec?.spinMps, 7000);
  const rotationS = finiteOr(spec?.rotationS, 4500);
  const rimWallM = finiteOr(spec?.rimWallHeightM, 102_000);
  const oceanPct = Math.round(Math.max(0, Math.min(1, finiteOr(spec?.oceanFraction, 0.5))) * 100);
  const scaleHeightKm = cleanZero(8.5 / gravityG);
  const rise100KmM = cleanZero((100_000 * 100_000) / (2 * radiusM));
  const light = spec?.light;
  const lightKind = light?.kind ?? 'orbital';
  const starClass = spec?.star?.starClass ?? 'yellow';
  const lightPlatesCount = light?.kind === 'squares' ? light.plates.count : 0;
  const lightCycleS =
    light?.kind === 'squares'
      ? light.plates.periodS
      : light?.kind === 'orbital'
        ? light.orbit.dayLengthS
        : light?.kind === 'artificial'
          ? light.artificial.dayLengthS
          : 86_400;
  const condition = spec?.condition ?? 'pristine';

  let catalog: FaunaCatalog | null = opts.catalog ?? null;
  if (!catalog && spec) {
    try {
      catalog = generateFaunaCatalog(spec);
    } catch {
      catalog = null;
    }
  }

  const entries: CodexEntry[] = [
    // Tab 1: Engineering & Scale (docs/design/01-physics-and-scale.md)
    {
      id: 'eng-geometry',
      tab: 'engineering',
      title: 'Structural Ring Geometry',
      subtitle: `${ringName} · ${ringClass} class`,
      metrics: [
        { label: 'Radius', value: formatKm(radiusM) },
        { label: 'Circumference', value: formatKm(circumferenceM) },
        { label: 'Width', value: formatKm(widthM) },
        { label: 'Habitable Area', value: formatAreaEarths(circumferenceM, widthM) },
      ],
      body: 'Continuous closed cylindrical ribbon with spinward (+s) wrap-seam periodicity and active atmospheric rimwalls on both (+/-u) boundaries.',
    },
    {
      id: 'eng-spin',
      tab: 'engineering',
      title: 'Centripetal Gravity & Curvature',
      subtitle: 'v = sqrt(g * r), rise = d^2 / (2 * r)',
      metrics: [
        { label: 'Gravity', value: `${gravityG.toFixed(2)} g` },
        { label: 'Rim Speed', value: `${(spinMps / 1000).toFixed(2)} km/s` },
        { label: 'Rotation', value: formatDurationS(rotationS) },
        { label: '100 km Rise', value: `${rise100KmM.toFixed(1)} m` },
      ],
      body: 'Apparent outward gravity arises strictly from ring rotation. At distant range the ground rises quadratically into the overhead world-arch.',
    },
    {
      id: 'eng-containment',
      tab: 'engineering',
      title: 'Air Containment & Illumination',
      subtitle: `Star class ${starClass} · ${lightKind}`,
      metrics: [
        { label: 'Rimwalls', value: formatKm(rimWallM) },
        { label: 'Scale Height H', value: `${scaleHeightKm.toFixed(1)} km` },
        { label: 'Ocean Cover', value: `${oceanPct}%` },
        { label: 'Condition', value: condition },
      ],
      body: 'Atmospheric pressure decays exponentially over scale height H = 8.5 km * (1/g); rimwalls exceed 12*H to prevent spillover.',
    },

    // Tab 2: Craft & Flight
    {
      id: 'craft-suit',
      tab: 'craft',
      title: 'Orbital Walk & Thruster Suit',
      subtitle: 'Default exploration kit',
      metrics: [
        { label: 'Move', value: 'W A S D' },
        { label: 'Jump / Climb', value: 'Space' },
        { label: 'Flight Mode', value: 'F (toggle)' },
        { label: 'Sprint', value: 'Shift' },
      ],
      body: 'Switch seamlessly between ground locomotion and thruster flight with F; hold Space to ascend while flying and Shift for sustained cruise.',
    },
    {
      id: 'craft-flycycle',
      tab: 'craft',
      title: 'Atmospheric Flycycle',
      subtitle: 'Agility scout & canyon skimmer',
      metrics: [
        { label: 'Role', value: 'Low-altitude thermal glide' },
        { label: 'Turn', value: 'Banked yaw-roll' },
        { label: 'Drafting', value: 'Thermal updraft lift' },
        { label: 'Crew', value: '1 pilot' },
      ],
      body: 'Engineered for sinuous valley runs, riding convective thermal plumes up toward plateau overlooks without expending orbital propellant.',
    },
    {
      id: 'craft-ship',
      tab: 'craft',
      title: 'Personal Ring Skiff',
      subtitle: 'Long-range trans-sector shuttle',
      metrics: [
        { label: 'Booster', value: 'Variable high-Mach cruise' },
        { label: 'Range', value: 'Full spinward arch' },
        { label: 'Guidance', value: 'Approach landing beacons' },
        { label: 'Optics', value: 'Horizon arch lock' },
      ],
      body: 'Supports high-altitude crossings above weather decks and vertical touchdown transitions onto cleared coastal bars and plateau pads.',
    },
    {
      id: 'craft-chord',
      tab: 'craft',
      title: 'Harmonic Chord Drive',
      subtitle: 'Acoustic propulsion resonance',
      metrics: [
        { label: 'Propulsion', value: 'Phase-locked chord tones' },
        { label: 'Feedback', value: 'Harmonic synth intervals' },
        { label: 'Medium', value: 'Ambient wind & updrafts' },
        { label: 'Tuning', value: 'Continuous velocity scale' },
      ],
      body: 'Couples vehicle thrust into real-time WebAudio chord harmonics so airspeed, climb rate, and structural proximity remain audible without clutter.',
    },

    // Tab 3: Sky & Ecology
    {
      id: 'eco-biosphere',
      tab: 'ecology',
      title: 'Biosphere & Gravity Adaptation',
      subtitle: catalog ? `${catalog.species.length} catalogued clades` : 'Adaptive ring biosphere',
      metrics: [
        { label: 'Gravity Scale', value: `${(catalog?.gravityScale ?? 1).toFixed(2)}x` },
        { label: 'Strangeness', value: `${Math.round((catalog?.strangeness ?? 0.35) * 100)}%` },
        {
          label: 'Habitats',
          value: catalog
            ? `${catalog.landIds.length}L / ${catalog.seaIds.length}S / ${catalog.airIds.length}A`
            : 'Land / Sea / Air',
        },
        { label: 'Constructs', value: String(catalog?.constructIds.length ?? 0) },
      ],
      body: 'Under Greenhill scaling, lower gravity fosters taller slender flora and higher-soaring gliders, while ancient maintenance constructs tend decaying sectors.',
    },
  ];

  if (catalog) {
    const sampleSpecies = catalog.species.slice(0, 4);
    for (const sp of sampleSpecies) {
      entries.push({
        id: `eco-sp-${sp.id}`,
        tab: 'ecology',
        title: `Clade #${sp.id} (${sp.bodyPlan})`,
        subtitle: `${sp.surface} coat · ${sp.activityCycle}`,
        metrics: [
          { label: 'Limbs', value: String(sp.limbCount) },
          { label: 'Body Length', value: `${sp.bodyLengthM.toFixed(1)} m` },
          { label: 'Cruise Speed', value: `${sp.cruiseSpeedMps.toFixed(1)} m/s` },
          { label: 'Herd Range', value: `${sp.herdSize[0]}-${sp.herdSize[1]}` },
        ],
        body: `Lineage #${sp.lineageId} adapted to ${ringName}'s ${gravityG.toFixed(2)}g gravity and ${Math.round(sp.preferredTemp)} K climate band.`,
      });
    }
  }

  // Tab 4: Lore & Landmarks
  entries.push(
    {
      id: 'lore-builders',
      tab: 'lore',
      title: 'The Containment Covenant',
      subtitle: `Structural state: ${condition}`,
      metrics: [
        { label: 'Epoch', value: 'Post-Architect Maintenance' },
        {
          label: 'Shadow Squares',
          value: lightPlatesCount > 0 ? String(lightPlatesCount) : 'None',
        },
        { label: 'Cycle Length', value: formatDurationS(lightCycleS) },
        { label: 'Arch Class', value: ringClass },
      ],
      body: 'Autonomous stone-and-ceramic caretakers continue patching basalt plates and tending atmospheric sluices millennia after the original Builders fell silent.',
    },
    {
      id: 'lore-amber-reach',
      tab: 'lore',
      title: 'Amber Reach Valley',
      subtitle: 'Curated Ring Address · /r/amber-reach',
      metrics: [
        { label: 'Class', value: 'Small ring showcase' },
        { label: 'Landmarks', value: 'Basalt river terraces' },
        { label: 'Recommended', value: 'Morning dawn flight' },
        { label: 'Share Link', value: '/r/amber-reach' },
      ],
      body: 'Warm braided river channels carved into amber-tinted bedrock, framing low mist and crisp overhead arch sightlines.',
      linkPath: '/r/amber-reach',
    },
    {
      id: 'lore-kulnon',
      tab: 'lore',
      title: 'Kulnon-Berosrus Great Arch',
      subtitle: 'Curated Ring Address · /r/kulnon-berosrus',
      metrics: [
        { label: 'Class', value: 'Great Niven-scale ring' },
        { label: 'Scale', value: '~153M km radius' },
        { label: 'Arch View', value: 'Hairline noon ribbon' },
        { label: 'Share Link', value: '/r/kulnon-berosrus' },
      ],
      body: 'Full Niven-scale horizon curvature where the opposite wall arches straight overhead through the blazing central star.',
      linkPath: '/r/kulnon-berosrus',
    },
    {
      id: 'lore-dawn-channel',
      tab: 'lore',
      title: 'Dawn Channel Escarpment',
      subtitle: 'Curated Ring Address · /r/dawn-channel',
      metrics: [
        { label: 'Class', value: 'Coastal fjord channel' },
        { label: 'Terrain', value: 'Steep rimward cliffs' },
        { label: 'Thermal Lift', value: 'Strong cliff updrafts' },
        { label: 'Share Link', value: '/r/dawn-channel' },
      ],
      body: 'Deep azure marine strait swept by constant katabatic valley winds and tall coastal ridge thermals.',
      linkPath: '/r/dawn-channel',
    },
  );

  return { ringName, ringClass, entries };
}

/** Case-insensitive search across tab filter, title, subtitle, metrics, and body text. */
export function searchCodexEntries(
  entries: readonly CodexEntry[],
  tab: CodexTabId | 'all',
  query: string,
): readonly CodexEntry[] {
  const needle = query.trim().toLowerCase();
  const out: CodexEntry[] = [];
  for (const entry of entries) {
    if (tab !== 'all' && entry.tab !== tab) continue;
    if (needle.length === 0) {
      out.push(entry);
      continue;
    }
    let matched =
      entry.title.toLowerCase().includes(needle) ||
      entry.subtitle.toLowerCase().includes(needle) ||
      entry.body.toLowerCase().includes(needle);
    if (!matched) {
      for (const m of entry.metrics) {
        if (m.label.toLowerCase().includes(needle) || m.value.toLowerCase().includes(needle)) {
          matched = true;
          break;
        }
      }
    }
    if (matched) out.push(entry);
  }
  return out;
}

/** Loads bookmarked codex entry IDs (`globalThis.localStorage` evaluated strictly inside `try/catch`). */
export function loadCodexBookmarks(storage?: CodexStorageLike | null): string[] {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.getItem !== 'function') return [];
    const raw = store.getItem(RING_CODEX_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item === 'string' && item.length > 0 && seen.size < 128) {
        seen.add(item);
      }
    }
    return [...seen];
  } catch {
    return [];
  }
}

/** Saves bookmarked codex entry IDs cleanly (`globalThis.localStorage` evaluated inside `try/catch`). */
export function saveCodexBookmarks(
  ids: readonly string[],
  storage?: CodexStorageLike | null,
): boolean {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (!store || typeof store.setItem !== 'function') return false;
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (typeof id === 'string' && id.length > 0 && !seen.has(id) && unique.length < 128) {
        seen.add(id);
        unique.push(id);
      }
    }
    store.setItem(RING_CODEX_STORAGE_KEY, JSON.stringify(unique));
    return true;
  } catch {
    return false;
  }
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: string };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = typeof el.type === 'string' ? el.type.toLowerCase() : 'text';
    return type !== 'button' && type !== 'checkbox' && type !== 'radio' && type !== 'range';
  }
  return false;
}

/**
 * Guards collision-free `Alt+Shift+K` against IME `isComposing`/`keyCode === 229`,
 * Shadow DOM `composedPath()[0]`, `<dialog open>`, `[aria-modal="true"]:not([hidden])`,
 * `.aw-ui.aw-clean`, and `.aw-clean` (#5106), safely falling through if `querySelector` throws.
 */
export function shouldIgnoreCodexHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  const keyCode = (e as { keyCode?: number }).keyCode;
  if (e.defaultPrevented || e.repeat || e.isComposing || keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== RING_CODEX_TOGGLE_KEY) return true;
  if (isEditableTarget(e.target) || isEditableTarget(doc.activeElement)) return true;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path) && path.length > 0 && isEditableTarget(path[0])) {
        return true;
      }
    } catch {
      // Ignore synthetic events with throwing composedPath.
    }
  }
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('dialog[open]') != null ||
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on stub documents without bypassing earlier checks.
    }
  }
  return false;
}
