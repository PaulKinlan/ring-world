import {
  absS,
  deltaPosS,
  floorMod,
  fromAbsS,
  type GenJob,
  type GenResult,
  type Ground,
  type RingOverrides,
  TILE_BASE_M,
  type Water,
  type WorkerScope,
  type WorldAddress,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringKey } from '@arcward/ringspec';
import { createFlatGround, resolvePlacement } from '@arcward/sim';
import { JobPool, serveJobs } from '@arcward/transport';
import {
  baseHeightAt,
  createWater,
  groundFor,
  heightAt,
  heroLandmarksNear,
  isHeroLandmarkPosInOneillWindow,
  MODEL_SITE_TILE_LEVEL,
  modelSitesFor,
  registerAllWorldGenerators,
  ringContext,
  sectorFeatures,
} from '@arcward/worldgen';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import sectorLandingFlag, { SECTOR_LINK_LANDING_FLAG } from '../flags/app-sector-link-landing.ts';
import { withStartViewSidebandScope } from '../workers/start-view-sideband.ts';
import { buildRing, placeFromAddress, sectorOf } from '../world.ts';
import { ARRIVAL_RIDGE_OPEN_RAD } from './arrival-sightline.ts';
import { isDetmathSeedMessage } from './detmath-seed.ts';
import {
  FEATURE_LANDING_MAX_DIST_M,
  FEATURE_LANDING_MIN_DIST_M,
  type Feature,
  facingAngleDiffRad,
  findFeatureLanding,
  findSectorLandingPlace,
  findStartPlace,
  needsSectorLanding,
  OPEN_RAD,
  openStart,
  openStartForRing,
  START_PITCH_RAD,
  sectorFeaturesFromPool,
  signedRingDeltaS,
} from './start-view.ts';
import { findStartPlaceOnMain } from './start-view-search.ts';
import {
  type StartViewRequest,
  type StartViewResponse,
  type StartViewSidebandRequest,
  type StartViewSidebandResponse,
  startStartViewWorker,
} from './start-view-worker.ts';

const PRESETS = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;

function ring(cls: (typeof PRESETS)[number]) {
  const { spec } = buildRing('amber-hollow', { ringClass: cls });
  const ctx = ringContext(spec);
  return { spec, ctx, ground: groundFor(ctx), from: fromAbsS(0, spec.circumferenceM, 0, 0) };
}

function countingGround(ground: Ground): { ground: Ground; calls: () => number } {
  let heightCalls = 0;
  return {
    ground: {
      heightAt(ts0, s, u) {
        heightCalls++;
        return ground.heightAt(ts0, s, u);
      },
      sweepCapsule(from, to, radiusM, heightM) {
        return ground.sweepCapsule(from, to, radiusM, heightM);
      },
    },
    calls: () => heightCalls,
  };
}

