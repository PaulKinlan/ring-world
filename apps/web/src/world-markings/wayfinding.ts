// Pure M4 World Markings & Wayfinding v3 engine (`apps/web/src/world-markings/wayfinding.ts`):
// - O'Neill Option B 3L+3W multi-tile `absS(pos)` structural glass-bay placement protection
//   (normalizing even `bands: 6`, odd `bands: 3`, and defaulted `oneill-banded-v1` -> 3 pairs)
// - 26 curated built-in generator mineral pigment & surface flavor profiles (+ graceful fallback)
// - 4-selector Clean View (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `.aw-ui.aw-clean`),
//   isolated `NO_ACTIVE_DOC` capture-phase Escape guard, and zero-`!important` forced-colors CSS.
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { UiMarkingPigmentId, UiMarkingStampId } from '@arcward/ui';

/** Passive CustomEvent emitted on `document` carrying live M4 wayfinding & habitat strip context. */
export const WORLD_MARKINGS_WAYFINDING_EVENT = 'arcward:world-markings-wayfinding';

/** Sentinel document object ensuring Escape handlers never match across unrelated documents. */
export const NO_ACTIVE_DOC: Readonly<Record<string, never>> = Object.freeze({});

export type MarkingsHabitatKind = 'open-ring' | 'oneill-solid' | 'oneill-land' | 'oneill-glass';

export interface MarkingsHabitatStrip {
  readonly kind: MarkingsHabitatKind;
  readonly pairCount: number;
  readonly stripIndex: number;
  readonly label: string;
}

export interface MarkingsBiomeFlavor {
  readonly id: string;
  readonly label: string;
  readonly surfaceNoun: string;
  readonly recommendedPigment: UiMarkingPigmentId;
  readonly recommendedStamp: UiMarkingStampId;
  readonly flavorNote: string;
}

export interface WorldMarkingsWayfindingSnapshot {
  readonly active: boolean;
  readonly ringKey: string;
  readonly biomeId: string;
  readonly biomeLabel: string;
  readonly surfaceNoun: string;
  readonly recommendedPigment: UiMarkingPigmentId;
  readonly recommendedStamp: UiMarkingStampId;
  readonly habitatKind: MarkingsHabitatKind;
  readonly habitatLabel: string;
  readonly onOptionBGlassBay: boolean;
  readonly ringCount: number;
  readonly cellCount: number;
  /** Concise 1-line inline "How to draw" instruction for the active biome & habitat strip. */
  readonly drawGuideText: string;
  /** Number of session stamps available for 1-click / Ctrl+Z undo. */
  readonly undoDepth: number;
}

const DEFAULT_FLAVOR: MarkingsBiomeFlavor = {
  id: 'ring-v1',
  label: 'Classic Ringworld',
  surfaceNoun: 'weathered ringstone',
  recommendedPigment: 'ochre',
  recommendedStamp: 'arch-motif',
  flavorNote: 'Warm ochre stands out cleanly across river-valley limestone and rimstone',
};

