# 2026-12-12 — Fix #5465: Widen `waitForSelector` & UI/Swap Wait Timeouts in `instant-class-switch.browser.test.ts`

- **Issue:** #5465 (`test(web): instant-class-switch.browser.test.ts waitForSelector 4s timeout flakes under parallel load`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5465-class-switch-timeout`

## Root Cause

`ui-onboarding-and-privacy` mounts `[data-panel="ring-picker"]` asynchronously via `mountLazyFlag` + lazy `import('../ui/onboarding-boot.ts')` (loading `@arcward/ui`, `@arcward/light`, `@arcward/ringspec`, `hud/*`, `perf-profiler/*`, and `share/api` through Vite). In `apps/web/src/flags/instant-class-switch.browser.test.ts`, `waitForSelector` and `UI_WAIT` used a `4_000 ms` timeout (`6_000 ms` / `8_000 ms` on the live-worker waits), which flaked with `Error: waiting for [data-panel="ring-picker"] select` under parallel Chromium load even though the test passed cleanly standalone.

## Changes

- `apps/web/src/flags/instant-class-switch.browser.test.ts`:
  - Raised `UI_WAIT`, `SWAP_WAIT`, and `waitForSelector`'s default timeout from `4_000 ms` / `10_000 ms` to `15_000 ms` (still polling every `5 ms` so healthy runs add `0 ms`, while giving cold lazy `onboarding-boot.ts` and live-worker swap waits generous headroom under parallel Chromium load).
  - Updated the live-worker `waitForSelector` (`8_000 ms`) and post-`debugHop` / post-swap `vi.waitFor` (`6_000 ms`) calls to reuse `UI_WAIT.timeout` and `SWAP_WAIT`.

## Verification

- `pnpm exec biome check apps/web/src/flags/instant-class-switch.browser.test.ts` — passed (0 errors).
- `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on latest commit with `origin/main` merged in.