describe('openStartForRing', () => {
  for (const cls of PRESETS) {
    it(`finds a dry start with an open view along the ring on a ${cls} ring`, async () => {
      const { spec, ctx, ground, from } = ring(cls);
      const v = openStartForRing(spec, from);
      const m = await measureBudget(() => openStartForRing(spec, from), {
        rounds: 3,
        warmups: 0,
        pauseMs: 10,
      });
      console.log(
        `openStartForRing(${cls}): best=${m.ms.toFixed(1)} ms, normalised=${m.normalisedMs.toFixed(1)} ms (factor ${m.runnerFactor.toFixed(2)})`,
      );
      expect(v.pos.h).toBeGreaterThan(ctx.waterLevelM);
      expect(Number.isFinite(v.look[0])).toBe(true);
      expect(v.look[0]).toBeGreaterThanOrEqual(0);
      expect(v.look[0]).toBeLessThan(Math.PI * 2);
      expect(v.look[1]).toBeGreaterThanOrEqual(START_PITCH_RAD);
      expect(v.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
      // sim puts the player exactly there, so the view tested is the view they get.
      const placed = resolvePlacement(
        ground,
        { ...v.pos, h: 0 },
        {
          circumferenceM: spec.circumferenceM,
          widthM: spec.widthM,
          waterLevelM: ctx.waterLevelM,
        },
      );
      expect(placed.exact).toBe(true);
      expect(placed.mode).toBe('walk');
      // Same ring, same start.
      expect(openStartForRing(spec, from)).toEqual(v);
    });
  }

  it('screens search squares with uncarved baseHeightAt before querying carved ground (#370)', () => {
    const { spec, ctx, ground, from } = ring('great');
    const counted = countingGround(ground);
    const v = openStart(spec, counted.ground, from, ctx.waterLevelM, (ts0, s, u) =>
      baseHeightAt(ctx, ts0, s, u),
    );
    expect(v.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
    // One verified open candidate samples 1 origin + 2 slope + up to 120 view-ray heights (123)
    // plus resolvePlacement's surface check; allow headroom for a candidate rejected by carving,
    // still far below scanning full expanding 17x17 grids directly against carved ground.
    console.log(`openStart(great, baseHeightAt) carved heightAt calls: ${counted.calls()}`);
    expect(counted.calls()).toBeLessThan(260);
  });

  it('falls back to later ranked candidates if carving sinks the nearest uncarved spot', () => {
    const { spec, ctx, from } = ring('small');
    const flatHeight = ctx.waterLevelM + 20;
    const sinkHalfM = 500;
    const flatProbe = () => flatHeight;
    const ground: Ground = {
      heightAt(ts0, s, u) {
        const abs = ts0 * 64 + s;
        const nearOrigin =
          (abs < sinkHalfM || abs > spec.circumferenceM - sinkHalfM) && Math.abs(u) < sinkHalfM;
        return nearOrigin ? ctx.waterLevelM - 5 : flatHeight;
      },
      sweepCapsule: createFlatGround(spec.circumferenceM, flatHeight).sweepCapsule,
    };
    const v = openStart(spec, ground, from, ctx.waterLevelM, flatProbe);
    expect(v.pos.h).toBe(flatHeight);
    expect(v.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
    expect(v.pos.ts0 !== 0 || v.pos.s !== 0 || v.pos.u !== 0).toBe(true);
  });

  it('keeps scanning blocked fallback candidates by nearness when carving opens multiple views', () => {
    const { spec: baseSpec, ctx, from } = ring('small');
    // Narrow widthM ensures square k=0 (half = 3000 m, step = 375 m) runs the blocked fallback.
    const spec = { ...baseSpec, widthM: 2000 };
    const flatHeight = ctx.waterLevelM + 20;
    const probeHeight = (ts0: number, s: number, u: number): number => {
      const abs = ts0 * 64 + s;
      const distOrigin = Math.min(abs, spec.circumferenceM - abs);
      const distFar = Math.abs(abs - 375);
      const absU = Math.abs(u);
      if (absU <= 12) {
        if (distOrigin <= 6 || distFar <= 6) return flatHeight;
        // Origin is blocked by a taller uncarved ridge than s=375, so s=375 is verified first.
        if (distOrigin >= 8 && distOrigin <= 12) return flatHeight + 20;
        if (distFar >= 8 && distFar <= 12) return flatHeight + 5;
      }
      return ctx.waterLevelM - 10;
    };
    // Carving removes both bumps, making both (0, 0) and (375, 0) open; the nearer (0, 0) must win.
    const ground = createFlatGround(spec.circumferenceM, flatHeight);
    const v = openStart(spec, ground, from, ctx.waterLevelM, probeHeight);
    expect(v.pos.ts0).toBe(0);
    expect(v.pos.s).toBe(0);
    expect(v.pos.u).toBe(0);
    expect(v.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
  });
});

describe('startStartViewWorker', () => {
  it('computes openStartForRing for the first message and posts the result', () => {
    const { spec, from } = ring('small');
    let listener: ((ev: MessageEvent<StartViewRequest>) => void) | undefined;
    const posted: StartViewResponse[] = [];
    startStartViewWorker({
      addEventListener(_type, fn) {
        listener = fn;
      },
      postMessage(msg) {
        posted.push(msg);
      },
    });
    const req = { data: { spec, from } } as MessageEvent<StartViewRequest>;
    listener?.(req);
    listener?.(req);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toEqual({ ok: true, view: openStartForRing(spec, from) });
  });
});

describe('findStartPlace', () => {
  it('gives the same start as openStartForRing, keeping a link look', async () => {
    const { spec, from } = ring('small');
    const v = openStartForRing(spec, from);
    const p = await findStartPlace(spec, { pos: from, look: [0, 0] }, false);
    expect(p.pos).toEqual({ ...v.pos, h: 0 });
    expect(p.look).toEqual(v.look);
    const kept = await findStartPlace(spec, { pos: from, look: [1, 0.5] }, true);
    expect(kept.look).toEqual([1, 0.5]);
  });

  it('yields to the page during the main-thread sliced fallback', async () => {
    const { spec, from } = ring('great');
    const NativeMC = globalThis.MessageChannel;
    const openPorts: MessagePort[] = [];
    let yieldCalls = 0;
    let interleavedAfterYield = 0;
    let fakeMs = 1_000;
    const nowSpy = vi.spyOn(globalThis.performance, 'now').mockImplementation(() => {
      fakeMs += 0.5;
      return fakeMs;
    });

    const scheduleProbeTask = () => {
      const ch = new NativeMC();
      openPorts.push(ch.port1, ch.port2);
      ch.port1.onmessage = () => {
        ch.port1.close();
        ch.port2.close();
        interleavedAfterYield++;
      };
      ch.port2.postMessage(0);
    };

    class SpyMessageChannel extends NativeMC {
      constructor() {
        super();
        yieldCalls++;
        if (yieldCalls === 1) {
          scheduleProbeTask();
        }
      }
    }

    globalThis.MessageChannel = SpyMessageChannel as unknown as typeof MessageChannel;
    try {
      await findStartPlace(spec, { pos: from, look: [0, 0] }, false, { worker: false });
    } finally {
      globalThis.MessageChannel = NativeMC;
      nowSpy.mockRestore();
      for (const p of openPorts) {
        try {
          p.close();
        } catch {}
      }
    }
    expect(yieldCalls).toBeGreaterThan(0);
    expect(interleavedAfterYield).toBe(1);
  });

  it('rejects with AbortError immediately when signalled', async () => {
    const { spec, from } = ring('small');
    const ac = new AbortController();
    ac.abort();
    await expect(
      findStartPlace(spec, { pos: from, look: [0, 0] }, false, { signal: ac.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('uses Worker off-thread when available and terminates it after receiving the view', async () => {
    const { spec, from } = ring('small');
    const expected = openStartForRing(spec, from);
    let terminated = 0;
    let seededBeforeRequest = 0;
    let seenRequest = false;
    class FakeWorker {
      private listeners = new Map<string, Array<(ev: unknown) => void>>();
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx !== -1) list.splice(idx, 1);
      }
      postMessage(msg: StartViewRequest | unknown) {
        if (isDetmathSeedMessage(msg)) {
          if (!seenRequest) seededBeforeRequest++;
          return;
        }
        seenRequest = true;
        queueMicrotask(() => {
          for (const fn of [...(this.listeners.get('message') ?? [])]) {
            fn({ data: { ok: true, view: expected } satisfies StartViewResponse });
          }
        });
      }
      terminate() {
        terminated++;
      }
    }
    const origWorker = globalThis.Worker;
    globalThis.Worker = FakeWorker as unknown as typeof Worker;
    try {
      const p = await findStartPlace(spec, { pos: from, look: [0, 0] }, false);
      expect(p.pos).toEqual({ ...expected.pos, h: 0 });
      expect(p.look).toEqual(expected.look);
      expect(seededBeforeRequest).toBe(1);
      expect(terminated).toBe(1);
    } finally {
      globalThis.Worker = origWorker;
    }
  });

  it('falls back to the sliced main-thread search if the worker errors before replying', async () => {
    const { spec, from } = ring('small');
    const expected = openStartForRing(spec, from);
    let terminated = 0;
    class FailingWorker {
      private listeners = new Map<string, Array<(ev: unknown) => void>>();
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener() {}
      postMessage(msg: unknown) {
        if (isDetmathSeedMessage(msg)) return;
        queueMicrotask(() => {
          for (const fn of [...(this.listeners.get('error') ?? [])]) {
            fn({ preventDefault() {} });
          }
        });
      }
      terminate() {
        terminated++;
      }
    }
    const origWorker = globalThis.Worker;
    globalThis.Worker = FailingWorker as unknown as typeof Worker;
    try {
      const p = await findStartPlace(spec, { pos: from, look: [0, 0] }, false);
      expect(p.pos).toEqual({ ...expected.pos, h: 0 });
      expect(p.look).toEqual(expected.look);
      expect(terminated).toBe(1);
    } finally {
      globalThis.Worker = origWorker;
    }
  });

  it('falls back to main-thread search instead of hanging when the worker sends a malformed reply (#1034)', async () => {
    const { spec, from } = ring('small');
    const expected = openStartForRing(spec, from);
    let terminated = 0;
    class MalformedWorker {
      private listeners = new Map<string, Array<(ev: unknown) => void>>();
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener() {}
      postMessage(msg: unknown) {
        if (isDetmathSeedMessage(msg)) return;
        queueMicrotask(() => {
          for (const fn of [...(this.listeners.get('message') ?? [])]) {
            fn({ data: null });
          }
        });
      }
      terminate() {
        terminated++;
      }
    }
    const origWorker = globalThis.Worker;
    globalThis.Worker = MalformedWorker as unknown as typeof Worker;
    try {
      const p = await findStartPlace(spec, { pos: from, look: [0, 0] }, false);
      expect(p.pos).toEqual({ ...expected.pos, h: 0 });
      expect(p.look).toEqual(expected.look);
      expect(terminated).toBe(1);
    } finally {
      globalThis.Worker = origWorker;
    }
  });

  it('prefers workerHost sideband without spawning an ephemeral worker or terminating host (#6371)', async () => {
    const { spec, from } = ring('small');
    const expected = openStartForRing(spec, from);
    let terminated = 0;
    let sawDetmathSeed = false;
    let ephemeralSpawned = false;
    class UnusedWorker {
      constructor() {
        ephemeralSpawned = true;
      }
    }
    class HostWorker {
      private listeners = new Map<string, Array<(ev: unknown) => void>>();
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx !== -1) list.splice(idx, 1);
      }
      listenerCount(type: string) {
        return this.listeners.get(type)?.length ?? 0;
      }
      postMessage(msg: unknown) {
        if (isDetmathSeedMessage(msg)) {
          sawDetmathSeed = true;
          return;
        }
        const req = msg as StartViewSidebandRequest;
        expect(req.__arcwardStartView).toBe(true);
        queueMicrotask(() => {
          for (const fn of [...(this.listeners.get('message') ?? [])]) {
            fn({ data: { v: 1, type: 'pong' } });
            fn({
              data: {
                __arcwardStartViewResult: true,
                id: req.id + 999,
                ok: true,
                view: { pos: from, look: [0, 0], horizonRad: 0 },
              } satisfies StartViewSidebandResponse,
            });
            fn({
              data: {
                __arcwardStartViewResult: true,
                id: req.id,
                ok: true,
                view: expected,
              } satisfies StartViewSidebandResponse,
            });
          }
        });
      }
      terminate() {
        terminated++;
      }
    }
    const host = new HostWorker();
    const origWorker = globalThis.Worker;
    globalThis.Worker = UnusedWorker as unknown as typeof Worker;
    try {
      const p = await findStartPlace(spec, { pos: from, look: [0, 0] }, false, {
        workerHost: host,
      });
      expect(p.pos).toEqual({ ...expected.pos, h: 0 });
      expect(p.look).toEqual(expected.look);
      expect(sawDetmathSeed).toBe(false);
      expect(ephemeralSpawned).toBe(false);
      expect(terminated).toBe(0);
      expect(host.listenerCount('message')).toBe(0);
      expect(host.listenerCount('error')).toBe(0);
      expect(host.listenerCount('messageerror')).toBe(0);
    } finally {
      globalThis.Worker = origWorker;
    }
  });

  it('falls back cleanly from a failing workerHost and cleans up abort listeners without terminating host (#6371)', async () => {
    const { spec, from } = ring('small');
    const expected = openStartForRing(spec, from);
    let hostTerminated = 0;
    const hostListeners = new Map<string, Array<(ev: unknown) => void>>();
    const failingHost = {
      addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        const list = hostListeners.get(type) ?? [];
        list.push(fn as (ev: unknown) => void);
        hostListeners.set(type, list);
      },
      removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        const list = hostListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn as (ev: unknown) => void);
        if (idx !== -1) list.splice(idx, 1);
      },
      postMessage() {
        throw new Error('host channel closed');
      },
      terminate() {
        hostTerminated++;
      },
    };
    const origWorker = globalThis.Worker;
    globalThis.Worker = undefined as unknown as typeof Worker;
    try {
      const p = await findStartPlace(spec, { pos: from, look: [0, 0] }, false, {
        workerHost: failingHost,
      });
      expect(p.pos).toEqual({ ...expected.pos, h: 0 });
      expect(p.look).toEqual(expected.look);
      expect(hostTerminated).toBe(0);
      expect(hostListeners.get('message')?.length ?? 0).toBe(0);
    } finally {
      globalThis.Worker = origWorker;
    }

    const abort = new AbortController();
    const idleListeners = new Map<string, Array<(ev: unknown) => void>>();
    const idleHost = {
      addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        const list = idleListeners.get(type) ?? [];
        list.push(fn as (ev: unknown) => void);
        idleListeners.set(type, list);
      },
      removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        const list = idleListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn as (ev: unknown) => void);
        if (idx !== -1) list.splice(idx, 1);
      },
      postMessage() {},
    };
    const pending = findStartPlace(spec, { pos: from, look: [0, 0] }, false, {
      signal: abort.signal,
      workerHost: idleHost,
    });
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(idleListeners.get('message')?.length ?? 0).toBe(0);
  });

  it('withStartViewSidebandScope answers __arcwardStartView without leaking into inner worker listeners (#6371)', async () => {
    const { spec, from } = ring('small');
    const expected = openStartForRing(spec, from);
    const outerListeners = new Set<(ev: unknown) => void>();
    const posted: unknown[] = [];
    const innerMessages: unknown[] = [];
    let innerStopped = 0;

    const fakeScope = {
      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        if (type === 'message' && typeof listener === 'function') {
          outerListeners.add(listener as (ev: unknown) => void);
        }
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        if (type === 'message' && typeof listener === 'function') {
          outerListeners.delete(listener as (ev: unknown) => void);
        }
      },
      postMessage(msg: unknown) {
        posted.push(msg);
      },
    } as unknown as WorkerScope;

    const handle = withStartViewSidebandScope(fakeScope, (wrappedScope) => {
      wrappedScope.addEventListener('message', ((ev: MessageEvent) => {
        innerMessages.push(ev.data);
      }) as EventListener);
      return {
        stop() {
          innerStopped++;
        },
      };
    });

    const emitScope = (data: unknown) => {
      let stoppedProp = 0;
      for (const fn of [...outerListeners]) {
        fn({
          data,
          stopImmediatePropagation() {
            stoppedProp++;
          },
        });
      }
      return stoppedProp;
    };

    expect(emitScope({ v: 1, type: 'init' })).toBe(0);
    expect(innerMessages).toEqual([{ v: 1, type: 'init' }]);

    expect(
      emitScope({
        __arcwardStartView: true,
        id: 7,
        spec,
        from,
      } satisfies StartViewSidebandRequest),
    ).toBe(1);

    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(innerMessages).toEqual([{ v: 1, type: 'init' }]);
    expect(posted[0]).toEqual({
      __arcwardStartViewResult: true,
      id: 7,
      ok: true,
      view: expected,
    } satisfies StartViewSidebandResponse);

    handle.stop();
    expect(innerStopped).toBe(1);
    expect(outerListeners.size).toBe(0);
  });
});

