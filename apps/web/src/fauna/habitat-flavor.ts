// Pure M3/M4 Fauna & Field Guide v3 helpers (`apps/web/src/fauna/habitat-flavor.ts`):
// - O'Neill Option B `3L+3W` multi-tile `absS(pos)` habitat strip classification
// - 26 curated built-in generator fauna habitat flavors (+ future-slug fallback)
// - 4-selector Clean View (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `.aw-ui.aw-clean`),
//   isolated `NO_ACTIVE_DOC` capture-phase Escape guard, and zero-`!important` forced-colors CSS.
import type { RingPos, RingSpec } from '@arcward/core';
import { inheritEntry } from '@arcward/worldgen';
import { isPosOnOptionBGlass, optionBFaunaWindowPairCount } from './calls.ts';

/** Sentinel document object ensuring Escape handlers never match across unrelated documents. */
export const NO_ACTIVE_DOC: Readonly<Record<string, never>> = Object.freeze({});

export type FaunaHabitatStripKind = 'open-ring' | 'oneill-solid' | 'oneill-land' | 'oneill-glass';

export interface FaunaHabitatStripInfo {
  readonly kind: FaunaHabitatStripKind;
  readonly pairCount: number;
  readonly onOptionBGlass: boolean;
  readonly label: string;
}

export interface FaunaBiomeHabitatFlavor {
  readonly id: string;
  readonly label: string;
  readonly habitatNoun: string;
  readonly faunaNote: string;
}

export interface FaunaHabitatContext {
  readonly kind: FaunaHabitatStripKind;
  readonly pairCount: number;
  readonly onOptionBGlass: boolean;
  readonly habitatLabel: string;
  readonly biomeGeneratorId: string;
  readonly biomeLabel: string;
  readonly biomeFaunaFlavor: string;
}

const DEFAULT_FAUNA_FLAVOR: FaunaBiomeHabitatFlavor = {
  id: 'ring-v1',
  label: 'Classic Ringworld',
  habitatNoun: 'temperate ring downs',
  faunaNote: 'Migratory grazers and ridge gliders follow river terraces across broad ring plains',
};

const ONEILL_HABITAT_FAUNA_FLAVOR: FaunaBiomeHabitatFlavor = {
  id: 'oneill-habitat-v1',
  label: "O'Neill Cylinder",
  habitatNoun: 'pressurized valley meadows',
  faunaNote: 'Low-gravity central-axis thermals let gliders soar across the full cylinder span',
};

