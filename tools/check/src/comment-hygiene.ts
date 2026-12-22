// Comment hygiene (AGENTS.md "Comments say what the code does"): comments in `.ts` files under
// `apps/`, `packages/` and `tools/` describe the code as it is. They are not where a shortcut gets
// excused. Three gates:
//   1. A comment that names a code shortcut must be the marker `WORKAROUND(#<open issue>): ...`,
//      so the code can be found and removed when the issue closes. Any other wording fails.
//   2. A comment may not point at other lines by number ("lines 117-120 above"): it goes stale.
//   3. Excuse wording (see `EXCUSE_RULES`) may not be added. Files that already hold some are
//      capped in `comment-hygiene-allowlist.json`; a file may only go down. Rewrite the comment to
//      say what the code does, or fix the code.
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { stripCommentsPreserveStrings } from './no-aw-ui-hidden.ts';
import { readSnapshotText } from './snapshot.ts';
import { GROUPS, listTs } from './workspace.ts';

interface CommentRule {
  readonly id: string;
  readonly re: RegExp;
}

/** Wording that names a code shortcut. Only the `WORKAROUND(#N):` marker form is accepted. */
const SHORTCUT_RE = /\bwork(?:ed|ing)?[- ]?a?round(?:s|ed)?\b/i;
/** The accepted marker: `WORKAROUND(#123): what to remove when #123 closes`. */
const WORKAROUND_MARKER_RE = /\bWORKAROUND\(#\d+\):\s*\S/;
/** A pointer to other lines by number. */
const LINE_REF_RE = /\blines? \d+(?:\s*[-–]\s*\d+)? (?:above|below)\b/i;

/** Wording that justifies a weaker check or a shortcut instead of describing the code. */
const EXCUSE_RULES: readonly CommentRule[] = [
  { id: 'hack', re: /(?<![-\w])hack(?:y|s|ed)?\b(?!-)/i },
  { id: 'for now', re: /\bfor now\b/i },
  {
    id: 'stopgap',
    re: /\b(?:stop-?gap|band-?aid|quick fix|kludge|temporary (?:fix|hack|patch))\b/i,
  },
  { id: 'flaky', re: /\bflak(?:y|iness)\b|\bflakes? (?:on|under|in)\b/i },
  {
    id: 'loosened limit',
    re: /\b(?:loosen(?:ed|s)?|relax(?:ed|es)?|widen(?:ed|s)?|bump(?:ed|s)?)\b(?:\s+\S+){0,3}?\s+(?:tolerances?|thresholds?|limits?|timeouts?|budgets?|ceilings?|caps?|deadlines?|asserts?|assertions?|10x)\b|\b(?:relaxed|loosened) (?:\d+x|per rule)/i,
  },
  {
    id: 'generous limit',
    re: /\bgenerous\b(?:\s+\S+){0,3}?\s+(?:headroom|timeouts?|waits?|caps?|limits?|deadlines?|budgets?|margins? for (?:ci|tests?))\b/i,
  },
  { id: 'under load', re: /\bunder (?:[\w-]+ ){0,4}load\b/i },
  {
    id: 'make it pass',
    re: /\b(?:make|keep|get)s? (?:the |this |it )?(?:tests?|checks?|ci|build) (?:pass(?:ing)?|green)\b/i,
  },
];

/** Per-file caps for excuse wording that predates this check (may only go down). */
export const COMMENT_HYGIENE_ALLOWLIST: Readonly<Record<string, number>> = JSON.parse(
  readFileSync(join(import.meta.dirname, 'comment-hygiene-allowlist.json'), 'utf8'),
) as Readonly<Record<string, number>>;

const ANY_RE = new RegExp(
  [SHORTCUT_RE, LINE_REF_RE, ...EXCUSE_RULES.map((r) => r.re)].map((r) => r.source).join('|'),
  'i',
);

interface CommentFinding {
  readonly line: number;
  readonly rule: string;
  readonly text: string;
}

/** Returns the comment text of each line of `source` (empty string where a line has none). */
export function commentTextByLine(source: string): string[] {
  const stripped = stripCommentsPreserveStrings(source, false);
  const out: string[] = [];
  let line = '';
  for (let i = 0; i < source.length; i++) {
    const c = source[i] as string;
    if (c === '\n') {
      out.push(line);
      line = '';
    } else {
      line += c !== stripped[i] ? c : ' ';
    }
  }
  out.push(line);
  return out;
}

/** Finds every comment-hygiene match in one file's source. */
export function findCommentFindings(source: string): CommentFinding[] {
  if (!ANY_RE.test(source)) return [];
  const findings: CommentFinding[] = [];
  const lines = commentTextByLine(source);
  for (let i = 0; i < lines.length; i++) {
    const text = (lines[i] as string).trim();
    if (text === '' || !ANY_RE.test(text)) continue;
    if (SHORTCUT_RE.test(text) && !WORKAROUND_MARKER_RE.test(text)) {
      findings.push({ line: i + 1, rule: 'shortcut', text });
    }
    if (LINE_REF_RE.test(text)) findings.push({ line: i + 1, rule: 'line ref', text });
    for (const r of EXCUSE_RULES) {
      if (r.re.test(text)) findings.push({ line: i + 1, rule: r.id, text });
    }
  }
  return findings;
}

function isScanned(rel: string): boolean {
  return (
    !rel.endsWith('.d.ts') &&
    !rel.endsWith('/bytes.ts') &&
    !rel.includes('/dist/') &&
    !rel.startsWith('tools/check/src/comment-hygiene')
  );
}

/** Counts excuse findings per file across the workspace (used to seed or shrink the allowlist). */
function countExcuses(root: string): Record<string, number> {
  const counts: Record<string, number> = {};
  forEachFile(root, (rel, findings) => {
    const n = findings.filter((f) => f.rule !== 'shortcut' && f.rule !== 'line ref').length;
    if (n > 0) counts[rel] = n;
  });
  return counts;
}

function forEachFile(root: string, fn: (rel: string, findings: CommentFinding[]) => void): void {
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  for (const group of GROUPS) {
    for (const file of listTs(join(root, group))) {
      const rawRel = file.startsWith(rootPrefix)
        ? file.slice(rootPrefix.length)
        : relative(root, file);
      const rel = sep === '/' ? rawRel : rawRel.split(sep).join('/');
      if (!isScanned(rel)) continue;
      const findings = findCommentFindings(readSnapshotText(file));
      if (findings.length > 0) fn(rel, findings);
    }
  }
}

const HOW_TO_FIX =
  'say what the code does, fix the code, or mark a real shortcut `WORKAROUND(#<open issue>): ...` (AGENTS.md "Comments say what the code does")';

/** Runs the three comment-hygiene gates. */
export function checkCommentHygiene(
  root: string,
  allowlist: Readonly<Record<string, number>> = COMMENT_HYGIENE_ALLOWLIST,
): string[] {
  const errors: string[] = [];
  const counts = new Map<string, number>();
  forEachFile(root, (rel, findings) => {
    for (const f of findings) {
      if (f.rule === 'shortcut') {
        errors.push(
          `comment-hygiene: ${rel}:${f.line} names a shortcut without the WORKAROUND(#N): marker: "${f.text}"`,
        );
      } else if (f.rule === 'line ref') {
        errors.push(
          `comment-hygiene: ${rel}:${f.line} points at other lines by number; name the code instead: "${f.text}"`,
        );
      }
    }
    const excuses = findings.filter((f) => f.rule !== 'shortcut' && f.rule !== 'line ref');
    counts.set(rel, excuses.length);
    const cap = Object.hasOwn(allowlist, rel) ? (allowlist[rel] as number) : 0;
    if (excuses.length > cap) {
      const where = excuses.map((f) => `${f.line} (${f.rule})`).join(', ');
      errors.push(
        `comment-hygiene: ${rel} has ${excuses.length} excuse comment(s), allowed ${cap}, at lines ${where}: ${HOW_TO_FIX}`,
      );
    }
  });
  // The allowlist only goes down: an entry above its file's count must be lowered (or removed at 0).
  for (const [rel, cap] of Object.entries(allowlist)) {
    const count = counts.get(rel) ?? 0;
    if (count < cap) {
      errors.push(
        `comment-hygiene: ${rel} has ${count} excuse comment(s) but the allowlist allows ${cap}; ${count === 0 ? 'remove its entry' : `lower it to ${count}`} in tools/check/src/comment-hygiene-allowlist.json`,
      );
    }
  }
  return errors;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, '../../..');
  if (process.argv.includes('--write-allowlist')) {
    const counts = countExcuses(root);
    const sorted = Object.fromEntries(
      Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)),
    );
    process.stdout.write(`${JSON.stringify(sorted, null, 2)}\n`);
  } else {
    const errors = checkCommentHygiene(root);
    for (const e of errors) console.error(e);
    process.exit(errors.length ? 1 : 0);
  }
}
