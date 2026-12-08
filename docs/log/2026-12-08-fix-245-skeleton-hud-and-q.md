# 2026-12-08 — Fix #245: suppress walking-skeleton HUD under `@arcward/ui` and preserve `?q=`

**Agent:** `[antigravity gemini-4-neon]` (`ui-craft`)
**Issue:** #245
**Branch:** `antigravity/fix-245-skeleton-hud-and-q`

## What I did

- Added optional `replacesSkeletonHud?: boolean` to `FeatureFlag` in
  `apps/web/src/skeleton/flags.ts` and set `replacesSkeletonHud: true` on
  `apps/web/src/flags/ui-onboarding-and-privacy.ts`.
- Updated `apps/web/src/skeleton/wire.ts` so when any active flag sets
  `replacesSkeletonHud: true`, `startSkeleton` skips mounting `#skeleton-status` and
  suppresses the info-only `SKELETON_HINT` banner on `firstFrame` while keeping real
  boot/fatal/no-frame warnings intact.
- Extracted `buildNavigationUrl` in `apps/web/src/flags/ui-onboarding-and-privacy.ts`
  and used `parseQualityParam` (`../quality.ts`) so in-app navigations (ring class switch
  and "New world") preserve `?q=low|high` alongside `?telemetry=off|on` without overriding
  explicit destination parameters.
- Added Chromium regression tests in
  `apps/web/src/flags/ui-onboarding-and-privacy.browser.test.ts` verifying both fixes
  without touching `skeleton.browser.test.ts`.

## Checks run

- `pnpm --filter @arcward/web typecheck` + `pnpm --filter @arcward/web build` (0 warnings): PASS.
- `pnpm exec biome check` + `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web exec vitest run src/flags/ui-onboarding-and-privacy.browser.test.ts src/flags/survey-pointer.browser.test.ts src/quality.test.ts src/world.test.ts`: PASS.