const FAUNA_BIOME_FLAVORS: Readonly<Record<string, FaunaBiomeHabitatFlavor>> = {
  'ring-v1': DEFAULT_FAUNA_FLAVOR,
  'oneill-habitat-v1': ONEILL_HABITAT_FAUNA_FLAVOR,
  'topopolis-v1': inheritEntry(ONEILL_HABITAT_FAUNA_FLAVOR, {
    id: 'topopolis-v1',
    label: 'Topopolis',
  }),
  'oneill-banded-v1': {
    id: 'oneill-banded-v1',
    label: "O'Neill 3+3 Banded",
    habitatNoun: 'alternating land-strip pastures',
    faunaNote:
      'Terrestrial herds stay strictly on solid land strips while gliders cross glass bays',
  },
  'archipelago-v1': {
    id: 'archipelago-v1',
    label: 'Volcanic Archipelago',
    habitatNoun: 'warm maritime island shoals',
    faunaNote: 'Pelagic shoalers and island-hopping gliders congregate along basalt reef channels',
  },
  'canyon-rift-v1': {
    id: 'canyon-rift-v1',
    label: 'Grand Canyon Rift',
    habitatNoun: 'sun-warmed canyon rim thermals',
    faunaNote:
      'Soaring cliff gliders ride updrafts while agile grazers thread terraced gorge trails',
  },
  'alpine-fjord-v1': {
    id: 'alpine-fjord-v1',
    label: 'Alpine Fjord',
    habitatNoun: 'glacial cirque meadows',
    faunaNote: 'Cold-adapted mountain herds graze above deep fjord inlets stocked with shoalers',
  },
  'terraced-garden-v1': {
    id: 'terraced-garden-v1',
    label: 'Terraced Garden',
    habitatNoun: 'irrigated orchard steps',
    faunaNote: 'Dense multi-tier flora supports abundant gentle browsers and canopy gliders',
  },
  'volcanic-caldera-v1': {
    id: 'volcanic-caldera-v1',
    label: 'Volcanic Caldera',
    habitatNoun: 'geothermal caldera rims',
    faunaNote: 'Heat-tolerant burrowers nest along warm vents while gliders ride thermal plumes',
  },
  'coral-atoll-v1': {
    id: 'coral-atoll-v1',
    label: 'Coral Atoll',
    habitatNoun: 'turquoise barrier lagoons',
    faunaNote:
      'Luminous shoalers weave through shallow coral channels beneath wheeling sea gliders',
  },
  'desert-dunes-v1': {
    id: 'desert-dunes-v1',
    label: 'Desert Dunes',
    habitatNoun: 'crepuscular erg basins',
    faunaNote: 'Dusk-active burrowers emerge as dunes cool while wide-winged gliders scan oases',
  },
  'glacial-icecap-v1': {
    id: 'glacial-icecap-v1',
    label: 'Glacial Icecap',
    habitatNoun: 'wind-scoured polar leads',
    faunaNote: 'Thick-coated polar herds trek between sheltered nunataks and ice-edge shoals',
  },
  'karst-towers-v1': {
    id: 'karst-towers-v1',
    label: 'Karst Towers',
    habitatNoun: 'misty limestone tower canopies',
    faunaNote: 'Spire-roosting gliders circle mossy karst needles above sheltered cave burrowers',
  },
  'braided-delta-v1': {
    id: 'braided-delta-v1',
    label: 'Braided Delta',
    habitatNoun: 'alluvial reed siltbars',
    faunaNote:
      'Abundant river shoalers and wading grazers thrive across shifting freshwater braids',
  },
  'fist-of-god-v1': {
    id: 'fist-of-god-v1',
    label: 'Fist-of-God Spire',
    habitatNoun: 'high-relief impact slopes',
    faunaNote: 'High-altitude gliders ride mountain-wave winds wrapping the central spire',
  },
  'mesa-buttes-v1': {
    id: 'mesa-buttes-v1',
    label: 'Mesa Buttes',
    habitatNoun: 'flat-topped sandstone mesas',
    faunaNote: 'Cliff-edge gliders patrol canyon updrafts above quiet plateau grazing bands',
  },
  'basalt-columns-v1': {
    id: 'basalt-columns-v1',
    label: 'Basalt Columns',
    habitatNoun: 'hexagonal basalt headlands',
    faunaNote:
      'Coastal herds shelter in fractured column coves while sea-spray gliders wheel overhead',
  },
  'salt-flats-v1': {
    id: 'salt-flats-v1',
    label: 'Salar Salt Flats',
    habitatNoun: 'evaporite pan margins',
    faunaNote: 'Sparse mirage-edge herds gather around seasonal brine-margin freshwater springs',
  },
  'cloud-forest-v1': {
    id: 'cloud-forest-v1',
    label: 'Tepui Cloud Forest',
    habitatNoun: 'mist-wreathed tepui canopies',
    faunaNote: 'Canopy gliders thread sheer cloud-draped plateaus above mossy valley browsers',
  },
  'river-gorges-v1': {
    id: 'river-gorges-v1',
    label: 'River Gorges',
    habitatNoun: 'carved canyon riverbanks',
    faunaNote: 'Swift current shoalers and gorge-wall gliders follow the winding water corridor',
  },
  'badlands-hoodoos-v1': {
    id: 'badlands-hoodoos-v1',
    label: 'Painted Badlands & Hoodoos',
    habitatNoun: 'sculpted mudstone washes',
    faunaNote: 'Burrowers shelter beneath painted hoodoo aprons while desert grazers roam arroyos',
  },
  'glacial-lagoons-v1': {
    id: 'glacial-lagoons-v1',
    label: 'Iceberg Glacial Lagoons',
    habitatNoun: 'calving meltwater coves',
    faunaNote: 'Cold-water shoalers dart between drifting floes beneath vigilant coastal gliders',
  },
  'sea-stacks-v1': {
    id: 'sea-stacks-v1',
    label: 'Sea-Stack Headland Coast',
    habitatNoun: 'spray-washed headland cliffs',
    faunaNote: 'Sea-stack nesting gliders soar on onshore gusts above rocky tidal coves',
  },
  'limestone-cenotes-v1': {
    id: 'limestone-cenotes-v1',
    label: 'Turquoise Cenote Karst',
    habitatNoun: 'sunlit sinkhole pools',
    faunaNote: 'Crystal cenotes shelter deep-pool shoalers while lush rims attract forest grazers',
  },
  'mangrove-deltas-v1': {
    id: 'mangrove-deltas-v1',
    label: 'Tidal Mangrove Deltas',
    habitatNoun: 'estuarine mangrove roots',
    faunaNote:
      'Nursery shoalers weave through flooded roots below canopy gliders and mud burrowers',
  },
  'obsidian-steppes-v1': {
    id: 'obsidian-steppes-v1',
    label: 'Obsidian Basalt Steppes',
    habitatNoun: 'windswept volcanic steppes',
    faunaNote: 'Sure-footed steppe grazers cross dark basalt plains toward tectonic rift lakes',
  },
  'bioluminescent-fjords-v1': {
    id: 'bioluminescent-fjords-v1',
    label: 'Bioluminescent Fjords',
    habitatNoun: 'luminous twilight fjord inlets',
    faunaNote:
      'Nocturnal shoalers stir glowing coastal wakes beneath silent twilight fjord gliders',
  },
  'redwood-calderas-v1': {
    id: 'redwood-calderas-v1',
    label: 'Redwood Calderas',
    habitatNoun: 'fog-drenched giant canopies',
    faunaNote:
      'Tall-canopy gliders thread misty trunks while forest herds browse mossy caldera floors',
  },
};

