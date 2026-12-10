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

/** Hard upper bound on sanitized text fields in script-decoder payloads. */
export const MAX_SCRIPT_DECODER_TEXT_LEN = 120;

const MAX_SCRIPT_AGE_GA = 1_000_000;
const MAX_SCRIPT_BEARING_KM = 1_000_000_000_000;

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

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const cleaned = stripControlChars(raw).trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function clamp(v: number, lo: number, hi: number): number {
  const n = Math.max(lo, Math.min(hi, v));
  return n === 0 ? 0 : n;
}

function sanitizeStroke(raw: unknown): UiGlyphStroke | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  const kind = own(s, 'kind');
  if (kind === 'line') {
    const x1 = own(s, 'x1');
    const y1 = own(s, 'y1');
    const x2 = own(s, 'x2');
    const y2 = own(s, 'y2');
    if (
      typeof x1 !== 'number' ||
      typeof y1 !== 'number' ||
      typeof x2 !== 'number' ||
      typeof y2 !== 'number'
    ) {
      return null;
    }
    if (!Number.isFinite(x1 + y1 + x2 + y2)) return null;
    return {
      kind: 'line',
      x1: clamp(x1, 0, 1),
      y1: clamp(y1, 0, 1),
      x2: clamp(x2, 0, 1),
      y2: clamp(y2, 0, 1),
    };
  }
  if (kind === 'arc') {
    const cx = own(s, 'cx');
    const cy = own(s, 'cy');
    const r = own(s, 'r');
    const startRad = own(s, 'startRad');
    const endRad = own(s, 'endRad');
    if (
      typeof cx !== 'number' ||
      typeof cy !== 'number' ||
      typeof r !== 'number' ||
      typeof startRad !== 'number' ||
      typeof endRad !== 'number'
    ) {
      return null;
    }
    if (!Number.isFinite(cx + cy + r + startRad + endRad) || r <= 0) {
      return null;
    }
    return {
      kind: 'arc',
      cx: clamp(cx, 0, 1),
      cy: clamp(cy, 0, 1),
      r: clamp(r, 0.02, 1),
      startRad: startRad === 0 ? 0 : startRad,
      endRad: endRad === 0 ? 0 : endRad,
    };
  }
  if (kind === 'dot') {
    const cx = own(s, 'cx');
    const cy = own(s, 'cy');
    const r = own(s, 'r');
    if (typeof cx !== 'number' || typeof cy !== 'number' || typeof r !== 'number') {
      return null;
    }
    if (!Number.isFinite(cx + cy + r) || r <= 0) return null;
    return {
      kind: 'dot',
      cx: clamp(cx, 0, 1),
      cy: clamp(cy, 0, 1),
      r: clamp(r, 0.015, 0.35),
    };
  }
  return null;
}

export function sanitizeBuilderGlyph(raw: unknown): UiBuilderGlyph | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const g = raw as Record<string, unknown>;
  const concept = own(g, 'concept');
  if (typeof concept !== 'string' || !VALID_CONCEPTS.has(concept)) return null;
  const strokes: UiGlyphStroke[] = [];
  const rawStrokes = own(g, 'strokes');
  if (Array.isArray(rawStrokes)) {
    const cap = Math.min(rawStrokes.length, 8);
    for (let i = 0; i < cap; i++) {
      const clean = sanitizeStroke(rawStrokes[i]);
      if (clean) strokes.push(clean);
    }
  }
  const rawSightingsVal = own(g, 'sightings');
  const rawSightings =
    typeof rawSightingsVal === 'number' && Number.isFinite(rawSightingsVal)
      ? Math.max(0, Math.floor(rawSightingsVal))
      : 0;
  const rawSig = own(g, 'signature');
  const signature = typeof rawSig === 'string' ? cleanText(rawSig, 32) : undefined;
  return {
    concept: concept as UiLoreConceptId,
    strokes,
    decoded: Boolean(own(g, 'decoded')),
    sightings: rawSightings === 0 ? 0 : rawSightings,
    signature,
  };
}

