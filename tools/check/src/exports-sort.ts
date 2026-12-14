const BIOME_PUNCT_ORDER = '/#=;&,@:. _-+!%$()[]~';
const BIOME_PUNCT_RANK = new Map<string, number>(
  [...BIOME_PUNCT_ORDER].map((ch, idx) => [ch, idx]),
);

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function charRank(ch: string): number {
  const punct = BIOME_PUNCT_RANK.get(ch);
  if (punct !== undefined) return punct;
  const code = ch.charCodeAt(0);
  if (isAsciiDigit(code)) return 100 + (code - 48);
  if (code >= 65 && code <= 90) return 200 + (code - 65) * 2;
  if (code >= 97 && code <= 122) return 200 + (code - 97) * 2 + 1;
  return 500 + code;
}

/**
 * Natural path comparator matching Biome's `assist/source/organizeImports` order:
 * `/` and punctuation sort before digits (numeric value, fewer leading zeros first)
 * and letters (case-insensitive with uppercase before lowercase), so `./survival/public.ts`
 * always precedes `./survival-camps/public.ts` (`#6044`).
 */
export function compareBiomeNatural(a: string, b: string): number {
  if (a === b) return 0;
  let ia = 0;
  let ib = 0;
  while (ia < a.length && ib < b.length) {
    const ca = a[ia] as string;
    const cb = b[ib] as string;
    if (isAsciiDigit(ca.charCodeAt(0)) && isAsciiDigit(cb.charCodeAt(0))) {
      let ea = ia + 1;
      while (ea < a.length && isAsciiDigit(a.charCodeAt(ea))) ea++;
      let eb = ib + 1;
      while (eb < b.length && isAsciiDigit(b.charCodeAt(eb))) eb++;

      const rawA = a.slice(ia, ea);
      const rawB = b.slice(ib, eb);
      const trimA = rawA.replace(/^0+/, '');
      const trimB = rawB.replace(/^0+/, '');
      if (trimA.length !== trimB.length) return trimA.length < trimB.length ? -1 : 1;
      if (trimA !== trimB) return trimA < trimB ? -1 : 1;
      if (rawA.length !== rawB.length) return rawA.length < rawB.length ? -1 : 1;
      ia = ea;
      ib = eb;
      continue;
    }

    const ra = charRank(ca);
    const rb = charRank(cb);
    if (ra !== rb) return ra < rb ? -1 : 1;
    ia++;
    ib++;
  }
  return a.length - ia - (b.length - ib);
}
