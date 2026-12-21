import { deltaPosS, fromAbsS, type Ground, type MainToSim, type RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import { EYE_HEIGHT_M } from '@arcward/sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachNextOverlook, pickNextOverlookIndex } from '../overlooks/boot.ts';
import { buildRing } from '../world.ts';
import {
  applyStartView,
  collectOverlooks,
  collectOverlooksForRing,
  findStartPlaceOnMain,
  OPEN_RAD,
  openStart,
  type StartView,
} from './start-view-search.ts';

function smallRing() {
  const { spec } = buildRing('amber-hollow', { ringClass: 'small' });
  return { spec, from: fromAbsS(0, spec.circumferenceM, 0, 0) };
}

function flatSweep(heightAt: Ground['heightAt']): Ground {
  return {
    heightAt,
    sweepCapsule(from, to) {
      const h = heightAt(to.ts0, to.s, to.u);
      return to.h < h ? { pos: { ...from, h }, hitNormal: [0, 0, 1] } : { pos: to };
    },
  };
}

function stubView(sM: number, u: number, h: number, circumferenceM: number, yaw = 0): StartView {
  return {
    pos: fromAbsS(sM, circumferenceM, u, h),
    look: [yaw, 0.14],
    horizonRad: 0.01,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('start-view search pruning (#296)', () => {
  it('probes center ray (0 deg) and coarse distances before off-axis rays and fine bins', () => {
    const { spec: baseSpec, from } = smallRing();
    const spec = { ...baseSpec, widthM: 1000 };
    const queries: Array<{ ds: number; du: number }> = [];
    const recordingProbe = (ts0: number, s: number, u: number): number => {
      const ds = deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM);
      // Make only (0, 0) dry so the very first scanned horizon belongs to (0, 0), dir = +1.
      if (
        (Math.abs(ds) <= 0.01 && Math.abs(u) <= 0.01) ||
        (Math.abs(ds - 5) <= 0.01 && Math.abs(u) <= 0.01) ||
        (Math.abs(ds) <= 0.01 && Math.abs(u - 5) <= 0.01)
      ) {
        if (queries.length > 0 || (ds === 0 && u === 0)) queries.push({ ds, du: u });
        return 20;
      }
      if (queries.length >= 3) {
        queries.push({ ds, du: u });
        return 20;
      }
      return -10;
    };
    openStart(
      spec,
      flatSweep(() => 20),
      from,
      0,
      recordingProbe,
    );
    // queries[0..2] are origin (0,0), slope +s (5,0), slope +u (0,5); queries[3..8] are the 6 coarse center rays.
    expect(queries.slice(3, 9)).toEqual([
      { ds: 5, du: 0 },
      { ds: 20, du: 0 },
      { ds: 90, du: 0 },
      { ds: 320, du: 0 },
      { ds: 1300, du: 0 },
      { ds: 4000, du: 0 },
    ]);
    // 7th horizon sample moves to the -20 deg coarse ray at d = 5 m.
    expect(queries[9]?.du).toBeCloseTo(5 * Math.sin((-20 * Math.PI) / 180), 6);
  });

  it('aborts a dead-ahead blocked candidate on its coarse center-ray probe', () => {
    const { spec: baseSpec, from } = smallRing();
    // Single-column narrow strip so only (0, 0) is dry in square k = 0; dir = +1 hits a wall at 90 m.
    const spec = { ...baseSpec, widthM: 200 };
    let originRayCalls = 0;
    let inOrigin = false;
    const probeHeight = (ts0: number, s: number, u: number): number => {
      const ds = deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM);
      if (Math.abs(ds) < 1e-6 && Math.abs(u) < 1e-6) {
        inOrigin = true;
        return 20;
      }
      // Next grid cell (i = 1, j = 0 at ds = 375 m; no horizon distance equals 375 m) ends origin scan.
      if (inOrigin && Math.abs(ds - 375) < 1e-6 && Math.abs(u) < 1e-6) {
        inOrigin = false;
        return -10;
      }
      if (inOrigin) {
        originRayCalls++;
        if (originRayCalls <= 2) return 20; // +s and +u slope checks
        // dir = +1 faces a sheer wall at 90 m (3rd coarse bin).
        if (ds > 80 && ds < 100 && Math.abs(u) < 1) return 200;
        return 20;
      }
      return -10;
    };
    const ground = flatSweep((ts0, s, u) => {
      const ds = deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM);
      return ds > 80 && ds < 100 && Math.abs(u) < 1 ? 200 : 20;
    });
    const view = openStart(spec, ground, from, 0, probeHeight);
    expect(view.look[0]).toBe(Math.PI);
    // 2 slope queries + 3 coarse probes for blocked dir=+1 (5, 20, 90 m) + 120 open probes for dir=-1 = 125.
    // (Without center-first coarse pruning, dir=+1 would query ~55 samples before seeing 90 m straight ahead.)
    expect(originRayCalls).toBe(2 + 3 + 120);
  });

  it('skips the +u slope sample when the +s gradient already exceeds MAX_GRADIENT', () => {
    const { spec: baseSpec, from } = smallRing();
    const spec = { ...baseSpec, widthM: 200 };
    let sampledPlusU = false;
    const probeHeight = (ts0: number, s: number, u: number): number => {
      const ds = deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM);
      if (Math.abs(ds) < 1e-6 && Math.abs(u) < 1e-6) return 20;
      if (Math.abs(ds - 5) < 1e-6 && Math.abs(u) < 1e-6) return 30; // gradient = 2.0 > 0.35
      if (Math.abs(ds) < 1e-6 && Math.abs(u - 5) < 1e-6) {
        sampledPlusU = true;
        return 20;
      }
      // Make neighbor at s = 375 flat and open so search terminates in square k = 0.
      if (Math.abs(ds - 375) <= 6 && Math.abs(u) <= 6) return 20;
      return -10;
    };
    openStart(
      spec,
      flatSweep(() => 20),
      from,
      0,
      probeHeight,
    );
    expect(sampledPlusU).toBe(false);
  });

  it('does not re-probe the 25 overlapping inner-grid cells on outer search squares', () => {
    const { spec, from } = smallRing();
    const originHits = new Map<string, number>();
    const probeHeight = (ts0: number, s: number, u: number): number => {
      const ds = deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM);
      // Every cell is submerged until k = 1 outer ring (|ds| = 12000), so no slope or ray probes fire
      // inside [-3000, 3000] and each candidate grid coordinate should be visited at most once.
      if (Math.abs(ds) <= 3000 && Math.abs(u) <= 3000) {
        const key = `${Math.round(ds)},${Math.round(u)}`;
        originHits.set(key, (originHits.get(key) ?? 0) + 1);
        return -10;
      }
      if (Math.abs(ds - 12000) <= 6 && Math.abs(u) <= 6) return 20;
      return -10;
    };
    openStart(
      spec,
      flatSweep(() => 20),
      from,
      0,
      probeHeight,
    );
    expect(originHits.size).toBe(17 * 17);
    for (const count of originHits.values()) {
      expect(count).toBe(1);
    }
  });

  it('matches an exhaustive unpruned scan order on uneven terrain', () => {
    const { spec: baseSpec, from } = smallRing();
    const spec = { ...baseSpec, widthM: 8000 };
    const heightAt = (ts0: number, s: number, u: number): number => {
      const ds = deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM);
      // Gentle base hills with localized tall spires obstructing specific fine angles/distances.
      const dist = Math.hypot(ds - 750, u - 375);
      if (Math.hypot(ds - 110, u) < 25) return 80;
      if (Math.hypot(ds + 160, u) < 25) return 80;
      return 15 + Math.sin(ds * 0.0007) * 4 + (dist < 40 ? 2 : 0);
    };
    const ground = flatSweep(heightAt);
    const twoPhase = openStart(spec, ground, from, 0, heightAt);
    const direct = openStart(spec, ground, from, 0);
    expect(twoPhase).toEqual(direct);
    expect(twoPhase.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
  });

  it('emits throttled boot.start-view.progress events when main-thread search exceeds 3 slices', async () => {
    const { spec, from } = smallRing();
    let fakeNow = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      fakeNow += 5; // Exceed SLICE_MS (4 ms) on every check so progress triggers quickly.
      return fakeNow;
    });
    const events: Array<{ name: string; data: unknown }> = [];
    vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      events.push({ name, data });
    });
    await findStartPlaceOnMain(spec, { pos: from, look: [0, 0] }, false);
    const progress = events.filter((e) => e.name === 'boot.start-view.progress');
    expect(progress.length).toBeGreaterThan(0);
    const first = progress[0]?.data as { slices: number; busyMs: number; elapsedMs: number };
    expect(first.slices).toBe(4);
    expect(first.busyMs).toBeGreaterThanOrEqual(0);
    expect(first.elapsedMs).toBeGreaterThanOrEqual(first.busyMs);
  });
});

