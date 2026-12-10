// Tier 1 zero-moderation composable phrase-wheel and builder-glyph vocabulary
// (docs/tasks/sim-signal-cairns.md, docs/design/22-multiplayer.md MP2).
// Never renumber or reorder existing entries; only append new ones so compact codes stay stable.

export const CAIRN_DIRECTIONS = [
  'here',
  'spinward',
  'antispinward',
  'port',
  'starboard',
  'up',
  'down',
] as const;
export type CairnDirection = (typeof CAIRN_DIRECTIONS)[number];

export const CAIRN_SUBJECTS = [
  'water',
  'shelter',
  'passage',
  'overlook',
  'hatch',
  'ruin',
  'hazard',
  'camp',
  'cascade',
] as const;
export type CairnSubject = (typeof CAIRN_SUBJECTS)[number];

export const CAIRN_DISTANCES = ['near', '40m', '200m', '1km', 'far'] as const;
export type CairnDistance = (typeof CAIRN_DISTANCES)[number];

export const CAIRN_GLYPHS = [
  'relay',
  'compass',
  'arch',
  'wave',
  'ridge',
  'star',
  'gate',
  'eye',
] as const;
export type CairnGlyph = (typeof CAIRN_GLYPHS)[number];

export interface CairnPhrase {
  readonly direction: CairnDirection;
  readonly subject: CairnSubject;
  readonly distance: CairnDistance;
  readonly glyph: CairnGlyph;
}

export const DEFAULT_CAIRN_PHRASE: Readonly<CairnPhrase> = {
  direction: 'here',
  subject: 'overlook',
  distance: 'near',
  glyph: 'compass',
};

const DIRECTION_LABELS: Readonly<Record<CairnDirection, string>> = {
  here: 'Here',
  spinward: 'Spinward',
  antispinward: 'Anti-spinward',
  port: 'Port rimward',
  starboard: 'Starboard rimward',
  up: 'Higher up',
  down: 'Lower down',
};

const SUBJECT_LABELS: Readonly<Record<CairnSubject, string>> = {
  water: 'Fresh water',
  shelter: 'Shelter',
  passage: 'Clear passage',
  overlook: 'Overlook',
  hatch: 'Buried hatch',
  ruin: 'Builder ruin',
  hazard: 'Steep hazard',
  camp: 'Rest spot',
  cascade: 'Cascade',
};

const DISTANCE_LABELS: Readonly<Record<CairnDistance, string>> = {
  near: 'Nearby',
  '40m': '40 m',
  '200m': '200 m',
  '1km': '1 km',
  far: 'Far ahead',
};

const GLYPH_LABELS: Readonly<Record<CairnGlyph, string>> = {
  relay: 'Relay',
  compass: 'Compass',
  arch: 'Arch',
  wave: 'Wave',
  ridge: 'Ridge',
  star: 'Star',
  gate: 'Gate',
  eye: 'Eye',
};

const DIRECTION_INDEX = new Map<string, number>(CAIRN_DIRECTIONS.map((v, i) => [v, i]));
const SUBJECT_INDEX = new Map<string, number>(CAIRN_SUBJECTS.map((v, i) => [v, i]));
const DISTANCE_INDEX = new Map<string, number>(CAIRN_DISTANCES.map((v, i) => [v, i]));
const GLYPH_INDEX = new Map<string, number>(CAIRN_GLYPHS.map((v, i) => [v, i]));

/** Strict closed-vocabulary check (immune to prototype-pollution keys, arrays, and inherited fields). */
export function isValidCairnPhrase(raw: unknown): raw is CairnPhrase {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const p = raw as Record<string, unknown>;
  return (
    Object.hasOwn(p, 'direction') &&
    typeof p.direction === 'string' &&
    DIRECTION_INDEX.has(p.direction) &&
    Object.hasOwn(p, 'subject') &&
    typeof p.subject === 'string' &&
    SUBJECT_INDEX.has(p.subject) &&
    Object.hasOwn(p, 'distance') &&
    typeof p.distance === 'string' &&
    DISTANCE_INDEX.has(p.distance) &&
    Object.hasOwn(p, 'glyph') &&
    typeof p.glyph === 'string' &&
    GLYPH_INDEX.has(p.glyph)
  );
}

/** Deterministic readable Tier 1 phrase string rendered strictly from closed vocabulary IDs. */
export function formatCairnPhrase(phrase: Readonly<CairnPhrase>): string {
  const safe = isValidCairnPhrase(phrase) ? phrase : DEFAULT_CAIRN_PHRASE;
  return `${DIRECTION_LABELS[safe.direction]} · ${SUBJECT_LABELS[safe.subject]} · ${DISTANCE_LABELS[safe.distance]} · [${GLYPH_LABELS[safe.glyph]}]`;
}

/** Encodes a validated `CairnPhrase` into a compact 4-character URL-safe base-36 token. */
export function encodeCairnPhraseCode(phrase: Readonly<CairnPhrase>): string {
  if (!isValidCairnPhrase(phrase)) {
    throw new RangeError('invalid CairnPhrase');
  }
  const d = DIRECTION_INDEX.get(phrase.direction);
  const s = SUBJECT_INDEX.get(phrase.subject);
  const dist = DISTANCE_INDEX.get(phrase.distance);
  const g = GLYPH_INDEX.get(phrase.glyph);
  if (d === undefined || s === undefined || dist === undefined || g === undefined) {
    throw new RangeError('invalid CairnPhrase');
  }
  return `${d.toString(36)}${s.toString(36)}${dist.toString(36)}${g.toString(36)}`;
}

const CODE_RE = /^[0-9a-z]{4}$/;

/** Decodes a 4-character base-36 phrase token back to a `CairnPhrase`, or `null` if invalid. */
export function decodeCairnPhraseCode(code: string): CairnPhrase | null {
  if (typeof code !== 'string') return null;
  const normalized = code.trim().toLowerCase();
  if (!CODE_RE.test(normalized)) return null;
  const d = Number.parseInt(normalized[0] as string, 36);
  const s = Number.parseInt(normalized[1] as string, 36);
  const dist = Number.parseInt(normalized[2] as string, 36);
  const g = Number.parseInt(normalized[3] as string, 36);
  const direction = CAIRN_DIRECTIONS[d];
  const subject = CAIRN_SUBJECTS[s];
  const distance = CAIRN_DISTANCES[dist];
  const glyph = CAIRN_GLYPHS[g];
  if (!direction || !subject || !distance || !glyph) return null;
  return { direction, subject, distance, glyph };
}
