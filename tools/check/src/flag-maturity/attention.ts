// "Needs attention" view for the feature maturity report (#5991): actionable, advisory findings
// with the source to edit and the next step. Separate from the hard `flag-lifecycle` failures,
// which are listed here too (as `error`) but are enforced only by `pnpm check`.
import type { Inventory, MaturityRow } from './inventory.ts';

type AttentionSeverity = 'error' | 'warn' | 'info';

export type AttentionReason =
  | 'lifecycle-error'
  | 'review-overdue'
  | 'experiment-without-review'
  | 'unknown-dependency'
  | 'dependency-cycle'
  | 'default-implies-opt-in'
  | 'default-on-unstaged'
  | 'default-on-no-budget'
  | 'default-on-no-persistence'
  | 'default-on-no-tests'
  | 'deprecated-still-shipped'
  | 'orphan-evidence';

export interface AttentionItem {
  readonly flag: string;
  readonly reason: AttentionReason;
  readonly severity: AttentionSeverity;
  readonly detail: string;
  /** File to edit (repo-relative). */
  readonly source: string;
  readonly next: string;
}

const EVIDENCE_FILE = 'tools/check/src/flag-maturity/evidence.json';
const SEVERITY_ORDER: Record<AttentionSeverity, number> = { error: 0, warn: 1, info: 2 };

function findCycles(rows: readonly MaturityRow[]): string[][] {
  const edges = new Map(rows.map((r) => [r.name, r.implies]));
  const cycles: string[][] = [];
  const seen = new Set<string>();
  const visit = (node: string, path: string[]) => {
    const at = path.indexOf(node);
    if (at >= 0) {
      const cycle = path.slice(at);
      const key = [...cycle].sort().join('>');
      if (!seen.has(key)) {
        seen.add(key);
        cycles.push([...cycle, node]);
      }
      return;
    }
    for (const next of edges.get(node) ?? []) visit(next, [...path, node]);
  };
  for (const r of rows) visit(r.name, []);
  return cycles;
}

/** Derives the needs-attention list from an inventory. Deterministic order. */
export function needsAttention(inv: Inventory): AttentionItem[] {
  const items: AttentionItem[] = [];
  const byName = new Map(inv.rows.map((r) => [r.name, r]));
  const push = (item: AttentionItem) => items.push(item);

  for (const r of inv.rows) {
    for (const e of r.lifecycleErrors) {
      push({
        flag: r.name,
        reason: 'lifecycle-error',
        severity: 'error',
        detail: e.replace(/^flag-lifecycle:\s*/, ''),
        source: r.file,
        next: 'Fix the flag file; `pnpm check` fails until this is resolved.',
      });
    }

    if (r.reviewBy.state === 'overdue') {
      push({
        flag: r.name,
        reason: 'review-overdue',
        severity: 'warn',
        detail: `reviewBy ${r.reviewBy.value} is before ${inv.referenceDate}`,
        source: r.file,
        next: 'Decide: graduate (stage core, add evidence), extend reviewBy with a reason, or deprecate.',
      });
    }

    if (
      (r.stage.value === 'experimental' || r.stage.value === 'deprecated') &&
      r.reviewBy.state === 'unknown'
    ) {
      push({
        flag: r.name,
        reason: 'experiment-without-review',
        severity: 'warn',
        detail: `${r.stage.value} flag has no reviewBy date`,
        source: r.file,
        next: 'Add `reviewBy: YYYY-MM-DD` so the experiment cannot go stale unnoticed.',
      });
    }

    for (const dep of r.implies) {
      if (!inv.knownNames.has(dep)) {
        push({
          flag: r.name,
          reason: 'unknown-dependency',
          severity: 'warn',
          detail: `hub.implies names '${dep}', which no flag file, render pass, or render-only default registers`,
          source: r.file,
          next: `Fix the name in hub.implies or register '${dep}'.`,
        });
      } else if (r.defaultOn && byName.get(dep) && !byName.get(dep)?.defaultOn) {
        push({
          flag: r.name,
          reason: 'default-implies-opt-in',
          severity: 'warn',
          detail: `default-on, but implies '${dep}', which is opt-in`,
          source: r.file,
          next: `Make '${dep}' default-on too, or drop the implication.`,
        });
      }
    }

    if (r.stage.value === 'deprecated') {
      push({
        flag: r.name,
        reason: 'deprecated-still-shipped',
        severity: 'info',
        detail: `deprecated (owner ${r.ownerIssue.value ?? 'unknown'}) and still loaded by the page`,
        source: r.file,
        next: 'Remove the file and its legacy entry once the owner issue says callers are gone.',
      });
    }

    if (!r.defaultOn || r.exception) continue;
    if (r.legacyUnstaged) {
      push({
        flag: r.name,
        reason: 'default-on-unstaged',
        severity: 'info',
        detail: `on by default (${r.defaults.via}) with no lifecycle stage`,
        source: r.file,
        next: "Add `stage: 'core'` and remove the file from LEGACY_UNSTAGED_FLAGS in the same PR.",
      });
    }
    if (r.budgets.state === 'unknown') {
      push({
        flag: r.name,
        reason: 'default-on-no-budget',
        severity: 'info',
        detail: 'on by default with no recorded budget or benchmark',
        source: EVIDENCE_FILE,
        next: 'Record the budget and a measurement (bench id or PR) under flags.<name>.budgets.',
      });
    }
    if (r.persistence.state === 'unknown') {
      push({
        flag: r.name,
        reason: 'default-on-no-persistence',
        severity: 'info',
        detail: 'on by default; what happens to saved data when it is turned off is not recorded',
        source: EVIDENCE_FILE,
        next: 'Record the persistence owner (save-registry store) or `na` with the reason.',
      });
    }
    if (r.integrationTests.state === 'unknown') {
      push({
        flag: r.name,
        reason: 'default-on-no-tests',
        severity: 'info',
        detail: 'on by default and no test under apps/web names it',
        source: r.file,
        next: 'Add a test that boots or applies the flag with the rest of the page.',
      });
    }
  }

  for (const cycle of findCycles(inv.rows)) {
    const first = cycle[0] ?? '';
    push({
      flag: first,
      reason: 'dependency-cycle',
      severity: 'warn',
      detail: `hub.implies cycle: ${cycle.join(' -> ')}`,
      source: byName.get(first)?.file ?? '',
      next: 'Break the cycle: an implication should point from a feature to what it needs.',
    });
  }

  for (const name of inv.orphanEvidence) {
    push({
      flag: name,
      reason: 'orphan-evidence',
      severity: 'warn',
      detail: `evidence.json has an entry for '${name}', which is not a registered flag`,
      source: EVIDENCE_FILE,
      next: 'Rename the entry to the flag it describes, or delete it if the flag was removed.',
    });
  }

  return items.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.reason.localeCompare(b.reason) ||
      a.flag.localeCompare(b.flag),
  );
}