describe('collectOverlooks (#296)', () => {
  it('returns deterministic spatially separated open vistas including across the ts0 = 0 seam', () => {
    const { spec } = smallRing();
    const from = fromAbsS(spec.circumferenceM - 10, spec.circumferenceM, 0, 0);
    const ground = flatSweep(() => 25);
    const overlooks = collectOverlooks(spec, ground, from, 0, () => 25, {
      count: 5,
      minSeparationM: 2000,
    });
    expect(overlooks).toHaveLength(5);
    for (let i = 0; i < overlooks.length; i++) {
      const a = overlooks[i];
      if (!a) continue;
      expect(a.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
      for (let j = i + 1; j < overlooks.length; j++) {
        const b = overlooks[j];
        if (!b) continue;
        const dist = Math.hypot(deltaPosS(a.pos, b.pos, spec.circumferenceM), a.pos.u - b.pos.u);
        expect(dist).toBeGreaterThanOrEqual(2000);
      }
    }
    expect(
      collectOverlooks(spec, ground, from, 0, () => 25, { count: 5, minSeparationM: 2000 }),
    ).toEqual(overlooks);
  });

  it('deduplicates opposite viewing directions at the same grid spot even when minSeparationM is 0', () => {
    const { spec, from } = smallRing();
    const ground = flatSweep(() => 20);
    const overlooks = collectOverlooks(spec, ground, from, 0, () => 20, {
      count: 4,
      minSeparationM: 0,
    });
    expect(overlooks).toHaveLength(4);
    const coords = new Set(overlooks.map((v) => `${v.pos.ts0}:${v.pos.s}:${v.pos.u}`));
    expect(coords.size).toBe(4);
  });

  it('handles zero/non-finite counts and falls back to the best verified dry spot when boxed in', () => {
    const { spec: baseSpec, from } = smallRing();
    const spec = { ...baseSpec, widthM: 1200 };
    const ground = flatSweep(() => 20);
    expect(collectOverlooks(spec, ground, from, 0, undefined, { count: 0 })).toEqual([]);
    expect(collectOverlooks(spec, ground, from, 0, undefined, { count: Number.NaN })).toEqual([]);

    const boxed = flatSweep((ts0, s, u) => {
      const dist = Math.hypot(deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM), u);
      if (dist <= 6) return 20;
      if (dist >= 15 && dist <= 30) return 120; // Crater wall enclosing (0, 0) in every direction.
      return -10; // Submerged elsewhere so (0, 0) is the sole walkable dry spot.
    });
    const fallback = collectOverlooks(spec, boxed, from, 0, boxed.heightAt, {
      count: 3,
      maxSquares: 1,
    });
    expect(fallback).toHaveLength(1);
    expect(fallback[0]?.pos.h).toBe(20);
    expect(fallback[0]?.horizonRad).toBeGreaterThan(OPEN_RAD);

    // Entirely submerged ring returns [] instead of an unverified anchor position.
    const ocean = flatSweep(() => -20);
    expect(collectOverlooks(spec, ocean, from, 0, ocean.heightAt, { maxSquares: 1 })).toEqual([]);
    expect(collectOverlooks(spec, ocean, from, 0, undefined, { maxSquares: 1 })).toEqual([]);
  });

  it('recomputes per-square nearness for cached overlapping blocked candidates across squares', () => {
    const { spec: baseSpec, from } = smallRing();
    // widthM = 8000 causes k=0 (half=3000) to expand into k=1 (half=12000 > 8000) before blocked fallback.
    const spec = { ...baseSpec, widthM: 8000 };
    const eye = 20 + 1.7;
    const wallNear = eye + 20 * Math.tan(0.2); // horizon = 0.200 rad at d = 20 m around s = 1500 m
    const wallFar = eye + 20 * Math.tan(0.197); // horizon = 0.197 rad at d = 20 m around s = 6000 m
    const heightAt = (ts0: number, s: number, u: number): number => {
      const ds = deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM);
      const dNear = Math.hypot(ds - 1500, u);
      if (dNear <= 6) return 20;
      if (dNear >= 15 && dNear <= 25) return wallNear;
      const dFar = Math.hypot(ds - 6000, u);
      if (dFar <= 6) return 20;
      if (dFar >= 15 && dFar <= 25) return wallFar;
      return -10;
    };
    const probeHits = new Map<number, number>();
    const countedProbe = (ts0: number, s: number, u: number): number => {
      const ds = deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM);
      if (Math.abs(u) < 1e-6 && (Math.abs(ds - 1500) < 1e-6 || Math.abs(ds - 6000) < 1e-6)) {
        const key = Math.round(ds);
        probeHits.set(key, (probeHits.get(key) ?? 0) + 1);
      }
      return heightAt(ts0, s, u);
    };
    const ground = flatSweep(heightAt);
    const twoPhase = openStart(spec, ground, from, 0, countedProbe);
    const direct = openStart(spec, ground, from, 0);
    // Revisited in square 1 (i = 1, nearness = 0.002182), s = 1500 scores ~1.202182 < s = 6000 (~1.205727).
    expect(deltaPosS(from, twoPhase.pos, spec.circumferenceM)).toBeCloseTo(1500, 6);
    expect(deltaPosS(from, direct.pos, spec.circumferenceM)).toBeCloseTo(1500, 6);
    expect(probeHits.get(1500)).toBe(1);
    expect(probeHits.get(6000)).toBe(1);
  });

  it('retains probe-open candidates blocked on carved ground with full rescanned horizon fallback', () => {
    const { spec: baseSpec, from } = smallRing();
    const spec = { ...baseSpec, widthM: 1200 };
    const eye = 20 + 1.7;
    // Coarse bin d = 20 m rises to 0.15 rad (triggers early exit); fine bin d = 10 m rises higher to 0.45 rad.
    const coarseWall = eye + 20 * Math.tan(0.15);
    const tallFineWall = eye + 10 * Math.tan(0.45);
    const carved = flatSweep((ts0, s, u) => {
      const ds = deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM);
      const dSpot = Math.hypot(ds - 750, u);
      if (dSpot <= 6) return 20;
      if (dSpot >= 9 && dSpot <= 11) return tallFineWall;
      if (dSpot >= 18 && dSpot <= 22) return coarseWall;
      return -10;
    });
    const fallback = collectOverlooks(spec, carved, from, 0, () => 20, {
      count: 3,
      maxSquares: 1,
    });
    const [only] = fallback;
    expect(fallback).toHaveLength(1);
    expect(only).toBeDefined();
    if (only) {
      expect(deltaPosS(from, only.pos, spec.circumferenceM)).toBeCloseTo(750, 6);
      expect(only.horizonRad).toBeCloseTo(0.45, 5);
    }
  });

  it('collects multiple separated carved-open overlooks discovered during blocked fallback', () => {
    const { spec: baseSpec, from } = smallRing();
    const spec = { ...baseSpec, widthM: 1200 };
    const centers = [-2250, 0, 2250];
    const probeBlocked = (ts0: number, s: number, u: number): number => {
      const ds = deltaPosS(from, { ts0, s, u, h: 0 }, spec.circumferenceM);
      for (const center of centers) {
        const d = Math.hypot(ds - center, u);
        if (d <= 6) return 20;
        if (d >= 15 && d <= 25) return 120; // Uncarved ridge blocks every spot.
      }
      return -10;
    };
    const carvedOpen = flatSweep(() => 20);
    const overlooks = collectOverlooks(spec, carvedOpen, from, 0, probeBlocked, {
      count: 3,
      minSeparationM: 2000,
      maxSquares: 1,
    });
    expect(overlooks).toHaveLength(3);
    for (const v of overlooks) {
      expect(v.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
    }
  });

  it('finds multiple separated open overlooks on a real generated small ring', () => {
    const { spec, from } = smallRing();
    const overlooks = collectOverlooksForRing(spec, from, { count: 3, minSeparationM: 2000 });
    expect(overlooks.length).toBeGreaterThanOrEqual(2);
    for (const v of overlooks) {
      expect(v.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
    }
  });
});

