/**
 * The syllable table behind sector words and random ring names (07).
 *
 * A syllable is an onset consonant, a vowel and an optional coda:
 *
 * - Onsets (15): b d f g h k l m n p r s t v z
 * - Vowels (5): a e i o u
 * - Codas (5): none, n, r, l, s
 *
 * 15 x 5 x 5 = 375 syllables. Left out on purpose: c, q, x (ambiguous sound or
 * spelling), j, w, y (said differently across languages, and y reads as a vowel),
 * digraphs such as sh or th (they make segmenting ambiguous) and stop codas such as k or t
 * (harder to say in clusters, and they make most of the short rude English words).
 *
 * Every syllable starts with a consonant and contains exactly one vowel, so a word splits
 * into syllables in exactly one way: after a vowel, a consonant is a coda unless it is
 * followed by a vowel, in which case it is the next syllable's onset.
 */
export const ONSETS = 'bdfghklmnprstvz';
export const VOWELS = 'aeiou';
export const CODAS = ['', 'n', 'r', 'l', 's'] as const;

/** Number of distinct syllables: the base of the word encoding. */
export const SYLLABLE_COUNT = ONSETS.length * VOWELS.length * CODAS.length;

/** The syllable for digit `d` in [0, SYLLABLE_COUNT). */
export function syllable(d: number): string {
  if (!Number.isInteger(d) || d < 0 || d >= SYLLABLE_COUNT) {
    throw new RangeError(`syllable digit out of range: ${d}`);
  }
  const coda = d % CODAS.length;
  const rest = (d - coda) / CODAS.length;
  const vowel = rest % VOWELS.length;
  const onset = (rest - vowel) / VOWELS.length;
  return `${ONSETS[onset]}${VOWELS[vowel]}${CODAS[coda]}`;
}

/** Splits a lowercase word into syllable digits, most significant first; null if it does not fit the table. */
export function splitSyllables(word: string): number[] | null {
  if (typeof word !== 'string') return null;
  const digits: number[] = [];
  let k = 0;
  while (k < word.length) {
    // indexOf('') is 0, so a missing letter must map to a character in no table.
    const onset = ONSETS.indexOf(word[k] ?? '#');
    const vowel = VOWELS.indexOf(word[k + 1] ?? '#');
    if (onset < 0 || vowel < 0) return null;
    k += 2;
    let coda = 0;
    const next = word[k];
    const after = word[k + 1];
    if (next !== undefined && (after === undefined || !VOWELS.includes(after))) {
      const c = CODAS.indexOf(next as (typeof CODAS)[number]);
      if (c <= 0) return null;
      coda = c;
      k += 1;
    }
    digits.push((onset * VOWELS.length + vowel) * CODAS.length + coda);
  }
  return digits.length > 0 ? digits : null;
}

/**
 * Bijective variable-length numbering: every whole number has exactly one word, and
 * small numbers get short words. Words of k syllables cover [start(k), start(k) + B^k).
 */
function start(k: number): number {
  let s = 0;
  let p = 1;
  for (let n = 1; n < k; n++) {
    p *= SYLLABLE_COUNT;
    s += p;
  }
  return s;
}

/** Encodes a whole number below 2^53 as a word. */
export function numberToWord(n: number): string {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(`word index out of range: ${n}`);
  }
  let k = 1;
  let p = SYLLABLE_COUNT;
  while (n >= start(k) + p) {
    k += 1;
    p *= SYLLABLE_COUNT;
  }
  let v = n - start(k);
  const out: string[] = [];
  for (let s = 0; s < k; s++) {
    const d = v % SYLLABLE_COUNT;
    out.push(syllable(d));
    v = (v - d) / SYLLABLE_COUNT;
  }
  return out.reverse().join('');
}

/** Decodes a word made by numberToWord; null if it is not one. */
export function wordToNumber(word: string, maxSyllables: number): number | null {
  if (
    typeof word !== 'string' ||
    !Number.isFinite(maxSyllables) ||
    maxSyllables < 1 ||
    word.length === 0 ||
    word.length > Math.floor(maxSyllables) * 3
  ) {
    return null;
  }
  const digits = splitSyllables(word);
  if (digits === null || digits.length > maxSyllables) return null;
  let v = 0;
  for (const d of digits) {
    v = v * SYLLABLE_COUNT + d;
    if (!Number.isSafeInteger(v)) return null;
  }
  const offset = start(digits.length);
  if (!Number.isSafeInteger(offset)) return null;
  const out = offset + v;
  return Number.isSafeInteger(out) ? out : null;
}
