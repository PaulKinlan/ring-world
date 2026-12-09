# 2026-12-09 — Fix bare `/` midnight spawn (`#1158`)

**Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
**Issue:** `#1158`

## What changed

- `apps/web/src/app.ts`: Exported `DEFAULT_START_DAY_FRACTION = 0.38` (~09:07 local sunlit morning). When a link omits `?t=`, `startApp` computes `timeS = timeForT(spec, pos, DEFAULT_START_DAY_FRACTION)` and sends `setTime` to the sim worker right after `setRing` (while leaving `address.t` omitted in the initial URL). Explicit `?t=` links continue to honor their exact day fraction.
- `apps/web/src/flags/ui-onboarding-and-privacy.ts`: Initialized the Time panel's `dayFraction` with `app.address.t ?? DEFAULT_START_DAY_FRACTION` so the slider never flashes midnight before the first sim tick arrives.
- `apps/web/src/app.test.ts`: Added unit tests verifying sunlit morning spawn when `?t=` is omitted and exact preservation when `?t=0.72` is supplied.

## Root cause

During live Chrome Apple Metal 3 bare-`/` visual QA (`01-bare-root.png`), opening `/` with no `?t=` repeatedly dropped visitors into pitch-black night (`01:53`, mean luminance `11.6–21.2 / 255`, `25%` pure black pixels) because `app.ts` defaulted `timeS` to `0` (`dayFractionAt(..., 0) = midnight` near `s = 0`).

## Checks

- `node tools/check/src/cli.ts`: PASS
- `@arcward/web` `typecheck`, `lint`, Node `src/app.test.ts`: PASS
- `@arcward/web` Chromium `src/app.browser.test.ts` + `src/flags/ui-onboarding-and-privacy.browser.test.ts`: PASS
