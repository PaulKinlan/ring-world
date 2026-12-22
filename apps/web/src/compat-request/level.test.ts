import { describe, expect, it } from 'vitest';
import {
  browserCompatLevelOffer,
  COMPAT_LEVEL_OFFER_FLAG,
  COMPAT_LEVEL_RENDER_FLAG,
  type CompatLevelOffer,
  compatLevelState,
  compatLevelUrl,
} from './level.ts';
import type { CompatProbeResult } from './probe.ts';
import {
  COMPAT_LEVEL_FAILED_TEXT,
  COMPAT_NOTE_TEXT,
  COMPAT_ONLY_METRIC,
  type CompatDoc,
  watchCompat,
} from './watch.ts';

const COMPAT_ONLY: CompatProbeResult = {
  found: true,
  compatOnly: true,
  core: false,
  info: { vendor: 'acme', architecture: 'gles' },
  limits: { maxStorageBuffersInVertexStage: 0 },
};
const CORE: CompatProbeResult = {
  found: true,
  compatOnly: false,
  core: true,
  info: { vendor: 'acme', architecture: 'vulkan' },
  limits: {},
};

function run(result: CompatProbeResult, level: { offer: boolean; already: boolean } | undefined) {
  const notes: string[] = [];
  const counts: string[] = [];
  let restarts = 0;
  let fatal: ((m: { reason: string }) => void) | undefined;
  const doc: CompatDoc = {
    panel: () => ({
      category: 'no-adapter',
      reason: 'no WebGPU adapter',
      hasNote: () => notes.length > 0,
      addNote: (text) => notes.push(text),
    }),
    observe: () => () => {},
  };
  const offer: CompatLevelOffer | undefined = level && {
    ...level,
    restart: () => {
      restarts++;
    },
  };
  watchCompat({
    obs: { count: (n) => counts.push(n), event: () => {} },
    render: {
      on: (_t, fn) => {
        fatal = fn;
        return () => {};
      },
    },
    doc,
    probe: async () => result,
    level: offer,
  });
  return {
    notes,
    counts,
    restarts: () => restarts,
    fatal: (reason: string) => fatal?.({ reason }),
    settle: async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    },
  };
}

describe('compat level offer (#7360)', () => {
  it('flag off: the panel says what it says today, no restart', async () => {
    const h = run(COMPAT_ONLY, { offer: false, already: false });
    await h.settle();
    expect(h.restarts()).toBe(0);
    expect(h.notes).toEqual([COMPAT_NOTE_TEXT]);
    expect(h.counts).toEqual([COMPAT_ONLY_METRIC]);
  });

  it('no level given at all behaves like the flag off', async () => {
    const h = run(COMPAT_ONLY, undefined);
    await h.settle();
    expect(h.restarts()).toBe(0);
    expect(h.notes).toEqual([COMPAT_NOTE_TEXT]);
  });

  it('flag on, compatibility-only adapter: restarts at the level, once, and adds no line', async () => {
    const h = run(COMPAT_ONLY, { offer: true, already: false });
    await h.settle();
    h.fatal('no WebGPU adapter');
    await h.settle();
    expect(h.restarts()).toBe(1);
    expect(h.notes).toEqual([]);
    expect(h.counts).toEqual([COMPAT_ONLY_METRIC]);
  });

  it('a core adapter never takes this path', async () => {
    const h = run(CORE, { offer: true, already: false });
    await h.settle();
    expect(h.restarts()).toBe(0);
    expect(h.notes).toEqual([]);
    expect(h.counts).toEqual([]);
  });

  it('already at the level and failed again: no second restart, an honest line', async () => {
    const h = run(COMPAT_ONLY, { offer: true, already: true });
    await h.settle();
    expect(h.restarts()).toBe(0);
    expect(h.notes).toEqual([COMPAT_LEVEL_FAILED_TEXT]);
  });
});

describe('compatLevelState / compatLevelUrl', () => {
  it('reads the offer and render flags from the address', () => {
    expect(compatLevelState('?flags=a,compat-level')).toEqual({ offer: true, already: false });
    expect(compatLevelState('?flags=compat-level,compat-level-render')).toEqual({
      offer: true,
      already: true,
    });
    expect(compatLevelState('?flags=compat-level-renderx')).toEqual({
      offer: false,
      already: false,
    });
    expect(compatLevelState('')).toEqual({ offer: false, already: false });
  });

  it('adds the render flag once and keeps the rest of the address', () => {
    const url = new URL(
      compatLevelUrl('https://arcward.app/r/amber-hollow?q=low&flags=a,compat-level#x'),
    );
    expect(url.pathname).toBe('/r/amber-hollow');
    expect(url.searchParams.get('q')).toBe('low');
    expect(url.hash).toBe('#x');
    expect(url.searchParams.getAll('flags')).toEqual([
      `a,${COMPAT_LEVEL_OFFER_FLAG},${COMPAT_LEVEL_RENDER_FLAG}`,
    ]);
    const again = compatLevelUrl(url.toString());
    expect(new URL(again).searchParams.get('flags')).toBe(
      `a,${COMPAT_LEVEL_OFFER_FLAG},${COMPAT_LEVEL_RENDER_FLAG}`,
    );
    expect(compatLevelState(new URL(again).search).already).toBe(true);
  });

  it('browserCompatLevelOffer replaces the page with the flagged address', () => {
    const replaced: string[] = [];
    const href = 'https://arcward.app/r/amber-hollow?flags=compat-level';
    const offer = browserCompatLevelOffer({
      href,
      search: '?flags=compat-level',
      replace: (u: string | URL) => replaced.push(String(u)),
    });
    expect(offer?.offer).toBe(true);
    expect(offer?.already).toBe(false);
    offer?.restart();
    expect(replaced).toEqual([compatLevelUrl(href)]);
    expect(browserCompatLevelOffer(undefined)).toBeUndefined();
  });
});
