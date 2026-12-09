# 2026-12-09 — `#1251`: Fix Async `#initPasses` Race in `packages/render/src/craft/pass.browser.test.ts`

- **Tool / model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Issue:** `#1251` (`Closes #1251`) — flaky `chromium-isolated src/craft/pass.browser.test.ts` failure (`expected [] to include 'craft'` on line 283 / shifted line 329 under CI SwiftShader load, blocking `PR #1152` v3 and `PR #1209`).
- **Branch:** `antigravity/fix-1251-craft-test-init-race`

## Root Cause & Fix

When `r.start()` runs before `r.setRing(...)`, `Renderer.setRing` launches `void this.#initPasses(this.#setupGen)` without returning a Promise (`packages/render/src/frame/renderer.ts:324`). `pass.browser.test.ts` previously entered `r.frame()` / `captureFrame(r)` immediately without awaiting `r.stats.passes.includes('craft')`, so on slower SwiftShader CI runners `r.stats.passes` was still `[]`.

- Added `waitForPassInit(cond, ms = 5000)` (bounded by `Date.now()`, zero raw `performance.now()`) matching `packages/render/src/atmosphere/pass.browser.test.ts`.
- Awaited `r.stats.passes.includes('craft')` right after `r.start()` / `r.setRing(...)` in all three `CraftPass` browser tests (`pass.browser.test.ts`) and pushed Test 2's `Renderer` to `renderers` so `afterEach` cleans up cleanly even on failure.

## Verification

- `pnpm exec biome check packages/render/src/craft/pass.browser.test.ts` — PASS (`0` errors/warnings)
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render typecheck` — PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft/pass.browser.test.ts` (under Mac GPU FIFO) — PASS (`3/3`)