const BIOME_FLAVORS: Readonly<Record<string, MarkingsBiomeFlavor>> = {
  'ring-v1': DEFAULT_FLAVOR,
  'oneill-habitat-v1': {
    id: 'oneill-habitat-v1',
    label: "O'Neill Cylinder",
    surfaceNoun: 'habitat abutment stone',
    recommendedPigment: 'chalk',
    recommendedStamp: 'glyph-station',
    flavorNote: 'Crisp chalk marks read cleanly against shaded valley masonry and bulkheads',
  },
  'topopolis-v1': {
    id: 'topopolis-v1',
    label: 'Topopolis',
    surfaceNoun: 'habitat abutment stone',
    recommendedPigment: 'chalk',
    recommendedStamp: 'glyph-station',
    flavorNote: 'Crisp chalk marks read cleanly against shaded valley masonry and bulkheads',
  },
  'oneill-banded-v1': {
    id: 'oneill-banded-v1',
    label: "O'Neill 3+3 Banded",
    surfaceNoun: 'land-strip parapet stone',
    recommendedPigment: 'chalk',
    recommendedStamp: 'glyph-plates',
    flavorNote:
      'Anchor cairns and stencils on solid land strips — structural glass bays reject ink',
  },
  'archipelago-v1': {
    id: 'archipelago-v1',
    label: 'Volcanic Archipelago',
    surfaceNoun: 'sea-basalt headland',
    recommendedPigment: 'chalk',
    recommendedStamp: 'water-tally',
    flavorNote: 'Pale chalk contrasts sharply against dark wet volcanic shoal stone',
  },
  'canyon-rift-v1': {
    id: 'canyon-rift-v1',
    label: 'Grand Canyon Rift',
    surfaceNoun: 'red sandstone wall',
    recommendedPigment: 'charcoal',
    recommendedStamp: 'arrow',
    flavorNote: 'Charcoal and copper-oxide trail arrows stay legible across sunlit canyon faces',
  },
  'alpine-fjord-v1': {
    id: 'alpine-fjord-v1',
    label: 'Alpine Fjord',
    surfaceNoun: 'glacial granite ledge',
    recommendedPigment: 'iron-red',
    recommendedStamp: 'camp-tally',
    flavorNote: 'Iron-red mineral pigment stands out across pale snow-dusted granite ledges',
  },
  'terraced-garden-v1': {
    id: 'terraced-garden-v1',
    label: 'Terraced Garden',
    surfaceNoun: 'irrigated terrace wall',
    recommendedPigment: 'copper-oxide',
    recommendedStamp: 'flora-silhouette',
    flavorNote: 'Verdigris copper-oxide pairs naturally with mossy stone terrace retaining walls',
  },
  'volcanic-caldera-v1': {
    id: 'volcanic-caldera-v1',
    label: 'Volcanic Caldera',
    surfaceNoun: 'basalt caldera rim',
    recommendedPigment: 'ochre',
    recommendedStamp: 'danger-tally',
    flavorNote: 'Bright ochre hazard tallies stand clear against dark cooled lava slopes',
  },
  'coral-atoll-v1': {
    id: 'coral-atoll-v1',
    label: 'Coral Atoll',
    surfaceNoun: 'bleached reef rock',
    recommendedPigment: 'copper-oxide',
    recommendedStamp: 'water-tally',
    flavorNote: 'Copper-oxide lagoon marks resist salt glare across pale coral limestone',
  },
  'desert-dunes-v1': {
    id: 'desert-dunes-v1',
    label: 'Desert Dunes',
    surfaceNoun: 'wind-carved yardang',
    recommendedPigment: 'charcoal',
    recommendedStamp: 'glyph-water',
    flavorNote: 'Deep charcoal water glyphs hold contrast against bright wind-scoured rock',
  },
  'glacial-icecap-v1': {
    id: 'glacial-icecap-v1',
    label: 'Glacial Icecap',
    surfaceNoun: 'exposed nunatak rock',
    recommendedPigment: 'iron-red',
    recommendedStamp: 'glyph-shelter',
    flavorNote: 'Iron-red shelter glyphs remain visible across high-albedo polar outcrops',
  },
  'karst-towers-v1': {
    id: 'karst-towers-v1',
    label: 'Karst Towers',
    surfaceNoun: 'karst cavern limestone',
    recommendedPigment: 'spore-ink',
    recommendedStamp: 'glyph-passage',
    flavorNote: 'Bioluminescent cave spore-ink glows softly inside sheltered karst passages',
  },
  'braided-delta-v1': {
    id: 'braided-delta-v1',
    label: 'Braided Delta',
    surfaceNoun: 'alluvial levee stone',
    recommendedPigment: 'iron-red',
    recommendedStamp: 'water-tally',
    flavorNote: 'Iron-red ford markers distinguish navigable siltbars from flood channels',
  },
  'fist-of-god-v1': {
    id: 'fist-of-god-v1',
    label: 'Fist-of-God Spire',
    surfaceNoun: 'impact-fused monolith',
    recommendedPigment: 'chalk',
    recommendedStamp: 'glyph-star',
    flavorNote: 'Chalk star glyphs trace ascent routes up the dark high-altitude massif',
  },
  'mesa-buttes-v1': {
    id: 'mesa-buttes-v1',
    label: 'Mesa Buttes',
    surfaceNoun: 'sandstone escarpment',
    recommendedPigment: 'charcoal',
    recommendedStamp: 'handprint',
    flavorNote: 'Charcoal explorer handprints echo sheltered overhangs beneath flat mesa rims',
  },
  'basalt-columns-v1': {
    id: 'basalt-columns-v1',
    label: 'Basalt Columns',
    surfaceNoun: 'hexagonal basalt pillar',
    recommendedPigment: 'ochre',
    recommendedStamp: 'glyph-foundation',
    flavorNote: 'Mineral ochre adheres cleanly along flat hexagonal volcanic column faces',
  },
  'salt-flats-v1': {
    id: 'salt-flats-v1',
    label: 'Salar Salt Flats',
    surfaceNoun: 'evaporite ridge outcrop',
    recommendedPigment: 'charcoal',
    recommendedStamp: 'eclipse-motif',
    flavorNote: 'Charcoal eclipse motifs cut crisp contrast against blinding white salt crust',
  },
  'river-gorges-v1': {
    id: 'river-gorges-v1',
    label: 'River Gorges',
    surfaceNoun: 'gorge cliff buttress',
    recommendedPigment: 'ochre',
    recommendedStamp: 'arrow',
    flavorNote: 'Ochre directional arrows mark safe crossings above fast canyon rapids',
  },
  'badlands-hoodoos-v1': {
    id: 'badlands-hoodoos-v1',
    label: 'Painted Badlands & Hoodoos',
    surfaceNoun: 'banded mudstone spire',
    recommendedPigment: 'chalk',
    recommendedStamp: 'handprint',
    flavorNote: 'Chalk silhouettes stand out cleanly across ochre and iron-stained hoodoos',
  },
  'glacial-lagoons-v1': {
    id: 'glacial-lagoons-v1',
    label: 'Iceberg Glacial Lagoons',
    surfaceNoun: 'moraine boulder face',
    recommendedPigment: 'iron-red',
    recommendedStamp: 'camp-tally',
    flavorNote: 'Iron-red camp tallies guide travelers back from icy calving shorelines',
  },
  'sea-stacks-v1': {
    id: 'sea-stacks-v1',
    label: 'Sea-Stack Headland Coast',
    surfaceNoun: 'spray-washed sea stack',
    recommendedPigment: 'chalk',
    recommendedStamp: 'danger-tally',
    flavorNote: 'Bright chalk cliff warnings stay visible along dark coastal sea stacks',
  },
  'limestone-cenotes-v1': {
    id: 'limestone-cenotes-v1',
    label: 'Turquoise Cenote Karst',
    surfaceNoun: 'cenote limestone rim',
    recommendedPigment: 'spore-ink',
    recommendedStamp: 'glyph-water',
    flavorNote: 'Spore-ink water glyphs illuminate shaded limestone sinkhole overhangs',
  },
  'mangrove-deltas-v1': {
    id: 'mangrove-deltas-v1',
    label: 'Tidal Mangrove Deltas',
    surfaceNoun: 'raised estuarine embankment',
    recommendedPigment: 'ochre',
    recommendedStamp: 'flora-silhouette',
    flavorNote: 'Mineral ochre flora marks identify dry high-tide hummocks above tidal roots',
  },
  'obsidian-steppes-v1': {
    id: 'obsidian-steppes-v1',
    label: 'Obsidian Basalt Steppes',
    surfaceNoun: 'vitreous obsidian scarp',
    recommendedPigment: 'chalk',
    recommendedStamp: 'glyph-foundation',
    flavorNote: 'Chalk foundation glyphs etch high-contrast bearings across dark volcanic glass',
  },
  'bioluminescent-fjords-v1': {
    id: 'bioluminescent-fjords-v1',
    label: 'Bioluminescent Fjords',
    surfaceNoun: 'luminous fjord basalt wall',
    recommendedPigment: 'spore-ink',
    recommendedStamp: 'glyph-star',
    flavorNote: 'Cave spore-ink harmonizes with the glowing twilight inlets of deep fjords',
  },
  'redwood-calderas-v1': {
    id: 'redwood-calderas-v1',
    label: 'Redwood Calderas',
    surfaceNoun: 'mossy caldera cliffstone',
    recommendedPigment: 'copper-oxide',
    recommendedStamp: 'flora-silhouette',
    flavorNote: 'Copper-oxide trail stencils blend cleanly beneath towering fog-drenched canopies',
  },
  'cloud-forest-v1': {
    id: 'cloud-forest-v1',
    label: 'Cloud Forest Tepuis',
    surfaceNoun: 'mist-draped tepui sandstone',
    recommendedPigment: 'ochre',
    recommendedStamp: 'flora-silhouette',
    flavorNote: 'Warm mineral ochre cuts clearly through swirling cloud-forest canopy mist',
  },
};

