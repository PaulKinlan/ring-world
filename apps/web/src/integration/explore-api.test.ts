import {
  type AtlasEntry,
  type AtlasSnapshot,
  emptyViewState,
  type MainToSim,
  PROTOCOL_VERSION,
  type SimToMain,
} from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import { describe, expect, it, vi } from 'vitest';
import type { LiveViewPose } from '../app.ts';
import { sectorCounts } from '../world.ts';
import { createExploreBinding, EXPLORE_FLAG, totalRingSectors } from './explore-api.ts';

function fakeSim() {
  const listeners = new Map<string, Array<(msg: never) => void>>();
  const sent: MainToSim[] = [];
  const sim = {
    send(msg: MainToSim) {
      sent.push(msg);
    },
    on<T extends SimToMain['type']>(
      type: T,
      fn: (msg: Extract<SimToMain, { type: T }>) => void,
    ): () => void {
      const list = listeners.get(type) ?? [];
      list.push(fn as (msg: never) => void);
      listeners.set(type, list);
      return () => {
        const cur = listeners.get(type);
        if (!cur) return;
        listeners.set(
          type,
          cur.filter((h) => h !== (fn as (msg: never) => void)),
        );
      };
    },
    emit(msg: SimToMain) {
      for (const fn of [...(listeners.get(msg.type) ?? [])]) {
        (fn as (m: SimToMain) => void)(msg);
      }
    },
    listenerCount(type: SimToMain['type']): number {
      return listeners.get(type)?.length ?? 0;
    },
  };
  return { sim, sent };
}

const sampleEntry: AtlasEntry = {
  ref: { i: 4, j: -1, id: 7 },
  kind: 'peak',
  nameSeed: 123,
  pos: { ts0: 10, s: 16, u: -40, h: 120 },
  atMs: 5_000,
  how: 'surveyed',
};

const sampleSnapshot: AtlasSnapshot = {
  ringKey: '1-dev:small:test',
  entries: [sampleEntry],
  waypoints: [{ id: 1, pos: sampleEntry.pos, label: 'Kora Crest', feature: sampleEntry.ref }],
  sectorsVisited: 2,
};

