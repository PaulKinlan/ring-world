// Deterministic pronounceable names for notable features (M1.6, 07 / 20 / 28).
// Shares the syllable table with sector words while refusing any pair that decodes as a sector.
import { decodeSector } from './sector.ts';
import { CODAS, ONSETS, syllable, VOWELS } from './syllables.ts';

/** Maximum character length guaranteed for every generated feature name. */
export const MAX_FEATURE_NAME_LENGTH = 28;

const KIND_FORMS: Record<string, readonly ((word: string) => string)[]> = {
  peak: [(w) => `Mount ${w}`, (w) => `${w} Peak`, (w) => `the ${w} Horn`, (w) => `${w} Spire`],
  ridge: [
    (w) => `${w} Ridge`,
    (w) => `the ${w} Crest`,
    (w) => `${w} Spine`,
    (w) => `the ${w} Heights`,
  ],
  canyon: [
    (w) => `${w} Gorge`,
    (w) => `the ${w} Narrows`,
    (w) => `${w} Rift`,
    (w) => `the ${w} Chasm`,
  ],
  basin: [
    (w) => `${w} Basin`,
    (w) => `the ${w} Hollow`,
    (w) => `${w} Vale`,
    (w) => `the ${w} Bowl`,
  ],
  vista: [
    (w) => `${w} Overlook`,
    (w) => `${w} Lookout`,
    (w) => `the ${w} Watch`,
    (w) => `${w} Point`,
  ],
  shore: [
    (w) => `${w} Shore`,
    (w) => `the ${w} Reach`,
    (w) => `${w} Strand`,
    (w) => `the ${w} Coast`,
  ],
  waterfall: [
    (w) => `${w} Falls`,
    (w) => `the ${w} Cascade`,
    (w) => `${w} Drop`,
    (w) => `the ${w} Plunge`,
  ],
};

// Reusable 8-byte buffer for endian-independent IEEE-754 seed mixing without allocation.
const seedBuf = new ArrayBuffer(8);
const seedView = new DataView(seedBuf);

function mix32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

function initState(nameSeed: number): number {
  // Collapse -0, NaN, and non-numeric seeds to +0 so equivalent/non-numeric seeds map deterministically.
  const normalized =
    typeof nameSeed !== 'number' || nameSeed === 0 || Number.isNaN(nameSeed) ? 0 : nameSeed;
  seedView.setFloat64(0, normalized, true);
  const lo = seedView.getUint32(0, true);
  const hi = seedView.getUint32(4, true);
  return mix32(lo ^ Math.imul(hi ^ 0x9e3779b9, 0x85ebca6b) ^ 0x517cc1b7);
}

function stepState(state: number): number {
  return (state + 0x9e3779b9) >>> 0;
}

function pickIndex(state: number, limit: number): number {
  return Math.floor((mix32(state) / 0x1_0000_0000) * limit);
}

function buildWord(startState: number, syllables: number): { word: string; nextState: number } {
  let state = startState;
  let out = '';
  const openSpan = ONSETS.length * VOWELS.length;
  const closedCodas = CODAS.length - 1;
  for (let i = 0; i < syllables; i++) {
    state = stepState(state);
    const cv = pickIndex(state, openSpan);
    state = stepState(state);
    const codaRoll = pickIndex(state, 20);
    // Favour open CV syllables internally so multi-syllable names echo "Tavu" / "Mirel".
    const openThreshold = i < syllables - 1 ? 12 : 8;
    const coda = codaRoll < openThreshold ? 0 : 1 + ((codaRoll - openThreshold) % closedCodas);
    out += syllable(cv * CODAS.length + coda);
  }
  return { word: out, nextState: state };
}

function titleCase(word: string): string {
  return word.length > 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

function looksLikeSectorAddress(rawPair: string | null, rendered: string): boolean {
  if (rawPair !== null && decodeSector(rawPair) !== null) return true;
  const bare = rendered.startsWith('the ') ? rendered.slice(4) : rendered;
  const firstSpace = bare.indexOf(' ');
  if (firstSpace < 0 || bare.indexOf(' ', firstSpace + 1) >= 0) return false;
  return decodeSector(`${bare.slice(0, firstSpace)}-${bare.slice(firstSpace + 1)}`) !== null;
}

/**
 * Generates a pure, deterministic name for a notable feature using the shared syllable table.
 * Known landform kinds (`peak`, `ridge`, `canyon`, `basin`, `vista`, `shore`, `waterfall`) pick
 * from four phrasing templates; unknown kinds return the bare generated name.
 * Never produces a word pair (or rendered two-word form) accepted by `decodeSector`.
 */
export function featureName(kind: string, nameSeed: number): string {
  const forms =
    typeof kind === 'string' && Object.hasOwn(KIND_FORMS, kind) ? KIND_FORMS[kind] : undefined;
  let state = initState(nameSeed);
  state = stepState(state);
  const format = forms ? forms[pickIndex(state, forms.length)] : undefined;

  for (let attempt = 0; attempt < 64; attempt++) {
    state = stepState(state);
    const shape = pickIndex(state, 100);
    let base: string;
    let rawPair: string | null = null;
    if (shape < 10) {
      // Short 2-syllable root ("Mount Tavu", "Kesh Overlook").
      const w1 = buildWord(state, 2);
      state = w1.nextState;
      base = titleCase(w1.word);
    } else if (shape < 65) {
      // Single 3-syllable root (52.7M combinations, keeps repeat rate far under 2%).
      const w1 = buildWord(state, 3);
      state = w1.nextState;
      base = titleCase(w1.word);
    } else {
      // Two 2-syllable roots (19.7B combinations, max 13 chars -> rendered max 25 <= 28).
      const w1 = buildWord(state, 2);
      const w2 = buildWord(w1.nextState, 2);
      state = w2.nextState;
      rawPair = `${w1.word}-${w2.word}`;
      base = `${titleCase(w1.word)} ${titleCase(w2.word)}`;
    }
    const rendered = format ? format(base) : base;
    if (rendered.length <= MAX_FEATURE_NAME_LENGTH && !looksLikeSectorAddress(rawPair, rendered)) {
      return rendered;
    }
  }
  // Unreachable in practice (decodeSector accepts at most 1/16 pairs), kept for exhaustiveness.
  throw new Error(`failed to generate non-sector feature name for kind=${kind} seed=${nameSeed}`);
}
