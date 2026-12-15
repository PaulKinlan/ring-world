# 2026-12-15 — Deduplicate opt-in flag port wiring & underground-caves flag-token helpers (`#6320`)

- **Role:** `[antigravity m4-mcp-key]`
- **Issue:** `#6320`
- **Branch:** `antigravity/refactor-6320-dedup-optin-flag-ports`
- **Base:** `origin/main@0299f09bf`

## Plan

- Inspect the 34 opt-in flag modules under `apps/web/src/flags/` + `apps/web/src/flags/underground-caves.ts` + tests that invoke `.configure?.(...)` on them.
- Consolidate repeated `closePortQuietly` + `MessageChannel` + `boot.workers` + `workerFlags` wiring via declarative `bootPorts`/`bootWorkerFlags` + `claimBootPort` / `closeBootPortQuietly` (or tiny shared opt-in helper) while verifying bare `/` `initialHtmlAndPreloadGz <= 102,000 B` (no preload growth).
- Deduplicate `hasFlagToken` / `searchHasFlagToken` in `apps/web/src/flags/underground-caves.ts` to reuse `skeleton/flag-helpers.ts`.
- Run Stage 1 (`pnpm check --strict --browser=none`) then Stage 2 (`pnpm check --strict`) once `[chromium-slot]` is granted.