function titleCaseGeneratorId(id: string): string {
  const clean = id
    .replace(/-v\d+$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!clean) return DEFAULT_FLAVOR.label;
  return clean.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/** Ordered list of all 26 curated built-in generator IDs with mineral pigment & surface profiles. */
export const MARKINGS_CURATED_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(BIOME_FLAVORS),
);

/** True when `generatorId` has a bespoke curated pigment/surface profile (prototype-safe). */
export function hasCuratedMarkingsBiomeFlavor(generatorId: string | null | undefined): boolean {
  const id = typeof generatorId === 'string' ? generatorId.trim().toLowerCase() : '';
  return id.length > 0 && Object.hasOwn(BIOME_FLAVORS, id);
}

/** Resolves mineral pigment & surface flavor for all 26+ built-in generators and future slugs. */
export function resolveMarkingsBiomeFlavor(spec: RingSpec | null | undefined): MarkingsBiomeFlavor {
  const raw = typeof spec?.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  const id = raw || 'ring-v1';
  if (Object.hasOwn(BIOME_FLAVORS, id)) {
    const known = BIOME_FLAVORS[id];
    if (known) return known;
  }
  return {
    ...DEFAULT_FLAVOR,
    id,
    label: titleCaseGeneratorId(id),
  };
}

/**
 * Normalizes O'Neill Option B strip count (even `bands: 6`, odd `bands: 3`, and defaulted
 * `generator: 'oneill-banded-v1'` with omitted `bands` -> `6` strips = 3L+3W).
 */
