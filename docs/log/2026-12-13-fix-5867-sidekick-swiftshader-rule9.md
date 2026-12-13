# 2026-12-13 — `fix-5867-sidekick-swiftshader-rule9` (#5867)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-5867-sidekick-swiftshader-rule9`
- **Issue:** `#5867` (`main-red`, `size-S`, `found`)

## Root Cause

- `packages/render/src/sidekick/pass.browser.test.ts` timed `r.frame()` + `await dev.queue.onSubmittedWorkDone()` across full `1920x1080` (`laptop-1080p`, `budgetMs: 8`) and `2560x1440` (`hero-1440p`, `budgetMs: 12`) render targets without checking `isSoftwareWebGpuAdapter(gpu.adapter)`.
- `@arcward/perfkit`'s `measureBudget` calibrates JS CPU throughput (`runnerFactor: 1.00`), not CPU WebGPU software rasterizers (SwiftShader on Linux CI, which measured `35.15–42.03 ms` at `1080p`). Enforcing a `1x` `8 ms` hardware deadline on SwiftShader caused deterministic `main-red` failures.

## Fix

- `packages/render/src/sidekick/pass.browser.test.ts`:
  - Reuses `isSoftwareWebGpuAdapter(gpu.adapter)` from `packages/render/src/testing/software-adapter.ts`.
  - Applies `AGENTS.md` Rule 9 `10x` wall-clock cap on software rasterizers (`80 ms` for `laptop-1080p`, `120 ms` for `hero-1440p`) while preserving the strict `8 ms` / `12 ms` real-hardware GPU assertions (`!isSoftware`).
  - Logs `sw=${isSoftware}`, `capMs=${capMs}`, `realBudgetMs=${tier.budgetMs}`, `normalisedMs`, `rawMs`, and `factor`, and documents real budgets + software-adapter Rule 9 rationale in code comments.

## Checks

- Off-GPU strict receipt: `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` (pending commit & run).
- Real Metal 3 Chromium verification (`packages/render/src/sidekick/pass.browser.test.ts`): pending `[chromium-slot]`.
