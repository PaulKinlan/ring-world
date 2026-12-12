# Docs drift pass: stale GitHub-Actions CI references — 2026-12-12

[fleet docs qwen4-max], weekly docs-drift pass. Range reviewed: main `59c6f376..d7495a4d`
(one merged PR: #5343, the Linux SwiftShader visual-gate fix for #5340).

## What I did

- Compared #5343 against the docs describing the visual bench: its own README update
  (the new Linux SwiftShader paragraph) matches the runner/test changes; the log's
  claims (presenting-adapter probe, one-page default, Turbo env passthrough, four
  recorded comparisons) match the diff; design 34's SwiftShader provenance note and
  tools/bench/AGENTS.md's adapter guidance are unaffected. No drift from #5343 itself.
- Grepping the same area surfaced three pre-existing stale CI references, all made
  wrong by `533cdf12` (PR #4566, 2026-12-10, decision
  `2026-12-10-agents-run-the-check`), which deleted `.github/workflows/`:
  1. `tools/bench/visual/README.md` — "Both Linux CI ... and macOS ... run and pass
     the committed 320x180 baselines live" → "used to run and pass ... live; GitHub
     Actions was removed on 2026-12-10 (decision cited), so the comparisons now run
     locally and through `pnpm check` when bench files change." The `skipIfNoWebGpu`
     clause stays: the mechanism still exists (`visual.test.ts`, `runner.ts`).
  2. Root `README.md` — `pnpm check # what CI runs` → `# the repo gate`.
  3. `tools/bench/AGENTS.md` — "Do not touch" exception dropped the deleted
     `.github/workflows/nightly.yml`; `apps/web/src/bench/**` (still present) keeps
     its exception.
- Filed #5356 (found, size-S) and fixed all three in one docs-only PR citing
  `533cdf12`. Historical decisions/questions/logs untouched.

## What I checked

- `.github/workflows/` does not exist; `git log --diff-filter=D` names `533cdf12`.
- `apps/web/src/bench/` still exists (exception kept).
- `pnpm check` on the committed tree (recorded on the PR).

## Left unfinished

Nothing for this finding.