describe('pickNextOverlookIndex and attachNextOverlook (#296)', () => {
  it('skips the current overlook when picking the first hop across the ring seam', () => {
    const c = 262_144;
    const views = [stubView(c - 10, 0, 20, c), stubView(2500, 0, 30, c), stubView(5000, 0, 40, c)];
    expect(pickNextOverlookIndex([], null, -1, c)).toBe(-1);
    expect(pickNextOverlookIndex(views.slice(0, 1), views[0]?.pos, -1, c)).toBe(0);
    expect(pickNextOverlookIndex(views, fromAbsS(5, c, 0, 20), -1, c, 50)).toBe(1);
    expect(pickNextOverlookIndex(views, views[1]?.pos, 1, c, 50)).toBe(2);
    expect(pickNextOverlookIndex(views, views[2]?.pos, 2, c, 50)).toBe(0);
  });

  it('lazily collects overlooks on click or G shortcut, ignores editable focus, and cleans up on dispose', async () => {
    const { spec } = smallRing();
    const c = spec.circumferenceM;
    const firstView = stubView(0, 0, 10, c, 0);
    const secondView = stubView(3000, 100, 42, c, Math.PI);
    const views = [firstView, secondView];
    const sent: MainToSim[] = [];
    let currentPos: RingPos = fromAbsS(0, c, 0, 10 + EYE_HEIGHT_M);
    const clickHandlers: Array<() => void> = [];
    const keyHandlers: Array<(ev: KeyboardEvent) => void> = [];
    let removed = false;
    const fakeBtn = {
      type: '',
      dataset: {} as Record<string, string>,
      textContent: '',
      disabled: false,
      style: { cssText: '' },
      attrs: new Map<string, string>(),
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v);
      },
      addEventListener(type: string, fn: () => void) {
        if (type === 'click') clickHandlers.push(fn);
      },
      remove() {
        removed = true;
      },
    };
    vi.stubGlobal('document', {
      createElement: () => fakeBtn,
      body: { append: vi.fn() },
    });
    vi.stubGlobal('window', {
      addEventListener(type: string, fn: (ev: KeyboardEvent) => void) {
        if (type === 'keydown') keyHandlers.push(fn);
      },
      removeEventListener(type: string, fn: (ev: KeyboardEvent) => void) {
        if (type === 'keydown') {
          const i = keyHandlers.indexOf(fn);
          if (i >= 0) keyHandlers.splice(i, 1);
        }
      },
    });
    const collect = vi.fn(async () => views);
    const app = {
      spec,
      started: Promise.resolve(true),
      sim: {
        send(msg: MainToSim) {
          sent.push(msg);
          if (msg.type === 'teleport') currentPos = msg.pos;
        },
      },
      readLiveView: () => ({ tick: 1, pos: currentPos, look: [0, 0] as const }),
    } as unknown as App;

    const detach = attachNextOverlook(app, { collect });
    await Promise.resolve();
    await Promise.resolve();
    expect(collect).not.toHaveBeenCalled();

    // Ignored when focus is inside an input field.
    keyHandlers[0]?.({
      key: 'g',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: { tagName: 'INPUT' },
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(collect).not.toHaveBeenCalled();

    // First hop collects lazily and skips view 0 (already standing there) to land on view 1.
    clickHandlers[0]?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(collect).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([
      { v: 1, type: 'setMode', mode: 'walk' },
      {
        v: 1,
        type: 'teleport',
        pos: { ...secondView.pos, h: 42 + EYE_HEIGHT_M },
        look: [Math.PI, 0.14],
      },
    ]);
    expect(fakeBtn.textContent).toBe('Next overlook 2/2 (G)');

    // Second hop via G reuses cached list and wraps to view 0.
    const preventDefault = vi.fn();
    keyHandlers[0]?.({
      key: 'G',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: null,
      preventDefault,
    } as unknown as KeyboardEvent);
    await Promise.resolve();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(sent[sent.length - 1]).toEqual({
      v: 1,
      type: 'teleport',
      pos: { ...firstView.pos, h: 10 + EYE_HEIGHT_M },
      look: [0, 0.14],
    });

    detach();
    expect(removed).toBe(true);
    expect(keyHandlers).toHaveLength(0);
  });

  it('aborts pending collection, clears cached overlooks on onRingChange, and allows G from checkbox input (#917)', async () => {
    const { spec: specA } = smallRing();
    const { spec: specB } = buildRing('second-vista', { ringClass: 'orbital' });
    const clickHandlers: Array<() => void> = [];
    const keyHandlers: Array<(ev: KeyboardEvent) => void> = [];
    const fakeBtn = {
      type: '',
      dataset: {} as Record<string, string>,
      textContent: '',
      disabled: false,
      style: { cssText: '' },
      attrs: new Map<string, string>(),
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v);
      },
      addEventListener(type: string, fn: () => void) {
        if (type === 'click') clickHandlers.push(fn);
      },
      remove() {},
    };
    vi.stubGlobal('document', {
      createElement: () => fakeBtn,
      body: { append: vi.fn() },
    });
    vi.stubGlobal('window', {
      addEventListener(type: string, fn: (ev: KeyboardEvent) => void) {
        if (type === 'keydown') keyHandlers.push(fn);
      },
      removeEventListener(type: string, fn: (ev: KeyboardEvent) => void) {
        if (type === 'keydown') {
          const i = keyHandlers.indexOf(fn);
          if (i >= 0) keyHandlers.splice(i, 1);
        }
      },
    });
    const ringListeners = new Set<(next: unknown) => void>();
    const collectSignals: AbortSignal[] = [];
    const collect = vi.fn(
      async (s: typeof specA, _from: RingPos, _opts: unknown, signal: AbortSignal) => {
        collectSignals.push(signal);
        return [stubView(1000, 0, 20, s.circumferenceM, 0)];
      },
    );
    const sent: MainToSim[] = [];
    const app = {
      spec: specA,
      started: Promise.resolve(true),
      sim: {
        send(msg: MainToSim) {
          sent.push(msg);
        },
      },
      readLiveView: () => ({
        tick: 1,
        pos: fromAbsS(0, specA.circumferenceM, 0, 10),
        look: [0, 0] as const,
      }),
      onRingChange(fn: (next: unknown) => void) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App & { spec: typeof specA };

    const detach = attachNextOverlook(app, { collect });
    await Promise.resolve();
    await Promise.resolve();

    // Checkbox control focus must allow pressing G to collect & hop cleanly.
    const preventDefault = vi.fn();
    keyHandlers[0]?.({
      key: 'g',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: { tagName: 'INPUT', type: 'checkbox' },
      preventDefault,
    } as unknown as KeyboardEvent);
    await Promise.resolve();
    await Promise.resolve();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(fakeBtn.textContent).toBe('Next overlook 1/1 (G)');

    // Live ring swap must immediately reset cached label and recompute on next hop.
    app.spec = specB;
    for (const fn of ringListeners) fn({ spec: specB });
    expect(fakeBtn.textContent).toBe('Next overlook (G)');
    clickHandlers[0]?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(collect).toHaveBeenCalledTimes(2);
    expect(collect.mock.calls[1]?.[0]).toBe(specB);

    detach();
    expect(ringListeners.size).toBe(0);
    vi.unstubAllGlobals();
  });

  it('guards degenerate RingSpec, non-finite/extreme ts0 coordinates, and overflow-safe minSeparationM', () => {
    const { spec } = smallRing();
    const ground = flatSweep(() => 10);

    // Degenerate dimensions & NaN origin return safe results instead of throwing fromabsS RangeError.
    expect(
      collectOverlooks(
        { ...spec, radiusM: 0, circumferenceM: -1 },
        ground,
        { ts0: 0, s: 0, u: 0, h: 0 },
        0,
      ),
    ).toEqual([]);
    expect(
      collectOverlooks(spec, ground, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, Number.NaN),
    ).toEqual([]);

    const badOpen = openStart(
      { ...spec, circumferenceM: 0 },
      ground,
      { ts0: 0, s: 0, u: 0, h: 0 },
      0,
    );
    expect(Number.isFinite(badOpen.pos.ts0)).toBe(true);

    // Large ts0 wraps modulo ring circumference cleanly without Infinity overflow.
    const wrapped = collectOverlooks(
      spec,
      ground,
      { ts0: 1e305, s: 12, u: 0, h: 0 },
      Number.NaN,
      () => 10,
      { count: 2, minSeparationM: 1e200, maxSquares: 2 },
    );
    expect(wrapped.length).toBe(1);
    expect(Number.isFinite(wrapped[0]?.pos.ts0)).toBe(true);

    const sanitized = applyStartView(
      {
        look: [0, 0],
        pos: { ts0: 1, s: 2, u: 3, h: 4 },
      },
      {
        pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
        look: [Number.NaN, Number.POSITIVE_INFINITY],
        horizonRad: 0,
      },
      false,
    );
    expect(sanitized.pos).toEqual({ ts0: 1, s: 2, u: 3, h: 0 });
    expect(Number.isFinite(sanitized.look[0])).toBe(true);
    expect(Number.isFinite(sanitized.look[1])).toBe(true);
  });
});
