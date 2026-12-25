import { describe, expect, it } from 'vitest';
import {
  DynamicResolution,
  type DynResFloorInfo,
  type DynResOptions,
  type DynResStepInfo,
} from './dynres.ts';

/** Deterministic noise (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Trace {
  scales: number[];
  /** Frame index of each change of scale, and its direction (-1 down, +1 up). */
  changes: { frame: number; dir: number }[];
}

/**
 * Drives a controller the way the frame loop does: one `frame()` per frame, and a GPU
 * time for one frame in four, two frames late, as GpuTimer reports them.
 * `gpuMs(frame, scale)` is the synthetic load.
 */
function run(
  dyn: DynamicResolution,
  frames: number,
  gpuMs: (frame: number, scale: number) => number,
  startFrame = 0,
): Trace {
  const scales: number[] = [];
  const changes: Trace['changes'] = [];
  const pending: { at: number; ms: number }[] = [];
  let prev = dyn.scale;
  for (let f = startFrame; f < startFrame + frames; f++) {
    while (pending.length > 0 && (pending[0] as { at: number }).at <= f) {
      dyn.addGpuSample((pending.shift() as { ms: number }).ms);
    }
    const s = dyn.frame(16.7);
    if (s !== prev) {
      changes.push({ frame: f, dir: Math.sign(s - prev) });
      prev = s;
    }
    scales.push(s);
    if (f % 4 === 0) pending.push({ at: f + 2, ms: gpuMs(f, s) });
  }
  return { scales, changes };
}

/** Direction changes: a step up after a step down, or the other way round. */
function reversals(changes: Trace['changes']): number {
  let n = 0;
  for (let i = 1; i < changes.length; i++) {
    if ((changes[i] as { dir: number }).dir !== (changes[i - 1] as { dir: number }).dir) n++;
  }
  return n;
}

const LAPTOP: DynResOptions = { min: 0.6, max: 0.75, budgetMs: 8 };
const HERO: DynResOptions = { min: 0.75, max: 1, budgetMs: 12 };

/**
 * A GPU load: `fixedMs` that does not depend on resolution plus `pixelMs` at scale 1,
 * with +-`noise` uniform noise on every sample and one sample in 40 a spike of 2.5x.
 */
function load(fixedMs: number, pixelMs: number, noise: number, seed: number) {
  const r = rng(seed);
  return (_f: number, scale: number): number => {
    const base = fixedMs + pixelMs * scale * scale;
    const n = 1 + (r() * 2 - 1) * noise;
    const spike = r() < 0.025 ? 2.5 : 1;
    return base * n * spike;
  };
}

