import { deltaPosS } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  ensureGeneratorForSpec,
  findTransitRoute,
  heightAt,
  ringContext,
  stationById,
} from '@arcward/worldgen';
import { expect, it, vi } from 'vitest';
import {
  createWebTransitTimetableSample,
  publishPlatform,
  sampleWebTransitTimetableInto,
} from '../transit/relay-bridge.ts';
import { createPassengerTrain } from './passenger-train.ts';

const spec = ringSpecFromName(
  'umber-reach',
  { ringClass: 'orbital', generator: 'ring-v1' },
  { classAtmosphere: true },
).spec;
await ensureGeneratorForSpec(spec);
const ctx = ringContext(spec);
const start = stationById(ctx, 'st:290:0');
if (!start) throw new Error('Missing FOM');
const hub = start.surfacePos;
const timetable = createWebTransitTimetableSample();
const stop = { station: start, timetable, reducedMotion: false, ride: null };

it('docks one coupled pair at the existing platform, clears on distance and returns without accumulating cars', () => {
  expect(start.kind).toBe('surface-hub');
  expect(heightAt(ctx, hub.ts0, hub.s, hub.u)).toBeCloseTo(hub.h);
  expect(findTransitRoute(ctx, start.id, 'st:292:0')?.distanceM).toBeGreaterThan(0);
  const train = createPassengerTrain();
  const sample = (t: number, reducedMotion = false) => {
    sampleWebTransitTimetableInto(spec, start, 'online', 'tube', t, timetable);
    return train(spec, hub, [], { ...stop, reducedMotion });
  };
  expect(sample(9, true)).toHaveLength(1);
  const approaching = sample(9)[1]?.pos.s;
  const batch = sample(17);
  expect(batch.map((site) => site.modelId)).toEqual([
    'station/maglev-portal-arch',
    'craft/maglev-transit-car',
    'craft/maglev-transit-car',
  ]);
  const [arch, front, rear] = batch;
  if (!arch || !front || !rear) throw new Error('Empty platform');
  expect(front.pos.s).toBeGreaterThan(approaching ?? Infinity);
  expect(front.pos.u).toBeCloseTo(hub.u + 7.45);
  expect(front.pos.h + 0.66).toBeCloseTo(arch.pos.h + 1.28);
  expect(deltaPosS(rear.pos, front.pos, spec.circumferenceM)).toBeCloseTo(11.4);
  expect(rear.yawRad).toBe(Math.PI);
  const dockS = front.pos.s;
  expect(sample(30)[1]?.pos.s).toBeGreaterThan(dockS);
  expect(sample(36)).toHaveLength(1);
  expect(sample(62, true)).toHaveLength(3);
  expect(train(spec, { ...hub, h: hub.h + 200 }, [], stop)).toHaveLength(0);
  expect(train(spec, hub, [], undefined)).toHaveLength(0);
});

it('repacks immediately on boarding, not while paused or after leaving the platform', () => {
  const app = {};
  const train = createPassengerTrain(app);
  const repack = vi.fn();
  sampleWebTransitTimetableInto(spec, start, 'online', 'tube', 17, timetable);
  train(spec, hub, [], stop, repack);
  publishPlatform(app, { ...stop, spec });
  expect(repack).not.toHaveBeenCalled();
  const departure = { ...stop, spec, ride: { direction: 'spinward' as const, progress: 0.01 } };
  publishPlatform(app, departure);
  expect(repack).toHaveBeenCalledOnce();
  train(spec, hub, [], departure, repack);
  publishPlatform(app, departure);
  train(spec, { ...hub, u: hub.u + 200 }, [], departure, repack);
  publishPlatform(app, { ...stop, spec });
  expect(repack).toHaveBeenCalledOnce();
});

it('uses the actual ride direction and progress instead of a second timetable vehicle', () => {
  const train = createPassengerTrain();
  sampleWebTransitTimetableInto(spec, start, 'online', 'tube', 17, timetable);
  const dock = train(spec, hub, [], stop)[1]?.pos.s ?? NaN;
  const ride = { direction: 'antispin' as const, progress: 0.03 };
  expect(train(spec, hub, [], { ...stop, ride })[1]?.pos.s).toBeLessThan(dock);
  expect(train(spec, hub, [], { ...stop, ride: { ...ride, progress: 0.5 } })).toHaveLength(1);
  expect(train(spec, hub, [], stop)).toHaveLength(3);
});
