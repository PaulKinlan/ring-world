import { FRAME_BUDGET_MS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  type FramePacingChange,
  FramePacingController,
  PACING_DEFAULTS,
  PACING_METRIC_EVENT,
} from './pacing.ts';

function runRafFrame(
  pacer: FramePacingController,
  t: number,
  frameTimeMs: number,
  events: FramePacingChange[],
): boolean {
  const step = pacer.beginRaf(t);
  if (step.change) events.push(step.change);
  if (step.draw) {
    const c = pacer.recordFrameTime(frameTimeMs, t);
    if (c) events.push(c);
  }
  return step.draw;
}

describe('FramePacingController (120 Hz pacing, #4574)', () => {
  it.each([90, 120, 60])('learns %i Hz through startup stalls and irregular overload', (hz) => {
    const pacer = new FramePacingController();
    const events: FramePacingChange[] = [];
    const tick = 1000 / hz;
    let t = 0;
    pacer.beginRaf(t);
    for (let i = 0; i < 30; i++) {
      t += (1 + (i % 3)) * tick;
      runRafFrame(pacer, t, 27, events);
    }
    expect(pacer.refreshMs).toBeCloseTo(tick);
    for (let i = 0; i < 4200; i++) {
      t += (2 + (i % 7)) * tick;
      runRafFrame(pacer, t, 27, events);
    }
    expect(pacer.refreshMs).toBeCloseTo(tick);
    expect(pacer.divider).toBe(hz === 60 ? 1 : 2);
  });

  it('corrects a slow probe from scattered single ticks but ignores isolated short gaps', () => {
    const pacer = new FramePacingController();
    let t = 0;
    const step = (gap: number) => {
      t += gap;
      pacer.beginRaf(t);
    };
    pacer.beginRaf(t);
    for (let i = 0; i < 30; i++) step(i < 2 ? 8 : 16);
    expect(pacer.refreshMs).toBe(16);
    for (let i = 0; i < 2; i++) step(8);
    for (let i = 0; i < 30; i++) step(16);
    for (let i = 0; i < 4; i++) {
      expect(pacer.refreshMs).toBe(16);
      step(24);
      step(8);
      step(16);
    }
    expect(pacer.refreshMs).toBe(8);
  });

  it('learns display refresh from the first 30 valid rAF deltas and ignores pauses/outliers', () => {
    const events: FramePacingChange[] = [];
    const pacer = new FramePacingController({
      tierGpuBudgetMs: FRAME_BUDGET_MS.gpuHero,
      onRateChange: (ev) => events.push(ev),
    });

    const dt120 = 1000 / 120;
    let t = 100;
    pacer.beginRaf(t);

    // Interleave 2 tab pauses (>= 100 ms), 1 corrupt spike (<= 2 ms), and 30 valid 8.33 ms deltas.
    for (let i = 0; i < 30; i++) {
      if (i === 5) {
        t += 450; // tab pause dropped from median probe
        expect(pacer.beginRaf(t).draw).toBe(true);
      }
      if (i === 12) {
        t += 0.5; // duplicate/sub-2ms noise ignored
        expect(pacer.beginRaf(t).draw).toBe(true);
      }
      // Inject 3 slow 16.7 ms jitter frames: median of 30 deltas remains 8.333 ms.
      const delta = i === 3 || i === 14 || i === 25 ? 16.67 : dt120;
      t += delta;
      const step = pacer.beginRaf(t);
      if (i < 29) {
        expect(step.refreshMs).toBeUndefined();
      } else {
        expect(step.refreshMs).toBeCloseTo(dt120, 2);
        expect(step.change?.event).toBe(PACING_METRIC_EVENT);
        expect(step.change?.reason).toBe('learned-refresh');
        expect(step.change?.targetFps).toBe(120);
        expect(step.gpuBudgetMs).toBe(PACING_DEFAULTS.highRefreshGpuBudgetMs);
      }
    }

    expect(pacer.isHighRefresh).toBe(true);
    expect(pacer.refreshSampleCount).toBe(30);
    expect(events).toHaveLength(1);

    // An explicit refresh reset re-learns a 60 Hz display on the next 30 deltas.
    expect(pacer.resetRefresh()).toBeNull();
    expect(pacer.refreshMs).toBeUndefined();
    expect(pacer.refreshSampleCount).toBe(0);
    expect(pacer.gpuBudgetMs()).toBe(FRAME_BUDGET_MS.gpuHero);

    const dt60 = 1000 / 60;
    t += 20;
    pacer.beginRaf(t);
    for (let i = 0; i < 30; i++) {
      t += dt60;
      pacer.beginRaf(t);
    }
    expect(pacer.refreshMs).toBeCloseTo(dt60, 2);
    expect(pacer.isHighRefresh).toBe(false);
    expect(pacer.lastChange?.reason).toBe('low-refresh');
    expect(pacer.lastChange?.targetFps).toBe(60);
    expect(pacer.gpuBudgetMs()).toBe(FRAME_BUDGET_MS.gpuHero);
  });

  it('drops steady 8 ms GPU on 120 Hz to steady half-rate (60 fps) and holds steady 5 ms at full 120 fps', () => {
    const dt120 = 1000 / 120;

    // 1. Steady 8 ms (> 85% of 8.333 ms = 7.08 ms) -> half-rate every 2nd rAF, steady 60 fps.
    const slowEvents: FramePacingChange[] = [];
    const slowPacer = new FramePacingController({ tierGpuBudgetMs: FRAME_BUDGET_MS.gpu });
    let t = 0;
    let drawn = 0;
    for (let i = 0; i < 120; i++) {
      t += dt120;
      if (runRafFrame(slowPacer, t, 8.0, slowEvents)) drawn++;
    }
    expect(slowPacer.mode).toBe('half');
    expect(slowPacer.divider).toBe(2);
    expect(slowPacer.gpuBudgetMs()).toBe(FRAME_BUDGET_MS.gpu);
    const overEvt = slowEvents.find((e) => e.reason === 'over-budget');
    expect(overEvt).toMatchObject({
      event: PACING_METRIC_EVENT,
      mode: 'half',
      divider: 2,
      targetFps: 60,
      gpuBudgetMs: FRAME_BUDGET_MS.gpu,
    });

    // Over 60 subsequent rAF ticks, draws alternate cleanly: exactly 30 drawn frames (every 2nd).
    const cadence: boolean[] = [];
    for (let i = 0; i < 60; i++) {
      t += dt120;
      cadence.push(runRafFrame(slowPacer, t, 8.0, slowEvents));
    }
    expect(cadence.filter(Boolean)).toHaveLength(30);
    for (let i = 1; i < cadence.length; i++) {
      expect(cadence[i]).toBe(!cadence[i - 1]);
    }
    expect(drawn).toBeLessThan(120);

    // 2. Steady 5 ms (<= 7.08 ms) -> holds full 120 fps with 6.5 ms dynres GPU budget.
    const fastEvents: FramePacingChange[] = [];
    const fastPacer = new FramePacingController({ tierGpuBudgetMs: FRAME_BUDGET_MS.gpuHero });
    let fastDrawn = 0;
    let tf = 0;
    for (let i = 0; i < 120; i++) {
      tf += dt120;
      if (runRafFrame(fastPacer, tf, 5.0, fastEvents)) fastDrawn++;
    }
    expect(fastPacer.mode).toBe('full');
    expect(fastPacer.divider).toBe(1);
    expect(fastPacer.gpuBudgetMs()).toBe(PACING_DEFAULTS.highRefreshGpuBudgetMs);
    expect(fastDrawn).toBe(120);
    expect(fastEvents.map((e) => e.reason)).toEqual(['learned-refresh']);
  });

  it('prevents flapping at the 85% edge and backs off failed probes on recovery attempts', () => {
    const dt120 = 1000 / 120;
    const events: FramePacingChange[] = [];
    const pacer = new FramePacingController({
      tierGpuBudgetMs: 8,
      upHoldMs: 1000,
      failedProbeHoldMs: 4000,
      maxProbeHoldMs: 16000,
      probeStabilityMs: 1500,
    });

    let t = 0;
    // Learn 120 Hz and settle into half-rate with 8.0 ms frames.
    for (let i = 0; i < 60; i++) {
      t += dt120;
      runRafFrame(pacer, t, 8.0, events);
    }
    expect(pacer.divider).toBe(2);

    // Borderline 6.3–7.1 ms trace sits inside [70%, 85%] hysteresis band -> zero flapping.
    const countBeforeEdge = events.length;
    for (let i = 0; i < 360; i++) {
      t += dt120;
      const edgeMs = i % 2 === 0 ? 6.3 : 7.1;
      runRafFrame(pacer, t, edgeMs, events);
    }
    expect(pacer.divider).toBe(2);
    expect(events).toHaveLength(countBeforeEdge);

    // Brief 600 ms dip (< upHoldMs = 1000 ms) resets without triggering promotion.
    for (let i = 0; i < 72; i++) {
      t += dt120;
      runRafFrame(pacer, t, 4.5, events);
    }
    expect(pacer.divider).toBe(2);

    // Tab pause while fast (> 100 ms jump) must not forge sustained headroom.
    t += 5000;
    runRafFrame(pacer, t, 4.5, events);
    expect(pacer.divider).toBe(2);

    // Sustained headroom for > 1000 ms cleanly restores full 120 Hz, then immediately fails at 8 ms.
    for (let i = 0; i < 120; i++) {
      t += dt120;
      runRafFrame(pacer, t, 4.5, events);
    }
    expect(pacer.divider).toBe(1);
    expect(pacer.lastChange?.reason).toBe('headroom-recovered');

    for (let i = 0; i < 30; i++) {
      t += dt120;
      runRafFrame(pacer, t, 8.2, events);
    }
    expect(pacer.divider).toBe(2);
    expect(pacer.probeFailureCount).toBe(1);
    expect(pacer.probeBlockedMs).toBeGreaterThan(3000);

    const blocked = pacer.probeBlockedMs;
    pacer.onResize();
    expect(pacer.divider).toBe(2);
    expect(pacer.refreshMs).toBeCloseTo(dt120);
    expect(pacer.probeFailureCount).toBe(1);
    expect(pacer.probeBlockedMs).toBe(blocked);

    // Wait 1.5 s under fast load (< 4 s probe backoff): still held at half-rate.
    for (let i = 0; i < 180; i++) {
      t += dt120;
      runRafFrame(pacer, t, 4.5, events);
    }
    expect(pacer.divider).toBe(2);
  });

  it('discards pre-resize costs and only changes refresh after sustained cadence drift', () => {
    const pacer = new FramePacingController({ minSamples: 3, settleFrames: 0 });
    let t = 0;
    const step = (dt: number) => {
      t += dt;
      return pacer.beginRaf(t);
    };
    for (let i = 0; i <= 30; i++) step(8);
    pacer.recordGpuSample(12);
    pacer.recordCpuSample(1);
    pacer.recordCpuSample(1);
    pacer.onResize();
    for (let i = 0; i < 3; i++) pacer.recordCpuSample(1);
    expect(pacer.divider).toBe(1);

    for (let i = 0; i < 29; i++) step(16);
    step(8);
    for (let i = 0; i < 29; i++) step(16);
    expect(pacer.refreshMs).toBe(8);
    expect(step(16).refreshMs).toBe(16);
    for (let i = 0; i < 30; i++) step(8);
    expect(pacer.refreshMs).toBe(8);
  });

  it('keeps 60 Hz displays at full rate even when GPU+CPU frame time is 12 ms and tracks split GPU/CPU samples', () => {
    const dt60 = 1000 / 60;
    const events: FramePacingChange[] = [];
    const pacer = new FramePacingController({ tierGpuBudgetMs: FRAME_BUDGET_MS.gpuHero });

    let t = 0;
    for (let i = 0; i < 120; i++) {
      t += dt60;
      const step = pacer.beginRaf(t);
      if (step.change) events.push(step.change);
      expect(step.draw).toBe(true);
      pacer.recordGpuSample(10.5);
      const change = pacer.recordCpuSample(1.5, t);
      expect(change).toBeNull();
    }
    expect(pacer.isHighRefresh).toBe(false);
    expect(pacer.divider).toBe(1);
    expect(pacer.gpuBudgetMs()).toBe(FRAME_BUDGET_MS.gpuHero);
    expect(events.map((e) => e.reason)).toEqual(['low-refresh']);
  });

  it('validates invalid option bounds and meets Rule-9 constant-time per-frame budget', async () => {
    expect(() => new FramePacingController({ downBudgetRatio: 0.5, upBudgetRatio: 0.7 })).toThrow(
      RangeError,
    );
    expect(
      () => new FramePacingController({ minRefreshDeltaMs: 20, maxRefreshDeltaMs: 10 }),
    ).toThrow(RangeError);

    const pacer = new FramePacingController();
    let t = 0;
    const dt120 = 1000 / 120;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 500; i++) {
          t += dt120;
          const step = pacer.beginRaf(t);
          if (step.draw) pacer.recordFrameTime(6.0, t);
        }
      },
      { rounds: 10, warmups: 3 },
    );
    const usPerCall = (m.normalisedMs / 500) * 1000;
    console.log(
      `[render-pacing] step(120Hz): ${usPerCall.toFixed(3)} us/call (norm, factor=${m.runnerFactor.toFixed(2)}, real budget 50 us)`,
    );
    // Real budget: 50 us/call -> Rule-9 10x CI cap = 500 us/call.
    expect(usPerCall).toBeLessThan(500);
  });
});