describe('DynamicResolution', () => {
  it('starts at the top of the tier and stays inside its limits', () => {
    const d = new DynamicResolution(LAPTOP);
    expect(d.scale).toBe(0.75);
    const t = run(d, 3000, load(2, 40, 0.1, 1));
    for (const s of t.scales) {
      expect(s).toBeGreaterThanOrEqual(0.6);
      expect(s).toBeLessThanOrEqual(0.75);
    }
    expect(d.scale).toBe(0.6);
  });

  it('reports fixed GPU cost on the first settled window after a severe cut', () => {
    const reports: DynResFloorInfo[] = [];
    const d = new DynamicResolution({ ...HERO, onFloorOverBudget: (info) => reports.push(info) });
    run(d, 30, load(45, 1, 0, 1));
    expect(d.scale).toBe(HERO.min);
    expect(reports).toHaveLength(0);
    run(d, 30, load(45, 1, 0, 1));
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ scale: HERO.min, streak: 1 });
    run(d, 90, load(45, 1, 0, 1));
    expect(reports).toHaveLength(1);
  });

  it('confirms both audit floors before 8 seconds at one timestamp per four frames', () => {
    let now = 3800 - 30 * 35.7;
    const decisions: number[] = [];
    for (const [opts, first, settled] of [
      [HERO, 35.7, 46.1],
      [LAPTOP, 20.8, 21.9],
    ] as const) {
      const d = new DynamicResolution({ ...opts, onFloorOverBudget: () => decisions.push(now) });
      for (let frame = 0; frame < 120 && !d.floorOverBudgetStreak; frame++) {
        const ms = d.atFloor ? settled : first;
        now += ms;
        if (frame % 4 === 3) d.addGpuSample(ms);
        d.frame();
      }
    }
    expect(decisions).toHaveLength(2);
    expect(now).toBeLessThan(8000);
  });

  it('restores the run on flat GPU times, backs off, and breaks hold for late frames', () => {
    const steps: DynResStepInfo[] = [];
    const d = new DynamicResolution({ ...HERO, onStep: (s) => steps.push(s) });
    const cuts: number[] = [];
    for (let f = 0; f < 1200; f++) {
      d.recordSize(Math.round(2560 * d.scale) * Math.round(1440 * d.scale));
      if (f % 4 === 0) d.addGpuSample(12.2);
      const before = d.scale;
      if (d.frame(f % 30 === 15 ? 35 : 16.7) < before && before === 1) cuts.push(f);
    }
    expect(steps[2]).toMatchObject({ from: 0.9, to: 1, intervalP95Ms: 16.7 });
    expect(cuts).toEqual([29, 269, 689]);
    expect(d.scale).toBe(1);
    for (let f = 0; f < 60; f++) {
      d.addGpuSample(12.2);
      d.frame(25);
    }
    expect(d.scale).toBeLessThan(1);
  });

  it('does not infer savings from the requested scale when sizing removed fewer pixels', () => {
    const d = new DynamicResolution(LAPTOP);
    for (let f = 0; f < 60; f++) {
      d.recordSize(f < 30 ? 330_000 : 307_200, f >= 30 ? 0.72 : 0);
      d.addGpuSample(8.2);
      d.frame(16.7);
    }
    expect(d.steps).toEqual([1, 0]);
    expect(d.atFloor).toBe(true);
  });

  it('recovers from a severe cut without stepping through equivalent mobile sizes', () => {
    const d = new DynamicResolution(LAPTOP);
    run(d, 30, () => 30);
    expect(d.scale).toBe(0.6);
    d.recordSize(307_200, 0.71);
    run(d, 30, () => 2);
    expect(d.scale).toBe(0.75);
    expect(d.steps).toEqual([1, 1]);
  });

  it('keeps useful cuts and reports an ineffective late cut at the floor immediately', () => {
    const reports: DynResFloorInfo[] = [];
    const d = new DynamicResolution({ ...LAPTOP, onFloorOverBudget: (s) => reports.push(s) });
    for (let f = 0; f < 120; f++) {
      d.recordSize(Math.round(1e6 * d.scale ** 2));
      d.addGpuSample(f < 30 ? 11 : 10);
      d.frame(f < 60 ? 16 : 22);
    }
    expect(d.steps).toEqual([3, 0]);
    expect(reports[0]).toMatchObject({ streak: 1 });
  });

  it('uses the steps of the tier exactly near budget without size feedback', () => {
    const seen = new Set<number>();
    const d = new DynamicResolution(HERO);
    for (const s of run(d, 2000, load(15, 0, 0, 1)).scales) seen.add(s);
    expect([...seen].sort()).toEqual(
      [0.75, 0.8, 0.85, 0.9, 0.95, 1].map((v) => expect.closeTo(v, 12)),
    );
    const l = new DynamicResolution(LAPTOP);
    const seenL = new Set<number>();
    for (const s of run(l, 2000, load(10, 0, 0, 1)).scales) seenL.add(s);
    expect([...seenL].sort()).toEqual([0.6, 0.65, 0.7, 0.75].map((v) => expect.closeTo(v, 12)));
  });

  it('steps at most once per 30 frames', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const d = new DynamicResolution(HERO);
      // The load swings every 400 frames so there are plenty of steps to check.
      const r = rng(seed);
      const t = run(d, 6000, (f, s) => {
        const heavy = Math.floor(f / 400) % 2 === 0;
        return (heavy ? 16 : 6) * s * s * (0.9 + 0.2 * r());
      });
      expect(t.changes.length).toBeGreaterThan(10);
      expect((t.changes[0] as { frame: number }).frame).toBeGreaterThanOrEqual(29);
      for (let i = 1; i < t.changes.length; i++) {
        const gap =
          (t.changes[i] as { frame: number }).frame - (t.changes[i - 1] as { frame: number }).frame;
        expect(gap).toBeGreaterThanOrEqual(30);
      }
      // One step at a time.
      let largest = 0;
      for (let i = 1; i < t.scales.length; i++) {
        largest = Math.max(
          largest,
          Math.abs((t.scales[i] as number) - (t.scales[i - 1] as number)),
        );
      }
      expect(largest).toBeLessThan(0.0501);
    }
  });

  it('never oscillates on a steady load with noisy samples', () => {
    // Every mix of fixed and per-pixel cost, from far under budget to far over, with
    // 12% noise and spikes: the scale walks one way to where it settles and stays.
    let cases = 0;
    for (const opts of [LAPTOP, HERO]) {
      for (const fixedShare of [0, 0.3, 0.6]) {
        for (let k = 0; k <= 40; k++) {
          // Time at the top scale, as a fraction of the budget: 0.5 to 2.5.
          const atTop = 0.5 + k * 0.05;
          const total = atTop * opts.budgetMs;
          const fixedMs = total * fixedShare;
          const pixelMs = (total - fixedMs) / (opts.max * opts.max);
          for (let seed = 1; seed <= 5; seed++) {
            const d = new DynamicResolution(opts);
            const t = run(d, 6000, load(fixedMs, pixelMs, 0.12, seed * 7919 + k));
            expect(
              reversals(t.changes),
              `tier ${opts.max} fixed ${fixedShare} load ${atTop.toFixed(2)} seed ${seed}: ${JSON.stringify(t.changes)}`,
            ).toBe(0);
            // One way only, so never more steps than the tier has. (A load right on a
            // threshold may take its last step late; that is a decision, not a wobble.)
            expect(t.changes.length).toBeLessThanOrEqual(Math.round((opts.max - opts.min) / 0.05));
            cases++;
          }
        }
      }
    }
    expect(cases).toBe(2 * 3 * 41 * 5);
  });

  it('never oscillates when it starts from the bottom either', () => {
    for (const opts of [LAPTOP, HERO]) {
      for (let k = 0; k <= 40; k++) {
        const total = (0.5 + k * 0.05) * opts.budgetMs;
        const pixelMs = (total * 0.8) / (opts.max * opts.max);
        const d = new DynamicResolution({ ...opts, initial: opts.min });
        expect(d.scale).toBe(opts.min);
        const t = run(d, 6000, load(total * 0.2, pixelMs, 0.12, 31 + k));
        expect(reversals(t.changes), `load ${k}: ${JSON.stringify(t.changes)}`).toBe(0);
      }
    }
  });

  it('holds the budget where the tier can, and uses the resolution it can afford', () => {
    for (const opts of [LAPTOP, HERO]) {
      for (let k = 0; k <= 30; k++) {
        const atTop = 0.5 + k * 0.05;
        const pixelMs = (atTop * opts.budgetMs) / (opts.max * opts.max);
        const d = new DynamicResolution(opts);
        run(d, 4000, load(0, pixelMs, 0.05, 99 + k));
        const settled = pixelMs * d.scale * d.scale;
        const atMin = pixelMs * opts.min * opts.min;
        if (atMin <= opts.budgetMs * 0.9) {
          // Reachable: the settled time is inside the budget (5% noise allowed for).
          expect(settled, `load ${atTop.toFixed(2)}`).toBeLessThanOrEqual(opts.budgetMs * 1.05);
        } else {
          expect(d.scale).toBe(opts.min);
        }
        // Not lower than it needs to be: one step up would not have been clearly affordable.
        if (d.scale < opts.max) {
          const up = Math.min(opts.max, d.scale + 0.05);
          expect(pixelMs * up * up, `load ${atTop.toFixed(2)}`).toBeGreaterThan(
            opts.budgetMs * 0.8 * 0.9,
          );
        }
      }
    }
  });

  it('follows a load that changes, one way each time', () => {
    const d = new DynamicResolution(HERO);
    const light = load(1, 6, 0.1, 5);
    const heavy = load(1, 20, 0.1, 6);
    const a = run(d, 1500, light, 0);
    expect(a.changes.length).toBe(0);
    expect(d.scale).toBe(1);
    const b = run(d, 1500, heavy, 1500);
    expect(b.changes.length).toBeGreaterThan(0);
    expect(b.changes.every((c) => c.dir === -1)).toBe(true);
    expect(d.scale).toBeLessThan(0.8);
    const c = run(d, 1500, light, 3000);
    expect(c.changes.length).toBeGreaterThan(0);
    expect(c.changes.every((ch) => ch.dir === 1)).toBe(true);
    expect(d.scale).toBe(1);
    expect(d.steps[0]).toBe(b.changes.length);
    expect(d.steps[1]).toBe(c.changes.length);
  });

  it('ignores a single long frame', () => {
    const d = new DynamicResolution(HERO);
    const t = run(d, 1200, (f) => (f === 400 ? 200 : 6));
    expect(t.changes.length).toBe(0);
  });

  it('throws samples away that were measured before the last step settled', () => {
    const d = new DynamicResolution({ ...HERO, minSamples: 1, settleFrames: 6 });
    // Over budget: steps down at frame 30.
    for (let f = 0; f < 30; f++) {
      d.addGpuSample(17);
      d.frame();
    }
    expect(d.scale).toBeCloseTo(0.95, 12);
    // Late samples from the old scale keep arriving for a few frames, then cheap ones.
    for (let f = 0; f < 6; f++) {
      d.addGpuSample(20);
      d.frame();
    }
    for (let f = 0; f < 24; f++) {
      d.addGpuSample(2);
      d.frame();
    }
    // Had the stale 20 ms samples counted, it would have stepped down again.
    expect(d.scale).toBeCloseTo(1, 12);
  });

  it('without GPU times it steps down on missed intervals and recovers cautiously on sustained headroom (#6297)', () => {
    const slow = new DynamicResolution(LAPTOP);
    for (let f = 0; f < 600; f++) slow.frame(33.3);
    expect(slow.usesGpuTime).toBe(false);
    expect(slow.scale).toBe(0.6);
    expect(slow.steps).toEqual([3, 0]);
    // After sustained clean intervals (60 Hz 16.7 ms or faster), scale steps up cautiously
    // instead of remaining permanently locked at the floor when timestamp-query is absent.
    for (let f = 0; f < 600; f++) slow.frame(16.7);
    expect(slow.scale).toBeGreaterThan(0.6);
    expect(slow.steps[1]).toBeGreaterThan(0);

    // If stepping up causes a missed frame immediately, exponential probe hold prevents oscillation.
    const probeBackoff = new DynamicResolution(LAPTOP);
    for (let f = 0; f < 120; f++) probeBackoff.frame(33.3);
    expect(probeBackoff.scale).toBe(0.6);
    // 6 clean intervals (180 frames) trigger first step up (0.6 -> 0.65).
    for (let f = 0; f < 180; f++) probeBackoff.frame(16.7);
    expect(probeBackoff.scale).toBeCloseTo(0.65, 9);
    // Immediate miss reverts cleanly (0.65 -> 0.60) and doubles hold to 12 intervals (360 frames).
    for (let f = 0; f < 30; f++) probeBackoff.frame(33.3);
    expect(probeBackoff.scale).toBe(0.6);
    for (let f = 0; f < 240; f++) probeBackoff.frame(16.7);
    expect(probeBackoff.scale).toBe(0.6);
    for (let f = 0; f < 150; f++) probeBackoff.frame(16.7);
    expect(probeBackoff.scale).toBeCloseTo(0.65, 9);

    const fine = new DynamicResolution(LAPTOP);
    const r = rng(3);
    for (let f = 0; f < 2000; f++) fine.frame(16.7 + (r() - 0.5) * 2);
    expect(fine.scale).toBe(0.75);

    // A hidden tab's one long interval is not a slow frame.
    const paused = new DynamicResolution(LAPTOP);
    for (let f = 0; f < 600; f++) paused.frame(f % 50 === 0 ? 4000 : 16.7);
    expect(paused.scale).toBe(0.75);

    // No interval given at all: nothing to go on.
    const blind = new DynamicResolution(LAPTOP);
    for (let f = 0; f < 600; f++) blind.frame();
    expect(blind.scale).toBe(0.75);
  });

  it('switches to GPU time as soon as one arrives', () => {
    const d = new DynamicResolution(HERO);
    for (let f = 0; f < 20; f++) d.frame(40);
    d.addGpuSample(3);
    expect(d.usesGpuTime).toBe(true);
    // The slow intervals gathered before are dropped; cheap GPU frames keep it at the top.
    for (let f = 0; f < 200; f++) {
      d.addGpuSample(3);
      d.frame(40);
    }
    expect(d.scale).toBe(1);
  });

  it('reset goes back to the top and measures again', () => {
    const d = new DynamicResolution(HERO);
    run(d, 1000, load(0, 30, 0.05, 1));
    expect(d.scale).toBe(0.75);
    d.reset();
    expect(d.scale).toBe(1);
    expect(d.frame()).toBe(1);
    d.reset(0.85);
    expect(d.scale).toBeCloseTo(0.85, 12);
  });

  it('rejects limits that make no sense, ignores bad samples, and guards non-finite options/resets', () => {
    expect(() => new DynamicResolution({ min: 0, max: 1, budgetMs: 8 })).toThrow(RangeError);
    expect(() => new DynamicResolution({ min: 0.8, max: 0.7, budgetMs: 8 })).toThrow(RangeError);
    expect(() => new DynamicResolution({ min: 0.5, max: 1, budgetMs: 0 })).toThrow(RangeError);
    expect(() => new DynamicResolution({ ...HERO, upAt: 1, downAt: 1 })).toThrow(RangeError);
    expect(
      () => new DynamicResolution({ min: 0.5, max: Number.POSITIVE_INFINITY, budgetMs: 8 }),
    ).toThrow(RangeError);
    expect(
      () => new DynamicResolution({ min: 0.5, max: 1, budgetMs: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);
    expect(() => new DynamicResolution({ ...HERO, step: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );
    expect(() => new DynamicResolution({ min: 0.5, max: 1, budgetMs: 8, step: 1e-300 })).toThrow(
      RangeError,
    );
    expect(() => new DynamicResolution({ ...HERO, intervalFrames: Number.NaN })).toThrow(
      RangeError,
    );
    expect(() => new DynamicResolution({ ...HERO, settleFrames: Number.NaN })).toThrow(RangeError);
    expect(() => new DynamicResolution({ ...HERO, minSamples: Number.NaN })).toThrow(RangeError);
    expect(() => new DynamicResolution({ ...HERO, missedFrameMs: Number.NaN })).toThrow(RangeError);
    expect(() => new DynamicResolution({ ...HERO, downAt: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );

    const d = new DynamicResolution({ ...HERO, initial: Number.NaN });
    expect(d.scale).toBe(HERO.max);
    d.reset(Number.NaN);
    expect(d.scale).toBe(HERO.max);
    d.reset(Number.NEGATIVE_INFINITY);
    expect(d.scale).toBe(HERO.min);
    d.reset(Number.POSITIVE_INFINITY);
    expect(d.scale).toBe(HERO.max);

    d.addGpuSample(Number.NaN);
    d.addGpuSample(-1);
    d.addGpuSample(Number.POSITIVE_INFINITY);
    expect(d.usesGpuTime).toBe(false);
    // A tier with one scale never moves.
    const one = new DynamicResolution({ min: 1, max: 1, budgetMs: 8 });
    run(one, 500, load(0, 50, 0.1, 2));
    expect(one.scale).toBe(1);

    // Non-finite or non-positive mutated budgetMs holds steady instead of oscillating (#1000).
    const guarded = new DynamicResolution({ ...HERO, initial: 0.8 });
    for (const badBudget of [Number.NaN, 0, -5, Number.POSITIVE_INFINITY]) {
      guarded.budgetMs = badBudget;
      run(guarded, 40, load(0, 20, 0.1, 1));
      expect(guarded.scale).toBeCloseTo(0.8, 12);
    }
    expect(() => new DynamicResolution({ ...HERO, floorStreakToNotify: 0 })).toThrow(RangeError);
    expect(() => new DynamicResolution({ ...HERO, floorStreakToNotify: Number.NaN })).toThrow(
      RangeError,
    );
  });

  it('emits onStep on each scale change and onFloorOverBudget after two consecutive floor over-budget decisions (#4573)', () => {
    const steps: DynResStepInfo[] = [];
    const heavy: DynResFloorInfo[] = [];
    // HERO: 1.0 -> 0.95 -> 0.90 -> 0.85 -> 0.80 -> 0.75 (5 steps down at 30-frame intervals).
    const d = new DynamicResolution({
      ...HERO,
      tier: 'hero',
      minSamples: 6,
      settleFrames: 6,
      onStep: (s) => steps.push(s),
      onFloorOverBudget: (info) => heavy.push(info),
    });

    // 5 steps down from 1.0 to 0.75 at 18 ms GPU (~150 frames): must NOT fire floor event while still stepping!
    run(d, 155, () => 18, 0);
    expect(d.scale).toBeCloseTo(0.75, 12);
    expect(d.atFloor).toBe(true);
    expect(steps).toHaveLength(5);
    expect(steps[0]).toMatchObject({
      tier: 'hero',
      from: 1,
      to: 0.95,
      gpuMs: 18,
      budgetMs: 12,
      usesGpuTime: true,
    });
    expect(heavy).toHaveLength(0);
    expect(d.floorOverBudgetStreak).toBe(0);

    // Next 30-frame window at the floor (1st floor over-budget decision): streak = 1, still waits for confirmation!
    run(d, 30, () => 18, 155);
    expect(d.floorOverBudgetStreak).toBe(1);
    expect(heavy).toHaveLength(0);

    // Immediate next frame (not waiting 30 frames) must NOT fire streak = 2 prematurely.
    run(d, 10, () => 18, 185);
    expect(d.floorOverBudgetStreak).toBe(1);
    expect(heavy).toHaveLength(0);

    // Completing the 2nd spaced 30-frame window at floor fires onFloorOverBudget strictly once!
    run(d, 25, () => 18, 195);
    expect(d.floorOverBudgetStreak).toBe(2);
    expect(heavy).toHaveLength(1);
    expect(heavy[0]).toMatchObject({
      tier: 'hero',
      scale: 0.75,
      gpuMs: 18,
      statMs: 18,
      budgetMs: 12,
      usesGpuTime: true,
      streak: 2,
    });

    // Continued overload in the same episode does not spam duplicate floor events.
    run(d, 90, () => 18, 220);
    expect(heavy).toHaveLength(1);

    // Dropping below budget across enough timed samples resets the streak and re-arms overload reporting.
    run(d, 150, () => 7, 310);
    expect(d.floorOverBudgetStreak).toBe(0);
    run(d, 150, () => 18, 460);
    expect(heavy.length).toBeGreaterThanOrEqual(2);

    // reset() clears floor streak too.
    d.reset();
    expect(d.floorOverBudgetStreak).toBe(0);
    expect(d.atFloor).toBe(false);
  });

  it('fires onFloorOverBudget in frame-interval fallback mode when timestamp-query is absent and isolates throwing callbacks (#4573)', () => {
    const heavy: DynResFloorInfo[] = [];
    const d = new DynamicResolution({
      ...HERO,
      tier: 'hero',
      onStep: () => {
        throw new Error('step listener error');
      },
      onFloorOverBudget: (info) => {
        heavy.push(info);
        throw new Error('floor listener error');
      },
    });
    // Step 1.0 -> 0.75 (~150 frames), then two spaced 30-frame floor windows (~60 frames more).
    for (let f = 0; f < 240; f++) {
      d.frame(33.3);
    }
    expect(d.usesGpuTime).toBe(false);
    expect(d.atFloor).toBe(true);
    expect(heavy).toHaveLength(1);
    expect(heavy[0]).toMatchObject({
      tier: 'hero',
      scale: 0.75,
      gpuMs: 0,
      statMs: 33.3,
      usesGpuTime: false,
      streak: 2,
    });
  });

  it('dynamically updates GPU budget via setBudgetMs and resets floor overload streak (#4574)', () => {
    const heavy: DynResFloorInfo[] = [];
    const d = new DynamicResolution({
      ...HERO,
      tier: 'hero',
      onFloorOverBudget: (info) => heavy.push(info),
    });

    // 8 ms fits comfortably inside the 12 ms 60 Hz budget -> stays at 1.0.
    run(d, 60, () => 8, 0);
    expect(d.scale).toBe(1);

    // Invalid / no-op budgets leave the controller untouched.
    d.setBudgetMs(Number.NaN);
    d.setBudgetMs(0);
    d.setBudgetMs(-3);
    d.setBudgetMs(12);
    expect(d.budgetMs).toBe(12);

    // Tighten budget to 6.5 ms (full-rate 120 Hz): 8 ms now steps all the way to the 0.75 floor
    // and triggers one floor overload episode after 2 floor decisions.
    d.setBudgetMs(6.5);
    expect(d.budgetMs).toBe(6.5);
    run(d, 220, () => 8, 60);
    expect(d.scale).toBeCloseTo(0.75, 12);
    expect(heavy).toHaveLength(1);
    expect(heavy[0]?.budgetMs).toBe(6.5);
    expect(d.floorOverBudgetStreak).toBeGreaterThanOrEqual(2);

    // Restoring 12 ms (60 Hz / half-rate) clears floor streak immediately and scales back toward 1.0.
    d.setBudgetMs(12);
    expect(d.budgetMs).toBe(12);
    expect(d.floorOverBudgetStreak).toBe(0);
    run(d, 220, () => 5, 280);
    expect(d.scale).toBe(1);
  });
});
