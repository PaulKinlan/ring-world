import { absS, fromAbsS } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { ensureGeneratorForSpec, heightAt, ringContext, stationById } from '@arcward/worldgen';
import { expect, it } from 'vitest';
import type { RingClock } from '../clock/clock.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createFeederAuthority, type FeederStop, feederProgress } from './feeder.ts';
import {
  advanceTransitRelay,
  createTransitTimetableSample,
  sampleCorridorTimetableInto,
} from './relay.ts';

async function fixture(generator: 'alpine-fjord-v1' | 'cloud-forest-v1' = 'alpine-fjord-v1') {
  // Match the two surveyed air terminals, not Umber Reach's fallback FOM (#7179).
  const alpine = generator === 'alpine-fjord-v1';
  const spec = ringSpecFromName(
    alpine ? 'mountain-371' : 'umber-reach',
    { ringClass: 'orbital', generator },
    { classAtmosphere: true },
  ).spec;
  await ensureGeneratorForSpec(spec);
  const ctx = ringContext(spec);
  const hub = stationById(ctx, alpine ? 'st:286:0' : 'st:47:0');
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
  const recovered: string[] = [];
  const host = {
    claim: (id: string) => id !== 'busy',
    recover: (id: string) => recovered.push(id),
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
  const clock = createTransitTimetableSample();
  sampleCorridorTimetableInto(world, hub, 'tube', clock);
  const boardS = clock.nextDepartureEtaS + clock.headwayS - 2;
  return { world, pads, host, blocked, exits, service, at, hub, recovered, boardS };
}

it('requires local, distinct pads at a generated accessible surface hub', async () => {
  const { world, pads, host, hub } = await fixture();
  expect(createFeederAuthority(world, 'st:291:0', pads, host)).toBeNull();
  for (const lookout of [pads.hub, { ...pads.lookout, h: NaN }, { ...pads.lookout, u: 9000000 }]) {
    expect(createFeederAuthority(world, hub.id, { ...pads, lookout }, host)).toBeNull();
  }
});

for (const generator of ['alpine-fjord-v1', 'cloud-forest-v1'] as const) {
  it(`${generator}: shares one cabin, rejects stale/distant requests, reconstructs mid-leg and returns`, async () => {
    const { service, pads, at, blocked, exits, boardS } = await fixture(generator);
    expect(at(boardS - 10).boarding).toBe(false);
    const view = at(boardS);
    expect(view.craft).toBe(generator === 'alpine-fjord-v1' ? 'sky-gondola' : 'solar-dirigible');
    expect(view.boarding).toBe(true);
    const board = (id: string) => service.board(id, view.trip, pads.hub);
    blocked.add('lookout');
    expect(board('a')).toBe(false);
    blocked.clear();
    expect(board('busy')).toBe(false);
    expect(service.board('a', view.trip, pads.lookout)).toBe(false);
    expect(service.board('a', view.trip, { ...pads.hub, h: NaN })).toBe(false);
    expect(board('a')).toBe(true);
    expect(board('a')).toBe(false);
    expect(board('b')).toBe(true);
    expect(board('c')).toBe(false);
    expect(service.cancel('a', view.trip)).toBe(true);
    expect(board('c')).toBe(true);
    const mid = (view.departS + view.arriveS) / 2;
    const late = JSON.parse(JSON.stringify(at(mid)));
    expect(late.sequence).toBeGreaterThan(view.sequence);
    expect(late.seats).toEqual(['c', 'b']);
    expect(feederProgress(late, mid)).toBeCloseTo(0.5);
    expect(service.cancel('b', view.trip)).toBe(false);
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

it('holds when no safe exit exists and retries at origin even after skipped ticks', async () => {
  const { pads, at, service, blocked, exits, boardS } = await fixture();
  const view = at(boardS);
  expect(service.board('a', view.trip, pads.hub)).toBe(true);
  blocked.add('hub');
  blocked.add('lookout');
  expect(at(200).seats[0]).toBe('a');
  expect(exits).toEqual([]);
  blocked.delete('hub');
  expect(at(201).seats[0]).toBeNull();
  expect(exits).toEqual([['a', 'hub']]);
});

it('keeps a committed leg through relay repair and does not clear a failed landing', async () => {
  const { world, pads, at, service, host, hub, exits, boardS } = await fixture();
  const view = at(boardS);
  expect(service.board('a', view.trip, pads.hub)).toBe(true);
  expect(advanceTransitRelay(world, hub.id, 'online').changed).toBe(true);
  expect(at(view.departS + 1).trip).toBe(view.trip);
  const land = host.land;
  host.land = () => false;
  expect(at(view.arriveS).seats[0]).toBe('a');
  host.land = land;
  expect(at(view.arriveS + 1).seats[0]).toBeNull();
  expect(exits).toEqual([['a', 'lookout']]);
});

it('pins real ring time through previews and recovers once on ring switch', async () => {
  const { world, pads, at, service, recovered, hub, boardS } = await fixture();
  const clock: RingClock = world.clock;
  clock.mode = 'real';
  clock.ringNowS = boardS;
  const view = at(900);
  expect(service.board('a', view.trip, pads.hub)).toBe(true);
  clock.ringNowS = view.departS;
  expect(at(25).boarding).toBe(false);
  expect(service.cancel('a', view.trip)).toBe(false);
  setRing(world, ringSpecFromName('other').spec, hub.surfacePos, [0, 0]);
  expect(service.snapshot().closed).toBe(true);
  service.close();
  expect(recovered).toEqual(['a']);
  expect(service.snapshot().boarding).toBe(false);
  expect(service.board('a', view.trip, pads.hub)).toBe(false);
});
