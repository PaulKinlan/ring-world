// Closed Stamp & Stencil Kit and natural mineral pigment vocabulary (docs/tasks/world-markings.md).
// Zero free-text strings (docs/design/22-multiplayer.md MP2); atlas indices 0..15 are stable and
// never renumbered so persisted ring snapshots and procedural render atlases stay aligned.

export const MARKING_STAMPS = [
  // Explorer marks (atlas indices 0..7)
  'handprint',
  'arrow',
  'water-tally',
  'camp-tally',
  'danger-tally',
  'arch-motif',
  'eclipse-motif',
  'flora-silhouette',
  // Builders' script glyphs (atlas indices 8..15, docs/design/28-lore-and-discovery.md)
  'glyph-water',
  'glyph-station',
  'glyph-passage',
  'glyph-plates',
  'glyph-foundation',
  'glyph-shelter',
  'glyph-danger',
  'glyph-star',
] as const;

export type MarkingStampId = (typeof MARKING_STAMPS)[number];
export type MarkingStampCategory = 'explorer' | 'builder-glyph';

export interface MarkingStampMeta {
  readonly id: MarkingStampId;
  readonly atlasIndex: number;
  readonly category: MarkingStampCategory;
  readonly label: string;
  readonly description: string;
}

export const MARKING_STAMP_META: Readonly<Record<MarkingStampId, MarkingStampMeta>> = {
  handprint: {
    id: 'handprint',
    atlasIndex: 0,
    category: 'explorer',
    label: 'Handprint',
    description: 'Mineral handprint pressed onto rock or masonry.',
  },
  arrow: {
    id: 'arrow',
    atlasIndex: 1,
    category: 'explorer',
    label: 'Wayfinder Arrow',
    description: 'Directional arrow pointing along a trail or passage.',
  },
  'water-tally': {
    id: 'water-tally',
    atlasIndex: 2,
    category: 'explorer',
    label: 'Water Tally',
    description: 'Ripple bars marking fresh water or a crossing nearby.',
  },
  'camp-tally': {
    id: 'camp-tally',
    atlasIndex: 3,
    category: 'explorer',
    label: 'Camp Tally',
    description: 'Shelter chevron and hearth dot marking a rest point.',
  },
  'danger-tally': {
    id: 'danger-tally',
    atlasIndex: 4,
    category: 'explorer',
    label: 'Hazard Tally',
    description: 'Crossed warning bars marking sheer drops or hazards.',
  },
  'arch-motif': {
    id: 'arch-motif',
    atlasIndex: 5,
    category: 'explorer',
    label: 'Ring Arch',
    description: 'Arc of the overhead ringband rising above the horizon.',
  },
  'eclipse-motif': {
    id: 'eclipse-motif',
    atlasIndex: 6,
    category: 'explorer',
    label: 'Eclipse',
    description: 'Shaded star disc framed by a shadow plate.',
  },
  'flora-silhouette': {
    id: 'flora-silhouette',
    atlasIndex: 7,
    category: 'explorer',
    label: 'Botanical Frond',
    description: 'Pressed frond silhouette marking fertile ground or grove.',
  },
  'glyph-water': {
    id: 'glyph-water',
    atlasIndex: 8,
    category: 'builder-glyph',
    label: 'Glyph: Water',
    description: 'Builders script glyph for flowing water and channels.',
  },
  'glyph-station': {
    id: 'glyph-station',
    atlasIndex: 9,
    category: 'builder-glyph',
    label: 'Glyph: Station',
    description: 'Builders script glyph for an engineered node or depot.',
  },
  'glyph-passage': {
    id: 'glyph-passage',
    atlasIndex: 10,
    category: 'builder-glyph',
    label: 'Glyph: Passage',
    description: 'Builders script glyph for a tunnel, shaft, or conduit.',
  },
  'glyph-plates': {
    id: 'glyph-plates',
    atlasIndex: 11,
    category: 'builder-glyph',
    label: 'Glyph: Shadow Plates',
    description: 'Builders script glyph for the orbiting shadow squares.',
  },
  'glyph-foundation': {
    id: 'glyph-foundation',
    atlasIndex: 12,
    category: 'builder-glyph',
    label: 'Glyph: Foundation',
    description: 'Builders script glyph for the ring structural floor.',
  },
  'glyph-shelter': {
    id: 'glyph-shelter',
    atlasIndex: 13,
    category: 'builder-glyph',
    label: 'Glyph: Shelter',
    description: 'Builders script glyph for an enclosed chamber or refuge.',
  },
  'glyph-danger': {
    id: 'glyph-danger',
    atlasIndex: 14,
    category: 'builder-glyph',
    label: 'Glyph: Caution',
    description: 'Builders script glyph warning of unstable or deep voids.',
  },
  'glyph-star': {
    id: 'glyph-star',
    atlasIndex: 15,
    category: 'builder-glyph',
    label: 'Glyph: Star',
    description: 'Builders script glyph for the central star.',
  },
};

