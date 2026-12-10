import { describe, expect, it } from 'vitest';
import {
  analyzeClaims,
  CLAIM_LOCK_WINDOW_MS,
  checkPathsAgainstPrs,
  extractLinkedIssues,
  findFileOverlaps,
  formatClaimsReport,
  type OpenIssueInfo,
  type OpenPrInfo,
  parseLatestClaim,
  pathMatchesPattern,
  resolveTaskOwns,
} from './claims.ts';
import type { Task } from './tasks.ts';

function makePr(partial: Partial<OpenPrInfo> & { number: number }): OpenPrInfo {
  return {
    title: `PR #${partial.number}`,
    headRefName: `antigravity/pr-${partial.number}`,
    isDraft: false,
    createdAt: '2026-12-09T04:00:00Z',
    updatedAt: '2026-12-09T04:10:00Z',
    body: '',
    files: [],
    ...partial,
  };
}

function makeIssue(partial: Partial<OpenIssueInfo> & { number: number }): OpenIssueInfo {
  return {
    title: `Issue #${partial.number}`,
    assignees: [],
    labels: [],
    createdAt: '2026-12-09T03:00:00Z',
    updatedAt: '2026-12-09T03:00:00Z',
    comments: [],
    ...partial,
  };
}

describe('pnpm tasks --claims analyzer (#1119)', () => {
  it('extracts Closes/Fixes/Resolves/Refs issue references case-insensitively and deduplicated', () => {
    expect(
      extractLinkedIssues('Closes #166\nrefs #1039, Fixes #42, resolves #166, Ref #7'),
    ).toEqual([7, 42, 166, 1039]);
    expect(extractLinkedIssues('no links here')).toEqual([]);
  });

  it('parses the latest claim comment and clears claims superseded by an unclaim/release comment', () => {
    const active = parseLatestClaim([
      {
        body: '[antigravity gemini-4-neon] Claimed by antigravity, 2026-12-09T04:50Z',
        createdAt: '2026-12-09T04:50:00Z',
      },
    ]);
    expect(active).toEqual({
      claimant: 'antigravity gemini-4-neon',
      claimedAt: '2026-12-09T04:50:00Z',
    });

    const released = parseLatestClaim([
      {
        body: '[codex gpt-5] Claimed 2026-12-09T04:00Z',
        createdAt: '2026-12-09T04:00:00Z',
      },
      {
        body: '[codex gpt-5] Standing down and unassigning — free to take.',
        createdAt: '2026-12-09T04:15:00Z',
      },
    ]);
    expect(released).toBeNull();
  });

  it('matches repo-relative paths against exact files, directory prefixes, and ** / * globs', () => {
    expect(
      pathMatchesPattern('packages/render/src/post/exposure.ts', 'packages/render/src/post/**'),
    ).toBe(true);
    expect(
      pathMatchesPattern('packages/render/src/post/exposure.ts', 'packages/render/src/post/'),
    ).toBe(true);
    expect(
      pathMatchesPattern('packages/render/src/post/exposure.ts', 'packages/render/src/post/*.ts'),
    ).toBe(true);
    expect(
      pathMatchesPattern(
        'packages/render/src/post/sub/exposure.ts',
        'packages/render/src/post/*.ts',
      ),
    ).toBe(false);
    expect(
      pathMatchesPattern('packages/render/src/post/exposure.ts', 'packages/render/**/exposure.ts'),
    ).toBe(true);
    expect(
      pathMatchesPattern('packages/render/src/water/pass.ts', 'packages/render/src/post/**'),
    ).toBe(false);
  });

  it('detects file overlaps across open PRs and path conflicts for candidate patterns', () => {
    const prs: OpenPrInfo[] = [
      makePr({
        number: 101,
        files: ['packages/ui/src/mount.browser.test.ts', 'packages/ui/src/panels/a/panel.ts'],
      }),
      makePr({
        number: 102,
        files: ['packages/ui/src/mount.browser.test.ts', 'packages/ui/src/panels/b/panel.ts'],
      }),
    ];
    expect(findFileOverlaps(prs)).toEqual([
      { path: 'packages/ui/src/mount.browser.test.ts', prs: [101, 102] },
    ]);

    const conflicts = checkPathsAgainstPrs(
      ['packages/ui/src/panels/a/**', 'packages/sim/src/craft/**'],
      prs,
    );
    expect(conflicts).toEqual([
      {
        pattern: 'packages/ui/src/panels/a/**',
        prNumber: 101,
        prTitle: 'PR #101',
        matchedFiles: ['packages/ui/src/panels/a/panel.ts'],
      },
    ]);
  });

  it('classifies locked-by-pr, active-lock, expired-lock (>30m without PR), and unclaimed issues', () => {
    const nowMs = Date.parse('2026-12-09T05:00:00Z');
    const prs: OpenPrInfo[] = [
      makePr({
        number: 200,
        body: 'Closes #10',
        files: ['packages/render/src/post/exposure.ts'],
      }),
    ];
    const issues: OpenIssueInfo[] = [
      makeIssue({
        number: 10,
        title: 'Has open PR',
        assignees: ['PaulKinlan'],
        updatedAt: '2026-12-09T04:00:00Z',
      }),
      makeIssue({
        number: 11,
        title: 'Freshly claimed 10m ago',
        assignees: ['PaulKinlan'],
        comments: [
          {
            body: '[antigravity gemini-4-neon] Claimed by antigravity',
            createdAt: '2026-12-09T04:50:00Z',
          },
        ],
      }),
      makeIssue({
        number: 12,
        title: 'Stale claim 45m ago with no PR',
        assignees: ['PaulKinlan'],
        comments: [
          {
            body: '[claude opus] Claimed by claude',
            createdAt: '2026-12-09T04:15:00Z',
          },
        ],
      }),
      makeIssue({
        number: 13,
        title: 'Completely free issue',
        labels: ['enhancement', 'size-S'],
      }),
      makeIssue({
        number: 114,
        title: 'Coordination: all agents read and post here',
        labels: ['coordination'],
        assignees: ['PaulKinlan'],
        comments: [
          {
            body: '[antigravity gemini-4-neon] Claimed summary posted here',
            createdAt: '2026-12-09T01:00:00Z',
          },
        ],
      }),
    ];

    const report = analyzeClaims({
      prs,
      issues,
      checkPaths: ['packages/render/src/post/**'],
      nowMs,
      lockWindowMs: CLAIM_LOCK_WINDOW_MS,
    });

    expect(report.issues.map((i) => [i.number, i.state])).toEqual([
      [10, 'locked-by-pr'],
      [11, 'active-lock'],
      [12, 'expired-lock'],
      [13, 'unclaimed'],
    ]);
    expect(report.issues[1]?.ageMinutes).toBe(10);
    expect(report.issues[2]?.ageMinutes).toBe(45);
    expect(report.pathConflicts).toHaveLength(1);

    const rendered = formatClaimsReport(report);
    expect(rendered).toContain('Open PRs (1)');
    expect(rendered).toContain('#200 antigravity/pr-200 -> #10');
    expect(rendered).toContain('RECLAIMABLE #12 [claude opus] (45m ago)');
    expect(rendered).toContain('FREE #13 [enhancement, size-S]');
    expect(rendered).toContain("BLOCKED 'packages/render/src/post/**' overlaps PR #200");
  });

  it('resolves task owns patterns by id and throws on unknown ids', () => {
    const tasks: Task[] = [
      {
        id: 'ui-survey-callouts',
        title: 'Survey callouts',
        milestone: 'M2',
        wave: 8,
        package: '@arcward/ui',
        owns: ['packages/ui/src/panels/survey-callouts/**'],
        depends_on: [],
        critical_path: false,
        size: 'M',
        design: [],
      },
    ];
    expect(resolveTaskOwns(tasks, 'ui-survey-callouts')).toEqual([
      'packages/ui/src/panels/survey-callouts/**',
    ]);
    expect(() => resolveTaskOwns(tasks, 'no-such-task')).toThrow(/Unknown task id/);
  });

  it('normalizes Windows paths and guards nullish inputs and invalid claim timestamps', () => {
    expect(
      pathMatchesPattern('packages\\render\\src\\post\\pass.ts', 'packages/render/src/post/**'),
    ).toBe(true);
    expect(pathMatchesPattern(null as unknown as string, 'packages/render/**')).toBe(false);
    expect(extractLinkedIssues(null as unknown as string)).toEqual([]);
    expect(findFileOverlaps(null as unknown as OpenPrInfo[])).toEqual([]);
    expect(checkPathsAgainstPrs(null as unknown as string[], [])).toEqual([]);

    const latest = parseLatestClaim([
      { body: '[agent-bad] Claimed with bad date', createdAt: 'not-a-date' },
      { body: '[agent-good] Claimed with valid date', createdAt: '2026-12-09T04:50:00Z' },
    ]);
    expect(latest?.claimant).toBe('agent-good');

    // Non-finite nowMs / negative lockWindowMs / repeated ** globs must not throw or stall.
    const report = analyzeClaims({
      prs: [makePr({ number: 1, files: ['packages/sim/src/a/b/c.ts'] })],
      issues: [makeIssue({ number: 5 })],
      checkPaths: ['packages/**/**/**/**/**/c.ts'],
      nowMs: Number.NaN,
      lockWindowMs: -1,
    });
    expect(Number.isFinite(Date.parse(report.generatedAt))).toBe(true);
    expect(report.pathConflicts).toHaveLength(1);
    expect(
      pathMatchesPattern(
        'packages/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/miss.ts',
        'packages/**/**/**/**/**/**/**/**/**/hit.ts',
      ),
    ).toBe(false);
  });
});
