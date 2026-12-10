import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { decodeSector, featureName } from './index.ts';
import { splitSyllables } from './syllables.ts';

const CONTRACT_KINDS = ['peak', 'ridge', 'canyon', 'basin', 'vista', 'shore', 'waterfall'] as const;

const VALID_CASE_RE = /^(?:the )?[A-Z][a-z]+(?: [A-Z][a-z]+)*$/;

const KIND_TEMPLATES: Record<(typeof CONTRACT_KINDS)[number], readonly RegExp[]> = {
  peak: [/^Mount (.+)$/, /^(.+) Peak$/, /^the (.+) Horn$/, /^(.+) Spire$/],
  ridge: [/^(.+) Ridge$/, /^the (.+) Crest$/, /^(.+) Spine$/, /^the (.+) Heights$/],
  canyon: [/^(.+) Gorge$/, /^the (.+) Narrows$/, /^(.+) Rift$/, /^the (.+) Chasm$/],
  basin: [/^(.+) Basin$/, /^the (.+) Hollow$/, /^(.+) Vale$/, /^the (.+) Bowl$/],
  vista: [/^(.+) Overlook$/, /^(.+) Lookout$/, /^the (.+) Watch$/, /^(.+) Point$/],
  shore: [/^(.+) Shore$/, /^the (.+) Reach$/, /^(.+) Strand$/, /^the (.+) Coast$/],
  waterfall: [/^(.+) Falls$/, /^the (.+) Cascade$/, /^(.+) Drop$/, /^the (.+) Plunge$/],
};

function extractRoot(
  kind: (typeof CONTRACT_KINDS)[number],
  name: string,
): {
  formIndex: number;
  root: string;
} {
  const templates = KIND_TEMPLATES[kind];
  for (let i = 0; i < templates.length; i++) {
    const match = (templates[i] as RegExp).exec(name);
    if (match?.[1]) return { formIndex: i, root: match[1] };
  }
  throw new Error(`name ${JSON.stringify(name)} matched no template for kind ${kind}`);
}

function assertValidRoot(root: string, fullName: string): void {
  const words = root.split(' ');
  if (words.length !== 1 && words.length !== 2) {
    throw new Error(`expected 1 or 2 root words in ${JSON.stringify(fullName)}`);
  }
  for (const w of words) {
    if (splitSyllables(w.toLowerCase()) === null) {
      throw new Error(`root word ${JSON.stringify(w)} in ${JSON.stringify(fullName)} leaves table`);
    }
  }
  if (words.length === 2 && decodeSector(`${words[0]}-${words[1]}`) !== null) {
    throw new Error(`root pair in ${JSON.stringify(fullName)} decodes as a sector address`);
  }
  const bare = fullName.startsWith('the ') ? fullName.slice(4) : fullName;
  const fullParts = bare.split(' ');
  if (fullParts.length === 2 && decodeSector(`${fullParts[0]}-${fullParts[1]}`) !== null) {
    throw new Error(`rendered pair ${JSON.stringify(fullName)} decodes as a sector address`);
  }
}

const GOLDEN_50: readonly (readonly [string, number, string])[] = [
  ['peak', 0, 'Pazavon Peak'],
  ['ridge', 1, 'the Gosripe Heights'],
  ['canyon', 2, 'Vupir Selar Rift'],
  ['basin', 3, 'Bispe Gihes Basin'],
  ['vista', 4, 'Gorezo Overlook'],
  ['shore', 5, 'Bifovar Strand'],
  ['waterfall', 6, 'Hilelpor Drop'],
  ['peak', 7, 'the Pepokus Horn'],
  ['ridge', 8, 'the Termafal Crest'],
  ['canyon', 9, 'Bersil Zutu Gorge'],
  ['basin', 10, 'Sofarru Vale'],
  ['vista', 11, 'Sovul Nobos Overlook'],
  ['shore', 12, 'Noshinper Strand'],
  ['waterfall', 13, 'the Limuzi Plunge'],
  ['peak', 14, 'Mount Logartu'],
  ['ridge', 15, 'the Bekivil Heights'],
  ['canyon', 16, 'Labin Senfal Rift'],
  ['basin', 17, 'Gatuzil Basin'],
  ['vista', 18, 'Nehuba Lookout'],
  ['shore', 19, 'the Harir Bilzil Coast'],
  ['waterfall', 20, 'the Bipohes Plunge'],
  ['peak', 21, 'Mount Ziles Lafi'],
  ['ridge', 22, 'Fodaban Ridge'],
  ['canyon', 23, 'the Zipor Zoker Narrows'],
  ['basin', 24, 'the Sirza Hone Bowl'],
  ['vista', 25, 'the Tofovar Watch'],
  ['shore', 26, 'Sungumur Strand'],
  ['waterfall', 27, 'Gibu Nunbi Drop'],
  ['peak', 28, 'the Zunefus Horn'],
  ['ridge', 29, 'Rinbulpor Ridge'],
  ['canyon', 30, 'Pikifus Gorge'],
  ['basin', 31, 'Hizun Basin'],
  ['vista', 32, 'Fitulan Overlook'],
  ['shore', 33, 'Voman Lales Strand'],
  ['waterfall', 34, 'the Tebona Cascade'],
  ['peak', 35, 'Banupos Spire'],
  ['ridge', 36, 'the Losve Kozir Heights'],
  ['canyon', 37, 'Sevistir Rift'],
  ['basin', 38, 'the Lutirle Hollow'],
  ['vista', 39, 'Bilbel Point'],
  ['shore', 40, 'Nenluse Shore'],
  ['waterfall', 41, 'Fudusa Falls'],
  ['peak', 42, 'Penna Fasdu Spire'],
  ['ridge', 43, 'the Pisanvo Heights'],
  ['canyon', 44, 'the Talde Mantes Narrows'],
  ['unknown', 45, 'Rizallo'],
  ['unknown', 46, 'Kotul Tekul'],
  ['unknown', 47, 'Zinlil Tunbar'],
  ['unknown', 48, 'Teleze'],
  ['unknown', 49, 'Benzuskun'],
];