export const MARKING_PIGMENTS = [
  'ochre',
  'chalk',
  'charcoal',
  'copper-oxide',
  'iron-red',
  'spore-ink',
] as const;

export type MarkingPigmentId = (typeof MARKING_PIGMENTS)[number];

export interface MarkingPigmentSpec {
  readonly id: MarkingPigmentId;
  readonly label: string;
  /** Linear-space mineral albedo RGB in `[0, 1]`. */
  readonly linearRgb: readonly [number, number, number];
  /** Surface roughness of dried pigment (`0..1`, mostly matte). */
  readonly roughness: number;
  /** Linear-space HDR emissive RGB (non-zero only for cave bioluminescent `'spore-ink'`). */
  readonly emissiveRgb: readonly [number, number, number];
  /** UI swatch colour (sRGB hex, paired with text labels for WCAG accessibility). */
  readonly swatchHex: string;
}

export const MARKING_PIGMENT_SPECS: Readonly<Record<MarkingPigmentId, MarkingPigmentSpec>> = {
  ochre: {
    id: 'ochre',
    label: 'Mineral Ochre',
    linearRgb: [0.58, 0.31, 0.09],
    roughness: 0.92,
    emissiveRgb: [0, 0, 0],
    swatchHex: '#c6833d',
  },
  chalk: {
    id: 'chalk',
    label: 'Limestone Chalk',
    linearRgb: [0.78, 0.76, 0.71],
    roughness: 0.96,
    emissiveRgb: [0, 0, 0],
    swatchHex: '#e2dfd7',
  },
  charcoal: {
    id: 'charcoal',
    label: 'Soot Charcoal',
    linearRgb: [0.045, 0.045, 0.048],
    roughness: 0.97,
    emissiveRgb: [0, 0, 0],
    swatchHex: '#2f3033',
  },
  'copper-oxide': {
    id: 'copper-oxide',
    label: 'Copper Oxide',
    linearRgb: [0.14, 0.46, 0.39],
    roughness: 0.88,
    emissiveRgb: [0, 0, 0],
    swatchHex: '#4da896',
  },
  'iron-red': {
    id: 'iron-red',
    label: 'Hematite Red',
    linearRgb: [0.49, 0.11, 0.08],
    roughness: 0.91,
    emissiveRgb: [0, 0, 0],
    swatchHex: '#b84237',
  },
  'spore-ink': {
    id: 'spore-ink',
    label: 'Cave Spore-Ink',
    linearRgb: [0.22, 0.64, 0.56],
    roughness: 0.82,
    emissiveRgb: [0.18, 0.85, 0.72],
    swatchHex: '#5eead4',
  },
};

const STAMP_MAP = new Map<string, MarkingStampMeta>(
  MARKING_STAMPS.map((id) => [id, Object.freeze({ ...MARKING_STAMP_META[id] })]),
);
const PIGMENT_MAP = new Map<string, MarkingPigmentSpec>(
  MARKING_PIGMENTS.map((id) => {
    const spec = MARKING_PIGMENT_SPECS[id];
    return [
      id,
      Object.freeze({
        ...spec,
        linearRgb: Object.freeze([...spec.linearRgb]) as readonly [number, number, number],
        emissiveRgb: Object.freeze([...spec.emissiveRgb]) as readonly [number, number, number],
      }),
    ];
  }),
);

/** True iff `raw` is a closed vocabulary `MarkingStampId` (prototype-pollution safe). */
export function isValidStampId(raw: unknown): raw is MarkingStampId {
  return typeof raw === 'string' && STAMP_MAP.has(raw);
}

/** True iff `raw` is a closed vocabulary `MarkingPigmentId` (prototype-pollution safe). */
export function isValidPigmentId(raw: unknown): raw is MarkingPigmentId {
  return typeof raw === 'string' && PIGMENT_MAP.has(raw);
}

/** Returns immutable catalog metadata for a validated stamp id (throws on unknown/prototype keys). */
export function stampMeta(id: MarkingStampId): MarkingStampMeta {
  const meta = typeof id === 'string' ? STAMP_MAP.get(id) : undefined;
  if (!meta) throw new RangeError(`world-markings: unknown stamp id ${String(id)}`);
  return meta;
}

/** Returns immutable mineral pigment properties for a validated pigment id (throws on unknown/prototype keys). */
export function pigmentSpec(id: MarkingPigmentId): MarkingPigmentSpec {
  const spec = typeof id === 'string' ? PIGMENT_MAP.get(id) : undefined;
  if (!spec) throw new RangeError(`world-markings: unknown pigment id ${String(id)}`);
  return spec;
}