const MAX_FAUNA_GENERATOR_LEN = 128;

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

/** True when `generator` matches an own curated fauna biome habitat flavor entry. */
export function hasCuratedFaunaBiomeFlavor(generator: string | null | undefined): boolean {
  if (typeof generator !== 'string') return false;
  const normalized = stripControlChars(generator).trim().toLowerCase();
  return normalized.length > 0 && Object.hasOwn(FAUNA_BIOME_FLAVORS, normalized);
}

function titleCaseGeneratorId(id: string): string {
  const clean = id
    .replace(/-v\d+$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!clean) return DEFAULT_FAUNA_FLAVOR.label;
  return clean.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/** Resolves curated fauna habitat flavor for all 26+ built-in generators and future slugs. */
export function resolveFaunaBiomeFlavor(
  spec: RingSpec | null | undefined,
): FaunaBiomeHabitatFlavor {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const raw =
    typeof safeSpec?.generator === 'string'
      ? stripControlChars(safeSpec.generator).trim().slice(0, MAX_FAUNA_GENERATOR_LEN).toLowerCase()
      : '';
  const id = raw || 'ring-v1';
  if (Object.hasOwn(FAUNA_BIOME_FLAVORS, id)) {
    const known = FAUNA_BIOME_FLAVORS[id];
    if (known) return known;
  }
  const label = titleCaseGeneratorId(id);
  return {
    ...DEFAULT_FAUNA_FLAVOR,
    id,
    label,
    habitatNoun: `${label.toLowerCase()} habitats`,
  };
}

/** Classifies whether `pos` sits over an Open Ring, O'Neill Solid, Land Strip, or Glass Window. */
export function classifyFaunaHabitatStrip(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): FaunaHabitatStripInfo {
  const pairCount = optionBFaunaWindowPairCount(spec);
  if (spec?.ends !== 'caps' && pairCount <= 0) {
    return { kind: 'open-ring', pairCount: 0, onOptionBGlass: false, label: 'Open Ring' };
  }
  if (pairCount <= 0) {
    return { kind: 'oneill-solid', pairCount: 0, onOptionBGlass: false, label: "O'Neill Solid" };
  }
  const onOptionBGlass = isPosOnOptionBGlass(spec, pos);
  return {
    kind: onOptionBGlass ? 'oneill-glass' : 'oneill-land',
    pairCount,
    onOptionBGlass,
    label: onOptionBGlass
      ? `O'Neill ${pairCount}+${pairCount} · Glass Window`
      : `O'Neill ${pairCount}+${pairCount} · Land Strip`,
  };
}

/** Combines Option B habitat strip honesty and 26+ generator fauna flavor cleanly. */
export function resolveFaunaHabitatContext(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): FaunaHabitatContext {
  const strip = classifyFaunaHabitatStrip(spec, pos);
  const flavor = resolveFaunaBiomeFlavor(spec);
  return {
    kind: strip.kind,
    pairCount: strip.pairCount,
    onOptionBGlass: strip.onOptionBGlass,
    habitatLabel: strip.label,
    biomeGeneratorId: flavor.id,
    biomeLabel: flavor.label,
    biomeFaunaFlavor: flavor.faunaNote,
  };
}

/** True when Clean View is active across all 4 canonical Arcward selectors. */
export function isFaunaCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    if (typeof doc.querySelector === 'function') {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
      if (doc.querySelector('.aw-clean') !== null) return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Isolated capture-phase Escape check verifying owner document (`NO_ACTIVE_DOC` safe),
 * non-composing/unmodified Escape, Clean View guard, and topmost `dialog.aw-fguide-dialog`.
 */
export function shouldCloseFaunaGuideOnEscape(
  ev: KeyboardEvent,
  doc: Document | null | undefined,
  activeDoc: unknown = doc ?? NO_ACTIVE_DOC,
): HTMLDialogElement | null {
  if (!ev || !doc || activeDoc === NO_ACTIVE_DOC || activeDoc !== doc) return null;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return null;
  if (ev.code !== 'Escape' && ev.key !== 'Escape') return null;
  if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return null;
  if (isFaunaCleanViewActive(doc)) return null;
  if (typeof doc.querySelectorAll !== 'function') return null;
  try {
    const modals = Array.from(
      doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])'),
    );
    if (modals.length === 0) return null;
    const top = modals[modals.length - 1];
    if (
      top &&
      typeof (top as Element).classList?.contains === 'function' &&
      (top as Element).classList.contains('aw-fguide-dialog')
    ) {
      return top as HTMLDialogElement;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Additive zero-`!important` hygiene stylesheet reinforcing 4-selector Clean View dialog hiding,
 * scroll containment, and complete `@media (forced-colors: active)` parity while `?flags=fauna` is active.
 */
export const FAUNA_GUIDE_HYGIENE_CSS = `
html.aw-clean .aw-panel.aw-p-fauna-guide,
body.aw-clean .aw-panel.aw-p-fauna-guide,
.aw-clean .aw-panel.aw-p-fauna-guide,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-fauna-guide,
html.aw-clean dialog.aw-fguide-dialog,
body.aw-clean dialog.aw-fguide-dialog,
.aw-clean dialog.aw-fguide-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-fguide-dialog {
  display: none;
}
dialog.aw-fguide-dialog {
  overscroll-behavior: contain;
}
@media (forced-colors: active) {
  dialog.aw-fguide-dialog,
  .aw-fguide-dossier {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-fguide-title,
  .aw-fguide-sub,
  .aw-fguide-status,
  .aw-fguide-card-meta {
    color: CanvasText;
  }
  button.aw-fguide-open,
  button.aw-fguide-close,
  button.aw-fguide-action,
  button.aw-fguide-card {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  button.aw-fguide-open:hover:not(:disabled),
  button.aw-fguide-close:hover:not(:disabled),
  button.aw-fguide-action:hover:not(:disabled),
  button.aw-fguide-card:hover:not(:disabled) {
    border-color: Highlight;
  }
  button.aw-fguide-card[aria-pressed="true"],
  button.aw-fguide-action[aria-pressed="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  button.aw-fguide-open:disabled,
  button.aw-fguide-close:disabled,
  button.aw-fguide-action:disabled,
  button.aw-fguide-card:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  button.aw-fguide-open:focus-visible,
  button.aw-fguide-close:focus-visible,
  button.aw-fguide-action:focus-visible,
  button.aw-fguide-card:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
