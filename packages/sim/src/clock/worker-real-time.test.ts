// The sim worker's side of ring time (#5069, docs/design/61-ring-time.md): `setClockMode`,
// `returnToNow`, the `view` message's ring-time fields, and the pull back to the real clock.
import {
  INPUT_SNAPSHOT_BYTES,
  type MainToSim,
  type SimToMain,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import { stopObs } from '@arcward/obs';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type SimWorkerHandle, startSimWorker } from '../worker.ts';
import {
  clockMode,
  isPreviewing,
  type RingClock,
  ringNowS,
  ringOffsetS,
  ringTimeS,
} from './clock.ts';

type ViewMsg = Extract<SimToMain, { type: 'view' }>;

function fakeScope() {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const posted: unknown[] = [];
  const scope = {
    crossOriginIsolated: true,
    postMessage(data: unknown) {
      posted.push(data);
    },
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.delete(fn);
    },
  } as unknown as WorkerScope;
  return {
    scope,
    posted,
    deliver(data: MainToSim | { __arcwardServerOffsetMs: number }) {
      for (const fn of listeners) fn({ data } as MessageEvent);
    },
    lastView(): ViewMsg | undefined {
      return posted.filter((m) => (m as { type?: string }).type === 'view').at(-1) as
        | ViewMsg
        | undefined;
    },
  };
}

const T0 = Date.UTC(2026, 11, 11, 20, 0, 0);

