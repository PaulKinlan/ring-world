import { describe, expect, it } from 'vitest';
import { MOBILE_SHELL_CSS } from '../shell.ts';
import { createResolutionGovernor, GOVERNOR_DEFAULTS, type ScaleChange } from './governor.ts';
import { showUnsupported, unsupportedText } from './unsupported.ts';

/** The p95 of a list of intervals. */
function p95(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] as number;
}

interface Run {
  changes: Array<ScaleChange & { t: number }>;
  final: number;
  scales: number[];
}

/**
 * Plays a trace through a governor. `interval(t, scale)` is the frame interval (ms) at time
 * t (ms) and the current scale: recorded traces ignore the scale, modelled ones depend on it.
 * Frames are summarised into windows of `windowMs`, as the obs histogram does.
 */
function play(
  interval: (t: number, scale: number) => number,
  opts: {
    durationMs: number;
    windowMs?: number;
    maxScale?: number;
    initialScale?: number;
    refreshMs?: number;
  },
): Run {
  let t = 0;
  const changes: Run['changes'] = [];
  const scales: number[] = [];
  const g = createResolutionGovernor({
    maxScale: opts.maxScale ?? 1.5,
    ...(opts.initialScale !== undefined ? { initialScale: opts.initialScale } : {}),
    ...(opts.refreshMs !== undefined ? { refreshMs: opts.refreshMs } : {}),
    now: () => t,
    onScale: (c) => changes.push({ ...c, t }),
  });
  const windowMs = opts.windowMs ?? 1000;
  let windowStart = 0;
  let samples: number[] = [];
  while (t < opts.durationMs) {
    const dt = interval(t, g.scale);
    t += dt;
    samples.push(dt);
    if (t - windowStart >= windowMs) {
      g.observe(p95(samples), t - windowStart);
      scales.push(g.scale);
      windowStart = t;
      samples = [];
    }
  }
  return { changes, final: g.scale, scales };
}

/** Most direction reversals (down then up, or up then down) in any `spanMs` of the run. */
function maxReversals(changes: Run['changes'], spanMs: number): number {
  const rev: number[] = [];
  for (let i = 1; i < changes.length; i++) {
    const a = changes[i - 1] as ScaleChange;
    const b = changes[i] as ScaleChange & { t: number };
    if (Math.sign(a.to - a.from) !== Math.sign(b.to - b.from)) rev.push(b.t);
  }
  let most = 0;
  for (let i = 0; i < rev.length; i++) {
    let n = 0;
    for (let j = i; j < rev.length && (rev[j] as number) - (rev[i] as number) < spanMs; j++) n++;
    most = Math.max(most, n);
  }
  return most;
}

function minGap(changes: Run['changes']): number {
  let gap = Number.POSITIVE_INFINITY;
  for (let i = 1; i < changes.length; i++) {
    gap = Math.min(gap, (changes[i]?.t as number) - (changes[i - 1]?.t as number));
  }
  return gap;
}

/** A GPU-bound frame: fixed cost plus a cost per backing pixel, on a 60 Hz display. */
function gpuBound(fixedMs: number, perScale2Ms: number) {
  return (_t: number, scale: number): number => {
    const work = fixedMs + perScale2Ms * scale * scale;
    return Math.ceil(work / 16.667) * 16.667;
  };
}

