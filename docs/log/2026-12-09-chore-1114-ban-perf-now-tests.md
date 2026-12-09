# 2026-12-09 — Repo check forbidding raw `performance.now()` in `*.test.ts` (`#1114`, `Refs #1039`)

- **Agent:** `[antigravity gemini-4-neon-xhigh]` (swarm worker `light`)
- **Issue:** `Closes #1114`, `Refs #1039`
- **Branch:** `antigravity/chore-1114-ban-perf-now-tests`

## What changed

1. **New repo check (`tools/check/src/perf-now.ts`):**
   - Added `checkTestPerfNow(root, dirs)` scanning every `*.test.ts` file across `apps/`, `packages/`, and `tools/` (skipping `packages/perfkit/**` and ignoring comments/strings/regexes via `stripNonCode` from `determinism.ts`).
   - Flags any raw `performance.now` reference (including `globalThis.performance.now()`, `window.performance.now()`, and multi-line calls) with exact 1-based line numbers, directing callers to `measureBudget` from `@arcward/perfkit` for timing assertions or `Date.now()` for polling deadlines.
2. **CLI integration (`tools/check/src/cli.ts`):**
   - Wired `checkTestPerfNow(root)` into `runAll(root)` and updated the success banner.
3. **Unit tests (`tools/check/src/checks.test.ts`):**
   - Added coverage verifying clean files (`measureBudget`, `Date.now()`, comments, string literals, regexes, non-test production files, and `packages/perfkit/**`) pass while raw `performance.now` calls in `*.test.ts` / `*.browser.test.ts` across `apps/`, `packages/`, and `tools/` fail with exact file and line numbers.

## Verification

- `pnpm --filter @arcward/tool-check test`: `2/2` files (`20/20` tests) PASS (`645 ms`).
- `pnpm --filter @arcward/tool-check typecheck`: PASS.
- `pnpm --filter @arcward/tool-check lint`: `17/17` files (`0` errors, `0` warnings).
- Dry-run `node tools/check/src/cli.ts` against `origin/main@34893ed2` caught `78` remaining raw `performance.now()` sites across `31` files:
  - `20` files covered by open `PR #1076` (`packages/render`)
  - `3` files covered by open `PR #1149` (`packages/sim`)
  - `5` files covered by open `PR #1153` (`packages/render`)
  - `2` files covered by open `PR #1166` (`packages/render/src/trees/pass.browser.test.ts`, `packages/ui/src/panels/echo-stones/echo-stones.browser.test.ts`)
  - `1` remaining file (`packages/core/src/layouts/snapshots.test.ts:249-250`, polling deadline) — needs a tiny isolated `packages/core` test-only cleanup PR so `packages/core` is never mixed into feature/tooling PRs.

## Next

- Keep this PR **Draft** until `#1076`, `#1142` (`cli.ts`), `#1149`, `#1153`, `#1166`, and `packages/core/src/layouts/snapshots.test.ts` land on `main`, then merge `origin/main`, confirm `node tools/check/src/cli.ts` passes with `0` errors across the entire repo, and mark Ready.
