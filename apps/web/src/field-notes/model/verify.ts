// Pure fact-verification guard for model-authored field notes (#4917, design 49).
// Every feature, lineage, terrain, heading, season, phase, and weather word in a model note
// must be supported by the `FieldNoteFacts` bundle; unsupported claims fall back to `templateNote`.
import type { FieldNoteFacts, FieldNoteHeading, FieldNoteTerrain } from '@arcward/sim';

export const MODEL_NOTE_MAX_CHARS = 500;
const PLACEHOLDER = ' __fact__ ';

const ALLOWED_SENTENCE_STARTERS: ReadonlySet<string> = new Set([
  'a',
  'above',
  'across',
  'after',
  'along',
  'amid',
  'an',
  'another',
  'around',
  'as',
  'at',
  'bare',
  'below',
  'beneath',
  'beside',
  'between',
  'beyond',
  'blowing',
  'both',
  'breeze',
  'breezy',
  'bright',
  'broken',
  'by',
  'calm',
  'clear',
  'cloud',
  'clouds',
  'cloudy',
  'cold',
  'common',
  'cool',
  'dawn',
  'daylight',
  'dense',
  'dim',
  'drifting',
  'dry',
  'dusk',
  'dust',
  'each',
  'facing',
  'faint',
  'few',
  'fine',
  'flat',
  'fog',
  'foggy',
  'fresh',
  'from',
  'gales',
  'gazing',
  'gentle',
  'glassy',
  'grass',
  'grassy',
  'ground',
  'gusts',
  'haze',
  'hazy',
  'heavy',
  'here',
  'high',
  'in',
  'it',
  'its',
  'largely',
  'level',
  'light',
  'looking',
  'low',
  'many',
  'mild',
  'mist',
  'misty',
  'most',
  'mostly',
  'near',
  'nearby',
  'night',
  'no',
  'none',
  'noon',
  'now',
  'of',
  'off',
  'on',
  'only',
  'open',
  'out',
  'over',
  'overcast',
  'overhead',
  'past',
  'quiet',
  'rain',
  'rainy',
  'resting',
  'rocky',
  'rolling',
  'rough',
  'sandy',
  'scattered',
  'several',
  'shadows',
  'shallow',
  'short',
  'skies',
  'sky',
  'slowly',
  'small',
  'snow',
  'soft',
  'some',
  'sparse',
  'spring',
  'standing',
  'starlight',
  'steady',
  'steep',
  'still',
  'storm',
  'strong',
  'such',
  'summer',
  'sunlight',
  'sunny',
  'surrounding',
  'taken',
  'temperatures',
  'that',
  'the',
  'there',
  'these',
  'thick',
  'thin',
  'this',
  'those',
  'though',
  'through',
  'toward',
  'towards',
  'under',
  'underfoot',
  'up',
  'vegetation',
  'viewing',
  'warm',
  'water',
  'weak',
  'well',
  'wet',
  'where',
  'while',
  'wildlife',
  'wind',
  'winds',
  'windy',
  'winter',
  'with',
]);

