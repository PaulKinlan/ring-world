import { expect, it } from 'vitest';
import { completion } from './provider.ts';

it('keeps at least one cacheable block entirely inside the shared system message', () => {
  const warm = JSON.parse(completion(null).body);
  const prefix: string = warm.messages[0].content;
  expect(warm.messages[0].role).toBe('system');
  // o200k_base pre-tokenization for this ASCII prefix (letters, contractions,
  // numbers, punctuation, and whitespace). BPE merges cannot cross these
  // boundaries, so this proves a lower bound without shipping the vocabulary.
  expect(prefix).not.toMatch(/[^\x20-\x7e\n]/);
  const pieces = prefix.match(
    /[^\r\na-zA-Z0-9]?[A-Z]*[a-z]+(?:'[sStTmMdD]|'[rR][eE]|'[vV][eE]|'[lL][lL])?|[^\r\na-zA-Z0-9]?[A-Z]+[a-z]*(?:'[sStTmMdD]|'[rR][eE]|'[vV][eE]|'[lL][lL])?|[0-9]{1,3}| ?[^\sa-zA-Z0-9]+[\r\n/]*|\s*[\r\n]+|\s+(?!\S)|\s+/g,
  );
  expect(pieces?.join('')).toBe(prefix);
  expect(pieces?.length).toBeGreaterThanOrEqual(1024);
});
