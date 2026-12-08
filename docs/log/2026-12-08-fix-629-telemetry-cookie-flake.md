# Fix #629: Reset telemetry cookie before `?telemetry=off` reload test in `app.browser.test.ts`

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `terrain-fix`)
- **Date:** 2026-12-08
- **Issue:** #629
- **Branch:** `antigravity/fix-629-telemetry-cookie-flake`

## Root cause

Four sibling browser test files (`skeleton.browser.test.ts`, `tier.browser.test.ts`, `integration.browser.test.ts`, `ui-onboarding-and-privacy.browser.test.ts`) write `arcward_telemetry=off` to the shared `localhost` cookie jar via `beforeEach(() => setTelemetry(false))`. `apps/web/src/app.browser.test.ts:164` booted `?telemetry=off` without calling `setTelemetry(true)` first, so when it ran after or alongside any sibling test file, `arcward_telemetry=off` was already stored and `reloads` stayed `0` instead of `1`.

## Fix

- Call `setTelemetry(true)` immediately before booting `?telemetry=off` in `apps/web/src/app.browser.test.ts` so the cookie transition is deterministic in the same synchronous turn as `startApp`, and assert `reloads === 1`, `document.cookie`, and `e.urls[0]` before yielding to `await a.started`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web run typecheck` & `lint`: PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/mobile/quality/tier.browser.test.ts src/app.browser.test.ts`: PASS (specifically running a `setTelemetry(false)` sibling file alongside `app.browser.test.ts`)