export function resolveMarkingsOptionBStripCount(spec: RingSpec | null | undefined): number {
  if (spec?.ends !== 'caps') return 0;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    const raw = Math.floor(spec.bands);
    if (raw < 2) return 0;
    const strips = raw % 2 === 0 ? raw : raw * 2;
    return Math.min(24, strips);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 6 : 0;
}

/** Returns O'Neill Option B land/window pair count (`3` for 3L+3W, `0` on Open Rings & Option A). */
export function resolveMarkingsOptionBPairCount(spec: RingSpec | null | undefined): number {
  return Math.floor(resolveMarkingsOptionBStripCount(spec) / 2);
}

/** Wrap-safe multi-tile along-ring coordinate in `[0, circumferenceM)` avoiding `ts0` overflow. */
export function resolveMarkingsSafeAbsS(pos: RingPos, circumferenceM: number): number {
  if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return 0;
  const raw = absS(pos);
  if (Number.isFinite(raw)) return floorMod(raw, circumferenceM);
  const tiles = circumferenceM / TILE_BASE_M;
  if (!(tiles > 0) || !Number.isFinite(tiles)) return 0;
  const wrapped = floorMod(
    floorMod(pos.ts0, tiles) * TILE_BASE_M + floorMod(pos.s, circumferenceM),
    circumferenceM,
  );
  return Number.isFinite(wrapped) ? wrapped : 0;
}

