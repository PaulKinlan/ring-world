import { ringSpecFromName } from '@arcward/ringspec';
import { expect, it } from 'vitest';
import { ringContext } from '../context/ring-context-builder.ts';
import { worldGeneratorStore } from '../generators/dispatch.ts';
import { ensureGeneratorForSpec } from '../generators/lazy.ts';
import { getTransitLayout, materializeStation, stationById, stationsNear } from './lattice.ts';
import { findTransitRoute } from './route.ts';

it('never publishes or caches a fallback FOM station before alpine terrain loads (#7179)', async () => {
  const generator = 'alpine-fjord-v1';
  const { spec } = ringSpecFromName(
    'umber-reach',
    { ringClass: 'orbital', generator },
    { classAtmosphere: true },
  );
  const previous = worldGeneratorStore.get(generator);
  worldGeneratorStore.delete(generator);
  try {
    const ctx = ringContext(spec);
    const id = 'st:290:0';
    const cold = stationById(ctx, id);
    const route = findTransitRoute(ctx, id, id);
    // Fault-site placement also calls the internal materializer directly.
    const layout = getTransitLayout(ctx);
    materializeStation(ctx, layout, 290, layout.cellU.indexOf(0));
    await ensureGeneratorForSpec(spec);
    const surveyed = stationById(ringContext(spec), id);
    expect(surveyed?.kind).toBe('buried-undercroft');
    expect(stationById(ctx, id)).toEqual(surveyed);
    expect(cold).toBeNull();
    expect(route).toBeNull();
    if (!surveyed) throw new Error('Missing FOM');
    worldGeneratorStore.delete(generator);
    const second = ringContext(spec);
    expect(stationsNear(second, surveyed.surfacePos, 1000)).toEqual([]);
    await ensureGeneratorForSpec(spec);
    expect(stationsNear(second, surveyed.surfacePos, 1000)).toContainEqual(surveyed);
  } finally {
    if (previous) worldGeneratorStore.set(generator, previous);
    else worldGeneratorStore.delete(generator);
  }
});
