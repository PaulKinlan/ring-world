// Complete Player Journey regression suite (`#5992`) — Node integration matrix.
// Run single scenario: pnpm --filter @arcward/web exec vitest run --project node src/player-journeys/player-journeys.test.ts -t "two-tabs"
// Run quick smoke:     pnpm --filter @arcward/web exec vitest run --project node src/player-journeys/player-journeys.test.ts -t "smoke"
// Run full matrix:     pnpm --filter @arcward/web exec vitest run --project node src/player-journeys/player-journeys.test.ts
import { describe, expect, it } from 'vitest';
import {
  formatJourneyMatrixMarkdown,
  JOURNEY_SCENARIOS,
  runJourneyMatrix,
  runJourneyScenario,
} from './runner.ts';

describe('player-journeys (#5992) — 10-row scenario matrix', () => {
  it.each(JOURNEY_SCENARIOS.map((m) => [m.id, m.issueRef] as const))(
    'passes scenario %s (%s) with fresh-reader verification',
    async (id) => {
      const result = await runJourneyScenario(id);
      expect(result.status, result.failure?.observed ?? result.notes).toBe('pass');
      expect(result.freshReaderVerified).toBe(true);
      expect(result.steps.length).toBeGreaterThanOrEqual(1);
    },
  );

  it('reproduces the three audit regressions under controlled fault fixtures, then passes fixed', async () => {
    for (const id of ['two-tabs', 'add-a-world', 'failed-import'] as const) {
      const faulted = await runJourneyScenario(id, { reproduceLegacyFault: true });
      expect(faulted.status).toBe('fail');
      expect(faulted.failure).toBeDefined();
      expect(faulted.failure?.scenario).toBe(id);
      expect(faulted.failure?.lastCompletedStep.length).toBeGreaterThan(0);
      expect(faulted.failure?.seed.length).toBeGreaterThan(0);
      expect(faulted.failure?.expected.length).toBeGreaterThan(0);
      expect(faulted.failure?.observed.length).toBeGreaterThan(0);

      const fixed = await runJourneyScenario(id, { reproduceLegacyFault: false });
      expect(fixed.status).toBe('pass');
      expect(fixed.freshReaderVerified).toBe(true);
    }
  });

  it('passes quick smoke subset covering reproduced failures, arrival, and journal', async () => {
    const smoke = await runJourneyMatrix({ subset: 'smoke', runLabel: 'smoke-node' });
    expect(smoke.rows.map((r) => r.id)).toEqual([
      'two-tabs',
      'add-a-world',
      'failed-import',
      'arrival',
      'journal',
    ]);
    expect(smoke.counts).toEqual({ pass: 5, fail: 0, blocked: 0, unsupported: 0 });
  });

  it('runs all 10 scenarios twice from clean state and in reverse order with zero leakage', async () => {
    const first = await runJourneyMatrix({
      subset: 'full',
      reverse: false,
      runLabel: 'pass1-forward',
    });
    const second = await runJourneyMatrix({
      subset: 'full',
      reverse: true,
      runLabel: 'pass2-reverse',
    });

    expect(first.rows).toHaveLength(10);
    expect(second.rows).toHaveLength(10);
    expect(second.rows.map((r) => r.id)).toEqual([...first.rows.map((r) => r.id)].reverse());
    expect(first.counts).toEqual({ pass: 10, fail: 0, blocked: 0, unsupported: 0 });
    expect(second.counts).toEqual({ pass: 10, fail: 0, blocked: 0, unsupported: 0 });

    const md = formatJourneyMatrixMarkdown(first);
    for (const meta of JOURNEY_SCENARIOS) {
      expect(md).toContain(`| ${meta.id} |`);
    }
  });
});
