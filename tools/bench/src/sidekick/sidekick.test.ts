import { describe, expect, it } from 'vitest';
import {
  type ContentionArmRun,
  evaluateContentionPair,
  extractWindowAlignedSamples,
  type FrameIntervalSample,
  formatSidekickContentionMarkdown,
  recommendSidekickDefaults,
  summarizeIntervalStats,
} from './stats.ts';

const METAL_ADAPTER = {
  vendor: 'apple',
  architecture: 'metal-3',
  description: '',
};

const SWIFTSHADER_ADAPTER = {
  vendor: 'google',
  architecture: '',
  description: 'Google SwiftShader Subzero',
};

function makeIdleRun(overrides: Partial<ContentionArmRun> = {}): ContentionArmRun {
  const frames: FrameIntervalSample[] = Array.from({ length: 120 }, (_, i) => ({
    atMs: (i + 1) * 16.6,
    intervalMs: i % 20 === 0 ? 17.2 : 16.5,
    gpuFrameMs: 4.5,
  }));
  return {
    scene: 'great-noon-walk',
    tier: 'laptop',
    quality: 'low',
    resolution: '1280x720',
    mode: 'idle',
    captureDim: null,
    adapter: METAL_ADAPTER,
    gpuTimestampsAvailable: true,
    modelStatus: 'available',
    completedPlans: 0,
    frames,
    planWindows: [],
    sessionGpuFrameP50Ms: 4.5,
    sessionGpuFrameP95Ms: 5.8,
    ...overrides,
  };
}

function makeActiveRun(overrides: Partial<ContentionArmRun> = {}): ContentionArmRun {
  const frames: FrameIntervalSample[] = [];
  for (let i = 0; i < 300; i += 1) {
    const atMs = (i + 1) * 16.6;
    const inPlan = (atMs >= 1000 && atMs <= 1400) || (atMs >= 3000 && atMs <= 3400);
    frames.push({
      atMs,
      intervalMs: inPlan ? 20.5 : 16.5,
      gpuFrameMs: inPlan ? 7.8 : 4.5,
    });
  }
  return {
    scene: 'great-noon-walk',
    tier: 'laptop',
    quality: 'low',
    resolution: '1280x720',
    mode: 'vision-plan',
    captureDim: 256,
    adapter: METAL_ADAPTER,
    gpuTimestampsAvailable: true,
    modelStatus: 'available',
    completedPlans: 2,
    frames,
    planWindows: [
      {
        startMs: 1000,
        endMs: 1400,
        planMs: 400,
        tokens: 84,
        captureMs: 2.8,
        captureBytes: 14200,
      },
      {
        startMs: 3000,
        endMs: 3400,
        planMs: 385,
        tokens: 76,
        captureMs: 2.6,
        captureBytes: 13900,
      },
    ],
    sessionGpuFrameP50Ms: 4.8,
    sessionGpuFrameP95Ms: 6.1,
    ...overrides,
  };
}

