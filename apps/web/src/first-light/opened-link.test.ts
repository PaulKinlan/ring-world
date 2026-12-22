import { parseAddress } from '@arcward/address';
import type { WorldAddress } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { openedLink } from './opened-link.ts';

const opened = (path: string): Window =>
  ({
    performance: { getEntriesByType: () => [{ name: `https://arcward.app${path}` }] },
  }) as unknown as Window;
const PLACE = '/r/amber-hollow/san-be/35.846,-0.522?t=0.38&look=0,8.2';
const written = parseAddress(PLACE) as WorldAddress;
const NOTHING = { time: false, place: false, look: false };

describe('openedLink', () => {
  it('ignores the place the game has written since the page opened', () => {
    expect(openedLink(opened('/'), written)).toEqual(NOTHING);
    expect(openedLink(opened('/r/amber-hollow?class=small'), written)).toEqual(NOTHING);
  });

  it('sees a time, a place and a gaze in the link', () => {
    expect(openedLink(opened(PLACE), undefined)).toEqual({ time: true, place: true, look: true });
    expect(openedLink(opened('/r/amber-hollow?t=0.5'), undefined)).toEqual({
      ...NOTHING,
      time: true,
    });
  });

  it('falls back to the address on a page that is not a ring link', () => {
    expect(openedLink(opened('/__vitest__/'), written).place).toBe(true);
    expect(openedLink(undefined, written).place).toBe(true);
    expect(openedLink(undefined, undefined)).toEqual(NOTHING);
  });
});