const SEASON_WORD_OF: Readonly<Record<NonNullable<FieldNoteFacts['season']>, string>> = {
  'spring-bloom': 'spring',
  'summer-peak': 'summer',
  'autumn-drift': 'autumn',
  'winter-refuge': 'winter',
};

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectAllowedNames(facts: FieldNoteFacts): {
  readonly phrases: string[];
  readonly tokens: Set<string>;
} {
  const phrases: string[] = [];
  const tokens = new Set<string>();
  const add = (raw: unknown): void => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    phrases.push(trimmed);
    for (const part of trimmed.toLowerCase().split(/[^a-z0-9'-]+/)) {
      if (part) tokens.add(part);
    }
  };
  add(facts.province?.name);
  add(facts.place?.sector);
  for (const f of facts.features) add(f.name);
  for (const l of facts.lineages) add(l.name);
  phrases.sort((a, b) => b.length - a.length);
  return { phrases, tokens };
}

function headingWord(heading: FieldNoteHeading): 'spinward' | 'antispinward' | 'rimward' {
  if (heading === 'spinward' || heading === 'antispinward') return heading;
  return 'rimward';
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function scrubKnownPhrases(note: string, phrases: readonly string[]): string {
  let out = note;
  for (const phrase of phrases) {
    const pattern = new RegExp(`(?<![a-z0-9])${escapeRegExp(phrase)}(?![a-z0-9])`, 'gi');
    out = out.replace(pattern, PLACEHOLDER);
  }
  return out;
}

function verifyCapitalizedNamesAndSectors(
  sentences: readonly string[],
  fullNote: string,
  allowedTokens: ReadonlySet<string>,
  sector: string | undefined,
): boolean {
  const sectorMatches = fullNote.matchAll(/\bsector\s+([a-z0-9-]+)/gi);
  for (const m of sectorMatches) {
    const cited = m[1]?.toLowerCase();
    if (!sector || cited !== sector.toLowerCase()) return false;
  }

  for (const sentence of sentences) {
    const matches = [...sentence.matchAll(/\b[A-Z][a-zA-Z'’-]*\b/g)];
    for (const match of matches) {
      const word = match[0];
      const idx = match.index ?? 0;
      const lower = word.toLowerCase();

      if (word === 'C' && idx > 0 && sentence[idx - 1] === '°') {
        continue;
      }

      if (idx === 0) {
        if (!allowedTokens.has(lower) && !ALLOWED_SENTENCE_STARTERS.has(lower)) {
          return false;
        }
        continue;
      }

      if (!allowedTokens.has(lower)) {
        return false;
      }
    }
  }
  return true;
}

function hasTerrainWater(
  terrain: FieldNoteTerrain | null,
  kind: string,
  subjectWater: string | null,
): boolean {
  return terrain?.water === kind || subjectWater === kind;
}

/**
 * Returns `true` only when `note` respects the naturalist format and every feature, lineage,
 * terrain, heading, season, light phase, and weather claim in `note` is supported by `facts`.
 */
export function supportedByFacts(note: string, facts: FieldNoteFacts): boolean {
  if (typeof note !== 'string' || !facts || typeof facts !== 'object' || facts.v !== 1) {
    return false;
  }
  const trimmed = note.trim();
  if (trimmed.length === 0 || trimmed.length > MODEL_NOTE_MAX_CHARS) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: guard explicitly strips ASCII control chars.
  if (/[\u0000-\u001f\u007f<>]|https?:\/\/|www\./i.test(trimmed)) return false;
  if (/^\s*[*#-]/m.test(trimmed)) return false;
  if (/\b(?:undefined|null|NaN)\b/.test(trimmed)) return false;
  if (/\b(?:as an ai|language model|here is your|i cannot see|i am unable)\b/i.test(trimmed)) {
    return false;
  }
  if (/\b(?:i|me|my|mine|we|our|you|your)\b/i.test(trimmed)) return false;

  const sentences = splitSentences(trimmed);
  if (sentences.length < 2 || sentences.length > 3) return false;
  for (const s of sentences) {
    if (!/[.!?]$/.test(s)) return false;
  }

  const { phrases, tokens: allowedTokens } = collectAllowedNames(facts);
  if (!verifyCapitalizedNamesAndSectors(sentences, trimmed, allowedTokens, facts.place?.sector)) {
    return false;
  }

  const scrubbed = scrubKnownPhrases(trimmed, phrases).toLowerCase();

  // Features
  const hasFeature = (kind: FieldNoteFacts['features'][number]['kind']): boolean =>
    facts.features.some((f) => f.kind === kind);
  if (/\b(?:peaks?|mountains?|summits?)\b/.test(scrubbed) && !hasFeature('peak')) return false;
  if (/\b(?:ridges?|spines?|crests?)\b/.test(scrubbed) && !hasFeature('ridge')) return false;
  if (/\b(?:canyons?|chasms?|gorges?)\b/.test(scrubbed) && !hasFeature('canyon')) return false;
  if (/\b(?:basins?|craters?)\b/.test(scrubbed) && !hasFeature('basin')) return false;
  if (/\b(?:lookouts?|overlooks?|vistas?)\b/.test(scrubbed) && !hasFeature('vista')) return false;
  if (/\b(?:waterfalls?|cascades?)\b/.test(scrubbed) && !hasFeature('waterfall')) return false;
  if (
    /\b(?:shores?|strands?|coasts?|beach(?:es)?|shorelines?)\b/.test(scrubbed) &&
    !hasFeature('shore') &&
    facts.terrain?.form !== 'shore'
  ) {
    return false;
  }

  // Terrain & water
  const terrain = facts.terrain;
  const subjectWater = facts.subject?.water ?? null;
  if (/\bcliffs?\b/.test(scrubbed) && terrain?.form !== 'cliff') return false;
  if (/\b(?:sea|ocean)\b/.test(scrubbed) && !hasTerrainWater(terrain, 'sea', subjectWater)) {
    return false;
  }
  if (/\blake\b/.test(scrubbed) && !hasTerrainWater(terrain, 'lake', subjectWater)) return false;
  if (/\briver\b/.test(scrubbed) && !hasTerrainWater(terrain, 'river', subjectWater)) return false;
  if (/\bstream\b/.test(scrubbed) && !hasTerrainWater(terrain, 'stream', subjectWater))
    return false;
  if (/\bgrassy\b/.test(scrubbed) && terrain?.material !== 'grass') return false;
  if (/\brock(?:y)?\b/.test(scrubbed) && terrain?.material !== 'rock') return false;
  if (/\bsand(?:y)?\b/.test(scrubbed) && terrain?.material !== 'sand') return false;
  if (/\bsnow-covered\b/.test(scrubbed) && terrain?.material !== 'snow') return false;
  if (/\bfoundation\b/.test(scrubbed) && terrain?.form !== 'foundation') return false;

  // Lineages
  const lineages = facts.lineages;
  const hasFlora = lineages.some((l) => l.kingdom === 'flora');
  const hasAnimals = lineages.some((l) => l.kingdom === 'fauna' || l.kingdom === 'drifters');
  const hasBody = (body: NonNullable<FieldNoteFacts['lineages'][number]['body']>): boolean =>
    lineages.some((l) => l.body === body);
  const hasSurface = (surface: FieldNoteFacts['lineages'][number]['surface']): boolean =>
    lineages.some((l) => l.surface === surface);

  if (
    /\b(?:flora|plants?|trees?|shrubs?|foliage|vegetation|growth|groves?|woods|forests?)\b/.test(
      scrubbed,
    ) &&
    !hasFlora
  ) {
    return false;
  }
  if (
    /\b(?:fauna|animals?|creatures?|beasts?|wildlife|birds?|fish)\b/.test(scrubbed) &&
    !hasAnimals
  ) {
    return false;
  }
  if (/\bdrifters?\b/.test(scrubbed) && !lineages.some((l) => l.kingdom === 'drifters')) {
    return false;
  }
  if (/\bgrazers?\b/.test(scrubbed) && !hasBody('grazer')) return false;
  if (/\b(?:gliders?|glides?|gliding)\b/.test(scrubbed) && !hasBody('glider')) return false;
  if (/\bshoalers?\b/.test(scrubbed) && !hasBody('shoaler')) return false;
  if (/\bburrowers?\b/.test(scrubbed) && !hasBody('burrower')) return false;
  if (/\bconstructs?\b/.test(scrubbed) && !hasBody('construct')) return false;
  if (/\bbark(?:-skinned)?\b/.test(scrubbed) && !hasSurface('bark')) return false;
  if (/\bscaled?\b/.test(scrubbed) && !hasSurface('scale')) return false;
  if (/\bfur(?:red)?\b/.test(scrubbed) && !hasSurface('fur')) return false;
  if (/\b(?:chitin|hard-shelled)\b/.test(scrubbed) && !hasSurface('chitin')) return false;
  if (/\bglassy\b/.test(scrubbed) && !hasSurface('glassy')) return false;

  // Weather, sky, wind, storm, air, eclipse, season, phase, headings, temperature
  const w = facts.weather;
  const hasPrecip = (kind: NonNullable<FieldNoteFacts['weather']>['precip']): boolean =>
    w !== null && w.precip === kind && w.precipLevel !== 'none';

  if (/\b(?:rain|rainy|raining|drizzle|downpour)\b/.test(scrubbed) && !hasPrecip('rain')) {
    return false;
  }
  if (
    /\b(?:snow|snowy|snowing|snowfall)\b/.test(scrubbed) &&
    !hasPrecip('snow') &&
    terrain?.material !== 'snow'
  ) {
    return false;
  }
  if (/\b(?:hail|sleet)\b/.test(scrubbed)) return false;
  if (/\b(?:dust|dusty)\b/.test(scrubbed) && !hasPrecip('dust')) return false;
  if (/\bovercast\b/.test(scrubbed) && w?.sky !== 'overcast') return false;
  if (
    /\b(?:clouds?|cloudy)\b/.test(scrubbed) &&
    (!w || (w.sky !== 'broken' && w.sky !== 'overcast' && w.storm === 'none'))
  ) {
    return false;
  }
  if (/\b(?:cloudless|sunny)\b/.test(scrubbed) && w?.sky !== 'clear') return false;
  if (
    /\b(?:storms?|stormy|thunder(?:storm)?s?|lightning|squalls?|tempests?)\b/.test(scrubbed) &&
    (!w || (w.storm !== 'near' && w.storm !== 'overhead'))
  ) {
    return false;
  }
  if (
    /\b(?:haze|hazy|mist|misty|fog|foggy)\b/.test(scrubbed) &&
    (!w || (w.air !== 'hazy' && w.air !== 'thick'))
  ) {
    return false;
  }
  if (/\bgales?\b/.test(scrubbed) && w?.wind !== 'gale') return false;
  if (
    /\b(?:breezes?|breezy|winds?|windy|gusts?|gusty)\b/.test(scrubbed) &&
    (!w || w.wind === 'calm')
  ) {
    return false;
  }
  if ((/\bcalm\b/.test(scrubbed) || /\bstill\s+air\b/.test(scrubbed)) && w?.wind !== 'calm') {
    return false;
  }

  const allowedHeadings = new Set<string>(facts.features.map((f) => headingWord(f.heading)));
  if (w && w.wind !== 'calm') allowedHeadings.add(headingWord(w.windHeading));
  for (const h of ['spinward', 'antispinward', 'rimward'] as const) {
    if (new RegExp(`\\b${h}\\b`).test(scrubbed) && !allowedHeadings.has(h)) return false;
  }

  if (/\beclipse\b|\bshadow square\b/.test(scrubbed) && facts.eclipse === 'none') return false;

  const activeSeason = facts.season ? SEASON_WORD_OF[facts.season] : null;
  for (const s of ['spring', 'summer', 'autumn', 'winter'] as const) {
    if (new RegExp(`\\b${s}\\b`).test(scrubbed) && s !== activeSeason) return false;
  }

  if (/\bdawn\b/.test(scrubbed) && facts.star.phase !== 'dawn') return false;
  if (/\bdusk\b/.test(scrubbed) && facts.star.phase !== 'dusk') return false;
  if (
    /\b(?:night|midnight|nighttime)\b/.test(scrubbed) &&
    facts.star.phase !== 'night' &&
    facts.eclipse !== 'total'
  ) {
    return false;
  }

  for (const m of scrubbed.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:°\s*c|degrees?\s*c(?:elsius)?)\b/g)) {
    const val = Number(m[1]);
    if (!w || !Number.isFinite(val) || Math.abs(val - Math.round(w.tempC)) > 1) return false;
  }

  return true;
}
