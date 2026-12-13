# 2026-12-13 — `fix-5867-sidekick-swiftshader-rule9` (#5867)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-5867-sidekick-swiftshader-rule9`
- **Issue:** `#5867` (`main-red`, `size-S`, `found`)
- **PR:** `#5869` (`https://github.com/PaulKinlan/ring-world/pull/5869`)

## Root Cause

- `packages/render/src/sidekick/pass.browser.test.ts` timed `r.frame()` + `await dev.queue.onSubmittedWorkDone()` across full `1920x1080` (`laptop-1080p`, `budgetMs: 8`) and `2560x1440` (`hero-1440p`, `budgetMs: 12`) render targets without checking `isSoftwareWebGpuAdapter(gpu.adapter)`.
- `@arcward/perfkit`'s `measureBudget` calibrates JS CPU throughput (`runnerFactor: 1.00`), not CPU WebGPU software rasterizers (SwiftShader on Linux CI, which measured `35.15–42.03 ms` at `1080p`). Enforcing a `1x` `8 ms` hardware deadline on SwiftShader caused deterministic `main-red` failures.

## Fix

- `packages/render/src/sidekick/pass.browser.test.ts`:
  - Reuses `isSoftwareWebGpuAdapter(gpu.adapter)` from `packages/render/src/testing/software-adapter.ts`.
  - Applies `AGENTS.md` Rule 9 `10x` wall-clock headroom on software rasterizers (`80 ms` for `laptop-1080p`, `120 ms` for `hero-1440p`) while keeping the strict `8 ms` / `12 ms` real-hardware GPU assertions (`!isSoftware`).
  - Logs `sw=${isSoftware}`, `capMs=${capMs}`, `realBudgetMs=${tier.budgetMs}`, `normalisedMs`, `rawMs`, and `factor`, and documents real budgets + software-adapter Rule 9 rationale in code comments.

## Checks & Metal 3 Measurements

- **Apple Metal 3 (`src/sidekick/pass.browser.test.ts`, `2/2` tests passed in `108 ms`):**
  - `laptop-1080p 1920x1080 low` (`adapter=apple · metal-3`, `sw=false`): `normalisedMs = 0.615`, `rawMs = 0.615`, `factor = 1.00` (strict hardware cap `< 8 ms`).
  - `hero-1440p 2560x1440 high` (`adapter=apple · metal-3`, `sw=false`): `normalisedMs = 0.870`, `rawMs = 0.870`, `factor = 1.00` (strict hardware cap `< 12 ms`).
- **Full `pnpm check --strict`:** recorded on `PR #5869` after syncing `origin/main` (`2f880481e`).
