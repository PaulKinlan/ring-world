import { describe, expect, it } from 'vitest';
import { applyBenchShotCleanView, BENCH_SHOT_CLEAN_CLASS } from './shot-clean-view.ts';

function makeClassList() {
  const set = new Set<string>();
  return {
    set,
    classList: {
      add: (...tokens: string[]) => {
        for (const t of tokens) set.add(t);
      },
    },
  };
}

describe('bench shot Clean View (#4739)', () => {
  it('adds aw-clean to <html> and <body> so every HUD pill and panel hides in reference views', () => {
    const html = makeClassList();
    const body = makeClassList();
    expect(BENCH_SHOT_CLEAN_CLASS).toBe('aw-clean');
    expect(applyBenchShotCleanView({ documentElement: { classList: html.classList }, body })).toBe(
      true,
    );
    expect([...html.set]).toEqual(['aw-clean']);
    expect([...body.set]).toEqual(['aw-clean']);
  });

  it('is safe on missing, minimal, or throwing documents', () => {
    expect(applyBenchShotCleanView(null)).toBe(false);
    expect(applyBenchShotCleanView(undefined)).toBe(false);
    expect(applyBenchShotCleanView({})).toBe(false);
    expect(applyBenchShotCleanView({ documentElement: null, body: null })).toBe(false);

    // Body not parsed yet: <html> still gets Clean View.
    const html = makeClassList();
    expect(applyBenchShotCleanView({ documentElement: html, body: null })).toBe(true);
    expect(html.set.has('aw-clean')).toBe(true);

    const throwing = {
      add: () => {
        throw new Error('detached');
      },
    };
    const body = makeClassList();
    expect(applyBenchShotCleanView({ documentElement: { classList: throwing }, body })).toBe(true);
    expect(body.set.has('aw-clean')).toBe(true);
  });
});
