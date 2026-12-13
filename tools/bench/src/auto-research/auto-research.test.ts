// Unit tests for Arcward's Auto-Research Hill-Climbing Loop, WAT/WASM vs JS/TS Decision Harness,
// and Performance Dashboard (`tools/bench/src/auto-research/**`, issue #5376).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildPerfDashboardSnapshot,
  DEFAULT_HARDWARE_TIERS,
  renderPerfDashboardHtml,
  serializeJsonForScript,
  writePerfDashboardHtml,
} from './dashboard.ts';
import {
  appendLedgerEntry,
  buildInterleavedSchedule,
  createLedgerEntry,
  evaluateHillClimbGate,
  hasTriedHypothesis,
  readLedger,
  runHillClimbExperiment,
  summarizeLedger,
  summarizeSamples,
} from './hillclimb.ts';
import {
  buildWatVsTsReport,
  classifyWatVsTsCandidate,
  formatWatVsTsMarkdown,
  SYNC_WASM_BYTE_CAP,
  scanRepoWasmKernels,
} from './wat-vs-ts.ts';

describe('auto-research hillclimb gate & ledger (#5376)', () => {
  it('builds symmetric BAAB / ABBA / ABBAABBA schedules and validates arguments', () => {
    expect(buildInterleavedSchedule('BAAB', 1)).toEqual(['B', 'A', 'A', 'B']);
    expect(buildInterleavedSchedule('ABBA', 2)).toEqual(['A', 'B', 'B', 'A', 'A', 'B', 'B', 'A']);
    expect(buildInterleavedSchedule('ABBAABBA', 1)).toEqual([
      'A',
      'B',
      'B',
      'A',
      'A',
      'B',
      'B',
      'A',
    ]);
    expect(() => buildInterleavedSchedule([])).toThrow();
  });

  it('keeps strict non-overlapping wins and reverts neutral, regression, parity, and guardrail failures', () => {
    const win = evaluateHillClimbGate({
      hypothesisId: 'hyp-win',
      hypothesis: 'Move vignette math into f16',
      metric: 'gpu.post',
      baselineSamples: [0.5, 0.51, 0.49, 0.52, 0.5, 0.51],
      candidateSamples: [0.41, 0.42, 0.4, 0.43, 0.41, 0.42],
      parityPassed: true,
      minImprovementPct: 5,
      minImprovementAbs: 0.02,
    });
    expect(win.keep).toBe(true);
    expect(win.status).toBe('keep');
    expect(win.iqrNonOverlapping).toBe(true);
    expect(win.deltaPct).toBeLessThan(-15);

    const neutralOverlap = evaluateHillClimbGate({
      hypothesisId: 'hyp-overlap',
      hypothesis: 'Reorder small uniform copy',
      metric: 'gpu.clouds',
      baselineSamples: [0.34, 0.36, 0.35, 0.38],
      candidateSamples: [0.33, 0.35, 0.34, 0.37],
      parityPassed: true,
      minImprovementPct: 2,
    });
    expect(neutralOverlap.keep).toBe(false);
    expect(neutralOverlap.status).toBe('revert-neutral');

    const regression = evaluateHillClimbGate({
      hypothesisId: 'hyp-reg',
      hypothesis: 'Keep quad derivatives live across loop',
      metric: 'gpu.caves-lighting',
      baselineSamples: [0.4, 0.41, 0.4, 0.42],
      candidateSamples: [0.47, 0.49, 0.48, 0.5],
      parityPassed: true,
    });
    expect(regression.keep).toBe(false);
    expect(regression.status).toBe('revert-regression');

    const parityFail = evaluateHillClimbGate({
      hypothesisId: 'hyp-parity',
      hypothesis: 'Approximate exp with linear polynomial',
      metric: 'hullSurfaceInto',
      baselineSamples: [2.8, 2.75, 2.82, 2.79],
      candidateSamples: [0.25, 0.24, 0.26, 0.25],
      parityPassed: false,
      parityDetail: 'max diff 3 ULP > 0 ULP',
    });
    expect(parityFail.keep).toBe(false);
    expect(parityFail.status).toBe('revert-parity');

    const guardrailFail = evaluateHillClimbGate({
      hypothesisId: 'hyp-wasm-cap',
      hypothesis: 'Unroll all 8 stages blindly',
      metric: 'hullSurfaceInto',
      baselineSamples: [2.8, 2.81, 2.79, 2.82],
      candidateSamples: [0.28, 0.27, 0.29, 0.28],
      parityPassed: true,
      guardrails: [
        {
          name: 'wasmBytes',
          baselineValue: 3800,
          candidateValue: 4246,
          maxAbsoluteCeiling: SYNC_WASM_BYTE_CAP,
          unit: 'B',
        },
      ],
    });
    expect(guardrailFail.keep).toBe(false);
    expect(guardrailFail.status).toBe('revert-guardrail');
  });

  it('recovers true relative speedups under symmetric DVFS frequency drift via paired reference normalization', () => {
    // Raw numbers drifted +10% upward on candidate runs due to GPU clock drop,
    // while reference pass (resolve) also slowed +30% -> normalized ratio clearly dropped!
    const dvfsWin = evaluateHillClimbGate({
      hypothesisId: 'hyp-dvfs',
      hypothesis: 'Coalesce cloud reprojection in f16',
      metric: 'gpu.clouds',
      baselineSamples: [0.34, 0.345, 0.338, 0.342],
      baselineRefSamples: [0.5, 0.505, 0.498, 0.502],
      candidateSamples: [0.36, 0.362, 0.358, 0.361],
      candidateRefSamples: [0.68, 0.685, 0.678, 0.682],
      parityPassed: true,
      minImprovementPct: 10,
    });
    expect(dvfsWin.keep).toBe(true);
    expect(dvfsWin.status).toBe('keep');
    expect(dvfsWin.normDeltaPct).not.toBeNull();
    expect(dvfsWin.normDeltaPct ?? 0).toBeLessThan(-15);
    expect(dvfsWin.normIqrNonOverlapping).toBe(true);
  });

  it('persists wins and dead ends to JSONL ledger and detects previously tried hypotheses', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-hillclimb-'));
    try {
      const ledgerPath = join(tmp, 'ledger.jsonl');
      let acc = 0;
      const { entry: winEntry } = runHillClimbExperiment({
        hypothesisId: 'exp-1',
        hypothesis: 'Use preallocated LUT for cosine blend',
        category: 'algorithm',
        commit: 'abc1234',
        metric: 'lutBench',
        pattern: 'BAAB',
        cycles: 1,
        warmups: 1,
        runBaseline: () => {
          for (let i = 0; i < 200; i++) acc += Math.cos(i * 0.01);
        },
        runCandidate: () => {
          acc += 1;
        },
        verifyParity: () => acc !== 0,
        ledgerPath,
      });

      const rejectedVerdict = evaluateHillClimbGate({
        hypothesisId: 'exp-2',
        hypothesis: 'Keep quad derivatives live across evalShaftBatch',
        metric: 'gpu.caves-lighting',
        baselineSamples: [0.42, 0.43, 0.41, 0.42],
        candidateSamples: [0.51, 0.52, 0.5, 0.53],
        parityPassed: true,
      });
      const deadEnd = createLedgerEntry(rejectedVerdict, {
        commit: 'def5678',
        category: 'gpu-shader',
        notes: '+19.9% register pressure regression on sky_shafts_1440p',
      });
      appendLedgerEntry(deadEnd, ledgerPath);

      const readBack = readLedger(ledgerPath);
      expect(readBack).toHaveLength(2);
      expect(readBack[0]?.hypothesisId).toBe(winEntry.hypothesisId);
      expect(readBack[1]?.status).toBe('revert-regression');

      const matched = hasTriedHypothesis(
        'Keep quad derivatives live across evalShaftBatch!',
        readBack,
      );
      expect(matched?.hypothesisId).toBe('exp-2');
      expect(matched?.keep).toBe(false);

      const summary = summarizeLedger(readBack);
      expect(summary.total).toBe(2);
      expect(summary.reverted).toBeGreaterThanOrEqual(1);
      expect(summarizeSamples([1, 2, 3, 4, 5]).median).toBe(3);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('WAT/WASM vs JS/TS decision harness (#5376)', () => {
  it('scans live repository .wasm binaries and verifies hull/telescope/overview/fauna caps', () => {
    const kernels = scanRepoWasmKernels();
    expect(kernels.length).toBeGreaterThan(20);

    const hull = kernels.find((k) => k.wasmPath.endsWith('hull/wasm/hull-kernel.wasm'));
    expect(hull).toBeDefined();
    expect(hull?.hasSiblingWat).toBe(true);
    expect(hull?.valid).toBe(true);
    expect(hull?.withinSyncCap).toBe(true);
    expect(hull?.importsCount).toBe(0);

    const report = buildWatVsTsReport();
    expect(report.scannedKernelCount).toBe(kernels.length);
    expect(report.syncCapViolations).toBe(0);

    const md = formatWatVsTsMarkdown(report);
    expect(md).toContain('`WAT_RECOMMENDED`');
    expect(md).toContain('`ALGO_TS_FIRST`');
    expect(md).toContain('`SKIP`');
  });

  it('classifies numeric pure-math kernels vs JS-bound loops vs trivial paths', () => {
    const wat = classifyWatVsTsCandidate({
      name: 'dense-terrain-patch',
      packageName: '@arcward/worldgen',
      domain: 'worldgen',
      pureTsMs: 12.4,
      wasmMs: 0.9,
      estimatedWasmBytes: 3400,
      importsCount: 0,
      callsHostCallbacks: false,
      hasHeapAllocations: false,
      parityMode: '0-ulp',
    });
    expect(wat.verdict).toBe('WAT_RECOMMENDED');
    expect(wat.fitsSyncCap).toBe(true);
    expect(wat.zeroImports).toBe(true);

    const algoFirst = classifyWatVsTsCandidate({
      name: 'map-heavy-orchestration',
      packageName: '@arcward/worldgen',
      domain: 'worldgen',
      pureTsMs: 45,
      wasmMs: null,
      expectedSpeedup: 4,
      estimatedWasmBytes: 3900,
      callsHostCallbacks: true,
      hasHeapAllocations: true,
      parityMode: '0-ulp',
    });
    expect(algoFirst.verdict).toBe('ALGO_TS_FIRST');

    const skip = classifyWatVsTsCandidate({
      name: 'tiny-one-shot',
      packageName: '@arcward/sim',
      domain: 'sim',
      pureTsMs: 0.08,
      wasmMs: null,
      expectedSpeedup: 1.15,
      estimatedWasmBytes: 1200,
      callsPerFrame: 0.01,
      callsHostCallbacks: false,
      hasHeapAllocations: false,
      parityMode: 'lt-1e-12',
    });
    expect(skip.verdict).toBe('SKIP');
  });
});

describe('self-contained Performance Dashboard HTML generator (#5376)', () => {
  it('renders offline-safe HTML with XSS escaping, zero HTML sinks, SVG charts, and writes to disk', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-dash-'));
    try {
      const watVsTs = buildWatVsTsReport();
      const winVerdict = evaluateHillClimbGate({
        hypothesisId: 'hyp-5291',
        hypothesis: '0-ULP WAT/WASM hullSurfaceInto kernel',
        metric: 'hullSurfaceInto(1024)',
        baselineSamples: [2.8, 2.82, 2.79, 2.81],
        candidateSamples: [0.26, 0.25, 0.27, 0.26],
        parityPassed: true,
      });
      const xssVerdict = evaluateHillClimbGate({
        hypothesisId: 'hyp-xss',
        hypothesis: '</script><img src=x onerror=alert(1)>',
        metric: 'gpu.post',
        baselineSamples: [0.4, 0.41, 0.4, 0.42],
        candidateSamples: [0.42, 0.43, 0.41, 0.44],
        parityPassed: true,
      });
      const ledger = summarizeLedger([
        createLedgerEntry(winVerdict, { commit: '3b6272e', category: 'wat-wasm' }),
        createLedgerEntry(xssVerdict, { commit: 'deadbee', category: 'gpu-shader' }),
      ]);

      const snapshot = buildPerfDashboardSnapshot({
        commit: '94ee790d5',
        branch: 'main',
        activeTier: 'retina',
        adapterLabel: 'Apple M3 Pro · Metal 3',
        gpuPasses: [
          { metric: 'gpu.terrain', p50Ms: 1.42, p95Ms: 1.79 },
          { metric: 'gpu.clouds', p50Ms: 0.246, p95Ms: 0.435 },
          { metric: 'gpu.post', p50Ms: 0.31, p95Ms: 0.41 },
        ],
        bootAndBundle: {
          entryJsBytes: 48_000,
          entryJsGzipBytes: 16_200,
          totalDistBytes: 2_100_000,
          firstFrameMs: 280,
          workerBootMs: 95,
          bootPipelines: 24,
          vramUsedMb: 52.4,
          vramBudgetMb: DEFAULT_HARDWARE_TIERS.retina.vramBudgetMb,
        },
        watVsTs,
        ledger,
      });

      const directHtml = renderPerfDashboardHtml(snapshot);
      const outPath = join(tmp, 'dashboard.html');
      const html = writePerfDashboardHtml(outPath, snapshot);
      expect(directHtml).toBe(html);
      expect(existsSync(outPath)).toBe(true);
      expect(readFileSync(outPath, 'utf8')).toBe(html);

      expect(html).toContain('<!doctype html>');
      expect(html).toContain('Arcward Continuous Performance Dashboard');
      expect(html).toContain('id="tier-select"');
      expect(html).toContain('id="gpu-pass-chart"');
      expect(html).toContain('id="wat-chart"');
      expect(html).toContain('id="lifecycle-cards"');
      expect(html).toContain('id="lifecycle-body"');
      expect(html).toContain('Size / N_amortize');
      expect(html).toContain('id="ledger-chart"');
      // Escaped JSON must never allow premature </script> breakout.
      expect(html).not.toContain('</script><img');
      expect(serializeJsonForScript({ s: '</script>' })).toContain('\\u003c/script\\u003e');
      // Zero unsafe HTML string DOM sinks anywhere in generated HTML.
      expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/i);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
