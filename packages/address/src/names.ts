import { numberToWord, SYLLABLE_COUNT } from './syllables.ts';

/**
 * Ring names are typed, retyped and spoken, so they are normalised: lowercase, accents
 * removed, spaces, underscores and hyphens become one '-', other punctuation is dropped.
 * Letters and digits of any script are kept. Returns '' when nothing is left.
 */
export function normaliseRingName(input: string): string {
  if (typeof input !== 'string') return '';
  return (
    input
      // Lowercase first: some capitals lowercase to a letter plus a mark (İ -> i + U+0307).
      .toLowerCase()
      .normalize('NFKD')
      // Accents come off Latin letters only: in other scripts marks change the letter (ガ, not カ).
      .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
      .replace(/[\s_-]+/gu, '-')
      // A mark not attached to a letter or digit (after punctuation, an emoji or '-') is
      // dropped now, so that removing punctuation can never attach it to a new letter.
      .replace(/(^|[^\p{L}\p{M}\p{N}])\p{M}+/gu, '$1')
      // Marks still here belong to other scripts and change the letter (कि is not क): keep them.
      .replace(/[^\p{L}\p{M}\p{N}-]/gu, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .normalize('NFC')
  );
}

function unitRand(rand: () => number): number {
  if (typeof rand !== 'function') return 0;
  try {
    const v = rand();
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 0;
    return v >= 1 ? 1 - Number.EPSILON : v;
  } catch {
    return 0;
  }
}

/** A random pronounceable name of two or three words, each two or three syllables, for "New world". */
export function randomRingName(rand: () => number): string {
  const words = unitRand(rand) < 0.7 ? 2 : 3;
  const out: string[] = [];
  for (let w = 0; w < words; w++) {
    const syllables = unitRand(rand) < 0.75 ? 2 : 3;
    // Words of exactly `syllables` syllables start at the sum of the shorter blocks.
    let first = 0;
    let p = 1;
    for (let k = 1; k < syllables; k++) {
      p *= SYLLABLE_COUNT;
      first += p;
    }
    const count = p * SYLLABLE_COUNT;
    out.push(numberToWord(first + Math.floor(unitRand(rand) * count)));
  }
  return out.join('-');
}
