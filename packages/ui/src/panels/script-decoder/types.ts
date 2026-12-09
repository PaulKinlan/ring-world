// Public UI event and plain-data contracts for the dormant Builders' Script Decoder panel
// (docs/tasks/ui-script-decoder.md, #1297, Wave M4-D behind `?flags=lore-decoder`).
// Strictly Layer 6 `@arcward/ui`: mirrors `worldgen-lore` (`#1266`) as plain data with zero
// `@arcward/worldgen` or `@arcward/sim` imports.

/** Dispatched on `document` by web runtime to hydrate/open the Script Decoder panel. */
export const SCRIPT_DECODER_EVENT = 'arcward:script-decoder';

/** Dispatched synchronously on `document` by the panel on mount for late-mount replay. */
export const SCRIPT_DECODER_READY_EVENT = 'arcward:script-decoder-ready';

/** Dispatched on `document` when the player inspects a concept or studies an inscription. */
export const SCRIPT_DECODER_ACTION_EVENT = 'arcward:script-decoder-action';

export const UI_LORE_CONCEPT_IDS = [
  'water',
  'station',
  'rim',
  'plates',
  'sun',
  'breach',
  'spinward',
  'antispin',
  'north',
  'south',
  'depth',
  'foundation',
  'danger',
  'repair',
  'machine',
  'garden',
  'sea',
  'river',
  'vault',
  'gate',
  'signal',
  'origin',
  'fall',
  'quiet',
] as const;

export type UiLoreConceptId = (typeof UI_LORE_CONCEPT_IDS)[number];

export const UI_BUILDER_STYLE_FAMILIES = ['monolith', 'lattice', 'terraced', 'radial'] as const;
export type UiBuilderStyleFamily = (typeof UI_BUILDER_STYLE_FAMILIES)[number];

export type UiGlyphStroke =
  | {
      readonly kind: 'line';
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }
  | {
      readonly kind: 'arc';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly startRad: number;
      readonly endRad: number;
    }
  | {
      readonly kind: 'dot';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
    };

export interface UiBuilderGlyph {
  readonly concept: UiLoreConceptId;
  readonly strokes: readonly UiGlyphStroke[];
  readonly decoded: boolean;
  readonly sightings: number;
  readonly signature?: string;
}

export interface UiHistoryEvent {
  readonly id: string;
  readonly yearsAgoB: number;
  readonly headline: string;
  readonly concept: UiLoreConceptId;
}

export interface UiDecodedToken {
  readonly concept: UiLoreConceptId;
  readonly decoded: boolean;
  readonly label: string;
  readonly glyph?: UiBuilderGlyph;
}

export interface UiDecodedInscription {
  readonly siteId: string;
  readonly bearing: 'spinward' | 'antispin' | 'north' | 'south' | 'depth' | 'local';
  readonly distanceKm: number;
  readonly targetKind: string;
  readonly tokens: readonly UiDecodedToken[];
  readonly text: string;
}

export interface ScriptDecoderPanelDetail {
  readonly active: boolean;
  readonly openDialog?: boolean;
  readonly ringLabel?: string;
  readonly styleFamily?: UiBuilderStyleFamily;
  readonly ageBillionsY?: number;
  readonly glyphs?: readonly UiBuilderGlyph[];
  readonly inscriptions?: readonly UiDecodedInscription[];
  readonly events?: readonly UiHistoryEvent[];
}

export type ScriptDecoderActionDetail =
  | { readonly action: 'study-inscription'; readonly siteId: string }
  | { readonly action: 'select-concept'; readonly concept: UiLoreConceptId }
  | { readonly action: 'close' };

export const UI_LORE_CONCEPT_LABELS: Readonly<Record<UiLoreConceptId, string>> = {
  water: 'Water',
  station: 'Station',
  rim: 'Rim Wall',
  plates: 'Shadow Plates',
  sun: 'Sun / Axis Star',
  breach: 'Hull Breach',
  spinward: 'Spinward',
  antispin: 'Anti-Spinward',
  north: 'North Rim',
  south: 'South Rim',
  depth: 'Depth / Undercroft',
  foundation: 'Foundation Metal',
  danger: 'Danger',
  repair: 'Repair',
  machine: 'Machine / Pump',
  garden: 'Living Garden',
  sea: 'Inland Sea',
  river: 'Great River',
  vault: 'Buried Vault',
  gate: 'Transit Gate',
  signal: 'Beacon Signal',
  origin: 'Origin / Datum',
  fall: 'Collapse / Fall',
  quiet: 'Dormant Quiet',
};