describe('sidekick GPU contention statistics & safety guards (#4882)', () => {
  it('computes exact frame percentiles and >20ms drop rates cleanly above 60Hz VSync', () => {
    const stats = summarizeIntervalStats([10, 12, 16.67, 21.4, 25]);
    expect(stats.count).toBe(5);
    expect(stats.p50Ms).toBe(16.67);
    expect(stats.p95Ms).toBe(25);
    expect(stats.maxMs).toBe(25);
    expect(stats.over16msCount).toBe(2);
    expect(stats.over16msRate).toBe(0.4);
  });

  it('isolates plan-window overlapping frames instead of diluting with 5s idle frames', () => {
    const idle = makeIdleRun();
    const active = makeActiveRun();
    const aligned = extractWindowAlignedSamples(active.frames, active.planWindows);
    expect(aligned.length).toBeGreaterThan(0);
    expect(aligned.length).toBeLessThan(active.frames.length);

    const paired = evaluateContentionPair(idle, active, { requireModel: true });
    expect(paired.activeWindowStats.p50Ms).toBe(20.5);
    expect(paired.activeWindowStats.over16msRate).toBeGreaterThan(0.9);
    expect(paired.deltaFrameP50Ms).toBe(4);
    expect(paired.gpuWindowP50Ms).toBe(7.8);
    expect(paired.withinTierGpuBudget).toBe(true);
  });

  it('preserves unavailable GPU timestamps as null rather than coercing to 0', () => {
    const idle = makeIdleRun({
      gpuTimestampsAvailable: false,
      sessionGpuFrameP50Ms: null,
      sessionGpuFrameP95Ms: null,
      frames: makeIdleRun().frames.map((f) => ({
        atMs: f.atMs,
        intervalMs: f.intervalMs,
        gpuFrameMs: null,
      })),
    });
    const active = makeActiveRun({
      gpuTimestampsAvailable: false,
      sessionGpuFrameP50Ms: null,
      sessionGpuFrameP95Ms: null,
      frames: makeActiveRun().frames.map((f) => ({
        atMs: f.atMs,
        intervalMs: f.intervalMs,
        gpuFrameMs: null,
      })),
    });
    const paired = evaluateContentionPair(idle, active);
    expect(paired.gpuWindowP50Ms).toBeNull();
    expect(paired.gpuWindowP95Ms).toBeNull();
    expect(paired.gpuDeltaP50Ms).toBeNull();
    expect(paired.withinTierGpuBudget).toBeNull();
  });

  it('refuses software GPU adapters, mismatched scene/tier pairs, missing capture, zero plans, and unavailable model', () => {
    const idle = makeIdleRun();

    expect(() =>
      evaluateContentionPair(idle, makeActiveRun({ adapter: SWIFTSHADER_ADAPTER })),
    ).toThrow(/software GPU/i);

    expect(() => evaluateContentionPair(idle, makeActiveRun({ resolution: '2560x1440' }))).toThrow(
      /Mismatched/,
    );

    expect(() =>
      evaluateContentionPair(idle, makeActiveRun({ completedPlans: 0, planWindows: [] })),
    ).toThrow(/zero completed plans/i);

    expect(() =>
      evaluateContentionPair(
        idle,
        makeActiveRun({
          planWindows: [
            {
              startMs: 1000,
              endMs: 1400,
              planMs: 400,
              tokens: 50,
              captureMs: null,
              captureBytes: null,
            },
          ],
        }),
      ),
    ).toThrow(/missing capture WebP/i);

    expect(() =>
      evaluateContentionPair(idle, makeActiveRun({ modelStatus: 'unavailable' }), {
        requireModel: true,
      }),
    ).toThrow(/model status/i);
  });

  it('derives recommendations and formats clean Markdown report', () => {
    const laptopPair = evaluateContentionPair(makeIdleRun(), makeActiveRun());
    const heroIdle = makeIdleRun({ tier: 'hero', quality: 'high', resolution: '2560x1440' });
    const heroActive = makeActiveRun({
      tier: 'hero',
      quality: 'high',
      resolution: '2560x1440',
      captureDim: 512,
      frames: makeActiveRun().frames.map((f) => ({
        ...f,
        gpuFrameMs: f.atMs >= 1000 && f.atMs <= 1400 ? 13.4 : 8.5,
      })),
    });
    const heroPair = evaluateContentionPair(heroIdle, heroActive);
    const recs = recommendSidekickDefaults([laptopPair, heroPair]);

    expect(recs.find((r) => r.tier === 'laptop')?.recommendedCaptureDim).toBe(256);
    expect(recs.find((r) => r.tier === 'hero')?.stepDownQualityWhileThinking).toBe(true);

    const md = formatSidekickContentionMarkdown({
      commit: 'ef399eb32',
      recordedAt: '2026-12-13T19:10:00.000Z',
      os: 'darwin-arm64',
      hostLabel: 'Apple Silicon MacBook',
      browserVersion: 'Chrome for Testing',
      adapter: METAL_ADAPTER,
      gpuTimestampsAvailable: true,
      modelStatus: 'available',
      pairs: [laptopPair, heroPair],
      recommendations: recs,
      unavailableNotes: ['Mid-PC Windows/Linux GPU capture remains pending.'],
    });
    expect(md).toContain('ef399eb32');
    expect(md).toContain('`apple · metal-3`');
    expect(md).toContain('Mid-PC Windows/Linux GPU capture');
  });
});
