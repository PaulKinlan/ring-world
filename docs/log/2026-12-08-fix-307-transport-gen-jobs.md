# 2026-12-08: fix #307 transport gen-jobs narrowing (Antigravity, `hydrogen-l-tf-xhigh`)

Issue: `#307` (`found,bug,size-S`).
Branch: `antigravity/fix-307-transport-gen-jobs`.

## What changed

- `packages/transport/src/gen-jobs.browser.test.ts`: Narrowed `if (job.kind === 'genOverview')` explicitly before reading `job.rows`/`job.width`/`job.height` (and threw on unexpected job kinds) instead of falling through from `if (job.kind === 'genTile')`, so extending `GenJob` in `#80` (`contract-plants`) does not break `@arcward/transport` type-checking.

## Checks (local)

- `pnpm --filter @arcward/transport typecheck`: 0 errors.
- `pnpm exec biome check packages/transport/src/gen-jobs.browser.test.ts`: 0 errors.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl`.
- `pnpm test transport`: `src/gen-jobs.browser.test.ts` 2/2 passed (25/26 tests passed across 6 files in `chromium-isolated`; pre-existing race in `src/job-pool.browser.test.ts:60` `tells the worker to skip a sent job that has not started` failed with `skipped: 0` instead of `1`, aborting before `vitest.copy.config.ts`).
