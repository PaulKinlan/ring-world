// Live open-PR and recent-claim conflict detector for `pnpm tasks --claims` (#1119).
// Pure analysis functions are separated from the `gh` CLI fetcher so everything is unit-tested offline.
import { execFileSync } from 'node:child_process';
import type { Task } from './tasks.ts';

/** AGENTS.md draft-PR lock window: an assigned/claimed issue without an open PR after 30 min is free to take. */
export const CLAIM_LOCK_WINDOW_MS = 30 * 60 * 1000;

export interface OpenPrInfo {
  number: number;
  title: string;
  headRefName: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  body: string;
  files: string[];
}

export interface IssueCommentInfo {
  body: string;
  createdAt: string;
}

export interface OpenIssueInfo {
  number: number;
  title: string;
  assignees: string[];
  labels: string[];
  createdAt: string;
  updatedAt: string;
  comments: IssueCommentInfo[];
}

export type ClaimLockState = 'locked-by-pr' | 'active-lock' | 'expired-lock' | 'unclaimed';

export interface IssueClaimStatus {
  number: number;
  title: string;
  labels: string[];
  assignees: string[];
  claimant: string | null;
  claimedAt: string | null;
  linkedPrs: number[];
  state: ClaimLockState;
  ageMinutes: number | null;
}

export interface FileOverlap {
  path: string;
  prs: number[];
}

export interface PathConflict {
  pattern: string;
  prNumber: number;
  prTitle: string;
  matchedFiles: string[];
}

export interface ClaimsReport {
  generatedAt: string;
  openPrs: OpenPrInfo[];
  fileOverlaps: FileOverlap[];
  issues: IssueClaimStatus[];
  pathConflicts: PathConflict[];
}

const LINKED_ISSUE_RE = /\b(?:closes|fixes|resolves|refs?)\s+#(\d+)\b/gi;
const CLAIM_COMMENT_RE = /\bclaimed\b/i;
const RELEASE_COMMENT_RE =
  /\b(?:unassign(?:ed|ing)?|unclaim(?:ed|ing)?|releasing claim|hand(?:ing)? back|free to take|standing down)\b/i;
const AGENT_TAG_RE = /\[([^\]]{1,80})\]/;

/** Extracts issue numbers referenced via Closes/Fixes/Resolves/Refs #N in PR title or body. */
export function extractLinkedIssues(text: string): number[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const found = new Set<number>();
  LINKED_ISSUE_RE.lastIndex = 0;
  for (const m of text.matchAll(LINKED_ISSUE_RE)) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > 0) found.add(n);
  }
  return [...found].sort((a, b) => a - b);
}

