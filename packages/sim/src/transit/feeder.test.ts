import { absS, fromAbsS } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { heightAt, ringContext, stationById } from '@arcward/worldgen';
import { expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import { createFeederAuthority, feederProgress, type FeederStop } from './feeder.ts';

function fixture(generator: 'alpine-fjord-v1' | 'cloud-forest-v1' = 'alpine-fjord-v1') {
  const spec = ringSpecFromName(
    'umber-reach',
    { ringClass: 'orbital', generator },
    { classAtmosphere: true },
  ).spec;
  const ctx = ringContext(spec);
  const hub = stationById(ctx, 'st:290:0');
  if (!hub) throw new Error('Missing hub');
  const world = createWorld(['transit']);
  setRing(world, spec, hub.surfacePos, [0, 0]);
  const pad = (offset: number) => {
    const p = fromAbsS(absS(hub.surfacePos) + offset, spec.circumferenceM, hub.surfacePos.u - 12);
    p.h = heightAt(ctx, p.ts0, p.s, p.u);
    return p;
  };
  const pads = { hub: pad(0), lookout: pad(96) };
  const blocked = new Set<FeederStop>();
  const exits: [string, FeederStop][] = [];
  const host = {
    clear: (stop: FeederStop) => !blocked.has(stop),
    land: (id: string, stop: FeederStop) => {
      exits.push([id, stop]);
      return true;
    },
  };
  const service = createFeederAuthority(world, hub.id, pads, host);
  if (!service) throw new Error('Unsupported service');
  const at = (s: number) => {
    world.clock.timeS = s;
    return service.snapshot();
  };
  return { world, pads, host, blocked, exits, service, at, hub };
}

it('requires local, distinct pads at a generated accessible surface hub', () => {
  const { world, pads, host, hub } = fixture();
  expect(createFeederAuthority(world, 'st:291:0', pads, host)).toBeNull();
  for (const lookout of [pads.hub, { ...pads.lookout, h: NaN }, { ...pads.lookout, u: 9000000 }]) {
    expect(createFeederAuthority(world, hub.id, { ...pads, lookout }, host)).toBeNull();
  }
});

for (const generator of ['alpine-fjord-v1', 'cloud-forest-v1'] as const) {
  it(`${generator}: shares one cabin, rejects stale/distant requests, reconstructs mid-leg and returns`, () => {
    const { service, pads, at, blocked, exits } = fixture(generator);
    expect(at(9).boarding).toBe(false);
    const view = at(20);
    expect(view.craft).toBe(generator === 'alpine-fjord-v1' ? 'sky-gondola' : 'solar-dirigible');
    expect(view.boarding).toBe(true);
    const board = (id: string) => service.board(id, view.trip, pads.hub);
    blocked.add('lookout');
    expect(board('a')).toBe(false);
    blocked.clear();
    expect(service.board('a', view.trip, pads.lookout)).toBe(false);
    expect(board('a')).toBe(true);
    expect(board('a')).toBe(false);
    expect(board('b')).toBe(true);
    expect(board('c')).toBe(false);
    expect(service.cancel('a')).toBe(true);
    expect(board('c')).toBe(true);
    const mid = (view.departS + view.arriveS) / 2;
    const late = JSON.parse(JSON.stringify(at(mid)));
    expect(late.seats).toEqual(['c', 'b']);
    expect(feederProgress(late, mid)).toBeCloseTo(0.5);
    expect(service.cancel('b')).toBe(false);
    expect(at(view.arriveS).seats).toEqual([null, null]);
    expect(exits).toEqual([
      ['a', 'hub'],
      ['c', 'lookout'],
      ['b', 'lookout'],
    ]);
    const back = at(view.arriveS + 7);
    expect(service.board('b', back.trip, pads.lookout)).toBe(true);
    at(back.arriveS + 7);
    expect(exits.at(-1)).toEqual(['b', 'hub']);
    expect(board('a')).toBe(false);
    expect(late.seats).toEqual(['c', 'b']);
  });
}

it('holds when no safe exit exists, retries at origin even after skipped ticks and closes on ring change', () => {
  const { world, pads, at, service, blocked, exits, hub } = fixture();
  const view = at(20);
  expect(service.board('a', view.trip, pads.hub)).toBe(true);
  blocked.add('hub');
  blocked.add('lookout');
  expect(at(200).seats[0]).toBe('a');
  expect(exits).toEqual([]);
  blocked.delete('hub');
  expect(at(201).seats[0]).toBeNull();
  expect(exits).toEqual([['a', 'hub']]);
  setRing(world, ringSpecFromName('other').spec, hub.surfacePos, [0, 0]);
  expect(service.snapshot().boarding).toBe(false);
  expect(service.board('a', view.trip, pads.hub)).toBe(false);
});
