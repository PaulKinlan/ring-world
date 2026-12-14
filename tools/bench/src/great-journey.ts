import type { HistSummary } from './types.ts';

export const JOURNEY_BUDGETS_MS = { 'journey.cold': 300, 'journey.warm': 20 };

export function journeyBudgetFailures(threads: Record<string, Pick<HistSummary, 'p95'>>): string[] {
  const failures: string[] = [];
  for (const [name, budget] of Object.entries(JOURNEY_BUDGETS_MS)) {
    const ms = threads[name]?.p95;
    if (ms === undefined || !Number.isFinite(ms)) failures.push(`${name}: missing p95`);
    else if (ms >= budget) failures.push(`${name}: ${ms} ms p95 (budget < ${budget} ms)`);
  }
  return failures;
}
