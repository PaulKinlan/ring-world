// Fixed inputs for the golden fingerprints. The same cases run in Node and in Chromium and
// must give golden/ringspec.json in both. A change to that file changes generated worlds:
// the pull request must say why (plan section 3).
import type { RingOverrides } from '@arcward/core';
import { ringKey, ringSpecFromName } from './index.ts';
import { specFingerprint } from './key.ts';

const FIXED = [
  'amber-hollow',
  'pauls-first-ring',
  '42',
  'a',
  'tavu-mirel',
  'glass-meridian',
  'the-long-noon',
  'ü-ring',
  '環の世界',
  'ember-breach',
];

/** 50 names: ten fixed, forty numbered. */
export const GOLDEN_NAMES: readonly string[] = [
  ...FIXED,
  ...Array.from({ length: 40 }, (_, i) => `golden-${i}`),
];

/** Override cases, by label. Class ids here are only data passed in, never branched on. */
export const GOLDEN_OVERRIDES: Readonly<Record<string, RingOverrides>> = {
  'squares-on-small': { ringClass: 'small', light: 'squares' },
  'unknown-class': { ringClass: 'no-such-class', starClass: 'no-such-star' },
  'radius-only': { radiusM: 5.0e6 },
  'great-orange-30h': { ringClass: 'great', starClass: 'orange', dayLengthS: 108000 },
  'out-of-range': { gravityG: 9, widthM: -1, oceanFraction: 2, dayLengthS: 1 },
};

export function goldenCases() {
  const names: Record<string, { key: string; fingerprint: string }> = {};
  for (const n of GOLDEN_NAMES) {
    const { spec } = ringSpecFromName(n);
    names[n] = { key: ringKey(spec), fingerprint: specFingerprint(spec) };
  }
  const overrides: Record<string, { key: string; corrected: RingOverrides }> = {};
  for (const [label, o] of Object.entries(GOLDEN_OVERRIDES)) {
    const { spec, corrected } = ringSpecFromName('amber-hollow', o);
    overrides[label] = { key: ringKey(spec), corrected };
  }
  return { names, overrides };
}