export const UI_BUILDER_STYLE_LABELS: Readonly<Record<UiBuilderStyleFamily, string>> = {
  monolith: 'Monolith Steles',
  lattice: 'Lattice Grid',
  terraced: 'Terraced Cuts',
  radial: 'Radial Arcs',
};

const VALID_CONCEPTS = new Set<string>(UI_LORE_CONCEPT_IDS);
const VALID_STYLES = new Set<string>(UI_BUILDER_STYLE_FAMILIES);
const VALID_BEARINGS = new Set<string>([
  'spinward',
  'antispin',
  'north',
  'south',
  'depth',
  'local',
]);

function clamp(v: number, lo: number, hi: number): number {
  const n = Math.max(lo, Math.min(hi, v));
  return n === 0 ? 0 : n;
}

function sanitizeStroke(raw: unknown): UiGlyphStroke | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  if (s.kind === 'line') {
    if (
      typeof s.x1 !== 'number' ||
      typeof s.y1 !== 'number' ||
      typeof s.x2 !== 'number' ||
      typeof s.y2 !== 'number'
    ) {
      return null;
    }
    if (!Number.isFinite(s.x1 + s.y1 + s.x2 + s.y2)) return null;
    return {
      kind: 'line',
      x1: clamp(s.x1, 0, 1),
      y1: clamp(s.y1, 0, 1),
      x2: clamp(s.x2, 0, 1),
      y2: clamp(s.y2, 0, 1),
    };
  }
  if (s.kind === 'arc') {
    if (
      typeof s.cx !== 'number' ||
      typeof s.cy !== 'number' ||
      typeof s.r !== 'number' ||
      typeof s.startRad !== 'number' ||
      typeof s.endRad !== 'number'
    ) {
      return null;
    }
    if (!Number.isFinite(s.cx + s.cy + s.r + s.startRad + s.endRad) || s.r <= 0) {
      return null;
    }
    return {
      kind: 'arc',
      cx: clamp(s.cx, 0, 1),
      cy: clamp(s.cy, 0, 1),
      r: clamp(s.r, 0.02, 1),
      startRad: s.startRad,
      endRad: s.endRad,
    };
  }
  if (s.kind === 'dot') {
    if (typeof s.cx !== 'number' || typeof s.cy !== 'number' || typeof s.r !== 'number') {
      return null;
    }
    if (!Number.isFinite(s.cx + s.cy + s.r) || s.r <= 0) return null;
    return {
      kind: 'dot',
      cx: clamp(s.cx, 0, 1),
      cy: clamp(s.cy, 0, 1),
      r: clamp(s.r, 0.015, 0.35),
    };
  }
  return null;
}

export function sanitizeBuilderGlyph(raw: unknown): UiBuilderGlyph | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const g = raw as Record<string, unknown>;
  if (typeof g.concept !== 'string' || !VALID_CONCEPTS.has(g.concept)) return null;
  const strokes: UiGlyphStroke[] = [];
  if (Array.isArray(g.strokes)) {
    const cap = Math.min(g.strokes.length, 8);
    for (let i = 0; i < cap; i++) {
      const clean = sanitizeStroke(g.strokes[i]);
      if (clean) strokes.push(clean);
    }
  }
  const rawSightings =
    typeof g.sightings === 'number' && Number.isFinite(g.sightings)
      ? Math.max(0, Math.floor(g.sightings))
      : 0;
  return {
    concept: g.concept as UiLoreConceptId,
    strokes,
    decoded: Boolean(g.decoded),
    sightings: rawSightings === 0 ? 0 : rawSightings,
    signature: typeof g.signature === 'string' ? g.signature.slice(0, 32) : undefined,
  };
}

