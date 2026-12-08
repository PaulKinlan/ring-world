import { numberToWord, SYLLABLE_COUNT } from './syllables.ts';

/**
 * Ring names are typed, retyped and spoken, so they are normalised: lowercase, accents
 * removed, spaces, underscores and hyphens become one '-', other punctuation is dropped.
 * Letters and digits of any script are kept. Returns '' when nothing is left.
 */
export function normaliseRingName(input: string): string {
  return (
    input
      .normalize('NFKD')
      // Accents come off Latin letters only: in other scripts marks change the letter (ガ, not カ).
      .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[\s_-]+/gu, '-')
      // Marks still here belong to other scripts and change the letter (कि is not क): keep them.
      .replace(/[^\p{L}\p{M}\p{N}-]/gu, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
  );
}

/** A random pronounceable name of two or three words, each two or three syllables, for "New world". */
export function randomRingName(rand: () => number): string {
  const words = rand() < 0.7 ? 2 : 3;
  const out: string[] = [];
  for (let w = 0; w < words; w++) {
    const syllables = rand() < 0.75 ? 2 : 3;
    // Words of exactly `syllables` syllables start at the sum of the shorter blocks.
    let first = 0;
    let p = 1;
    for (let k = 1; k < syllables; k++) {
      p *= SYLLABLE_COUNT;
      first += p;
    }
    const count = p * SYLLABLE_COUNT;
    out.push(numberToWord(first + Math.floor(rand() * count)));
  }
  return out.join('-');
}