function safeTimestampMs(raw: string | null | undefined): number {
  if (typeof raw !== 'string') return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Finds the latest active claim comment on an issue (ignoring claims superseded by an explicit release). */
export function parseLatestClaim(
  comments: readonly IssueCommentInfo[],
): { claimant: string | null; claimedAt: string } | null {
  if (!Array.isArray(comments) || comments.length === 0) return null;
  const ordered = comments
    .filter((c): c is IssueCommentInfo => Boolean(c && typeof c.body === 'string'))
    .sort((a, b) => safeTimestampMs(a.createdAt) - safeTimestampMs(b.createdAt));
  let active: { claimant: string | null; claimedAt: string } | null = null;
  for (const c of ordered) {
    if (RELEASE_COMMENT_RE.test(c.body) && !CLAIM_COMMENT_RE.test(c.body)) {
      active = null;
      continue;
    }
    if (CLAIM_COMMENT_RE.test(c.body)) {
      const tag = AGENT_TAG_RE.exec(c.body)?.[1]?.trim() ?? null;
      active = { claimant: tag, claimedAt: typeof c.createdAt === 'string' ? c.createdAt : '' };
    }
  }
  return active;
}

/** Normalizes a repo-relative path or owns pattern (normalizes separators, strips leading ./ and trailing /). */
function normalizePattern(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/**
 * Matches a concrete repo-relative file path against an `owns` glob or path prefix.
 * Supports exact paths, directory prefixes (`packages/ui/src`), trailing `/**`, and `*` globs.
 */
export function pathMatchesPattern(filePath: string, rawPattern: string): boolean {
  const file = normalizePattern(filePath);
  const pattern = normalizePattern(rawPattern);
  if (!file || !pattern) return false;
  if (file === pattern) return true;

  if (!pattern.includes('*')) {
    return file.startsWith(`${pattern}/`);
  }

  // Collapse consecutive `**` / `***` runs and adjacent `/**/**/` segments to avoid ReDoS backtracking.
  const collapsed = pattern
    .replace(/\*{3,}/g, '**')
    .replace(/(\*\*\/)+/g, '**/')
    .replace(/\/\*\*(\/\*\*)+/g, '/**');

  // Convert glob (`**` = any chars, `*` = single path segment) into an anchored RegExp.
  let re = '^';
  for (let i = 0; i < collapsed.length; i++) {
    const ch = collapsed[i];
    if (ch === '*') {
      if (collapsed[i + 1] === '*') {
        // Handle `/**/` as zero-or-more path segments so `a/**/b.ts` matches `a/b.ts` too.
        if (collapsed[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch && /[.+?^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else if (ch) {
      re += ch;
    }
  }
  re += '$';
  return new RegExp(re).test(file);
}

/** Finds files modified by more than one open pull request. */
export function findFileOverlaps(prs: readonly OpenPrInfo[]): FileOverlap[] {
  if (!Array.isArray(prs)) return [];
  const byFile = new Map<string, number[]>();
  for (const pr of prs) {
    if (!pr || !Array.isArray(pr.files)) continue;
    for (const rawFile of pr.files) {
      const file = normalizePattern(rawFile);
      if (!file) continue;
      let list = byFile.get(file);
      if (!list) {
        list = [];
        byFile.set(file, list);
      }
      if (!list.includes(pr.number)) list.push(pr.number);
    }
  }
  const overlaps: FileOverlap[] = [];
  for (const [path, list] of byFile) {
    if (list.length > 1) {
      overlaps.push({ path, prs: [...list].sort((a, b) => a - b) });
    }
  }
  return overlaps.sort((a, b) => a.path.localeCompare(b.path));
}

/** Checks candidate owned paths/globs against every open pull request's touched files. */
export function checkPathsAgainstPrs(
  patterns: readonly string[],
  prs: readonly OpenPrInfo[],
): PathConflict[] {
  if (!Array.isArray(patterns) || !Array.isArray(prs)) return [];
  const safePatterns: readonly string[] = patterns;
  const safePrs: readonly OpenPrInfo[] = prs;
  const conflicts: PathConflict[] = [];
  for (const rawPattern of safePatterns) {
    if (typeof rawPattern !== 'string') continue;
    const pattern = rawPattern.trim();
    if (!pattern) continue;
    for (const pr of safePrs) {
      if (!pr || !Array.isArray(pr.files)) continue;
      const matchedFiles = pr.files.filter((f) => pathMatchesPattern(f, pattern)).sort();
      if (matchedFiles.length > 0) {
        conflicts.push({
          pattern,
          prNumber: pr.number,
          prTitle: pr.title,
          matchedFiles,
        });
      }
    }
  }
  return conflicts.sort((a, b) => a.prNumber - b.prNumber || a.pattern.localeCompare(b.pattern));
}

export interface AnalyzeClaimsInput {
  prs: readonly OpenPrInfo[];
  issues: readonly OpenIssueInfo[];
  checkPaths?: readonly string[];
  nowMs?: number;
  lockWindowMs?: number;
}

/** Evaluates open PR overlaps, issue lock states, and optional path conflicts. */
export function analyzeClaims(input: AnalyzeClaimsInput): ClaimsReport {
  const safeInput =
    input && typeof input === 'object' ? input : ({ prs: [], issues: [] } as AnalyzeClaimsInput);
  const nowMs =
    typeof safeInput.nowMs === 'number' && Number.isFinite(safeInput.nowMs)
      ? safeInput.nowMs
      : Date.now();
  const lockWindowMs =
    typeof safeInput.lockWindowMs === 'number' &&
    Number.isFinite(safeInput.lockWindowMs) &&
    safeInput.lockWindowMs >= 0
      ? safeInput.lockWindowMs
      : CLAIM_LOCK_WINDOW_MS;
  const rawPrs = Array.isArray(safeInput.prs) ? safeInput.prs : [];
  const rawIssues = Array.isArray(safeInput.issues) ? safeInput.issues : [];

  const prsByIssue = new Map<number, number[]>();
  for (const pr of rawPrs) {
    if (!pr || typeof pr !== 'object') continue;
    const title = typeof pr.title === 'string' ? pr.title : '';
    const body = typeof pr.body === 'string' ? pr.body : '';
    const linked = extractLinkedIssues(`${title}\n${body}`);
    for (const issueNo of linked) {
      let list = prsByIssue.get(issueNo);
      if (!list) {
        list = [];
        prsByIssue.set(issueNo, list);
      }
      if (!list.includes(pr.number)) list.push(pr.number);
    }
  }

  const issues: IssueClaimStatus[] = rawIssues
    .filter((issue) => Boolean(issue && typeof issue === 'object'))
    .filter((issue) => !(Array.isArray(issue.labels) && issue.labels.includes('coordination')))
    .map((issue) => {
      const labels = Array.isArray(issue.labels) ? [...issue.labels] : [];
      const assignees = Array.isArray(issue.assignees) ? [...issue.assignees] : [];
      const linkedPrs = [...(prsByIssue.get(issue.number) ?? [])].sort((a, b) => a - b);
      const latestClaim = parseLatestClaim(issue.comments);
      const hasAssignee = assignees.length > 0;
      const referenceIso = latestClaim?.claimedAt ?? (hasAssignee ? issue.updatedAt : null);
      const refMs = referenceIso ? Date.parse(referenceIso) : Number.NaN;
      const ageMs = Number.isFinite(refMs) ? Math.max(0, nowMs - refMs) : null;
      const ageMinutes = ageMs !== null ? Math.round(ageMs / 60_000) : null;

      let state: ClaimLockState;
      if (linkedPrs.length > 0) {
        state = 'locked-by-pr';
      } else if (!hasAssignee && !latestClaim) {
        state = 'unclaimed';
      } else if (ageMs !== null && ageMs > lockWindowMs) {
        state = 'expired-lock';
      } else {
        state = 'active-lock';
      }

      return {
        number: issue.number,
        title: typeof issue.title === 'string' ? issue.title : '',
        labels,
        assignees,
        claimant: latestClaim?.claimant ?? null,
        claimedAt: referenceIso,
        linkedPrs,
        state,
        ageMinutes,
      };
    });

  issues.sort((a, b) => a.number - b.number);

  const openPrs = [...rawPrs]
    .filter((pr): pr is OpenPrInfo => Boolean(pr && typeof pr === 'object'))
    .sort((a, b) => a.number - b.number);
  const fileOverlaps = findFileOverlaps(openPrs);
  const pathConflicts =
    Array.isArray(safeInput.checkPaths) && safeInput.checkPaths.length > 0
      ? checkPathsAgainstPrs(safeInput.checkPaths, openPrs)
      : [];

  return {
    generatedAt: new Date(nowMs).toISOString(),
    openPrs,
    fileOverlaps,
    issues,
    pathConflicts,
  };
}

/** Summarizes a PR's touched files into compact directory scopes for terminal display. */
export function summarizePrScopes(files: readonly string[], maxScopes = 3): string {
  const safeFiles = Array.isArray(files) ? files : [];
  const cap =
    typeof maxScopes === 'number' && Number.isFinite(maxScopes) && maxScopes >= 1
      ? Math.floor(maxScopes)
      : 3;
  const dirs = new Set<string>();
  for (const raw of safeFiles) {
    const f = normalizePattern(raw);
    if (!f || f.startsWith('docs/log/')) continue;
    const parts = f.split('/');
    const scope = parts.length >= 4 ? parts.slice(0, 4).join('/') : parts.slice(0, 2).join('/');
    dirs.add(scope);
  }
  const sorted = [...dirs].sort();
  if (sorted.length === 0) return `${safeFiles.length} file(s)`;
  if (sorted.length <= cap) return sorted.join(', ');
  return `${sorted.slice(0, cap).join(', ')} (+${sorted.length - cap} more)`;
}

/** Formats a ClaimsReport into a compact, scannable terminal table for agents and humans. */
export function formatClaimsReport(report: ClaimsReport): string {
  const lines: string[] = [];
  lines.push(`Live claims & open PR conflicts (${report.generatedAt})`);

  lines.push('', `Open PRs (${report.openPrs.length})`);
  if (report.openPrs.length === 0) {
    lines.push('  (none)');
  } else {
    for (const pr of report.openPrs) {
      const draft = pr.isDraft ? ' [draft]' : '';
      const linked = extractLinkedIssues(`${pr.title}\n${pr.body}`);
      const linkedTag = linked.length ? ` -> ${linked.map((n) => `#${n}`).join(',')}` : '';
      lines.push(
        `  #${pr.number}${draft} ${pr.headRefName}${linkedTag} (${summarizePrScopes(pr.files)})`,
      );
    }
  }

  lines.push('', `Open PR file overlaps (${report.fileOverlaps.length})`);
  if (report.fileOverlaps.length === 0) {
    lines.push('  none (all open PRs are file-disjoint)');
  } else {
    for (const ov of report.fileOverlaps) {
      lines.push(`  CONFLICT ${ov.path}  <- ${ov.prs.map((n) => `#${n}`).join(', ')}`);
    }
  }

  const activeLocks = report.issues.filter((i) => i.state === 'active-lock');
  const expiredLocks = report.issues.filter((i) => i.state === 'expired-lock');
  const unclaimed = report.issues.filter((i) => i.state === 'unclaimed');

  lines.push('', `Active 30-min locks without PR (${activeLocks.length})`);
  if (activeLocks.length === 0) {
    lines.push('  (none)');
  } else {
    for (const i of activeLocks) {
      const who = i.claimant ? ` [${i.claimant}]` : '';
      const age = i.ageMinutes !== null ? ` (${i.ageMinutes}m ago)` : '';
      lines.push(`  #${i.number}${who}${age} ${i.title}`);
    }
  }

  lines.push(
    '',
    `Expired locks (>30m without PR, free to reclaim per AGENTS.md) (${expiredLocks.length})`,
  );
  if (expiredLocks.length === 0) {
    lines.push('  (none)');
  } else {
    for (const i of expiredLocks) {
      const who = i.claimant ? ` [${i.claimant}]` : '';
      const age = i.ageMinutes !== null ? ` (${i.ageMinutes}m ago)` : '';
      lines.push(`  RECLAIMABLE #${i.number}${who}${age} ${i.title}`);
    }
  }

  lines.push('', `Unclaimed open issues (${unclaimed.length})`);
  if (unclaimed.length === 0) {
    lines.push('  (none)');
  } else {
    for (const i of unclaimed) {
      const labels = i.labels.length ? ` [${i.labels.join(', ')}]` : '';
      lines.push(`  FREE #${i.number}${labels} ${i.title}`);
    }
  }

  if (report.pathConflicts.length > 0) {
    lines.push('', `Requested path conflicts (${report.pathConflicts.length})`);
    for (const c of report.pathConflicts) {
      lines.push(
        `  BLOCKED '${c.pattern}' overlaps PR #${c.prNumber} (${c.matchedFiles.slice(0, 3).join(', ')}${c.matchedFiles.length > 3 ? `, +${c.matchedFiles.length - 3} more` : ''})`,
      );
    }
  }

  return lines.join('\n');
}

/** Resolves `--task <id>` owns patterns from docs/tasks front matter. */
export function resolveTaskOwns(tasks: readonly Task[], taskId: string): string[] {
  const task = tasks.find((t) => t.id === taskId);
  if (!task) {
    throw new Error(`Unknown task id '${taskId}' in docs/tasks/`);
  }
  return [...task.owns];
}

interface RawGhPr {
  number: number;
  title: string;
  headRefName: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  body: string;
  files?: { path: string }[];
}

interface RawGhIssue {
  number: number;
  title: string;
  assignees?: { login: string }[];
  labels?: { name: string }[];
  createdAt: string;
  updatedAt: string;
  comments?: { body: string; createdAt: string }[];
}

/** Fetches open PRs (with changed files) and open issues (with assignees/comments) via `gh`. */
export function fetchLiveGitHubState(
  cwd: string,
  limit = 100,
): { prs: OpenPrInfo[]; issues: OpenIssueInfo[] } {
  const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 1000) : 100;
  const runGh = (args: string[]): string => {
    try {
      return execFileSync('gh', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `pnpm tasks --claims requires an authenticated GitHub CLI ('gh'). Failed running 'gh ${args[0]} ${args[1]}': ${msg}`,
      );
    }
  };

  const parseGhArray = <T>(raw: string, label: string): T[] => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `Failed to parse 'gh ${label}' JSON output: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!Array.isArray(parsed)) {
      throw new Error(`Expected JSON array from 'gh ${label}'`);
    }
    return parsed as T[];
  };

  const rawPrs = parseGhArray<RawGhPr>(
    runGh([
      'pr',
      'list',
      '--state',
      'open',
      '--limit',
      String(safeLimit),
      '--json',
      'number,title,headRefName,isDraft,createdAt,updatedAt,body,files',
    ]),
    'pr list',
  );

  const rawIssues = parseGhArray<RawGhIssue>(
    runGh([
      'issue',
      'list',
      '--state',
      'open',
      '--limit',
      String(safeLimit),
      '--json',
      'number,title,assignees,labels,createdAt,updatedAt,comments',
    ]),
    'issue list',
  );

  const prs: OpenPrInfo[] = rawPrs.map((pr) => ({
    number: pr.number,
    title: pr.title,
    headRefName: pr.headRefName,
    isDraft: Boolean(pr.isDraft),
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    body: pr.body ?? '',
    files: (pr.files ?? []).map((f) => f.path),
  }));

  const issues: OpenIssueInfo[] = rawIssues.map((issue) => ({
    number: issue.number,
    title: issue.title,
    assignees: (issue.assignees ?? []).map((a) => a.login),
    labels: (issue.labels ?? []).map((l) => l.name),
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    comments: (issue.comments ?? []).map((c) => ({
      body: c.body ?? '',
      createdAt: c.createdAt,
    })),
  }));

  return { prs, issues };
}
