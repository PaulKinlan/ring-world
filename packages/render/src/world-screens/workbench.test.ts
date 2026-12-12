import { describe, expect, it } from 'vitest';
import { worldScreenCullDistanceM } from './screens.ts';
import { parseWorldScreensWorkbenchQuery, workbenchScreenSpecs } from './workbench.ts';

describe('world-screens workbench', () => {
  it('parses the query with safe defaults', () => {
    expect(parseWorldScreensWorkbenchQuery('')).toEqual({
      screens: 3,
      move: true,
      quality: 'low',
      timeFrac: 0.4,
      clock: true,
    });
    expect(parseWorldScreensWorkbenchQuery('?screens=4&move=0&quality=high&t=0.8&clock=0')).toEqual(
      {
        screens: 4,
        move: false,
        quality: 'high',
        timeFrac: 0.8,
        clock: false,
      },
    );
    expect(parseWorldScreensWorkbenchQuery('?t=nope').timeFrac).toBe(0.4);
  });

  it('places three screens at different distances in range, and a fourth past its cull distance', () => {
    const three = workbenchScreenSpecs(3);
    expect(three.map((s) => s.id)).toEqual(['atlas', 'board', 'sign']);
    const dists = three.map((s) => Math.hypot(s.s, s.u));
    expect(dists[0]).toBeLessThan(1);
    expect(dists[1]).toBeGreaterThan(10);
    expect(dists[2]).toBeGreaterThan(50);
    for (const s of three) {
      expect(Math.hypot(s.s, s.u)).toBeLessThan(worldScreenCullDistanceM(Math.max(...s.sizeM)));
    }
    const distant = workbenchScreenSpecs(4)[3];
    expect(distant?.id).toBe('distant');
    if (distant) {
      expect(Math.hypot(distant.s, distant.u)).toBeGreaterThan(
        worldScreenCullDistanceM(Math.max(...distant.sizeM)),
      );
    }
  });
});