describe('createExploreBinding', () => {
  const { spec } = ringSpecFromName('brightwater', { ringClass: 'small' });

  it('returns an inert binding and registers no sim listeners without the flag', () => {
    const { sim } = fakeSim();
    const binding = createExploreBinding(
      { flags: [], sim: sim as never, readLiveView: () => null },
      spec,
    );
    expect(binding.enabled).toBe(false);
    expect(binding.api).toEqual({});
    expect(binding.ring).toEqual({});
    expect(sim.listenerCount('atlas')).toBe(0);
    expect(sim.listenerCount('discovery')).toBe(0);
    expect(sim.listenerCount('view')).toBe(0);
  });

  it('buffers early atlas/discovery messages before attach, streams afterwards, and cleans up on dispose', () => {
    const { sim, sent } = fakeSim();
    let live: LiveViewPose | null = null;
    const binding = createExploreBinding(
      { flags: [EXPLORE_FLAG], sim: sim as never, readLiveView: () => live },
      spec,
    );
    const counts = sectorCounts(spec);
    expect(binding.enabled).toBe(true);
    expect(binding.api.explore).toBe(true);
    expect(binding.ring.circumferenceM).toBe(spec.circumferenceM);
    expect(binding.ring.totalSectors).toBe(counts.along * (2 * counts.maxAbsJ + 1));
    expect(totalRingSectors(spec)).toBeGreaterThan(0);

    // Messages received while @arcward/ui is lazily importing are retained for initial state.
    sim.emit({ v: PROTOCOL_VERSION, type: 'atlas', snapshot: sampleSnapshot });
    sim.emit({ v: PROTOCOL_VERSION, type: 'discovery', entry: sampleEntry });
    expect(binding.initialState()).toEqual({
      atlas: sampleSnapshot,
      latestDiscovery: sampleEntry,
    });

    const update = vi.fn();
    binding.attach({ update });

    const laterEntry: AtlasEntry = { ...sampleEntry, atMs: 9_000, how: 'arrived' };
    sim.emit({ v: PROTOCOL_VERSION, type: 'discovery', entry: laterEntry });
    sim.emit({
      v: PROTOCOL_VERSION,
      type: 'atlas',
      snapshot: { ...sampleSnapshot, sectorsVisited: 3 },
    });
    expect(update).toHaveBeenNthCalledWith(1, { latestDiscovery: laterEntry });
    expect(update).toHaveBeenNthCalledWith(2, {
      atlas: { ...sampleSnapshot, sectorsVisited: 3 },
    });

    // Outbound waypoint commands match the @arcward/core contract.
    binding.api.setWaypoint?.({
      pos: sampleEntry.pos,
      label: 'Kora Crest',
      feature: sampleEntry.ref,
    });
    binding.api.setWaypoint?.({ pos: { ts0: 1, s: 2, u: 3, h: 4 }, label: 'Bare pin' });
    binding.api.clearWaypoint?.(1);
    expect(sent).toEqual([
      {
        v: PROTOCOL_VERSION,
        type: 'setWaypoint',
        pos: sampleEntry.pos,
        label: 'Kora Crest',
        feature: sampleEntry.ref,
      },
      {
        v: PROTOCOL_VERSION,
        type: 'setWaypoint',
        pos: { ts0: 1, s: 2, u: 3, h: 4 },
        label: 'Bare pin',
      },
      { v: PROTOCOL_VERSION, type: 'clearWaypoint', id: 1 },
    ]);

    // View snapshot prefers readLiveView() and falls back to the latest sim view message.
    const out = emptyViewState();
    expect(binding.api.readViewSnapshot?.(out)).toBe(false);
    sim.emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ts0: 5, s: 6, u: 7, h: 8 },
      look: [0.25, -0.1],
      timeS: 100,
      mode: 'walk',
    });
    expect(binding.api.readViewSnapshot?.(out)).toBe(true);
    expect({
      ts0: out.ts0,
      s: out.s,
      u: out.u,
      h: out.h,
      yaw: out.yaw,
      pitch: out.pitch,
      fovRad: out.fovRad,
    }).toEqual({
      ts0: 5,
      s: 6,
      u: 7,
      h: 8,
      yaw: 0.25,
      pitch: -0.1,
      fovRad: DEFAULT_FOV_RAD,
    });

    live = { tick: 42, pos: { ts0: 11, s: 12, u: 13, h: 14 }, look: [0.5, 0.2] };
    expect(binding.api.readViewSnapshot?.(out)).toBe(true);
    expect(out.tick).toBe(42);
    expect({
      ts0: out.ts0,
      s: out.s,
      u: out.u,
      h: out.h,
      yaw: out.yaw,
      pitch: out.pitch,
      fovRad: out.fovRad,
    }).toEqual({
      ts0: 11,
      s: 12,
      u: 13,
      h: 14,
      yaw: 0.5,
      pitch: 0.2,
      fovRad: DEFAULT_FOV_RAD,
    });

    binding.dispose();
    expect(sim.listenerCount('atlas')).toBe(0);
    expect(sim.listenerCount('discovery')).toBe(0);
    expect(sim.listenerCount('view')).toBe(0);
  });

  it('rejects non-finite sim views/waypoints, guards degenerate specs, and completes disposal if an unsubscriber throws', () => {
    const { sim, sent } = fakeSim();
    const out = emptyViewState();
    let live: LiveViewPose | null = null;

    const binding = createExploreBinding(
      { flags: [EXPLORE_FLAG], sim: sim as never, readLiveView: () => live },
      { ...spec, circumferenceM: -1, widthM: Number.NaN },
    );
    expect(binding.ring.circumferenceM).toBe(0);
    expect(binding.ring.totalSectors).toBe(0);
    expect(totalRingSectors({ ...spec, circumferenceM: 0 })).toBe(0);

    // Poisoned view messages and non-finite waypoints/clear ids must be ignored safely.
    sim.emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
    });
    expect(binding.api.readViewSnapshot?.(out)).toBe(false);

    live = {
      tick: 5,
      pos: { ts0: 0, s: 10, u: 0, h: 1 },
      look: [Number.POSITIVE_INFINITY, 0],
    };
    expect(binding.api.readViewSnapshot?.(out)).toBe(false);

    binding.api.setWaypoint?.({
      pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
      label: 'Bad',
    });
    binding.api.clearWaypoint?.(Number.NaN);
    expect(sent).toHaveLength(0);

    // Throwing offAtlas must not prevent offDiscovery/offView from unsubscribing.
    const throwSim = {
      on: (type: string) => {
        if (type === 'atlas') {
          return () => {
            throw new Error('offAtlas failed');
          };
        }
        return () => {};
      },
      send: vi.fn(),
    };
    const safeDisposeBinding = createExploreBinding(
      { flags: [EXPLORE_FLAG], sim: throwSim as never, readLiveView: () => null },
      spec,
    );
    expect(() => safeDisposeBinding.dispose()).not.toThrow();
    expect(safeDisposeBinding.api.readViewSnapshot?.(out)).toBe(false);
    binding.dispose();

    // Array spec/out & throwing readLiveView/sim.send/mounted.update stay isolated cleanly.
    expect(totalRingSectors([] as never)).toBe(0);
    const isolatedBinding = createExploreBinding(
      {
        flags: [EXPLORE_FLAG],
        sim: {
          on: () => () => {},
          send: () => {
            throw new Error('sim closed');
          },
        } as never,
        readLiveView: () => {
          throw new Error('live boom');
        },
      },
      spec,
    );
    expect(isolatedBinding.api.readViewSnapshot?.([] as never)).toBe(false);
    expect(() =>
      isolatedBinding.api.setWaypoint?.({
        pos: { ts0: 0, s: 1, u: 0, h: 1 },
        label: 'Safe',
      }),
    ).not.toThrow();
    expect(() => isolatedBinding.api.clearWaypoint?.(1)).not.toThrow();
    isolatedBinding.dispose();
  });
});