describe('createResolutionGovernor', () => {
  it('steady 60 fps at the ceiling: no step at all', () => {
    const run = play(() => 16.667, { durationMs: 60_000 });
    expect(run.changes).toEqual([]);
    expect(run.final).toBe(1.5);
  });

  it('steady 30 fps that never improves: steps down proportionally to the floor, one step a second at most, and stops there', () => {
    const run = play(() => 33.333, { durationMs: 30_000 });
    expect(run.final).toBe(0.5);
    expect(run.changes.every((c) => c.reason === 'slow')).toBe(true);
    expect(run.changes.map((c) => c.to)).toEqual([1.2, 0.9, 0.7, 0.5]);
    expect(minGap(run.changes)).toBeGreaterThanOrEqual(1000);
    expect(Math.min(...run.scales)).toBeGreaterThanOrEqual(0.5);
  });

  it('a 2-second spike on a 60 Hz screen: steps down proportionally, climbs back cautiously by 0.1, settles at the ceiling', () => {
    const spike = (t: number) => (t > 10_000 && t < 12_000 ? 40 : 16.667);
    const run = play(spike, { durationMs: 40_000, refreshMs: 16.667 });
    // Windows that straddle the spike are slow too, so it may take two proportional steps down
    // and then recover cautiously at +0.1 per step.
    const downs = run.changes.filter((c) => c.reason === 'slow');
    const ups = run.changes.filter((c) => c.reason === 'fast');
    expect(downs.length).toBeLessThanOrEqual(2);
    expect(ups.every((c) => Math.round((c.to - c.from) * 10) === 1)).toBe(true);
    expect(maxReversals(run.changes, 10_000)).toBeLessThanOrEqual(1);
    expect(run.final).toBe(1.5);
  });

  it('a 2-second spike on a 120 Hz screen: back up once frames are under 14 ms again', () => {
    const spike = (t: number) => (t > 10_000 && t < 12_000 ? 40 : 8.333);
    const run = play(spike, { durationMs: 40_000 });
    expect(run.changes.length).toBeLessThanOrEqual(4);
    expect(maxReversals(run.changes, 10_000)).toBeLessThanOrEqual(1);
    expect(run.final).toBe(1.5);
  });

  it("without a known refresh rate, 60 fps is not taken as headroom (the task's 14 ms rule)", () => {
    const spike = (t: number) => (t > 10_000 && t < 12_000 ? 40 : 16.667);
    const run = play(spike, { durationMs: 40_000 });
    expect(run.changes.length).toBeGreaterThan(0);
    expect(run.changes.every((c) => c.reason === 'slow')).toBe(true);
    expect(run.final).toBeLessThan(1.5);
  });

  it('a slow thermal slide (60 to 30 fps over a minute, GPU-bound): follows it down and never hunts', () => {
    // The phone heats up: the same frame costs 1x at t=0 and 2x at t=60 s.
    const slide = (t: number, scale: number) => {
      const heat = 1 + Math.min(1, t / 60_000);
      return gpuBound(2, 6 * heat)(t, scale);
    };
    const run = play(slide, { durationMs: 120_000, refreshMs: 16.667 });
    expect(run.final).toBeLessThan(1.5);
    expect(run.final).toBeGreaterThanOrEqual(0.5);
    expect(maxReversals(run.changes, 10_000)).toBeLessThanOrEqual(2);
    // Once hot, it holds 60 fps at the scale it found: at most one probe up and back a minute.
    expect(run.changes.filter((c) => c.t > 60_000).length).toBeLessThanOrEqual(2);
    expect(gpuBound(2, 12)(0, run.final)).toBeLessThanOrEqual(16.667);
  });

  it('GPU-bound at the ceiling: settles on the highest scale that holds 60 fps and stays', () => {
    // 2 + 9 s^2 ms: 1.5 costs 22 ms (30 fps), 1.3 costs 17.2 ms (30 fps), 1.2 costs 15 ms (60).
    const run = play(gpuBound(2, 9), { durationMs: 120_000, refreshMs: 16.667 });
    expect(run.final).toBe(1.2);
    // It probes 1.3 once, finds it slow, and does not try again for 30 s.
    expect(maxReversals(run.changes, 10_000)).toBeLessThanOrEqual(2);
    const after = run.changes.filter((c) => c.t > 40_000);
    expect(after.length).toBeLessThanOrEqual(4);
  });

  it('works on the 5-second windows the obs histogram really sends', () => {
    const run = play(gpuBound(2, 9), { durationMs: 120_000, windowMs: 5000, refreshMs: 16.667 });
    // Most of the last minute at 1.2 (an occasional probe of 1.3 is allowed).
    const lastMinute = run.scales.slice(-12);
    expect(lastMinute.filter((s) => s === 1.2).length).toBeGreaterThanOrEqual(10);
    expect(maxReversals(run.changes, 10_000)).toBeLessThanOrEqual(2);
    expect(minGap(run.changes)).toBeGreaterThanOrEqual(1000);
  });

  it('starts below the ceiling and climbs when there is headroom', () => {
    const run = play(() => 8.333, { durationMs: 60_000, initialScale: 0.5, maxScale: 1 });
    expect(run.final).toBe(1);
    expect(run.changes.every((c) => c.reason === 'fast')).toBe(true);
  });

  it('a 30 Hz screen: frames counted slow never count as headroom', () => {
    const run = play(() => 33.333, { durationMs: 120_000, refreshMs: 33.333 });
    expect(run.final).toBe(0.5);
    expect(run.changes.every((c) => c.reason === 'slow')).toBe(true);
  });

  it('a fractional ceiling (DPR 1.25) is never exceeded and never re-sent', () => {
    const run = play(() => 8.333, { durationMs: 60_000, maxScale: 1.25, initialScale: 0.9 });
    expect(run.final).toBe(1.25);
    expect(Math.max(...run.scales)).toBe(1.25);
    expect(run.changes.every((c) => c.to !== c.from)).toBe(true);
    expect(play(() => 16.667, { durationMs: 10_000, maxScale: 1.25 }).changes).toEqual([]);
  });

  it('a lower ceiling clamps at once; bad input is ignored', () => {
    let t = 0;
    const changes: ScaleChange[] = [];
    const g = createResolutionGovernor({
      maxScale: 2,
      now: () => t,
      onScale: (c) => changes.push(c),
    });
    expect(g.observe(Number.NaN, 1000)).toBeUndefined();
    expect(g.observe(30, 0)).toBeUndefined();
    g.setMaxScale(1.25);
    expect(g.scale).toBe(1.25);
    g.setMaxScale(1.25);
    expect(changes).toEqual([{ from: 2, to: 1.25, reason: 'max', p95: 0 }]);
    g.setMaxScale(0.2);
    expect(g.scale).toBe(0.5);
    t = 5000;
    g.setMaxScale(1.5);
    expect(g.scale).toBe(0.5);
  });

  it('guards NaN, Infinity and negative inputs in constructor, setMaxScale and observe (#613)', () => {
    let t = 0;
    const changes: ScaleChange[] = [];
    const badInit = createResolutionGovernor({
      maxScale: Number.NaN,
      initialScale: Number.POSITIVE_INFINITY,
      minScale: Number.NaN,
      step: -1,
      refreshMs: Number.POSITIVE_INFINITY,
      now: () => t,
      onScale: (c) => changes.push(c),
    });
    expect(badInit.maxScale).toBe(0.5);
    expect(badInit.scale).toBe(0.5);

    const g = createResolutionGovernor({
      maxScale: 1.5,
      initialScale: 1.0,
      now: () => t,
      onScale: (c) => changes.push(c),
    });
    g.setMaxScale(Number.NaN);
    g.setMaxScale(Number.POSITIVE_INFINITY);
    g.setMaxScale(0);
    g.setMaxScale(-2);
    expect(g.maxScale).toBe(1.5);
    expect(g.scale).toBe(1.0);

    // Infinite span or negative p95 must be ignored without poisoning state or counting as headroom.
    t = 5000;
    expect(g.observe(30, Number.POSITIVE_INFINITY)).toBeUndefined();
    t = 10_000;
    expect(g.observe(-5, 6000)).toBeUndefined();
    expect(g.scale).toBe(1.0);
    expect(changes).toEqual([]);
  });

  it('sanitizes NaN threshold/timing options, NaN/throwing/backward clocks, overflow p95, and throwing onScale (#2051)', () => {
    let t: number = Number.NaN;
    let throwNow = false;
    let shouldThrowScale = true;
    const changes: ScaleChange[] = [];
    const g = createResolutionGovernor({
      maxScale: 1.5,
      initialScale: 1.5,
      downAboveMs: Number.NaN,
      downWindowMs: Number.NaN,
      upBelowMs: Number.NaN,
      upHoldMs: Number.NaN,
      minStepGapMs: Number.NaN,
      failedProbeHoldMs: Number.NaN,
      maxProbeHoldMs: Number.NaN,
      now: () => {
        if (throwNow) throw new Error('clock boom');
        return t;
      },
      onScale: (c) => {
        changes.push(c);
        if (shouldThrowScale) throw new Error('observer boom');
      },
    });

    // NaN/throwing clock must fall back to finite timestamp rather than poisoning lastStepAt with NaN.
    expect(g.observe(35, 2500)).toBe(1.1);
    expect(changes).toHaveLength(1);
    // Throwing onScale must not leave cooldown/recent un-updated; immediate second slow window must respect minStepGapMs.
    shouldThrowScale = false;
    throwNow = true;
    expect(g.observe(35, 2500)).toBeUndefined();
    throwNow = false;

    // Advance clock forward, step down once more, then jump clock backward — must rebase instead of stalling forever.
    t = 50_000;
    expect(g.observe(35, 2500)).toBe(0.8);
    t = 1_000; // backward jump!
    expect(g.observe(35, 2500)).toBeUndefined(); // rebased cooldown from 1_000
    t = 2_500;
    expect(g.observe(35, 2500)).toBe(0.6);

    // Extreme finite p95 that overflows p95 * span still produces a finite weighted average and steps down cleanly.
    t = 5_000;
    expect(g.observe(1e308, 2500)).toBe(0.5);
    expect(Number.isFinite(changes.at(-1)?.p95 ?? Number.NaN)).toBe(true);
  });

  it('scales downward steps proportionally on severe overshoot and reaches <= 0.8 within two windows (#5606)', () => {
    // 1.5 ceiling at p95 = 150 ms with 60 Hz refresh: halving clamp hits 0.8 in window 1 and floor 0.5 in window 2.
    let t = 0;
    const g = createResolutionGovernor({
      maxScale: 1.5,
      refreshMs: 16.7,
      now: () => t,
    });
    t = 5000;
    expect(g.observe(150, 5000)).toBe(0.8);
    expect(g.scale).toBeLessThanOrEqual(0.8);
    t = 10_000;
    expect(g.observe(150, 5000)).toBe(0.5);
    // Already at minScale floor: further slow windows do not step below minScale.
    t = 15_000;
    expect(g.observe(150, 5000)).toBeUndefined();
    expect(g.scale).toBe(0.5);

    // Even from a 2.0 ceiling at p95 = 150 ms, halving per step reaches <= 0.8 within two windows (2.0 -> 1.0 -> 0.5).
    t = 0;
    const high = createResolutionGovernor({
      maxScale: 2.0,
      refreshMs: 16.7,
      now: () => t,
    });
    t = 5000;
    expect(high.observe(150, 5000)).toBe(1.0);
    t = 10_000;
    expect(high.observe(150, 5000)).toBe(0.5);
    expect(high.scale).toBeLessThanOrEqual(0.8);
  });

  it('keeps mild overshoot (p95 = 22 ms) at a single 0.1 step regardless of refresh rate (#5606)', () => {
    for (const refreshMs of [undefined, 16.7, 8.333]) {
      let t = 0;
      const g = createResolutionGovernor({
        maxScale: 1.5,
        ...(refreshMs !== undefined ? { refreshMs } : {}),
        now: () => t,
      });
      t = 5000;
      expect(g.observe(22, 5000)).toBe(1.4);
      t = 10_000;
      expect(g.observe(22, 5000)).toBe(1.3);
    }
  });

  it('clamps proportional downward steps between step (0.1) and halving, and honors custom budget/step/floor (#5606)', () => {
    let t = 0;
    const g = createResolutionGovernor({
      maxScale: 1.6,
      now: () => t,
    });
    // Extreme overshoot (500 ms) from 1.6 is clamped to halving (0.8), not directly to 0.5.
    t = 5000;
    expect(g.observe(500, 5000)).toBe(0.8);
    // Intermediate overshoot: 0.8 * sqrt(20 / 45) = 0.533 -> 0.5 (floor).
    t = 10_000;
    expect(g.observe(45, 5000)).toBe(0.5);

    // Exact intermediate target without hitting halving: 1.5 * sqrt(20 / 45) = 1.0.
    t = 0;
    const mid = createResolutionGovernor({
      maxScale: 1.5,
      now: () => t,
    });
    t = 5000;
    expect(mid.observe(45, 5000)).toBe(1.0);

    // Custom downAboveMs and step: 1.5 * sqrt(40 / 44) = 1.43 -> min step 0.2 gives 1.3.
    t = 0;
    const custom = createResolutionGovernor({
      maxScale: 1.5,
      minScale: 0.6,
      step: 0.2,
      downAboveMs: 40,
      now: () => t,
    });
    t = 5000;
    expect(custom.observe(44, 5000)).toBe(1.3);
    // Severe overshoot respects custom minScale floor (0.6).
    t = 10_000;
    expect(custom.observe(1000, 5000)).toBe(0.7); // 1.3 * 0.5 = 0.65 -> 0.7
    t = 15_000;
    expect(custom.observe(1000, 5000)).toBe(0.6); // floor

    // Invalid inputs (negative, NaN, Infinity, zero span) are ignored without corrupting scale.
    t = 20_000;
    expect(custom.observe(-10, 5000)).toBeUndefined();
    expect(custom.observe(Number.NaN, 5000)).toBeUndefined();
    expect(custom.observe(Number.POSITIVE_INFINITY, 5000)).toBeUndefined();
    expect(custom.observe(150, 0)).toBeUndefined();
    expect(custom.scale).toBe(0.6);
    // p95 = 0 is valid headroom (no divide-by-zero) and steps up cautiously by custom step (0.2).
    t = 25_000;
    expect(custom.observe(0, 5000)).toBe(0.8);
  });

  it('keeps upward recovery cautious at +0.1 and reverts failed probes by -0.1 with hold lockout (#5606)', () => {
    let t = 0;
    const changes: ScaleChange[] = [];
    const g = createResolutionGovernor({
      maxScale: 1.5,
      refreshMs: 16.7,
      now: () => t,
      onScale: (c) => changes.push(c),
    });
    // Severe slow window drops proportionally 1.5 -> 0.8.
    t = 5000;
    expect(g.observe(150, 5000)).toBe(0.8);
    // Fast windows climb back cautiously at +0.1 per upHoldMs, never proportionally.
    t = 10_000;
    expect(g.observe(16.7, 5000)).toBe(0.9);
    // Probe at 0.9 hits a cliff (126.9 ms, as in production): reverts by -0.1 to known-good 0.8
    // rather than slashing to 0.5, and engages the 30 s failed-probe hold.
    t = 15_000;
    expect(g.observe(126.9, 5000)).toBe(0.8);
    // During the 30 s hold, fast windows do not probe up again.
    t = 20_000;
    expect(g.observe(16.7, 5000)).toBeUndefined();
    t = 40_000;
    expect(g.observe(16.7, 5000)).toBeUndefined();
    // After 30 s hold expires (15_000 + 30_000 = 45_000), a cautious +0.1 probe is allowed again.
    t = 45_000;
    expect(g.observe(16.7, 5000)).toBe(0.9);
    // If the probe fails and the reverted scale is ALSO still severely slow, the following
    // non-probe window drops proportionally.
    t = 50_000;
    expect(g.observe(150, 5000)).toBe(0.8); // failed-probe revert
    t = 55_000;
    expect(g.observe(150, 5000)).toBe(0.5); // proportional drop (0.8 * 0.5 = 0.4 -> floor 0.5)
    expect(changes.map((c) => `${c.reason}:${c.from}->${c.to}`)).toEqual([
      'slow:1.5->0.8',
      'fast:0.8->0.9',
      'slow:0.9->0.8',
      'fast:0.8->0.9',
      'slow:0.9->0.8',
      'slow:0.8->0.5',
    ]);
  });

  it('brings a 7 fps GPU-bound phone session below 35 ms within 15 s on 5 s windows (#5606)', () => {
    // Modelled phone: 5 + 65 * scale^2 ms -> 151 ms at 1.5, 46.6 ms at 0.8, 21.25 ms at 0.5.
    const phone = (_t: number, scale: number) => 5 + 65 * scale * scale;
    const run = play(phone, { durationMs: 25_000, windowMs: 5000, refreshMs: 16.7 });
    const at15s = run.changes.filter((c) => c.t <= 15_000).at(-1);
    expect(at15s).toBeDefined();
    expect(at15s?.to).toBeLessThanOrEqual(0.6);
    expect(phone(0, at15s?.to as number)).toBeLessThan(35);
  });

  it('guards array/null governor & unsupported options and exports Clean View + forced-colors mobile shell CSS', () => {
    const g = createResolutionGovernor([] as never);
    expect(g.scale).toBe(0.5);
    expect(g.observe(30, 3000)).toBeUndefined();

    const text = unsupportedText('no-webgpu', [] as never);
    expect(text.title).toContain('Arcward');
    expect(() => showUnsupported(null as never, [] as never)()).not.toThrow();

    expect(MOBILE_SHELL_CSS).not.toContain('!important');
    for (const cls of ['.aw-mobile-start', '.aw-mobile-hint', '.aw-mobile-full']) {
      expect(MOBILE_SHELL_CSS).toContain(`html.aw-clean ${cls}`);
      expect(MOBILE_SHELL_CSS).toContain(`body.aw-clean ${cls}`);
      expect(MOBILE_SHELL_CSS).toContain(`.aw-clean ${cls}`);
      expect(MOBILE_SHELL_CSS).toContain(`.aw-ui.aw-clean ${cls}`);
      expect(MOBILE_SHELL_CSS).toContain(`body:has(.aw-ui.aw-clean) ${cls}`);
    }
    expect(MOBILE_SHELL_CSS).toContain('.aw-mobile-hint[hidden]');
    expect(MOBILE_SHELL_CSS).toContain('.aw-mobile-hint-dismiss');
    expect(MOBILE_SHELL_CSS).toContain('.aw-mobile-hint-dismiss:focus-visible');
    expect(MOBILE_SHELL_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(MOBILE_SHELL_CSS).toContain('.aw-mobile-full:focus-visible');
    expect(MOBILE_SHELL_CSS).toContain('@media (forced-colors: active)');
    expect(MOBILE_SHELL_CSS).toContain('forced-color-adjust: auto;');
  });

  it('caps maxProbeHoldMs at 60 s, supports dynamic setMinScale lifting, and unblocks recovery on 120 -> 60 Hz refresh shift (#6424)', () => {
    expect(GOVERNOR_DEFAULTS.maxProbeHoldMs).toBe(60_000);

    let t = 0;
    const changes: ScaleChange[] = [];
    const g = createResolutionGovernor({
      maxScale: 1.5,
      refreshMs: 8.333, // 120 Hz at startup -> upBelowMs = 14 ms
      now: () => t,
      onScale: (c) => changes.push(c),
    });

    // Drop to 0.5, probe 0.6 at 14 ms, then fail probe at 22 ms and observe bounded 30s -> 60s hold cap.
    t = 5000;
    expect(g.observe(150, 5000)).toBe(0.8);
    t = 10_000;
    expect(g.observe(150, 5000)).toBe(0.5);

    // Raise dynamic minScale floor (e.g. DynamicResolution active): lifts 0.5 -> 0.8 cleanly.
    g.setMinScale(0.8);
    expect(g.minScale).toBe(0.8);
    expect(g.scale).toBe(0.8);
    expect(changes.at(-1)).toEqual({ from: 0.5, to: 0.8, reason: 'max', p95: 0 });
    t = 15_000;
    expect(g.observe(150, 5000)).toBeUndefined();
    expect(g.scale).toBe(0.8);

    // Under 120 Hz (upBelowMs = 14), steady 60 Hz (16.7 ms) frames cannot recover and a failed probe holds.
    t = 20_000;
    expect(g.observe(8.333, 5000)).toBe(0.9);
    t = 25_000;
    expect(g.observe(25, 5000)).toBe(0.8); // failed probe -> 30s hold until t = 55_000
    t = 30_000;
    expect(g.observe(16.7, 5000)).toBeUndefined();

    // Display transitions to 60 Hz (16.7 ms): upThreshold clears stale 120 Hz lockout and recovers cleanly.
    g.setRefreshMs(16.7);
    t = 35_000;
    expect(g.observe(16.7, 5000)).toBe(0.9);
    expect(g.scale).toBe(0.9);
  });
});
