import { readFileSync } from 'node:fs';
import { parseAddress } from '@arcward/address';
import {
  absS,
  MODEL_INSTANCE_FIELD as F,
  MODEL_INSTANCE_STRIDE,
  type ModelManifest,
} from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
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
  defaultRelayStageForSpec,
  sampleWebTransitTimetableInto,
} from '../transit/relay-bridge.ts';
import { formatStationName } from '../transit/station-name.ts';
import { placeFromAddress } from '../world.ts';
import { createAirTerminal } from './air-terminal.ts';
import { attachModels } from './boot.ts';
import { packModelInstancesInto } from './packer.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../../../../assets/models/manifest.json', import.meta.url), 'utf8'),
) as ModelManifest;
for (const { generator, terminal, vehicle, name, column, from, to, approach } of [
  {
    generator: 'alpine-fjord-v1',
    terminal: 'station/alpine-fjord-cable-terminal',
    vehicle: 'craft/sky-gondola',
    name: 'mountain-371',
    column: 286,
    from: 'FJX',
    to: '1YV',
    approach:
      '/r/mountain-371/bonner-bil/-410.971,-150.881?terrainVersion=1&class=orbital&generator=alpine-fjord-v1&alt=102&flags=fly,models,class-atmosphere,no-scenery,no-living-ring,no-render-shadows,no-render-reflections,no-render-clouds,no-render-trees,no-render-ground-cover,no-render-ambient,no-taa&q=low&t=0.55&look=105,10',
  },
  {
    generator: 'cloud-forest-v1',
    terminal: 'station/cloud-canopy-aerostat-mooring',
    vehicle: 'craft/solar-dirigible',
    name: 'umber-reach',
    column: 47,
    from: 'K3S',
    to: '146',
    approach:
      '/r/umber-reach/banvar-ber/-280.062,68.278?terrainVersion=1&class=orbital&generator=cloud-forest-v1&alt=45&flags=fly,models,class-atmosphere,no-scenery,no-living-ring,no-render-shadows,no-render-reflections,no-render-clouds,no-render-trees,no-render-ground-cover,no-render-ambient,no-taa&q=low&t=0.55&look=105,10',
  },
] as const) {
  const spec = ringSpecFromName(
    name,
    { ringClass: 'orbital', generator },
    { classAtmosphere: true },
  ).spec;
  // Match the worker's per-spec lazy registration, not a preloaded catalog.
  await ensureGeneratorForSpec(spec);
  const ctx = ringContext(spec);
  const start = stationById(ctx, `st:${column}:0`);
  const end = stationById(ctx, `st:${column + 2}:0`);
  if (!start || !end) throw new Error('Missing route');
  const hub = start.surfacePos;
  const lane = generator === 'alpine-fjord-v1' ? 7 : 10;
  const clock = createWebTransitTimetableSample();
  sampleWebTransitTimetableInto(spec, start, defaultRelayStageForSpec(spec), 'tube', 0, clock);
  // Align second 27 with departure regardless of station phase.
  const epoch = clock.nextDepartureEtaS + clock.headwayS - 27;
  it(`${generator}: anchors to an accessible line 1 route and leaves the walk back clear`, () => {
    expect([start.kind, end.kind]).toEqual(['surface-hub', 'surface-hub']);
    expect(findTransitRoute(ctx, start.id, end.id, { allowBroken: false })?.stationIds).toEqual([
      start.id,
      `st:${column + 1}:0`,
      end.id,
    ]);
    expect(start.lineIds).toEqual([1]);
    expect(formatStationName(spec, start)).toContain(from);
    expect(formatStationName(spec, end)).toContain(to);
    const address = parseAddress(approach);
    if ('error' in address) throw new Error(address.error);
    const place = placeFromAddress(spec, address);
    const pos = place?.pos;
    if (!pos || place?.altM === undefined) throw new Error('Missing flight approach');
    expect(absS(pos) - absS(hub)).toBeCloseTo(lane, 0);
    expect(pos.u - hub.u).toBeCloseTo(-38, 0);
    const site = createAirTerminal(ringKey(spec))?.sample(spec, 17, false)[0];
    if (!site) throw new Error('Missing terminal');
    expect(place.altM).toBeGreaterThan(heightAt(ctx, pos.ts0, pos.s, pos.u));
    expect(
      Math.hypot(absS(pos) - absS(site.pos), pos.u - site.pos.u, place.altM - site.pos.h),
    ).toBeLessThan(32);
    expect(site.pos.h).toBeCloseTo(heightAt(ctx, hub.ts0, hub.s, hub.u - 12), 3);
    expect(site.pos.u - hub.u).toBeCloseTo(-12);
    expect(absS(site.pos)).toBeCloseTo(absS(hub));
    for (let u = -38; u <= 0; u++) {
      const ground = heightAt(ctx, hub.ts0, hub.s + lane, hub.u + u);
      expect(Math.abs(ground - site.pos.h)).toBeLessThan(1);
    }
    expect(createAirTerminal(ringKey({ ...spec, terrainVersion: 2 }))).toBeUndefined();
  });
  it(`${generator}: follows arrival, dwell, departure, absence and return without stale distant instances`, () => {
    const traffic = createAirTerminal(ringKey(spec));
    if (!traffic) throw new Error('Missing timetable');
    const out = new Float32Array(2 * MODEL_INSTANCE_STRIDE);
    const pack = (time: number, reduced = false, s = hub.s) =>
      packModelInstancesInto(out, [], { ...hub, s }, spec.circumferenceM, manifest, {
        fixtures: traffic.sample(spec, epoch + time, reduced),
      });
    const field = (offset: number) => Number(out[MODEL_INSTANCE_STRIDE + offset]);
    expect(pack(0)).toBe(1);
    expect(pack(9)).toBe(2);
    const arriving = field(F.x);
    expect(pack(14)).toBe(2);
    const parked = out.slice();
    expect(pack(25)).toBe(2);
    expect(out).toEqual(parked);
    expect(manifest.models[Number(out[F.modelIndex])]?.id).toBe(terminal);
    expect(manifest.models[field(F.modelIndex)]?.id).toBe(vehicle);
    const stop = field(F.x);
    expect(arriving).toBeGreaterThan(stop);
    const dz = field(F.z) - Number(out[F.z]);
    if (vehicle === 'craft/sky-gondola') {
      expect(field(F.y) - Number(out[F.y])).toBeCloseTo(-6.45);
      expect(dz + 5.2).toBeCloseTo(8.45);
      expect(stop - 2.7).toBeGreaterThan(1);
    } else {
      expect(stop - 8).toBeCloseTo(2.8);
      expect(dz + 4.3).toBeCloseTo(12.15);
    }
    expect(pack(30)).toBe(2);
    expect(field(F.x)).toBeGreaterThan(stop);
    expect(pack(36)).toBe(1);
    expect(pack(9, true)).toBe(1);
    expect(pack(17, true)).toBe(2);
    expect(out).toEqual(parked);
    expect(pack(30, true)).toBe(1);
    expect(pack(17, false, hub.s + 4000)).toBe(0);
    expect(pack(17 + clock.headwayS)).toBe(2);
    expect(out).toEqual(parked);
  });

  it(`${generator}: samples the live clock between view messages and cancels on departure from the ring`, async () => {
    let frame: FrameRequestCallback | undefined;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frame = cb;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {
      frame = undefined;
    });
    let switchRing: ((next: unknown) => void) | undefined;
    const view = { pos: hub, look: [0, 0], timeS: epoch + 8 };
    const sendInstances = vi.fn();
    const clear = vi.fn();
    const ctrl = attachModels(
      {
        spec,
        readCurrentView: () => view,
        onRingChange(cb: (next: unknown) => void) {
          switchRing = cb;
        },
      } as unknown as Parameters<typeof attachModels>[0],
      {
        queryModelSites: (_ctx, key) => ({ key, sites: [] }),
        fetchManifest: async () => manifest,
        renderSender: { sendInstances, clear, close: vi.fn(), setManifest: vi.fn() },
      },
    );
    try {
      await ctrl.ready;
      expect(ctrl.getStats().instanceCount).toBe(2);
      const buf = sendInstances.mock.calls.at(-1)?.[1];
      const x = buf[MODEL_INSTANCE_STRIDE + F.x];
      expect(frame).toBeDefined();
      const initialCalls = sendInstances.mock.calls.length;
      frame?.(1);
      expect(sendInstances).toHaveBeenCalledTimes(initialCalls);
      view.timeS = epoch + 9;
      frame?.(2);
      expect(buf[MODEL_INSTANCE_STRIDE + F.x]).toBeLessThan(x);
      view.pos = { ...hub, u: hub.u + 4000 };
      expect(ctrl.refresh()).toBe(0);
      expect(frame).toBeUndefined();
      view.pos = hub;
      expect(ctrl.refresh()).toBe(2);
      expect(frame).toBeDefined();
      switchRing?.({ spec: { ...spec, seed: spec.seed + 1n }, spawn: hub, timeS: 10 });
      expect(frame).toBeUndefined();
      expect(clear).toHaveBeenCalledWith(ringKey(spec));
      expect(ctrl.getStats().instanceCount).toBe(0);
    } finally {
      ctrl.stop();
      vi.unstubAllGlobals();
    }
  });
}
