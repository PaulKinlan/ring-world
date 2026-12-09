# 2026-12-09 — Chore #1119: Add live open-PR & recent-claim conflict detector (`pnpm tasks --claims`)

**Tool / model:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Issue:** #1119
**Branch:** `antigravity/chore-1119-tasks-claims`

## What changed

1. **`tools/check/src/claims.ts`:**
   - Pure, offline-testable conflict and lock analyzer:
     - `extractLinkedIssues(text)`: extracts `Closes`/`Fixes`/`Resolves`/`Refs #N` references.
     - `parseLatestClaim(comments)`: tracks active claim comments and clears claims superseded by explicit release/unassign comments.
     - `pathMatchesPattern(filePath, pattern)`: matches exact files, directory prefixes, and `*` / `**` globs from `docs/tasks/*.md` `owns` entries.
     - `findFileOverlaps(prs)`: surfaces files currently touched by 2+ open pull requests.
     - `checkPathsAgainstPrs(patterns, prs)` & `resolveTaskOwns(tasks, taskId)`: checks candidate paths or a task's `owns` list against every open PR.
     - `analyzeClaims(...)` & `formatClaimsReport(...)`: classifies open issues (excluding `coordination` meta-issues) into `locked-by-pr`, `active-lock` (`<= 30 min`), `expired-lock` (`> 30 min` without an open PR per `AGENTS.md`), and `unclaimed`.
   - `fetchLiveGitHubState(cwd)`: fetches open PRs (with changed files) and open issues (with assignees, labels, comments) via `execFileSync('gh', ...)` with zero shell interpolation.
2. **`tools/check/src/tasks-cli.ts`:**
   - Extended `pnpm tasks` with `--claims`, optional `--paths <p1,p2>`, optional `--task <task-id>`, and `--json`. Exits with status `2` when requested paths or task `owns` overlap an open PR. Default `pnpm tasks` (without `--claims`) remains 100% offline and backwards-compatible.
3. **`tools/check/src/claims.test.ts`:**
   - Unit test suite covering linked-issue extraction, claim/release comment lifecycle, glob/prefix matching, multi-PR file overlap detection, 30-minute lock expiry, `coordination` issue exclusion, and `--task` `owns` resolution.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/tool-check`: `typecheck`, `lint`, `test` PASS
- Live smoke test (`node tools/check/src/tasks-cli.ts --claims`): PASS (listed 26 live open PRs, 9 file overlaps, 14 active locks, 13 unclaimed issues cleanly).
