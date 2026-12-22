import { afterEach, describe, expect, it } from 'vitest';
import { GPU_HELP_PAGE } from '../gpu-help/classify.ts';
import { COMPAT_LEVEL_EVENT } from './level.ts';
import {
  COMPAT_LEVEL_HELP_PAGE,
  COMPAT_LEVEL_NOTE_ID,
  COMPAT_LEVEL_NOTE_TEXT,
  startCompatLevelNote,
} from './level-note.ts';

afterEach(() => document.getElementById(COMPAT_LEVEL_NOTE_ID)?.remove());

describe('compat level note (#7360)', () => {
  it('links to the same help page as the help panel', () => {
    expect(COMPAT_LEVEL_HELP_PAGE).toBe(GPU_HELP_PAGE);
  });

  it('after the first frame: one event and a closable note with the help link', async () => {
    const events: [string, unknown][] = [];
    const stop = startCompatLevelNote({
      obs: { event: (n, d) => events.push([n, d]) },
      drawn: Promise.resolve(1234.4),
    });
    expect(document.getElementById(COMPAT_LEVEL_NOTE_ID)).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual([[COMPAT_LEVEL_EVENT, { ms: 1234 }]]);
    const note = document.getElementById(COMPAT_LEVEL_NOTE_ID);
    expect(note?.textContent).toContain(COMPAT_LEVEL_NOTE_TEXT);
    expect(note?.querySelector('a')?.getAttribute('href')).toBe(GPU_HELP_PAGE);
    note?.querySelector('button')?.click();
    expect(document.getElementById(COMPAT_LEVEL_NOTE_ID)).toBeNull();
    stop();
  });

  it('stopped before the first frame: nothing shown or recorded', async () => {
    const events: unknown[] = [];
    const stop = startCompatLevelNote({
      obs: { event: (n) => events.push(n) },
      drawn: Promise.resolve(10),
    });
    stop();
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual([]);
    expect(document.getElementById(COMPAT_LEVEL_NOTE_ID)).toBeNull();
  });
});