/** Classifies whether `pos` sits on an Open Ring, O'Neill Solid, Land Strip, or Glass Window. */
export function classifyMarkingsHabitatStrip(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): MarkingsHabitatStrip {
  if (spec?.ends !== 'caps') {
    return { kind: 'open-ring', pairCount: 0, stripIndex: 0, label: 'Open Ring' };
  }
  const stripCount = resolveMarkingsOptionBStripCount(spec);
  if (stripCount < 2) {
    return { kind: 'oneill-solid', pairCount: 0, stripIndex: 0, label: "O'Neill Solid" };
  }
  const pairCount = Math.floor(stripCount / 2);
  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  if (circ <= 0 || !pos) {
    return {
      kind: 'oneill-land',
      pairCount,
      stripIndex: 0,
      label: `O'Neill ${pairCount}+${pairCount} · Land Strip`,
    };
  }
  const sAbs = resolveMarkingsSafeAbsS(pos, circ);
  const idx = Math.floor((sAbs / circ) * stripCount) % stripCount;
  const isGlass = idx % 2 === 1;
  return {
    kind: isGlass ? 'oneill-glass' : 'oneill-land',
    pairCount,
    stripIndex: idx,
    label: isGlass
      ? `O'Neill ${pairCount}+${pairCount} · Glass Window`
      : `O'Neill ${pairCount}+${pairCount} · Land Strip`,
  };
}

/** True when `pos` falls over an O'Neill Option B structural glass window strip. */
export function isMarkingsOnOptionBGlassBay(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  return classifyMarkingsHabitatStrip(spec, pos).kind === 'oneill-glass';
}

/** Formats habitat-honest rejection copy when attempting to stamp on an O'Neill glass bay. */
export function formatMarkingsGlassBayRejectMessage(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): string {
  const strip = classifyMarkingsHabitatStrip(spec, pos);
  const pairTag = strip.pairCount > 0 ? ` ${strip.pairCount}+${strip.pairCount}` : '';
  return `Cannot anchor markings on an O'Neill${pairTag} glass window strip — step onto a solid land strip.`;
}

/** Crisp 1-line inline "How to draw" instruction for first-time bare-`/` Draw players. */
export function formatMarkingsDrawGuide(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): string {
  const strip = classifyMarkingsHabitatStrip(spec, pos);
  if (strip.kind === 'oneill-glass') {
    const pairTag = strip.pairCount > 0 ? ` ${strip.pairCount}+${strip.pairCount}` : '';
    return `On O'Neill${pairTag} glass window — step onto a solid land strip to draw · Ctrl+Z undo · Esc exits`;
  }
  const flavor = resolveMarkingsBiomeFlavor(spec);
  return `How to draw: aim at ${flavor.surfaceNoun} (< 8 m), pick motif & pigment, then click Stamp · Ctrl+Z undo · Esc exits`;
}

/** Initial status line seeded when Draw activates so players immediately know what to do. */
export function formatMarkingsInitialDrawHint(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): string {
  const strip = classifyMarkingsHabitatStrip(spec, pos);
  if (strip.kind === 'oneill-glass') {
    return formatMarkingsGlassBayRejectMessage(spec, pos);
  }
  const flavor = resolveMarkingsBiomeFlavor(spec);
  return `Ready to draw on ${flavor.surfaceNoun}: aim within 8 m and click Stamp (X opens kit · Ctrl+Z undoes last).`;
}

function isEditableUndoTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (sel: string) => unknown;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.closest === 'function') {
    try {
      return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'));
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Guarded `Ctrl+Z` / `Cmd+Z` check for undoing the most recent session stamp.
 * Ignores Shift/Alt, repeat, IME composing (`keyCode === 229`), editable inputs,
 * Clean View, and unrelated open modal dialogs.
 */
export function shouldUndoLastMarking(
  ev: KeyboardEvent,
  doc: Document | null | undefined,
  activeDoc: unknown = doc ?? NO_ACTIVE_DOC,
): boolean {
  if (!ev || !doc || activeDoc === NO_ACTIVE_DOC || activeDoc !== doc) return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (!(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey) return false;
  const key = typeof ev.key === 'string' ? ev.key.toLowerCase() : '';
  if (ev.code !== 'KeyZ' && key !== 'z') return false;
  if (isEditableUndoTarget(ev.target) || isEditableUndoTarget(doc.activeElement)) return false;
  if (isMarkingsCleanViewActive(doc)) return false;
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const modals = Array.from(
        doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])'),
      );
      for (const m of modals) {
        if (
          typeof (m as Element).classList?.contains === 'function' &&
          !(m as Element).classList.contains('aw-markings-dialog')
        ) {
          return false;
        }
      }
    } catch {
      return false;
    }
  }
  return true;
}