/** Validates and sanitizes an untrusted `SCRIPT_DECODER_EVENT` detail payload. */
export function normalizeScriptDecoderDetail(raw: unknown): ScriptDecoderPanelDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const active = Boolean(own(r, 'active'));
  const rawOpen = own(r, 'openDialog');
  const openDialog = typeof rawOpen === 'boolean' ? rawOpen : undefined;
  const cleanedRingLabel = cleanText(own(r, 'ringLabel'), 48);
  const ringLabel = cleanedRingLabel.length > 0 ? cleanedRingLabel : undefined;
  const rawStyle = own(r, 'styleFamily');
  const styleFamily: UiBuilderStyleFamily | undefined =
    typeof rawStyle === 'string' && VALID_STYLES.has(rawStyle)
      ? (rawStyle as UiBuilderStyleFamily)
      : undefined;
  const rawAge = own(r, 'ageBillionsY');
  const ageBillionsY =
    typeof rawAge === 'number' && Number.isFinite(rawAge) && rawAge >= 0
      ? rawAge === 0
        ? 0
        : Math.min(rawAge, MAX_SCRIPT_AGE_GA)
      : undefined;

  let glyphs: UiBuilderGlyph[] | undefined;
  const rawGlyphs = own(r, 'glyphs');
  if (Array.isArray(rawGlyphs)) {
    glyphs = [];
    const seen = new Set<UiLoreConceptId>();
    const cap = Math.min(rawGlyphs.length, UI_LORE_CONCEPT_IDS.length * 2);
    for (let i = 0; i < cap; i++) {
      const clean = sanitizeBuilderGlyph(rawGlyphs[i]);
      if (clean && !seen.has(clean.concept)) {
        seen.add(clean.concept);
        glyphs.push(clean);
      }
    }
  }

  let inscriptions: UiDecodedInscription[] | undefined;
  const rawInscriptions = own(r, 'inscriptions');
  if (Array.isArray(rawInscriptions)) {
    inscriptions = [];
    const cap = Math.min(rawInscriptions.length, 24);
    for (let i = 0; i < cap; i++) {
      const item = rawInscriptions[i] as Record<string, unknown> | null | undefined;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const siteId = cleanText(own(item, 'siteId'), 64);
      if (siteId.length === 0) continue;
      const tokens: UiDecodedToken[] = [];
      const rawTokens = own(item, 'tokens');
      if (Array.isArray(rawTokens)) {
        for (const t of rawTokens.slice(0, 8)) {
          const tok = t as Record<string, unknown> | null | undefined;
          if (!tok || typeof tok !== 'object' || Array.isArray(tok)) continue;
          const tokConcept = own(tok, 'concept');
          if (typeof tokConcept !== 'string' || !VALID_CONCEPTS.has(tokConcept)) continue;
          const c = tokConcept as UiLoreConceptId;
          const decoded = Boolean(own(tok, 'decoded'));
          const cleanGlyph = sanitizeBuilderGlyph(own(tok, 'glyph')) ?? undefined;
          tokens.push({
            concept: c,
            decoded,
            label: decoded ? UI_LORE_CONCEPT_LABELS[c] : '?',
            glyph: cleanGlyph,
          });
        }
      }
      const rawBearing = own(item, 'bearing');
      const bearing =
        typeof rawBearing === 'string' && VALID_BEARINGS.has(rawBearing)
          ? (rawBearing as UiDecodedInscription['bearing'])
          : 'local';
      const rawDist = own(item, 'distanceKm');
      const distVal =
        typeof rawDist === 'number' && Number.isFinite(rawDist)
          ? Math.min(MAX_SCRIPT_BEARING_KM, Math.max(0, Math.round(rawDist)))
          : 0;
      const distanceKm = distVal === 0 ? 0 : distVal;
      const rawTarget = own(item, 'targetKind');
      const targetKind =
        typeof rawTarget === 'string' ? cleanText(rawTarget, 24) || 'site' : 'site';
      const text = tokens.map((t) => t.label).join(' · ');
      inscriptions.push({
        siteId,
        bearing,
        distanceKm,
        targetKind,
        tokens,
        text,
      });
    }
  }

  let events: UiHistoryEvent[] | undefined;
  const rawEvents = own(r, 'events');
  if (Array.isArray(rawEvents)) {
    events = [];
    for (const ev of rawEvents.slice(0, 12)) {
      const e = ev as Record<string, unknown> | null | undefined;
      if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
      const rawId = own(e, 'id');
      const rawHeadline = own(e, 'headline');
      const rawConcept = own(e, 'concept');
      if (typeof rawId !== 'string' || typeof rawHeadline !== 'string') continue;
      if (typeof rawConcept !== 'string' || !VALID_CONCEPTS.has(rawConcept)) continue;
      const id = cleanText(rawId, 48);
      if (id.length === 0) continue;
      const rawYears = own(e, 'yearsAgoB');
      const yearsAgoB =
        typeof rawYears === 'number' && Number.isFinite(rawYears) && rawYears >= 0
          ? rawYears === 0
            ? 0
            : Math.min(rawYears, MAX_SCRIPT_AGE_GA)
          : 0;
      events.push({
        id,
        yearsAgoB,
        headline: cleanText(rawHeadline, MAX_SCRIPT_DECODER_TEXT_LEN),
        concept: rawConcept as UiLoreConceptId,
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
  const clamped = Math.min(yearsAgoB, MAX_SCRIPT_AGE_GA);
  if (clamped >= 0.9995) return `${clamped.toFixed(2)} Ga ago`;
  return `${Math.round(clamped * 1000)} Ma ago`;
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
  const clamped = Math.min(distanceKm, MAX_SCRIPT_BEARING_KM);
  const dirLabel =
    bearing === 'antispin' ? 'Anti-spinward' : bearing.charAt(0).toUpperCase() + bearing.slice(1);
  return `${dirLabel} · ${clamped.toLocaleString('en-US')} km`;
}
