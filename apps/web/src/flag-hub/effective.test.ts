import { describe, expect, it } from 'vitest';
import { effectiveFlags, type FlagDefaults, isOptOutToken, linkTokensFor } from './effective.ts';

const BASE = ['render-hifi', 'render-water', 'audio-ambience', 'flag-hub'];
const defaults: FlagDefaults = {
  resolve(requested) {
    const hifiOff = requested.has('no-render-hifi');
    return BASE.filter(
      (f) =>
        !requested.has(`no-${f}`) && !requested.has(`-${f}`) && !(hifiOff && f === 'render-water'),
    );
  },
};

describe('effectiveFlags', () => {
  it('shows defaults as on for a bare link', () => {
    expect(effectiveFlags(new Set(), defaults)).toEqual([...BASE].sort());
  });

  it('adds what the link asks for and what the workers were given', () => {
    expect(effectiveFlags(new Set(['fauna']), defaults, ['digging', 'no-x'])).toEqual(
      [...BASE, 'fauna', 'digging'].sort(),
    );
  });

  it('honours no-<flag>, -<flag> and umbrellas, and never returns opt-out tokens', () => {
    const on = effectiveFlags(
      new Set(['no-audio-ambience', '-flag-hub', 'no-render-hifi', 'fauna', 'no-fauna']),
      defaults,
      ['audio-ambience'],
    );
    expect(on).toEqual([]);
    expect(on.some(isOptOutToken)).toBe(false);
  });
});

describe('linkTokensFor', () => {
  it('writes nothing for the defaults themselves', () => {
    expect(linkTokensFor(BASE, BASE, true)).toEqual([]);
  });

  it('names extras, and opts out of a default only on a toggle', () => {
    const desired = ['render-hifi', 'render-water', 'flag-hub', 'fauna'];
    expect(linkTokensFor(desired, BASE, true)).toEqual(['fauna', 'no-audio-ambience']);
    expect(linkTokensFor(desired, BASE, false)).toEqual(['fauna']);
  });

  it('a preset that lists only its own flags leaves every default on', () => {
    expect(linkTokensFor(['weather', 'fauna'], BASE, false)).toEqual(['fauna', 'weather']);
  });

  it('round-trips: the tokens it writes resolve back to what was asked for', () => {
    const desired = ['render-hifi', 'flag-hub', 'fauna'];
    const tokens = linkTokensFor(desired, BASE, true);
    expect(effectiveFlags(new Set(tokens), defaults)).toEqual([...desired].sort());
  });

  it('drops malformed and opt-out names from the request', () => {
    expect(linkTokensFor(['no-x', 'Bad Name', 'ok'], [], true)).toEqual(['ok']);
  });
});