/** True when Clean View is active across all 4 canonical Arcward selectors. */
export function isMarkingsCleanViewActive(doc: Document | null | undefined): boolean {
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
 * non-composing/unmodified Escape, Clean View guard, and topmost `.aw-markings-dialog`.
 */
export function shouldCloseMarkingsDialogOnEscape(
  ev: KeyboardEvent,
  doc: Document | null | undefined,
  activeDoc: unknown = doc ?? NO_ACTIVE_DOC,
): HTMLDialogElement | null {
  if (!ev || !doc || activeDoc === NO_ACTIVE_DOC || activeDoc !== doc) return null;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return null;
  if (ev.code !== 'Escape' && ev.key !== 'Escape') return null;
  if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return null;
  if (isMarkingsCleanViewActive(doc)) return null;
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
      (top as Element).classList.contains('aw-markings-dialog')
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
 * scroll containment, and complete `@media (forced-colors: active)` parity while active.
 */
export const WORLD_MARKINGS_HYGIENE_CSS = `
html.aw-clean dialog.aw-markings-dialog,
body.aw-clean dialog.aw-markings-dialog,
.aw-clean dialog.aw-markings-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-markings-dialog,
html.aw-clean .aw-markings-draw-guide,
body.aw-clean .aw-markings-draw-guide,
.aw-clean .aw-markings-draw-guide,
body:has(.aw-ui.aw-clean) .aw-markings-draw-guide {
  display: none;
}
dialog.aw-markings-dialog {
  box-sizing: border-box;
  overscroll-behavior: contain;
}
@media (max-width: 600px), (max-height: 560px) {
  dialog.aw-markings-dialog {
    width: calc(100dvw - 16px);
    max-width: calc(100dvw - 16px);
    max-height: calc(100dvh - 140px);
    padding: 0.72em 0.78em;
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-markings-dialog,
:where(body:has(.aw-toast.aw-show)) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-markings-dialog,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-markings-dialog,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-markings-draw-guide {
  display: flex;
  flex-direction: column;
  gap: 0.42em;
  margin: 0.45em 0 0.6em;
  padding: 0.56em 0.72em;
  border-radius: 9px;
  border: 1px solid rgba(248, 210, 136, 0.34);
  background: #121a2b;
  color: #f3f6fb;
  font-size: 0.84em;
  line-height: 1.36;
}
.aw-markings-guide-copy {
  margin: 0;
  color: #e2e8f0;
}
.aw-markings-guide-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
  flex-wrap: wrap;
}
.aw-markings-strip-tag {
  display: inline-flex;
  align-items: center;
  padding: 0.18em 0.54em;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.4);
  background: #1a2438;
  color: #f8fafc;
  font-size: 0.88em;
  font-weight: 600;
}
.aw-markings-strip-tag[data-glass="true"] {
  border-color: #f87171;
  background: #3b171b;
  color: #fee2e2;
}
.aw-markings-guide-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.38em;
  flex-wrap: wrap;
}
.aw-ui button.aw-markings-guide-btn,
button.aw-markings-guide-btn {
  min-height: 30px;
  padding: 0.24em 0.64em;
  border-radius: 7px;
  border: 1px solid rgba(248, 210, 136, 0.46);
  background: #1d273c;
  color: #f8fafc;
  font: 600 0.88em/1.2 inherit;
  cursor: pointer;
}
.aw-ui button.aw-markings-guide-btn:hover:not(:disabled),
button.aw-markings-guide-btn:hover:not(:disabled) {
  background: #273552;
  border-color: #f8d288;
}
.aw-ui button.aw-markings-guide-btn:disabled,
button.aw-markings-guide-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.aw-ui button.aw-markings-guide-btn:focus-visible,
button.aw-markings-guide-btn:focus-visible {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 2px;
}
@media (max-width: 600px) {
  .aw-ui button.aw-markings-guide-btn,
  button.aw-markings-guide-btn {
    min-height: 44px;
    padding: 0.36em 0.76em;
  }
}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-markings-dialog,
  .aw-markings-draw-guide,
  .aw-ui button.aw-markings-guide-btn,
  button.aw-markings-guide-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-world-markings,
  dialog.aw-markings-dialog,
  .aw-markings-summary,
  .aw-markings-draw-guide,
  .aw-markings-strip-tag,
  .aw-markings-strip-tag[data-glass="true"] {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-markings-title,
  .aw-markings-counts,
  .aw-markings-legend,
  .aw-markings-size-val,
  .aw-markings-status,
  .aw-markings-badge,
  .aw-markings-key,
  .aw-markings-guide-copy {
    color: CanvasText;
  }
  .aw-markings-open-btn,
  .aw-markings-stamp-btn,
  .aw-markings-pigment-btn,
  .aw-markings-roll-btn,
  .aw-markings-btn-primary,
  .aw-markings-btn-secondary,
  .aw-ui button.aw-markings-guide-btn,
  button.aw-markings-guide-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-markings-open-btn:hover:not(:disabled),
  .aw-markings-stamp-btn:hover:not(:disabled),
  .aw-markings-pigment-btn:hover:not(:disabled),
  .aw-markings-roll-btn:hover:not(:disabled),
  .aw-markings-btn-primary:hover:not(:disabled),
  .aw-markings-btn-secondary:hover:not(:disabled),
  .aw-ui button.aw-markings-guide-btn:hover:not(:disabled),
  button.aw-markings-guide-btn:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-markings-stamp-btn[aria-pressed="true"],
  .aw-markings-stamp-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-markings-pigment-btn[aria-pressed="true"],
  .aw-markings-pigment-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-markings-roll-btn[aria-pressed="true"],
  .aw-markings-roll-btn[aria-pressed="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-markings-open-btn:disabled,
  .aw-markings-stamp-btn:disabled,
  .aw-markings-pigment-btn:disabled,
  .aw-markings-roll-btn:disabled,
  .aw-markings-btn-primary:disabled,
  .aw-markings-btn-secondary:disabled,
  .aw-ui button.aw-markings-guide-btn:disabled,
  button.aw-markings-guide-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-markings-open-btn:focus-visible,
  .aw-markings-stamp-btn:focus-visible,
  .aw-markings-pigment-btn:focus-visible,
  .aw-markings-roll-btn:focus-visible,
  .aw-markings-btn-primary:focus-visible,
  .aw-markings-btn-secondary:focus-visible,
  .aw-ui button.aw-markings-guide-btn:focus-visible,
  button.aw-markings-guide-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
