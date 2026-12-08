import { describe, expect, it } from 'vitest';
import { parseFlags } from './flags.ts';
import { isMessage, type SimToMain } from './messages.ts';

describe('messages', () => {
  it('recognises current-version messages only', () => {
    const m: SimToMain = { v: 1, type: 'survey', kind: 'arch', distanceM: 1.5e11 };
    expect(isMessage(m)).toBe(true);
    expect(isMessage({ v: 2, type: 'survey' })).toBe(false);
    expect(isMessage({ type: 'survey' })).toBe(false);
    expect(isMessage(null)).toBe(false);
  });
});

describe('flags', () => {
  it('parses ?flags= into a set, ignoring junk', () => {
    expect([...parseFlags('?flags=fly,Debug-Grid,,bad flag!&x=1')]).toEqual(['fly', 'debug-grid']);
    expect(parseFlags('').size).toBe(0);
  });
});
