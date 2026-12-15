import { describe, expect, it } from 'vitest';
import {
  applyBenchDefaultOptOuts,
  applyBenchShotCleanView,
  BENCH_DEFAULT_OPT_OUT_FLAGS,
  BENCH_SHOT_CLEAN_CLASS,
} from './shot-clean-view.ts';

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

describe('applyBenchDefaultOptOuts (#4969)', () => {
  const baseLoc = { pathname: '/r/great', search: '?t=0.5&q=high', hash: '' };

  it('opts out of async arrival flags in ?bench= runs without touching non-flag params', () => {
    expect(BENCH_DEFAULT_OPT_OUT_FLAGS).toEqual([
      'app-sector-link-landing',
      'first-light',
      'horizon-cues',
    ]);
    const out = applyBenchDefaultOptOuts(baseLoc, { bench: true });
    expect(out.pathname).toBe('/r/great');
    expect(out.hash).toBe('');
    const q = new URLSearchParams(out.search);
    expect(q.get('t')).toBe('0.5');
    expect(q.get('q')).toBe('high');
    expect(q.get('flags')?.split(',')).toEqual([
      'no-app-sector-link-landing',
      'no-first-light',
      'no-horizon-cues',
    ]);
  });

  it('opts out of arrival flags and onboarding overlay in ?benchShot=1 captures', () => {
    const out = applyBenchDefaultOptOuts(baseLoc, { shotOnly: true });
    const q = new URLSearchParams(out.search);
    expect(q.get('flags')?.split(',')).toEqual([
      'no-app-sector-link-landing',
      'no-first-light',
      'no-horizon-cues',
      'no-ui-onboarding-and-privacy',
    ]);
  });

  it('preserves explicit caller opt-ins and existing opt-outs without duplicating', () => {
    const loc = {
      pathname: '/r/great',
      search:
        '?flags=app-sector-link-landing,-first-light,horizon-cues,no-ui-onboarding-and-privacy',
      hash: '',
    };
    const out = applyBenchDefaultOptOuts(loc, { bench: true, shotOnly: true });
    expect(out).toBe(loc);

    const once = applyBenchDefaultOptOuts(baseLoc, { bench: true });
    const twice = applyBenchDefaultOptOuts(once, { bench: true });
    expect(twice).toBe(once);
  });

  it('returns the original location when neither bench nor shotOnly is active', () => {
    expect(applyBenchDefaultOptOuts(baseLoc, {})).toBe(baseLoc);
  });
});