describe('app-sector-link-landing (#472)', () => {
  afterEach(async () => {
    await vi.dynamicImportSettled();
  });
  const SEED_NAMES = ['amber-hollow', 'glass-reach', 'cinder-arch', 'velvet-tide'] as const;
  const TEN_DEG_RAD = (10 * Math.PI) / 180;

  it.each(PRESETS)(
    'lands within 50-300 m of and facing the sector top feature across 4 seeded %s rings',
    async (cls) => {
      let checked = 0;
      for (const name of SEED_NAMES) {
        const { spec } = buildRing(name, { ringClass: cls });
        const ctx = ringContext(spec);
        const ground = groundFor(ctx);
        const start = openStartForRing(spec, fromAbsS(0, spec.circumferenceM, 0, 0));
        let sec = sectorOf(spec, start.pos);
        let features = sectorFeatures(ctx, sec.i, sec.j);
        for (let step = 1; features.features.length === 0 && step <= 8; step++) {
          const shifted = fromAbsS(
            absS(start.pos) + step * (spec.circumferenceM / 64),
            spec.circumferenceM,
            start.pos.u,
            0,
          );
          sec = sectorOf(spec, shifted);
          features = sectorFeatures(ctx, sec.i, sec.j);
        }
        expect(features.features.length).toBeGreaterThan(0);
        const address: WorldAddress = {
          ring: name,
          sector: sec.sector,
          overrides: { ringClass: cls },
          flags: [SECTOR_LINK_LANDING_FLAG],
        };
        const basePlace = placeFromAddress(spec, address);
        expect(basePlace).not.toBeNull();
        if (!basePlace) continue;

        const probe = (ts0: number, s: number, u: number) => baseHeightAt(ctx, ts0, s, u);
        const water = createWater(ctx);
        const first = await findSectorLandingPlace(spec, address, basePlace, {
          fetchFeatures: () => features,
          ground,
          water,
          probeHeight: probe,
          waterLevelM: ctx.waterLevelM,
        });
        expect(
          first.feature,
          `${cls}/${name} sector ${sec.sector} should land on a feature`,
        ).not.toBeNull();
        if (!first.feature) continue;

        // Within 50-300 m of the chosen feature.
        const ds = signedRingDeltaS(
          absS(first.place.pos),
          absS(first.feature.pos),
          spec.circumferenceM,
        );
        const du = first.feature.pos.u - first.place.pos.u;
        const distM = Math.hypot(ds, du);
        expect(distM).toBeGreaterThanOrEqual(FEATURE_LANDING_MIN_DIST_M - 1e-6);
        expect(distM).toBeLessThanOrEqual(FEATURE_LANDING_MAX_DIST_M + 1e-6);

        // Facing the feature within 10 degrees.
        const expectedYaw = floorMod(Math.atan2(du, ds), Math.PI * 2);
        expect(facingAngleDiffRad(first.place.look[0], expectedYaw)).toBeLessThan(TEN_DEG_RAD);

        // Standable exactly where placed (including above-sea-level inland lakes/rivers).
        const placed = resolvePlacement(ground, first.place.pos, {
          circumferenceM: spec.circumferenceM,
          widthM: spec.widthM,
          waterLevelM: ctx.waterLevelM,
          water,
        });
        expect(placed.exact).toBe(true);
        expect(placed.mode).toBe('walk');

        // Deterministic: same link twice gives the exact same place.
        const second = await findSectorLandingPlace(spec, address, basePlace, {
          fetchFeatures: () => features,
          ground,
          water,
          probeHeight: probe,
          waterLevelM: ctx.waterLevelM,
        });
        expect(second).toEqual(first);
        checked++;
      }
      expect(checked).toBe(SEED_NAMES.length);
    },
    60_000,
  );

  it('tries up to five ranked features and falls back to today behaviour when none is usable', async () => {
    const { spec, ctx } = ring('small');
    const flatHeight = ctx.waterLevelM + 20;
    const wetFeature = (id: number, s: number): Feature => ({
      id,
      kind: 'peak',
      pos: fromAbsS(s, spec.circumferenceM, 0, flatHeight),
      score: 1 - id * 0.1,
      sizeM: 60,
      nameSeed: id,
    });

    // Only terrain around s = 5000 (feature #3) is dry; everything else is underwater.
    const selectiveGround = (dryCenterS: number): Ground => ({
      heightAt(ts0, s, u) {
        const abs = ts0 * 64 + s;
        return Math.abs(signedRingDeltaS(abs, dryCenterS, spec.circumferenceM)) <= 400 &&
          Math.abs(u) <= 400
          ? flatHeight
          : ctx.waterLevelM - 10;
      },
      sweepCapsule: createFlatGround(spec.circumferenceM, flatHeight).sweepCapsule,
    });

    const features = [
      wetFeature(1, 1000),
      wetFeature(2, 2500),
      wetFeature(3, 5000),
      wetFeature(4, 7000),
      wetFeature(5, 9000),
      wetFeature(6, 11000),
    ];

    // Feature #3 is usable -> lands in front of #3.
    const g3 = selectiveGround(5000);
    const hit = findFeatureLanding(spec, g3, features, ctx.waterLevelM);
    expect(hit?.feature?.id).toBe(3);
    expect(hit?.distanceM).toBeGreaterThanOrEqual(FEATURE_LANDING_MIN_DIST_M);
    expect(hit?.distanceM).toBeLessThanOrEqual(FEATURE_LANDING_MAX_DIST_M);

    // Only feature #6 (beyond the 5-feature limit) is dry -> falls back to sector centre.
    const g6 = selectiveGround(11000);
    const address: WorldAddress = {
      ring: 'amber-hollow',
      sector: 'bavu-bavu',
      overrides: { ringClass: 'small' },
      flags: [SECTOR_LINK_LANDING_FLAG],
    };
    const basePlace = {
      pos: fromAbsS(1234, spec.circumferenceM, 50, 0),
      look: [0, 0] as [number, number],
    };
    const fallback = await findSectorLandingPlace(spec, address, basePlace, {
      fetchFeatures: () => ({ ringKey: ringKey(spec), i: 0, j: 0, features }),
      ground: g6,
      probeHeight: (ts0, s, u) => g6.heightAt(ts0, s, u),
      waterLevelM: ctx.waterLevelM,
    });
    expect(fallback.feature).toBeNull();
    expect(fallback.place).toEqual(basePlace);
  });

  it('leaves links with explicit coordinates or altitude untouched and preserves explicit look', async () => {
    const { spec, ctx } = ring('small');
    const withCoords: WorldAddress = {
      ring: 'amber-hollow',
      sector: 'bavu-bavu',
      x: 1.25,
      y: -0.5,
      overrides: { ringClass: 'small' },
      flags: [SECTOR_LINK_LANDING_FLAG],
    };
    const withAlt: WorldAddress = {
      ring: 'amber-hollow',
      sector: 'bavu-bavu',
      alt: 200,
      overrides: { ringClass: 'small' },
      flags: [SECTOR_LINK_LANDING_FLAG],
    };
    expect(needsSectorLanding(withCoords)).toBe(false);
    expect(needsSectorLanding(withAlt)).toBe(false);
    expect(
      needsSectorLanding({
        ring: 'amber-hollow',
        sector: 'bavu-bavu',
        overrides: {},
        flags: [],
      }),
    ).toBe(true);
    expect(needsSectorLanding({ ring: 'amber-hollow', overrides: {}, flags: [] })).toBe(true);

    const fetchSpy = vi.fn(() => sectorFeatures(ctx, 0, 0));
    const exactPlace = {
      pos: fromAbsS(2000, spec.circumferenceM, 100, 0),
      look: [0.4, 0.1] as [number, number],
    };
    const untouched = await findSectorLandingPlace(spec, withCoords, exactPlace, {
      fetchFeatures: fetchSpy,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(untouched.place).toEqual(exactPlace);
    expect(untouched.feature).toBeNull();

    // Sector link with explicit look= keeps the requested look while landing near the feature.
    const flatHeight = ctx.waterLevelM + 20;
    const flatGround = createFlatGround(spec.circumferenceM, flatHeight);
    const withLook: WorldAddress = {
      ring: 'amber-hollow',
      sector: 'bavu-bavu',
      look: [90, 5],
      overrides: { ringClass: 'small' },
      flags: [SECTOR_LINK_LANDING_FLAG],
    };
    const keptLook = await findSectorLandingPlace(
      spec,
      withLook,
      { pos: fromAbsS(0, spec.circumferenceM, 0, 0), look: [1.5, 0.1] },
      {
        fetchFeatures: () => ({
          ringKey: ringKey(spec),
          i: 0,
          j: 0,
          features: [
            {
              id: 1,
              kind: 'peak',
              pos: fromAbsS(500, spec.circumferenceM, 0, flatHeight),
              score: 0.9,
              sizeM: 60,
              nameSeed: 1,
            },
          ],
        }),
        ground: flatGround,
        probeHeight: () => flatHeight,
        waterLevelM: ctx.waterLevelM,
      },
    );
    expect(keptLook.feature?.id).toBe(1);
    expect(keptLook.place.look).toEqual([1.5, 0.1]);
  });

  it('handles bare ring links, s=0 seam wrap-around, and AbortSignal cleanly', async () => {
    const { spec, ctx } = ring('small');
    const flatHeight = ctx.waterLevelM + 20;
    const flatGround = createFlatGround(spec.circumferenceM, flatHeight);

    // Feature straddling the s = 0 seam at C - 30 m.
    const seamFeature: Feature = {
      id: 7,
      kind: 'vista',
      pos: fromAbsS(spec.circumferenceM - 30, spec.circumferenceM, 0, flatHeight),
      score: 0.95,
      sizeM: 60,
      nameSeed: 7,
    };
    const seamHit = findFeatureLanding(spec, flatGround, [seamFeature], ctx.waterLevelM);
    expect(seamHit?.feature?.id).toBe(7);
    if (seamHit) {
      const ds = signedRingDeltaS(
        absS(seamHit.view.pos),
        absS(seamFeature.pos),
        spec.circumferenceM,
      );
      const du = seamFeature.pos.u - seamHit.view.pos.u;
      expect(Math.hypot(ds, du)).toBeGreaterThanOrEqual(FEATURE_LANDING_MIN_DIST_M - 1e-6);
      expect(Math.hypot(ds, du)).toBeLessThanOrEqual(FEATURE_LANDING_MAX_DIST_M + 1e-6);
      const wantYaw = floorMod(Math.atan2(du, ds), Math.PI * 2);
      expect(facingAngleDiffRad(seamHit.view.look[0], wantYaw)).toBeLessThan(0.01);
    }

    // Bare ring link resolves its starting sector via findStartPlace then lands via real sectorFeatures.
    const bareAddress: WorldAddress = {
      ring: 'amber-hollow',
      overrides: { ringClass: 'small' },
      flags: [SECTOR_LINK_LANDING_FLAG],
    };
    const bare = await findSectorLandingPlace(spec, bareAddress, {
      pos: fromAbsS(0, spec.circumferenceM, 0, 0),
      look: [0, 0],
    });
    expect(bare.feature).not.toBeNull();
    expect(bare.distanceM).toBeGreaterThanOrEqual(FEATURE_LANDING_MIN_DIST_M - 1e-6);
    expect(bare.distanceM).toBeLessThanOrEqual(FEATURE_LANDING_MAX_DIST_M + 1e-6);

    // Dispatches genSectorFeatures through a real @arcward/transport JobPool and supports cancel(id).
    const submitted: GenJob[] = [];
    const ch = new MessageChannel();
    const stopServe = serveJobs<GenJob, GenResult>(ch.port2, (job) => {
      submitted.push(job);
      if (job.kind !== 'genSectorFeatures') throw new Error(`unexpected job ${job.kind}`);
      return {
        result: { kind: 'sectorFeatures', data: sectorFeatures(ctx, job.i, job.j) },
        transfer: [],
      };
    });
    const realPool = new JobPool<GenJob, GenResult>([ch.port1], { maxInFlightPerWorker: 1 });
    try {
      const viaPool = await findSectorLandingPlace(
        spec,
        bareAddress,
        { pos: fromAbsS(0, spec.circumferenceM, 0, 0), look: [0, 0] },
        { jobPool: realPool },
      );
      expect(submitted).toHaveLength(1);
      expect(submitted[0]?.kind).toBe('genSectorFeatures');
      expect(viaPool).toEqual(bare);

      // Aborting cancels the pending job via pool.cancel(id).
      const cancelSpy = vi.spyOn(realPool, 'cancel');
      const hangingCh = new MessageChannel();
      const hangingPool = new JobPool<GenJob, GenResult>([hangingCh.port1], {
        maxInFlightPerWorker: 1,
      });
      const hangingCancelSpy = vi.spyOn(hangingPool, 'cancel');
      try {
        const abortCtrl = new AbortController();
        const provider = sectorFeaturesFromPool(hangingPool, 0);
        const pending = provider(spec, 0, 0, abortCtrl.signal);
        abortCtrl.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(hangingCancelSpy).toHaveBeenCalledTimes(1);
      } finally {
        hangingPool.close();
        hangingCh.port1.close();
        hangingCh.port2.close();
        cancelSpy.mockRestore();
      }
    } finally {
      realPool.close();
      stopServe();
      ch.port1.close();
      ch.port2.close();
    }

    // AbortSignal rejects immediately.
    const ac = new AbortController();
    ac.abort();
    await expect(
      findSectorLandingPlace(
        spec,
        bareAddress,
        { pos: fromAbsS(0, spec.circumferenceM, 0, 0), look: [0, 0] },
        { signal: ac.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // Flag definition metadata matches task spec.
    expect(sectorLandingFlag.name).toBe('app-sector-link-landing');
    expect(sectorLandingFlag.task).toBe('app-sector-link-landing');
  });

  it('skips sector-wide re-landing on bare ring links while preserving /r/<ring>/<sector> landing (#6354)', async () => {
    const { spec } = ring('small');
    const sent: unknown[] = [];
    const bareApp = {
      spec,
      sim: { send: (msg: unknown) => sent.push(msg) },
      address: { ring: 'amber-hollow', overrides: {}, flags: [SECTOR_LINK_LANDING_FLAG] },
      flags: [SECTOR_LINK_LANDING_FLAG],
      readCurrentView: () => ({
        pos: fromAbsS(260, spec.circumferenceM, 0, 20),
        look: [0.5, 0.14] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
    } as unknown as App;

    expect(sectorLandingFlag.apply?.(bareApp)).toBeUndefined();
    expect(sent).toHaveLength(0);

    const sec = sectorOf(spec, fromAbsS(260, spec.circumferenceM, 0, 20));
    const sectorApp = {
      ...bareApp,
      address: {
        ring: 'amber-hollow',
        sector: sec.sector,
        overrides: {},
        flags: [SECTOR_LINK_LANDING_FLAG],
      },
    } as unknown as App;
    const stopSector = sectorLandingFlag.apply?.(sectorApp);
    expect(typeof stopSector).toBe('function');
    if (typeof stopSector === 'function') stopSector();
    await vi.dynamicImportSettled();
  });

  it('reuses resolvedStartPlace on bare ring links without spawning a duplicate start-view worker (#5620)', async () => {
    const { spec, ctx } = ring('small');
    const from = fromAbsS(0, spec.circumferenceM, 0, 0);
    const start = openStartForRing(spec, from);
    const bareAddress: WorldAddress = { ring: 'amber-hollow', overrides: {}, flags: [] };
    const resolvedStartPlace = { pos: { ...start.pos, h: 0 }, look: start.look };
    let workerSpawns = 0;
    class GuardWorker {
      constructor() {
        workerSpawns++;
        throw new Error('unexpected duplicate start-view worker spawn');
      }
    }
    const origWorker = globalThis.Worker;
    globalThis.Worker = GuardWorker as unknown as typeof Worker;
    try {
      const landed = await findSectorLandingPlace(
        spec,
        bareAddress,
        { pos: from, look: [0, 0] },
        {
          resolvedStartPlace,
          fetchFeatures: (_s, i, j) => sectorFeatures(ctx, i, j),
        },
      );
      expect(workerSpawns).toBe(0);
      expect(landed.place.pos).toBeDefined();
    } finally {
      globalThis.Worker = origWorker;
    }
  });

  it('rejects occluded downhill sightlines, allows downward pitch, and rejects inland submerged beds', () => {
    const { spec, ctx } = ring('small');
    const c = spec.circumferenceM;
    const featS = 5000;
    const featH = ctx.waterLevelM + 20;
    const rimH = ctx.waterLevelM + 55; // 35 m above the downhill feature
    const downhillFeature: Feature = {
      id: 42,
      kind: 'canyon',
      pos: fromAbsS(featS, c, 0, featH),
      score: 0.95,
      sizeM: 60,
      nameSeed: 42,
    };

    // Uphill rim shelves at r in [115, 135] (5 m back from the drop at r = 115 so a viewer at
    // r = 120 has a clear downward ray past the rim edge at d = 2 m and 5 m). On the -s side,
    // a mid-slope brow at rimH - 2 m stays below horizontal eye level (rimH + 1.7 m) but blocks
    // the downward ray to featH; on the +s side, the chasm drops away cleanly.
    const ridgeGround: Ground = {
      heightAt(ts0, s, u) {
        const abs = ts0 * 64 + s;
        const ds = signedRingDeltaS(featS, abs, c);
        const r = Math.hypot(ds, u);
        if (r < 45) return featH;
        if (Math.abs(u) > 20) return ctx.waterLevelM - 10;
        if (r >= 115 && r <= 135) return rimH;
        if (ds < 0) return rimH - 2;
        return ctx.waterLevelM - 10;
      },
      sweepCapsule(from, to) {
        const h = this.heightAt(to.ts0, to.s, to.u);
        return to.h < h ? { pos: { ...from, h }, hitNormal: [0, 0, 1] } : { pos: to };
      },
    };

    const downhill = findFeatureLanding(spec, ridgeGround, [downhillFeature], ctx.waterLevelM);
    expect(downhill).not.toBeNull();
    if (downhill) {
      const landedDs = signedRingDeltaS(featS, absS(downhill.view.pos), c);
      // Must pick the unoccluded +s side, rejecting the occluded -s side.
      expect(landedDs).toBeGreaterThan(0);
      // Must pitch downward toward the downhill feature (negative pitch, within [-25°, 0°)).
      expect(downhill.view.look[1]).toBeLessThan(0);
      expect(downhill.view.look[1]).toBeGreaterThanOrEqual((-25 * Math.PI) / 180 - 1e-6);
    }

    // If BOTH sides have the mid-slope brow at rimH - 2 (still below horizontal eye level,
    // but blocking the downward sightline to featH), no spot may be accepted.
    const bothOccludedGround: Ground = {
      heightAt(ts0, s, u) {
        const abs = ts0 * 64 + s;
        const ds = signedRingDeltaS(featS, abs, c);
        const r = Math.hypot(ds, u);
        if (r < 45) return featH;
        if (Math.abs(u) > 20) return ctx.waterLevelM - 10;
        if (r >= 115 && r <= 135) return rimH;
        return rimH - 2;
      },
      sweepCapsule: ridgeGround.sweepCapsule,
    };
    expect(
      findFeatureLanding(spec, bothOccludedGround, [downhillFeature], ctx.waterLevelM),
    ).toBeNull();

    // Inland lake above sea level: flat ground at waterLevelM + 40 m, submerged everywhere
    // except +u side by an elevated lake at waterLevelM + 44 m.
    const lakeBedH = ctx.waterLevelM + 40;
    const lakeGround = createFlatGround(c, lakeBedH);
    const elevatedLakeFeature: Feature = {
      id: 43,
      kind: 'waterfall',
      pos: fromAbsS(featS, c, 0, lakeBedH),
      score: 0.9,
      sizeM: 60,
      nameSeed: 43,
    };
    const partialLakeWater: Water = {
      waterAt(_ts0, _s, u) {
        if (u <= 40) {
          return { kind: 'lake', surfaceM: lakeBedH + 4, depthM: 4, flowS: 0, flowU: 0 };
        }
        return { kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 };
      },
    };
    const dryShore = findFeatureLanding(
      spec,
      lakeGround,
      [elevatedLakeFeature],
      ctx.waterLevelM,
      undefined,
      partialLakeWater,
    );
    expect(dryShore).not.toBeNull();
    expect(dryShore?.view.pos.u).toBeGreaterThan(40);

    // If the entire area around the feature is submerged by an elevated inland lake, reject all spots.
    const fullLakeWater: Water = {
      waterAt: () => ({ kind: 'lake', surfaceM: lakeBedH + 4, depthM: 4, flowS: 0, flowU: 0 }),
    };
    expect(
      findFeatureLanding(
        spec,
        lakeGround,
        [elevatedLakeFeature],
        ctx.waterLevelM,
        undefined,
        fullLakeWater,
      ),
    ).toBeNull();
  });
});

describe('web-arrival-monolith-sightline (#5375)', () => {
  beforeAll(() => {
    registerAllWorldGenerators();
  });
  const TWENTY_DEG_RAD = (20 * Math.PI) / 180;
  const ARRIVAL_CASES = [
    { label: 'small', overrides: { ringClass: 'small' as const } },
    { label: 'bishop', overrides: { ringClass: 'bishop' as const } },
    { label: 'orbital', overrides: { ringClass: 'orbital' as const } },
    { label: 'great', overrides: { ringClass: 'great' as const } },
    { label: 'oneill-habitat-v1', overrides: { ...cylinderPresets.closedCylinder } },
    {
      label: 'oneill-banded-v1 (omitted bands)',
      overrides: { ...cylinderPresets.bandedCylinder, bands: undefined },
    },
  ] as const;

  function sightlineTargetsNear(
    ctx: ReturnType<typeof ringContext>,
    pos: ReturnType<typeof fromAbsS>,
  ) {
    const spec = ctx.spec;
    const vAbsS = floorMod(absS(pos), spec.circumferenceM);
    const targets: Array<{ distM: number; yaw: number }> = [];

    for (const hl of heroLandmarksNear(ctx, pos, 600, 16)) {
      const dS = deltaPosS(pos, hl.pos, spec.circumferenceM);
      const dU = hl.pos.u - pos.u;
      const distM = Math.hypot(dS, dU);
      if (distM >= 150 && distM <= 600) {
        targets.push({
          distM,
          yaw: floorMod(Math.atan2(dU, dS), Math.PI * 2),
        });
      }
    }

    const tileSizeM = TILE_BASE_M * (1 << MODEL_SITE_TILE_LEVEL);
    const cTs = Math.floor(vAbsS / tileSizeM);
    const cTu = Math.floor(pos.u / tileSizeM);
    const tilesAround = Math.max(1, Math.round(spec.circumferenceM / tileSizeM));
    for (let du = -3; du <= 3; du++) {
      for (let ds = -3; ds <= 3; ds++) {
        const ts = floorMod(cTs + ds, tilesAround);
        const { sites } = modelSitesFor(ctx, {
          level: MODEL_SITE_TILE_LEVEL,
          ts,
          tu: cTu + du,
        });
        for (const site of sites) {
          if (site.modelKind !== 'ruin' && site.modelKind !== 'station') continue;
          const dS = deltaPosS(pos, site.pos, spec.circumferenceM);
          const dU = site.pos.u - pos.u;
          const distM = Math.hypot(dS, dU);
          if (distM >= 150 && distM <= 600) {
            targets.push({
              distM,
              yaw: floorMod(Math.atan2(dU, dS), Math.PI * 2),
            });
          }
        }
      }
    }
    return targets;
  }

  it('bounds habitat terrain probes while preserving the arrival view', () => {
    const { spec } = buildRing('amber-hollow', cylinderPresets.closedCylinder);
    const ctx = ringContext(spec);
    const from = fromAbsS(0, spec.circumferenceM, 0, 0);
    const counted = countingGround(groundFor(ctx));
    let probes = 0;
    const probe = (ts0: number, s: number, u: number) => {
      probes++;
      return heightAt(ctx, ts0, s, u);
    };
    const view = openStart(spec, counted.ground, from, ctx.waterLevelM, probe, { ctx });
    // The original full-square scan picked this same along-ring sightline after 25,049 probes.
    expect(view.pos.ts0).toBe(311);
    expect(view.pos.s).toBeCloseTo(8.53, 2);
    expect(view.pos.u).toBeCloseTo(-655.45, 2);
    expect(view.look[0]).toBe(0);
    console.log(`habitat arrival: ${probes} probes, ${counted.calls()} carved queries`);
    expect(probes).toBeLessThan(1500);
    expect(counted.calls()).toBeLessThan(300);
  });

  it.each(ARRIVAL_CASES)(
    'lands bare arrival on walkable dry ground within 150-600 m facing a monolith or ruin on $label',
    async ({ label, overrides }) => {
      const { spec } = buildRing('amber-hollow', overrides);
      const ctx = ringContext(spec);
      const ground = groundFor(ctx);
      const from = fromAbsS(0, spec.circumferenceM, 0, 0);

      const v = openStartForRing(spec, from);
      const budget = await measureBudget(() => openStartForRing(spec, from), {
        rounds: 3,
        warmups: 0,
        pauseMs: 10,
      });
      console.log(
        `[arrival-sightline] ${label}: best=${budget.ms.toFixed(1)} ms norm=${budget.normalisedMs.toFixed(1)} ms (budget 35 ms, factor=${budget.runnerFactor.toFixed(2)})`,
      );
      expect(budget.normalisedMs).toBeLessThan(350);
      expect(v.pos.h).toBeGreaterThan(ctx.waterLevelM);
      expect(v.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
      expect(v.look[1]).toBeGreaterThanOrEqual(START_PITCH_RAD);

      const placed = resolvePlacement(
        ground,
        { ...v.pos, h: 0 },
        {
          circumferenceM: spec.circumferenceM,
          widthM: spec.widthM,
          waterLevelM: ctx.waterLevelM,
        },
      );
      expect(placed.exact).toBe(true);
      expect(placed.mode).toBe('walk');

      // O'Neill Option B (including omitted bands on oneill-banded-v1) must never land in a glass bay or retaining-wall seam.
      if (spec.ends === 'caps' && spec.generator === 'oneill-banded-v1') {
        expect(isHeroLandmarkPosInOneillWindow(spec, v.pos, 32)).toBe(false);
        const sNorm = floorMod(absS(v.pos), spec.circumferenceM) / spec.circumferenceM;
        const phase = floorMod(sNorm * 3, 1);
        expect(phase).toBeGreaterThanOrEqual(0.03);
        expect(phase).toBeLessThanOrEqual(0.47);
      }
      if (label.startsWith('oneill-banded-v1')) {
        expect(spec.ends).toBe('caps');
      }

      const siteTargets = sightlineTargetsNear(ctx, v.pos);
      const aligned = siteTargets.some(
        (t) => facingAngleDiffRad(v.look[0], t.yaw) <= TWENTY_DEG_RAD + 1e-6,
      );
      expect(aligned).toBe(true);
    },
  );

  it('keeps carved heightAt queries bounded even with Hero Landmark sightline scoring ({ ctx }) and aligns across seeded rings', async () => {
    const { spec, ctx, ground, from } = ring('great');
    const counted = countingGround(ground);
    const v = openStart(
      spec,
      counted.ground,
      from,
      ctx.waterLevelM,
      (ts0, s, u) => baseHeightAt(ctx, ts0, s, u),
      { ctx },
    );
    expect(v.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
    console.log(`openStart(great, { ctx }) carved heightAt calls: ${counted.calls()}`);
    expect(counted.calls()).toBeLessThan(300);

    // Verify multi-seed bare arrival alignment + Option B exclusion across extra seeds too.
    for (const seedName of ['glass-reach', 'velvet-tide'] as const) {
      for (const overrides of [
        { ringClass: 'small' as const },
        { ...cylinderPresets.bandedCylinder, bands: undefined },
      ]) {
        const { spec: sSpec } = buildRing(seedName, overrides);
        const sCtx = ringContext(sSpec);
        const sGround = groundFor(sCtx);
        const sFrom = fromAbsS(0, sSpec.circumferenceM, 0, 0);
        const res = openStartForRing(sSpec, sFrom);
        expect(res.pos.h).toBeGreaterThan(sCtx.waterLevelM);
        expect(res.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
        const placed = resolvePlacement(
          sGround,
          { ...res.pos, h: 0 },
          {
            circumferenceM: sSpec.circumferenceM,
            widthM: sSpec.widthM,
            waterLevelM: sCtx.waterLevelM,
          },
        );
        expect(placed.exact).toBe(true);
        expect(placed.mode).toBe('walk');
        if (sSpec.ends === 'caps' && sSpec.generator === 'oneill-banded-v1') {
          expect(isHeroLandmarkPosInOneillWindow(sSpec, res.pos, 32)).toBe(false);
        }
        const nearTargets = sightlineTargetsNear(sCtx, res.pos);
        const aligned = nearTargets.some(
          (t) => facingAngleDiffRad(res.look[0], t.yaw) <= TWENTY_DEG_RAD + 1e-6,
        );
        expect(
          aligned,
          `${seedName}/${sSpec.ends ?? 'open'}/${sSpec.generator}: hero=${heroLandmarksNear(sCtx, res.pos, 6000, 8).length} look=${JSON.stringify(res.look)} pos=${JSON.stringify(res.pos)} targets=${JSON.stringify(nearTargets)}`,
        ).toBe(true);
      }
    }

    // Main-thread fallback matches worker arrival alignment & Option B safety on omitted-bands O'Neill cylinders.
    const { spec: bandedSpec } = buildRing('amber-hollow', {
      ...cylinderPresets.bandedCylinder,
      bands: undefined,
    });
    const bandedPlace = placeFromAddress(bandedSpec, {
      ring: 'amber-hollow',
      overrides: {},
      flags: [],
    });
    if (!bandedPlace) throw new Error('expected base place for bandedCylinder');
    const onMainPlace = await findStartPlaceOnMain(bandedSpec, bandedPlace, false);
    const onMainTargets = sightlineTargetsNear(ringContext(bandedSpec), onMainPlace.pos);
    expect(isHeroLandmarkPosInOneillWindow(bandedSpec, onMainPlace.pos, 32)).toBe(false);
    expect(
      onMainTargets.some(
        (t) => facingAngleDiffRad(onMainPlace.look[0], t.yaw) <= TWENTY_DEG_RAD + 1e-6,
      ),
    ).toBe(true);
  });

  it('frames bare amber-hollow (presets.small) and rugged ridge rings onto a visible Hero Landmark within 150-600 m (#5375)', () => {
    const ruggedCases: ReadonlyArray<{
      readonly name: string;
      readonly overrides: RingOverrides;
    }> = [
      { name: 'amber-hollow', overrides: presets.small ?? {} },
      { name: 'probe-ring-7', overrides: {} },
      { name: 'probe-ring-9', overrides: {} },
      { name: 'probe-ring-10', overrides: {} },
      { name: 'probe-ring-15', overrides: {} },
    ];
    for (const c of ruggedCases) {
      const { spec } = buildRing(c.name, c.overrides);
      const ctx = ringContext(spec);
      const ground = groundFor(ctx);
      const from = fromAbsS(0, spec.circumferenceM, 0, 0);
      const v = openStartForRing(spec, from);
      expect(v.pos.h, c.name).toBeGreaterThan(ctx.waterLevelM);
      expect(v.horizonRad, c.name).toBeLessThanOrEqual(ARRIVAL_RIDGE_OPEN_RAD + 1e-6);
      const placed = resolvePlacement(
        ground,
        { ...v.pos, h: 0 },
        {
          circumferenceM: spec.circumferenceM,
          widthM: spec.widthM,
          waterLevelM: ctx.waterLevelM,
        },
      );
      expect(placed.exact, c.name).toBe(true);
      expect(placed.mode, c.name).toBe('walk');
      const targets = sightlineTargetsNear(ctx, v.pos);
      expect(
        targets.some((t) => facingAngleDiffRad(v.look[0], t.yaw) <= TWENTY_DEG_RAD + 1e-6),
        `${c.name} targets=${JSON.stringify(targets)} look=${JSON.stringify(v.look)}`,
      ).toBe(true);
    }
  });
});
