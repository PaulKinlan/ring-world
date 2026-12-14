import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RgbaImage } from '../../visual/png.ts';
import { parseFirstMinuteArgs } from './cli.ts';
import { FIRST_MINUTE_SAMPLES } from './cohort.ts';
import { runSyntheticControlProof } from './controls.ts';
import { escapeHtml, formatFirstMinuteHtml, formatFirstMinuteMarkdown } from './report.ts';
import { parsePoseFromAddress } from './runner.ts';
import {
  computeRgbaStats,
  evaluateFirstFrame,
  evaluateFirstInteraction,
  evaluatePlayableMovement,
  evaluateReachableDiscovery,
  evaluateVisibleLandmark,
  OBSERVATION_WINDOW_MS,
} from './signals.ts';
import {
  buildFirstMinuteReport,
  diagnoseWorstArrivals,
  proposeRegressionThresholds,
  summarizeSignal,
  verifyNegativeControls,
} from './stats.ts';
import type { FirstMinuteRunRecord } from './types.ts';

function solidImg(w: number, h: number, val = 100): RgbaImage {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = val;
    data[i + 1] = val;
    data[i + 2] = val;
    data[i + 3] = 255;
  }
  return { width: w, height: h, data };
}

function horizonImg(w: number, h: number): RgbaImage {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      const sky = y < h * 0.45;
      const v = sky ? 160 + ((x + y) % 35) : 55 + ((x * 5 + y * 3) % 95);
      data[off] = v;
      data[off + 1] = Math.min(255, v + 12);
      data[off + 2] = Math.min(255, v + (sky ? 45 : 4));
      data[off + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

function makeGoodRecord(
  id: string,
  overrides: Partial<FirstMinuteRunRecord> = {},
): FirstMinuteRunRecord {
  const viewport = { width: 1440, height: 900, deviceScaleFactor: 2 };
  const img = horizonImg(160, 90);
  return {
    sampleId: id,
    cohort: 'default-launch',
    address: '/',
    seed: 'amber-hollow',
    resolvedGen: '1-dev',
    flags: ['first-light', 'lore-decoder'],
    tier: 'high',
    viewport,
    inputMode: 'keyboard',
    device: 'desktop',
    revision: 'abc1234',
    cacheState: 'cold',
    emulated: false,
    repeatIndex: 0,
    observationWindowMs: OBSERVATION_WINDOW_MS,
    adapter: 'apple metal-3',
    isSoftwareAdapter: false,
    signals: {
      firstFrame: evaluateFirstFrame({
        firstFrameMs: 420,
        canvasWidth: 1440,
        canvasHeight: 900,
        adapterFailed: false,
        frameStats: computeRgbaStats(img),
        errors: [],
      }),
      firstPlayableMovement: evaluatePlayableMovement({
        inputSentAtMs: 1_100,
        firstPoseChangeAtMs: 1_142,
        horizontalMovedM: 2.5,
        controlledLookDeltaRad: 0.15,
      }),
      visibleLandmark: evaluateVisibleLandmark({
        detectedAtMs: 850,
        targetYawRad: 0.04,
        targetPitchRad: 0.06,
        targetDistanceM: 90,
        targetSizeM: 20,
        cameraYawRad: 0,
        cameraPitchRad: 0.04,
        fovRad: 1.1,
        viewport,
        frameImage: img,
      }),
      reachableDiscovery: evaluateReachableDiscovery({
        hasTarget: true,
        usedStartingCapabilitiesOnly: true,
        progressedM: 48,
        distanceRemainingM: 0,
        attemptSteps: 22,
        blockedReason: null,
        reachedAtMs: 14_200,
      }),
      firstInteraction: evaluateFirstInteraction([
        { kind: 'menu-open', atMs: 900, label: 'options' },
        { kind: 'first-light-step', atMs: 14_400, label: 'discover' },
      ]).measurement,
    },
    menuOpensIgnored: 1,
    screenshotPath: null,
    errors: [],
    ...overrides,
  };
}

describe('tools/bench/src/first-minute (#5981)', () => {
  it('enforces Layer-8 rule: zero @arcward/* workspace imports inside first-minute/', () => {
    const dir = import.meta.dirname;
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(7);
    for (const f of files) {
      if (f === 'first-minute.test.ts') continue;
      const src = readFileSync(join(dir, f), 'utf8');
      expect(src).not.toMatch(/from\s+['"]@arcward\//);
    }
  });

  it('rejects blank shells, non-effective input, occluded landmarks, non-starting travel, and menu-only interactions', () => {
    const viewport = { width: 1440, height: 900, deviceScaleFactor: 2 };
    const blank = solidImg(160, 90, 0);
    const rich = horizonImg(160, 90);

    const ffBlank = evaluateFirstFrame({
      firstFrameMs: 250,
      canvasWidth: 1440,
      canvasHeight: 900,
      adapterFailed: false,
      frameStats: computeRgbaStats(blank),
      errors: [],
    });
    expect(ffBlank.ok).toBe(false);
    expect(ffBlank.failureReason).toBe('blank-canvas');
    expect(ffBlank.latencyMs).toBeNull();

    const ffNoAdapter = evaluateFirstFrame({
      firstFrameMs: null,
      canvasWidth: 0,
      canvasHeight: 0,
      adapterFailed: true,
      frameStats: null,
      errors: [],
    });
    expect(ffNoAdapter.failureReason).toBe('no-adapter');

    // Automatic camera motion prior to inputSentAtMs must be rejected as no-effective-input.
    const mvBeforeInput = evaluatePlayableMovement({
      inputSentAtMs: 1_500,
      firstPoseChangeAtMs: 900,
      horizontalMovedM: 0,
      controlledLookDeltaRad: 0,
      excludedAutoCameraDeltaRad: 0.4,
    });
    expect(mvBeforeInput.ok).toBe(false);
    expect(mvBeforeInput.failureReason).toBe('no-effective-input');

    const mvValid = evaluatePlayableMovement({
      inputSentAtMs: 1_000,
      firstPoseChangeAtMs: 1_038,
      horizontalMovedM: 1.5,
      controlledLookDeltaRad: 0,
    });
    expect(mvValid.ok).toBe(true);
    expect(mvValid.inputAtMs).toBe(1_000);
    expect(mvValid.responseLatencyMs).toBe(38);
    expect(mvValid.latencyMs).toBe(1_038);

    // Occluded landmark with solid ROI must fail even when target metadata exists.
    const lmOccluded = evaluateVisibleLandmark({
      detectedAtMs: 800,
      targetYawRad: 0,
      targetPitchRad: 0,
      targetDistanceM: 80,
      targetSizeM: 16,
      cameraYawRad: 0,
      cameraPitchRad: 0,
      fovRad: 1.1,
      viewport,
      frameImage: solidImg(160, 90, 90),
    });
    expect(lmOccluded.ok).toBe(false);
    expect(lmOccluded.failureReason).toBe('occluded-landmark');

    const lmOk = evaluateVisibleLandmark({
      detectedAtMs: 800,
      targetYawRad: 0.02,
      targetPitchRad: 0.02,
      targetDistanceM: 80,
      targetSizeM: 16,
      cameraYawRad: 0,
      cameraPitchRad: 0,
      fovRad: 1.1,
      viewport,
      frameImage: rich,
    });
    expect(lmOk.ok).toBe(true);
    expect(lmOk.projectedPx).toBeGreaterThan(12);

    const reachCheat = evaluateReachableDiscovery({
      hasTarget: true,
      usedStartingCapabilitiesOnly: false,
      progressedM: 100,
      distanceRemainingM: 0,
      attemptSteps: 5,
      reachedAtMs: 2_000,
    });
    expect(reachCheat.ok).toBe(false);
    expect(reachCheat.failureReason).toBe('non-starting-capability-used');

    // Menu opens alone do not qualify as firstInteraction.
    const menuOnly = evaluateFirstInteraction([
      { kind: 'menu-open', atMs: 500, label: 'options' },
      { kind: 'menu-open', atMs: 12_000, label: 'controls' },
    ]);
    expect(menuOnly.menuOpensIgnored).toBe(2);
    expect(menuOnly.measurement.ok).toBe(false);
    expect(menuOnly.measurement.latencyMs).toBeNull();
    expect(menuOnly.measurement.failureReason).toBe('menu-only-no-gameplay-ack');
  });

  it('proves negative controls fail the exact targeted signals and never fabricate 60s timeout latencies', () => {
    const controls = runSyntheticControlProof('test-sha');
    expect(verifyNegativeControls(controls)).toBe(true);

    const records: FirstMinuteRunRecord[] = [
      makeGoodRecord('default-root-desktop-cold', { repeatIndex: 0 }),
      makeGoodRecord('default-root-desktop-cold', {
        repeatIndex: 1,
        signals: {
          ...makeGoodRecord('r1').signals,
          firstInteraction: evaluateFirstInteraction([
            { kind: 'first-light-complete', atMs: 18_600, label: 'complete' },
          ]).measurement,
        },
      }),
      makeGoodRecord('random-storm-small-phone', {
        cohort: 'random-arrival',
        device: 'phone',
        inputMode: 'touch',
        tier: 'low',
        emulated: true,
        address: '/r/storm-span?class=small&t=0.35&q=low',
        signals: {
          ...makeGoodRecord('bad').signals,
          firstInteraction: evaluateFirstInteraction([{ kind: 'menu-open', atMs: 3_000 }])
            .measurement,
        },
      }),
      ...controls,
    ];

    const nonControls = records.filter((r) => r.cohort !== 'synthetic-control');
    const dist = summarizeSignal(nonControls, 'firstInteraction');
    // Missing interaction stays in denominator (2/3) and never injects 60_000 ms into maxMs/p95Ms.
    expect(dist.sampleCount).toBe(3);
    expect(dist.successCount).toBe(2);
    expect(dist.successFraction).toBeCloseTo(0.667, 3);
    expect(dist.maxMs).toBe(18_600);
    expect(dist.failedAddresses).toEqual(['/r/storm-span?class=small&t=0.35&q=low']);
    expect(dist.failuresByReason['menu-only-no-gameplay-ack']).toBe(1);

    const report = buildFirstMinuteReport(records, 'test-sha', OBSERVATION_WINDOW_MS, {
      'lore-decoder': 0.05,
    });
    expect(report.controlsPassed).toBe(true);
    expect(report.proposedThresholds.length).toBe(5);
    expect(proposeRegressionThresholds(report.cohorts).length).toBe(5);

    const worst = diagnoseWorstArrivals(records, 3);
    expect(worst[0]?.sampleId).toBe('random-storm-small-phone');
    expect(worst[0]?.failureReasons).toContain('menu-only-no-gameplay-ack');

    const md = formatFirstMinuteMarkdown(report);
    expect(md).toContain('Negative Controls Passed:** PASS');
    expect(md).toContain('/r/storm-span?class=small&t=0.35&q=low');

    const xssReport = buildFirstMinuteReport(
      [makeGoodRecord('<script>alert(1)</script>')],
      '<bad&rev>',
      OBSERVATION_WINDOW_MS,
    );
    const html = formatFirstMinuteHtml(xssReport);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(escapeHtml('&<>"\'')).toBe('&amp;&lt;&gt;&quot;&#39;');
  });

  it('covers cold/warm, desktop/phone, keyboard/touch, gallery, and controls in fixed cohort matrix', () => {
    const cohorts = new Set(FIRST_MINUTE_SAMPLES.map((s) => s.cohort));
    expect(cohorts).toEqual(
      new Set([
        'default-launch',
        'random-arrival',
        'deep-link',
        'gallery-ref',
        'synthetic-control',
      ]),
    );
    expect(FIRST_MINUTE_SAMPLES.some((s) => s.cacheState === 'cold')).toBe(true);
    expect(FIRST_MINUTE_SAMPLES.some((s) => s.cacheState === 'warm')).toBe(true);
    expect(
      FIRST_MINUTE_SAMPLES.some(
        (s) => s.device === 'phone' && s.emulated && s.inputMode === 'touch',
      ),
    ).toBe(true);
    expect(FIRST_MINUTE_SAMPLES.some((s) => s.repeats >= 3)).toBe(true);

    expect(parsePoseFromAddress('/r/amber-hollow/3,-4/12,3?look=45,-10')?.yawDeg).toBe(45);
    expect(parseFirstMinuteArgs(['--verify-controls', '--json'])).toMatchObject({
      verifyControls: true,
      json: true,
    });
  });
});
