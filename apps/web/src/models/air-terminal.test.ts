import { readFileSync } from 'node:fs';
import { parseAddress } from '@arcward/address';
import {
  absS,
  MODEL_INSTANCE_FIELD as F,
  MODEL_INSTANCE_STRIDE,
  type ModelManifest,
} from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { findTransitRoute, heightAt, ringContext, stationById } from '@arcward/worldgen';
import { expect, it, vi } from 'vitest';
import { formatStationName } from '../transit/station-name.ts';
import { placeFromAddress } from '../world.ts';
import { createAirTerminal } from './air-terminal.ts';
import { attachModels } from './boot.ts';
import { packModelInstancesInto } from './packer.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../../../../assets/models/manifest.json', import.meta.url), 'utf8'),
) as ModelManifest;
for (const [generator, terminal, vehicle] of [
  ['alpine-fjord-v1', 'station/alpine-fjord-cable-terminal', 'craft/sky-gondola'],
  ['cloud-forest-v1', 'station/cloud-canopy-aerostat-mooring', 'craft/solar-dirigible'],
] as const) {
  const spec = ringSpecFromName(
    'umber-reach',
    { ringClass: 'orbital', generator },
    { classAtmosphere: true },
  ).spec;
  const ctx = ringContext(spec);
  const start = stationById(ctx, 'st:290:0');
  const end = stationById(ctx, 'st:292:0');
  if (!start || !end) throw new Error('Missing route');
  const hub = start.surfacePos;
  it(`${generator}: anchors to an accessible line 1 route and leaves the walk back clear`, () => {
    expect([start.kind, end.kind]).toEqual(['surface-hub', 'surface-hub']);
    expect(findTransitRoute(ctx, start.id, end.id, { allowBroken: false })?.stationIds).toEqual([
      start.id,
      'st:291:0',
      end.id,
    ]);
    expect(start.lineIds).toEqual([1]);
    expect(formatStationName(spec, start)).toContain('FOM');
    expect(formatStationName(spec, end)).toContain('FQW');
    const address = parseAddress(
      `/r/umber-reach/bonnan-bis/-434.541,-483.809?class=orbital&generator=${generator}`,
    );
    if ('error' in address) throw new Error(address.error);
    const pos = placeFromAddress(spec, address)?.pos;
    if (!pos) throw new Error('Missing approach');
    expect(absS(pos) - absS(hub)).toBeCloseTo(10, 0);
    expect(pos.u - hub.u).toBeCloseTo(-38, 0);
    const site = createAirTerminal(ringKey(spec))?.sample(spec, 17, false)[0];
    if (!site) throw new Error('Missing terminal');
    expect(site.pos.u - hub.u).toBeCloseTo(-12);
    expect(absS(site.pos)).toBeCloseTo(absS(hub));
    for (let u = -38; u <= 0; u++) {
      const ground = heightAt(ctx, hub.ts0, hub.s + 10, hub.u + u);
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
        fixtures: traffic.sample(spec, time, reduced),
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
    expect(pack(62)).toBe(2);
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
    const view = { pos: hub, look: [0, 0], timeS: 8 };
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
      view.timeS = 9;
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