describe('featureName', () => {
  it('is pure and deterministic across integers, negative values, floats and edge seeds', () => {
    const seeds = [0, 1, -1, 42, -999_999, 2 ** 32 + 7, Number.MAX_SAFE_INTEGER, 0.25, 0.75];
    for (const kind of [...CONTRACT_KINDS, 'unknown']) {
      for (const seed of seeds) {
        expect(featureName(kind, seed)).toBe(featureName(kind, seed));
      }
    }
    expect(featureName('peak', -0)).toBe(featureName('peak', 0));
    expect(featureName('peak', Number.NaN)).toBe(featureName('peak', 0));
    expect(featureName('peak', undefined as unknown as number)).toBe(featureName('peak', 0));
    expect(featureName('peak', null as unknown as number)).toBe(featureName('peak', 0));
    expect(featureName('peak', 'bad' as unknown as number)).toBe(featureName('peak', 0));
    expect(featureName('peak', Number.POSITIVE_INFINITY)).toBe(
      featureName('peak', Number.POSITIVE_INFINITY),
    );
    expect(featureName('peak', Number.NEGATIVE_INFINITY)).toBe(
      featureName('peak', Number.NEGATIVE_INFINITY),
    );
    expect(featureName('peak', 0.25)).not.toBe(featureName('peak', 0.75));
  });

  it('gives every kind in contract-explore at least three distinct forms', () => {
    for (const kind of CONTRACT_KINDS) {
      const forms = new Set<number>();
      for (let seed = 0; seed < 200; seed++) {
        const name = featureName(kind, seed);
        forms.add(extractRoot(kind, name).formIndex);
      }
      expect(forms.size, kind).toBeGreaterThanOrEqual(3);
    }
  });

  it('returns bare generated words for unknown and Object.prototype property names', () => {
    for (const kind of ['', 'unknown', 'monolith', 'toString', 'constructor', '__proto__']) {
      for (let seed = 0; seed < 25; seed++) {
        const name = featureName(kind, seed);
        expect(name).toMatch(/^[A-Z][a-z]+(?: [A-Z][a-z]+)?$/);
        assertValidRoot(name, name);
      }
    }
  });

  it('stays non-empty, <= 28 chars, properly cased, non-sector and < 2% repeated over 100,000 seeds', () => {
    const count = 100_000;
    const seenMixed = new Set<string>();
    const seenBasin = new Set<string>();
    const seenUnknown = new Set<string>();
    for (let seed = 0; seed < count; seed++) {
      const kind = CONTRACT_KINDS[seed % CONTRACT_KINDS.length] as (typeof CONTRACT_KINDS)[number];
      const name = featureName(kind, seed);
      if (name.length === 0 || name.length > 28) {
        throw new Error(`bad length (${name.length}): ${JSON.stringify(name)}`);
      }
      if (!VALID_CASE_RE.test(name)) {
        throw new Error(`bad casing: ${JSON.stringify(name)}`);
      }
      const { root } = extractRoot(kind, name);
      assertValidRoot(root, name);
      seenMixed.add(name);

      // Exercise 'basin' directly too since 'basin' and 'vale' are valid sector syllable words.
      const basinName = featureName('basin', seed);
      if (basinName.length === 0 || basinName.length > 28 || !VALID_CASE_RE.test(basinName)) {
        throw new Error(`invalid basin name: ${JSON.stringify(basinName)}`);
      }
      assertValidRoot(extractRoot('basin', basinName).root, basinName);
      seenBasin.add(basinName);

      const bare = featureName('unknown', seed);
      if (bare.length === 0 || bare.length > 28 || !VALID_CASE_RE.test(bare)) {
        throw new Error(`invalid unknown name: ${JSON.stringify(bare)}`);
      }
      assertValidRoot(bare, bare);
      seenUnknown.add(bare);
    }
    expect((count - seenMixed.size) / count).toBeLessThan(0.02);
    expect((count - seenBasin.size) / count).toBeLessThan(0.02);
    expect((count - seenUnknown.size) / count).toBeLessThan(0.02);
  }, 60_000);

  it('matches the committed golden list of 50 names', () => {
    expect(GOLDEN_50).toHaveLength(50);
    const actual = GOLDEN_50.map(([kind, seed]) => [kind, seed, featureName(kind, seed)]);
    expect(actual).toEqual(GOLDEN_50);
  });

  it('generates 1,000 names within ten times the 5 ms budget', async () => {
    const budgetMs = 5;
    let totalLen = 0;
    const m = await measureBudget(() => {
      let len = 0;
      for (let i = 0; i < 1000; i++) {
        const kind = CONTRACT_KINDS[i % CONTRACT_KINDS.length] as (typeof CONTRACT_KINDS)[number];
        len += featureName(kind, i).length;
      }
      totalLen = len;
    });
    console.log(
      `featureName 1,000 names: ${m.ms.toFixed(2)} ms raw, ${m.normalisedMs.toFixed(2)} ms norm (factor ${m.runnerFactor.toFixed(2)}x, budget ${budgetMs} ms)`,
    );
    expect(totalLen).toBeGreaterThan(0);
    // Real budget is 5 ms; CI wall-clock test fails only at 10x per AGENTS.md rule 9.
    expect(m.normalisedMs).toBeLessThan(budgetMs * 10);
  });
});
