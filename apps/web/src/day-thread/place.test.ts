import { parseAddress } from '@arcward/address';
import { lightAt } from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { buildRing, placeFromAddress, timeForT } from '../world.ts';
import { distanceM, FIRE_AHEAD_M, homePath, pointAlong } from './place.ts';

const address = {
  ring: 'amber-hollow',
  overrides: { ringClass: 'small' as const },
  flags: ['fly'],
};
const { spec } = buildRing(address.ring, address.overrides);
const pos = { ts0: 10, s: 60, u: 100, h: 30 };
const app = (look: [number, number], ringRealTime = false) => ({
  spec,
  address,
  flags: [],
  ringRealTime,
  readCurrentView: () => ({ pos, look, timeS: 0, mode: 'walk' as const }),
});

describe('the way home', () => {
  it('stands the player before the fire, facing it, as dusk ends', () => {
    for (const yaw of [0, 1, 2.5, -2]) {
      const fire = pointAlong(pos, yaw, FIRE_AHEAD_M, spec);
      const path = homePath(
        app([yaw, 0.6]),
        { kind: 'fire', pos: fire },
        '?terrainVersion=2&flags=fly',
      );
      expect(path).toMatch(/^\/r\/amber-hollow\/.*&terrainVersion=2$/);
      expect(path).not.toContain('flags');
      const a = parseAddress(path ?? '');
      if ('error' in a) throw new Error(a.error);
      const home = placeFromAddress(spec, a);
      if (!home) throw new Error('no place');
      expect(distanceM(home.pos, fire, spec)).toBeLessThan(FIRE_AHEAD_M + 1);
      expect(distanceM(home.pos, fire, spec)).toBeGreaterThan(FIRE_AHEAD_M - 1);
      const ahead = pointAlong(home.pos, home.look[0], FIRE_AHEAD_M, spec);
      expect(distanceM(ahead, fire, spec)).toBeLessThan(1.5);
      const absS = home.pos.ts0 * 64 + home.pos.s;
      const light = lightAt(spec, absS, home.pos.u, timeForT(spec, home.pos, a.t ?? 0, []));
      expect(light.skyLight).toBeLessThan(0.45);
    }
  });

  it('steps back from a fire lit underfoot', () => {
    const path = homePath(app([0, 0]), { kind: 'fire', pos }, '');
    const a = parseAddress(path ?? '');
    if ('error' in a) throw new Error(a.error);
    const home = placeFromAddress(spec, a);
    expect(home && distanceM(home.pos, pos, spec)).toBeGreaterThan(FIRE_AHEAD_M - 1);
  });

  it('carries no time when the ring keeps real time', () => {
    const path = homePath(app([0, 0], true), { kind: 'grove', pos }, '');
    expect(path).not.toMatch(/[?&]t=/);
  });

  it('refuses a kept parameter that is not a plain word', () => {
    const path = homePath(app([0, 0]), { kind: 'grove', pos }, '?cylinder=%22%3E&terrainVersion=1');
    expect(path).not.toContain('cylinder');
    expect(path).toContain('terrainVersion=1');
  });
});
