import {
  absS,
  floorMod,
  fromAbsS,
  type GenJob,
  type GenResult,
  type Ground,
  type Water,
  type WorldAddress,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey } from '@arcward/ringspec';
import { resolvePlacement } from '@arcward/sim';
import { JobPool, serveJobs } from '@arcward/transport';
import {
  baseHeightAt,
  createWater,
  groundFor,
  ringContext,
  sectorFeatures,
} from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import sectorLandingFlag, { SECTOR_LINK_LANDING_FLAG } from '../flags/app-sector-link-landing.ts';
import { buildRing, placeFromAddress, sectorOf } from '../world.ts';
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
import {
  type StartViewRequest,
  type StartViewResponse,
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
      expect([0, Math.PI]).toContain(v.look[0]);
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
      sweepCapsule(a, b) {
        return { pos: b.h < flatHeight ? { ...a, h: flatHeight } : b };
      },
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
    const ground: Ground = {
      heightAt: () => flatHeight,
      sweepCapsule: (a, b) => ({ pos: b.h < flatHeight ? { ...a, h: flatHeight } : b }),
    };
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
});

describe('app-sector-link-landing (#472)', () => {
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
      sweepCapsule(a, b) {
        return { pos: b.h < flatHeight ? { ...a, h: flatHeight } : b };
      },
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
    const flatGround: Ground = {
      heightAt: () => flatHeight,
      sweepCapsule: (a, b) => ({ pos: b.h < flatHeight ? { ...a, h: flatHeight } : b }),
    };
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
    const flatGround: Ground = {
      heightAt: () => flatHeight,
      sweepCapsule: (a, b) => ({ pos: b.h < flatHeight ? { ...a, h: flatHeight } : b }),
    };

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
      sweepCapsule(a, b) {
        return { pos: b.h < featH ? { ...a, h: featH } : b };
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
    const lakeGround: Ground = {
      heightAt: () => lakeBedH,
      sweepCapsule: (a, b) => ({ pos: b.h < lakeBedH ? { ...a, h: lakeBedH } : b }),
    };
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

  it('hardens extreme ring deltas, nullish inputs, malformed worker payloads, and throwing cleanup', async () => {
    const { spec, ctx, from } = ring('small');
    // Overflow-safe signedRingDeltaS and non-finite guards.
    expect(signedRingDeltaS(Number.NaN, 10, spec.circumferenceM)).toBe(0);
    expect(signedRingDeltaS(0, 10, 0)).toBe(0);
    expect(Object.is(signedRingDeltaS(10, 10, spec.circumferenceM), 0)).toBe(true);
    expect(Number.isFinite(signedRingDeltaS(-1e308, 1e308, spec.circumferenceM))).toBe(true);
    expect(facingAngleDiffRad(Number.NaN, 0)).toBe(Math.PI);
    expect(Object.is(facingAngleDiffRad(0, 0), 0)).toBe(true);
    expect(needsSectorLanding(null as unknown as WorldAddress)).toBe(false);
    expect(needsSectorLanding([] as unknown as WorldAddress)).toBe(false);

    // Extreme ts0 = 1e305 feature position does not overflow absS in findFeatureLanding.
    const flatHeight = ctx.waterLevelM + 20;
    const flatGround: Ground = {
      heightAt: () => flatHeight,
      sweepCapsule: (a, b) => ({ pos: b.h < flatHeight ? { ...a, h: flatHeight } : b }),
    };
    const extremeFeature: Feature = {
      id: 99,
      kind: 'peak',
      pos: { ts0: 1e305, s: 12, u: 0, h: flatHeight },
      score: 0.9,
      sizeM: 60,
      nameSeed: 99,
    };
    const landedExtreme = findFeatureLanding(
      spec,
      flatGround,
      [null as unknown as Feature, extremeFeature],
      ctx.waterLevelM,
    );
    expect(landedExtreme).not.toBeNull();
    expect(landedExtreme?.feature?.id).toBe(99);
    expect(Number.isFinite(landedExtreme?.distanceM ?? Number.NaN)).toBe(true);

    // Worker handler survives malformed message payload and throwing postMessage.
    let workerListener: ((ev: MessageEvent<StartViewRequest>) => void) | undefined;
    const workerPosted: StartViewResponse[] = [];
    startStartViewWorker({
      addEventListener(_type, fn) {
        workerListener = fn;
      },
      postMessage(msg) {
        workerPosted.push(msg);
      },
    });
    workerListener?.({ data: null } as unknown as MessageEvent<StartViewRequest>);
    expect(workerPosted).toHaveLength(1);
    expect(workerPosted[0]).toEqual({ ok: false, message: 'Invalid start-view request' });

    // Worker returning `{ ok: true, view: null }` falls back cleanly and survives throwing removeEventListener.
    const expected = openStartForRing(spec, from);
    let terminated = 0;
    class BrokenViewWorker {
      private listeners = new Map<string, Array<(ev: unknown) => void>>();
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener() {
        throw new Error('removeEventListener boom');
      }
      postMessage(msg: unknown) {
        if (isDetmathSeedMessage(msg)) return;
        queueMicrotask(() => {
          for (const fn of [...(this.listeners.get('message') ?? [])]) {
            fn({ data: { ok: true, view: null } });
          }
        });
      }
      terminate() {
        terminated++;
      }
    }
    const origWorker = globalThis.Worker;
    globalThis.Worker = BrokenViewWorker as unknown as typeof Worker;
    try {
      const resolved = await findStartPlace(
        spec,
        { pos: from, look: [0, 0] },
        false,
        null as unknown as Parameters<typeof findStartPlace>[3],
      );
      expect(resolved.pos).toEqual({ ...expected.pos, h: 0 });
      expect(terminated).toBe(1);
    } finally {
      globalThis.Worker = origWorker;
    }

    // findSectorLandingPlace survives nullish opts and nullish fetchFeatures result.
    const sectorAddr: WorldAddress = {
      ring: 'amber-hollow',
      sector: 'bavu-bavu',
      overrides: { ringClass: 'small' },
      flags: [SECTOR_LINK_LANDING_FLAG],
    };
    const basePlace = { pos: from, look: [0, 0] as [number, number] };
    const nullList = await findSectorLandingPlace(spec, sectorAddr, basePlace, {
      fetchFeatures: () => null as unknown as ReturnType<typeof sectorFeatures>,
      ground: flatGround,
      waterLevelM: ctx.waterLevelM,
    });
    expect(nullList.feature).toBeNull();
    expect(nullList.place).toEqual(basePlace);
  });
});
