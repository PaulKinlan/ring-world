import { describe, expect, it } from 'vitest';
import type { StartView } from '../integration/start-view-search.ts';
import { pickNextOverlookIndex } from './boot.ts';

function vista(s: number): StartView {
  return {
    pos: { ts0: 0, s, u: 0, h: 10 },
    look: [0, 0],
    horizonRad: 0.2,
  };
}

describe('pickNextOverlookIndex', () => {
  it('guards NaN and Infinity currentIndex values cleanly', () => {
    const vistas = [vista(0), vista(200), vista(400)];
    expect(pickNextOverlookIndex(vistas, null, Number.NaN, 10_000)).toBe(0);
    expect(pickNextOverlookIndex(vistas, null, Number.POSITIVE_INFINITY, 10_000)).toBe(0);
    expect(pickNextOverlookIndex(vistas, null, 0, 10_000)).toBe(1);
    expect(pickNextOverlookIndex(vistas, null, 2, 10_000)).toBe(0);
  });
});
