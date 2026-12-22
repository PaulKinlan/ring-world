import { parseAddress } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { openedLink } from './opened-link.ts';

const at = (path: string) => parseAddress(path) as WorldAddress;
const PLACE = at('/r/amber-hollow/san-be/35.846,-0.522?t=0.38&look=0,8.2');

describe('openedLink', () => {
  it('ignores the place the game has written since the page opened', () => {
    const app = { openedAddress: at('/r/amber-hollow?class=small'), address: PLACE };
    expect(openedLink(app)).toEqual({ time: false, place: false, look: false });
  });

  it('sees a time, a place and a gaze in the link', () => {
    const all = { time: true, place: true, look: true };
    expect(openedLink({ openedAddress: PLACE, address: PLACE })).toEqual(all);
    expect(openedLink({ address: PLACE })).toEqual(all);
    expect(openedLink({ address: at('/r/amber-hollow?t=0.5') })).toEqual({
      time: true,
      place: false,
      look: false,
    });
  });
});
