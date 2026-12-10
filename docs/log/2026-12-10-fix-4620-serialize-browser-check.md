# 2026-12-10 — Serialize `test:browser` (`--concurrency=1`) after Node DAG in `pnpm check`

- **Tool / Model:** Antigravity coordinator (`hydrogen-l-tf-high`)
- **Closes:** `#4620`

## Root cause
When a PR modified both `packages/render` and `apps/web`, `tools/check/src/run-check.ts` overlapped the full `typecheck`/`lint`/`test:node`/`build` Turbo DAG simultaneously with `turbo run test:browser --concurrency=2` sharing a single Playwright Chromium server. Under that CPU and GPU contention, `@arcward/render:test:browser` `|chromium-isolated|` dropped Vite module fetches (`TypeError: Failed to fetch dynamically imported module`) and timed out closing its Vite server.

## Fix
- Run Phase 2a (`typecheck`, `lint`, `test:node`, `build`) cleanly before Phase 2b (`test:browser`).
- Run `test:browser` with `--concurrency=1` so `@arcward/render` and `@arcward/web` never stampede one Chromium GPU process simultaneously.
- Added regression test in `tools/check/src/infra.test.ts`.
