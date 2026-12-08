import { fromAbsS, type Ground } from '@arcward/core';
import { resolvePlacement } from '@arcward/sim';
import { baseHeightAt, groundFor, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { buildRing } from '../world.ts';
import { isDetmathSeedMessage } from './detmath-seed.ts';
import {
  findStartPlace,
  OPEN_RAD,
  openStart,
  openStartForRing,
  START_PITCH_RAD,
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
    it(`finds a dry start with an open view along the ring on a ${cls} ring`, () => {
      const { spec, ctx, ground, from } = ring(cls);
      const t0 = performance.now();
      const v = openStartForRing(spec, from);
      const ms = performance.now() - t0;
      console.log(`openStartForRing(${cls}): ${ms.toFixed(1)} ms`);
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
    let ticks = 0;
    const tick = setInterval(() => ticks++, 0);
    await findStartPlace(spec, { pos: from, look: [0, 0] }, false, { worker: false });
    clearInterval(tick);
    expect(ticks).toBeGreaterThan(0);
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
});