/** Validates and sanitizes an untrusted `SCRIPT_DECODER_EVENT` detail payload. */
export function normalizeScriptDecoderDetail(raw: unknown): ScriptDecoderPanelDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = Boolean(r.active);
  const openDialog = typeof r.openDialog === 'boolean' ? r.openDialog : undefined;
  const ringLabel =
    typeof r.ringLabel === 'string' && r.ringLabel.trim().length > 0
      ? r.ringLabel.trim().slice(0, 48)
      : undefined;
  const styleFamily: UiBuilderStyleFamily | undefined =
    typeof r.styleFamily === 'string' && VALID_STYLES.has(r.styleFamily)
      ? (r.styleFamily as UiBuilderStyleFamily)
      : undefined;
  const ageBillionsY =
    typeof r.ageBillionsY === 'number' && Number.isFinite(r.ageBillionsY) && r.ageBillionsY >= 0
      ? r.ageBillionsY === 0
        ? 0
        : r.ageBillionsY
      : undefined;

  let glyphs: UiBuilderGlyph[] | undefined;
  if (Array.isArray(r.glyphs)) {
    glyphs = [];
    const seen = new Set<UiLoreConceptId>();
    const cap = Math.min(r.glyphs.length, UI_LORE_CONCEPT_IDS.length * 2);
    for (let i = 0; i < cap; i++) {
      const clean = sanitizeBuilderGlyph(r.glyphs[i]);
      if (clean && !seen.has(clean.concept)) {
        seen.add(clean.concept);
        glyphs.push(clean);
      }
    }
  }

  let inscriptions: UiDecodedInscription[] | undefined;
  if (Array.isArray(r.inscriptions)) {
    inscriptions = [];
    const cap = Math.min(r.inscriptions.length, 24);
    for (let i = 0; i < cap; i++) {
      const item = r.inscriptions[i] as Record<string, unknown> | null | undefined;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (typeof item.siteId !== 'string' || item.siteId.length === 0) continue;
      const tokens: UiDecodedToken[] = [];
      if (Array.isArray(item.tokens)) {
        for (const t of item.tokens.slice(0, 8)) {
          const tok = t as Record<string, unknown> | null | undefined;
          if (!tok || typeof tok !== 'object' || Array.isArray(tok)) continue;
          if (typeof tok.concept !== 'string' || !VALID_CONCEPTS.has(tok.concept)) continue;
          const c = tok.concept as UiLoreConceptId;
          const decoded = Boolean(tok.decoded);
          const cleanGlyph = sanitizeBuilderGlyph(tok.glyph) ?? undefined;
          tokens.push({
            concept: c,
            decoded,
            label: decoded ? UI_LORE_CONCEPT_LABELS[c] : '?',
            glyph: cleanGlyph,
          });
        }
      }
      const bearing =
        typeof item.bearing === 'string' && VALID_BEARINGS.has(item.bearing)
          ? (item.bearing as UiDecodedInscription['bearing'])
          : 'local';
      const distanceKm =
        typeof item.distanceKm === 'number' && Number.isFinite(item.distanceKm)
          ? Math.max(0, Math.round(item.distanceKm))
          : 0;
      const targetKind =
        typeof item.targetKind === 'string' ? item.targetKind.slice(0, 24) : 'site';
      const text = tokens.map((t) => t.label).join(' · ');
      inscriptions.push({
        siteId: item.siteId.slice(0, 64),
        bearing,
        distanceKm,
        targetKind,
        tokens,
        text,
      });
    }
  }

  let events: UiHistoryEvent[] | undefined;
  if (Array.isArray(r.events)) {
    events = [];
    for (const ev of r.events.slice(0, 12)) {
      const e = ev as Record<string, unknown> | null | undefined;
      if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
      if (typeof e.id !== 'string' || typeof e.headline !== 'string') continue;
      if (typeof e.concept !== 'string' || !VALID_CONCEPTS.has(e.concept)) continue;
      const yearsAgoB =
        typeof e.yearsAgoB === 'number' && Number.isFinite(e.yearsAgoB) && e.yearsAgoB >= 0
          ? e.yearsAgoB === 0
            ? 0
            : e.yearsAgoB
          : 0;
      events.push({
        id: e.id.slice(0, 48),
        yearsAgoB,
        headline: e.headline.slice(0, 120),
        concept: e.concept as UiLoreConceptId,
      });
    }
  }

  return {
    active,
    openDialog,
    ringLabel,
    styleFamily,
    ageBillionsY,
    glyphs,
    inscriptions,
    events,
  };
}

export function formatScriptHistoryAge(yearsAgoB: number): string {
  if (typeof yearsAgoB !== 'number' || !Number.isFinite(yearsAgoB) || yearsAgoB <= 0) {
    return 'Present';
  }
  if (yearsAgoB >= 1) return `${yearsAgoB.toFixed(2)} Ga ago`;
  return `${Math.round(yearsAgoB * 1000)} Ma ago`;
}

export function formatScriptBearing(
  bearing: UiDecodedInscription['bearing'],
  distanceKm: number,
): string {
  if (
    typeof bearing !== 'string' ||
    !VALID_BEARINGS.has(bearing) ||
    bearing === 'local' ||
    typeof distanceKm !== 'number' ||
    !Number.isFinite(distanceKm) ||
    distanceKm <= 0
  ) {
    return 'Local site';
  }
  const dirLabel =
    bearing === 'antispin' ? 'Anti-spinward' : bearing.charAt(0).toUpperCase() + bearing.slice(1);
  return `${dirLabel} · ${distanceKm.toLocaleString('en-US')} km`;
}
