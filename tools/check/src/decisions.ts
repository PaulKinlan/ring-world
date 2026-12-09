// Enforces AGENTS.md Rule 4 on docs/decisions/*.md: only Paul moves a record to `accepted` (#1118).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const VALID_STATUS_RE = /^(proposed|accepted|superseded)\b/i;
const SKIP_FILES = new Set(['README.md', '0000-template.md']);

interface DecisionHeader {
  status: string | null;
  decidedBy: string | null;
}

function parseDecisionHeader(text: string): DecisionHeader {
  let status: string | null = null;
  let decidedBy: string | null = null;

  // Support optional YAML front matter if a record uses it.
  if (text.startsWith('---\n') || text.startsWith('---\r\n')) {
    const end = text.indexOf('\n---', 3);
    if (end > 0) {
      try {
        const fm = parse(text.slice(4, end));
        if (typeof fm === 'object' && fm !== null && !Array.isArray(fm)) {
          const rec = fm as Record<string, unknown>;
          const rawStatus = rec.status ?? rec.Status;
          const rawDecided = rec.decided_by ?? rec['decided-by'] ?? rec['Decided by'];
          if (typeof rawStatus === 'string') status = rawStatus.trim();
          if (typeof rawDecided === 'string') decidedBy = rawDecided.trim();
        }
      } catch {
        // Fall through to bullet-header scanning below.
      }
    }
  }

  // Standard decision header format (docs/decisions/0000-template.md):
  //   - Status: proposed | accepted | superseded by ...
  //   - Decided by: Paul ...
  const lines = text.split(/\r?\n/).slice(0, 40);
  for (const line of lines) {
    if (status === null) {
      const m = /^\s*(?:[-*]\s*)?(?:\*\*)?Status(?:\*\*)?\s*:\s*(.*)$/i.exec(line);
      if (m) status = (m[1] ?? '').trim();
    }
    if (decidedBy === null) {
      const m = /^\s*(?:[-*]\s*)?(?:\*\*)?Decided\s+by(?:\*\*)?\s*:\s*(.*)$/i.exec(line);
      if (m) decidedBy = (m[1] ?? '').trim();
    }
  }

  return { status, decidedBy };
}

/**
 * Returns true when `decidedBy` attributes Paul as the decision-maker rather than merely noting
 * that an agent's proposal is "awaiting Paul" or "for Paul to accept".
 */
export function attributesPaulAsDecider(decidedBy: string): boolean {
  if (typeof decidedBy !== 'string') return false;
  const trimmed = decidedBy.trim();
  if (!trimmed) return false;
  // Inspect the primary decider clause before any trailing "; proposed by ..." / "awaiting Paul" note.
  const primary = trimmed.split(';')[0]?.trim() ?? '';
  if (/^(?:awaiting|pending|for|needs)\s+paul\b/i.test(primary)) return false;
  if (/\b(?:awaiting|for|needs)\s+paul(?:'s|\b)/i.test(primary) && !/^paul\b/i.test(primary)) {
    return false;
  }
  return /\bpaul\b/i.test(primary);
}

/** Checks every decision record in docs/decisions/*.md against AGENTS.md Rule 4. */
export function checkDecisions(root: string): string[] {
  const dir = join(root, 'docs', 'decisions');
  if (!existsSync(dir)) return [];

  const errors: string[] = [];
  const entries = readdirSync(dir)
    .filter((f) => f.endsWith('.md') && !SKIP_FILES.has(f))
    .sort();

  for (const file of entries) {
    const rel = `docs/decisions/${file}`;
    const text = readFileSync(join(dir, file), 'utf8');
    const { status, decidedBy } = parseDecisionHeader(text);

    if (!status) {
      errors.push(`${rel}: missing '- Status: proposed | accepted | superseded' header`);
      continue;
    }
    if (!VALID_STATUS_RE.test(status)) {
      errors.push(
        `${rel}: invalid Status '${status}' (expected proposed, accepted, or superseded)`,
      );
      continue;
    }

    if (/^accepted\b/i.test(status)) {
      if (!decidedBy || !attributesPaulAsDecider(decidedBy)) {
        errors.push(
          `${rel}: Status is '${status}' without Paul attribution in '- Decided by:' (AGENTS.md Rule 4: only Paul moves a record to accepted; use 'proposed' otherwise)`,
        );
      }
    }
  }

  return errors;
}
