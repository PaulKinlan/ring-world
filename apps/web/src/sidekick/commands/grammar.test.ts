import { expect, it } from 'vitest';
import { parseSidekickCommand } from './grammar.ts';

it.each(['follow', 'stay', 'come back', 'stop', 'flatten here', 'dig down', 'undo that'])(
  'accepts the entire phrase %s with speech casing and whitespace',
  (phrase) => {
    expect(parseSidekickCommand(`  ${phrase.toUpperCase().replace(' ', '  \t')} `)).toBe(phrase);
  },
);

it.each([
  '',
  '  ',
  'go',
  'come',
  'back',
  'stopping',
  'don’t stop',
  '"follow"',
  'dig down 50',
  'stay and follow',
  'flatten here\nstop',
  'undo that please',
  'constructor',
  '__proto__',
])('does not act on %j', (text) => expect(parseSidekickCommand(text)).toBeNull());