describe('sim worker ring time', () => {
  let handle: SimWorkerHandle | null = null;
  let ports: MessagePort[] = [];

  afterEach(() => {
    handle?.stop();
    handle = null;
    stopObs();
    for (const p of ports) p.close();
    ports = [];
    vi.useRealTimers();
  });

  function start(s: ReturnType<typeof fakeScope>) {
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);
    handle = startSimWorker(s.scope);
    s.deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    const world = handle.world;
    if (!world) throw new Error('no world');
    return world;
  }

  function setRing(s: ReturnType<typeof fakeScope>, name: string) {
    const spec = ringSpecFromName(name, presets.small).spec;
    s.deliver({ v: 1, type: 'setRing', spec, spawn: { ts0: 0, s: 10, u: 0, h: 20 }, look: [0, 0] });
    return spec;
  }

  it('stays free unless asked: setTime sets the time and view carries no ring time', () => {
    const s = fakeScope();
    const world = start(s);
    setRing(s, 'ring-time-free');
    s.deliver({ v: 1, type: 'setTime', timeS: 1234 });
    s.deliver({ v: 1, type: 'returnToNow' });
    expect(world.clock).toEqual({ timeS: 1234, scale: 1 });
    expect(clockMode(world.clock)).toBe('free');
    s.deliver({ v: 1, type: 'teleport', pos: { ts0: 0, s: 11, u: 0, h: 20 }, look: [0, 0] });
    const view = s.lastView();
    if (view) {
      expect('ringNowS' in view).toBe(false);
      expect('previewing' in view).toBe(false);
    }
  });

  it('setClockMode real puts the ring at now; setTime previews; returnToNow leaves it', () => {
    const s = fakeScope();
    const world = start(s);
    const spec = setRing(s, 'ring-time-real');
    s.deliver({ v: 1, type: 'setTime', timeS: 500 });
    s.deliver({ v: 1, type: 'setClockMode', mode: 'real', nowMs: T0 });
    expect(clockMode(world.clock)).toBe('real');
    expect(world.clock.timeS).toBe(ringTimeS(spec, T0));
    expect(s.lastView()).toMatchObject({ ringNowS: ringTimeS(spec, T0), previewing: false });

    s.deliver({ v: 1, type: 'setTime', timeS: ringTimeS(spec, T0) + 4000 });
    expect(isPreviewing(world.clock)).toBe(true);
    expect(ringNowS(world.clock)).toBe(ringTimeS(spec, T0));
    s.deliver({ v: 1, type: 'setTimeScale', x: 0 });

    s.deliver({ v: 1, type: 'returnToNow' });
    expect(isPreviewing(world.clock)).toBe(false);
    expect(world.clock.timeS).toBe(ringNowS(world.clock));
    expect(world.clock.scale).toBe(1);
    expect(s.lastView()).toMatchObject({ previewing: false, timeS: ringNowS(world.clock) });

    s.deliver({ v: 1, type: 'setClockMode', mode: 'free' });
    expect(clockMode(world.clock)).toBe('free');
    expect(Object.keys(world.clock).sort()).toEqual(['scale', 'timeS']);
  });

  it('a mode asked for before the ring arrives applies when it does, and a new ring gets its own time', () => {
    vi.useFakeTimers({ now: T0 });
    const s = fakeScope();
    const world = start(s);
    s.deliver({ v: 1, type: 'setClockMode', mode: 'real' });
    expect(clockMode(world.clock)).toBe('free');
    const a = setRing(s, 'ring-time-a');
    expect(clockMode(world.clock)).toBe('real');
    expect(ringNowS(world.clock)).toBeCloseTo(ringTimeS(a, T0), 3);

    // A preview on ring A does not follow the player to ring B.
    s.deliver({ v: 1, type: 'setTime', timeS: 99 });
    expect(isPreviewing(world.clock)).toBe(true);
    const b = setRing(s, 'ring-time-b');
    expect(isPreviewing(world.clock)).toBe(false);
    expect(ringNowS(world.clock)).toBeCloseTo(ringTimeS(b, T0), 3);
    expect(ringTimeS(a, T0)).not.toBe(ringTimeS(b, T0));

    // The same ring re-sent keeps its clock and its preview.
    s.deliver({ v: 1, type: 'setTime', timeS: ringNowS(world.clock) + 60 });
    s.deliver({
      v: 1,
      type: 'setRing',
      spec: b,
      spawn: { ts0: 0, s: 12, u: 0, h: 20 },
      look: [0, 0],
    });
    expect(isPreviewing(world.clock)).toBe(true);
  });

  it('re-anchors ringOffsetS and dayS on a same-seed class swap while keeping identical re-sends (#5322)', async () => {
    vi.useFakeTimers({ now: T0 });
    const s = fakeScope();
    const world = start(s);
    s.deliver({ v: 1, type: 'setClockMode', mode: 'real' });

    const smallSpec = ringSpecFromName('same-seed-swap', presets.small).spec;
    const greatSpec = ringSpecFromName('same-seed-swap', { ringClass: 'great' }).spec;
    expect(greatSpec.seed).toBe(smallSpec.seed);
    expect(dayLengthS(greatSpec)).not.toBe(dayLengthS(smallSpec));
    expect(ringOffsetS(greatSpec)).not.toBe(ringOffsetS(smallSpec));

    s.deliver({
      v: 1,
      type: 'setRing',
      spec: smallSpec,
      spawn: { ts0: 0, s: 10, u: 0, h: 20 },
      look: [0, 0],
    });
    const clock = world.clock as RingClock;
    expect(clock.ringOffsetS).toBe(ringOffsetS(smallSpec));
    expect(clock.dayS).toBe(dayLengthS(smallSpec));
    expect(ringNowS(world.clock)).toBeCloseTo(ringTimeS(smallSpec, T0), 6);

    // Preview on smallSpec should not carry over across a same-seed class swap.
    s.deliver({ v: 1, type: 'setTime', timeS: ringNowS(world.clock) + 120 });
    expect(isPreviewing(world.clock)).toBe(true);

    // Same-seed class swap (small -> great): must re-anchor ringOffsetS, dayS, and ringNowS.
    s.deliver({
      v: 1,
      type: 'setRing',
      spec: greatSpec,
      spawn: { ts0: 0, s: 10, u: 0, h: 20 },
      look: [0, 0],
    });
    expect(isPreviewing(world.clock)).toBe(false);
    expect(clock.ringOffsetS).toBe(ringOffsetS(greatSpec));
    expect(clock.dayS).toBe(dayLengthS(greatSpec));
    expect(ringNowS(world.clock)).toBeCloseTo(ringTimeS(greatSpec, T0), 6);
    expect(s.lastView()).toMatchObject({
      ringNowS: ringTimeS(greatSpec, T0),
      previewing: false,
    });

    // Subsequent real-clock pump/sync uses the new ring's offset rather than reverting to smallSpec.
    vi.setSystemTime(T0 + 60_000);
    await vi.advanceTimersByTimeAsync(100);
    expect(Math.abs(ringNowS(world.clock) - ringTimeS(greatSpec, T0 + 60_100))).toBeLessThan(0.5);

    // Structured-cloned re-send of the exact same greatSpec still keeps its clock and preview.
    s.deliver({ v: 1, type: 'setTime', timeS: ringNowS(world.clock) + 300 });
    expect(isPreviewing(world.clock)).toBe(true);
    const clonedGreat = structuredClone(greatSpec);
    s.deliver({
      v: 1,
      type: 'setRing',
      spec: clonedGreat,
      spawn: { ts0: 0, s: 14, u: 0, h: 20 },
      look: [0, 0],
    });
    expect(isPreviewing(world.clock)).toBe(true);
    expect(clock.ringOffsetS).toBe(ringOffsetS(greatSpec));
    expect(clock.dayS).toBe(dayLengthS(greatSpec));
  });

  it('tracks the shared clock through late sync, sleep and ring changes', async () => {
    vi.useFakeTimers({ now: T0 });
    const s = fakeScope();
    const world = start(s);
    const spec = setRing(s, 'shared-a');
    s.deliver({ v: 1, type: 'setClockMode', mode: 'real' });
    s.deliver({ v: 1, type: 'setTime', timeS: ringNowS(world.clock) + 500 });
    const preview = world.clock.timeS;
    const offset = -60_000;
    s.deliver({ __arcwardServerOffsetMs: offset });
    expect(world.clock.timeS).toBe(preview);
    await vi.advanceTimersByTimeAsync(100);
    expect(ringNowS(world.clock)).toBeCloseTo(ringTimeS(spec, Date.now() + offset), 0);
    expect(isPreviewing(world.clock)).toBe(true);
    vi.setSystemTime(T0 + 600_000);
    await vi.advanceTimersByTimeAsync(100);
    expect(ringNowS(world.clock)).toBeCloseTo(ringTimeS(spec, Date.now() + offset), 0);
    const next = setRing(s, 'shared-b');
    expect(ringNowS(world.clock)).toBe(ringTimeS(next, Date.now() + offset));
    s.deliver({ __arcwardServerOffsetMs: 0 });
    expect(ringNowS(world.clock)).toBe(ringTimeS(next, Date.now()));
  });

  it('follows the real clock across a gap with no ticks (a hidden tab)', async () => {
    vi.useFakeTimers({ now: T0 });
    const s = fakeScope();
    const world = start(s);
    const spec = setRing(s, 'ring-time-gap');
    s.deliver({ v: 1, type: 'setClockMode', mode: 'real' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(ringNowS(world.clock)).toBeCloseTo(ringTimeS(spec, T0 + 1000), 0);
    // Ten minutes pass with the worker asleep, then it runs again.
    vi.setSystemTime(T0 + 600_000);
    await vi.advanceTimersByTimeAsync(100);
    expect(Math.abs(ringNowS(world.clock) - ringTimeS(spec, T0 + 600_100))).toBeLessThan(0.5);
    expect(isPreviewing(world.clock)).toBe(false);
  });
});
